import type { MeshDetails } from './rustEngineService';
import { notifyHetopCacheInvalidators } from './pubmedApi';
import { redactSecretPatterns } from './openAiClient';

/**
 * Service d'intégration officiel HeTOP (Health Terminology / Ontology Portal)
 * Développé par le Département de Santé Numérique (DéSaN) du CHU de Rouen / CISMeF & Inserm.
 * 
 * Permet l'interrogation en direct du thésaurus MeSH multilingue officiel français-anglais.
 */

const HETOP_STORAGE_KEY = 'meshcraft_hetop_creds';
const MAX_HETOP_CACHE_ENTRIES = 5000;
export const HETOP_SEARCH_TIMEOUT_MS = 4_500;
const HETOP_COOLDOWN_MS = 60_000;
const HETOP_CONSECUTIVE_NETWORK_FAILURES_THRESHOLD = 2;

const hetopTermCache = new Map<string, MeshDetails | null>();
const hetopInFlightRequests = new Map<string, Promise<MeshDetails | null>>();
let hetopCooldownUntil = 0;
let consecutiveHetopNetworkFailures = 0;
let hetopCacheEpoch = 0;

function setBoundedHetopCache(key: string, value: MeshDetails | null): void {
  if (!hetopTermCache.has(key) && hetopTermCache.size >= MAX_HETOP_CACHE_ENTRIES) {
    const oldestKey = hetopTermCache.keys().next().value;
    if (oldestKey !== undefined) {
      hetopTermCache.delete(oldestKey);
    }
  }
  hetopTermCache.set(key, value);
}

export function resetHetopCircuitBreaker(): void {
  hetopCacheEpoch += 1;
  hetopCooldownUntil = 0;
  consecutiveHetopNetworkFailures = 0;
  hetopTermCache.clear();
  hetopInFlightRequests.clear();
  notifyHetopCacheInvalidators();
}

interface HetopConceptRaw {
  readonly terminology?: string;
  readonly code?: string;
  readonly conceptType?: string;
  readonly cismefId?: string;
  readonly preferredLabelEn?: string;
  readonly englishLabel?: string;
  readonly preferredLabel?: string;
  readonly synonyms?: readonly string[];
}

interface HetopSearchResponse {
  readonly totalResults?: number | string;
  readonly concepts?: readonly HetopConceptRaw[];
}

export interface HetopCredentials {
  username: string;
  password: string;
}

