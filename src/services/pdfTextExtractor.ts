/**
 * Extraction de texte PDF 100 % navigateur (`pdfjs-dist` chargé en lazy `import()`)
 * et utilitaires purs d'analyse / nettoyage / auto-appariement (testables sous Node/Vitest sans DOM).
 *
 * Garanties sécurité & CSP (`public/_headers`) :
 * - Worker same-origin émis par Vite via `?url` (`script-src 'self' 'wasm-unsafe-eval'`).
 * - Aucun CDN externe (`cMapUrl` / `standardFontDataUrl` non définis vers l'extérieur).
 * - `isEvalSupported: false`, `useSystemFonts: false`, `disableFontFace: true`.
 * - Aucun binaire PDF ni texte brut n'est persisté dans le stockage local ou D1.
 */

import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PROTOCOL_REGISTRY_MENTION_RE } from './ai/shared';
import type { StudyPdfMetadata } from './robDecisionEngine';
import {
  extractPubYear,
  getArticleKey,
  normalizeDoi,
  normalizePmid,
  normalizeTitleForDedup
} from './studyRecordTypes';

export const MAX_PDF_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 Mo
export const MAX_PDF_PAGES = 100;
export const DEFAULT_PDF_MAX_CHARS = 60_000;
export const MAX_LATE_APPENDIX_CHARS = 9_000;

export interface PdfPageText {
  readonly pageNumber: number;
  readonly text: string;
}

export interface PdfScanCheckResult {
  readonly usable: boolean;
  readonly reason?: string;
  readonly totalNonSpaceChars: number;
  readonly avgCharsFirstPages: number;
  readonly corruptCharRatio: number;
}

export interface PreparedPdfTextResult {
  readonly text: string;
  readonly charCount: number;
  readonly truncated: boolean;
  readonly truncatedFromPage?: number;
}

export interface PdfMatchableArticle {
  readonly id?: string;
  readonly pmid?: string;
  readonly doi?: string;
  readonly identifiers?: {
    readonly pmid?: string;
    readonly doi?: string;
  };
  readonly title: string;
  readonly pubDate?: string;
}

export interface PdfArticleMatchResult {
  readonly matchedRecordId: string | null;
  readonly matchMethod: 'doi' | 'pmid' | 'title_year' | 'unmatched';
  readonly confidence: number;
  readonly detectedDoi?: string;
  readonly detectedPmid?: string;
}

export interface ExtractedPdfDocument {
  readonly pages: readonly PdfPageText[];
  readonly preparedText: string;
  readonly pdfMeta: StudyPdfMetadata;
}

export type PdfExtractionErrorCode =
  | 'file_too_large'
  | 'scanned_pdf'
  | 'invalid_pdf'
  | 'empty_pdf';

export class PdfExtractionError extends Error {
  readonly code: PdfExtractionErrorCode;
  constructor(code: PdfExtractionErrorCode, message: string) {
    super(message);
    this.name = 'PdfExtractionError';
    this.code = code;
  }
}

// ============================================================================
// 1. DÉTECTION DE PDF SCANNÉ / INEXPLOITABLE (PUR, SANS DOM)
// ============================================================================

function countNonSpaceAndCorrupt(text: string): {
  readonly nonSpace: number;
  readonly corrupt: number;
} {
  let nonSpace = 0;
  let corrupt = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 32 || code === 9 || code === 10 || code === 13 || code === 160) {
      continue;
    }
    nonSpace += 1;
    const isReplacement = code === 0xfffd;
    const isControl = (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127;
    if (isReplacement || isControl) {
      corrupt += 1;
    }
  }
  return { nonSpace, corrupt };
}

/**
 * Vérifie qu'un PDF extrait possède une couche texte exploitable (rejet des scans purs / OCR corrompu).
 */
