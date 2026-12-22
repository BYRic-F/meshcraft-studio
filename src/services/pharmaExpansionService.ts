/**
 * Service déterministe d'expansion pharmacologique par classe MeSH ou clé secondaire ATC4
 * -> DCI commercialisées en France (ANSM/BDPM) + DCI internationales optionnelles (OMS ATC × NLM MeSH).
 * Charge le snapshot officiel `src/data/bdpm-mesh-inn-index.json` paresseusement via `import()` dynamique
 * (chunk Vite dédié, coût nul sur le bundle initial) avec cache mémoire singleton.
 */

export type PharmaClassType =
  | 'pharmacological_action'
  | 'chemical_tree'
  | 'cytokine_target_inhibitors'
  | 'atc4_secondary';

export type PharmaMarketedStatus = 'monotherapy' | 'combination_only';

export interface PharmaInnEntry {
  readonly inn: string;
  readonly marketedStatus: PharmaMarketedStatus;
  readonly atc5: readonly string[];
  readonly aliases: readonly string[];
}

export type ExcludedSuperclassReason = 'too_broad' | 'curated_superclass';

export interface ExcludedPharmaSuperclassInfo {
  readonly meshUi: string;
  readonly meshLabel: string;
  readonly count: number;
  readonly reason?: ExcludedSuperclassReason;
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
  readonly nlmRxNorm?: {
    readonly url?: string;
    readonly tty?: string;
    readonly purpose?: string;
  };
}

export interface PharmaClassLookupResult {
  readonly meshUi: string;
  readonly meshLabel: string;
  readonly labelFr?: string;
  readonly atc4Key?: string;
  readonly classType: PharmaClassType;
  readonly atcCodes: readonly string[];
  readonly molecules: readonly PharmaInnEntry[];
  readonly internationalInns: readonly string[];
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
  readonly excludedSuperclasses?: Readonly<Record<string, PharmaRawExcludedSuperclassEntry>>;
  readonly atc4Classes?: Readonly<Record<string, PharmaRawAtc4ClassEntry>>;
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
  readonly internationalInns?: readonly string[];
}

interface PharmaRawExcludedSuperclassEntry {
  readonly meshLabel: string;
  readonly count: number;
  readonly reason?: string;
}

interface PharmaRawAtc4ClassEntry {
  readonly atc4: string;
  readonly meshUi?: string;
  readonly labelEn: string;
  readonly labelFr?: string;
  readonly linkedMeshUi?: string;
  readonly molecules: readonly PharmaRawMoleculeEntry[];
  readonly internationalInns?: readonly string[];
}

export interface PharmaBlockResolutionInput {
  readonly picoType?: 'P' | 'I' | 'C' | 'O' | 'NOT';
  readonly originalText?: string;
  readonly descriptor?: string;
  readonly descriptors?: ReadonlyArray<{
    readonly meshId: string;
    readonly descriptor?: string;
    readonly qualifiers?: readonly string[];
  }>;
  readonly entryTerms?: readonly string[];
  readonly expandedInnTerms?: readonly string[];
  readonly innExpansionMeta?: { readonly meshUi: string };
  readonly innExpansionsByClass?: Readonly<Record<string, { readonly meta: { readonly meshUi: string } }>>;
  readonly attachedPharmaClassKeys?: readonly string[];
  readonly selectedQualifiers?: readonly string[];
  readonly structuredAxis?: {
    readonly groups: ReadonlyArray<{
      readonly id: string;
      readonly labelFr: string;
      readonly conceptEn: string;
      readonly kind: string;
      readonly meshDescriptors: readonly string[];
      readonly scrTerms: readonly string[];
      readonly freeTermsEn: readonly string[];
      readonly expandedInnTerms?: readonly string[];
      readonly innExpansionMeta?: { readonly meshUi: string };
      readonly innExpansionsByClass?: Readonly<
        Record<string, { readonly meta: { readonly meshUi: string } }>
      >;
      readonly excludedByCochraneDefault?: boolean;
    }>;
  };
}

export interface PharmaDisplayContext {
  readonly approach?: 'pico' | 'peco';
  readonly axisText?: string;
  readonly descriptorQualifiers?: readonly string[];
}

const VALID_MESH_UI_RE = /^D\d{6,}$/i;
const VALID_ATC4_CODE_RE = /^[A-Z]\d{2}[A-Z]{2}$/i;
const VALID_ATC4_MESH_KEY_RE = /^ATC4:([A-Z]\d{2}[A-Z]{2})$/i;
const INHIBITORY_INTENT_RE =
  /\b(?:anti[-\s]?(?:il|interleukin|tnf|cytokine)|inhibit\w*|antagonist\w*|bloc\w*|block\w*|biolog\w*|bioth[eé]rap\w*|anticorps\s+monoclon\w*|monoclonal\s+antibod\w*)/i;
const INHIBITORY_SUBHEADING_RE = /antagonists\s*(?:&|and)\s*inhibitors/i;

const DOAC_CLASS_SIGNAL_RE =
  /\b(?:aod|aods|doac|doacs|noac|noacs|anticoagulants?\s+oraux\s+directs?|direct\s+oral\s+anticoagulants?|nouveaux\s+anticoagulants?\s+oraux|non[-\s]?vitamin\s+k\s+oral\s+anticoagulants?)\b/i;
const VKA_CLASS_SIGNAL_RE =
  /\b(?:avk|avks|vka|vkas|anti[-\s]?vitamines?\s*k|vitamin\s+k\s+antagonists?)\b/i;
const FACTOR_XA_CLASS_SIGNAL_RE =
  /\b(?:inhibiteurs?\s+(?:directs?\s+)?du\s+facteur\s*xa|(?:direct\s+)?factor\s*xa\s+inhibitors?|anti[-\s]?xa)\b/i;
const DIRECT_THROMBIN_CLASS_SIGNAL_RE =
  /\b(?:inhibiteurs?\s+directs?\s+de\s+la\s+thrombine|direct\s+thrombin\s+inhibitors?|antithrombins?)\b/i;
const MULTI_ROUTE_CORTICOSTEROID_MESH_UIS = new Set<string>(['D000305', 'D005938']);
const INHALED_CORTICOSTEROID_PHRASE_RE =
  /\b(?:(?:cortico[ïi]des?|glucocortico[ïi]des?|corticost[ée]ro[ïi]des?|st[ée]ro[ïi]des?)\s+inhal[ée]s?|inhaled\s+(?:cortico|gluco)?steroids?)\b/i;
const INHALED_CORTICOSTEROID_ACRONYM_RE = /\b(?:ics|csi)\b/i;
const SYSTEMIC_CORTICOSTEROID_SIGNAL_RE =
  /\b(?:(?:cortico[ïi]des?|glucocortico[ïi]des?|corticost[ée]ro[ïi]des?)\s+(?:syst[ée]miques?|oraux|orale|par\s+voie\s+orale)|(?:oral|systemic)\s+(?:cortico|gluco)?steroids?)\b/i;
