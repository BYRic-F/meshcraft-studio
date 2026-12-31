/**
 * Exports Word natifs (.docx) pour MeSHcraft Studio (PROSPERO, Chapitre Méthodes PRISMA 2020, Matrice).
 *
 * - Charge `docx` strictement à la demande via `await import('docx')` (chunk lazy séparé,
 *   0 octet ajouté au bundle initial `index-*.js`, 0 Web Worker, compatible CSP strict `'self'`).
 * - Utilise `Packer.toArrayBuffer(doc)` -> `Uint8Array` (universel navigateur sans polyfill `Buffer`
 *   et testable sous Node/Vitest sans DOM).
 * - Consomme exclusivement les structures canoniques partagées (`buildProsperoDocumentSections`,
 *   `PrismaReportDocument`, `ReadingMatrixRow[]`) sans duplication des textes FR/EN.
 */

import type {
  Paragraph as DocxParagraph,
  Table as DocxTable,
  TableCell as DocxTableCell
} from 'docx';
import {
  buildProsperoDocumentSections,
  type DeterministicProsperoData,
  type ProsperoDraftRecord
} from './prosperoService';
import type { PrismaReportDocument, PrismaReportLocale } from './prismaReport';
import {
  formatRobDomainsCompact,
  resolveMarkdownRobColumnHeader,
  resolveMatrixOverallRob,
  type MatrixExportLocale,
  type OverallRobVisualTone,
  type ReadingMatrixRow
} from './rayyanAndMatrixService';

export const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const FONT_BODY = 'Calibri';
const FONT_MONO = 'Consolas';
const COLOR_INDIGO = '312E81';
const COLOR_TEXT = '1E293B';
const COLOR_MUTED = '475569';
const COLOR_BORDER = 'CBD5E1';
const COLOR_HEADER_BG = 'EEF2FF';
const COLOR_CODE_BG = 'F8FAFC';
const COLOR_ALT_ROW_BG = 'F8FAFC';

// Dimensions A4 en twips (1 mm ≈ 56.6929 twips)
const A4_SHORT_TWIPS = 11_906;
const A4_LONG_TWIPS = 16_838;
const MARGIN_PORTRAIT = 1_134; // ~20 mm
const MARGIN_LANDSCAPE = 850; // ~15 mm

type DocxModule = typeof import('docx');

function resolveRiskTextColor(tone: OverallRobVisualTone): string {
  switch (tone) {
    case 'low':
      return '065F46';
    case 'moderate':
      return '92400E';
    case 'high_or_serious':
      return '9F1239';
    case 'critical':
      return '881337';
    case 'ni':
    case 'pending_abstract':
    case 'na':
    case 'unassessed':
    default:
      return COLOR_MUTED;
  }
}

function buildTableBorders(docx: DocxModule) {
  const thin = {
    style: docx.BorderStyle.SINGLE,
    size: 4,
    color: COLOR_BORDER
  };
  return {
    top: thin,
    bottom: thin,
    left: thin,
    right: thin,
    insideHorizontal: thin,
    insideVertical: thin
  };
}

function buildHeaderCell(
  docx: DocxModule,
  label: string,
  widthPercent: number
): DocxTableCell {
  return new docx.TableCell({
    width: { size: widthPercent, type: docx.WidthType.PERCENTAGE },
    shading: { type: docx.ShadingType.CLEAR, color: 'auto', fill: COLOR_HEADER_BG },
    verticalAlign: docx.VerticalAlign.CENTER,
    margins: { top: 100, bottom: 100, left: 110, right: 110 },
    children: [
      new docx.Paragraph({
        spacing: { before: 0, after: 0 },
        children: [
          new docx.TextRun({
            text: label,
            bold: true,
            font: FONT_BODY,
            size: 18,
            color: COLOR_INDIGO
          })
        ]
      })
    ]
  });
}

