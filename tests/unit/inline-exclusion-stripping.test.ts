import { describe, it, expect } from 'vitest';
import {
  sanitizePicoConcept,
  stripInlineExclusionClauses
} from '../../src/services/localAiService';
import {
  findMissingUserTermsInQuery,
  type PressAuditBlockInput
} from '../../src/services/rustEngineService';

describe('stripInlineExclusionClauses · Nettoyage des clauses d’exclusion inline', () => {
  it('retire les clauses d’exclusion entre parenthèses sur un axe positif', () => {
    expect(
      stripInlineExclusionClauses(
        'adultes présentant une crise de goutte aiguë (hors insuffisance rénale sévère)'
      )
    ).toBe('adultes présentant une crise de goutte aiguë');

    expect(
      stripInlineExclusionClauses(
        'adultes âgés de plus de 65 ans vivant à domicile (hors patients atteints de démence)'
      )
    ).toBe('adultes âgés de plus de 65 ans vivant à domicile');

    expect(
      stripInlineExclusionClauses(
        'patients diabétiques (à l’exclusion des femmes enceintes)'
      )
    ).toBe('patients diabétiques');

    expect(
      stripInlineExclusionClauses(
        "patients adultes atteints d'insuffisance cardiaque chronique à fraction d'éjection réduite (exclusion: cardiopathies congénitales)"
      )
    ).toBe(
      "patients adultes atteints d'insuffisance cardiaque chronique à fraction d'éjection réduite"
    );

    expect(
      stripInlineExclusionClauses(
        'adults with chronic heart failure (excludes: congenital heart disease)'
      )
    ).toBe('adults with chronic heart failure');
  });

  it('retire les clauses d’exclusion hors parenthèses (virgule, point-virgule, tiret ou inline)', () => {
    expect(
      stripInlineExclusionClauses(
        "patients adultes atteints d'insuffisance cardiaque, exclusions : cardiopathies congénitales"
      )
    ).toBe("patients adultes atteints d'insuffisance cardiaque");

    expect(
      stripInlineExclusionClauses(
        'adults with heart failure; exclude: congenital heart disease'
      )
    ).toBe('adults with heart failure');
    expect(stripInlineExclusionClauses('femmes adultes, sauf femmes enceintes')).toBe(
      'femmes adultes'
    );

    expect(
      stripInlineExclusionClauses(
        'adults with acute gout, excluding severe renal impairment'
      )
    ).toBe('adults with acute gout');

    expect(
      stripInlineExclusionClauses('adultes avec goutte hors insuffisance rénale sévère')
    ).toBe('adultes avec goutte');

    expect(
      stripInlineExclusionClauses(
        "adultes avec hypertension ; à l'exclusion d'insuffisance hépatique sévère"
      )
    ).toBe('adultes avec hypertension');

    expect(
      stripInlineExclusionClauses('adults with migraine - except chronic migraine')
    ).toBe('adults with migraine');

    expect(
      stripInlineExclusionClauses('adults with asthma, other than pediatric asthma')
    ).toBe('adults with asthma');

    expect(
      stripInlineExclusionClauses('patients adultes, excluant grossesse')
    ).toBe('patients adultes');

    expect(
      stripInlineExclusionClauses('adult patients, excepting pregnant women')
    ).toBe('adult patients');
  });

  it('préserve strictement "sans", "non", "without" et "hors AMM"', () => {
    expect(stripInlineExclusionClauses('migraine sans aura')).toBe('migraine sans aura');
    expect(stripInlineExclusionClauses('cancer bronchique non à petites cellules')).toBe(
      'cancer bronchique non à petites cellules'
    );
    expect(stripInlineExclusionClauses('hépatite non alcoolique')).toBe(
      'hépatite non alcoolique'
    );
    expect(stripInlineExclusionClauses('migraine without aura')).toBe(
      'migraine without aura'
    );
    expect(stripInlineExclusionClauses('colchicine hors AMM')).toBe('colchicine hors AMM');
    expect(stripInlineExclusionClauses('colchicine (hors AMM)')).toBe(
      'colchicine (hors AMM)'
    );
  });

  it('applique le filet de sécurité sans jamais vider un axe entier', () => {
    expect(stripInlineExclusionClauses('hors insuffisance rénale sévère')).toBe(
      'hors insuffisance rénale sévère'
    );
    expect(stripInlineExclusionClauses('(sauf femmes enceintes)')).toBe(
      '(sauf femmes enceintes)'
    );
    expect(stripInlineExclusionClauses('')).toBe('');
  });

  it('évite tout faux warning PRESS (findMissingUserTermsInQuery) sur une clause d’exclusion retirée', () => {
    const rawPopulation =
      'adultes présentant une crise de goutte aiguë (hors insuffisance rénale sévère)';
    const cleanedPopulation = stripInlineExclusionClauses(
      sanitizePicoConcept(rawPopulation)
    );
    expect(cleanedPopulation).toBe('adultes présentant une crise de goutte aiguë');

    const blocks: PressAuditBlockInput[] = [
      {
        picoType: 'P',
        descriptors: [{ descriptor: 'Gout', meshId: 'D006073' }],
        structuredAxis: {
          picoType: 'P',
          active: true,
          interGroupOperator: 'AND',
          groups: [
            {
              id: 'p-1',
              labelFr: 'crise de goutte aiguë',
              conceptEn: 'Gout',
              kind: 'condition',
              meshDescriptors: ['Gout'],
              scrTerms: [],
              freeTermsEn: ['acute gout', 'gout flare'],
              resolutionState: 'mesh'
            }
          ]
        }
      }
    ];
    const pubmedQuery = '("Gout"[Mesh] OR "acute gout"[tiab] OR "gout flare"[tiab])';

    const missingAfterStrip = findMissingUserTermsInQuery(
      [{ picoType: 'P', text: cleanedPopulation }],
      blocks,
      pubmedQuery
    );
    expect(missingAfterStrip).toEqual([]);
  });
});