export function detectScannedOrUnusablePdf(pages: readonly PdfPageText[]): PdfScanCheckResult {
  if (!pages || pages.length === 0) {
    return {
      usable: false,
      reason: 'PDF scanné sans couche texte exploitable (aucune page lisible).',
      totalNonSpaceChars: 0,
      avgCharsFirstPages: 0,
      corruptCharRatio: 0
    };
  }

  let totalNonSpaceChars = 0;
  let totalCorruptChars = 0;
  let firstPagesNonSpace = 0;
  const firstWindowCount = Math.min(5, pages.length);

  for (let i = 0; i < pages.length; i++) {
    const stats = countNonSpaceAndCorrupt(pages[i].text || '');
    totalNonSpaceChars += stats.nonSpace;
    totalCorruptChars += stats.corrupt;
    if (i < firstWindowCount) {
      firstPagesNonSpace += stats.nonSpace;
    }
  }

  const avgCharsFirstPages = firstWindowCount > 0 ? firstPagesNonSpace / firstWindowCount : 0;
  const corruptCharRatio = totalNonSpaceChars > 0 ? totalCorruptChars / totalNonSpaceChars : 1;

  if (totalNonSpaceChars < 600) {
    return {
      usable: false,
      reason:
        'PDF scanné sans couche texte exploitable (< 600 caractères utiles détectés). Veuillez fournir un PDF natif ou OCRisé.',
      totalNonSpaceChars,
      avgCharsFirstPages,
      corruptCharRatio
    };
  }

  if (avgCharsFirstPages < 80) {
    return {
      usable: false,
      reason:
        'PDF scanné sans couche texte exploitable (densité < 80 caractères/page sur les premières pages). Veuillez fournir un PDF natif ou OCRisé.',
      totalNonSpaceChars,
      avgCharsFirstPages,
      corruptCharRatio
    };
  }

  if (corruptCharRatio > 0.15) {
    return {
      usable: false,
      reason:
        'PDF scanné ou encodage corrompu sans couche texte exploitable (> 15 % de caractères illisibles).',
      totalNonSpaceChars,
      avgCharsFirstPages,
      corruptCharRatio
    };
  }

  return {
    usable: true,
    totalNonSpaceChars,
    avgCharsFirstPages,
    corruptCharRatio
  };
}

// ============================================================================
// 2. NETTOYAGE, COUPE DES RÉFÉRENCES & TRONCATURE INTELLIGENTE (PUR, SANS DOM)
// ============================================================================

const REFERENCES_HEADING_RE =
  /^(?:\d{1,2}\.?\s+)?(?:references|bibliography|r[eé]f[eé]rences(?:\s+bibliographiques)?|works\s+cited)\s*:?$/i;

const POST_REFERENCES_SECTION_RE =
  /^(?:\d{1,2}\.?\s+)?(?:appendix|appendices|supplementary(?:\s+(?:material|materials|appendix|data|tables?|figures?|information|methods?))?|annexe(?:s)?|online\s+supplement|supporting\s+information|funding|conflict(?:s)?\s+of\s+interest|competing\s+interests?|declarations?|disclosures?|data\s+availability|trial\s+registration)\b/i;

const NON_CLINICAL_BOILERPLATE_HEADING_RE =
  /^(?:\d{1,2}\.?\s+)?(?:acknowledg(?:e)?ments?|remerciements?|author\s+contributions?|contributors?|contributions?\s+des\s+auteurs|list\s+of\s+(?:investigators?|collaborators?)|(?:study\s+)?(?:investigators?|collaborators?)(?:\s+(?:list|group))?)\s*:?$/i;

const CLINICAL_SECTION_RESUME_RE =
  /^(?:\d{1,2}\.?\s+)?(?:methods?|materials?\s+and\s+methods?|patients?\s+and\s+methods?|results?|discussion|conclusions?|limitations?|tables?|table\s+\d|figures?|figure\s+\d|eTable|eFigure|eMethods?)\b/i;

const PDF_ISOLATED_LINE_NUMBER_RE = /^\d{1,4}$/;

const PDF_PUBLISHER_WATERMARK_RE =
  /^(?:downloaded\s+from\s+|copyright\s*(?:©|\(c\))?\s*\d{4}|©\s*\d{4}|all\s+rights\s+reserved\b|licensed\s+to\s+|for\s+personal\s+use\s+only\b)/i;

const PDF_INTRO_HEADING_RE =
  /^(?:\d{1,2}\.?\s+)?(?:introduction|background)\s*:?$/i;

const PDF_METHODS_HEADING_RE =
  /^(?:\d{1,2}\.?\s+)?(?:methods?|materials?\s+and\s+methods?|patients?\s+and\s+methods?|study\s+design(?:\s+and\s+(?:methods?|participants?|setting))?)\s*:?$/i;

function lineHasProtocolRegistryMention(line: string): boolean {
  PROTOCOL_REGISTRY_MENTION_RE.lastIndex = 0;
  return PROTOCOL_REGISTRY_MENTION_RE.test(line);
}

