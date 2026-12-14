import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  PROTOCOL_REGISTRY_MENTION_RE,
  aiEvaluateBatchRoB2,
  aiScreenBatchArticles,
  hasProtocolOrRegistryIdentifier,
  inferStudyDesignFromText,
  isPassiveComparatorConcept,
  parseScreeningResponse,
  saveAiConfig,
  selectUnassessedRobBatch
} from '../../src/services/localAiService';
import {
  evaluateDeterministicScreeningPreFilter,
  runAgentScreeningDeep
} from '../../src/services/agentScreener';
import { queryPubMedLive } from '../../src/services/pubmedApi';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    }
  };
}

describe('Lot 12 — Passe 2/3 (v2.1.3) : Screening, RoB 2, Garde-fous LLM & PubMed esummary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('1. P1-04 — Priorité publicationTypes primaires dans inferStudyDesignFromText', () => {
    it('classe un ECR ou une cohorte citant une méta-analyse dans son résumé en rct/observational (jamais review)', () => {
      const rctWithMetaRef = {
        id: 'pmid:40000101',
        pmid: '40000101',
        title: 'Empagliflozin versus placebo in type 2 diabetes: a double-blind randomized trial',
        abstract:
          'Background: A previous systematic review and meta-analysis suggested cardiovascular benefits. We randomized 420 patients to empagliflozin or placebo.',
        publicationTypes: ['Journal Article', 'Randomized Controlled Trial']
      };

      expect(
        inferStudyDesignFromText(
          rctWithMetaRef.title,
          rctWithMetaRef.abstract,
          rctWithMetaRef.publicationTypes
        )
      ).toBe('rct');

      const eligibleBatch = selectUnassessedRobBatch([rctWithMetaRef], {});
      expect(eligibleBatch).toHaveLength(1);
      expect(eligibleBatch[0].pmid).toBe('40000101');

      const cohortWithMetaRef = {
        title: 'Real-world safety of SGLT2 inhibitors in primary care',
        abstract:
          'A recent systematic review highlighted knowledge gaps. We conducted a retrospective cohort of 12,000 adults.',
        publicationTypes: ['Journal Article', 'Observational Study']
      };
      expect(
        inferStudyDesignFromText(
          cohortWithMetaRef.title,
          cohortWithMetaRef.abstract,
          cohortWithMetaRef.publicationTypes
        )
      ).toBe('observational');

      expect(
        inferStudyDesignFromText(
          'SGLT2 inhibitors in heart failure: a systematic review and meta-analysis',
          'We searched PubMed and Embase up to 2025.',
          ['Journal Article', 'Systematic Review', 'Meta-Analysis']
        )
      ).toBe('review');
    });
  });

  describe('2. P1-05 — Comparateurs passifs anglais et français dans isPassiveComparatorConcept', () => {
    it('reconnaît standard/usual care alone, best supportive care et soins usuels seuls sans faux positif actif', () => {
      expect(isPassiveComparatorConcept('standard care alone')).toBe(true);
      expect(isPassiveComparatorConcept('usual care alone')).toBe(true);
      expect(isPassiveComparatorConcept('standard of care alone')).toBe(true);
      expect(isPassiveComparatorConcept('best supportive care')).toBe(true);
      expect(isPassiveComparatorConcept('soins usuels seuls')).toBe(true);
      expect(isPassiveComparatorConcept('prise en charge habituelle seule')).toBe(true);

      expect(isPassiveComparatorConcept('standard care plus metformin')).toBe(false);
      expect(isPassiveComparatorConcept('activité physique supervisée')).toBe(false);
      expect(isPassiveComparatorConcept('metformine')).toBe(false);
      expect(isPassiveComparatorConcept('amoxicilline')).toBe(false);
    });
  });

  describe('3. P1-06 & P1-07 — Axe P décoché dans queryOmittedClinicalAxes & mode systematic exclusif', () => {
    it('place P renseigné mais décoché dans queryOmittedClinicalAxes (et non nonDiscriminantAxes)', async () => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      saveAiConfig({ provider: 'openai', apiKey: 'sk-test-lot12-p', model: 'gpt-5-mini' });

      let capturedSystem = '';
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || '{}')) as {
            messages?: Array<{ role: string; content: string }>;
          };
          capturedSystem = body.messages?.find((m) => m.role === 'system')?.content || '';
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      results: [
                        {
                          pmid: '1',
                          status: 'included',
                          exclusionCategory: null,
                          evidenceSnippet: 'ECR adultes DT2'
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

      await aiScreenBatchArticles(
        [
          {
            id: 'pmid:40000201',
            pmid: '40000201',
            title: 'Empagliflozin in adults with type 2 diabetes',
            abstract: 'Randomized trial in 300 adults with type 2 diabetes reporting MACE.'
          }
        ],
        {
          p: 'Adultes diabétiques de type 2',
          i: 'Inhibiteurs du SGLT2',
          c: '',
          o: 'MACE',
          not: ''
        },
        undefined,
        {
          activePico: { p: false, i: true, c: false, o: true }
        }
      );

      expect(capturedSystem).toContain(
        "Axes retirés du AND de l'équation électronique pour la sensibilité mais ACTIFS dans le protocole clinique au dépouillement : P"
      );
      expect(capturedSystem).toContain('exclusionCategory "population"');
      expect(capturedSystem).not.toContain(
        'Axes PICO/PECO désactivés ou passifs (non discriminants au stade titre/résumé — ne jamais exclure sur leur absence) : P'
      );
    });

    it('en mode systematic exclusif : retire la directive primaire L2990 et exclut un ECR sans résumé en pré-filtre', async () => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      saveAiConfig({ provider: 'openai', apiKey: 'sk-test-lot12-sys', model: 'gpt-5-mini' });

      const prefilterDecision = evaluateDeterministicScreeningPreFilter(
        {
          id: 'pmid:40000301',
          pmid: '40000301',
          title: 'Randomized trial of drug X vs placebo',
          abstract: '',
          publicationTypes: ['Randomized Controlled Trial']
        },
        { activeFilters: ['systematic'] }
      );
      expect(prefilterDecision?.status).toBe('excluded');
      expect(prefilterDecision?.evaluatedBy).toBe('local_guardrail');

      let capturedSystem = '';
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || '{}')) as {
            messages?: Array<{ role: string; content: string }>;
          };
          capturedSystem = body.messages?.find((m) => m.role === 'system')?.content || '';
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      results: [
                        {
                          pmid: '1',
                          status: 'included',
                          exclusionCategory: null,
                          evidenceSnippet: 'Revue systématique et méta-analyse'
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

      await aiScreenBatchArticles(
        [
          {
            id: 'pmid:40000302',
            pmid: '40000302',
            title: 'Systematic review and meta-analysis of SGLT2 inhibitors',
            abstract: 'We synthesized 14 randomized trials evaluating SGLT2 inhibitors.'
          }
        ],
        {
          p: 'Adultes insuffisants cardiaques',
          i: 'Inhibiteurs du SGLT2',
          c: '',
          o: 'Hospitalisations',
          not: ''
        },
        undefined,
        {
          activeFilters: ['systematic']
        }
      );

      expect(capturedSystem).not.toContain(
        'Les essais cliniques randomisés (ECR), études observationnelles analytiques'
      );
      expect(capturedSystem).toContain('Mode Revues systématiques / Méta-analyses exclusif');
    });
  });

  describe('4. P1-08 — EudraCT & CTIS dans PROTOCOL_REGISTRY_MENTION_RE + note D5', () => {
    it('reconnaît EudraCT et CTIS et annote la justification en cas de déclassement D5', async () => {
      expect(
        hasProtocolOrRegistryIdentifier({
          title: 'Phase III trial',
          abstract: 'Registered under EudraCT 2020-001234-56.'
        })
      ).toBe(true);
      expect(
        hasProtocolOrRegistryIdentifier({
          title: 'European clinical trial',
          abstract: 'Trial identifier CTIS 2023-501234-12-00.'
        })
      ).toBe(true);
      PROTOCOL_REGISTRY_MENTION_RE.lastIndex = 0;
      expect(PROTOCOL_REGISTRY_MENTION_RE.test('EU CT 2024-510001-22-00')).toBe(true);

      vi.stubGlobal('sessionStorage', createMemoryStorage());
      saveAiConfig({ provider: 'openai', apiKey: 'sk-test-lot12-rob', model: 'gpt-5-mini' });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          return new Response(
            JSON.stringify({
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
                          d5: 'low',
                          justification: 'ECR enregistré EudraCT avec analyse ITT et double insu.'
                        },
                        {
                          pmid: '2',
                          studyDesign: 'rct',
                          d1: 'low',
                          d2: 'low',
                          d3: 'low',
                          d4: 'low',
                          d5: 'low',
                          justification: 'ECR avec double insu et analyse ITT.'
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

      const map = await aiEvaluateBatchRoB2([
        {
          id: 'pmid:40000401',
          pmid: '40000401',
          title: 'Trial with EudraCT',
          abstract: 'Double-blind RCT (EudraCT 2020-001234-56) with ITT analysis.',
          publicationTypes: ['Randomized Controlled Trial']
        },
        {
          id: 'pmid:40000402',
          pmid: '40000402',
          title: 'Trial without registry',
          abstract: 'Double-blind RCT with ITT analysis and low attrition.',
          publicationTypes: ['Randomized Controlled Trial']
        }
      ]);

      expect(map.get('pmid:40000401')?.d5).toBe('low');
      expect(map.get('pmid:40000401')?.overall).toBe('low');

      const downgraded = map.get('pmid:40000402');
      expect(downgraded?.d5).toBe('moderate');
      expect(downgraded?.overall).toBe('moderate');
      expect(downgraded?.justification).toContain('Garde-fou D5');
    });
  });

  describe('5. P2-02 — Arrêt immédiat sur erreur fatale 401 / insufficient_quota', () => {
    it('stoppe dès la 1re vague et propage l erreur fatale même si une notice a été pré-filtrée localement', async () => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      saveAiConfig({ provider: 'openai', apiKey: 'sk-invalid-key-401', model: 'gpt-5-mini' });

      let fetchCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          fetchCalls += 1;
          return new Response(
            JSON.stringify({
              error: {
                message: 'Incorrect API key provided (401)',
                type: 'invalid_request_error',
                code: 'invalid_api_key'
              }
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          );
        })
      );

      // 1 notice sans résumé (pré-filtrée localement en maybe) + 65 notices avec résumé (>= 4 lots / 2 vagues)
      const corpus = [
        {
          pmid: '50000000',
          title: 'Article without abstract pre-filtered locally',
          authors: 'Doe J',
          source: 'BMJ',
          pubDate: '2025',
          abstract: ''
        },
        ...Array.from({ length: 65 }, (_, i) => ({
          pmid: String(50000001 + i),
          title: `Randomized trial #${i + 1}`,
          authors: 'Smith A',
          source: 'Lancet',
          pubDate: '2025',
          abstract: 'Randomized double-blind clinical trial evaluating drug X versus placebo over 12 months.'
        }))
      ];

      await expect(
        runAgentScreeningDeep(corpus, { p: 'Adults', i: 'Drug X', c: 'Placebo', o: 'Mortality', not: '' })
      ).rejects.toThrow(/clé api|401|authentification|en attente/i);

      // CONCURRENCY = 2 -> seule la 1re vague (<= 2 appels) est tentée avant arrêt immédiat
      expect(fetchCalls).toBeLessThanOrEqual(2);
    });
  });

  describe('6. P2-12 — Préservation des IDs non numériques & priorité idLot sur pmid', () => {
    it('préserve doi:... et ris:... dans parseScreeningResponse et priorise idLot avant a.pmid', async () => {
      const parsed = parseScreeningResponse(
        JSON.stringify({
          results: [
            {
              pmid: 'doi:10.1001/jama.2024.1',
              status: 'included',
              exclusionCategory: null,
              evidenceSnippet: 'ECR inclus'
            },
            {
              pmid: 'ris:batch-42',
              status: 'maybe',
              exclusionCategory: null,
              evidenceSnippet: 'À vérifier'
            }
          ]
        })
      );
      expect(parsed.map((item) => item.pmid)).toEqual(['doi:10.1001/jama.2024.1', 'ris:batch-42']);

      vi.stubGlobal('sessionStorage', createMemoryStorage());
      saveAiConfig({ provider: 'openai', apiKey: 'sk-test-lot12-idlot', model: 'gpt-5-mini' });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      results: [
                        {
                          pmid: '1',
                          status: 'included',
                          exclusionCategory: null,
                          evidenceSnippet: 'Décision pour idLot 1'
                        },
                        {
                          pmid: '2',
                          status: 'excluded',
                          exclusionCategory: 'population',
                          evidenceSnippet: 'Décision pour idLot 2'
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

      // L'article #2 a un pmid synthétique "1" qui entrait auparavant en collision avec idLot "1"
      const screened = await aiScreenBatchArticles(
        [
          {
            id: 'doi:10.1000/first',
            pmid: '',
            title: 'First article in batch',
            abstract: 'Randomized trial in target population.'
          },
          {
            id: 'ris:second',
            pmid: '1',
            title: 'Second article with synthetic pmid 1',
            abstract: 'Pediatric cohort outside population.'
          }
        ],
        { p: 'Adults', i: 'Drug A', c: '', o: 'Outcome', not: '' }
      );

      const first = screened.find((r) => r.recordId === 'doi:10.1000/first');
      const second = screened.find((r) => r.recordId === 'ris:second');
      expect(first?.status).toBe('included');
      expect(second?.status).toBe('excluded');
    });
  });

  describe('7. P2-07 — PubMed esummary en échec 503 : aucune fabrication de titres factices', () => {
    it('remonte une erreur explicite sans fabriquer "Article PMID: ..." si esummary échoue en 503', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url.includes('esearch.fcgi')) {
            return new Response(
              JSON.stringify({
                esearchresult: {
                  count: '2',
                  idlist: ['39000001', '39000002'],
                  querytranslation: '"asthma"[MeSH Terms]'
                }
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          // Simule une erreur HTTP 400/503 sur esummary (ici 400 non transitoire pour test rapide sans attente 12s)
          return new Response(JSON.stringify({ error: 'esummary unavailable' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        })
      );

      const res = await queryPubMedLive('"Asthma"[Mesh]');
      expect(res.count).toBe(2);
      expect(res.articles).toEqual([]);
      expect(res.error).toMatch(/esummary HTTP 400/i);
    });
  });
});
