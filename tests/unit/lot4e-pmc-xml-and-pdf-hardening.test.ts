import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PMC_MAX_SINGLE_TABLE_CHARS,
  PMC_MAX_TOTAL_TABLES_CHARS,
  fetchAndExtractPmcXml,
  parseAndPreparePmcJatsXml
} from '../../src/services/pmcXmlExtractor';
import {
  MAX_LATE_APPENDIX_CHARS,
  cleanAndPreparePdfTextForLlm,
  type PdfPageText
} from '../../src/services/pdfTextExtractor';
import {
  mergeRobEvaluationWithPrecedence,
  runFullTextPdfAnalysisBatch,
  type Rob2ArticleEvaluation
} from '../../src/services/ai/robFullText';
import {
  ROB2_ITT_SIGNALING_QUESTIONS,
  type StudyExtractedMatrixData,
  type StudyPdfMetadata
} from '../../src/services/robDecisionEngine';
import {
  parsePubMedEfetchXml,
  resetNcbiPacingForTests,
  resolveMissingPmcIds
} from '../../src/services/pubmedApi';
import { deduplicateAndMergeCorpus } from '../../src/services/deduplicationService';
import { normalizePubMedToCanonical } from '../../src/services/agentScreener';
import { saveAiConfig } from '../../src/services/aiConfigService';
import { resetSessionOpenAiUsage } from '../../src/services/openAiClient';
import {
  buildReadingMatrixRows,
  exportExtendedReadingMatrixCsv,
  exportReadingMatrixCsv,
  exportReadingMatrixMarkdown
} from '../../src/services/rayyanAndMatrixService';
import { generatePrismaReportText } from '../../src/services/prismaReport';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function padBodySentence(prefix: string, repeats = 14): string {
  return Array.from({ length: repeats }, (_, i) => `${prefix} detailed clinical sentence ${i + 1}.`).join(' ');
}

function makeRob2FullTextPayload(pageNum = 2): Record<string, unknown> {
  return {
    signalingQuestions: ROB2_ITT_SIGNALING_QUESTIONS.map((q) => ({
      id: q.id,
      answer: q.id.endsWith('.1') ? 'Y' : 'N',
      quote: 'Central web-based block randomization with allocation concealment.',
      page: pageNum
    })),
    justification: 'Essai contrôlé randomisé en double insu évalué sur texte intégral.'
  };
}

function makeMatrixPayload(pageNum = 3): StudyExtractedMatrixData {
  return {
    sampleSize: 'N = 520 (260 vs 260)',
    populationSetting: 'Adultes en soins primaires',
    interventionRegimen: 'Molécule active 10 mg/j',
    comparatorRegimen: 'Placebo',
    followUpDuration: '12 mois',
    primaryOutcomeResult: 'HR 0,74 (IC 95 % 0,60–0,91; p = 0,004)',
    keyAdverseEvents: 'Tolérance comparable entre bras',
    fundingAndCoi: 'PHRC national indépendant',
    pages: {
      sampleSize: pageNum,
      populationSetting: pageNum,
      interventionRegimen: 2,
      comparatorRegimen: 2,
      followUpDuration: 2,
      primaryOutcomeResult: pageNum,
      keyAdverseEvents: pageNum,
      fundingAndCoi: 5
    }
  };
}

