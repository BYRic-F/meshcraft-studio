/**
 * Générateurs SVG géométriques purs & export PNG haute définition pour l'Étape 4 :
 * - Diagramme de flux PRISMA 2020 (`buildPrisma2020FlowSvg`)
 * - Graphique RoB Traffic-light style robvis (`buildRobTrafficLightSvg`)
 * - Graphique RoB Summary bar plot (`buildRobSummaryBarSvg`)
 * - Utilitaires navigateur `downloadSvgFile` et `downloadSvgAsPng` (compatible CSP stricte `'self'`,
 *   zéro `<foreignObject>`, zéro police externe, zéro dépendance npm).
 */

import type {
  RobSourceType,
  RobToolKind,
  RobinsIDomainRatings,
  RobinsIJudgment
} from './robDecisionEngine';
import type { Rob2Judgment } from './ai/rob2';

export type VisualExportLang = 'fr' | 'en';

export interface PrismaFlowSvgMetrics {
  readonly pubmedIdentified: number;
  readonly embaseIdentified: number;
  readonly cochraneReviewsIdentified?: number;
  readonly cochraneCentralIdentified?: number;
  readonly cochraneIdentified: number;
  readonly otherRisIdentified?: number;
  readonly registersIdentified?: number;
  readonly identifiedTotal: number;
  readonly duplicatesRemoved: number;
  readonly totalCohort: number;
  readonly screenedCount: number;
  readonly pendingCount?: number;
  readonly excludedCount: number;
  readonly exclusionBreakdown: ReadonlyArray<{ readonly reason: string; readonly count: number }>;
  readonly fullTextAssessed: number;
  readonly maybeCount: number;
  readonly includedFinal: number;
  readonly isPubmedPartial?: boolean;
  readonly loadedPubmedCount?: number;
}

export interface RobVisualItem {
  readonly label: string;
  readonly d1?: Rob2Judgment | RobinsIJudgment;
  readonly d2?: Rob2Judgment | RobinsIJudgment;
  readonly d3?: Rob2Judgment | RobinsIJudgment;
  readonly d4?: Rob2Judgment | RobinsIJudgment;
  readonly d5?: Rob2Judgment | RobinsIJudgment;
  readonly d6?: RobinsIJudgment;
  readonly d7?: RobinsIJudgment;
  readonly overall?: Rob2Judgment | RobinsIJudgment;
  readonly robinsI?: RobinsIDomainRatings;
  readonly sourceType?: RobSourceType;
}

const FONT_STACK = "system-ui, -apple-system, 'Segoe UI', Arial, sans-serif";

export function escapeXml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapTextLines(text: string, maxCharsPerLine: number, maxLines = 4): string[] {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      current = word.length > maxCharsPerLine ? `${word.slice(0, maxCharsPerLine - 1)}…` : word;
      continue;
    }
    if (current.length + 1 + word.length <= maxCharsPerLine) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      if (lines.length >= maxLines) {
        const lastIdx = lines.length - 1;
        lines[lastIdx] =
          lines[lastIdx].length >= maxCharsPerLine
            ? `${lines[lastIdx].slice(0, maxCharsPerLine - 1)}…`
            : `${lines[lastIdx]}…`;
        return lines;
      }
      current = word.length > maxCharsPerLine ? `${word.slice(0, maxCharsPerLine - 1)}…` : word;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, maxLines);
}

function formatNum(value: number, lang: VisualExportLang): string {
  const safe = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  return safe.toLocaleString(lang === 'en' ? 'en-US' : 'fr-FR');
}

function truncateLabel(text: string, maxLen: number): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

// ============================================================================
// 1. DIAGRAMME DE FLUX PRISMA 2020 (SVG GÉOMÉTRIQUE PUR)
// ============================================================================

