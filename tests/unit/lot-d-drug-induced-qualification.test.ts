import { describe, expect, it } from 'vitest';
import {
  hasPostposedDrugInducedAdjective,
  inferDeterministicAxisQualification
} from '../../src/services/localAiService';
import { findMissingUserTermsInQuery } from '../../src/services/rustEngineService';

describe('Lot D · Qualification iatrogène sécurisée (médicamenteux/médicamenteuse) & Option C', () => {
  it('(a) cas positifs sur axisType === O : détecte les pathologies médicamenteuses, injecte /chemically induced et nettoie uniquement l adjectif', () => {
    const positiveCases: ReadonlyArray<{ readonly input: string; readonly expectedCore: string }> = [
      {
        input: 'syndrome parkinsonien médicamenteux',
        expectedCore: 'syndrome parkinsonien'
      },
      {
        input: 'atteinte hépatique médicamenteuse',
        expectedCore: 'atteinte hépatique'
      },
      {
        input: 'néphropathie médicamenteuse',
        expectedCore: 'néphropathie'
      },
      {
        input: 'éruptions cutanées médicamenteuses',
        expectedCore: 'éruptions cutanées'
      }
    ];

    for (const tc of positiveCases) {
      expect(hasPostposedDrugInducedAdjective(tc.input)).toBe(true);
      const qual = inferDeterministicAxisQualification('O', tc.input);
      expect(qual.axisRole).toBe('induced_syndrome');
      expect(qual.impliedSubheadings).toEqual(['chemically induced']);
      expect(qual.coreClinicalConcept).toBe(tc.expectedCore);
    }
  });

  it('(b) cas négatifs sur axisType === O : bloque tous les processus/soins/comportements non pathologiques sans altérer coreClinicalConcept', () => {
    const negativeCases: readonly string[] = [
      'observance médicamenteuse',
      'adhésion médicamenteuse',
      'inobservance médicamenteuse',
      'erreur médicamenteuse',
      'interaction médicamenteuse',
      'traitement médicamenteux',
      'prise en charge médicamenteuse',
      'conciliation médicamenteuse',
      'déprescription médicamenteuse',
      'consommation médicamenteuse',
      'coût médicamenteux',
      'dépense médicamenteuse',
      'réponse médicamenteuse',
      'recours médicamenteux',
      'escalade médicamenteuse',
      'ajustement médicamenteux',
      'adaptation médicamenteuse',
      'bilan médicamenteux',
      'revue médicamenteuse',
      'optimisation médicamenteuse',
      'fardeau médicamenteux',
      'charge médicamenteuse',
      'besoin médicamenteux',
      'effet indésirable médicamenteux',
      'iatrogénie médicamenteuse',
      'médicamenteux'
    ];

    for (const text of negativeCases) {
      expect(hasPostposedDrugInducedAdjective(text)).toBe(false);
      const qual = inferDeterministicAxisQualification('O', text);
      expect(qual.axisRole).toBe('clinical_condition');
      expect(qual.impliedSubheadings).toEqual([]);
      expect(qual.coreClinicalConcept).toBe(text);
    }
  });

  it('(c) axes non-O (P / I) : jamais qualifié en /chemically induced même sur un syntagme pathologique', () => {
    const pQual = inferDeterministicAxisQualification('P', 'syndrome parkinsonien médicamenteux');
    expect(pQual.axisRole).toBe('clinical_condition');
    expect(pQual.impliedSubheadings).toEqual([]);
    expect(pQual.coreClinicalConcept).toBe('syndrome parkinsonien médicamenteux');

    const iQual = inferDeterministicAxisQualification('I', 'traitement médicamenteux');
    expect(iQual.axisRole).toBe('clinical_condition');
    expect(iQual.impliedSubheadings).toEqual([]);
    expect(iQual.coreClinicalConcept).toBe('traitement médicamenteux');
  });

  it('(d) findMissingUserTermsInQuery ne lève aucun faux positif sur médicamenteux / médicamenteuse quand la pathologie est couverte en anglais', () => {
    const missingSingle = findMissingUserTermsInQuery(
      [{ picoType: 'O', text: 'atteinte hépatique médicamenteuse' }],
      [
        {
          picoType: 'O',
          descriptors: [
            { meshId: 'D056486', descriptor: 'Chemical and Drug Induced Liver Injury' }
          ],
          structuredAxis: {
            picoType: 'O',
            active: true,
            interGroupOperator: 'OR',
            groups: [
              {
                id: 'o-1',
                labelFr: 'atteinte hépatique',
                conceptEn: 'Chemical and Drug Induced Liver Injury',
                kind: 'outcome',
                meshDescriptors: ['Chemical and Drug Induced Liver Injury'],
                scrTerms: [],
                freeTermsEn: ['drug-induced liver injury', 'hepatotoxicity'],
                resolutionState: 'mesh'
              }
            ]
          }
        }
      ],
      '("Chemical and Drug Induced Liver Injury"[Mesh] OR "drug-induced liver injury"[tiab] OR hepatotox*[tiab])'
    );
    expect(missingSingle).toEqual([]);

    // Même sur une clause contenant uniquement l'adjectif causal ou un second sous-concept
    const missingParkinson = findMissingUserTermsInQuery(
      [{ picoType: 'O', text: 'syndrome parkinsonien médicamenteux' }],
      [
        {
          picoType: 'O',
          descriptors: [{ meshId: 'D020734', descriptor: 'Parkinsonian Disorders' }]
        }
      ],
      '("Parkinsonian Disorders/chemically induced"[Mesh] OR parkinsonis*[tiab] OR parkinsonian*[tiab])'
    );
    expect(missingParkinson).toEqual([]);
  });
});
