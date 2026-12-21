import {
  MeshDetails,
  MeshDescriptorItem,
  isIupacOrLabCodeTerm,
  normalizeNlmEntryForTiabRust
} from './rustEngineService';
import { isHetopConfigured, searchHetopMesh } from './hetopService';
import {
  abortableDelay,
  buildNcbiPostBody,
  enqueueNcbiSlot,
  hasNcbiApiKey,
  registerHetopCacheInvalidator
} from './pubmedApi';
import { inspectResponseForAuthInvalidation } from './authService';
import {
  computeBackoffDelayMs,
  isPassiveComparatorConcept,
  isUnrestrictedDemographicConcept
} from './localAiService';
import {
  ConceptGroup,
  ConceptKind,
  StructuredAxis,
  isValidEnglishSearchTerm
} from '../types/structuredQuery';

/**
 * Service de Vérification MeSH Médical — 100 % Officiel (HeTOP / CISMeF -> NCBI Entrez db=mesh)
 *
 * RÈGLE FONDAMENTALE (`GEMINI.md`) :
 * - Zéro dictionnaire en dur, zéro traduction automatique grand public (MyMemory/Wikidata), zéro fenêtrage heuristique.
 * - Chaque concept atomique normalisé par le LLM (`{ conceptFr, conceptEn, synonymsTiab }`) est vérifié
 *   d'abord sur HeTOP (correspondance officielle FR -> MeSH Dxxxxxx), puis validé/enrichi sur NCBI Entrez (`db=mesh`).
 * - Tout concept sans descripteur officiel `Dxxxxxx` validé bascule proprement en texte libre (`Concept-Libre` / `[TiAb]`).
 */

export interface AtomicConceptInput {
  readonly conceptFr?: string;
  readonly conceptEn: string;
  readonly broaderMeshRoot?: string;
  readonly preferBroaderMeshRoot?: boolean;
  readonly kind?: ConceptKind;
  readonly lockedByUser?: boolean;
  readonly synonymsTiab?: readonly string[];
}

export interface OfficialMeshDetails extends MeshDetails {
  readonly resolutionState?: 'mesh' | 'supplementary_concept' | 'free_text';
  readonly scrTerms?: readonly string[];
}

export interface ResolvedConceptGroupResult {
  readonly group: ConceptGroup;
  readonly descriptorMetadata: ReadonlyMap<string, MeshDescriptorItem>;
  readonly unresolvedMeshTerms: readonly string[];
  readonly nlmEntryTerms: readonly string[];
  readonly truncationTerms: readonly string[];
  readonly scopeNote?: string;
}

export interface StructuredAxisResolutionResult {
  readonly structuredAxis: StructuredAxis;
  readonly meshDetails: OfficialMeshDetails | null;
  readonly descriptorMetadata: ReadonlyMap<string, MeshDescriptorItem>;
}

function isValidEnglishConceptLabel(term: string): boolean {
  const clean = term.trim();
  if (isValidEnglishSearchTerm(clean)) return true;
  if (/^[^,[\]"*]+,\s*[^,[\]"*]+$/.test(clean)) {
    return isValidEnglishSearchTerm(clean.replace(/,/g, ' ').replace(/\s+/g, ' ').trim());
  }
  return false;
}

function isExclusivelyBranchM(descriptorItems: readonly MeshDescriptorItem[]): boolean {
  if (descriptorItems.length === 0) return false;
  return descriptorItems.every((item) => {
    const trees = item.treeNumbers ?? [];
    return trees.length > 0 && trees.every((tn) => tn.trim().toUpperCase().startsWith('M'));
  });
}

/**
 * Appel HTTP résilient vers NCBI Entrez E-Utilities (`db=mesh`) avec cadencement NLM partagé (`enqueueNcbiSlot`)
 * et Exponential Backoff + Full Jitter sur HTTP 429, 500, 502, 503, 504 et TimeoutError.
 */
function normalizeNcbiProxyUrl(rawUrl: string): string {
  const prefix = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/';
  if (rawUrl.startsWith(prefix)) {
    return `/api/ncbi/${rawUrl.slice(prefix.length)}`;
  }
  return rawUrl;
}

export async function fetchNcbiMeshWithBackoff(
  url: string,
  timeoutMs = 7500,
  maxRetries = 3,
  postParams?: Record<string, string>
): Promise<Response> {
  const normalizedUrl = normalizeNcbiProxyUrl(url);
  const ncbiConfigured = hasNcbiApiKey();
  const minIntervalMs = ncbiConfigured ? 110 : 340;
  const encodedBody = postParams ? buildNcbiPostBody(postParams) : undefined;
  const sep = normalizedUrl.includes('?') ? '&' : '?';
  const candidateGetUrl = encodedBody !== undefined ? `${normalizedUrl}${sep}${encodedBody}` : normalizedUrl;
  const usePost = encodedBody !== undefined && (ncbiConfigured || candidateGetUrl.length >= 1800);
  const targetUrl = usePost ? normalizedUrl : candidateGetUrl;
  const buildInit = (): RequestInit =>
    usePost
      ? {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: encodedBody,
          signal: AbortSignal.timeout(timeoutMs)
        }
      : {
          method: 'GET',
          credentials: 'same-origin',
          signal: AbortSignal.timeout(timeoutMs)
        };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    await enqueueNcbiSlot(minIntervalMs);

    try {
      const response = await fetch(targetUrl, buildInit());
      const authInvalidated = inspectResponseForAuthInvalidation(response);
      if (authInvalidated) {
        return response;
      }
      if (
        response.status === 429 ||
        response.status === 500 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504
      ) {
        if (attempt < maxRetries) {
          const retryAfterHeader = response.headers.get('retry-after');
          const retryAfterSec = retryAfterHeader ? parseInt(retryAfterHeader, 10) : NaN;
          const waitMs = !Number.isNaN(retryAfterSec) && retryAfterSec > 0
            ? Math.min(30_000, retryAfterSec * 1000)
            : computeBackoffDelayMs(attempt, 1200, 15000);
          await abortableDelay(waitMs);
          continue;
        }
      }
      return response;
    } catch (error) {
      if (attempt < maxRetries) {
        await abortableDelay(computeBackoffDelayMs(attempt, 1000, 10000));
        continue;
      }
      throw error;
    }
  }

  return fetch(targetUrl, buildInit());
}

interface RawEntrezIdxLink {
  readonly parent?: string;
  readonly treenum?: string;
  readonly children?: readonly string[];
}

interface RawEntrezSummaryItem {
  readonly uid?: string;
  readonly ds_recordtype?: string;
  readonly ds_meshui?: string;
  readonly ds_meshterms?: readonly string[];
  readonly ds_subheading?: readonly string[];
  readonly ds_scopenote?: string;
  readonly ds_idxlinks?: readonly RawEntrezIdxLink[];
  readonly ds_treenum?: readonly string[];
  readonly treenumberlist?: readonly string[];
  readonly treeNumbers?: readonly string[];
}

/**
 * Extrait la liste officielle des Tree Numbers NLM (`TreeNumberList` / `ds_idxlinks[].treenum`)
 * depuis un enregistrement `esummary` (`db=mesh`).
 */
export function extractTreeNumbersFromEntrezItem(item: RawEntrezSummaryItem): string[] {
  const trees = new Set<string>();

  if (Array.isArray(item.ds_idxlinks)) {
    for (const link of item.ds_idxlinks) {
      if (link && typeof link.treenum === 'string' && link.treenum.trim()) {
        trees.add(link.treenum.trim().toUpperCase());
      }
    }
  }

  const directArrays = [item.ds_treenum, item.treenumberlist, item.treeNumbers];
  for (const arr of directArrays) {
    if (Array.isArray(arr)) {
      for (const t of arr) {
        if (typeof t === 'string' && t.trim()) {
          trees.add(t.trim().toUpperCase());
        }
      }
    }
  }

  return Array.from(trees);
}

const OUTCOME_ALLOWED_TREE_BRANCHES: readonly string[] = [
  'C',
  'D23.101',
  'E01.370.225',
  'E01.370.600',
  'E01.789',
  'E02.760.169',
  'F01',
  'F02',
  'F03',
  'G07.700',
  'I01.800',
  'N02.421.585',
  'N06.850.505.400'
];

function matchesTreeBranch(treeNumber: string, branch: string): boolean {
  if (branch.length === 1) {
    return treeNumber.startsWith(branch);
  }
  return treeNumber === branch || treeNumber.startsWith(`${branch}.`);
}

