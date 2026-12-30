import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  DEFAULT_FAST_MODEL,
  Rob2ArticleEvaluation,
  aiEvaluateBatchRoB2,
  buildDeterministicNonRob2Evaluation,
  compressAbstractForLlm,
  hasProtocolOrRegistryIdentifier,
  runRoB2BatchEvaluationIsolated,
  saveAiConfig
} from '../../src/services/localAiService';
import {
  buildReadingMatrixRows,
  exportReadingMatrixCsv,
  exportReadingMatrixMarkdown
} from '../../src/services/rayyanAndMatrixService';
import type { ScreenedArticle } from '../../src/services/agentScreener';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    }
  };
}

function makeOpenAiJsonResponse(payload: unknown): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify(payload)
          }
        }
      ]
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

describe('LOT 7 — Durcissement Étape 4 (RoB, Contexte PICO, Omissions partielles & Exports D1–D5)', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    saveAiConfig({
      provider: 'openai',
      apiKey: 'sk-test-lot7-step4'
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('1. Préserve RESULTS, CONCLUSIONS et un identifiant NCT en fin d\'abstract long (> 2 000 car.) dans aiEvaluateBatchRoB2', async () => {
    const longAbstractWithFooterNct = [
      `BACKGROUND: ${'Chronic heart failure in adult patients remains a major source of hospital readmission and cardiovascular mortality despite contemporary medical therapy. '.repeat(6)}`,
      `METHODS: ${'We conducted a multicenter, double-blind, placebo-controlled randomized trial enrolling 3,500 adult patients followed over 24 months across 180 academic centers. '.repeat(5)}`,
      `RESULTS: ${'SGLT2 inhibition significantly reduced heart failure hospitalization (HR 0.71, 95% CI 0.62-0.81, p<0.001) with 98.4% complete follow-up in intention-to-treat analysis. '.repeat(4)}`,
      `CONCLUSIONS: Empagliflozin lowered cardiovascular events with low attrition and blinded central adjudication. Trial Registration: ClinicalTrials.gov Identifier NCT05432198.`
    ].join(' ');
    expect(longAbstractWithFooterNct.length).toBeGreaterThan(2000);

    const compressed = compressAbstractForLlm(longAbstractWithFooterNct, 1200);
    expect(compressed.length).toBeLessThanOrEqual(1200);
    expect(compressed).toContain('RESULTS:');
    expect(compressed).toContain('CONCLUSIONS:');
    expect(compressed).toContain('NCT05432198');

    let capturedUser = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        capturedUser = body.messages?.find((m) => m.role === 'user')?.content || '';
        return makeOpenAiJsonResponse({
          results: [
            {
              pmid: '1',
              studyDesign: 'rct',
              d1: 'low',
              d2: 'low',
              d3: 'low',
              d4: 'low',
              d5: 'low',
              justification: 'ECR double-aveugle enregistré NCT05432198 avec suivi complet en ITT.'
            }
          ]
        });
      })
    );

    const evaluations = await aiEvaluateBatchRoB2([
      {
        id: 'pmid:41100001',
        pmid: '41100001',
        title: 'Empagliflozin in chronic heart failure: phase 3 randomized trial',
        abstract: longAbstractWithFooterNct,
        publicationTypes: ['Randomized Controlled Trial']
      }
    ]);

    expect(capturedUser).toContain('RESULTS:');
    expect(capturedUser).toContain('CONCLUSIONS:');
    expect(capturedUser).toContain('NCT05432198');
    expect(evaluations.get('pmid:41100001')?.d5).toBe('low');
    expect(evaluations.get('pmid:41100001')?.overall).toBe('low');
  });

  it('2. Garde-fou local sur notice sans résumé : d1..d5 = moderate, overall = moderate et 0 appel LLM', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const outcome = await runRoB2BatchEvaluationIsolated([
      {
        id: 'pmid:41200001',
        pmid: '41200001',
        title: 'Randomized trial of antihypertensive therapy without abstract',
        abstract: '',
        publicationTypes: ['Randomized Controlled Trial']
      },
      {
        id: 'pmid:41200002',
        pmid: '41200002',
        title: 'Short abstract trial',
        abstract: 'Too short.',
        publicationTypes: ['Randomized Controlled Trial']
      }
    ]);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(outcome.completedCount).toBe(2);
    expect(outcome.failedBatches).toBe(0);
    for (const key of ['pmid:41200001', 'pmid:41200002']) {
      const rob = outcome.results.get(key);
      expect(rob).toBeDefined();
      expect(rob?.d1).toBe('moderate');
      expect(rob?.d2).toBe('moderate');
      expect(rob?.d3).toBe('moderate');
      expect(rob?.d4).toBe('moderate');
      expect(rob?.d5).toBe('moderate');
      expect(rob?.overall).toBe('moderate');
      expect(rob?.justification).toMatch(/résumé absent|insuffisant/i);
      expect(rob?.evaluatedBy).toContain('Garde-fou local');
    }
  });

  it('3. Garde-fou déterministe D5 : rétrograde d5 low -> moderate sans numéro de registre et maintient low si NCT présent', async () => {
    expect(
      hasProtocolOrRegistryIdentifier({
        title: 'Randomized trial without protocol registration',
        abstract: 'Double-blind randomized trial evaluating weight loss over 12 months.'
      })
    ).toBe(false);
    expect(
      hasProtocolOrRegistryIdentifier({
        title: 'Registered trial',
        abstract: 'Protocol prospectively registered under ISRCTN98765432.'
      })
    ).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeOpenAiJsonResponse({
          results: [
            {
              pmid: '1',
              studyDesign: 'rct',
              d1: 'low',
              d2: 'low',
              d3: 'low',
              d4: 'low',
              d5: 'low',
              justification: 'Essai randomisé double-aveugle complet.'
            },
            {
              pmid: '2',
              studyDesign: 'rct',
              d1: 'low',
              d2: 'low',
              d3: 'low',
              d4: 'low',
              d5: 'low',
              justification: 'Essai randomisé double-aveugle enregistré NCT04998877.'
            }
          ]
        })
      )
    );

    const evaluations = await aiEvaluateBatchRoB2([
      {
        id: 'pmid:41300001',
        pmid: '41300001',
        title: 'Double-blind RCT without registry ID',
        abstract: 'Double-blind randomized controlled trial with intention-to-treat analysis and blinded adjudication.'
      },
      {
        id: 'pmid:41300002',
        pmid: '41300002',
        title: 'Double-blind RCT with NCT ID',
        abstract: 'Double-blind randomized controlled trial registered at NCT04998877 with intention-to-treat analysis.'
      }
    ]);

    const withoutReg = evaluations.get('pmid:41300001');
    const withReg = evaluations.get('pmid:41300002');
    expect(withoutReg?.d5).toBe('moderate');
    expect(withoutReg?.overall).toBe('moderate');
    expect(withReg?.d5).toBe('low');
    expect(withReg?.overall).toBe('low');
  });

  it('4. Injecte le critère de jugement cible O et approach dans le systemPrompt et met à jour promptCacheKey en v2', async () => {
    let capturedSystem = '';
    let capturedCacheKey = '';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role?: string; content?: string }>;
          prompt_cache_key?: string;
        };
        capturedSystem = body.messages?.find((m) => m.role === 'system')?.content || '';
        capturedCacheKey = body.prompt_cache_key || '';
        return makeOpenAiJsonResponse({
          results: [
            {
              pmid: '1',
              studyDesign: 'observational',
              d1: 'moderate',
              d2: 'moderate',
              d3: 'moderate',
              d4: 'low',
              d5: 'moderate',
              justification: 'Cohorte observationnelle évaluant la mortalité hospitalière.'
            }
          ]
        });
      })
    );

    await runRoB2BatchEvaluationIsolated(
      [
        {
          id: 'pmid:41400001',
          pmid: '41400001',
          title: 'Observational cohort on SGLT2 exposure and mortality',
          abstract: 'Retrospective nationwide cohort evaluating all-cause mortality in adults with heart failure.'
        }
      ],
      {
        robContext: {
          approach: 'peco',
          pico: {
            p: 'Adultes avec insuffisance cardiaque',
            i: 'Inhibiteurs SGLT2',
            o: 'Hospitalisation pour insuffisance cardiaque et mortalité'
          }
        }
      }
    );

    expect(capturedSystem).toContain('PECO');
    expect(capturedSystem).toContain('Hospitalisation pour insuffisance cardiaque et mortalité');
    expect(capturedSystem).toContain('DIRECTIVE COCHRANE OUTCOME-SPECIFIC');
    expect(capturedCacheKey).toMatch(/^meshcraft:rob2:v2:/);
  });

  it('5. Relance les omissions partielles dans runRoB2BatchEvaluationIsolated et comptabilise les échecs persistants', async () => {
    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        callCount += 1;
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        const userContent = body.messages?.find((m) => m.role === 'user')?.content || '';

        // 1er appel (3 études) : le LLM omet les études #2 et #3
        if (callCount === 1) {
          return makeOpenAiJsonResponse({
            results: [
              {
                pmid: '1',
                studyDesign: 'rct',
                d1: 'moderate',
                d2: 'low',
                d3: 'moderate',
                d4: 'low',
                d5: 'moderate',
                justification: 'Étude 1 évaluée.'
              }
            ]
          });
        }

        // 2e appel (relance sur les 2 manquantes) : résout #1 du sous-lot (= pmid:41500002), omet encore la dernière (= pmid:41500003)
        if (userContent.includes('Study Two')) {
          return makeOpenAiJsonResponse({
            results: [
              {
                pmid: '1',
                studyDesign: 'rct',
                d1: 'moderate',
                d2: 'moderate',
                d3: 'moderate',
                d4: 'low',
                d5: 'moderate',
                justification: 'Étude 2 évaluée après relance.'
              }
            ]
          });
        }

        return makeOpenAiJsonResponse({ results: [] });
      })
    );

    const outcome = await runRoB2BatchEvaluationIsolated(
      [
        {
          id: 'pmid:41500001',
          pmid: '41500001',
          title: 'Study One randomized trial',
          abstract: 'Randomized double-blind trial on chronic heart failure.'
        },
        {
          id: 'pmid:41500002',
          pmid: '41500002',
          title: 'Study Two randomized trial',
          abstract: 'Randomized double-blind trial on chronic heart failure outcomes.'
        },
        {
          id: 'pmid:41500003',
          pmid: '41500003',
          title: 'Study Three randomized trial',
          abstract: 'Randomized double-blind trial on chronic heart failure hospitalizations.'
        }
      ],
      { batchSize: 10, concurrency: 1 }
    );

    expect(callCount).toBe(2);
    expect(outcome.completedCount).toBe(2);
    expect(outcome.results.has('pmid:41500001')).toBe(true);
    expect(outcome.results.has('pmid:41500002')).toBe(true);
    expect(outcome.results.has('pmid:41500003')).toBe(false);
    expect(outcome.failedBatches).toBe(1);
    expect(outcome.failedArticleKeys).toEqual(['pmid:41500003']);
  });

  it('6. Exporte les colonnes RoB D1..D5 en CSV et Markdown et filtre les notes génériques PICO/PECO/local_guardrail dans la matrice', () => {
    const articles: ScreenedArticle[] = [
      {
        id: 'pmid:41600001',
        pmid: '41600001',
        identifiers: { pmid: '41600001' },
        sources: ['pubmed', 'embase'],
        recordKind: 'article',
        title: 'Empagliflozin in adult heart failure',
        authors: 'Packer M, Butler J',
        source: 'NEJM',
        pubDate: '2024',
        abstract: 'Multicenter double-blind randomized controlled trial showing 30% reduction in hospitalizations.',
        meshHeadings: [],
        publicationTypes: ['Randomized Controlled Trial'],
        status: 'included',
        evidenceSnippet: 'Conforme aux critères PICO',
        url: 'https://pubmed.ncbi.nlm.nih.gov/41600001/',
        evaluatedBy: 'openai'
      },
      {
        id: 'pmid:41600002',
        pmid: '41600002',
        identifiers: { pmid: '41600002' },
        sources: ['pubmed'],
        recordKind: 'article',
        title: 'Brief report without abstract',
        authors: 'Martin L',
        source: 'BMJ',
        pubDate: '2025',
        abstract: '',
        meshHeadings: [],
        publicationTypes: ['Journal Article'],
        status: 'maybe',
        evidenceSnippet:
          'Résumé absent dans la notice : retenu par précaution pour vérification sur texte intégral (directive Cochrane / PRISMA 2020).',
        url: 'https://pubmed.ncbi.nlm.nih.gov/41600002/',
        evaluatedBy: 'local_guardrail'
      }
    ];

    const robMap: Record<string, Rob2ArticleEvaluation> = {
      'pmid:41600001': {
        recordId: 'pmid:41600001',
        pmid: '41600001',
        d1: 'low',
        d2: 'low',
        d3: 'moderate',
        d4: 'low',
        d5: 'high',
        overall: 'high',
        studyDesign: 'rct',
        justification: 'Analyse post-hoc suspectée sur D5.',
        evaluatedBy: `OpenAI · ${DEFAULT_FAST_MODEL}`
      }
    };

    const rows = buildReadingMatrixRows(articles, robMap, { includeMaybe: true });
    expect(rows).toHaveLength(2);

    // Le snippet générique "Conforme aux critères PICO" est ignoré au profit de l'extrait réel de l'abstract
    expect(rows[0].abstractSummary).toContain('Multicenter double-blind randomized controlled trial');
    expect(rows[0].abstractSummary).not.toContain('Conforme aux critères PICO');
    expect(rows[0].robD1).toBe('low');
    expect(rows[0].robD3).toBe('moderate');
    expect(rows[0].robD5).toBe('high');

    // La note local_guardrail est remplacée par le message propre "À compléter sur texte intégral."
    expect(rows[1].abstractSummary).toBe('À compléter sur texte intégral.');

    const csv = exportReadingMatrixCsv(rows);
    expect(csv).toContain('"RoB D1","RoB D2","RoB D3","RoB D4","RoB D5","Risque de biais global"');
    expect(csv).toContain('"Faible","Faible","Modéré","Faible","Élevé","En attente (pré-repérage : Élevé)"');

    const md = exportReadingMatrixMarkdown(rows);
    expect(md).toContain(
      '| Référence | Sources | Auteur (Année) | Plan d\'étude & Statut | Synthèse titre/résumé | Pré-repérage RoB (D1–D5) | Risque de biais | Notes / Limites |'
    );
    expect(md).toContain('En attente (pré-repérage : Élevé)');
    expect(md).toContain('PubMed, Embase');
    expect(md).toContain('D1:Faible / D2:Faible / D3:Modéré / D4:Faible / D5:Élevé');
    expect(md).toContain('Analyse post-hoc suspectée sur D5.');
  });

  it('7. Notices .ris sans PMID : robEvaluations conserve pmid: "" (jamais doi:...) et recordId comme clé principale (LLM, garde-fou local et matrice)', async () => {
    let capturedRobSystem = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role: string; content: string }>;
        };
        capturedRobSystem = body.messages?.find((m) => m.role === 'system')?.content || '';
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    results: [
                      {
                        pmid: '1',
                        d1: 'low',
                        d2: 'low',
                        d3: 'moderate',
                        d4: 'low',
                        d5: 'low',
                        studyDesign: 'rct',
                        justification: 'Essai randomisé Embase (NCT05551234).'
                      }
                    ]
                  })
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    const risRctNoPmid = {
      id: 'doi:10.1000/embase-rct-1',
      pmid: '',
      doi: '10.1000/embase-rct-1',
      title: 'SGLT2 inhibitor versus sulfonylurea in T2DM: a randomized controlled trial',
      abstract:
        'Randomized double-blind multicenter trial registered on ClinicalTrials.gov (NCT05551234) comparing empagliflozin vs glimepiride over 104 weeks.',
      publicationTypes: ['Randomized Controlled Trial']
    };
    const risShortAbstractNoPmid = {
      id: 'doi:10.1000/embase-short-2',
      pmid: '',
      doi: '10.1000/embase-short-2',
      title: 'Observational cohort of SGLT2 inhibitors',
      abstract: '',
      publicationTypes: ['Journal Article']
    };
    const risReviewNoPmid = {
      id: 'doi:10.1000/embase-review-3',
      pmid: '',
      doi: '10.1000/embase-review-3',
      title: 'Systematic review and meta-analysis of SGLT2 inhibitors',
      abstract: 'A systematic review and meta-analysis of randomized trials.',
      publicationTypes: ['Systematic Review']
    };

    const nonRobEval = buildDeterministicNonRob2Evaluation(risReviewNoPmid);
    expect(nonRobEval).not.toBeNull();
    expect(nonRobEval?.recordId).toBe('doi:10.1000/embase-review-3');
    expect(nonRobEval?.pmid).toBe('');

    const outcome = await runRoB2BatchEvaluationIsolated([
      risRctNoPmid,
      risShortAbstractNoPmid,
      risReviewNoPmid
    ]);

    const llmEval = outcome.results.get('doi:10.1000/embase-rct-1');
    expect(llmEval).toBeDefined();
    expect(llmEval?.recordId).toBe('doi:10.1000/embase-rct-1');
    expect(llmEval?.pmid).toBe('');
    expect(llmEval?.overall).toBe('moderate');

    const guardrailEval = outcome.results.get('doi:10.1000/embase-short-2');
    expect(guardrailEval).toBeDefined();
    expect(guardrailEval?.recordId).toBe('doi:10.1000/embase-short-2');
    expect(guardrailEval?.pmid).toBe('');

    const robMap: Record<string, Rob2ArticleEvaluation> = {
      'doi:10.1000/embase-rct-1': llmEval!
    };
    const matrixRows = buildReadingMatrixRows(
      [
        {
          id: 'doi:10.1000/embase-rct-1',
          pmid: '',
          doi: '10.1000/embase-rct-1',
          identifiers: { doi: '10.1000/embase-rct-1' },
          sources: ['embase'],
          title: risRctNoPmid.title,
          authors: 'Dupont A',
          source: 'Diabetologia',
          pubDate: '2025',
          abstract: risRctNoPmid.abstract,
          meshHeadings: [],
          publicationTypes: ['Randomized Controlled Trial'],
          status: 'included',
          url: 'https://doi.org/10.1000/embase-rct-1'
        }
      ],
      robMap,
      { includeMaybe: true }
    );
    expect(matrixRows).toHaveLength(1);
    expect(matrixRows[0].recordId).toBe('doi:10.1000/embase-rct-1');
    expect(matrixRows[0].pmid).toBe('');
    expect(matrixRows[0].riskOfBiasOverall).toBe('moderate');
    expect(matrixRows[0].robD3).toBe('moderate');
    expect(capturedRobSystem).toContain('en français académique strict (utiliser le terme exact « dissimulation d\'allocation »');
    expect(capturedRobSystem).toContain('méthode de génération de séquence aléatoire ET la dissimulation d\'allocation sont toutes deux explicitement décrites');
  });
});
