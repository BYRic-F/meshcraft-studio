import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  ACTIVE_DRAFT_ID,
  SavedReviewSnapshot,
  listReviews,
  saveReview,
  deleteReview,
  saveActiveDraft,
  loadActiveDraft,
  clearActiveDraft,
  serializeReviewToJson,
  parseAndValidateReviewJson,
  hasMeaningfulDraftContent,
  resetInMemoryReviewStoreForTests
} from '../../src/services/reviewStorageService';
import { buildQuerySyntax } from '../../src/services/multiAgentWorkflow';

function buildSampleSnapshot(id: string, title: string, updatedAt = Date.now()): SavedReviewSnapshot {
  return {
    schemaVersion: 1,
    id,
    title,
    createdAt: updatedAt - 1000,
    updatedAt,
    wizardStep: 3,
    summary: {
      pubmedHits: 750,
      loadedArticlesCount: 2,
      screenedCount: 2,
      includedCount: 1,
      robAssessedCount: 1
    },
    picoInputs: {
      p: 'Adultes avec insuffisance cardiaque chronique',
      i: 'Inhibiteurs de SGLT2',
      c: 'Placebo',
      o: 'Hospitalisation et mortalité cardiovasculaire',
      not: ''
    },
    searchSettings: {
      strategy: 'balanced',
      filters: ['humans_cochrane'],
      activePico: { p: true, i: true, c: false, o: true, not: false },
      useTruncation: true
    },
    resultData: {
      mappedBlocks: [
        {
          picoType: 'P',
          originalText: 'Insuffisance cardiaque chronique',
          descriptor: 'Heart Failure',
          meshId: 'D006333',
          entryTerms: ['heart failure', 'cardiac failure']
        }
      ],
      pubmedQuery: '("Heart Failure"[Mesh]) AND ("Sodium-Glucose Transporter 2 Inhibitors"[Mesh])',
      embaseQuery: "('heart failure'/exp) AND ('sodium glucose cotransporter 2 inhibitor'/exp)",
      cochraneQuery: '([mh "Heart Failure"]) AND ([mh "Sodium-Glucose Transporter 2 Inhibitors"])',
      liveResult: {
        count: 750,
        queryTranslation: '("Heart Failure"[Mesh])',
        articles: [],
        idList: ['40111222', '40111223'],
        error: null
      },
      critiqueReport: {
        score: 92,
        observations: [],
        recommendations: [],
        pressBreakdown: [],
        pressStatus: 'compliant',
        pressAlertCount: 0,
        source: 'rules'
      }
    },
    refinementCount: 1,
    screenedArticles: [
      {
        pmid: '40111222',
        doi: '10.1056/NEJMoa2107038',
        title: 'Empagliflozin in Heart Failure',
        authors: 'Anker SD',
        source: 'N Engl J Med',
        pubDate: '2024',
        abstract: 'Randomized controlled trial of empagliflozin.',
        meshHeadings: ['Heart Failure', 'Humans'],
        publicationTypes: ['Randomized Controlled Trial'],
        status: 'included',
        evidenceSnippet: 'Primary outcome reduced significantly.',
        url: 'https://pubmed.ncbi.nlm.nih.gov/40111222/',
        evaluatedBy: 'manual'
      },
      {
        pmid: '40111223',
        title: 'Animal rat model of cardiac hypertrophy',
        authors: 'Doe J',
        source: 'Cardiovasc Res',
        pubDate: '2023',
        abstract: 'Murine experiment.',
        meshHeadings: ['Animals'],
        publicationTypes: ['Journal Article'],
        status: 'excluded',
        exclusionReason: 'Modèle animal',
        url: 'https://pubmed.ncbi.nlm.nih.gov/40111223/',
        evaluatedBy: 'gemini'
      }
    ],
    robEvaluations: {
      '40111222': {
        pmid: '40111222',
        d1: 'low',
        d2: 'low',
        d3: 'low',
        d4: 'low',
        d5: 'low',
        overall: 'low',
        studyDesign: 'rct',
        justification: 'Double-blind RCT registered on ClinicalTrials.gov.',
        evaluatedBy: 'Manuel'
      }
    }
  };
}

