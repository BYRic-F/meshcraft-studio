/**
 * Extracteur PubMed Central (PMC) JATS XML Open Access — 100 % navigateur (DOMParser natif)
 * avec repli parseur XML pur TS sous Node/Vitest (0 dépendance npm, 0 modification CSP).
 *
 * - Télécharge 1 `PMCID` par requête via `/api/ncbi/efetch.fcgi` (cadencé par `enqueueNcbiSlot(250)`).
 * - Garde-fous embargo/non-OA : exige `<body>`, absence de notice de restriction, >= 1 500 car. utiles
 *   et >= 2 `<sec>` ou >= 4 `<p>` ; sinon retourne `status: 'pmc_unavailable'` (0 appel LLM).
 * - Extraction IMRaD JATS sélective (Abstract, Methods, Results, Tables, Limitations/35 % finaux de
 *   Discussion, Funding/COI, Trial Registration ; exclusion References/Acknowledgements/Intro/Investigators).
 * - Mapping déterministe `[Page K]` <-> `locationLabel` pour réutiliser les prompts/schémas RoB & Matrice
 *   sans aucune modification de schéma OpenAI.
 */

import { PROTOCOL_REGISTRY_MENTION_RE } from './ai/shared';
import { inspectResponseForAuthInvalidation } from './authService';
import { abortableDelay, enqueueNcbiSlot } from './pubmedApi';
import type { StudyPdfMetadata } from './robDecisionEngine';
import { normalizePmcId } from './studyRecordTypes';

export const PMC_MIN_BODY_NON_SPACE_CHARS = 1_500;
export const PMC_MAX_SINGLE_TABLE_CHARS = 4_000;
export const PMC_MAX_TOTAL_TABLES_CHARS = 12_000;
export const PMC_MAX_PREPARED_CHARS = 50_000;
export const PMC_EFETCH_INTERVAL_MS = 250;
export const PMC_EFETCH_TIMEOUT_MS = 14_000;
export const PMC_DOWNLOAD_CONCURRENCY = 2;

const PMC_RESTRICTION_NOTICE_RE =
  /does not allow downloading of the full text|not available in xml form|embargoed|full text is not available/i;

const INTRO_SECTION_RE = /^(?:\d{1,2}\.?\s+)?(?:introduction|background)\b/i;
const DISCUSSION_SECTION_RE = /^(?:\d{1,2}\.?\s+)?discussion\b/i;
const LIMITATIONS_SECTION_RE =
  /\b(?:limitations?|strengths?(?:\s+and\s+limitations?)?|methodolog(?:y|ical)\s+considerations?|weaknesses?|potential\s+bias(?:es)?)\b/i;
const EXCLUDED_BOILERPLATE_SECTION_RE =
  /^(?:\d{1,2}\.?\s+)?(?:acknowledg(?:e)?ments?|remerciements?|author\s+contributions?|contributors?|contributions?\s+des\s+auteurs|list\s+of\s+(?:investigators?|collaborators?)|(?:study\s+)?(?:investigators?|collaborators?)(?:\s+(?:list|group))?|references|bibliography|abbreviations)\b/i;
const FUNDING_COI_TRIAL_RE =
  /\b(?:funding|grant|financial\s+support|sponsor|conflict(?:s)?\s+of\s+interest|competing\s+interests?|disclosures?|declarations?|trial\s+registration|ethics|ethical\s+approval|data\s+availability)\b/i;

export interface PmcExtractedDocument {
  readonly status: 'ok';
  readonly pmcid: string;
  readonly preparedText: string;
  readonly sectionMap: Readonly<Record<number, string>>;
  readonly pdfMeta: StudyPdfMetadata;
  readonly imageOnlyTableCount: number;
}

export interface PmcUnavailableResult {
  readonly status: 'pmc_unavailable';
  readonly pmcid: string;
  readonly reason: string;
}

export interface PmcNetworkErrorResult {
  readonly status: 'network_error';
  readonly pmcid: string;
  readonly reason: string;
}

export interface PmcFatalAuthResult {
  readonly status: 'fatal_auth';
  readonly pmcid: string;
  readonly reason: string;
}

export interface PmcMissingKeyResult {
  readonly status: 'missing_key';
  readonly pmcid: string;
  readonly reason: string;
}

export type PmcXmlExtractionResult =
  | PmcExtractedDocument
  | PmcUnavailableResult
  | PmcNetworkErrorResult
  | PmcFatalAuthResult
  | PmcMissingKeyResult;

