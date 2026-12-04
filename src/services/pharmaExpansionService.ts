/**
 * Service déterministe d'expansion pharmacologique par classe MeSH -> DCI commercialisées en France (ANSM/BDPM).
 * Charge le snapshot officiel `src/data/bdpm-mesh-inn-index.json` paresseusement via `import()` dynamique
 * (chunk Vite dédié, coût nul sur le bundle initial) avec cache mémoire singleton.
 */

export type PharmaClassType =
  | 'pharmacological_action'
  | 'chemical_tree'
  | 'cytokine_target_inhibitors';

export type PharmaMarketedStatus = 'monotherapy' | 'combination_only';

export interface PharmaInnEntry {
  readonly inn: string;
  readonly marketedStatus: PharmaMarketedStatus;
  readonly atc5: readonly string[];
  readonly aliases: readonly string[];
}

export interface PharmaIndexSourcesMeta {
  readonly bdpm?: {
    readonly url?: string;
    readonly files?: readonly string[];
  };
  readonly ansSmtAtc?: {
    readonly terminologyId?: string;
    readonly version?: string;
    readonly publishedDate?: string;
  };
  readonly ansSmtSms?: {
    readonly terminologyId?: string;
    readonly version?: string;
    readonly publishedDate?: string;
  };
  readonly nlmMesh?: {
    readonly year?: number;
    readonly url?: string;
    readonly files?: readonly string[];
  };
}

export interface PharmaClassLookupResult {
  readonly meshUi: string;
  readonly meshLabel: string;
  readonly classType: PharmaClassType;
  readonly atcCodes: readonly string[];
  readonly molecules: readonly PharmaInnEntry[];
  readonly isCytokineTarget: boolean;
  readonly generatedAt: string;
  readonly freshnessMonth: string;
  readonly sources: PharmaIndexSourcesMeta;
}

export interface PharmaIndexArtifact {
  readonly schemaVersion: number;
  readonly scope: string;
  readonly generatedAt: string;
  readonly freshnessMonth: string;
  readonly sources: PharmaIndexSourcesMeta;
  readonly classes: Readonly<Record<string, PharmaRawClassEntry>>;
}

interface PharmaRawMoleculeEntry {
  readonly inn: string;
  readonly status: string;
  readonly atc5?: readonly string[];
  readonly aliases?: readonly string[];
}

interface PharmaRawClassEntry {
  readonly meshUi: string;
  readonly meshLabel: string;
  readonly classType: string;
  readonly atc4?: readonly string[];
  readonly molecules: readonly PharmaRawMoleculeEntry[];
}

export interface PharmaDisplayContext {
  readonly approach?: 'pico' | 'peco';
  readonly axisText?: string;
  readonly descriptorQualifiers?: readonly string[];
}

const VALID_MESH_UI_RE = /^D\d{6,}$/i;
const INHIBITORY_INTENT_RE =
  /\b(?:anti[-\s]?(?:il|interleukin|tnf|cytokine)|inhibit\w*|antagonist\w*|bloc\w*|block\w*|biolog\w*|bioth[eé]rap\w*|anticorps\s+monoclon\w*|monoclonal\s+antibod\w*)/i;
const INHIBITORY_SUBHEADING_RE = /antagonists\s*(?:&|and)\s*inhibitors/i;

export const PUBMED_GET_URL_MAX_ENCODED_LENGTH = 3800;
export const PHARMA_SNAPSHOT_STALE_THRESHOLD_DAYS = 90;

let cachedArtifact: PharmaIndexArtifact | null = null;
let cachedArtifactPromise: Promise<PharmaIndexArtifact> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeClassType(raw: string): PharmaClassType {
  if (raw === 'chemical_tree' || raw === 'cytokine_target_inhibitors') {
    return raw;
  }
  return 'pharmacological_action';
}

function normalizeMarketedStatus(raw: string): PharmaMarketedStatus {
  return raw === 'combination_only' ? 'combination_only' : 'monotherapy';
}

function normalizeArtifact(rawModule: unknown): PharmaIndexArtifact {
  const payload =
    isRecord(rawModule) && 'default' in rawModule && isRecord(rawModule.default)
      ? rawModule.default
      : rawModule;

  if (!isRecord(payload) || !isRecord(payload.classes)) {
    throw new Error('Invalid BDPM-MeSH pharmacological index artifact structure.');
  }

  return payload as unknown as PharmaIndexArtifact;
}

