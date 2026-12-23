import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiAuditAndCritiqueQuery,
  reconcileAuditWithQuery,
  saveAiConfig
} from '../../src/services/localAiService';
import {
  applyIncrementalPatchPipeline,
  buildQuerySyntax,
  type MappedBlock,
  type PipelineResultData
} from '../../src/services/multiAgentWorkflow';
import { applyQueryPatchTransaction } from '../../src/services/queryPatchEngine';
import {
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL
} from '../../src/services/openAiClient';
import type {
  CompiledAxisInventory,
  ConceptGroup,
  StructuredAxis
} from '../../src/types/structuredQuery';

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

function makeGroup(
  overrides: Partial<ConceptGroup> & Pick<ConceptGroup, 'id' | 'conceptEn' | 'kind'>
): ConceptGroup {
  return {
    labelFr: overrides.labelFr ?? overrides.conceptEn,
    broaderMeshRoot: overrides.broaderMeshRoot,
    meshDescriptors: overrides.meshDescriptors ?? [],
    scrTerms: overrides.scrTerms ?? [],
    freeTermsEn: overrides.freeTermsEn ?? [],
    resolutionState: overrides.resolutionState ?? 'free_text',
    lockedByUser: overrides.lockedByUser,
    excludedByCochraneDefault: overrides.excludedByCochraneDefault,
    ...overrides
  };
}

