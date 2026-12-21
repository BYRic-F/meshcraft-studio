import type { MeshDetails } from './rustEngineService';
import { notifyHetopCacheInvalidators } from './pubmedApi';
import { inspectResponseForAuthInvalidation } from './authService';
import {
  isHetopSecretConfigured,
  purgeLegacyClientSecrets,
  setCachedSecretsStatus,
  testSecret
} from './secretsService';

/**
 * Service d'intégration officiel HeTOP (Health Terminology / Ontology Portal)
 * Développé par le Département de Santé Numérique (DéSaN) du CHU de Rouen / CISMeF & Inserm.
 *
 * Lot 3 (zéro-egress) :
 * - Aucune lecture ni écriture d'identifiants HeTOP dans `localStorage` ou `sessionStorage`.
 * - Les requêtes `/api/hetop/*` et `/api/secrets/hetop/test` n'envoient aucun header `Authorization` ;
 *   les identifiants Basic Auth sont déchiffrés et injectés exclusivement côté Cloudflare Pages Functions.
 */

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

/**
 * Aucun identifiant HeTOP n'est stocké côté client.
 */
export function getHetopCredentials(): HetopCredentials | null {
  return null;
}

/**
 * Met à jour uniquement le statut booléen local de disponibilité HeTOP (sans jamais stocker de secret).
 */
export function setHetopConfiguredStatus(configured: boolean): void {
  resetHetopCircuitBreaker();
  setCachedSecretsStatus({
    hetop: configured
      ? { configured: true, isValidated: false, validatedAt: null, hint: '••••', updatedAt: Date.now() }
      : { configured: false, isValidated: false, validatedAt: null, hint: null, updatedAt: null }
  });
}

export function clearHetopCredentials(): void {
  resetHetopCircuitBreaker();
  purgeLegacyClientSecrets();
  setCachedSecretsStatus({
    hetop: { configured: false, isValidated: false, validatedAt: null, hint: null, updatedAt: null }
  });
}

export function isHetopConfigured(): boolean {
  return isHetopSecretConfigured();
}

/**
 * Helper pur d'encodage Basic Auth UTF-8 (conservé pour compatibilité utilitaire/tests ;
 * jamais utilisé pour émettre un header `Authorization` depuis le navigateur).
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
 * Teste la validité des identifiants HeTOP via le serveur (`POST /api/secrets/hetop/test`).
 * Si `user` et `pass` sont omis, teste les identifiants chiffrés enregistrés en base D1.
 */
export async function testHetopConnection(
  user?: string,
  pass?: string
): Promise<{ success: boolean; message: string }> {
  const trimmedUser = user?.trim() || '';
  const trimmedPass = pass?.trim() || '';
  const res = await testSecret(
    'hetop',
    trimmedUser && trimmedPass ? { username: trimmedUser, password: trimmedPass } : undefined
  );
  return {
    success: res.ok,
    message: res.message
  };
}

/**
 * Recherche un descripteur MeSH via le relais serveur `/api/hetop/*` (injection Basic Auth côté serveur).
 * Ignore automatiquement les phrases complexes (> 4 mots ou contenant des parenthèses/virgules)
 * et active un coupe-circuit temporaire en cas de timeout réseau ou d'erreur HTTP.
 */
export async function searchHetopMesh(term: string): Promise<MeshDetails | null> {
  if (!isHetopConfigured() || !term || term.trim().length < 2) return null;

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
      const url = `/api/hetop/searchConcepts/${encodeURIComponent(cleanTerm)}/fr/*`;

      const res = await fetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json'
        },
        signal: AbortSignal.timeout(HETOP_SEARCH_TIMEOUT_MS)
      });

      inspectResponseForAuthInvalidation(res);

      if (!res.ok) {
        if (
          requestEpoch === hetopCacheEpoch &&
          (res.status === 401 ||
            res.status === 403 ||
            res.status === 422 ||
            res.status === 429 ||
            res.status >= 500)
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
