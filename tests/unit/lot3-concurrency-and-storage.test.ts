import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  enqueueNcbiSlot,
  resetNcbiPacingForTests
} from '../../src/services/pubmedApi';
import {
  clearMeshResolutionCaches,
  fetchEntrezMeshDescriptor
} from '../../src/services/meshDatabase';
import {
  StorageQuotaExceededError,
  listReviews,
  parseAndValidateReviewJson,
  resetInMemoryReviewStoreForTests,
  saveReview,
  type SavedReviewSnapshot
} from '../../src/services/reviewStorageService';
import {
  mergeScreenedArticlesBatch,
  type ScreenedArticle
} from '../../src/services/agentScreener';

function createBaseJsonSnapshot(): SavedReviewSnapshot {
  return {
    schemaVersion: 2,
    id: 'rev-lot3-test',
    title: 'Test Lot 3',
    createdAt: 1700000000000,
    updatedAt: 1700000005000,
    wizardStep: 2,
    summary: {
      pubmedHits: 12,
      loadedArticlesCount: 0,
      screenedCount: 0,
      includedCount: 0,
      robAssessedCount: 0
    },
    picoInputs: { p: 'Adults', i: 'Statin', c: 'Placebo', o: 'Mortality', not: '' },
    searchSettings: {
      strategy: 'balanced',
      activePico: { p: true, i: true, c: false, o: true, not: false },
      useTruncation: true
    },
    resultData: {
      mappedBlocks: [],
      pubmedQuery: '"Mortality"[Mesh]',
      embaseQuery: "'mortality'/exp",
      cochraneQuery: '[mh "Mortality"]',
      liveResult: {
        count: 12,
        queryTranslation: '"Mortality"[Mesh]',
        articles: [{ pmid: '12345678', title: 'Sample Trial' }],
        idList: ['12345678'],
        error: null
      },
      critiqueReport: {
        score: 90,
        observations: [],
        recommendations: [],
        source: 'rules'
      }
    },
    refinementCount: 0,
    screenedArticles: [],
    robEvaluations: {}
  };
}