export function getHetopCredentials(): HetopCredentials | null {
  try {
    const raw = sessionStorage.getItem(HETOP_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<HetopCredentials>;
    if (parsed.username && parsed.password) {
      return { username: parsed.username, password: parsed.password };
    }
  } catch {}
  return null;
}

export function setHetopCredentials(username: string, password: string): void {
  resetHetopCircuitBreaker();
  try {
    sessionStorage.setItem(HETOP_STORAGE_KEY, JSON.stringify({ username, password }));
    // Nettoyage défensif d'une éventuelle ancienne clé persistée sur disque
    try {
      localStorage.removeItem(HETOP_STORAGE_KEY);
    } catch {}
  } catch {}
}

export function clearHetopCredentials(): void {
  resetHetopCircuitBreaker();
  try {
    sessionStorage.removeItem(HETOP_STORAGE_KEY);
  } catch {}
  try {
    localStorage.removeItem(HETOP_STORAGE_KEY);
  } catch {}
}

export function isHetopConfigured(): boolean {
  return getHetopCredentials() !== null;
}

/**
 * Encode des identifiants Basic Auth en UTF-8 avant conversion Base64 (évite `InvalidCharacterError` sur `btoa`
 * si l'identifiant ou le mot de passe contient des caractères accentués ou non Latin-1).
 */
export function encodeBasicAuthUtf8(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `Basic ${btoa(binary)}`;
}

/**
 * Teste la validité des identifiants HeTOP auprès du serveur CISMeF
 */
export async function testHetopConnection(user?: string, pass?: string): Promise<{ success: boolean; message: string }> {
  const creds = (user && pass) ? { username: user, password: pass } : getHetopCredentials();
  if (!creds) {
    return { success: false, message: "Aucun identifiant HeTOP configuré." };
  }

  try {
    const authHeader = encodeBasicAuthUtf8(creds.username, creds.password);
    // Recherche de test sur un concept fondamental (asthme)
    const url = `/api/hetop/searchConcepts/asthme/fr/*`;
    const res = await fetch(url, {
      headers: {
        'Authorization': authHeader,
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(6500)
    });

    if (res.status === 401 || res.status === 403) {
      return { success: false, message: "Identifiants HeTOP invalides (Erreur 401 Unauthorized)." };
    }

    if (!res.ok) {
      return { success: false, message: `Réponse serveur HeTOP : HTTP ${res.status}` };
    }

    const data = (await res.json()) as HetopSearchResponse;
    return { 
      success: true, 
      message: `Connexion réussie au serveur CISMeF HeTOP (${data?.totalResults || 'Concepts'} indexés).` 
    };
  } catch (err: unknown) {
    const raw = redactSecretPatterns(err instanceof Error ? err.message : String(err)).toLowerCase();
    const message =
      raw.includes('timeout') || raw.includes('timed out') || raw.includes('aborted')
        ? 'Le serveur HeTOP a mis trop de temps à répondre (délai dépassé).'
        : 'Impossible de joindre le serveur HeTOP. Vérifiez votre connexion ou vos identifiants.';
    return { success: false, message };
  }
}

/**
 * Recherche un descripteur MeSH via le serveur HeTOP / CISMeF
 * Ignore automatiquement les phrases complexes (> 4 mots ou contenant des parenthèses/virgules)
 * et active un coupe-circuit (circuit-breaker) temporaire en cas de timeout réseau.
 */
export async function searchHetopMesh(term: string): Promise<MeshDetails | null> {
  const creds = getHetopCredentials();
  if (!creds || !term || term.trim().length < 2) return null;

  // Coupe-circuit actif si le serveur HeTOP vient de timeout récemment
  if (Date.now() < hetopCooldownUntil) {
    return null;
  }

  const cleanTerm = term.trim();
  // HeTOP est un thésaurus terminologique : ne jamais lui envoyer une phrase entière ou une chaîne annotée avec parenthèses
  const wordCount = cleanTerm.split(/\s+/).length;
  if (wordCount > 4 || /[(),;:/]/.test(cleanTerm) || /\b(?:ou|or|et|and)\b/i.test(cleanTerm)) {
    return null;
  }

  const cacheKey = cleanTerm.toLowerCase();
  if (hetopTermCache.has(cacheKey)) {
    return hetopTermCache.get(cacheKey)!;
  }

  const existingInFlight = hetopInFlightRequests.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const requestEpoch = hetopCacheEpoch;
  const requestPromise: Promise<MeshDetails | null> = (async () => {
    try {
      const authHeader = encodeBasicAuthUtf8(creds.username, creds.password);
      const url = `/api/hetop/searchConcepts/${encodeURIComponent(cleanTerm)}/fr/*`;

      const res = await fetch(url, {
        headers: {
          'Authorization': authHeader,
          'Accept': 'application/json'
        },
        signal: AbortSignal.timeout(HETOP_SEARCH_TIMEOUT_MS)
      });

      if (!res.ok) {
        if (
          requestEpoch === hetopCacheEpoch &&
          (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500)
        ) {
          hetopCooldownUntil = Date.now() + HETOP_COOLDOWN_MS;
          consecutiveHetopNetworkFailures = 0;
        }
        return null;
      }

      if (requestEpoch === hetopCacheEpoch) {
        consecutiveHetopNetworkFailures = 0;
      }

      const data = (await res.json()) as HetopSearchResponse;

      if (!data || !data.concepts || !Array.isArray(data.concepts) || data.concepts.length === 0) {
        if (requestEpoch === hetopCacheEpoch) {
          setBoundedHetopCache(cacheKey, null);
        }
        return null;
      }

      // Recherche en priorité d'un concept MeSH avec code Dxxxxx
      const meshConcept = data.concepts.find((c: HetopConceptRaw) =>
        c.terminology === 'MeSH' ||
        (c.code && /^D\d+/.test(c.code)) ||
        (c.conceptType && c.conceptType.includes('MESH'))
      ) || data.concepts[0];

      const meshCode = meshConcept.code || meshConcept.cismefId?.replace('MSH_', '') || 'D-HETOP';

      const rawLabel = meshConcept.preferredLabelEn || meshConcept.englishLabel || meshConcept.preferredLabel || cleanTerm;
      const titleCased = rawLabel.length > 2 && rawLabel === rawLabel.toUpperCase()
        ? rawLabel.replace(/\w\S*/g, (txt: string) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase())
        : rawLabel;

      const details: MeshDetails = {
        descriptor: titleCased,
        meshId: meshCode,
        entryTerms: meshConcept.synonyms
          ? [titleCased.toLowerCase(), ...meshConcept.synonyms.map((s: string) => s.toLowerCase()).slice(0, 5)]
          : [titleCased.toLowerCase()]
      };

      if (requestEpoch === hetopCacheEpoch) {
        setBoundedHetopCache(cacheKey, details);
      }
      return details;
    } catch {
      // N'arme le coupe-circuit de 60 s qu'après 2 échecs réseau/timeout consécutifs
      if (requestEpoch === hetopCacheEpoch) {
        consecutiveHetopNetworkFailures += 1;
        if (consecutiveHetopNetworkFailures >= HETOP_CONSECUTIVE_NETWORK_FAILURES_THRESHOLD) {
          hetopCooldownUntil = Date.now() + HETOP_COOLDOWN_MS;
          consecutiveHetopNetworkFailures = 0;
        }
      }
      return null;
    }
  })().finally(() => {
    if (hetopInFlightRequests.get(cacheKey) === requestPromise) {
      hetopInFlightRequests.delete(cacheKey);
    }
  });

  hetopInFlightRequests.set(cacheKey, requestPromise);
  return requestPromise;
}
