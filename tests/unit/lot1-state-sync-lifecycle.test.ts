import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  addEntryTermToBlock,
  applyLocalQueryUpdateToResult,
  applyManualAiAuditReportToResult,
  buildEffectivePipelineSettings,
  computePicoGenerationFingerprint,
  hasMissingPubMedTitleSample,
  isPubMedCountStaleForResult,
  recompileBlockMutation,
  removeEntryTermFromBlock,
  resolveFreshReviewSettings,
  resolveSessionLoadedQueryReset,
  toggleDescriptorOptionOnBlock,
  updateBlockPharmaExpansion,
  type MappedBlock,
  type PicoInputs,
  type PipelineExecutionResult,
  type PipelineSettings
} from '../../src/services/multiAgentWorkflow';
import {
  loadActiveDraft,
  parseAndValidateReviewJson,
  resetInMemoryReviewStoreForTests,
  saveActiveDraft,
  serializeReviewToJson,
  type SavedReviewSnapshot
} from '../../src/services/reviewStorageService';

function buildSampleBlocks(): MappedBlock[] {
  return [
    {
      picoType: 'P',
      originalText: 'Atrial fibrillation',
      descriptor: 'Atrial Fibrillation',
      meshId: 'D001281',
      descriptors: [
        {
          descriptor: 'Atrial Fibrillation',
          meshId: 'D001281',
          noExp: false,
          isMajor: false
        }
      ],
      entryTerms: ['atrial fibrillation', 'af', 'auricular fibrillation'],
      structuredAxis: {
        picoType: 'P',
        active: true,
        operator: 'AND',
        groups: [
          {
            id: 'p_af',
            conceptFr: 'Fibrillation atriale',
            conceptEn: 'Atrial fibrillation',
            kind: 'clinical',
            meshDescriptors: ['Atrial Fibrillation'],
            scrTerms: [],
            freeTermsEn: ['atrial fibrillation', 'af', 'auricular fibrillation'],
            resolutionState: 'mesh'
          }
        ]
      }
    },
    {
      picoType: 'I',
      originalText: 'Anticoagulants oraux directs',
      descriptor: 'Factor Xa Inhibitors',
      meshId: 'D000068256',
      descriptors: [
        {
          descriptor: 'Factor Xa Inhibitors',
          meshId: 'D000068256',
          noExp: false,
          isMajor: false,
          treeNumbers: ['D27.505.954.502.119']
        }
      ],
      entryTerms: ['direct oral anticoagulants', 'doac'],
      structuredAxis: {
        picoType: 'I',
        active: true,
        operator: 'AND',
        groups: [
          {
            id: 'i_doac',
            conceptFr: 'Anticoagulants oraux directs',
            conceptEn: 'Factor Xa Inhibitors',
            kind: 'clinical',
            meshDescriptors: ['Factor Xa Inhibitors'],
            scrTerms: [],
            freeTermsEn: ['direct oral anticoagulants', 'doac'],
            resolutionState: 'mesh'
          }
        ]
      }
    }
  ];
}

function buildSampleResult(blocks: MappedBlock[], settings: PipelineSettings): PipelineExecutionResult {
  const compiled = recompileBlockMutation(blocks, settings);
  return {
    pubmedQuery: compiled.pubmedQuery,
    embaseQuery: compiled.embaseQuery,
    cochraneQuery: compiled.cochraneQuery,
    lastCountedPubMedQuery: compiled.pubmedQuery,
    picoFingerprint: computePicoGenerationFingerprint(
      { p: 'Fibrillation atriale', i: 'Anticoagulants oraux directs', c: '', o: 'AVC ischémique', not: '' },
      settings
    ),
    mappedBlocks: compiled.mappedBlocks,
    structuredAxes: blocks.map((b) => b.structuredAxis!).filter(Boolean),
    compiledInventory: compiled.compiledInventory,
    liveResult: {
      count: 1420,
      idList: ['39359014', '26474316', '31234567'],
      articles: [
        { pmid: '39359014', title: 'DOACs in AF', authors: 'Smith J', journal: 'NEJM', pubdate: '2024', url: '' }
      ],
      error: null
    },
    usedFallback: false,
    critiqueReport: {
      score: 92,
      observations: ['OK'],
      recommendations: []
    }
  };
}

