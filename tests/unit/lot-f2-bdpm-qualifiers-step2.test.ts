import { beforeAll, describe, expect, it } from 'vitest';
import {
  loadPharmaIndex,
  lookupPharmaClassesForBlock,
  searchPharmaClassesSync,
  type PharmaClassLookupResult
} from '../../src/services/pharmaExpansionService';
import {
  addPharmaClassToBlock,
  getGenericPlaceholderDescriptorIds,
  recompileBlockMutation,
  removeDescriptorOrGroupFromBlock,
  toggleDescriptorQualifierOnBlock,
  type MappedBlock
} from '../../src/services/multiAgentWorkflow';
import { resolveEffectiveDescriptorQualifiers } from '../../src/services/rustEngineService';

function makeGenericInterventionBlock(): MappedBlock {
  return {
    picoType: 'I',
    originalText: 'médicaments commercialisés en France en soins primaires',
    descriptor: 'Pharmaceutical Preparations',
    meshId: 'D004364',
    descriptors: [
      {
        descriptor: 'Pharmaceutical Preparations',
        meshId: 'D004364',
        noExp: false,
        isMajor: false,
        allowedSubheadings: ['adverse effects', 'administration and dosage', 'toxicity']
      }
    ],
    entryTerms: ['pharmaceutical preparations', 'drugs'],
    selectedQualifiers: [],
    allowedSubheadings: ['adverse effects', 'administration and dosage', 'toxicity'],
    structuredAxis: {
      axis: 'I',
      active: true,
      role: 'therapeutic_class',
      groups: [
        {
          id: 'I-grp-generic',
          kind: 'drug_class',
          conceptEn: 'Pharmaceutical Preparations',
          labelFr: 'Médicaments',
          meshDescriptors: ['Pharmaceutical Preparations'],
          scrTerms: [],
          freeTermsEn: ['pharmaceutical preparations', 'drugs'],
          resolutionStatus: 'resolved_mesh'
        }
      ]
    },
    descriptorMetadata: {
      'Pharmaceutical Preparations': {
        descriptor: 'Pharmaceutical Preparations',
        meshId: 'D004364',
        noExp: false,
        isMajor: false,
        allowedSubheadings: ['adverse effects', 'administration and dosage', 'toxicity']
      }
    }
  };
}

function makeParkinsonOutcomeBlock(): MappedBlock {
  return {
    picoType: 'O',
    originalText: 'Syndrome parkinsonien médicamenteux',
    descriptor: 'Parkinsonian Disorders',
    meshId: 'D020734',
    descriptors: [
      {
        descriptor: 'Parkinsonian Disorders',
        meshId: 'D020734',
        noExp: false,
        isMajor: false,
        allowedSubheadings: ['chemically induced', 'etiology', 'diagnosis', 'epidemiology', 'drug therapy']
      }
    ],
    entryTerms: ['parkinsonian disorders', 'parkinsonism'],
    selectedQualifiers: ['chemically induced'],
    impliedSubheadings: ['chemically induced'],
    allowedSubheadings: ['chemically induced', 'etiology', 'diagnosis', 'epidemiology', 'drug therapy'],
    structuredAxis: {
      axis: 'O',
      active: true,
      role: 'outcome',
      groups: [
        {
          id: 'O-grp-1',
          kind: 'outcome',
          conceptEn: 'Parkinsonian Disorders',
          labelFr: 'Syndrome parkinsonien médicamenteux',
          meshDescriptors: ['Parkinsonian Disorders'],
          scrTerms: [],
          freeTermsEn: ['parkinsonian disorders', 'parkinsonism'],
          resolutionStatus: 'resolved_mesh'
        }
      ]
    },
    descriptorMetadata: {
      'Parkinsonian Disorders': {
        descriptor: 'Parkinsonian Disorders',
        meshId: 'D020734',
        noExp: false,
        isMajor: false,
        allowedSubheadings: ['chemically induced', 'etiology', 'diagnosis', 'epidemiology', 'drug therapy']
      }
    }
  };
}

