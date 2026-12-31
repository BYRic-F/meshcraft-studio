/**
 * Service d'Interopérabilité Rayyan (rayyan.ai), Contrôle des PMID Repères (PRESS / PRISMA-S)
 * et Générateur de Matrice de Lecture Académique (Synthèse Critique des Études Incluses).
 *
 * Conforme à la Constitution gemini.md : Typage strict (Zéro any), logique pure et déterministe.
 */

import { ScreenedArticle } from './agentScreener';
import {
  PRISMA_EXCLUSION_LABELS_FR,
  Rob2ArticleEvaluation,
  Rob2Judgment,
  RobSourceType,
  RobToolKind,
  RobinsIDomainRatings,
  RobinsIJudgment,
  StudyExtractedMatrixData,
  inferStudyDesignFromText,
  StudyDesignType
} from './localAiService';
import {
  extractFirstAuthorSurname,
  extractPubYear,
  formatPrimaryIdentifierLabel,
  getArticleKey,
  isTrialRegistryOrProtocolRecord,
  normalizeDoi,
  normalizePmid,
  normalizeTitleForDedup,
  sanitizeExternalUrl
} from './studyRecordTypes';

export interface RayyanImportedDecision {
  readonly key: string; // Clé canonique, PMID, DOI ou titre normalisé
  readonly aliases?: readonly string[];
  readonly status: 'included' | 'maybe' | 'excluded';
  readonly exclusionReason?: string;
  readonly evaluatedBy: 'rayyan';
  readonly pubYear?: number | null;
  readonly firstAuthorSurname?: string;
}

const RAYYAN_EXCLUSION_REASON_MAP: Readonly<Record<string, string>> = {
  'wrong population': PRISMA_EXCLUSION_LABELS_FR.population,
  'wrong patient population': PRISMA_EXCLUSION_LABELS_FR.population,
  'wrong patients': PRISMA_EXCLUSION_LABELS_FR.population,
  'wrong age group': PRISMA_EXCLUSION_LABELS_FR.population,
  'wrong setting': PRISMA_EXCLUSION_LABELS_FR.population,
  'wrong intervention': PRISMA_EXCLUSION_LABELS_FR.intervention,
  'wrong drug': PRISMA_EXCLUSION_LABELS_FR.intervention,
  'wrong treatment': PRISMA_EXCLUSION_LABELS_FR.intervention,
  'wrong exposure': PRISMA_EXCLUSION_LABELS_FR.intervention,
  'wrong dose': PRISMA_EXCLUSION_LABELS_FR.intervention,
  'wrong comparator': PRISMA_EXCLUSION_LABELS_FR.comparator,
  'wrong control': PRISMA_EXCLUSION_LABELS_FR.comparator,
  'no comparator': PRISMA_EXCLUSION_LABELS_FR.comparator,
  'wrong outcome': PRISMA_EXCLUSION_LABELS_FR.outcome,
  'wrong outcomes': PRISMA_EXCLUSION_LABELS_FR.outcome,
  'no relevant outcome': PRISMA_EXCLUSION_LABELS_FR.outcome,
  'wrong endpoint': PRISMA_EXCLUSION_LABELS_FR.outcome,
  'wrong study design': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'wrong publication type': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'wrong study type': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'background article': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'editorial': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'commentary': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'letter': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'protocol': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'case report': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'conference abstract': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'narrative review': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'review': PRISMA_EXCLUSION_LABELS_FR.study_design,
  'animal study': PRISMA_EXCLUSION_LABELS_FR.preclinical,
  'animal': PRISMA_EXCLUSION_LABELS_FR.preclinical,
  'in vitro': PRISMA_EXCLUSION_LABELS_FR.preclinical,
  'preclinical': PRISMA_EXCLUSION_LABELS_FR.preclinical,
  'non-human': PRISMA_EXCLUSION_LABELS_FR.preclinical,
  'wrong species': PRISMA_EXCLUSION_LABELS_FR.preclinical,
  'duplicate': PRISMA_EXCLUSION_LABELS_FR.other,
  'duplicates': PRISMA_EXCLUSION_LABELS_FR.other,
  'foreign language': PRISMA_EXCLUSION_LABELS_FR.other,
  'wrong language': PRISMA_EXCLUSION_LABELS_FR.other,
  'wrong study duration': PRISMA_EXCLUSION_LABELS_FR.other,
  'not full text': PRISMA_EXCLUSION_LABELS_FR.other,
  'unable to locate': PRISMA_EXCLUSION_LABELS_FR.other,
  'other': PRISMA_EXCLUSION_LABELS_FR.other
};

/**
 * Normalise les motifs d'exclusion standard anglais de Rayyan (ex. `Wrong population`, `Wrong study design`)
 * vers la taxonomie PRISMA française unifiée (`PRISMA_EXCLUSION_LABELS_FR`), tout en préservant les motifs
 * personnalisés non répertoriés.
 */
export function normalizeRayyanExclusionReason(rawReason?: string): string | undefined {
  const clean = (rawReason || '').trim();
  if (!clean) return undefined;
  const normalizedKey = clean.toLowerCase().replace(/\s+/g, ' ');
  const exact = RAYYAN_EXCLUSION_REASON_MAP[normalizedKey];
  if (exact) return exact;

  if (clean.includes(',')) {
    const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      const mapped = RAYYAN_EXCLUSION_REASON_MAP[part.toLowerCase().replace(/\s+/g, ' ')];
      if (mapped) return mapped;
    }
  }
  return clean;
}

export interface BenchmarkCoverageResult {
  readonly totalBenchmark: number;
  readonly foundPmids: readonly string[];
  readonly missingPmids: readonly string[];
  readonly coveragePercent: number;
}

export type MatrixExportLocale = 'fr' | 'en';

export interface ReadingMatrixRow {
  readonly recordId: string;
  readonly identifierLabel: string;
  readonly sourcesLabel: string;
  readonly pmid: string;
  readonly url: string;
  readonly firstAuthorYear: string;
  readonly journal: string;
  readonly title: string;
  readonly screeningStatus: 'included' | 'maybe';
  readonly studyDesign: StudyDesignType;
  readonly studyDesignLabel: string;
  readonly abstractSummary: string;
  readonly riskOfBiasOverall: 'low' | 'moderate' | 'high' | 'unassessed' | 'na';
  readonly robD1?: Rob2Judgment;
  readonly robD2?: Rob2Judgment;
  readonly robD3?: Rob2Judgment;
  readonly robD4?: Rob2Judgment;
  readonly robD5?: Rob2Judgment;
  readonly robinsI?: RobinsIDomainRatings;
  readonly limitationsAndNotes: string;
  readonly robSourceType?: RobSourceType;
  readonly extractedData?: StudyExtractedMatrixData;
}

export interface BuildReadingMatrixOptions {
  readonly includeMaybe?: boolean;
  readonly locale?: MatrixExportLocale;
}

