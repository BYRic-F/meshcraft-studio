import { beforeAll, describe, expect, it } from 'vitest';
import {
  GENERIC_PLACEHOLDER_MESH_IDS,
  shouldShowAddPharmaClassShortcut,
  type MappedBlock
} from '../../src/services/multiAgentWorkflow';
import { hasPostposedDrugInducedAdjective } from '../../src/services/localAiService';
import { findMissingUserTermsInQuery } from '../../src/services/rustEngineService';
import {
  loadPharmaIndex,
  resolveVerifiedPharmaHints
} from '../../src/services/pharmaExpansionService';

function makeNonPharmaBlock(params: {
  readonly originalText: string;
  readonly descriptor: string;
  readonly meshId: string;
  readonly treeNumbers: readonly string[];
}): MappedBlock {
  return {
    picoType: 'I',
    originalText: params.originalText,
    descriptor: params.descriptor,
    meshId: params.meshId,
    descriptors: [
      {
        descriptor: params.descriptor,
        meshId: params.meshId,
        noExp: false,
        isMajor: false,
        treeNumbers: [...params.treeNumbers]
      }
    ],
    entryTerms: [params.descriptor.toLowerCase()],
    selectedQualifiers: [],
    axisRole: 'procedure',
    structuredAxis: {
      axis: 'I',
      active: true,
      role: 'procedure',
      groups: [
        {
          id: 'I-proc',
          kind: 'procedure',
          conceptEn: params.descriptor,
          labelFr: params.originalText,
          meshDescriptors: [params.descriptor],
          scrTerms: [],
          freeTermsEn: [params.descriptor.toLowerCase()],
          resolutionStatus: 'resolved_mesh'
        }
      ]
    }
  };
}

