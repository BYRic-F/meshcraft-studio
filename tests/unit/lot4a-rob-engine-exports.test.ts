import { describe, it, expect } from 'vitest';
import {
  ROB2_DOMAINS,
  ROB2_ITT_SIGNALING_QUESTIONS,
  ROBINS_I_DOMAINS,
  ROBINS_I_SIGNALING_QUESTIONS,
  computeRob2Domain1,
  computeRob2Domain2Itt,
  computeRob2Domain3,
  computeRob2Domain4,
  computeRob2Domain5,
  computeRobinsIDomain1,
  computeRobinsIDomain3,
  computeRobinsIDomain6,
  computeRobinsIOverallRating,
  evaluateRob2FromSignalingQuestions,
  evaluateRobinsIFromSignalingQuestions,
  mapRobinsIToLegacyOverall,
  type SignalingAnswer
} from '../../src/services/robDecisionEngine';
import {
  buildPrisma2020FlowSvg,
  buildRobSummaryBarSvg,
  buildRobTrafficLightSvg
} from '../../src/services/step4VisualExports';
import { exportRobvisCsv } from '../../src/services/rayyanAndMatrixService';
import type { ScreenedArticle } from '../../src/services/agentScreener';
import type { Rob2ArticleEvaluation } from '../../src/services/localAiService';
import { remapRobEvaluationsToCanonicalIds } from '../../src/services/reviewStorageService';
import { stripSensitiveKeys, utf8ByteLength } from '../../functions/_shared/reviews';