export function escapeCsvCell(value: string): string {
  const raw = value || '';
  const singleLine = raw.replace(/\r\n?|\n/g, ' ');
  const trimmed = singleLine.trim();
  const safe =
    /^[\s\t\r]*[=+\-@]/.test(singleLine) || /^[\t\r]/.test(raw)
      ? `'${trimmed}`
      : trimmed;
  if (safe.includes('"') || safe.includes(',') || safe.includes(';')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return `"${safe}"`;
}

function sanitizeRisField(value?: string): string {
  return (value || '').replace(/[\r\n]+/g, ' ').trim();
}

function extractYearFromPubDate(pubDate: string): string {
  const match = (pubDate || '').match(/\b(19\d{2}|20\d{2})\b/);
  return match ? match[1] : pubDate || 'N/A';
}

function formatRayyanAiNote(art: ScreenedArticle, includeAiNotes: boolean): string {
  if (!includeAiNotes || art.status === 'pending') return '';
  const statusTag = art.status === 'included'
    ? 'AI-PreScreen: INCLUDE'
    : art.status === 'maybe'
      ? 'AI-PreScreen: MAYBE (Full-text check)'
      : 'AI-PreScreen: EXCLUDE';
  const reasonPart = art.exclusionReason ? ` | Reason: ${art.exclusionReason}` : '';
  const snippetPart = art.evidenceSnippet ? ` | Note: ${art.evidenceSnippet}` : '';
  return `${statusTag}${reasonPart}${snippetPart}`;
}

/**
 * Génère un fichier au format standard RIS (.ris) compatible avec Rayyan, Zotero, EndNote et Covidence.
 */
export function exportToRayyanRis(articles: readonly ScreenedArticle[], includeAiNotes = true): string {
  const records: string[] = [];

  for (const art of articles) {
    const lines: string[] = [];
    const articleKey = getArticleKey(art);
    const accession =
      normalizePmid(art.identifiers?.pmid ?? art.pmid) ||
      art.identifiers?.cochraneId ||
      art.identifiers?.embasePui ||
      art.identifiers?.embaseId ||
      articleKey;

    lines.push('TY  - JOUR');
    const safeAccession = sanitizeRisField(accession);
    const safeArticleKey = sanitizeRisField(articleKey);
    const safeTitle = sanitizeRisField(art.title);
    if (safeAccession) lines.push(`AN  - ${safeAccession}`);
    if (safeArticleKey) lines.push(`ID  - ${safeArticleKey}`);
    if (safeTitle) lines.push(`TI  - ${safeTitle}`);

    const authorsList = (art.authors || '')
      .split(',')
      .map(a => sanitizeRisField(a.replace(/\bet al\.?/i, '')))
      .filter(Boolean);
    if (authorsList.length > 0) {
      for (const au of authorsList) {
        lines.push(`AU  - ${au}`);
      }
    } else {
      lines.push('AU  - Anonymous');
    }

    const safeSource = sanitizeRisField(art.source);
    if (safeSource) lines.push(`JO  - ${safeSource}`);
    const year = sanitizeRisField(extractYearFromPubDate(art.pubDate));
    if (year) lines.push(`PY  - ${year}`);
    const doi = sanitizeRisField(normalizeDoi(art.identifiers?.doi ?? art.doi));
    if (doi) lines.push(`DO  - ${doi}`);
    const safeAbstract = sanitizeRisField(art.abstract);
    if (safeAbstract) lines.push(`AB  - ${safeAbstract}`);
    const safeUrl = sanitizeRisField(sanitizeExternalUrl(art.url));
    if (safeUrl) lines.push(`UR  - ${safeUrl}`);

    for (const mh of art.meshHeadings || []) {
      const safeMh = sanitizeRisField(mh);
      if (safeMh) lines.push(`KW  - ${safeMh}`);
    }

    const aiNote = sanitizeRisField(formatRayyanAiNote(art, includeAiNotes));
    if (aiNote) {
      lines.push(`N1  - ${aiNote}`);
    }

    lines.push('ER  - ');
    records.push(lines.join('\r\n'));
  }

  return records.join('\r\n\r\n') + '\r\n';
}

/**
 * Génère un fichier CSV standard (.csv) directement importable dans Rayyan (colonnes officielles Rayyan : key, title, authors, journal, year, pmid, doi, url, abstract, notes).
 */
export function exportToRayyanCsv(articles: readonly ScreenedArticle[], includeAiNotes = true): string {
  const header = ['key', 'title', 'authors', 'journal', 'year', 'pmid', 'doi', 'url', 'abstract', 'notes'].join(',');
  const rows: string[] = [header];

  for (const art of articles) {
    const year = extractYearFromPubDate(art.pubDate);
    const notes = formatRayyanAiNote(art, includeAiNotes);
    const articleKey = getArticleKey(art);
    const realPmid = normalizePmid(art.identifiers?.pmid ?? art.pmid) || '';
    const realDoi = normalizeDoi(art.identifiers?.doi ?? art.doi) || '';
    const row = [
      escapeCsvCell(articleKey),
      escapeCsvCell(art.title),
      escapeCsvCell(art.authors),
      escapeCsvCell(art.source),
      escapeCsvCell(year),
      escapeCsvCell(realPmid),
      escapeCsvCell(realDoi),
      escapeCsvCell(sanitizeExternalUrl(art.url)),
      escapeCsvCell(art.abstract),
      escapeCsvCell(notes)
    ].join(',');
    rows.push(row);
  }

  return '\uFEFF' + rows.join('\r\n');
}

/**
 * Analyse une chaîne de notes Rayyan (ex: `RAYYAN-INCLUSION: {"DrA"=>"Included", "DrB"=>"Included"} | RAYYAN-EXCLUSION-REASONS: Wrong population`)
 * ou une colonne dédiée de décision Rayyan, sans jamais promouvoir `AI-PreScreen:` ni scanner du texte libre.
 */
function parseRayyanNoteField(
  noteText: string,
  dedicatedStatusValue?: string
): { status: 'included' | 'maybe' | 'excluded'; exclusionReason?: string } | null {
  const cleanedNotes = (noteText || '').replace(/AI-PreScreen:[^|\r\n]*/gi, '').trim();
  const reasonMatch = cleanedNotes.match(/RAYYAN-EXCLUSION-REASONS:\s*([^|;\r\n]+)/i);
  const extractedReason = reasonMatch ? normalizeRayyanExclusionReason(reasonMatch[1].trim()) : undefined;

  if (cleanedNotes) {
    const inclusionMatch = cleanedNotes.match(/RAYYAN-INCLUSION:\s*\{([^}]+)\}/i);
    if (inclusionMatch) {
      const votesBlock = inclusionMatch[1];
      const hasIncluded = /\bIncluded\b/i.test(votesBlock);
      const hasExcluded = /\bExcluded\b/i.test(votesBlock);
      const hasMaybe = /\bMaybe\b/i.test(votesBlock);

      // En cas de désaccord entre les 2 lecteurs (Included + Excluded) ou de vote Maybe -> 'maybe' (À vérifier / Arbitrage)
      if ((hasIncluded && hasExcluded) || hasMaybe) {
        return { status: 'maybe', exclusionReason: extractedReason };
      }
      if (hasIncluded) {
        return { status: 'included' };
      }
      if (hasExcluded) {
        return {
          status: 'excluded',
          exclusionReason: extractedReason || 'Exclu lors de la double lecture sur Rayyan'
        };
      }
    }
  }

  const normalizedDedicated = (dedicatedStatusValue || '').trim().toLowerCase();
  if (normalizedDedicated === 'included') {
    return { status: 'included' };
  }
  if (normalizedDedicated === 'excluded') {
    return {
      status: 'excluded',
      exclusionReason: extractedReason || 'Exclu lors de la double lecture sur Rayyan'
    };
  }
  if (normalizedDedicated === 'maybe') {
    return { status: 'maybe', exclusionReason: extractedReason };
  }

  return null;
}