// ============================================================================
// 1. ADAPTATEUR XML UNIFIÉ (DOMParser NAVIGATEUR + PARSEUR PUR TS NODE/VITEST)
// ============================================================================

interface XmlElementNode {
  readonly tagName: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly XmlElementNode[];
  readonly textContent: string;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function normalizeTagName(raw: string): string {
  const lower = raw.trim().toLowerCase();
  const colonIdx = lower.indexOf(':');
  return colonIdx >= 0 ? lower.slice(colonIdx + 1) : lower;
}

function wrapDomElement(el: Element): XmlElementNode {
  const attrs: Record<string, string> = {};
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    if (attr) {
      attrs[normalizeTagName(attr.name)] = attr.value;
    }
  }
  const children: XmlElementNode[] = [];
  for (let i = 0; i < el.children.length; i++) {
    const child = el.children[i];
    if (child) {
      children.push(wrapDomElement(child));
    }
  }
  return {
    tagName: normalizeTagName(el.tagName),
    attrs,
    children,
    textContent: el.textContent ?? ''
  };
}

function parseAttributes(rawAttrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(rawAttrStr)) !== null) {
    const name = normalizeTagName(match[1]);
    const val = decodeXmlEntities(match[2] ?? match[3] ?? '');
    attrs[name] = val;
  }
  return attrs;
}

interface MutableXmlNode {
  readonly tagName: string;
  readonly attrs: Record<string, string>;
  readonly children: MutableXmlNode[];
  readonly textParts: string[];
}

function finalizeMutableNode(node: MutableXmlNode): XmlElementNode {
  const finalizedChildren = node.children.map(finalizeMutableNode);
  return {
    tagName: node.tagName,
    attrs: node.attrs,
    children: finalizedChildren,
    textContent: node.textParts.join('')
  };
}

function parseXmlPureTs(xml: string): XmlElementNode | null {
  // Retirer déclarations XML, DOCTYPE et commentaires avant tokenisation
  const cleaned = xml
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  const root: MutableXmlNode = {
    tagName: '__root__',
    attrs: {},
    children: [],
    textParts: []
  };
  const stack: MutableXmlNode[] = [root];

  const tokenRe = /<!\[CDATA\[([\s\S]*?)\]\]>|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)((?:\s+[^>]*?)?)(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(cleaned)) !== null) {
    const cdata = match[1];
    const closeTag = match[2];
    const openTag = match[3];
    const rawAttrs = match[4] ?? '';
    const selfClose = match[5] === '/';
    const textChunk = match[6];

    if (cdata !== undefined) {
      for (const ancestor of stack) {
        ancestor.textParts.push(cdata);
      }
      continue;
    }

    if (textChunk !== undefined) {
      const decoded = decodeXmlEntities(textChunk);
      for (const ancestor of stack) {
        ancestor.textParts.push(decoded);
      }
      continue;
    }

    if (openTag !== undefined) {
      const node: MutableXmlNode = {
        tagName: normalizeTagName(openTag),
        attrs: parseAttributes(rawAttrs),
        children: [],
        textParts: []
      };
      stack[stack.length - 1].children.push(node);
      if (!selfClose) {
        stack.push(node);
      }
      continue;
    }

    if (closeTag !== undefined) {
      const targetName = normalizeTagName(closeTag);
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === targetName) {
          stack.length = i;
          break;
        }
      }
    }
  }

  const firstElement = root.children[0];
  return firstElement ? finalizeMutableNode(firstElement) : null;
}

function parseXmlDocument(xml: string): XmlElementNode | null {
  if (!xml || !xml.trim()) return null;
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const parserError = doc.querySelector('parsererror');
      if (!parserError && doc.documentElement) {
        return wrapDomElement(doc.documentElement);
      }
    } catch {
      // Fallback pur TS ci-dessous
    }
  }
  return parseXmlPureTs(xml);
}

// ============================================================================
// 2. HELPERS DE PARCOURS JATS
// ============================================================================

function findFirstDescendant(node: XmlElementNode, tagName: string): XmlElementNode | null {
  for (const child of node.children) {
    if (child.tagName === tagName) return child;
    const nested = findFirstDescendant(child, tagName);
    if (nested) return nested;
  }
  return null;
}