/**
 * FILTRAGE ONTOLOGIQUE PAR TREE NUMBER (CATÉGORIE MeSH NLM) :
 * - Axe O (`PathologyOutcome`) : maladies (`C`), biomarqueurs (`D23.101`), biologie/tests diagnostiques
 *   cliniques (`E01.370.225`, `E01.789`), examen clinique (`E01.370.600`), hospitalisation / durée de séjour
 *   (`E02.760.169`, `N02.421.585`), comportement/cognition/troubles mentaux (`F01`, `F02`, `F03`),
 *   mesures anthropométriques (`G07.700`), mortalité/morbidité (`N06.850.505.400`), qualité de vie (`I01.800`).
 * - Axes I & C (Intervention / Comparateur) : produits chimiques/médicaments (`D`), techniques/procédures (`E`),
 *   psychothérapie / thérapies comportementales (`F04`), soins de santé (`N`), enseignement (`I02`),
 *   phénomènes physiologiques/nutritionnels (`G07`), produits biologiques/sanguins et cellulaires (`A15`, `A11`).
 * - Axe P (Population) : maladies (`C`), troubles mentaux (`F03`), grossesse / reproduction (`G08`),
 *   groupes nommés (`M`), établissements (`N02`), disciplines (`H01`), phénomènes physiologiques (`G07`).
 */
export function isValidTreeNumberForAxis(
  treeNumbers: readonly string[],
  targetAxis?: 'P' | 'I' | 'C' | 'O' | 'NOT'
): boolean {
  if (!targetAxis || targetAxis === 'NOT') return true;
  if (!treeNumbers || treeNumbers.length === 0) return false;

  const normalized = treeNumbers.map((t) => t.trim().toUpperCase());

  if (targetAxis === 'O') {
    return normalized.some((tree) =>
      OUTCOME_ALLOWED_TREE_BRANCHES.some((branch) => matchesTreeBranch(tree, branch))
    );
  }

  if (targetAxis === 'I' || targetAxis === 'C') {
    return normalized.some(
      (t) =>
        t.startsWith('D') ||
        t.startsWith('E') ||
        t.startsWith('N') ||
        t.startsWith('I02') ||
        t.startsWith('G07') ||
        matchesTreeBranch(t, 'F04') ||
        matchesTreeBranch(t, 'A15') ||
        matchesTreeBranch(t, 'A11')
    );
  }

  if (targetAxis === 'P') {
    return normalized.some(
      (t) =>
        t.startsWith('C') ||
        t.startsWith('F03') ||
        t.startsWith('M') ||
        t.startsWith('N02') ||
        t.startsWith('H01') ||
        t.startsWith('G07') ||
        matchesTreeBranch(t, 'G08')
    );
  }

  return true;
}

const RE_PHARMA_LAB_CODE_2DIGIT = /^[a-z]{2,4}[-\s]?\d{2}$/i;

/**
 * Filtre strictement réservé aux synonymes NLM de substances pharmacologiques / SCR (`ds_meshterms`) :
 * rejette les codes labo courts à 2 chiffres (`sr-38`, `sr38`, `ru 48`) sans impacter les termes
 * cliniques d'autres axes (`covid-19`, `il-17`, `cd20`, `t2dm`, `b12`).
 */
export function isShortPharmaLabCode(term: string): boolean {
  return RE_PHARMA_LAB_CODE_2DIGIT.test((term || '').trim());
}

/**
 * Détecte un repli `broaderMeshRoot` trop générique (racine MeSH de profondeur <= 1, ex. `E01`, `C06`, `C08`, `D27`).
 * N'évalue que les `treeNumbers` valides pour `targetAxis` et renvoie `false` si aucun arbre valide n'est présent.
 */
export function isTooBroadFallbackTree(
  treeNumbers: readonly string[] | undefined,
  targetAxis?: 'P' | 'I' | 'C' | 'O' | 'NOT'
): boolean {
  if (!treeNumbers || treeNumbers.length === 0) return false;
  const validTrees = treeNumbers
    .map((t) => t.trim().toUpperCase())
    .filter((t) => t.length > 0 && isValidTreeNumberForAxis([t], targetAxis));
  return validTrees.length > 0 && validTrees.every((t) => t.split('.').length <= 1);
}

/**
 * Élimine les descripteurs ancêtres redondants au sein d'un même concept clinique :
 * puisque `[Mesh]` inclut déjà les descendants par explosion hiérarchique NLM,
 * un descripteur B est supprimé si un descripteur distinct A possède au moins un Tree Number
 * descendant direct de B (`tA.startsWith(tB + '.')`) sans cycle inverse.
 */
export function pruneSubsumedAncestorDescriptors(
  descriptors: readonly MeshDescriptorItem[]
): MeshDescriptorItem[] {
  if (descriptors.length <= 1) {
    return [...descriptors];
  }

  const normalizedTreesByIdx = descriptors.map((item) =>
    (item.treeNumbers || [])
      .map((t) => t.trim().toUpperCase())
      .filter(Boolean)
  );

  const isStrictDescendant = (childIdx: number, ancestorIdx: number): boolean => {
    const childTrees = normalizedTreesByIdx[childIdx];
    const ancestorTrees = normalizedTreesByIdx[ancestorIdx];
    if (childTrees.length === 0 || ancestorTrees.length === 0) return false;
    return ancestorTrees.some((tAnc) =>
      childTrees.some((tChild) => tChild.startsWith(`${tAnc}.`))
    );
  };

  return descriptors.filter((candidate, idxB) => {
    if (normalizedTreesByIdx[idxB].length === 0) return true;

    const hasMoreSpecificDescendant = descriptors.some((other, idxA) => {
      if (idxA === idxB) return false;
      const sameId =
        Boolean(other.meshId && candidate.meshId) &&
        other.meshId.toUpperCase() === candidate.meshId.toUpperCase();
      const sameTitle =
        other.descriptor.trim().toLowerCase() === candidate.descriptor.trim().toLowerCase();
      if (sameId || sameTitle) return false;

      return isStrictDescendant(idxA, idxB) && !isStrictDescendant(idxB, idxA);
    });

    return !hasMoreSpecificDescendant;
  });
}

/**
 * Détermine dynamiquement si un descripteur NLM est une substance pharmacologique individuelle (DCI/INN)
 * par inspection de ses `ds_subheading` officiels (`pharmacology` / `pharmacokinetics`)
 * et absence de marqueur morphologique de classe plurielle (`Agents`, `Inhibitors`, `Antagonists`, etc.).
 */
export function isNlmPharmacologicalSubstance(
  descriptorTitle: string,
  allowedSubheadings: readonly string[]
): boolean {
  const hasPharmacology = allowedSubheadings.some((sh) => {
    const low = sh.trim().toLowerCase();
    return low === 'pharmacology' || low === 'pharmacokinetics' || low === 'agonists' || low === 'antagonists & inhibitors';
  });
  if (!hasPharmacology) return false;

  const isPluralClassHeading = /\b(?:agents|drugs|inhibitors|antagonists|agonists|blockers|stimulants|depressants|therapeutics|preparations|compounds|derivatives|hormones|antibiotics|analgesics|anesthetics|vaccines|proteins|receptors|enzymes)\b/i.test(
    descriptorTitle
  );
  return !isPluralClassHeading;
}