/**
 * Parseur CSV conforme RFC 4180 gérant correctement les champs multi-lignes entre guillemets
 * (résumés contenant des retours à la ligne) et les guillemets doublés (`""`).
 */
export function parseCsvRecords(rawCsv: string): string[][] {
  const input = rawCsv.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(current.trim());
      current = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') {
        i += 1;
      }
      row.push(current.trim());
      if (row.some((cell) => cell.length > 0)) {
        records.push(row);
      }
      row = [];
      current = '';
    } else {
      current += ch;
    }
  }

  row.push(current.trim());
  if (row.some((cell) => cell.length > 0)) {
    records.push(row);
  }

  return records;
}

function normalizeMeaningfulAuthorSurname(rawAuthor?: string): string {
  const surname = extractFirstAuthorSurname(rawAuthor || '');
  return surname === 'anonymous' ? '' : surname;
}

function registerRayyanDecisionAliases(
  decisions: Map<string, RayyanImportedDecision>,
  aliases: readonly string[],
  parsed: { status: 'included' | 'maybe' | 'excluded'; exclusionReason?: string },
  meta?: { readonly pubYear?: number | null; readonly firstAuthorSurname?: string }
): void {
  const nonEmptyAliases = Array.from(new Set(aliases.map((a) => a.trim()).filter(Boolean)));
  if (nonEmptyAliases.length === 0) return;
  const primaryKey = nonEmptyAliases[0];
  let mapKey = primaryKey;
  if (decisions.has(mapKey) && primaryKey.startsWith('title:')) {
    const disambiguator = [meta?.firstAuthorSurname || '', meta?.pubYear ?? ''].filter(Boolean).join('|');
    if (disambiguator) {
      mapKey = `${primaryKey}::${disambiguator}`;
    }
  }
  decisions.set(mapKey, {
    key: primaryKey,
    aliases: nonEmptyAliases,
    status: parsed.status,
    exclusionReason: normalizeRayyanExclusionReason(parsed.exclusionReason),
    evaluatedBy: 'rayyan',
    ...(meta?.pubYear !== undefined ? { pubYear: meta.pubYear } : {}),
    ...(meta?.firstAuthorSurname ? { firstAuthorSurname: meta.firstAuthorSurname } : {})
  });
}

/**
 * Importe un fichier d'export Rayyan (.ris ou .csv) et extrait les décisions humaines multi-bases
 * (clé canonique `ID`/`key`, `PMID`, `DOI` ou titre normalisé).
 */
export function parseRayyanImport(rawContent: string): Map<string, RayyanImportedDecision> {
  const decisions = new Map<string, RayyanImportedDecision>();
  if (!rawContent || !rawContent.trim()) return decisions;

  const trimmed = rawContent.replace(/^\uFEFF/, '').trim();

  // Cas 1 : Format RIS (TY  - ... ER  -)
  if (/^TY\s+-/m.test(trimmed)) {
    const blocks = trimmed.split(/\bER\s+-[^\r\n]*/);
    for (const block of blocks) {
      const n1Matches = Array.from(block.matchAll(/^(?:N1|N2|RN)\s+-\s*(.+)$/gm)).map(m => m[1]).join(' | ');
      if (!n1Matches) continue;
      const parsed = parseRayyanNoteField(n1Matches);
      if (!parsed) continue;

      const idMatch = block.match(/^ID\s+-\s*(.+)$/m);
      const anMatch = block.match(/^AN\s+-\s*(.+)$/m);
      const urlPmidMatch = block.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)/i);
      const doMatch = block.match(/^DO\s+-\s*(.+)$/m);
      const titleMatch = block.match(/^(?:TI|T1)\s+-\s*(.+)$/m);
      const yearMatch = block.match(/^(?:PY|Y1|DA)\s+-\s*(.+)$/m);
      const authorMatch = block.match(/^(?:AU|A1|FAU)\s+-\s*(.+)$/m);

      const aliases: string[] = [];
      if (idMatch?.[1]?.trim()) aliases.push(idMatch[1].trim());
      if (anMatch?.[1]?.trim()) {
        const rawAn = anMatch[1].trim();
        aliases.push(rawAn);
        const normPmid = normalizePmid(rawAn);
        if (normPmid) aliases.push(`pmid:${normPmid}`);
      }
      if (urlPmidMatch?.[1]) {
        aliases.push(urlPmidMatch[1]);
        aliases.push(`pmid:${urlPmidMatch[1]}`);
      }
      const normDoi = normalizeDoi(doMatch?.[1]);
      if (normDoi) aliases.push(`doi:${normDoi}`);
      const normTitle = titleMatch?.[1] ? normalizeTitleForDedup(titleMatch[1]) : '';
      if (normTitle) aliases.push(`title:${normTitle}`);

      const pubYear = extractPubYear(yearMatch?.[1] || '');
      const firstAuthorSurname = normalizeMeaningfulAuthorSurname(authorMatch?.[1]);
      registerRayyanDecisionAliases(decisions, aliases, parsed, { pubYear, firstAuthorSurname });
    }
    return decisions;
  }

  // Cas 2 : Format CSV Rayyan conforme RFC 4180 (champs multi-lignes entre guillemets)
  const records = parseCsvRecords(trimmed);
  if (records.length < 2) return decisions;

  const headerCells = records[0].map((h) => h.trim().toLowerCase());
  const keyCol = headerCells.indexOf('key');
  const titleCol = headerCells.indexOf('title');
  const authorsCol = headerCells.indexOf('authors');
  const yearCol = headerCells.indexOf('year');
  const pmidCol = headerCells.indexOf('pmid');
  const doiCol = headerCells.indexOf('doi');
  const urlCol = headerCells.indexOf('url');
  const notesCol = headerCells.indexOf('notes');
  const statusCol = headerCells.findIndex((h) =>
    ['rayyan-inclusion', 'rayyan_inclusion', 'inclusion', 'decision'].includes(h)
  );

  if (notesCol < 0 && statusCol < 0) {
    return decisions;
  }

  for (let i = 1; i < records.length; i++) {
    const cells = records[i];
    const noteText = notesCol >= 0 ? (cells[notesCol] ?? '') : '';
    const dedicatedStatus = statusCol >= 0 ? (cells[statusCol] ?? '') : undefined;
    const parsed = parseRayyanNoteField(noteText, dedicatedStatus);
    if (!parsed) continue;

    const aliases: string[] = [];
    if (keyCol >= 0 && cells[keyCol]) aliases.push(cells[keyCol]);
    const urlPmid = urlCol >= 0 ? cells[urlCol]?.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)/i)?.[1] : undefined;
    const pmidVal =
      (pmidCol >= 0 ? normalizePmid(cells[pmidCol]) : undefined) ??
      normalizePmid(urlPmid);
    if (pmidVal) {
      aliases.push(pmidVal);
      aliases.push(`pmid:${pmidVal}`);
    }
    const doiVal = doiCol >= 0 ? normalizeDoi(cells[doiCol]) : undefined;
    if (doiVal) aliases.push(`doi:${doiVal}`);
    const titleVal = titleCol >= 0 && cells[titleCol] ? normalizeTitleForDedup(cells[titleCol]) : '';
    if (titleVal) aliases.push(`title:${titleVal}`);

    const pubYear = yearCol >= 0 ? extractPubYear(cells[yearCol] || '') : null;
    const firstAuthorSurname = authorsCol >= 0 ? normalizeMeaningfulAuthorSurname(cells[authorsCol]) : '';
    registerRayyanDecisionAliases(decisions, aliases, parsed, { pubYear, firstAuthorSurname });
  }

  return decisions;
}