function findAllDescendants(
  node: XmlElementNode,
  tagName: string,
  stopInsideTags: ReadonlySet<string> = new Set()
): XmlElementNode[] {
  const found: XmlElementNode[] = [];
  const walk = (curr: XmlElementNode): void => {
    for (const child of curr.children) {
      if (stopInsideTags.has(child.tagName)) continue;
      if (child.tagName === tagName) {
        found.push(child);
      }
      walk(child);
    }
  };
  walk(node);
  return found;
}

function getDirectChildren(node: XmlElementNode, tagName: string): XmlElementNode[] {
  return node.children.filter((c) => c.tagName === tagName);
}

function cleanInlineText(raw: string): string {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractNodeTextExcluding(
  node: XmlElementNode,
  excludedTags: ReadonlySet<string>
): string {
  if (excludedTags.has(node.tagName)) return '';
  if (node.children.length === 0) {
    return cleanInlineText(node.textContent);
  }
  // Pour les nœuds mixtes simples (ex. <p> avec <italic>/<xref>), si aucun descendant exclu n'est présent,
  // utiliser directement `node.textContent` afin de préserver la ponctuation et les espaces exacts.
  const hasExcludedDescendant = (curr: XmlElementNode): boolean => {
    for (const child of curr.children) {
      if (excludedTags.has(child.tagName) || hasExcludedDescendant(child)) {
        return true;
      }
    }
    return false;
  };
  if (!hasExcludedDescendant(node)) {
    return cleanInlineText(node.textContent);
  }
  const parts: string[] = [];
  for (const child of node.children) {
    if (excludedTags.has(child.tagName)) continue;
    const t = extractNodeTextExcluding(child, excludedTags);
    if (t) parts.push(t);
  }
  return cleanInlineText(parts.join(' '));
}

function countNonSpaceChars(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code !== 32 && code !== 9 && code !== 10 && code !== 13 && code !== 160) {
      count += 1;
    }
  }
  return count;
}

function extractRegistrySentences(text: string): string[] {
  const clean = cleanInlineText(text);
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?])\s+/);
  const kept: string[] = [];
  const seen = new Set<string>();
  for (const sentence of sentences) {
    PROTOCOL_REGISTRY_MENTION_RE.lastIndex = 0;
    if (PROTOCOL_REGISTRY_MENTION_RE.test(sentence)) {
      const trimmed = sentence.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        kept.push(trimmed);
      }
    }
  }
  return kept;
}

// ============================================================================
// 3. SÉRIALISATION SÉCURISÉE DES TABLEAUX JATS (<table-wrap>)
// ============================================================================

interface TableBudgetState {
  usedChars: number;
  imageOnlyTableCount: number;
  truncatedAny: boolean;
  readonly seenTableKeys: Set<string>;
}

function serializeTableRow(tr: XmlElementNode): string {
  const cells = tr.children.filter((c) => c.tagName === 'th' || c.tagName === 'td');
  if (cells.length === 0) return cleanInlineText(tr.textContent);
  return cells.map((c) => cleanInlineText(c.textContent).replace(/\|/g, '/')).join(' | ');
}

