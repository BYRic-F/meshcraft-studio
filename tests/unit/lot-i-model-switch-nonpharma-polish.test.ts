import { afterEach, describe, expect, it, vi } from 'vitest';
import { callOpenAiStructured } from '../../src/services/openAiClient';
import { getRoleModelConfig } from '../../src/services/modelRegistry';
import {
  canShowDeactivateComparatorEditorialShortcut,
  isLikelyPharmaAxisBlock,
  shouldShowAddPharmaClassShortcut,
  type MappedBlock
} from '../../src/services/multiAgentWorkflow';

function makeUltrasonographyBlock(overrides?: Partial<MappedBlock>): MappedBlock {
  return {
    picoType: 'I',
    originalText: 'échographie clinique sans médicament en soins primaires',
    descriptor: 'Ultrasonography',
    meshId: 'D014463',
    descriptors: [
      {
        descriptor: 'Ultrasonography',
        meshId: 'D014463',
        noExp: false,
        isMajor: false,
        treeNumbers: ['E01.370.350.850']
      }
    ],
    entryTerms: ['ultrasonography', 'ultrasound'],
    selectedQualifiers: [],
    structuredAxis: {
      axis: 'I',
      active: true,
      role: 'therapeutic_class',
      groups: [
        {
          id: 'I-us',
          kind: 'drug_class', // volontairement erroné pour tester la priorité absolue des Tree Numbers NLM
          conceptEn: 'Ultrasonography',
          labelFr: 'Échographie',
          meshDescriptors: ['Ultrasonography'],
          scrTerms: [],
          freeTermsEn: ['ultrasonography'],
          resolutionStatus: 'resolved_mesh'
        }
      ]
    },
    ...overrides
  };
}

function makeComparatorBlock(active = true): MappedBlock {
  return {
    picoType: 'C',
    active,
    originalText: 'examen clinique standard',
    descriptor: 'Physical Examination',
    meshId: 'D010808',
    descriptors: [
      {
        descriptor: 'Physical Examination',
        meshId: 'D010808',
        noExp: false,
        isMajor: false,
        treeNumbers: ['E01.370.600']
      }
    ],
    entryTerms: ['physical examination'],
    selectedQualifiers: [],
    structuredAxis: {
      axis: 'C',
      active,
      role: 'comparator',
      groups: [
        {
          id: 'C-exam',
          kind: 'procedure',
          conceptEn: 'Physical Examination',
          labelFr: 'Examen clinique',
          meshDescriptors: ['Physical Examination'],
          scrTerms: [],
          freeTermsEn: ['physical examination'],
          resolutionStatus: 'resolved_mesh'
        }
      ]
    }
  };
}

describe('MICRO-LOT I — Bascule GPT-6.1-terra, fail-fast timeout & finitions hors-pharma Étape 2', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('(a) openAiClient : un timeout client sur le modèle primaire bascule directement sur le fallback (1 seul essai sur le primaire)', async () => {
    const calledModels: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const parsed = JSON.parse(String(init?.body || '{}')) as { model?: string };
        const model = parsed.model || '';
        calledModels.push(model);

        if (calledModels.length === 1) {
          throw new DOMException('The operation timed out.', 'TimeoutError');
        }

        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ ok: true })
                }
              }
            ]
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          }
        );
      })
    );

    const res = await callOpenAiStructured<{ ok: boolean }>({
      model: 'gpt-6.1-terra',
      fallbackModels: ['gpt-6.2-sol', 'gpt-5.4'],
      prompt: 'Test timeout cascade',
      reasoningEffort: 'low',
      timeoutMs: 15000
    });

    expect(res.data).toEqual({ ok: true });
    expect(res.modelUsed).toBe('gpt-6.2-sol');
    expect(calledModels).toEqual(['gpt-6.1-terra', 'gpt-6.2-sol']);
  });

  it('(b) isLikelyPharmaAxisBlock retourne false sur D014463 Ultrasonography (E01.*) même avec g.kind=drug_class ou mot pharma dans originalText', () => {
    const usBlock = makeUltrasonographyBlock();
    expect(isLikelyPharmaAxisBlock(usBlock)).toBe(false);
    expect(
      shouldShowAddPharmaClassShortcut({
        activeIBlock: usBlock,
        verifiedPharmaHintsCount: 0,
        excludedSuperclassesCount: 0,
        pharmaMatchesCount: 0,
        editorialDecisionTexts: ["Envisager une recherche sans l'axe Comparateur."]
      })
    ).toBe(false);
  });

  it('(c) canShowDeactivateComparatorEditorialShortcut détecte les suggestions FR/EN sur C actif et bloque si C inactif ou dernier axe positif', () => {
    const usBlock = makeUltrasonographyBlock();
    const activeC = makeComparatorBlock(true);
    const inactiveC = makeComparatorBlock(false);

    expect(
      canShowDeactivateComparatorEditorialShortcut({
        blocks: [usBlock, activeC],
        editorialDecisionTexts: ["Envisager une recherche sans l'axe Comparateur pour améliorer la sensibilité."]
      })
    ).toBe(true);

    expect(
      canShowDeactivateComparatorEditorialShortcut({
        blocks: [usBlock, activeC],
        editorialDecisionTexts: ['Consider testing a query without the comparator axis.']
      })
    ).toBe(true);

    // C déjà inactif -> false
    expect(
      canShowDeactivateComparatorEditorialShortcut({
        blocks: [usBlock, inactiveC],
        editorialDecisionTexts: ["Désactiver l'axe C pour tester."]
      })
    ).toBe(false);

    // C seul axe positif actif -> false (garde-fou dernier axe)
    expect(
      canShowDeactivateComparatorEditorialShortcut({
        blocks: [{ ...usBlock, active: false }, activeC],
        editorialDecisionTexts: ["Désactiver l'axe C pour tester."]
      })
    ).toBe(false);
  });

  it('(d) getRoleModelConfig(audit_press) et getRoleModelConfig(patch_ast) utilisent gpt-6.1-terra, reasoningEffort=low et timeoutMs=45000', () => {
    const auditCfg = getRoleModelConfig('audit_press');
    const patchCfg = getRoleModelConfig('patch_ast');

    expect(auditCfg.primary).toBe('gpt-6.1-terra');
    expect(auditCfg.fallbacks).toEqual(['gpt-6.2-sol', 'gpt-5.4', 'gpt-6-luna']);
    expect(auditCfg.reasoningEffort).toBe('low');
    expect(auditCfg.timeoutMs).toBe(45000);

    expect(patchCfg.primary).toBe('gpt-6.1-terra');
    expect(patchCfg.fallbacks).toEqual(['gpt-6.2-sol', 'gpt-5.4', 'gpt-6-luna']);
    expect(patchCfg.reasoningEffort).toBe('low');
    expect(patchCfg.timeoutMs).toBe(45000);
  });
});