function isRayyanTitleFallbackCompatible(
  art: ScreenedArticle,
  candidate: RayyanImportedDecision
): boolean {
  const artYear = extractPubYear(art.pubDate);
  const candYear = candidate.pubYear ?? null;
  const artAuthor = normalizeMeaningfulAuthorSurname(art.authors);
  const candAuthor = normalizeMeaningfulAuthorSurname(candidate.firstAuthorSurname);

  const hasBothYears = artYear !== null && candYear !== null;
  const hasBothAuthors = Boolean(artAuthor && candAuthor);

  if (hasBothYears && Math.abs(artYear - candYear) > 1) {
    return false;
  }
  if (hasBothAuthors && artAuthor !== candAuthor) {
    return false;
  }
  return true;
}

/**
 * Applique les décisions importées depuis Rayyan à la cohorte d'articles locale (PubMed + Embase + Cochrane).
 */
export function applyRayyanDecisions(
  articles: readonly ScreenedArticle[],
  decisions: Map<string, RayyanImportedDecision>
): ScreenedArticle[] {
  const strongLookup = new Map<string, RayyanImportedDecision>();
  const titleLookup = new Map<string, RayyanImportedDecision[]>();

  const registerKey = (alias: string, dec: RayyanImportedDecision) => {
    if (alias.startsWith('title:')) {
      const list = titleLookup.get(alias) ?? [];
      if (!list.includes(dec)) {
        list.push(dec);
        titleLookup.set(alias, list);
      }
    } else if (!strongLookup.has(alias)) {
      strongLookup.set(alias, dec);
    }
  };

  for (const [k, dec] of decisions.entries()) {
    registerKey(k, dec);
    if (dec.key && dec.key !== k) {
      registerKey(dec.key, dec);
    }
    for (const alias of dec.aliases ?? []) {
      registerKey(alias, dec);
    }
  }

  return articles.map(art => {
    const key = getArticleKey(art);
    const pmid = normalizePmid(art.identifiers?.pmid ?? art.pmid);
    const doi = normalizeDoi(art.identifiers?.doi ?? art.doi);
    const normTitle = normalizeTitleForDedup(art.title);

    let dec =
      (key ? strongLookup.get(key) : undefined) ??
      (pmid ? strongLookup.get(pmid) ?? strongLookup.get(`pmid:${pmid}`) : undefined) ??
      (art.identifiers?.cochraneId ? strongLookup.get(art.identifiers.cochraneId) : undefined) ??
      (art.identifiers?.embasePui ? strongLookup.get(art.identifiers.embasePui) : undefined) ??
      (doi ? strongLookup.get(`doi:${doi}`) : undefined);

    if (!dec && normTitle) {
      const titleCandidates = titleLookup.get(`title:${normTitle}`) ?? [];
      dec = titleCandidates.find((cand) => isRayyanTitleFallbackCompatible(art, cand));
    }

    if (!dec) return art;
    const normalizedReason = normalizeRayyanExclusionReason(dec.exclusionReason);
    return {
      ...art,
      status: dec.status,
      exclusionReason:
        dec.status === 'excluded'
          ? (normalizedReason || art.exclusionReason || 'Exclu sur Rayyan')
          : undefined,
      evidenceSnippet: dec.status === 'included'
        ? 'Validé par double lecture humaine (Import Rayyan).'
        : dec.status === 'maybe'
          ? 'Conflit ou incertitude sur Rayyan : retenu pour vérification sur texte intégral.'
          : `Exclu sur Rayyan (${normalizedReason || 'Critère non conforme'}).`,
      evaluatedBy: 'rayyan'
    };
  });
}

/**
 * Extrait proprement une liste d'identifiants PMID à partir d'une saisie libre (espaces, virgules, retours à la ligne).
 */
export function parseBenchmarkPmids(rawInput: string): string[] {
  if (!rawInput) return [];
  const matches = rawInput.match(/\b\d{5,10}\b/g);
  if (!matches) return [];
  return Array.from(new Set(matches));
}

/**
 * Contrôle le taux de couverture d'une liste de PMID repères (Gold-Standard Benchmark — PRISMA-S / PRESS).
 */
export function evaluateBenchmarkCoverage(
  benchmarkPmids: readonly string[],
  retrievedPmids: readonly string[]
): BenchmarkCoverageResult {
  const retrievedSet = new Set(retrievedPmids.map(p => String(p).trim()));
  const uniqueBench = Array.from(new Set(benchmarkPmids.map(p => String(p).trim()).filter(Boolean)));

  const foundPmids: string[] = [];
  const missingPmids: string[] = [];

  for (const pmid of uniqueBench) {
    if (retrievedSet.has(pmid)) {
      foundPmids.push(pmid);
    } else {
      missingPmids.push(pmid);
    }
  }

  const coveragePercent = uniqueBench.length > 0
    ? Math.round((foundPmids.length / uniqueBench.length) * 100)
    : 0;

  return {
    totalBenchmark: uniqueBench.length,
    foundPmids,
    missingPmids,
    coveragePercent
  };
}

function getStudyDesignLabel(design: StudyDesignType, locale: MatrixExportLocale = 'fr'): string {
  if (locale === 'en') {
    if (design === 'rct') return 'Randomized controlled trial (RCT)';
    if (design === 'review') return 'Systematic review / Meta-analysis';
    if (design === 'observational') return 'Observational study / Cohort';
    if (design === 'trial_registry') return 'Trial registry / Study protocol';
    return 'Narrative review / Guideline / Other';
  }
  if (design === 'rct') return 'Essai contrôlé randomisé (ECR)';
  if (design === 'review') return 'Revue systématique / Méta-analyse';
  if (design === 'observational') return 'Étude observationnelle / Cohorte';
  if (design === 'trial_registry') return 'Registre / Protocole d\'essai';
  return 'Revue narrative / Recommandation / Autre';
}

function formatRobLabel(
  level: ReadingMatrixRow['riskOfBiasOverall'],
  locale: MatrixExportLocale = 'fr'
): string {
  if (locale === 'en') {
    if (level === 'low') return 'Low';
    if (level === 'moderate') return 'Moderate';
    if (level === 'high') return 'High';
    if (level === 'na') return 'Not applicable (N/A)';
    return 'Unassessed';
  }
  if (level === 'low') return 'Faible';
  if (level === 'moderate') return 'Modéré';
  if (level === 'high') return 'Élevé';
  if (level === 'na') return 'Hors grille (N/A)';
  return 'Non évalué';
}

function buildPerStudyAbstractSummary(
  art: ScreenedArticle,
  locale: MatrixExportLocale = 'fr'
): string {
  const snippet = (art.evidenceSnippet || '').trim();
  const isGenericNote =
    /^(Inclus manuellement par le lecteur|Retenu manuellement pour vérification|Validé par double lecture humaine|Conforme aux critères P[IE]CO|Résumé absent dans la notice|Information partielle au résumé|Conflit ou incertitude sur Rayyan)/i.test(
      snippet
    );
  if (snippet && !isGenericNote) {
    return snippet;
  }
  const cleanAbstract = (art.abstract || '').replace(/\s+/g, ' ').trim();
  if (cleanAbstract.length > 0) {
    return cleanAbstract.length > 220 ? `${cleanAbstract.slice(0, 220).trim()}…` : cleanAbstract;
  }
  return locale === 'en' ? 'To be completed on full text.' : 'À compléter sur texte intégral.';
}

