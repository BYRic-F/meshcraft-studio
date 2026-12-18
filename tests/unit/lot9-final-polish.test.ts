import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  lookupPharmaClassesForBlockSync,
  type PharmaIndexArtifact
} from '../../src/services/pharmaExpansionService';
import {
  DEFAULT_FAST_MODEL,
  aiScreenBatchArticles,
  clearAiScreeningCache,
  saveAiConfig
} from '../../src/services/localAiService';
import { generateProsperoEnglishDraft } from '../../src/services/prosperoService';
import type { MappedBlock, PicoInputs, PipelineSettings } from '../../src/services/multiAgentWorkflow';

const REAL_PHARMA_ARTIFACT = JSON.parse(
  readFileSync(resolve(process.cwd(), 'src/data/bdpm-mesh-inn-index.json'), 'utf-8')
) as PharmaIndexArtifact;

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

afterEach(() => {
  vi.unstubAllGlobals();
  clearAiScreeningCache();
});

describe('Lot 9 — BUG-9 (négation ATC4), BUG-8b (screening C/O actifs) & PROSPERO Section 1', () => {
  describe('1. BUG-9 — Garde anti-négation sur VKA_CLASS_SIGNAL_RE et étape 3b ATC4', () => {
    it('résout uniquement B01AE et B01AF (jamais B01AA) sur AOD avec synonyme "non-vitamin k antagonist oral anticoagulants" / "non-vka"', () => {
      const doacBlockWithNegatedVkaSynonym = {
        picoType: 'I' as const,
        originalText: 'Anticoagulants oraux directs (AOD)',
        descriptor: 'Direct oral anticoagulants',
        descriptors: [],
        entryTerms: [
          'direct oral anticoagulants',
          'non-vitamin k antagonist oral anticoagulants',
          'non-vitamin k antagonists',
          'non-vka oral anticoagulants',
          'DOACs',
          'NOACs'
        ],
        structuredAxis: {
          groups: [
            {
              id: 'i-aod',
              labelFr: 'Anticoagulants oraux directs',
              conceptEn: 'Direct oral anticoagulants',
              kind: 'drug_class',
              meshDescriptors: [],
              scrTerms: [],
              freeTermsEn: [
                'direct oral anticoagulants',
                'non-vitamin k antagonist oral anticoagulants',
                'non-vitamin k antagonists',
                'non-vka oral anticoagulants'
              ]
            }
          ]
        }
      };

      const matches = lookupPharmaClassesForBlockSync(
        REAL_PHARMA_ARTIFACT,
        doacBlockWithNegatedVkaSynonym,
        { approach: 'pico', axisText: 'Anticoagulants oraux directs (AOD)' }
      );
      const keys = matches.map((m) => m.atc4Key).filter(Boolean);

      expect(keys).toEqual(expect.arrayContaining(['B01AE', 'B01AF']));
      expect(keys).not.toContain('B01AA');
    });

    it('continue de résoudre B01AA sur Antivitamines K (AVK) / Vitamin K antagonists sans négation', () => {
      const vkaBlock = {
        picoType: 'C' as const,
        originalText: 'Antivitamines K (AVK)',
        descriptor: 'Vitamin K antagonists',
        descriptors: [],
        entryTerms: ['vitamin k antagonists', 'antivitamines k', 'VKA']
      };

      const matches = lookupPharmaClassesForBlockSync(REAL_PHARMA_ARTIFACT, vkaBlock, {
        approach: 'pico',
        axisText: 'Antivitamines K (AVK)'
      });
      const keys = matches.map((m) => m.atc4Key).filter(Boolean);

      expect(keys).toContain('B01AA');
      expect(keys).not.toContain('B01AE');
      expect(keys).not.toContain('B01AF');
    });
  });

  describe('2. BUG-8b — Comparateur actif C et Critère O effectivement discriminants au screening', () => {
    it('génère un prompt screening avec Comparateur actif OBLIGATOIRE (C), exclusion placebo/autre classe/hors-O et cache v2', async () => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      clearAiScreeningCache();
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-lot9-screening',
        model: DEFAULT_FAST_MODEL
      });

      let capturedSystem = '';
      let capturedCacheKey = '';
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || '{}')) as {
            messages?: Array<{ role: string; content: string }>;
            prompt_cache_key?: string;
          };
          capturedSystem = body.messages?.find((m) => m.role === 'system')?.content || '';
          capturedCacheKey = body.prompt_cache_key || '';
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      results: [
                        {
                          pmid: '1',
                          status: 'excluded',
                          exclusionCategory: 'comparator',
                          evidenceSnippet: 'Essai IPP vs placebo seul sans bras anti-H2'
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
            id: 'pmid:20925534',
            pmid: '20925534',
            title: 'Clopidogrel with or without omeprazole in coronary artery disease',
            abstract: 'Randomized double-blind trial comparing omeprazole versus placebo in patients taking aspirin and clopidogrel.',
            publicationTypes: ['Randomized Controlled Trial']
          }
        ],
        {
          p: 'Patients sous double antiagrégation plaquettaire (DAPT)',
          i: 'Inhibiteurs de la pompe à protons (IPP)',
          c: 'antagonistes des récepteurs H2',
          o: 'prévention des hémorragies digestives hautes',
          not: ''
        },
        undefined,
        {
          activePico: { p: true, i: true, c: false, o: false }
        }
      );

      expect(capturedCacheKey).toMatch(/^meshcraft:screen:v2:/);
      expect(capturedSystem).toContain('Comparateur actif OBLIGATOIRE (C)');
      expect(capturedSystem).toContain('Critère de jugement cible (O)');
      expect(capturedSystem).toContain('Ne JAMAIS classer en "included" une étude qui compare l\'intervention I uniquement à un placebo');
      expect(capturedSystem).toContain('exclusionCategory "comparator"');
      expect(capturedSystem).toContain('exclusionCategory "outcome"');
      expect(capturedSystem).toContain('RÈGLE COCHRANE ANTI-FAUX-NÉGATIF');
      expect(capturedSystem).toContain('Essais contrôlés randomisés multi-bras (≥ 3 bras)');
      expect(capturedSystem).toContain('PRINCIPE DE PRÉCAUTION STRICT');
      expect(capturedSystem).toContain('traitement de fond ≠ comparateur');
      expect(capturedSystem).toContain('bithérapie ou association confondue');
      expect(capturedSystem).toContain('Protocoles d\'essais sans résultats publiés');
      expect(capturedSystem).toContain('ne JAMAIS les classer en "included" — les classer en "maybe" par précaution Cochrane');
      expect(capturedSystem).toContain('évalué dans les RÉSULTATS');
      expect(capturedSystem).toContain('Ne jamais deviner ni inventer la langue');
    });
  });

  describe('3. Micro-polish PROSPERO Section 1 — Inclusion explicite de "versus [C]" même si C est omis du AND', () => {
    it('impose "versus [C]" en Section 1 et marque C et O comme ACTIVE clinical protocol criterion quand omis du AND', async () => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-lot9-prospero',
        model: DEFAULT_FAST_MODEL
      });

      let capturedSystem = '';
      let capturedUser = '';
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || '{}')) as {
            messages?: Array<{ role: string; content: string }>;
          };
          capturedSystem = body.messages?.find((m) => m.role === 'system')?.content || '';
          capturedUser = body.messages?.find((m) => m.role === 'user')?.content || '';
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      reviewTitle:
                        'Proton pump inhibitors versus histamine H2 receptor antagonists for prevention of upper gastrointestinal bleeding under dual antiplatelet therapy',
                      conditionClarification: '',
                      rationaleTemplate:
                        'This systematic review evaluates proton pump inhibitors versus histamine H2 receptor antagonists for prevention of upper gastrointestinal bleeding in patients receiving dual antiplatelet therapy. [To be completed by the review team: clinical background, evidence gap, and rationale for this review.]',
                      reviewObjectives:
                        'To evaluate the effectiveness of proton pump inhibitors versus histamine H2 receptor antagonists for preventing upper gastrointestinal bleeding in patients on dual antiplatelet therapy.',
                      topicTags: [
                        'dual antiplatelet therapy',
                        'upper gastrointestinal bleeding',
                        'gastroprotection'
                      ],
                      populationInclusion: 'Patients receiving dual antiplatelet therapy.',
                      populationExclusion: '',
                      interventionInclusion: 'Proton pump inhibitors.',
                      interventionExclusion: '',
                      comparatorInclusion: 'Histamine H2 receptor antagonists.',
                      comparatorExclusion: '',
                      studyDesignIncluded: 'Randomised controlled trials and non-randomised comparative studies.',
                      studyDesignExcluded: 'Preclinical models, editorials, conference abstracts without full report, protocols.',
                      context: 'Studies conducted in any country or healthcare setting will be eligible.',
                      mainOutcomes:
                        'Upper gastrointestinal bleeding [Measurement instrument(s): to be specified] [Time point(s): to be specified] [Effect measure: e.g., RR, OR - to be confirmed].',
                      additionalOutcomes: ''
                    })
                  }
                }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        })
      );

      const picoInputs: PicoInputs = {
        p: 'Patients sous double antiagrégation plaquettaire',
        i: 'Inhibiteurs de la pompe à protons',
        c: 'Antagonistes des récepteurs H2',
        o: 'Prévention des hémorragies digestives hautes',
        not: ''
      };
      const settings: PipelineSettings = {
        approach: 'pico',
        strategy: 'balanced',
        filters: ['humans_cochrane'],
        activePico: { p: true, i: true, c: false, o: false, not: false }
      };
      const mappedBlocks: MappedBlock[] = [
        {
          picoType: 'P',
          originalText: picoInputs.p,
          descriptor: 'Dual Anti-Platelet Therapy',
          meshId: 'D000090842',
          descriptors: [
            { descriptor: 'Dual Anti-Platelet Therapy', meshId: 'D000090842', noExp: false, isMajor: false }
          ],
          entryTerms: ['dual antiplatelet therapy']
        },
        {
          picoType: 'I',
          originalText: picoInputs.i,
          descriptor: 'Proton Pump Inhibitors',
          meshId: 'D054328',
          descriptors: [
            { descriptor: 'Proton Pump Inhibitors', meshId: 'D054328', noExp: false, isMajor: false }
          ],
          entryTerms: ['proton pump inhibitors']
        },
        {
          picoType: 'C',
          originalText: picoInputs.c,
          descriptor: 'Histamine H2 Antagonists',
          meshId: 'D006635',
          descriptors: [
            { descriptor: 'Histamine H2 Antagonists', meshId: 'D006635', noExp: false, isMajor: false }
          ],
          entryTerms: ['histamine h2 antagonists']
        }
      ];

      await generateProsperoEnglishDraft({
        picoInputs,
        settings,
        mappedBlocks,
        pubmedQuery: '("Dual Anti-Platelet Therapy"[Mesh]) AND ("Proton Pump Inhibitors"[Mesh])',
        embaseQuery: '',
        cochraneQuery: '',
        reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
      });

      expect(capturedSystem).toContain('explicitly include the comparison (e.g., "versus [C]") in reviewTitle');
      expect(capturedSystem).toContain('explicitly mention the comparison (e.g., "versus [C]") in rationaleTemplate');
      expect(capturedSystem).toContain('explicitly include the comparison (e.g., "versus [C]") in reviewObjectives');
      expect(capturedUser).toContain(
        '- Comparator (C): "Antagonistes des récepteurs H2" (ACTIVE clinical protocol criterion — omitted from boolean AND query for recall)'
      );
      expect(capturedUser).toContain(
        '- Outcome (O): "Prévention des hémorragies digestives hautes" (ACTIVE clinical protocol criterion — omitted from boolean AND query for recall)'
      );
    });
  });
});