function buildBodyCell(
  docx: DocxModule,
  paragraphs: DocxParagraph[],
  widthPercent: number,
  isZebra: boolean
): DocxTableCell {
  return new docx.TableCell({
    width: { size: widthPercent, type: docx.WidthType.PERCENTAGE },
    ...(isZebra
      ? {
          shading: {
            type: docx.ShadingType.CLEAR,
            color: 'auto',
            fill: COLOR_ALT_ROW_BG
          }
        }
      : {}),
    verticalAlign: docx.VerticalAlign.TOP,
    margins: { top: 80, bottom: 80, left: 110, right: 110 },
    children: paragraphs.length > 0 ? paragraphs : [new docx.Paragraph({ text: '' })]
  });
}

function buildCodeBlockParagraphs(
  docx: DocxModule,
  label: string,
  code: string
): DocxParagraph[] {
  const codeLines = code.split(/\r?\n/);
  const runs: InstanceType<DocxModule['TextRun']>[] = [];
  codeLines.forEach((line, idx) => {
    runs.push(
      new docx.TextRun({
        text: line,
        font: FONT_MONO,
        size: 17,
        color: COLOR_TEXT,
        ...(idx > 0 ? { break: 1 } : {})
      })
    );
  });

  const border = {
    style: docx.BorderStyle.SINGLE,
    size: 4,
    color: COLOR_BORDER,
    space: 6
  };

  return [
    new docx.Paragraph({
      spacing: { before: 140, after: 60 },
      children: [
        new docx.TextRun({
          text: label,
          bold: true,
          font: FONT_BODY,
          size: 20,
          color: COLOR_TEXT
        })
      ]
    }),
    new docx.Paragraph({
      spacing: { before: 40, after: 140, line: 276 },
      shading: { type: docx.ShadingType.CLEAR, color: 'auto', fill: COLOR_CODE_BG },
      border: { top: border, bottom: border, left: border, right: border },
      indent: { left: 120, right: 120 },
      children: runs
    })
  ];
}

function buildTextLinesParagraphs(
  docx: DocxModule,
  text: string
): DocxParagraph[] {
  const lines = text.split(/\r?\n/);
  const out: DocxParagraph[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const leadingSpaces = rawLine.length - rawLine.trimStart().length;
    const isSubBullet = /^[-*•]\s+/.test(trimmed);
    const indentLeft = leadingSpaces >= 4 ? 540 : leadingSpaces >= 2 || isSubBullet ? 280 : 0;

    // Mise en gras discrète des préfixes de type « • Population (P) : valeur »
    const colonBulletMatch = trimmed.match(/^([•-]\s+[^:]{2,52}\s*:)\s*(.+)$/);
    if (colonBulletMatch) {
      out.push(
        new docx.Paragraph({
          spacing: { before: 30, after: 50, line: 264 },
          indent: { left: indentLeft },
          children: [
            new docx.TextRun({
              text: `${colonBulletMatch[1]} `,
              bold: true,
              font: FONT_BODY,
              size: 20,
              color: COLOR_TEXT
            }),
            new docx.TextRun({
              text: colonBulletMatch[2],
              font: FONT_BODY,
              size: 20,
              color: COLOR_TEXT
            })
          ]
        })
      );
      continue;
    }

    const isNumberedHeading = /^\d+\.\s+/.test(trimmed) && leadingSpaces === 0;
    out.push(
      new docx.Paragraph({
        spacing: { before: isNumberedHeading ? 80 : 30, after: 50, line: 264 },
        indent: { left: indentLeft },
        children: [
          new docx.TextRun({
            text: trimmed,
            bold: isNumberedHeading,
            font: FONT_BODY,
            size: 20,
            color: COLOR_TEXT
          })
        ]
      })
    );
  }

  return out;
}

function buildSectionHeading(docx: DocxModule, text: string): DocxParagraph {
  return new docx.Paragraph({
    heading: docx.HeadingLevel.HEADING_2,
    spacing: { before: 240, after: 100 },
    border: {
      bottom: {
        style: docx.BorderStyle.SINGLE,
        size: 6,
        color: 'E2E8F0',
        space: 4
      }
    },
    children: [
      new docx.TextRun({
        text,
        bold: true,
        font: FONT_BODY,
        size: 24,
        color: COLOR_INDIGO
      })
    ]
  });
}