function formatSourcesDisplayLabel(art: ScreenedArticle): string {
  const srcs = art.sources && art.sources.length > 0 ? art.sources : ['pubmed'];
  return srcs
    .map((s) => {
      if (s === 'pubmed') return 'PubMed';
      if (s === 'embase') return 'Embase';
      if (s === 'cochrane_reviews') return 'Cochrane Reviews';
      if (s === 'cochrane_central') return 'CENTRAL';
      return 'RIS';
    })
    .join(', ');
}

/**
 * Construit les lignes de la Matrice de Synthèse (Tableau des études retenues)
 * sans répétition du PICO global statique : chaque colonne porte une information propre à l'étude.
 */
export function buildReadingMatrixRows(
  articles: readonly ScreenedArticle[],
  robEvaluations: Record<string, Rob2ArticleEvaluation> = {},
  options: BuildReadingMatrixOptions = {}
): ReadingMatrixRow[] {
  const includeMaybe = options.includeMaybe === true;
  const locale: MatrixExportLocale = options.locale === 'en' ? 'en' : 'fr';
  const eligible = articles.filter(a =>
    includeMaybe ? (a.status === 'included' || a.status === 'maybe') : a.status === 'included'
  );

  return eligible.map(art => {
    const recordId = getArticleKey(art);
    const rob = robEvaluations[recordId] ?? (art.pmid ? robEvaluations[art.pmid] : undefined);
    const isRegistry = isTrialRegistryOrProtocolRecord(art);
    const studyDesign: StudyDesignType = isRegistry
      ? 'trial_registry'
      : rob?.studyDesign ||
        inferStudyDesignFromText(art.title, art.abstract, art.publicationTypes, art.recordKind, art);
    const fallbackAuthor =
      locale === 'en'
        ? isRegistry
          ? 'Trial registry'
          : 'Unknown author'
        : isRegistry
          ? 'Registre d\'essai'
          : 'Auteur inconnu';
    const firstAuthor = (art.authors || fallbackAuthor).split(',')[0].trim();
    const year = extractYearFromPubDate(art.pubDate);
    const screeningStatus: 'included' | 'maybe' = art.status === 'maybe' ? 'maybe' : 'included';
    const abstractSummary = buildPerStudyAbstractSummary(art, locale);
    const isEligibleRobDesign =
      studyDesign !== 'other' && studyDesign !== 'trial_registry' && studyDesign !== 'review';
    const robLevel: ReadingMatrixRow['riskOfBiasOverall'] =
      !isEligibleRobDesign || rob?.overall === 'na'
        ? 'na'
        : rob
          ? rob.overall
          : 'unassessed';

    const notes =
      studyDesign === 'trial_registry'
        ? locale === 'en'
          ? 'Trial registry / study protocol without published results (outside RoB checklist)'
          : 'Registre / protocole d\'essai sans résultats publiés (hors grille RoB)'
        : studyDesign === 'review'
          ? locale === 'en'
            ? 'Systematic review / meta-analysis: outside RoB 2 checklist — appraisal required via AMSTAR 2 on full text'
            : rob?.justification ||
              'Revue systématique / méta-analyse : hors grille RoB 2 — évaluation requise via AMSTAR 2 sur texte intégral'
          : rob?.justification ||
            (studyDesign === 'other'
              ? locale === 'en'
                ? 'Format outside bias appraisal checklists (narrative review, guideline or other)'
                : 'Format hors grille d\'évaluation des biais (revue narrative, recommandation ou autre)'
              : screeningStatus === 'maybe'
                ? locale === 'en'
                  ? 'To be confirmed after full-text review'
                  : 'À confirmer après lecture du texte intégral'
                : locale === 'en'
                  ? 'Study included after title/abstract screening'
                  : 'Étude incluse après tri titre/résumé');

    const identifierLabel = formatPrimaryIdentifierLabel(art);
    const normPmid = normalizePmid(art.identifiers?.pmid ?? art.pmid) || art.pmid || '';

    return {
      recordId,
      identifierLabel,
      sourcesLabel: formatSourcesDisplayLabel(art),
      pmid: normPmid,
      url: sanitizeExternalUrl(art.url) || (normPmid ? `https://pubmed.ncbi.nlm.nih.gov/${normPmid}/` : ''),
      firstAuthorYear: `${firstAuthor} (${year})`,
      journal: art.source || 'N/A',
      title: art.title,
      screeningStatus,
      studyDesign,
      studyDesignLabel: getStudyDesignLabel(studyDesign, locale),
      abstractSummary,
      riskOfBiasOverall: robLevel,
      ...(isEligibleRobDesign && rob && rob.overall !== 'na'
        ? {
            robD1: rob.d1,
            robD2: rob.d2,
            robD3: rob.d3,
            robD4: rob.d4,
            robD5: rob.d5
          }
        : {}),
      ...(isEligibleRobDesign && rob?.robinsI ? { robinsI: rob.robinsI } : {}),
      limitationsAndNotes: notes,
      ...(rob?.sourceType ? { robSourceType: rob.sourceType } : {}),
      ...(rob?.extractedData ? { extractedData: rob.extractedData } : {})
    };
  });
}

function formatRobinsILabel(
  level: RobinsIJudgment,
  locale: MatrixExportLocale = 'fr'
): string {
  if (locale === 'en') {
    if (level === 'low') return 'Low';
    if (level === 'moderate') return 'Moderate';
    if (level === 'serious') return 'Serious';
    if (level === 'critical') return 'Critical';
    return 'NI';
  }
  if (level === 'low') return 'Faible';
  if (level === 'moderate') return 'Modéré';
  if (level === 'serious') return 'Sérieux';
  if (level === 'critical') return 'Critique';
  return 'NI';
}

function formatOverallRiskLabelForRow(
  row: ReadingMatrixRow,
  locale: MatrixExportLocale = 'fr'
): string {
  if (row.robinsI) {
    return formatRobinsILabel(row.robinsI.overall, locale);
  }
  return formatRobLabel(row.riskOfBiasOverall, locale);
}

function isAbstractOnlyAppraisal(row: ReadingMatrixRow): boolean {
  if (row.riskOfBiasOverall === 'unassessed' || row.riskOfBiasOverall === 'na') {
    return false;
  }
  if (
    row.robSourceType === 'fulltext_pdf' ||
    row.robSourceType === 'fulltext_pmc' ||
    row.robSourceType === 'manual'
  ) {
    return false;
  }
  return true;
}

export type OverallRobVisualTone =
  | 'low'
  | 'moderate'
  | 'high_or_serious'
  | 'critical'
  | 'ni'
  | 'pending_abstract'
  | 'na'
  | 'unassessed';

export interface ResolvedMatrixOverallRob {
  /** Libellé principal de l'échelle (ROBINS-I : Faible/Modéré/Sérieux/Critique/NI ; RoB 2 : Faible/Modéré/Élevé ; N/A ; Non évalué). */
  readonly baseLabel: string;
  /** Libellé UI concis (inclut le préfixe « En attente · Pré-repérage : … » si résumé seul). */
  readonly badgeLabel: string;
  /** Libellé complet pour les exports Markdown (inclut « En attente (pré-repérage : …) » si résumé seul). */
  readonly markdownLabel: string;
  /** Libellé complet pour l'export Excel (.xlsx). */
  readonly excelLabel: string;
  readonly tone: OverallRobVisualTone;
  readonly isAbstractOnly: boolean;
}

