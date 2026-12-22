import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  partitionAuditObservations,
  resolveRefinementCtaState,
  type AuditObservationEntry
} from '../../src/services/rustEngineService';
import { buildPharmaExpansionMethodologyNote } from '../../src/services/prismaReport';
import { extractValidatedDescriptorsFromBlocks } from '../../src/services/prosperoService';
import {
  canShowDeactivateComparatorEditorialShortcut,
  canShowDeactivateOutcomeEditorialShortcut,
  type MappedBlock
} from '../../src/services/multiAgentWorkflow';
import {
  aiAuditAndCritiqueQuery,
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL,
  saveAiConfig
} from '../../src/services/localAiService';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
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
    {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    }
  );
}

function makeBlock(
  picoType: MappedBlock['picoType'],
  descriptor: string,
  meshId: string,
  active = true,
  extra?: Partial<MappedBlock>
): MappedBlock {
  return {
    picoType,
    active,
    originalText: descriptor,
    descriptor,
    meshId,
    descriptors: [
      {
        descriptor,
        meshId,
        noExp: false,
        isMajor: false
      }
    ],
    entryTerms: [descriptor.toLowerCase()],
    selectedQualifiers: [],
    ...extra
  };
}

describe('MICRO-LOT J — Correctifs structurels pré-merge main & finitions UX', () => {
  describe('(a) partitionAuditObservations — alignement 1:1 avec resolveRefinementCtaState', () => {
    it('place severity=info (none / auto_patchable) dans informativeNotes et garantit autoPatchableWarnings === autoPatchableWarningCount', () => {
      const observations: AuditObservationEntry[] = [
        {
          severity: 'warning',
          text: 'Définir les classes cibles sur I.',
          resolutionOwner: 'user_editorial_decision'
        },
        {
          severity: 'info',
          text: 'Note PRISMA-S : filtres de type de publication [pt] actifs.',
          resolutionOwner: 'none'
        },
        {
          severity: 'info',
          text: 'DCI non applicable sur un axe non pharmacologique.',
          resolutionOwner: 'auto_patchable'
        },
        {
          severity: 'info',
          text: 'Vérifier le contexte de soins primaires au dépouillement.',
          resolutionOwner: 'screening_stage'
        },
        {
          severity: 'ok',
          text: 'Structure booléenne conforme.',
          resolutionOwner: 'none'
        }
      ];

      const partitioned = partitionAuditObservations(observations);
      const cta = resolveRefinementCtaState({
        computedPressStatus: 'needs_refinement',
        isStrategyConverged: false,
        isPatchStabilized: false,
        isAiAuditStale: false,
        isPubMedQueryModified: false,
        refinementCount: 0,
        hitCount: 380,
        observations
      });

      expect(cta.state).toBe('editorial_decision_required');
      expect(cta.autoPatchableWarningCount).toBe(0);
      expect(partitioned.autoPatchableWarnings).toEqual([]);
      expect(partitioned.editorialDecisions).toHaveLength(1);
      expect(partitioned.screeningNotes).toHaveLength(1);
      expect(partitioned.informativeNotes).toHaveLength(2);
      expect(partitioned.informativeNotes.map((n) => n.text)).toEqual([
        'Note PRISMA-S : filtres de type de publication [pt] actifs.',
        'DCI non applicable sur un axe non pharmacologique.'
      ]);
      expect(partitioned.okItems).toHaveLength(1);
    });

    it('classe un vrai warning auto_patchable ou hérité (owner undefined) dans autoPatchableWarnings en parité exacte avec le CTA', () => {
      const observations: AuditObservationEntry[] = [
        {
          severity: 'warning',
          text: 'Ajouter le synonyme manquant.',
          resolutionOwner: 'auto_patchable'
        },
        '⚠️ Alerte héritée sans owner'
      ];

      const partitioned = partitionAuditObservations(observations);
      const cta = resolveRefinementCtaState({
        computedPressStatus: 'needs_refinement',
        isStrategyConverged: false,
        isPatchStabilized: false,
        isAiAuditStale: false,
        isPubMedQueryModified: false,
        refinementCount: 0,
        hitCount: 380,
        observations
      });

      expect(cta.state).toBe('optimize');
      expect(cta.autoPatchableWarningCount).toBe(2);
      expect(partitioned.autoPatchableWarnings).toHaveLength(2);
      expect(partitioned.informativeNotes).toEqual([]);
    });
  });

  describe('(b) Étanchéité des axes désactivés (active === false) dans PRISMA-S & PROSPERO', () => {
    it('buildPharmaExpansionMethodologyNote ignore strictement un bloc désactivé (active: false)', () => {
      const activeIBlock = makeBlock('I', 'Proton Pump Inhibitors', 'D054328', true, {
        expandedInnTerms: ['omeprazole', 'esomeprazole'],
        innExpansionMeta: {
          meshUi: 'D054328',
          scope: 'FR_BDPM',
          generatedAt: '2026-12-01'
        }
      });
      const disabledCBlock = makeBlock('C', 'Histamine H2 Antagonists', 'D006635', false, {
        expandedInnTerms: ['famotidine', 'cimetidine'],
        innExpansionMeta: {
          meshUi: 'D006635',
          scope: 'FR_BDPM',
          generatedAt: '2026-12-01'
        }
      });

      const note = buildPharmaExpansionMethodologyNote([activeIBlock, disabledCBlock], 'fr');
      expect(note).toContain('omeprazole');
      expect(note).toContain('esomeprazole');
      expect(note).not.toContain('famotidine');
      expect(note).not.toContain('cimetidine');
    });

    it('extractValidatedDescriptorsFromBlocks exclut tout bloc désactivé (active: false) même sans structuredAxis', () => {
      const activeI = makeBlock('I', 'Ultrasonography', 'D014463', true);
      const disabledC = makeBlock('C', 'Physical Examination', 'D010808', false);
      const disabledO = makeBlock('O', 'Mortality', 'D009026', false);

      const extracted = extractValidatedDescriptorsFromBlocks([activeI, disabledC, disabledO]);
      expect(extracted).toEqual(['Ultrasonography']);
    });
  });

  describe('(c) suggestedAxesToTest dans canShowDeactivateComparator/OutcomeEditorialShortcut', () => {
    it('privilégie suggestedAxesToTest lorsqu il est défini (y compris [] pour bloquer) et conserve le fallback regex quand undefined', () => {
      const blocks = [
        makeBlock('I', 'Ultrasonography', 'D014463', true),
        makeBlock('C', 'Physical Examination', 'D010808', true),
        makeBlock('O', 'Mortality', 'D009026', true)
      ];

      // 1. suggestedAxesToTest: ['C'] déclenche C même sans aucun mot-clé regex dans editorialDecisionTexts
      expect(
        canShowDeactivateComparatorEditorialShortcut({
          blocks,
          editorialDecisionTexts: ['Arbitrage de périmètre ouvert.'],
          suggestedAxesToTest: ['C']
        })
      ).toBe(true);
      expect(
        canShowDeactivateOutcomeEditorialShortcut({
          blocks,
          editorialDecisionTexts: ["Désactiver l'axe O pour tester."],
          suggestedAxesToTest: ['C']
        })
      ).toBe(false);

      // 2. suggestedAxesToTest: [] bloque les 2 raccourcis même si le texte matche la regex
      expect(
        canShowDeactivateComparatorEditorialShortcut({
          blocks,
          editorialDecisionTexts: ["Envisager une recherche sans l'axe Comparateur."],
          suggestedAxesToTest: []
        })
      ).toBe(false);
      expect(
        canShowDeactivateOutcomeEditorialShortcut({
          blocks,
          editorialDecisionTexts: ["Désactiver l'axe O pour tester."],
          suggestedAxesToTest: []
        })
      ).toBe(false);

      // 3. suggestedAxesToTest: undefined (anciens rapports D1) conserve le fallback regex
      expect(
        canShowDeactivateComparatorEditorialShortcut({
          blocks,
          editorialDecisionTexts: ["Envisager une recherche sans l'axe Comparateur."],
          suggestedAxesToTest: undefined
        })
      ).toBe(true);
      expect(
        canShowDeactivateOutcomeEditorialShortcut({
          blocks,
          editorialDecisionTexts: ["Désactiver l'axe O pour tester."],
          suggestedAxesToTest: undefined
        })
      ).toBe(true);
    });
  });

  describe('(d) aiAuditAndCritiqueQuery — distinction stricte suggestedAxesToTest: [] vs undefined', () => {
    beforeEach(() => {
      vi.stubGlobal('localStorage', createMemoryStorage());
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-lot-j-key-123456',
        fastModel: DEFAULT_FAST_MODEL,
        reasoningModel: DEFAULT_REASONING_MODEL
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('conserve explicitement suggestedAxesToTest: [] si présent, parse [C, O], et laisse undefined si absent', async () => {
      // 1. Présent et vide -> [] explicitement conservé
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          makeOpenAiJsonResponse({
            observations: [{ severity: 'ok', text: 'Conforme.', resolutionOwner: 'none' }],
            recommendations: [],
            suggestedPharmaClassHints: [],
            suggestedRemovableConcepts: [],
            suggestedAxesToTest: []
          })
        )
      );
      const emptyAxesRes = await aiAuditAndCritiqueQuery(
        { p: 'Adultes', i: 'Échographie', c: 'Examen clinique', o: 'Diagnostic' },
        '("Ultrasonography"[Mesh]) AND ("Physical Examination"[Mesh])',
        ['Ultrasonography', 'Physical Examination'],
        180,
        []
      );
      expect(emptyAxesRes?.suggestedAxesToTest).toEqual([]);

      // 2. Présent avec ['C', 'O'] -> dédoublonné et conservé
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          makeOpenAiJsonResponse({
            observations: [
              {
                severity: 'warning',
                text: 'Tester sans C.',
                resolutionOwner: 'user_editorial_decision'
              }
            ],
            recommendations: [],
            suggestedPharmaClassHints: [],
            suggestedRemovableConcepts: [],
            suggestedAxesToTest: ['C', 'c', 'X', 'O']
          })
        )
      );
      const populatedAxesRes = await aiAuditAndCritiqueQuery(
        { p: 'Adultes', i: 'Échographie', c: 'Examen clinique', o: 'Diagnostic' },
        '("Ultrasonography"[Mesh]) AND ("Physical Examination"[Mesh])',
        ['Ultrasonography', 'Physical Examination'],
        180,
        []
      );
      expect(populatedAxesRes?.suggestedAxesToTest).toEqual(['C', 'O']);

      // 3. Propriété absente (mock hérité) -> undefined
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          makeOpenAiJsonResponse({
            observations: [{ severity: 'ok', text: 'Ancien rapport.', resolutionOwner: 'none' }],
            recommendations: []
          })
        )
      );
      const legacyRes = await aiAuditAndCritiqueQuery(
        { p: 'Adultes', i: 'Échographie', c: '', o: 'Diagnostic' },
        '("Ultrasonography"[Mesh])',
        ['Ultrasonography'],
        180,
        []
      );
      expect(legacyRes?.suggestedAxesToTest).toBeUndefined();
    });
  });
});