export function buildPrisma2020FlowSvg(
  metrics: PrismaFlowSvgMetrics,
  lang: VisualExportLang = 'fr'
): string {
  const isEn = lang === 'en';
  const width = 920;

  const dbLines: string[] = [];
  dbLines.push(
    `PubMed/MEDLINE: n = ${formatNum(metrics.pubmedIdentified, lang)}${
      metrics.isPubmedPartial && typeof metrics.loadedPubmedCount === 'number'
        ? isEn
          ? ` (${formatNum(metrics.loadedPubmedCount, lang)} loaded)`
          : ` (${formatNum(metrics.loadedPubmedCount, lang)} chargées)`
        : ''
    }`
  );
  if (metrics.embaseIdentified > 0) {
    dbLines.push(`Embase: n = ${formatNum(metrics.embaseIdentified, lang)}`);
  }
  if ((metrics.cochraneReviewsIdentified ?? 0) > 0) {
    dbLines.push(`Cochrane Reviews: n = ${formatNum(metrics.cochraneReviewsIdentified ?? 0, lang)}`);
  }
  if ((metrics.cochraneCentralIdentified ?? 0) > 0) {
    dbLines.push(`Cochrane CENTRAL: n = ${formatNum(metrics.cochraneCentralIdentified ?? 0, lang)}`);
  }
  if (
    (metrics.cochraneReviewsIdentified ?? 0) === 0 &&
    (metrics.cochraneCentralIdentified ?? 0) === 0 &&
    metrics.cochraneIdentified > 0
  ) {
    dbLines.push(`Cochrane: n = ${formatNum(metrics.cochraneIdentified, lang)}`);
  }
  if ((metrics.otherRisIdentified ?? 0) > 0) {
    dbLines.push(`${isEn ? 'Other RIS' : 'Autres RIS'}: n = ${formatNum(metrics.otherRisIdentified ?? 0, lang)}`);
  }
  if ((metrics.registersIdentified ?? 0) > 0) {
    dbLines.push(
      isEn
        ? `Incl. trial registries: n = ${formatNum(metrics.registersIdentified ?? 0, lang)}`
        : `Dont registres d'essais : n = ${formatNum(metrics.registersIdentified ?? 0, lang)}`
    );
  }

  const topReasons = metrics.exclusionBreakdown.slice(0, 5);
  const remainingReasons = metrics.exclusionBreakdown.slice(5);
  const remainingCount = remainingReasons.reduce((sum, r) => sum + r.count, 0);

  const exclusionDetailLines: string[] = [];
  for (const item of topReasons) {
    const wrapped = wrapTextLines(`• ${item.reason} (n = ${formatNum(item.count, lang)})`, 46, 2);
    exclusionDetailLines.push(...wrapped);
  }
  if (remainingReasons.length > 0) {
    exclusionDetailLines.push(
      isEn
        ? `+ ${remainingReasons.length} other reason(s) (n = ${formatNum(remainingCount, lang)})`
        : `+ ${remainingReasons.length} autre(s) motif(s) (n = ${formatNum(remainingCount, lang)})`
    );
  }

  const unloadedPubmedCount =
    metrics.isPubmedPartial && typeof metrics.loadedPubmedCount === 'number'
      ? Math.max(0, metrics.pubmedIdentified - metrics.loadedPubmedCount)
      : 0;
  const removedBoxLines: string[] = [
    isEn
      ? `Duplicates removed: n = ${formatNum(metrics.duplicatesRemoved, lang)}`
      : `Doublons retirés : n = ${formatNum(metrics.duplicatesRemoved, lang)}`,
    ...(unloadedPubmedCount > 0
      ? [
          isEn
            ? `Unloaded PubMed records (5,000 cap): n = ${formatNum(unloadedPubmedCount, lang)}`
            : `Notices PubMed non chargées (plafond 5 000) : n = ${formatNum(unloadedPubmedCount, lang)}`
        ]
      : []),
    isEn
      ? `Unique records for screening: n = ${formatNum(metrics.totalCohort, lang)}`
      : `Notices uniques pour dépouillement : n = ${formatNum(metrics.totalCohort, lang)}`
  ];

  const idBoxH = Math.max(106, 56 + Math.max(dbLines.length, removedBoxLines.length) * 18);
  const screenBoxH = Math.max(114, 58 + exclusionDetailLines.length * 16);
  const eligBoxH = 96;
  const incBoxH = 88;

  const yHeader = 22;
  const yId = 68;
  const yScreen = yId + idBoxH + 38;
  const yElig = yScreen + screenBoxH + 38;
  const yInc = yElig + eligBoxH + 38;
  const height = yInc + incBoxH + 36;

  const stripX = 24;
  const stripW = 36;
  const leftX = 76;
  const leftW = 396;
  const rightX = 516;
  const rightW = 380;
  const leftCenterX = leftX + leftW / 2;

  const renderLines = (
    lines: readonly string[],
    x: number,
    startY: number,
    lineHeight: number,
    fill = '#334155',
    fontSize = 12
  ): string =>
    lines
      .map(
        (line, idx) =>
          `<text x="${x}" y="${startY + idx * lineHeight}" font-family="${FONT_STACK}" font-size="${fontSize}" fill="${fill}">${escapeXml(line)}</text>`
      )
      .join('\n');

  const arrowDown = (x: number, y1: number, y2: number): string =>
    `<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2 - 6}" stroke="#64748b" stroke-width="1.8" />
     <polygon points="${x - 5},${y2 - 7} ${x + 5},${y2 - 7} ${x},${y2}" fill="#64748b" />`;

  const arrowRight = (x1: number, x2: number, y: number): string =>
    `<line x1="${x1}" y1="${y}" x2="${x2 - 6}" y2="${y}" stroke="#64748b" stroke-width="1.8" />
     <polygon points="${x2 - 7},${y - 5} ${x2 - 7},${y + 5} ${x2},${y}" fill="#64748b" />`;

  const verticalBand = (y: number, h: number, label: string, bg: string, fg: string): string => {
    const cx = stripX + stripW / 2;
    const cy = y + h / 2;
    return `<rect x="${stripX}" y="${y}" width="${stripW}" height="${h}" rx="8" fill="${bg}" />
    <text x="${cx}" y="${cy}" transform="rotate(-90 ${cx} ${cy})" text-anchor="middle" dominant-baseline="central" font-family="${FONT_STACK}" font-size="11" font-weight="700" letter-spacing="0.8" fill="${fg}">${escapeXml(label)}</text>`;
  };

  const titleText = isEn
    ? 'PRISMA 2020 Flow Diagram — Study Selection'
    : 'Diagramme de flux PRISMA 2020 — Sélection des études';

  const pendingNote =
    (metrics.pendingCount ?? 0) > 0
      ? isEn
        ? `(${formatNum(metrics.pendingCount ?? 0, lang)} pending)`
        : `(${formatNum(metrics.pendingCount ?? 0, lang)} en attente)`
      : '';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(titleText)}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`,
    // En-tête
    `<rect x="${leftX}" y="${yHeader}" width="${rightX + rightW - leftX}" height="32" rx="8" fill="#eef2ff" stroke="#c7d2fe" stroke-width="1.2" />`,
    `<text x="${leftX + (rightX + rightW - leftX) / 2}" y="${yHeader + 20}" text-anchor="middle" font-family="${FONT_STACK}" font-size="13" font-weight="700" fill="#312e81">${escapeXml(titleText)}</text>`,

    // Bandeaux verticaux PRISMA
    verticalBand(yId, idBoxH, isEn ? 'IDENTIFICATION' : 'IDENTIFICATION', '#e0e7ff', '#3730a3'),
    verticalBand(yScreen, yElig + eligBoxH - yScreen, isEn ? 'SCREENING' : 'SÉLECTION', '#f1f5f9', '#334155'),
    verticalBand(yInc, incBoxH, isEn ? 'INCLUDED' : 'INCLUSES', '#d1fae5', '#065f46'),

    // Phase 1 — Identification (gauche)
    `<rect x="${leftX}" y="${yId}" width="${leftW}" height="${idBoxH}" rx="10" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.4" />`,
    `<text x="${leftX + 16}" y="${yId + 24}" font-family="${FONT_STACK}" font-size="12.5" font-weight="700" fill="#0f172a">${escapeXml(
      isEn ? `Records identified from databases (n = ${formatNum(metrics.identifiedTotal, lang)})` : `Références identifiées dans les bases (n = ${formatNum(metrics.identifiedTotal, lang)})`
    )}</text>`,
    renderLines(dbLines, leftX + 16, yId + 46, 18, '#334155', 11.5),

    // Phase 1 — Dédoublonnage (droite)
    arrowRight(leftX + leftW, rightX, yId + idBoxH / 2),
    `<rect x="${rightX}" y="${yId}" width="${rightW}" height="${idBoxH}" rx="10" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.4" />`,
    `<text x="${rightX + 16}" y="${yId + 24}" font-family="${FONT_STACK}" font-size="12.5" font-weight="700" fill="#0f172a">${escapeXml(
      isEn ? 'Records removed before screening' : 'Notices retirées avant dépouillement'
    )}</text>`,
    renderLines(removedBoxLines, rightX + 16, yId + 48, 18, '#334155', 11.5),

    // Flèche Identification -> Screening
    arrowDown(leftCenterX, yId + idBoxH, yScreen),

    // Phase 2 — Screening (gauche)
    `<rect x="${leftX}" y="${yScreen}" width="${leftW}" height="${screenBoxH}" rx="10" fill="#ffffff" stroke="#94a3b8" stroke-width="1.4" />`,
    `<text x="${leftX + 16}" y="${yScreen + 26}" font-family="${FONT_STACK}" font-size="12.5" font-weight="700" fill="#0f172a">${escapeXml(
      isEn ? 'Records screened (title & abstract)' : 'Notices examinées (titre & résumé)'
    )}</text>`,
    `<text x="${leftX + 16}" y="${yScreen + 52}" font-family="${FONT_STACK}" font-size="15" font-weight="700" fill="#0f172a">n = ${escapeXml(formatNum(metrics.screenedCount, lang))}</text>`,
    pendingNote
      ? `<text x="${leftX + 16}" y="${yScreen + 74}" font-family="${FONT_STACK}" font-size="11.5" fill="#64748b">${escapeXml(pendingNote)}</text>`
      : '',

    // Phase 2 — Exclusions (droite)
    arrowRight(leftX + leftW, rightX, yScreen + screenBoxH / 2),
    `<rect x="${rightX}" y="${yScreen}" width="${rightW}" height="${screenBoxH}" rx="10" fill="#fff1f2" stroke="#fda4af" stroke-width="1.4" />`,
    `<text x="${rightX + 16}" y="${yScreen + 24}" font-family="${FONT_STACK}" font-size="12.5" font-weight="700" fill="#881337">${escapeXml(
      isEn
        ? `Records excluded (n = ${formatNum(metrics.excludedCount, lang)})`
        : `Notices exclues (n = ${formatNum(metrics.excludedCount, lang)})`
    )}</text>`,
    renderLines(exclusionDetailLines, rightX + 16, yScreen + 46, 16, '#9f1239', 11),

    // Flèche Screening -> Éligibilité
    arrowDown(leftCenterX, yScreen + screenBoxH, yElig),

    // Phase 3 — Éligibilité (gauche)
    `<rect x="${leftX}" y="${yElig}" width="${leftW}" height="${eligBoxH}" rx="10" fill="#fffbeb" stroke="#fcd34d" stroke-width="1.4" />`,
    `<text x="${leftX + 16}" y="${yElig + 26}" font-family="${FONT_STACK}" font-size="12.5" font-weight="700" fill="#78350f">${escapeXml(
      isEn ? 'Reports sought for full-text eligibility' : 'Rapports retenus pour éligibilité (texte intégral)'
    )}</text>`,
    `<text x="${leftX + 16}" y="${yElig + 52}" font-family="${FONT_STACK}" font-size="15" font-weight="700" fill="#92400e">n = ${escapeXml(formatNum(metrics.fullTextAssessed, lang))}</text>`,
    `<text x="${leftX + 16}" y="${yElig + 74}" font-family="${FONT_STACK}" font-size="11.5" fill="#92400e">${escapeXml(
      isEn
        ? `Included (${formatNum(metrics.includedFinal, lang)}) + Maybe (${formatNum(metrics.maybeCount, lang)})`
        : `Incluses (${formatNum(metrics.includedFinal, lang)}) + À vérifier (${formatNum(metrics.maybeCount, lang)})`
    )}</text>`,

    // Phase 3 — En attente texte intégral (droite)
    arrowRight(leftX + leftW, rightX, yElig + eligBoxH / 2),
    `<rect x="${rightX}" y="${yElig}" width="${rightW}" height="${eligBoxH}" rx="10" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.4" />`,
    `<text x="${rightX + 16}" y="${yElig + 26}" font-family="${FONT_STACK}" font-size="12.5" font-weight="700" fill="#334155">${escapeXml(
      isEn ? 'Pending full-text verification (Maybe)' : 'En attente de vérification texte intégral'
    )}</text>`,
    `<text x="${rightX + 16}" y="${yElig + 54}" font-family="${FONT_STACK}" font-size="15" font-weight="700" fill="#475569">n = ${escapeXml(formatNum(metrics.maybeCount, lang))}</text>`,

    // Flèche Éligibilité -> Incluses
    arrowDown(leftCenterX, yElig + eligBoxH, yInc),

    // Phase 4 — Études incluses
    `<rect x="${leftX}" y="${yInc}" width="${leftW}" height="${incBoxH}" rx="10" fill="#ecfdf5" stroke="#10b981" stroke-width="2" />`,
    `<text x="${leftX + 16}" y="${yInc + 28}" font-family="${FONT_STACK}" font-size="13" font-weight="700" fill="#064e3b">${escapeXml(
      isEn ? 'Studies retained after title/abstract screening' : 'Études retenues après tri titre/résumé'
    )}</text>`,
    `<text x="${leftX + 16}" y="${yInc + 58}" font-family="${FONT_STACK}" font-size="18" font-weight="700" fill="#047857">n = ${escapeXml(formatNum(metrics.includedFinal, lang))}</text>`,
    `</svg>`
  ]
    .filter(Boolean)
    .join('\n');
}