const CLASS_INTENT_TEXT_RE =
  /\b(?:inhibit\w*|antagonist\w*|agonist\w*|block\w*|bloc\w*|class[es]?|agents?|anticoagulants?|antiplatelets?|antiagr[eé]gants?|statin[es]?|aod|doac|noac|avk|vka|sglt2|dpp[-\s]?4|glp[-\s]?1|iec|ara2|arb|ppi|ipp|ssri|isrs|ains|nsaid)\b/i;

/**
 * Chapitres ATC3 strictement topiques, locaux ou solutions galéniques :
 * inéligibles au matching secondaire par libellé nu (étape 3b) afin d'éviter
 * qu'un concept systémique (ex. « Antibiotiques », « Bêtabloquants », « Myorelaxants »)
 * n'ouvre un tiroir organe-spécifique (`A07AA`, `S01ED`, `C05AE`, `R02AB`, `S01AA`, etc.).
 */
const TOPICAL_OR_LOCAL_ATC3_PREFIXES = new Set<string>([
  'A01',
  'A07',
  'B05',
  'C05',
  'D01',
  'D02',
  'D03',
  'D04',
  'D06',
  'D07',
  'D08',
  'D09',
  'D10',
  'D11',
  'G01',
  'R01',
  'R02',
  'S01',
  'S02',
  'S03'
]);

const NEGATION_PREFIX_TOKENS = new Set<string>([
  'non',
  'no',
  'not',
  'without',
  'sans',
  'except',
  'hors',
  'sauf',
  'pas',
  'absence',
  'aucun',
  'aucune',
  'ni'
]);

const FRENCH_NEGATION_BRIDGE_SUFFIX_RE =
  /(?:^|[\s\-/–—])(?:de\s+la|de\s+l['’]|du|des|de|[dl]['’])$/i;
const FOLDED_FRENCH_BRIDGE_TOKENS = new Set<string>(['d', 'l', 'de', 'du', 'des']);

const GENERIC_BROAD_ATC4_SINGLE_WORDS = new Set<string>([
  'antibiotics',
  'antibiotiques',
  'antimicrobials',
  'antiinfectives',
  'antiseptics',
  'antiseptiques',
  'analgesics',
  'antalgiques',
  'enzymes',
  'vitamins',
  'vitamines',
  'hormones',
  'propulsives'
]);

function isPrecededByNegationToken(text: string, matchIndex: number): boolean {
  if (matchIndex <= 0) return false;
  let prefix = text.slice(0, matchIndex).replace(/[\s\-/–—]+$/, '');
  if (FRENCH_NEGATION_BRIDGE_SUFFIX_RE.test(prefix)) {
    prefix = prefix.replace(FRENCH_NEGATION_BRIDGE_SUFFIX_RE, '').replace(/[\s\-/–—]+$/, '');
  }
  const prevMatch = /([a-zàâäæçéèêëîïôöœùûüÿ]+)$/i.exec(prefix);
  if (!prevMatch) return false;
  return NEGATION_PREFIX_TOKENS.has(foldPharmaText(prevMatch[1]));
}

function hasUnnegatedRegexMatch(text: string, pattern: RegExp): boolean {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const globalRe = new RegExp(pattern.source, flags);
  for (const match of text.matchAll(globalRe)) {
    const idx = match.index ?? 0;
    if (!isPrecededByNegationToken(text, idx)) {
      return true;
    }
  }
  return false;
}

function hasUnnegatedFoldedPhrase(paddedText: string, foldedNeedle: string): boolean {
  const token = ` ${foldedNeedle} `;
  let searchFrom = 0;
  while (searchFrom < paddedText.length) {
    const foundIdx = paddedText.indexOf(token, searchFrom);
    if (foundIdx < 0) return false;
    const beforeWords = paddedText.slice(0, foundIdx).trim().split(/\s+/).filter(Boolean);
    const w1 = beforeWords[beforeWords.length - 1] ?? '';
    const w2 = beforeWords[beforeWords.length - 2] ?? '';
    const w3 = beforeWords[beforeWords.length - 3] ?? '';
    const isNegated =
      (Boolean(w1) && NEGATION_PREFIX_TOKENS.has(w1)) ||
      (FOLDED_FRENCH_BRIDGE_TOKENS.has(w1) && Boolean(w2) && NEGATION_PREFIX_TOKENS.has(w2)) ||
      ((w1 === 'la' || w1 === 'l') && w2 === 'de' && Boolean(w3) && NEGATION_PREFIX_TOKENS.has(w3));
    if (!isNegated) {
      return true;
    }
    searchFrom = foundIdx + 1;
  }
  return false;
}

function countMeaningfulLabelWords(foldedLabel: string): number {
  return foldedLabel
    .split(/\s+/)
    .filter((token) => token.length >= 2)
    .length;
}

function isEligibleAtc4LabelMatch(foldedLabel: string, labelFreq: number): boolean {
  if (labelFreq !== 1) return false;
  const wordCount = countMeaningfulLabelWords(foldedLabel);
  if (wordCount >= 2) {
    return foldedLabel.length >= 8;
  }
  if (wordCount === 1) {
    return foldedLabel.length >= 10 && !GENERIC_BROAD_ATC4_SINGLE_WORDS.has(foldedLabel);
  }
  return false;
}

export const PUBMED_GET_URL_MAX_ENCODED_LENGTH = 3800;
export const PHARMA_SNAPSHOT_STALE_THRESHOLD_DAYS = 90;

let cachedArtifact: PharmaIndexArtifact | null = null;
let cachedArtifactPromise: Promise<PharmaIndexArtifact> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeClassType(raw: string): PharmaClassType {
  if (
    raw === 'chemical_tree' ||
    raw === 'cytokine_target_inhibitors' ||
    raw === 'atc4_secondary'
  ) {
    return raw;
  }
  return 'pharmacological_action';
}