function normalizeText(str: string): string {
  if (!str) return '';
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatTitleCase(str: string): string {
  if (!str) return '';
  return str
    .replace(/\b([a-z])/g, (match) => match.toUpperCase())
    .replace(/\b(And|Or|For|With|Of|In|At|By|To|The)\b/g, (match) => match.toLowerCase());
}

/**
 * Dérive les troncatures conformes aux normes BiUM/NLM (>= 5 caractères) en respectant
 * les suffixes dérivationnels (`-ism` -> `...is*`, `-ian` -> `...ian*`).
 */
export function deriveTruncationTerms(terms: string[]): string[] {
  const result = new Set<string>();

  const addStem = (stem: string) => {
    if (stem.length >= 5) {
      result.add(`${stem}*`);
    }
  };

  for (const raw of terms) {
    const clean = raw.trim().toLowerCase();
    if (!/^[a-z]{5,25}$/.test(clean)) continue;

    if (clean.length >= 8 && (clean.endsWith('ism') || clean.endsWith('isms'))) {
      addStem(clean.endsWith('isms') ? clean.slice(0, -2) : clean.slice(0, -1));
    } else if (clean.length >= 8 && (clean.endsWith('ian') || clean.endsWith('ians'))) {
      addStem(clean.endsWith('ians') ? clean.slice(0, -1) : clean);
    } else if (clean.endsWith('ing')) {
      addStem(clean);
      if (clean.length >= 9) addStem(clean.slice(0, -3));
    } else if (clean.endsWith('ity')) {
      addStem(clean.slice(0, -3));
    } else if (clean.endsWith('tion')) {
      addStem(clean.slice(0, -4));
    } else if (clean.endsWith('ectomy')) {
      addStem(clean.slice(0, -6));
    } else if (clean.endsWith('ic') || clean.endsWith('al')) {
      addStem(clean.slice(0, -2));
    } else {
      addStem(clean);
    }
  }

  return Array.from(result);
}

const MAX_MESH_CACHE_ENTRIES = 5000;
const nlmLookupCache = new Map<string, OfficialMeshDetails | null>();
const structuredAxisCache = new Map<string, StructuredAxisResolutionResult>();

function setBoundedMeshCache<V>(cache: Map<string, V>, key: string, value: V): void {
  if (!cache.has(key) && cache.size >= MAX_MESH_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

function cloneStructuredAxisResult(res: StructuredAxisResolutionResult): StructuredAxisResolutionResult {
  const clonedMeta = new Map<string, MeshDescriptorItem>();
  for (const [k, item] of res.descriptorMetadata.entries()) {
    clonedMeta.set(k, {
      ...item,
      ...(item.qualifiers ? { qualifiers: [...item.qualifiers] } : {}),
      ...(item.allowedSubheadings ? { allowedSubheadings: [...item.allowedSubheadings] } : {}),
      ...(item.treeNumbers ? { treeNumbers: [...item.treeNumbers] } : {})
    });
  }
  const clonedDetails: OfficialMeshDetails | null = res.meshDetails
    ? {
        ...res.meshDetails,
        entryTerms: [...res.meshDetails.entryTerms],
        ...(res.meshDetails.descriptors
          ? {
              descriptors: res.meshDetails.descriptors.map((d) => ({
                ...d,
                ...(d.qualifiers ? { qualifiers: [...d.qualifiers] } : {}),
                ...(d.allowedSubheadings ? { allowedSubheadings: [...d.allowedSubheadings] } : {}),
                ...(d.treeNumbers ? { treeNumbers: [...d.treeNumbers] } : {})
              }))
            }
          : {}),
        ...(res.meshDetails.truncationTerms ? { truncationTerms: [...res.meshDetails.truncationTerms] } : {}),
        ...(res.meshDetails.allowedSubheadings
          ? { allowedSubheadings: [...res.meshDetails.allowedSubheadings] }
          : {}),
        ...(res.meshDetails.treeNumbers ? { treeNumbers: [...res.meshDetails.treeNumbers] } : {}),
        ...(res.meshDetails.scrTerms ? { scrTerms: [...res.meshDetails.scrTerms] } : {}),
        ...(res.meshDetails.unresolvedMeshTerms
          ? { unresolvedMeshTerms: [...res.meshDetails.unresolvedMeshTerms] }
          : {})
      }
    : null;

  return {
    structuredAxis: {
      ...res.structuredAxis,
      groups: res.structuredAxis.groups.map((g) => ({
        ...g,
        meshDescriptors: [...g.meshDescriptors],
        scrTerms: [...g.scrTerms],
        freeTermsEn: [...g.freeTermsEn]
      }))
    },
    meshDetails: clonedDetails,
    descriptorMetadata: clonedMeta
  };
}

/**
 * Réinitialise les caches locaux de résolution MeSH (utile pour les tests unitaires et changements d'identifiants HeTOP).
 */
export function clearMeshResolutionCaches(): void {
  nlmLookupCache.clear();
  structuredAxisCache.clear();
}

registerHetopCacheInvalidator(clearMeshResolutionCaches);

/**
 * Interroge en direct l'API officielle NCBI Entrez E-Utilities (`db=mesh`) avec Exponential Backoff.
 * Extrait :
 * - `descriptor` + `meshId` (`Dxxxxxx`), ou à défaut un Supplementary Concept Record (`Cxxxxxx` / `resolutionState: 'supplementary_concept'`)
 * - `entryTerms` (`ds_meshterms`) / `scrTerms`
 * - `allowedSubheadings` (`ds_subheading`)
 * - `isPharmacologicalSubstance` (`ds_subheading.includes('pharmacology')`)
 * - Co-descripteurs syndromiques NLM lorsque la requête cible une entité nosologique dérivée (`-ism`/`-ian`).
 */
export async function fetchEntrezMeshDescriptor(
  term: string,
  targetAxis?: 'P' | 'I' | 'C' | 'O' | 'NOT'
): Promise<OfficialMeshDetails | null> {
  if (!term || term.trim().length < 2) return null;
  const clean = term.trim();
  const cacheKey = `${clean.toLowerCase()}__${targetAxis || 'ANY'}`;

  if (nlmLookupCache.has(cacheKey)) {
    return nlmLookupCache.get(cacheKey)!;
  }

  try {
    const isMeshUiCode = /^[DC]\d{6,9}$/i.test(clean);
    let idlist: string[] = [];

    // 1. Recherche directe par identifiant MeSH Unique ID (Dxxxxxx/Cxxxxxx) ou par [MeSH Terms] (POST body)
    const firstQueryTerm = isMeshUiCode ? `"${clean}"[All Fields]` : `"${clean}"[MeSH Terms]`;
    const esearchBaseUrl = '/api/ncbi/esearch.fcgi';
    const esummaryBaseUrl = '/api/ncbi/esummary.fcgi';

    let hadHttpFailure = false;
    let res = await fetchNcbiMeshWithBackoff(esearchBaseUrl, 7500, 3, {
      db: 'mesh',
      term: firstQueryTerm
    });
    if (!res.ok) hadHttpFailure = true;
    let data = res.ok ? await res.json() : null;
    idlist = data?.esearchresult?.idlist || [];

    // 2. Recherche d'expression exacte dans tous les champs MeSH ([All Fields])
    if (idlist.length === 0 && !isMeshUiCode) {
      res = await fetchNcbiMeshWithBackoff(esearchBaseUrl, 7500, 3, {
        db: 'mesh',
        term: `"${clean}"[All Fields]`
      });
      if (!res.ok) hadHttpFailure = true;
      data = res.ok ? await res.json() : null;
      idlist = data?.esearchresult?.idlist || [];
    }

    // 3. Recherche large par terme médical
    if (idlist.length === 0) {
      res = await fetchNcbiMeshWithBackoff(esearchBaseUrl, 7500, 3, {
        db: 'mesh',
        term: clean
      });
      if (!res.ok) hadHttpFailure = true;
      data = res.ok ? await res.json() : null;
      idlist = data?.esearchresult?.idlist || [];
    }

    if (idlist.length === 0) {
      // Ne jamais mémoriser null après un échec HTTP/réseau transitoire (429/503)
      if (!hadHttpFailure) {
        setBoundedMeshCache(nlmLookupCache, cacheKey, null);
      }
      return null;
    }

    // 4. Récupération groupée des résumés NLM (`esummary.fcgi` en POST)
    const summaryIds = idlist.slice(0, 8).join(',');
    const sumRes = await fetchNcbiMeshWithBackoff(esummaryBaseUrl, 7500, 3, {
      db: 'mesh',
      id: summaryIds
    });
    if (!sumRes.ok) return null;

    const sumData = await sumRes.json();
    const resultObj: Record<string, RawEntrezSummaryItem> = sumData?.result || {};

    let bestItem: RawEntrezSummaryItem | null = null;
    const lowClean = clean.toLowerCase();

    const validDescriptorItems: RawEntrezSummaryItem[] = [];
    const scrItems: RawEntrezSummaryItem[] = [];

    for (const uid of idlist.slice(0, 8)) {
      const item = resultObj[uid];
      if (!item) continue;
      const recordType = (item.ds_recordtype || '').trim().toLowerCase();
      const meshUiUpper = (item.ds_meshui || '').trim().toUpperCase();
      const isScr =
        recordType === 'scr' ||
        recordType === 'supplementary' ||
        meshUiUpper.startsWith('C');
      const isDescriptor =
        !isScr && (recordType === 'descriptor' || meshUiUpper.startsWith('D'));

      if (isScr) {
        scrItems.push(item);
        continue;
      }
      if (!isDescriptor) continue;

      // FILTRAGE ONTOLOGIQUE PAR TREE NUMBER (Catégorie MeSH officielle)
      const treeNumbers = extractTreeNumbersFromEntrezItem(item);
      if (targetAxis && !isValidTreeNumberForAxis(treeNumbers, targetAxis)) {
        continue;
      }

      validDescriptorItems.push(item);
    }

    const normalizeMatchKey = (value: string): string =>
      value.toLowerCase().replace(/[-\s]+/g, ' ').trim();
    const cleanMatchKey = normalizeMatchKey(clean);

    // 4a. Match exact sur Dxxxxxx ou sur l'intitulé principal ds_meshterms[0]
    for (const item of validDescriptorItems) {
      const terms = (item.ds_meshterms || []).map(normalizeMatchKey);
      if (item.ds_meshui?.toLowerCase() === lowClean || (terms.length > 0 && terms[0] === cleanMatchKey)) {
        bestItem = item;
        break;
      }
    }

    // 4b. Match exact dans les Entry Terms (ds_meshterms)
    if (!bestItem) {
      for (const item of validDescriptorItems) {
        const terms = (item.ds_meshterms || []).map(normalizeMatchKey);
        if (terms.includes(cleanMatchKey)) {
          bestItem = item;
          break;
        }
      }
    }

    // 4c. Si aucun descripteur officiel Dxxxxxx valide ne correspond, tenter un Supplementary Concept Record (SCR Cxxxxxx)
    if (!bestItem && scrItems.length > 0) {
      let bestScrItem: RawEntrezSummaryItem | null = null;

      for (const item of scrItems) {
        const terms = (item.ds_meshterms || []).map(normalizeMatchKey);
        if (item.ds_meshui?.toLowerCase() === lowClean || (terms.length > 0 && terms[0] === cleanMatchKey)) {
          bestScrItem = item;
          break;
        }
      }
      if (!bestScrItem) {
        for (const item of scrItems) {
          const terms = (item.ds_meshterms || []).map(normalizeMatchKey);
          if (terms.includes(cleanMatchKey)) {
            bestScrItem = item;
            break;
          }
        }
      }

      if (bestScrItem) {
        const rawDesc = bestScrItem.ds_meshterms?.[0] || clean;
        const descTitle =
          rawDesc.length > 2 && rawDesc === rawDesc.toUpperCase()
            ? formatTitleCase(rawDesc)
            : rawDesc;
        const scrUi = bestScrItem.ds_meshui || (bestScrItem.uid ? `C${bestScrItem.uid}` : 'Concept-SCR');
        const rawScrTerms = Array.from(
          new Set(
            [...(bestScrItem.ds_meshterms || []), clean]
              .map((t) => t.toLowerCase().trim())
              .filter(
                (t) =>
                  t.length >= 2 &&
                  !isIupacOrLabCodeTerm(t) &&
                  !isShortPharmaLabCode(t) &&
                  isValidEnglishSearchTerm(t)
              )
          )
        );
        const canonicalScr = [rawDesc, clean, ...rawScrTerms]
          .map((t) => (t || '').toLowerCase().trim())
          .find(
            (t) =>
              t.length >= 2 &&
              !isIupacOrLabCodeTerm(t) &&
              !isShortPharmaLabCode(t) &&
              isValidEnglishSearchTerm(t)
          );
        const scrTerms = canonicalScr ? [canonicalScr] : [];

        const scrResult: OfficialMeshDetails = {
          descriptor: descTitle,
          meshId: scrUi,
          entryTerms: rawScrTerms,
          descriptors: [],
          truncationTerms: [],
          scopeNote: bestScrItem.ds_scopenote || '',
          allowedSubheadings: [],
          treeNumbers: [],
          isPharmacologicalSubstance: true,
          resolutionState: 'supplementary_concept',
          scrTerms
        };
        setBoundedMeshCache(nlmLookupCache, cacheKey, scrResult);
        return scrResult;
      }
    }

    if (!bestItem) {
      setBoundedMeshCache(nlmLookupCache, cacheKey, null);
      return null;
    }

    const buildDescriptorItem = (item: RawEntrezSummaryItem): MeshDescriptorItem => {
      const rawDesc = item.ds_meshterms?.[0] || clean;
      const descTitle =
        rawDesc.length > 2 && rawDesc === rawDesc.toUpperCase()
          ? formatTitleCase(rawDesc)
          : rawDesc;
      const meshId = item.ds_meshui || `D${item.uid || ''}`;
      const allowedSubheadings = [...(item.ds_subheading || [])];
      const mergedTrees = new Set<string>(extractTreeNumbersFromEntrezItem(item));
      for (const sibling of validDescriptorItems) {
        if (sibling.ds_meshui && item.ds_meshui && sibling.ds_meshui === item.ds_meshui) {
          for (const tn of extractTreeNumbersFromEntrezItem(sibling)) {
            mergedTrees.add(tn);
          }
        }
      }
      const treeNumbers = Array.from(mergedTrees);
      const isPharma = isNlmPharmacologicalSubstance(descTitle, allowedSubheadings);

      return {
        descriptor: descTitle,
        meshId,
        noExp: false,
        isMajor: false,
        allowedSubheadings,
        treeNumbers,
        isPharmacologicalSubstance: isPharma
      };
    };

    const primaryNode = buildDescriptorItem(bestItem);
    const descriptorNodes: MeshDescriptorItem[] = [primaryNode];
    const combinedRawTerms: string[] = [...(bestItem.ds_meshterms || [])];

    // 4c. Co-descripteur syndromique NLM
    if (!primaryNode.isPharmacologicalSubstance) {
      const derivMatch = lowClean.match(/\b([a-z]{5,}(?:ism|ian))\b/);
      const isSecondaryHeading = primaryNode.descriptor.toLowerCase().includes(', secondary');
      if (derivMatch || isSecondaryHeading) {
        const baseRoot = derivMatch
          ? derivMatch[1].replace(/(?:ism|ian)$/, '')
          : primaryNode.descriptor.split(/[,\s]+/)[0].toLowerCase();

        if (baseRoot.length >= 5) {
          for (const candidateItem of validDescriptorItems) {
            if (candidateItem === bestItem) continue;
            const candNode = buildDescriptorItem(candidateItem);
            const candLow = candNode.descriptor.toLowerCase();
            const isSyndromicSibling =
              candLow.startsWith(baseRoot) &&
              (candLow.includes('disorders') || candLow.includes(', secondary') || candLow.includes('syndrome'));
            if (
              isSyndromicSibling &&
              !descriptorNodes.some((d) => d.meshId === candNode.meshId)
            ) {
              descriptorNodes.push(candNode);
              combinedRawTerms.push(...(candidateItem.ds_meshterms || []));
            }
          }
        }
      }
    }

    const entryTerms = primaryNode.isPharmacologicalSubstance
      ? Array.from(
          new Set([
            primaryNode.descriptor.toLowerCase(),
            ...combinedRawTerms
              .map((t) => t.toLowerCase().trim())
              .filter((t) => t.length > 0 && !isIupacOrLabCodeTerm(t) && !isShortPharmaLabCode(t))
          ])
        ).slice(0, 10)
      : Array.from(
          new Set([
            primaryNode.descriptor.toLowerCase(),
            ...combinedRawTerms
              .map((t) => t.toLowerCase().trim())
              .filter((t) => !t.includes(',') && !isIupacOrLabCodeTerm(t))
          ])
        ).slice(0, 14);

    const truncationTerms = primaryNode.isPharmacologicalSubstance
      ? []
      : deriveTruncationTerms(entryTerms);

    const result: OfficialMeshDetails = {
      descriptor: primaryNode.descriptor,
      meshId: primaryNode.meshId,
      entryTerms,
      descriptors: descriptorNodes,
      truncationTerms,
      scopeNote: bestItem.ds_scopenote || '',
      allowedSubheadings: primaryNode.allowedSubheadings ? [...primaryNode.allowedSubheadings] : [],
      treeNumbers: primaryNode.treeNumbers ? [...primaryNode.treeNumbers] : [],
      isPharmacologicalSubstance: primaryNode.isPharmacologicalSubstance,
      resolutionState: 'mesh'
    };

    nlmLookupCache.set(cacheKey, result);
    return result;
  } catch {
    return null;
  }
}

/**
 * Vérifie un concept atomique unique contre les deux référentiels officiels :
 * 1. HeTOP / CISMeF prioritaire sur `conceptFr` (si HeTOP est configuré), puis enrichissement/validation NLM.
 * 2. NCBI Entrez `db=mesh` sur `conceptEn` si HeTOP n'est pas configuré ou ne renvoie rien.
 */
async function resolveAtomicConceptOfficial(
  concept: AtomicConceptInput,
  targetAxis?: 'P' | 'I' | 'C' | 'O' | 'NOT'
): Promise<OfficialMeshDetails | null> {
  const conceptFr = (concept.conceptFr || '').trim();
  const conceptEn = (concept.conceptEn || '').trim();

  // 1. Interrogation HeTOP prioritaire (correspondance officielle FR -> MeSH Dxxxxxx)
  if (isHetopConfigured() && conceptFr.length >= 2) {
    try {
      const hetopRes = await searchHetopMesh(conceptFr);
      if (hetopRes) {
        if (hetopRes.meshId && /^D\d+$/i.test(hetopRes.meshId)) {
          const nlmByCode = await fetchEntrezMeshDescriptor(hetopRes.meshId, targetAxis);
          if (nlmByCode) return nlmByCode;
        }
        if (hetopRes.descriptor && hetopRes.descriptor.trim().length >= 2) {
          const nlmByLabel = await fetchEntrezMeshDescriptor(hetopRes.descriptor.trim(), targetAxis);
          if (nlmByLabel) return nlmByLabel;
        }
      }
    } catch {
      // Poursuit sur NCBI Entrez avec conceptEn
    }
  }

  // 2. Interrogation directe NCBI Entrez db=mesh sur le concept anglais
  if (conceptEn.length >= 2 && isValidEnglishConceptLabel(conceptEn)) {
    const nlmDirect = await fetchEntrezMeshDescriptor(conceptEn, targetAxis);
    if (nlmDirect) return nlmDirect;
  }

  return null;
}

function inferConceptKindFallback(
  targetAxis: 'P' | 'I' | 'C' | 'O' | 'NOT' | undefined,
  items: readonly MeshDescriptorItem[],
  isPharma: boolean
): ConceptKind {
  if (targetAxis === 'P') {
    return isExclusivelyBranchM(items) ? 'demographic' : 'condition';
  }
  if (targetAxis === 'O') return 'outcome';
  if (targetAxis === 'NOT') return 'condition';
  if (isPharma) return 'drug_inn';
  if (items.some((d) => (d.treeNumbers ?? []).some((t) => t.trim().toUpperCase().startsWith('D27')))) {
    return 'drug_class';
  }
  return 'procedure';
}

/**
 * Résout un concept atomique unique dans son propre `ConceptGroup` typé,
 * avec séparation stricte `Dxxxxxx` (`[Mesh]`), `Cxxxxxx` (`SCR`), ou texte libre anglais (`[tiab]`).
 */
export async function resolveConceptGroupOfficial(
  concept: AtomicConceptInput,
  targetAxis: 'P' | 'I' | 'C' | 'O' | 'NOT',
  groupId: string
): Promise<ResolvedConceptGroupResult> {
  return resolveConceptGroupInternal(concept, targetAxis, groupId);
}

async function resolveConceptGroupInternal(
  concept: AtomicConceptInput,
  targetAxis: 'P' | 'I' | 'C' | 'O' | 'NOT' | undefined,
  groupId: string
): Promise<ResolvedConceptGroupResult> {
  const cleanFr = (concept.conceptFr || '').replace(/[()[\]"]/g, '').replace(/\s+/g, ' ').trim();
  const rawEn = (concept.conceptEn || '').replace(/[()[\]"]/g, '').replace(/\s+/g, ' ').trim();
  const cleanEn = rawEn.length >= 2 && isValidEnglishConceptLabel(rawEn) ? rawEn : '';
  const rawBroader = (concept.broaderMeshRoot || '').replace(/[()[\]"]/g, '').replace(/\s+/g, ' ').trim();
  const cleanBroader =
    rawBroader.length >= 2 &&
    isValidEnglishConceptLabel(rawBroader) &&
    (Boolean(concept.preferBroaderMeshRoot) || rawBroader.toLowerCase() !== cleanEn.toLowerCase())
      ? rawBroader
      : '';

  const validSyns = Array.from(
    new Set(
      (concept.synonymsTiab || [])
        .map((s) => s.replace(/["“”«»[\]*]/g, '').replace(/\s+/g, ' ').trim().toLowerCase())
        .filter((s) => s.length >= 2 && !isIupacOrLabCodeTerm(s) && isValidEnglishSearchTerm(s))
    )
  );

  const descriptorMetadata = new Map<string, MeshDescriptorItem>();
  const unresolvedMeshTerms: string[] = [];
  let fellBackToBroader = false;
  const preferBroader = Boolean(concept.preferBroaderMeshRoot && cleanBroader);

  let details: OfficialMeshDetails | null = null;
  if (preferBroader) {
    details = await resolveAtomicConceptOfficial(
      {
        conceptFr: cleanBroader,
        conceptEn: cleanBroader
      },
      targetAxis
    );
    if (details) {
      const fallbackTrees = [
        ...(details.treeNumbers || []),
        ...(details.descriptors || []).flatMap((d) => d.treeNumbers || [])
      ];
      if (
        details.resolutionState !== 'supplementary_concept' &&
        isTooBroadFallbackTree(fallbackTrees, targetAxis)
      ) {
        details = null;
        unresolvedMeshTerms.push(cleanBroader);
      }
    } else {
      unresolvedMeshTerms.push(cleanBroader);
    }
  } else {
    details = await resolveAtomicConceptOfficial(
      {
        conceptFr: cleanFr || undefined,
        conceptEn: cleanEn
      },
      targetAxis
    );

    if (!details) {
      if (cleanEn) {
        unresolvedMeshTerms.push(cleanEn);
      }
      if (cleanBroader) {
        details = await resolveAtomicConceptOfficial(
          {
            conceptFr: cleanBroader,
            conceptEn: cleanBroader
          },
          targetAxis
        );
        if (details) {
          const fallbackTrees = [
            ...(details.treeNumbers || []),
            ...(details.descriptors || []).flatMap((d) => d.treeNumbers || [])
          ];
          if (
            details.resolutionState !== 'supplementary_concept' &&
            isTooBroadFallbackTree(fallbackTrees, targetAxis)
          ) {
            details = null;
            fellBackToBroader = false;
            unresolvedMeshTerms.push(cleanBroader);
          } else {
            fellBackToBroader = true;
          }
        } else {
          unresolvedMeshTerms.push(cleanBroader);
        }
      }
    }
  }

  // 1. Cas Supplementary Concept Record (SCR Cxxxxxx) — 1 seul nom canonique en [nm], synonymes plafonnés en [tiab]
  if (details && details.resolutionState === 'supplementary_concept') {
    const canonicalScr = [
      ...(details.scrTerms || []),
      cleanEn,
      details.descriptor
    ]
      .map((t) => (t || '').toLowerCase().trim())
      .find(
        (t) =>
          t.length >= 2 &&
          !isIupacOrLabCodeTerm(t) &&
          !isShortPharmaLabCode(t) &&
          isValidEnglishSearchTerm(t)
      );
    const scrTerms = canonicalScr ? [canonicalScr] : [];
    const llmScrSyns = [
      ...(cleanEn && isValidEnglishSearchTerm(cleanEn) ? [cleanEn.toLowerCase()] : []),
      ...validSyns
    ]
      .map((t) => t.toLowerCase().trim())
      .filter((t) => t.length >= 2 && !isIupacOrLabCodeTerm(t) && !isShortPharmaLabCode(t));
    const nlmScrSyns = (details.entryTerms || [])
      .map((t) => t.toLowerCase().trim())
      .filter(
        (t) =>
          t.length >= 2 &&
          !isIupacOrLabCodeTerm(t) &&
          !isShortPharmaLabCode(t) &&
          isValidEnglishSearchTerm(t)
      );
    // Priorité aux synonymes LLM (`validSyns`) avant les `ds_meshterms` NLM, plafonnés à 7 (+ 1 canonique = max 8 [tiab])
    const freeTermsEn = Array.from(
      new Set([...llmScrSyns, ...nlmScrSyns].filter((s) => !scrTerms.includes(s)))
    ).slice(0, 7);
    const kind: ConceptKind = concept.kind ?? 'drug_inn';
    const lockedByUser = concept.lockedByUser ?? (kind === 'drug_inn' ? true : undefined);

    const group: ConceptGroup = {
      id: groupId,
      labelFr: cleanFr || cleanEn || details.descriptor,
      conceptEn: cleanEn || details.descriptor,
      ...(cleanBroader ? { broaderMeshRoot: cleanBroader } : {}),
      kind,
      meshDescriptors: [],
      scrTerms,
      freeTermsEn,
      resolutionState: 'supplementary_concept',
      ...(lockedByUser ? { lockedByUser } : {})
    };

    return {
      group,
      descriptorMetadata,
      unresolvedMeshTerms: [],
      nlmEntryTerms: Array.from(new Set([...scrTerms, ...freeTermsEn])),
      truncationTerms: [],
      scopeNote: details.scopeNote
    };
  }

  // 2. Cas Descripteur Officiel MeSH (Dxxxxxx)
  if (details) {
    const rawItems =
      details.descriptors && details.descriptors.length > 0
        ? details.descriptors
        : [
            {
              descriptor: details.descriptor,
              meshId: details.meshId,
              noExp: false,
              isMajor: false,
              allowedSubheadings: details.allowedSubheadings,
              treeNumbers: details.treeNumbers,
              isPharmacologicalSubstance: details.isPharmacologicalSubstance
            }
          ];

    const validMeshItems = rawItems.filter(
      (item) => Boolean(item.meshId) && item.meshId !== 'Concept-Libre' && !item.meshId.toUpperCase().startsWith('C')
    );

    if (validMeshItems.length > 0) {
      const keptItems =
        validMeshItems.length > 1 ? pruneSubsumedAncestorDescriptors(validMeshItems) : [...validMeshItems];
      for (const item of keptItems) {
        descriptorMetadata.set(item.descriptor, item);
      }

      const isPharma =
        keptItems.every((item) => Boolean(item.isPharmacologicalSubstance)) ||
        Boolean(details.isPharmacologicalSubstance);
      const kind: ConceptKind = concept.kind ?? inferConceptKindFallback(targetAxis, keptItems, isPharma);
      const lockedByUser = concept.lockedByUser ?? (kind === 'drug_inn' ? true : undefined);

      const conceptSpecificFreeTerms = Array.from(
        new Set(
          [
            ...(fellBackToBroader && cleanEn && isValidEnglishSearchTerm(cleanEn) ? [cleanEn.toLowerCase()] : []),
            ...validSyns
          ]
            .map((t) => t.toLowerCase().trim())
            .filter(
              (t) =>
                t.length >= 2 &&
                !isIupacOrLabCodeTerm(t) &&
                (!isPharma || !isShortPharmaLabCode(t)) &&
                isValidEnglishSearchTerm(t)
            )
        )
      );
      const fallbackParentLabel = normalizeNlmEntryForTiabRust(keptItems[0].descriptor);
      const candidateFreeTerms = fellBackToBroader
        ? conceptSpecificFreeTerms.length > 0
          ? conceptSpecificFreeTerms
          : fallbackParentLabel
            ? [fallbackParentLabel]
            : []
        : [
            ...(details.entryTerms || []),
            ...(preferBroader && cleanEn && isValidEnglishSearchTerm(cleanEn)
              ? [cleanEn.toLowerCase()]
              : []),
            ...validSyns
          ];
      const freeTermsEn = Array.from(
        new Set(
          candidateFreeTerms
            .map((t) => t.toLowerCase().trim())
            .filter(
              (t) =>
                t.length >= 2 &&
                !isIupacOrLabCodeTerm(t) &&
                (!isPharma || !isShortPharmaLabCode(t)) &&
                isValidEnglishSearchTerm(t)
            )
        )
      );

      const group: ConceptGroup = {
        id: groupId,
        labelFr: cleanFr || cleanEn || keptItems[0].descriptor,
        conceptEn: cleanEn || keptItems[0].descriptor,
        ...(cleanBroader ? { broaderMeshRoot: cleanBroader } : {}),
        kind,
        meshDescriptors: keptItems.map((item) => item.descriptor),
        scrTerms: [],
        freeTermsEn,
        resolutionState: 'mesh',
        ...(lockedByUser ? { lockedByUser } : {})
      };

      return {
        group,
        descriptorMetadata,
        unresolvedMeshTerms,
        nlmEntryTerms: freeTermsEn,
        truncationTerms: details.truncationTerms ? [...details.truncationTerms] : [],
        scopeNote: details.scopeNote
      };
    }
  }

  // 3. Cas Texte Libre anglais uniquement (`Concept-Libre` / `[tiab]`)
  const freeTermsEn = Array.from(
    new Set(
      [
        ...(cleanEn && isValidEnglishSearchTerm(cleanEn) ? [cleanEn.toLowerCase()] : []),
        ...validSyns
      ]
        .map((t) => t.toLowerCase().trim())
        .filter((t) => t.length >= 2 && !isIupacOrLabCodeTerm(t) && isValidEnglishSearchTerm(t))
    )
  );

  const kind: ConceptKind = concept.kind ?? inferConceptKindFallback(targetAxis, [], false);
  const lockedByUser = concept.lockedByUser ?? (kind === 'drug_inn' ? true : undefined);

  const group: ConceptGroup = {
    id: groupId,
    labelFr: cleanFr || cleanEn,
    conceptEn: cleanEn,
    ...(cleanBroader ? { broaderMeshRoot: cleanBroader } : {}),
    kind,
    meshDescriptors: [],
    scrTerms: [],
    freeTermsEn,
    resolutionState: 'free_text',
    ...(lockedByUser ? { lockedByUser } : {})
  };

  return {
    group,
    descriptorMetadata,
    unresolvedMeshTerms,
    nlmEntryTerms: freeTermsEn,
    truncationTerms: deriveTruncationTerms(freeTermsEn)
  };
}

function mergeUniqueTermsCaseInsensitive(
  base: readonly string[],
  extra: readonly string[]
): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const term of [...base, ...extra]) {
    const trimmed = term.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(trimmed);
    }
  }
  return merged;
}

function buildIntraAxisDedupKey(group: ConceptGroup): string | null {
  const normalizeList = (items: readonly string[]): string[] =>
    Array.from(
      new Set(
        items
          .map((item) => item.trim().toLowerCase().replace(/\s+/g, ' '))
          .filter(Boolean)
      )
    ).sort();

  const meshKey = normalizeList(group.meshDescriptors);
  if (meshKey.length > 0) {
    return `mesh:${meshKey.join('|')}`;
  }

  const scrKey = normalizeList(group.scrTerms);
  if (scrKey.length > 0) {
    return `scr:${scrKey.join('|')}`;
  }

  const freeKey = normalizeList(group.freeTermsEn);
  if (freeKey.length > 0) {
    return `free:${freeKey.join('|')}`;
  }

  return null;
}

/**
 * Fusionne les groupes non exclus d'un même axe qui partagent exactement la même
 * clé canonique (liste triée normalisée de descripteurs MeSH avec qualificatifs éventuels,
 * sinon termes SCR / texte libre [tiab]), en conservant le premier groupe et en faisant
 * l'union dédoublonnée (insensible à la casse) des termes [tiab] / synonymes.
 */
export function deduplicateIntraAxisGroups(groups: ConceptGroup[]): ConceptGroup[] {
  const result: ConceptGroup[] = [];
  const indexByKey = new Map<string, number>();

  for (const group of groups) {
    if (group.excludedByCochraneDefault) {
      result.push(group);
      continue;
    }

    const key = buildIntraAxisDedupKey(group);
    if (!key) {
      result.push(group);
      continue;
    }

    const existingIdx = indexByKey.get(key);
    if (existingIdx === undefined) {
      indexByKey.set(key, result.length);
      result.push(group);
    } else {
      const existing = result[existingIdx];
      result[existingIdx] = {
        ...existing,
        scrTerms: mergeUniqueTermsCaseInsensitive(existing.scrTerms, group.scrTerms),
        freeTermsEn: mergeUniqueTermsCaseInsensitive(existing.freeTermsEn, group.freeTermsEn),
        ...(existing.lockedByUser || group.lockedByUser ? { lockedByUser: true } : {})
      };
    }
  }

  return result;
}

function lookupMetaInMapCaseInsensitive(
  metaMap: ReadonlyMap<string, MeshDescriptorItem>,
  descName: string
): MeshDescriptorItem | undefined {
  const direct = metaMap.get(descName);
  if (direct) return direct;
  const cleaned = descName
    .replace(/\[[^\]]+\]/g, '')
    .replace(/"/g, '')
    .split('/')[0]
    .trim()
    .toLowerCase();
  if (!cleaned) return undefined;
  for (const [key, item] of metaMap.entries()) {
    const cleanKey = key
      .replace(/\[[^\]]+\]/g, '')
      .replace(/"/g, '')
      .split('/')[0]
      .trim()
      .toLowerCase();
    if (cleanKey === cleaned || item.descriptor.trim().toLowerCase() === cleaned) {
      return item;
    }
  }
  return undefined;
}

/**
 * Réapplique les invariants intra-axe après résolution incrémentale d'un patch (`add_group`, `update_broader_root`) :
 * 1. Report démographique Cochrane (`excludedByCochraneDefault: true`) sur tout groupe `dirty` démographique
 *    (ou exclusivement Branche M) ajouté sur `P` lorsqu'au moins un groupe clinique non démographique existe sur `P`,
 *    sans jamais écraser un groupe non modifié que l'utilisateur aurait activé manuellement.
 * 2. Déduplication intra-axe (`deduplicateIntraAxisGroups`) des groupes actifs partageant la même clé canonique.
 */
export function applyPostIncrementalAxisInvariants(
  axis: StructuredAxis,
  axisMetaMap: ReadonlyMap<string, MeshDescriptorItem>,
  dirtyGroupIds: ReadonlySet<string>
): StructuredAxis {
  const isEmittableGroup = (g: ConceptGroup): boolean =>
    g.meshDescriptors.length > 0 ||
    g.scrTerms.length > 0 ||
    g.freeTermsEn.length > 0 ||
    (g.expandedInnTerms?.length ?? 0) > 0;

  const hasClinicalPhysiologicalTree = (metas: readonly MeshDescriptorItem[]): boolean =>
    metas.some((item) =>
      (item.treeNumbers ?? []).some((tn) => {
        const upper = tn.trim().toUpperCase();
        return (
          upper.startsWith('C') ||
          upper.startsWith('F') ||
          upper.startsWith('E') ||
          matchesTreeBranch(upper, 'G08')
        );
      })
    );

  let nextGroups: ConceptGroup[] = [...axis.groups];

  if (axis.picoType === 'P') {
    const hasConditionGroup = nextGroups.some((g) => {
      if (!isEmittableGroup(g)) return false;
      const metas = g.meshDescriptors
        .map((d) => lookupMetaInMapCaseInsensitive(axisMetaMap, d))
        .filter((m): m is MeshDescriptorItem => Boolean(m));
      if (metas.length > 0) {
        return (
          (g.kind === 'condition' || hasClinicalPhysiologicalTree(metas)) &&
          !isExclusivelyBranchM(metas)
        );
      }
      return g.kind !== 'demographic';
    });

    if (hasConditionGroup) {
      nextGroups = nextGroups.map((g) => {
        if (!dirtyGroupIds.has(g.id)) {
          return g;
        }
        const metas = g.meshDescriptors
          .map((d) => lookupMetaInMapCaseInsensitive(axisMetaMap, d))
          .filter((m): m is MeshDescriptorItem => Boolean(m));
        if (metas.length > 0 && hasClinicalPhysiologicalTree(metas) && !isExclusivelyBranchM(metas)) {
          return g.kind === 'demographic'
            ? {
                ...g,
                kind: 'condition',
                excludedByCochraneDefault: false
              }
            : g;
        }
        const shouldExcludeAsDemographic =
          isExclusivelyBranchM(metas) ||
          (g.kind === 'demographic' && (metas.length === 0 || isExclusivelyBranchM(metas)));
        if (shouldExcludeAsDemographic) {
          return {
            ...g,
            kind: 'demographic',
            excludedByCochraneDefault: true
          };
        }
        return g;
      });
    }
  }

  const deduplicatedGroups = deduplicateIntraAxisGroups(nextGroups);
  return {
    ...axis,
    active: axis.active && deduplicatedGroups.length > 0,
    groups: deduplicatedGroups
  };
}

/**
 * Résout un axe PICO/PECO complet en `StructuredAxis` (groupes atomiques isolés,
 * logique `AND`/`OR` inter-groupes, report démographique Cochrane sur P, SCR NLM)
 * tout en construisant le `MeshDetails` rétrocompatible et la map des métadonnées MeSH.
 */
export async function resolveStructuredAxisMesh(
  term: string,
  targetAxis: 'P' | 'I' | 'C' | 'O' | 'NOT',
  englishHints?: readonly string[],
  atomicConcepts?: readonly AtomicConceptInput[]
): Promise<StructuredAxisResolutionResult> {
  return resolveStructuredAxisMeshInternal(term, targetAxis, englishHints, atomicConcepts);
}

async function resolveStructuredAxisMeshInternal(
  term: string,
  targetAxis: 'P' | 'I' | 'C' | 'O' | 'NOT' | undefined,
  englishHints?: readonly string[],
  atomicConcepts?: readonly AtomicConceptInput[]
): Promise<StructuredAxisResolutionResult> {
  const effectiveAxis: 'P' | 'I' | 'C' | 'O' | 'NOT' = targetAxis ?? 'P';
  const rawClean = (term || '').trim();

  if (
    !rawClean ||
    ((!targetAxis || targetAxis === 'C') && isPassiveComparatorConcept(rawClean)) ||
    ((!targetAxis || targetAxis === 'P') && isUnrestrictedDemographicConcept(rawClean))
  ) {
    return {
      structuredAxis: {
        picoType: effectiveAxis,
        active: false,
        interGroupOperator: effectiveAxis === 'P' ? 'AND' : 'OR',
        groups: []
      },
      meshDetails: null,
      descriptorMetadata: new Map<string, MeshDescriptorItem>()
    };
  }

  const conceptsToResolve: AtomicConceptInput[] = [];
  if (atomicConcepts && atomicConcepts.length > 0) {
    for (const c of atomicConcepts) {
      const cleanEn = (c.conceptEn || '').replace(/[()[\]"]/g, '').replace(/\s+/g, ' ').trim();
      const cleanFr = (c.conceptFr || '').replace(/[()[\]"]/g, '').replace(/\s+/g, ' ').trim();
      const cleanBroader = (c.broaderMeshRoot || '').replace(/[()[\]"]/g, '').replace(/\s+/g, ' ').trim();
      if (cleanEn.length >= 2 && isValidEnglishConceptLabel(cleanEn)) {
        conceptsToResolve.push({
          conceptFr: cleanFr || undefined,
          conceptEn: cleanEn,
          ...(cleanBroader.length >= 2 &&
          isValidEnglishConceptLabel(cleanBroader) &&
          cleanBroader.toLowerCase() !== cleanEn.toLowerCase()
            ? { broaderMeshRoot: cleanBroader }
            : {}),
          ...(c.kind ? { kind: c.kind } : {}),
          ...(c.lockedByUser !== undefined ? { lockedByUser: c.lockedByUser } : {}),
          synonymsTiab: c.synonymsTiab
        });
      }
    }
  } else if (englishHints && englishHints.length > 0) {
    for (const h of englishHints) {
      const cleanHint = h.replace(/[()[\]"]/g, '').replace(/\s+/g, ' ').trim();
      if (
        cleanHint.length >= 2 &&
        !cleanHint.includes('*') &&
        !cleanHint.includes('_') &&
        isValidEnglishConceptLabel(cleanHint)
      ) {
        conceptsToResolve.push({ conceptEn: cleanHint });
      }
    }
  } else if (isValidEnglishConceptLabel(rawClean)) {
    conceptsToResolve.push({ conceptFr: rawClean, conceptEn: rawClean });
  } else {
    // Ne jamais injecter un `rawClean` français comme `conceptEn` en [tiab] ; autorise uniquement la résolution HeTOP sur `conceptFr`
    conceptsToResolve.push({ conceptFr: rawClean, conceptEn: '' });
  }

  const cacheSignature = conceptsToResolve
    .map((c) => {
      const synSig = [...(c.synonymsTiab ?? [])]
        .map((s) => normalizeText(s))
        .filter(Boolean)
        .sort()
        .join(',');
      return `${normalizeText(c.conceptFr || '')}:${normalizeText(c.conceptEn)}:${normalizeText(c.broaderMeshRoot || '')}:${c.kind || ''}:${synSig}`;
    })
    .join('|');
  const hetopFlag = isHetopConfigured() ? 'hetop1' : 'hetop0';
  const cacheKey = `${normalizeText(rawClean)}__${targetAxis || 'ANY'}__${hetopFlag}__${cacheSignature}`;

  const cachedAxisResult = structuredAxisCache.get(cacheKey);
  if (cachedAxisResult) {
    return cloneStructuredAxisResult(cachedAxisResult);
  }

  const groupResults: ResolvedConceptGroupResult[] = [];
  const mergedDescriptorMetadata = new Map<string, MeshDescriptorItem>();

  for (let idx = 0; idx < conceptsToResolve.length; idx++) {
    const concept = conceptsToResolve[idx];
    const groupId = `${effectiveAxis.toLowerCase()}-${idx + 1}`;
    const resolved = await resolveConceptGroupInternal(concept, targetAxis, groupId);
    const hasResolvedContent =
      resolved.group.meshDescriptors.length > 0 ||
      resolved.group.scrTerms.length > 0 ||
      resolved.group.freeTermsEn.length > 0;
    if (!hasResolvedContent) {
      continue;
    }
    groupResults.push(resolved);
    for (const [key, meta] of resolved.descriptorMetadata.entries()) {
      mergedDescriptorMetadata.set(key, meta);
    }
  }

  let interGroupOperator: 'AND' | 'OR' = 'OR';
  let finalGroups: ConceptGroup[] = deduplicateIntraAxisGroups(groupResults.map((r) => r.group));

  if (effectiveAxis === 'P') {
    const isEmittableGroup = (g: ConceptGroup): boolean =>
      g.meshDescriptors.length > 0 || g.scrTerms.length > 0 || g.freeTermsEn.length > 0;

    const isDisjunctiveConditionText = (text: string): boolean => {
      const stripped = (text || '')
        .replace(/\b(?:ou\s+(?:plus|moins)|or\s+(?:more|older|less|younger))\b/gi, ' ')
        .trim();
      return /\b(?:ou|or)\b/i.test(stripped) && !/\b(?:et|and)\b/i.test(stripped);
    };

    const hasClinicalPhysiologicalTree = (metas: readonly MeshDescriptorItem[]): boolean =>
      metas.some((item) =>
        (item.treeNumbers ?? []).some((tn) => {
          const upper = tn.trim().toUpperCase();
          return (
            upper.startsWith('C') ||
            upper.startsWith('F') ||
            upper.startsWith('E') ||
            matchesTreeBranch(upper, 'G08')
          );
        })
      );

    const hasConditionGroup = finalGroups.some((g) => {
      if (!isEmittableGroup(g)) return false;
      const metas = g.meshDescriptors
        .map((d) => mergedDescriptorMetadata.get(d))
        .filter((m): m is MeshDescriptorItem => Boolean(m));
      if (metas.length > 0) {
        return (
          (g.kind === 'condition' || hasClinicalPhysiologicalTree(metas)) &&
          !isExclusivelyBranchM(metas)
        );
      }
      return g.kind === 'condition' && g.freeTermsEn.length > 0;
    });

    if (hasConditionGroup) {
      finalGroups = finalGroups.map((g) => {
        const metas = g.meshDescriptors
          .map((d) => mergedDescriptorMetadata.get(d))
          .filter((m): m is MeshDescriptorItem => Boolean(m));
        if (hasClinicalPhysiologicalTree(metas) && !isExclusivelyBranchM(metas)) {
          return g.kind === 'demographic'
            ? {
                ...g,
                kind: 'condition',
                excludedByCochraneDefault: false
              }
            : g;
        }
        const shouldExcludeAsDemographic =
          isExclusivelyBranchM(metas) ||
          (g.kind === 'demographic' && (metas.length === 0 || isExclusivelyBranchM(metas)));
        if (shouldExcludeAsDemographic) {
          return {
            ...g,
            kind: 'demographic',
            excludedByCochraneDefault: true
          };
        }
        return g;
      });

      const activeConditionGroups = finalGroups.filter(
        (g) => !g.excludedByCochraneDefault && g.kind === 'condition' && isEmittableGroup(g)
      );
      interGroupOperator =
        activeConditionGroups.length >= 2 && isDisjunctiveConditionText(rawClean) ? 'OR' : 'AND';

      const hasAnyActiveEmittableGroup = finalGroups.some(
        (g) => !g.excludedByCochraneDefault && isEmittableGroup(g)
      );
      if (!hasAnyActiveEmittableGroup && finalGroups.some(isEmittableGroup)) {
        interGroupOperator = 'OR';
        finalGroups = finalGroups.map((g) =>
          g.excludedByCochraneDefault ? { ...g, excludedByCochraneDefault: false } : g
        );
      }
    }
  }

  const structuredAxis: StructuredAxis = {
    picoType: effectiveAxis,
    active: finalGroups.length > 0,
    interGroupOperator,
    groups: finalGroups
  };

  // Construction du `MeshDetails` rétrocompatible à partir des groupes actifs (non exclus par Cochrane)
  const groupResultById = new Map<string, ResolvedConceptGroupResult>(
    groupResults.map((r) => [r.group.id, r])
  );
  const activeGroups = finalGroups.filter((g) => !g.excludedByCochraneDefault);
  const retainedGroups = activeGroups.length > 0 ? activeGroups : finalGroups;

  const foundDescriptors: MeshDescriptorItem[] = [];
  const seenDescriptorIds = new Set<string>();
  const mergedEntryTerms = new Set<string>();
  const mergedScrTerms = new Set<string>();
  const mergedTruncations = new Set<string>();
  const mergedAllowedSubheadings = new Set<string>();
  const mergedTreeNumbers = new Set<string>();
  const unresolvedMeshTermsSet = new Set<string>();
  let firstScopeNote: string | undefined;

  for (const g of retainedGroups) {
    const res = groupResultById.get(g.id);
    if (!firstScopeNote && res?.scopeNote) {
      firstScopeNote = res.scopeNote;
    }

    for (const descName of g.meshDescriptors) {
      const meta = mergedDescriptorMetadata.get(descName);
      if (!meta) continue;
      const dedupKey = meta.meshId ? meta.meshId.toUpperCase() : meta.descriptor.toLowerCase();
      if (!seenDescriptorIds.has(dedupKey)) {
        seenDescriptorIds.add(dedupKey);
        foundDescriptors.push(meta);
      }
      for (const sh of meta.allowedSubheadings || []) {
        mergedAllowedSubheadings.add(sh);
      }
      for (const tn of meta.treeNumbers || []) {
        mergedTreeNumbers.add(tn);
      }
    }

    for (const scr of g.scrTerms) {
      mergedScrTerms.add(scr);
      mergedEntryTerms.add(scr);
    }
    for (const free of g.freeTermsEn) {
      mergedEntryTerms.add(free);
    }
    if (res) {
      for (const t of res.nlmEntryTerms) {
        mergedEntryTerms.add(t);
      }
      for (const t of res.truncationTerms) {
        mergedTruncations.add(t);
      }
      for (const u of res.unresolvedMeshTerms) {
        unresolvedMeshTermsSet.add(u);
      }
    }
  }

  const unresolvedMeshTerms = Array.from(unresolvedMeshTermsSet);
  let meshDetails: OfficialMeshDetails | null = null;

  if (foundDescriptors.length > 0) {
    const primaryDescriptor = foundDescriptors[0];
    const allPharmacological = foundDescriptors.every((d) => Boolean(d.isPharmacologicalSubstance));
    const allEntryTerms = Array.from(mergedEntryTerms);
    meshDetails = {
      descriptor: primaryDescriptor.descriptor,
      meshId: primaryDescriptor.meshId,
      entryTerms: allEntryTerms.length > 0 ? allEntryTerms : [primaryDescriptor.descriptor.toLowerCase()],
      descriptors: foundDescriptors,
      truncationTerms: allPharmacological ? [] : Array.from(mergedTruncations),
      ...(firstScopeNote ? { scopeNote: firstScopeNote } : {}),
      allowedSubheadings: Array.from(mergedAllowedSubheadings),
      treeNumbers: Array.from(mergedTreeNumbers),
      isPharmacologicalSubstance: allPharmacological,
      resolutionState: 'mesh',
      ...(mergedScrTerms.size > 0 ? { scrTerms: Array.from(mergedScrTerms) } : {}),
      ...(unresolvedMeshTerms.length > 0 ? { unresolvedMeshTerms } : {})
    };
  } else if (mergedScrTerms.size > 0) {
    const scrList = Array.from(mergedScrTerms);
    const firstScrGroup = retainedGroups.find((g) => g.resolutionState === 'supplementary_concept');
    const label = firstScrGroup?.conceptEn || scrList[0];
    const titleCase = formatTitleCase(label);
    meshDetails = {
      descriptor: titleCase,
      meshId: 'Concept-SCR',
      entryTerms: Array.from(mergedEntryTerms),
      descriptors: [],
      truncationTerms: [],
      isPharmacologicalSubstance: true,
      resolutionState: 'supplementary_concept',
      scrTerms: scrList,
      ...(firstScopeNote ? { scopeNote: firstScopeNote } : {})
    };
  } else if (mergedEntryTerms.size > 0) {
    const firstValidGroup = retainedGroups[0];
    const primaryLabel = firstValidGroup?.conceptEn || Array.from(mergedEntryTerms)[0];
    const titleCase = formatTitleCase(primaryLabel);
    const freeEntryTerms = Array.from(mergedEntryTerms).filter(
      (t) => t.length >= 2 && isValidEnglishSearchTerm(t)
    );
    if (freeEntryTerms.length > 0) {
      meshDetails = {
        descriptor: titleCase,
        meshId: 'Concept-Libre',
        entryTerms: freeEntryTerms,
        descriptors: [
          {
            descriptor: titleCase,
            meshId: 'Concept-Libre',
            noExp: false,
            isMajor: false
          }
        ],
        truncationTerms: deriveTruncationTerms(freeEntryTerms),
        resolutionState: 'free_text',
        ...(unresolvedMeshTerms.length > 0 ? { unresolvedMeshTerms } : {})
      };
    }
  }

  const output: StructuredAxisResolutionResult = {
    structuredAxis,
    meshDetails,
    descriptorMetadata: mergedDescriptorMetadata
  };

  setBoundedMeshCache(structuredAxisCache, cacheKey, cloneStructuredAxisResult(output));
  return output;
}

/**
 * MOTEUR DE VÉRIFICATION MeSH OFFICIEL (HeTOP -> NCBI Entrez + Validation Ontologique TreeNumberList)
 *
 * Parcourt l'intégralité des concepts atomiques normalisés par le LLM (sans jamais s'arrêter au premier match) :
 * - Chaque concept confirmé par HeTOP / NCBI Entrez apporte ses descripteurs `[Mesh]` officiels (`Dxxxxxx`) et Entry Terms.
 * - Tout SCR (`Cxxxxxx`) est conservé en termes officiels sans balise `[Mesh]`.
 * - Tout concept non indexé dans MeSH bascule proprement en texte libre anglais (`Concept-Libre` / `[TiAb]`).
 */
export async function searchNcbiMesh(
  term: string,
  targetAxis?: 'P' | 'I' | 'C' | 'O' | 'NOT',
  englishHints?: readonly string[],
  atomicConcepts?: readonly AtomicConceptInput[]
): Promise<MeshDetails | null> {
  if (!term || term.trim() === '') return null;
  const { meshDetails } = await resolveStructuredAxisMeshInternal(
    term,
    targetAxis,
    englishHints,
    atomicConcepts
  );
  return meshDetails;
}