function buildDocTitleHeader(
  docx: DocxModule,
  title: string,
  subtitles: readonly string[]
): DocxParagraph[] {
  const out: DocxParagraph[] = [
    new docx.Paragraph({
      heading: docx.HeadingLevel.HEADING_1,
      spacing: { before: 0, after: 80 },
      children: [
        new docx.TextRun({
          text: title,
          bold: true,
          font: FONT_BODY,
          size: 28,
          color: COLOR_INDIGO
        })
      ]
    })
  ];
  for (const sub of subtitles) {
    if (!sub.trim()) continue;
    out.push(
      new docx.Paragraph({
        spacing: { before: 0, after: 40 },
        children: [
          new docx.TextRun({
            text: sub,
            font: FONT_BODY,
            size: 19,
            color: COLOR_MUTED
          })
        ]
      })
    );
  }
  out.push(
    new docx.Paragraph({
      spacing: { before: 40, after: 140 },
      border: {
        bottom: {
          style: docx.BorderStyle.SINGLE,
          size: 8,
          color: COLOR_INDIGO,
          space: 4
        }
      },
      children: []
    })
  );
  return out;
}

function triggerDocxDownload(bytes: Uint8Array, fileName: string): void {
  const blob = new Blob([bytes.slice().buffer], { type: DOCX_MIME_TYPE });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}

// ============================================================================
// 1. EXPORT WORD : GUIDE PROSPERO 2025/2026 (PORTRAIT, SECTIONS 1 À 12)
// ============================================================================

export async function generateProsperoGuideDocxBytes(
  deterministic: DeterministicProsperoData,
  aiDraft?: ProsperoDraftRecord | null
): Promise<Uint8Array> {
  const docx = await import('docx');
  const structure = buildProsperoDocumentSections(deterministic, aiDraft);

  const children: DocxParagraph[] = [
    ...buildDocTitleHeader(docx, structure.title, [structure.subtitle])
  ];

  for (const section of structure.sections) {
    children.push(buildSectionHeading(docx, section.heading));
    for (const item of section.items) {
      children.push(
        new docx.Paragraph({
          spacing: { before: 30, after: 60, line: 264 },
          indent: { left: 220 },
          children: item.label
            ? [
                new docx.TextRun({
                  text: `• ${item.label}: `,
                  bold: true,
                  font: FONT_BODY,
                  size: 20,
                  color: COLOR_TEXT
                }),
                new docx.TextRun({
                  text: item.value,
                  font: FONT_BODY,
                  size: 20,
                  color: COLOR_TEXT
                })
              ]
            : [
                new docx.TextRun({
                  text: `• ${item.value}`,
                  font: FONT_BODY,
                  size: 20,
                  color: COLOR_TEXT
                })
              ]
        })
      );
    }
  }

  const document = new docx.Document({
    creator: 'MeSHcraft Studio',
    title: structure.title,
    sections: [
      {
        properties: {
          page: {
            size: {
              width: A4_SHORT_TWIPS,
              height: A4_LONG_TWIPS,
              orientation: docx.PageOrientation.PORTRAIT
            },
            margin: {
              top: MARGIN_PORTRAIT,
              bottom: MARGIN_PORTRAIT,
              left: MARGIN_PORTRAIT,
              right: MARGIN_PORTRAIT
            }
          }
        },
        children
      }
    ]
  });

  const arrayBuffer = await docx.Packer.toArrayBuffer(document);
  return new Uint8Array(arrayBuffer);
}

export async function downloadProsperoGuideDocx(
  deterministic: DeterministicProsperoData,
  aiDraft?: ProsperoDraftRecord | null,
  fileName?: string
): Promise<void> {
  const bytes = await generateProsperoGuideDocxBytes(deterministic, aiDraft);
  const resolvedName =
    fileName || `PROSPERO_Guide_${new Date().toISOString().slice(0, 10)}.docx`;
  triggerDocxDownload(bytes, resolvedName);
}

// ============================================================================
// 2. EXPORT WORD : CHAPITRE MÉTHODES PRISMA 2020 (PORTRAIT + ANNEXE PAYSAGE)
// ============================================================================