function foldPharmaText(raw: string): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeStringArrayLower(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase().replace(/\s+/g, ' ');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function mapRawMolecules(rawList: readonly PharmaRawMoleculeEntry[]): PharmaInnEntry[] {
  return rawList
    .filter((m) => typeof m?.inn === 'string' && m.inn.trim().length > 0)
    .map((m) => ({
      inn: m.inn.trim().toLowerCase(),
      marketedStatus: normalizeMarketedStatus(m.status),
      atc5: Array.isArray(m.atc5) ? [...m.atc5] : [],
      aliases: [...sanitizeStringArrayLower(m.aliases)]
    }));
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
  const molecules = mapRawMolecules(raw.molecules);

  if (molecules.length === 0) {
    return null;
  }

  return {
    meshUi: raw.meshUi || key,
    meshLabel: raw.meshLabel || key,
    classType,
    atcCodes: Array.isArray(raw.atc4) ? [...raw.atc4] : [],
    molecules,
    internationalInns: sanitizeStringArrayLower(raw.internationalInns),
    isCytokineTarget: classType === 'cytokine_target_inhibitors',
    generatedAt: artifact.generatedAt || '',
    freshnessMonth: artifact.freshnessMonth || (artifact.generatedAt || '').slice(0, 7),
    sources: artifact.sources || {}
  };
}

/**
 * Lookup synchrone d'une super-classe exclue (> 35 DCI) afin d'afficher une note pédagogique à l'utilisateur.
 */
export function lookupExcludedSuperclassByMeshIdSync(
  artifact: PharmaIndexArtifact,
  meshId: string
): ExcludedPharmaSuperclassInfo | null {
  const key = normalizeMeshUiKey(meshId);
  if (!key) return null;
  const raw = artifact.excludedSuperclasses?.[key];
  if (!raw || !raw.meshLabel || typeof raw.count !== 'number') {
    return null;
  }
  const reason: ExcludedSuperclassReason | undefined =
    raw.reason === 'curated_superclass'
      ? 'curated_superclass'
      : raw.reason === 'too_broad'
        ? 'too_broad'
        : undefined;
  return {
    meshUi: key,
    meshLabel: raw.meshLabel,
    count: raw.count,
    ...(reason ? { reason } : {})
  };
}

/**
 * Lookup asynchrone des super-classes exclues (> 35 DCI) pour une liste de descripteurs d'un bloc.
 */
export async function lookupExcludedSuperclassesForDescriptors(
  descriptors: ReadonlyArray<{ readonly meshId: string; readonly descriptor?: string }>
): Promise<readonly ExcludedPharmaSuperclassInfo[]> {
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
  const out: ExcludedPharmaSuperclassInfo[] = [];
  for (const key of validIds) {
    const found = lookupExcludedSuperclassByMeshIdSync(artifact, key);
    if (found) {
      out.push(found);
    }
  }
  return out;
}

/**
 * Normalise une clé ATC4 (`B01AA` ou `ATC4:B01AA`) en code ATC4 canonique 5 caractères, ou `null`.
 */
export function normalizeAtc4Code(raw: string | undefined | null): string | null {
  const clean = (raw || '').trim().toUpperCase();
  if (!clean) return null;
  const prefixed = VALID_ATC4_MESH_KEY_RE.exec(clean);
  if (prefixed) {
    return prefixed[1];
  }
  if (VALID_ATC4_CODE_RE.test(clean)) {
    return clean;
  }
  return null;
}

/**
 * Lookup synchrone par clé secondaire WHO ATC4 (ex. `B01AA`, `B01AE`, `B01AF`).
 */
export function lookupPharmaClassByAtc4Sync(
  artifact: PharmaIndexArtifact,
  atc4Input: string
): PharmaClassLookupResult | null {
  const code = normalizeAtc4Code(atc4Input);
  if (!code) return null;
  const raw = artifact.atc4Classes?.[code];
  if (!raw || !Array.isArray(raw.molecules) || raw.molecules.length === 0) {
    return null;
  }
  const molecules = mapRawMolecules(raw.molecules);
  if (molecules.length === 0) {
    return null;
  }
  return {
    meshUi: raw.meshUi || `ATC4:${code}`,
    meshLabel: raw.labelEn || code,
    labelFr: raw.labelFr || raw.labelEn || code,
    atc4Key: code,
    classType: 'atc4_secondary',
    atcCodes: [code],
    molecules,
    internationalInns: sanitizeStringArrayLower(raw.internationalInns),
    isCytokineTarget: false,
    generatedAt: artifact.generatedAt || '',
    freshnessMonth: artifact.freshnessMonth || (artifact.generatedAt || '').slice(0, 7),
    sources: artifact.sources || {}
  };
}

/**
 * Lookup asynchrone par clé secondaire WHO ATC4 (`B01AA`, `B01AE`, `B01AF`, etc.).
 */
export async function lookupPharmaClassByAtc4(
  atc4Input: string
): Promise<PharmaClassLookupResult | null> {
  if (!normalizeAtc4Code(atc4Input)) {
    return null;
  }
  const artifact = await loadPharmaIndex();
  return lookupPharmaClassByAtc4Sync(artifact, atc4Input);
}

/**
 * Résout de manière synchrone toutes les classes pharmacologiques pertinentes pour un bloc `I` ou `C` :
 * 1) Lookup direct par descripteurs MeSH (`Dxxxxxx`)
 * 2) Repli / complément déterministe par clé secondaire WHO ATC4 (`atc4Classes`, ex. `B01AA` AVK,
 *    `B01AF` Anti-Xa, `B01AE` Anti-IIa) afin que le tiroir DCI reste disponible même sans descripteur
 *    MeSH dédié ou après retrait d'un parent commun lors d'une collision `I ∩ C` (ex. `D000925`).
 */
export function lookupPharmaClassesForBlockSync(
  artifact: PharmaIndexArtifact,
  block: PharmaBlockResolutionInput,
  context?: PharmaDisplayContext
): readonly PharmaClassLookupResult[] {
  const results: PharmaClassLookupResult[] = [];
  const seenKeys = new Set<string>();
  const routedMeshKeys = new Set<string>();
  const coveredAtc4s = new Set<string>();

  const addResult = (cls: PharmaClassLookupResult) => {
    const normKey = cls.meshUi.trim().toUpperCase();
    if (seenKeys.has(normKey)) return;
    seenKeys.add(normKey);
    results.push(cls);
    for (const code of cls.atcCodes) {
      coveredAtc4s.add(code.trim().toUpperCase());
    }
    if (cls.atc4Key) {
      coveredAtc4s.add(cls.atc4Key.trim().toUpperCase());
    }
  };

  const routeHintSegments: string[] = [];
  if (context?.axisText) routeHintSegments.push(context.axisText);
  if (block.originalText) routeHintSegments.push(block.originalText);
  if (block.descriptor) routeHintSegments.push(block.descriptor);
  for (const et of block.entryTerms ?? []) {
    routeHintSegments.push(et);
  }
  for (const g of block.structuredAxis?.groups ?? []) {
    if (g.excludedByCochraneDefault) continue;
    if (g.labelFr) routeHintSegments.push(g.labelFr);
    if (g.conceptEn) routeHintSegments.push(g.conceptEn);
    for (const ft of g.freeTermsEn) routeHintSegments.push(ft);
  }
  const routeHintRawText = routeHintSegments.join(' | ');

  // 1. Lookup direct par descripteurs MeSH Dxxxxxx présents sur le bloc
  for (const desc of block.descriptors || []) {
    const found = lookupPharmaClassByMeshIdSync(artifact, desc.meshId);
    if (!found) continue;
    const qualifiers = [
      ...(desc.qualifiers ?? []),
      ...(block.selectedQualifiers ?? [])
    ];
    if (
      !shouldOfferPharmaExpansionForClass(found, {
        approach: context?.approach,
        axisText: context?.axisText ?? block.originalText ?? block.descriptor,
        descriptorQualifiers: qualifiers
      })
    ) {
      continue;
    }
    if (MULTI_ROUTE_CORTICOSTEROID_MESH_UIS.has(found.meshUi.trim().toUpperCase())) {
      const wantsInhaled =
        hasUnnegatedRegexMatch(routeHintRawText, INHALED_CORTICOSTEROID_PHRASE_RE) ||
        hasUnnegatedRegexMatch(routeHintRawText, INHALED_CORTICOSTEROID_ACRONYM_RE);
      const wantsSystemic = hasUnnegatedRegexMatch(
        routeHintRawText,
        SYSTEMIC_CORTICOSTEROID_SIGNAL_RE
      );
      if (wantsInhaled || wantsSystemic) {
        let routedAny = false;
        if (wantsInhaled) {
          const r03ba = lookupPharmaClassByAtc4Sync(artifact, 'R03BA');
          if (r03ba) {
            addResult(r03ba);
            routedAny = true;
          }
        }
        if (wantsSystemic) {
          const h02ab = lookupPharmaClassByAtc4Sync(artifact, 'H02AB');
          if (h02ab) {
            addResult(h02ab);
            routedAny = true;
          }
        }
        if (routedAny) {
          routedMeshKeys.add(found.meshUi.trim().toUpperCase());
          continue;
        }
      }
    }
    addResult(found);
  }

  // 1b. Identifier les super-classes volontairement exclues (> 35 DCI, ex. D000900 Anti-Bacterial Agents)
  //     afin de ne jamais contourner leur exclusion via un repli ATC4 secondaire.
  const excludedSuperclassMap = artifact.excludedSuperclasses;
  const excludedSuperclassDescNames = new Set<string>();
  let hasExcludedSuperclassDescriptor = false;
  if (excludedSuperclassMap) {
    for (const desc of block.descriptors || []) {
      const normUi = normalizeMeshUiKey(desc.meshId);
      if (normUi && excludedSuperclassMap[normUi]) {
        hasExcludedSuperclassDescriptor = true;
        if (desc.descriptor) {
          const folded = foldPharmaText(desc.descriptor);
          if (folded) excludedSuperclassDescNames.add(folded);
        }
        const entryLabel = excludedSuperclassMap[normUi]?.meshLabel;
        if (entryLabel) {
          const folded = foldPharmaText(entryLabel);
          if (folded) excludedSuperclassDescNames.add(folded);
        }
      }
    }
  }

  const atc4Map = artifact.atc4Classes;
  if (!atc4Map) {
    return results;
  }

  // 2. Clés secondaires ATC4 / classes explicitement déjà persistées ou rattachées au bloc
  const candidateAtc4Codes = new Set<string>();
  const addIfAvailable = (code: string | null) => {
    if (code && atc4Map[code] && !coveredAtc4s.has(code)) {
      candidateAtc4Codes.add(code);
    }
  };

  for (const attachedKey of block.attachedPharmaClassKeys ?? []) {
    const meshKey = normalizeMeshUiKey(attachedKey);
    if (meshKey) {
      const foundMesh = lookupPharmaClassByMeshIdSync(artifact, meshKey);
      if (foundMesh) addResult(foundMesh);
      continue;
    }
    addIfAvailable(normalizeAtc4Code(attachedKey));
  }

  addIfAvailable(normalizeAtc4Code(block.innExpansionMeta?.meshUi));
  for (const key of Object.keys(block.innExpansionsByClass ?? {})) {
    addIfAvailable(normalizeAtc4Code(key));
  }
  for (const g of block.structuredAxis?.groups ?? []) {
    if (g.excludedByCochraneDefault) continue;
    addIfAvailable(normalizeAtc4Code(g.innExpansionMeta?.meshUi));
    for (const key of Object.keys(g.innExpansionsByClass ?? {})) {
      addIfAvailable(normalizeAtc4Code(key));
    }
  }

  // 3. Résolution ATC4 lorsque le bloc comporte une classe sans MeSH dédié ou dont le MeSH parent a été retiré (I ∩ C)
  const activeGroups = (block.structuredAxis?.groups ?? []).filter((g) => !g.excludedByCochraneDefault);
  const matchedDescNames = new Set(
    (block.descriptors || [])
      .filter((d) => {
        const k = normalizeMeshUiKey(d.meshId);
        return Boolean(k && (seenKeys.has(k) || routedMeshKeys.has(k)));
      })
      .map((d) => (d.descriptor || '').trim().toLowerCase())
  );
  const isGroupExcludedSuperclass = (g: { readonly meshDescriptors: readonly string[] }): boolean =>
    g.meshDescriptors.some((md) => excludedSuperclassDescNames.has(foldPharmaText(md)));

  const hasDrugClassGroup = activeGroups.some((g) => g.kind === 'drug_class');
  const hasUnmatchedDrugClassGroup = activeGroups.some((g) => {
    if (g.kind !== 'drug_class') return false;
    if (isGroupExcludedSuperclass(g)) return false;
    if (g.meshDescriptors.length === 0) return true;
    return !g.meshDescriptors.some((md) => matchedDescNames.has(md.trim().toLowerCase()));
  });

  const nonExcludedGroups = activeGroups.filter((g) => !isGroupExcludedSuperclass(g));
  const textSegments: string[] = [];
  if (!hasExcludedSuperclassDescriptor || nonExcludedGroups.length > 0) {
    if (block.originalText && !hasExcludedSuperclassDescriptor) textSegments.push(block.originalText);
    if (block.descriptor && !hasExcludedSuperclassDescriptor) textSegments.push(block.descriptor);
    for (const g of nonExcludedGroups) {
      if (g.labelFr) textSegments.push(g.labelFr);
      if (g.conceptEn) textSegments.push(g.conceptEn);
      for (const ft of g.freeTermsEn) textSegments.push(ft);
    }
    if (!hasExcludedSuperclassDescriptor) {
      for (const et of block.entryTerms ?? []) {
        textSegments.push(et);
      }
    }
  }
  const combinedRawText = textSegments.join(' | ');
  const combinedFoldedText = foldPharmaText(combinedRawText);

  const shouldTrySecondaryAtc4 =
    activeGroups.length > 0
      ? hasDrugClassGroup
        ? hasUnmatchedDrugClassGroup
        : results.length === 0 && !hasExcludedSuperclassDescriptor
      : results.length === 0 && !hasExcludedSuperclassDescriptor;

  if (shouldTrySecondaryAtc4 && combinedFoldedText) {
    // 3a. Signaux de classe antithrombotique majeurs sujets à collision D000925 (AOD / AVK / Anti-Xa / Anti-IIa)
    //     Protégés contre la négation (ex. "non-vitamin k antagonist oral anticoagulants" / "non-vka" ne déclenche jamais B01AA)
    if (hasUnnegatedRegexMatch(combinedRawText, VKA_CLASS_SIGNAL_RE)) {
      addIfAvailable('B01AA');
    }
    if (hasUnnegatedRegexMatch(combinedRawText, FACTOR_XA_CLASS_SIGNAL_RE)) {
      addIfAvailable('B01AF');
    }
    if (hasUnnegatedRegexMatch(combinedRawText, DIRECT_THROMBIN_CLASS_SIGNAL_RE)) {
      addIfAvailable('B01AE');
    }
    if (hasUnnegatedRegexMatch(combinedRawText, DOAC_CLASS_SIGNAL_RE)) {
      addIfAvailable('B01AF');
      addIfAvailable('B01AE');
    }
    if (
      hasUnnegatedRegexMatch(combinedRawText, INHALED_CORTICOSTEROID_PHRASE_RE) ||
      hasUnnegatedRegexMatch(combinedRawText, INHALED_CORTICOSTEROID_ACRONYM_RE)
    ) {
      addIfAvailable('R03BA');
    }
    if (hasUnnegatedRegexMatch(combinedRawText, SYSTEMIC_CORTICOSTEROID_SIGNAL_RE)) {
      addIfAvailable('H02AB');
    }

    // 3b. Correspondance exacte de libellé officiel OMS ATC4 (FR ou EN) dans le texte du bloc,
    //     protégée algorithmiquement contre les libellés homonymes (≥ 2 codes ATC4),
    //     les chapitres topiques/locaux et les libellés mono-mots trop génériques.
    const enLabelFreq = new Map<string, number>();
    const frLabelFreq = new Map<string, number>();
    for (const entry of Object.values(atc4Map)) {
      const enKey = foldPharmaText(entry.labelEn || '');
      const frKey = foldPharmaText(entry.labelFr || '');
      if (enKey) enLabelFreq.set(enKey, (enLabelFreq.get(enKey) ?? 0) + 1);
      if (frKey) frLabelFreq.set(frKey, (frLabelFreq.get(frKey) ?? 0) + 1);
    }

    const paddedText = ` ${combinedFoldedText} `;
    for (const [code, entry] of Object.entries(atc4Map)) {
      if (coveredAtc4s.has(code) || candidateAtc4Codes.has(code)) continue;
      if (TOPICAL_OR_LOCAL_ATC3_PREFIXES.has(code.slice(0, 3).toUpperCase())) continue;

      const enFold = foldPharmaText(entry.labelEn || '');
      const frFold = foldPharmaText(entry.labelFr || '');
      const isUniqueSpecificEn = isEligibleAtc4LabelMatch(enFold, enLabelFreq.get(enFold) ?? 0);
      const isUniqueSpecificFr = isEligibleAtc4LabelMatch(frFold, frLabelFreq.get(frFold) ?? 0);

      if (
        (isUniqueSpecificEn && hasUnnegatedFoldedPhrase(paddedText, enFold)) ||
        (isUniqueSpecificFr && hasUnnegatedFoldedPhrase(paddedText, frFold))
      ) {
        addIfAvailable(code);
      }
    }

    // 3c. Inférence inverse par DCI présentes sur un bloc exprimant une classe thérapeutique
    //     (ex. après retrait de D000925 par collision I ∩ C, ou après un patch add_synonyms)
    const hasClassIntent = hasDrugClassGroup || CLASS_INTENT_TEXT_RE.test(combinedRawText);
    if (candidateAtc4Codes.size === 0 && hasClassIntent) {
      const blockTermSet = new Set<string>();
      const collectTerm = (rawTerm: string | undefined) => {
        const clean = (rawTerm || '').trim().toLowerCase().replace(/\s+/g, ' ');
        if (clean.length >= 4) blockTermSet.add(clean);
      };
      if (!hasExcludedSuperclassDescriptor) {
        for (const et of block.entryTerms ?? []) collectTerm(et);
        for (const exp of block.expandedInnTerms ?? []) collectTerm(exp);
      }
      for (const g of nonExcludedGroups) {
        collectTerm(g.conceptEn);
        for (const t of g.freeTermsEn) collectTerm(t);
        for (const t of g.scrTerms) collectTerm(t);
        for (const t of g.expandedInnTerms ?? []) collectTerm(t);
      }

      if (blockTermSet.size > 0) {
        for (const [code, entry] of Object.entries(atc4Map)) {
          if (coveredAtc4s.has(code) || candidateAtc4Codes.has(code)) continue;
          const matchesMol = entry.molecules.some(
            (m) =>
              blockTermSet.has(m.inn.trim().toLowerCase()) ||
              (m.aliases ?? []).some((al) => blockTermSet.has(al.trim().toLowerCase()))
          );
          const matchesIntl = (entry.internationalInns ?? []).some((intl) =>
            blockTermSet.has(intl.trim().toLowerCase())
          );
          if (matchesMol || matchesIntl) {
            addIfAvailable(code);
          }
        }
      }
    }
  }

  for (const code of Array.from(candidateAtc4Codes).sort()) {
    const rawEntry = atc4Map[code];
    // Si un descripteur MeSH dédié existe dans artifact.classes et n'a pas été retiré, préférer sa fiche MeSH,
    // sauf pour les classes secondaires ATC4 explicites (on garde la clé ATC4:XXXXX si le MeSH n'est pas sur le bloc).
    const linkedUi = rawEntry?.linkedMeshUi;
    if (linkedUi && seenKeys.has(linkedUi.trim().toUpperCase())) {
      continue;
    }
    const foundAtc4 = lookupPharmaClassByAtc4Sync(artifact, code);
    if (foundAtc4) {
      addResult(foundAtc4);
    }
  }

  return results;
}

/**
 * Résolution asynchrone complète pour un bloc `I` ou `C` (MeSH `Dxxxxxx` + clé secondaire `ATC4`).
 */
export async function lookupPharmaClassesForBlock(
  block: PharmaBlockResolutionInput,
  context?: PharmaDisplayContext
): Promise<readonly PharmaClassLookupResult[]> {
  if (block.picoType && block.picoType !== 'I' && block.picoType !== 'C') {
    return [];
  }
  const artifact = await loadPharmaIndex();
  return lookupPharmaClassesForBlockSync(artifact, block, context);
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
 * Vérifie si un terme libre correspond à une DCI internationale OMS ATC de la classe.
 */
export function matchTermToPharmaInternationalInn(
  cls: Pick<PharmaClassLookupResult, 'internationalInns'>,
  rawTerm: string
): string | null {
  const norm = rawTerm.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!norm) return null;
  for (const intl of cls.internationalInns ?? []) {
    if (intl === norm) {
      return intl;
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

interface PharmaSearchCatalogEntry {
  readonly result: PharmaClassLookupResult;
  readonly meshUiFolded: string;
  readonly atcCodesFolded: readonly string[];
  readonly labelFrFolded: string;
  readonly meshLabelFolded: string;
  readonly allFrLabelsFolded: readonly string[];
  readonly allEnLabelsFolded: readonly string[];
  readonly innsFolded: readonly string[];
  readonly isMeshPrimary: boolean;
}

const searchCatalogCache = new WeakMap<PharmaIndexArtifact, readonly PharmaSearchCatalogEntry[]>();

function buildPharmaSearchCatalog(
  artifact: PharmaIndexArtifact
): readonly PharmaSearchCatalogEntry[] {
  const cached = searchCatalogCache.get(artifact);
  if (cached) return cached;

  const entries: PharmaSearchCatalogEntry[] = [];
  const atc4Map = artifact.atc4Classes ?? {};

  // 1. Les 310 classes MeSH Dxxxxxx, enrichies des libellés FR de leurs sous-classes ATC4 associées
  for (const meshUi of Object.keys(artifact.classes)) {
    const base = lookupPharmaClassByMeshIdSync(artifact, meshUi);
    if (!base) continue;

    const frLabels: string[] = [];
    const enLabels: string[] = [base.meshLabel];
    const seenFr = new Set<string>();
    const seenEn = new Set<string>([foldPharmaText(base.meshLabel)]);

    for (const code of base.atcCodes) {
      const atcEntry = atc4Map[code.trim().toUpperCase()];
      if (!atcEntry) continue;
      if (atcEntry.labelFr) {
        const foldedFr = foldPharmaText(atcEntry.labelFr);
        if (foldedFr && !seenFr.has(foldedFr)) {
          seenFr.add(foldedFr);
          frLabels.push(atcEntry.labelFr);
        }
      }
      if (atcEntry.labelEn) {
        const foldedEn = foldPharmaText(atcEntry.labelEn);
        if (foldedEn && !seenEn.has(foldedEn)) {
          seenEn.add(foldedEn);
          enLabels.push(atcEntry.labelEn);
        }
      }
    }

    const displayLabelFr = frLabels.slice(0, 2).join(' / ') || undefined;
    const enrichedResult: PharmaClassLookupResult = displayLabelFr
      ? { ...base, labelFr: displayLabelFr }
      : base;

    const inns = new Set<string>();
    for (const m of base.molecules) {
      inns.add(foldPharmaText(m.inn));
      for (const alias of m.aliases) {
        const f = foldPharmaText(alias);
        if (f) inns.add(f);
      }
    }
    for (const intl of base.internationalInns) {
      const f = foldPharmaText(intl);
      if (f) inns.add(f);
    }

    entries.push({
      result: enrichedResult,
      meshUiFolded: foldPharmaText(base.meshUi),
      atcCodesFolded: base.atcCodes.map((c) => foldPharmaText(c)).filter(Boolean),
      labelFrFolded: foldPharmaText(displayLabelFr || ''),
      meshLabelFolded: foldPharmaText(base.meshLabel),
      allFrLabelsFolded: frLabels.map(foldPharmaText).filter(Boolean),
      allEnLabelsFolded: enLabels.map(foldPharmaText).filter(Boolean),
      innsFolded: Array.from(inns).filter(Boolean),
      isMeshPrimary: true
    });
  }

  // 2. Les sous-classes ATC4 non déjà couvertes par un linkedMeshUi présent dans classes
  for (const [code, rawAtc] of Object.entries(atc4Map)) {
    const linkedUi = rawAtc.linkedMeshUi?.trim().toUpperCase();
    if (linkedUi && artifact.classes[linkedUi]) {
      continue;
    }
    const atcResult = lookupPharmaClassByAtc4Sync(artifact, code);
    if (!atcResult) continue;

    const inns = new Set<string>();
    for (const m of atcResult.molecules) {
      inns.add(foldPharmaText(m.inn));
      for (const alias of m.aliases) {
        const f = foldPharmaText(alias);
        if (f) inns.add(f);
      }
    }
    for (const intl of atcResult.internationalInns) {
      const f = foldPharmaText(intl);
      if (f) inns.add(f);
    }

    entries.push({
      result: atcResult,
      meshUiFolded: foldPharmaText(atcResult.meshUi),
      atcCodesFolded: [foldPharmaText(code)],
      labelFrFolded: foldPharmaText(atcResult.labelFr || ''),
      meshLabelFolded: foldPharmaText(atcResult.meshLabel),
      allFrLabelsFolded: atcResult.labelFr ? [foldPharmaText(atcResult.labelFr)] : [],
      allEnLabelsFolded: [foldPharmaText(atcResult.meshLabel)],
      innsFolded: Array.from(inns).filter(Boolean),
      isMeshPrimary: false
    });
  }

  searchCatalogCache.set(artifact, entries);
  return entries;
}

/**
 * Variantes morphologiques purement génériques (cognats biomédicaux FR ↔ EN, zéro dictionnaire en dur)
 * permettant à une saisie francophone plurielle/adjectivale (ex. `antipsychotiques`, `inhibiteurs`,
 * `anticoagulants`) de matcher les libellés officiels NLM/OMS sans liste de traductions codée en dur.
 */
function expandGenericBiomedicalTokenVariants(tok: string): readonly string[] {
  const variants = new Set<string>([tok]);
  if (tok.length >= 6) {
    if (/iques?$/.test(tok)) {
      variants.add(tok.replace(/iques?$/, 'ic'));
    }
    if (/eurs?$/.test(tok)) {
      variants.add(tok.replace(/eurs?$/, 'or'));
    }
    if (/antes?$/.test(tok)) {
      variants.add(tok.replace(/antes?$/, 'ant'));
    }
    if (/[^sui]s$/.test(tok)) {
      variants.add(tok.slice(0, -1));
    }
  }
  return Array.from(variants);
}

/**
 * Recherche locale bilingue (FR/EN, code ATC4, MeSH UI, DCI / alias) sur un artefact BDPM/ATC chargé.
 * Zéro appel réseau.
 */
export function searchPharmaClassesInArtifactSync(
  artifact: PharmaIndexArtifact,
  query: string,
  limit = 12
): readonly PharmaClassLookupResult[] {
  const foldedQuery = foldPharmaText(query);
  if (!foldedQuery || limit <= 0) {
    return [];
  }
  const tokens = foldedQuery.split(' ').filter((t) => t.length >= 2);
  if (tokens.length === 0) {
    return [];
  }
  const tokenVariantGroups = tokens.map(expandGenericBiomedicalTokenVariants);

  const catalog = buildPharmaSearchCatalog(artifact);
  const scored: Array<{ readonly result: PharmaClassLookupResult; readonly score: number }> = [];

  for (const entry of catalog) {
    const tokenMatchesEntry = (variants: readonly string[]): boolean =>
      variants.some(
        (tok) =>
          entry.meshUiFolded.includes(tok) ||
          entry.atcCodesFolded.some((c) => c.includes(tok)) ||
          entry.allFrLabelsFolded.some((l) => l.includes(tok)) ||
          entry.allEnLabelsFolded.some((l) => l.includes(tok)) ||
          entry.innsFolded.some((inn) => inn.includes(tok))
      );

    if (!tokenVariantGroups.every(tokenMatchesEntry)) {
      continue;
    }

    let score = 0;
    if (
      entry.meshUiFolded === foldedQuery ||
      entry.atcCodesFolded.some((c) => c === foldedQuery)
    ) {
      score += 1000;
      if (entry.atcCodesFolded.length === 1) {
        score += 40;
      }
    } else if (entry.atcCodesFolded.some((c) => c.startsWith(foldedQuery))) {
      score += 650;
    }

    if (entry.meshLabelFolded === foldedQuery || entry.labelFrFolded === foldedQuery) {
      score += 650;
    } else if (
      entry.allFrLabelsFolded.some((l) => l === foldedQuery) ||
      entry.allEnLabelsFolded.some((l) => l === foldedQuery)
    ) {
      score += 420;
    } else if (
      entry.meshLabelFolded.startsWith(foldedQuery) ||
      entry.labelFrFolded.startsWith(foldedQuery)
    ) {
      score += 380;
    } else if (
      entry.allFrLabelsFolded.some((l) => l.startsWith(foldedQuery)) ||
      entry.allEnLabelsFolded.some((l) => l.startsWith(foldedQuery))
    ) {
      score += 260;
    } else if (
      entry.meshLabelFolded.includes(foldedQuery) ||
      entry.labelFrFolded.includes(foldedQuery)
    ) {
      score += 220;
    } else if (
      entry.allFrLabelsFolded.some((l) => l.includes(foldedQuery)) ||
      entry.allEnLabelsFolded.some((l) => l.includes(foldedQuery))
    ) {
      score += 170;
    }

    if (entry.innsFolded.some((inn) => inn === foldedQuery)) {
      score += 180;
    } else if (entry.innsFolded.some((inn) => inn.startsWith(foldedQuery))) {
      score += 110;
    } else if (entry.innsFolded.some((inn) => inn.includes(foldedQuery))) {
      score += 70;
    }

    if (entry.isMeshPrimary) {
      score += 15;
    }
    if (entry.atcCodesFolded.length === 1) {
      score += 20;
    }
    score += Math.min(15, entry.result.molecules.length);

    scored.push({ result: entry.result, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.result.meshLabel.localeCompare(b.result.meshLabel);
  });

  return scored.slice(0, limit).map((item) => item.result);
}

/**
 * Helper synchrone utilisant l'artefact BDPM/ATC en cache (après `loadPharmaIndex()`) ou fourni explicitement.
 * Zéro appel réseau.
 */
export function searchPharmaClassesSync(
  query: string,
  limit = 12,
  artifact?: PharmaIndexArtifact
): readonly PharmaClassLookupResult[] {
  const effectiveArtifact = artifact ?? cachedArtifact;
  if (!effectiveArtifact) {
    return [];
  }
  return searchPharmaClassesInArtifactSync(effectiveArtifact, query, limit);
}

/**
 * Recherche locale bilingue avec chargement paresseux automatique de l'index BDPM/ATC (0 appel réseau).
 */
export async function searchPharmaClasses(
  query: string,
  limit = 12
): Promise<readonly PharmaClassLookupResult[]> {
  const artifact = await loadPharmaIndex();
  return searchPharmaClassesInArtifactSync(artifact, query, limit);
}

/**
 * Mots-outils pharmacologiques génériques exclus du calcul de pertinence dans `resolveVerifiedPharmaHints`
 * afin qu'un terme générique (`blockers`, `inhibitors`, `receptors`, etc.) ne puisse jamais porter
 * à lui seul une correspondance trompeuse (ex. `"Dopamine receptor blockers"` ≠ `"Beta-Blockers"`).
 */
const PHARMA_HINT_GENERIC_STOPWORDS = new Set<string>([
  'agent',
  'agents',
  'drug',
  'drugs',
  'inhibitor',
  'inhibitors',
  'blocker',
  'blockers',
  'antagonist',
  'antagonists',
  'agonist',
  'agonists',
  'modulator',
  'modulators',
  'medication',
  'medications',
  'preparation',
  'preparations',
  'medicament',
  'medicaments',
  'inhibiteur',
  'inhibiteurs',
  'antagoniste',
  'antagonistes',
  'agoniste',
  'agonistes',
  'bloqueur',
  'bloqueurs',
  'recepteur',
  'recepteurs',
  'receptor',
  'receptors',
  'derivative',
  'derivatives',
  'derive',
  'derives',
  'compound',
  'compounds',
  'compose',
  'composes',
  'analog',
  'analogs',
  'analogue',
  'analogues',
  'substitute',
  'substitutes',
  'substitut',
  'substituts',
  'therapeutics',
  'therapies',
  'stimulant',
  'stimulants',
  'depressant',
  'depressants',
  'releaser',
  'releasers',
  'sensitizer',
  'sensitizers',
  'supplement',
  'supplements',
  'oral',
  'oraux',
  'orales',
  'topical',
  'topiques',
  'systemic',
  'systemiques',
  'selective',
  'selectifs',
  'selectives',
  'direct',
  'directs',
  'directes',
  'central',
  'centraux',
  'peripheral',
  'peripheriques',
  'acting',
  'channel',
  'canaux',
  'pump',
  'pompe',
  'classe',
  'classes',
  'class',
  'therapeutique',
  'therapeutiques',
  'therapeutic',
  'de',
  'du',
  'des',
  'la',
  'le',
  'les',
  'of',
  'the',
  'and',
  'or',
  'in',
  'en',
  'au',
  'aux',
  'for',
  'pour',
  'sur',
  'par',
  'avec',
  'sans'
]);

function isCandidateRelevantForPharmaHint(
  hintFolded: string,
  entry: PharmaSearchCatalogEntry
): boolean {
  // 1. Correspondance exacte normalisée sur identifiant, code ATC4, libellé FR/EN ou DCI/alias
  if (
    entry.meshUiFolded === hintFolded ||
    entry.atcCodesFolded.some((c) => c === hintFolded) ||
    entry.meshLabelFolded === hintFolded ||
    entry.labelFrFolded === hintFolded ||
    entry.allFrLabelsFolded.some((l) => l === hintFolded) ||
    entry.allEnLabelsFolded.some((l) => l === hintFolded) ||
    entry.innsFolded.some((inn) => inn === hintFolded)
  ) {
    return true;
  }

  // 2. Sinon, exiger au moins un token discriminant (hors mots-outils génériques)
  //    ET une couverture >= 80 % des tokens discriminants sur au moins un libellé cible ou une DCI
  const rawTokens = hintFolded.split(' ').filter((t) => t.length >= 2);
  const discriminantTokens = rawTokens.filter((t) => !PHARMA_HINT_GENERIC_STOPWORDS.has(t));
  if (discriminantTokens.length === 0) {
    return false;
  }

  const targetTexts: string[] = [
    entry.meshLabelFolded,
    entry.labelFrFolded,
    ...entry.allFrLabelsFolded,
    ...entry.allEnLabelsFolded,
    ...entry.innsFolded
  ].filter(Boolean);

  const tokenMatchesTarget = (tok: string, target: string): boolean => {
    const variants = expandGenericBiomedicalTokenVariants(tok);
    const targetWords = target.split(' ').filter(Boolean);
    return variants.some(
      (v) =>
        target.includes(v) ||
        targetWords.some((tw) => tw.startsWith(v) || (v.length >= 5 && v.startsWith(tw) && tw.length >= 5))
    );
  };

  for (const target of targetTexts) {
    let matched = 0;
    for (const tok of discriminantTokens) {
      if (tokenMatchesTarget(tok, target)) {
        matched += 1;
      }
    }
    if (matched / discriminantTokens.length >= 0.8) {
      return true;
    }
  }

  return false;
}

function isPharmaClassAlreadyOnBlock(
  cls: PharmaClassLookupResult,
  existingBlock?: PharmaBlockResolutionInput
): boolean {
  if (!existingBlock) return false;
  const clsMeshUi = cls.meshUi.trim().toUpperCase();
  const clsAtc4Key = cls.atc4Key ? `ATC4:${cls.atc4Key.trim().toUpperCase()}` : null;
  const clsLabelFolded = foldPharmaText(cls.meshLabel);

  for (const key of existingBlock.attachedPharmaClassKeys ?? []) {
    const normKey = key.trim().toUpperCase();
    if (normKey === clsMeshUi || (clsAtc4Key && normKey === clsAtc4Key)) {
      return true;
    }
  }

  for (const desc of existingBlock.descriptors ?? []) {
    const descUi = (desc.meshId || '').trim().toUpperCase();
    if (descUi && descUi === clsMeshUi) {
      return true;
    }
    if (clsLabelFolded && foldPharmaText(desc.descriptor || '') === clsLabelFolded) {
      return true;
    }
  }

  return false;
}

/**
 * Résout de manière pure et synchrone (zéro appel réseau, zéro hallucination) une liste de hints
 * de classes pharmacologiques proposés par l'audit IA contre l'index officiel `bdpm-mesh-inn-index.json`.
 * Exclut les correspondances faibles sur mots-outils génériques et les classes déjà présentes sur le bloc.
 */
export function resolveVerifiedPharmaHints(
  hints: readonly string[] | undefined,
  existingBlock?: PharmaBlockResolutionInput,
  limit = 5,
  artifact?: PharmaIndexArtifact
): readonly PharmaClassLookupResult[] {
  const effectiveArtifact = artifact ?? cachedArtifact;
  if (!effectiveArtifact || !hints || hints.length === 0 || limit <= 0) {
    return [];
  }

  const catalog = buildPharmaSearchCatalog(effectiveArtifact);
  const entryByKey = new Map<string, PharmaSearchCatalogEntry>();
  for (const entry of catalog) {
    entryByKey.set(entry.result.meshUi.trim().toUpperCase(), entry);
  }

  const verified: PharmaClassLookupResult[] = [];
  const seenKeys = new Set<string>();

  for (const rawHint of hints) {
    if (verified.length >= limit) break;
    const hintFolded = foldPharmaText(rawHint);
    if (hintFolded.length < 2) continue;

    let candidates = searchPharmaClassesSync(rawHint, 5, effectiveArtifact);
    if (candidates.length === 0) {
      const discriminantTokens = hintFolded
        .split(' ')
        .filter((t) => t.length >= 2 && !PHARMA_HINT_GENERIC_STOPWORDS.has(t));
      if (discriminantTokens.length > 0) {
        candidates = searchPharmaClassesSync(discriminantTokens.join(' '), 5, effectiveArtifact);
      }
    }
    for (const candidate of candidates) {
      const dedupKey = (
        candidate.meshUi || (candidate.atc4Key ? `ATC4:${candidate.atc4Key}` : '')
      )
        .trim()
        .toUpperCase();
      if (!dedupKey || seenKeys.has(dedupKey)) continue;

      const entry = entryByKey.get(dedupKey);
      if (!entry || !isCandidateRelevantForPharmaHint(hintFolded, entry)) {
        continue;
      }

      if (isPharmaClassAlreadyOnBlock(candidate, existingBlock)) {
        seenKeys.add(dedupKey);
        break;
      }

      seenKeys.add(dedupKey);
      verified.push(candidate);
      break;
    }
  }

  return verified;
}

/**
 * Variante asynchrone de `resolveVerifiedPharmaHints` qui charge paresseusement l'index BDPM/ATC
 * si nécessaire (0 appel réseau).
 */
export async function resolveVerifiedPharmaHintsAsync(
  hints: readonly string[] | undefined,
  existingBlock?: PharmaBlockResolutionInput,
  limit = 5
): Promise<readonly PharmaClassLookupResult[]> {
  if (!hints || hints.length === 0 || limit <= 0) {
    return [];
  }
  const artifact = await loadPharmaIndex();
  return resolveVerifiedPharmaHints(hints, existingBlock, limit, artifact);
}

/**
 * Enregistre de façon pure la clé d'une classe BDPM/ATC (`Dxxxxxx` ou `ATC4:XXXXX`) sur la liste
 * `attachedPharmaClassKeys` d'un bloc afin que `lookupPharmaClassesForBlock` ouvre immédiatement
 * son tiroir DCI (y compris pour une sous-classe `atc4_secondary` sans `linkedMeshUi`).
 */
export function registerAttachedPharmaClassKey(
  existingKeys: readonly string[] | undefined,
  cls: Pick<PharmaClassLookupResult, 'meshUi' | 'atc4Key'>
): string[] {
  const key = (cls.meshUi || (cls.atc4Key ? `ATC4:${cls.atc4Key}` : '')).trim().toUpperCase();
  const base = (existingKeys ?? []).map((k) => k.trim().toUpperCase()).filter(Boolean);
  if (!key || base.includes(key)) {
    return base;
  }
  return [...base, key];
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