// ============================================================================
// 2. GRAPHIQUES RoB (TRAFFIC-LIGHT & SUMMARY BAR PLOT, SVG PUR)
// ============================================================================

type CanonicalVisualLevel = 'low' | 'moderate' | 'high' | 'serious' | 'critical' | 'ni';

interface VisualStyle {
  readonly fill: string;
  readonly stroke: string;
  readonly symbol: string;
  readonly textFill: string;
}

const VISUAL_STYLES: Readonly<Record<CanonicalVisualLevel, VisualStyle>> = {
  low: { fill: '#16a34a', stroke: '#15803d', symbol: '+', textFill: '#ffffff' },
  moderate: { fill: '#f59e0b', stroke: '#d97706', symbol: '-', textFill: '#1e293b' },
  high: { fill: '#dc2626', stroke: '#b91c1c', symbol: '×', textFill: '#ffffff' },
  serious: { fill: '#dc2626', stroke: '#b91c1c', symbol: '×', textFill: '#ffffff' },
  critical: { fill: '#7f1d1d', stroke: '#450a0a', symbol: '!', textFill: '#ffffff' },
  ni: { fill: '#64748b', stroke: '#475569', symbol: '?', textFill: '#ffffff' }
};

function normalizeVisualLevel(
  raw: string | undefined,
  tool: RobToolKind
): CanonicalVisualLevel {
  const val = String(raw || '').trim().toLowerCase();
  if (tool === 'robins_i') {
    if (val === 'low') return 'low';
    if (val === 'moderate') return 'moderate';
    if (val === 'serious' || val === 'high') return 'serious';
    if (val === 'critical') return 'critical';
    return 'ni';
  }
  if (val === 'low') return 'low';
  if (val === 'moderate') return 'moderate';
  if (val === 'high' || val === 'serious' || val === 'critical') return 'high';
  return 'ni';
}