describe('Sous-lot F2 — Sélecteur BDPM/ATC, retrait de descripteur & qualificateurs MeSH en Étape 2', () => {
  beforeAll(async () => {
    await loadPharmaIndex();
  });

  describe('1. searchPharmaClassesSync — recherche locale bilingue (FR, EN, ATC4, DCI)', () => {
    it('trouve les inhibiteurs de la pompe à protons en FR, EN, ATC4 et par DCI', () => {
      const frResults = searchPharmaClassesSync('inhibiteurs de la pompe à protons', 10);
      expect(frResults.some((c) => c.meshUi === 'D054328')).toBe(true);

      const enResults = searchPharmaClassesSync('Proton Pump Inhibitors', 10);
      expect(enResults[0]?.meshUi).toBe('D054328');

      const atcResults = searchPharmaClassesSync('A02BC', 10);
      expect(atcResults.some((c) => c.meshUi === 'D054328')).toBe(true);

      const innResults = searchPharmaClassesSync('omeprazole', 10);
      expect(innResults.some((c) => c.meshUi === 'D054328')).toBe(true);
    });

    it('trouve les antipsychotiques en FR sans accents, en code ATC4 et par DCI', () => {
      const frResults = searchPharmaClassesSync('antipsychotiques', 12);
      expect(frResults.some((c) => c.meshUi === 'D014150')).toBe(true);

      const innResults = searchPharmaClassesSync('haloperidol', 12);
      expect(innResults.some((c) => c.meshUi === 'D014150')).toBe(true);
    });

    it('inclut également les classes atc4_secondary non liées à un descripteur MeSH', () => {
      const atcSecondary = searchPharmaClassesSync('A06AD', 10);
      expect(atcSecondary.length).toBeGreaterThan(0);
      expect(atcSecondary[0]?.classType).toBe('atc4_secondary');
      expect(atcSecondary[0]?.meshUi).toBe('ATC4:A06AD');
      expect(atcSecondary[0]?.molecules.length).toBeGreaterThan(0);
    });

    it('renvoie un tableau vide pour une requête trop courte ou vide', () => {
      expect(searchPharmaClassesSync('', 10)).toEqual([]);
      expect(searchPharmaClassesSync('a', 10)).toEqual([]);
    });
  });

  describe('2. addPharmaClassToBlock — remplacement de D004364 & ouverture immédiate du tiroir BDPM', () => {
    it('remplace D004364 (Pharmaceutical Preparations) par une classe MeSH BDPM et ouvre le tiroir', async () => {
      const genericBlock = makeGenericInterventionBlock();
      const genericIds = getGenericPlaceholderDescriptorIds(genericBlock);
      expect(genericIds).toEqual(['D004364']);

      const antipsychoticCls = searchPharmaClassesSync('Antipsychotic Agents', 5).find(
        (c) => c.meshUi === 'D014150'
      );
      expect(antipsychoticCls).toBeDefined();

      const updatedBlock = addPharmaClassToBlock(genericBlock, antipsychoticCls as PharmaClassLookupResult, {
        replaceGenericDescriptorIds: genericIds
      });

      expect(updatedBlock.descriptors.some((d) => d.meshId === 'D004364')).toBe(false);
      expect(updatedBlock.descriptors.some((d) => d.meshId === 'D014150')).toBe(true);
      expect(updatedBlock.structuredAxis?.groups.some((g) => g.meshDescriptors.includes('Pharmaceutical Preparations'))).toBe(false);
      expect(updatedBlock.structuredAxis?.groups.some((g) => g.meshDescriptors.includes('Antipsychotic Agents'))).toBe(true);

      const rebuilt = recompileBlockMutation([updatedBlock, makeParkinsonOutcomeBlock()]);
      expect(rebuilt.pubmedQuery).not.toContain('Pharmaceutical Preparations');
      expect(rebuilt.pubmedQuery).toContain('"Antipsychotic Agents"[Mesh]');
      expect(rebuilt.embaseQuery).toContain("'antipsychotic agents'/exp");
      expect(rebuilt.cochraneQuery).toContain('[mh "Antipsychotic Agents"]');

      const drawerMatches = await lookupPharmaClassesForBlock(updatedBlock, {
        axisText: updatedBlock.originalText
      });
      expect(drawerMatches.some((c) => c.meshUi === 'D014150')).toBe(true);
    });

    it('ajoute une classe atc4_secondary sans linkedMeshUi et ouvre immédiatement son tiroir BDPM', async () => {
      const genericBlock = makeGenericInterventionBlock();
      const osmoticLaxativesCls = searchPharmaClassesSync('A06AD', 5).find(
        (c) => c.meshUi === 'ATC4:A06AD'
      );
      expect(osmoticLaxativesCls).toBeDefined();

      const updatedBlock = addPharmaClassToBlock(
        genericBlock,
        osmoticLaxativesCls as PharmaClassLookupResult,
        {
          replaceGenericDescriptorIds: ['D004364']
        }
      );

      expect(updatedBlock.attachedPharmaClassKeys).toContain('ATC4:A06AD');
      expect(updatedBlock.descriptors.some((d) => d.meshId === 'D004364')).toBe(false);

      const drawerMatches = await lookupPharmaClassesForBlock(updatedBlock, {
        axisText: updatedBlock.originalText
      });
      expect(drawerMatches.some((c) => c.meshUi === 'ATC4:A06AD')).toBe(true);
    });
  });

  describe('3. removeDescriptorOrGroupFromBlock — garde anti-bloc vide (last_emittable_term)', () => {
    it('supprime un descripteur quand au moins un autre descripteur reste présent sur le bloc', () => {
      const base = makeGenericInterventionBlock();
      const antipsychoticCls = searchPharmaClassesSync('Antipsychotic Agents', 5).find(
        (c) => c.meshUi === 'D014150'
      );
      expect(antipsychoticCls).toBeDefined();

      const withTwo = addPharmaClassToBlock(base, antipsychoticCls as PharmaClassLookupResult);
      expect(withTwo.descriptors).toHaveLength(2);

      const res = removeDescriptorOrGroupFromBlock(withTwo, 'D004364');
      expect(res.removed).toBe(true);
      expect(res.blockedReason).toBeUndefined();
      expect(res.block.descriptors.map((d) => d.meshId)).toEqual(['D014150']);

      const rebuilt = recompileBlockMutation([res.block]);
      expect(rebuilt.pubmedQuery).not.toContain('Pharmaceutical Preparations');
      expect(rebuilt.pubmedQuery).toContain('"Antipsychotic Agents"[Mesh]');
    });

    it('refuse la suppression du dernier descripteur émettable (blockedReason: last_emittable_term)', () => {
      const singleBlock: MappedBlock = {
        ...makeParkinsonOutcomeBlock(),
        entryTerms: [],
        structuredAxis: {
          axis: 'O',
          active: true,
          role: 'outcome',
          groups: [
            {
              id: 'O-only',
              kind: 'outcome',
              conceptEn: 'Parkinsonian Disorders',
              labelFr: 'Syndrome parkinsonien',
              meshDescriptors: ['Parkinsonian Disorders'],
              scrTerms: [],
              freeTermsEn: [],
              resolutionStatus: 'resolved_mesh'
            }
          ]
        }
      };

      const res = removeDescriptorOrGroupFromBlock(singleBlock, 'D020734');
      expect(res.removed).toBe(false);
      expect(res.blockedReason).toBe('last_emittable_term');
      expect(res.block.descriptors).toHaveLength(1);
    });
  });

  describe('4. toggleDescriptorQualifierOnBlock + excludedQualifiers — survie aux 3 compilateurs', () => {
    it('retire /chemically induced inféré sur PubMed et /CI sur CENTRAL via excludedQualifiers, puis le rétablit', () => {
      const outcomeBlock = makeParkinsonOutcomeBlock();

      // État initial : /chemically induced actif et émis sur PubMed et CENTRAL
      const initialRebuilt = recompileBlockMutation([outcomeBlock]);
      expect(initialRebuilt.pubmedQuery).toContain('"Parkinsonian Disorders/chemically induced"[Mesh]');
      expect(initialRebuilt.cochraneQuery).toContain('[mh "Parkinsonian Disorders"/CI]');

      // 1. Retrait explicite de /chemically induced
      const withoutCi = toggleDescriptorQualifierOnBlock(
        outcomeBlock,
        'D020734',
        'chemically induced'
      );
      expect(withoutCi.descriptors[0]?.excludedQualifiers).toContain('chemically induced');
      expect(
        resolveEffectiveDescriptorQualifiers(
          withoutCi.descriptors[0],
          withoutCi.selectedQualifiers,
          withoutCi.impliedSubheadings
        )
      ).toEqual([]);

      const rebuiltWithoutCi = recompileBlockMutation([withoutCi]);
      expect(rebuiltWithoutCi.pubmedQuery).toContain('"Parkinsonian Disorders"[Mesh]');
      expect(rebuiltWithoutCi.pubmedQuery).not.toContain('/chemically induced');
      expect(rebuiltWithoutCi.cochraneQuery).toContain('[mh "Parkinsonian Disorders"]');
      expect(rebuiltWithoutCi.cochraneQuery).not.toContain('/CI');
      expect(rebuiltWithoutCi.embaseQuery).toContain("'parkinsonian disorders'/exp");

      // 2. Ajout d'un autre qualificateur (/etiology)
      const withEtiology = toggleDescriptorQualifierOnBlock(withoutCi, 'D020734', 'etiology');
      const rebuiltWithEtiology = recompileBlockMutation([withEtiology]);
      expect(rebuiltWithEtiology.pubmedQuery).toContain('"Parkinsonian Disorders/etiology"[Mesh]');
      expect(rebuiltWithEtiology.pubmedQuery).not.toContain('/chemically induced');
      expect(rebuiltWithEtiology.cochraneQuery).toContain('[mh "Parkinsonian Disorders"/ET]');

      // 3. Ré-activation de /chemically induced
      const restoredCi = toggleDescriptorQualifierOnBlock(
        withoutCi,
        'D020734',
        'chemically induced'
      );
      expect(restoredCi.descriptors[0]?.excludedQualifiers ?? []).not.toContain(
        'chemically induced'
      );
      const rebuiltRestored = recompileBlockMutation([restoredCi]);
      expect(rebuiltRestored.pubmedQuery).toContain(
        '"Parkinsonian Disorders/chemically induced"[Mesh]'
      );
      expect(rebuiltRestored.cochraneQuery).toContain('[mh "Parkinsonian Disorders"/CI]');
    });
  });
});