function sanitizePdfLineNoise(rawLine: string): string {
  return rawLine
    .replace(/\.{4,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const HIGH_PRIORITY_CLINICAL_SECTION_RE =
  /\b(?:methods?|patients?\s+and\s+methods?|study\s+design|randomi[sz]ation|allocation|blinding|masking|statistical\s+analysis|results?|outcomes?|adverse\s+events?|safety|discussion|limitations?|funding|conflict(?:s)?\s+of\s+interest|competing\s+interests?|trial\s+registration|NCT\d{8}|ISRCTN\d{6,}|EudraCT|CTIS|table\s+\d)\b/i;

const LATE_APPENDIX_PAGE_RE =
  /\b(?:supplementary\s+(?:table|figure|appendix|material|file|data)|eTable|eFigure|appendix\s+[a-z0-9]|online\s+only)\b/i;

const PDF_LINEBREAK_HYPHEN_RE =
  /([A-Za-zÀ-ÖØ-öø-ÿ\u0400-\u04FF]{2,})(?:\s*-\s*\n\s*|\s+-\s+|-\s+)([a-zà-öø-ÿ\u0430-\u044f\u0451]{2,})/g;

/**
 * Recolle les césures typographiques issues de coupures de ligne PDF sur les mots latins et cyrilliques
 * (ex. `per - formance` -> `performance`, `про - верки` -> `проверки`) sans altérer les mots composés
 * sans espace autour du tiret (`double-blind`, `placebo-controlled`).
 */
export function rejoinPdfHyphenation(text: string): string {
  if (!text) return '';
  return text.replace(PDF_LINEBREAK_HYPHEN_RE, '$1$2');
}

function normalizeRepeatedHeaderKey(line: string): string {
  return line
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\d+\b/g, '#')
    .toLowerCase();
}

/**
 * Nettoie un PDF extrait (déduplication en-têtes/pieds répétés, coupe du bloc References,
 * marqueurs `[Page X]` et troncature intelligente priorisant les sections cliniques).
 */
export function cleanAndPreparePdfTextForLlm(
  pages: readonly PdfPageText[],
  maxChars: number = DEFAULT_PDF_MAX_CHARS
): PreparedPdfTextResult {
  if (!pages || pages.length === 0) {
    return { text: '', charCount: 0, truncated: false };
  }

  const orderedPages = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const pageCount = orderedPages.length;

  // 1. Identification des en-têtes / pieds de page répétés (>= 40 % des pages, min 2 pages)
  const linePageFrequency = new Map<string, number>();
  if (pageCount >= 3) {
    for (const page of orderedPages) {
      const seenOnPage = new Set<string>();
      const rawLines = (page.text || '').replace(/\r\n?/g, '\n').split('\n');
      for (const rawLine of rawLines) {
        const cleanLine = rawLine.replace(/\s+/g, ' ').trim();
        if (!cleanLine || cleanLine.length > 140) continue;
        const normKey = normalizeRepeatedHeaderKey(cleanLine);
        if (!normKey || seenOnPage.has(normKey)) continue;
        seenOnPage.add(normKey);
        linePageFrequency.set(normKey, (linePageFrequency.get(normKey) ?? 0) + 1);
      }
    }
  }

  const repeatThreshold = Math.max(2, Math.ceil(pageCount * 0.4));
  const repeatedLineKeys = new Set<string>();
  for (const [normKey, count] of linePageFrequency.entries()) {
    if (count >= repeatThreshold) {
      repeatedLineKeys.add(normKey);
    }
  }

  // 1b. Détection sécurisée de la paire (Introduction/Background sur pages 1–2) -> (Methods sur pages 1–4)
  //     La coupe d'Introduction n'est activée QUE si les deux ancres sont détectées dans l'ordre exact.
  let introAnchor: { pageNumber: number; lineIndex: number } | null = null;
  let methodsAnchor: { pageNumber: number; lineIndex: number } | null = null;

  for (const page of orderedPages) {
    if (page.pageNumber > 4) break;
    const rawLines = (page.text || '').replace(/\r\n?/g, '\n').split('\n');
    for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
      const cleanLine = sanitizePdfLineNoise(rawLines[lineIdx]);
      if (!cleanLine) continue;
      if (!introAnchor && page.pageNumber <= 2 && PDF_INTRO_HEADING_RE.test(cleanLine)) {
        introAnchor = { pageNumber: page.pageNumber, lineIndex: lineIdx };
        continue;
      }
      if (introAnchor && !methodsAnchor && PDF_METHODS_HEADING_RE.test(cleanLine)) {
        const isAfterIntro =
          page.pageNumber > introAnchor.pageNumber ||
          (page.pageNumber === introAnchor.pageNumber && lineIdx > introAnchor.lineIndex);
        if (isAfterIntro) {
          methodsAnchor = { pageNumber: page.pageNumber, lineIndex: lineIdx };
          break;
        }
      }
    }
    if (introAnchor && methodsAnchor) break;
  }

  const canCutIntroduction = Boolean(introAnchor && methodsAnchor);

  // 2. Nettoyage ligne par ligne + coupe du bloc References dès que son titre isolé apparaît après la page 3,
  //    coupe sécurisée d'Introduction (si ancre double confirmée, avec préservation registre),
  //    purge du bruit pdfjs-dist et filtrage des sections non cliniques (Discussion conservée intacte)
  let insideReferences = false;
  let insideNonClinicalBoilerplate = false;
  let insideIntroduction = false;
  const cleanedPages: Array<{ readonly pageNumber: number; readonly text: string }> = [];

  for (let pIdx = 0; pIdx < pageCount; pIdx++) {
    const page = orderedPages[pIdx];
    const rawLines = (page.text || '').replace(/\r\n?/g, '\n').split('\n');
    const keptLines: string[] = [];
    const canStartReferencesCut = page.pageNumber > 3;

    for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
      const cleanLine = sanitizePdfLineNoise(rawLines[lineIdx]);
      if (!cleanLine) continue;

      // Purge bruit pdfjs-dist : numéros de ligne/folio isolés & watermarks éditeur à date variable
      if (PDF_ISOLATED_LINE_NUMBER_RE.test(cleanLine) || PDF_PUBLISHER_WATERMARK_RE.test(cleanLine)) {
        continue;
      }

      const normKey = normalizeRepeatedHeaderKey(cleanLine);
      const isProtectedHeading =
        POST_REFERENCES_SECTION_RE.test(cleanLine) ||
        CLINICAL_SECTION_RESUME_RE.test(cleanLine) ||
        PDF_INTRO_HEADING_RE.test(cleanLine) ||
        PDF_METHODS_HEADING_RE.test(cleanLine);
      if (!isProtectedHeading && cleanLine.length <= 140 && repeatedLineKeys.has(normKey)) {
        continue;
      }

      if (canCutIntroduction && introAnchor && methodsAnchor) {
        if (
          !insideIntroduction &&
          page.pageNumber === introAnchor.pageNumber &&
          lineIdx === introAnchor.lineIndex
        ) {
          insideIntroduction = true;
          continue;
        }
        if (insideIntroduction) {
          if (
            page.pageNumber === methodsAnchor.pageNumber &&
            lineIdx === methodsAnchor.lineIndex
          ) {
            insideIntroduction = false;
            keptLines.push(cleanLine);
            continue;
          }
          // Préserver impérativement toute ligne mentionnant un identifiant de protocole/registre
          if (lineHasProtocolRegistryMention(cleanLine)) {
            keptLines.push(cleanLine);
          }
          continue;
        }
      }

      if (!insideReferences && canStartReferencesCut && REFERENCES_HEADING_RE.test(cleanLine)) {
        insideReferences = true;
        insideNonClinicalBoilerplate = false;
        continue;
      }

      if (insideReferences) {
        if (POST_REFERENCES_SECTION_RE.test(cleanLine)) {
          insideReferences = false;
          insideNonClinicalBoilerplate = false;
          keptLines.push(cleanLine);
        }
        continue;
      }

      if (page.pageNumber >= 2 && NON_CLINICAL_BOILERPLATE_HEADING_RE.test(cleanLine)) {
        insideNonClinicalBoilerplate = true;
        continue;
      }

      if (insideNonClinicalBoilerplate) {
        if (POST_REFERENCES_SECTION_RE.test(cleanLine) || CLINICAL_SECTION_RESUME_RE.test(cleanLine)) {
          insideNonClinicalBoilerplate = false;
          keptLines.push(cleanLine);
        }
        continue;
      }

      keptLines.push(cleanLine);
    }

    const joined = rejoinPdfHyphenation(keptLines.join('\n')).trim();
    if (joined) {
      cleanedPages.push({ pageNumber: page.pageNumber, text: joined });
    }
  }

  // 3. Assemblage avec marqueurs `[Page X]` et plafonnement des pages d'annexes tardives (priority === 0 <= 9 000 car.)
  const rawPageBlocks = cleanedPages.map((p) => ({
    pageNumber: p.pageNumber,
    block: `[Page ${p.pageNumber}]\n${p.text}`,
    priority:
      p.pageNumber <= 2
        ? 3
        : HIGH_PRIORITY_CLINICAL_SECTION_RE.test(p.text) && !LATE_APPENDIX_PAGE_RE.test(p.text)
          ? 2
          : LATE_APPENDIX_PAGE_RE.test(p.text)
            ? 0
            : 1
  }));

  let lateAppendixCharsUsed = 0;
  let lateAppendixTruncatedFromPage: number | undefined;
  const pageBlocks: typeof rawPageBlocks = [];

  for (const entry of rawPageBlocks) {
    if (entry.priority === 0) {
      const sepLen = lateAppendixCharsUsed > 0 ? 2 : 0;
      if (lateAppendixCharsUsed + sepLen + entry.block.length > MAX_LATE_APPENDIX_CHARS) {
        if (lateAppendixTruncatedFromPage === undefined) {
          lateAppendixTruncatedFromPage = entry.pageNumber;
        }
        continue;
      }
      lateAppendixCharsUsed += sepLen + entry.block.length;
    }
    pageBlocks.push(entry);
  }

  const fullJoined = pageBlocks.map((b) => b.block).join('\n\n');
  if (fullJoined.length <= maxChars) {
    if (lateAppendixTruncatedFromPage !== undefined) {
      const notice = `\n\n[Annexe tronquée à partir de la page ${lateAppendixTruncatedFromPage}]`;
      const trimmedBase =
        fullJoined.length + notice.length <= maxChars
          ? fullJoined
          : fullJoined.slice(0, Math.max(0, maxChars - notice.length)).trimEnd();
      const finalText = `${trimmedBase}${notice}`;
      return {
        text: finalText,
        charCount: finalText.length,
        truncated: true,
        truncatedFromPage: lateAppendixTruncatedFromPage
      };
    }
    return {
      text: fullJoined,
      charCount: fullJoined.length,
      truncated: false
    };
  }

  // 4. Troncature intelligente : priorité pages 1–2 + sections Methods/Results/Discussion/Funding,
  //    puis ré-assemblage dans l'ordre chronologique des pages avec note explicite de troncature.
  const truncationNoticeReserve = 96;
  const effectiveBudget = Math.max(500, maxChars - truncationNoticeReserve);
  const selectedIndices = new Set<number>();
  let usedChars = 0;

  const prioritizedOrder = pageBlocks
    .map((entry, idx) => ({ idx, pageNumber: entry.pageNumber, priority: entry.priority, len: entry.block.length }))
    .sort((a, b) => b.priority - a.priority || a.pageNumber - b.pageNumber);

  for (const cand of prioritizedOrder) {
    const separatorLen = selectedIndices.size > 0 ? 2 : 0;
    if (usedChars + separatorLen + cand.len <= effectiveBudget) {
      selectedIndices.add(cand.idx);
      usedChars += separatorLen + cand.len;
    }
  }

  // Si même la page 1 dépasse le budget (cas extrême), couper proprement le 1er bloc
  if (selectedIndices.size === 0 && pageBlocks.length > 0) {
    const first = pageBlocks[0];
    const sliced = first.block.slice(0, effectiveBudget).trimEnd();
    const notice = `\n[Annexe tronquée à partir de la page ${first.pageNumber}]`;
    const finalText = `${sliced}${notice}`;
    return {
      text: finalText,
      charCount: finalText.length,
      truncated: true,
      truncatedFromPage: first.pageNumber
    };
  }

  let firstOmittedPage: number | undefined;
  const keptBlocks: string[] = [];
  for (let i = 0; i < pageBlocks.length; i++) {
    if (selectedIndices.has(i)) {
      keptBlocks.push(pageBlocks[i].block);
    } else if (firstOmittedPage === undefined) {
      firstOmittedPage = pageBlocks[i].pageNumber;
    }
  }

  const truncatedFromPage = firstOmittedPage ?? pageBlocks[pageBlocks.length - 1].pageNumber;
  const notice = `\n\n[Annexe tronquée à partir de la page ${truncatedFromPage}]`;
  const finalText = `${keptBlocks.join('\n\n')}${notice}`;

  return {
    text: finalText,
    charCount: finalText.length,
    truncated: true,
    truncatedFromPage
  };
}