describe('v4.1a — PMC JATS XML Open Access & Durcissement pdfTextExtractor', () => {
  beforeEach(() => {
    resetSessionOpenAiUsage();
    resetNcbiPacingForTests();
    saveAiConfig({
      provider: 'openai',
      apiKey: 'sk-proj-V41aTestKey1234567890'
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetSessionOpenAiUsage();
    resetNcbiPacingForTests();
  });

  describe('1. Parsing JATS complet (IMRaD, Discussion avec/sans Limitations, préservation registre)', () => {
    it('conserve Abstract/Methods/Results/Funding/COI/Limitations, exclut Intro/References/Ack/Investigators et préserve NCT de l’Intro', async () => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <pmc-articleset>
        <article>
          <front>
            <article-meta>
              <abstract><p>Double-blind RCT of 520 adults comparing active therapy vs placebo.</p></abstract>
              <funding-group><award-group><funding-source>French Ministry of Health PHRC 2025</funding-source></award-group></funding-group>
            </article-meta>
          </front>
          <body>
            <sec sec-type="intro">
              <title>Introduction</title>
              <p>General background literature on chronic disease burden in Europe. This trial was prospectively registered at ClinicalTrials.gov (NCT05881122). Additional historical context.</p>
            </sec>
            <sec sec-type="methods">
              <title>Methods</title>
              <sec>
                <title>Randomization</title>
                <p>${padBodySentence('Central web-based allocation concealment and double-blind masking', 12)}</p>
              </sec>
            </sec>
            <sec sec-type="results">
              <title>Results</title>
              <p>${padBodySentence('Primary outcome achieved HR 0.74 (95% CI 0.60-0.91, p=0.004)', 12)}</p>
            </sec>
            <sec sec-type="discussion">
              <title>Discussion</title>
              <sec>
                <title>Comparison with prior literature</title>
                <p>General narrative comparison with observational cohorts from 1995 to 2015 that should be pruned.</p>
              </sec>
              <sec>
                <title>Strengths and Limitations</title>
                <p>Key limitation: 8% loss to follow-up in the control arm and single-country recruitment.</p>
              </sec>
            </sec>
            <sec>
              <title>Study Investigators</title>
              <p>Dr. One, Dr. Two, Dr. Three across 40 hospital centers.</p>
            </sec>
          </body>
          <back>
            <ack><p>We thank administrative assistants and secretarial teams.</p></ack>
            <notes><p>Conflict of Interest: Authors declare no competing financial interests.</p></notes>
            <ref-list>
              <title>References</title>
              <ref id="r1"><mixed-citation>Smith et al. NEJM 2019;380:1-10.</mixed-citation></ref>
            </ref-list>
          </back>
        </article>
      </pmc-articleset>`;

      const res = await parseAndPreparePmcJatsXml(xml, 'pmc9876543');
      expect(res.status).toBe('ok');
      if (res.status !== 'ok') return;

      expect(res.pmcid).toBe('PMC9876543');
      expect(res.pdfMeta.pmcid).toBe('PMC9876543');
      expect(res.pdfMeta.sha256).toMatch(/^[0-9a-f]{64}$/);

      // Conservé
      expect(res.preparedText).toContain('Double-blind RCT of 520 adults');
      expect(res.preparedText).toContain('NCT05881122');
      expect(res.preparedText).toContain('Central web-based allocation concealment');
      expect(res.preparedText).toContain('HR 0.74');
      expect(res.preparedText).toContain('Key limitation: 8% loss to follow-up');
      expect(res.preparedText).toContain('French Ministry of Health PHRC 2025');
      expect(res.preparedText).toContain('no competing financial interests');

      // Exclu
      expect(res.preparedText).not.toContain('General background literature on chronic disease burden');
      expect(res.preparedText).not.toContain('General narrative comparison with observational cohorts');
      expect(res.preparedText).not.toContain('Dr. One, Dr. Two');
      expect(res.preparedText).not.toContain('administrative assistants');
      expect(res.preparedText).not.toContain('Smith et al. NEJM 2019');

      // Mapping [Page K] -> locationLabel présent
      const labels = Object.values(res.sectionMap);
      expect(labels).toContain('Abstract');
      expect(labels.some((l) => l.includes('Methods · Randomization'))).toBe(true);
      expect(labels.some((l) => l.includes('Discussion · Strengths and Limitations'))).toBe(true);
    });

    it('conserve les derniers 35 % (min 2 paragraphes) d’une Discussion sans sous-section Limitations', async () => {
      const xml = `<pmc-articleset><article><body>
        <sec sec-type="methods"><title>Methods</title><p>${padBodySentence('Randomized methodology description', 14)}</p></sec>
        <sec sec-type="results"><title>Results</title><p>${padBodySentence('Primary outcome results data', 14)}</p></sec>
        <sec sec-type="discussion">
          <title>Discussion</title>
          <p>DISC_PARA_1 early narrative interpretation.</p>
          <p>DISC_PARA_2 comparison with previous small study.</p>
          <p>DISC_PARA_3 biological mechanism speculation.</p>
          <p>DISC_PARA_4 residual confounding and unmeasured adherence limitation.</p>
          <p>DISC_PARA_5 missing outcome data sensitivity check limitation.</p>
          <p>DISC_PARA_6 final clinical conclusion.</p>
        </sec>
      </body></article></pmc-articleset>`;

      const res = await parseAndPreparePmcJatsXml(xml, 'PMC1122334');
      expect(res.status).toBe('ok');
      if (res.status !== 'ok') return;

      // 6 paragraphes -> ceil(6 * 0.35) = 3 derniers paragraphes conservés (4, 5, 6), 1..3 coupés
      expect(res.preparedText).not.toContain('DISC_PARA_1');
      expect(res.preparedText).not.toContain('DISC_PARA_2');
      expect(res.preparedText).not.toContain('DISC_PARA_3');
      expect(res.preparedText).toContain('DISC_PARA_4');
      expect(res.preparedText).toContain('DISC_PARA_5');
      expect(res.preparedText).toContain('DISC_PARA_6');
    });
  });

  describe('2. Garde-fous PMC embargo / non-OA', () => {
    it('retourne pmc_unavailable si <body> absent, notice de restriction ou < 1 500 car. utiles', async () => {
      // 1. <body> absent
      const noBodyXml = `<pmc-articleset><article><front><article-meta><abstract><p>Abstract only</p></abstract></article-meta></front></article></pmc-articleset>`;
      const r1 = await parseAndPreparePmcJatsXml(noBodyXml, 'PMC1000001');
      expect(r1.status).toBe('pmc_unavailable');

      // 2. Commentaire de restriction éditeur
      const restrictedXml = `<pmc-articleset><article><!-- The publisher of this article does not allow downloading of the full text in XML form. --><body><sec><p>${padBodySentence('Text', 20)}</p></sec></body></article></pmc-articleset>`;
      const r2 = await parseAndPreparePmcJatsXml(restrictedXml, 'PMC1000002');
      expect(r2.status).toBe('pmc_unavailable');

      // 3. Corps < 1 500 car. non-espaces
      const shortBodyXml = `<pmc-articleset><article><body><sec><p>Short body.</p></sec><sec><p>Too short.</p></sec></body></article></pmc-articleset>`;
      const r3 = await parseAndPreparePmcJatsXml(shortBodyXml, 'PMC1000003');
      expect(r3.status).toBe('pmc_unavailable');

      // 4. fetchAndExtractPmcXml sur XML embargoed -> pmc_unavailable et 0 appel OpenAI
      const fetchSpy = vi.fn(async () => new Response(restrictedXml, { status: 200 }));
      vi.stubGlobal('fetch', fetchSpy);
      const fetched = await fetchAndExtractPmcXml('PMC1000002');
      expect(fetched.status).toBe('pmc_unavailable');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('3. Tableaux <graphic> sans <table> et plafonds 4 000 / 12 000 car.', () => {
    it('détecte les tableaux images (marqueur + imageOnlyTableCount) et applique les plafonds 4k / 12k', async () => {
      const makeLargeRows = (prefix: string, rowCount: number) =>
        Array.from(
          { length: rowCount },
          (_, i) => `<tr><td>${prefix} Subgroup Row ${i + 1}</td><td>${100 + i} (45.2%)</td><td>HR 0.${70 + (i % 20)} (0.55-0.95)</td></tr>`
        ).join('');

      const xml = `<pmc-articleset><article><body>
        <sec sec-type="methods"><title>Methods</title><p>${padBodySentence('Detailed trial methods', 14)}</p></sec>
        <sec sec-type="results">
          <title>Results</title>
          <p>${padBodySentence('Detailed trial results', 14)}</p>
          <table-wrap id="T1">
            <label>Table 1</label>
            <caption><title>Huge subgroup cohort table</title></caption>
            <table>
              <thead><tr><th>Subgroup</th><th>Events</th><th>Hazard Ratio</th></tr></thead>
              <tbody>${makeLargeRows('T1', 90)}</tbody>
            </table>
          </table-wrap>
          <table-wrap id="T2">
            <label>Table 2</label>
            <caption><title>Baseline characteristics image</title></caption>
            <graphic xlink:href="table2.jpg" />
          </table-wrap>
          <table-wrap id="T3">
            <label>Table 3</label>
            <caption><title>Large secondary endpoints A</title></caption>
            <table>
              <thead><tr><th>Endpoint</th><th>Arm A</th><th>Arm B</th></tr></thead>
              <tbody>${makeLargeRows('T3', 90)}</tbody>
            </table>
          </table-wrap>
          <table-wrap id="T4">
            <label>Table 4</label>
            <caption><title>Large secondary endpoints B</title></caption>
            <table>
              <thead><tr><th>Endpoint</th><th>Arm A</th><th>Arm B</th></tr></thead>
              <tbody>${makeLargeRows('T4', 90)}</tbody>
            </table>
          </table-wrap>
          <table-wrap id="T5">
            <label>Table 5</label>
            <caption><title>Overflow table beyond 12k cumulative cap</title></caption>
            <table>
              <thead><tr><th>Overflow</th><th>Col1</th><th>Col2</th></tr></thead>
              <tbody>${makeLargeRows('T5', 90)}</tbody>
            </table>
          </table-wrap>
          <table-wrap id="T6">
            <label>Table 6</label>
            <caption><title>Second overflow table omitted by cumulative cap</title></caption>
            <table>
              <thead><tr><th>Overflow2</th><th>Col1</th><th>Col2</th></tr></thead>
              <tbody>${makeLargeRows('T6', 90)}</tbody>
            </table>
          </table-wrap>
        </sec>
      </body></article></pmc-articleset>`;

      const res = await parseAndPreparePmcJatsXml(xml, 'PMC5556667');
      expect(res.status).toBe('ok');
      if (res.status !== 'ok') return;

      // Tableau image détecté
      expect(res.imageOnlyTableCount).toBe(1);
      expect(res.pdfMeta.imageOnlyTableCount).toBe(1);
      expect(res.preparedText).toContain('image non extractible en XML');
      expect(res.preparedText).toContain('Baseline characteristics image');

      // Table 1 tronquée avec <thead> conservé et longueur <= PMC_MAX_SINGLE_TABLE_CHARS
      expect(res.preparedText).toContain('Subgroup | Events | Hazard Ratio');
      expect(res.preparedText).toContain('[Tableau tronqué —');
      expect(res.pdfMeta.truncated).toBe(true);

      // Plafond cumulé 12 000 car. respecté (T5 omise ou tronquée)
      const tableBlocks = res.preparedText
        .split('\n\n')
        .filter((b) => /\nResults · Table \d\n/.test(b));
      const structuredTableChars = tableBlocks
        .filter((b) => !b.includes('image non extractible'))
        .reduce((acc, b) => acc + b.length, 0);
      expect(structuredTableChars).toBeLessThanOrEqual(PMC_MAX_TOTAL_TABLES_CHARS + 500);
      expect(res.preparedText).toContain(`plafond cumulé des tableaux (${PMC_MAX_TOTAL_TABLES_CHARS} car.)`);

      // Chaque bloc individuel de tableau reste borné autour de PMC_MAX_SINGLE_TABLE_CHARS
      for (const blk of tableBlocks) {
        expect(blk.length).toBeLessThanOrEqual(PMC_MAX_SINGLE_TABLE_CHARS + 120);
      }
    });
  });

  describe('4. Mapping [Page K] -> locationLabel, dédup sha256 & précédence fulltext_pdf > fulltext_pmc > abstract', () => {
    const article = {
      id: 'pmid:45000001',
      pmid: '45000001',
      identifiers: { pmid: '45000001', pmcid: 'PMC4500001' },
      title: 'Multicenter RCT on Statins',
      abstract: 'Double-blind randomized controlled trial.',
      publicationTypes: ['Randomized Controlled Trial']
    };
    const sectionMap: Record<number, string> = {
      1: 'Abstract',
      2: 'Methods · Randomization',
      3: 'Results · Table 1',
      5: 'Funding, COI & Trial Registration'
    };
    const pmcMeta: StudyPdfMetadata = {
      fileName: 'PMC4500001.xml',
      pageCount: 4,
      sha256: 'ab12cd34'.repeat(8),
      charCount: 15_000,
      truncated: false,
      extractedAt: '2026-12-23T15:00:00.000Z',
      pmcid: 'PMC4500001'
    };

    it('résout page -> locationLabel (page: null) sur SQ & Matrice, court-circuite sur sha256 et respecte fulltext_pdf > fulltext_pmc > abstract', async () => {
      const fetchSpy = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { role?: string };
        const isMatrix = body.role === 'extract_study_data';
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify(isMatrix ? makeMatrixPayload(3) : makeRob2FullTextPayload(2))
              }
            }
          ]
        });
      });
      vi.stubGlobal('fetch', fetchSpy);

      // 1. Premier passage PMC XML -> 2 appels (RoB + Matrice) + locationLabel résolu + page === null
      const pmcRun1 = await runFullTextPdfAnalysisBatch([
        {
          article,
          preparedPdfText: '[Page 2]\nMethods · Randomization\nCentral allocation.',
          pdfMeta: pmcMeta,
          sourceType: 'fulltext_pmc',
          sectionMap
        }
      ]);

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const pmcEval = pmcRun1.evaluations.get('pmid:45000001');
      expect(pmcEval?.sourceType).toBe('fulltext_pmc');
      expect(pmcEval?.signalingQuestions?.[0]?.page).toBeNull();
      expect(pmcEval?.signalingQuestions?.[0]?.locationLabel).toBe('Methods · Randomization');
      expect(pmcEval?.extractedData?.pages?.primaryOutcomeResult).toBeNull();
      expect(pmcEval?.extractedData?.sectionLabels?.primaryOutcomeResult).toBe('Results · Table 1');
      expect(pmcEval?.extractedData?.sectionLabels?.fundingAndCoi).toBe('Funding, COI & Trial Registration');

      // 2. Re-run même sha256 PMC -> 0 appel LLM
      fetchSpy.mockClear();
      const pmcRun2 = await runFullTextPdfAnalysisBatch([
        {
          article,
          preparedPdfText: '[Page 2]\nMethods · Randomization\nCentral allocation.',
          pdfMeta: pmcMeta,
          existingEvaluation: pmcEval,
          sourceType: 'fulltext_pmc',
          sectionMap
        }
      ]);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(pmcRun2.skippedFromCacheCount).toBe(1);

      // 3. Précédence : abstract n'écrase JAMAIS fulltext_pmc
      const abstractEval: Rob2ArticleEvaluation = {
        recordId: 'pmid:45000001',
        pmid: '45000001',
        d1: 'moderate',
        d2: 'moderate',
        d3: 'moderate',
        d4: 'moderate',
        d5: 'moderate',
        overall: 'moderate',
        studyDesign: 'rct',
        sourceType: 'abstract'
      };
      expect(mergeRobEvaluationWithPrecedence(pmcEval, abstractEval).sourceType).toBe('fulltext_pmc');
      expect(mergeRobEvaluationWithPrecedence(abstractEval, pmcEval!).sourceType).toBe('fulltext_pmc');

      // 4. Un PDF manuel remplace toujours un fulltext_pmc même sans forceReanalyze
      const pdfMeta: StudyPdfMetadata = {
        fileName: 'statins.pdf',
        pageCount: 10,
        sha256: 'ff99ee88'.repeat(8),
        charCount: 22_000,
        truncated: false,
        extractedAt: '2026-12-23T15:10:00.000Z'
      };
      const pdfUpgrade = await runFullTextPdfAnalysisBatch([
        {
          article,
          preparedPdfText: '[Page 2]\nPDF text content.',
          pdfMeta,
          existingEvaluation: pmcEval,
          sourceType: 'fulltext_pdf'
        }
      ]);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const pdfEval = pdfUpgrade.evaluations.get('pmid:45000001');
      expect(pdfEval?.sourceType).toBe('fulltext_pdf');
      expect(pdfEval?.signalingQuestions?.[0]?.page).toBe(2);

      // 5. Un PMC XML ne rétrograde JAMAIS un fulltext_pdf existant (0 appel LLM)
      fetchSpy.mockClear();
      const pmcDowngradeAttempt = await runFullTextPdfAnalysisBatch([
        {
          article,
          preparedPdfText: '[Page 2]\nMethods',
          pdfMeta: pmcMeta,
          existingEvaluation: pdfEval,
          sourceType: 'fulltext_pmc',
          sectionMap
        }
      ]);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(pmcDowngradeAttempt.evaluations.get('pmid:45000001')?.sourceType).toBe('fulltext_pdf');
      expect(mergeRobEvaluationWithPrecedence(pdfEval, pmcEval!).sourceType).toBe('fulltext_pdf');
    });
  });

  describe('5. Durcissement pdfTextExtractor.ts (cap annexes 9k, purge bruit, coupe Intro safe, Discussion intacte)', () => {
    it('plafonne les annexes tardives à 9 000 car., purge numéros de ligne/watermarks, coupe Intro avec préservation NCT et laisse Discussion intacte', () => {
      const pages: PdfPageText[] = [
        {
          pageNumber: 1,
          text: [
            'Downloaded from https://nejm.org on December 23, 2026',
            'Copyright © 2026 Massachusetts Medical Society. All rights reserved.',
            '1',
            '2',
            'Title: Primary Care Hypertension Trial',
            'Abstract: 800 patients randomized 1:1.',
            'Introduction',
            'General epidemiological context of hypertension in Europe.....1234',
            'The trial protocol was prospectively registered under NCT06112233 prior to enrollment.',
            'More historical background that can safely be pruned.'
          ].join('\n')
        },
        {
          pageNumber: 2,
          text: [
            'Licensed to Hospital University Library',
            '15',
            'Methods',
            'Central block randomization with double-blind masking and ITT analysis.'
          ].join('\n')
        },
        {
          pageNumber: 3,
          text: [
            'Results',
            'Systolic BP reduced by -8.4 mmHg (95% CI -10.2 to -6.6, p<0.001).',
            'Discussion',
            'DISCUSSION_PARAGRAPH_1 full discussion text must stay completely intact on raw PDFs.',
            'DISCUSSION_PARAGRAPH_2 potential residual bias and adherence discussion kept verbatim.'
          ].join('\n')
        },
        ...Array.from({ length: 8 }, (_, idx) => ({
          pageNumber: 4 + idx,
          text: `Supplementary eTable ${idx + 1}\n` + `Appendix row detail ${idx + 1} `.repeat(120)
        }))
      ];

      const prepared = cleanAndPreparePdfTextForLlm(pages, 60_000);

      // Bruit pdfjs-dist purgé
      expect(prepared.text).not.toContain('Downloaded from https://nejm.org');
      expect(prepared.text).not.toContain('Copyright © 2026');
      expect(prepared.text).not.toContain('Licensed to Hospital');
      expect(prepared.text).not.toMatch(/(?:^|\n)\d{1,4}(?:\n|$)/);
      expect(prepared.text).not.toContain('.....');

      // Introduction coupée sauf mention registre NCT06112233
      expect(prepared.text).not.toContain('General epidemiological context');
      expect(prepared.text).not.toContain('More historical background');
      expect(prepared.text).toContain('NCT06112233');

      // Methods, Results et Discussion 100 % intacts sur PDF brut
      expect(prepared.text).toContain('Central block randomization');
      expect(prepared.text).toContain('Systolic BP reduced by -8.4 mmHg');
      expect(prepared.text).toContain('DISCUSSION_PARAGRAPH_1');
      expect(prepared.text).toContain('DISCUSSION_PARAGRAPH_2');

      // Cap annexes tardives <= 9 000 car.
      expect(prepared.truncated).toBe(true);
      const appendixPages = prepared.text
        .split('\n\n')
        .filter((blk) => blk.includes('Supplementary eTable'));
      const appendixChars = appendixPages.reduce((acc, blk) => acc + blk.length, 0);
      expect(appendixChars).toBeLessThanOrEqual(MAX_LATE_APPENDIX_CHARS + 50);
    });

    it('ne coupe PAS Introduction si aucun titre Methods n’est détecté (fallback intégral)', () => {
      const pages: PdfPageText[] = [
        {
          pageNumber: 1,
          text: 'Introduction\nImportant clinical letter describing 120 randomized patients directly without Methods heading.'
        },
        {
          pageNumber: 2,
          text: 'Findings\nPrimary endpoint improved significantly.'
        }
      ];
      const prepared = cleanAndPreparePdfTextForLlm(pages, 60_000);
      expect(prepared.text).toContain('Important clinical letter describing 120 randomized patients');
    });
  });

  describe('6. resolveMissingPmcIds, capture pmcid PubMed XML, dédup & non-régression exports/PRISMA', () => {
    it('extrait IdType="pmc" dans parsePubMedXml, le préserve en déduplication et résout en lots via resolveMissingPmcIds', async () => {
      const pubmedXml = `<PubmedArticleSet>
        <PubmedArticle>
          <MedlineCitation><PMID>39111111</PMID><Article><ArticleTitle>Trial with PMC</ArticleTitle></Article></MedlineCitation>
          <PubmedData><ArticleIdList><ArticleId IdType="doi">10.1000/test-pmc</ArticleId><ArticleId IdType="pmc">PMC9012345</ArticleId></ArticleIdList></PubmedData>
        </PubmedArticle>
      </PubmedArticleSet>`;

      const parsed = parsePubMedEfetchXml(pubmedXml);
      expect(parsed).toHaveLength(1);
      expect(parsed[0].pmcid).toBe('PMC9012345');

      const canonical = normalizePubMedToCanonical(parsed[0]);
      expect(canonical.identifiers.pmcid).toBe('PMC9012345');

      // Déduplication préserve pmcid
      const dupWithoutPmc = {
        ...canonical,
        identifiers: { pmid: '39111111', doi: '10.1000/test-pmc' }
      };
      const merged = deduplicateAndMergeCorpus([dupWithoutPmc], [canonical], []);
      expect(merged.records).toHaveLength(1);
      expect(merged.records[0].identifiers.pmcid).toBe('PMC9012345');

      // resolveMissingPmcIds (batch esummary.fcgi)
      const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const combined = `${String(input)} ${String(init?.body ?? '')}`;
        expect(combined).toContain('esummary.fcgi');
        expect(combined).toContain('db=pubmed');
        return jsonResponse({
          result: {
            uids: ['39222222', '39333333'],
            '39222222': {
              articleids: [
                { idtype: 'pubmed', value: '39222222' },
                { idtype: 'pmc', value: 'PMC7788990' }
              ]
            },
            '39333333': {
              articleids: [{ idtype: 'pubmed', value: '39333333' }]
            }
          }
        });
      });
      vi.stubGlobal('fetch', fetchSpy);

      const resolved = await resolveMissingPmcIds(['39222222', '39333333', '39222222']);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(resolved).toEqual({ '39222222': 'PMC7788990' });
    });

    it('préserve les 15 col. CSV / 8 col. Markdown, libelle PMC XML dans CSV étendu et ne régresse pas prismaReport quand pmcCount === 0', () => {
      const art = normalizePubMedToCanonical({
        pmid: '39444444',
        pmcid: 'PMC3944444',
        title: 'RCT Statins vs Placebo',
        authors: 'Martin A',
        source: 'BMJ',
        pubDate: '2025',
        abstract: 'Randomized double-blind trial.',
        publicationTypes: ['Randomized Controlled Trial']
      });
      const includedArt = { ...art, status: 'included' as const };

      const pdfOnlyRob: Rob2ArticleEvaluation = {
        recordId: includedArt.id,
        pmid: includedArt.pmid,
        d1: 'low',
        d2: 'low',
        d3: 'low',
        d4: 'low',
        d5: 'low',
        overall: 'low',
        studyDesign: 'rct',
        tool: 'rob2',
        sourceType: 'fulltext_pdf',
        extractedData: makeMatrixPayload(3)
      };

      const pmcRob: Rob2ArticleEvaluation = {
        ...pdfOnlyRob,
        sourceType: 'fulltext_pmc'
      };

      const rowsPmc = buildReadingMatrixRows([includedArt], { [includedArt.id]: pmcRob }, 'fr');
      const stdCsvLines = exportReadingMatrixCsv(rowsPmc, 'fr').replace(/^\uFEFF/, '').split('\r\n');
      expect(stdCsvLines[0].split(',')).toHaveLength(15);

      const mdLines = exportReadingMatrixMarkdown(rowsPmc, 'fr').split('\n');
      const mdHeaderCols = mdLines[0].split('|').filter((c) => c.trim().length > 0);
      expect(mdHeaderCols).toHaveLength(8);

      const extCsvFr = exportExtendedReadingMatrixCsv(rowsPmc, 'fr');
      expect(extCsvFr).toContain('Texte intégral (PMC XML)');
      const extCsvEn = exportExtendedReadingMatrixCsv(rowsPmc, 'en');
      expect(extCsvEn).toContain('Full-text (PMC XML)');

      const baseStats = {
        identifiedTotal: 100,
        pubmedCount: 100,
        embaseCount: 0,
        duplicatesRemoved: 0,
        screened: 100,
        excludedScreening: 99,
        fullTextAssessed: 1,
        excludedFullText: 0,
        includedFinal: 1
      };
      const baseContext = {
        pico: { p: 'Adultes', i: 'Statines', c: 'Placebo', o: 'Mortalité' },
        locale: 'fr' as const
      };

      const reportPdfOnly = generatePrismaReportText('"Statins"[Mesh]', baseStats, {
        ...baseContext,
        robEvaluations: { [includedArt.id]: pdfOnlyRob }
      });
      expect(reportPdfOnly).toContain('sur texte intégral PDF');
      expect(reportPdfOnly).not.toContain('PubMed Central Open Access');

      const reportWithPmc = generatePrismaReportText('"Statins"[Mesh]', baseStats, {
        ...baseContext,
        robEvaluations: { [includedArt.id]: pmcRob }
      });
      expect(reportWithPmc).toContain('PubMed Central Open Access (JATS XML)');
    });
  });

  describe('7. Polish v4.1a — En-tête Markdown dynamique, statut résumé seul, ROBINS-I adaptée & cohérence PRISMA D/E', () => {
    it('adapte l’en-tête RoB du tableau Markdown (RoB 2, ROBINS-I, Grille mixte, Pré-repérage) et marque les études résumé seul en attente de texte intégral (FR & EN)', () => {
      const rctArt = {
        ...normalizePubMedToCanonical({
          pmid: '46000001',
          title: 'RCT Trial A',
          authors: 'Dupont A',
          source: 'BMJ',
          pubDate: '2025',
          abstract: 'Double-blind RCT.',
          publicationTypes: ['Randomized Controlled Trial']
        }),
        status: 'included' as const
      };
      const obsArt = {
        ...normalizePubMedToCanonical({
          pmid: '46000002',
          title: 'Cohort Study B',
          authors: 'Lazarus B',
          source: 'JAMA Intern Med',
          pubDate: '2016',
          abstract: 'Prospective cohort study.',
          publicationTypes: ['Observational Study']
        }),
        status: 'included' as const
      };
      const abstractArt = {
        ...normalizePubMedToCanonical({
          pmid: '46000003',
          title: 'Abstract-only Cohort C',
          authors: 'Durand C',
          source: 'Lancet',
          pubDate: '2024',
          abstract: 'Observational cohort abstract only.',
          publicationTypes: ['Observational Study']
        }),
        status: 'included' as const
      };

      const rob2Eval: Rob2ArticleEvaluation = {
        recordId: rctArt.id,
        pmid: rctArt.pmid,
        tool: 'rob2',
        sourceType: 'fulltext_pmc',
        studyDesign: 'rct',
        d1: 'low',
        d2: 'low',
        d3: 'moderate',
        d4: 'low',
        d5: 'low',
        overall: 'moderate'
      };
      const robinsEval: Rob2ArticleEvaluation = {
        recordId: obsArt.id,
        pmid: obsArt.pmid,
        tool: 'robins_i',
        sourceType: 'fulltext_pdf',
        studyDesign: 'observational',
        d1: 'high',
        d2: 'low',
        d3: 'low',
        d4: 'low',
        d5: 'moderate',
        overall: 'high',
        robinsI: {
          d1: 'serious',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'moderate',
          d6: 'moderate',
          d7: 'low',
          overall: 'serious'
        }
      };
      const abstractEval: Rob2ArticleEvaluation = {
        recordId: abstractArt.id,
        pmid: abstractArt.pmid,
        tool: 'robins_i',
        sourceType: 'abstract',
        studyDesign: 'observational',
        d1: 'moderate',
        d2: 'moderate',
        d3: 'moderate',
        d4: 'moderate',
        d5: 'moderate',
        overall: 'moderate'
      };

      // 1. Uniquement RoB 2 plein texte -> RoB (RoB 2)
      const mdRob2 = exportReadingMatrixMarkdown(
        buildReadingMatrixRows([rctArt], { [rctArt.id]: rob2Eval }, 'fr'),
        'fr'
      );
      expect(mdRob2).toContain('| RoB (RoB 2) | Risque de biais |');
      expect(mdRob2).toContain('| Modéré |');
      expect(mdRob2).not.toContain('En attente (pré-repérage');

      // 2. Uniquement ROBINS-I plein texte (+ étude résumé seul) -> RoB (ROBINS-I) + statut explicite en attente
      const rowsRobinsPlusAbstractFr = buildReadingMatrixRows(
        [obsArt, abstractArt],
        { [obsArt.id]: robinsEval, [abstractArt.id]: abstractEval },
        'fr'
      );
      const mdRobinsFr = exportReadingMatrixMarkdown(rowsRobinsPlusAbstractFr, 'fr');
      expect(mdRobinsFr).toContain('| RoB (ROBINS-I) | Risque de biais |');
      expect(mdRobinsFr).toContain('| Sérieux |');
      expect(mdRobinsFr).toContain('| En attente (pré-repérage : Modéré) |');

      const rowsRobinsPlusAbstractEn = buildReadingMatrixRows(
        [obsArt, abstractArt],
        { [obsArt.id]: robinsEval, [abstractArt.id]: abstractEval },
        'en'
      );
      const mdRobinsEn = exportReadingMatrixMarkdown(rowsRobinsPlusAbstractEn, 'en');
      expect(mdRobinsEn).toContain('| RoB (ROBINS-I) | Risk of bias |');
      expect(mdRobinsEn).toContain('| Pending full-text (screening: Moderate) |');

      // 3. Mixte RoB 2 + ROBINS-I -> RoB (Grille) / RoB (Checklist)
      const mdMixedFr = exportReadingMatrixMarkdown(
        buildReadingMatrixRows([rctArt, obsArt], { [rctArt.id]: rob2Eval, [obsArt.id]: robinsEval }, 'fr'),
        'fr'
      );
      expect(mdMixedFr).toContain('| RoB (Grille) | Risque de biais |');

      const mdMixedEn = exportReadingMatrixMarkdown(
        buildReadingMatrixRows([rctArt, obsArt], { [rctArt.id]: rob2Eval, [obsArt.id]: robinsEval }, 'en'),
        'en'
      );
      expect(mdMixedEn).toContain('| RoB (Checklist) | Risk of bias |');

      // 4. Uniquement résumé seul -> Pré-repérage RoB (D1–D5) / RoB pre-screening (D1–D5)
      const mdAbsFr = exportReadingMatrixMarkdown(
        buildReadingMatrixRows([abstractArt], { [abstractArt.id]: abstractEval }, 'fr'),
        'fr'
      );
      expect(mdAbsFr).toContain('| Pré-repérage RoB (D1–D5) | Risque de biais |');
      expect(mdAbsFr).toContain('| En attente (pré-repérage : Modéré) |');

      const mdAbsEn = exportReadingMatrixMarkdown(
        buildReadingMatrixRows([abstractArt], { [abstractArt.id]: abstractEval }, 'en'),
        'en'
      );
      expect(mdAbsEn).toContain('| RoB pre-screening (D1–D5) | Risk of bias |');
      expect(mdAbsEn).toContain('| Pending full-text (screening: Moderate) |');
    });

    it('garantit la cohérence PRISMA Section D vs Section E sur adjudication partielle (6 plein texte + 2 résumé seul sur 8) et conserve 0 % / 100 % plein texte', () => {
      const makeStats = (includedFinal: number, pendingFullText = 1) => ({
        identifiedTotal: 200,
        pubmedCount: 200,
        embaseCount: 0,
        duplicatesRemoved: 0,
        screened: 200,
        excludedScreening: 191,
        fullTextAssessed: includedFinal + pendingFullText,
        pendingFullText,
        excludedFullText: 0,
        includedFinal
      });

      const makeRob = (id: string, sourceType: 'fulltext_pdf' | 'fulltext_pmc' | 'abstract'): Rob2ArticleEvaluation => ({
        recordId: id,
        pmid: id,
        tool: 'robins_i',
        sourceType,
        studyDesign: 'observational',
        d1: 'moderate',
        d2: 'low',
        d3: 'low',
        d4: 'low',
        d5: 'low',
        overall: 'moderate'
      });

      // Cas 1 : Adjudication partielle (6 plein texte : 4 PDF + 2 PMC, et 2 résumé seul sur 8 retenues)
      const partialRobMap: Record<string, Rob2ArticleEvaluation> = {
        '1': makeRob('1', 'fulltext_pdf'),
        '2': makeRob('2', 'fulltext_pdf'),
        '3': makeRob('3', 'fulltext_pdf'),
        '4': makeRob('4', 'fulltext_pdf'),
        '5': makeRob('5', 'fulltext_pmc'),
        '6': makeRob('6', 'fulltext_pmc'),
        '7': makeRob('7', 'abstract'),
        '8': makeRob('8', 'abstract')
      };

      const partialFr = generatePrismaReportText('"PPI"[Mesh]', makeStats(8, 1), {
        pico: { p: 'Adultes', i: 'IPP', c: 'Anti-H2', o: 'MRC' },
        locale: 'fr',
        robEvaluations: partialRobMap
      });
      // Plus de contradiction « 8 références présélectionnées avant lecture intégrale »
      expect(partialFr).not.toContain('8 références présélectionnées sur titre/résumé avant lecture intégrale');
      expect(partialFr).toContain('6 étude(s) déjà évaluée(s) sur texte intégral (PDF / PMC Open Access)');
      expect(partialFr).toContain('2 étude(s) présélectionnée(s) en attente d\'évaluation sur texte intégral (résumé seul)');
      expect(partialFr).toContain('8 études retenues à ce stade (6 évaluées sur texte intégral ; 2 présélectionnées sur résumé en attente de texte intégral)');
      expect(partialFr).toContain('grille adaptée de ROBINS-I (7 domaines · 17 questions de signalisation clés');

      const partialEn = generatePrismaReportText('"PPI"[Mesh]', makeStats(8, 1), {
        pico: { p: 'Adults', i: 'PPI', c: 'H2RA', o: 'CKD' },
        locale: 'en',
        robEvaluations: partialRobMap
      });
      expect(partialEn).not.toContain('8 records preselected on title/abstract prior to full-text reading');
      expect(partialEn).toContain('6 study(ies) already appraised on full text (PDF / PMC Open Access)');
      expect(partialEn).toContain('2 preselected study(ies) awaiting full-text appraisal (abstract only)');
      expect(partialEn).toContain('adapted ROBINS-I checklist (7 domains · 17 key signaling questions');

      // Cas 2 : 0 % plein texte -> wording historique strictement intact
      const zeroFullTextFr = generatePrismaReportText('"PPI"[Mesh]', makeStats(8, 1), {
        pico: { p: 'Adultes', i: 'IPP', c: 'Anti-H2', o: 'MRC' },
        locale: 'fr',
        robEvaluations: { '1': makeRob('1', 'abstract') }
      });
      expect(zeroFullTextFr).toContain('8 références présélectionnées sur titre/résumé avant lecture intégrale');

      // Cas 3 : 100 % plein texte (2 sur 2) -> Inclusion finale sans mention "en attente"
      const completeFullTextFr = generatePrismaReportText('"PPI"[Mesh]', makeStats(2, 0), {
        pico: { p: 'Adultes', i: 'IPP', c: 'Anti-H2', o: 'MRC' },
        locale: 'fr',
        robEvaluations: {
          '1': makeRob('1', 'fulltext_pdf'),
          '2': makeRob('2', 'fulltext_pmc')
        }
      });
      expect(completeFullTextFr).toContain('5. Inclusion finale :');
      expect(completeFullTextFr).toContain('2 études incluses dans la revue systématique');
      expect(completeFullTextFr).not.toContain('présélectionnées sur titre/résumé avant lecture intégrale');
    });
  });
});
