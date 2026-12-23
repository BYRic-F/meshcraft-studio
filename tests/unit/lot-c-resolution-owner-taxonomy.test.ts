import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIT_CRITIQUE_JSON_SCHEMA,
  aiAuditAndCritiqueQuery,
  aiProposeQueryPatch,
  reconcileAuditWithQuery,
  saveAiConfig
} from '../../src/services/localAiService';
import {
  normalizeAuditObservations,
  resolveRefinementCtaState,
  type CritiqueReport
} from '../../src/services/rustEngineService';
import {
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL
} from '../../src/services/openAiClient';
import type { CompiledAxisInventory, StructuredAxis } from '../../src/types/structuredQuery';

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

function assertStrictSchemaNode(node: Record<string, unknown>): void {
  if (node.type === 'object') {
    expect(node.additionalProperties).toBe(false);
    const props = (node.properties ?? {}) as Record<string, Record<string, unknown>>;
    const propKeys = Object.keys(props);
    const req = Array.isArray(node.required) ? (node.required as string[]) : [];
    expect(req.slice().sort()).toEqual(propKeys.slice().sort());
    for (const child of Object.values(props)) {
      assertStrictSchemaNode(child);
    }
  } else if (node.type === 'array' && node.items && typeof node.items === 'object') {
    assertStrictSchemaNode(node.items as Record<string, unknown>);
  }
}