describe('Lot 1 — Synchronisation d\'état & cycle de vie Étapes 1 ↔ 2 ↔ 3', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('1. Source de vérité comptage PubMed & invalidation de liveResult.idList', () => {
    it('dérive isPubMedCountStale correctement et invalide liveResult.idList lors d\'une expansion DCI', () => {
      const settings: PipelineSettings = {
        approach: 'pico',
        strategy: 'balanced',
        filters: ['humans_cochrane'],
        activePico: { p: true, i: true, c: false, o: true, not: false },
        useTruncation: true
      };
      const blocks = buildSampleBlocks();
      const initialResult = buildSampleResult(blocks, settings);

      expect(isPubMedCountStaleForResult(initialResult)).toBe(false);
      expect(initialResult.liveResult.idList).toEqual(['39359014', '26474316', '31234567']);

      // Expansion DCI dans l'axe I (apixaban, rivaroxaban)
      const expandedBlocks = blocks.map((b, idx) =>
        idx === 1
          ? updateBlockPharmaExpansion(b, 'D000068256', ['apixaban', 'rivaroxaban'], {
              meshUi: 'D000068256',
              scope: 'FR_BDPM',
              generatedAt: '2026-04-01'
            })
          : b
      );
      const rebuilt = recompileBlockMutation(expandedBlocks, settings);
      const { nextResult, pubmedChanged } = applyLocalQueryUpdateToResult(initialResult, rebuilt);

      expect(pubmedChanged).toBe(true);
      expect(nextResult.pubmedQuery).toContain('"apixaban"[tiab]');
      expect(nextResult.pubmedQuery).toContain('"rivaroxaban"[tiab]');
      expect(nextResult.lastCountedPubMedQuery).toBeUndefined();
      expect(isPubMedCountStaleForResult(nextResult)).toBe(true);
      // Invalidation critique : idList & articles vidés pour empêcher l'Étape 3 de charger l'ancien corpus
      expect(nextResult.liveResult.idList).toEqual([]);
      expect(nextResult.liveResult.articles).toEqual([]);
    });

    it('invalide liveResult.idList et marque stale lors du retrait du synonyme -af', () => {
      const settings: PipelineSettings = {
        approach: 'pico',
        strategy: 'balanced',
        filters: ['humans_cochrane'],
        activePico: { p: true, i: true, c: false, o: true, not: false },
        useTruncation: true
      };
      const blocks = buildSampleBlocks();
      const initialResult = buildSampleResult(blocks, settings);

      expect(initialResult.pubmedQuery).toContain('"af"[tiab]');

      const blocksWithoutAf = blocks.map((b, idx) =>
        idx === 0 ? removeEntryTermFromBlock(b, 'af') : b
      );
      const rebuilt = recompileBlockMutation(blocksWithoutAf, settings);
      const { nextResult, pubmedChanged } = applyLocalQueryUpdateToResult(initialResult, rebuilt);

      expect(pubmedChanged).toBe(true);
      expect(nextResult.pubmedQuery).not.toContain('"af"[tiab]');
      expect(nextResult.cochraneQuery).not.toContain('"af":ti,ab,kw');
      expect(isPubMedCountStaleForResult(nextResult)).toBe(true);
      expect(nextResult.liveResult.idList).toEqual([]);
    });

    it('marque stale si lastCountedPubMedQuery est absent (échec réseau initial)', () => {
      expect(
        isPubMedCountStaleForResult({
          pubmedQuery: '"Atrial Fibrillation"[Mesh]',
          lastCountedPubMedQuery: undefined
        })
      ).toBe(true);
      expect(isPubMedCountStaleForResult(null)).toBe(false);
    });

    it('invalide lastCountedPubMedQuery lors d\'un aller-retour Q1 -> Q2 -> Q1 afin d\'empêcher un audit à l\'aveugle sur articles: []', () => {
      const settings: PipelineSettings = {
        approach: 'pico',
        strategy: 'balanced',
        filters: ['humans_cochrane'],
        activePico: { p: true, i: true, c: false, o: true, not: false },
        useTruncation: true
      };
      const blocks = buildSampleBlocks();
      const initialResult = buildSampleResult(blocks, settings);
      const q1 = initialResult.pubmedQuery;

      expect(isPubMedCountStaleForResult(initialResult)).toBe(false);
      expect(hasMissingPubMedTitleSample(initialResult.liveResult)).toBe(false);

      // Q1 -> Q2 : retrait du synonyme "af"
      const blocksWithoutAf = blocks.map((b, idx) =>
        idx === 0 ? removeEntryTermFromBlock(b, 'af') : b
      );
      const rebuiltQ2 = recompileBlockMutation(blocksWithoutAf, settings);
      const { nextResult: afterQ2 } = applyLocalQueryUpdateToResult(initialResult, rebuiltQ2);

      expect(afterQ2.pubmedQuery).not.toBe(q1);
      expect(afterQ2.lastCountedPubMedQuery).toBeUndefined();
      expect(afterQ2.liveResult.articles).toEqual([]);
      expect(afterQ2.liveResult.idList).toEqual([]);
      expect(afterQ2.liveResult.stratifiedSample).toBeUndefined();
      expect(isPubMedCountStaleForResult(afterQ2)).toBe(true);

      // Q2 -> Q1 : retour à la requête initiale Q1
      const rebuiltBackToQ1 = recompileBlockMutation(blocks, settings);
      const { nextResult: backToQ1 } = applyLocalQueryUpdateToResult(afterQ2, rebuiltBackToQ1);

      expect(backToQ1.pubmedQuery).toBe(q1);
      expect(backToQ1.lastCountedPubMedQuery).toBeUndefined();
      expect(backToQ1.liveResult.articles).toEqual([]);
      expect(hasMissingPubMedTitleSample(backToQ1.liveResult)).toBe(true);
      expect(isPubMedCountStaleForResult(backToQ1)).toBe(true);
    });

    it('détecte une revue restaurée avec count > 0 et articles: [] comme périmée (hasMissingPubMedTitleSample)', () => {
      const q = '("Atrial Fibrillation"[Mesh]) AND ("Factor Xa Inhibitors"[Mesh])';
      const restoredIncomplete = {
        pubmedQuery: q,
        lastCountedPubMedQuery: q,
        liveResult: {
          count: 819,
          queryTranslation: q,
          articles: [],
          idList: [],
          error: null
        }
      };

      expect(hasMissingPubMedTitleSample(restoredIncomplete.liveResult)).toBe(true);
      expect(isPubMedCountStaleForResult(restoredIncomplete)).toBe(true);
    });

    it('ne marque pas stale une requête légitimement à count: 0 avec articles: [] et pubmedQuery === lastCountedPubMedQuery', () => {
      const q = '("Rare Disease XYZ"[tiab]) AND ("Unpublished Drug ABC"[tiab])';
      const zeroResult = {
        pubmedQuery: q,
        lastCountedPubMedQuery: q,
        liveResult: {
          count: 0,
          queryTranslation: q,
          articles: [],
          idList: [],
          error: null
        }
      };

      expect(hasMissingPubMedTitleSample(zeroResult.liveResult)).toBe(false);
      expect(isPubMedCountStaleForResult(zeroResult)).toBe(false);
    });

    it('préserve liveResult.articles et lastCountedPubMedQuery lors d\'une édition Embase/CENTRAL seule', () => {
      const settings: PipelineSettings = {
        approach: 'pico',
        strategy: 'balanced',
        filters: ['humans_cochrane'],
        activePico: { p: true, i: true, c: false, o: true, not: false },
        useTruncation: true
      };
      const blocks = buildSampleBlocks();
      const initialResult = buildSampleResult(blocks, settings);

      const { nextResult, pubmedChanged } = applyLocalQueryUpdateToResult(initialResult, {
        mappedBlocks: initialResult.mappedBlocks,
        pubmedQuery: initialResult.pubmedQuery,
        embaseQuery: `${initialResult.embaseQuery} AND [english]/lim`,
        cochraneQuery: `${initialResult.cochraneQuery} AND "trial":ti,ab`
      });

      expect(pubmedChanged).toBe(false);
      expect(nextResult.lastCountedPubMedQuery).toBe(initialResult.lastCountedPubMedQuery);
      expect(nextResult.liveResult.articles).toEqual(initialResult.liveResult.articles);
      expect(nextResult.liveResult.idList).toEqual(initialResult.liveResult.idList);
      expect(isPubMedCountStaleForResult(nextResult)).toBe(false);
    });
  });

  describe('2. Recompilation synchrone locale sans appel réseau sur édition de bloc', () => {
    it('recompile PubMed, Embase et Cochrane sans aucun appel fetch sur retrait/ajout synonyme et bascules :NoExp / [Majr]', () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const settings: PipelineSettings = {
        approach: 'peco',
        strategy: 'balanced',
        filters: ['humans_cochrane'],
        useTruncation: true
      };
      const blocks = buildSampleBlocks();

      // 1) Retrait d'un synonyme
      const afterRemove = blocks.map((b, idx) =>
        idx === 0 ? removeEntryTermFromBlock(b, 'af') : b
      );
      const r1 = recompileBlockMutation(afterRemove, settings);
      expect(r1.pubmedQuery).not.toContain('"af"[tiab]');
      expect(r1.embaseQuery).not.toContain("'af':ti,ab,kw");
      expect(r1.cochraneQuery).not.toContain('"af":ti,ab,kw');

      // 2) Ajout d'un synonyme
      const afterAdd = afterRemove.map((b, idx) =>
        idx === 0 ? addEntryTermToBlock(b, 'nonvalvular atrial fibrillation') : b
      );
      const r2 = recompileBlockMutation(afterAdd, settings);
      expect(r2.pubmedQuery).toContain('"nonvalvular atrial fibrillation"[tiab]');
      expect(r2.embaseQuery).toContain("'nonvalvular atrial fibrillation'");
      expect(r2.cochraneQuery).toContain('"nonvalvular atrial fibrillation":ti,ab,kw');

      // 3) Bascule [NoExp]
      const afterNoExp = afterAdd.map((b, idx) =>
        idx === 0 ? toggleDescriptorOptionOnBlock(b, 0, 'noExp') : b
      );
      const r3 = recompileBlockMutation(afterNoExp, settings);
      expect(r3.pubmedQuery).toContain('"Atrial Fibrillation"[Mesh:NoExp]');
      expect(r3.cochraneQuery).toContain('[mh ^"Atrial Fibrillation"]');

      // 4) Bascule [Majr]
      const afterMajr = afterNoExp.map((b, idx) =>
        idx === 0 ? toggleDescriptorOptionOnBlock(b, 0, 'isMajor') : b
      );
      const r4 = recompileBlockMutation(afterMajr, settings);
      expect(r4.pubmedQuery).toContain('"Atrial Fibrillation"[Majr:NoExp]');

      // Contrainte stricte anti-rate-limit NCBI : zéro appel réseau
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('3. Détection de désynchronisation PICO (picoFingerprint)', () => {
    const basePico: PicoInputs = {
      p: 'Fibrillation atriale',
      i: 'Anticoagulants oraux directs',
      c: 'Antivitamines K',
      o: 'AVC ischémique',
      not: ''
    };
    const baseSettings: PipelineSettings = {
      approach: 'pico',
      strategy: 'balanced',
      filters: ['humans_cochrane'],
      activePico: { p: true, i: true, c: true, o: true, not: false },
      useTruncation: true,
      noExplode: false
    };

    it('détecte immédiatement la désactivation de l\'axe O', () => {
      const fpBefore = computePicoGenerationFingerprint(basePico, baseSettings);
      const fpAfter = computePicoGenerationFingerprint(basePico, {
        ...baseSettings,
        activePico: { p: true, i: true, c: true, o: false, not: false }
      });
      expect(fpAfter).not.toBe(fpBefore);
    });

    it('détecte la modification d\'un champ PICO, du cadre PICO/PECO et de la stratégie', () => {
      const fpBase = computePicoGenerationFingerprint(basePico, baseSettings);

      expect(
        computePicoGenerationFingerprint({ ...basePico, p: 'Fibrillation atriale non valvulaire' }, baseSettings)
      ).not.toBe(fpBase);

      expect(
        computePicoGenerationFingerprint(basePico, { ...baseSettings, approach: 'peco' })
      ).not.toBe(fpBase);

      expect(
        computePicoGenerationFingerprint(basePico, { ...baseSettings, strategy: 'specific' })
      ).not.toBe(fpBase);
    });

    it('reste invariant aux espaces superflus et à l\'ordre des filtres', () => {
      const fp1 = computePicoGenerationFingerprint(basePico, {
        ...baseSettings,
        filters: ['humans_cochrane', 'rct']
      });
      const fp2 = computePicoGenerationFingerprint(
        { ...basePico, p: '  Fibrillation atriale  ' },
        { ...baseSettings, filters: ['rct', 'humans_cochrane'] }
      );
      expect(fp1).toBe(fp2);
    });
  });

  describe('4. Isolation de session (loadedQueryRef) & buildEffectivePipelineSettings', () => {
    it('réinitialise loadedQueryRef à vide lors d\'une nouvelle session sans corpus hydraté (même pubmedQuery)', () => {
      expect(resolveSessionLoadedQueryReset('', 0)).toBe('');
      expect(resolveSessionLoadedQueryReset(undefined, 0)).toBe('');
      expect(resolveSessionLoadedQueryReset('"Atrial Fibrillation"[Mesh]', 0)).toBe('');
    });

    it('préserve loadedQueryRef uniquement quand la nouvelle session est déjà hydratée avec des articles', () => {
      expect(resolveSessionLoadedQueryReset('  "Atrial Fibrillation"[Mesh]  ', 25)).toBe(
        '"Atrial Fibrillation"[Mesh]'
      );
    });

    it('buildEffectivePipelineSettings préserve approach et toutes les options de compilation', () => {
      const input: PipelineSettings = {
        approach: 'peco',
        strategy: 'specific',
        useTruncation: false,
        noExplode: true,
        filters: ['humans_cochrane'],
        qualifiers: ['adverse effects'],
        dateRange: { enabled: true, startDate: '2016/01/01', endDate: '2026/01/01' }
      };
      const effective = buildEffectivePipelineSettings(input);

      expect(effective.approach).toBe('peco');
      expect(effective.strategy).toBe('specific');
      expect(effective.useTruncation).toBe(false);
      expect(effective.noExplode).toBe(true);
      expect(effective.filters).toEqual(['humans_cochrane']);
      expect(effective.qualifiers).toEqual(['adverse effects']);
      expect(effective.dateRange).toEqual({
        enabled: true,
        startDate: '2016/01/01',
        endDate: '2026/01/01'
      });
      // Copie défensive (pas de mutation par référence)
      expect(effective.filters).not.toBe(input.filters);
    });

    it('persiste lastCountedPubMedQuery et picoFingerprint lors de l\'export/import JSON de revue', () => {
      const settings: PipelineSettings = {
        approach: 'pico',
        strategy: 'balanced',
        filters: ['humans_cochrane'],
        activePico: { p: true, i: true, c: false, o: true, not: false },
        useTruncation: true
      };
      const blocks = buildSampleBlocks();
      const result = buildSampleResult(blocks, settings);
      const snapshot: SavedReviewSnapshot = {
        schemaVersion: 2,
        id: 'rev-lot1-test',
        title: 'Test Lot 1',
        createdAt: 1700000000000,
        updatedAt: 1700000001000,
        wizardStep: 2,
        summary: {
          pubmedHits: 1420,
          loadedArticlesCount: 0,
          screenedCount: 0,
          includedCount: 0,
          robAssessedCount: 0
        },
        picoInputs: {
          p: 'Fibrillation atriale',
          i: 'Anticoagulants oraux directs',
          c: '',
          o: 'AVC ischémique',
          not: ''
        },
        searchSettings: settings,
        resultData: result,
        refinementCount: 0,
        screenedArticles: [],
        robEvaluations: {}
      };

      const serialized = serializeReviewToJson(snapshot);
      const parsed = parseAndValidateReviewJson(serialized);

      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.snapshot.resultData?.lastCountedPubMedQuery).toBe(result.lastCountedPubMedQuery);
        expect(parsed.snapshot.resultData?.picoFingerprint).toBe(result.picoFingerprint);
      }
    });

    it('Bug 1 (P0) : enchaînement Revue A -> Revue B réinitialise previousAudit/identité, remplace immédiatement __active_draft__ et préserve mappedBlocks/pubmedQuery/liveResult lors de l\'audit IA manuel', async () => {
      resetInMemoryReviewStoreForTests();

      const settingsFromReviewA: PipelineSettings = {
        approach: 'pico',
        strategy: 'balanced',
        filters: ['humans_cochrane'],
        activePico: { p: true, i: true, c: true, o: true, not: false },
        useTruncation: true,
        previousAudit: {
          iteration: 2,
          previousWarnings: ['Bêta-lactamines trop large'],
          changesSummary: 'Revue A pneumonie'
        }
      };

      // 1. Brouillon initial = Revue A (pneumonie + Bêta-lactamines, 23 299 notices)
      await saveActiveDraft({
        schemaVersion: 2,
        title: 'Pneumonie — Bêta-lactamines',
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
        wizardStep: 2,
        summary: {
          pubmedHits: 23299,
          loadedArticlesCount: 0,
          screenedCount: 0,
          includedCount: 0,
          robAssessedCount: 0
        },
        picoInputs: { p: 'pneumonie', i: 'Bêta-lactamines', c: '', o: 'mortalité', not: '' },
        searchSettings: settingsFromReviewA,
        resultData: {
          mappedBlocks: [
            {
              picoType: 'I',
              originalText: 'Bêta-lactamines',
              descriptor: 'beta-Lactams',
              meshId: 'D047090',
              descriptors: [{ descriptor: 'beta-Lactams', meshId: 'D047090' }],
              entryTerms: ['beta-lactams']
            }
          ],
          pubmedQuery: '("Pneumonia"[Mesh]) AND ("beta-Lactams"[Mesh])',
          embaseQuery: "('pneumonia'/exp) AND ('beta lactam'/exp)",
          cochraneQuery: '([mh "Pneumonia"]) AND ([mh "beta-Lactams"])',
          lastCountedPubMedQuery: '("Pneumonia"[Mesh]) AND ("beta-Lactams"[Mesh])',
          liveResult: {
            count: 23299,
            idList: [],
            articles: [],
            error: null
          },
          usedFallback: false,
          critiqueReport: {
            score: 70,
            observations: ['Volume trop élevé'],
            recommendations: []
          }
        },
        refinementCount: 1,
        screenedArticles: [],
        robEvaluations: {}
      });

      // 2. Nouvelle génération depuis Étape 1 -> nettoie previousAudit et réinitialise l'identité
      const freshResolution = resolveFreshReviewSettings(settingsFromReviewA, false);
      expect(freshResolution.shouldResetReviewIdentity).toBe(true);
      expect(freshResolution.nextSettings.previousAudit).toBeUndefined();

      // Contre-test : un fallback d'affinage préserve previousAudit et l'identité
      const refineResolution = resolveFreshReviewSettings(settingsFromReviewA, true);
      expect(refineResolution.shouldResetReviewIdentity).toBe(false);
      expect(refineResolution.nextSettings.previousAudit?.iteration).toBe(2);

      // 3. Revue B (diabète type 2 + SGLT2 + sulfonylurées, 35 notices) persistée immédiatement
      const reviewBBlocks = buildSampleBlocks();
      const reviewBResult: PipelineExecutionResult = {
        ...buildSampleResult(reviewBBlocks, freshResolution.nextSettings),
        pubmedQuery: '("Diabetes Mellitus, Type 2"[Mesh]) AND ("Sodium-Glucose Transporter 2 Inhibitors"[Mesh]) AND ("Sulfonylurea Compounds"[Mesh])',
        lastCountedPubMedQuery:
          '("Diabetes Mellitus, Type 2"[Mesh]) AND ("Sodium-Glucose Transporter 2 Inhibitors"[Mesh]) AND ("Sulfonylurea Compounds"[Mesh])',
        liveResult: {
          count: 35,
          idList: ['41000001'],
          articles: [
            {
              pmid: '41000001',
              title: 'SGLT2 inhibitors vs sulfonylureas in T2DM',
              authors: 'Martin A',
              journal: 'Diabetes Care',
              pubdate: '2025',
              url: ''
            }
          ],
          error: null
        }
      };

      // 4. Relance de l'audit IA manuel : ne touche que critiqueReport et préserve Revue B intacte
      const afterManualAudit = applyManualAiAuditReportToResult(reviewBResult, {
        score: 94,
        observations: [{ severity: 'info', text: 'Stratégie équilibrée (35 notices).' }],
        recommendations: [],
        pressStatus: 'compliant',
        pressAlertCount: 0,
        source: 'gemini',
        evaluatorModel: 'gemini-2.5-flash'
      });

      expect(afterManualAudit.mappedBlocks).toBe(reviewBResult.mappedBlocks);
      expect(afterManualAudit.pubmedQuery).toBe(reviewBResult.pubmedQuery);
      expect(afterManualAudit.lastCountedPubMedQuery).toBe(reviewBResult.lastCountedPubMedQuery);
      expect(afterManualAudit.liveResult.count).toBe(35);
      expect(afterManualAudit.critiqueReport?.score).toBe(94);
      expect(afterManualAudit.critiqueReport?.evaluatorModel).toBe('gemini-2.5-flash');

      await saveActiveDraft({
        schemaVersion: 2,
        title: 'Diabète type 2 — SGLT2',
        createdAt: 1700000005000,
        updatedAt: 1700000005000,
        wizardStep: 2,
        summary: {
          pubmedHits: 35,
          loadedArticlesCount: 0,
          screenedCount: 0,
          includedCount: 0,
          robAssessedCount: 0
        },
        picoInputs: {
          p: 'adultes atteints de diabète de type 2',
          i: 'inhibiteurs du SGLT2',
          c: 'sulfonylurées',
          o: 'événements cardiovasculaires majeurs, hypoglycémie',
          not: ''
        },
        searchSettings: freshResolution.nextSettings,
        resultData: afterManualAudit,
        refinementCount: 0,
        screenedArticles: [],
        robEvaluations: {}
      });

      const restoredDraft = await loadActiveDraft();
      expect(restoredDraft).not.toBeNull();
      expect(restoredDraft?.resultData?.liveResult?.count).toBe(35);
      expect(restoredDraft?.resultData?.pubmedQuery).toContain('Sulfonylurea Compounds');
      expect(restoredDraft?.resultData?.pubmedQuery).not.toContain('beta-Lactams');
    });
  });
});