function resolveItemDomainLevel(
  item: RobVisualItem,
  domainKey: 'd1' | 'd2' | 'd3' | 'd4' | 'd5' | 'd6' | 'd7' | 'overall',
  tool: RobToolKind
): CanonicalVisualLevel {
  if (tool === 'robins_i' && item.robinsI) {
    return normalizeVisualLevel(item.robinsI[domainKey], 'robins_i');
  }
  const direct = item[domainKey as keyof RobVisualItem];
  return normalizeVisualLevel(typeof direct === 'string' ? direct : undefined, tool);
}

function getRobDomainColumns(tool: RobToolKind, lang: VisualExportLang): ReadonlyArray<{
  readonly key: 'd1' | 'd2' | 'd3' | 'd4' | 'd5' | 'd6' | 'd7' | 'overall';
  readonly short: string;
  readonly full: string;
}> {
  const isEn = lang === 'en';
  if (tool === 'robins_i') {
    return [
      { key: 'd1', short: 'D1', full: isEn ? 'D1: Confounding' : 'D1 : Confusion' },
      { key: 'd2', short: 'D2', full: isEn ? 'D2: Selection' : 'D2 : Sélection' },
      { key: 'd3', short: 'D3', full: isEn ? 'D3: Classification' : 'D3 : Classification' },
      { key: 'd4', short: 'D4', full: isEn ? 'D4: Deviations' : 'D4 : Déviations' },
      { key: 'd5', short: 'D5', full: isEn ? 'D5: Missing data' : 'D5 : Données manquantes' },
      { key: 'd6', short: 'D6', full: isEn ? 'D6: Outcome measurement' : 'D6 : Mesure du critère' },
      { key: 'd7', short: 'D7', full: isEn ? 'D7: Reported result' : 'D7 : Résultat rapporté' },
      { key: 'overall', short: isEn ? 'Overall' : 'Global', full: isEn ? 'Overall risk of bias' : 'Risque de biais global' }
    ];
  }
  return [
    { key: 'd1', short: 'D1', full: isEn ? 'D1: Randomization process' : 'D1 : Randomisation' },
    { key: 'd2', short: 'D2', full: isEn ? 'D2: Deviations (ITT)' : 'D2 : Déviations (ITT)' },
    { key: 'd3', short: 'D3', full: isEn ? 'D3: Missing outcome data' : 'D3 : Données manquantes' },
    { key: 'd4', short: 'D4', full: isEn ? 'D4: Measurement of outcome' : 'D4 : Mesure du critère' },
    { key: 'd5', short: 'D5', full: isEn ? 'D5: Selection of reported result' : 'D5 : Résultat rapporté' },
    { key: 'overall', short: isEn ? 'Overall' : 'Global', full: isEn ? 'Overall risk of bias' : 'Risque de biais global' }
  ];
}