// ============================================================================
// 3. AUTO-APPARIEMENT STRICT PDF -> NOTICE INCLUSE (DOI -> PMID -> TITRE+ANNÉE)
// ============================================================================

const DOI_EXTRACT_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/g;
const PMID_EXTRACT_RE = /\b(?:PMID|PubMed\s*(?:ID)?)\s*[:#]?\s*(\d{5,10})\b/gi;
const YEAR_EXTRACT_RE = /\b(19\d{2}|20\d{2})\b/g;
const EDITORIAL_NON_ORIGINAL_PREFIX_RE =
  /^\s*(?:erratum|corrigendum|comment\s+on\b|commentary\b|reply\s+to\b|author'?s?\s+reply\b|response\s+to\b|letter\s+to\s+the\s+editor\b|letter\s*[:—-]|retraction(?:\s+notice|\s+of)?\b|study\s+protocol\b|protocol\s+for\b|protocol\s*[:—-])/im;

const PAGE1_HEADER_SCAN_CHARS = 1500;
const PAGE1_FOOTER_SCAN_CHARS = 1000;

const TITLE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'after', 'before',
  'among', 'between', 'during', 'versus', 'study', 'trial', 'patients', 'patient',
  'les', 'des', 'une', 'pour', 'avec', 'dans', 'chez', 'sur', 'par', 'aux', 'est', 'sont'
]);

