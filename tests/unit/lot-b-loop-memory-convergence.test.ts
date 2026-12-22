import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiAuditAndCritiqueQuery,
  aiProposeQueryPatch,
  appendCumulativeAuditHistory,
  MAX_CUMULATIVE_AUDIT_HISTORY,
  parseQueryPatchOperations,
  parseQueryPatchOperationsWithDiagnostics,
  saveAiConfig,
  type AuditIterationHistoryEntry,
  type PreviousAuditContext
} from '../../src/services/localAiService';
import {
  applyIncrementalPatchPipeline,
  buildQuerySyntax,
  computeRefinementStateFingerprint,
  resolveManualAuditContext,
  resolvePostCommitNoOpFingerprint,
  type MappedBlock,
  type PipelineResultData,
  type PipelineSettings
} from '../../src/services/multiAgentWorkflow';
import { sanitizeSearchSettings } from '../../src/services/reviewStorageService';
import {
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL
} from '../../src/services/openAiClient';
import type { ConceptGroup, StructuredAxis } from '../../src/types/structuredQuery';
import type { CritiqueReport } from '../../src/services/rustEngineService';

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

describe('Lot B · Anti-boucle post-compilation & mémoire cumulative bornée', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    saveAiConfig({
      provider: 'openai',
      apiKey: 'sk-test-lot-b-key-123456',
      fastModel: DEFAULT_FAST_MODEL,
      reasoningModel: DEFAULT_REASONING_MODEL
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('(a) stagnation post-compilation : arme le fingerprint si queryChanged === false et le réinitialise si queryChanged === true', () => {
    const query = '("Parkinsonian Disorders/chemically induced"[Mesh] OR parkinsonis*[tiab])';
    const settings: PipelineSettings = {
      strategy: 'balanced',
      useTruncation: true,
      activePico: { p: false, i: false, c: false, o: true, not: false }
    };

    const lockedFp = resolvePostCommitNoOpFingerprint({
      queryChanged: false,
      nextPubmedQuery: query,
      nextSettings: settings
    });
    expect(lockedFp).toBe(computeRefinementStateFingerprint(query, settings));

    const resetFp = resolvePostCommitNoOpFingerprint({
      queryChanged: true,
      nextPubmedQuery: query,
      nextSettings: settings
    });
    expect(resetFp).toBeNull();
  });

  it('(b) mémoire cumulative bornée à 5 tours en session uniquement, propagée dans deltaSection et previousIterationMemory', async () => {
    let history: AuditIterationHistoryEntry[] = [];
    for (let turn = 1; turn <= 6; turn += 1) {
      history = appendCumulativeAuditHistory(history, {
        iteration: turn,
        queryChanged: turn % 2 === 1,
        appliedOps:
          turn === 2
            ? [{ op: 'add_synonyms', groupId: 'i-1', freeTermsEn: ['dapagliflozin'] }]
            : [],
        rejectedOps:
          turn === 3
            ? [
                {
                  op: { op: 'remove_group', groupId: 'c-1', reason: 'test' },
                  reason: 'Verrou drug_inn'
                }
              ]
            : [],
        rolledBackGroupIds: turn === 4 ? ['o-1'] : [],
        ...(turn === 5 ? { droppedMalformedOps: ['add_group écarté : conceptEn invalide'] } : {})
      });
    }

    expect(history).toHaveLength(MAX_CUMULATIVE_AUDIT_HISTORY);
    expect(history.map((h) => h.iteration)).toEqual([2, 3, 4, 5, 6]);

    // Vérifie que sanitizeSearchSettings ne persiste jamais previousAudit dans D1/IndexedDB
    const settingsWithHistory: PipelineSettings = {
      strategy: 'balanced',
      previousAudit: {
        iteration: 6,
        previousWarnings: ['Warning résiduel'],
        history,
        lastAuditedFingerprint: 'fp-6'
      }
    };
    const sanitized = sanitizeSearchSettings(settingsWithHistory);
    expect(sanitized.previousAudit).toBeUndefined();

    // Vérifie la propagation dans aiAuditAndCritiqueQuery (deltaSection)
    let capturedAuditUser = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        capturedAuditUser = body.messages?.find((m) => m.role === 'user')?.content || '';
        return makeOpenAiJsonResponse({
          observations: [{ severity: 'ok', text: 'OK.' }],
          recommendations: []
        });
      })
    );

    const prevAudit: PreviousAuditContext = {
      iteration: 6,
      previousWarnings: ['Warning tour 5'],
      changesSummary: '[I] +synonymes: dapagliflozin',
      appliedOps: [{ op: 'add_synonyms', groupId: 'i-1', freeTermsEn: ['dapagliflozin'] }],
      rejectedOps: [
        {
          op: { op: 'remove_group', groupId: 'c-1', reason: 'test' },
          reason: 'Verrou drug_inn'
        }
      ],
      rolledBackGroupIds: ['o-1'],
      history
    };

    await aiAuditAndCritiqueQuery(
      { p: 'Hypertension', i: 'SGLT2', c: '', o: 'Insuffisance cardiaque' },
      '("Hypertension"[Mesh]) AND ("Heart Failure"[Mesh])',
      ['Hypertension', 'Heart Failure'],
      210,
      [],
      prevAudit
    );

    expect(capturedAuditUser).toContain('HISTORIQUE CUMULÉ DES TOURS ANTÉRIEURS (5 derniers tours)');
    expect(capturedAuditUser).toContain('Tour 2 :');
    expect(capturedAuditUser).toContain('Tour 3 :');
    expect(capturedAuditUser).toContain('Verrou drug_inn');
    expect(capturedAuditUser).toContain('rollbacks=["o-1"]');
    expect(capturedAuditUser).toContain('écartées_format=1');

    // Vérifie la propagation rétrocompatible dans aiProposeQueryPatch
    let capturedPatchUser = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        capturedPatchUser = body.messages?.find((m) => m.role === 'user')?.content || '';
        return makeOpenAiJsonResponse({
          rationaleFr: 'Aucune opération supplémentaire.',
          operations: []
        });
      })
    );

    const axes: StructuredAxis[] = [
      {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          makeGroup({
            id: 'i-1',
            conceptEn: 'SGLT2 inhibitors',
            kind: 'drug_class',
            meshDescriptors: ['Sodium-Glucose Transporter 2 Inhibitors'],
            freeTermsEn: ['sglt2 inhibitors'],
            resolutionState: 'mesh'
          })
        ]
      }
    ];
    const mockReport: CritiqueReport = {
      score: 85,
      observations: [{ severity: 'warning', text: 'Warning test' }],
      recommendations: []
    };

    await aiProposeQueryPatch(
      axes,
      mockReport,
      { p: 'Hypertension', i: 'SGLT2', c: '', o: 'Insuffisance cardiaque' },
      { p: true, i: true, c: false, o: true, not: false },
      { articleCount: 210, previousAudit: prevAudit }
    );

    expect(capturedPatchUser).toContain('"appliedOps"');
    expect(capturedPatchUser).toContain('"rejectedOps"');
    expect(capturedPatchUser).toContain('"rolledBackGroupIds":["o-1"]');
    expect(capturedPatchUser).toContain('"cumulativeHistory"');
  });

  it('(c) resolveManualAuditContext conserve previousAudit sur relance à empreinte identique et réinitialise si modifié/stale', () => {
    const fpA = computeRefinementStateFingerprint('("Hypertension"[Mesh])', {
      strategy: 'balanced',
      useTruncation: true
    });
    const fpB = computeRefinementStateFingerprint('("Hypertension"[Mesh] AND "Adults"[Mesh])', {
      strategy: 'balanced',
      useTruncation: true
    });
    const prevAudit: PreviousAuditContext = {
      iteration: 3,
      previousWarnings: ['Warning'],
      lastAuditedFingerprint: fpA,
      history: []
    };

    // Même empreinte et non stale -> conserve la mémoire cumulative
    const preserved = resolveManualAuditContext({
      isAiAuditStale: false,
      currentFingerprint: fpA,
      previousAudit: prevAudit
    });
    expect(preserved.previousAuditToUse).toBe(prevAudit);
    expect(preserved.shouldResetPreviousAudit).toBe(false);
    expect(preserved.shouldResetNoOpFingerprint).toBe(false);

    // Audit marqué stale (édition manuelle) -> réinitialise
    const staleReset = resolveManualAuditContext({
      isAiAuditStale: true,
      currentFingerprint: fpA,
      previousAudit: prevAudit
    });
    expect(staleReset.previousAuditToUse).toBeUndefined();
    expect(staleReset.shouldResetPreviousAudit).toBe(true);
    expect(staleReset.shouldResetNoOpFingerprint).toBe(true);

    // Empreinte modifiée (filtre ou équation modifiée) -> réinitialise
    const changedFpReset = resolveManualAuditContext({
      isAiAuditStale: false,
      currentFingerprint: fpB,
      previousAudit: prevAudit
    });
    expect(changedFpReset.previousAuditToUse).toBeUndefined();
    expect(changedFpReset.shouldResetPreviousAudit).toBe(true);
    expect(changedFpReset.shouldResetNoOpFingerprint).toBe(true);
  });

  it('(d) parseQueryPatchOperationsWithDiagnostics capture les opérations mal formées sans rejeter les opérations valides et les propage au pipeline', async () => {
    const rawMixedOps = [
      {
        op: 'add_group',
        axis: 'O',
        labelFr: 'Syndrome parkinsonien',
        conceptEn: 'syndrome médicamenteux', // invalide (français avec accent)
        broaderMeshRoot: null,
        kind: 'outcome',
        freeTermsEn: ['drug-induced parkinsonism']
      },
      {
        op: 'deactivate_axis',
        axis: 'I', // invalide (P et I non désactivables)
        reason: 'trop générique'
      },
      {
        op: 'add_synonyms',
        groupId: 'o-1',
        freeTermsEn: ['extrapyramidal syndrome'] // valide
      }
    ];

    const diagnostics = parseQueryPatchOperationsWithDiagnostics(rawMixedOps);
    expect(diagnostics.operations).toHaveLength(1);
    expect(diagnostics.operations[0]).toEqual({
      op: 'add_synonyms',
      groupId: 'o-1',
      freeTermsEn: ['extrapyramidal syndrome']
    });
    expect(diagnostics.droppedReasons).toHaveLength(2);
    expect(diagnostics.droppedReasons[0]).toMatch(/conceptEn invalide|non anglais/i);
    expect(diagnostics.droppedReasons[1]).toMatch(/deactivate_axis/i);

    // Rétrocompatibilité de parseQueryPatchOperations
    expect(parseQueryPatchOperations(rawMixedOps)).toEqual(diagnostics.operations);

    // Propagation dans aiProposeQueryPatch -> droppedMalformedOps
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeOpenAiJsonResponse({
          rationaleFr: 'Test opérations mixtes',
          operations: rawMixedOps
        })
      )
    );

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

    const proposal = await aiProposeQueryPatch(
      [oAxis],
      { score: 80, observations: [], recommendations: [] },
      { p: '', i: '', c: '', o: 'parkinsonisme' },
      { p: false, i: false, c: false, o: true, not: false }
    );
    expect(proposal.operations).toHaveLength(1);
    expect(proposal.droppedMalformedOps).toHaveLength(2);

    // Propagation de droppedMalformedOps dans postCommitSummary & auditHistory via applyIncrementalPatchPipeline
    const block: MappedBlock = {
      picoType: 'O',
      originalText: 'parkinsonisme',
      descriptor: 'Parkinsonian Disorders',
      meshId: 'D020734',
      descriptors: [{ descriptor: 'Parkinsonian Disorders', meshId: 'D020734' }],
      entryTerms: ['secondary parkinsonism'],
      truncationTerms: [],
      selectedQualifiers: [],
      allowedSubheadings: ['chemically induced'],
      structuredAxis: oAxis,
      descriptorMetadata: {
        'Parkinsonian Disorders': {
          descriptor: 'Parkinsonian Disorders',
          meshId: 'D020734',
          allowedSubheadings: ['chemically induced']
        }
      }
    };
    const initialCompiled = buildQuerySyntax([block], { strategy: 'balanced', useTruncation: true });
    const currentResult: PipelineResultData = {
      pubmedQuery: initialCompiled.pubmedQuery,
      embaseQuery: initialCompiled.embaseQuery,
      cochraneQuery: initialCompiled.cochraneQuery,
      mappedBlocks: [block],
      structuredAxes: [oAxis],
      compiledInventory: initialCompiled.compiledInventory,
      liveResult: { count: 200, queryTranslation: '', articles: [], error: null },
      usedFallback: false,
      critiqueReport: { score: 80, observations: [], recommendations: [] }
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes('esearch.fcgi')) {
          return new Response(
            JSON.stringify({ esearchresult: { count: '215', idlist: [], querytranslation: '' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return makeOpenAiJsonResponse({
          observations: [{ severity: 'ok', text: 'OK' }],
          recommendations: []
        });
      })
    );

    const outcome = await applyIncrementalPatchPipeline({
      currentResult,
      picoInputs: { p: '', i: '', c: '', o: 'parkinsonisme', not: '' },
      settings: {
        strategy: 'balanced',
        useTruncation: true,
        activePico: { p: false, i: false, c: false, o: true, not: false },
        previousAudit: {
          iteration: 2,
          previousWarnings: ['Warning initial'],
          history: [
            {
              iteration: 1,
              queryChanged: true,
              appliedOps: [],
              rejectedOps: [],
              rolledBackGroupIds: []
            }
          ]
        }
      },
      proposal
    });

    expect(outcome.postCommitSummary?.queryChanged).toBe(true);
    expect(outcome.postCommitSummary?.droppedMalformedOps).toHaveLength(2);
    expect(outcome.auditHistory).toHaveLength(2);
    expect(outcome.auditHistory?.[1].iteration).toBe(2);
    expect(outcome.auditHistory?.[1].droppedMalformedOps).toHaveLength(2);
    expect(outcome.lastAuditedFingerprint).toBeTruthy();
  });
});