describe('LOT 3 — Pacing NCBI, hygiène des caches, persistance IndexedDB et fusion batch O(N)', () => {
  beforeEach(() => {
    resetNcbiPacingForTests();
    clearMeshResolutionCaches();
    resetInMemoryReviewStoreForTests();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('1. enqueueNcbiSlot sérialise 2 appels concurrents et annule immédiatement via AbortController', async () => {
    vi.useFakeTimers();
    const timestamps: number[] = [];

    const first = enqueueNcbiSlot(200).then(() => timestamps.push(Date.now()));
    const controller = new AbortController();
    const abortedSlot = enqueueNcbiSlot(200, controller.signal);
    const second = enqueueNcbiSlot(200).then(() => timestamps.push(Date.now()));

    controller.abort();
    await expect(abortedSlot).rejects.toMatchObject({ name: 'AbortError' });

    await vi.runAllTimersAsync();
    await Promise.all([first, second]);

    expect(timestamps).toHaveLength(2);
    expect(timestamps[1] - timestamps[0]).toBeGreaterThanOrEqual(200);
  });

  it('2. nlmLookupCache ne met jamais null en cache après HTTP 429/503 et retente au prochain appel', async () => {
    let allowSuccess = false;
    let totalFetchCalls = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      totalFetchCalls += 1;
      const bodyStr = String(init?.body || input);
      if (!allowSuccess) {
        return new Response('Too Many Requests', { status: 429 });
      }
      if (bodyStr.includes('esearch') || String(input).includes('esearch')) {
        return new Response(
          JSON.stringify({ esearchresult: { idlist: ['68001281'] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          result: {
            '68001281': {
              uid: '68001281',
              ds_recordtype: 'descriptor',
              ds_meshui: 'D001281',
              ds_meshterms: ['Atrial Fibrillation'],
              ds_subheading: ['drug therapy', 'epidemiology'],
              ds_idxlinks: [{ treenum: 'C14.280.067.198' }]
            }
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    vi.useFakeTimers();
    const firstPromise = fetchEntrezMeshDescriptor('Atrial Fibrillation', 'P');
    await vi.runAllTimersAsync();
    const firstRes = await firstPromise;
    expect(firstRes).toBeNull();
    const callsAfterFailure = totalFetchCalls;
    expect(callsAfterFailure).toBeGreaterThan(0);

    allowSuccess = true;
    const secondPromise = fetchEntrezMeshDescriptor('Atrial Fibrillation', 'P');
    await vi.runAllTimersAsync();
    const secondRes = await secondPromise;
    expect(secondRes).not.toBeNull();
    expect(secondRes?.meshId).toBe('D001281');
    expect(secondRes?.descriptor).toBe('Atrial Fibrillation');
    expect(totalFetchCalls).toBeGreaterThan(callsAfterFailure);
  });

  it('3. parseAndValidateReviewJson rejette les structures corrompues et listReviews préserve updatedAt v1 -> v2', async () => {
    const valid = createBaseJsonSnapshot();

    const badLive = structuredClone(valid);
    (badLive.resultData!.liveResult as unknown as Record<string, unknown>).articles = [{ pmid: 123 }];
    expect(parseAndValidateReviewJson(JSON.stringify(badLive)).ok).toBe(false);

    const badDedup = {
      ...structuredClone(valid),
      deduplicationStats: {
        rawBySource: { pubmed: 'not-a-number' },
        totalIdentifiedDatabases: 1,
        totalIdentifiedRegisters: 0,
        totalIdentified: 1,
        duplicatesRemoved: 0,
        uniqueCorpusCount: 1
      }
    };
    expect(parseAndValidateReviewJson(JSON.stringify(badDedup)).ok).toBe(false);

    const badProspero = {
      ...structuredClone(valid),
      prosperoDraft: {
        generatedAt: '2026-12-01',
        sourceFingerprint: 'fp',
        modelUsed: 'gpt-4o-mini',
        fields: { reviewTitle: 42 }
      }
    };
    expect(parseAndValidateReviewJson(JSON.stringify(badProspero)).ok).toBe(false);

    // Préservation de updatedAt à l'import JSON
    const parsedValid = parseAndValidateReviewJson(JSON.stringify(valid));
    expect(parsedValid.ok).toBe(true);
    if (parsedValid.ok) {
      expect(parsedValid.snapshot.updatedAt).toBe(1700000005000);
    }

    // Préservation de updatedAt lors d'une lecture / migration v1 -> v2
    const legacyV1: SavedReviewSnapshot = {
      ...valid,
      schemaVersion: 1,
      id: 'rev-legacy-keep-ts',
      updatedAt: 1650000000000
    };
    // saveReview normalise la date à l'écriture; testons via mock IDB retournant une vraie archive v1
    const closeSpy = vi.fn();
    const fakeIndexedDb = {
      open: vi.fn(() => {
        const openReq: Record<string, unknown> = {
          result: {
            objectStoreNames: { contains: () => true },
            close: closeSpy,
            transaction: () => {
              const req: Record<string, unknown> = {};
              const tx: Record<string, unknown> = {
                objectStore: () => ({
                  getAll: () => {
                    queueMicrotask(() => {
                      req.result = [legacyV1];
                      (req.onsuccess as (() => void) | undefined)?.();
                    });
                    return req;
                  }
                })
              };
              return tx;
            }
          }
        };
        queueMicrotask(() => {
          (openReq.onsuccess as (() => void) | undefined)?.();
        });
        return openReq;
      })
    };
    vi.stubGlobal('indexedDB', fakeIndexedDb);

    const listed = await listReviews();
    expect(listed).toHaveLength(1);
    expect(listed[0].schemaVersion).toBe(2);
    expect(listed[0].updatedAt).toBe(1650000000000);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('4. StorageQuotaExceededError est propagée sans bascule silencieuse dans memoryStore et db.close() est exécuté', async () => {
    const closeSpy = vi.fn();
    const fakeQuotaIndexedDb = {
      open: vi.fn(() => {
        const db = {
          objectStoreNames: { contains: () => true },
          close: closeSpy,
          transaction: () => {
            const tx: Record<string, unknown> = {
              error: Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' }),
              objectStore: () => ({
                put: () => {
                  queueMicrotask(() => {
                    (tx.onabort as (() => void) | undefined)?.();
                  });
                }
              })
            };
            return tx;
          }
        };
        const openReq: Record<string, unknown> = { result: db };
        queueMicrotask(() => {
          (openReq.onsuccess as (() => void) | undefined)?.();
        });
        return openReq;
      })
    };
    vi.stubGlobal('indexedDB', fakeQuotaIndexedDb);

    await expect(saveReview(createBaseJsonSnapshot())).rejects.toBeInstanceOf(
      StorageQuotaExceededError
    );
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('5. mergeScreenedArticlesBatch fusionne O(N) sans perdre les articles hors lot ni écraser manual/rayyan', () => {
    const mkArt = (pmid: string, overrides: Partial<ScreenedArticle> = {}): ScreenedArticle => ({
      id: `pmid:${pmid}`,
      pmid,
      title: `Title ${pmid}`,
      authors: 'Doe J',
      source: 'Lancet',
      pubDate: '2024',
      abstract: 'Abstract text sufficient for screening.',
      meshHeadings: [],
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
      status: 'pending',
      ...overrides
    });

    const corpus: ScreenedArticle[] = [
      mkArt('10000001'),
      mkArt('10000002', { status: 'included', evaluatedBy: 'manual' }),
      mkArt('10000003', { status: 'excluded', evaluatedBy: 'rayyan', exclusionReason: 'Wrong study design' }),
      mkArt('10000004')
    ];

    const batch: ScreenedArticle[] = [
      mkArt('10000001', { status: 'included', evaluatedBy: 'openai', evidenceSnippet: 'Included' }),
      mkArt('10000002', { status: 'excluded', evaluatedBy: 'openai', exclusionReason: 'AI tried overwrite' }),
      mkArt('10000003', { status: 'maybe', evaluatedBy: 'openai' })
    ];

    const merged = mergeScreenedArticlesBatch(corpus, batch);
    expect(merged).toHaveLength(4);
    expect(merged[0].status).toBe('included');
    expect(merged[0].evaluatedBy).toBe('openai');
    expect(merged[1].status).toBe('included');
    expect(merged[1].evaluatedBy).toBe('manual');
    expect(merged[2].status).toBe('excluded');
    expect(merged[2].evaluatedBy).toBe('rayyan');
    expect(merged[3].status).toBe('pending');
  });
});