/**
 * Source de vérité unique pour la restitution du risque de biais global d'une ligne de matrice :
 * respecte l'échelle ROBINS-I (Faible / Modéré / Sérieux / Critique / NI) vs RoB 2 (Faible / Modéré / Élevé)
 * et distingue explicitement le pré-repérage sur résumé seul des évaluations texte intégral / manuelles.
 * Partagée entre l'onglet Matrice, l'aperçu Chapitre Méthodes, l'export Markdown et l'export Excel (.xlsx).
 */
export function resolveMatrixOverallRob(
  row: Pick<ReadingMatrixRow, 'riskOfBiasOverall' | 'robinsI' | 'robSourceType'>,
  locale: MatrixExportLocale = 'fr'
): ResolvedMatrixOverallRob {
  if (row.riskOfBiasOverall === 'na') {
    const label = formatRobLabel('na', locale);
    return {
      baseLabel: label,
      badgeLabel: label,
      markdownLabel: label,
      excelLabel: label,
      tone: 'na',
      isAbstractOnly: false
    };
  }

  if (row.riskOfBiasOverall === 'unassessed') {
    const label = formatRobLabel('unassessed', locale);
    return {
      baseLabel: label,
      badgeLabel: label,
      markdownLabel: label,
      excelLabel: label,
      tone: 'unassessed',
      isAbstractOnly: false
    };
  }

  const baseLabel = formatOverallRiskLabelForRow(row as ReadingMatrixRow, locale);
  if (isAbstractOnlyAppraisal(row as ReadingMatrixRow)) {
    const badgeLabel =
      locale === 'en'
        ? `Pending · Pre-screening: ${baseLabel}`
        : `En attente · Pré-repérage : ${baseLabel}`;
    const markdownLabel =
      locale === 'en'
        ? `Pending full-text (screening: ${baseLabel})`
        : `En attente (pré-repérage : ${baseLabel})`;
    const excelLabel =
      locale === 'en'
        ? `Pending (pre-screening: ${baseLabel})`
        : `En attente (pré-repérage : ${baseLabel})`;
    return {
      baseLabel,
      badgeLabel,
      markdownLabel,
      excelLabel,
      tone: 'pending_abstract',
      isAbstractOnly: true
    };
  }

  let tone: OverallRobVisualTone;
  if (row.robinsI) {
    const level = row.robinsI.overall;
    tone =
      level === 'low'
        ? 'low'
        : level === 'moderate'
          ? 'moderate'
          : level === 'serious'
            ? 'high_or_serious'
            : level === 'critical'
              ? 'critical'
              : 'ni';
  } else {
    tone =
      row.riskOfBiasOverall === 'low'
        ? 'low'
        : row.riskOfBiasOverall === 'moderate'
          ? 'moderate'
          : 'high_or_serious';
  }

  return {
    baseLabel,
    badgeLabel: baseLabel,
    markdownLabel: baseLabel,
    excelLabel: baseLabel,
    tone,
    isAbstractOnly: false
  };
}

function formatMarkdownOverallRiskLabelForRow(
  row: ReadingMatrixRow,
  locale: MatrixExportLocale = 'fr'
): string {
  return resolveMatrixOverallRob(row, locale).markdownLabel;
}

export function resolveMarkdownRobColumnHeader(
  rows: readonly ReadingMatrixRow[],
  locale: MatrixExportLocale = 'fr'
): string {
  const fullTextRows = rows.filter(
    (r) =>
      (r.robSourceType === 'fulltext_pdf' || r.robSourceType === 'fulltext_pmc') &&
      r.riskOfBiasOverall !== 'na'
  );

  if (fullTextRows.length > 0) {
    const hasRobinsI = fullTextRows.some(
      (r) => Boolean(r.robinsI) || r.studyDesign === 'observational'
    );
    const hasRob2 = fullTextRows.some(
      (r) => !r.robinsI && r.studyDesign === 'rct'
    );
    if (hasRobinsI && !hasRob2) {
      return 'RoB (ROBINS-I)';
    }
    if (hasRob2 && !hasRobinsI) {
      return 'RoB (RoB 2)';
    }
    return locale === 'en' ? 'RoB (Checklist)' : 'RoB (Grille)';
  }

  const hasAssessedAbstractOnly = rows.some((r) => isAbstractOnlyAppraisal(r));
  if (hasAssessedAbstractOnly) {
    return locale === 'en' ? 'RoB pre-screening (D1–D5)' : 'Pré-repérage RoB (D1–D5)';
  }

  return 'RoB (D1–D5)';
}

function formatRobDomainCell(
  overall: ReadingMatrixRow['riskOfBiasOverall'],
  domain?: Rob2Judgment,
  locale: MatrixExportLocale = 'fr'
): string {
  if (overall === 'na' || domain === 'na') return formatRobLabel('na', locale);
  if (!domain) return formatRobLabel('unassessed', locale);
  return formatRobLabel(domain, locale);
}

export function formatRobDomainsCompact(
  row: ReadingMatrixRow,
  locale: MatrixExportLocale = 'fr'
): string {
  if (row.riskOfBiasOverall === 'na') return formatRobLabel('na', locale);
  if (row.robinsI) {
    const r = row.robinsI;
    const fmt = (val: RobinsIJudgment) => formatRobinsILabel(val, locale);
    return `ROBINS-I D1:${fmt(r.d1)} / D2:${fmt(r.d2)} / D3:${fmt(r.d3)} / D4:${fmt(r.d4)} / D5:${fmt(r.d5)} / D6:${fmt(r.d6)} / D7:${fmt(r.d7)}`;
  }
  if (!row.robD1 && !row.robD2 && !row.robD3 && !row.robD4 && !row.robD5) {
    return formatRobLabel('unassessed', locale);
  }
  const fmtShort = (val?: Rob2Judgment) =>
    val === 'low' || val === 'moderate' || val === 'high' || val === 'na'
      ? formatRobLabel(val, locale)
      : '—';
  const isFullTextRob2 =
    row.robSourceType === 'fulltext_pdf' ||
    row.robSourceType === 'fulltext_pmc' ||
    row.robSourceType === 'manual';
  const prefix = isFullTextRob2 ? 'RoB 2 ' : '';
  return `${prefix}D1:${fmtShort(row.robD1)} / D2:${fmtShort(row.robD2)} / D3:${fmtShort(row.robD3)} / D4:${fmtShort(row.robD4)} / D5:${fmtShort(row.robD5)}`;
}

/**
 * Exporte la Matrice de Synthèse au format CSV compatible Excel (avec BOM UTF-8), incluant les domaines RoB D1–D5.
 */
