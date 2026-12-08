/**
 * Export PDF client-side de la stratégie de recherche complète pour PROSPERO
 * (Section 6 -> Link to search strategy -> Upload your search strategy to PROSPERO in PDF format).
 *
 * Règles strictes :
 * - Import DYNAMIQUE exclusif de `jspdf` (`await import('jspdf')`) afin de maintenir le bundle principal léger.
 * - Primitives natives jsPDF uniquement (`text`, `splitTextToSize`, `rect`, `line`, `setFont`, `addPage`, `save`).
 * - Interdiction formelle d'appeler `.html()` (zéro dépendance fantôme `html2canvas` / `canvg`).
 */

import type { DeterministicProsperoData, ProsperoDraftRecord } from './prosperoService';
import type { PicoInputs, PipelineSettings } from './multiAgentWorkflow';

/**
 * Normalise les glyphes Unicode hors WinAnsi (Latin-1) pour les polices standard PDF
 * (Helvetica / Courier) tout en préservant les accents français Latin-1 (`é, è, ê, à, ç, ù, î, ô`, etc.),
 * en translittérant les symboles grecs biomédicaux courants (`α, β, γ, δ, μ/µ, ...`)
 * et en normalisant tous les retours à la ligne (`\r\n` / `\r` -> `\n`).
 */
export function sanitizePdfWinAnsi(text: string): string {
  if (!text) return '';
  const out = String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/\u00AD/g, '')
    .replace(/\u0153/g, 'oe')
    .replace(/\u0152/g, 'OE')
    .replace(/\u03B1/g, 'alpha')
    .replace(/\u0391/g, 'Alpha')
    .replace(/\u03B2/g, 'beta')
    .replace(/\u0392/g, 'Beta')
    .replace(/\u03B3/g, 'gamma')
    .replace(/\u0393/g, 'Gamma')
    .replace(/\u03B4/g, 'delta')
    .replace(/\u0394/g, 'Delta')
    .replace(/\u03B5/g, 'epsilon')
    .replace(/\u0395/g, 'Epsilon')
    .replace(/\u03BA/g, 'kappa')
    .replace(/\u039A/g, 'Kappa')
    .replace(/\u03BB/g, 'lambda')
    .replace(/\u039B/g, 'Lambda')
    .replace(/[\u03BC\u00B5]/g, 'u')
    .replace(/\u039C/g, 'U')
    .replace(/\u03C3/g, 'sigma')
    .replace(/\u03A3/g, 'Sigma')
    .replace(/\u03C9/g, 'omega')
    .replace(/\u03A9/g, 'Omega')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB]/g, '"')
    .replace(/[\u2013\u2014\u2015\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u2260/g, '!=')
    .replace(/[\u2022\u00B7]/g, '-')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2194/g, '<->')
    .replace(/[\u00A0\u202F\u2009\u2002\u2003]/g, ' ');

  // Remplacer tout caractère résiduel hors plage Latin-1 imprimable (sauf \n et \t)
  let safe = '';
  for (let i = 0; i < out.length; i += 1) {
    const code = out.charCodeAt(i);
    if (
      code === 9 ||
      code === 10 ||
      (code >= 32 && code <= 126) ||
      (code >= 160 && code <= 255)
    ) {
      safe += out[i];
    } else {
      safe += ' ';
    }
  }
  return safe;
}

const COCHRANE_CENTRAL_BASE_PDF_NOTE =
  'Note: exported CENTRAL syntax does not embed publication date bounds natively; apply date limits directly in Cochrane Library filters.';

const COCHRANE_CENTRAL_HUMAN_FILTER_RE =
  /NOT\s*\(\s*\[mh\s+"Animals"\]\s+NOT\s+\[mh\s+"Humans"\]\s*\)/i;

/**
 * Construit la note méthodologique Cochrane CENTRAL du PDF PROSPERO.
 * N'ajoute la phrase sur le filtre humain non destructif que lorsque
 * `NOT ([mh "Animals"] NOT [mh "Humans"])` est réellement présent dans `cochraneQuery`.
 */
export function buildCochraneCentralPdfNote(cochraneQuery: string): string {
  return COCHRANE_CENTRAL_HUMAN_FILTER_RE.test(cochraneQuery || '')
    ? `${COCHRANE_CENTRAL_BASE_PDF_NOTE} Human filtering uses non-destructive NOT ([mh "Animals"] NOT [mh "Humans"]).`
    : COCHRANE_CENTRAL_BASE_PDF_NOTE;
}

/**
 * Découpe une équation booléenne (PubMed, Embase, Cochrane CENTRAL) en lignes respectant
 * `maxCharsPerLine` sans JAMAIS casser un token syntaxique atomique (`[mh "..."]`, `"..."[Mesh]`,
 * `"..."[tiab]`, `'...'\/exp`, `...:ti,ab,kw`, ni les parenthèses adjacentes).
 */
