import type {
  CellObject,
  FileContent,
  Row,
  SheetOptions
} from 'write-excel-file/universal-single-thread';
import {
  resolveMatrixOverallRob,
  type MatrixExportLocale,
  type ReadingMatrixRow
} from './rayyanAndMatrixService';
import type {
  Rob2Judgment,
  RobSourceType,
  RobinsIJudgment,
  StudyExtractedMatrixData
} from './localAiService';

export interface MatrixXlsxColumnSpec {
  readonly header: string;
  readonly width: number;
}

export interface MatrixXlsxPayload {
  readonly sheetName: string;
  readonly columns: readonly MatrixXlsxColumnSpec[];
  readonly rows: readonly Row[];
  readonly hasExtractedColumns: boolean;
}

const DEFAULT_XLSX_FILENAME = 'matrice_synthese_meshcraft.xlsx';
const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function hasAnyNonEmptyExtractedField(ext: StudyExtractedMatrixData | undefined): boolean {
  if (!ext) return false;
  return Boolean(
    ext.sampleSize?.trim() ||
      ext.populationSetting?.trim() ||
      ext.interventionRegimen?.trim() ||
      ext.comparatorRegimen?.trim() ||
      ext.followUpDuration?.trim() ||
      ext.primaryOutcomeResult?.trim() ||
      ext.keyAdverseEvents?.trim() ||
      ext.fundingAndCoi?.trim()
  );
}

function formatRob2Label(
  level: 'low' | 'moderate' | 'high' | 'unassessed' | 'na',
  locale: MatrixExportLocale
): string {
  if (locale === 'en') {
    if (level === 'low') return 'Low';
    if (level === 'moderate') return 'Moderate';
    if (level === 'high') return 'High';
    if (level === 'na') return 'Outside checklist (N/A)';
    return 'Unassessed';
  }
  if (level === 'low') return 'Faible';
  if (level === 'moderate') return 'Modéré';
  if (level === 'high') return 'Élevé';
  if (level === 'na') return 'Hors grille (N/A)';
  return 'Non évalué';
}

