import { afterEach, describe, expect, it, vi } from 'vitest';

const capturedProsperoPdfSaves: Array<{ readonly fileName: string; readonly bytes: Uint8Array }> = [];
vi.mock('jspdf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('jspdf')>();
  const RealJsPdf = actual.jsPDF;
  class TrackedJsPdf extends RealJsPdf {
    constructor(...args: ConstructorParameters<typeof RealJsPdf>) {
      super(...args);
      this.save = ((filename?: string) => {
        const buf = this.output('arraybuffer');
        capturedProsperoPdfSaves.push({
          fileName: filename ?? '',
          bytes: new Uint8Array(buf)
        });
        return this;
      }) as typeof this.save;
    }
  }
  return { ...actual, jsPDF: TrackedJsPdf };
});
import { matchPdfToIncludedArticle } from '../../src/services/pdfTextExtractor';
import {
  buildPmcAnalysisOutcomeBanner,
  buildRobVisualItemsForTool,
  buildStep4MethodsReportText,
  computePrismaDerivedMetrics,
  mergePdfQueueEntries,
  resolveRobEvaluationByRecordKey,
  type PdfQueueEntry
} from '../../src/components/prisma/prismaHelpers';
import {
  buildReadingMatrixRows,
  exportExtendedReadingMatrixCsv,
  exportReadingMatrixCsv,
  exportRobvisCsv
} from '../../src/services/rayyanAndMatrixService';
import {
  buildReadingMatrixXlsxPayload,
  generateReadingMatrixXlsxArrayBuffer,
  sanitizeXlsxCellText
} from '../../src/services/matrixExcelExport';
import {
  buildPrisma2020FlowSvg,
  buildRobSummaryBarSvg,
  buildRobTrafficLightSvg
} from '../../src/services/step4VisualExports';
import { generatePrismaReportText } from '../../src/services/prismaReport';
import { mapErrorToUserMessage } from '../../src/services/ai/shared';
import {
  addEntryTermToBlock,
  applyIncrementalPatchPipeline,
  buildQuerySyntax,
  type MappedBlock,
  type PipelineExecutionResult
} from '../../src/services/multiAgentWorkflow';
import { pruneByPrefixSubsumptionRust } from '../../src/services/engine/textNormalization';
import { buildDeterministicProsperoData } from '../../src/services/prosperoService';
import { downloadProsperoSearchStrategyPdf } from '../../src/services/prosperoPdfExport';
import { frDictionary, enDictionary } from '../../src/i18n';
import type { ScreenedArticle } from '../../src/services/agentScreener';
import type { Rob2ArticleEvaluation } from '../../src/services/localAiService';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Lot 3 Pré-testeurs — Intégrité Scientifique Étape 4, Diagnostics Réseau & Finitions Moteur', () => {
  describe('1. Angle mort #4 (P0-7) : appariement PDF strict & déduplication intra-lot pdfQueue', () => {
    const cohort = [
      {
        id: 'pmid:70000001',
        pmid: '70000001',
        identifiers: { pmid: '70000001', doi: '10.1056/NEJMoa2000001' },
        title: 'Empagliflozin cardiovascular mortality outcomes in chronic heart failure trial',
        pubDate: '2024'
      },
      {
        id: 'pmid:70000002',
        pmid: '70000002',
        identifiers: { pmid: '70000002', doi: '10.1016/S0140-6736(24)00002-1' },
        title: 'Dapagliflozin renal progression outcomes in diabetic kidney disease cohort',
        pubDate: '2024'
      }
    ];

    it('accepte un DOI en en-tête page 1 ET en pied de page 1 (éditeurs Elsevier/Lancet), mais ignore un DOI cité au milieu ou en page 2', () => {
      // 1. DOI en en-tête page 1 -> match doi
      const headMatch = matchPdfToIncludedArticle(
        [{ pageNumber: 1, text: 'NEJM 2024. DOI: 10.1056/NEJMoa2000001\nTitle...' }],
        'paper.pdf',
        cohort
      );
      expect(headMatch.matchMethod).toBe('doi');
      expect(headMatch.matchedRecordId).toBe('pmid:70000001');

      // 2. DOI en pied de page 1 (au-delà de 1 500 car.) -> match doi
      const longBody = 'Clinical methods and patient enrollment details. '.repeat(60); // ~2 940 car.
      const footMatch = matchPdfToIncludedArticle(
        [
          {
            pageNumber: 1,
            text: `Original Research Article\n${longBody}\nPublished online https://doi.org/10.1016/S0140-6736(24)00002-1`
          }
        ],
        'lancet.pdf',
        cohort
      );
      expect(footMatch.matchMethod).toBe('doi');
      expect(footMatch.matchedRecordId).toBe('pmid:70000002');

      // 3. DOI cité uniquement au milieu d'une longue page 1 (hors en-tête 1500 et hors pied 1000) -> unmatched
      const paddingHead = 'Introduction background text on unrelated cardiology study. '.repeat(35); // ~2 100 car.
      const paddingFoot = 'Footer copyright journal page one legal disclaimer text. '.repeat(25); // ~1 400 car.
      const middleCited = matchPdfToIncludedArticle(
        [
          {
            pageNumber: 1,
            text: `${paddingHead} Previous study (doi: 10.1056/NEJMoa2000001) showed benefit. ${paddingFoot}`
          }
        ],
        'other_study.pdf',
        cohort
      );
      expect(middleCited.matchMethod).toBe('unmatched');
      expect(middleCited.matchedRecordId).toBeNull();

      // 4. DOI cité uniquement en page 2 -> unmatched
      const page2Cited = matchPdfToIncludedArticle(
        [
          { pageNumber: 1, text: 'Unrelated editorial about hospital economics 2025.' },
          { pageNumber: 2, text: 'Reference 1: 10.1056/NEJMoa2000001 PMID: 70000001.' }
        ],
        'editorial.pdf',
        cohort
      );
      expect(page2Cited.matchMethod).toBe('unmatched');
      expect(page2Cited.matchedRecordId).toBeNull();
    });

    it('retourne unmatched sur ambiguïté doiMatches >= 2 ou pmidMatches >= 2, sur préfixe Erratum/Comment on, et sur conflit DOI en title_year', () => {
      // 1. Ambiguïté multi-DOI sur page 1 -> unmatched immédiat (sans fallback PMID ni titre)
      const ambiguousDoi = matchPdfToIncludedArticle(
        [
          {
            pageNumber: 1,
            text: 'DOI: 10.1056/NEJMoa2000001 and DOI: 10.1016/S0140-6736(24)00002-1 PMID: 70000001'
          }
        ],
        'combined.pdf',
        cohort
      );
      expect(ambiguousDoi.matchMethod).toBe('unmatched');
      expect(ambiguousDoi.matchedRecordId).toBeNull();

      // 2. Ambiguïté multi-PMID sur page 1 -> unmatched immédiat
      const ambiguousPmid = matchPdfToIncludedArticle(
        [{ pageNumber: 1, text: 'PMID: 70000001 vs PMID: 70000002' }],
        'multi_pmid.pdf',
        cohort
      );
      expect(ambiguousPmid.matchMethod).toBe('unmatched');
      expect(ambiguousPmid.matchedRecordId).toBeNull();

      // 3. Préfixe éditorial Erratum / Comment on reprenant le titre exact -> rejeté
      const erratumRes = matchPdfToIncludedArticle(
        [
          {
            pageNumber: 1,
            text: 'Erratum: Empagliflozin cardiovascular mortality outcomes in chronic heart failure trial (2024).'
          }
        ],
        'erratum.pdf',
        cohort
      );
      expect(erratumRes.matchMethod).toBe('unmatched');

      const commentRes = matchPdfToIncludedArticle(
        [
          {
            pageNumber: 1,
            text: 'Comment on: Empagliflozin cardiovascular mortality outcomes in chronic heart failure trial (2024).'
          }
        ],
        'comment.pdf',
        cohort
      );
      expect(commentRes.matchMethod).toBe('unmatched');

      // 4. Conflit de DOI explicite en page 1 malgré titre similaire -> rejeté en title_year
      const doiConflict = matchPdfToIncludedArticle(
        [
          {
            pageNumber: 1,
            text: 'DOI: 10.9999/different.paper.999\nEmpagliflozin cardiovascular mortality outcomes in chronic heart failure trial 2024'
          }
        ],
        'different.pdf',
        cohort
      );
      expect(doiConflict.matchMethod).toBe('unmatched');
    });

    it('déduplique les recordId intra-lot dans mergePdfQueueEntries pour éviter tout écrasement silencieux', () => {
      const batch: PdfQueueEntry[] = [
        {
          queueId: 'q1',
          fileName: 'paper_a.pdf',
          status: 'matched',
          matchMethod: 'title_year',
          confidence: 0.9,
          matchedRecordId: 'pmid:70000001'
        },
        {
          queueId: 'q2',
          fileName: 'paper_a_doi.pdf',
          status: 'matched',
          matchMethod: 'doi',
          confidence: 1,
          matchedRecordId: 'pmid:70000001'
        }
      ];

      const merged = mergePdfQueueEntries([], batch);
      expect(merged).toHaveLength(2);
      const q2 = merged.find((e) => e.queueId === 'q2')!;
      const q1 = merged.find((e) => e.queueId === 'q1')!;
      // q2 (confidence 1) garde le match ; q1 (doublon) est déclassé en unmatched
      expect(q2.status).toBe('matched');
      expect(q2.matchedRecordId).toBe('pmid:70000001');
      expect(q1.status).toBe('unmatched');
      expect(q1.matchedRecordId).toBeNull();
    });
  });

  describe('2. Angle mort #5 : P0-8, P1-7, P1-8, P1-9, P1-12, P1-13, Excel edge cases & PROSPERO PDF', () => {
    const sampleArticles: ScreenedArticle[] = [
      {
        id: 'pmid:80000001',
        pmid: '80000001',
        identifiers: { pmid: '80000001' },
        sources: ['pubmed'],
        title: 'Abstract RoB with partial full-text extraction',
        authors: 'Dupont A',
        source: 'BMJ',
        pubDate: '2025',
        abstract: 'Randomized controlled trial of 400 patients.',
        meshHeadings: [],
        publicationTypes: ['Randomized Controlled Trial'],
        status: 'included',
        url: 'https://pubmed.ncbi.nlm.nih.gov/80000001/'
      },
      {
        id: 'pmid:80000002',
        pmid: '80000002',
        identifiers: { pmid: '80000002' },
        sources: ['pubmed'],
        title: 'Excluded study with lingering full-text RoB',
        authors: 'Martin B',
        source: 'Lancet',
        pubDate: '2025',
        abstract: 'Observational cohort study.',
        meshHeadings: [],
        publicationTypes: ['Observational Study'],
        status: 'excluded',
        url: 'https://pubmed.ncbi.nlm.nih.gov/80000002/'
      }
    ];

    it('P0-8 & P1-12 : ne promeut jamais sourceType="abstract" en "PDF texte intégral" et aligne les CSV Matrice sur resolveMatrixOverallRob', () => {
      const evals: Record<string, Rob2ArticleEvaluation> = {
        'pmid:80000001': {
          recordId: 'pmid:80000001',
          pmid: '80000001',
          tool: 'rob2',
          sourceType: 'abstract',
          studyDesign: 'rct',
          d1: 'moderate',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'moderate',
          overall: 'moderate',
          justification: 'Pré-repérage résumé seul.',
          extractedData: {
            sampleSize: 'N = 400',
            primaryOutcomeResult: 'HR 0.80 (95% CI 0.65-0.98)'
          }
        }
      };

      const rows = buildReadingMatrixRows([sampleArticles[0]], evals, {
        includeMaybe: false,
        locale: 'fr'
      });

      const xlsxPayload = buildReadingMatrixXlsxPayload(rows, 'fr');
      const dataRow = xlsxPayload.rows[1];
      const sourceCell = (dataRow[10] as { value?: string }).value;
      expect(sourceCell).toBe('Résumé seul (matrice extraite)');
      expect(sourceCell).not.toBe('PDF texte intégral');

      const extCsvFr = exportExtendedReadingMatrixCsv(rows, 'fr');
      expect(extCsvFr).toContain('Résumé seul (matrice extraite)');
      expect(extCsvFr).not.toContain('PDF texte intégral');
      // P1-12 : le CSV standard et étendu émettent le label de pré-repérage (pas un jugement définitif)
      expect(extCsvFr).toContain('En attente (pré-repérage : Modéré)');
      const stdCsvFr = exportReadingMatrixCsv(rows, 'fr');
      expect(stdCsvFr).toContain('En attente (pré-repérage : Modéré)');
    });

    it('P1-7 & P1-8 : filtre robEvaluations aux études included dans le rapport PRISMA et affiche les notices non chargées dans le SVG', () => {
      const evalsWithExcludedFullText: Record<string, Rob2ArticleEvaluation> = {
        'pmid:80000001': {
          recordId: 'pmid:80000001',
          pmid: '80000001',
          tool: 'rob2',
          sourceType: 'abstract',
          studyDesign: 'rct',
          d1: 'moderate',
          d2: 'moderate',
          d3: 'moderate',
          d4: 'moderate',
          d5: 'moderate',
          overall: 'moderate',
          justification: 'Résumé seul.'
        },
        'pmid:80000002': {
          recordId: 'pmid:80000002',
          pmid: '80000002',
          tool: 'robins_i',
          sourceType: 'fulltext_pdf',
          studyDesign: 'observational',
          d1: 'low',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'low',
          overall: 'low',
          justification: 'Plein texte mais étude finalement exclue.'
        }
      };

      const report = generatePrismaReportText(
        '("Heart Failure"[Mesh])',
        {
          identifiedTotal: 8000,
          pubmedCount: 8000,
          pubmedLoadedCount: 5000,
          embaseCount: 0,
          duplicatesRemoved: 0,
          screened: 2,
          excludedScreening: 1,
          fullTextAssessed: 1,
          pendingFullText: 0,
          excludedFullText: 0,
          includedFinal: 1
        },
        {
          locale: 'fr',
          robEvaluations: evalsWithExcludedFullText,
          includedRecordKeys: ['pmid:80000001']
        }
      );

      // L'étude exclue pmid:80000002 (fulltext_pdf) ne doit PAS être comptée comme évaluation plein texte incluse
      expect(report).not.toContain('1 étude(s) évaluée(s) sur texte intégral PDF');

      // Vérifie aussi buildStep4MethodsReportText -> utilise effectivePubmedIdentified
      const derived = computePrismaDerivedMetrics({
        articles: sampleArticles,
        metrics: {
          totalScreened: 2,
          totalIncluded: 1,
          totalMaybe: 0,
          totalExcluded: 1,
          totalPending: 0,
          exclusionBreakdown: []
        },
        prismaData: { identifiedTotal: 100, pubmedCount: 1, embaseCount: 0, duplicatesRemoved: 0 },
        importBatches: [{ id: 'b1', source: 'pubmed', label: 'PubMed', rawRecordCount: 2, importedAt: Date.now() }],
        dedupDuplicateSingular: 'doublon',
        dedupDuplicatePlural: 'doublons'
      });
      expect(derived.effectivePubmedIdentified).toBe(2);
      const step4Report = buildStep4MethodsReportText({
        pubmedQuery: '("Heart Failure"[Mesh])',
        derived,
        metrics: {
          totalScreened: 2,
          totalIncluded: 1,
          totalMaybe: 0,
          totalExcluded: 1,
          totalPending: 0,
          exclusionBreakdown: []
        },
        pico: { p: 'Adults', i: 'Drug', c: '', o: 'Outcome' },
        embaseQuery: '',
        cochraneQuery: '',
        locale: 'fr',
        includedDesignCounts: { rct: 1 },
        prosperoId: '',
        robEvaluations: evalsWithExcludedFullText,
        includedRecordKeys: ['pmid:80000001']
      });
      expect(step4Report).toContain('PubMed : 2');

      // P1-8 : SVG PRISMA sur corpus PubMed partiel affiche les 3 000 notices non chargées
      const partialSvgFr = buildPrisma2020FlowSvg(
        {
          pubmedIdentified: 8000,
          loadedPubmedCount: 5000,
          isPubmedPartial: true,
          embaseIdentified: 0,
          cochraneIdentified: 0,
          identifiedTotal: 8000,
          duplicatesRemoved: 0,
          totalCohort: 5000,
          screenedCount: 5000,
          excludedCount: 4950,
          exclusionBreakdown: [],
          fullTextAssessed: 50,
          maybeCount: 10,
          includedFinal: 40
        },
        'fr'
      );
      expect(partialSvgFr).toContain('Notices PubMed non chargées (plafond 5 000)');
      expect(partialSvgFr).toMatch(/3[\s\u00a0\u202f]000/);

      const partialSvgEn = buildPrisma2020FlowSvg(
        {
          pubmedIdentified: 8000,
          loadedPubmedCount: 5000,
          isPubmedPartial: true,
          embaseIdentified: 0,
          cochraneIdentified: 0,
          identifiedTotal: 8000,
          duplicatesRemoved: 0,
          totalCohort: 5000,
          screenedCount: 5000,
          excludedCount: 4950,
          exclusionBreakdown: [],
          fullTextAssessed: 50,
          maybeCount: 10,
          includedFinal: 40
        },
        'en'
      );
      expect(partialSvgEn).toContain('Unloaded PubMed records (5,000 cap): n = 3,000');
    });

    it('P1-9 & P1-13 : résout les clés legacy PMID nu, propage sourceType, filtre fullTextOnly et ajoute le caveat Mode 1 sur SVG', () => {
      const legacyMap: Record<string, Rob2ArticleEvaluation> = {
        '80000001': {
          recordId: 'pmid:80000001',
          pmid: '80000001',
          tool: 'rob2',
          sourceType: 'abstract',
          studyDesign: 'rct',
          d1: 'low',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'moderate',
          overall: 'moderate',
          justification: 'Legacy bare PMID key'
        }
      };

      expect(resolveRobEvaluationByRecordKey(legacyMap, 'pmid:80000001')?.justification).toBe(
        'Legacy bare PMID key'
      );

      // P1-13 : buildRobVisualItemsForTool propage sourceType et supporte fullTextOnly
      const allItems = buildRobVisualItemsForTool([sampleArticles[0]], legacyMap, 'rob2');
      expect(allItems).toHaveLength(1);
      expect(allItems[0].sourceType).toBe('abstract');

      const ftOnlyItems = buildRobVisualItemsForTool([sampleArticles[0]], legacyMap, 'rob2', {
        fullTextOnly: true
      });
      expect(ftOnlyItems).toHaveLength(0);

      // Caveat explicite dans les titres SVG quand Mode 1 abstract est présent
      const tlSvg = buildRobTrafficLightSvg(allItems, 'rob2', 'fr');
      const sumSvg = buildRobSummaryBarSvg(allItems, 'rob2', 'en');
      expect(tlSvg).toContain('dont 1 pré-repérage résumé');
      expect(sumSvg).toContain('incl. 1 abstract pre-screening');

      // robvis CSV filtre fullTextOnly
      const robvisAll = exportRobvisCsv([sampleArticles[0]], legacyMap, 'rob2');
      const robvisFtOnly = exportRobvisCsv([sampleArticles[0]], legacyMap, 'rob2', {
        fullTextOnly: true
      });
      expect(robvisAll.split('\r\n')).toHaveLength(2);
      expect(robvisFtOnly.split('\r\n')).toHaveLength(1);
    });

    it('matrixExcelExport.ts : gère rows=[], supprime les caractères de contrôle XML et échappe les formules Excel', async () => {
      // 1. rows = [] -> ArrayBuffer valide sans exception
      const emptyBuf = await generateReadingMatrixXlsxArrayBuffer([], 'fr');
      expect(emptyBuf.byteLength).toBeGreaterThan(100);

      // 2. Caractères de contrôle XML illégaux (\x00-\x08, \x0B, \x0C, \x0E-\x1F) et formules (=, +, -, @)
      expect(sanitizeXlsxCellText('Study\x00\x07\x0B\x0C\x1F Title')).toBe('Study Title');
      expect(sanitizeXlsxCellText('=CMD|\' /C calc\'!A0')).toBe("'=CMD|' /C calc'!A0");
      expect(sanitizeXlsxCellText('+1+1')).toBe("'+1+1");
      expect(sanitizeXlsxCellText('-1+1')).toBe("'-1+1");
      expect(sanitizeXlsxCellText('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
      expect(sanitizeXlsxCellText('—')).toBe('—');
    });

    it('exécute downloadProsperoSearchStrategyPdf de bout en bout et génère un fichier PDF PROSPERO', async () => {
      capturedProsperoPdfSaves.length = 0;

      const deterministic = buildDeterministicProsperoData({
        picoInputs: {
          p: 'Adults with heart failure',
          i: 'SGLT2 inhibitors',
          c: 'Placebo',
          o: 'Cardiovascular mortality',
          not: ''
        },
        mappedBlocks: [],
        pubmedQuery: '("Heart Failure"[Mesh]) AND ("Sodium-Glucose Transporter 2 Inhibitors"[Mesh])',
        embaseQuery: "('heart failure'/exp) AND ('sodium glucose cotransporter 2 inhibitor'/exp)",
        cochraneQuery: '([mh "Heart Failure"]) AND ([mh "Sodium-Glucose Transporter 2 Inhibitors"])',
        settings: { strategy: 'balanced' },
        reviewProgress: {
          corpusLoadedCount: 120,
          totalScreened: 0,
          robEvaluatedCount: 0
        }
      });

      await downloadProsperoSearchStrategyPdf({
        deterministic,
        picoInputs: {
          p: 'Adults with heart failure',
          i: 'SGLT2 inhibitors',
          c: 'Placebo',
          o: 'Cardiovascular mortality',
          not: ''
        },
        settings: { strategy: 'balanced' },
        dateIso: '2026-12-30'
      });

      expect(capturedProsperoPdfSaves).toHaveLength(1);
      expect(capturedProsperoPdfSaves[0].fileName).toBe('PROSPERO_Search_Strategy_2026-12-30.pdf');
      const header = new TextDecoder('ascii').decode(capturedProsperoPdfSaves[0].bytes.slice(0, 5));
      expect(header).toBe('%PDF-');
    });
  });

  describe('3. P1-10 : diagnostics réseau PubMed / PMC / D1 distincts d OpenAI', () => {
    it('ne classe jamais un 429 ou timeout PubMed/NCBI/PMC comme une erreur OpenAI (FR et EN)', () => {
      const fr429 = mapErrorToUserMessage(new Error('Erreur PubMed HTTP 429 Too Many Requests'), 'fr');
      expect(fr429).toContain('NCBI PubMed');
      expect(fr429).not.toContain('OpenAI');

      const en429 = mapErrorToUserMessage(new Error('NCBI efetch failed (429)'), 'en');
      expect(en429).toContain('NCBI PubMed');
      expect(en429).not.toContain('OpenAI');

      const frTimeout = mapErrorToUserMessage(new Error('PMC timeout after 15s'), 'fr');
      expect(frTimeout).toContain('NCBI PubMed');
      expect(frTimeout).not.toContain('OpenAI');

      const frD1 = mapErrorToUserMessage(new Error('PUT /api/reviews/rev-1 failed (503)'), 'fr');
      expect(frD1).toContain('synchronisation cloud');
      expect(frD1).not.toContain('OpenAI');
    });

    it('buildPmcAnalysisOutcomeBanner remonte networkErrorCount sans masquer en embargo ni en bandeau vert de succès', () => {
      const allNetErr = buildPmcAnalysisOutcomeBanner({
        readyCount: 0,
        completedCount: 0,
        unavailableCount: 0,
        networkErrorCount: 3,
        labels: frDictionary.step4
      });
      expect(allNetErr.kind).toBe('error');
      expect(allNetErr.text).toContain('3');
      expect(allNetErr.text).not.toContain('embargo');

      const partialNetErr = buildPmcAnalysisOutcomeBanner({
        readyCount: 2,
        completedCount: 2,
        unavailableCount: 0,
        networkErrorCount: 1,
        labels: enDictionary.step4
      });
      expect(partialNetErr.kind).toBe('info');
      expect(partialNetErr.text).toContain('1 network/NCBI error');
    });
  });

  describe('4. P1-3 & P1-11 : préservation des axes inactifs au patch IA & sanitisation des blocs plats', () => {
    it('P1-3 : conserve un axe désactivé (active=false) et attachedPharmaClassKeys lors de applyIncrementalPatchPipeline', async () => {
      const existingI: MappedBlock = {
        picoType: 'I',
        active: true,
        originalText: 'Antipsychotiques',
        descriptor: 'Antipsychotic Agents',
        meshId: 'D014150',
        descriptors: [{ descriptor: 'Antipsychotic Agents', meshId: 'D014150', noExp: false, isMajor: false }],
        entryTerms: ['antipsychotic'],
        attachedPharmaClassKeys: ['D014150'],
        structuredAxis: {
          picoType: 'I',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            {
              id: 'g-i-1',
              conceptEn: 'antipsychotic agents',
              labelFr: 'Antipsychotiques',
              kind: 'drug_class',
              meshDescriptors: ['Antipsychotic Agents'],
              freeTermsEn: ['antipsychotic'],
              scrTerms: []
            }
          ]
        }
      };

      const disabledO: MappedBlock = {
        picoType: 'O',
        active: false,
        originalText: 'Syndrome parkinsonien',
        descriptor: 'Parkinsonian Disorders',
        meshId: 'D020734',
        descriptors: [{ descriptor: 'Parkinsonian Disorders', meshId: 'D020734', noExp: false, isMajor: false }],
        entryTerms: ['parkinsonism'],
        structuredAxis: {
          picoType: 'O',
          active: false,
          interGroupOperator: 'OR',
          groups: [
            {
              id: 'g-o-1',
              conceptEn: 'parkinsonian disorders',
              labelFr: 'Syndrome parkinsonien',
              kind: 'clinical',
              meshDescriptors: ['Parkinsonian Disorders'],
              freeTermsEn: ['parkinsonism'],
              scrTerms: []
            }
          ]
        }
      };

      const currentResult: PipelineExecutionResult = {
        picoInputs: { p: '', i: 'Antipsychotiques', c: '', o: 'Syndrome parkinsonien', not: '' },
        mappedBlocks: [existingI, disabledO],
        structuredAxes: [existingI.structuredAxis!, disabledO.structuredAxis!],
        pubmedQuery: '("Antipsychotic Agents"[Mesh] OR "antipsychotic"[TiAb])',
        embaseQuery: "('antipsychotic agent'/exp OR 'antipsychotic':ti,ab,kw,de)",
        cochraneQuery: '([mh "Antipsychotic Agents"] OR "antipsychotic":ti,ab,kw)',
        liveResult: { count: 120, queryTranslation: '', articles: [], idList: [], error: null },
        critiqueReport: {
          score: 80,
          observations: [],
          recommendations: [],
          pressBreakdown: [],
          pressStatus: 'compliant',
          pressAlertCount: 0,
          source: 'rules'
        }
      };

      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(
            JSON.stringify({ esearchresult: { count: '125', idlist: [], querytranslation: '' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        )
      );

      const out = await applyIncrementalPatchPipeline({
        currentResult,
        picoInputs: currentResult.picoInputs,
        settings: {
          strategy: 'balanced',
          activePico: { p: false, i: true, c: false, o: false, not: false }
        },
        proposal: {
          summary: 'Ajout synonyme neuroleptic sur I',
          operations: [{ op: 'add_synonyms', axis: 'I', groupId: 'g-i-1', terms: ['neuroleptic'] }]
        }
      });

      const preservedO = out.result.mappedBlocks.find((b) => b.picoType === 'O');
      expect(preservedO).toBeDefined();
      expect(preservedO?.active).toBe(false);
      expect(preservedO?.structuredAxis?.active).toBe(false);
      expect(preservedO?.descriptors).toHaveLength(1);

      const updatedI = out.result.mappedBlocks.find((b) => b.picoType === 'I');
      expect(updatedI?.attachedPharmaClassKeys).toEqual(['D014150']);
    });

    it('P1-11 : nettoie guillemets/crochets dans addEntryTermToBlock & pruneByPrefixSubsumptionRust et rejette les troncatures < 5 car. sur blocs plats', () => {
      const flatBlock: MappedBlock = {
        picoType: 'P',
        originalText: 'Test',
        descriptor: '"Heart, Failure"[TiAb]',
        meshId: 'Concept-Libre',
        descriptors: [],
        entryTerms: [],
        truncationTerms: ['fast', 'card', 'diabet*']
      };

      const withTerm = addEntryTermToBlock(flatBlock, '"cardiac failure"[TiAb]');
      expect(withTerm.entryTerms).toEqual(['cardiac failure']);

      const subsumed = pruneByPrefixSubsumptionRust(['"myocardial infarction"[TiAb]', 'heart [tiab]'], []);
      expect(subsumed.retained.every((t) => !t.includes('"') && !t.includes('[') && !t.includes(']'))).toBe(
        true
      );

      const compiled = buildQuerySyntax([withTerm], { strategy: 'balanced', useTruncation: true });
      // Zéro guillemet doublé, zéro virgule dans [TiAb], et troncatures < 5 car. (fast*, card*) exclues
      expect(compiled.pubmedQuery).not.toContain('""');
      expect(compiled.pubmedQuery).not.toContain('fast*');
      expect(compiled.pubmedQuery).not.toContain('card*');
      expect(compiled.pubmedQuery).toContain('diabet*');
      expect(compiled.embaseQuery).not.toContain('fast*');
      expect(compiled.cochraneQuery).not.toContain('fast*');
    });
  });

  describe('5. Parité stricte des dictionnaires i18n FR / EN (clés & placeholders)', () => {
    it('garantit une parité 1:1 des clés et placeholders {var} entre frDictionary et enDictionary', () => {
      const collectLeafPaths = (
        obj: Record<string, unknown>,
        prefix = ''
      ): Map<string, string> => {
        const out = new Map<string, string>();
        for (const [k, v] of Object.entries(obj)) {
          const fullKey = prefix ? `${prefix}.${k}` : k;
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [childKey, childVal] of collectLeafPaths(v as Record<string, unknown>, fullKey)) {
              out.set(childKey, childVal);
            }
          } else {
            out.set(fullKey, String(v ?? ''));
          }
        }
        return out;
      };

      const frMap = collectLeafPaths(frDictionary as unknown as Record<string, unknown>);
      const enMap = collectLeafPaths(enDictionary as unknown as Record<string, unknown>);

      expect(Array.from(frMap.keys()).sort()).toEqual(Array.from(enMap.keys()).sort());
      expect(frMap.size).toBeGreaterThan(800);

      const extractPlaceholders = (s: string): string[] =>
        Array.from(new Set(Array.from(s.matchAll(/\{([a-zA-Z0-9_]+)\}/g)).map((m) => m[1]))).sort();

      for (const [key, frVal] of frMap.entries()) {
        const enVal = enMap.get(key) ?? '';
        expect(frVal.trim().length, `FR key empty: ${key}`).toBeGreaterThan(0);
        expect(enVal.trim().length, `EN key empty: ${key}`).toBeGreaterThan(0);
        expect(extractPlaceholders(enVal), `Placeholder mismatch on ${key}`).toEqual(
          extractPlaceholders(frVal)
        );
      }
    });
  });
});
