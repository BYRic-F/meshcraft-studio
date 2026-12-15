import { describe, expect, it, beforeEach } from 'vitest';
import {
  expandMoleculeSearchTerms,
  formatPharmaFreshnessMonth,
  isPharmaSnapshotStale,
  isPubMedGetUrlTooLong,
  loadPharmaIndex,
  lookupPharmaClassByMeshId,
  resetPharmaIndexCacheForTests,
  shouldOfferPharmaExpansionForClass
} from '../../src/services/pharmaExpansionService';
import {
  auditMultiBaseTranslationDeterministic,
  compileAxisBlockRust,
  compileStructuredAxisRust,
  computeDerivationalStemsRust,
  isWhoInnMorphologicalTerm
} from '../../src/services/rustEngineService';
import { applyQueryPatchTransaction } from '../../src/services/queryPatchEngine';
import {
  buildQuerySyntax,
  getActivePharmaExpansionForClass,
  getSiblingCoveredInnTermsForClass,
  reconcileMappedBlocksWithPharmaIndex,
  resolvePharmaClassesByGroupIdFromBlocks,
  updateBlockPharmaExpansion,
  type MappedBlock
} from '../../src/services/multiAgentWorkflow';
import { generatePrismaReportText } from '../../src/services/prismaReport';
import {
  parseAndValidateReviewJson,
  serializeReviewToJson,
  type SavedReviewSnapshot
} from '../../src/services/reviewStorageService';
import type { StructuredAxis } from '../../src/types/structuredQuery';

