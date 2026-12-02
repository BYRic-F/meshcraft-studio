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
 * (Helvetica / Courier) tout en préservant les accents français Latin-1 (`é, è, ê, à, ç, ù, î, ô`, etc.).
 */
export function sanitizePdfWinAnsi(text: string): string {
  if (!text) return '';
  let out = String(text)
    .replace(/\u0153/g, 'oe')
    .replace(/\u0152/g, 'OE')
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

  // Remplacer tout caractère résiduel hors plage Latin-1 imprimable (sauf \n, \r, \t)
  let safe = '';
  for (let i = 0; i < out.length; i += 1) {
    const code = out.charCodeAt(i);
    if (
      code === 9 ||
      code === 10 ||
      code === 13 ||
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

  const writeMonospaceBox = (label: string, queryText: string) => {
    ensureSpace(18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(sanitizePdfWinAnsi(label), marginX, y);
    y += 4;

    doc.setFont('courier', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);

    const boxPadding = 3;
    const lineHeight = 3.8;
    const clean = sanitizePdfWinAnsi(queryText.trim());
    const wrapped = doc.splitTextToSize(clean, contentWidth - boxPadding * 2) as string[];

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
    writeMonospaceBox('Embase.com (Elsevier)', embaseQuery);
  }
  if (cochraneQuery) {
    writeMonospaceBox('Cochrane CENTRAL (Cochrane Library)', cochraneQuery);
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
