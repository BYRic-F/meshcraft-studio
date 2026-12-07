import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { MappedBlock, PipelineSettings } from '../../src/services/multiAgentWorkflow';
import {
  canAccessWizardStep,
  deduplicateInterventionComparatorCollisions,
  getActivePharmaExpansionForClass,
  reconcileMappedBlocksWithPharmaIndex,
  resolveAllPharmaClassesByGroupIdFromBlocks,
  updateBlockPharmaExpansion
} from '../../src/services/multiAgentWorkflow';
import {
  lookupPharmaClassesForBlockSync,
  type PharmaIndexArtifact
} from '../../src/services/pharmaExpansionService';
import {
  applyQueryPatchTransaction,
  buildAxisPatchDiffPreview
} from '../../src/services/queryPatchEngine';
import { generatePrismaReportText } from '../../src/services/prismaReport';
import {
  buildDeterministicNonRob2Evaluation,
  computeCochraneOverallRating,
  selectUnassessedRobBatch,
  type Rob2ArticleEvaluation
} from '../../src/services/localAiService';
import {
  buildReadingMatrixRows,
  exportReadingMatrixCsv,
  exportReadingMatrixMarkdown
} from '../../src/services/rayyanAndMatrixService';
import type { ScreenedArticle } from '../../src/services/agentScreener';
import type { StructuredAxis } from '../../src/types/structuredQuery';

const REAL_PHARMA_ARTIFACT = JSON.parse(
  readFileSync(resolve(process.cwd(), 'src/data/bdpm-mesh-inn-index.json'), 'utf-8')
) as PharmaIndexArtifact;

function makeDoacBlock(): MappedBlock {
  const axis: StructuredAxis = {
    picoType: 'I',
    active: true,
    interGroupOperator: 'OR',
    groups: [
      {
        id: 'i-aod',
        labelFr: 'Anticoagulants oraux directs',
        conceptEn: 'Direct oral anticoagulants',
        kind: 'drug_class',
        meshDescriptors: [],
        scrTerms: [],
        freeTermsEn: ['direct oral anticoagulants', 'DOACs'],
        resolutionState: 'free_text'
      }
    ]
  };
  return {
    picoType: 'I',
    originalText: 'Anticoagulants oraux directs (AOD)',
    descriptor: 'Direct oral anticoagulants',
    meshId: 'Concept-Libre',
    descriptors: [],
    entryTerms: ['direct oral anticoagulants', 'DOACs'],
    structuredAxis: axis
  };
}