/**
 * Charge l'index BDPM x MeSH de manière paresseuse dans un chunk séparé avec cache singleton.
 */
export async function loadPharmaIndex(): Promise<PharmaIndexArtifact> {
  if (cachedArtifact) {
    return cachedArtifact;
  }
  if (!cachedArtifactPromise) {
    cachedArtifactPromise = import('../data/bdpm-mesh-inn-index.json')
      .then((mod) => {
        const parsed = normalizeArtifact(mod);
        cachedArtifact = parsed;
        return parsed;
      })
      .catch((err: unknown) => {
        cachedArtifactPromise = null;
        throw err;
      });
  }
  return await cachedArtifactPromise;
}

/**
 * Réinitialise le cache mémoire (utilitaire de tests unitaires).
 */
export function resetPharmaIndexCacheForTests(): void {
  cachedArtifact = null;
  cachedArtifactPromise = null;
}

/**
 * Normalise un identifiant MeSH vers la forme canonique `Dxxxxxx` ou renvoie `null`.
 */
export function normalizeMeshUiKey(meshId: string | undefined | null): string | null {
  const clean = (meshId || '').trim().toUpperCase();
  if (!clean || !VALID_MESH_UI_RE.test(clean)) {
    return null;
  }
  return clean;
}

/**
 * Lookup pur synchrone dans un snapshot déjà chargé.
 */
export function lookupPharmaClassByMeshIdSync(
  artifact: PharmaIndexArtifact,
  meshId: string
): PharmaClassLookupResult | null {
  const key = normalizeMeshUiKey(meshId);
  if (!key) return null;

  const raw = artifact.classes[key];
  if (!raw || !Array.isArray(raw.molecules) || raw.molecules.length === 0) {
    return null;
  }

  const classType = normalizeClassType(raw.classType);
  const molecules: PharmaInnEntry[] = raw.molecules
    .filter((m) => typeof m?.inn === 'string' && m.inn.trim().length > 0)
    .map((m) => ({
      inn: m.inn.trim().toLowerCase(),
      marketedStatus: normalizeMarketedStatus(m.status),
      atc5: Array.isArray(m.atc5) ? [...m.atc5] : [],
      aliases: Array.isArray(m.aliases)
        ? (m.aliases as readonly unknown[])
            .filter((a: unknown): a is string => typeof a === 'string')
            .map((a: string) => a.trim().toLowerCase())
            .filter(Boolean)
        : []
    }));

  if (molecules.length === 0) {
    return null;
  }

  return {
    meshUi: raw.meshUi || key,
    meshLabel: raw.meshLabel || key,
    classType,
    atcCodes: Array.isArray(raw.atc4) ? [...raw.atc4] : [],
    molecules,
    isCytokineTarget: classType === 'cytokine_target_inhibitors',
    generatedAt: artifact.generatedAt || '',
    freshnessMonth: artifact.freshnessMonth || (artifact.generatedAt || '').slice(0, 7),
    sources: artifact.sources || {}
  };
}

/**
 * Lookup asynchrone (charge paresseusement le JSON au premier appel).
 */
export async function lookupPharmaClassByMeshId(
  meshId: string
): Promise<PharmaClassLookupResult | null> {
  if (!normalizeMeshUiKey(meshId)) {
    return null;
  }
  const artifact = await loadPharmaIndex();
  return lookupPharmaClassByMeshIdSync(artifact, meshId);
}

/**
 * Recherche toutes les classes pharmacologiques correspondant à une liste de descripteurs d'un axe.
 */
export async function lookupPharmaClassesForDescriptors(
  descriptors: ReadonlyArray<{ readonly meshId: string; readonly descriptor?: string }>
): Promise<readonly PharmaClassLookupResult[]> {
  const validIds: string[] = [];
  const seen = new Set<string>();
  for (const desc of descriptors) {
    const key = normalizeMeshUiKey(desc.meshId);
    if (key && !seen.has(key)) {
      seen.add(key);
      validIds.push(key);
    }
  }
  if (validIds.length === 0) {
    return [];
  }

  const artifact = await loadPharmaIndex();
  const matches: PharmaClassLookupResult[] = [];
  for (const key of validIds) {
    const found = lookupPharmaClassByMeshIdSync(artifact, key);
    if (found) {
      matches.push(found);
    }
  }
  return matches;
}