function serializeTableWrap(
  tableWrap: XmlElementNode,
  budget: TableBudgetState,
  fallbackIndex: number
): { readonly label: string; readonly text: string } | null {
  const labelNode = findFirstDescendant(tableWrap, 'label');
  const captionNode = findFirstDescendant(tableWrap, 'caption');
  const labelText = cleanInlineText(labelNode?.textContent ?? '') || `Table ${fallbackIndex}`;
  const captionText = cleanInlineText(captionNode?.textContent ?? '');
  const dedupKey = `${tableWrap.attrs.id ?? ''}::${labelText.toLowerCase()}::${captionText.slice(0, 60).toLowerCase()}`;
  if (budget.seenTableKeys.has(dedupKey)) {
    return null;
  }
  budget.seenTableKeys.add(dedupKey);

  const tableEl = findFirstDescendant(tableWrap, 'table');
  const graphicEl = findFirstDescendant(tableWrap, 'graphic');

  // Tableau image sans <table> structuré
  if (!tableEl && graphicEl) {
    budget.imageOnlyTableCount += 1;
    const desc = captionText || labelText;
    return {
      label: labelText,
      text: `[${labelText} — image non extractible en XML : "${desc.slice(0, 180)}" ; vérifier le PDF pour les valeurs détaillées]`
    };
  }

  if (!tableEl) {
    return null;
  }

  const remainingTotal = PMC_MAX_TOTAL_TABLES_CHARS - budget.usedChars;
  if (remainingTotal <= 120) {
    budget.truncatedAny = true;
    return {
      label: labelText,
      text: `[${labelText}${captionText ? ` — ${captionText.slice(0, 120)}` : ''} : omis, plafond cumulé des tableaux (${PMC_MAX_TOTAL_TABLES_CHARS} car.) atteint]`
    };
  }

  const singleCap = Math.min(PMC_MAX_SINGLE_TABLE_CHARS, remainingTotal);
  const thead = findFirstDescendant(tableEl, 'thead');
  const tbodies = getDirectChildren(tableEl, 'tbody');
  const headerRows = thead ? findAllDescendants(thead, 'tr') : [];
  const bodyRows =
    tbodies.length > 0
      ? tbodies.flatMap((tb) => findAllDescendants(tb, 'tr'))
      : findAllDescendants(tableEl, 'tr').filter((r) => !headerRows.includes(r));

  const lines: string[] = [];
  const titleLine = captionText ? `${labelText}: ${captionText.slice(0, 260)}` : labelText;
  lines.push(titleLine);

  for (const hr of headerRows) {
    const rowStr = serializeTableRow(hr);
    if (rowStr) lines.push(rowStr);
  }

  let usedHere = lines.join('\n').length;
  let omittedRows = 0;

  for (let i = 0; i < bodyRows.length; i++) {
    const rowStr = serializeTableRow(bodyRows[i]);
    if (!rowStr) continue;
    const reserve = 64;
    if (usedHere + 1 + rowStr.length + reserve > singleCap) {
      omittedRows = bodyRows.length - i;
      break;
    }
    lines.push(rowStr);
    usedHere += 1 + rowStr.length;
  }

  if (omittedRows > 0) {
    budget.truncatedAny = true;
    lines.push(`[Tableau tronqué — ${omittedRows} ligne(s) omise(s)]`);
  }

  const footNode = findFirstDescendant(tableWrap, 'table-wrap-foot');
  const footText = cleanInlineText(footNode?.textContent ?? '');
  if (footText && usedHere + footText.length + 12 <= singleCap) {
    lines.push(`Note: ${footText}`);
  }

  const finalText = lines.join('\n').slice(0, singleCap);
  budget.usedChars += finalText.length;
  return { label: labelText, text: finalText };
}

// ============================================================================
// 4. EXTRACTION IMRaD SÉLECTIVE & MAPPING [Page K] <-> locationLabel (PUR)
// ============================================================================