function getRobLegendEntries(tool: RobToolKind, lang: VisualExportLang): ReadonlyArray<{
  readonly level: CanonicalVisualLevel;
  readonly label: string;
}> {
  const isEn = lang === 'en';
  if (tool === 'robins_i') {
    return [
      { level: 'low', label: isEn ? 'Low' : 'Faible' },
      { level: 'moderate', label: isEn ? 'Moderate' : 'Modéré' },
      { level: 'serious', label: isEn ? 'Serious' : 'Sérieux' },
      { level: 'critical', label: isEn ? 'Critical' : 'Critique' },
      { level: 'ni', label: isEn ? 'No information' : 'Non renseigné' }
    ];
  }
  return [
    { level: 'low', label: isEn ? 'Low risk' : 'Faible risque' },
    { level: 'moderate', label: isEn ? 'Some concerns' : 'Préoccupations modérées' },
    { level: 'high', label: isEn ? 'High risk' : 'Risque élevé' },
    { level: 'ni', label: isEn ? 'No information' : 'Non renseigné' }
  ];
}

export function buildRobTrafficLightSvg(
  items: readonly RobVisualItem[],
  tool: RobToolKind = 'rob2',
  lang: VisualExportLang = 'fr'
): string {
  const isEn = lang === 'en';
  const columns = getRobDomainColumns(tool, lang);
  const legend = getRobLegendEntries(tool, lang);

  const labelColW = 240;
  const colW = 62;
  const padX = 24;
  const headerY = 66;
  const rowH = 34;
  const rowsStartY = 92;
  const width = padX * 2 + labelColW + columns.length * colW;
  const legendY = rowsStartY + Math.max(1, items.length) * rowH + 24;
  const height = legendY + 48;

  const abstractPreScreenCount = items.filter((item) => item.sourceType === 'abstract').length;
  const hasAbstractPreScreening = abstractPreScreenCount > 0;
  const baseTitle =
    tool === 'robins_i'
      ? isEn
        ? `Risk of Bias Traffic-Light Plot — ROBINS-I (N = ${items.length})`
        : `Graphique Traffic-Light du risque de biais — ROBINS-I (N = ${items.length})`
      : isEn
        ? `Risk of Bias Traffic-Light Plot — RoB 2 (N = ${items.length})`
        : `Graphique Traffic-Light du risque de biais — RoB 2 (N = ${items.length})`;
  const title = hasAbstractPreScreening
    ? isEn
      ? `${baseTitle} · incl. ${abstractPreScreenCount} abstract pre-screening`
      : `${baseTitle} · dont ${abstractPreScreenCount} pré-repérage résumé`
    : baseTitle;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`,
    `<text x="${padX}" y="34" font-family="${FONT_STACK}" font-size="14" font-weight="700" fill="#0f172a">${escapeXml(title)}</text>`,
    // En-tête de colonnes
    `<rect x="${padX}" y="${headerY - 18}" width="${width - padX * 2}" height="28" rx="6" fill="#f1f5f9" />`,
    `<text x="${padX + 10}" y="${headerY}" font-family="${FONT_STACK}" font-size="11.5" font-weight="700" fill="#334155">${escapeXml(isEn ? 'Study' : 'Étude')}</text>`
  ];

  columns.forEach((col, cIdx) => {
    const cx = padX + labelColW + cIdx * colW + colW / 2;
    parts.push(
      `<text x="${cx}" y="${headerY}" text-anchor="middle" font-family="${FONT_STACK}" font-size="11.5" font-weight="700" fill="${col.key === 'overall' ? '#0f172a' : '#334155'}">${escapeXml(col.short)}</text>`
    );
  });

  if (items.length === 0) {
    parts.push(
      `<text x="${width / 2}" y="${rowsStartY + 18}" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" fill="#64748b">${escapeXml(
        isEn ? 'No assessed studies available.' : 'Aucune étude évaluée disponible.'
      )}</text>`
    );
  } else {
    items.forEach((item, rIdx) => {
      const y = rowsStartY + rIdx * rowH;
      const cy = y + rowH / 2;
      if (rIdx % 2 === 1) {
        parts.push(
          `<rect x="${padX}" y="${y}" width="${width - padX * 2}" height="${rowH}" fill="#f8fafc" />`
        );
      }
      parts.push(
        `<line x1="${padX}" y1="${y + rowH}" x2="${width - padX}" y2="${y + rowH}" stroke="#e2e8f0" stroke-width="1" />`,
        `<text x="${padX + 10}" y="${cy + 4}" font-family="${FONT_STACK}" font-size="11.5" font-weight="600" fill="#1e293b">${escapeXml(truncateLabel(item.label, 34))}</text>`
      );

      columns.forEach((col, cIdx) => {
        const cx = padX + labelColW + cIdx * colW + colW / 2;
        const level = resolveItemDomainLevel(item, col.key, tool);
        const style = VISUAL_STYLES[level];
        const radius = col.key === 'overall' ? 11.5 : 10.5;
        parts.push(
          `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${style.fill}" stroke="${style.stroke}" stroke-width="1.2" />`,
          `<text x="${cx}" y="${cy + 0.5}" text-anchor="middle" dominant-baseline="central" font-family="${FONT_STACK}" font-size="12.5" font-weight="700" fill="${style.textFill}">${escapeXml(style.symbol)}</text>`
        );
      });
    });
  }

  // Légende
  let lx = padX;
  for (const entry of legend) {
    const style = VISUAL_STYLES[entry.level];
    parts.push(
      `<circle cx="${lx + 8}" cy="${legendY}" r="7.5" fill="${style.fill}" stroke="${style.stroke}" stroke-width="1" />`,
      `<text x="${lx + 8}" y="${legendY + 0.5}" text-anchor="middle" dominant-baseline="central" font-family="${FONT_STACK}" font-size="10" font-weight="700" fill="${style.textFill}">${escapeXml(style.symbol)}</text>`,
      `<text x="${lx + 21}" y="${legendY + 4}" font-family="${FONT_STACK}" font-size="11" fill="#334155">${escapeXml(entry.label)}</text>`
    );
    lx += Math.max(105, entry.label.length * 6.5 + 36);
  }

  parts.push('</svg>');
  return parts.join('\n');
}

