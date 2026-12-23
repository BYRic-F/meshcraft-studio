import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findMissingUserTermsInQuery,
  partitionAuditObservations,
  resolveRefinementCtaState
} from '../../src/services/rustEngineService';
import {
  loadPharmaIndex,
  resolveVerifiedPharmaHints
} from '../../src/services/pharmaExpansionService';
import {
  addPharmaClassToBlock,
  getGenericPlaceholderDescriptorIds,
  resolveVerifiedRemovableConcepts,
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

function makeInterventionGenericBlock(): MappedBlock {
  return {
    picoType: 'I',
    originalText: 'médicaments commercialisés en France utilisés en soins primaires',
    descriptor: 'Pharmaceutical Preparations',
    meshId: 'D004364',
    descriptors: [
      {
        descriptor: 'Pharmaceutical Preparations',
        meshId: 'D004364',
        noExp: false,
        isMajor: false
      }
    ],
    entryTerms: ['pharmaceutical preparations'],
    selectedQualifiers: [],
    structuredAxis: {
      axis: 'I',
      active: true,
      role: 'therapeutic_class',
      groups: [
        {
          id: 'I-grp-generic',
          kind: 'drug_class',
          conceptEn: 'Pharmaceutical Preparations',
          labelFr: 'Médicaments',
          meshDescriptors: ['Pharmaceutical Preparations'],
          scrTerms: [],
          freeTermsEn: ['pharmaceutical preparations'],
          resolutionStatus: 'resolved_mesh'
        }
      ]
    },
    descriptorMetadata: {
      'Pharmaceutical Preparations': {
        descriptor: 'Pharmaceutical Preparations',
        meshId: 'D004364',
        noExp: false,
        isMajor: false
      }
    }
  };
}

function makeOutcomeMultiDescriptorBlock(): MappedBlock {
  return {
    picoType: 'O',
    originalText: 'Syndrome parkinsonien médicamenteux et autonomie fonctionnelle',
    descriptor: 'Parkinsonian Disorders',
    meshId: 'D020734',
    descriptors: [
      {
        descriptor: 'Parkinsonian Disorders',
        meshId: 'D020734',
        noExp: false,
        isMajor: false
      },
      {
        descriptor: 'Activities of Daily Living',
        meshId: 'D000203',
        noExp: false,
        isMajor: false
      }
    ],
    entryTerms: ['parkinsonism', 'activities of daily living'],
    selectedQualifiers: [],
    structuredAxis: {
      axis: 'O',
      active: true,
      role: 'outcome',
      groups: [
        {
          id: 'O-grp-1',
          kind: 'outcome',
          conceptEn: 'Parkinsonian Disorders',
          labelFr: 'Syndrome parkinsonien',
          meshDescriptors: ['Parkinsonian Disorders'],
          scrTerms: [],
          freeTermsEn: ['parkinsonism'],
          resolutionStatus: 'resolved_mesh'
        },
        {
          id: 'O-grp-2',
          kind: 'outcome',
          conceptEn: 'Activities of Daily Living',
          labelFr: 'Activités de la vie quotidienne',
          meshDescriptors: ['Activities of Daily Living'],
          scrTerms: [],
          freeTermsEn: ['activities of daily living'],
          resolutionStatus: 'resolved_mesh'
        }
      ]
    },
    descriptorMetadata: {
      'Parkinsonian Disorders': {
        descriptor: 'Parkinsonian Disorders',
        meshId: 'D020734',
        noExp: false,
        isMajor: false
      },
      'Activities of Daily Living': {
        descriptor: 'Activities of Daily Living',
        meshId: 'D000203',
        noExp: false,
        isMajor: false
      }
    }
  };
}

function makeSingleDescriptorPopulationBlock(): MappedBlock {
  return {
    picoType: 'P',
    originalText: 'Patients âgés',
    descriptor: 'Aged',
    meshId: 'D000368',
    descriptors: [
      {
        descriptor: 'Aged',
        meshId: 'D000368',
        noExp: false,
        isMajor: false
      }
    ],
    entryTerms: [],
    selectedQualifiers: [],
    structuredAxis: {
      axis: 'P',
      active: true,
      role: 'population',
      groups: [
        {
          id: 'P-only',
          kind: 'condition',
          conceptEn: 'Aged',
          labelFr: 'Patients âgés',
          meshDescriptors: ['Aged'],
          scrTerms: [],
          freeTermsEn: [],
          resolutionStatus: 'resolved_mesh'
        }
      ]
    }
  };
}

describe('LOT G — Refonte UX Étape 2 : CTA unifié, déduplication 3 zones & suggestions vérifiées', () => {
  beforeAll(async () => {
    await loadPharmaIndex();
  });

  describe('(a) resolveRefinementCtaState — priorité absolue à refresh_pubmed_and_audit', () => {
    it('retourne refresh_pubmed_and_audit dès que isPubMedQueryModified === true (même si stale, converged ou editorial)', () => {
      const afterManualToggle = resolveRefinementCtaState({
        computedPressStatus: 'needs_refinement',
        isStrategyConverged: false,
        isPatchStabilized: false,
        isAiAuditStale: true,
        isPubMedQueryModified: true,
        refinementCount: 0,
        hitCount: 1200,
        observations: [
          {
            severity: 'warning',
            text: 'Ajouter un synonyme',
            resolutionOwner: 'auto_patchable'
          }
        ]
      });
      expect(afterManualToggle.state).toBe('refresh_pubmed_and_audit');

      const evenOnZeroHitsOrError = resolveRefinementCtaState({
        computedPressStatus: 'revision_required',
        isStrategyConverged: false,
        isPatchStabilized: false,
        isAiAuditStale: false,
        isPubMedQueryModified: true,
        refinementCount: 0,
        hitCount: 0,
        pubmedError: 'Timeout',
        observations: []
      });
      expect(evenOnZeroHitsOrError.state).toBe('refresh_pubmed_and_audit');
    });

    it('conserve re_audit lorsque isAiAuditStale === true et isPubMedQueryModified === false', () => {
      const afterVolumeOnlyTest = resolveRefinementCtaState({
        computedPressStatus: 'needs_refinement',
        isStrategyConverged: false,
        isPatchStabilized: false,
        isAiAuditStale: true,
        isPubMedQueryModified: false,
        refinementCount: 1,
        hitCount: 420,
        observations: [
          {
            severity: 'warning',
            text: 'Définir les classes',
            resolutionOwner: 'user_editorial_decision'
          }
        ]
      });
      expect(afterVolumeOnlyTest.state).toBe('re_audit');
    });
  });

  describe('(b) partitionAuditObservations — séparation stricte 3 seaux sans doublon', () => {
    it('partitionne editorialDecisions, attentionItems et okItems y compris sur rapports hérités sans resolutionOwner', () => {
      const result = partitionAuditObservations([
        {
          severity: 'warning',
          text: 'Définir les classes thérapeutiques cibles sur I.',
          resolutionOwner: 'user_editorial_decision'
        },
        {
          severity: 'warning',
          text: 'Ajouter le synonyme tardive dyskinesia.',
          resolutionOwner: 'auto_patchable'
        },
        {
          severity: 'info',
          text: 'Vérifier la commercialisation en France au dépouillement.',
          resolutionOwner: 'screening_stage'
        },
        '⚠️ Alerte héritée sans resolutionOwner',
        '✅ Point conforme hérité sans resolutionOwner',
        {
          severity: 'ok',
          text: 'Structure booléenne conforme PRESS.',
          resolutionOwner: 'none'
        }
      ]);

      expect(result.editorialDecisions).toHaveLength(1);
      expect(result.editorialDecisions[0]?.text).toContain('classes thérapeutiques');

      expect(result.autoPatchableWarnings.map((i) => i.text)).toEqual([
        'Ajouter le synonyme tardive dyskinesia.',
        'Alerte héritée sans resolutionOwner'
      ]);
      expect(result.screeningNotes.map((i) => i.text)).toEqual([
        'Vérifier la commercialisation en France au dépouillement.'
      ]);
      expect(result.informativeNotes).toEqual([]);
      expect(result.attentionItems).toHaveLength(3);
      expect(
        result.attentionItems.some((i) => i.resolutionOwner === 'user_editorial_decision')
      ).toBe(false);

      expect(result.okItems).toHaveLength(2);
      expect(result.okItems.map((i) => i.text)).toEqual([
        'Point conforme hérité sans resolutionOwner',
        'Structure booléenne conforme PRESS.'
      ]);
    });
  });

  describe('(c) resolveVerifiedPharmaHints — résolution BDPM haute précision & 0 faux positif', () => {
    it('résout FR/EN/DCI, rejette un hint halluciné ET rejette un faux match sur stopword générique', () => {
      const genericBlock = makeInterventionGenericBlock();
      const resolved = resolveVerifiedPharmaHints(
        [
          'Antipsychotiques',
          'Proton Pump Inhibitors',
          'metoclopramide',
          'Dopamine receptor blockers',
          'Classe imaginaire XYZ-999',
          'agents inhibitors blockers'
        ],
        genericBlock,
        5
      );

      const uis = resolved.map((c) => c.meshUi);
      expect(uis).toContain('D014150'); // Antipsychotic Agents
      expect(uis).toContain('D054328'); // Proton Pump Inhibitors
      // "Dopamine receptor blockers" ne doit JAMAIS matcher Beta-Blockers (D000319 / C07AA / C07AB)
      expect(
        resolved.some((c) => /beta[- ]?blocker|adrenergic beta/i.test(c.meshLabel))
      ).toBe(false);
      // Aucun libellé inventé ni bruit purement générique
      expect(resolved.every((c) => c.molecules.length > 0)).toBe(true);
    });

    it('exclut une classe déjà présente et consomme les puces au fil des clics (remplace D004364 puis ajoute en OR)', () => {
      const genericBlock = makeInterventionGenericBlock();
      const hints = ['Antipsychotiques', 'Proton Pump Inhibitors'];

      const firstPass = resolveVerifiedPharmaHints(hints, genericBlock, 5);
      expect(firstPass.map((c) => c.meshUi)).toEqual(['D014150', 'D054328']);

      // 1er clic : remplace D004364 par D014150
      const genericIds = getGenericPlaceholderDescriptorIds(genericBlock);
      const afterFirstClick = addPharmaClassToBlock(genericBlock, firstPass[0], {
        replaceGenericDescriptorIds: genericIds
      });
      expect(afterFirstClick.descriptors.map((d) => d.meshId)).toEqual(['D014150']);

      // D014150 est consommée, D054328 reste cliquable
      const secondPass = resolveVerifiedPharmaHints(hints, afterFirstClick, 5);
      expect(secondPass.map((c) => c.meshUi)).toEqual(['D054328']);

      // 2e clic : aucun générique restant -> ajoute D054328 en OR sans écraser D014150
      const genericIdsAfterFirst = getGenericPlaceholderDescriptorIds(afterFirstClick);
      expect(genericIdsAfterFirst).toEqual([]);
      const afterSecondClick = addPharmaClassToBlock(afterFirstClick, secondPass[0]);
      expect(afterSecondClick.descriptors.map((d) => d.meshId)).toEqual(['D014150', 'D054328']);

      // Les 2 classes sont maintenant présentes -> 0 puce restante
      expect(resolveVerifiedPharmaHints(hints, afterSecondClick, 5)).toEqual([]);
    });
  });

  describe('(d) resolveVerifiedRemovableConcepts — validation stricte & garde last_emittable_term', () => {
    it('valide un descripteur existant sur le bon axe, rejette un libellé halluciné, un mauvais axe et le dernier terme émettable', () => {
      const blocks: MappedBlock[] = [
        makeSingleDescriptorPopulationBlock(),
        makeInterventionGenericBlock(),
        makeOutcomeMultiDescriptorBlock()
      ];

      const verified = resolveVerifiedRemovableConcepts(blocks, [
        { axis: 'O', targetLabel: 'Activities of Daily Living' },
        { axis: 'O', targetLabel: 'Descripteur Halluciné Inexistant' },
        { axis: 'I', targetLabel: 'Activities of Daily Living' }, // mauvais axe
        { axis: 'P', targetLabel: 'Aged' } // bloqué par last_emittable_term
      ]);

      expect(verified).toHaveLength(1);
      expect(verified[0]?.axis).toBe('O');
      expect(verified[0]?.descriptor).toBe('Activities of Daily Living');
      expect(verified[0]?.meshId).toBe('D000203');
    });
  });

  describe('(e) Rétrocompatibilité aiAuditAndCritiqueQuery & bruit lexical FR', () => {
    beforeEach(() => {
      vi.stubGlobal('localStorage', createMemoryStorage());
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-lot-g-key-123456',
        fastModel: DEFAULT_FAST_MODEL,
        reasoningModel: DEFAULT_REASONING_MODEL
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('accepte un ancien mock OpenAI sans suggestedPharmaClassHints ni suggestedRemovableConcepts et parse les nouveaux champs quand présents', async () => {
      // 1. Ancien format sans les 2 nouveaux champs
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          makeOpenAiJsonResponse({
            observations: [
              {
                severity: 'ok',
                text: 'Équation bien structurée.',
                resolutionOwner: 'none'
              }
            ],
            recommendations: []
          })
        )
      );

      const legacyRes = await aiAuditAndCritiqueQuery(
        { p: 'Adultes', i: 'Antipsychotiques', c: '', o: 'Syndrome parkinsonien' },
        '("Antipsychotic Agents"[Mesh]) AND ("Parkinsonian Disorders"[Mesh])',
        ['Antipsychotic Agents', 'Parkinsonian Disorders'],
        240,
        ['Antipsychotic-induced parkinsonism']
      );
      expect(legacyRes?.observations).toHaveLength(1);
      expect(legacyRes?.suggestedPharmaClassHints).toBeUndefined();
      expect(legacyRes?.suggestedRemovableConcepts).toBeUndefined();

      // 2. Nouveau format avec suggestedPharmaClassHints + suggestedRemovableConcepts
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          makeOpenAiJsonResponse({
            observations: [
              {
                severity: 'warning',
                text: 'Axe I générique : préciser les classes cibles.',
                resolutionOwner: 'user_editorial_decision'
              }
            ],
            recommendations: [
              {
                text: 'Sélectionner les classes pharmacologiques pertinentes.',
                resolutionOwner: 'user_editorial_decision'
              }
            ],
            suggestedPharmaClassHints: ['Antipsychotiques', 'Antiémétiques'],
            suggestedRemovableConcepts: [
              { axis: 'O', targetLabel: 'Activities of Daily Living' }
            ]
          })
        )
      );

      const structuredRes = await aiAuditAndCritiqueQuery(
        { p: 'Adultes', i: 'Médicaments commercialisés', c: '', o: 'Syndrome parkinsonien' },
        '("Pharmaceutical Preparations"[Mesh]) AND ("Parkinsonian Disorders"[Mesh])',
        ['Pharmaceutical Preparations', 'Parkinsonian Disorders'],
        4500,
        ['Drug-induced parkinsonism']
      );
      expect(structuredRes?.suggestedPharmaClassHints).toEqual([
        'Antipsychotiques',
        'Antiémétiques'
      ]);
      expect(structuredRes?.suggestedRemovableConcepts).toEqual([
        { axis: 'O', targetLabel: 'Activities of Daily Living' }
      ]);
    });

    it('findMissingUserTermsInQuery ne signale plus les participes français utilisés / commercialisés', () => {
      const missing = findMissingUserTermsInQuery(
        [
          {
            picoType: 'I',
            text: 'médicaments commercialisés et utilisés en soins primaires'
          }
        ],
        [makeInterventionGenericBlock()],
        '("Pharmaceutical Preparations"[Mesh] OR "primary health care"[tiab])'
      );
      const lowered = missing.map((m) => m.toLowerCase());
      expect(lowered).not.toContain('utilisés');
      expect(lowered).not.toContain('utilises');
      expect(lowered).not.toContain('commercialisés');
      expect(lowered).not.toContain('commercialises');
    });
  });
});