describe('Lot 6 — Correctifs stress tests (BUG-1 à BUG-6 & UX-1/UX-2)', () => {
  describe('1. BUG-1 — Multi-tiroirs DCI sur un même groupe, affinage IA, PRISMA-S et rétrocompatibilité', () => {
    it('préserve simultanément dabigatran (ATC4:B01AE) et apixaban/rivaroxaban/edoxaban (ATC4:B01AF) sur le même bloc I sans écrasement', () => {
      const initial = makeDoacBlock();

      // 1) Cocher dabigatran dans le tiroir B01AE
      const afterB01AE = updateBlockPharmaExpansion(initial, 'ATC4:B01AE', ['dabigatran'], {
        meshUi: 'ATC4:B01AE',
        scope: 'FR_BDPM',
        generatedAt: '2026-12-01T00:00:00Z'
      });

      // 2) Cocher apixaban, rivaroxaban et edoxaban (internationale) dans le 2e tiroir B01AF
      const afterBoth = updateBlockPharmaExpansion(
        afterB01AE,
        'ATC4:B01AF',
        ['apixaban', 'rivaroxaban', 'edoxaban'],
        {
          meshUi: 'ATC4:B01AF',
          scope: 'INTL_ATC_MESH',
          generatedAt: '2026-12-01T00:00:00Z',
          internationalTerms: ['edoxaban']
        }
      );

      // Les 2 tiroirs conservent chacun leur propre sélection
      const b01aeState = getActivePharmaExpansionForClass(afterBoth, 'ATC4:B01AE');
      const b01afState = getActivePharmaExpansionForClass(afterBoth, 'ATC4:B01AF');

      expect(b01aeState.terms).toEqual(['dabigatran']);
      expect(b01aeState.scope).toBe('FR_BDPM');
      expect(b01afState.terms).toEqual(['apixaban', 'rivaroxaban', 'edoxaban']);
      expect(b01afState.internationalTerms).toEqual(['edoxaban']);
      expect(b01afState.scope).toBe('INTL_ATC_MESH');

      // Le tableau plat expandedInnTerms expose l'union complète pour la compilation
      expect(afterBoth.expandedInnTerms).toEqual(
        expect.arrayContaining(['dabigatran', 'apixaban', 'rivaroxaban', 'edoxaban'])
      );
      expect(afterBoth.structuredAxis?.groups[0].expandedInnTerms).toEqual(
        expect.arrayContaining(['dabigatran', 'apixaban', 'rivaroxaban', 'edoxaban'])
      );

      // Traçabilité PRISMA-S Section C (FR et EN) : edoxaban et les 2 codes ATC4 sont bien tracés
      const prismaStats = {
        identifiedTotal: 100,
        pubmedCount: 100,
        embaseCount: 0,
        cochraneCount: 0,
        duplicatesRemoved: 0,
        screened: 10,
        excludedScreening: 5,
        fullTextAssessed: 5,
        excludedFullText: 0,
        includedFinal: 5
      };
      const reportFr = generatePrismaReportText('"Atrial Fibrillation"[Mesh]', prismaStats, {
        locale: 'fr',
        mappedBlocks: [afterBoth]
      });
      expect(reportFr).toContain('ATC4:B01AE');
      expect(reportFr).toContain('ATC4:B01AF');
      expect(reportFr).toContain('dabigatran');
      expect(reportFr).toContain('apixaban');
      expect(reportFr).toContain('edoxaban');

      const reportEn = generatePrismaReportText('"Atrial Fibrillation"[Mesh]', prismaStats, {
        locale: 'en',
        mappedBlocks: [afterBoth]
      });
      expect(reportEn).toContain('ATC4:B01AE');
      expect(reportEn).toContain('ATC4:B01AF');
      expect(reportEn).toContain('edoxaban');

      // Décocher le 1er tiroir ne supprime pas le 2e
      const afterClearingB01AE = updateBlockPharmaExpansion(afterBoth, 'ATC4:B01AE', [], undefined);
      expect(getActivePharmaExpansionForClass(afterClearingB01AE, 'ATC4:B01AE').terms).toEqual([]);
      expect(getActivePharmaExpansionForClass(afterClearingB01AE, 'ATC4:B01AF').terms).toEqual([
        'apixaban',
        'rivaroxaban',
        'edoxaban'
      ]);
    });

    it('réconcilie les 4 DCI (dabigatran + apixaban/rivaroxaban/edoxaban) dans les 2 tiroirs après un patch add_synonyms', async () => {
      const doacBlock = makeDoacBlock();
      const allPharmaByGroup = await resolveAllPharmaClassesByGroupIdFromBlocks([doacBlock], 'pico');
      const groupClasses = allPharmaByGroup.get('i-aod') ?? [];

      expect(groupClasses.map((c) => c.meshUi)).toEqual(
        expect.arrayContaining(['ATC4:B01AE', 'ATC4:B01AF'])
      );

      // 1) Chemin applyQueryPatchTransaction
      const patchResult = applyQueryPatchTransaction(
        [doacBlock.structuredAxis!],
        {
          rationaleFr: 'Ajouter les 4 DCI AOD majeures',
          operations: [
            {
              op: 'add_synonyms',
              groupId: 'i-aod',
              freeTermsEn: ['dabigatran', 'apixaban', 'rivaroxaban', 'edoxaban']
            }
          ]
        },
        { pharmaClassesByGroupId: allPharmaByGroup }
      );

      const patchedBlock: MappedBlock = {
        ...doacBlock,
        structuredAxis: patchResult.nextAxes[0]
      };
      expect(getActivePharmaExpansionForClass(patchedBlock, 'ATC4:B01AE').terms).toContain('dabigatran');
      expect(getActivePharmaExpansionForClass(patchedBlock, 'ATC4:B01AF').terms).toEqual(
        expect.arrayContaining(['apixaban', 'rivaroxaban', 'edoxaban'])
      );
      expect(patchResult.nextAxes[0].groups[0].freeTermsEn).toEqual([
        'direct oral anticoagulants',
        'DOACs'
      ]);

      // 2) Chemin reconcileMappedBlocksWithPharmaIndex
      const blockWithFreeInns: MappedBlock = {
        ...doacBlock,
        entryTerms: ['direct oral anticoagulants', 'dabigatran', 'apixaban', 'rivaroxaban', 'edoxaban'],
        structuredAxis: {
          ...doacBlock.structuredAxis!,
          groups: [
            {
              ...doacBlock.structuredAxis!.groups[0],
              freeTermsEn: ['direct oral anticoagulants', 'dabigatran', 'apixaban', 'rivaroxaban', 'edoxaban']
            }
          ]
        }
      };
      const [reconciled] = await reconcileMappedBlocksWithPharmaIndex([blockWithFreeInns], 'pico');
      expect(getActivePharmaExpansionForClass(reconciled, 'ATC4:B01AE').terms).toContain('dabigatran');
      expect(getActivePharmaExpansionForClass(reconciled, 'ATC4:B01AF').terms).toEqual(
        expect.arrayContaining(['apixaban', 'rivaroxaban', 'edoxaban'])
      );
    });

    it('reste rétrocompatible avec un snapshot legacy pré-Lot 6 sans innExpansionsByClass', () => {
      const legacyBlock: MappedBlock = {
        ...makeDoacBlock(),
        expandedInnTerms: ['dabigatran'],
        innExpansionMeta: {
          meshUi: 'ATC4:B01AE',
          scope: 'FR_BDPM',
          generatedAt: '2026-11-01T00:00:00Z'
        },
        structuredAxis: {
          picoType: 'I',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            {
              ...makeDoacBlock().structuredAxis!.groups[0],
              expandedInnTerms: ['dabigatran'],
              innExpansionMeta: {
                meshUi: 'ATC4:B01AE',
                scope: 'FR_BDPM',
                generatedAt: '2026-11-01T00:00:00Z'
              }
            }
          ]
        }
      };

      expect(getActivePharmaExpansionForClass(legacyBlock, 'ATC4:B01AE').terms).toEqual(['dabigatran']);
      expect(getActivePharmaExpansionForClass(legacyBlock, 'ATC4:B01AF').terms).toEqual([]);

      // L'ajout du 2e tiroir migre le 1er sans le perdre
      const upgraded = updateBlockPharmaExpansion(legacyBlock, 'ATC4:B01AF', ['apixaban'], {
        meshUi: 'ATC4:B01AF',
        scope: 'FR_BDPM',
        generatedAt: '2026-12-01T00:00:00Z'
      });
      expect(getActivePharmaExpansionForClass(upgraded, 'ATC4:B01AE').terms).toEqual(['dabigatran']);
      expect(getActivePharmaExpansionForClass(upgraded, 'ATC4:B01AF').terms).toEqual(['apixaban']);
    });
  });

  describe('2. BUG-3 — Super-classes exclues (D000900) et garde-fous anti-homonymes / topiques ATC4', () => {
    it('renvoie [] pour la super-classe exclue D000900 (Antibiotiques) et ne déclenche jamais A07AA/G01AA/S01AA', () => {
      const antibioticsBlock: MappedBlock = {
        picoType: 'I',
        originalText: 'Antibiotiques',
        descriptor: 'Anti-Bacterial Agents',
        meshId: 'D000900',
        descriptors: [
          {
            descriptor: 'Anti-Bacterial Agents',
            meshId: 'D000900',
            noExp: false,
            isMajor: false
          }
        ],
        entryTerms: ['antibiotics', 'antibiotiques'],
        structuredAxis: {
          picoType: 'I',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            {
              id: 'i-abx',
              labelFr: 'Antibiotiques',
              conceptEn: 'Anti-Bacterial Agents',
              kind: 'drug_class',
              meshDescriptors: ['Anti-Bacterial Agents'],
              scrTerms: [],
              freeTermsEn: ['antibiotics'],
              resolutionState: 'mesh'
            }
          ]
        }
      };

      const matches = lookupPharmaClassesForBlockSync(REAL_PHARMA_ARTIFACT, antibioticsBlock, {
        approach: 'pico',
        axisText: 'Antibiotiques'
      });
      expect(matches).toEqual([]);
    });

    it('bloque les libellés homonymes et les chapitres topiques/locaux (antibiotiques, corticoïdes, antiviraux, enzymes, S01ED, C05AE, A07AA)', () => {
      const traps: ReadonlyArray<{ readonly label: string; readonly en: string }> = [
        { label: 'Antibiotiques', en: 'Antibiotics' },
        { label: 'Corticoïdes', en: 'Corticosteroids' },
        { label: 'Antiviraux', en: 'Antivirals' },
        { label: 'Enzymes', en: 'Enzymes' },
        { label: 'Bêtabloquants', en: 'Beta blocking agents' },
        { label: 'Myorelaxants', en: 'Muscle relaxants' }
      ];

      for (const trap of traps) {
        const matches = lookupPharmaClassesForBlockSync(REAL_PHARMA_ARTIFACT, {
          picoType: 'I',
          originalText: trap.label,
          descriptor: trap.en,
          descriptors: [],
          entryTerms: [trap.en.toLowerCase(), trap.label.toLowerCase()]
        });
        const atc4Keys = matches.map((m) => m.atc4Key).filter(Boolean);
        expect(atc4Keys).not.toContain('A07AA');
        expect(atc4Keys).not.toContain('G01AA');
        expect(atc4Keys).not.toContain('R02AB');
        expect(atc4Keys).not.toContain('S01AA');
        expect(atc4Keys).not.toContain('S01ED');
        expect(atc4Keys).not.toContain('C05AE');
        expect(atc4Keys).not.toContain('C05AA');
        expect(atc4Keys).not.toContain('D06BB');
        expect(atc4Keys).not.toContain('A16AB');
      }
    });

    it('continue de résoudre correctement les classes systémiques légitimes B01AE, B01AF, B01AA et A10BK', () => {
      const doacMatches = lookupPharmaClassesForBlockSync(REAL_PHARMA_ARTIFACT, makeDoacBlock());
      expect(doacMatches.map((m) => m.atc4Key)).toEqual(expect.arrayContaining(['B01AE', 'B01AF']));

      const vkaMatches = lookupPharmaClassesForBlockSync(REAL_PHARMA_ARTIFACT, {
        picoType: 'C',
        originalText: 'Antivitamines K (AVK)',
        descriptor: 'Vitamin K antagonists',
        descriptors: [],
        entryTerms: ['vitamin k antagonists']
      });
      expect(vkaMatches.map((m) => m.atc4Key)).toContain('B01AA');

      const sglt2Matches = lookupPharmaClassesForBlockSync(REAL_PHARMA_ARTIFACT, {
        picoType: 'I',
        originalText: 'Inhibiteurs du co-transporteur de sodium-glucose de type 2 (SGLT2)',
        descriptor: 'Sodium-glucose co-transporter 2 (SGLT2) inhibitors',
        descriptors: [],
        entryTerms: ['sodium-glucose co-transporter 2 (sglt2) inhibitors']
      });
      expect(sglt2Matches.map((m) => m.atc4Key)).toContain('A10BK');
    });
  });

  describe('3. BUG-2 — Verrouillage Étapes 3 et 4 sur volume périmé / recomptage en cours (zéro recomptage silencieux)', () => {
    it('bloque les Étapes 3 et 4 quand isPubMedCountStale ou isUpdatingQuery est actif tout en laissant Étape 1 et Étape 2 accessibles', () => {
      const staleState = {
        hasResults: true,
        isGenerating: false,
        isPicoStale: false,
        isPubMedCountStale: true,
        isUpdatingQuery: false,
        currentStep: 2 as const
      };
      expect(canAccessWizardStep(1, staleState)).toBe(true);
      expect(canAccessWizardStep(2, staleState)).toBe(true);
      expect(canAccessWizardStep(3, staleState)).toBe(false);
      expect(canAccessWizardStep(4, staleState)).toBe(false);

      const updatingState = {
        ...staleState,
        isPubMedCountStale: false,
        isUpdatingQuery: true
      };
      expect(canAccessWizardStep(1, updatingState)).toBe(true);
      expect(canAccessWizardStep(2, updatingState)).toBe(true);
      expect(canAccessWizardStep(3, updatingState)).toBe(false);
      expect(canAccessWizardStep(4, updatingState)).toBe(false);

      const freshState = {
        ...staleState,
        isPubMedCountStale: false,
        isUpdatingQuery: false
      };
      expect(canAccessWizardStep(3, freshState)).toBe(true);
      expect(canAccessWizardStep(4, freshState)).toBe(true);
    });

    it('garantit dans App.tsx que handleSelectWizardStep ne déclenche aucun recomptage silencieux via handleUpdatePubMedQuery', () => {
      const appSource = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
      const match = /const handleSelectWizardStep[\s\S]*?setWizardStep\(targetStep\);\s*\};/.exec(
        appSource
      );
      expect(match).not.toBeNull();
      expect(match?.[0]).not.toContain('handleUpdatePubMedQuery');
      expect(match?.[0]).toContain('canAccessWizardStep');
    });
  });

  describe('4. BUG-4 — Suppression du [MeSH: Anticoagulants] fantôme après déduplication I ∩ C', () => {
    it('nettoie broaderMeshRoot en collision I ∩ C et n affiche plus [MeSH: Anticoagulants] sur un groupe en texte libre', () => {
      const blockI: MappedBlock = {
        picoType: 'I',
        originalText: 'Anticoagulants oraux directs',
        descriptor: 'Anticoagulants',
        meshId: 'D000925',
        descriptors: [
          { descriptor: 'Anticoagulants', meshId: 'D000925', noExp: false, isMajor: false }
        ],
        entryTerms: ['direct oral anticoagulants', 'anticoagulants'],
        structuredAxis: {
          picoType: 'I',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            {
              id: 'i-aod',
              labelFr: 'Anticoagulants oraux directs',
              conceptEn: 'Direct oral anticoagulants',
              broaderMeshRoot: 'Anticoagulants',
              kind: 'drug_class',
              meshDescriptors: ['Anticoagulants'],
              scrTerms: [],
              freeTermsEn: ['direct oral anticoagulants'],
              resolutionState: 'mesh'
            }
          ]
        }
      };

      const blockC: MappedBlock = {
        picoType: 'C',
        originalText: 'Antivitamines K',
        descriptor: 'Anticoagulants',
        meshId: 'D000925',
        descriptors: [
          { descriptor: 'Anticoagulants', meshId: 'D000925', noExp: false, isMajor: false }
        ],
        entryTerms: ['vitamin k antagonists', 'anticoagulants'],
        structuredAxis: {
          picoType: 'C',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            {
              id: 'c-avk',
              labelFr: 'Antivitamines K',
              conceptEn: 'Vitamin K antagonists',
              broaderMeshRoot: 'Anticoagulants',
              kind: 'drug_class',
              meshDescriptors: ['Anticoagulants'],
              scrTerms: [],
              freeTermsEn: ['vitamin k antagonists'],
              resolutionState: 'mesh'
            }
          ]
        }
      };

      const deduped = deduplicateInterventionComparatorCollisions([blockI, blockC]);
      const dedupedI = deduped.find((b) => b.picoType === 'I')!;
      const dedupedC = deduped.find((b) => b.picoType === 'C')!;

      expect(dedupedI.structuredAxis?.groups[0].meshDescriptors).toEqual([]);
      expect(dedupedI.structuredAxis?.groups[0].broaderMeshRoot).toBeUndefined();
      expect(dedupedC.structuredAxis?.groups[0].broaderMeshRoot).toBeUndefined();

      // Même si un snapshot ancien conservait broaderMeshRoot='Anticoagulants' avec meshDescriptors=[],
      // l'aperçu Avant/Après d'un patch add_synonyms ne doit jamais afficher [MeSH: Anticoagulants].
      const legacyFreeTextAxis: StructuredAxis = {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-aod',
            labelFr: 'Anticoagulants oraux directs',
            conceptEn: 'Direct oral anticoagulants',
            broaderMeshRoot: 'Anticoagulants',
            kind: 'drug_class',
            meshDescriptors: [],
            scrTerms: [],
            freeTermsEn: ['direct oral anticoagulants'],
            resolutionState: 'free_text'
          }
        ]
      };

      const patchPreview = applyQueryPatchTransaction([legacyFreeTextAxis], {
        rationaleFr: 'Ajouter les DCI AOD',
        operations: [
          {
            op: 'add_synonyms',
            groupId: 'i-aod',
            freeTermsEn: ['apixaban', 'rivaroxaban']
          }
        ]
      });
      const diffs = buildAxisPatchDiffPreview([legacyFreeTextAxis], patchPreview);
      expect(diffs).toHaveLength(1);
      expect(diffs[0].beforeSummary).not.toContain('[MeSH: Anticoagulants]');
      expect(diffs[0].afterSummary).not.toContain('[MeSH: Anticoagulants]');
      expect(diffs[0].afterSummary).toContain('apixaban');
    });
  });

  describe('5. BUG-6 — Jugement N/A déterministe pour review / other / trial_registry et rétrocompatibilité Matrice', () => {
    it('renvoie na sur d1..d5 et overall pour review, other et trial_registry et exclut review de selectUnassessedRobBatch', () => {
      const reviewArt = {
        id: 'pmid:31527894',
        pmid: '31527894',
        title: 'Direct oral anticoagulants vs warfarin in atrial fibrillation: systematic review and meta-analysis',
        abstract: 'A systematic review and meta-analysis of phase 3 trials.',
        publicationTypes: ['Systematic Review', 'Meta-Analysis']
      };
      const otherArt = {
        id: 'pmid:99001',
        pmid: '99001',
        title: 'Editorial on DOAC prescribing',
        abstract: 'Short commentary on anticoagulant choice.',
        publicationTypes: ['Editorial']
      };
      const registryArt = {
        id: 'nct:NCT01234567',
        pmid: '',
        title: 'NCT01234567 Protocol for DOAC trial',
        abstract: 'Registered study protocol without results.',
        recordKind: 'trial_registry' as const
      };
      const rctArt = {
        id: 'pmid:88001',
        pmid: '88001',
        title: 'Apixaban versus Warfarin in Patients with Atrial Fibrillation: a randomized controlled trial',
        abstract: 'In this randomized, double-blind trial, 18,201 patients were randomly assigned to apixaban or warfarin.',
        publicationTypes: ['Randomized Controlled Trial']
      };

      for (const nonRob of [reviewArt, otherArt, registryArt]) {
        const res = buildDeterministicNonRob2Evaluation(nonRob);
        expect(res).not.toBeNull();
        expect(res?.d1).toBe('na');
        expect(res?.d2).toBe('na');
        expect(res?.d3).toBe('na');
        expect(res?.d4).toBe('na');
        expect(res?.d5).toBe('na');
        expect(res?.overall).toBe('na');
      }

      expect(computeCochraneOverallRating('na', 'na', 'na', 'na', 'na')).toBe('na');
      expect(computeCochraneOverallRating('low', 'na', 'low', 'low', 'low')).toBe('low');
      expect(computeCochraneOverallRating('low', 'moderate', 'na', 'low', 'low')).toBe('moderate');
      expect(computeCochraneOverallRating('low', 'high', 'na', 'low', 'low')).toBe('high');

      // selectUnassessedRobBatch exclut review, other et trial_registry mais garde rct
      const unassessed = selectUnassessedRobBatch([reviewArt, otherArt, registryArt, rctArt], {});
      expect(unassessed.map((a) => a.id)).toEqual(['pmid:88001']);
    });

    it('force riskOfBiasOverall=na dans buildReadingMatrixRows pour une revue systématique même avec un ancien snapshot en moderate', () => {
      const reviewArticle: ScreenedArticle = {
        id: 'pmid:31527894',
        pmid: '31527894',
        title: 'DOACs vs VKAs: systematic review and meta-analysis',
        authors: 'Dupont J, Martin A',
        source: 'BMJ',
        pubDate: '2024',
        abstract: 'We performed a systematic review and meta-analysis of randomized trials.',
        url: 'https://pubmed.ncbi.nlm.nih.gov/31527894/',
        publicationTypes: ['Systematic Review', 'Meta-Analysis'],
        status: 'included'
      };

      // Ancienne évaluation sauvegardée pré-Lot 6 avec 'moderate' partout
      const legacySavedRob: Record<string, Rob2ArticleEvaluation> = {
        'pmid:31527894': {
          recordId: 'pmid:31527894',
          pmid: '31527894',
          d1: 'moderate',
          d2: 'moderate',
          d3: 'moderate',
          d4: 'moderate',
          d5: 'moderate',
          overall: 'moderate',
          studyDesign: 'review',
          justification: 'Ancien garde-fou local AMSTAR 2',
          evaluatedBy: 'Garde-fou local (Hors grille RoB 2)'
        }
      };

      const rows = buildReadingMatrixRows([reviewArticle], legacySavedRob, { locale: 'fr' });
      expect(rows).toHaveLength(1);
      expect(rows[0].riskOfBiasOverall).toBe('na');
      expect(rows[0].robD1).toBeUndefined();
      expect(rows[0].robD5).toBeUndefined();
    });
  });

  describe('6. BUG-5 & UX-2 — Exports Matrice en anglais sans fuite FR et clés i18n', () => {
    it('n inclut aucune chaîne française dans exportReadingMatrixMarkdown / exportReadingMatrixCsv en locale en (vide et rempli)', () => {
      const emptyMdEn = exportReadingMatrixMarkdown([], 'en');
      expect(emptyMdEn).toBe('_No study retained in the synthesis matrix._');
      expect(emptyMdEn).not.toMatch(/Aucune étude|matrice de synthèse/i);

      const articles: ScreenedArticle[] = [
        {
          id: 'pmid:10001',
          pmid: '10001',
          title: 'Apixaban versus Warfarin randomized trial',
          authors: 'Granger CB',
          source: 'NEJM',
          pubDate: '2011',
          abstract: 'Randomized double-blind trial comparing apixaban with warfarin.',
          url: 'https://pubmed.ncbi.nlm.nih.gov/10001/',
          publicationTypes: ['Randomized Controlled Trial'],
          status: 'included'
        },
        {
          id: 'pmid:31527894',
          pmid: '31527894',
          title: 'DOACs versus Warfarin systematic review and meta-analysis',
          authors: 'Smith J',
          source: 'Lancet',
          pubDate: '2023',
          abstract: '',
          url: 'https://pubmed.ncbi.nlm.nih.gov/31527894/',
          publicationTypes: ['Systematic Review', 'Meta-Analysis'],
          status: 'maybe'
        }
      ];

      const rowsEn = buildReadingMatrixRows(
        articles,
        {
          'pmid:10001': {
            recordId: 'pmid:10001',
            pmid: '10001',
            d1: 'low',
            d2: 'low',
            d3: 'low',
            d4: 'moderate',
            d5: 'moderate',
            overall: 'moderate',
            studyDesign: 'rct'
          }
        },
        { includeMaybe: true, locale: 'en' }
      );

      const mdEn = exportReadingMatrixMarkdown(rowsEn, 'en');
      const csvEn = exportReadingMatrixCsv(rowsEn, 'en');

      const forbiddenFrenchRe =
        /\b(?:Référence|Auteur \(Année\)|Plan d'étude|Synthèse titre|Risque de biais|Incluse|À vérifier|Modéré|Faible|Élevé|Hors grille|Non évalué|Aucune étude|À compléter sur texte intégral)\b/i;

      expect(mdEn).toContain('| Reference | Sources | Author (Year) | Study design & Status |');
      expect(mdEn).toContain('Included');
      expect(mdEn).toContain('To verify');
      expect(mdEn).toContain('Moderate');
      expect(mdEn).toContain('Not applicable (N/A)');
      expect(mdEn).toContain('AMSTAR 2');
      expect(mdEn).not.toMatch(forbiddenFrenchRe);

      expect(csvEn).toContain(
        '"Reference","Sources","Author (Year)","Journal","Title","Study design","Status"'
      );
      expect(csvEn).toContain('Overall risk of bias');
      expect(csvEn).toContain('Not applicable (N/A)');
      expect(csvEn).not.toMatch(forbiddenFrenchRe);
    });

    it('déclare bien les badges i18n OMS ATC (UX-2) et la note AMSTAR 2 (BUG-6) dans src/i18n/index.tsx', () => {
      const i18nSource = readFileSync(resolve(process.cwd(), 'src/i18n/index.tsx'), 'utf-8');
      expect(i18nSource).toContain("pharmaSnapshotTraceIntlBadge: 'ANSM/BDPM + OMS ATC · {month}'");
      expect(i18nSource).toContain("pharmaSnapshotTraceIntlBadge: 'ANSM/BDPM + WHO ATC · {month}'");
      expect(i18nSource).toContain('robReviewNaNote:');
    });
  });
});

// Vérification de typage sur PipelineSettings inutilisé autrement
export type _Lot6SettingsRef = PipelineSettings;