export function buildRobSummaryBarSvg(
  items: readonly RobVisualItem[],
  tool: RobToolKind = 'rob2',
  lang: VisualExportLang = 'fr'
): string {
  const isEn = lang === 'en';
  const columns = getRobDomainColumns(tool, lang);
  const legend = getRobLegendEntries(tool, lang);
  const levelsOrder: readonly CanonicalVisualLevel[] =
    tool === 'robins_i'
      ? ['low', 'moderate', 'serious', 'critical', 'ni']
      : ['low', 'moderate', 'high', 'ni'];

  const padX = 24;
  const labelW = 240;
  const barW = 460;
  const width = padX * 2 + labelW + barW + 24;
  const startY = 68;
  const rowH = 34;
  const barH = 20;
  const axisY = startY + columns.length * rowH + 6;
  const legendY = axisY + 36;
  const height = legendY + 34;

  const abstractPreScreenCount = items.filter((item) => item.sourceType === 'abstract').length;
  const hasAbstractPreScreening = abstractPreScreenCount > 0;
  const baseTitle =
    tool === 'robins_i'
      ? isEn
        ? `Risk of Bias Summary — ROBINS-I (N = ${items.length} studies)`
        : `Synthèse du risque de biais — ROBINS-I (N = ${items.length} études)`
      : isEn
        ? `Risk of Bias Summary — RoB 2 (N = ${items.length} studies)`
        : `Synthèse du risque de biais — RoB 2 (N = ${items.length} études)`;
  const title = hasAbstractPreScreening
    ? isEn
      ? `${baseTitle} · incl. ${abstractPreScreenCount} abstract pre-screening`
      : `${baseTitle} · dont ${abstractPreScreenCount} pré-repérage résumé`
    : baseTitle;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />`,
    `<text x="${padX}" y="34" font-family="${FONT_STACK}" font-size="14" font-weight="700" fill="#0f172a">${escapeXml(title)}</text>`
  ];

  const barX = padX + labelW;
  const total = items.length;

  columns.forEach((col, idx) => {
    const y = startY + idx * rowH;
    const barY = y + (rowH - barH) / 2;
    parts.push(
      `<text x="${barX - 12}" y="${y + rowH / 2 + 4}" text-anchor="end" font-family="${FONT_STACK}" font-size="11.5" font-weight="${col.key === 'overall' ? '700' : '600'}" fill="${col.key === 'overall' ? '#0f172a' : '#334155'}">${escapeXml(col.full)}</text>`,
      `<rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="3" fill="#f1f5f9" stroke="#cbd5e1" stroke-width="1" />`
    );

    if (total > 0) {
      const counts: Record<CanonicalVisualLevel, number> = {
        low: 0,
        moderate: 0,
        high: 0,
        serious: 0,
        critical: 0,
        ni: 0
      };
      for (const item of items) {
        const lvl = resolveItemDomainLevel(item, col.key, tool);
        counts[lvl] += 1;
      }

      let curX = barX;
      for (const lvl of levelsOrder) {
        const cnt = counts[lvl];
        if (cnt <= 0) continue;
        const pct = (cnt / total) * 100;
        const segW = (cnt / total) * barW;
        const style = VISUAL_STYLES[lvl];
        parts.push(
          `<rect x="${curX.toFixed(2)}" y="${barY}" width="${segW.toFixed(2)}" height="${barH}" fill="${style.fill}" />`
        );
        if (segW >= 34) {
          parts.push(
            `<text x="${(curX + segW / 2).toFixed(2)}" y="${barY + barH / 2 + 0.5}" text-anchor="middle" dominant-baseline="central" font-family="${FONT_STACK}" font-size="10.5" font-weight="700" fill="${style.textFill}">${Math.round(pct)}%</text>`
          );
        }
        curX += segW;
      }
    }
  });

  // Axe 0%..100%
  parts.push(
    `<line x1="${barX}" y1="${axisY}" x2="${barX + barW}" y2="${axisY}" stroke="#94a3b8" stroke-width="1" />`
  );
  for (const tick of [0, 25, 50, 75, 100]) {
    const tx = barX + (tick / 100) * barW;
    parts.push(
      `<line x1="${tx}" y1="${axisY}" x2="${tx}" y2="${axisY + 4}" stroke="#94a3b8" stroke-width="1" />`,
      `<text x="${tx}" y="${axisY + 16}" text-anchor="middle" font-family="${FONT_STACK}" font-size="10" fill="#64748b">${tick}%</text>`
    );
  }

  // Légende
  let lx = padX;
  for (const entry of legend) {
    const style = VISUAL_STYLES[entry.level];
    parts.push(
      `<rect x="${lx}" y="${legendY - 6}" width="12" height="12" rx="2.5" fill="${style.fill}" />`,
      `<text x="${lx + 18}" y="${legendY + 4}" font-family="${FONT_STACK}" font-size="11" fill="#334155">${escapeXml(entry.label)}</text>`
    );
    lx += Math.max(105, entry.label.length * 6.5 + 32);
  }

  parts.push('</svg>');
  return parts.join('\n');
}

// ============================================================================
// 3. UTILITAIRES NAVIGATEUR : TÉLÉCHARGEMENT SVG & CONVERSION PNG HD
// ============================================================================

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function downloadSvgFile(svgString: string, filename: string): void {
  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  triggerBrowserDownload(blob, filename.endsWith('.svg') ? filename : `${filename}.svg`);
}

function extractSvgDimensions(svgString: string): { readonly width: number; readonly height: number } {
  const widthMatch = /\bwidth="(\d+(?:\.\d+)?)"/.exec(svgString);
  const heightMatch = /\bheight="(\d+(?:\.\d+)?)"/.exec(svgString);
  const width = widthMatch ? Number.parseFloat(widthMatch[1]) : 920;
  const height = heightMatch ? Number.parseFloat(heightMatch[1]) : 640;
  return {
    width: Number.isFinite(width) && width > 0 ? Math.ceil(width) : 920,
    height: Number.isFinite(height) && height > 0 ? Math.ceil(height) : 640
  };
}

export async function downloadSvgAsPng(
  svgString: string,
  filename: string,
  scale = 3
): Promise<void> {
  const safeScale = Math.max(1, Math.min(4, Number.isFinite(scale) ? scale : 3));
  const { width, height } = extractSvgDimensions(svgString);
  const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Impossible de convertir le SVG en image PNG.'));
      image.src = svgUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width * safeScale);
    canvas.height = Math.ceil(height * safeScale);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Contexte graphique Canvas 2D indisponible.');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(safeScale, safeScale);
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Échec de génération du fichier PNG.'));
      }, 'image/png');
    });

    triggerBrowserDownload(pngBlob, filename.endsWith('.png') ? filename : `${filename}.png`);
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
