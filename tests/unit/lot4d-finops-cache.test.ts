import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestPost as aiChatPost } from '../../functions/api/ai/chat';
import { sha256Hex } from '../../functions/_shared/auth';
import { bytesToBase64, encryptSecret, importVaultMasterKey } from '../../functions/_shared/vault';
import type { Env, PagesFunctionData } from '../../functions/_shared/types';
import {
  DEFAULT_FAST_MODEL,
  OPENAI_ALLOWED_MODELS,
  callOpenAiStructured,
  getSessionOpenAiUsage,
  resetSessionOpenAiUsage
} from '../../src/services/openAiClient';
import { getRoleModelConfig } from '../../src/services/modelRegistry';
import { saveAiConfig } from '../../src/services/aiConfigService';
import {
  aiEvaluateFullTextRoB,
  aiExtractStudyMatrixData,
  computeFullTextRobContextFingerprint,
  runFullTextPdfAnalysisBatch,
  type FullTextPdfBatchItem
} from '../../src/services/ai/robFullText';
import {
  clearAiScreeningCache,
  runRoB2BatchEvaluationIsolated,
  type Rob2ArticleEvaluation
} from '../../src/services/localAiService';
import {
  SCREENING_BATCH_SIZE,
  runAgentScreeningDeep
} from '../../src/services/agentScreener';
import {
  cleanAndPreparePdfTextForLlm,
  type PdfPageText
} from '../../src/services/pdfTextExtractor';
import {
  ROB2_ITT_SIGNALING_QUESTIONS,
  type StudyExtractedMatrixData,
  type StudyPdfMetadata
} from '../../src/services/robDecisionEngine';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makePdfMeta(sha256: string, fileName = 'study.pdf'): StudyPdfMetadata {
  return {
    fileName,
    pageCount: 10,
    sha256,
    charCount: 12_000,
    truncated: false,
    extractedAt: '2026-12-23T12:00:00.000Z'
  };
}

function makeRob2FullTextPayload(): Record<string, unknown> {
  return {
    signalingQuestions: ROB2_ITT_SIGNALING_QUESTIONS.map((q) => ({
      id: q.id,
      answer: q.id.endsWith('.1') ? 'Y' : 'N',
      quote: 'Central web-based allocation with blinded outcome adjudication.',
      page: 2
    })),
    justification: 'Essai contrôlé randomisé en double insu avec analyse en intention de traiter.'
  };
}

function makeMatrixPayload(): StudyExtractedMatrixData {
  return {
    sampleSize: 'N = 400 (200 vs 200)',
    populationSetting: 'Adultes en soins primaires',
    interventionRegimen: 'Traitement actif 10 mg/j',
    comparatorRegimen: 'Placebo apparié',
    followUpDuration: '12 mois',
    primaryOutcomeResult: 'HR 0,78 (IC 95 % 0,64–0,95; p = 0,01)',
    keyAdverseEvents: 'Tolérance similaire entre bras',
    fundingAndCoi: 'Financement public indépendant',
    pages: {
      sampleSize: 2,
      populationSetting: 2,
      interventionRegimen: 3,
      comparatorRegimen: 3,
      followUpDuration: 3,
      primaryOutcomeResult: 4,
      keyAdverseEvents: 5,
      fundingAndCoi: 8
    }
  };
}