describe('Lot C · Taxonomie resolutionOwner & UI dédiée', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    saveAiConfig({
      provider: 'openai',
      apiKey: 'sk-test-lot-c-key-123456',
      fastModel: DEFAULT_FAST_MODEL,
      reasoningModel: DEFAULT_REASONING_MODEL
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('(a) AUDIT_CRITIQUE_JSON_SCHEMA respecte strictement OpenAI json_schema (required + additionalProperties: false)', () => {
    assertStrictSchemaNode(AUDIT_CRITIQUE_JSON_SCHEMA.schema);
    const props = AUDIT_CRITIQUE_JSON_SCHEMA.schema.properties as Record<string, Record<string, unknown>>;
    const obsItemProps = (props.observations.items as Record<string, unknown>).properties as Record<
      string,
      Record<string, unknown>
    >;
    const recItemProps = (props.recommendations.items as Record<string, unknown>).properties as Record<
      string,
      Record<string, unknown>
    >;

    expect(obsItemProps.resolutionOwner.enum).toEqual([
      'auto_patchable',
      'user_editorial_decision',
      'screening_stage',
      'none'
    ]);
    expect(recItemProps.resolutionOwner.enum).toEqual([
      'auto_patchable',
      'user_editorial_decision',
      'screening_stage',
      'none'
    ]);

    expect(props.suggestedPharmaClassHints.type).toBe('array');
    expect((props.suggestedPharmaClassHints.items as Record<string, unknown>).type).toBe('string');

    expect(props.suggestedRemovableConcepts.type).toBe('array');
    const removableItemProps = (
      props.suggestedRemovableConcepts.items as Record<string, unknown>
    ).properties as Record<string, Record<string, unknown>>;
    expect(removableItemProps.axis.enum).toEqual(['P', 'I', 'C', 'O', 'NOT']);
    expect(removableItemProps.targetLabel.type).toBe('string');

    expect(props.suggestedAxesToTest.type).toBe('array');
    expect((props.suggestedAxesToTest.items as Record<string, unknown>).enum).toEqual(['C', 'O']);
  });

  it('(b) rétrocompatibilité : normalizeAuditObservations n injecte pas resolutionOwner par défaut et aiAuditAndCritiqueQuery accepte legacy string[] + format structuré', async () => {
    const mixed = normalizeAuditObservations([
      { severity: 'ok', text: 'Structure conforme' },
      '⚠️ Chaîne héritée',
      {
        severity: 'warning',
        text: 'Définir les classes médicamenteuses ciblées sur I.',
        resolutionOwner: 'user_editorial_decision'
      }
    ]);

    expect(mixed).toEqual([
      { severity: 'ok', text: 'Structure conforme' },
      { severity: 'warning', text: 'Chaîne héritée' },
      {
        severity: 'warning',
        text: 'Définir les classes médicamenteuses ciblées sur I.',
        resolutionOwner: 'user_editorial_decision'
      }
    ]);
    expect('resolutionOwner' in mixed[0]).toBe(false);
    expect('resolutionOwner' in mixed[1]).toBe(false);

    // 1. Ancien format mocké (recommendations: string[] et observations sans resolutionOwner)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeOpenAiJsonResponse({
          observations: [{ severity: 'warning', text: 'Ajouter dabigatran.' }],
          recommendations: ['Ajouter dabigatran en texte libre.']
        })
      )
    );

    const legacyAudit = await aiAuditAndCritiqueQuery(
      { p: 'FA', i: 'AOD', c: '', o: 'AVC' },
      '("Atrial Fibrillation"[Mesh]) AND ("apixaban"[nm])',
      ['Atrial Fibrillation'],
      180,
      []
    );
    expect(legacyAudit?.recommendations).toEqual(['Ajouter dabigatran en texte libre.']);
    expect(legacyAudit?.structuredRecommendations).toBeUndefined();
    expect(legacyAudit?.observations[0]).toEqual({ severity: 'warning', text: 'Ajouter dabigatran.' });

    // 2. Nouveau format structuré (observations + recommendations typés resolutionOwner)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeOpenAiJsonResponse({
          observations: [
            {
              severity: 'warning',
              text: 'Axe I générique : sélectionner les classes thérapeutiques cibles.',
              resolutionOwner: 'user_editorial_decision'
            },
            {
              severity: 'info',
              text: 'Vérifier la commercialisation en France au dépouillement.',
              resolutionOwner: 'screening_stage'
            }
          ],
          recommendations: [
            {
              text: 'Sélectionner les classes pharmacologiques via les tiroirs BDPM.',
              resolutionOwner: 'user_editorial_decision'
            },
            {
              text: 'Ajouter "extrapyramidal symptoms" sur O.',
              resolutionOwner: 'auto_patchable'
            }
          ]
        })
      )
    );

    const structuredAudit = await aiAuditAndCritiqueQuery(
      { p: '', i: 'médicaments', c: '', o: 'syndrome parkinsonien médicamenteux' },
      '("Parkinsonian Disorders/chemically induced"[Mesh] OR parkinsonis*[tiab])',
      ['Parkinsonian Disorders'],
      450,
      []
    );

    expect(structuredAudit?.observations[0].resolutionOwner).toBe('user_editorial_decision');
    expect(structuredAudit?.observations[1].resolutionOwner).toBe('screening_stage');
    expect(structuredAudit?.recommendations).toEqual([
      'Sélectionner les classes pharmacologiques via les tiroirs BDPM.',
      'Ajouter "extrapyramidal symptoms" sur O.'
    ]);
    expect(structuredAudit?.structuredRecommendations).toEqual([
      {
        text: 'Sélectionner les classes pharmacologiques via les tiroirs BDPM.',
        resolutionOwner: 'user_editorial_decision'
      },
      {
        text: 'Ajouter "extrapyramidal symptoms" sur O.',
        resolutionOwner: 'auto_patchable'
      }
    ]);
  });

  it('(c) reconcileAuditWithQuery filtre recommendations et structuredRecommendations en parallèle', () => {
    const pubmedQuery =
      '("Parkinsonian Disorders/chemically induced"[Mesh] OR parkinsonis*[tiab])';
    const compiledInventory: CompiledAxisInventory[] = [
      {
        axis: 'O',
        meshTermsEmitted: ['"Parkinsonian Disorders/chemically induced"[Mesh]'],
        scrTermsEmitted: [],
        twTermsEmitted: [],
        truncationsEmitted: ['parkinsonis*[tiab]'],
        tiabTermsEmitted: [],
        prunedBySubsumption: ['drug-induced parkinsonism']
      }
    ];

    const reconciled = reconcileAuditWithQuery(
      {
        observations: [],
        recommendations: [
          'Ajouter "drug-induced parkinsonism" sur O.',
          'Sélectionner les classes thérapeutiques cibles sur I.'
        ],
        structuredRecommendations: [
          {
            text: 'Ajouter "drug-induced parkinsonism" sur O.',
            resolutionOwner: 'auto_patchable'
          },
          {
            text: 'Sélectionner les classes thérapeutiques cibles sur I.',
            resolutionOwner: 'user_editorial_decision'
          }
        ]
      },
      pubmedQuery,
      compiledInventory
    );

    expect(reconciled.recommendations).toEqual([
      'Sélectionner les classes thérapeutiques cibles sur I.'
    ]);
    expect(reconciled.structuredRecommendations).toEqual([
      {
        text: 'Sélectionner les classes thérapeutiques cibles sur I.',
        resolutionOwner: 'user_editorial_decision'
      }
    ]);
  });

  it('(d) aiProposeQueryPatch filtre user_editorial_decision / screening_stage / none et conserve auto_patchable + rapports hérités', async () => {
    const sampleAxes: StructuredAxis[] = [
      {
        picoType: 'O',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'o-1',
            labelFr: 'parkinsonisme',
            conceptEn: 'Parkinsonian Disorders',
            kind: 'outcome',
            meshDescriptors: ['Parkinsonian Disorders'],
            scrTerms: [],
            freeTermsEn: ['secondary parkinsonism'],
            resolutionState: 'mesh'
          }
        ]
      }
    ];

    let capturedUser = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        capturedUser = body.messages?.find((m) => m.role === 'user')?.content || '';
        return makeOpenAiJsonResponse({ rationaleFr: 'OK', operations: [] });
      })
    );

    // 1. Rapport typé : seuls les auto_patchable doivent parvenir à l'Affineur
    const typedReport: CritiqueReport = {
      score: 78,
      observations: [
        {
          severity: 'warning',
          text: 'AUTO_TARGET: Ajouter extrapyramidal symptoms sur O.',
          resolutionOwner: 'auto_patchable'
        },
        {
          severity: 'warning',
          text: 'EDITORIAL_ONLY: Définir la liste de classes thérapeutiques françaises sur I.',
          resolutionOwner: 'user_editorial_decision'
        },
        {
          severity: 'info',
          text: 'SCREENING_ONLY: Vérifier la commercialisation France au dépouillement.',
          resolutionOwner: 'screening_stage'
        },
        {
          severity: 'ok',
          text: 'NONE_ONLY: Syntaxe valide.',
          resolutionOwner: 'none'
        }
      ],
      recommendations: [
        'AUTO_REC: Ajouter extrapyramidal symptoms',
        'EDITORIAL_REC: Choisir les classes dans les tiroirs BDPM'
      ],
      structuredRecommendations: [
        { text: 'AUTO_REC: Ajouter extrapyramidal symptoms', resolutionOwner: 'auto_patchable' },
        {
          text: 'EDITORIAL_REC: Choisir les classes dans les tiroirs BDPM',
          resolutionOwner: 'user_editorial_decision'
        }
      ]
    };

    await aiProposeQueryPatch(
      sampleAxes,
      typedReport,
      { p: '', i: 'médicaments', c: '', o: 'parkinsonisme' },
      { p: false, i: true, c: false, o: true, not: false }
    );

    expect(capturedUser).toContain('AUTO_TARGET');
    expect(capturedUser).toContain('AUTO_REC');
    expect(capturedUser).not.toContain('EDITORIAL_ONLY');
    expect(capturedUser).not.toContain('SCREENING_ONLY');
    expect(capturedUser).not.toContain('NONE_ONLY');
    expect(capturedUser).not.toContain('EDITORIAL_REC');

    // 2. Rapport hérité sans resolutionOwner ni structuredRecommendations : conservé intégralement
    const legacyReport: CritiqueReport = {
      score: 80,
      observations: [{ severity: 'warning', text: 'LEGACY_OBS: Manque un synonyme.' }],
      recommendations: ['LEGACY_REC: Ajouter un synonyme.']
    };

    await aiProposeQueryPatch(
      sampleAxes,
      legacyReport,
      { p: '', i: 'médicaments', c: '', o: 'parkinsonisme' },
      { p: false, i: true, c: false, o: true, not: false }
    );

    expect(capturedUser).toContain('LEGACY_OBS');
    expect(capturedUser).toContain('LEGACY_REC');
  });

  it('(e) resolveRefinementCtaState distingue les 6 états UI sans faux badge vert sur décision éditoriale', () => {
    // 0. refresh_pubmed_and_audit prioritaire absolu dès que la requête PubMed est modifiée
    expect(
      resolveRefinementCtaState({
        computedPressStatus: 'needs_refinement',
        isStrategyConverged: false,
        isPatchStabilized: false,
        isAiAuditStale: true,
        isPubMedQueryModified: true,
        refinementCount: 0,
        hitCount: 300,
        observations: []
      }).state
    ).toBe('refresh_pubmed_and_audit');

    // 1. re_audit prioritaire quand stale et requête non modifiée
    expect(
      resolveRefinementCtaState({
        computedPressStatus: 'compliant',
        isStrategyConverged: false,
        isPatchStabilized: false,
        isAiAuditStale: true,
        isPubMedQueryModified: false,
        refinementCount: 0,
        hitCount: 300,
        observations: []
      }).state
    ).toBe('re_audit');

    // 2. converged_green : conforme + 0 décision éditoriale
    expect(
      resolveRefinementCtaState({
        computedPressStatus: 'compliant',
        isStrategyConverged: true,
        isPatchStabilized: false,
        isAiAuditStale: false,
        isPubMedQueryModified: false,
        refinementCount: 1,
        hitCount: 300,
        observations: [{ severity: 'ok', text: 'Conforme', resolutionOwner: 'none' }]
      }).state
    ).toBe('converged_green');

    // 3a. editorial_decision_required dès tour 0 si 0 warning auto_patchable mais décision éditoriale présente
    const editorialTurn0 = resolveRefinementCtaState({
      computedPressStatus: 'needs_refinement',
      isStrategyConverged: false,
      isPatchStabilized: false,
      isAiAuditStale: false,
      isPubMedQueryModified: false,
      refinementCount: 0,
      hitCount: 540,
      observations: [
        {
          severity: 'warning',
          text: 'Définir les classes thérapeutiques cibles sur I.',
          resolutionOwner: 'user_editorial_decision'
        }
      ]
    });
    expect(editorialTurn0.state).toBe('editorial_decision_required');
    expect(editorialTurn0.autoPatchableWarningCount).toBe(0);
    expect(editorialTurn0.editorialDecisionCount).toBe(1);

    // 3b. Même avec refinementCount >= 2 (isStrategyConverged=true), une décision éditoriale reste ambre (jamais vert!)
    expect(
      resolveRefinementCtaState({
        computedPressStatus: 'needs_refinement',
        isStrategyConverged: true,
        isPatchStabilized: false,
        isAiAuditStale: false,
        isPubMedQueryModified: false,
        refinementCount: 2,
        hitCount: 540,
        observations: [
          {
            severity: 'warning',
            text: 'Auto résiduel',
            resolutionOwner: 'auto_patchable'
          },
          {
            severity: 'warning',
            text: 'Choix de périmètre utilisateur',
            resolutionOwner: 'user_editorial_decision'
          }
        ]
      }).state
    ).toBe('editorial_decision_required');

    // 4. stabilized_neutral : patch stabilisé (no-op) sans décision éditoriale
    expect(
      resolveRefinementCtaState({
        computedPressStatus: 'needs_refinement',
        isStrategyConverged: false,
        isPatchStabilized: true,
        isAiAuditStale: false,
        isPubMedQueryModified: false,
        refinementCount: 1,
        hitCount: 400,
        observations: [
          { severity: 'warning', text: 'Point résiduel', resolutionOwner: 'auto_patchable' }
        ]
      }).state
    ).toBe('stabilized_neutral');

    // 5. optimize : warning auto_patchable présent, non stabilisé, < 2 tours
    expect(
      resolveRefinementCtaState({
        computedPressStatus: 'needs_refinement',
        isStrategyConverged: false,
        isPatchStabilized: false,
        isAiAuditStale: false,
        isPubMedQueryModified: false,
        refinementCount: 0,
        hitCount: 400,
        observations: [
          { severity: 'warning', text: 'Ajouter synonyme', resolutionOwner: 'auto_patchable' }
        ]
      }).state
    ).toBe('optimize');

    // Garde-fou : revision_required ou 0 notice reste toujours en optimize (jamais convergé/stabilisé)
    expect(
      resolveRefinementCtaState({
        computedPressStatus: 'revision_required',
        isStrategyConverged: false,
        isPatchStabilized: true,
        isAiAuditStale: false,
        isPubMedQueryModified: false,
        refinementCount: 2,
        hitCount: 0,
        observations: [
          {
            severity: 'warning',
            text: 'Décision éditoriale',
            resolutionOwner: 'user_editorial_decision'
          }
        ]
      }).state
    ).toBe('optimize');
  });
});