/**
 * Garde-fou d'affichage pour les cibles cytokines (`classType === 'cytokine_target_inhibitors'`).
 * - Pour une classe pharmacologique classique (`pharmacological_action` / `chemical_tree`) : toujours éligible.
 * - Pour une cible cytokine (ex. `Interleukin-17`, `Interleukin-23`) : proposé uniquement si
 *   `approach === 'pico'` OU si le texte d'axe / les qualificateurs indiquent une intention inhibitrice
 *   (évite un faux positif en PECO lorsqu'on étudie un biomarqueur endogène comme exposition).
 */
export function shouldOfferPharmaExpansionForClass(
  entry: Pick<PharmaClassLookupResult, 'classType'>,
  context?: PharmaDisplayContext
): boolean {
  if (entry.classType !== 'cytokine_target_inhibitors') {
    return true;
  }
  if (context?.approach === 'pico') {
    return true;
  }
  const text = (context?.axisText || '').trim();
  if (text && INHIBITORY_INTENT_RE.test(text)) {
    return true;
  }
  const qualifiers = context?.descriptorQualifiers ?? [];
  if (qualifiers.some((q) => INHIBITORY_SUBHEADING_RE.test(q))) {
    return true;
  }
  return false;
}

/**
 * Déplie une molécule en ses termes de recherche exacts (`[inn, ...aliases]`).
 */
export function expandMoleculeSearchTerms(
  molecule: Pick<PharmaInnEntry, 'inn' | 'aliases'>
): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const clean = raw.trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };
  add(molecule.inn);
  for (const alias of molecule.aliases) {
    add(alias);
  }
  return out;
}

/**
 * Vérifie si un terme libre correspond à une DCI connue (ou à l'un de ses alias officiels)
 * au sein d'une classe pharmacologique ANSM/BDPM.
 */
export function matchTermToPharmaClassMolecule(
  cls: Pick<PharmaClassLookupResult, 'molecules'>,
  rawTerm: string
): PharmaInnEntry | null {
  const norm = rawTerm.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!norm) return null;
  for (const mol of cls.molecules) {
    if (mol.inn === norm || mol.aliases.includes(norm)) {
      return mol;
    }
  }
  return null;
}

/**
 * Formate la fraîcheur du snapshot au format `MM/AAAA` (ex. `12/2026`).
 */
export function formatPharmaFreshnessMonth(
  generatedAt: string,
  freshnessMonth?: string
): string {
  const source = (freshnessMonth || generatedAt || '').trim();
  const match = /^(\d{4})-(\d{2})/.exec(source);
  if (match) {
    return `${match[2]}/${match[1]}`;
  }
  return source || '—';
}

/**
 * Calcule l'âge en jours d'un snapshot ISO 8601 (`generatedAt`).
 */
export function getPharmaSnapshotAgeDays(
  generatedAt: string,
  now: Date = new Date()
): number | null {
  if (!generatedAt) return null;
  const parsedMs = Date.parse(generatedAt);
  if (!Number.isFinite(parsedMs)) return null;
  const diffMs = now.getTime() - parsedMs;
  return Math.max(0, Math.floor(diffMs / 86_400_000));
}

/**
 * Indique si le snapshot ANSM/BDPM dépasse le seuil d'avertissement de fraîcheur (> 90 jours par défaut).
 */
export function isPharmaSnapshotStale(
  generatedAt: string,
  thresholdDays: number = PHARMA_SNAPSHOT_STALE_THRESHOLD_DAYS,
  now: Date = new Date()
): boolean {
  const age = getPharmaSnapshotAgeDays(generatedAt, now);
  return age !== null && age > thresholdDays;
}

/**
 * Garde-fou HTTP GET pour les liens directs `https://pubmed.ncbi.nlm.nih.gov/?term=...`
 * (évite la troncature / erreur 414 lorsque l'expansion pharmacologique allonge l'équation).
 */
export function isPubMedGetUrlTooLong(
  pubmedQuery: string,
  maxEncodedLength: number = PUBMED_GET_URL_MAX_ENCODED_LENGTH
): boolean {
  if (!pubmedQuery) return false;
  return encodeURIComponent(pubmedQuery).length > maxEncodedLength;
}
