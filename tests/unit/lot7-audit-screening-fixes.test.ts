import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  compileAxisBlockRust,
  computeDerivationalStemsRust,
  isWhoInnMorphologicalTerm,
  shouldDisplayStrategyConverged
} from '../../src/services/rustEngineService';
import {
  DEFAULT_FAST_MODEL,
  aiScreenBatchArticles,
  allowsSecondaryLiterature,
  clearAiScreeningCache,
  saveAiConfig
} from '../../src/services/localAiService';
import { applyScreeningPrecautionGuardrail } from '../../src/services/agentScreener';
import type { PharmaIndexArtifact } from '../../src/services/pharmaExpansionService';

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

describe('Lot 7 — BUG-7 (convergence & audit IA), QUALITÉ-1 (littérature secondaire) & FINITION-PHARMA', () => {
  describe('1. BUG-7 — Interdiction de "Stratégie convergée" tant que l audit IA ou le volume est périmé', () => {
    it('bloque shouldDisplayStrategyConverged si isAiAuditStale ou isPubMedQueryModified est vrai', () => {
      expect(
        shouldDisplayStrategyConverged({
          pressStatus: 'compliant',
          refinementCount: 2,
          hitCount: 340,
          pubmedError: null,
          isAiAuditStale: true,
          isPubMedQueryModified: false
        })
      ).toBe(false);

      expect(
        shouldDisplayStrategyConverged({
          pressStatus: 'compliant',
          refinementCount: 2,
          hitCount: 340,
          pubmedError: null,
          isAiAuditStale: false,
          isPubMedQueryModified: true
        })
      ).toBe(false);

      expect(
        shouldDisplayStrategyConverged({
          pressStatus: 'compliant',
          refinementCount: 0,
          hitCount: 340,
          pubmedError: null,
          isAiAuditStale: false,
          isPubMedQueryModified: false
        })
      ).toBe(true);
    });

    it('transmet isAiAuditStale et isPubMedQueryModified dans EquationOutput.tsx et expose les CTAs unifiés de relance', () => {
      const source = readFileSync(
        resolve(process.cwd(), 'src/components/EquationOutput.tsx'),
        'utf-8'
      );
      expect(source).toMatch(/isAiAuditStale,\s+isPubMedQueryModified/);
      expect(source).toContain("refinementCta.state === 'refresh_pubmed_and_audit'");
      expect(source).toContain("refinementCta.state === 're_audit' && onRunAiAudit");
    });
  });

  describe('2. QUALITÉ-1 — Gestion de la littérature secondaire au screening (Étape 3)', () => {
    it('détecte correctement allowsSecondaryLiterature selon le filtre systematic et les questions parapluie', () => {
      expect(allowsSecondaryLiterature(undefined)).toBe(false);
      expect(allowsSecondaryLiterature({ activeFilters: ['humans_cochrane', 'rct'] })).toBe(false);
      expect(allowsSecondaryLiterature({ activeFilters: ['systematic'] })).toBe(true);
      expect(
        allowsSecondaryLiterature({
          rawClinicalQuestion: 'Umbrella review of SGLT2 inhibitors versus GLP-1 RA in type 2 diabetes'
        })
      ).toBe(true);
      expect(
        allowsSecondaryLiterature({
          rawClinicalQuestion: 'Revue parapluie sur les inhibiteurs SGLT2 dans le DT2'
        })
      ).toBe(true);
      expect(
        allowsSecondaryLiterature({
          rawClinicalQuestion: 'SGLT2 inhibitors versus GLP-1 RA in type 2 diabetes and heart failure'
        })
      ).toBe(false);
    });

    it('rétrograde en excluded (study_design) une SR/NMA sortie en included sans filtre systematic, mais préserve un ECR et le mode systematic', () => {
      const nmaRecord = {
        id: 'pmid:40556828',
        pmid: '40556828',
        title: 'SGLT2 inhibitors versus GLP-1 receptor agonists for heart failure: a network meta-analysis',
        abstract: 'We conducted a systematic review and network meta-analysis of 24 randomized trials.',
        publicationTypes: ['Journal Article', 'Network Meta-Analysis', 'Systematic Review']
      };

      // Par défaut (revue d'études primaires) -> excluded (study_design) + mention snowballing
      const defaultRes = applyScreeningPrecautionGuardrail(
        nmaRecord,
        { status: 'included', evidenceSnippet: 'NMA SGLT2 vs GLP-1 dans DT2' },
        { activeFilters: ['humans_cochrane'] }
      );
      expect(defaultRes.status).toBe('excluded');
      expect(defaultRes.exclusionCategory).toBe('study_design');
      expect(defaultRes.evidenceSnippet).toMatch(/snowballing/i);

      // Avec filtre systematic coché -> préservé en included
      const systematicRes = applyScreeningPrecautionGuardrail(
        nmaRecord,
        { status: 'included', evidenceSnippet: 'NMA SGLT2 vs GLP-1 dans DT2' },
        { activeFilters: ['systematic'] }
      );
      expect(systematicRes.status).toBe('included');

      // Avec question explicite d'umbrella review -> préservé en included
      const umbrellaRes = applyScreeningPrecautionGuardrail(
        nmaRecord,
        { status: 'included', evidenceSnippet: 'NMA SGLT2 vs GLP-1 dans DT2' },
        { rawClinicalQuestion: 'Overview of systematic reviews comparing SGLT2i and GLP-1 RA' }
      );
      expect(umbrellaRes.status).toBe('included');

      // Un ECR authentique reste included
      const rctRecord = {
        id: 'pmid:39000001',
        pmid: '39000001',
        title: 'Empagliflozin versus liraglutide in type 2 diabetes: a randomized controlled trial',
        abstract: 'In this randomized controlled trial, 1200 patients were randomly allocated.',
        publicationTypes: ['Journal Article', 'Randomized Controlled Trial']
      };
      const rctRes = applyScreeningPrecautionGuardrail(
        rctRecord,
        { status: 'included', evidenceSnippet: 'ECR SGLT2 vs GLP-1' },
        { activeFilters: ['humans_cochrane'] }
      );
      expect(rctRes.status).toBe('included');

      // Une revue narrative (Review nu) reste plafonnée en maybe (pas de pré-exclusion dure sur Review nu)
      const narrativeRecord = {
        id: 'pmid:34216571',
        pmid: '34216571',
        title: 'Management of heart failure in type 2 diabetes: clinical seminar',
        abstract: 'This seminar discusses current therapeutic perspectives and guidelines.',
        publicationTypes: ['Journal Article', 'Review']
      };
      const narrativeRes = applyScreeningPrecautionGuardrail(
        narrativeRecord,
        { status: 'included', evidenceSnippet: 'Séminaire clinique DT2' },
        { activeFilters: ['humans_cochrane'] }
      );
      expect(narrativeRes.status).toBe('maybe');
    });

    it('adapte dynamiquement la directive de littérature secondaire dans le prompt système envoyé par aiScreenBatchArticles', async () => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      clearAiScreeningCache();
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-lot7-screening-key',
        model: DEFAULT_FAST_MODEL
      });

      const capturedSystems: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const parsedBody = JSON.parse(String(init?.body || '{}')) as {
            messages?: Array<{ role: string; content: string }>;
          };
          const sysMsg = parsedBody.messages?.find((m) => m.role === 'system')?.content || '';
          capturedSystems.push(sysMsg);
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
                          evidenceSnippet: 'Méta-analyse en réseau exclue'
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

      const sampleArticles = [
        {
          id: 'pmid:40556828',
          pmid: '40556828',
          title: 'SGLT2i vs GLP-1 RA network meta-analysis',
          abstract: 'Network meta-analysis of cardiovascular outcomes trials in type 2 diabetes.',
          publicationTypes: ['Network Meta-Analysis']
        }
      ];
      const pico = {
        p: 'Diabète de type 2',
        i: 'Inhibiteurs SGLT2',
        c: 'Agonistes GLP-1',
        o: 'Hospitalisation pour insuffisance cardiaque',
        not: ''
      };

      await aiScreenBatchArticles(sampleArticles, pico, undefined, {
        activeFilters: ['humans_cochrane']
      });
      await aiScreenBatchArticles(sampleArticles, pico, undefined, {
        activeFilters: ['humans_cochrane', 'systematic']
      });

      expect(capturedSystems).toHaveLength(2);
      expect(capturedSystems[0]).toContain("Revue d'études primaires");
      expect(capturedSystems[0]).toContain('exclusionCategory "study_design"');
      expect(capturedSystems[1]).toContain('Littérature secondaire autorisée');
    });
  });

  describe('3. FINITION-PHARMA — lixisenatide dans D000097789 et protection anti-troncature des stems OMS', () => {
    it('inclut lixisenatide dans classes["D000097789"].internationalInns dans l index généré', () => {
      const glp1Class = REAL_PHARMA_ARTIFACT.classes['D000097789'];
      expect(glp1Class).toBeDefined();
      expect(glp1Class.internationalInns).toEqual(
        expect.arrayContaining(['lixisenatide', 'exenatide', 'albiglutide'])
      );
    });

    it('reconnaît les stems OMS -natide/-patide/-tutide et n ajoute jamais de troncature * sur lixisenatide ou retatrutide', () => {
      for (const inn of ['lixisenatide', 'exenatide', 'tirzepatide', 'retatrutide', 'survodutide', 'albiglutide']) {
        expect(isWhoInnMorphologicalTerm(inn)).toBe(true);
      }

      const stems = computeDerivationalStemsRust([], ['lixisenatide', 'retatrutide', 'survodutide']);
      expect(stems).toEqual([]);

      const compiled = compileAxisBlockRust({
        axisRole: 'intervention',
        impliedSubheadings: [],
        descriptors: [
          {
            descriptor: 'Glucagon-Like Peptide-1 Receptor Agonists',
            meshId: 'D000097789',
            noExp: false,
            isMajor: false
          }
        ],
        entryTerms: ['lixisenatide', 'retatrutide'],
        rawClinicalTokens: ['GLP-1'],
        customTruncations: []
      });
      expect(compiled.pubmedClause).toContain('"lixisenatide"[tiab]');
      expect(compiled.pubmedClause).not.toContain('lixisenatide*');
      expect(compiled.pubmedClause).not.toContain('retatrutide*');
    });
  });
});