export function wrapBooleanQueryForPdf(query: string, maxCharsPerLine = 94): string[] {
  const safeMax = Math.max(24, Math.floor(maxCharsPerLine));
  const clean = sanitizePdfWinAnsi(query).trim();
  if (!clean) return [];

  // Tokeniseur atomique : capture en une seule unité non sécable les clauses [mh "..."],
  // les chaînes entre guillemets doubles/simples + leurs balises de champ, les bornes de dates
  // Embase [DD-MM-YYYY to DD-MM-YYYY]/pd, ou tout autre token non-blanc.
  const atomicTokenRe =
    /\(*(?:\[mh\s+\^?"[^"]+"(?:\/[A-Za-z0-9_-]+)?\]|\[[^\]]+\]\/[a-z]+|"[^"]+"(?:\[[A-Za-z0-9:_-]+\]|:[A-Za-z,]+)?|'[^']+'(?:\/[a-z]+|:[A-Za-z,]+)?|\S+)\)*|\S+/g;

  const outputLines: string[] = [];

  for (const rawLine of clean.split('\n')) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine) {
      outputLines.push('');
      continue;
    }

    const tokens = trimmedLine.match(atomicTokenRe) ?? [trimmedLine];
    let current = '';

    for (const token of tokens) {
      if (!current) {
        if (token.length <= safeMax) {
          current = token;
        } else {
          // Cas rare : un unique token dépasse la largeur de boîte -> couper uniquement sur un espace interne
          // afin de ne jamais couper au milieu d'un suffixe `[Mesh]`, `[tiab]`, `:ti,ab,kw` ou `[mh "..."]`.
          const words = token.split(/\s+/);
          let sub = '';
          for (const word of words) {
            if (!sub) {
              sub = word;
            } else if (sub.length + 1 + word.length <= safeMax) {
              sub = `${sub} ${word}`;
            } else {
              outputLines.push(sub);
              sub = word;
            }
          }
          current = sub;
        }
        continue;
      }

      if (current.length + 1 + token.length <= safeMax) {
        current = `${current} ${token}`;
      } else {
        outputLines.push(current);
        if (token.length <= safeMax) {
          current = token;
        } else {
          const words = token.split(/\s+/);
          let sub = '';
          for (const word of words) {
            if (!sub) {
              sub = word;
            } else if (sub.length + 1 + word.length <= safeMax) {
              sub = `${sub} ${word}`;
            } else {
              outputLines.push(sub);
              sub = word;
            }
          }
          current = sub;
        }
      }
    }

    if (current) {
      outputLines.push(current);
    }
  }

  return outputLines;
}

export interface ProsperoSearchStrategyPdfParams {
  readonly deterministic: DeterministicProsperoData;
  readonly aiDraft?: ProsperoDraftRecord | null;
  readonly picoInputs: PicoInputs;
  readonly settings?: PipelineSettings;
  readonly dateIso?: string;
}