describe('Lot A · Contrat de vérité post-compilation (prunedBySubsumption, reconcile, disableTruncation, add_group, postCommitSummary)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    saveAiConfig({
      provider: 'openai',
      apiKey: 'sk-test-lot-a-key-123456',
      fastModel: DEFAULT_FAST_MODEL,
      reasoningModel: DEFAULT_REASONING_MODEL
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('(a) propage prunedBySubsumption dans compiledInventory et formate terme -> stem* dans le prompt Audit', async () => {
    const oAxis: StructuredAxis = {
      picoType: 'O',
      active: true,
      interGroupOperator: 'OR',
      groups: [
        makeGroup({
          id: 'o-1',
          labelFr: 'syndrome parkinsonien médicamenteux',
          conceptEn: 'Parkinsonian Disorders',
          kind: 'outcome',
          meshDescriptors: ['Parkinsonian Disorders'],
          freeTermsEn: [
            'secondary parkinsonism',
            'drug-induced parkinsonism',
            'iatrogenic parkinsonism',
            'parkinsonian syndrome'
          ],
          resolutionState: 'mesh'
        })
      ]
    };

    const oBlock: MappedBlock = {
      picoType: 'O',
      originalText: 'syndrome parkinsonien induit par les médicaments',
      descriptor: 'Parkinsonian Disorders',
      meshId: 'D020734',
      descriptors: [
        {
          descriptor: 'Parkinsonian Disorders',
          meshId: 'D020734',
          allowedSubheadings: ['chemically induced', 'diagnosis', 'epidemiology']
        }
      ],
      entryTerms: [...oAxis.groups[0].freeTermsEn],
      truncationTerms: [],
      selectedQualifiers: ['chemically induced'],
      allowedSubheadings: ['chemically induced', 'diagnosis', 'epidemiology'],
      impliedSubheadings: ['chemically induced'],
      structuredAxis: oAxis,
      descriptorMetadata: {
        'Parkinsonian Disorders': {
          descriptor: 'Parkinsonian Disorders',
          meshId: 'D020734',
          allowedSubheadings: ['chemically induced', 'diagnosis', 'epidemiology']
        }
      }
    };

    const built = buildQuerySyntax([oBlock], { strategy: 'balanced', useTruncation: true });
    const oInv = built.compiledInventory.find((inv) => inv.axis === 'O');
    expect(oInv).toBeDefined();
    expect(oInv?.truncationsEmitted).toContain('parkinsonis*[tiab]');
    expect(oInv?.prunedBySubsumption).toContain('drug-induced parkinsonism');
    expect(oInv?.prunedBySubsumption).toContain('iatrogenic parkinsonism');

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
          observations: [{ severity: 'ok', text: 'Couverture adéquate.' }],
          recommendations: []
        });
      })
    );

    await aiAuditAndCritiqueQuery(
      { p: '', i: '', c: '', o: 'syndrome parkinsonien médicamenteux' },
      built.pubmedQuery,
      ['Parkinsonian Disorders'],
      420,
      [],
      undefined,
      undefined,
      [{ axis: 'O', validatedDescriptors: ['Parkinsonian Disorders'], unresolvedTerms: [] }],
      built.compiledInventory
    );

    expect(capturedSystem).toContain('prunedBySubsumption');
    expect(capturedUser).toContain('prunedBySubsumption');
    expect(capturedUser).toContain('"drug-induced parkinsonism" -> parkinsonis*');
    expect(capturedUser).toContain('"iatrogenic parkinsonism" -> parkinsonis*');
  });

  it('(b) reconcileAuditWithQuery filtre les termes dans prunedBySubsumption sans sur-filtrer via NOT ou un autre axe', () => {
    const pubmedQuery =
      '(("Diabetes Mellitus, Type 2"[Mesh] OR diabet*[tiab]) AND ("Parkinsonian Disorders/chemically induced"[Mesh] OR parkinsonis*[tiab]))\nNOT\n("Neoplasms"[Mesh] OR neoplasm*[tiab])';

    const compiledInventory: CompiledAxisInventory[] = [
      {
        axis: 'P',
        meshTermsEmitted: ['"Diabetes Mellitus, Type 2"[Mesh]'],
        scrTermsEmitted: [],
        twTermsEmitted: [],
        truncationsEmitted: ['diabet*[tiab]'],
        tiabTermsEmitted: []
      },
      {
        axis: 'O',
        meshTermsEmitted: ['"Parkinsonian Disorders/chemically induced"[Mesh]'],
        scrTermsEmitted: [],
        twTermsEmitted: [],
        truncationsEmitted: ['parkinsonis*[tiab]'],
        tiabTermsEmitted: [],
        prunedBySubsumption: ['drug-induced parkinsonism', 'iatrogenic parkinsonism']
      },
      {
        axis: 'NOT',
        meshTermsEmitted: ['"Neoplasms"[Mesh]'],
        scrTermsEmitted: [],
        twTermsEmitted: [],
        truncationsEmitted: ['neoplasm*[tiab]'],
        tiabTermsEmitted: []
      }
    ];

    const reconciled = reconcileAuditWithQuery(
      {
        observations: [
          {
            severity: 'warning',
            text: 'Ajouter "drug-induced parkinsonism" et "iatrogenic parkinsonism" sur l axe O.'
          },
          {
            severity: 'warning',
            text: 'Sur l axe O, ajouter "diabetic retinopathy" pour couvrir les complications.'
          },
          {
            severity: 'warning',
            text: 'Ajouter "diabetic ketoacidosis" comme critère de jugement manquant.'
          },
          {
            severity: 'warning',
            text: 'Ajouter "neoplastic meningitis" sur l axe O.'
          }
        ],
        recommendations: [
          'Ajouter "drug-induced parkinsonism"',
          'Ajouter "diabetic retinopathy"',
          'Ajouter "neoplastic meningitis"'
        ]
      },
      pubmedQuery,
      compiledInventory
    );

    const obsTexts = reconciled.observations.map((o) => (typeof o === 'string' ? o : o.text));
    expect(obsTexts).not.toContain(
      'Ajouter "drug-induced parkinsonism" et "iatrogenic parkinsonism" sur l axe O.'
    );
    expect(obsTexts).toContain(
      'Sur l axe O, ajouter "diabetic retinopathy" pour couvrir les complications.'
    );
    expect(obsTexts).toContain(
      'Ajouter "diabetic ketoacidosis" comme critère de jugement manquant.'
    );
    expect(obsTexts).toContain('Ajouter "neoplastic meningitis" sur l axe O.');

    expect(reconciled.recommendations).toEqual([
      'Ajouter "diabetic retinopathy"',
      'Ajouter "neoplastic meningitis"'
    ]);

    // Rétrocompatibilité sans compiledInventory
    const legacyReconciled = reconcileAuditWithQuery(
      {
        observations: [
          { severity: 'warning', text: 'Ajouter "parkinsonism" à la requête.' },
          { severity: 'warning', text: 'Ajouter "neoplastic meningitis" à la requête.' }
        ],
        recommendations: ['Ajouter "parkinsonism"', 'Ajouter "neoplastic meningitis"']
      },
      pubmedQuery
    );
    expect(legacyReconciled.recommendations).toEqual(['Ajouter "neoplastic meningitis"']);
  });

  it('(c) aligne disableTruncation sur useTruncation === false (strategy: specific avec useTruncation: true garde les troncatures)', async () => {
    const oAxis: StructuredAxis = {
      picoType: 'O',
      active: true,
      interGroupOperator: 'OR',
      groups: [
        makeGroup({
          id: 'o-1',
          labelFr: 'parkinsonisme',
          conceptEn: 'Parkinsonian Disorders',
          kind: 'outcome',
          meshDescriptors: ['Parkinsonian Disorders'],
          freeTermsEn: ['secondary parkinsonism'],
          resolutionState: 'mesh'
        })
      ]
    };

    const currentResult: PipelineResultData = {
      pubmedQuery: '("Parkinsonian Disorders"[Majr] OR parkinsonis*[tiab] OR parkinsonian*[tiab])',
      embaseQuery: "('parkinsonian disorders'/exp/mj OR parkinsonis*:ti,ab,kw)",
      cochraneQuery: '([mh "Parkinsonian Disorders"] OR parkinsonis*:ti,ab,kw)',
      mappedBlocks: [
        {
          picoType: 'O',
          originalText: 'parkinsonisme',
          descriptor: 'Parkinsonian Disorders',
          meshId: 'D020734',
          descriptors: [{ descriptor: 'Parkinsonian Disorders', meshId: 'D020734', isMajor: true }],
          entryTerms: ['secondary parkinsonism'],
          truncationTerms: [],
          selectedQualifiers: [],
          allowedSubheadings: ['chemically induced'],
          structuredAxis: oAxis,
          descriptorMetadata: {
            'Parkinsonian Disorders': {
              descriptor: 'Parkinsonian Disorders',
              meshId: 'D020734',
              allowedSubheadings: ['chemically induced'],
              isMajor: true
            }
          }
        }
      ],
      structuredAxes: [oAxis],
      compiledInventory: [],
      liveResult: { count: 120, queryTranslation: '', articles: [], error: null },
      usedFallback: false,
      critiqueReport: { score: 85, observations: [], recommendations: [] }
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('esearch.fcgi')) {
          return new Response(
            JSON.stringify({ esearchresult: { count: '120', idlist: [], querytranslation: '' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return makeOpenAiJsonResponse({
          observations: [{ severity: 'ok', text: 'OK.' }],
          recommendations: []
        });
      })
    );

    const specificWithTruncOutcome = await applyIncrementalPatchPipeline({
      currentResult,
      picoInputs: { p: '', i: '', c: '', o: 'parkinsonisme', not: '' },
      settings: {
        strategy: 'specific',
        useTruncation: true,
        activePico: { p: false, i: false, c: false, o: true, not: false }
      },
      proposal: {
        rationaleFr: 'Test subsomption sous strategy specific',
        operations: [
          {
            op: 'add_synonyms',
            groupId: 'o-1',
            freeTermsEn: ['drug-induced parkinsonism']
          }
        ]
      }
    });

    // Avec useTruncation: true (même en strategy: 'specific'), parkinsonis* reste actif -> no-op rejeté
    expect(specificWithTruncOutcome.patchResult.appliedOps).toHaveLength(0);
    expect(specificWithTruncOutcome.patchResult.rejectedOps).toHaveLength(1);
    expect(specificWithTruncOutcome.patchResult.rejectedOps[0].reason).toMatch(/subsomption|no-op/i);

    // En revanche, avec useTruncation: false, la troncature est bien désactivée et le synonyme passe
    const noTruncTx = applyQueryPatchTransaction(
      [oAxis],
      {
        rationaleFr: 'Ajout synonyme sans troncature',
        operations: [
          {
            op: 'add_synonyms',
            groupId: 'o-1',
            freeTermsEn: ['drug-induced parkinsonism']
          }
        ]
      },
      { disableTruncation: true }
    );
    expect(noTruncTx.appliedOps).toHaveLength(1);
    expect(noTruncTx.rejectedOps).toHaveLength(0);
  });

  it('(d) add_group rejette un doublon lexical exact et renseigne opPreviewMeta (pendingNlmResolution & freeTermsSubsumedInAxis)', () => {
    const axes: StructuredAxis[] = [
      {
        picoType: 'O',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          makeGroup({
            id: 'o-1',
            labelFr: 'syndrome parkinsonien',
            conceptEn: 'Parkinsonian Disorders',
            kind: 'outcome',
            meshDescriptors: ['Parkinsonian Disorders'],
            freeTermsEn: ['secondary parkinsonism'],
            resolutionState: 'mesh'
          })
        ]
      }
    ];

    // 1. Doublon lexical exact sans nouvelle racine MeSH ni synonyme non subsumé -> rejeté en no-op
    const dupTx = applyQueryPatchTransaction(axes, {
      rationaleFr: 'Doublon exact sur O',
      operations: [
        {
          op: 'add_group',
          axis: 'O',
          labelFr: 'troubles parkinsoniens',
          conceptEn: 'parkinsonian disorders',
          broaderMeshRoot: null,
          kind: 'outcome',
          freeTermsEn: ['drug-induced parkinsonism', 'secondary parkinsonism']
        }
      ]
    });
    expect(dupTx.appliedOps).toHaveLength(0);
    expect(dupTx.rejectedOps).toHaveLength(1);
    expect(dupTx.rejectedOps[0].reason).toMatch(/no-op|existe déjà/i);

    // 2. Nouveau conceptEn distinct (peut résoudre vers un nouveau MeSH via NLM) -> retenu + opPreviewMeta renseigné
    const distinctTx = applyQueryPatchTransaction(axes, {
      rationaleFr: 'Ajout concept iatrogène distinct',
      operations: [
        {
          op: 'add_group',
          axis: 'O',
          labelFr: 'parkinsonisme médicamenteux',
          conceptEn: 'drug-induced parkinsonism',
          broaderMeshRoot: null,
          kind: 'outcome',
          freeTermsEn: ['drug-induced parkinsonism', 'iatrogenic parkinsonism']
        },
        {
          op: 'update_broader_root',
          groupId: 'o-1',
          broaderMeshRoot: 'Movement Disorders'
        }
      ]
    });

    expect(distinctTx.appliedOps).toHaveLength(2);
    expect(distinctTx.rejectedOps).toHaveLength(0);
    expect(distinctTx.dirtyGroupIds).toContain('o-2');
    expect(distinctTx.opPreviewMeta?.[0]).toEqual({
      pendingNlmResolution: true,
      freeTermsSubsumedInAxis: true
    });
    expect(distinctTx.opPreviewMeta?.[1]).toEqual({
      pendingNlmResolution: true
    });
  });

  it('(e) construit et transmet postCommitSummary (queryChanged, mergedGroupLabels, subsumedTerms) dans le bilan post-compilation envoyé à l Audit', async () => {
    const oAxis: StructuredAxis = {
      picoType: 'O',
      active: true,
      interGroupOperator: 'OR',
      groups: [
        makeGroup({
          id: 'o-1',
          labelFr: 'syndrome parkinsonien',
          conceptEn: 'Parkinsonian Disorders',
          kind: 'outcome',
          meshDescriptors: ['Parkinsonian Disorders'],
          freeTermsEn: ['secondary parkinsonism'],
          resolutionState: 'mesh'
        })
      ]
    };

    const initialBlock: MappedBlock = {
      picoType: 'O',
      originalText: 'syndrome parkinsonien induit par les médicaments',
      descriptor: 'Parkinsonian Disorders',
      meshId: 'D020734',
      descriptors: [
        {
          descriptor: 'Parkinsonian Disorders',
          meshId: 'D020734',
          allowedSubheadings: ['chemically induced']
        }
      ],
      entryTerms: ['secondary parkinsonism'],
      truncationTerms: [],
      selectedQualifiers: ['chemically induced'],
      allowedSubheadings: ['chemically induced'],
      impliedSubheadings: ['chemically induced'],
      structuredAxis: oAxis,
      descriptorMetadata: {
        'Parkinsonian Disorders': {
          descriptor: 'Parkinsonian Disorders',
          meshId: 'D020734',
          allowedSubheadings: ['chemically induced']
        }
      }
    };

    const initialCompiled = buildQuerySyntax([initialBlock], {
      strategy: 'balanced',
      useTruncation: true
    });

    const currentResult: PipelineResultData = {
      pubmedQuery: initialCompiled.pubmedQuery,
      embaseQuery: initialCompiled.embaseQuery,
      cochraneQuery: initialCompiled.cochraneQuery,
      mappedBlocks: [initialBlock],
      structuredAxes: [oAxis],
      compiledInventory: initialCompiled.compiledInventory,
      liveResult: { count: 310, queryTranslation: '', articles: [], error: null },
      usedFallback: false,
      critiqueReport: {
        score: 82,
        observations: [{ severity: 'warning', text: 'Warning antérieur sur O.' }],
        recommendations: []
      }
    };

    let capturedAuditPrompt = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('esearch.fcgi')) {
          return new Response(
            JSON.stringify({ esearchresult: { count: '310', idlist: [], querytranslation: '' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        capturedAuditPrompt = body.messages?.find((m) => m.role === 'user')?.content || '';
        return makeOpenAiJsonResponse({
          observations: [{ severity: 'ok', text: 'Bilan post-compilation pris en compte.' }],
          recommendations: []
        });
      })
    );

    const outcome = await applyIncrementalPatchPipeline({
      currentResult,
      picoInputs: { p: '', i: '', c: '', o: 'syndrome parkinsonien médicamenteux', not: '' },
      settings: {
        strategy: 'balanced',
        useTruncation: true,
        activePico: { p: false, i: false, c: false, o: true, not: false },
        previousAudit: {
          iteration: 2,
          previousWarnings: ['Warning antérieur sur O.'],
          changesSummary: '[O] +groupe "drug-induced parkinsonism"'
        }
      },
      proposal: {
        rationaleFr: 'Ajout d un groupe iatrogène sur O',
        operations: [
          {
            op: 'add_group',
            axis: 'O',
            labelFr: 'parkinsonisme médicamenteux',
            conceptEn: 'drug-induced parkinsonism',
            broaderMeshRoot: null,
            kind: 'outcome',
            freeTermsEn: ['drug-induced parkinsonism', 'iatrogenic parkinsonism']
          }
        ]
      },
      // Simule la résolution NLM vers le même descripteur MeSH -> déclenche la fusion deduplicateIntraAxisGroups
      resolverOverride: async (group) => ({
        ...group,
        meshDescriptors: ['Parkinsonian Disorders'],
        resolutionState: 'mesh'
      })
    });

    expect(outcome.postCommitSummary).toBeDefined();
    expect(outcome.postCommitSummary?.queryChanged).toBe(false);
    expect(outcome.postCommitSummary?.mergedGroupLabels).toContain('[O] drug-induced parkinsonism');
    expect(outcome.postCommitSummary?.subsumedTerms).toContain('drug-induced parkinsonism');
    expect(outcome.postCommitSummary?.subsumedTerms).toContain('iatrogenic parkinsonism');

    expect(capturedAuditPrompt).toContain('BILAN RÉEL POST-COMPILATION');
    expect(capturedAuditPrompt).toContain('Équation PubMed modifiée : NON');
    expect(capturedAuditPrompt).toContain('[O] drug-induced parkinsonism');
    expect(capturedAuditPrompt).toContain('drug-induced parkinsonism');
  });
});