describe('Service de persistance complète des revues (reviewStorageService)', () => {
  beforeEach(() => {
    resetInMemoryReviewStoreForTests();
  });

  it('doit sauvegarder, lister, mettre à jour et supprimer des revues nommées', async () => {
    const rev1 = buildSampleSnapshot('rev-1', 'Revue SGLT2i', 1000);
    const rev2 = buildSampleSnapshot('rev-2', 'Revue Jeûne intermittent', 2000);

    await saveReview(rev1);
    await saveReview(rev2);

    const listed = await listReviews();
    expect(listed).toHaveLength(2);
    expect(listed.map(r => r.id)).toContain('rev-1');
    expect(listed.map(r => r.id)).toContain('rev-2');

    // Mise à jour de rev-1
    await saveReview({ ...rev1, title: 'Revue SGLT2i — v2', wizardStep: 4 });
    const afterUpdate = await listReviews();
    const updatedRev1 = afterUpdate.find(r => r.id === 'rev-1');
    expect(updatedRev1?.title).toBe('Revue SGLT2i — v2');
    expect(updatedRev1?.wizardStep).toBe(4);
    expect(updatedRev1?.summary.includedCount).toBe(1);
    expect(updatedRev1?.summary.screenedCount).toBe(2);
    expect(updatedRev1?.summary.robAssessedCount).toBe(1);

    // Suppression de rev-2
    await deleteReview('rev-2');
    const afterDelete = await listReviews();
    expect(afterDelete).toHaveLength(1);
    expect(afterDelete[0].id).toBe('rev-1');
  });

  it('doit gérer le brouillon actif anti-F5 et exclure strictement __active_draft__ de listReviews()', async () => {
    const rev = buildSampleSnapshot('rev-named', 'Revue nommée');
    await saveReview(rev);

    const { id: _ignored, ...draftData } = buildSampleSnapshot('tmp', 'Brouillon en cours');
    void _ignored;
    await saveActiveDraft(draftData);

    const loadedDraft = await loadActiveDraft();
    expect(loadedDraft).not.toBeNull();
    expect(loadedDraft?.id).toBe(ACTIVE_DRAFT_ID);
    expect(loadedDraft?.title).toBe('Brouillon en cours');
    expect(loadedDraft?.screenedArticles).toHaveLength(2);

    // listReviews() ne doit jamais exposer __active_draft__
    const namedReviews = await listReviews();
    expect(namedReviews).toHaveLength(1);
    expect(namedReviews.some(r => r.id === ACTIVE_DRAFT_ID)).toBe(false);

    await clearActiveDraft();
    expect(await loadActiveDraft()).toBeNull();
  });

  it('doit assurer un aller-retour serializeReviewToJson / parseAndValidateReviewJson fidèle sans aucune clé API', () => {
    const base = buildSampleSnapshot('rev-export', 'Revue complète exportable');
    // Injection simulée de champs sensibles qui doivent être éliminés à la sérialisation
    const polluted = {
      ...base,
      searchSettings: {
        ...base.searchSettings,
        apiKey: 'sk-SECRET_SHOULD_NEVER_EXPORT',
        geminiApiKey: 'AIzaSySECRET_SHOULD_NEVER_EXPORT',
        ncbiApiKey: 'NCBI_SECRET_KEY',
        hetopPassword: 'SUPER_SECRET_PASSWORD'
      }
    } as unknown as SavedReviewSnapshot;

    const json = serializeReviewToJson(polluted);
    expect(json).not.toContain('sk-SECRET_SHOULD_NEVER_EXPORT');
    expect(json).not.toContain('AIzaSySECRET_SHOULD_NEVER_EXPORT');
    expect(json).not.toContain('NCBI_SECRET_KEY');
    expect(json).not.toContain('SUPER_SECRET_PASSWORD');
    expect(json).not.toContain('"apiKey"');
    expect(json).not.toContain('geminiApiKey');

    const parsed = parseAndValidateReviewJson(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.snapshot.picoInputs.p).toBe('Adultes avec insuffisance cardiaque chronique');
      expect(parsed.snapshot.resultData?.pubmedQuery).toContain('"Heart Failure"[Mesh]');
      expect(parsed.snapshot.screenedArticles).toHaveLength(2);
      expect(parsed.snapshot.screenedArticles[0].status).toBe('included');
      expect(parsed.snapshot.robEvaluations['pmid:40111222']?.overall).toBe('low');
    }
  });

  it('doit rejeter proprement un JSON mal formé ou un schéma non pris en charge', () => {
    const emptyRes = parseAndValidateReviewJson('');
    expect(emptyRes.ok).toBe(false);

    const malformedRes = parseAndValidateReviewJson('{ invalid json');
    expect(malformedRes.ok).toBe(false);

    const badVersionRes = parseAndValidateReviewJson(
      JSON.stringify({ schemaVersion: 99, picoInputs: { p: '', i: '', c: '', o: '' }, screenedArticles: [], robEvaluations: {} })
    );
    expect(badVersionRes.ok).toBe(false);
    if (!badVersionRes.ok) {
      expect(badVersionRes.error).toContain('schéma');
    }

    const missingPicoRes = parseAndValidateReviewJson(
      JSON.stringify({ schemaVersion: 1, screenedArticles: [], robEvaluations: {} })
    );
    expect(missingPicoRes.ok).toBe(false);
  });

  it('doit migrer de façon transparente un snapshot JSON v1.0.2 (schemaVersion 1) vers schemaVersion 2 sans perdre robEvaluations ni les statuts', async () => {
    const legacyJson = JSON.stringify(buildSampleSnapshot('rev-legacy-v1', 'Revue v1.0.2'));
    const parsed = parseAndValidateReviewJson(legacyJson);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.snapshot.schemaVersion).toBe(2);
      expect(parsed.snapshot.screenedArticles[0].id).toBe('pmid:40111222');
      expect(parsed.snapshot.screenedArticles[0].sources).toEqual(['pubmed']);
      expect(parsed.snapshot.screenedArticles[0].identifiers?.pmid).toBe('40111222');
      expect(parsed.snapshot.screenedArticles[0].identifiers?.doi).toBe('10.1056/nejmoa2107038');
      expect(parsed.snapshot.screenedArticles[0].recordKind).toBe('article');
      expect(parsed.snapshot.screenedArticles[0].status).toBe('included');
      expect(parsed.snapshot.robEvaluations['40111222']).toBeUndefined();
      expect(parsed.snapshot.robEvaluations['pmid:40111222']?.overall).toBe('low');
      expect(parsed.snapshot.robEvaluations['pmid:40111222']?.recordId).toBe('pmid:40111222');

      const withMultiBase = await saveReview({
        ...parsed.snapshot,
        importBatches: [
          {
            batchId: 'b1',
            source: 'embase',
            fileName: 'records.ris',
            importedAt: 123456,
            rawRecordCount: 6,
            registryRecordCount: 0
          }
        ],
        deduplicationStats: {
          rawBySource: {
            pubmed: 2,
            embase: 6,
            cochrane_reviews: 0,
            cochrane_central: 0,
            other_ris: 0
          },
          totalIdentifiedDatabases: 8,
          totalIdentifiedRegisters: 0,
          totalIdentified: 8,
          duplicatesRemoved: 1,
          uniqueCorpusCount: 7
        }
      });

      const exported = serializeReviewToJson(withMultiBase);
      const reimported = parseAndValidateReviewJson(exported);
      expect(reimported.ok).toBe(true);
      if (reimported.ok) {
        expect(reimported.snapshot.schemaVersion).toBe(2);
        expect(reimported.snapshot.importBatches).toHaveLength(1);
        expect(reimported.snapshot.deduplicationStats?.duplicatesRemoved).toBe(1);
      }
    }
  });

  it('ne doit pas déclencher l\'auto-sauvegarde anti-F5 lorsque tous les axes PICO/PECO sont vides', () => {
    expect(hasMeaningfulDraftContent({ p: '', i: '', c: '', o: '', not: '' }, null)).toBe(false);
    expect(hasMeaningfulDraftContent({ p: '   ', i: '', c: '', o: '', not: '' }, null)).toBe(false);
    expect(hasMeaningfulDraftContent({ p: 'Adultes', i: '', c: '', o: '', not: '' }, null)).toBe(true);
    expect(hasMeaningfulDraftContent({ p: '', i: '', c: '', o: '', not: '' }, { pubmedQuery: '"X"[Mesh]' })).toBe(true);
  });

  it('préserve descriptorMetadata (Map ou Record) et structuredAxis après export/import JSON pour le basculement démographique en AND', () => {
    const base = buildSampleSnapshot('rev-structured', 'Revue avec critère démographique');
    const metadataMap = new Map([
      [
        'Atrial Fibrillation',
        {
          descriptor: 'Atrial Fibrillation',
          meshId: 'D001281',
          treeNumbers: ['C14.280.067.198'],
          allowedSubheadings: ['drug therapy', 'epidemiology']
        }
      ],
      [
        'Aged',
        {
          descriptor: 'Aged',
          meshId: 'D000368',
          treeNumbers: ['M01.060.116'],
          allowedSubheadings: []
        }
      ]
    ]);

    const snapshotWithMap: SavedReviewSnapshot = {
      ...base,
      resultData: {
        ...base.resultData!,
        mappedBlocks: [
          {
            picoType: 'P',
            originalText: 'Fibrillation atriale, >= 65 ans',
            descriptor: 'Atrial Fibrillation',
            meshId: 'D001281',
            descriptors: [metadataMap.get('Atrial Fibrillation')!],
            entryTerms: ['atrial fibrillation'],
            structuredAxis: {
              picoType: 'P',
              active: true,
              interGroupOperator: 'AND',
              groups: [
                {
                  id: 'p-1',
                  labelFr: 'Fibrillation atriale',
                  conceptEn: 'Atrial Fibrillation',
                  kind: 'condition',
                  meshDescriptors: ['Atrial Fibrillation'],
                  scrTerms: [],
                  freeTermsEn: ['atrial fibrillation'],
                  resolutionState: 'mesh'
                },
                {
                  id: 'p-2',
                  labelFr: '>= 65 ans',
                  conceptEn: 'Aged',
                  kind: 'demographic',
                  meshDescriptors: ['Aged'],
                  scrTerms: [],
                  freeTermsEn: ['older adults'],
                  resolutionState: 'mesh',
                  excludedByCochraneDefault: true
                }
              ]
            },
            descriptorMetadata: metadataMap
          }
        ]
      }
    };

    const json = serializeReviewToJson(snapshotWithMap);
    const reimported = parseAndValidateReviewJson(json);
    expect(reimported.ok).toBe(true);
    if (!reimported.ok) return;

    const restoredBlock = reimported.snapshot.resultData!.mappedBlocks[0];
    expect(restoredBlock.descriptorMetadata).toBeDefined();
    const restoredMetaRecord = restoredBlock.descriptorMetadata as Record<string, { meshId: string }>;
    expect(restoredMetaRecord['Aged']?.meshId).toBe('D000368');

    const toggledBlock = {
      ...restoredBlock,
      structuredAxis: {
        ...restoredBlock.structuredAxis!,
        groups: restoredBlock.structuredAxis!.groups.map((g) =>
          g.kind === 'demographic' ? { ...g, excludedByCochraneDefault: false } : g
        )
      }
    };
    const rebuilt = buildQuerySyntax([toggledBlock], { strategy: 'balanced' });
    expect(rebuilt.pubmedQuery).toContain('"Atrial Fibrillation"[Mesh]');
    expect(rebuilt.pubmedQuery).toContain('"Aged"[Mesh]');
    expect(rebuilt.pubmedQuery).toMatch(/\)\s*AND\s*\("Aged"\[Mesh\]/);
  });

  it('P2-01 : préserve ACTIVE_DRAFT_ID sur disque et journalise l\'erreur si putRecord échoue sur erreur transitoire hors quota', async () => {
    const deletedKeys: string[] = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const mockIndexedDb = {
      open: vi.fn(() => {
        const req: {
          result?: unknown;
          error?: unknown;
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
          onupgradeneeded: (() => void) | null;
        } = {
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null
        };
        queueMicrotask(() => {
          req.result = {
            close: vi.fn(),
            transaction: (_store: string, _mode: string) => {
              const tx: {
                error: Error | null;
                oncomplete: (() => void) | null;
                onerror: (() => void) | null;
                onabort: (() => void) | null;
                objectStore: () => {
                  put: () => void;
                  delete: (key: string) => void;
                };
              } = {
                error: null,
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore: () => ({
                  put: () => {
                    tx.error = new Error('Simulated IDB AbortError');
                    queueMicrotask(() => tx.onabort?.());
                  },
                  delete: (key: string) => {
                    deletedKeys.push(key);
                    queueMicrotask(() => tx.oncomplete?.());
                  }
                })
              };
              return tx;
            }
          };
          req.onsuccess?.();
        });
        return req;
      })
    };

    const originalIndexedDb = globalThis.indexedDB;
    Object.defineProperty(globalThis, 'indexedDB', {
      value: mockIndexedDb,
      configurable: true,
      writable: true
    });

    try {
      const { id: _unused, ...draftPayload } = buildSampleSnapshot(ACTIVE_DRAFT_ID, 'Revue B');
      void _unused;
      const saved = await saveActiveDraft(draftPayload);
      expect(saved.id).toBe(ACTIVE_DRAFT_ID);
      expect(deletedKeys).not.toContain(ACTIVE_DRAFT_ID);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', {
        value: originalIndexedDb,
        configurable: true,
        writable: true
      });
      errorSpy.mockRestore();
    }
  });
});
