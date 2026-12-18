import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL,
  aiAuditAndCritiqueQuery,
  aiEvaluateBatchRoB2,
  aiScreenBatchArticles,
  clearAiScreeningCache,
  isPassiveComparatorConcept,
  isSystematicOnlyScreening,
  saveAiConfig
} from '../../src/services/localAiService';
import { applyScreeningPrecautionGuardrail } from '../../src/services/agentScreener';
import { generatePrismaReportText } from '../../src/services/prismaReport';
import { buildDeterministicProsperoData } from '../../src/services/prosperoService';
import {
  lookupPharmaClassesForBlockSync,
  type PharmaIndexArtifact
} from '../../src/services/pharmaExpansionService';
import type { MappedBlock, PicoInputs } from '../../src/services/multiAgentWorkflow';

const REAL_PHARMA_ARTIFACT = JSON.parse(
  readFileSync(resolve(process.cwd(), 'src/data/bdpm-mesh-inn-index.json'), 'utf-8')
) as PharmaIndexArtifact;

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    }
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  clearAiScreeningCache();
});

describe('Lot 10 — Correctifs P1 campagne clinique v2.1.1 (6 points)', () => {
  describe('1. Screening : abstention/placebo, I-vs-I & mode systematic exclusif', () => {
    it('injecte les règles placebo/abstention, I-vs-I et exclusion des études primaires en mode systematic exclusif', async () => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      clearAiScreeningCache();
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-lot10-screen',
        model: DEFAULT_FAST_MODEL
      });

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
                          status: 'excluded',
                          exclusionCategory: 'study_design',
                          evidenceSnippet: 'ECR isolé exclu en revue parapluie'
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
            id: 'pmid:41000111',
            pmid: '41000111',
            title: 'Amoxicillin versus placebo in uncomplicated acute diverticulitis',
            abstract: 'Randomized controlled trial comparing amoxicillin with placebo.',
            publicationTypes: ['Randomized Controlled Trial']
          }
        ],
        {
          p: 'Adultes avec diverticulite aiguë non compliquée',
          i: 'Antibiothérapie',
          c: 'Prise en charge sans antibiotique',
          o: 'Complications et récidives',
          not: ''
        },
        undefined,
        {
          activeFilters: ['humans_cochrane', 'systematic']
        }
      );

      expect(isSystematicOnlyScreening({ activeFilters: ['humans_cochrane', 'systematic'] })).toBe(true);
      expect(isSystematicOnlyScreening({ activeFilters: ['rct', 'systematic'] })).toBe(false);
      expect(capturedSystem).toContain('contrôlé contre placebo ou sham');
      expect(capturedSystem).toContain('comparaison intra-intervention I vs I');
      expect(capturedSystem).toContain('Littérature secondaire autorisée');
      expect(capturedSystem).toContain('cible EXCLUSIVEMENT des revues systématiques');
      expect(capturedSystem).toContain('toute étude primaire isolée');
    });

    it('rétrograde un ECR en excluded (study_design) en mode systematic exclusif dans applyScreeningPrecautionGuardrail, mais préserve les SR et le mode mixte rct+systematic', () => {
      const rctRecord = {
        id: 'pmid:41000222',
        pmid: '41000222',
        title: 'Randomized trial of antibiotics vs observation',
        abstract: 'A randomized controlled trial of 400 patients.',
        publicationTypes: ['Journal Article', 'Randomized Controlled Trial']
      };
      const srRecord = {
        id: 'pmid:41000333',
        pmid: '41000333',
        title: 'Systematic review and meta-analysis of antibiotics vs observation',
        abstract: 'We performed a systematic review and meta-analysis of 8 RCTs.',
        publicationTypes: ['Journal Article', 'Systematic Review', 'Meta-Analysis']
      };

      const downgradedRct = applyScreeningPrecautionGuardrail(
        rctRecord,
        { status: 'included', evidenceSnippet: 'ECR pertinent' },
        { activeFilters: ['humans_cochrane', 'systematic'] }
      );
      expect(downgradedRct.status).toBe('excluded');
      expect(downgradedRct.exclusionCategory).toBe('study_design');

      const preservedSr = applyScreeningPrecautionGuardrail(
        srRecord,
        { status: 'included', evidenceSnippet: 'Revue systématique pertinente' },
        { activeFilters: ['humans_cochrane', 'systematic'] }
      );
      expect(preservedSr.status).toBe('included');

      const preservedRctMixed = applyScreeningPrecautionGuardrail(
        rctRecord,
        { status: 'included', evidenceSnippet: 'ECR pertinent' },
        { activeFilters: ['rct', 'systematic'] }
      );
      expect(preservedRctMixed.status).toBe('included');
    });

    it('injecte l\'équivalence placebo/sham dans le bloc dynamique C pour "prise en charge sans antibiotique" (essai STAND), mais PAS pour un comparateur actif ("activité physique supervisée")', async () => {
      expect(isPassiveComparatorConcept('prise en charge sans antibiotique')).toBe(true);
      expect(isPassiveComparatorConcept('traitement conservateur sans antibiotique')).toBe(true);
      expect(isPassiveComparatorConcept('observation')).toBe(true);
      expect(isPassiveComparatorConcept('activité physique supervisée')).toBe(false);

      vi.stubGlobal('sessionStorage', createMemoryStorage());
      clearAiScreeningCache();
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-lot10-stand',
        model: DEFAULT_FAST_MODEL
      });

      const capturedSystems: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || '{}')) as {
            messages?: Array<{ role: string; content: string }>;
          };
          capturedSystems.push(body.messages?.find((m) => m.role === 'system')?.content || '');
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
                          evidenceSnippet: 'ECR double aveugle antibiotique vs placebo'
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

      // Cas A : Diverticulite (STAND) — comparateur passif/abstention "prise en charge sans antibiotique"
      await aiScreenBatchArticles(
        [
          {
            id: 'pmid:32240832',
            pmid: '32240832',
            title: 'Antibiotics Versus Placebo in Uncomplicated Acute Diverticulitis (STAND)',
            abstract: 'Double-blind randomized controlled trial comparing antibiotics versus placebo.',
            publicationTypes: ['Randomized Controlled Trial']
          }
        ],
        {
          p: 'adultes présentant une diverticulite aiguë non compliquée',
          i: 'antibiothérapie',
          c: 'prise en charge sans antibiotique',
          o: 'complications, chirurgie et récidives',
          not: ''
        },
        undefined,
        {
          activePico: { p: true, i: true, c: false, o: false }
        }
      );

      // Cas B : Comparateur actif nommé — "activité physique supervisée"
      clearAiScreeningCache();
      await aiScreenBatchArticles(
        [
          {
            id: 'pmid:41000999',
            pmid: '41000999',
            title: 'Cognitive behavioral therapy versus supervised exercise in chronic low back pain',
            abstract: 'Randomized controlled trial comparing CBT with supervised exercise.',
            publicationTypes: ['Randomized Controlled Trial']
          }
        ],
        {
          p: 'adultes présentant une lombalgie chronique',
          i: 'thérapie cognitivo-comportementale',
          c: 'activité physique supervisée',
          o: 'douleur et incapacité fonctionnelle',
          not: ''
        },
        undefined,
        {
          activePico: { p: true, i: true, c: false, o: false }
        }
      );

      expect(capturedSystems).toHaveLength(2);

      // Prompt Cas A (abstention) : ligne C dédiée + aucune mention "Comparateur actif OBLIGATOIRE" ni "placebo seul"
      const standSystem = capturedSystems[0];
      expect(standSystem).toContain(
        '- Comparateur passif / abstention (C) : "prise en charge sans antibiotique"'
      );
      expect(standSystem).toContain(
        "un bras placebo ou sham constitue la forme aveuglée standard d'une prise en charge sans I et satisfait pleinement le comparateur C"
      );
      expect(standSystem).toContain(
        'ne JAMAIS exclure pour "comparator" un essai I vs placebo ou I vs sham'
      );
      expect(standSystem).toContain(
        'exclure avec "comparator" tout essai comparant uniquement deux modalités de I (I vs I'
      );
      expect(standSystem).not.toContain('Comparateur actif OBLIGATOIRE (C)');
      expect(standSystem).not.toContain('comparateur placebo seul');

      // Prompt Cas B (comparateur actif) : Comparateur actif OBLIGATOIRE, sans l'équivalence placebo
      const activeSystem = capturedSystems[1];
      expect(activeSystem).toContain(
        '- Comparateur actif OBLIGATOIRE (C) : "activité physique supervisée"'
      );
      expect(activeSystem).not.toContain(
        "un bras placebo ou sham constitue la forme aveuglée standard d'une prise en charge sans I"
      );
    });
  });

  describe('2 & 4. PRISMA & PROSPERO : mode systematic exclusif, conservation P/NOT omis et singulier D.5', () => {
    it('adapte Sections B et E PRISMA en mode systematic exclusif, conserve P et NOT omis de la requête et accorde 1 référence présélectionnée', () => {
      const reportFr = generatePrismaReportText(
        '("Anti-Bacterial Agents"[Mesh]) AND ("Systematic Review"[pt] OR "Meta-Analysis"[pt])',
        {
          identifiedTotal: 42,
          pubmedCount: 42,
          embaseCount: 0,
          duplicatesRemoved: 0,
          screened: 42,
          excludedScreening: 40,
          fullTextAssessed: 2,
          pendingFullText: 1,
          excludedFullText: 0,
          includedFinal: 1
        },
        {
          pico: {
            p: 'Adultes en soins primaires',
            i: 'Antibiothérapie',
            c: 'Prise en charge sans antibiotique',
            o: 'Complications',
            not: 'chirurgie, tumeur'
          },
          locale: 'fr',
          settings: {
            strategy: 'balanced',
            filters: ['systematic'],
            activePico: { p: false, i: true, c: false, o: false, not: false }
          }
        }
      );

      // Section A & B : P et NOT conservés avec mention de dépouillement
      expect(reportFr).toContain(
        "• Population (P)                  : Adultes en soins primaires (évalué au dépouillement ; non intersecté par AND dans l'équation)"
      );
      expect(reportFr).toContain(
        "• Exclusion (NOT)                 : chirurgie, tumeur (évalué au dépouillement ; non exclu par NOT dans l'équation)"
      );
      expect(reportFr).not.toContain('Population (P)                  : Non spécifiée');
      expect(reportFr).not.toContain('Aucun critère clinique actif spécifique');
      expect(reportFr).toContain('- Population cible (P) : Adultes en soins primaires');
      expect(reportFr).toContain("Critère d'exclusion clinique spécifique (Axe NOT) : chirurgie, tumeur");

      // Section C : notes PRISMA-S pour P et NOT omis
      expect(reportFr).toContain("l'axe Population (P) n'est pas intersecté par AND");
      expect(reportFr).toContain("l'axe Exclusion (NOT) n'est pas exclu par NOT");

      // Section B & E : mode systematic exclusif -> Revues systématiques + AMSTAR 2 uniquement
      expect(reportFr).toContain('Revues systématiques et méta-analyses répondant au cadrage PICO/PECO');
      expect(reportFr).toContain('grille AMSTAR 2 devra être confirmée sur texte intégral');
      expect(reportFr).not.toContain('outil Cochrane RoB 2 (5 domaines) devra être confirmée');
      expect(reportFr).not.toContain('outil ROBINS-I devra être confirmée');

      // Section D.5 : accord singulier
      expect(reportFr).toContain('1 référence présélectionnée sur titre/résumé avant lecture intégrale');
      expect(reportFr).not.toContain('1 références présélectionnées');
    });

    it('oriente PROSPERO en Overview of reviews + AMSTAR-2 pour PICO + systematic exclusif sans casser PECO + systematic', () => {
      const sampleBlocks: MappedBlock[] = [
        {
          picoType: 'P',
          originalText: 'Asthme persistant',
          descriptor: 'Asthma',
          meshId: 'D001249',
          descriptors: [{ descriptor: 'Asthma', meshId: 'D001249' }],
          entryTerms: ['asthma']
        }
      ];
      const pico: PicoInputs = {
        p: 'Adultes asthmatiques',
        i: 'Corticoïdes inhalés',
        c: 'Placebo',
        o: 'Exacerbations',
        not: ''
      };

      const umbrella = buildDeterministicProsperoData({
        picoInputs: pico,
        settings: {
          approach: 'pico',
          strategy: 'balanced',
          filters: ['humans_cochrane', 'systematic']
        },
        mappedBlocks: sampleBlocks,
        pubmedQuery: '("Asthma"[Mesh]) AND ("Systematic Review"[pt] OR "Meta-Analysis"[pt])',
        reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
      });

      expect(umbrella.section1.reviewType).toBe('Overview of reviews (umbrella review, human participants)');
      expect(umbrella.section2.studyDesignCheckboxes).toEqual(['Systematic reviews and meta-analyses']);
      expect(umbrella.section7.tools).toEqual(['AMSTAR-2']);
    });
  });

  describe('3 & 5. Prompt RoB (vocabulaire observationnel) & Prompt Audit PRESS ([pt] en info uniquement)', () => {
    it('interdit le vocabulaire d\'ECR sur les études observationnelles dans ROB2_STATIC_SYSTEM_PROMPT', async () => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-lot10-rob',
        model: DEFAULT_FAST_MODEL
      });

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
                          studyDesign: 'observational',
                          d1: 'moderate',
                          d2: 'moderate',
                          d3: 'moderate',
                          d4: 'low',
                          d5: 'moderate',
                          justification: 'Cohorte observationnelle avec contrôle partiel des facteurs de confusion.'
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

      await aiEvaluateBatchRoB2([
        {
          id: 'pmid:41000444',
          pmid: '41000444',
          title: 'Retrospective cohort of antipsychotic exposure and parkinsonism',
          abstract: 'Retrospective population-based cohort study evaluating drug-induced parkinsonism.',
          publicationTypes: ['Journal Article']
        }
      ]);

      expect(capturedSystem).toContain('exclusivement pour les ECR "rct" / RoB 2');
      expect(capturedSystem).toContain('Adaptation lexicale obligatoire pour les études observationnelles');
      expect(capturedSystem).toContain('facteurs de confusion, biais de sélection');
    });

    it('impose dans AUDIT_AGENT_SYSTEM_PROMPT de classer les remarques sur [pt] uniquement en info (jamais warning)', async () => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-lot10-audit',
        model: DEFAULT_REASONING_MODEL
      });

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
                      observations: [{ severity: 'info', text: 'Filtre [pt] choisi à l\'Étape 1.' }],
                      recommendations: []
                    })
                  }
                }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        })
      );

      await aiAuditAndCritiqueQuery(
        { p: 'Asthme', i: 'Corticoïdes inhalés', c: 'Placebo', o: 'Exacerbations' },
        '("Asthma"[Mesh]) AND ("Adrenal Cortex Hormones"[Mesh]) AND "Randomized Controlled Trial"[pt]',
        ['Asthma', 'Adrenal Cortex Hormones'],
        150,
        ['Inhaled budesonide in adult asthma']
      );

      expect(capturedSystem).toContain('FILTRES MÉTHODOLOGIQUES DE TYPE DE PUBLICATION ([pt]) HORS PÉRIMÈTRE D\'AFFINAGE');
      expect(capturedSystem).toContain('"Randomized Controlled Trial"[pt]');
      expect(capturedSystem).toContain('exclusivement en "info", JAMAIS en "warning"');
    });
  });

  describe('6. Routage contextuel corticoïdes inhalés (R03BA) & systémiques (H02AB)', () => {
    it('route "corticoïdes inhalés" (D000305) vers ATC4:R03BA sans dermocorticoïdes ni collyres', () => {
      const inhaledBlock = {
        picoType: 'I' as const,
        originalText: 'Corticoïdes inhalés',
        descriptor: 'Adrenal Cortex Hormones',
        descriptors: [{ meshId: 'D000305', descriptor: 'Adrenal Cortex Hormones' }],
        entryTerms: ['inhaled corticosteroids', 'ICS'],
        structuredAxis: {
          groups: [
            {
              id: 'i-ics',
              labelFr: 'Corticoïdes inhalés',
              conceptEn: 'inhaled corticosteroids',
              kind: 'drug_class',
              meshDescriptors: ['Adrenal Cortex Hormones'],
              scrTerms: [],
              freeTermsEn: ['inhaled corticosteroids', 'ICS']
            }
          ]
        }
      };

      const matches = lookupPharmaClassesForBlockSync(REAL_PHARMA_ARTIFACT, inhaledBlock, {
        approach: 'pico',
        axisText: 'Corticoïdes inhalés'
      });

      expect(matches.map((m) => m.meshUi)).toEqual(['ATC4:R03BA']);
      const inns = matches[0].molecules.map((m) => m.inn);
      expect(inns).toEqual(expect.arrayContaining(['beclometasone', 'budesonide', 'fluticasone', 'ciclesonide', 'mometasone']));
      expect(inns).not.toContain('clobetasol');
      expect(inns).not.toContain('desonide');
      expect(inns).not.toContain('prednisone');
      expect(matches[0].internationalInns).not.toContain('loteprednol');
    });

    it('route "corticoïdes oraux" (D000305) vers ATC4:H02AB et préserve D000305 sans voie précisée', () => {
      const oralBlock = {
        picoType: 'I' as const,
        originalText: 'Corticoïdes oraux',
        descriptor: 'Adrenal Cortex Hormones',
        descriptors: [{ meshId: 'D000305', descriptor: 'Adrenal Cortex Hormones' }],
        entryTerms: ['oral corticosteroids'],
        structuredAxis: {
          groups: [
            {
              id: 'i-ocs',
              labelFr: 'Corticoïdes oraux',
              conceptEn: 'oral corticosteroids',
              kind: 'drug_class',
              meshDescriptors: ['Adrenal Cortex Hormones'],
              scrTerms: [],
              freeTermsEn: ['oral corticosteroids']
            }
          ]
        }
      };

      const oralMatches = lookupPharmaClassesForBlockSync(REAL_PHARMA_ARTIFACT, oralBlock, {
        approach: 'pico',
        axisText: 'Corticoïdes oraux'
      });
      expect(oralMatches.map((m) => m.meshUi)).toEqual(['ATC4:H02AB']);
      const oralInns = oralMatches[0].molecules.map((m) => m.inn);
      expect(oralInns).toEqual(expect.arrayContaining(['prednisone', 'prednisolone', 'methylprednisolone', 'dexamethasone']));
      expect(oralInns).not.toContain('clobetasol');

      // Sans voie précisée -> D000305 préservé
      const genericBlock = {
        picoType: 'I' as const,
        originalText: 'Corticoïdes',
        descriptor: 'Adrenal Cortex Hormones',
        descriptors: [{ meshId: 'D000305', descriptor: 'Adrenal Cortex Hormones' }],
        entryTerms: ['corticosteroids']
      };
      const genericMatches = lookupPharmaClassesForBlockSync(REAL_PHARMA_ARTIFACT, genericBlock, {
        approach: 'pico',
        axisText: 'Corticoïdes'
      });
      expect(genericMatches.map((m) => m.meshUi)).toEqual(['D000305']);
    });
  });
});
