import { describe, it, expect } from 'vitest';
import { isValidEnglishSearchTerm } from '../../src/types/structuredQuery';
import { isIupacOrLabCodeTerm } from '../../src/services/rustEngineService';
import {
  sanitizePicoConcept,
  inferDeterministicAxisQualification,
  stripInlineExclusionClauses,
  stripIatrogenicTermsFromOutcome,
  isPassiveComparatorConcept,
  resolvePrismaExclusionCategory,
} from '../../src/services/localAiService';
import { isValidTreeNumberForAxis } from '../../src/services/meshDatabase';
import { parseRayyanImport } from '../../src/services/rayyanAndMatrixService';

describe('LOT 2 — Pureté des filtres terminologiques, ontologie NLM et parseur Rayyan', () => {
  it('1. isValidEnglishSearchTerm accepte acronymes médicaux en majuscules, éponymes/locutions latines et rejette le français grammatical', () => {
    expect(isValidEnglishSearchTerm('DES')).toBe(true);
    expect(isValidEnglishSearchTerm('LES')).toBe(true);
    expect(isValidEnglishSearchTerm('ET-1')).toBe(true);
    expect(isValidEnglishSearchTerm('PAR-1')).toBe(true);
    expect(isValidEnglishSearchTerm('SUR-1')).toBe(true);
    expect(isValidEnglishSearchTerm('LA')).toBe(true);
    expect(isValidEnglishSearchTerm('AVC')).toBe(true);
    expect(isValidEnglishSearchTerm('DES implantation')).toBe(true);
    expect(isValidEnglishSearchTerm('LA appendage')).toBe(true);
    expect(isValidEnglishSearchTerm('de novo')).toBe(true);
    expect(isValidEnglishSearchTerm('torsades de pointes')).toBe(true);
    expect(isValidEnglishSearchTerm('de Quervain')).toBe(true);
    expect(isValidEnglishSearchTerm('Du Bois')).toBe(true);

    expect(isValidEnglishSearchTerm('diabète de type 2')).toBe(false);
    expect(isValidEnglishSearchTerm('inhibiteurs sglt2')).toBe(false);
    expect(isValidEnglishSearchTerm('patients avec diabete')).toBe(false);
    expect(isValidEnglishSearchTerm('traitement par le soleil')).toBe(false);
  });

  it('2. isIupacOrLabCodeTerm accepte les descripteurs temporels/doses cliniques et rejette les formules IUPAC et codes labo', () => {
    expect(isIupacOrLabCodeTerm('30-day mortality')).toBe(false);
    expect(isIupacOrLabCodeTerm('30-day all-cause mortality')).toBe(false);
    expect(isIupacOrLabCodeTerm('90-day mortality')).toBe(false);
    expect(isIupacOrLabCodeTerm('1-year survival')).toBe(false);
    expect(isIupacOrLabCodeTerm('6-minute walk test')).toBe(false);
    expect(isIupacOrLabCodeTerm('12-lead ECG')).toBe(false);
    expect(isIupacOrLabCodeTerm('24-hour blood pressure')).toBe(false);
    expect(isIupacOrLabCodeTerm('5-FU')).toBe(false);
    expect(isIupacOrLabCodeTerm('5-HT')).toBe(false);
    expect(isIupacOrLabCodeTerm('5-HT1A')).toBe(false);
    expect(isIupacOrLabCodeTerm('5-ASA')).toBe(false);
    expect(isIupacOrLabCodeTerm('beta-2-agonist')).toBe(false);
    expect(isIupacOrLabCodeTerm('alpha-1-blocker')).toBe(false);

    expect(
      isIupacOrLabCodeTerm(
        '5-chloro-n-(2-oxo-3-(4-(3-oxomorpholin-4-yl)phenyl)oxazolidin-5-ylmethyl)thiophene-2-carboxamide'
      )
    ).toBe(true);
    expect(isIupacOrLabCodeTerm('2-methyl-4-chlorophenoxyacetic acid')).toBe(true);
    expect(isIupacOrLabCodeTerm('2,4-dinitrophenol')).toBe(true);
    expect(isIupacOrLabCodeTerm('(r)-warfarin')).toBe(true);
    expect(isIupacOrLabCodeTerm('bay 59-7939')).toBe(true);
    expect(isIupacOrLabCodeTerm('bms-562247-01')).toBe(true);
  });

  it('3. sanitizePicoConcept préserve les clauses cliniques de prévention primaire/secondaire', () => {
    expect(sanitizePicoConcept('Patients en prévention primaire du cancer colorectal')).toBe(
      'Patients en prévention primaire du cancer colorectal'
    );
    expect(sanitizePicoConcept('Chez les patients en prévention primaire du cancer colorectal')).toBe(
      'patients en prévention primaire du cancer colorectal'
    );
  });

  it('4. inferDeterministicAxisQualification évite les faux positifs induced_syndrome, drug_inn_list et iatrogenic_generic en dur', () => {
    expect(inferDeterministicAxisQualification('I', 'Conciliation médicamenteuse').axisRole).toBe(
      'clinical_condition'
    );
    expect(inferDeterministicAxisQualification('I', 'Observance médicamenteuse').axisRole).toBe(
      'clinical_condition'
    );
    expect(inferDeterministicAxisQualification('I', 'Traitement médicamenteux').axisRole).toBe(
      'clinical_condition'
    );

    const induced = inferDeterministicAxisQualification('O', 'Hépatite induite par les médicaments');
    expect(induced.axisRole).toBe('induced_syndrome');
    expect(induced.impliedSubheadings).toEqual(['chemically induced']);
    expect(induced.coreClinicalConcept).toBe('Hépatite');

    expect(inferDeterministicAxisQualification('I', 'Chirurgie, radiothérapie').axisRole).toBe(
      'clinical_condition'
    );
    expect(inferDeterministicAxisQualification('I', 'Psychotherapy, exercise').axisRole).toBe(
      'clinical_condition'
    );
    expect(inferDeterministicAxisQualification('I', 'atorvastatin, rosuvastatin').axisRole).toBe(
      'drug_inn_list'
    );

    const primaryCareMeds = inferDeterministicAxisQualification(
      'I',
      'médicaments prescrits en soins primaires'
    );
    expect(primaryCareMeds.axisRole).not.toBe('iatrogenic_generic');
    expect(primaryCareMeds.englishCoreTerms).toEqual([]);

    const explicitPharmacovigilance = inferDeterministicAxisQualification('I', 'Pharmacovigilance');
    expect(explicitPharmacovigilance.axisRole).toBe('iatrogenic_generic');
    expect(explicitPharmacovigilance.englishCoreTerms).toEqual([]);
  });

  it('5. stripInlineExclusionClauses protège hors hôpital/cabinet/AMM, nettoie les parenthèses mixtes et respecte avec/with', () => {
    expect(stripInlineExclusionClauses('Arrêt cardiaque hors hôpital')).toBe(
      'Arrêt cardiaque hors hôpital'
    );
    expect(stripInlineExclusionClauses('Arrêt cardiaque hors-hôpital')).toBe(
      'Arrêt cardiaque hors-hôpital'
    );
    expect(stripInlineExclusionClauses('Prise en charge hors cabinet')).toBe(
      'Prise en charge hors cabinet'
    );
    expect(stripInlineExclusionClauses('Prescription hors AMM')).toBe('Prescription hors AMM');

    expect(
      stripInlineExclusionClauses('Diabète de type 2 (adultes, hors insuffisance rénale sévère, grossesse)')
    ).toBe('Diabète de type 2 (adultes)');

    expect(
      stripInlineExclusionClauses('Patients adultes hors diabète de type 1 avec IRC')
    ).toBe('Patients adultes avec IRC');

    expect(
      stripInlineExclusionClauses('Patients adultes. Exclusion du diabète de type 1')
    ).toBe('Patients adultes');
    expect(stripInlineExclusionClauses('Patients adultes, hormis femmes enceintes')).toBe(
      'Patients adultes'
    );
    expect(
      stripInlineExclusionClauses("Patients adultes à l'exception des mineurs")
    ).toBe('Patients adultes');
    expect(
      stripInlineExclusionClauses('Adult patients, not including pediatric cases')
    ).toBe('Adult patients');
  });

  it('6. stripIatrogenicTermsFromOutcome préserve un Outcome purement de tolérance et purge seulement si un phénotype coexiste', () => {
    expect(stripIatrogenicTermsFromOutcome('Effets indésirables')).toBe('Effets indésirables');
    expect(stripIatrogenicTermsFromOutcome('Adverse drug reactions')).toBe('Adverse drug reactions');
    expect(stripIatrogenicTermsFromOutcome('gastrointestinal side effects')).toBe(
      'gastrointestinal side effects'
    );
    expect(stripIatrogenicTermsFromOutcome('Hépatite aiguë, Effets indésirables')).toBe(
      'Hépatite aiguë'
    );
  });

  it('7. isPassiveComparatorConcept exige que toutes les clauses soient passives et reconnaît les nouveaux comparateurs passifs', () => {
    expect(isPassiveComparatorConcept('Métoprolol ou placebo')).toBe(false);
    expect(isPassiveComparatorConcept('Standard care with insulin')).toBe(false);
    expect(isPassiveComparatorConcept('Traitement standard par cisplatine')).toBe(false);

    expect(isPassiveComparatorConcept('Sham procedure')).toBe(true);
    expect(isPassiveComparatorConcept('Waitlist control')).toBe(true);
    expect(isPassiveComparatorConcept('Treatment as usual')).toBe(true);
    expect(isPassiveComparatorConcept('Surveillance active')).toBe(true);
    expect(isPassiveComparatorConcept('Placebo ou soins courants')).toBe(true);
  });

  it('8. resolvePrismaExclusionCategory gère les flexions et classe Population non conforme en population', () => {
    expect(resolvePrismaExclusionCategory(undefined, 'Population non conforme')).toBe('population');
    expect(resolvePrismaExclusionCategory('Non conforme', 'Population non conforme')).toBe(
      'population'
    );
    expect(resolvePrismaExclusionCategory(undefined, 'Étude préclinique murine')).toBe(
      'preclinical'
    );
    expect(resolvePrismaExclusionCategory(undefined, 'Cohorte pédiatrique / enfants')).toBe(
      'population'
    );
    expect(resolvePrismaExclusionCategory(undefined, 'Intervention non conforme')).toBe(
      'intervention'
    );
  });

  it('9. isValidTreeNumberForAxis accepte les nouvelles branches NLM officielles (I/C: F04, P: G08, O: D23.101/E01/E02/N02/F01/F02)', () => {
    expect(isValidTreeNumberForAxis(['F04.754.137'], 'I')).toBe(true);
    expect(isValidTreeNumberForAxis(['F04.754'], 'C')).toBe(true);
    expect(isValidTreeNumberForAxis(['G08.686.784.769'], 'P')).toBe(true);

    expect(isValidTreeNumberForAxis(['D23.101.100'], 'O')).toBe(true);
    expect(isValidTreeNumberForAxis(['E01.370.225.500'], 'O')).toBe(true);
    expect(isValidTreeNumberForAxis(['E01.789.800'], 'O')).toBe(true);
    expect(isValidTreeNumberForAxis(['E02.760.169.063'], 'O')).toBe(true);
    expect(isValidTreeNumberForAxis(['N02.421.585.400'], 'O')).toBe(true);
    expect(isValidTreeNumberForAxis(['F01.145'], 'O')).toBe(true);
    expect(isValidTreeNumberForAxis(['F02.463.188'], 'O')).toBe(true);
  });

  it('10. parseRayyanImport (CSV RFC 4180) isole strictement notes/statut Rayyan et ignore AI-PreScreen ou le texte libre du résumé', () => {
    const csvMultiLineWithEmptyNotes = [
      'key,title,authors,journal,year,pmid,doi,abstract,notes',
      `"rayyan-1","Trial Alpha","Doe J","Lancet",2024,12345678,10.1000/a,"Background:\nPatients were ""included"" in the cohort.\nMethods: randomized.",""`,
      `"rayyan-2","Trial Beta","Smith A","BMJ",2024,23456789,10.1000/b,"Patients excluded due to age.","AI-PreScreen: MAYBE | Reason: pending"`,
      `"rayyan-3","Trial Gamma","Lee B","NEJM",2024,34567890,10.1000/c,"Some abstract.","AI-PreScreen: MAYBE | RAYYAN-INCLUSION: {""DrA""=>""Included""}"`
    ].join('\n');

    const decisions = parseRayyanImport(csvMultiLineWithEmptyNotes);

    expect(decisions.get('12345678')).toBeUndefined();
    expect(decisions.get('rayyan-1')).toBeUndefined();
    expect(decisions.get('23456789')).toBeUndefined();
    expect(decisions.get('rayyan-2')).toBeUndefined();

    const gamma = decisions.get('rayyan-3');
    expect(gamma).toBeDefined();
    expect(gamma?.status).toBe('included');
    expect(gamma?.evaluatedBy).toBe('rayyan');
    expect(gamma?.aliases).toContain('34567890');
    expect(gamma?.aliases).toContain('pmid:34567890');
  });
});