describe('Lot 4A — Moteur RoB 2 / ROBINS-I déterministe, Exports SVG/PNG & CSV robvis', () => {
  describe('1. RoB 2 (ITT — Sterne et al. BMJ 2019) : 22 SQ & arbres de décision D1–D5', () => {
    it('expose exactement les 5 domaines et 22 questions de signalisation bilingues FR/EN', () => {
      expect(ROB2_DOMAINS).toHaveLength(5);
      expect(ROB2_ITT_SIGNALING_QUESTIONS).toHaveLength(22);
      for (const sq of ROB2_ITT_SIGNALING_QUESTIONS) {
        expect(sq.labelFr.trim().length).toBeGreaterThan(10);
        expect(sq.labelEn.trim().length).toBeGreaterThan(10);
      }
    });

    it('calcule fidèlement toutes les branches critiques de D1 (randomisation)', () => {
      // 1.2 = N/PN -> toujours high
      expect(computeRob2Domain1({ '1.1': 'Y', '1.2': 'N', '1.3': 'N' })).toBe('high');
      expect(computeRob2Domain1({ '1.1': 'Y', '1.2': 'PN', '1.3': 'N' })).toBe('high');
      // 1.2 = Y/PY & 1.1 = Y/PY/NI & 1.3 = N/PN/NI -> low
      expect(computeRob2Domain1({ '1.1': 'Y', '1.2': 'Y', '1.3': 'N' })).toBe('low');
      expect(computeRob2Domain1({ '1.1': 'NI', '1.2': 'PY', '1.3': 'NI' })).toBe('low');
      // 1.2 = Y/PY & 1.3 = Y -> moderate
      expect(computeRob2Domain1({ '1.1': 'Y', '1.2': 'Y', '1.3': 'Y' })).toBe('moderate');
      // 1.2 = NI & 1.1 = NI & 1.3 = N -> moderate
      expect(computeRob2Domain1({ '1.1': 'NI', '1.2': 'NI', '1.3': 'N' })).toBe('moderate');
      // 1.2 = NI & 1.3 = Y -> high
      expect(computeRob2Domain1({ '1.1': 'Y', '1.2': 'NI', '1.3': 'Y' })).toBe('high');
    });

    it('calcule fidèlement D2 (ITT) avec skip logic 2.1/2.2 et combinaison Partie 1 + Partie 2 (2.6/2.7)', () => {
      // Double aveugle (2.1=N, 2.2=N) -> Partie 1 ignore 2.3–2.5 même si mal renseignés ; 2.6=Y -> low
      expect(
        computeRob2Domain2Itt({
          '2.1': 'N',
          '2.2': 'PN',
          '2.3': 'Y',
          '2.4': 'Y',
          '2.5': 'N',
          '2.6': 'Y',
          '2.7': 'Y'
        })
      ).toBe('low');

      // Ouvert (2.1=Y) sans déviation (2.3=N) + ITT (2.6=Y) -> low
      expect(computeRob2Domain2Itt({ '2.1': 'Y', '2.2': 'Y', '2.3': 'N', '2.6': 'Y' })).toBe('low');
      // Ouvert + 2.3=NI + 2.6=Y -> moderate
      expect(computeRob2Domain2Itt({ '2.1': 'Y', '2.2': 'Y', '2.3': 'NI', '2.6': 'Y' })).toBe('moderate');
      // Déviations affectant le critère mais équilibrées (2.3=Y, 2.4=Y, 2.5=Y) + ITT -> moderate
      expect(
        computeRob2Domain2Itt({ '2.1': 'Y', '2.2': 'Y', '2.3': 'Y', '2.4': 'Y', '2.5': 'Y', '2.6': 'Y' })
      ).toBe('moderate');
      // Déviations déséquilibrées (2.5=N) -> high
      expect(
        computeRob2Domain2Itt({ '2.1': 'Y', '2.2': 'Y', '2.3': 'Y', '2.4': 'Y', '2.5': 'N', '2.6': 'Y' })
      ).toBe('high');
      // Partie 2 : pas d'ITT (2.6=N) + impact faible (2.7=N) -> moderate ; impact substantiel (2.7=Y/NI) -> high
      expect(computeRob2Domain2Itt({ '2.1': 'N', '2.2': 'N', '2.6': 'N', '2.7': 'PN' })).toBe('moderate');
      expect(computeRob2Domain2Itt({ '2.1': 'N', '2.2': 'N', '2.6': 'N', '2.7': 'Y' })).toBe('high');
    });

    it('calcule fidèlement D3 (données manquantes), D4 (mesure) et D5 (sélection résultat)', () => {
      // D3 skip logic & anti-cascade NI -> moderate
      expect(computeRob2Domain3({ '3.1': 'Y', '3.2': 'N', '3.3': 'Y', '3.4': 'Y' })).toBe('low');
      expect(computeRob2Domain3({ '3.1': 'N', '3.2': 'PY', '3.3': 'Y', '3.4': 'Y' })).toBe('low');
      expect(computeRob2Domain3({ '3.1': 'N', '3.2': 'N', '3.3': 'PN', '3.4': 'Y' })).toBe('low');
      expect(computeRob2Domain3({ '3.1': 'N', '3.2': 'N', '3.3': 'Y', '3.4': 'PN' })).toBe('moderate');
      // Full-NI ou 3.3=NI sans 3.4=Y/PY -> moderate (jamais high)
      expect(computeRob2Domain3({ '3.1': 'NI', '3.2': 'NI', '3.3': 'NI', '3.4': 'NI' })).toBe('moderate');
      expect(computeRob2Domain3({ '3.1': 'N', '3.2': 'NI', '3.3': 'NI', '3.4': 'NI' })).toBe('moderate');
      // Attrition avérée (3.1=N/PN) sans preuve (3.2=N/PN/NI) + dépendance probable -> high
      expect(computeRob2Domain3({ '3.1': 'N', '3.2': 'N', '3.3': 'Y', '3.4': 'Y' })).toBe('high');
      expect(computeRob2Domain3({ '3.1': 'PN', '3.2': 'NI', '3.3': 'Y', '3.4': 'NI' })).toBe('high');
      expect(computeRob2Domain3({ '3.1': 'N', '3.2': 'N', '3.3': 'NI', '3.4': 'PY' })).toBe('high');

      // D4 branches
      expect(computeRob2Domain4({ '4.1': 'Y', '4.2': 'N', '4.3': 'N' })).toBe('high');
      expect(computeRob2Domain4({ '4.1': 'N', '4.2': 'PY', '4.3': 'N' })).toBe('high');
      expect(computeRob2Domain4({ '4.1': 'N', '4.2': 'NI', '4.3': 'N' })).toBe('moderate');
      expect(computeRob2Domain4({ '4.1': 'N', '4.2': 'N', '4.3': 'N' })).toBe('low');
      expect(computeRob2Domain4({ '4.1': 'N', '4.2': 'N', '4.3': 'Y', '4.4': 'PN' })).toBe('low');
      expect(computeRob2Domain4({ '4.1': 'N', '4.2': 'N', '4.3': 'Y', '4.4': 'Y', '4.5': 'PN' })).toBe('moderate');
      expect(computeRob2Domain4({ '4.1': 'N', '4.2': 'N', '4.3': 'Y', '4.4': 'Y', '4.5': 'Y' })).toBe('high');

      // D5 branches
      expect(computeRob2Domain5({ '5.1': 'Y', '5.2': 'N', '5.3': 'PN' })).toBe('low');
      expect(computeRob2Domain5({ '5.1': 'NI', '5.2': 'N', '5.3': 'N' })).toBe('moderate');
      expect(computeRob2Domain5({ '5.1': 'Y', '5.2': 'Y', '5.3': 'N' })).toBe('high');
      expect(computeRob2Domain5({ '5.1': 'Y', '5.2': 'N', '5.3': 'PY' })).toBe('high');
    });

    it('agrège le risque global, signale multipleSomeConcernsWarning (>= 3 moderate) et trace domainOverrides', () => {
      const allLowAnswers: Record<string, SignalingAnswer> = {
        '1.1': 'Y', '1.2': 'Y', '1.3': 'N',
        '2.1': 'N', '2.2': 'N', '2.6': 'Y',
        '3.1': 'Y',
        '4.1': 'N', '4.2': 'N', '4.3': 'N',
        '5.1': 'Y', '5.2': 'N', '5.3': 'N'
      };
      const lowRes = evaluateRob2FromSignalingQuestions(allLowAnswers);
      expect(lowRes.overall).toBe('low');
      expect(lowRes.multipleSomeConcernsWarning).toBe(false);

      // 3 domaines en moderate -> overall moderate + warning true
      const multiModRes = evaluateRob2FromSignalingQuestions({
        ...allLowAnswers,
        '1.2': 'NI', // d1 moderate
        '2.1': 'Y', '2.2': 'Y', '2.3': 'NI', // d2 moderate
        '5.1': 'NI' // d5 moderate
      });
      expect(multiModRes.overall).toBe('moderate');
      expect(multiModRes.multipleSomeConcernsWarning).toBe(true);

      // Override manuel sur d1 -> remplace d1 et overall tout en gardant computedDomains intact
      const overridden = evaluateRob2FromSignalingQuestions(allLowAnswers, {
        d1: { judgment: 'high', reason: 'Déséquilibre majeur confirmé en annexe', updatedAt: '2026-12-23' }
      });
      expect(overridden.computedDomains.d1).toBe('low');
      expect(overridden.d1).toBe('high');
      expect(overridden.overall).toBe('high');
    });
  });

  describe('2. ROBINS-I structuré (7 domaines, échelle 5 niveaux & projection rétrocompatible)', () => {
    it('expose 7 domaines et 17 SQ bilingues et calcule tous les niveaux + agrégation globale', () => {
      expect(ROBINS_I_DOMAINS).toHaveLength(7);
      expect(ROBINS_I_SIGNALING_QUESTIONS).toHaveLength(17);

      const allLow = evaluateRobinsIFromSignalingQuestions({
        '1.1': 'N',
        '2.1': 'N', '2.2': 'Y',
        '3.1': 'Y', '3.2': 'N',
        '4.1': 'N', '4.2': 'Y',
        '5.1': 'Y', '5.2': 'N',
        '6.1': 'N', '6.2': 'Y',
        '7.1': 'Y', '7.2': 'Y'
      });
      expect(allLow.overall).toBe('low');
      expect(allLow.legacyOverall).toBe('low');

      // Confusion contrôlée -> d1 moderate -> overall moderate
      const moderateObs = evaluateRobinsIFromSignalingQuestions({
        '1.1': 'Y', '1.2': 'Y', '1.3': 'Y',
        '2.1': 'N', '2.2': 'Y',
        '3.1': 'Y', '3.2': 'N',
        '4.1': 'N', '4.2': 'Y',
        '5.1': 'Y', '5.2': 'N',
        '6.1': 'N', '6.2': 'Y',
        '7.1': 'Y', '7.2': 'Y'
      });
      expect(moderateObs.d1).toBe('moderate');
      expect(moderateObs.overall).toBe('moderate');
      expect(moderateObs.legacyOverall).toBe('moderate');

      // Confusion non contrôlée & non mesurée -> critical
      const criticalObs = evaluateRobinsIFromSignalingQuestions({
        '1.1': 'Y', '1.2': 'N', '1.3': 'N',
        '2.1': 'N', '2.2': 'Y',
        '3.1': 'Y', '3.2': 'N',
        '4.1': 'N', '4.2': 'Y',
        '5.1': 'Y', '5.2': 'N',
        '6.1': 'N', '6.2': 'Y',
        '7.1': 'Y', '7.2': 'Y'
      });
      expect(criticalObs.d1).toBe('critical');
      expect(criticalObs.overall).toBe('critical');
      expect(criticalObs.legacyOverall).toBe('high');

      // Priorité globale ROBINS-I : critical > serious > ni > moderate > low
      expect(computeRobinsIOverallRating(['low', 'moderate', 'ni'])).toBe('ni');
      expect(computeRobinsIOverallRating(['low', 'ni', 'serious'])).toBe('serious');
      expect(computeRobinsIOverallRating(['serious', 'critical', 'ni'])).toBe('critical');
      expect(mapRobinsIToLegacyOverall('critical')).toBe('high');
      expect(mapRobinsIToLegacyOverall('serious')).toBe('high');
      expect(mapRobinsIToLegacyOverall('moderate')).toBe('moderate');
      expect(mapRobinsIToLegacyOverall('ni')).toBe('moderate');
      expect(mapRobinsIToLegacyOverall('low')).toBe('low');

      // Micro-calibration ROBINS-I D1, D3, D6 : critical réservé aux défaillances majeures avérées
      // D1 : confusion résiduelle (1.2=PN ou 1 seul critère N/PN/NI) -> serious ; absence avérée contrôle (1.2=N) + 1.3=N/PN -> critical
      expect(computeRobinsIDomain1({ '1.1': 'Y', '1.2': 'Y', '1.3': 'NI' })).toBe('serious');
      expect(computeRobinsIDomain1({ '1.1': 'Y', '1.2': 'Y', '1.3': 'PN' })).toBe('serious');
      expect(computeRobinsIDomain1({ '1.1': 'Y', '1.2': 'NI', '1.3': 'Y' })).toBe('serious');
      expect(computeRobinsIDomain1({ '1.1': 'Y', '1.2': 'N', '1.3': 'Y' })).toBe('serious');
      expect(computeRobinsIDomain1({ '1.1': 'Y', '1.2': 'N', '1.3': 'NI' })).toBe('serious');
      expect(computeRobinsIDomain1({ '1.1': 'Y', '1.2': 'PN', '1.3': 'PN' })).toBe('serious');
      expect(computeRobinsIDomain1({ '1.1': 'Y', '1.2': 'PN', '1.3': 'N' })).toBe('serious');
      expect(computeRobinsIDomain1({ '1.1': 'Y', '1.2': 'N', '1.3': 'PN' })).toBe('critical');
      expect(computeRobinsIDomain1({ '1.1': 'PY', '1.2': 'N', '1.3': 'N' })).toBe('critical');

      // D3 : critical uniquement si 3.1=N/PN ET 3.2=Y/PY ; un seul problème -> serious ; seul 3.1=NI -> moderate
      expect(computeRobinsIDomain3({ '3.1': 'N', '3.2': 'Y' })).toBe('critical');
      expect(computeRobinsIDomain3({ '3.1': 'PN', '3.2': 'PY' })).toBe('critical');
      expect(computeRobinsIDomain3({ '3.1': 'N', '3.2': 'N' })).toBe('serious');
      expect(computeRobinsIDomain3({ '3.1': 'Y', '3.2': 'Y' })).toBe('serious');
      expect(computeRobinsIDomain3({ '3.1': 'NI', '3.2': 'N' })).toBe('moderate');

      // D6 : critical uniquement si 6.1=Y ET 6.2=N ; biais de surveillance plausible (6.1=PY + 6.2=PN) -> serious
      expect(computeRobinsIDomain6({ '6.1': 'Y', '6.2': 'N' })).toBe('critical');
      expect(computeRobinsIDomain6({ '6.1': 'PY', '6.2': 'PN' })).toBe('serious');
      expect(computeRobinsIDomain6({ '6.1': 'Y', '6.2': 'PN' })).toBe('serious');
      expect(computeRobinsIDomain6({ '6.1': 'PY', '6.2': 'N' })).toBe('serious');
      expect(computeRobinsIDomain6({ '6.1': 'Y', '6.2': 'Y' })).toBe('serious');
      expect(computeRobinsIDomain6({ '6.1': 'PY', '6.2': 'NI' })).toBe('serious');
    });
  });

  describe('3. Générateurs SVG géométriques purs (PRISMA 2020, Traffic-Light & Summary Bar)', () => {
    it('génère des SVG valides sans <foreignObject> ni URL externe avec échappement XML strict', () => {
      const prismaSvg = buildPrisma2020FlowSvg(
        {
          pubmedIdentified: 819,
          embaseIdentified: 120,
          cochraneIdentified: 45,
          identifiedTotal: 984,
          duplicatesRemoved: 84,
          totalCohort: 900,
          screenedCount: 900,
          excludedCount: 850,
          exclusionBreakdown: [
            { reason: 'Population <18 & "hors cadre" > critère', count: 500 },
            { reason: 'Comparateur non conforme', count: 350 }
          ],
          fullTextAssessed: 50,
          maybeCount: 12,
          includedFinal: 38
        },
        'fr'
      );

      expect(prismaSvg).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(prismaSvg).toContain('viewBox="0 0 920 ');
      expect(prismaSvg).not.toContain('<foreignObject');
      expect(prismaSvg).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/i);
      expect(prismaSvg).toContain('Population &lt;18 &amp; &quot;hors cadre&quot; &gt; critère');
      expect(prismaSvg).toContain('n = 984');
      expect(prismaSvg).toContain('n = 38');

      const rob2Items = [
        { label: 'Dupont & <Co> (2024)', d1: 'low' as const, d2: 'moderate' as const, d3: 'low' as const, d4: 'low' as const, d5: 'high' as const, overall: 'high' as const },
        { label: 'Martin (2025)', d1: 'low' as const, d2: 'low' as const, d3: 'low' as const, d4: 'low' as const, d5: 'low' as const, overall: 'low' as const }
      ];
      const tlRob2 = buildRobTrafficLightSvg(rob2Items, 'rob2', 'fr');
      const sumRob2 = buildRobSummaryBarSvg(rob2Items, 'rob2', 'en');

      for (const svg of [tlRob2, sumRob2]) {
        expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
        expect(svg).toContain('viewBox="0 0 ');
        expect(svg).not.toContain('<foreignObject');
        expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/i);
      }
      expect(tlRob2).toContain('Dupont &amp; &lt;Co&gt; (2024)');
      expect(tlRob2).toContain('D5');
      expect(sumRob2).toContain('N = 2 studies');
      expect(sumRob2).toContain('50%');

      const robinsItems = [
        {
          label: 'Bernard (2024)',
          robinsI: {
            d1: 'moderate' as const,
            d2: 'low' as const,
            d3: 'low' as const,
            d4: 'low' as const,
            d5: 'serious' as const,
            d6: 'low' as const,
            d7: 'critical' as const,
            overall: 'critical' as const
          }
        }
      ];
      const tlRobins = buildRobTrafficLightSvg(robinsItems, 'robins_i', 'en');
      const sumRobins = buildRobSummaryBarSvg(robinsItems, 'robins_i', 'fr');
      expect(tlRobins).toContain('D7');
      expect(tlRobins).toContain('Critical');
      expect(sumRobins).toContain('D7 : Résultat rapporté');
      expect(sumRobins).toContain('Critique');
    });
  });

  describe('4. Export CSV compatible robvis (RoB 2 & ROBINS-I + anti-injection CSV)', () => {
    it('génère les en-têtes exacts et valeurs officielles robvis pour RoB 2 et ROBINS-I', () => {
      const articles: ScreenedArticle[] = [
        {
          id: 'pmid:1001',
          pmid: '1001',
          title: 'RCT of melatonin',
          authors: '=CMD|Dupont A, Martin B',
          source: 'BMJ',
          pubDate: '2024 May',
          abstract: 'Randomized double-blind controlled trial.',
          meshHeadings: [],
          publicationTypes: ['Randomized Controlled Trial'],
          status: 'included',
          url: 'https://pubmed.ncbi.nlm.nih.gov/1001/'
        },
        {
          id: 'pmid:1002',
          pmid: '1002',
          title: 'Nationwide cohort of PPI',
          authors: 'Leroy C',
          source: 'Lancet',
          pubDate: '2025',
          abstract: 'Retrospective cohort study.',
          meshHeadings: [],
          publicationTypes: ['Observational Study'],
          status: 'included',
          url: 'https://pubmed.ncbi.nlm.nih.gov/1002/'
        }
      ];

      const evaluations: Record<string, Rob2ArticleEvaluation> = {
        'pmid:1001': {
          recordId: 'pmid:1001',
          pmid: '1001',
          tool: 'rob2',
          studyDesign: 'rct',
          d1: 'low',
          d2: 'moderate',
          d3: 'low',
          d4: 'high',
          d5: 'na',
          overall: 'high'
        },
        'pmid:1002': {
          recordId: 'pmid:1002',
          pmid: '1002',
          tool: 'robins_i',
          studyDesign: 'observational',
          d1: 'moderate',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'high',
          overall: 'high',
          robinsI: {
            d1: 'moderate',
            d2: 'low',
            d3: 'low',
            d4: 'ni',
            d5: 'serious',
            d6: 'low',
            d7: 'critical',
            overall: 'critical'
          }
        }
      };

      const rob2Csv = exportRobvisCsv(articles, evaluations, 'rob2');
      expect(rob2Csv.startsWith('\uFEFF')).toBe(true);
      expect(rob2Csv).toContain('Study,D1,D2,D3,D4,D5,Overall');
      // Protection anti-injection CSV sur "=CMD|Dupont A (2024)"
      expect(rob2Csv).toContain('"\'=CMD|Dupont A (2024)"');
      expect(rob2Csv).toContain('"Low","Some concerns","Low","High","No information","High"');
      expect(rob2Csv).not.toContain('Leroy C');

      const robinsCsv = exportRobvisCsv(articles, evaluations, 'robins_i');
      expect(robinsCsv).toContain('Study,D1,D2,D3,D4,D5,D6,D7,Overall');
      expect(robinsCsv).toContain(
        '"Leroy C (2025)","Moderate","Low","Low","No information","Serious","Low","Critical","Critical"'
      );
      expect(robinsCsv).not.toContain('Dupont');
    });
  });

  describe('5. Rétrocompatibilité stockage D1 / IndexedDB & stripSensitiveKeys', () => {
    it('préserve tous les nouveaux champs optionnels sans rien supprimer dans stripSensitiveKeys et reste < 20 Ko', () => {
      const fullEvaluation: Rob2ArticleEvaluation = {
        recordId: 'pmid:99990001',
        pmid: '99990001',
        tool: 'rob2',
        sourceType: 'fulltext_pdf',
        rob2Variant: 'assignment_itt',
        studyDesign: 'rct',
        d1: 'low',
        d2: 'low',
        d3: 'moderate',
        d4: 'low',
        d5: 'low',
        overall: 'moderate',
        justification: 'Évaluation complète sur PDF texte intégral (RoB 2 ITT).',
        evaluatedBy: 'OpenAI · gpt-6.2-sol',
        signalingQuestions: ROB2_ITT_SIGNALING_QUESTIONS.map((sq) => ({
          id: sq.id,
          answer: 'Y' as const,
          quote: 'Verbatim evidence excerpt from the published randomized controlled trial text.',
          page: 3
        })),
        robinsI: {
          d1: 'moderate',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'low',
          d6: 'low',
          d7: 'low',
          overall: 'moderate'
        },
        domainOverrides: {
          d3: { judgment: 'moderate', reason: 'Attrition différentielle vérifiée p. 6', updatedAt: '2026-12-23T10:00:00Z' }
        },
        extractedData: {
          sampleSize: 'N = 420 (210 vs 210)',
          populationSetting: 'Primary care adults with chronic insomnia',
          interventionRegimen: 'Melatonin 2 mg prolonged-release nightly for 12 weeks',
          comparatorRegimen: 'Matched placebo nightly for 12 weeks',
          followUpDuration: '12 weeks',
          primaryOutcomeResult: 'PSQI mean difference -2.4 (95% CI -3.2 to -1.6, p < 0.001)',
          keyAdverseEvents: 'Mild daytime somnolence (4.3% vs 3.8%), no SAE',
          fundingAndCoi: 'Public university grant; authors declared no COI',
          pages: { sampleSize: 2, primaryOutcomeResult: 5, fundingAndCoi: 8 }
        },
        pdfMeta: {
          fileName: 'dupont_2025_melatonin_rct.pdf',
          pageCount: 9,
          sha256: 'a'.repeat(64),
          charCount: 34200,
          truncated: false,
          extractedAt: '2026-12-23T10:00:00Z'
        }
      };

      const cleaned = stripSensitiveKeys(fullEvaluation) as Rob2ArticleEvaluation;
      expect(cleaned).toEqual(fullEvaluation);

      const byteSize = utf8ByteLength(JSON.stringify(cleaned));
      expect(byteSize).toBeLessThan(20_000);

      const remapped = remapRobEvaluationsToCanonicalIds({ '99990001': fullEvaluation }, []);
      expect(remapped['pmid:99990001'].sourceType).toBe('fulltext_pdf');
      expect(remapped['pmid:99990001'].signalingQuestions).toHaveLength(22);
      expect(remapped['pmid:99990001'].extractedData?.sampleSize).toBe('N = 420 (210 vs 210)');
      expect(remapped['pmid:99990001'].pdfMeta?.pageCount).toBe(9);
    });
  });
});