export function exportReadingMatrixCsv(
  rows: readonly ReadingMatrixRow[],
  locale: MatrixExportLocale = 'fr'
): string {
  const headers = (
    locale === 'en'
      ? [
          'Reference',
          'Sources',
          'Author (Year)',
          'Journal',
          'Title',
          'Study design',
          'Status',
          'Title/abstract summary',
          'RoB D1',
          'RoB D2',
          'RoB D3',
          'RoB D4',
          'RoB D5',
          'Overall risk of bias',
          'Methodological notes'
        ]
      : [
          'Référence',
          'Sources',
          'Auteur (Année)',
          'Revue',
          'Titre',
          'Plan d\'étude',
          'Statut',
          'Synthèse titre/résumé',
          'RoB D1',
          'RoB D2',
          'RoB D3',
          'RoB D4',
          'RoB D5',
          'Risque de biais global',
          'Notes méthodologiques'
        ]
  )
    .map(escapeCsvCell)
    .join(',');

  const lines = rows.map(r => [
    escapeCsvCell(r.identifierLabel),
    escapeCsvCell(r.sourcesLabel),
    escapeCsvCell(r.firstAuthorYear),
    escapeCsvCell(r.journal),
    escapeCsvCell(r.title),
    escapeCsvCell(r.studyDesignLabel),
    escapeCsvCell(
      locale === 'en'
        ? r.screeningStatus === 'included'
          ? 'Included'
          : 'To verify'
        : r.screeningStatus === 'included'
          ? 'Incluse'
          : 'À vérifier'
    ),
    escapeCsvCell(r.abstractSummary),
    escapeCsvCell(formatRobDomainCell(r.riskOfBiasOverall, r.robD1, locale)),
    escapeCsvCell(formatRobDomainCell(r.riskOfBiasOverall, r.robD2, locale)),
    escapeCsvCell(formatRobDomainCell(r.riskOfBiasOverall, r.robD3, locale)),
    escapeCsvCell(formatRobDomainCell(r.riskOfBiasOverall, r.robD4, locale)),
    escapeCsvCell(formatRobDomainCell(r.riskOfBiasOverall, r.robD5, locale)),
    escapeCsvCell(resolveMatrixOverallRob(r, locale).excelLabel),
    escapeCsvCell(r.limitationsAndNotes)
  ].join(','));

  return '\uFEFF' + [headers, ...lines].join('\r\n');
}

function formatMatrixSourceTypeCell(
  sourceType: RobSourceType | undefined,
  hasExtracted: boolean,
  overall: ReadingMatrixRow['riskOfBiasOverall'],
  locale: MatrixExportLocale
): string {
  if (sourceType === 'fulltext_pmc') {
    return locale === 'en' ? 'Full-text (PMC XML)' : 'Texte intégral (PMC XML)';
  }
  if (sourceType === 'fulltext_pdf') {
    return locale === 'en' ? 'Full-text PDF' : 'PDF texte intégral';
  }
  if (sourceType === 'manual') {
    return locale === 'en' ? 'Manual' : 'Manuel';
  }
  if (sourceType === 'abstract') {
    if (hasExtracted) {
      return locale === 'en' ? 'Abstract only (matrix extracted)' : 'Résumé seul (matrice extraite)';
    }
    return locale === 'en' ? 'Abstract only' : 'Résumé seul';
  }
  if (overall === 'na' && hasExtracted) {
    return locale === 'en' ? 'Full-text PDF' : 'PDF texte intégral';
  }
  if (hasExtracted) {
    return locale === 'en' ? 'Abstract only (matrix extracted)' : 'Résumé seul (matrice extraite)';
  }
  return locale === 'en' ? 'Abstract only' : 'Résumé seul';
}

/**
 * Exporte la Matrice de Synthèse étendue au format CSV (BOM UTF-8) :
 * les 15 colonnes standard + source (`PDF / Résumé`) + les 8 colonnes cliniques chiffrées extraites.
 */
export function exportExtendedReadingMatrixCsv(
  rows: readonly ReadingMatrixRow[],
  locale: MatrixExportLocale = 'fr'
): string {
  const headers = (
    locale === 'en'
      ? [
          'Reference',
          'Sources',
          'Author (Year)',
          'Journal',
          'Title',
          'Study design',
          'Status',
          'Title/abstract summary',
          'RoB D1',
          'RoB D2',
          'RoB D3',
          'RoB D4',
          'RoB D5',
          'Overall risk of bias',
          'Methodological notes',
          'Appraisal source',
          'Sample size (N)',
          'Population / Setting',
          'Intervention',
          'Comparator',
          'Follow-up duration',
          'Primary outcome result',
          'Key adverse events',
          'Funding / COI'
        ]
      : [
          'Référence',
          'Sources',
          'Auteur (Année)',
          'Revue',
          'Titre',
          'Plan d\'étude',
          'Statut',
          'Synthèse titre/résumé',
          'RoB D1',
          'RoB D2',
          'RoB D3',
          'RoB D4',
          'RoB D5',
          'Risque de biais global',
          'Notes méthodologiques',
          'Source d\'évaluation',
          'Effectif (N)',
          'Population / Cadre',
          'Intervention',
          'Comparateur',
          'Durée de suivi',
          'Résultat principal',
          'Événements indésirables',
          'Financement / COI'
        ]
  )
    .map(escapeCsvCell)
    .join(',');

  const missingLabel = locale === 'en' ? 'Not reported' : 'Non rapporté';

  const lines = rows.map(r => {
    const ext = r.extractedData;
    return [
      escapeCsvCell(r.identifierLabel),
      escapeCsvCell(r.sourcesLabel),
      escapeCsvCell(r.firstAuthorYear),
      escapeCsvCell(r.journal),
      escapeCsvCell(r.title),
      escapeCsvCell(r.studyDesignLabel),
      escapeCsvCell(
        locale === 'en'
          ? r.screeningStatus === 'included'
            ? 'Included'
            : 'To verify'
          : r.screeningStatus === 'included'
            ? 'Incluse'
            : 'À vérifier'
      ),
      escapeCsvCell(r.abstractSummary),
      escapeCsvCell(formatRobDomainCell(r.riskOfBiasOverall, r.robD1, locale)),
      escapeCsvCell(formatRobDomainCell(r.riskOfBiasOverall, r.robD2, locale)),
      escapeCsvCell(formatRobDomainCell(r.riskOfBiasOverall, r.robD3, locale)),
      escapeCsvCell(formatRobDomainCell(r.riskOfBiasOverall, r.robD4, locale)),
      escapeCsvCell(formatRobDomainCell(r.riskOfBiasOverall, r.robD5, locale)),
      escapeCsvCell(resolveMatrixOverallRob(r, locale).excelLabel),
      escapeCsvCell(r.limitationsAndNotes),
      escapeCsvCell(formatMatrixSourceTypeCell(r.robSourceType, Boolean(ext), r.riskOfBiasOverall, locale)),
      escapeCsvCell(ext?.sampleSize || missingLabel),
      escapeCsvCell(ext?.populationSetting || missingLabel),
      escapeCsvCell(ext?.interventionRegimen || missingLabel),
      escapeCsvCell(ext?.comparatorRegimen || missingLabel),
      escapeCsvCell(ext?.followUpDuration || missingLabel),
      escapeCsvCell(ext?.primaryOutcomeResult || missingLabel),
      escapeCsvCell(ext?.keyAdverseEvents || missingLabel),
      escapeCsvCell(ext?.fundingAndCoi || missingLabel)
    ].join(',');
  });

  return '\uFEFF' + [headers, ...lines].join('\r\n');
}

/**
 * Échappe une cellule de tableau Markdown afin d'empêcher toute rupture de colonne (`|`, sauts de ligne),
 * toute injection HTML (`<`, `>`) et toute injection d'image/lien actif (`![]()`, `javascript:`, `vbscript:`, `data:`).
 */