function buildMethodsAppendixTable(
  docx: DocxModule,
  includedRows: readonly ReadingMatrixRow[],
  locale: PrismaReportLocale
): DocxTable {
  const isEn = locale === 'en';
  const robColHeader = resolveMarkdownRobColumnHeader(includedRows, locale);
  const colDefs: ReadonlyArray<{ readonly label: string; readonly width: number }> = [
    { label: isEn ? 'Reference / Sources' : 'Référence / Sources', width: 12 },
    { label: isEn ? 'Author (Year) & Journal' : 'Auteur (Année) & Revue', width: 15 },
    { label: isEn ? 'Study design' : "Plan d'étude", width: 11 },
    { label: isEn ? 'Summary' : 'Synthèse', width: 22 },
    { label: robColHeader, width: 17 },
    { label: isEn ? 'Risk of bias' : 'Risque de biais', width: 10 },
    { label: isEn ? 'Notes / Limitations' : 'Notes / Limites', width: 13 }
  ];

  const headerRow = new docx.TableRow({
    tableHeader: true,
    cantSplit: true,
    children: colDefs.map((c) => buildHeaderCell(docx, c.label, c.width))
  });

  const dataRows = includedRows.map((row, idx) => {
    const isZebra = idx % 2 === 1;
    const resolvedRob = resolveMatrixOverallRob(row, locale);
    const robDomains = formatRobDomainsCompact(row, locale);
    const riskColor = resolveRiskTextColor(resolvedRob.tone);

    return new docx.TableRow({
      cantSplit: true,
      children: [
        buildBodyCell(
          docx,
          [
            new docx.Paragraph({
              spacing: { before: 0, after: 30 },
              children: [
                new docx.TextRun({
                  text: row.identifierLabel,
                  font: FONT_MONO,
                  size: 16,
                  color: COLOR_INDIGO
                })
              ]
            }),
            new docx.Paragraph({
              spacing: { before: 0, after: 0 },
              children: [
                new docx.TextRun({
                  text: row.sourcesLabel || 'PubMed',
                  font: FONT_BODY,
                  size: 16,
                  color: COLOR_MUTED
                })
              ]
            })
          ],
          colDefs[0].width,
          isZebra
        ),
        buildBodyCell(
          docx,
          [
            new docx.Paragraph({
              spacing: { before: 0, after: 30 },
              children: [
                new docx.TextRun({
                  text: row.firstAuthorYear,
                  bold: true,
                  font: FONT_BODY,
                  size: 18,
                  color: COLOR_TEXT
                })
              ]
            }),
            new docx.Paragraph({
              spacing: { before: 0, after: 0 },
              children: [
                new docx.TextRun({
                  text: row.journal,
                  italics: true,
                  font: FONT_BODY,
                  size: 17,
                  color: COLOR_MUTED
                })
              ]
            })
          ],
          colDefs[1].width,
          isZebra
        ),
        buildBodyCell(
          docx,
          [
            new docx.Paragraph({
              spacing: { before: 0, after: 0 },
              children: [
                new docx.TextRun({
                  text: row.studyDesignLabel,
                  font: FONT_BODY,
                  size: 17,
                  color: COLOR_TEXT
                })
              ]
            })
          ],
          colDefs[2].width,
          isZebra
        ),
        buildBodyCell(
          docx,
          [
            new docx.Paragraph({
              spacing: { before: 0, after: 0, line: 240 },
              children: [
                new docx.TextRun({
                  text: row.abstractSummary,
                  font: FONT_BODY,
                  size: 17,
                  color: COLOR_TEXT
                })
              ]
            })
          ],
          colDefs[3].width,
          isZebra
        ),
        buildBodyCell(
          docx,
          [
            new docx.Paragraph({
              spacing: { before: 0, after: 0, line: 240 },
              children: [
                new docx.TextRun({
                  text: robDomains,
                  font: FONT_BODY,
                  size: 16,
                  color: COLOR_TEXT
                })
              ]
            })
          ],
          colDefs[4].width,
          isZebra
        ),
        buildBodyCell(
          docx,
          [
            new docx.Paragraph({
              spacing: { before: 0, after: 0 },
              children: [
                new docx.TextRun({
                  text: resolvedRob.markdownLabel,
                  bold: true,
                  font: FONT_BODY,
                  size: 17,
                  color: riskColor
                })
              ]
            })
          ],
          colDefs[5].width,
          isZebra
        ),
        buildBodyCell(
          docx,
          [
            new docx.Paragraph({
              spacing: { before: 0, after: 0, line: 240 },
              children: [
                new docx.TextRun({
                  text: row.limitationsAndNotes,
                  font: FONT_BODY,
                  size: 16,
                  color: COLOR_MUTED
                })
              ]
            })
          ],
          colDefs[6].width,
          isZebra
        )
      ]
    });
  });

  return new docx.Table({
    width: { size: 100, type: docx.WidthType.PERCENTAGE },
    borders: buildTableBorders(docx),
    rows: [headerRow, ...dataRows]
  });
}

