import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiAuditAndCritiqueQuery,
  enforceAuditResolutionOwnerGuardrails,
  isOutcomeDeactivationRecommendationText,
  saveAiConfig
} from '../../src/services/localAiService';
import {
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL
} from '../../src/services/openAiClient';
import { enDictionary, frDictionary } from '../../src/i18n';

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
      return store.has(key) ? store.get(key)! : null;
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

function makeOpenAiJsonResponse(contentObj: unknown, model: string = DEFAULT_REASONING_MODEL): Response {
  return new Response(
    JSON.stringify({
      model,
      choices: [
        {
          message: {
            content: JSON.stringify(contentObj)
          }
        }
      ]
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

describe('Micro-Lot E · Finitions Audit / Affineur / UI (seuil 2 500 axe O, phrasing éditorial, libellé 0 op)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    saveAiConfig({
      provider: 'openai',
      apiKey: 'sk-test-lot-e-key-123456',
      fastModel: DEFAULT_FAST_MODEL,
      reasoningModel: DEFAULT_REASONING_MODEL
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('(a) reclasse en user_editorial_decision toute suggestion de désactivation de l axe O quand articleCount >= 2500, et conserve auto_patchable sous 2500', async () => {
    expect(isOutcomeDeactivationRecommendationText("Désactiver l'axe O pour élargir la sensibilité.")).toBe(true);
    expect(isOutcomeDeactivationRecommendationText("Tester une version sans l'axe O (critère de jugement).")).toBe(true);
    expect(isOutcomeDeactivationRecommendationText('Remove outcome axis O to improve recall.')).toBe(true);
    expect(isOutcomeDeactivationRecommendationText('Ajouter le synonyme "extrapyramidal symptoms" sur O.')).toBe(false);

    const sampleAudit = {
      observations: [
        {
          severity: 'warning' as const,
          text: "Tester une version sans l'axe O pour éviter de manquer des études.",
          resolutionOwner: 'auto_patchable' as const
        },
        {
          severity: 'warning' as const,
          text: 'Ajouter "extrapyramidal symptoms" sur l axe O.',
          resolutionOwner: 'auto_patchable' as const
        }
      ],
      structuredRecommendations: [
        {
          text: "Désactiver temporairement l'axe O dans l'équation.",
          resolutionOwner: 'auto_patchable' as const
        },
        {
          text: 'Ajouter "extrapyramidal symptoms" en texte libre.',
          resolutionOwner: 'auto_patchable' as const
        }
      ]
    };

    // Volume >= 2 500 : seul le constat de désactivation de O bascule en user_editorial_decision
    const guardedHigh = enforceAuditResolutionOwnerGuardrails(sampleAudit, 3200);
    expect(guardedHigh.observations[0].resolutionOwner).toBe('user_editorial_decision');
    expect(guardedHigh.observations[1].resolutionOwner).toBe('auto_patchable');
    expect(guardedHigh.structuredRecommendations?.[0].resolutionOwner).toBe('user_editorial_decision');
    expect(guardedHigh.structuredRecommendations?.[1].resolutionOwner).toBe('auto_patchable');

    // Volume < 2 500 : auto_patchable est intégralement préservé
    const guardedLow = enforceAuditResolutionOwnerGuardrails(sampleAudit, 1200);
    expect(guardedLow.observations[0].resolutionOwner).toBe('auto_patchable');
    expect(guardedLow.structuredRecommendations?.[0].resolutionOwner).toBe('auto_patchable');

    // Intégration bout-en-bout dans aiAuditAndCritiqueQuery à volume >= 2 500
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeOpenAiJsonResponse({
          observations: sampleAudit.observations,
          recommendations: sampleAudit.structuredRecommendations
        })
      )
    );

    const auditedHigh = await aiAuditAndCritiqueQuery(
      { p: 'Adultes', i: 'Antipsychotiques', c: '', o: 'Syndrome parkinsonien' },
      '("Antipsychotic Agents"[Mesh]) AND ("Parkinsonian Disorders"[Mesh])',
      ['Antipsychotic Agents', 'Parkinsonian Disorders'],
      4100,
      []
    );
    expect(auditedHigh?.observations[0].resolutionOwner).toBe('user_editorial_decision');
    expect(auditedHigh?.observations[1].resolutionOwner).toBe('auto_patchable');
    expect(auditedHigh?.structuredRecommendations?.[0].resolutionOwner).toBe('user_editorial_decision');
    expect(auditedHigh?.structuredRecommendations?.[1].resolutionOwner).toBe('auto_patchable');
  });

  it('(b) injecte le seuil 2 500 pour deactivate_axis(O) et les règles de phrasing neutre d arbitrage ouvert dans les prompts Audit', async () => {
    let capturedSystem = '';
    let capturedUser = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        capturedSystem = body.messages?.find((m) => m.role === 'system')?.content || '';
        capturedUser = body.messages?.find((m) => m.role === 'user')?.content || '';
        return makeOpenAiJsonResponse({
          observations: [
            {
              severity: 'warning',
              text: 'Arbitrage éditorial toujours ouvert sur les classes thérapeutiques de l axe I.',
              resolutionOwner: 'user_editorial_decision'
            }
          ],
          recommendations: []
        });
      })
    );

    await aiAuditAndCritiqueQuery(
      { p: '', i: 'médicaments', c: '', o: 'syndrome parkinsonien médicamenteux' },
      '("Pharmaceutical Preparations"[Mesh]) AND ("Parkinsonian Disorders/chemically induced"[Mesh])',
      ['Pharmaceutical Preparations', 'Parkinsonian Disorders'],
      4500,
      [],
      {
        iteration: 2,
        previousWarnings: ['Axe I trop générique.'],
        changesSummary: '[I] -synonymes: drug'
      }
    );

    expect(capturedSystem).toContain('2 500');
    expect(capturedSystem).toContain('deactivate_axis("O")');
    expect(capturedSystem).toContain('Arbitrage éditorial toujours ouvert');
    expect(capturedSystem).toContain('remains unresolved');
    expect(capturedUser).toContain('Arbitrage éditorial toujours ouvert');
    expect(capturedUser).toContain('remains unresolved');
  });

  it('(c) expose le libellé factuel FR et EN lorsque l aperçu d affinage renvoie 0 opération', () => {
    expect(frDictionary.step2.patchNoChangesCompliantNotice).toBe(
      'Aucun ajustement automatique supplémentaire applicable.'
    );
    expect(enDictionary.step2.patchNoChangesCompliantNotice).toBe(
      'No additional automatic adjustment applicable.'
    );
  });
});
