import { describe, it, expect } from 'vitest';
import {
  applyRobDomainOverride,
  applySignalingQuestionUpdate,
  clearRobDomainOverride
} from '../../src/components/prisma/prismaHelpers';
import {
  ROB2_ITT_SIGNALING_QUESTIONS,
  ROBINS_I_SIGNALING_QUESTIONS
} from '../../src/services/robDecisionEngine';
import {
  buildReadingMatrixRows,
  exportExtendedReadingMatrixCsv,
  exportReadingMatrixCsv
} from '../../src/services/rayyanAndMatrixService';
import { generatePrismaReportText } from '../../src/services/prismaReport';
import type { ScreenedArticle } from '../../src/services/agentScreener';
import type { Rob2ArticleEvaluation } from '../../src/services/localAiService';

describe('Lot 4C — Recalcul SQ live, Overrides, Matrice chiffrée & Rapport PRISMA dynamique', () => {
  describe('1. Recalcul déterministe sur modification SQ + override manuel tracé et réinitialisation', () => {
    it('recalcule instantanément RoB 2 lors d une modification de SQ, applique un override tracé puis le réinitialise', () => {
      const baseRob2: Rob2ArticleEvaluation = {
        recordId: 'pmid:50000001',
        pmid: '50000001',
        tool: 'rob2',
        sourceType: 'fulltext_pdf',
        rob2Variant: 'assignment_itt',
        studyDesign: 'rct',
        d1: 'low',
        d2: 'low',
        d3: 'low',
        d4: 'low',
        d5: 'low',
        overall: 'low',
        signalingQuestions: ROB2_ITT_SIGNALING_QUESTIONS.map((sq) => ({
          id: sq.id,
          answer:
            sq.id === '1.1' || sq.id === '1.2' || sq.id === '2.6' || sq.id === '3.1' || sq.id === '5.1'
              ? ('Y' as const)
              : ('N' as const),
          quote: 'Verbatim quote.',
          page: 2
        }))
      };

      // Modification SQ 1.2 -> 'N' : D1 doit basculer immédiatement en 'high' et overall en 'high'
      const afterSqEdit = applySignalingQuestionUpdate(baseRob2, '1.2', 'N');
      expect(afterSqEdit.d1).toBe('high');
      expect(afterSqEdit.overall).toBe('high');
      expect(afterSqEdit.signalingQuestions?.find((q) => q.id === '1.2')?.manualOverride).toBe(true);

      // Override manuel tracé sur D1 -> 'moderate' avec raison (sans écraser les SQ)
      const afterOverride = applyRobDomainOverride(
        afterSqEdit,
        'd1',
        'moderate',
        'Confirmation auteur par e-mail'
      );
      expect(afterOverride.d1).toBe('moderate');
      expect(afterOverride.overall).toBe('moderate');
      expect(afterOverride.domainOverrides?.d1?.reason).toBe('Confirmation auteur par e-mail');
      expect(afterOverride.signalingQuestions?.find((q) => q.id === '1.2')?.answer).toBe('N');

      // Réinitialisation de l'override -> retour immédiat au calcul Cochrane ('high')
      const afterReset = clearRobDomainOverride(afterOverride, 'd1');
      expect(afterReset.domainOverrides).toBeUndefined();
      expect(afterReset.d1).toBe('high');
      expect(afterReset.overall).toBe('high');
    });

    it('recalcule instantanément ROBINS-I (7 domaines + legacyOverall), gère override et réinitialisation', () => {
      const baseRobins: Rob2ArticleEvaluation = {
        recordId: 'pmid:50000002',
        pmid: '50000002',
        tool: 'robins_i',
        sourceType: 'fulltext_pdf',
        studyDesign: 'observational',
        d1: 'low',
        d2: 'low',
        d3: 'low',
        d4: 'low',
        d5: 'low',
        overall: 'low',
        signalingQuestions: ROBINS_I_SIGNALING_QUESTIONS.map((sq) => ({
          id: sq.id,
          answer:
            sq.id === '2.2' || sq.id === '3.1' || sq.id === '4.2' || sq.id === '5.1' || sq.id === '6.2' || sq.id === '7.1' || sq.id === '7.2'
              ? ('Y' as const)
              : ('N' as const),
          quote: 'Cohort quote.',
          page: 3
        })),
        robinsI: {
          d1: 'low',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'low',
          d6: 'low',
          d7: 'low',
          overall: 'low'
        }
      };

      // Passage de 7.1 -> 'N' et 7.2 -> 'N' -> D7 devient 'critical' -> overall 'critical' et legacyOverall 'high'
      const step1 = applySignalingQuestionUpdate(baseRobins, '7.1', 'N');
      const step2 = applySignalingQuestionUpdate(step1, '7.2', 'N');
      expect(step2.robinsI?.d7).toBe('critical');
      expect(step2.robinsI?.overall).toBe('critical');
      expect(step2.overall).toBe('high');

      // Override D7 -> 'moderate'
      const overridden = applyRobDomainOverride(step2, 'd7', 'moderate', 'SAP vérifié en annexe');
      expect(overridden.robinsI?.d7).toBe('moderate');
      expect(overridden.robinsI?.overall).toBe('moderate');
      expect(overridden.overall).toBe('moderate');

      // Réinitialisation -> retour à 'critical'
      const reset = clearRobDomainOverride(overridden, 'd7');
      expect(reset.robinsI?.d7).toBe('critical');
      expect(reset.overall).toBe('high');
    });
  });

  describe('2. buildReadingMatrixRows + exportExtendedReadingMatrixCsv (24 col.) vs exportReadingMatrixCsv (15 col. intactes)', () => {
    it('préserve strictement les 15 colonnes de exportReadingMatrixCsv et exporte les 24 colonnes étendues avec anti-injection CSV', () => {
      const articles: ScreenedArticle[] = [
        {
          id: 'pmid:51000001',
          pmid: '51000001',
          identifiers: { pmid: '51000001', doi: '10.1136/bmj.2025.001' },
          sources: ['pubmed'],
          title: 'Primary care RCT of melatonin',
          authors: 'Dupont A',
          source: 'BMJ',
          pubDate: '2025',
          abstract: 'Double-blind randomized controlled trial.',
          meshHeadings: [],
          publicationTypes: ['Randomized Controlled Trial'],
          status: 'included',
          url: 'https://pubmed.ncbi.nlm.nih.gov/51000001/'
        }
      ];

      const evaluations: Record<string, Rob2ArticleEvaluation> = {
        'pmid:51000001': {
          recordId: 'pmid:51000001',
          pmid: '51000001',
          tool: 'rob2',
          sourceType: 'fulltext_pdf',
          studyDesign: 'rct',
          d1: 'low',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'low',
          overall: 'low',
          justification: 'Faible risque de biais confirmé sur PDF.',
          extractedData: {
            sampleSize: '=SUM(210,210) patients',
            populationSetting: 'Adultes en soins primaires (âge moyen 62 ans)',
            interventionRegimen: 'Mélatonine LP 2 mg/j',
            comparatorRegimen: 'Placebo apparié',
            followUpDuration: '12 semaines',
            primaryOutcomeResult: 'PSQI -2,4 pts (IC 95 % -3,2 à -1,6 ; p < 0,001)',
            keyAdverseEvents: 'Somnolence légère 4,3 % vs 3,8 %',
            fundingAndCoi: 'Financement public universitaire, aucun COI',
            pages: { sampleSize: 2, primaryOutcomeResult: 5 }
          }
        }
      };

      const rows = buildReadingMatrixRows(articles, evaluations, { locale: 'fr' });
      expect(rows).toHaveLength(1);
      expect(rows[0].robSourceType).toBe('fulltext_pdf');
      expect(rows[0].extractedData?.primaryOutcomeResult).toContain('PSQI -2,4 pts');

      // Contrat strict exportReadingMatrixCsv : exactement 15 colonnes
      const standardCsv = exportReadingMatrixCsv(rows, 'fr');
      const standardHeaderCols = standardCsv.replace(/^\uFEFF/, '').split('\r\n')[0].split(',');
      expect(standardHeaderCols).toHaveLength(15);

      // Export étendu : 15 + 1 source + 8 cliniques = 24 colonnes + échappement anti-injection sur "=SUM..."
      const extendedCsv = exportExtendedReadingMatrixCsv(rows, 'fr');
      const extendedLines = extendedCsv.replace(/^\uFEFF/, '').split('\r\n');
      expect(extendedLines[0].split(',')).toHaveLength(24);
      expect(extendedCsv).toContain('"Effectif (N)","Population / Cadre","Intervention","Comparateur"');
      expect(extendedCsv).toContain('"\'=SUM(210,210) patients"');
      expect(extendedCsv).toContain('"PDF texte intégral"');
    });
  });

  describe('3. generatePrismaReportText : wording inchangé sans PDF vs wording texte intégral avec PDF', () => {
    const baseStats = {
      identifiedTotal: 150,
      pubmedCount: 150,
      embaseCount: 0,
      cochraneCount: 0,
      duplicatesRemoved: 0,
      screened: 150,
      excludedScreening: 130,
      fullTextAssessed: 20,
      excludedFullText: 0,
      includedFinal: 12
    };
    const basePico = {
      p: 'Adultes avec insomnie chronique',
      i: 'Mélatonine',
      c: 'Placebo',
      o: 'Qualité du sommeil'
    };

    it('conserve le wording préparatoire exact lorsqu aucune étude n a sourceType === fulltext_pdf', () => {
      const reportNoPdf = generatePrismaReportText('("Melatonin"[Mesh])', baseStats, {
        pico: basePico,
        locale: 'fr',
        robEvaluations: {
          'pmid:1': {
            recordId: 'pmid:1',
            pmid: '1',
            d1: 'moderate',
            d2: 'moderate',
            d3: 'moderate',
            d4: 'moderate',
            d5: 'moderate',
            overall: 'moderate',
            sourceType: 'abstract',
            tool: 'rob2'
          }
        }
      });

      expect(reportNoPdf).toContain('Pré-repérage indicatif sur titre/résumé (MeSHcraft Studio)');
      expect(reportNoPdf).not.toContain('Évaluation du risque de biais sur texte intégral PDF');
    });

    it('génère la mention texte intégral RoB 2 (ITT) / ROBINS-I et extraction chiffrée dès qu au moins 1 PDF est évalué (FR et EN)', () => {
      const pdfRobMap: Record<string, Rob2ArticleEvaluation> = {
        'pmid:1': {
          recordId: 'pmid:1',
          pmid: '1',
          tool: 'rob2',
          sourceType: 'fulltext_pdf',
          rob2Variant: 'assignment_itt',
          d1: 'low',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'low',
          overall: 'low',
          extractedData: { sampleSize: 'N = 420' }
        },
        'pmid:2': {
          recordId: 'pmid:2',
          pmid: '2',
          tool: 'robins_i',
          sourceType: 'fulltext_pdf',
          d1: 'moderate',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'low',
          overall: 'moderate'
        },
        'pmid:3': {
          recordId: 'pmid:3',
          pmid: '3',
          tool: 'rob2',
          sourceType: 'abstract',
          d1: 'moderate',
          d2: 'moderate',
          d3: 'moderate',
          d4: 'moderate',
          d5: 'moderate',
          overall: 'moderate'
        }
      };

      const frReport = generatePrismaReportText('("Melatonin"[Mesh])', baseStats, {
        pico: basePico,
        locale: 'fr',
        robEvaluations: pdfRobMap
      });
      expect(frReport).toContain('Évaluation du risque de biais sur texte intégral PDF');
      expect(frReport).toContain('Cochrane RoB 2 — effet d\'assignation à l\'intervention (ITT, 5 domaines, 22 questions de signalisation déterministes ; n = 1)');
      expect(frReport).toContain('grille structurée ROBINS-I à 7 domaines');
      expect(frReport).toContain('Extraction chiffrée assistée sur texte intégral PDF');
      expect(frReport).toContain('Études restantes (1)');

      const enReport = generatePrismaReportText('("Melatonin"[Mesh])', baseStats, {
        pico: basePico,
        locale: 'en',
        robEvaluations: pdfRobMap
      });
      expect(enReport).toContain('Full-text PDF risk of bias appraisal');
      expect(enReport).toContain('Cochrane RoB 2 — effect of assignment to intervention (ITT, 5 domains, 22 deterministic signaling questions; n = 1)');
      expect(enReport).toContain('structured 7-domain ROBINS-I grid');
      expect(enReport).toContain('Remaining studies (1)');
    });
  });
});