export async function generateMethodsReportDocxBytes(
  reportDoc: PrismaReportDocument,
  matrixRows: readonly ReadingMatrixRow[],
  localeOverride?: PrismaReportLocale
): Promise<Uint8Array> {
  const docx = await import('docx');
  const locale: PrismaReportLocale = localeOverride ?? reportDoc.locale;
  const isEn = locale === 'en';

  // Verrouillage strict : l'annexe du Chapitre Méthodes PRISMA 2020 ne contient JAMAIS d'études « maybe »
  const includedOnlyRows = matrixRows.filter((row) => row.screeningStatus === 'included');

  const portraitChildren: DocxParagraph[] = [
    ...buildDocTitleHeader(docx, reportDoc.headerTitle, [
      reportDoc.methodology.subtitle,
      reportDoc.methodology.dateLine,
      ...(reportDoc.prosperoLine ? [reportDoc.prosperoLine] : [])
    ]),
    ...buildCodeBlockParagraphs(docx, reportDoc.primaryQueryLabel, reportDoc.pubmedQuery),
    buildSectionHeading(docx, reportDoc.flowHeading.replace(/:$/, '')),
    ...buildTextLinesParagraphs(docx, reportDoc.flowLines.join('\n'))
  ];

  for (const section of reportDoc.methodology.sections) {
    portraitChildren.push(buildSectionHeading(docx, section.heading));
    for (const block of section.blocks) {
      if (block.kind === 'code') {
        portraitChildren.push(...buildCodeBlockParagraphs(docx, block.label, block.code));
      } else {
        portraitChildren.push(...buildTextLinesParagraphs(docx, block.text));
      }
    }
  }

  const appendixHeading = isEn
    ? `APPENDIX — INCLUDED STUDIES SYNTHESIS MATRIX (n = ${includedOnlyRows.length})`
    : `ANNEXE — MATRICE DE SYNTHÈSE DES ÉTUDES INCLUSES (n = ${includedOnlyRows.length})`;

  const landscapeChildren: Array<DocxParagraph | DocxTable> = [
    buildSectionHeading(docx, appendixHeading)
  ];

  if (includedOnlyRows.length === 0) {
    landscapeChildren.push(
      new docx.Paragraph({
        spacing: { before: 80, after: 80 },
        children: [
          new docx.TextRun({
            text: isEn
              ? 'No included study retained in the current synthesis scope.'
              : 'Aucune étude incluse retenue dans le périmètre actuel.',
            italics: true,
            font: FONT_BODY,
            size: 20,
            color: COLOR_MUTED
          })
        ]
      })
    );
  } else {
    landscapeChildren.push(buildMethodsAppendixTable(docx, includedOnlyRows, locale));
  }

  const document = new docx.Document({
    creator: 'MeSHcraft Studio',
    title: reportDoc.headerTitle,
    sections: [
      {
        properties: {
          page: {
            size: {
              width: A4_SHORT_TWIPS,
              height: A4_LONG_TWIPS,
              orientation: docx.PageOrientation.PORTRAIT
            },
            margin: {
              top: MARGIN_PORTRAIT,
              bottom: MARGIN_PORTRAIT,
              left: MARGIN_PORTRAIT,
              right: MARGIN_PORTRAIT
            }
          }
        },
        children: portraitChildren
      },
      {
        properties: {
          type: docx.SectionType.NEXT_PAGE,
          page: {
            size: {
              width: A4_SHORT_TWIPS,
              height: A4_LONG_TWIPS,
              orientation: docx.PageOrientation.LANDSCAPE
            },
            margin: {
              top: MARGIN_LANDSCAPE,
              bottom: MARGIN_LANDSCAPE,
              left: MARGIN_LANDSCAPE,
              right: MARGIN_LANDSCAPE
            }
          }
        },
        children: landscapeChildren
      }
    ]
  });

  const arrayBuffer = await docx.Packer.toArrayBuffer(document);
  return new Uint8Array(arrayBuffer);
}