function extractSignificantTitleTokens(text: string): string[] {
  const norm = normalizeTitleForDedup(text || '');
  if (!norm) return [];
  return Array.from(
    new Set(
      norm
        .split(' ')
        .map((t) => t.trim())
        .filter((t) => t.length >= 3 && !TITLE_STOPWORDS.has(t))
    )
  );
}

function cleanExtractedDoiCandidate(raw: string): string | undefined {
  const stripped = raw.replace(/[.,;)\]]+$/, '');
  return normalizeDoi(stripped);
}

/**
 * Apparie strictement un PDF extrait à une notice de la cohorte :
 * 1. DOI exact (en-tête page 1 + pied de page 1 + nom de fichier ; exclut corps central & page 2)
 * 2. PMID exact (en-tête page 1 + pied de page 1 + nom de fichier)
 * 3. Similarité de titre >= 0,85 sur tokens significatifs + année concordante si présente dans les deux,
 *    avec rejet des conflits DOI/PMID en page 1 et des préfixes éditoriaux (Erratum, Comment on, etc.).
 * Retourne `unmatched` en cas de doute ou d'ambiguïté (zéro faux appariement silencieux).
 */
export function matchPdfToIncludedArticle(
  pages: readonly PdfPageText[],
  fileName: string,
  articles: readonly PdfMatchableArticle[]
): PdfArticleMatchResult {
  if (!articles || articles.length === 0) {
    return { matchedRecordId: null, matchMethod: 'unmatched', confidence: 0 };
  }

  const page1Text =
    (pages || []).find((p) => p.pageNumber === 1)?.text ||
    (pages || [])[0]?.text ||
    '';

  // Extraction DOI & PMID restreinte à l'en-tête page 1 (1 500 car.), au pied de page 1 (1 000 car.)
  // et au nom de fichier — exclut le corps central des pages longues et la page 2 (références citées).
  const page1Head = page1Text.slice(0, PAGE1_HEADER_SCAN_CHARS);
  const page1Foot =
    page1Text.length > PAGE1_HEADER_SCAN_CHARS
      ? page1Text.slice(-PAGE1_FOOTER_SCAN_CHARS)
      : '';
  const searchHeader = [page1Head, page1Foot, fileName || ''].filter(Boolean).join('\n');

  const detectedDois: string[] = [];
  for (const match of searchHeader.matchAll(DOI_EXTRACT_RE)) {
    const cleaned = cleanExtractedDoiCandidate(match[1]);
    if (cleaned && !detectedDois.includes(cleaned)) {
      detectedDois.push(cleaned);
    }
  }

  const detectedPmids: string[] = [];
  for (const match of searchHeader.matchAll(PMID_EXTRACT_RE)) {
    const norm = normalizePmid(match[1]);
    if (norm && !detectedPmids.includes(norm)) {
      detectedPmids.push(norm);
    }
  }

  const primaryDetectedDoi = detectedDois[0];
  const primaryDetectedPmid = detectedPmids[0];

  // Priorité 1 : DOI exact
  if (detectedDois.length > 0) {
    const doiSet = new Set(detectedDois);
    const doiMatches = articles.filter((art) => {
      const artDoi = normalizeDoi(art.identifiers?.doi ?? art.doi);
      return Boolean(artDoi && doiSet.has(artDoi));
    });
    if (doiMatches.length === 1) {
      const art = doiMatches[0];
      const matchedDoi = normalizeDoi(art.identifiers?.doi ?? art.doi);
      return {
        matchedRecordId: getArticleKey(art),
        matchMethod: 'doi',
        confidence: 1,
        ...(matchedDoi ? { detectedDoi: matchedDoi } : {}),
        ...(primaryDetectedPmid ? { detectedPmid: primaryDetectedPmid } : {})
      };
    }
    if (doiMatches.length >= 2) {
      return {
        matchedRecordId: null,
        matchMethod: 'unmatched',
        confidence: 0,
        ...(primaryDetectedDoi ? { detectedDoi: primaryDetectedDoi } : {}),
        ...(primaryDetectedPmid ? { detectedPmid: primaryDetectedPmid } : {})
      };
    }
  }

  // Priorité 2 : PMID exact
  if (detectedPmids.length > 0) {
    const pmidSet = new Set(detectedPmids);
    const pmidMatches = articles.filter((art) => {
      const artPmid = normalizePmid(art.identifiers?.pmid ?? art.pmid);
      return Boolean(artPmid && pmidSet.has(artPmid));
    });
    if (pmidMatches.length === 1) {
      const art = pmidMatches[0];
      const matchedPmid = normalizePmid(art.identifiers?.pmid ?? art.pmid);
      return {
        matchedRecordId: getArticleKey(art),
        matchMethod: 'pmid',
        confidence: 0.98,
        ...(primaryDetectedDoi ? { detectedDoi: primaryDetectedDoi } : {}),
        ...(matchedPmid ? { detectedPmid: matchedPmid } : {})
      };
    }
    if (pmidMatches.length >= 2) {
      return {
        matchedRecordId: null,
        matchMethod: 'unmatched',
        confidence: 0,
        ...(primaryDetectedDoi ? { detectedDoi: primaryDetectedDoi } : {}),
        ...(primaryDetectedPmid ? { detectedPmid: primaryDetectedPmid } : {})
      };
    }
  }

  // Priorité 3 : Similarité stricte de titre (>= 0,85 sur tokens significatifs) + année concordante
  // Rejette immédiatement les errata, commentaires, réponses, lettres et protocoles en début de page 1.
  const page1Opening = page1Text.slice(0, 400);
  if (EDITORIAL_NON_ORIGINAL_PREFIX_RE.test(page1Opening)) {
    return {
      matchedRecordId: null,
      matchMethod: 'unmatched',
      confidence: 0,
      ...(primaryDetectedDoi ? { detectedDoi: primaryDetectedDoi } : {}),
      ...(primaryDetectedPmid ? { detectedPmid: primaryDetectedPmid } : {})
    };
  }

  const page1Intro = page1Text.slice(0, 1800);
  const page1Norm = normalizeTitleForDedup(page1Intro);
  const page1TokenSet = new Set(extractSignificantTitleTokens(page1Intro));

  const pdfYears = new Set<number>();
  for (const m of `${page1Text.slice(0, 2000)}\n${fileName || ''}`.matchAll(YEAR_EXTRACT_RE)) {
    const yr = Number.parseInt(m[1], 10);
    if (yr >= 1950 && yr <= 2035) pdfYears.add(yr);
  }

  const detectedDoiSet = new Set(detectedDois);
  const detectedPmidSet = new Set(detectedPmids);
  const candidates: Array<{ readonly recordId: string; readonly score: number }> = [];

  for (const art of articles) {
    // Rejet en cas de conflit explicite de DOI ou PMID en page 1
    const artDoi = normalizeDoi(art.identifiers?.doi ?? art.doi);
    if (detectedDoiSet.size > 0 && artDoi && !detectedDoiSet.has(artDoi)) {
      continue;
    }
    const artPmid = normalizePmid(art.identifiers?.pmid ?? art.pmid);
    if (detectedPmidSet.size > 0 && artPmid && !detectedPmidSet.has(artPmid)) {
      continue;
    }

    const artTokens = extractSignificantTitleTokens(art.title);
    if (artTokens.length < 4) continue;

    // Vérification stricte de concordance d'année si l'année existe dans les deux sources
    const artYear = extractPubYear(art.pubDate || '');
    if (artYear !== null && pdfYears.size > 0 && !pdfYears.has(artYear)) {
      continue;
    }

    const artTitleNorm = normalizeTitleForDedup(art.title);
    if (artTitleNorm.length >= 24 && page1Norm.includes(artTitleNorm)) {
      candidates.push({ recordId: getArticleKey(art), score: 0.96 });
      continue;
    }

    let overlap = 0;
    for (const tok of artTokens) {
      if (page1TokenSet.has(tok)) overlap += 1;
    }
    const coverage = overlap / artTokens.length;
    if (coverage >= 0.85) {
      candidates.push({ recordId: getArticleKey(art), score: Number(coverage.toFixed(3)) });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length === 1) {
    return {
      matchedRecordId: candidates[0].recordId,
      matchMethod: 'title_year',
      confidence: candidates[0].score,
      ...(primaryDetectedDoi ? { detectedDoi: primaryDetectedDoi } : {}),
      ...(primaryDetectedPmid ? { detectedPmid: primaryDetectedPmid } : {})
    };
  }
  if (candidates.length >= 2 && candidates[0].score - candidates[1].score >= 0.08) {
    return {
      matchedRecordId: candidates[0].recordId,
      matchMethod: 'title_year',
      confidence: candidates[0].score,
      ...(primaryDetectedDoi ? { detectedDoi: primaryDetectedDoi } : {}),
      ...(primaryDetectedPmid ? { detectedPmid: primaryDetectedPmid } : {})
    };
  }

  return {
    matchedRecordId: null,
    matchMethod: 'unmatched',
    confidence: 0,
    ...(primaryDetectedDoi ? { detectedDoi: primaryDetectedDoi } : {}),
    ...(primaryDetectedPmid ? { detectedPmid: primaryDetectedPmid } : {})
  };
}

// ============================================================================
// 4. EXTRACTEUR NAVIGATEUR LAZY (`pdfjs-dist`, ZERO CDN, CSP `'self'`)
// ============================================================================

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Repli déterministe si `crypto.subtle` est absent (contexte non-HTTPS / test)
  const bytes = new Uint8Array(buffer);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ bytes[i], 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`.padEnd(64, '0');
}

interface PdfJsTextItemLike {
  readonly str?: string;
  readonly hasEOL?: boolean;
}

function joinPdfTextContentItems(items: readonly unknown[]): string {
  const parts: string[] = [];
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as PdfJsTextItemLike;
    if (typeof item.str !== 'string') continue;
    parts.push(item.str);
    parts.push(item.hasEOL ? '\n' : ' ');
  }
  return parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Extrait localement le texte d'un fichier PDF (`File`) dans le navigateur :
 * - Charge `pdfjs-dist` en lazy `import()` uniquement au moment de l'appel.
 * - Configure le worker same-origin émis par Vite (`?url`, compatible CSP `'self'`).
 * - Vérifie la taille <= 25 Mo, extrait jusqu'à 100 pages, détecte les scans et prépare le texte.
 */
export async function extractPdfDocumentFromFile(
  file: File,
  maxChars: number = DEFAULT_PDF_MAX_CHARS
): Promise<ExtractedPdfDocument> {
  if (!file) {
    throw new PdfExtractionError('invalid_pdf', 'Aucun fichier PDF fourni.');
  }
  if (file.size > MAX_PDF_FILE_SIZE_BYTES) {
    const actualMb = (file.size / (1024 * 1024)).toFixed(1);
    throw new PdfExtractionError(
      'file_too_large',
      `Le fichier PDF « ${file.name} » (${actualMb} Mo) dépasse la limite de 25 Mo.`
    );
  }

  const arrayBuffer = await file.arrayBuffer();
  if (arrayBuffer.byteLength === 0) {
    throw new PdfExtractionError('empty_pdf', `Le fichier PDF « ${file.name} » est vide.`);
  }

  const sha256 = await computeSha256Hex(arrayBuffer);
  const pdfjs = await import('pdfjs-dist');
  if (pdfjs.GlobalWorkerOptions) {
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(arrayBuffer),
    useSystemFonts: false,
    disableFontFace: true
  });

  let pdfDoc: Awaited<typeof loadingTask.promise> | null = null;
  try {
    pdfDoc = await loadingTask.promise;
    const totalPages = pdfDoc.numPages;
    const pagesToExtract = Math.min(totalPages, MAX_PDF_PAGES);
    const pages: PdfPageText[] = [];

    for (let pageNumber = 1; pageNumber <= pagesToExtract; pageNumber++) {
      const page = await pdfDoc.getPage(pageNumber);
      try {
        const textContent = await page.getTextContent();
        const pageText = joinPdfTextContentItems(textContent.items as readonly unknown[]);
        pages.push({ pageNumber, text: pageText });
      } finally {
        page.cleanup();
      }
    }

    const scanCheck = detectScannedOrUnusablePdf(pages);
    if (!scanCheck.usable) {
      throw new PdfExtractionError(
        'scanned_pdf',
        scanCheck.reason || 'PDF scanné sans couche texte exploitable.'
      );
    }

    const prepared = cleanAndPreparePdfTextForLlm(pages, maxChars);
    const pdfMeta: StudyPdfMetadata = {
      fileName: file.name || 'document.pdf',
      pageCount: totalPages,
      sha256,
      charCount: prepared.charCount,
      truncated: prepared.truncated || totalPages > MAX_PDF_PAGES,
      extractedAt: new Date().toISOString()
    };

    return {
      pages,
      preparedText: prepared.text,
      pdfMeta
    };
  } catch (err: unknown) {
    if (err instanceof PdfExtractionError) {
      throw err;
    }
    throw new PdfExtractionError(
      'invalid_pdf',
      `Impossible de lire le fichier PDF « ${file.name} » (fichier protégé, corrompu ou format non supporté).`
    );
  } finally {
    if (pdfDoc) {
      await pdfDoc.cleanup().catch(() => {});
    }
    await loadingTask.destroy().catch(() => {});
  }
}