async function computeSha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ bytes[i], 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`.padEnd(64, '0');
}

const EXCLUDED_INLINE_TAGS = new Set<string>(['ref-list', 'ack', 'table-wrap', 'fig']);

function getSectionTitle(sec: XmlElementNode): string {
  const titleEl = getDirectChildren(sec, 'title')[0];
  return cleanInlineText(titleEl?.textContent ?? '');
}

function isIntroSection(sec: XmlElementNode): boolean {
  const secType = (sec.attrs['sec-type'] ?? '').toLowerCase();
  if (secType.includes('intro') || secType === 'background') return true;
  return INTRO_SECTION_RE.test(getSectionTitle(sec));
}

function isDiscussionSection(sec: XmlElementNode): boolean {
  const secType = (sec.attrs['sec-type'] ?? '').toLowerCase();
  if (secType.includes('discussion')) return true;
  return DISCUSSION_SECTION_RE.test(getSectionTitle(sec));
}

function isExcludedBoilerplateSection(sec: XmlElementNode): boolean {
  const secType = (sec.attrs['sec-type'] ?? '').toLowerCase();
  if (secType === 'ack' || secType === 'acknowledgments' || secType === 'acknowledgements') {
    return true;
  }
  return EXCLUDED_BOILERPLATE_SECTION_RE.test(getSectionTitle(sec));
}

function isLimitationsSubSection(sec: XmlElementNode): boolean {
  const secType = (sec.attrs['sec-type'] ?? '').toLowerCase();
  if (secType.includes('limitation') || secType.includes('strength')) return true;
  return LIMITATIONS_SECTION_RE.test(getSectionTitle(sec));
}

interface LogicalSectionBlock {
  readonly label: string;
  readonly text: string;
}

function extractParagraphsFromSection(sec: XmlElementNode): string[] {
  const paragraphs: string[] = [];
  for (const child of sec.children) {
    if (child.tagName === 'p') {
      const txt = extractNodeTextExcluding(child, EXCLUDED_INLINE_TAGS);
      if (txt) paragraphs.push(txt);
    } else if (child.tagName === 'list') {
      const txt = extractNodeTextExcluding(child, EXCLUDED_INLINE_TAGS);
      if (txt) paragraphs.push(txt);
    }
  }
  return paragraphs;
}

/**
 * Parse un document PMC JATS XML brut en texte clinique structuré IMRaD prêt pour `rob_fulltext`
 * et `extract_study_data`, avec garde-fous embargo/non-OA, plafond tableaux, détection tableaux images,
 * mapping `[Page K] <-> locationLabel` et empreinte `sha256`.
 */
export async function parseAndPreparePmcJatsXml(
  rawXml: string,
  rawPmcId: string
): Promise<PmcExtractedDocument | PmcUnavailableResult> {
  const pmcid = normalizePmcId(rawPmcId) ?? rawPmcId.trim().toUpperCase();

  if (!rawXml || !rawXml.trim()) {
    return {
      status: 'pmc_unavailable',
      pmcid,
      reason: `Réponse XML PMC vide pour ${pmcid}. Déposez le PDF de l'article.`
    };
  }

  if (PMC_RESTRICTION_NOTICE_RE.test(rawXml)) {
    return {
      status: 'pmc_unavailable',
      pmcid,
      reason: `${pmcid} : texte intégral XML non redistribuable par l'éditeur (embargo / accès restreint). Déposez le PDF.`
    };
  }

  const root = parseXmlDocument(rawXml);
  if (!root) {
    return {
      status: 'pmc_unavailable',
      pmcid,
      reason: `XML PMC illisible pour ${pmcid}. Déposez le PDF de l'article.`
    };
  }

  const articleNode = root.tagName === 'article' ? root : findFirstDescendant(root, 'article');
  if (!articleNode) {
    return {
      status: 'pmc_unavailable',
      pmcid,
      reason: `Aucun nœud <article> trouvé dans le XML PMC pour ${pmcid}. Déposez le PDF.`
    };
  }

  const bodyNode = findFirstDescendant(articleNode, 'body');
  if (!bodyNode) {
    return {
      status: 'pmc_unavailable',
      pmcid,
      reason: `${pmcid} : texte intégral <body> absent du XML PMC (article sous embargo ou non Open Access). Déposez le PDF.`
    };
  }

  const stopInsideForValidation = new Set<string>(['ref-list', 'ack']);
  const bodySecs = findAllDescendants(bodyNode, 'sec', stopInsideForValidation);
  const bodyPs = findAllDescendants(bodyNode, 'p', stopInsideForValidation);
  const bodyRawText = extractNodeTextExcluding(bodyNode, stopInsideForValidation);
  const bodyNonSpaceChars = countNonSpaceChars(bodyRawText);

  if (bodyNonSpaceChars < PMC_MIN_BODY_NON_SPACE_CHARS || (bodySecs.length < 2 && bodyPs.length < 4)) {
    return {
      status: 'pmc_unavailable',
      pmcid,
      reason: `${pmcid} : contenu texte intégral XML insuffisant (${bodyNonSpaceChars} car. utiles). Déposez le PDF.`
    };
  }

  const sections: LogicalSectionBlock[] = [];
  const tableBudget: TableBudgetState = {
    usedChars: 0,
    imageOnlyTableCount: 0,
    truncatedAny: false,
    seenTableKeys: new Set<string>()
  };
  let tableCounter = 0;
  const preservedIntroRegistrySentences: string[] = [];

  const pushTableWrapsInSubtree = (subtree: XmlElementNode, parentLabel: string): void => {
    const wraps = findAllDescendants(subtree, 'table-wrap', stopInsideForValidation);
    for (const tw of wraps) {
      tableCounter += 1;
      const serialized = serializeTableWrap(tw, tableBudget, tableCounter);
      if (serialized) {
        sections.push({
          label: parentLabel ? `${parentLabel} · ${serialized.label}` : serialized.label,
          text: serialized.text
        });
      }
    }
  };

  // 1. Abstract (<article-meta><abstract>)
  const articleMeta = findFirstDescendant(articleNode, 'article-meta');
  if (articleMeta) {
    const abstractNode = findFirstDescendant(articleMeta, 'abstract');
    if (abstractNode) {
      const absText = extractNodeTextExcluding(abstractNode, EXCLUDED_INLINE_TAGS);
      if (absText) {
        sections.push({ label: 'Abstract', text: absText });
      }
    }
  }

  // 2. Corps (<body>) — IMRaD sélectif
  const collectClinicalSection = (sec: XmlElementNode, parentLabel?: string): void => {
    if (isExcludedBoilerplateSection(sec)) return;

    const ownTitle = getSectionTitle(sec) || (sec.attrs['sec-type'] ?? '').replace(/[_-]+/g, ' ').trim();
    const displayLabel = parentLabel && ownTitle
      ? `${parentLabel} · ${ownTitle}`
      : ownTitle || parentLabel || 'Body';

    // Introduction : exclue, mais préservation des phrases mentionnant un registre (NCT/ISRCTN/PROSPERO/etc.)
    if (!parentLabel && isIntroSection(sec)) {
      const introText = extractNodeTextExcluding(sec, stopInsideForValidation);
      for (const s of extractRegistrySentences(introText)) {
        preservedIntroRegistrySentences.push(s);
      }
      return;
    }

    // Discussion : garder uniquement sous-sections Limitations/Strengths, sinon les derniers 35 % (min 2 <p>)
    if (!parentLabel && isDiscussionSection(sec)) {
      const allSubSecs = findAllDescendants(sec, 'sec', stopInsideForValidation);
      const limitationSubSecs = allSubSecs.filter(isLimitationsSubSection);
      if (limitationSubSecs.length > 0) {
        for (const sub of limitationSubSecs) {
          const subTitle = getSectionTitle(sub) || 'Limitations';
          const subText = extractNodeTextExcluding(sub, EXCLUDED_INLINE_TAGS);
          if (subText) {
            sections.push({
              label: `Discussion · ${subTitle}`,
              text: subText
            });
          }
          pushTableWrapsInSubtree(sub, `Discussion · ${subTitle}`);
        }
      } else {
        const allDiscussionPs = findAllDescendants(sec, 'p', EXCLUDED_INLINE_TAGS)
          .map((p) => extractNodeTextExcluding(p, EXCLUDED_INLINE_TAGS))
          .filter(Boolean);
        if (allDiscussionPs.length > 0) {
          const keepCount = Math.min(
            allDiscussionPs.length,
            Math.max(2, Math.ceil(allDiscussionPs.length * 0.35))
          );
          const keptTail = allDiscussionPs.slice(allDiscussionPs.length - keepCount);
          sections.push({
            label: 'Discussion · Limitations / Closing',
            text: keptTail.join('\n')
          });
        }
      }
      // Conserver d'éventuelles mentions registre perdues dans la Discussion si absentes des extraits gardés
      const fullDiscText = extractNodeTextExcluding(sec, stopInsideForValidation);
      for (const s of extractRegistrySentences(fullDiscText)) {
        if (!sections.some((blk) => blk.text.includes(s))) {
          preservedIntroRegistrySentences.push(s);
        }
      }
      return;
    }

    const directSubSecs = getDirectChildren(sec, 'sec');
    const directParas = extractParagraphsFromSection(sec);

    if (directParas.length > 0) {
      sections.push({
        label: displayLabel,
        text: directParas.join('\n')
      });
    }

    // Tableaux directs de cette section (hors sous-sections déjà parcourues)
    for (const child of sec.children) {
      if (child.tagName === 'table-wrap') {
        tableCounter += 1;
        const serialized = serializeTableWrap(child, tableBudget, tableCounter);
        if (serialized) {
          sections.push({
            label: `${displayLabel} · ${serialized.label}`,
            text: serialized.text
          });
        }
      }
    }

    for (const sub of directSubSecs) {
      collectClinicalSection(sub, displayLabel);
    }
  };

  const topBodySecs = getDirectChildren(bodyNode, 'sec');
  if (topBodySecs.length > 0) {
    const directBodyParas = extractParagraphsFromSection(bodyNode);
    if (directBodyParas.length > 0) {
      sections.push({ label: 'Body', text: directBodyParas.join('\n') });
    }
    for (const sec of topBodySecs) {
      collectClinicalSection(sec);
    }
  } else {
    // Corps plat sans <sec>
    const allParas = extractParagraphsFromSection(bodyNode);
    if (allParas.length > 0) {
      sections.push({ label: 'Full Text Body', text: allParas.join('\n') });
    }
    pushTableWrapsInSubtree(bodyNode, 'Body');
  }

  // 3. Floats-group (<floats-group> : tableaux déclarés hors du flux <body>)
  const floatsGroup = findFirstDescendant(articleNode, 'floats-group');
  if (floatsGroup) {
    pushTableWrapsInSubtree(floatsGroup, 'Tables');
  }

  // 4. Funding, COI, Disclosures, Trial Registration (<article-meta> + <back>, hors <ref-list>/<ack>)
  const fundingCoiParts: string[] = [];
  if (preservedIntroRegistrySentences.length > 0) {
    fundingCoiParts.push(`Trial Registration: ${preservedIntroRegistrySentences.join(' ')}`);
  }

  if (articleMeta) {
    const fundingGroup = findFirstDescendant(articleMeta, 'funding-group');
    if (fundingGroup) {
      const fText = cleanInlineText(fundingGroup.textContent);
      if (fText) fundingCoiParts.push(`Funding: ${fText}`);
    }
    for (const notesEl of findAllDescendants(articleMeta, 'notes')) {
      const nText = cleanInlineText(notesEl.textContent);
      if (nText && (FUNDING_COI_TRIAL_RE.test(nText) || extractRegistrySentences(nText).length > 0)) {
        fundingCoiParts.push(nText);
      }
    }
    const authorNotes = findFirstDescendant(articleMeta, 'author-notes');
    if (authorNotes) {
      for (const fn of findAllDescendants(authorNotes, 'fn')) {
        const fnText = cleanInlineText(fn.textContent);
        if (fnText && FUNDING_COI_TRIAL_RE.test(fnText)) {
          fundingCoiParts.push(fnText);
        }
      }
    }
  }

  const backNode = findFirstDescendant(articleNode, 'back');
  if (backNode) {
    for (const notesEl of findAllDescendants(backNode, 'notes', stopInsideForValidation)) {
      const nText = cleanInlineText(notesEl.textContent);
      if (
        nText &&
        !EXCLUDED_BOILERPLATE_SECTION_RE.test(nText) &&
        (FUNDING_COI_TRIAL_RE.test(nText) || extractRegistrySentences(nText).length > 0)
      ) {
        fundingCoiParts.push(nText);
      }
    }
    for (const fnGroup of findAllDescendants(backNode, 'fn-group', stopInsideForValidation)) {
      const fnText = cleanInlineText(fnGroup.textContent);
      if (
        fnText &&
        !EXCLUDED_BOILERPLATE_SECTION_RE.test(fnText) &&
        FUNDING_COI_TRIAL_RE.test(fnText)
      ) {
        fundingCoiParts.push(fnText);
      }
    }
    for (const app of findAllDescendants(backNode, 'app', stopInsideForValidation)) {
      const appTitle = getSectionTitle(app) || 'Appendix';
      if (EXCLUDED_BOILERPLATE_SECTION_RE.test(appTitle)) continue;
      const appText = extractNodeTextExcluding(app, EXCLUDED_INLINE_TAGS);
      if (appText) {
        sections.push({
          label: `Appendix · ${appTitle}`,
          text: appText.slice(0, 6_000)
        });
      }
      pushTableWrapsInSubtree(app, `Appendix · ${appTitle}`);
    }
  }

  if (fundingCoiParts.length > 0) {
    const dedupFunding = Array.from(new Set(fundingCoiParts));
    sections.push({
      label: 'Funding, COI & Trial Registration',
      text: dedupFunding.join('\n')
    });
  }

  // 5. Assemblage avec marqueurs `[Page K]` + sectionMap + plafond global
  const sectionMap: Record<number, string> = {};
  const formattedBlocks: string[] = [];
  let totalChars = 0;
  let truncated = tableBudget.truncatedAny;

  for (let idx = 0; idx < sections.length; idx++) {
    const pageNum = idx + 1;
    const sec = sections[idx];
    const block = `[Page ${pageNum}]\n${sec.label}\n${sec.text}`;
    const sepLen = formattedBlocks.length > 0 ? 2 : 0;
    if (totalChars + sepLen + block.length > PMC_MAX_PREPARED_CHARS) {
      const remaining = PMC_MAX_PREPARED_CHARS - totalChars - sepLen - 48;
      if (remaining > 200) {
        sectionMap[pageNum] = sec.label;
        formattedBlocks.push(`${block.slice(0, remaining).trimEnd()}\n[Section tronquée]`);
        totalChars += sepLen + remaining + 20;
      }
      truncated = true;
      break;
    }
    sectionMap[pageNum] = sec.label;
    formattedBlocks.push(block);
    totalChars += sepLen + block.length;
  }

  const preparedText = formattedBlocks.join('\n\n');
  const sha256 = await computeSha256Hex(preparedText);

  const pdfMeta: StudyPdfMetadata = {
    fileName: `${pmcid}.xml`,
    pageCount: Object.keys(sectionMap).length,
    sha256,
    charCount: preparedText.length,
    truncated,
    extractedAt: new Date().toISOString(),
    pmcid,
    ...(tableBudget.imageOnlyTableCount > 0
      ? { imageOnlyTableCount: tableBudget.imageOnlyTableCount }
      : {})
  };

  return {
    status: 'ok',
    pmcid,
    preparedText,
    sectionMap,
    pdfMeta,
    imageOnlyTableCount: tableBudget.imageOnlyTableCount
  };
}