export async function downloadMethodsReportDocx(
  reportDoc: PrismaReportDocument,
  matrixRows: readonly ReadingMatrixRow[],
  localeOverride?: PrismaReportLocale,
  fileName = 'chapitre_methodes_prisma2020.docx'
): Promise<void> {
  const bytes = await generateMethodsReportDocxBytes(reportDoc, matrixRows, localeOverride);
  triggerDocxDownload(bytes, fileName);
}

// ============================================================================
// 3. EXPORT WORD : MATRICE DE SYNTHÈSE (PAYSAGE, 5 COLONNES ALIGNÉES UI)
// ============================================================================

export interface ReadingMatrixDocxOptions {
  readonly includeMaybe?: boolean;
}

export async function generateReadingMatrixDocxBytes(
  rows: readonly ReadingMatrixRow[],
  locale: MatrixExportLocale = 'fr',
  options?: ReadingMatrixDocxOptions
): Promise<Uint8Array> {
  const docx = await import('docx');
  const isEn = locale === 'en';
  const dateIso = new Date().toISOString().slice(0, 10);

  const title = isEn
    ? `Included Studies Synthesis Matrix (n = ${rows.length})`
    : `Matrice de synthèse des études (n = ${rows.length})`;
  const scopeLabel = options?.includeMaybe
    ? isEn
      ? 'Active scope: Included + To verify (Maybe)'
      : 'Périmètre actif : Incluses + À vérifier (Maybe)'
    : isEn
      ? 'Active scope: Included studies only'
      : 'Périmètre actif : Études incluses uniquement';

  const colDefs: ReadonlyArray<{ readonly label: string; readonly width: number }> = [
    { label: isEn ? 'Study & Reference' : 'Étude & Référence', width: 18 },
    { label: isEn ? 'Study design & Status' : "Plan d'étude & Statut", width: 12 },
    { label: isEn ? 'Summary' : 'Synthèse', width: 22 },
    {
      label: isEn
        ? 'Extracted clinical data (Full text)'
        : 'Données cliniques extraites (Texte intégral)',
      width: 28
    },
    { label: isEn ? 'Risk of bias & Notes' : 'Risque de biais & Notes', width: 20 }
  ];

  const extractedFieldDefs: ReadonlyArray<{
    readonly key:
      | 'sampleSize'
      | 'populationSetting'
      | 'interventionRegimen'
      | 'comparatorRegimen'
      | 'followUpDuration'
      | 'primaryOutcomeResult'
      | 'keyAdverseEvents'
      | 'fundingAndCoi';
    readonly label: string;
  }> = isEn
    ? [
        { key: 'sampleSize', label: 'Sample size' },
        { key: 'populationSetting', label: 'Population / setting' },
        { key: 'interventionRegimen', label: 'Intervention' },
        { key: 'comparatorRegimen', label: 'Comparator' },
        { key: 'followUpDuration', label: 'Follow-up' },
        { key: 'primaryOutcomeResult', label: 'Primary outcome' },
        { key: 'keyAdverseEvents', label: 'Adverse events' },
        { key: 'fundingAndCoi', label: 'Funding / COI' }
      ]
    : [
        { key: 'sampleSize', label: 'Effectif' },
        { key: 'populationSetting', label: 'Population / cadre' },
        { key: 'interventionRegimen', label: 'Intervention' },
        { key: 'comparatorRegimen', label: 'Comparateur' },
        { key: 'followUpDuration', label: 'Suivi' },
        { key: 'primaryOutcomeResult', label: 'Critère principal' },
        { key: 'keyAdverseEvents', label: 'Événements indésirables' },
        { key: 'fundingAndCoi', label: 'Financement / COI' }
      ];

  const children: Array<DocxParagraph | DocxTable> = [
    ...buildDocTitleHeader(docx, title, [
      `${scopeLabel} · ${isEn ? 'Generated' : 'Généré le'} ${dateIso}`
    ])
  ];

  if (rows.length === 0) {
    children.push(
      new docx.Paragraph({
        spacing: { before: 80, after: 80 },
        children: [
          new docx.TextRun({
            text: isEn
              ? 'No study retained in the synthesis matrix.'
              : 'Aucune étude retenue dans la matrice de synthèse.',
            italics: true,
            font: FONT_BODY,
            size: 20,
            color: COLOR_MUTED
          })
        ]
      })
    );
  } else {
    const headerRow = new docx.TableRow({
      tableHeader: true,
      cantSplit: true,
      children: colDefs.map((c) => buildHeaderCell(docx, c.label, c.width))
    });

    const dataRows = rows.map((row, idx) => {
      const isZebra = idx % 2 === 1;
      const statusLabel = isEn
        ? row.screeningStatus === 'included'
          ? 'Included'
          : 'To verify'
        : row.screeningStatus === 'included'
          ? 'Incluse'
          : 'À vérifier';
      const resolvedRob = resolveMatrixOverallRob(row, locale);
      const robDomains = formatRobDomainsCompact(row, locale);
      const riskColor = resolveRiskTextColor(resolvedRob.tone);

      const ext = row.extractedData;
      const extractedParagraphs: DocxParagraph[] = [];
      if (ext) {
        for (const fieldDef of extractedFieldDefs) {
          const val = ext[fieldDef.key]?.trim();
          if (!val) continue;
          const pg = ext.pages?.[fieldDef.key];
          const secLabel = ext.sectionLabels?.[fieldDef.key];
          const locSuffix =
            typeof pg === 'number' && pg > 0
              ? ` (p. ${pg})`
              : secLabel
                ? ` (${secLabel})`
                : '';
          extractedParagraphs.push(
            new docx.Paragraph({
              spacing: { before: 0, after: 30, line: 230 },
              children: [
                new docx.TextRun({
                  text: `${fieldDef.label}: `,
                  bold: true,
                  font: FONT_BODY,
                  size: 16,
                  color: COLOR_TEXT
                }),
                new docx.TextRun({
                  text: `${val}${locSuffix}`,
                  font: FONT_BODY,
                  size: 16,
                  color: COLOR_TEXT
                })
              ]
            })
          );
        }
      }
      if (extractedParagraphs.length === 0) {
        extractedParagraphs.push(
          new docx.Paragraph({
            spacing: { before: 0, after: 0 },
            children: [
              new docx.TextRun({
                text: isEn
                  ? 'Full-text extraction not yet performed.'
                  : 'Extraction texte intégral non encore réalisée.',
                italics: true,
                font: FONT_BODY,
                size: 16,
                color: COLOR_MUTED
              })
            ]
          })
        );
      }

      return new docx.TableRow({
        cantSplit: true,
        children: [
          // Col 1: Étude & Référence
          buildBodyCell(
            docx,
            [
              new docx.Paragraph({
                spacing: { before: 0, after: 25 },
                children: [
                  new docx.TextRun({
                    text: row.firstAuthorYear,
                    bold: true,
                    font: FONT_BODY,
                    size: 18,
                    color: COLOR_TEXT
                  })
                ]
              }),
              new docx.Paragraph({
                spacing: { before: 0, after: 25, line: 230 },
                children: [
                  new docx.TextRun({
                    text: row.title,
                    font: FONT_BODY,
                    size: 16,
                    color: COLOR_TEXT
                  })
                ]
              }),
              new docx.Paragraph({
                spacing: { before: 0, after: 20 },
                children: [
                  new docx.TextRun({
                    text: row.journal,
                    italics: true,
                    font: FONT_BODY,
                    size: 16,
                    color: COLOR_MUTED
                  })
                ]
              }),
              new docx.Paragraph({
                spacing: { before: 0, after: 0 },
                children: [
                  new docx.TextRun({
                    text: `${row.identifierLabel} · ${row.sourcesLabel || 'PubMed'}`,
                    font: FONT_MONO,
                    size: 15,
                    color: COLOR_INDIGO
                  })
                ]
              })
            ],
            colDefs[0].width,
            isZebra
          ),
          // Col 2: Plan d'étude & Statut
          buildBodyCell(
            docx,
            [
              new docx.Paragraph({
                spacing: { before: 0, after: 30 },
                children: [
                  new docx.TextRun({
                    text: row.studyDesignLabel,
                    bold: true,
                    font: FONT_BODY,
                    size: 17,
                    color: COLOR_TEXT
                  })
                ]
              }),
              new docx.Paragraph({
                spacing: { before: 0, after: 0 },
                children: [
                  new docx.TextRun({
                    text: statusLabel,
                    font: FONT_BODY,
                    size: 16,
                    color: row.screeningStatus === 'included' ? '065F46' : '92400E'
                  })
                ]
              })
            ],
            colDefs[1].width,
            isZebra
          ),
          // Col 3: Synthèse
          buildBodyCell(
            docx,
            [
              new docx.Paragraph({
                spacing: { before: 0, after: 0, line: 235 },
                children: [
                  new docx.TextRun({
                    text: row.abstractSummary,
                    font: FONT_BODY,
                    size: 17,
                    color: COLOR_TEXT
                  })
                ]
              })
            ],
            colDefs[2].width,
            isZebra
          ),
          // Col 4: Données cliniques extraites (Texte intégral)
          buildBodyCell(docx, extractedParagraphs, colDefs[3].width, isZebra),
          // Col 5: Risque de biais & Notes
          buildBodyCell(
            docx,
            [
              new docx.Paragraph({
                spacing: { before: 0, after: 30 },
                children: [
                  new docx.TextRun({
                    text: resolvedRob.excelLabel,
                    bold: true,
                    font: FONT_BODY,
                    size: 17,
                    color: riskColor
                  })
                ]
              }),
              new docx.Paragraph({
                spacing: { before: 0, after: 35, line: 230 },
                children: [
                  new docx.TextRun({
                    text: robDomains,
                    font: FONT_BODY,
                    size: 16,
                    color: COLOR_TEXT
                  })
                ]
              }),
              new docx.Paragraph({
                spacing: { before: 0, after: 0, line: 230 },
                children: [
                  new docx.TextRun({
                    text: row.limitationsAndNotes,
                    font: FONT_BODY,
                    size: 15,
                    color: COLOR_MUTED
                  })
                ]
              })
            ],
            colDefs[4].width,
            isZebra
          )
        ]
      });
    });

    children.push(
      new docx.Table({
        width: { size: 100, type: docx.WidthType.PERCENTAGE },
        borders: buildTableBorders(docx),
        rows: [headerRow, ...dataRows]
      })
    );
  }

  const document = new docx.Document({
    creator: 'MeSHcraft Studio',
    title,
    sections: [
      {
        properties: {
          page: {
            size: {
              width: A4_SHORT_TWIPS,
              height: A4_LONG_TWIPS,
              orientation: docx.PageOrientation.LANDSCAPE
            },
            margin: {
              top: MARGIN_LANDSCAPE,
              bottom: MARGIN_LANDSCAPE,
              left: MARGIN_LANDSCAPE,
              right: MARGIN_LANDSCAPE
            }
          }
        },
        children
      }
    ]
  });

  const arrayBuffer = await docx.Packer.toArrayBuffer(document);
  return new Uint8Array(arrayBuffer);
}

export async function downloadReadingMatrixDocx(
  rows: readonly ReadingMatrixRow[],
  locale: MatrixExportLocale = 'fr',
  options?: ReadingMatrixDocxOptions,
  fileName = 'matrice_synthese_meshcraft.docx'
): Promise<void> {
  const bytes = await generateReadingMatrixDocxBytes(rows, locale, options);
  triggerDocxDownload(bytes, fileName);
}