describe('MICRO-LOT H — Généralisation multi-spécialités hors-pharma', () => {
  beforeAll(async () => {
    await loadPharmaIndex();
  });

  describe('(a) shouldShowAddPharmaClassShortcut — jamais affiché à tort hors pharmacologie', () => {
    it('retourne false sur chirurgie, psychothérapie, rééducation et imagerie avec 0 match BDPM et 0 signal pharma', () => {
      const surgeryBlock = makeNonPharmaBlock({
        originalText: 'arthroscopie du genou',
        descriptor: 'Arthroscopy',
        meshId: 'D001176',
        treeNumbers: ['E01.370.388.250.070', 'E04.502.250.070']
      });
      const psychotherapyBlock = makeNonPharmaBlock({
        originalText: 'thérapie cognitivo-comportementale',
        descriptor: 'Cognitive Behavioral Therapy',
        meshId: 'D015928',
        treeNumbers: ['F04.754.137.428']
      });
      const imagingBlock = makeNonPharmaBlock({
        originalText: 'IRM cérébrale de dépistage',
        descriptor: 'Magnetic Resonance Imaging',
        meshId: 'D008279',
        treeNumbers: ['E01.370.350.825.500']
      });

      for (const block of [surgeryBlock, psychotherapyBlock, imagingBlock]) {
        expect(
          shouldShowAddPharmaClassShortcut({
            activeIBlock: block,
            verifiedPharmaHintsCount: 0,
            excludedSuperclassesCount: 0,
            pharmaMatchesCount: 0,
            editorialDecisionTexts: ["Préciser les sous-types d'intervention dans l'équation."]
          })
        ).toBe(false);
      }
    });

    it('retourne true sur D004364, D011307, verifiedPharmaHints, excludedSuperclasses ou Tree Number D*', () => {
      const genericPrepBlock: MappedBlock = {
        picoType: 'I',
        originalText: 'traitements généraux',
        descriptor: 'Pharmaceutical Preparations',
        meshId: 'D004364',
        descriptors: [
          { descriptor: 'Pharmaceutical Preparations', meshId: 'D004364', noExp: false, isMajor: false }
        ],
        entryTerms: [],
        selectedQualifiers: []
      };
      expect(shouldShowAddPharmaClassShortcut({ activeIBlock: genericPrepBlock })).toBe(true);

      const rxDrugsBlock: MappedBlock = {
        ...genericPrepBlock,
        descriptor: 'Prescription Drugs',
        meshId: 'D011307',
        descriptors: [
          { descriptor: 'Prescription Drugs', meshId: 'D011307', noExp: false, isMajor: false }
        ]
      };
      expect(shouldShowAddPharmaClassShortcut({ activeIBlock: rxDrugsBlock })).toBe(true);

      const nonPharmaWithHints = makeNonPharmaBlock({
        originalText: 'prise en charge mixte',
        descriptor: 'Combined Modality Therapy',
        meshId: 'D003131',
        treeNumbers: ['E02.186']
      });
      expect(
        shouldShowAddPharmaClassShortcut({
          activeIBlock: nonPharmaWithHints,
          verifiedPharmaHintsCount: 2
        })
      ).toBe(true);
      expect(
        shouldShowAddPharmaClassShortcut({
          activeIBlock: nonPharmaWithHints,
          excludedSuperclassesCount: 1
        })
      ).toBe(true);
    });
  });

  describe('(b) GENERIC_PLACEHOLDER_MESH_IDS — hyperonymes génériques purs uniquement', () => {
    it('inclut D004364, D011307, D009585 et exclut D019337, D004347, D064420 et D004358', () => {
      expect(GENERIC_PLACEHOLDER_MESH_IDS.has('D004364')).toBe(true);
      expect(GENERIC_PLACEHOLDER_MESH_IDS.has('D011307')).toBe(true);
      expect(GENERIC_PLACEHOLDER_MESH_IDS.has('D009585')).toBe(true);

      expect(GENERIC_PLACEHOLDER_MESH_IDS.has('D019337')).toBe(false);
      expect(GENERIC_PLACEHOLDER_MESH_IDS.has('D004347')).toBe(false);
      expect(GENERIC_PLACEHOLDER_MESH_IDS.has('D064420')).toBe(false);
      expect(GENERIC_PLACEHOLDER_MESH_IDS.has('D004358')).toBe(false);
    });
  });

  describe('(c) hasPostposedDrugInducedAdjective — rejet des processus non pathologiques', () => {
    it('rejette schéma, sevrage, résistance, polymédication et surdosage médicamenteux mais garde hépatite et hémorragie digestive médicamenteuses', () => {
      expect(hasPostposedDrugInducedAdjective('schéma médicamenteux')).toBe(false);
      expect(hasPostposedDrugInducedAdjective('sevrage médicamenteux')).toBe(false);
      expect(hasPostposedDrugInducedAdjective('résistance médicamenteuse')).toBe(false);
      expect(hasPostposedDrugInducedAdjective('polymédication médicamenteuse')).toBe(false);
      expect(hasPostposedDrugInducedAdjective('surdosage médicamenteux')).toBe(false);
      expect(hasPostposedDrugInducedAdjective('protocole médicamenteux')).toBe(false);
      expect(hasPostposedDrugInducedAdjective('pénurie médicamenteuse')).toBe(false);

      expect(hasPostposedDrugInducedAdjective('hépatite médicamenteuse')).toBe(true);
      expect(hasPostposedDrugInducedAdjective('hémorragie digestive médicamenteuse')).toBe(true);
    });
  });

  describe('(d) findMissingUserTermsInQuery — ignore les participes grammaticaux mais garde les vrais concepts cliniques', () => {
    it('ignore prescrits / remboursés / atteints et continue de signaler mortalite ou depistage si absents', () => {
      const blocks: MappedBlock[] = [
        {
          picoType: 'I',
          originalText: 'médicaments prescrits, remboursés et administrés chez les patients atteints',
          descriptor: 'Pharmaceutical Preparations',
          meshId: 'D004364',
          descriptors: [
            {
              descriptor: 'Pharmaceutical Preparations',
              meshId: 'D004364',
              noExp: false,
              isMajor: false
            }
          ],
          entryTerms: ['pharmaceutical preparations'],
          selectedQualifiers: []
        },
        {
          picoType: 'O',
          originalText: 'mortalite, depistage',
          descriptor: 'Heart Failure',
          meshId: 'D006333',
          descriptors: [{ descriptor: 'Heart Failure', meshId: 'D006333', noExp: false, isMajor: false }],
          entryTerms: ['heart failure'],
          selectedQualifiers: []
        }
      ];

      const missing = findMissingUserTermsInQuery(
        [
          {
            picoType: 'I',
            text: 'médicaments prescrits, remboursés et administrés chez les patients atteints'
          },
          {
            picoType: 'O',
            text: 'mortalite, depistage'
          }
        ],
        blocks,
        '("Pharmaceutical Preparations"[Mesh]) AND ("Heart Failure"[Mesh])'
      );

      const lowered = missing.map((m) => m.toLowerCase());
      expect(lowered).not.toContain('prescrits');
      expect(lowered).not.toContain('remboursés');
      expect(lowered).not.toContain('rembourses');
      expect(lowered).not.toContain('administrés');
      expect(lowered).not.toContain('atteints');
      expect(lowered.some((m) => m.includes('mortalite') || m.includes('depistage'))).toBe(true);
    });
  });

  describe('(e) resolveVerifiedPharmaHints — rappel SSRI & blocage faux match stopwords', () => {
    it('rejette Dopamine receptor blockers ≠ Beta-Blockers et résout Selective serotonin reuptake inhibitors', () => {
      const dopamineResolved = resolveVerifiedPharmaHints(['Dopamine receptor blockers'], undefined, 5);
      expect(
        dopamineResolved.some((c) => /beta[- ]?blocker|adrenergic beta/i.test(c.meshLabel))
      ).toBe(false);

      const ssriResolved = resolveVerifiedPharmaHints(
        ['Selective serotonin reuptake inhibitors'],
        undefined,
        5
      );
      expect(ssriResolved.length).toBeGreaterThan(0);
      expect(
        ssriResolved.some(
          (c) =>
            /serotonin/i.test(c.meshLabel) ||
            c.atcCodes.includes('N06AB') ||
            c.atc4Key === 'N06AB'
        )
      ).toBe(true);
    });
  });
});