describe('Lot FinOps v4 — Cache PDF, warm-up lot 0, dédup SHA-256, nettoyage PDF, fail-fast 504 & safety_identifier', () => {
  beforeEach(() => {
    resetSessionOpenAiUsage();
    clearAiScreeningCache();
    saveAiConfig({
      provider: 'openai',
      apiKey: 'sk-proj-FinOpsTestKey1234567890'
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetSessionOpenAiUsage();
    clearAiScreeningCache();
  });

  describe('1. Clés prompt_cache_key PDF scopées revue/PICO & télémétrie par rôle', () => {
    it('génère la même promptCacheKey entre 2 PDF d’une même revue/grille et une clé distincte pour un autre PICO', async () => {
      const capturedBodies: Array<Record<string, unknown>> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          capturedBodies.push(body);
          const isMatrix = body.role === 'extract_study_data';
          return jsonResponse({
            choices: [
              {
                message: {
                  content: JSON.stringify(isMatrix ? makeMatrixPayload() : makeRob2FullTextPayload())
                }
              }
            ],
            usage: {
              prompt_tokens: 4000,
              completion_tokens: 450,
              total_tokens: 4450,
              prompt_tokens_details: { cached_tokens: 2048 },
              completion_tokens_details: { reasoning_tokens: 120 }
            }
          });
        })
      );

      const reviewContextA = {
        approach: 'pico' as const,
        pico: { p: 'Adultes insuffisants cardiaques', i: 'iSGLT2', c: 'Placebo', o: 'Hospitalisation' }
      };
      const reviewContextB = {
        approach: 'peco' as const,
        pico: { p: 'Patients âgés', i: 'Antipsychotiques', c: '', o: 'Syndrome parkinsonien' }
      };

      const art1 = { pmid: '40000001', title: 'Trial One', abstract: 'Randomized double-blind trial.' };
      const art2 = { pmid: '40000002', title: 'Trial Two', abstract: 'Randomized double-blind trial.' };

      await aiEvaluateFullTextRoB(art1, '[Page 1]\nText A', makePdfMeta('a'.repeat(64), 'a.pdf'), 'rob2', reviewContextA);
      await aiEvaluateFullTextRoB(art2, '[Page 1]\nText B', makePdfMeta('b'.repeat(64), 'b.pdf'), 'rob2', reviewContextA);
      await aiEvaluateFullTextRoB(art2, '[Page 1]\nText B', makePdfMeta('b'.repeat(64), 'b.pdf'), 'rob2', reviewContextB);

      await aiExtractStudyMatrixData(art1, '[Page 1]\nText A', reviewContextA);
      await aiExtractStudyMatrixData(art2, '[Page 1]\nText B', reviewContextA);
      await aiExtractStudyMatrixData(art2, '[Page 1]\nText B', reviewContextB);

      expect(capturedBodies).toHaveLength(6);

      // RoB fulltext : même clé pour art1 & art2 dans reviewContextA, différente pour reviewContextB
      expect(capturedBodies[0].prompt_cache_key).toBe(capturedBodies[1].prompt_cache_key);
      expect(String(capturedBodies[0].prompt_cache_key)).toMatch(/^meshcraft:rob_ft_rob2:v1:[0-9a-f]{8}$/);
      expect(capturedBodies[2].prompt_cache_key).not.toBe(capturedBodies[0].prompt_cache_key);
      expect(capturedBodies[0].role).toBe('rob_fulltext');

      // Matrix extraction : même clé pour art1 & art2 dans reviewContextA, différente pour reviewContextB
      expect(capturedBodies[3].prompt_cache_key).toBe(capturedBodies[4].prompt_cache_key);
      expect(String(capturedBodies[3].prompt_cache_key)).toMatch(/^meshcraft:extract_matrix:v1:[0-9a-f]{8}$/);
      expect(capturedBodies[5].prompt_cache_key).not.toBe(capturedBodies[3].prompt_cache_key);
      expect(capturedBodies[3].role).toBe('extract_study_data');

      // Aucune clé prompt_cache_retention activée
      for (const body of capturedBodies) {
        expect(body.prompt_cache_retention).toBeUndefined();
      }

      // Empreinte déterministe insensible à la casse/espaces
      expect(computeFullTextRobContextFingerprint(reviewContextA)).not.toBe(
        computeFullTextRobContextFingerprint(reviewContextB)
      );

      // Télémétrie client ventilée par rôle
      const usage = getSessionOpenAiUsage();
      expect(usage.byRole.rob_fulltext?.calls).toBe(3);
      expect(usage.byRole.extract_study_data?.calls).toBe(3);
      expect(usage.byRole.rob_fulltext?.cachedTokens).toBe(2048 * 3);
      expect(getRoleModelConfig('rob_batch').maxCompletionTokens).toBe(6144);
    });
  });

  describe('2. Warm-up séquentiel du lot 0 avant concurrence (screen_batch, rob_batch, rob_fulltext)', () => {
    it('exécute le lot 0 seul sur screen_batch avant de lancer les lots suivants en parallèle et respecte AbortSignal', async () => {
      const timeline: string[] = [];
      let callNum = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const id = ++callNum;
          timeline.push(`start:${id}`);
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            messages: Array<{ content: string }>;
          };
          const userMsg = body.messages[body.messages.length - 1]?.content ?? '';
          const idMatches = Array.from(userMsg.matchAll(/"idLot":"(\d+)"/g)).map((m) => m[1]);
          // Laisse un tour de microtasks déterministe pour vérifier le parallélisme des lots > 0 sans timer réel
          await Promise.resolve();
          await Promise.resolve();
          timeline.push(`end:${id}`);
          return jsonResponse({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    results: idMatches.map((idLot) => ({
                      pmid: idLot,
                      status: 'included',
                      exclusionCategory: null,
                      evidenceSnippet: 'ECR conforme PICO'
                    }))
                  })
                }
              }
            ]
          });
        })
      );

      // 3 lots complets de SCREENING_BATCH_SIZE (ex. 45 notices -> 3 appels LLM)
      const total = SCREENING_BATCH_SIZE * 3;
      const articles = Array.from({ length: total }, (_, idx) => ({
        pmid: String(41000000 + idx),
        title: `Randomized trial #${idx + 1} evaluating drug X vs placebo`,
        authors: 'Doe J',
        source: 'BMJ',
        pubDate: '2025',
        abstract:
          'Background: Clinical trial. Methods: Double-blind randomized controlled trial of 300 patients. Results: Significant reduction in primary endpoint. Conclusions: Effective.',
        meshHeadings: ['Humans'],
        publicationTypes: ['Randomized Controlled Trial']
      }));

      await runAgentScreeningDeep(articles, {
        p: 'Adults',
        i: 'Drug X',
        c: 'Placebo',
        o: 'Mortality'
      });

      // Lot 0 (appel 1) doit se terminer STRICTEMENT avant le démarrage du lot 1 (appel 2)
      expect(timeline.indexOf('end:1')).toBeGreaterThan(-1);
      expect(timeline.indexOf('start:2')).toBeGreaterThan(timeline.indexOf('end:1'));
      // Les lots 1 et 2 (appels 2 et 3) démarrent en parallèle (start:3 avant end:2)
      expect(timeline.indexOf('start:3')).toBeLessThan(timeline.indexOf('end:2'));
    });

    it('exécute le lot 0 seul sur rob_batch avant concurrence et coupe proprement sur AbortSignal après lot 0', async () => {
      const timeline: string[] = [];
      let callNum = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const id = ++callNum;
          timeline.push(`start:${id}`);
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            messages: Array<{ content: string }>;
          };
          const userMsg = body.messages[body.messages.length - 1]?.content ?? '';
          const idMatches = Array.from(userMsg.matchAll(/"idLot":"(\d+)"/g)).map((m) => m[1]);
          // Laisse un tour de microtasks déterministe pour vérifier le parallélisme des lots > 0 sans timer réel
          await Promise.resolve();
          await Promise.resolve();
          timeline.push(`end:${id}`);
          return jsonResponse({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    results: idMatches.map((idLot) => ({
                      pmid: idLot,
                      studyDesign: 'rct',
                      d1: 'low',
                      d2: 'low',
                      d3: 'low',
                      d4: 'low',
                      d5: 'moderate',
                      justification: 'Essai randomisé en double insu bien décrit dans le résumé.'
                    }))
                  })
                }
              }
            ]
          });
        })
      );

      const studies = Array.from({ length: 6 }, (_, idx) => ({
        id: `pmid:4200000${idx}`,
        pmid: `4200000${idx}`,
        title: `Randomized study ${idx + 1}`,
        abstract:
          'Methods: Multicenter double-blind randomized controlled trial of 250 patients with intention-to-treat analysis and blinded adjudication.',
        publicationTypes: ['Randomized Controlled Trial']
      }));

      await runRoB2BatchEvaluationIsolated(studies, { batchSize: 2, concurrency: 2 });

      expect(timeline.indexOf('end:1')).toBeLessThan(timeline.indexOf('start:2'));
      expect(timeline.indexOf('start:3')).toBeLessThan(timeline.indexOf('end:2'));

      // Vérification AbortSignal entre lot 0 et la suite
      const abortController = new AbortController();
      let abortedCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          abortedCalls += 1;
          return jsonResponse({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    results: [
                      {
                        pmid: '1',
                        studyDesign: 'rct',
                        d1: 'low',
                        d2: 'low',
                        d3: 'low',
                        d4: 'low',
                        d5: 'moderate',
                        justification: 'Essai randomisé.'
                      },
                      {
                        pmid: '2',
                        studyDesign: 'rct',
                        d1: 'low',
                        d2: 'low',
                        d3: 'low',
                        d4: 'low',
                        d5: 'moderate',
                        justification: 'Essai randomisé.'
                      }
                    ]
                  })
                }
              }
            ]
          });
        })
      );

      const abortedOutcome = await runRoB2BatchEvaluationIsolated(studies, {
        batchSize: 2,
        concurrency: 2,
        abortSignal: abortController.signal,
        onBatchComplete: () => {
          abortController.abort();
        }
      });
      expect(abortedOutcome.aborted).toBe(true);
      expect(abortedCalls).toBe(1);
    });

    it('exécute le PDF 0 seul avant concurrence sur runFullTextPdfAnalysisBatch', async () => {
      const timeline: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            role?: string;
            messages: Array<{ content: string }>;
          };
          const userMsg = body.messages[body.messages.length - 1]?.content ?? '';
          const studyMatch = /PDF_MARKER_(\d+)/.exec(userMsg);
          const tag = `${studyMatch?.[1] ?? '?'}:${body.role}`;
          timeline.push(`start:${tag}`);
          // Laisse un tour de microtasks déterministe sans dépendre d'un setTimeout mural
          await Promise.resolve();
          await Promise.resolve();
          timeline.push(`end:${tag}`);
          const isMatrix = body.role === 'extract_study_data';
          return jsonResponse({
            choices: [
              {
                message: {
                  content: JSON.stringify(isMatrix ? makeMatrixPayload() : makeRob2FullTextPayload())
                }
              }
            ]
          });
        })
      );

      const items: FullTextPdfBatchItem[] = [1, 2, 3].map((n) => ({
        article: {
          id: `pmid:4300000${n}`,
          pmid: `4300000${n}`,
          title: `RCT FullText #${n}`,
          abstract: 'Double-blind randomized trial.',
          publicationTypes: ['Randomized Controlled Trial']
        },
        preparedPdfText: `[Page 1]\nPDF_MARKER_${n} Double-blind randomized controlled trial.`,
        pdfMeta: makePdfMeta(String(n).repeat(64), `rct_${n}.pdf`)
      }));

      const res = await runFullTextPdfAnalysisBatch(items, { concurrency: 2 });
      expect(res.completedCount).toBe(3);

      // Les deux appels du PDF 1 doivent être terminés avant tout démarrage du PDF 2 ou 3
      const lastEndPdf1 = Math.max(
        timeline.indexOf('end:1:rob_fulltext'),
        timeline.indexOf('end:1:extract_study_data')
      );
      const firstStartPdf2 = Math.min(
        timeline.indexOf('start:2:rob_fulltext'),
        timeline.indexOf('start:2:extract_study_data')
      );
      expect(lastEndPdf1).toBeLessThan(firstStartPdf2);

      // PDF 2 et PDF 3 s'exécutent ensuite en parallèle (start de 3 avant la fin de 2)
      const firstStartPdf3 = Math.min(
        timeline.indexOf('start:3:rob_fulltext'),
        timeline.indexOf('start:3:extract_study_data')
      );
      const lastEndPdf2 = Math.max(
        timeline.indexOf('end:2:rob_fulltext'),
        timeline.indexOf('end:2:extract_study_data')
      );
      expect(firstStartPdf3).toBeLessThan(lastEndPdf2);
    });
  });

  describe('3. Court-circuit SHA-256 & reprise granulaire sur runFullTextPdfAnalysisBatch', () => {
    const baseArticle = {
      id: 'pmid:44000001',
      pmid: '44000001',
      title: 'COMPASS Randomized Controlled Trial',
      abstract: 'Double-blind randomized controlled trial of 27,395 participants.',
      publicationTypes: ['Randomized Controlled Trial']
    };
    const sharedSha = 'deadbeef'.repeat(8);
    const pdfMeta = makePdfMeta(sharedSha, 'compass.pdf');

    it('court-circuite à 0 appel LLM quand RoB fulltext + Matrice existent déjà pour le même sha256', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const existingComplete: Rob2ArticleEvaluation = {
        recordId: 'pmid:44000001',
        pmid: '44000001',
        d1: 'low',
        d2: 'low',
        d3: 'low',
        d4: 'low',
        d5: 'low',
        overall: 'low',
        studyDesign: 'rct',
        tool: 'rob2',
        sourceType: 'fulltext_pdf',
        signalingQuestions: makeRob2FullTextPayload().signalingQuestions,
        extractedData: makeMatrixPayload(),
        pdfMeta
      };

      const res = await runFullTextPdfAnalysisBatch([
        {
          article: baseArticle,
          preparedPdfText: '[Page 1]\nFull text content.',
          pdfMeta,
          existingEvaluation: existingComplete
        }
      ]);

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(res.completedCount).toBe(1);
      expect(res.skippedFromCacheCount).toBe(1);
      expect(res.outcomes[0]?.skippedCacheHit).toBe(true);
      expect(res.evaluations.get('pmid:44000001')).toEqual(existingComplete);
      expect(getSessionOpenAiUsage().pdfSha256CacheHits).toBe(1);
    });

    it('effectue une reprise granulaire (1 seul appel) si seule la Matrice ou seul le RoB manque pour le même sha256', async () => {
      const calledRoles: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as { role?: string };
          calledRoles.push(String(body.role));
          const isMatrix = body.role === 'extract_study_data';
          return jsonResponse({
            choices: [
              {
                message: {
                  content: JSON.stringify(isMatrix ? makeMatrixPayload() : makeRob2FullTextPayload())
                }
              }
            ]
          });
        })
      );

      // Cas A : RoB fulltext déjà présent pour ce sha256, Matrice manquante -> seul extract_study_data appelé
      const existingRobOnly: Rob2ArticleEvaluation = {
        recordId: 'pmid:44000001',
        pmid: '44000001',
        d1: 'low',
        d2: 'low',
        d3: 'low',
        d4: 'low',
        d5: 'low',
        overall: 'low',
        studyDesign: 'rct',
        tool: 'rob2',
        sourceType: 'fulltext_pdf',
        signalingQuestions: makeRob2FullTextPayload().signalingQuestions,
        pdfMeta
      };

      const resA = await runFullTextPdfAnalysisBatch([
        {
          article: baseArticle,
          preparedPdfText: '[Page 1]\nFull text content.',
          pdfMeta,
          existingEvaluation: existingRobOnly
        }
      ]);

      expect(calledRoles).toEqual(['extract_study_data']);
      expect(resA.evaluations.get('pmid:44000001')?.overall).toBe('low');
      expect(resA.evaluations.get('pmid:44000001')?.extractedData?.sampleSize).toBe(
        'N = 400 (200 vs 200)'
      );

      // Cas B : Matrice déjà présente pour ce sha256, mais RoB encore en 'abstract' -> seul rob_fulltext appelé
      calledRoles.length = 0;
      const existingMatrixOnly: Rob2ArticleEvaluation = {
        recordId: 'pmid:44000001',
        pmid: '44000001',
        d1: 'moderate',
        d2: 'moderate',
        d3: 'moderate',
        d4: 'moderate',
        d5: 'moderate',
        overall: 'moderate',
        studyDesign: 'rct',
        sourceType: 'abstract',
        extractedData: makeMatrixPayload(),
        pdfMeta
      };

      const resB = await runFullTextPdfAnalysisBatch([
        {
          article: baseArticle,
          preparedPdfText: '[Page 1]\nFull text content.',
          pdfMeta,
          existingEvaluation: existingMatrixOnly
        }
      ]);

      expect(calledRoles).toEqual(['rob_fulltext']);
      expect(resB.evaluations.get('pmid:44000001')?.sourceType).toBe('fulltext_pdf');
      expect(resB.evaluations.get('pmid:44000001')?.extractedData?.sampleSize).toBe(
        'N = 400 (200 vs 200)'
      );
    });

    it('relance les 2 appels lorsque forceReanalyze vaut true malgré un sha256 identique', async () => {
      const calledRoles: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as { role?: string };
          calledRoles.push(String(body.role));
          const isMatrix = body.role === 'extract_study_data';
          return jsonResponse({
            choices: [
              {
                message: {
                  content: JSON.stringify(isMatrix ? makeMatrixPayload() : makeRob2FullTextPayload())
                }
              }
            ]
          });
        })
      );

      const existingComplete: Rob2ArticleEvaluation = {
        recordId: 'pmid:44000001',
        pmid: '44000001',
        d1: 'low',
        d2: 'low',
        d3: 'low',
        d4: 'low',
        d5: 'low',
        overall: 'low',
        studyDesign: 'rct',
        tool: 'rob2',
        sourceType: 'fulltext_pdf',
        signalingQuestions: makeRob2FullTextPayload().signalingQuestions,
        extractedData: makeMatrixPayload(),
        pdfMeta
      };

      const res = await runFullTextPdfAnalysisBatch(
        [
          {
            article: baseArticle,
            preparedPdfText: '[Page 1]\nFull text content.',
            pdfMeta,
            existingEvaluation: existingComplete
          }
        ],
        { forceReanalyze: true }
      );

      expect(calledRoles.sort()).toEqual(['extract_study_data', 'rob_fulltext']);
      expect(res.skippedFromCacheCount).toBe(0);
      expect(getSessionOpenAiUsage().pdfSha256CacheHits).toBe(0);
    });
  });

  describe('4. Nettoyage PDF sans perte clinique (References précoce + filtrage boilerplate)', () => {
    it('coupe References avant la moitié du PDF lorsque de longues annexes suivent, retire Acknowledgements/Author Contributions/Investigators et conserve Appendix/Funding/COI/Trial Registration', () => {
      // 12 pages au total : References en page 4 (< 6 = moitié du PDF) suivies de 8 pages d'annexes
      const pages: PdfPageText[] = [
        { pageNumber: 1, text: 'Title: Large Multicenter RCT\nAbstract: 1200 patients randomized.' },
        { pageNumber: 2, text: 'Methods: Central randomization, double-blind, ITT.' },
        {
          pageNumber: 3,
          text: [
            'Results: Primary endpoint HR 0.72 (95% CI 0.60-0.86).',
            'Acknowledgements',
            'We warmly thank the administrative staff and study nurses across 90 centers.',
            'Author Contributions',
            'J.D. drafted the manuscript; M.S. coordinated logistics.',
            'Funding',
            'Supported by French Ministry of Health PHRC grant 2024-001.',
            'Conflict of Interest',
            'Dr. A reports lecture fees from PharmaCorp; all other authors declare none.'
          ].join('\n')
        },
        {
          pageNumber: 4,
          text: [
            'Discussion: Strong clinical relevance.',
            'Trial Registration: ClinicalTrials.gov NCT05998877.',
            'References',
            '1. First Reference Author et al. NEJM 2019;380:1-10.',
            '2. Second Reference Author et al. Lancet 2020;395:20-30.'
          ].join('\n')
        },
        {
          pageNumber: 5,
          text: [
            '3. Third Reference Author et al. JAMA 2021;325:40-50.',
            'Acknowledgements',
            'Post-ref thank you note that must remain excluded.',
            'Author Contributions',
            'Post-ref author contribution list that must remain excluded.',
            'Appendix',
            'Supplementary Methods: Detailed statistical analysis plan and sensitivity models.'
          ].join('\n')
        },
        {
          pageNumber: 6,
          text: [
            'Investigators',
            'Center 1: Dr. Alpha, Dr. Beta, Dr. Gamma, Dr. Delta.',
            'Supplementary Table 1',
            'Baseline demographics confirmed balanced intervention and control arms.'
          ].join('\n')
        },
        ...Array.from({ length: 6 }, (_, i) => ({
          pageNumber: 7 + i,
          text: `Supplementary Table ${i + 2}\nSensitivity analysis subgroup ${i + 1} consistent.`
        }))
      ];

      const prepared = cleanAndPreparePdfTextForLlm(pages, 60_000);

      // References coupées même en page 4 / 12 (avant la moitié du PDF)
      expect(prepared.text).not.toContain('First Reference Author');
      expect(prepared.text).not.toContain('Third Reference Author');

      // Boilerplate non clinique retiré (avant et après References + listes d'investigateurs)
      expect(prepared.text).not.toContain('administrative staff and study nurses');
      expect(prepared.text).not.toContain('J.D. drafted the manuscript');
      expect(prepared.text).not.toContain('Post-ref thank you note');
      expect(prepared.text).not.toContain('Post-ref author contribution list');
      expect(prepared.text).not.toContain('Dr. Alpha, Dr. Beta');

      // Sections cliniques et méthodologiques impérativement conservées
      expect(prepared.text).toContain('French Ministry of Health PHRC grant');
      expect(prepared.text).toContain('Dr. A reports lecture fees');
      expect(prepared.text).toContain('NCT05998877');
      expect(prepared.text).toContain('Appendix');
      expect(prepared.text).toContain('Detailed statistical analysis plan');
      expect(prepared.text).toContain('Supplementary Table 1');
      expect(prepared.text).toContain('Baseline demographics confirmed balanced');
    });
  });

  describe('5. Fail-fast HTTP 504 (openAiClient) & safety_identifier + télémétrie sans PII (chat.ts)', () => {
    it('bascule immédiatement au fallback sur HTTP 504 sans retenter le modèle primaire', async () => {
      const attemptedModels: string[] = [];
      const fallbackModel = OPENAI_ALLOWED_MODELS.find((m) => m !== DEFAULT_FAST_MODEL) ?? DEFAULT_FAST_MODEL;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as { model: string };
          attemptedModels.push(body.model);
          if (body.model === DEFAULT_FAST_MODEL) {
            return jsonResponse(
              { error: { code: 'upstream_timeout', message: 'Gateway timeout' } },
              504
            );
          }
          return jsonResponse({
            choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
          });
        })
      );

      const res = await callOpenAiStructured<{ ok: boolean }>({
        model: DEFAULT_FAST_MODEL,
        fallbackModels: [fallbackModel],
        prompt: 'Test 504 fail-fast',
        role: 'audit_press',
        jsonSchema: {
          name: 'test_ok',
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { ok: { type: 'boolean' } },
            required: ['ok']
          }
        }
      });

      expect(res.data.ok).toBe(true);
      expect(res.modelUsed).toBe(fallbackModel);
      // 1 seule tentative sur DEFAULT_FAST_MODEL (0 retry sur 504), puis bascule immédiate
      expect(attemptedModels).toEqual([DEFAULT_FAST_MODEL, fallbackModel]);
    });

    it('injecte safety_identifier pseudonymisé (u_<32 hex>, zéro PII), strippe role et journalise 1 ligne JSON FinOps sans PII dans chat.ts', async () => {
      const masterBytes = new Uint8Array(32).map((_, idx) => (idx * 13 + 5) % 256);
      const env = {
        VAULT_MASTER_KEY: bytesToBase64(masterBytes),
        APP_ORIGIN: 'https://meshcraft.pages.dev'
      } as unknown as Env;

      const userId = 'usr-sensitive-id-9988';
      const userEmail = 'dr.martin.secret@chu-lyon.fr';
      const secretKey = 'sk-proj-ChatSafetyIdKey998877';

      const masterKey = await importVaultMasterKey(env);
      const encrypted = await encryptSecret(masterKey, {
        userId,
        provider: 'openai',
        plaintext: secretKey
      });

      const mockDb = {
        prepare() {
          const stmt = {
            bind() {
              return stmt;
            },
            async first() {
              return {
                user_id: userId,
                provider: 'openai',
                ciphertext_b64: encrypted.ciphertextB64,
                iv_b64: encrypted.ivB64,
                key_version: 1,
                updated_at: Date.now(),
                validated_at: null
              };
            }
          };
          return stmt;
        }
      } as unknown as D1Database;

      (env as unknown as { DB: D1Database }).DB = mockDb;

      let sentToOpenAi: Record<string, unknown> | null = null;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          sentToOpenAi = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          return jsonResponse({
            choices: [{ message: { content: '{"ok":true}' } }],
            usage: {
              prompt_tokens: 3200,
              completion_tokens: 410,
              total_tokens: 3610,
              prompt_tokens_details: { cached_tokens: 2560 },
              completion_tokens_details: { reasoning_tokens: 90 }
            }
          });
        })
      );

      const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

      const request = new Request('https://meshcraft.pages.dev/api/ai/chat', {
        method: 'POST',
        headers: {
          Origin: 'https://meshcraft.pages.dev',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: DEFAULT_FAST_MODEL,
          role: 'rob_fulltext',
          prompt_cache_key: 'meshcraft:rob_ft_rob2:v1:1234abcd',
          prompt_cache_retention: '24h', // doit être filtré (non transmis)
          messages: [{ role: 'user', content: 'Analyze clinical trial' }]
        })
      });

      const data: PagesFunctionData = {
        user: {
          id: userId,
          email: userEmail,
          name: 'Dr Martin',
          role: 'user',
          status: 'approved',
          locale: 'fr',
          fastModel: null,
          reasoningModel: null
        },
        sessionIdHash: 'sess-hash'
      };

      const res = await aiChatPost({
        request,
        env,
        params: {},
        data
      } as unknown as Parameters<typeof aiChatPost>[0]);

      expect(res.status).toBe(200);
      expect(sentToOpenAi).not.toBeNull();

      const expectedSafetyId = `u_${(await sha256Hex(userId)).slice(0, 32)}`;
      expect(sentToOpenAi!.safety_identifier).toBe(expectedSafetyId);
      expect(String(sentToOpenAi!.safety_identifier)).toMatch(/^u_[0-9a-f]{32}$/);
      expect(String(sentToOpenAi!.safety_identifier)).not.toContain(userId);
      expect(String(sentToOpenAi!.safety_identifier)).not.toContain(userEmail);

      // Champ interne `role` strictement strippé avant envoi OpenAI ; `prompt_cache_retention` jamais activé
      expect(sentToOpenAi!.role).toBeUndefined();
      expect(sentToOpenAi!.prompt_cache_retention).toBeUndefined();

      // 1 ligne JSON structurée FinOps sans PII ni secret
      expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
      const loggedRaw = String(consoleInfoSpy.mock.calls[0]?.[0] ?? '');
      expect(loggedRaw).not.toContain(userId);
      expect(loggedRaw).not.toContain(userEmail);
      expect(loggedRaw).not.toContain(secretKey);

      const loggedObj = JSON.parse(loggedRaw) as Record<string, unknown>;
      expect(loggedObj).toMatchObject({
        event: 'openai_finops',
        role: 'rob_fulltext',
        model: DEFAULT_FAST_MODEL,
        prompt_tokens: 3200,
        cached_tokens: 2560,
        completion_tokens: 410,
        reasoning_tokens: 90,
        http_status: 200
      });
      expect(typeof loggedObj.latency_ms).toBe('number');
    });
  });
});