export function escapeMarkdownTableCell(value: string): string {
  return String(value ?? '')
    .replace(/\r\n?|\n/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '[$1]')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_match, label: string, dest: string) => {
      const cleanDest = dest.trim();
      const hasNumericEntity = /&#(?:x[0-9a-f]+|\d+);?/i.test(cleanDest);
      const isDangerousScheme = /^(?:javascript|vbscript|data)\s*:/i.test(cleanDest);
      if (hasNumericEntity || isDangerousScheme) {
        return label;
      }
      return `[${label}](${cleanDest})`;
    })
    .replace(/\b(?:javascript|vbscript|data)\s*:/gi, 'blocked:')
    .trim();
}

/**
 * Exporte la Matrice de Synthèse au format tableau Markdown pour intégration directe dans un chapitre Résultats de thèse.
 */
export function exportReadingMatrixMarkdown(
  rows: readonly ReadingMatrixRow[],
  locale: MatrixExportLocale = 'fr'
): string {
  if (rows.length === 0) {
    return locale === 'en'
      ? '_No study retained in the synthesis matrix._'
      : '_Aucune étude retenue dans la matrice de synthèse._';
  }
  const robColHeader = resolveMarkdownRobColumnHeader(rows, locale);
  const header =
    locale === 'en'
      ? `| Reference | Sources | Author (Year) | Study design & Status | Title/abstract summary | ${robColHeader} | Risk of bias | Notes / Limitations |\n| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |`
      : `| Référence | Sources | Auteur (Année) | Plan d'étude & Statut | Synthèse titre/résumé | ${robColHeader} | Risque de biais | Notes / Limites |\n| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |`;
  const body = rows.map(r => {
    const cleanId = escapeMarkdownTableCell(r.identifierLabel);
    const cleanSources = escapeMarkdownTableCell(r.sourcesLabel || 'PubMed');
    const cleanAuthorYear = escapeMarkdownTableCell(r.firstAuthorYear);
    const cleanJournal = escapeMarkdownTableCell(r.journal);
    const cleanDesign = escapeMarkdownTableCell(r.studyDesignLabel);
    const cleanStatus = escapeMarkdownTableCell(
      locale === 'en'
        ? r.screeningStatus === 'included'
          ? 'Included'
          : 'To verify'
        : r.screeningStatus === 'included'
          ? 'Incluse'
          : 'À vérifier'
    );
    const cleanSummary = escapeMarkdownTableCell(r.abstractSummary);
    const cleanDomains = escapeMarkdownTableCell(formatRobDomainsCompact(r, locale));
    const cleanRob = escapeMarkdownTableCell(formatMarkdownOverallRiskLabelForRow(r, locale));
    const cleanNotes = escapeMarkdownTableCell(r.limitationsAndNotes);
    return `| ${cleanId} | ${cleanSources} | **${cleanAuthorYear}** (_${cleanJournal}_) | ${cleanDesign} · ${cleanStatus} | ${cleanSummary} | ${cleanDomains} | ${cleanRob} | ${cleanNotes} |`;
  }).join('\n');

  return `${header}\n${body}\n`;
}

function formatRobvisRob2Value(val?: Rob2Judgment | RobinsIJudgment): string {
  if (val === 'low') return 'Low';
  if (val === 'moderate') return 'Some concerns';
  if (val === 'high' || val === 'serious' || val === 'critical') return 'High';
  return 'No information';
}

function formatRobvisRobinsIValue(val?: Rob2Judgment | RobinsIJudgment): string {
  if (val === 'low') return 'Low';
  if (val === 'moderate') return 'Moderate';
  if (val === 'serious' || val === 'high') return 'Serious';
  if (val === 'critical') return 'Critical';
  return 'No information';
}

/**
 * Exporte un fichier CSV directement compatible avec l'outil officiel `robvis` (McGuinness & Higgins 2020) :
 * - Format RoB 2 : `Study,D1,D2,D3,D4,D5,Overall` (`Low`, `Some concerns`, `High`, `No information`)
 * - Format ROBINS-I : `Study,D1,D2,D3,D4,D5,D6,D7,Overall` (`Low`, `Moderate`, `Serious`, `Critical`, `No information`)
 */
export function exportRobvisCsv(
  articles: readonly ScreenedArticle[],
  robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>,
  tool: RobToolKind,
  options?: { readonly fullTextOnly?: boolean }
): string {
  const header =
    tool === 'robins_i'
      ? 'Study,D1,D2,D3,D4,D5,D6,D7,Overall'
      : 'Study,D1,D2,D3,D4,D5,Overall';

  const rows: string[] = [header];
  const fullTextOnly = Boolean(options?.fullTextOnly);

  for (const art of articles) {
    const key = getArticleKey(art);
    const rob = robEvaluations[key] ?? (art.pmid ? robEvaluations[art.pmid] : undefined);
    if (!rob || rob.overall === 'na') continue;
    if (
      fullTextOnly &&
      rob.sourceType !== 'fulltext_pdf' &&
      rob.sourceType !== 'fulltext_pmc' &&
      rob.sourceType !== 'manual'
    ) {
      continue;
    }

    const design: StudyDesignType =
      rob.studyDesign ||
      inferStudyDesignFromText(art.title, art.abstract, art.publicationTypes, art.recordKind, art);
    const resolvedTool: RobToolKind | null =
      rob.tool ?? (design === 'rct' ? 'rob2' : design === 'observational' ? 'robins_i' : null);

    if (resolvedTool !== tool) continue;

    const firstAuthor = (art.authors || 'Unknown').split(',')[0].trim() || 'Unknown';
    const year = extractYearFromPubDate(art.pubDate);
    const studyLabel = `${firstAuthor} (${year})`;

    if (tool === 'robins_i') {
      const r = rob.robinsI;
      // Mapping sémantique en Mode 1 résumé (sans rob.robinsI) : d1->D1, D2=NI, D3=NI, d2->D4, d3->D5, d4->D6, d5->D7
      const line = [
        escapeCsvCell(studyLabel),
        escapeCsvCell(formatRobvisRobinsIValue(r ? r.d1 : rob.d1)),
        escapeCsvCell(formatRobvisRobinsIValue(r ? r.d2 : undefined)),
        escapeCsvCell(formatRobvisRobinsIValue(r ? r.d3 : undefined)),
        escapeCsvCell(formatRobvisRobinsIValue(r ? r.d4 : rob.d2)),
        escapeCsvCell(formatRobvisRobinsIValue(r ? r.d5 : rob.d3)),
        escapeCsvCell(formatRobvisRobinsIValue(r ? r.d6 : rob.d4)),
        escapeCsvCell(formatRobvisRobinsIValue(r ? r.d7 : rob.d5)),
        escapeCsvCell(formatRobvisRobinsIValue(r ? r.overall : rob.overall))
      ].join(',');
      rows.push(line);
    } else {
      const line = [
        escapeCsvCell(studyLabel),
        escapeCsvCell(formatRobvisRob2Value(rob.d1)),
        escapeCsvCell(formatRobvisRob2Value(rob.d2)),
        escapeCsvCell(formatRobvisRob2Value(rob.d3)),
        escapeCsvCell(formatRobvisRob2Value(rob.d4)),
        escapeCsvCell(formatRobvisRob2Value(rob.d5)),
        escapeCsvCell(formatRobvisRob2Value(rob.overall))
      ].join(',');
      rows.push(line);
    }
  }

  return '\uFEFF' + rows.join('\r\n');
}
