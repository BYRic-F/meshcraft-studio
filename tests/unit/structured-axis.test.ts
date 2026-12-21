import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isValidEnglishSearchTerm, StructuredAxis } from '../../src/types/structuredQuery';
import {
  clearMeshResolutionCaches,
  deduplicateIntraAxisGroups,
  resolveStructuredAxisMesh
} from '../../src/services/meshDatabase';
import { aiExtractClinicalPico, saveAiConfig } from '../../src/services/localAiService';
import {
  addEntryTermToBlock,
  buildQuerySyntax,
  MappedBlock,
  removeEntryTermFromBlock,
  runMultiAgentPipeline
} from '../../src/services/multiAgentWorkflow';
import {
  evaluatePressIndexDeterministic,
  findMissingUserTermsInQuery
} from '../../src/services/rustEngineService';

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
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

interface MockEntrezRecord {
  readonly uid: string;
  readonly recordType: 'descriptor' | 'scr';
  readonly meshUi: string;
  readonly meshTerms: readonly string[];
  readonly subheadings: readonly string[];
  readonly treeNumbers: readonly string[];
}

function buildEntrezMockFetch(records: ReadonlyArray<MockEntrezRecord>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const bodyStr = typeof init?.body === 'string' ? init.body : '';
    const queryStr = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
    const params = new URLSearchParams(bodyStr || queryStr);

    if (url.includes('esearch.fcgi')) {
      const db = params.get('db') || '';
      if (db === 'pubmed') {
        return new Response(
          JSON.stringify({
            esearchresult: {
              count: '124',
              querytranslation: params.get('term') || '',
              idlist: ['40001001']
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const rawTerm = (params.get('term') || '')
        .replace(/\[MeSH Terms\]/gi, '')
        .replace(/\[All Fields\]/gi, '')
        .replace(/"/g, '')
        .trim()
        .toLowerCase();

      const matched = records.filter((rec) =>
        rec.meshTerms.some((mt) => mt.toLowerCase() === rawTerm) ||
        rec.meshUi.toLowerCase() === rawTerm
      );

      return new Response(
        JSON.stringify({
          esearchresult: {
            idlist: matched.map((m) => m.uid)
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('esummary.fcgi')) {
      const db = params.get('db') || '';
      if (db === 'pubmed') {
        return new Response(
          JSON.stringify({
            result: {
              '40001001': {
                title: 'Sample retrieved clinical study',
                authors: [{ name: 'Dupont A' }],
                source: 'N Engl J Med',
                pubdate: '2025'
              }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const ids = (params.get('id') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const resultPayload: Record<string, unknown> = {};
      for (const uid of ids) {
        const rec = records.find((r) => r.uid === uid);
        if (rec) {
          resultPayload[uid] = {
            uid: rec.uid,
            ds_recordtype: rec.recordType,
            ds_meshui: rec.meshUi,
            ds_meshterms: [...rec.meshTerms],
            ds_subheading: [...rec.subheadings],
            ds_treenum: [...rec.treeNumbers]
          };
        }
      }
      return new Response(JSON.stringify({ result: resultPayload }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    if (url.includes('efetch.fcgi')) {
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation Status="MEDLINE">
      <PMID Version="1">40001001</PMID>
      <Article>
        <Journal>
          <JournalIssue><PubDate><Year>2025</Year></PubDate></JournalIssue>
          <ISOAbbreviation>N Engl J Med</ISOAbbreviation>
        </Journal>
        <ArticleTitle>Sample clinical study for systematic review.</ArticleTitle>
        <Abstract><AbstractText>Randomized clinical trial evaluating clinical outcomes.</AbstractText></Abstract>
        <AuthorList><Author><LastName>Dupont</LastName><Initials>A</Initials></Author></AuthorList>
      </Article>
    </MedlineCitation>
  </PubmedArticle>
</PubmedArticleSet>`,
        { status: 200, headers: { 'Content-Type': 'application/xml' } }
      );
    }

    if (url === '/api/ai/chat' || url.includes('api.openai.com/v1/chat/completions')) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  score: 95,
                  observations: [{ severity: 'ok', text: 'Stratégie structurée conforme PRESS.' }],
                  recommendations: []
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('{}', { status: 404 });
  });
}

describe('StructuredAxis, Garde-Fou Anglais, SCR NLM & Démographie Cochrane', () => {
  beforeEach(() => {
    clearMeshResolutionCaches();
    vi.stubGlobal('sessionStorage', createMemoryStorage());
  });

  afterEach(() => {
    clearMeshResolutionCaches();
    vi.unstubAllGlobals();
  });

  describe('1. Garde-fou linguistique isValidEnglishSearchTerm', () => {
    it('bloque strictement les termes français accentués, mots-outils et morphologie française sans dictionnaire de DCI en dur', () => {
      expect(isValidEnglishSearchTerm('inhibiteurs sglt2')).toBe(false);
      expect(isValidEnglishSearchTerm('fibrillation auriculaire')).toBe(false);
      expect(isValidEnglishSearchTerm('stroke ischemique')).toBe(false);
      expect(isValidEnglishSearchTerm('diabète de type 2')).toBe(false);
      expect(isValidEnglishSearchTerm('insuffisance rénale chronique')).toBe(false);
      expect(isValidEnglishSearchTerm('patients avec diabete')).toBe(false);
      expect(isValidEnglishSearchTerm('traitement par le soleil')).toBe(false);
      expect(isValidEnglishSearchTerm('cancer de la prostate')).toBe(false);
      expect(isValidEnglishSearchTerm('hémorragie majeure')).toBe(false);
      expect(isValidEnglishSearchTerm('"atrial fibrillation"[tiab]')).toBe(false);
      expect(isValidEnglishSearchTerm('Diabetes, Type 2')).toBe(false);
      expect(isValidEnglishSearchTerm('a')).toBe(false);
    });

    it('accepte les termes médicaux anglais valides et les DCI anglaises', () => {
      expect(isValidEnglishSearchTerm('atrial fibrillation')).toBe(true);
      expect(isValidEnglishSearchTerm('ischemic stroke')).toBe(true);
      expect(isValidEnglishSearchTerm('type 2 diabetes mellitus')).toBe(true);
      expect(isValidEnglishSearchTerm('chronic kidney disease')).toBe(true);
      expect(isValidEnglishSearchTerm('empagliflozin')).toBe(true);
      expect(isValidEnglishSearchTerm('dapagliflozin')).toBe(true);
      expect(isValidEnglishSearchTerm('apixaban')).toBe(true);
      expect(isValidEnglishSearchTerm('rivaroxaban')).toBe(true);
      expect(isValidEnglishSearchTerm('warfarin')).toBe(true);
      expect(isValidEnglishSearchTerm('doacs')).toBe(true);
      expect(isValidEnglishSearchTerm('placebo')).toBe(true);
      expect(isValidEnglishSearchTerm('major bleeding')).toBe(true);
    });
  });

  describe('2. Test A (SGLT2) — P multi-groupes AND, classe D27 + SCR Cxxxxxx, préservation des DCI', () => {
    const sglt2Records: MockEntrezRecord[] = [
      {
        uid: '3924',
        recordType: 'descriptor',
        meshUi: 'D003924',
        meshTerms: ['Diabetes Mellitus, Type 2', 'Type 2 Diabetes Mellitus'],
        subheadings: ['complications', 'drug therapy', 'epidemiology'],
        treeNumbers: ['C18.452.394.750.149', 'C19.246.300']
      },
      {
        uid: '51436',
        recordType: 'descriptor',
        meshUi: 'D051436',
        meshTerms: ['Renal Insufficiency, Chronic', 'Chronic Kidney Disease'],
        subheadings: ['complications', 'drug therapy', 'epidemiology'],
        treeNumbers: ['C12.777.419.780.750']
      },
      {
        uid: '77203',
        recordType: 'descriptor',
        meshUi: 'D000077203',
        meshTerms: ['Sodium-Glucose Transporter 2 Inhibitors', 'SGLT2 Inhibitors'],
        subheadings: ['pharmacology', 'therapeutic use', 'adverse effects'],
        treeNumbers: ['D27.505.519.936']
      },
      {
        uid: '570240',
        recordType: 'scr',
        meshUi: 'C570240',
        meshTerms: ['Empagliflozin', 'BI 10773', 'Jardiance'],
        subheadings: [],
        treeNumbers: []
      },
      {
        uid: '534045',
        recordType: 'scr',
        meshUi: 'C534045',
        meshTerms: ['Dapagliflozin', 'BMS 512148'],
        subheadings: [],
        treeNumbers: []
      },
      {
        uid: '9026',
        recordType: 'descriptor',
        meshUi: 'D009026',
        meshTerms: ['Mortality', 'Death Rate'],
        subheadings: [],
        treeNumbers: ['N06.850.505.400']
      }
    ];

    it('préserve les DCI entre parenthèses dans aiExtractClinicalPico', async () => {
      saveAiConfig({ provider: 'openai', apiKey: 'sk-test-sglt2-extract-key' });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      approach: 'pico',
                      p: 'Diabète de type 2 et insuffisance rénale chronique',
                      i: 'Inhibiteurs du SGLT2 (empagliflozine, dapagliflozine)',
                      c: 'Placebo',
                      o: 'Mortalité toutes causes',
                      not: '',
                      qualifications: {
                        p: {
                          axisRole: 'clinical_condition',
                          impliedSubheadings: [],
                          coreClinicalConcept: 'Diabète de type 2 et insuffisance rénale chronique',
                          englishCoreTerms: ['Diabetes Mellitus, Type 2', 'Renal Insufficiency, Chronic'],
                          atomicConcepts: [
                            {
                              conceptFr: 'diabète de type 2',
                              conceptEn: 'Diabetes Mellitus, Type 2',
                              broaderMeshRoot: null,
                              kind: 'condition',
                              synonymsTiab: ['type 2 diabetes']
                            },
                            {
                              conceptFr: 'insuffisance rénale chronique',
                              conceptEn: 'Renal Insufficiency, Chronic',
                              broaderMeshRoot: null,
                              kind: 'condition',
                              synonymsTiab: ['chronic kidney disease']
                            }
                          ]
                        },
                        i: {
                          axisRole: 'drug_inn_list',
                          impliedSubheadings: [],
                          coreClinicalConcept: 'Inhibiteurs du SGLT2',
                          englishCoreTerms: ['Sodium-Glucose Transporter 2 Inhibitors', 'Empagliflozin', 'Dapagliflozin'],
                          atomicConcepts: [
                            {
                              conceptFr: 'inhibiteurs SGLT2',
                              conceptEn: 'Sodium-Glucose Transporter 2 Inhibitors',
                              broaderMeshRoot: null,
                              kind: 'drug_class',
                              synonymsTiab: ['sglt2 inhibitors']
                            },
                            {
                              conceptFr: 'empagliflozine',
                              conceptEn: 'Empagliflozin',
                              broaderMeshRoot: null,
                              kind: 'drug_inn',
                              synonymsTiab: ['empagliflozin']
                            },
                            {
                              conceptFr: 'dapagliflozine',
                              conceptEn: 'Dapagliflozin',
                              broaderMeshRoot: null,
                              kind: 'drug_inn',
                              synonymsTiab: ['dapagliflozin']
                            }
                          ]
                        },
                        c: {
                          axisRole: 'passive_comparator',
                          impliedSubheadings: [],
                          coreClinicalConcept: 'Placebo',
                          englishCoreTerms: ['Placebo'],
                          atomicConcepts: []
                        },
                        o: {
                          axisRole: 'clinical_condition',
                          impliedSubheadings: [],
                          coreClinicalConcept: 'Mortalité',
                          englishCoreTerms: ['Mortality'],
                          atomicConcepts: [
                            {
                              conceptFr: 'mortalité',
                              conceptEn: 'Mortality',
                              broaderMeshRoot: null,
                              kind: 'outcome',
                              synonymsTiab: ['mortality']
                            }
                          ]
                        },
                        not: {
                          axisRole: 'clinical_condition',
                          impliedSubheadings: [],
                          coreClinicalConcept: '',
                          englishCoreTerms: [],
                          atomicConcepts: []
                        },
                        recommendedActivePico: { p: true, i: true, c: false, o: true, not: false }
                      },
                      confidence: 95,
                      reasoning: 'Comparaison vs placebo sur terrain diabétique et rénal.'
                    })
                  }
                }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        )
      );

      const extracted = await aiExtractClinicalPico(
        'Chez les patients avec diabète de type 2 et IRC, effet des inhibiteurs du SGLT2 (empagliflozine, dapagliflozine) vs placebo sur la mortalité ?'
      );

      expect(extracted.i).toContain('(empagliflozine, dapagliflozine)');
      expect(extracted.qualifications?.i?.atomicConcepts.map((c) => c.kind)).toEqual([
        'drug_class',
        'drug_inn',
        'drug_inn'
      ]);
      expect(extracted.qualifications?.i?.atomicConcepts[1]?.lockedByUser).toBe(true);
    });

    it('active de façon déterministe recommendedActivePico.c=true sur un comparateur actif (ex. inhibiteurs de JAK) même si le LLM renvoie false/passive_comparator, et laisse not vide sans exclusion', async () => {
      saveAiConfig({ provider: 'openai', apiKey: 'sk-test-ra-jak-key' });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      approach: 'pico',
                      p: 'Polyarthrite rhumatoïde',
                      i: 'Anti-TNF alpha',
                      c: 'Inhibiteurs de JAK',
                      o: 'Rémission clinique',
                      not: '',
                      qualifications: {
                        p: {
                          axisRole: 'clinical_condition',
                          impliedSubheadings: [],
                          coreClinicalConcept: 'Polyarthrite rhumatoïde',
                          englishCoreTerms: ['Arthritis, Rheumatoid'],
                          atomicConcepts: [
                            {
                              conceptFr: 'polyarthrite rhumatoïde',
                              conceptEn: 'Arthritis, Rheumatoid',
                              broaderMeshRoot: null,
                              kind: 'condition',
                              synonymsTiab: ['rheumatoid arthritis']
                            }
                          ]
                        },
                        i: {
                          axisRole: 'clinical_condition',
                          impliedSubheadings: [],
                          coreClinicalConcept: 'Anti-TNF alpha',
                          englishCoreTerms: ['Tumor Necrosis Factor Inhibitors'],
                          atomicConcepts: [
                            {
                              conceptFr: 'anti-TNF',
                              conceptEn: 'Tumor Necrosis Factor Inhibitors',
                              broaderMeshRoot: null,
                              kind: 'drug_class',
                              synonymsTiab: ['tnf inhibitors']
                            }
                          ]
                        },
                        c: {
                          axisRole: 'passive_comparator',
                          impliedSubheadings: [],
                          coreClinicalConcept: 'Inhibiteurs de JAK',
                          englishCoreTerms: ['Janus Kinase Inhibitors'],
                          atomicConcepts: [
                            {
                              conceptFr: 'inhibiteurs de JAK',
                              conceptEn: 'Janus Kinase Inhibitors',
                              broaderMeshRoot: null,
                              kind: 'drug_class',
                              synonymsTiab: ['jak inhibitors']
                            }
                          ]
                        },
                        o: {
                          axisRole: 'clinical_condition',
                          impliedSubheadings: [],
                          coreClinicalConcept: 'Rémission clinique',
                          englishCoreTerms: ['Remission Induction'],
                          atomicConcepts: [
                            {
                              conceptFr: 'rémission clinique',
                              conceptEn: 'Remission Induction',
                              broaderMeshRoot: null,
                              kind: 'outcome',
                              synonymsTiab: ['clinical remission']
                            }
                          ]
                        },
                        not: {
                          axisRole: 'clinical_condition',
                          impliedSubheadings: [],
                          coreClinicalConcept: '',
                          englishCoreTerms: [],
                          atomicConcepts: []
                        },
                        recommendedActivePico: { p: true, i: true, c: false, o: true, not: false }
                      },
                      confidence: 94,
                      reasoning: 'Comparaison directe anti-TNF vs inhibiteurs de JAK.'
                    })
                  }
                }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        )
      );

      const extracted = await aiExtractClinicalPico(
        'Chez les patients atteints de polyarthrite rhumatoïde, efficacité des anti-TNF alpha comparés aux inhibiteurs de JAK sur la rémission clinique.'
      );

      expect(extracted.c).toBe('Inhibiteurs de JAK');
      expect(extracted.qualifications?.c?.axisRole).not.toBe('passive_comparator');
      expect(extracted.qualifications?.recommendedActivePico?.c).toBe(true);
      expect(extracted.not).toBe('');
      expect(extracted.qualifications?.recommendedActivePico?.not).toBe(false);
    });

    it('compile P en AND inter-groupes et conserve empagliflozin/dapagliflozin en SCR [nm]/[tiab] sans [Mesh] ni terme français', async () => {
      saveAiConfig({ provider: 'openai', apiKey: 'sk-test-sglt2-pipeline-key' });
      vi.stubGlobal('fetch', buildEntrezMockFetch(sglt2Records));

      const pipelineResult = await runMultiAgentPipeline(
        {
          p: 'Diabète de type 2 et insuffisance rénale chronique',
          i: 'Inhibiteurs du SGLT2 (empagliflozine, dapagliflozine)',
          c: '',
          o: 'Mortalité'
        },
        {
          strategy: 'balanced',
          useTruncation: true,
          activePico: { p: true, i: true, c: false, o: true, not: false },
          qualifications: {
            p: {
              axisRole: 'clinical_condition',
              impliedSubheadings: [],
              coreClinicalConcept: 'Diabète de type 2 et insuffisance rénale chronique',
              englishCoreTerms: ['Diabetes Mellitus, Type 2', 'Renal Insufficiency, Chronic'],
              atomicConcepts: [
                {
                  conceptFr: 'diabète de type 2',
                  conceptEn: 'Diabetes Mellitus, Type 2',
                  kind: 'condition',
                  synonymsTiab: ['type 2 diabetes', 'inhibiteurs sglt2']
                },
                {
                  conceptFr: 'insuffisance rénale chronique',
                  conceptEn: 'Renal Insufficiency, Chronic',
                  kind: 'condition',
                  synonymsTiab: ['chronic kidney disease']
                }
              ]
            },
            i: {
              axisRole: 'drug_inn_list',
              impliedSubheadings: [],
              coreClinicalConcept: 'Inhibiteurs du SGLT2',
              englishCoreTerms: ['Sodium-Glucose Transporter 2 Inhibitors', 'Empagliflozin', 'Dapagliflozin'],
              atomicConcepts: [
                {
                  conceptFr: 'inhibiteurs sglt2',
                  conceptEn: 'Sodium-Glucose Transporter 2 Inhibitors',
                  kind: 'drug_class',
                  synonymsTiab: ['sglt2 inhibitors', 'inhibiteurs sglt2']
                },
                {
                  conceptFr: 'empagliflozine',
                  conceptEn: 'Empagliflozin',
                  kind: 'drug_inn',
                  lockedByUser: true,
                  synonymsTiab: ['empagliflozin']
                },
                {
                  conceptFr: 'dapagliflozine',
                  conceptEn: 'Dapagliflozin',
                  kind: 'drug_inn',
                  lockedByUser: true,
                  synonymsTiab: ['dapagliflozin']
                }
              ]
            },
            o: {
              axisRole: 'clinical_condition',
              impliedSubheadings: [],
              coreClinicalConcept: 'Mortalité',
              englishCoreTerms: ['Mortality'],
              atomicConcepts: [
                {
                  conceptFr: 'mortalité',
                  conceptEn: 'Mortality',
                  kind: 'outcome',
                  synonymsTiab: ['mortality']
                }
              ]
            }
          }
        }
      );

      const { pubmedQuery, mappedBlocks, structuredAxes, compiledInventory } = pipelineResult;
      expect(structuredAxes).toBeDefined();
      expect(compiledInventory).toBeDefined();

      // Vérifie la structure P en AND entre les 2 pathologies
      const pBlock = mappedBlocks.find((b) => b.picoType === 'P');
      expect(pBlock?.structuredAxis?.interGroupOperator).toBe('AND');
      expect(pubmedQuery).toMatch(
        /\("Diabetes Mellitus, Type 2"\[Mesh\][^)]*\)\s+AND\s+\("Renal Insufficiency, Chronic"\[Mesh\][^)]*\)/
      );

      // Vérifie l'axe I : classe D27 en [Mesh] + SCR Empagliflozin & Dapagliflozin en [nm]/[tiab], jamais [Mesh]
      expect(pubmedQuery).toContain('"Sodium-Glucose Transporter 2 Inhibitors"[Mesh]');
      expect(pubmedQuery).toContain('"empagliflozin"[nm]');
      expect(pubmedQuery).toContain('"empagliflozin"[tiab]');
      expect(pubmedQuery).toContain('"dapagliflozin"[nm]');
      expect(pubmedQuery).toContain('"dapagliflozin"[tiab]');
      expect(pubmedQuery).not.toContain('"Empagliflozin"[Mesh]');
      expect(pubmedQuery).not.toContain('"Dapagliflozin"[Mesh]');

      // Zéro terme français dans l'équation générée
      expect(pubmedQuery.toLowerCase()).not.toContain('inhibiteurs sglt2');
      expect(pubmedQuery.toLowerCase()).not.toContain('diabète');
      expect(pubmedQuery.toLowerCase()).not.toContain('insuffisance');
      expect(pubmedQuery.toLowerCase()).not.toContain('empagliflozine');
      expect(pubmedQuery.toLowerCase()).not.toContain('dapagliflozine');

      // Vérifie l'inventaire compilé de l'axe I
      const iInventory = compiledInventory?.find((inv) => inv.axis === 'I');
      expect(iInventory?.meshTermsEmitted).toContain('"Sodium-Glucose Transporter 2 Inhibitors"[Mesh]');
      expect(iInventory?.scrTermsEmitted).toContain('"empagliflozin"[nm]');
      expect(iInventory?.scrTermsEmitted).toContain('"dapagliflozin"[nm]');
    });
  });

  describe('3. Test B (AOD vs AVK dans la FA) — Démographie Cochrane en AND (jamais OR), SCR Apixaban, zéro FR', () => {
    const afRecords: MockEntrezRecord[] = [
      {
        uid: '1281',
        recordType: 'descriptor',
        meshUi: 'D001281',
        meshTerms: ['Atrial Fibrillation', 'Auricular Fibrillation'],
        subheadings: ['complications', 'drug therapy', 'epidemiology'],
        treeNumbers: ['C14.280.067.198']
      },
      {
        uid: '368',
        recordType: 'descriptor',
        meshUi: 'D000368',
        meshTerms: ['Aged', 'Elderly'],
        subheadings: [],
        treeNumbers: ['M01.060.116.100']
      },
      {
        uid: '68899',
        recordType: 'descriptor',
        meshUi: 'D000068899',
        meshTerms: ['Rivaroxaban', 'Xarelto'],
        subheadings: ['pharmacology', 'therapeutic use', 'adverse effects'],
        treeNumbers: ['D03.383.548']
      },
      {
        uid: '522181',
        recordType: 'scr',
        meshUi: 'C522181',
        meshTerms: ['Apixaban', 'BMS 562247', 'Eliquis'],
        subheadings: [],
        treeNumbers: []
      },
      {
        uid: '14859',
        recordType: 'descriptor',
        meshUi: 'D014859',
        meshTerms: ['Warfarin', 'Coumadin'],
        subheadings: ['pharmacology', 'therapeutic use', 'adverse effects'],
        treeNumbers: ['D03.438.150.446.520.914']
      },
      {
        uid: '20521',
        recordType: 'descriptor',
        meshUi: 'D020521',
        meshTerms: ['Stroke', 'Ischemic Stroke', 'Cerebrovascular Accident'],
        subheadings: ['prevention and control', 'etiology'],
        treeNumbers: ['C10.228.140.300.775']
      }
    ];

    it('reporte Aged par défaut (Cochrane) puis l\'active en AND (jamais OR), conserve apixaban + rivaroxaban en OR sur I, warfarin sur C, sans terme FR', async () => {
      vi.stubGlobal('fetch', buildEntrezMockFetch(afRecords));

      const pResolution = await resolveStructuredAxisMesh(
        'Fibrillation auriculaire chez les patients >= 65 ans',
        'P',
        undefined,
        [
          {
            conceptFr: 'fibrillation auriculaire',
            conceptEn: 'Atrial Fibrillation',
            kind: 'condition',
            synonymsTiab: ['atrial fibrillation', 'fibrillation auriculaire']
          },
          {
            conceptFr: '>= 65 ans',
            conceptEn: 'Aged',
            kind: 'demographic',
            synonymsTiab: ['elderly', 'older adults']
          }
        ]
      );

      const iResolution = await resolveStructuredAxisMesh(
        'AOD (apixaban, rivaroxaban)',
        'I',
        undefined,
        [
          {
            conceptFr: 'apixaban',
            conceptEn: 'Apixaban',
            kind: 'drug_inn',
            lockedByUser: true,
            synonymsTiab: ['apixaban']
          },
          {
            conceptFr: 'rivaroxaban',
            conceptEn: 'Rivaroxaban',
            kind: 'drug_inn',
            lockedByUser: true,
            synonymsTiab: ['rivaroxaban']
          }
        ]
      );

      const cResolution = await resolveStructuredAxisMesh(
        'AVK (warfarine)',
        'C',
        undefined,
        [
          {
            conceptFr: 'warfarine',
            conceptEn: 'Warfarin',
            kind: 'drug_inn',
            lockedByUser: true,
            synonymsTiab: ['warfarin']
          }
        ]
      );

      const oResolution = await resolveStructuredAxisMesh(
        'AVC ischémique',
        'O',
        undefined,
        [
          {
            conceptFr: 'AVC ischémique',
            conceptEn: 'Ischemic Stroke',
            kind: 'outcome',
            synonymsTiab: ['ischemic stroke', 'stroke ischemique']
          }
        ]
      );

      // Vérifications structurelles de l'axe P
      expect(pResolution.structuredAxis.interGroupOperator).toBe('AND');
      const agedGroup = pResolution.structuredAxis.groups.find((g) => g.kind === 'demographic');
      expect(agedGroup).toBeDefined();
      expect(agedGroup?.excludedByCochraneDefault).toBe(true);
      expect(agedGroup?.labelFr).toBe('>= 65 ans');

      const baseBlocks: MappedBlock[] = [
        {
          picoType: 'P',
          originalText: 'Fibrillation auriculaire chez les patients >= 65 ans',
          descriptor: pResolution.meshDetails!.descriptor,
          meshId: pResolution.meshDetails!.meshId,
          descriptors: pResolution.meshDetails!.descriptors || [],
          entryTerms: pResolution.meshDetails!.entryTerms,
          axisRole: 'population',
          structuredAxis: pResolution.structuredAxis,
          descriptorMetadata: pResolution.descriptorMetadata
        },
        {
          picoType: 'I',
          originalText: 'AOD (apixaban, rivaroxaban)',
          descriptor: iResolution.meshDetails!.descriptor,
          meshId: iResolution.meshDetails!.meshId,
          descriptors: iResolution.meshDetails!.descriptors || [],
          entryTerms: iResolution.meshDetails!.entryTerms,
          axisRole: 'drug_inn_list',
          structuredAxis: iResolution.structuredAxis,
          descriptorMetadata: iResolution.descriptorMetadata
        },
        {
          picoType: 'C',
          originalText: 'AVK (warfarine)',
          descriptor: cResolution.meshDetails!.descriptor,
          meshId: cResolution.meshDetails!.meshId,
          descriptors: cResolution.meshDetails!.descriptors || [],
          entryTerms: cResolution.meshDetails!.entryTerms,
          axisRole: 'comparator',
          structuredAxis: cResolution.structuredAxis,
          descriptorMetadata: cResolution.descriptorMetadata
        },
        {
          picoType: 'O',
          originalText: 'AVC ischémique',
          descriptor: oResolution.meshDetails!.descriptor,
          meshId: oResolution.meshDetails!.meshId,
          descriptors: oResolution.meshDetails!.descriptors || [],
          entryTerms: oResolution.meshDetails!.entryTerms,
          axisRole: 'pathology_outcome',
          structuredAxis: oResolution.structuredAxis,
          descriptorMetadata: oResolution.descriptorMetadata
        }
      ];

      // 1. Par défaut (Cochrane) : Aged NON injecté dans PubMed
      const defaultQuery = buildQuerySyntax(baseBlocks, {
        strategy: 'balanced',
        useTruncation: true
      });
      expect(defaultQuery.pubmedQuery).toContain('"Atrial Fibrillation"[Mesh]');
      expect(defaultQuery.pubmedQuery).not.toContain('"Aged"[Mesh]');
      expect(defaultQuery.pubmedQuery).not.toMatch(/OR\s+"Aged"\[Mesh\]/);

      // Axe I : Apixaban (SCR) + Rivaroxaban (MeSH) reliés en OR
      expect(defaultQuery.pubmedQuery).toContain('"apixaban"[nm]');
      expect(defaultQuery.pubmedQuery).toContain('"apixaban"[tiab]');
      expect(defaultQuery.pubmedQuery).toContain('"Rivaroxaban"[Mesh]');
      expect(defaultQuery.pubmedQuery).toMatch(/(?:"rivaroxaban"|rivaroxaban\*)\[tiab\]/);
      expect(defaultQuery.pubmedQuery).not.toContain('"Apixaban"[Mesh]');
      expect(defaultQuery.pubmedQuery).toMatch(/\([^)]*"apixaban"[^)]*\)\s+OR\s+\([^)]*"Rivaroxaban"\[Mesh\][^)]*\)/);

      // Axe C : Warfarin conservé
      expect(defaultQuery.pubmedQuery).toContain('"Warfarin"[Mesh]');
      expect(defaultQuery.pubmedQuery).toMatch(/(?:"warfarin"|warfarin\*)\[tiab\]/);

      // Zéro terme français résiduel
      expect(defaultQuery.pubmedQuery.toLowerCase()).not.toContain('fibrillation auriculaire');
      expect(defaultQuery.pubmedQuery.toLowerCase()).not.toContain('stroke ischemique');
      expect(defaultQuery.pubmedQuery.toLowerCase()).not.toContain('warfarine');

      // 2. Activation manuelle du critère démographique sur P -> strictement en AND (jamais OR)
      const activatedPBlock: MappedBlock = {
        ...baseBlocks[0],
        structuredAxis: {
          ...(baseBlocks[0].structuredAxis as StructuredAxis),
          groups: baseBlocks[0].structuredAxis!.groups.map((g) =>
            g.kind === 'demographic' ? { ...g, excludedByCochraneDefault: false } : g
          )
        }
      };

      const activatedQuery = buildQuerySyntax(
        [activatedPBlock, baseBlocks[1], baseBlocks[2], baseBlocks[3]],
        {
          strategy: 'balanced',
          useTruncation: true
        }
      );

      expect(activatedQuery.pubmedQuery).toMatch(
        /\("Atrial Fibrillation"\[Mesh\][^)]*\)\s+AND\s+\("Aged"\[Mesh\][^)]*\)/
      );
      expect(activatedQuery.pubmedQuery).not.toMatch(/OR\s+"Aged"\[Mesh\]/);

      // Vérifie l'équilibre des parenthèses et guillemets sur les 3 bases
      for (const q of [
        defaultQuery.pubmedQuery,
        defaultQuery.embaseQuery,
        defaultQuery.cochraneQuery,
        activatedQuery.pubmedQuery,
        activatedQuery.embaseQuery,
        activatedQuery.cochraneQuery
      ]) {
        expect((q.match(/\(/g) || []).length).toBe((q.match(/\)/g) || []).length);
        expect((q.match(/"/g) || []).length % 2).toBe(0);
      }
    });

    it('n\'émet jamais "Anticoagulants"[Mesh] ni anticoagulant*[tiab] en double sur I et C (collision AOD vs AVK) et ne signale pas "antivitamines" comme manquant', () => {
      const blocksWithSharedBroader: MappedBlock[] = [
        {
          picoType: 'P',
          originalText: 'Fibrillation auriculaire',
          descriptor: 'Atrial Fibrillation',
          meshId: 'D001281',
          descriptors: [{ descriptor: 'Atrial Fibrillation', meshId: 'D001281', noExp: false, isMajor: false }],
          entryTerms: ['atrial fibrillation'],
          axisRole: 'population',
          structuredAxis: {
            picoType: 'P',
            active: true,
            interGroupOperator: 'AND',
            groups: [
              {
                id: 'p-1',
                labelFr: 'fibrillation auriculaire',
                conceptEn: 'Atrial Fibrillation',
                kind: 'condition',
                meshDescriptors: ['Atrial Fibrillation'],
                scrTerms: [],
                freeTermsEn: ['atrial fibrillation'],
                resolutionState: 'mesh'
              }
            ]
          }
        },
        {
          picoType: 'I',
          originalText: 'Anticoagulants oraux directs (apixaban, rivaroxaban)',
          descriptor: 'Anticoagulants',
          meshId: 'D000925',
          descriptors: [
            { descriptor: 'Anticoagulants', meshId: 'D000925', noExp: false, isMajor: false },
            { descriptor: 'Rivaroxaban', meshId: 'D000068899', noExp: false, isMajor: false }
          ],
          entryTerms: ['direct oral anticoagulants', 'doac', 'anticoagulants', 'apixaban', 'rivaroxaban'],
          axisRole: 'drug_inn_list',
          structuredAxis: {
            picoType: 'I',
            active: true,
            interGroupOperator: 'OR',
            groups: [
              {
                id: 'i-1',
                labelFr: 'anticoagulants oraux directs',
                conceptEn: 'direct oral anticoagulants',
                broaderMeshRoot: 'Anticoagulants',
                kind: 'drug_class',
                meshDescriptors: ['Anticoagulants'],
                scrTerms: [],
                freeTermsEn: ['direct oral anticoagulants', 'doac', 'anticoagulants'],
                resolutionState: 'mesh'
              },
              {
                id: 'i-2',
                labelFr: 'apixaban',
                conceptEn: 'Apixaban',
                kind: 'drug_inn',
                lockedByUser: true,
                meshDescriptors: [],
                scrTerms: ['apixaban'],
                freeTermsEn: ['apixaban'],
                resolutionState: 'supplementary_concept'
              },
              {
                id: 'i-3',
                labelFr: 'rivaroxaban',
                conceptEn: 'Rivaroxaban',
                kind: 'drug_inn',
                lockedByUser: true,
                meshDescriptors: ['Rivaroxaban'],
                scrTerms: [],
                freeTermsEn: ['rivaroxaban'],
                resolutionState: 'mesh'
              }
            ]
          }
        },
        {
          picoType: 'C',
          originalText: 'Antivitamines K (warfarine)',
          descriptor: 'Anticoagulants',
          meshId: 'D000925',
          descriptors: [
            { descriptor: 'Anticoagulants', meshId: 'D000925', noExp: false, isMajor: false },
            { descriptor: 'Warfarin', meshId: 'D014859', noExp: false, isMajor: false }
          ],
          entryTerms: ['vitamin k antagonists', 'vka', 'anticoagulants', 'warfarin'],
          axisRole: 'comparator',
          structuredAxis: {
            picoType: 'C',
            active: true,
            interGroupOperator: 'OR',
            groups: [
              {
                id: 'c-1',
                labelFr: 'antivitamines K',
                conceptEn: 'vitamin k antagonists',
                broaderMeshRoot: 'Anticoagulants',
                kind: 'drug_class',
                meshDescriptors: ['Anticoagulants'],
                scrTerms: [],
                freeTermsEn: ['vitamin k antagonists', 'vka', 'anticoagulants'],
                resolutionState: 'mesh'
              },
              {
                id: 'c-2',
                labelFr: 'warfarine',
                conceptEn: 'Warfarin',
                kind: 'drug_inn',
                lockedByUser: true,
                meshDescriptors: ['Warfarin'],
                scrTerms: [],
                freeTermsEn: ['warfarin'],
                resolutionState: 'mesh'
              }
            ]
          }
        },
        {
          picoType: 'O',
          originalText: 'AVC ischémique',
          descriptor: 'Stroke',
          meshId: 'D020521',
          descriptors: [{ descriptor: 'Stroke', meshId: 'D020521', noExp: false, isMajor: false }],
          entryTerms: ['ischemic stroke'],
          axisRole: 'pathology_outcome',
          structuredAxis: {
            picoType: 'O',
            active: true,
            interGroupOperator: 'OR',
            groups: [
              {
                id: 'o-1',
                labelFr: 'AVC ischémique',
                conceptEn: 'Ischemic Stroke',
                kind: 'outcome',
                meshDescriptors: ['Stroke'],
                scrTerms: [],
                freeTermsEn: ['ischemic stroke'],
                resolutionState: 'mesh'
              }
            ]
          }
        }
      ];

      const compiled = buildQuerySyntax(blocksWithSharedBroader, {
        strategy: 'balanced',
        useTruncation: true
      });

      // 1. Aucune émission de "Anticoagulants"[Mesh] ni anticoagulant*[tiab] sur I ou C
      expect(compiled.pubmedQuery).not.toContain('"Anticoagulants"[Mesh]');
      expect(compiled.pubmedQuery.toLowerCase()).not.toContain('anticoagulant*[tiab]');

      // 2. Les termes spécifiques et DCI de I et C sont intégralement préservés
      expect(compiled.pubmedQuery).toContain('"direct oral anticoagulants"[tiab]');
      expect(compiled.pubmedQuery).toContain('"doac"[tiab]');
      expect(compiled.pubmedQuery).toContain('"apixaban"[nm]');
      expect(compiled.pubmedQuery).toContain('"Rivaroxaban"[Mesh]');
      expect(compiled.pubmedQuery).toContain('"vitamin k antagonists"[tiab]');
      expect(compiled.pubmedQuery).toContain('"vka"[tiab]');
      expect(compiled.pubmedQuery).toContain('"Warfarin"[Mesh]');

      // 3. L'inventaire compilé ne partage aucun [Mesh] entre I et C
      const iInv = compiled.compiledInventory.find((inv) => inv.axis === 'I');
      const cInv = compiled.compiledInventory.find((inv) => inv.axis === 'C');
      expect(iInv?.meshTermsEmitted).not.toContain('"Anticoagulants"[Mesh]');
      expect(cInv?.meshTermsEmitted).not.toContain('"Anticoagulants"[Mesh]');

      // 4. Contrôle couverture des termes saisis : zéro faux positif sur "antivitamines"
      const missingTerms = findMissingUserTermsInQuery(
        [
          { picoType: 'P', text: 'Fibrillation auriculaire' },
          { picoType: 'I', text: 'Anticoagulants oraux directs (apixaban, rivaroxaban)' },
          { picoType: 'C', text: 'Antivitamines K (warfarine)' },
          { picoType: 'O', text: 'AVC ischémique' }
        ],
        blocksWithSharedBroader,
        compiled.pubmedQuery
      );
      expect(missingTerms.map((t) => t.toLowerCase())).not.toContain('antivitamines');
      expect(missingTerms).toEqual([]);

      // 5. PRESS déterministe : pas d'alerte de collision I ∩ C une fois dédupliqué,
      // mais remonte bien une alerte si une collision subsiste dans l'inventaire.
      const cleanPress = evaluatePressIndexDeterministic({
        pubmedQuery: compiled.pubmedQuery,
        embaseQuery: compiled.embaseQuery,
        cochraneQuery: compiled.cochraneQuery,
        blocks: blocksWithSharedBroader,
        activeCoreAxesCount: 4,
        articleCount: 420,
        totalSynonyms: 10,
        hasActiveComparator: true,
        hasActiveNot: false,
        compiledInventory: compiled.compiledInventory
      });
      expect(
        cleanPress.observations.some((o) =>
          (typeof o === 'string' ? o : o.text).includes('Collision booléenne I ∩ C')
        )
      ).toBe(false);

      const collidingPress = evaluatePressIndexDeterministic({
        pubmedQuery: compiled.pubmedQuery,
        embaseQuery: compiled.embaseQuery,
        cochraneQuery: compiled.cochraneQuery,
        blocks: blocksWithSharedBroader,
        activeCoreAxesCount: 4,
        articleCount: 13828,
        totalSynonyms: 10,
        hasActiveComparator: true,
        hasActiveNot: false,
        compiledInventory: [
          {
            axis: 'I',
            meshTermsEmitted: ['"Anticoagulants"[Mesh]'],
            scrTermsEmitted: [],
            twTermsEmitted: [],
            truncationsEmitted: [],
            tiabTermsEmitted: []
          },
          {
            axis: 'C',
            meshTermsEmitted: ['"Anticoagulants"[Mesh]'],
            scrTermsEmitted: [],
            twTermsEmitted: [],
            truncationsEmitted: [],
            tiabTermsEmitted: []
          }
        ]
      });
      expect(
        collidingPress.observations.some((o) =>
          (typeof o === 'string' ? o : o.text).includes('Collision booléenne I ∩ C')
        )
      ).toBe(true);
    });

    it('synchronise structuredAxis.groups[].freeTermsEn lors de addEntryTermToBlock / removeEntryTermFromBlock et met à jour buildQuerySyntax', () => {
      const initialBlock: MappedBlock = {
        picoType: 'P',
        originalText: 'Fibrillation auriculaire',
        descriptor: 'Atrial Fibrillation',
        meshId: 'D001281',
        descriptors: [{ descriptor: 'Atrial Fibrillation', meshId: 'D001281', noExp: false, isMajor: false }],
        entryTerms: ['atrial fibrillation', 'auricular fibrillation'],
        axisRole: 'pathology_outcome',
        structuredAxis: {
          picoType: 'P',
          active: true,
          interGroupOperator: 'AND',
          groups: [
            {
              id: 'p-1',
              labelFr: 'Fibrillation auriculaire',
              conceptEn: 'Atrial Fibrillation',
              kind: 'condition',
              meshDescriptors: ['Atrial Fibrillation'],
              scrTerms: [],
              freeTermsEn: ['atrial fibrillation', 'auricular fibrillation'],
              resolutionState: 'mesh'
            }
          ]
        }
      };

      const afterAdd = addEntryTermToBlock(initialBlock, 'afib');
      expect(afterAdd.entryTerms).toContain('afib');
      expect(afterAdd.structuredAxis?.groups[0].freeTermsEn).toContain('afib');

      const compiledAfterAdd = buildQuerySyntax([afterAdd], {
        strategy: 'balanced',
        useTruncation: true
      });
      expect(compiledAfterAdd.pubmedQuery).toContain('"afib"[tiab]');
      expect(compiledAfterAdd.pubmedQuery).toContain('"auricular fibrillation"[tiab]');

      const afterRemove = removeEntryTermFromBlock(afterAdd, 'auricular fibrillation');
      expect(afterRemove.entryTerms).not.toContain('auricular fibrillation');
      expect(afterRemove.structuredAxis?.groups[0].freeTermsEn).not.toContain('auricular fibrillation');
      expect(afterRemove.structuredAxis?.groups[0].freeTermsEn).toContain('afib');

      const compiledAfterRemove = buildQuerySyntax([afterRemove], {
        strategy: 'balanced',
        useTruncation: true
      });
      expect(compiledAfterRemove.pubmedQuery).toContain('"afib"[tiab]');
      expect(compiledAfterRemove.pubmedQuery).not.toContain('"auricular fibrillation"[tiab]');
    });

    it('persiste la déduplication I ∩ C dans result.mappedBlocks et result.structuredAxes retournés par runMultiAgentPipeline', async () => {
      saveAiConfig({ provider: 'openai', apiKey: 'sk-test-aod-avk-dedup-key' });
      const aodAvkRecords: MockEntrezRecord[] = [
        {
          uid: '1281',
          recordType: 'descriptor',
          meshUi: 'D001281',
          meshTerms: ['Atrial Fibrillation'],
          subheadings: [],
          treeNumbers: ['C14.280.067.198']
        },
        {
          uid: '925',
          recordType: 'descriptor',
          meshUi: 'D000925',
          meshTerms: ['Anticoagulants'],
          subheadings: ['therapeutic use', 'adverse effects'],
          treeNumbers: ['D27.505.954.502.119']
        },
        {
          uid: '547714',
          recordType: 'scr',
          meshUi: 'C547714',
          meshTerms: ['apixaban'],
          subheadings: [],
          treeNumbers: []
        },
        {
          uid: '14859',
          recordType: 'descriptor',
          meshUi: 'D014859',
          meshTerms: ['Warfarin'],
          subheadings: ['therapeutic use', 'adverse effects'],
          treeNumbers: ['D03.438.150.446.520.914']
        },
        {
          uid: '20521',
          recordType: 'descriptor',
          meshUi: 'D020521',
          meshTerms: ['Stroke'],
          subheadings: [],
          treeNumbers: ['C10.228.140.300.775']
        }
      ];
      vi.stubGlobal('fetch', buildEntrezMockFetch(aodAvkRecords));

      const result = await runMultiAgentPipeline(
        {
          p: 'Fibrillation auriculaire',
          i: 'Anticoagulants oraux directs (apixaban)',
          c: 'Antivitamines K (warfarine)',
          o: 'AVC ischémique'
        },
        {
          strategy: 'balanced',
          useTruncation: true,
          activePico: { p: true, i: true, c: true, o: true, not: false },
          qualifications: {
            p: {
              axisRole: 'clinical_condition',
              impliedSubheadings: [],
              coreClinicalConcept: 'Fibrillation auriculaire',
              englishCoreTerms: ['Atrial Fibrillation'],
              atomicConcepts: [
                {
                  conceptFr: 'Fibrillation auriculaire',
                  conceptEn: 'Atrial Fibrillation',
                  kind: 'condition',
                  synonymsTiab: ['atrial fibrillation']
                }
              ]
            },
            i: {
              axisRole: 'drug_inn_list',
              impliedSubheadings: [],
              coreClinicalConcept: 'Anticoagulants oraux directs',
              englishCoreTerms: ['direct oral anticoagulants', 'apixaban'],
              atomicConcepts: [
                {
                  conceptFr: 'AOD',
                  conceptEn: 'direct oral anticoagulants',
                  broaderMeshRoot: 'Anticoagulants',
                  kind: 'drug_class',
                  synonymsTiab: ['direct oral anticoagulants', 'doac']
                },
                {
                  conceptFr: 'apixaban',
                  conceptEn: 'apixaban',
                  kind: 'drug_inn',
                  lockedByUser: true,
                  synonymsTiab: ['apixaban']
                }
              ]
            },
            c: {
              axisRole: 'comparator',
              impliedSubheadings: [],
              coreClinicalConcept: 'Antivitamines K',
              englishCoreTerms: ['vitamin k antagonists', 'Warfarin'],
              atomicConcepts: [
                {
                  conceptFr: 'antivitamines K',
                  conceptEn: 'vitamin k antagonists',
                  broaderMeshRoot: 'Anticoagulants',
                  kind: 'drug_class',
                  synonymsTiab: ['vitamin k antagonists', 'vka']
                },
                {
                  conceptFr: 'warfarine',
                  conceptEn: 'Warfarin',
                  kind: 'drug_inn',
                  lockedByUser: true,
                  synonymsTiab: ['warfarin']
                }
              ]
            },
            o: {
              axisRole: 'clinical_condition',
              impliedSubheadings: [],
              coreClinicalConcept: 'AVC ischémique',
              englishCoreTerms: ['Stroke'],
              atomicConcepts: [
                {
                  conceptFr: 'AVC ischémique',
                  conceptEn: 'Stroke',
                  kind: 'outcome',
                  synonymsTiab: ['ischemic stroke']
                }
              ]
            }
          }
        }
      );

      const iBlock = result.mappedBlocks.find((b) => b.picoType === 'I');
      const cBlock = result.mappedBlocks.find((b) => b.picoType === 'C');
      expect(iBlock?.descriptors.some((d) => d.descriptor === 'Anticoagulants')).toBe(false);
      expect(cBlock?.descriptors.some((d) => d.descriptor === 'Anticoagulants')).toBe(false);
      expect(iBlock?.structuredAxis?.groups[0].meshDescriptors).not.toContain('Anticoagulants');
      expect(cBlock?.structuredAxis?.groups[0].meshDescriptors).not.toContain('Anticoagulants');

      const iAxis = result.structuredAxes?.find((a) => a.picoType === 'I');
      const cAxis = result.structuredAxes?.find((a) => a.picoType === 'C');
      expect(iAxis?.groups.flatMap((g) => g.meshDescriptors)).not.toContain('Anticoagulants');
      expect(cAxis?.groups.flatMap((g) => g.meshDescriptors)).not.toContain('Anticoagulants');

      expect(result.pubmedQuery).not.toContain('"Anticoagulants"[Mesh]');
      expect(result.pubmedQuery).toContain('"apixaban"[nm]');
      expect(result.pubmedQuery).toContain('"Warfarin"[Mesh]');
    });
  });

  describe('Déduplication intra-axe (deduplicateIntraAxisGroups)', () => {
    it('fusionne deux groupes Asthma identiques en 1 seul groupe avec union dédoublonnée des [tiab] sans AND redondant', async () => {
      const merged = deduplicateIntraAxisGroups([
        {
          id: 'p-1',
          labelFr: 'asthme',
          conceptEn: 'Asthma',
          kind: 'condition',
          meshDescriptors: ['Asthma'],
          scrTerms: [],
          freeTermsEn: ['asthma', 'bronchial asthma'],
          resolutionState: 'mesh'
        },
        {
          id: 'p-2',
          labelFr: 'asthme sévère',
          conceptEn: 'Severe asthma',
          kind: 'condition',
          meshDescriptors: ['Asthma'],
          scrTerms: [],
          freeTermsEn: ['Asthma', 'severe asthma'],
          resolutionState: 'mesh'
        }
      ]);

      expect(merged).toHaveLength(1);
      expect(merged[0].id).toBe('p-1');
      expect(merged[0].meshDescriptors).toEqual(['Asthma']);
      expect(merged[0].freeTermsEn).toEqual(['asthma', 'bronchial asthma', 'severe asthma']);

      // Vérifie également la résolution complète d'un axe P sans émission de AND redondant
      const mockFetch = buildEntrezMockFetch([
        {
          uid: '68001249',
          recordType: 'descriptor',
          meshUi: 'D001249',
          meshTerms: ['Asthma', 'Bronchial Asthma'],
          subheadings: ['drug therapy', 'therapy'],
          treeNumbers: ['C08.127.108']
        }
      ]);
      vi.stubGlobal('fetch', mockFetch);

      const resolved = await resolveStructuredAxisMesh('asthme, asthme sévère', 'P', undefined, [
        { conceptFr: 'asthme', conceptEn: 'Asthma', kind: 'condition', synonymsTiab: ['asthma'] },
        {
          conceptFr: 'asthme sévère',
          conceptEn: 'Asthma',
          kind: 'condition',
          synonymsTiab: ['severe asthma']
        }
      ]);

      expect(resolved.structuredAxis.groups).toHaveLength(1);
      expect(resolved.structuredAxis.groups[0].meshDescriptors).toEqual(['Asthma']);
      expect(resolved.structuredAxis.groups[0].freeTermsEn).toContain('severe asthma');
    });

    it('préserve deux groupes aux descripteurs MeSH distincts (Asthma + Obesity)', () => {
      const groups = deduplicateIntraAxisGroups([
        {
          id: 'p-1',
          labelFr: 'asthme',
          conceptEn: 'Asthma',
          kind: 'condition',
          meshDescriptors: ['Asthma'],
          scrTerms: [],
          freeTermsEn: ['asthma'],
          resolutionState: 'mesh'
        },
        {
          id: 'p-2',
          labelFr: 'obésité',
          conceptEn: 'Obesity',
          kind: 'condition',
          meshDescriptors: ['Obesity'],
          scrTerms: [],
          freeTermsEn: ['obesity'],
          resolutionState: 'mesh'
        }
      ]);

      expect(groups).toHaveLength(2);
      expect(groups.map((g) => g.meshDescriptors)).toEqual([['Asthma'], ['Obesity']]);
    });
  });
});