function formatRobinsILabel(level: RobinsIJudgment, locale: MatrixExportLocale): string {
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

function isAbstractOnlyRow(row: ReadingMatrixRow): boolean {
  if (row.riskOfBiasOverall === 'unassessed' || row.riskOfBiasOverall === 'na') {
    return false;
  }
  return (
    row.robSourceType !== 'fulltext_pdf' &&
    row.robSourceType !== 'fulltext_pmc' &&
    row.robSourceType !== 'manual'
  );
}

function formatDetailedRobCell(row: ReadingMatrixRow, locale: MatrixExportLocale): string {
  if (row.riskOfBiasOverall === 'na') {
    return formatRob2Label('na', locale);
  }
  if (row.robinsI) {
    const r = row.robinsI;
    const f = (v: RobinsIJudgment) => formatRobinsILabel(v, locale);
    return `ROBINS-I — D1:${f(r.d1)} | D2:${f(r.d2)} | D3:${f(r.d3)} | D4:${f(r.d4)} | D5:${f(r.d5)} | D6:${f(r.d6)} | D7:${f(r.d7)}`;
  }
  if (!row.robD1 && !row.robD2 && !row.robD3 && !row.robD4 && !row.robD5) {
    return formatRob2Label('unassessed', locale);
  }
  const f2 = (v?: Rob2Judgment) =>
    v === 'low' || v === 'moderate' || v === 'high' || v === 'na'
      ? formatRob2Label(v, locale)
      : '—';
  const prefix = isAbstractOnlyRow(row)
    ? locale === 'en'
      ? 'Pre-screening'
      : 'Pré-repérage'
    : 'RoB 2';
  return `${prefix} — D1:${f2(row.robD1)} | D2:${f2(row.robD2)} | D3:${f2(row.robD3)} | D4:${f2(row.robD4)} | D5:${f2(row.robD5)}`;
}

function formatOverallRiskCell(
  row: ReadingMatrixRow,
  locale: MatrixExportLocale
): { readonly label: string; readonly backgroundColor?: string; readonly textColor?: string; readonly bold?: boolean } {
  const resolved = resolveMatrixOverallRob(row, locale);
  switch (resolved.tone) {
    case 'low':
      return { label: resolved.excelLabel, backgroundColor: '#ECFDF5', textColor: '#065F46', bold: true };
    case 'moderate':
      return { label: resolved.excelLabel, backgroundColor: '#FFFBEB', textColor: '#92400E', bold: true };
    case 'high_or_serious':
      return { label: resolved.excelLabel, backgroundColor: '#FFF1F2', textColor: '#9F1239', bold: true };
    case 'critical':
      return { label: resolved.excelLabel, backgroundColor: '#FFE4E6', textColor: '#881337', bold: true };
    case 'ni':
      return { label: resolved.excelLabel, backgroundColor: '#F1F5F9', textColor: '#475569' };
    case 'pending_abstract':
    case 'na':
    case 'unassessed':
    default:
      return { label: resolved.excelLabel, backgroundColor: '#F8FAFC', textColor: '#475569' };
  }
}

function formatSourceCell(
  row: ReadingMatrixRow,
  locale: MatrixExportLocale
): string {
  const sourceType: RobSourceType | undefined = row.robSourceType;
  const hasExtracted = hasAnyNonEmptyExtractedField(row.extractedData);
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
  if (row.riskOfBiasOverall === 'na') {
    if (hasExtracted) {
      return locale === 'en' ? 'Full-text PDF' : 'PDF texte intégral';
    }
    return formatRob2Label('na', locale);
  }
  if (row.riskOfBiasOverall === 'unassessed') {
    return formatRob2Label('unassessed', locale);
  }
  if (hasExtracted) {
    return locale === 'en' ? 'Abstract only (matrix extracted)' : 'Résumé seul (matrice extraite)';
  }
  return locale === 'en' ? 'Abstract only' : 'Résumé seul';
}

// eslint-disable-next-line no-control-regex
const XML_ILLEGAL_CONTROL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;
const EXCEL_FORMULA_PREFIX_RE = /^[\t\r ]*[=+\-@]/;

export function sanitizeXlsxCellText(raw: string): string {
  const cleaned = String(raw ?? '').replace(XML_ILLEGAL_CONTROL_CHARS_RE, '');
  if (!cleaned) return '';
  return EXCEL_FORMULA_PREFIX_RE.test(cleaned) ? `'${cleaned}` : cleaned;
}

function makeHeaderCell(label: string): CellObject {
  return {
    value: sanitizeXlsxCellText(label),
    type: String,
    fontWeight: 'bold',
    backgroundColor: '#F1F5F9',
    textColor: '#0F172A',
    bottomBorderStyle: 'thin',
    bottomBorderColor: '#CBD5E1',
    alignVertical: 'center',
    wrap: true,
    height: 28
  };
}

function makeTextCell(
  value: string,
  style?: { readonly backgroundColor?: string; readonly textColor?: string; readonly bold?: boolean }
): CellObject {
  return {
    value: sanitizeXlsxCellText(value),
    type: String,
    alignVertical: 'top',
    wrap: true,
    ...(style?.backgroundColor ? { backgroundColor: style.backgroundColor } : {}),
    ...(style?.textColor ? { textColor: style.textColor } : {}),
    ...(style?.bold ? { fontWeight: 'bold' as const } : {})
  };
}

/**
 * Construit le modèle tabulaire complet et formaté pour l'export Excel (.xlsx)
 * de la Matrice de Synthèse (FR/EN, colonnes cliniques extraites incluses si présentes).
 */
export function buildReadingMatrixXlsxPayload(
  rows: readonly ReadingMatrixRow[],
  locale: MatrixExportLocale = 'fr'
): MatrixXlsxPayload {
  const hasExtractedColumns = rows.some((r) => hasAnyNonEmptyExtractedField(r.extractedData));

  const baseColumns: MatrixXlsxColumnSpec[] =
    locale === 'en'
      ? [
          { header: 'Reference', width: 18 },
          { header: 'Sources', width: 14 },
          { header: 'Author (Year)', width: 22 },
          { header: 'Journal', width: 24 },
          { header: 'Title', width: 42 },
          { header: 'Study design', width: 20 },
          { header: 'Status', width: 14 },
          { header: 'Title/abstract summary', width: 48 },
          { header: 'Detailed RoB', width: 36 },
          { header: 'Overall risk of bias', width: 26 },
          { header: 'Appraisal source', width: 20 },
          { header: 'Methodological notes', width: 44 },
          { header: 'URL', width: 32 }
        ]
      : [
          { header: 'Référence', width: 18 },
          { header: 'Sources', width: 14 },
          { header: 'Auteur (Année)', width: 22 },
          { header: 'Revue', width: 24 },
          { header: 'Titre', width: 42 },
          { header: 'Plan d\'étude', width: 20 },
          { header: 'Statut', width: 14 },
          { header: 'Synthèse titre/résumé', width: 48 },
          { header: 'RoB détaillé', width: 36 },
          { header: 'Risque de biais global', width: 26 },
          { header: 'Source d\'évaluation', width: 20 },
          { header: 'Notes méthodologiques', width: 44 },
          { header: 'Lien', width: 32 }
        ];

  const extractedColumns: MatrixXlsxColumnSpec[] =
    locale === 'en'
      ? [
          { header: 'Sample size (N)', width: 20 },
          { header: 'Population / Setting', width: 38 },
          { header: 'Intervention', width: 38 },
          { header: 'Comparator', width: 34 },
          { header: 'Follow-up duration', width: 22 },
          { header: 'Primary outcome result', width: 48 },
          { header: 'Key adverse events', width: 38 },
          { header: 'Funding / COI', width: 36 }
        ]
      : [
          { header: 'Effectif (N)', width: 20 },
          { header: 'Population / Cadre', width: 38 },
          { header: 'Intervention', width: 38 },
          { header: 'Comparateur', width: 34 },
          { header: 'Durée de suivi', width: 22 },
          { header: 'Résultat principal', width: 48 },
          { header: 'Événements indésirables', width: 38 },
          { header: 'Financement / COI', width: 36 }
        ];

  const columns: MatrixXlsxColumnSpec[] = hasExtractedColumns
    ? [...baseColumns, ...extractedColumns]
    : baseColumns;

  const missingLabel = locale === 'en' ? 'Not reported' : 'Non rapporté';
  const headerRow: Row = columns.map((col) => makeHeaderCell(col.header));

  const dataRows: Row[] = rows.map((row) => {
    const statusLabel =
      locale === 'en'
        ? row.screeningStatus === 'included'
          ? 'Included'
          : 'To verify'
        : row.screeningStatus === 'included'
          ? 'Incluse'
          : 'À vérifier';

    const overall = formatOverallRiskCell(row, locale);
    const cells: CellObject[] = [
      makeTextCell(row.identifierLabel),
      makeTextCell(row.sourcesLabel),
      makeTextCell(row.firstAuthorYear),
      makeTextCell(row.journal),
      makeTextCell(row.title),
      makeTextCell(row.studyDesignLabel),
      makeTextCell(statusLabel),
      makeTextCell(row.abstractSummary),
      makeTextCell(formatDetailedRobCell(row, locale)),
      makeTextCell(overall.label, overall),
      makeTextCell(formatSourceCell(row, locale)),
      makeTextCell(row.limitationsAndNotes),
      makeTextCell(row.url || '')
    ];

    if (hasExtractedColumns) {
      const ext = row.extractedData;
      cells.push(
        makeTextCell(ext?.sampleSize?.trim() || missingLabel),
        makeTextCell(ext?.populationSetting?.trim() || missingLabel),
        makeTextCell(ext?.interventionRegimen?.trim() || missingLabel),
        makeTextCell(ext?.comparatorRegimen?.trim() || missingLabel),
        makeTextCell(ext?.followUpDuration?.trim() || missingLabel),
        makeTextCell(ext?.primaryOutcomeResult?.trim() || missingLabel),
        makeTextCell(ext?.keyAdverseEvents?.trim() || missingLabel),
        makeTextCell(ext?.fundingAndCoi?.trim() || missingLabel)
      );
    }

    return cells;
  });

  return {
    sheetName: locale === 'en' ? 'Synthesis matrix' : 'Matrice de synthèse',
    columns,
    rows: [headerRow, ...dataRows],
    hasExtractedColumns
  };
}

/**
 * Génère le fichier Excel (.xlsx) en chargeant `write-excel-file/universal-single-thread`
 * strictement à la demande (zéro alourdissement du bundle initial, zéro Web Worker pour la CSP).
 */
export async function generateReadingMatrixXlsxArrayBuffer(
  rows: readonly ReadingMatrixRow[],
  locale: MatrixExportLocale = 'fr'
): Promise<ArrayBuffer> {
  const payload = buildReadingMatrixXlsxPayload(rows, locale);
  const { default: writeXlsxFile } = await import('write-excel-file/universal-single-thread');

  const sheetOptions: SheetOptions<FileContent> = {
    sheet: payload.sheetName,
    columns: payload.columns.map((c) => ({ width: c.width })),
    stickyRowsCount: 1,
    ...(payload.columns.length > 0 && payload.rows.length > 0
      ? {
          autoFilter: {
            from: { row: 1, column: 1 },
            to: { row: payload.rows.length, column: payload.columns.length }
          }
        }
      : {})
  };

  return writeXlsxFile([...payload.rows], sheetOptions, {
    fontFamily: 'Calibri',
    fontSize: 10
  }).toArrayBuffer();
}

/**
 * Génère et télécharge le fichier `matrice_synthese_meshcraft.xlsx` côté navigateur.
 */
export async function downloadReadingMatrixXlsx(
  rows: readonly ReadingMatrixRow[],
  locale: MatrixExportLocale = 'fr',
  fileName: string = DEFAULT_XLSX_FILENAME
): Promise<void> {
  const buffer = await generateReadingMatrixXlsxArrayBuffer(rows, locale);
  const blob = new Blob([buffer], { type: XLSX_MIME_TYPE });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}