describe('Lot 8 — Expansion pharmacologique déterministe (ANSM/BDPM × NLM MeSH)', () => {
  beforeEach(() => {
    resetPharmaIndexCacheForTests();
  });

  it('1. Lookup déterministe : D000079424 (anti-TNF) → 5 DCI FR + alias certolizumab, D000900 super-classe → null, D047228 sans angiotensin ii', async () => {
    const tnf = await lookupPharmaClassByMeshId('D000079424');
    expect(tnf).not.toBeNull();
    expect(tnf!.meshUi).toBe('D000079424');
    expect(tnf!.classType).toBe('pharmacological_action');
    expect(tnf!.atcCodes).toContain('L04AB');
    expect(tnf!.molecules.map((m) => m.inn)).toEqual([
      'adalimumab',
      'certolizumab pegol',
      'etanercept',
      'golimumab',
      'infliximab'
    ]);

    const certo = tnf!.molecules.find((m) => m.inn === 'certolizumab pegol');
    expect(certo?.aliases).toEqual(['certolizumab']);
    expect(expandMoleculeSearchTerms(certo!)).toEqual(['certolizumab pegol', 'certolizumab']);
    expect(tnf!.molecules.some((m) => m.inn === 'afelimomab')).toBe(false);

    // Super-classe (> 35 DCI) exclue de l'index
    const antibacterials = await lookupPharmaClassByMeshId('D000900');
    expect(antibacterials).toBeNull();

    // Débruitage D047228 (AT1 blockers / C09CA) : aucun agoniste endogène "angiotensin ii"
    const at1 = await lookupPharmaClassByMeshId('D047228');
    expect(at1).not.toBeNull();
    const at1Inns = at1!.molecules.map((m) => m.inn);
    expect(at1Inns).toContain('losartan');
    expect(at1Inns).toContain('valsartan');
    expect(at1Inns).not.toContain('angiotensin ii');

    // Cache singleton : un second appel retourne exactement la même instance d'artefact
    const idx1 = await loadPharmaIndex();
    const idx2 = await loadPharmaIndex();
    expect(idx1).toBe(idx2);
  });

  it('2. Compilation 3 bases : DCI en OR interne sans troncature *, même avec interGroupOperator: AND, et dédoublonnage strict', () => {
    const axis: StructuredAxis = {
      picoType: 'I',
      active: true,
      interGroupOperator: 'AND',
      groups: [
        {
          id: 'i-1',
          labelFr: 'anti-TNF',
          conceptEn: 'TNF inhibitors',
          kind: 'drug_class',
          meshDescriptors: ['Tumor Necrosis Factor Inhibitors'],
          scrTerms: [],
          freeTermsEn: ['tnf inhibitors', 'adalimumab'],
          expandedInnTerms: [
            'adalimumab',
            'certolizumab pegol',
            'certolizumab',
            'etanercept',
            'golimumab',
            'infliximab'
          ],
          innExpansionMeta: {
            meshUi: 'D000079424',
            scope: 'FR_BDPM',
            generatedAt: '2026-12-03T15:00:00Z'
          },
          resolutionState: 'mesh'
        },
        {
          id: 'i-2',
          labelFr: 'méthotrexate',
          conceptEn: 'methotrexate',
          kind: 'drug_inn',
          meshDescriptors: ['Methotrexate'],
          scrTerms: [],
          freeTermsEn: ['methotrexate'],
          resolutionState: 'mesh'
        }
      ]
    };

    const metaMap = new Map([
      [
        'Tumor Necrosis Factor Inhibitors',
        {
          descriptor: 'Tumor Necrosis Factor Inhibitors',
          meshId: 'D000079424',
          treeNumbers: ['D27.505.954.158.757']
        }
      ],
      [
        'Methotrexate',
        {
          descriptor: 'Methotrexate',
          meshId: 'D008727',
          isPharmacologicalSubstance: true
        }
      ]
    ]);

    const compiled = compileStructuredAxisRust(axis, {
      useTruncation: true,
      descriptorMetadata: metaMap
    });

    // Inter-groupes reliés par AND, mais toutes les DCI anti-TNF restent dans le bloc OR du 1er groupe
    expect(compiled.pubmedClause).toContain(') AND (');
    const [firstPubmedGroup, secondPubmedGroup] = compiled.pubmedClause.split(') AND (');
    expect(firstPubmedGroup).toContain('"Tumor Necrosis Factor Inhibitors"[Mesh]');
    expect(firstPubmedGroup).toContain('"adalimumab"[tiab]');
    expect(firstPubmedGroup).toContain('"certolizumab pegol"[tiab]');
    expect(firstPubmedGroup).toContain('"certolizumab"[tiab]');
    expect(firstPubmedGroup).toContain('"etanercept"[tiab]');
    expect(firstPubmedGroup).toContain('"golimumab"[tiab]');
    expect(firstPubmedGroup).toContain('"infliximab"[tiab]');
    expect(secondPubmedGroup).toContain('"Methotrexate"[Mesh]');

    // Aucune troncature '*' générée sur les DCI étendues
    expect(compiled.truncationsEmitted.some((tr) => /adalimum|etanercept|infliximab|certolizum|golimum/.test(tr))).toBe(false);
    expect(compiled.pubmedClause).not.toMatch(/(?:adalimum|etanercept|infliximab|certolizum|golimum)\w*\*/i);

    // Dédoublonnage strict : "adalimumab"[tiab] n'apparaît qu'une seule fois bien que présent dans freeTermsEn et expandedInnTerms
    const adalimumabMatches = compiled.pubmedClause.match(/"adalimumab"\[tiab\]/g) ?? [];
    expect(adalimumabMatches).toHaveLength(1);

    // Syntaxe exacte Embase & Cochrane CENTRAL
    expect(compiled.embaseClause).toContain("'certolizumab pegol':ti,ab,kw");
    expect(compiled.embaseClause).toContain("'etanercept':ti,ab,kw");
    expect(compiled.centralClause).toContain('"certolizumab pegol":ti,ab,kw');
    expect(compiled.centralClause).toContain('"etanercept":ti,ab,kw');

    // Parité mode plat (`compileAxisBlockRust`)
    const flatCompiled = compileAxisBlockRust({
      axisRole: 'therapeutic_class',
      descriptors: [
        {
          descriptor: 'Tumor Necrosis Factor Inhibitors',
          meshId: 'D000079424',
          treeNumbers: ['D27.505.954.158.757']
        }
      ],
      entryTerms: ['adalimumab'],
      expandedInnTerms: ['adalimumab', 'etanercept', 'infliximab']
    });
    expect(flatCompiled.pubmedClause).toContain('"etanercept"[tiab]');
    expect(flatCompiled.pubmedClause.match(/"adalimumab"\[tiab\]/g) ?? []).toHaveLength(1);
    expect(flatCompiled.embaseClause).toContain("'etanercept':ti,ab,kw");
    expect(flatCompiled.centralClause).toContain('"etanercept":ti,ab,kw');
  });

  it('3. Protection contre les patchs IA (remove_synonyms et remove_group ne touchent pas aux DCI étendues)', () => {
    const axes: StructuredAxis[] = [
      {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-1',
            labelFr: 'anti-TNF',
            conceptEn: 'TNF inhibitors',
            kind: 'drug_class',
            meshDescriptors: ['Tumor Necrosis Factor Inhibitors'],
            scrTerms: [],
            freeTermsEn: ['tnf blockers', 'anti-tnf'],
            expandedInnTerms: ['adalimumab', 'etanercept', 'infliximab'],
            innExpansionMeta: {
              meshUi: 'D000079424',
              scope: 'FR_BDPM',
              generatedAt: '2026-12-03T15:00:00Z'
            },
            resolutionState: 'mesh'
          }
        ]
      }
    ];

    const res = applyQueryPatchTransaction(axes, {
      rationaleFr: 'Tentative de retrait IA de synonymes et de suppression de groupe',
      operations: [
        {
          op: 'remove_synonyms',
          groupId: 'i-1',
          freeTermsEn: ['etanercept', 'infliximab']
        },
        {
          op: 'remove_synonyms',
          groupId: 'i-1',
          freeTermsEn: ['anti-tnf', 'adalimumab']
        },
        {
          op: 'remove_group',
          groupId: 'i-1',
          reason: 'Tentative de suppression'
        }
      ]
    });

    const updatedGroup = res.nextAxes[0].groups[0];
    // Les DCI étendues sont intactes
    expect(updatedGroup.expandedInnTerms).toEqual(['adalimumab', 'etanercept', 'infliximab']);
    expect(updatedGroup.innExpansionMeta?.meshUi).toBe('D000079424');
    // Le retrait du seul synonyme libre non protégé (`anti-tnf`) a pu s'appliquer, pas `adalimumab`
    expect(updatedGroup.freeTermsEn).toEqual(['tnf blockers']);
    // La tentative purement ciblée sur des DCI protégées et le remove_group ont été rejetés
    expect(res.rejectedOps).toHaveLength(2);
    expect(res.rejectedOps[0].op.op).toBe('remove_synonyms');
    expect(res.rejectedOps[1].op.op).toBe('remove_group');
  });

  it('4. Persistance reviewStorageService + rétrocompatibilité + mention ANSM/BDPM et ajouts hors France dans PRISMA-S', () => {
    const baseBlock: MappedBlock = {
      picoType: 'I',
      originalText: 'inhibiteurs du facteur Xa',
      descriptor: 'Factor Xa Inhibitors',
      meshId: 'D065427',
      descriptors: [
        {
          descriptor: 'Factor Xa Inhibitors',
          meshId: 'D065427',
          treeNumbers: ['D27.505.519.389.745.800.449.500']
        }
      ],
      entryTerms: ['factor xa inhibitors'],
      structuredAxis: {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-1',
            labelFr: 'inhibiteurs du facteur Xa',
            conceptEn: 'factor xa inhibitors',
            kind: 'drug_class',
            meshDescriptors: ['Factor Xa Inhibitors'],
            scrTerms: [],
            freeTermsEn: ['factor xa inhibitors'],
            resolutionState: 'mesh'
          }
        ]
      }
    };

    const expandedBlock = updateBlockPharmaExpansion(
      baseBlock,
      'D065427',
      ['apixaban', 'rivaroxaban', 'edoxaban'],
      {
        meshUi: 'D065427',
        scope: 'FR_BDPM',
        generatedAt: '2026-12-03T15:00:00Z',
        customTerms: ['edoxaban']
      }
    );

    const built = buildQuerySyntax([expandedBlock], { strategy: 'balanced', useTruncation: true });
    expect(built.pubmedQuery).toContain('"apixaban"[tiab]');
    expect(built.pubmedQuery).toContain('"rivaroxaban"[tiab]');
    expect(built.pubmedQuery).toContain('"edoxaban"[tiab]');

    // Round-trip reviewStorageService
    const snapshot: SavedReviewSnapshot = {
      id: 'test-lot8',
      schemaVersion: 2,
      title: 'Test expansion pharmacologique',
      createdAt: '2026-12-03T15:00:00Z',
      updatedAt: '2026-12-03T15:00:00Z',
      wizardStep: 2,
      picoInputs: { p: 'Fibrillation atriale', i: 'inhibiteurs du facteur Xa', c: '', o: 'AVC' },
      rawClinicalQuestion: '',
      searchSettings: { approach: 'pico', strategy: 'balanced' },
      resultData: {
        pubmedQuery: built.pubmedQuery,
        embaseQuery: built.embaseQuery,
        cochraneQuery: built.cochraneQuery,
        mappedBlocks: [expandedBlock],
        structuredAxes: expandedBlock.structuredAxis ? [expandedBlock.structuredAxis] : []
      },
      screenedArticles: [],
      robEvaluations: {}
    };

    const json = serializeReviewToJson(snapshot);
    const parsed = parseAndValidateReviewJson(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const restoredBlock = parsed.snapshot.resultData?.mappedBlocks[0];
      expect(restoredBlock?.expandedInnTerms).toEqual(['apixaban', 'rivaroxaban', 'edoxaban']);
      expect(restoredBlock?.innExpansionMeta?.customTerms).toEqual(['edoxaban']);
      expect(restoredBlock?.structuredAxis?.groups[0].expandedInnTerms).toEqual([
        'apixaban',
        'rivaroxaban',
        'edoxaban'
      ]);
    }

    // Rétrocompatibilité : un snapshot legacy sans expandedInnTerms reste 100 % valide
    const legacySnapshot: SavedReviewSnapshot = {
      ...snapshot,
      resultData: {
        pubmedQuery: '("Factor Xa Inhibitors"[Mesh])',
        embaseQuery: "('factor xa inhibitors'/exp)",
        cochraneQuery: '([mh "Factor Xa Inhibitors"])',
        mappedBlocks: [baseBlock]
      }
    };
    const legacyParsed = parseAndValidateReviewJson(serializeReviewToJson(legacySnapshot));
    expect(legacyParsed.ok).toBe(true);

    // Rapport PRISMA-S Section C : mention ANSM/BDPM + ajouts manuels hors France
    const reportFr = generatePrismaReportText(
      built.pubmedQuery,
      {
        identifiedTotal: 120,
        pubmedCount: 120,
        embaseCount: 0,
        duplicatesRemoved: 0,
        screened: 120,
        excludedScreening: 100,
        fullTextAssessed: 20,
        excludedFullText: 10,
        includedFinal: 10
      },
      {
        pico: snapshot.picoInputs,
        embaseQuery: built.embaseQuery,
        cochraneQuery: built.cochraneQuery,
        locale: 'fr',
        mappedBlocks: [expandedBlock]
      }
    );
    expect(reportFr).toContain('ANSM/BDPM');
    expect(reportFr).toContain('12/2026');
    expect(reportFr).toContain('apixaban, rivaroxaban');
    expect(reportFr).toContain('hors périmètre France : edoxaban');

    // Sans expansion activée, aucune mention ANSM/BDPM superflue
    const reportWithoutExpansion = generatePrismaReportText(
      '("Factor Xa Inhibitors"[Mesh])',
      {
        identifiedTotal: 50,
        pubmedCount: 50,
        embaseCount: 0,
        duplicatesRemoved: 0,
        screened: 50,
        excludedScreening: 40,
        fullTextAssessed: 10,
        excludedFullText: 5,
        includedFinal: 5
      },
      {
        pico: snapshot.picoInputs,
        locale: 'fr',
        mappedBlocks: [baseBlock]
      }
    );
    expect(reportWithoutExpansion).not.toContain('ANSM/BDPM');
  });

  it('5. Garde-fou cytokine_target_inhibitors (PICO vs PECO sans intention inhibitrice) + utilitaires fraîcheur & URL GET PubMed', async () => {
    const il17 = await lookupPharmaClassByMeshId('D020381');
    expect(il17).not.toBeNull();
    expect(il17!.classType).toBe('cytokine_target_inhibitors');
    expect(il17!.isCytokineTarget).toBe(true);
    expect(il17!.molecules.map((m) => m.inn)).toEqual(
      expect.arrayContaining(['bimekizumab', 'brodalumab', 'ixekizumab', 'secukinumab'])
    );

    // En PICO : proposé
    expect(
      shouldOfferPharmaExpansionForClass(il17!, {
        approach: 'pico',
        axisText: 'Interleukin-17'
      })
    ).toBe(true);

    // En PECO sans intention inhibitrice (ex. biomarqueur endogène IL-17) : masqué
    expect(
      shouldOfferPharmaExpansionForClass(il17!, {
        approach: 'peco',
        axisText: 'taux sérique d\'interleukine-17'
      })
    ).toBe(false);

    // En PECO AVEC intention inhibitrice explicite ou qualificateur antagonists & inhibitors : proposé
    expect(
      shouldOfferPharmaExpansionForClass(il17!, {
        approach: 'peco',
        axisText: 'exposition aux inhibiteurs anti-IL-17'
      })
    ).toBe(true);
    expect(
      shouldOfferPharmaExpansionForClass(il17!, {
        approach: 'peco',
        axisText: 'interleukin-17',
        descriptorQualifiers: ['antagonists and inhibitors']
      })
    ).toBe(true);

    // Fraîcheur MM/AAAA & avertissement > 90 jours
    expect(formatPharmaFreshnessMonth('2026-12-03T15:00:00Z')).toBe('12/2026');
    expect(
      isPharmaSnapshotStale('2026-11-01T00:00:00Z', 90, new Date('2026-12-03T00:00:00Z'))
    ).toBe(false);
    expect(
      isPharmaSnapshotStale('2026-06-01T00:00:00Z', 90, new Date('2026-12-03T00:00:00Z'))
    ).toBe(true);

    // Garde-fou URL GET PubMed (> 3800 caractères encodés)
    expect(isPubMedGetUrlTooLong('("Tumor Necrosis Factor Inhibitors"[Mesh])')).toBe(false);
    const hugeQuery = Array.from({ length: 180 }, (_, idx) => `"molecule${idx}"[tiab]`).join(' OR ');
    expect(isPubMedGetUrlTooLong(hugeQuery)).toBe(true);
  });

  it('6. Non-régression revue sauvegardée pré-Phase 2 (D000079424) : Tout sélectionner, case individuelle, + Ajouter hors France, Tout décocher et persistance sur les 3 bases', async () => {
    const tnfClass = await lookupPharmaClassByMeshId('D000079424');
    expect(tnfClass).not.toBeNull();
    const cls = tnfClass!;

    // Cas A : revue sauvegardée pré-Phase 2 SANS structuredAxis ni expandedInnTerms ni descriptorMetadata
    const prePhase2FlatSnapshot: SavedReviewSnapshot = {
      id: 'legacy-pre-phase2-flat',
      schemaVersion: 2,
      title: 'Spondylarthrite ankylosante — anti-TNF (pré-Phase 2 plat)',
      createdAt: 1764000000000,
      updatedAt: 1764000000000,
      wizardStep: 2,
      summary: {
        pubmedCount: 1200,
        screenedCount: 0,
        includedCount: 0,
        robAssessedCount: 0
      },
      picoInputs: {
        p: 'adultes atteints de spondylarthrite ankylosante',
        i: 'inhibiteurs anti-TNF',
        c: '',
        o: 'réponse clinique'
      },
      searchSettings: { approach: 'pico', strategy: 'balanced', useTruncation: true },
      resultData: {
        pubmedQuery: '("Spondylitis, Ankylosing"[Mesh])\nAND\n("Tumor Necrosis Factor Inhibitors"[Mesh])',
        embaseQuery: "('ankylosing spondylitis'/exp)\nAND\n('tumor necrosis factor inhibitor'/exp)",
        cochraneQuery: '([mh "Spondylitis, Ankylosing"])\nAND\n([mh "Tumor Necrosis Factor Inhibitors"])',
        mappedBlocks: [
          {
            picoType: 'P',
            originalText: 'adultes atteints de spondylarthrite ankylosante',
            descriptor: 'Spondylitis, Ankylosing',
            meshId: 'D013167',
            descriptors: [{ descriptor: 'Spondylitis, Ankylosing', meshId: 'D013167' }],
            entryTerms: ['ankylosing spondylitis']
          },
          {
            picoType: 'I',
            originalText: 'inhibiteurs anti-TNF',
            descriptor: 'Tumor Necrosis Factor Inhibitors',
            meshId: 'D000079424',
            descriptors: [{ descriptor: 'Tumor Necrosis Factor Inhibitors', meshId: 'D000079424' }],
            entryTerms: ['tnf inhibitors']
          }
        ]
      },
      screenedArticles: [],
      robEvaluations: {}
    };

    // Cas B : revue sauvegardée pré-Phase 2 AVEC structuredAxis mais SANS expandedInnTerms ni descriptorMetadata
    const prePhase2StructuredSnapshot: SavedReviewSnapshot = {
      ...prePhase2FlatSnapshot,
      id: 'legacy-pre-phase2-structured',
      resultData: {
        ...prePhase2FlatSnapshot.resultData!,
        mappedBlocks: [
          prePhase2FlatSnapshot.resultData!.mappedBlocks[0],
          {
            ...prePhase2FlatSnapshot.resultData!.mappedBlocks[1],
            structuredAxis: {
              picoType: 'I',
              active: true,
              interGroupOperator: 'OR',
              groups: [
                {
                  id: 'i-1',
                  labelFr: 'inhibiteurs anti-TNF',
                  conceptEn: 'TNF inhibitors',
                  kind: 'drug_class',
                  meshDescriptors: ['Tumor Necrosis Factor Inhibitors'],
                  scrTerms: [],
                  freeTermsEn: ['tnf inhibitors'],
                  resolutionState: 'mesh'
                }
              ]
            }
          }
        ]
      }
    };

    for (const rawSnapshot of [prePhase2FlatSnapshot, prePhase2StructuredSnapshot]) {
      const parsed = parseAndValidateReviewJson(serializeReviewToJson(rawSnapshot));
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;

      let blocks = parsed.snapshot.resultData!.mappedBlocks;
      expect(getActivePharmaExpansionForClass(blocks[1], cls.meshUi).terms).toEqual([]);

      // 1. Action "Tout sélectionner" (5 DCI FR + alias certolizumab)
      const allTerms = Array.from(
        new Set(cls.molecules.flatMap((mol) => expandMoleculeSearchTerms(mol)))
      );
      blocks = blocks.map((b, idx) =>
        idx === 1
          ? updateBlockPharmaExpansion(b, cls.meshUi, allTerms, {
              meshUi: cls.meshUi,
              scope: 'FR_BDPM',
              generatedAt: cls.generatedAt
            })
          : b
      );

      const afterSelectAll = getActivePharmaExpansionForClass(blocks[1], cls.meshUi);
      expect(afterSelectAll.terms).toEqual(
        expect.arrayContaining([
          'adalimumab',
          'certolizumab pegol',
          'certolizumab',
          'etanercept',
          'golimumab',
          'infliximab'
        ])
      );

      let built = buildQuerySyntax(blocks, { approach: 'pico', strategy: 'balanced', useTruncation: true });
      for (const expectedInn of [
        'adalimumab',
        'certolizumab pegol',
        'certolizumab',
        'etanercept',
        'golimumab',
        'infliximab'
      ]) {
        expect(built.pubmedQuery).toContain(`"${expectedInn}"[tiab]`);
        expect(built.embaseQuery).toContain(`'${expectedInn}':ti,ab,kw`);
        expect(built.cochraneQuery).toContain(`"${expectedInn}":ti,ab,kw`);
      }
      expect(built.pubmedQuery).not.toMatch(/(?:adalimum|certolizum|etanercept|golimum|infliximab)\w*\*/i);

      // 2. Action case individuelle : décocher "infliximab"
      const withoutInfliximab = afterSelectAll.terms.filter((term) => term !== 'infliximab');
      blocks = blocks.map((b, idx) =>
        idx === 1
          ? updateBlockPharmaExpansion(b, cls.meshUi, withoutInfliximab, {
              meshUi: cls.meshUi,
              scope: 'FR_BDPM',
              generatedAt: cls.generatedAt
            })
          : b
      );
      expect(getActivePharmaExpansionForClass(blocks[1], cls.meshUi).terms).not.toContain('infliximab');
      built = buildQuerySyntax(blocks, { approach: 'pico', strategy: 'balanced', useTruncation: true });
      expect(built.pubmedQuery).not.toContain('"infliximab"[tiab]');
      expect(built.pubmedQuery).toContain('"adalimumab"[tiab]');

      // 3. Action "+ Ajouter" (DCI hors France, ex. "afelimomab")
      const withCustom = [...getActivePharmaExpansionForClass(blocks[1], cls.meshUi).terms, 'afelimomab'];
      blocks = blocks.map((b, idx) =>
        idx === 1
          ? updateBlockPharmaExpansion(b, cls.meshUi, withCustom, {
              meshUi: cls.meshUi,
              scope: 'FR_BDPM',
              generatedAt: cls.generatedAt,
              customTerms: ['afelimomab']
            })
          : b
      );
      const afterCustom = getActivePharmaExpansionForClass(blocks[1], cls.meshUi);
      expect(afterCustom.customTerms).toEqual(['afelimomab']);
      expect(afterCustom.terms).toContain('afelimomab');
      built = buildQuerySyntax(blocks, { approach: 'pico', strategy: 'balanced', useTruncation: true });
      expect(built.pubmedQuery).toContain('"afelimomab"[tiab]');
      expect(built.embaseQuery).toContain("'afelimomab':ti,ab,kw");
      expect(built.cochraneQuery).toContain('"afelimomab":ti,ab,kw');

      // Vérifier la persistance complète après sauvegarde/rechargement JSON (comme "Mes revues")
      const savedAgain = parseAndValidateReviewJson(
        serializeReviewToJson({
          ...parsed.snapshot,
          resultData: {
            ...parsed.snapshot.resultData!,
            mappedBlocks: blocks,
            pubmedQuery: built.pubmedQuery,
            embaseQuery: built.embaseQuery,
            cochraneQuery: built.cochraneQuery
          }
        })
      );
      expect(savedAgain.ok).toBe(true);
      if (savedAgain.ok) {
        const reloadedBlock = savedAgain.snapshot.resultData!.mappedBlocks[1];
        const reloadedState = getActivePharmaExpansionForClass(reloadedBlock, cls.meshUi);
        expect(reloadedState.terms).toContain('adalimumab');
        expect(reloadedState.terms).toContain('certolizumab');
        expect(reloadedState.customTerms).toEqual(['afelimomab']);
      }

      // 4. Action "Tout décocher"
      blocks = blocks.map((b, idx) =>
        idx === 1 ? updateBlockPharmaExpansion(b, cls.meshUi, [], undefined) : b
      );
      expect(getActivePharmaExpansionForClass(blocks[1], cls.meshUi)).toEqual({
        terms: [],
        internationalTerms: [],
        customTerms: [],
        scope: 'FR_BDPM'
      });
      built = buildQuerySyntax(blocks, { approach: 'pico', strategy: 'balanced', useTruncation: true });
      expect(built.pubmedQuery).not.toContain('"adalimumab"[tiab]');
      expect(built.pubmedQuery).not.toContain('"afelimomab"[tiab]');
      expect(built.embaseQuery).not.toContain("'adalimumab':ti,ab,kw");
      expect(built.cochraneQuery).not.toContain('"adalimumab":ti,ab,kw');
    }
  });

  it('7. Dédoublonnage inter-groupes sur axe OR : expandedInnTerms ne ré-émet pas empagliflozin/dapagliflozin déjà couverts par des groupes drug_inn frères (PubMed, Embase, CENTRAL)', () => {
    const axis: StructuredAxis = {
      picoType: 'I',
      active: true,
      interGroupOperator: 'OR',
      groups: [
        {
          id: 'i-sglt2',
          labelFr: 'inhibiteurs SGLT2',
          conceptEn: 'SGLT2 inhibitors',
          kind: 'drug_class',
          meshDescriptors: ['Sodium-Glucose Transporter 2 Inhibitors'],
          scrTerms: [],
          freeTermsEn: ['sglt2 inhibitors'],
          expandedInnTerms: ['canagliflozin', 'dapagliflozin', 'empagliflozin'],
          innExpansionMeta: {
            meshUi: 'D000077203',
            scope: 'FR_BDPM',
            generatedAt: '2026-12-04T10:00:00Z'
          },
          resolutionState: 'mesh'
        },
        {
          id: 'i-empa',
          labelFr: 'empagliflozine',
          conceptEn: 'empagliflozin',
          kind: 'drug_inn',
          meshDescriptors: [],
          scrTerms: ['empagliflozin'],
          freeTermsEn: ['empagliflozin'],
          resolutionState: 'scr'
        },
        {
          id: 'i-dapa',
          labelFr: 'dapagliflozine',
          conceptEn: 'dapagliflozin',
          kind: 'drug_inn',
          meshDescriptors: [],
          scrTerms: ['dapagliflozin'],
          freeTermsEn: ['dapagliflozin'],
          resolutionState: 'scr'
        }
      ]
    };

    const metaMap = new Map([
      [
        'Sodium-Glucose Transporter 2 Inhibitors',
        {
          descriptor: 'Sodium-Glucose Transporter 2 Inhibitors',
          meshId: 'D000077203',
          treeNumbers: ['D27.505.519.389.865']
        }
      ]
    ]);

    const compiled = compileStructuredAxisRust(axis, {
      useTruncation: true,
      descriptorMetadata: metaMap
    });

    // canagliflozin (absent des groupes frères) est bien émis par le groupe drug_class
    expect(compiled.pubmedClause).toContain('"canagliflozin"[tiab]');
    expect(compiled.embaseClause).toContain("'canagliflozin':ti,ab,kw");
    expect(compiled.centralClause).toContain('"canagliflozin":ti,ab,kw');

    // Zéro doublon pour empagliflozin et dapagliflozin sur les 3 bases (1 seule occurrence chacun)
    expect(compiled.pubmedClause.match(/"empagliflozin"\[tiab\]/g) ?? []).toHaveLength(1);
    expect(compiled.pubmedClause.match(/"dapagliflozin"\[tiab\]/g) ?? []).toHaveLength(1);
    expect(compiled.embaseClause.match(/'empagliflozin':ti,ab,kw/g) ?? []).toHaveLength(1);
    expect(compiled.embaseClause.match(/'dapagliflozin':ti,ab,kw/g) ?? []).toHaveLength(1);
    expect(compiled.centralClause.match(/"empagliflozin":ti,ab,kw/g) ?? []).toHaveLength(1);
    expect(compiled.centralClause.match(/"dapagliflozin":ti,ab,kw/g) ?? []).toHaveLength(1);
  });

  it('8. Réconciliation post-patch IA (add_synonyms sur D000079424) : route les DCI/alias vers expandedInnTerms, coche la case et protège contre * et remove_synonyms', async () => {
    const tnfBlock: MappedBlock = {
      picoType: 'I',
      originalText: 'inhibiteurs anti-TNF',
      descriptor: 'Tumor Necrosis Factor Inhibitors',
      meshId: 'D000079424',
      descriptors: [
        {
          descriptor: 'Tumor Necrosis Factor Inhibitors',
          meshId: 'D000079424',
          treeNumbers: ['D27.505.954.158.757']
        }
      ],
      entryTerms: ['tnf inhibitors'],
      structuredAxis: {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-1',
            labelFr: 'inhibiteurs anti-TNF',
            conceptEn: 'TNF inhibitors',
            kind: 'drug_class',
            meshDescriptors: ['Tumor Necrosis Factor Inhibitors'],
            scrTerms: [],
            freeTermsEn: ['tnf inhibitors'],
            resolutionState: 'mesh'
          }
        ]
      }
    };

    // 1. Chemin synchrone via applyQueryPatchTransaction + pharmaClassesByGroupId
    const pharmaByGroupId = await resolvePharmaClassesByGroupIdFromBlocks([tnfBlock], 'pico');
    expect(pharmaByGroupId.get('i-1')?.meshUi).toBe('D000079424');

    const patchRes = applyQueryPatchTransaction(
      [tnfBlock.structuredAxis!],
      {
        rationaleFr: 'Ajouter les anti-TNF et un synonyme générique suite à l audit PRESS',
        operations: [
          {
            op: 'add_synonyms',
            groupId: 'i-1',
            freeTermsEn: ['adalimumab', 'certolizumab', 'tnf blockers']
          }
        ]
      },
      { pharmaClassesByGroupId: pharmaByGroupId }
    );

    expect(patchRes.appliedOps).toHaveLength(1);
    const patchedGroup = patchRes.nextAxes[0].groups[0];
    // "adalimumab" et l'alias "certolizumab" (-> "certolizumab pegol" + "certolizumab") sont routés vers expandedInnTerms
    expect(patchedGroup.expandedInnTerms).toEqual(
      expect.arrayContaining(['adalimumab', 'certolizumab pegol', 'certolizumab'])
    );
    expect(patchedGroup.innExpansionMeta?.meshUi).toBe('D000079424');
    // Ils sont retirés de freeTermsEn, seul le synonyme générique "tnf blockers" reste en texte libre
    expect(patchedGroup.freeTermsEn).toEqual(['tnf inhibitors', 'tnf blockers']);

    // Vérifier qu'une tentative ultérieure remove_synonyms sur adalimumab est bloquée
    const removalAttempt = applyQueryPatchTransaction(patchRes.nextAxes, {
      rationaleFr: 'Tentative de retrait d adalimumab',
      operations: [{ op: 'remove_synonyms', groupId: 'i-1', freeTermsEn: ['adalimumab'] }]
    });
    expect(removalAttempt.rejectedOps).toHaveLength(1);
    expect(removalAttempt.nextAxes[0].groups[0].expandedInnTerms).toContain('adalimumab');

    // 2. Chemin post-patch bloc (reconcileMappedBlocksWithPharmaIndex) si freeTermsEn contenait déjà une DCI
    const unReconciledBlock: MappedBlock = {
      ...tnfBlock,
      entryTerms: ['tnf inhibitors', 'etanercept', 'tnf blockers'],
      structuredAxis: {
        ...tnfBlock.structuredAxis!,
        groups: [
          {
            ...tnfBlock.structuredAxis!.groups[0],
            freeTermsEn: ['tnf inhibitors', 'etanercept', 'tnf blockers']
          }
        ]
      }
    };
    const [reconciledBlock] = await reconcileMappedBlocksWithPharmaIndex([unReconciledBlock], 'pico');
    const activeExpansion = getActivePharmaExpansionForClass(reconciledBlock, 'D000079424');
    expect(activeExpansion.terms).toContain('etanercept');
    expect(reconciledBlock.entryTerms).not.toContain('etanercept');
    expect(reconciledBlock.entryTerms).toContain('tnf blockers');

    const built = buildQuerySyntax([reconciledBlock], { strategy: 'balanced', useTruncation: true });
    expect(built.pubmedQuery).toContain('"etanercept"[tiab]');
    expect(built.pubmedQuery).not.toMatch(/etanercept\w*\*/i);
    expect(built.embaseQuery).toContain("'etanercept':ti,ab,kw");
    expect(built.cochraneQuery).toContain('"etanercept":ti,ab,kw');
  });

  it('9. Détection "Déjà dans l\'axe" (getSiblingCoveredInnTermsForClass) sur D000077203 (iSGLT2 + empagliflozin/dapagliflozin)', async () => {
    const sglt2 = await lookupPharmaClassByMeshId('D000077203');
    expect(sglt2).not.toBeNull();

    const orAxisBlock: MappedBlock = {
      picoType: 'I',
      originalText: 'inhibiteurs SGLT2, empagliflozine, dapagliflozine',
      descriptor: 'Sodium-Glucose Transporter 2 Inhibitors',
      meshId: 'D000077203',
      descriptors: [
        {
          descriptor: 'Sodium-Glucose Transporter 2 Inhibitors',
          meshId: 'D000077203',
          treeNumbers: ['D27.505.519.389.865']
        }
      ],
      entryTerms: ['sglt2 inhibitors', 'empagliflozin', 'dapagliflozin'],
      structuredAxis: {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-1',
            labelFr: 'inhibiteurs SGLT2',
            conceptEn: 'SGLT2 inhibitors',
            kind: 'drug_class',
            meshDescriptors: ['Sodium-Glucose Transporter 2 Inhibitors'],
            scrTerms: [],
            freeTermsEn: ['sglt2 inhibitors'],
            resolutionState: 'mesh'
          },
          {
            id: 'i-2',
            labelFr: 'empagliflozine',
            conceptEn: 'empagliflozin',
            kind: 'drug_inn',
            meshDescriptors: [],
            scrTerms: ['empagliflozin'],
            freeTermsEn: ['empagliflozin'],
            resolutionState: 'scr'
          },
          {
            id: 'i-3',
            labelFr: 'dapagliflozine',
            conceptEn: 'dapagliflozin',
            kind: 'drug_inn',
            meshDescriptors: [],
            scrTerms: ['dapagliflozin'],
            freeTermsEn: ['dapagliflozin'],
            resolutionState: 'scr'
          }
        ]
      }
    };

    const coveredOnOr = getSiblingCoveredInnTermsForClass(orAxisBlock, 'D000077203');
    expect(coveredOnOr.has('empagliflozin')).toBe(true);
    expect(coveredOnOr.has('dapagliflozin')).toBe(true);
    expect(coveredOnOr.has('canagliflozin')).toBe(false);

    // Sur un axe AND, aucune molécule d'un groupe frère n'est signalée comme déjà couverte dans la classe
    const andAxisBlock: MappedBlock = {
      ...orAxisBlock,
      structuredAxis: {
        ...orAxisBlock.structuredAxis!,
        interGroupOperator: 'AND'
      }
    };
    const coveredOnAnd = getSiblingCoveredInnTermsForClass(andAxisBlock, 'D000077203');
    expect(coveredOnAnd.size).toBe(0);
  });

  it('10. Cochrane CENTRAL mono-ligne (zéro \\n) et détection déterministe cochrane_multiline_warning', () => {
    const blocks: MappedBlock[] = [
      {
        picoType: 'P',
        originalText: 'fibrillation atriale',
        descriptor: 'Atrial Fibrillation',
        meshId: 'D001281',
        descriptors: [{ descriptor: 'Atrial Fibrillation', meshId: 'D001281' }],
        entryTerms: ['atrial fibrillation', 'nonvalvular atrial fibrillation']
      },
      {
        picoType: 'I',
        originalText: 'anticoagulants oraux directs',
        descriptor: 'direct oral anticoagulants',
        meshId: 'Concept-Libre',
        descriptors: [],
        entryTerms: ['direct oral anticoagulants', 'dabigatran', 'rivaroxaban', 'apixaban', 'edoxaban']
      },
      {
        picoType: 'C',
        originalText: 'antivitamines K',
        descriptor: 'vitamin k antagonists',
        meshId: 'Concept-Libre',
        descriptors: [],
        entryTerms: ['vitamin k antagonists', 'warfarin', 'acenocoumarol', 'phenprocoumon', 'fluindione']
      },
      {
        picoType: 'O',
        originalText: 'accident vasculaire cérébral ischémique',
        descriptor: 'Ischemic Stroke',
        meshId: 'D000083242',
        descriptors: [{ descriptor: 'Ischemic Stroke', meshId: 'D000083242' }],
        entryTerms: ['ischemic stroke', 'wake-up stroke']
      }
    ];

    const built = buildQuerySyntax(blocks, {
      approach: 'pico',
      strategy: 'balanced',
      useTruncation: true,
      filters: ['humans_cochrane']
    });

    // Cochrane CENTRAL doit être strictement mono-ligne (aucun \r ni \n)
    expect(built.cochraneQuery).not.toMatch(/[\r\n]/);
    expect(built.cochraneQuery).toContain(' AND ');
    expect(built.cochraneQuery).toContain('NOT ([mh "Animals"] NOT [mh "Humans"])');

    const auditClean = auditMultiBaseTranslationDeterministic({
      target: 'cochrane',
      query: built.cochraneQuery,
      hasHumansCochraneFilter: true
    });
    expect(auditClean.hasWarnings).toBe(false);
    expect(auditClean.checks.some((c) => c.code === 'cochrane_syntax_ok')).toBe(true);

    // Une requête Cochrane éditée avec des retours à la ligne déclenche cochrane_multiline_warning
    const multilineCochrane = built.cochraneQuery.replace(' AND ', '\nAND\n');
    const auditMultiline = auditMultiBaseTranslationDeterministic({
      target: 'cochrane',
      query: multilineCochrane,
      hasHumansCochraneFilter: true
    });
    expect(auditMultiline.hasWarnings).toBe(true);
    expect(auditMultiline.checks.some((c) => c.code === 'cochrane_multiline_warning')).toBe(true);
    expect(auditMultiline.checks.some((c) => c.code === 'cochrane_syntax_ok')).toBe(false);
  });

  it('11. Garde-fou morphologique WHO INN : zéro troncature * sur les DCI ajoutées en freeTermsEn (AOD/AVK), tout en préservant les troncatures cliniques', () => {
    const inns = [
      'dabigatran',
      'rivaroxaban',
      'apixaban',
      'edoxaban',
      'warfarin',
      'acenocoumarol',
      'phenprocoumon',
      'fluindione'
    ];
    for (const inn of inns) {
      expect(isWhoInnMorphologicalTerm(inn)).toBe(true);
    }

    const doacAxis: StructuredAxis = {
      picoType: 'I',
      active: true,
      interGroupOperator: 'OR',
      groups: [
        {
          id: 'i-1',
          labelFr: 'anticoagulants oraux directs',
          conceptEn: 'direct oral anticoagulants',
          kind: 'drug_class',
          meshDescriptors: [],
          scrTerms: [],
          freeTermsEn: ['direct oral anticoagulants', 'dabigatran', 'rivaroxaban', 'apixaban', 'edoxaban'],
          resolutionState: 'free_text'
        }
      ]
    };
    const vkaAxis: StructuredAxis = {
      picoType: 'C',
      active: true,
      interGroupOperator: 'OR',
      groups: [
        {
          id: 'c-1',
          labelFr: 'antivitamines K',
          conceptEn: 'vitamin k antagonists',
          kind: 'drug_class',
          meshDescriptors: [],
          scrTerms: [],
          freeTermsEn: ['vitamin k antagonists', 'warfarin', 'acenocoumarol', 'phenprocoumon', 'fluindione'],
          resolutionState: 'free_text'
        }
      ]
    };

    const compiledDoac = compileStructuredAxisRust(doacAxis, { useTruncation: true });
    const compiledVka = compileStructuredAxisRust(vkaAxis, { useTruncation: true });

    for (const inn of ['dabigatran', 'rivaroxaban', 'apixaban', 'edoxaban']) {
      expect(compiledDoac.pubmedClause).toContain(`"${inn}"[tiab]`);
      expect(compiledDoac.pubmedClause).not.toContain(`${inn}*`);
      expect(compiledDoac.centralClause).toContain(`"${inn}":ti,ab,kw`);
      expect(compiledDoac.centralClause).not.toContain(`${inn}*`);
      expect(compiledDoac.embaseClause).toContain(`'${inn}':ti,ab,kw`);
      expect(compiledDoac.embaseClause).not.toContain(`${inn}*`);
    }
    for (const inn of ['warfarin', 'acenocoumarol', 'phenprocoumon', 'fluindione']) {
      expect(compiledVka.pubmedClause).toContain(`"${inn}"[tiab]`);
      expect(compiledVka.pubmedClause).not.toContain(`${inn}*`);
      expect(compiledVka.centralClause).toContain(`"${inn}":ti,ab,kw`);
      expect(compiledVka.centralClause).not.toContain(`${inn}*`);
      expect(compiledVka.embaseClause).toContain(`'${inn}':ti,ab,kw`);
      expect(compiledVka.embaseClause).not.toContain(`${inn}*`);
    }

    // Les noms cliniques non-DCI conservent bien leur troncature normale (sans dégrader "diabetes" en "diabete*")
    const clinicalStems = computeDerivationalStemsRust([], ['fractures', 'parkinsonism', 'arthritis', 'diabetes']);
    expect(clinicalStems).toEqual(expect.arrayContaining(['fracture', 'parkinsonis', 'arthritis']));
    expect(clinicalStems).not.toContain('diabete');
  });
});
