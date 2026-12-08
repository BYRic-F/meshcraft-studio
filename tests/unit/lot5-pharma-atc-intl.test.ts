import { beforeEach, describe, expect, it } from 'vitest';
import {
  lookupExcludedSuperclassesForDescriptors,
  lookupPharmaClassByAtc4,
  lookupPharmaClassByMeshId,
  lookupPharmaClassesForBlock,
  resetPharmaIndexCacheForTests
} from '../../src/services/pharmaExpansionService';
import {
  buildQuerySyntax,
  deduplicateInterventionComparatorCollisions,
  getActivePharmaExpansionForClass,
  reconcileMappedBlocksWithPharmaIndex,
  resolvePharmaClassesByGroupIdFromBlocks,
  updateBlockPharmaExpansion,
  type MappedBlock
} from '../../src/services/multiAgentWorkflow';
import { applyQueryPatchTransaction } from '../../src/services/queryPatchEngine';
import { generatePrismaReportText } from '../../src/services/prismaReport';

describe('Lot 5 — Référentiel Pharma (ATC3 D005343, International OMS ATC, Super-classes & Résolution I ∩ C ATC4)', () => {
  beforeEach(() => {
    resetPharmaIndexCacheForTests();
  });

  // =========================================================================
  // 1. P1-Lot C.1 : Isolation ATC3/ATC4 de D005343 (Fibrinolytic Agents)
  // =========================================================================
  it('1. D005343 (Fibrinolytic Agents) exclut tous les anticoagulants/antiagrégants B01AA/AB/AC/AE/AF et ne retient que B01AD', async () => {
    const fibrino = await lookupPharmaClassByMeshId('D005343');
    expect(fibrino).not.toBeNull();
    expect(fibrino!.meshLabel).toBe('Fibrinolytic Agents');

    const frInns = fibrino!.molecules.map((m) => m.inn);
    expect(frInns).toContain('alteplase');
    expect(frInns).toContain('tenecteplase');

    const forbidden = [
      'warfarin',
      'acenocoumarol',
      'phenprocoumon',
      'fluindione',
      'enoxaparin',
      'clopidogrel',
      'dabigatran',
      'apixaban',
      'rivaroxaban',
      'edoxaban'
    ];
    for (const drug of forbidden) {
      expect(frInns).not.toContain(drug);
      expect(fibrino!.internationalInns).not.toContain(drug);
    }

    // Les fibrinolytiques hors marché FR (B01AD) restent disponibles dans internationalInns
    expect(fibrino!.internationalInns).toContain('streptokinase');
    expect(fibrino!.internationalInns).toContain('reteplase');

    // Non-pollution internationalInns : D000075242 (JAKi), D018942 (Macrolides), D000925 (Anticoagulants)
    const jaki = await lookupPharmaClassByMeshId('D000075242');
    expect(jaki!.internationalInns).toContain('peficitinib');
    expect(jaki!.internationalInns).toContain('pacritinib');
    expect(jaki!.internationalInns).not.toContain('alemtuzumab');
    expect(jaki!.internationalInns).not.toContain('pimecrolimus');

    const macrolides = await lookupPharmaClassByMeshId('D018942');
    expect(macrolides!.internationalInns).not.toContain('chloramphenicol');
    expect(macrolides!.internationalInns).not.toContain('kanamycin');

    const anticoag = await lookupPharmaClassByMeshId('D000925');
    expect(anticoag!.internationalInns).toContain('edoxaban');
    expect(anticoag!.internationalInns).toContain('phenprocoumon');
    expect(anticoag!.internationalInns).not.toContain('magnesium citrate');
  });

  // =========================================================================
  // 2. P0-8 + P1-Lot C.3 : Résolution séparée I (AOD) vs C (AVK) après collision D000925
  // =========================================================================
  it('2. Résout séparément les tiroirs DCI sur I (AOD -> B01AF/B01AE) et C (AVK -> B01AA) après collision I ∩ C sur D000925 et add_synonyms', async () => {
    const rawBlocks: MappedBlock[] = [
      {
        picoType: 'I',
        originalText: 'Anticoagulants oraux directs (AOD)',
        descriptor: 'Anticoagulants',
        meshId: 'D000925',
        descriptors: [
          {
            descriptor: 'Anticoagulants',
            meshId: 'D000925',
            treeNumbers: ['D27.505.954.502.119']
          }
        ],
        entryTerms: ['direct oral anticoagulants', 'doac', 'apixaban', 'rivaroxaban'],
        structuredAxis: {
          picoType: 'I',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            {
              id: 'i-aod',
              labelFr: 'Anticoagulants oraux directs (AOD)',
              conceptEn: 'direct oral anticoagulants',
              broaderMeshRoot: 'Anticoagulants',
              kind: 'drug_class',
              meshDescriptors: ['Anticoagulants'],
              scrTerms: [],
              freeTermsEn: ['direct oral anticoagulants', 'doac'],
              resolutionState: 'mesh'
            }
          ]
        }
      },
      {
        picoType: 'C',
        originalText: 'Antivitamines K (AVK)',
        descriptor: 'Anticoagulants',
        meshId: 'D000925',
        descriptors: [
          {
            descriptor: 'Anticoagulants',
            meshId: 'D000925',
            treeNumbers: ['D27.505.954.502.119']
          }
        ],
        entryTerms: ['vitamin k antagonists', 'vka', 'warfarin'],
        structuredAxis: {
          picoType: 'C',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            {
              id: 'c-avk',
              labelFr: 'Antivitamines K (AVK)',
              conceptEn: 'vitamin k antagonists',
              broaderMeshRoot: 'Anticoagulants',
              kind: 'drug_class',
              meshDescriptors: ['Anticoagulants'],
              scrTerms: [],
              freeTermsEn: ['vitamin k antagonists', 'vka'],
              resolutionState: 'mesh'
            }
          ]
        }
      }
    ];

    // Étape A : collision I ∩ C retire D000925 (Anticoagulants) des deux axes
    const deduped = deduplicateInterventionComparatorCollisions(rawBlocks);
    const iBlock = deduped.find((b) => b.picoType === 'I')!;
    const cBlock = deduped.find((b) => b.picoType === 'C')!;
    expect(iBlock.descriptors.some((d) => d.meshId === 'D000925')).toBe(false);
    expect(cBlock.descriptors.some((d) => d.meshId === 'D000925')).toBe(false);

    // Étape B : les tiroirs DCI résolvent néanmoins via clé secondaire ATC4 séparément sur I et C
    const iMatches = await lookupPharmaClassesForBlock(iBlock, { approach: 'pico' });
    const cMatches = await lookupPharmaClassesForBlock(cBlock, { approach: 'pico' });

    const iAtc4s = iMatches.map((m) => m.atc4Key);
    const cAtc4s = cMatches.map((m) => m.atc4Key);
    expect(iAtc4s).toContain('B01AF');
    expect(iAtc4s).toContain('B01AE');
    expect(iAtc4s).not.toContain('B01AA');

    expect(cAtc4s).toEqual(['B01AA']);
    expect(cMatches[0].molecules.map((m) => m.inn)).toEqual([
      'acenocoumarol',
      'fluindione',
      'warfarin'
    ]);
    expect(cMatches[0].internationalInns).toContain('phenprocoumon');

    // Étape C : un patch add_synonyms (ex. ajout acenocoumarol + phenprocoumon sur C, edoxaban sur I)
    // est reconnu par resolvePharmaClassesByGroupIdFromBlocks et réconcilié dans expandedInnTerms (sans troncature *)
    const pharmaMap = await resolvePharmaClassesByGroupIdFromBlocks(deduped, 'pico');
    expect(pharmaMap.get('c-avk')?.meshUi).toBe('ATC4:B01AA');
    expect(pharmaMap.has('i-aod')).toBe(true);

    const patchedAxes = applyQueryPatchTransaction(
      deduped.map((b) => b.structuredAxis!),
      {
        rationaleFr: 'Ajout de DCI AVK sur C',
        operations: [
          {
            op: 'add_synonyms',
            groupId: 'c-avk',
            freeTermsEn: ['acenocoumarol', 'phenprocoumon']
          }
        ]
      },
      { pharmaClassesByGroupId: pharmaMap }
    );

    const cGroupAfterPatch = patchedAxes.nextAxes
      .find((a) => a.picoType === 'C')!
      .groups.find((g) => g.id === 'c-avk')!;
    expect(cGroupAfterPatch.expandedInnTerms).toContain('acenocoumarol');
    expect(cGroupAfterPatch.expandedInnTerms).toContain('phenprocoumon');
    expect(cGroupAfterPatch.innExpansionMeta?.scope).toBe('INTL_ATC_MESH');
    expect(cGroupAfterPatch.innExpansionMeta?.internationalTerms).toContain('phenprocoumon');

    // Vérification via reconcileMappedBlocksWithPharmaIndex également
    const blocksWithFreeSyn: MappedBlock[] = deduped.map((b) =>
      b.picoType === 'C' && b.structuredAxis
        ? {
            ...b,
            structuredAxis: {
              ...b.structuredAxis,
              groups: b.structuredAxis.groups.map((g) =>
                g.id === 'c-avk'
                  ? { ...g, freeTermsEn: [...g.freeTermsEn, 'warfarin', 'phenprocoumon'] }
                  : g
              )
            }
          }
        : b
    );
    const reconciled = await reconcileMappedBlocksWithPharmaIndex(blocksWithFreeSyn, 'pico');
    const reconciledC = reconciled.find((b) => b.picoType === 'C')!;
    expect(reconciledC.expandedInnTerms).toContain('warfarin');
    expect(reconciledC.expandedInnTerms).toContain('phenprocoumon');
    expect(reconciledC.innExpansionMeta?.scope).toBe('INTL_ATC_MESH');
  });

  // =========================================================================
  // 3. P0-8 + P1-Lot C.2 + P2 : Mode optionnel International OMS ATC (`INTL_ATC_MESH`)
  // =========================================================================
  it('3. Expose internationalInns (edoxaban, phenprocoumon, linagliptin, ertugliflozin, macitentan) et persiste scope INTL_ATC_MESH dans équations & PRISMA-S', async () => {
    const fxa = await lookupPharmaClassByMeshId('D065427');
    const dpp4 = await lookupPharmaClassByMeshId('D054873');
    const sglt2 = await lookupPharmaClassByMeshId('D000077203');
    const era = await lookupPharmaClassByMeshId('D065128');
    const vka = await lookupPharmaClassByAtc4('B01AA');

    expect(fxa?.internationalInns).toContain('edoxaban');
    expect(dpp4?.internationalInns).toContain('linagliptin');
    expect(sglt2?.internationalInns).toContain('ertugliflozin');
    expect(era?.internationalInns).toContain('macitentan');
    expect(era?.internationalInns).not.toContain('riociguat');
    expect(vka?.internationalInns).toContain('phenprocoumon');

    // Sélection combinée FR + International OMS ATC -> scope passe à INTL_ATC_MESH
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
            id: 'i-fxa',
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

    const expanded = updateBlockPharmaExpansion(
      baseBlock,
      'D065427',
      ['apixaban', 'rivaroxaban', 'edoxaban'],
      {
        meshUi: 'D065427',
        scope: 'INTL_ATC_MESH',
        generatedAt: fxa!.generatedAt,
        internationalTerms: ['edoxaban']
      }
    );

    const activeState = getActivePharmaExpansionForClass(expanded, 'D065427');
    expect(activeState.scope).toBe('INTL_ATC_MESH');
    expect(activeState.internationalTerms).toEqual(['edoxaban']);
    expect(activeState.terms).toEqual(['apixaban', 'rivaroxaban', 'edoxaban']);

    const built = buildQuerySyntax([expanded], { strategy: 'balanced', useTruncation: true });
    expect(built.pubmedQuery).toContain('"apixaban"[tiab]');
    expect(built.pubmedQuery).toContain('"edoxaban"[tiab]');
    expect(built.pubmedQuery).not.toContain('edoxaban*');

    const prismaFr = generatePrismaReportText(
      built.pubmedQuery,
      {
        identifiedTotal: 100,
        pubmedCount: 100,
        embaseCount: 0,
        duplicatesRemoved: 0,
        screened: 100,
        excludedScreening: 80,
        fullTextAssessed: 20,
        excludedFullText: 10,
        includedFinal: 10
      },
      {
        pico: { p: 'Fibrillation atriale', i: 'inhibiteurs du facteur Xa', c: '', o: 'AVC' },
        embaseQuery: built.embaseQuery,
        cochraneQuery: built.cochraneQuery,
        locale: 'fr',
        mappedBlocks: [expanded]
      }
    );
    expect(prismaFr).toContain('OMS ATC');
    expect(prismaFr).toContain('edoxaban');
  });

  // =========================================================================
  // 4. P0-8 + P1-Lot C.3 : Détection des super-classes exclues (> 35 DCI)
  // =========================================================================
  it('4. Détecte les super-classes exclues (> 35 DCI) et retourne la métadonnée pédagogique', async () => {
    const antibacterials = await lookupPharmaClassByMeshId('D000900');
    expect(antibacterials).toBeNull();

    const excluded = await lookupExcludedSuperclassesForDescriptors([
      { meshId: 'D000900', descriptor: 'Anti-Bacterial Agents' },
      { meshId: 'D000970', descriptor: 'Antineoplastic Agents' },
      { meshId: 'D065427', descriptor: 'Factor Xa Inhibitors' }
    ]);

    expect(excluded.map((e) => e.meshUi)).toEqual(['D000900', 'D000970']);
    expect(excluded[0].meshLabel).toBe('Anti-Bacterial Agents');
    expect(excluded[0].count).toBeGreaterThan(35);
    expect(excluded[1].meshLabel).toBe('Antineoplastic Agents');
    expect(excluded[1].count).toBeGreaterThan(35);
  });

  // =========================================================================
  // 5. V2.1 : Super-classes curatées, alias USAN RxNorm & périmètre élagué
  // =========================================================================
  it('5. V2.1 — Expose reason curated_superclass (D000097902/D011480), injecte les alias USAN RxNorm (aspirin, acetaminophen, epinephrine, albuterol) et élague les classes non thérapeutiques', async () => {
    // 5a. Super-classes curatées : absentes de classes, présentes dans excludedSuperclasses avec reason='curated_superclass'
    expect(await lookupPharmaClassByMeshId('D000097902')).toBeNull();
    expect(await lookupPharmaClassByMeshId('D047090')).toBeNull();
    expect(await lookupPharmaClassByMeshId('D011480')).toBeNull();

    const curatedExcluded = await lookupExcludedSuperclassesForDescriptors([
      { meshId: 'D000097902', descriptor: 'beta Lactam Antibiotics' },
      { meshId: 'D047090', descriptor: 'beta-Lactams' },
      { meshId: 'D011480', descriptor: 'Protease Inhibitors' }
    ]);
    expect(curatedExcluded.map((e) => e.meshUi)).toEqual(['D000097902', 'D047090', 'D011480']);
    expect(curatedExcluded[0].reason).toBe('curated_superclass');
    expect(curatedExcluded[1].meshLabel).toBe('beta-Lactams');
    expect(curatedExcluded[1].reason).toBe('curated_superclass');
    expect(curatedExcluded[2].reason).toBe('curated_superclass');

    // 5b. Classes non thérapeutiques élaguées (CYP450, Contrast Media) mais antifongiques azolés D058888 préservés
    expect(await lookupPharmaClassByMeshId('D065607')).toBeNull();
    expect(await lookupPharmaClassByMeshId('D003287')).toBeNull();
    const azoles = await lookupPharmaClassByMeshId('D058888');
    expect(azoles).not.toBeNull();
    expect(azoles!.molecules.map((m) => m.inn)).toContain('fluconazole');

    // 5c. Curated overrides : IPP sans P-CAB, ICI sans abatacept/belatacept + L01FF, D017320 sans ensitrelvir
    const ppis = await lookupPharmaClassByMeshId('D054328');
    expect(ppis!.internationalInns).not.toContain('vonoprazan');
    expect(ppis!.internationalInns).not.toContain('tegoprazan');

    const icis = await lookupPharmaClassByMeshId('D000082082');
    const iciInns = icis!.molecules.map((m) => m.inn);
    expect(iciInns).toContain('nivolumab');
    expect(iciInns).toContain('durvalumab');
    expect(iciInns).not.toContain('abatacept');
    expect(iciInns).not.toContain('belatacept');

    // 5d. Alias USAN RxNorm (aspirin, acetaminophen, epinephrine, albuterol) dépliés dans les équations 3 bases
    const nsaids = await lookupPharmaClassByMeshId('D000894');
    const asa = nsaids!.molecules.find((m) => m.inn === 'acetylsalicylic acid');
    expect(asa?.aliases).toContain('aspirin');

    const antipyretics = await lookupPharmaClassByMeshId('D058633');
    const paracetamol = antipyretics!.molecules.find((m) => m.inn === 'paracetamol');
    expect(paracetamol?.aliases).toContain('acetaminophen');

    const broncho = await lookupPharmaClassByMeshId('D001993');
    const salbutamol = broncho!.molecules.find((m) => m.inn === 'salbutamol');
    const adrenaline = broncho!.molecules.find((m) => m.inn === 'adrenaline');
    expect(salbutamol?.aliases).toContain('albuterol');
    expect(adrenaline?.aliases).toContain('epinephrine');
    expect(broncho!.internationalInns).not.toContain('epinephrine');

    const bronchoBlock: MappedBlock = {
      picoType: 'I',
      originalText: 'bronchodilatateurs',
      descriptor: 'Bronchodilator Agents',
      meshId: 'D001993',
      descriptors: [{ descriptor: 'Bronchodilator Agents', meshId: 'D001993' }],
      entryTerms: ['bronchodilator agents'],
      structuredAxis: {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-broncho',
            labelFr: 'bronchodilatateurs',
            conceptEn: 'bronchodilator agents',
            kind: 'drug_class',
            meshDescriptors: ['Bronchodilator Agents'],
            scrTerms: [],
            freeTermsEn: ['bronchodilator agents'],
            resolutionState: 'mesh'
          }
        ]
      }
    };
    const expandedBroncho = updateBlockPharmaExpansion(
      bronchoBlock,
      'D001993',
      ['salbutamol', 'albuterol', 'adrenaline', 'epinephrine'],
      { meshUi: 'D001993', scope: 'FR_BDPM', generatedAt: broncho!.generatedAt }
    );
    const built = buildQuerySyntax([expandedBroncho], { strategy: 'balanced', useTruncation: true });
    expect(built.pubmedQuery).toContain('"salbutamol"[tiab]');
    expect(built.pubmedQuery).toContain('"albuterol"[tiab]');
    expect(built.pubmedQuery).toContain('"adrenaline"[tiab]');
    expect(built.pubmedQuery).toContain('"epinephrine"[tiab]');
    expect(built.embaseQuery).toContain("'albuterol':ti,ab,kw");
    expect(built.cochraneQuery).toContain('"epinephrine":ti,ab,kw');
  });

  // =========================================================================
  // 6. Bug 2 (P1) : Repli atc4Classes sur libellé mono-mot unique (sulfonylurées -> A10BB)
  // =========================================================================
  it('6. Résout ATC4:A10BB sur le libellé/synonymes sulfonylurées (D013453) sans DCI manuelle, tout en bloquant antibiotiques -> J04AB et les négations', async () => {
    // 6a. Bloc C = "sulfonylurées" avec D013453 (absent de artifact.classes) et sans aucune DCI dans les synonymes
    const sulfonylureaBlock: MappedBlock = {
      picoType: 'C',
      originalText: 'sulfonylurées',
      descriptor: 'Sulfonylurea Compounds',
      meshId: 'D013453',
      descriptors: [
        {
          descriptor: 'Sulfonylurea Compounds',
          meshId: 'D013453'
        }
      ],
      entryTerms: [
        'sulfonylurea compounds',
        'sulfonylurea',
        'sulfonylureas',
        'sulphonylurea',
        'sulphonylureas'
      ],
      structuredAxis: {
        picoType: 'C',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'c-sulfonylureas',
            labelFr: 'sulfonylurées',
            conceptEn: 'sulfonylurea compounds',
            kind: 'drug_class',
            meshDescriptors: ['Sulfonylurea Compounds'],
            scrTerms: [],
            freeTermsEn: [
              'sulfonylurea compounds',
              'sulfonylurea',
              'sulfonylureas',
              'sulphonylurea',
              'sulphonylureas'
            ],
            resolutionState: 'mesh'
          }
        ]
      }
    };

    const matches = await lookupPharmaClassesForBlock(sulfonylureaBlock, { approach: 'pico' });
    expect(matches.map((m) => m.meshUi)).toContain('ATC4:A10BB');
    const a10bb = matches.find((m) => m.atc4Key === 'A10BB');
    expect(a10bb?.molecules.map((m) => m.inn)).toEqual(
      expect.arrayContaining(['glibenclamide', 'gliclazide', 'glimepiride'])
    );

    // 6b. Contre-test : terme générique "antibiotiques" / "antibiotics" ne doit JAMAIS ouvrir J04AB (antituberculeux)
    const genericAntibioticsBlock: MappedBlock = {
      picoType: 'I',
      originalText: 'antibiotiques',
      descriptor: 'Antibiotics',
      meshId: 'Concept-Libre',
      descriptors: [],
      entryTerms: ['antibiotics', 'antibiotiques'],
      structuredAxis: {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-abx',
            labelFr: 'antibiotiques',
            conceptEn: 'antibiotics',
            kind: 'drug_class',
            meshDescriptors: [],
            scrTerms: [],
            freeTermsEn: ['antibiotics'],
            resolutionState: 'free_text'
          }
        ]
      }
    };
    const abxMatches = await lookupPharmaClassesForBlock(genericAntibioticsBlock, { approach: 'pico' });
    expect(abxMatches.map((m) => m.atc4Key)).not.toContain('J04AB');

    // 6c. Contre-test anti-négation : "non-sulfonylureas" / "sans sulfonylurées" ne doit JAMAIS ouvrir A10BB
    const negatedSulfonylureaBlock: MappedBlock = {
      picoType: 'I',
      originalText: 'antidiabétiques sans sulfonylurées',
      descriptor: 'Non-sulfonylureas',
      meshId: 'Concept-Libre',
      descriptors: [],
      entryTerms: ['non-sulfonylureas', 'without sulfonylureas'],
      structuredAxis: {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-non-su',
            labelFr: 'antidiabétiques sans sulfonylurées',
            conceptEn: 'non-sulfonylureas',
            kind: 'drug_class',
            meshDescriptors: [],
            scrTerms: [],
            freeTermsEn: ['non-sulfonylureas', 'without sulfonylureas'],
            resolutionState: 'free_text'
          }
        ]
      }
    };
    const negatedMatches = await lookupPharmaClassesForBlock(negatedSulfonylureaBlock, {
      approach: 'pico'
    });
    expect(negatedMatches.map((m) => m.atc4Key)).not.toContain('A10BB');
  });
});