// ============================================================================
// 5. TÉLÉCHARGEMENT PMC VIA /api/ncbi/efetch.fcgi (CADENCÉ <= 4 REQ/S)
// ============================================================================

function combineAbortSignals(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  return externalSignal;
}

/**
 * Télécharge et parse 1 article PubMed Central Open Access (`efetch.fcgi?db=pmc&retmode=xml`)
 * via le relais zéro-egress `/api/ncbi/efetch.fcgi` avec cadencement NLM (250 ms) et retry 429/5xx.
 */
export async function fetchAndExtractPmcXml(
  rawPmcId: string,
  abortSignal?: AbortSignal
): Promise<PmcXmlExtractionResult> {
  if (abortSignal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const pmcid = normalizePmcId(rawPmcId);
  if (!pmcid) {
    return {
      status: 'pmc_unavailable',
      pmcid: String(rawPmcId || ''),
      reason: 'Identifiant PMCID invalide.'
    };
  }

  const maxAttempts = 2;
  let lastReason = `Impossible de récupérer ${pmcid} depuis PubMed Central.`;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (abortSignal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    await enqueueNcbiSlot(PMC_EFETCH_INTERVAL_MS, abortSignal);

    const bodyParams = new URLSearchParams({
      db: 'pmc',
      id: pmcid,
      retmode: 'xml',
      tool: 'MeshCraftStudio',
      email: 'contact@meshcraft-studio.org'
    });

    try {
      const res = await fetch('/api/ncbi/efetch.fcgi', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/xml, text/xml'
        },
        body: bodyParams.toString(),
        signal: combineAbortSignals(PMC_EFETCH_TIMEOUT_MS, abortSignal)
      });

      if (inspectResponseForAuthInvalidation(res)) {
        return {
          status: 'fatal_auth',
          pmcid,
          reason: 'Session expirée ou accès non autorisé. Veuillez vous reconnecter.'
        };
      }

      if (res.ok) {
        const xmlText = await res.text();
        return await parseAndPreparePmcJatsXml(xmlText, pmcid);
      }

      if (res.status === 422) {
        return {
          status: 'missing_key',
          pmcid,
          reason: 'Clé API NCBI PubMed non configurée. Ouvrez les Paramètres pour enregistrer votre clé NCBI.'
        };
      }

      if (res.status === 404) {
        return {
          status: 'pmc_unavailable',
          pmcid,
          reason: `${pmcid} introuvable dans PubMed Central. Déposez le PDF.`
        };
      }

      lastReason = `Erreur NCBI PMC (HTTP ${res.status}) pour ${pmcid}.`;
      if ((res.status === 429 || res.status >= 500) && attempt + 1 < maxAttempts) {
        await abortableDelay(800 * (attempt + 1), abortSignal);
        continue;
      }
      return { status: 'network_error', pmcid, reason: lastReason };
    } catch (err: unknown) {
      if (abortSignal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      lastReason =
        err instanceof Error ? err.message : `Erreur réseau lors de la récupération de ${pmcid}.`;
      if (attempt + 1 < maxAttempts) {
        await abortableDelay(800 * (attempt + 1), abortSignal);
        continue;
      }
      return { status: 'network_error', pmcid, reason: lastReason };
    }
  }

  return { status: 'network_error', pmcid, reason: lastReason };
}
