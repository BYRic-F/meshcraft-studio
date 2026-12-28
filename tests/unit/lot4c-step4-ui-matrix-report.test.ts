import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  applyRobDomainOverride,
  applySignalingQuestionUpdate,
  clearRobDomainOverride,
  getOverallRobBadgeStyle,
  resolveEffectiveRobinsIJudgment
} from '../../src/components/prisma/prismaHelpers';
import {
  ROB2_ITT_SIGNALING_QUESTIONS,
  ROBINS_I_SIGNALING_QUESTIONS,
  computeRobinsIDomain6
} from '../../src/services/robDecisionEngine';
import {
  buildReadingMatrixRows,
  exportExtendedReadingMatrixCsv,
  exportReadingMatrixCsv,
  exportReadingMatrixMarkdown,
  exportRobvisCsv,
  resolveMatrixOverallRob
} from '../../src/services/rayyanAndMatrixService';
import { buildReadingMatrixXlsxPayload } from '../../src/services/matrixExcelExport';
import {
  cleanAndPreparePdfTextForLlm,
  rejoinPdfHyphenation
} from '../../src/services/pdfTextExtractor';
import { getRoleModelConfig } from '../../src/services/modelRegistry';
import { generatePrismaReportText } from '../../src/services/prismaReport';
import type { ScreenedArticle } from '../../src/services/agentScreener';
import {
  hasProtocolOrRegistryIdentifier,
  type Rob2ArticleEvaluation
} from '../../src/services/localAiService';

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
      expect(frReport).toContain('grille adaptée de ROBINS-I (7 domaines · 17 questions de signalisation clés');
      expect(frReport).toContain('Extraction chiffrée assistée sur texte intégral PDF');
      expect(frReport).toContain('Études restantes (1)');

      const enReport = generatePrismaReportText('("Melatonin"[Mesh])', baseStats, {
        pico: basePico,
        locale: 'en',
        robEvaluations: pdfRobMap
      });
      expect(enReport).toContain('Full-text PDF risk of bias appraisal');
      expect(enReport).toContain('Cochrane RoB 2 — effect of assignment to intervention (ITT, 5 domains, 22 deterministic signaling questions; n = 1)');
      expect(enReport).toContain('adapted ROBINS-I checklist (7 domains · 17 key signaling questions');
      expect(enReport).toContain('Remaining studies (1)');
    });
  });

  describe('4. Mini-lot finition Étape 4 (WHO ICTRP, mapping Mode 1 ROBINS-I, césures PDF, D6 & Markdown ROBINS-I)', () => {
    it('reconnaît tous les registres primaires OMS ICTRP (jRCT, UMIN, ChiCTR, CTRI, KCT, TCTR, PACTR, IRCT, DRKS, ACTRN, RBR)', () => {
      const registrySamples = [
        'Trial registered at jRCT2032230353.',
        'Japanese trial UMIN000012345 completed.',
        'Chinese clinical trial ChiCTR-IOR-17012345.',
        'Indian registry CTRI/2024/05/067890.',
        'Korean registry KCT0001234.',
        'Thai registry TCTR20240101001.',
        'Pan African PACTR202401123456789.',
        'Iranian registry IRCT20240101012345N1.',
        'German registry DRKS00012345.',
        'Australian registry ACTRN12624000123456.',
        'Brazilian registry RBR-2abcde.'
      ];
      for (const abstract of registrySamples) {
        expect(hasProtocolOrRegistryIdentifier({ title: 'RCT', abstract })).toBe(true);
      }
      expect(getRoleModelConfig('extract_study_data').timeoutMs).toBe(65000);
    });

    it('applique le mapping sémantique Mode 1 ROBINS-I (d1->D1, D2=NI, D3=NI, d2->D4, d3->D5, d4->D6, d5->D7)', () => {
      const mode1ObsEval: Rob2ArticleEvaluation = {
        recordId: 'pmid:61000001',
        pmid: '61000001',
        tool: 'robins_i',
        sourceType: 'abstract',
        studyDesign: 'observational',
        d1: 'high',     // -> D1 Confusion = serious
        d2: 'low',      // -> D4 Déviations = low
        d3: 'moderate', // -> D5 Données manquantes = moderate
        d4: 'low',      // -> D6 Mesure du critère = low
        d5: 'high',     // -> D7 Résultat rapporté = serious
        overall: 'high' // -> Overall = serious
      };

      expect(resolveEffectiveRobinsIJudgment(mode1ObsEval, 'd1')).toBe('serious');
      expect(resolveEffectiveRobinsIJudgment(mode1ObsEval, 'd2')).toBe('ni');
      expect(resolveEffectiveRobinsIJudgment(mode1ObsEval, 'd3')).toBe('ni');
      expect(resolveEffectiveRobinsIJudgment(mode1ObsEval, 'd4')).toBe('low');
      expect(resolveEffectiveRobinsIJudgment(mode1ObsEval, 'd5')).toBe('moderate');
      expect(resolveEffectiveRobinsIJudgment(mode1ObsEval, 'd6')).toBe('low');
      expect(resolveEffectiveRobinsIJudgment(mode1ObsEval, 'd7')).toBe('serious');
      expect(resolveEffectiveRobinsIJudgment(mode1ObsEval, 'overall')).toBe('serious');

      const csv = exportRobvisCsv(
        [
          {
            id: 'pmid:61000001',
            pmid: '61000001',
            title: 'Cohort study',
            authors: 'Moreau P',
            source: 'BMJ',
            pubDate: '2025',
            abstract: 'Cohort study.',
            meshHeadings: [],
            publicationTypes: ['Observational Study'],
            status: 'included',
            url: 'https://pubmed.ncbi.nlm.nih.gov/61000001/'
          }
        ],
        { 'pmid:61000001': mode1ObsEval },
        'robins_i'
      );
      expect(csv).toContain(
        '"Moreau P (2025)","Serious","No information","No information","Low","Moderate","Low","Serious","Serious"'
      );
    });

    it('recolle les césures typographiques latines et cyrilliques sans altérer les vrais mots composés', () => {
      const raw = 'Clinical per - formance in double-blind placebo-controlled trial and про - верки данных.';
      const fixed = rejoinPdfHyphenation(raw);
      expect(fixed).toContain('performance');
      expect(fixed).toContain('проверки');
      expect(fixed).toContain('double-blind');
      expect(fixed).toContain('placebo-controlled');

      const prepared = cleanAndPreparePdfTextForLlm([
        { pageNumber: 1, text: 'Methods: treat - ment per - formance in double-blind patients\nпро -\nверки данных.' }
      ]);
      expect(prepared.text).toContain('treatment');
      expect(prepared.text).toContain('performance');
      expect(prepared.text).toContain('проверки');
      expect(prepared.text).toContain('double-blind');
    });

    it('calibre ROBINS-I D6 : non-comparabilité avérée (6.1=Y, 6.2=N) -> critical ; biais plausible (6.1=PY, 6.2=PN) ou comparable (6.1=Y/PY, 6.2=Y/PY) -> serious', () => {
      expect(computeRobinsIDomain6({ '6.1': 'Y', '6.2': 'Y' })).toBe('serious');
      expect(computeRobinsIDomain6({ '6.1': 'PY', '6.2': 'PY' })).toBe('serious');
      expect(computeRobinsIDomain6({ '6.1': 'Y', '6.2': 'N' })).toBe('critical');
      expect(computeRobinsIDomain6({ '6.1': 'PY', '6.2': 'PN' })).toBe('serious');
      expect(computeRobinsIDomain6({ '6.1': 'N', '6.2': 'Y' })).toBe('low');
    });

    it('affiche les 7 domaines et le risque global ROBINS-I réels dans exportReadingMatrixMarkdown (8 colonnes intactes)', () => {
      const articles: ScreenedArticle[] = [
        {
          id: 'pmid:62000001',
          pmid: '62000001',
          identifiers: { pmid: '62000001' },
          sources: ['pubmed'],
          title: 'Observational cohort on PPI',
          authors: 'Lefevre M',
          source: 'Lancet',
          pubDate: '2025',
          abstract: 'Retrospective cohort study.',
          meshHeadings: [],
          publicationTypes: ['Observational Study'],
          status: 'included',
          url: 'https://pubmed.ncbi.nlm.nih.gov/62000001/'
        }
      ];
      const robMap: Record<string, Rob2ArticleEvaluation> = {
        'pmid:62000001': {
          recordId: 'pmid:62000001',
          pmid: '62000001',
          tool: 'robins_i',
          sourceType: 'fulltext_pdf',
          studyDesign: 'observational',
          d1: 'high',
          d2: 'high',
          d3: 'low',
          d4: 'moderate',
          d5: 'high',
          overall: 'high',
          robinsI: {
            d1: 'critical',
            d2: 'serious',
            d3: 'low',
            d4: 'moderate',
            d5: 'low',
            d6: 'serious',
            d7: 'serious',
            overall: 'critical'
          }
        }
      };

      const rows = buildReadingMatrixRows(articles, robMap, { locale: 'fr' });
      const md = exportReadingMatrixMarkdown(rows, 'fr');
      expect(md).toContain(
        '| Référence | Sources | Auteur (Année) | Plan d\'étude & Statut | Synthèse titre/résumé | RoB (ROBINS-I) | Risque de biais | Notes / Limites |'
      );
      expect(md).toContain(
        'ROBINS-I D1:Critique / D2:Sérieux / D3:Faible / D4:Modéré / D5:Faible / D6:Sérieux / D7:Sérieux'
      );
      expect(md).toContain('| Critique |');
    });

    it('unifie la restitution ROBINS-I (Critique / Sérieux) vs RoB 2 (Élevé) entre Matrice, Aperçu Chapitre Méthodes, Markdown et Excel (FR & EN)', () => {
      const articles: ScreenedArticle[] = [
        {
          id: 'pmid:63000001',
          pmid: '63000001',
          identifiers: { pmid: '63000001' },
          sources: ['pubmed'],
          title: 'Lazarus B cohort study',
          authors: 'Lazarus B',
          source: 'JAMA Intern Med',
          pubDate: '2016',
          abstract: 'Cohort study.',
          meshHeadings: [],
          publicationTypes: ['Observational Study'],
          status: 'included',
          url: 'https://pubmed.ncbi.nlm.nih.gov/63000001/'
        },
        {
          id: 'pmid:63000002',
          pmid: '63000002',
          identifiers: { pmid: '63000002' },
          sources: ['pubmed'],
          title: 'Serious risk cohort study',
          authors: 'Dupont C',
          source: 'Kidney Int',
          pubDate: '2023',
          abstract: 'Cohort study.',
          meshHeadings: [],
          publicationTypes: ['Observational Study'],
          status: 'included',
          url: 'https://pubmed.ncbi.nlm.nih.gov/63000002/'
        },
        {
          id: 'pmid:63000003',
          pmid: '63000003',
          identifiers: { pmid: '63000003' },
          sources: ['pubmed'],
          title: 'Open-label RCT',
          authors: 'Smith J',
          source: 'Lancet',
          pubDate: '2024',
          abstract: 'Randomized controlled trial.',
          meshHeadings: [],
          publicationTypes: ['Randomized Controlled Trial'],
          status: 'included',
          url: 'https://pubmed.ncbi.nlm.nih.gov/63000003/'
        }
      ];

      const robMap: Record<string, Rob2ArticleEvaluation> = {
        'pmid:63000001': {
          recordId: 'pmid:63000001',
          pmid: '63000001',
          tool: 'robins_i',
          sourceType: 'fulltext_pmc',
          studyDesign: 'observational',
          d1: 'high',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'low',
          overall: 'high',
          robinsI: {
            d1: 'critical',
            d2: 'low',
            d3: 'low',
            d4: 'low',
            d5: 'low',
            d6: 'low',
            d7: 'low',
            overall: 'critical'
          }
        },
        'pmid:63000002': {
          recordId: 'pmid:63000002',
          pmid: '63000002',
          tool: 'robins_i',
          sourceType: 'fulltext_pdf',
          studyDesign: 'observational',
          d1: 'high',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'low',
          overall: 'high',
          robinsI: {
            d1: 'serious',
            d2: 'low',
            d3: 'low',
            d4: 'low',
            d5: 'low',
            d6: 'low',
            d7: 'low',
            overall: 'serious'
          }
        },
        'pmid:63000003': {
          recordId: 'pmid:63000003',
          pmid: '63000003',
          tool: 'rob2',
          sourceType: 'fulltext_pdf',
          studyDesign: 'rct',
          d1: 'high',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'low',
          overall: 'high'
        }
      };

      const rowsFr = buildReadingMatrixRows(articles, robMap, { locale: 'fr' });
      const [criticalFr, seriousFr, rob2HighFr] = rowsFr.map((r) => resolveMatrixOverallRob(r, 'fr'));
      expect(criticalFr.badgeLabel).toBe('Critique');
      expect(criticalFr.markdownLabel).toBe('Critique');
      expect(criticalFr.tone).toBe('critical');
      expect(getOverallRobBadgeStyle(criticalFr.tone).pillClass).toContain('bg-rose-950');

      expect(seriousFr.badgeLabel).toBe('Sérieux');
      expect(seriousFr.markdownLabel).toBe('Sérieux');
      expect(seriousFr.tone).toBe('high_or_serious');

      expect(rob2HighFr.badgeLabel).toBe('Élevé');
      expect(rob2HighFr.markdownLabel).toBe('Élevé');
      expect(rob2HighFr.tone).toBe('high_or_serious');

      const rowsEn = buildReadingMatrixRows(articles, robMap, { locale: 'en' });
      const [criticalEn, seriousEn, rob2HighEn] = rowsEn.map((r) => resolveMatrixOverallRob(r, 'en'));
      expect(criticalEn.badgeLabel).toBe('Critical');
      expect(seriousEn.badgeLabel).toBe('Serious');
      expect(rob2HighEn.badgeLabel).toBe('High');

      // Vérifie la parité dans le tableau Markdown joint au Chapitre Méthodes
      const mdFr = exportReadingMatrixMarkdown(rowsFr, 'fr');
      const mdLinesFr = mdFr.trim().split('\n');
      expect(mdLinesFr[2]).toContain('| Critique |');
      expect(mdLinesFr[2]).not.toContain('| Élevé |');
      expect(mdLinesFr[3]).toContain('| Sérieux |');
      expect(mdLinesFr[3]).not.toContain('| Élevé |');
      expect(mdLinesFr[4]).toContain('| Élevé |');

      // Vérifie la parité dans l'export Excel (.xlsx)
      const xlsxFr = buildReadingMatrixXlsxPayload(rowsFr, 'fr');
      expect((xlsxFr.rows[1][9] as { value?: unknown }).value).toBe('Critique');
      expect((xlsxFr.rows[2][9] as { value?: unknown }).value).toBe('Sérieux');
      expect((xlsxFr.rows[3][9] as { value?: unknown }).value).toBe('Élevé');

      // Garde-fou statique : Step4ReportTab utilise MatrixRobBadge (et non RobLevelBadge)
      const synthesisSource = readFileSync(
        resolve(process.cwd(), 'src/components/prisma/Step4SynthesisViews.tsx'),
        'utf-8'
      );
      const reportTabStart = synthesisSource.indexOf('export function Step4ReportTab');
      expect(reportTabStart).toBeGreaterThan(-1);
      const reportTabSlice = synthesisSource.slice(reportTabStart);
      expect(reportTabSlice).toContain('<MatrixRobBadge row={row} />');
      expect(reportTabSlice).not.toContain('<RobLevelBadge level={row.riskOfBiasOverall} />');
    });
  });
});