export async function downloadProsperoSearchStrategyPdf(
  params: ProsperoSearchStrategyPdfParams
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4'
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 16;
  const contentWidth = pageWidth - marginX * 2;
  const topY = 18;
  const bottomLimit = pageHeight - 18;
  let y = topY;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > bottomLimit) {
      doc.addPage();
      y = topY;
    }
  };

  const writeWrappedText = (
    rawText: string,
    opts: {
      readonly font?: 'helvetica' | 'courier';
      readonly style?: 'normal' | 'bold';
      readonly size?: number;
      readonly color?: readonly [number, number, number];
      readonly lineHeight?: number;
      readonly indent?: number;
    } = {}
  ) => {
    const font = opts.font ?? 'helvetica';
    const style = opts.style ?? 'normal';
    const size = opts.size ?? 9.5;
    const lineHeight = opts.lineHeight ?? 4.6;
    const indent = opts.indent ?? 0;
    const color = opts.color ?? [30, 41, 59];

    doc.setFont(font, style);
    doc.setFontSize(size);
    doc.setTextColor(color[0], color[1], color[2]);

    const clean = sanitizePdfWinAnsi(rawText);
    const lines = doc.splitTextToSize(clean, contentWidth - indent) as string[];
    for (const line of lines) {
      ensureSpace(lineHeight + 1);
      doc.text(line, marginX + indent, y);
      y += lineHeight;
    }
  };

  const writeSectionHeading = (title: string) => {
    ensureSpace(12);
    y += 3;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(30, 58, 138);
    doc.text(sanitizePdfWinAnsi(title), marginX, y);
    y += 2;
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.35);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 5;
  };

  const writeMonospaceBox = (label: string, queryText: string, note?: string) => {
    ensureSpace(18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(sanitizePdfWinAnsi(label), marginX, y);
    y += 4;

    if (note) {
      writeWrappedText(note, {
        font: 'helvetica',
        style: 'normal',
        size: 8,
        color: [71, 85, 105],
        lineHeight: 3.8
      });
      y += 1;
    }

    doc.setFont('courier', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);

    const boxPadding = 3;
    const lineHeight = 3.8;
    const innerWidth = contentWidth - boxPadding * 2;
    const charWidthMm = Math.max(1.5, doc.getTextWidth('M'));
    const maxCharsPerLine = Math.max(40, Math.floor(innerWidth / charWidthMm) - 1);
    const wrapped = wrapBooleanQueryForPdf(queryText, maxCharsPerLine);

    let lineIdx = 0;
    while (lineIdx < wrapped.length) {
      const availableMm = bottomLimit - y - boxPadding * 2;
      const maxLinesHere = Math.max(1, Math.floor(availableMm / lineHeight));
      if (availableMm < lineHeight * 2) {
        doc.addPage();
        y = topY;
        continue;
      }

      const chunk = wrapped.slice(lineIdx, lineIdx + maxLinesHere);
      const boxHeight = chunk.length * lineHeight + boxPadding * 2;

      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.25);
      doc.rect(marginX, y, contentWidth, boxHeight, 'FD');

      let textY = y + boxPadding + 2.8;
      doc.setFont('courier', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      for (const l of chunk) {
        doc.text(l, marginX + boxPadding, textY);
        textY += lineHeight;
      }

      y += boxHeight + 4;
      lineIdx += chunk.length;
    }
  };

  const today = (params.dateIso || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const { deterministic, aiDraft, picoInputs, settings } = params;

  const displayTitle =
    aiDraft?.fields.reviewTitle?.trim() ||
    [picoInputs.p?.trim(), picoInputs.i?.trim()].filter(Boolean).join(' - ') ||
    'Systematic Review Search Strategy';

  // 1. En-tête
  doc.setFillColor(238, 242, 255);
  doc.setDrawColor(199, 210, 254);
  doc.rect(marginX, y - 4, contentWidth, 20, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(30, 27, 75);
  doc.text('Full Search Strategy - PROSPERO Registration Attachment', marginX + 4, y + 3);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    sanitizePdfWinAnsi(`Generated on ${today} | MeSHcraft Studio (PRISMA-S / Cochrane Handbook)`),
    marginX + 4,
    y + 10
  );
  y += 22;

  writeWrappedText(`Review title / topic: ${displayTitle}`, {
    style: 'bold',
    size: 10,
    color: [15, 23, 42],
    lineHeight: 5
  });
  y += 2;

  // 2. Paramètres & filtres
  writeSectionHeading('1. Search Parameters & Active Filters');
  const activeFilters = settings?.filters ?? [];
  const filterLabels: string[] = [];
  if (activeFilters.includes('humans_cochrane')) {
    filterLabels.push('Human studies (Cochrane non-destructive animal exclusion)');
  }
  if (activeFilters.includes('humans')) {
    filterLabels.push('Human studies strict filter ("Humans"[mh])');
  }
  if (activeFilters.includes('rct')) {
    filterLabels.push('Randomised Controlled Trials (RCT) filter');
  }
  if (activeFilters.includes('systematic')) {
    filterLabels.push('Systematic Reviews / Meta-analyses filter');
  }
  if (activeFilters.includes('last5')) {
    filterLabels.push('Publication date filter (last 5 years)');
  }

  writeWrappedText(
    `- Databases covered: ${deterministic.section6.mainSources.join(', ') || 'None specified'}`
  );
  writeWrappedText(
    `- Methodological filters: ${filterLabels.length > 0 ? filterLabels.join(' ; ') : 'None'}`
  );
  writeWrappedText(`- Date restrictions: ${deterministic.section6.dateRestrictions}`);
  writeWrappedText(`- Language restrictions: ${deterministic.section6.languageRestrictions}`);

  // 3. Descripteurs MeSH validés (hors NOT)
  writeSectionHeading('2. Validated MeSH Descriptors (NCBI / NLM, excluding NOT axis)');
  if (deterministic.section12.meshHeadings.length > 0) {
    writeWrappedText(deterministic.section12.meshHeadings.join(' ; '), {
      size: 9,
      lineHeight: 4.5
    });
  } else {
    writeWrappedText('No validated MeSH descriptors recorded (free-text strategy).', {
      size: 9,
      color: [100, 116, 139]
    });
  }

  // 4. Équations complètes effectives
  writeSectionHeading('3. Full Electronic Search Strategies');
  const { pubmedQuery, embaseQuery, cochraneQuery } = deterministic.effectiveQueries;

  if (pubmedQuery) {
    writeMonospaceBox('PubMed / MEDLINE (NLM)', pubmedQuery);
  }
  if (embaseQuery) {
    writeMonospaceBox(
      'Embase.com (Elsevier)',
      embaseQuery,
      'Note: /exp descriptors mapped from MeSH must be verified in the official Emtree thesaurus on Embase.com prior to execution.'
    );
  }
  if (cochraneQuery) {
    writeMonospaceBox(
      'Cochrane CENTRAL (Cochrane Library)',
      cochraneQuery,
      buildCochraneCentralPdfNote(cochraneQuery)
    );
  }

  // 5. Pied de page avec pagination (Page X / Y)
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 13, pageWidth - marginX, pageHeight - 13);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      'MeSHcraft Studio - PROSPERO Section 6 Search Strategy Attachment',
      marginX,
      pageHeight - 8
    );
    const pageLabel = `Page ${p} / ${totalPages}`;
    doc.text(pageLabel, pageWidth - marginX, pageHeight - 8, { align: 'right' });
  }

  doc.save(`PROSPERO_Search_Strategy_${today}.pdf`);
}
