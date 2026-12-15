import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  buildQuerySyntax,
  type MappedBlock,
  type PicoInputs,
  type PipelineSettings
} from '../../src/services/multiAgentWorkflow';
import {
  buildDeterministicNonRob2Evaluation,
  isUnrestrictedDemographicConcept,
  runRoB2BatchEvaluationIsolated
} from '../../src/services/localAiService';
import {
  buildDeterministicProsperoData,
  exportProsperoMarkdown
} from '../../src/services/prosperoService';
import {
  generatePrismaReportText,
  generatePrismaSummaryData,
  generateThesisMethodologyText
} from '../../src/services/prismaReport';
import {
  sanitizePdfWinAnsi,
  wrapBooleanQueryForPdf
} from '../../src/services/prosperoPdfExport';
import type { ScreenedArticle } from '../../src/services/agentScreener';

function makeBlocks(): MappedBlock[] {
  return [
    {
      picoType: 'P',
      originalText: 'Fibrillation atriale',
      descriptor: 'Atrial Fibrillation',
      meshId: 'D001281',
      descriptors: [{ descriptor: 'Atrial Fibrillation', meshId: 'D001281', noExp: false, isMajor: false }],
      entryTerms: ['atrial fibrillation']
    },
    {
      picoType: 'I',
      originalText: 'Apixaban',
      descriptor: 'Factor Xa Inhibitors',
      meshId: 'D000068256',
      descriptors: [{ descriptor: 'Factor Xa Inhibitors', meshId: 'D000068256', noExp: false, isMajor: false }],
      entryTerms: ['apixaban']
    },
    {
      picoType: 'C',
      originalText: 'Warfarine',
      descriptor: 'Warfarin',
      meshId: 'D014859',
      descriptors: [{ descriptor: 'Warfarin', meshId: 'D014859', noExp: false, isMajor: false }],
      entryTerms: ['warfarin']
    }
  ];
}

describe('Lot 3 — Méthodologie PRESS/CENTRAL, Exports (PROSPERO / PRISMA / PDF) & i18n', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('1. Filtre humans non destructif sur Cochrane CENTRAL (P0-7)', () => {
    it('n\'injecte JAMAIS [mh "Humans"] en AND sur CENTRAL quand filters inclut humans et émet uniquement NOT ([mh "Animals"] NOT [mh "Humans"])', () => {
      const blocks = makeBlocks();
      const settings: PipelineSettings = {
        strategy: 'balanced',
        filters: ['humans'],
        useTruncation: true
      };

      const built = buildQuerySyntax(blocks, settings);

      // PubMed et Embase conservent le filtre strict si demandé
      expect(built.pubmedQuery).toContain('"Humans"[mh]');
      expect(built.embaseQuery).toContain("'human'/exp");

      // Cochrane CENTRAL : JAMAIS AND [mh "Humans"], uniquement exclusion animale non destructive
      expect(built.cochraneQuery).not.toMatch(/AND\s+\[mh "Humans"\]/i);
      expect(built.cochraneQuery).toContain('NOT ([mh "Animals"] NOT [mh "Humans"])');
      // Parenthèses strictement équilibrées
      const openCount = (built.cochraneQuery.match(/\(/g) || []).length;
      const closeCount = (built.cochraneQuery.match(/\)/g) || []).length;
      expect(openCount).toBe(closeCount);
    });
  });

  describe('2. Rigueur clinique : isUnrestrictedDemographicConcept & court-circuit RoB-2 (P1-Lot B.1)', () => {
    it('renvoie false pour soins primaires, médecine générale, ambulatoires et variantes anglaises', () => {
      expect(isUnrestrictedDemographicConcept('soins primaires')).toBe(false);
      expect(isUnrestrictedDemographicConcept('Adultes en soins primaires')).toBe(false);
      expect(isUnrestrictedDemographicConcept('médecine générale')).toBe(false);
      expect(isUnrestrictedDemographicConcept('Patients en médecine générale')).toBe(false);
      expect(isUnrestrictedDemographicConcept('ambulatoires')).toBe(false);
      expect(isUnrestrictedDemographicConcept('Adultes ambulatoires')).toBe(false);
      expect(isUnrestrictedDemographicConcept('primary care')).toBe(false);
      expect(isUnrestrictedDemographicConcept('Adults in primary care')).toBe(false);
      expect(isUnrestrictedDemographicConcept('general practice')).toBe(false);
      expect(isUnrestrictedDemographicConcept('outpatient adults')).toBe(false);

      // Les libellés purement démographiques génériques restent bien true
      expect(isUnrestrictedDemographicConcept('Adultes')).toBe(true);
      expect(isUnrestrictedDemographicConcept('Population générale')).toBe(true);
      expect(isUnrestrictedDemographicConcept('Humains')).toBe(true);
    });

    it('court-circuite de manière déterministe les études review et other avant tout appel LLM RoB-2', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const nonRobArticles = [
        {
          id: 'pmid:50001',
          pmid: '50001',
          title: 'Direct oral anticoagulants in atrial fibrillation: a systematic review and meta-analysis',
          abstract: 'We performed a systematic review and meta-analysis of randomized trials comparing DOACs versus warfarin.',
          publicationTypes: ['Systematic Review', 'Meta-Analysis']
        },
        {
          id: 'pmid:50002',
          pmid: '50002',
          title: 'Commentary on anticoagulation guidelines in older adults',
          abstract: 'This editorial discusses practical considerations for anticoagulation prescribing in elderly patients.',
          publicationTypes: ['Editorial']
        }
      ];

      const isolatedOutcome = await runRoB2BatchEvaluationIsolated(nonRobArticles);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(isolatedOutcome.completedCount).toBe(2);
      expect(isolatedOutcome.failedBatches).toBe(0);
      expect(isolatedOutcome.results.get('pmid:50001')?.studyDesign).toBe('review');
      expect(isolatedOutcome.results.get('pmid:50001')?.justification).toContain('AMSTAR 2');
      expect(isolatedOutcome.results.get('pmid:50002')?.studyDesign).toBe('other');
      expect(isolatedOutcome.results.get('pmid:50002')?.evaluatedBy).toContain('Hors grille RoB 2');

      // Vérifie également le helper déterministe pur
      expect(buildDeterministicNonRob2Evaluation(nonRobArticles[0])?.studyDesign).toBe('review');
      expect(buildDeterministicNonRob2Evaluation(nonRobArticles[1])?.studyDesign).toBe('other');
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('3. Filtrage activePico & sources conditionnelles dans PROSPERO et PRISMA (P1-Lot A.3)', () => {
    const pico: PicoInputs = {
      p: 'Fibrillation atriale',
      i: 'Apixaban',
      c: 'Warfarine',
      o: 'AVC ischémique',
      not: 'Patients pédiatriques'
    };

    it('filtre strictement pico.not selon activePico, tout en préservant pico.c et pico.o dans le protocole clinique avec notes Cochrane/PRESS sur la requête', () => {
      const settingsDisabledCO: PipelineSettings = {
        approach: 'pico',
        strategy: 'balanced',
        filters: ['humans'],
        activePico: { p: true, i: true, c: false, o: false, not: false }
      };

      const blocksWithCO: MappedBlock[] = [
        ...makeBlocks(),
        {
          picoType: 'C',
          originalText: 'Warfarine',
          descriptor: 'Warfarin',
          meshId: 'D014859',
          descriptors: [{ descriptor: 'Warfarin', meshId: 'D014859', noExp: false, isMajor: false }],
          entryTerms: ['warfarin']
        },
        {
          picoType: 'O',
          originalText: 'AVC ischémique',
          descriptor: 'Ischemic Stroke',
          meshId: 'D000083242',
          descriptors: [{ descriptor: 'Ischemic Stroke', meshId: 'D000083242', noExp: false, isMajor: false }],
          entryTerms: ['ischemic stroke']
        }
      ];

      const prospero = buildDeterministicProsperoData({
        picoInputs: pico,
        settings: settingsDisabledCO,
        mappedBlocks: blocksWithCO,
        pubmedQuery: '("Atrial Fibrillation"[Mesh]) AND ("Factor Xa Inhibitors"[Mesh])',
        embaseQuery: "('atrial fibrillation'/exp)",
        cochraneQuery: '([mh "Atrial Fibrillation"]) NOT ([mh "Animals"] NOT [mh "Humans"])',
        selectedDatabases: ['pubmed'],
        reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
      });

      // NOT désactivé dans l'équation : conservé dans le protocole clinique PROSPERO et documenté en Section 6 (P1-10)
      expect(prospero.section12.originalLanguageNote).toContain('Patients pédiatriques');
      expect(prospero.section6.searchStrategyCaveats.join(' ')).toContain('Exclusion criteria axis (NOT)');
      // C et O désactivés dans l'équation : conservés dans le protocole clinique (parité C = O),
      // exclus des descripteurs de l'équation (meshHeadings) et documentés explicitement en Section 6
      expect(prospero.section2.hasComparator).toBe(true);
      expect(prospero.section2.defaultComparatorTags).toEqual(['Warfarin']);
      expect(prospero.section12.originalLanguageNote).toContain('Warfarine');
      expect(prospero.section12.originalLanguageNote).toContain('AVC ischémique');
      expect(prospero.section12.meshHeadings).not.toContain('Warfarin');
      expect(prospero.section12.meshHeadings).not.toContain('Ischemic Stroke');
      expect(prospero.section6.searchStrategyCaveats.join(' ')).toContain('Comparator axis (C)');
      expect(prospero.section6.searchStrategyCaveats.join(' ')).toContain('Outcome axis (O)');
      expect(prospero.section6.searchStrategyCaveats.join(' ')).toContain('AND');
      // mainSources fidèle aux bases sélectionnées (PubMed seul ici)
      expect(prospero.section6.mainSources).toEqual(['PubMed']);

      // Sans selectedDatabases, Embase/CENTRAL portent un statut conditionnel explicite à confirmer
      const prosperoAllTranslated = buildDeterministicProsperoData({
        picoInputs: pico,
        settings: settingsDisabledCO,
        mappedBlocks: blocksWithCO,
        pubmedQuery: '("Atrial Fibrillation"[Mesh])',
        embaseQuery: "('atrial fibrillation'/exp)",
        cochraneQuery: '([mh "Atrial Fibrillation"]) NOT ([mh "Animals"] NOT [mh "Humans"])',
        reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
      });
      expect(prosperoAllTranslated.section6.mainSources[1]).toContain('to be confirmed');
      expect(prosperoAllTranslated.section6.mainSources[2]).toContain('to be confirmed');
      const md = exportProsperoMarkdown(prosperoAllTranslated);
      expect(md).toContain('Emtree');
      expect(md).toContain('Cochrane Library');
      expect(md).toContain('Comparator axis (C)');
      expect(md).toContain('Outcome axis (O)');

      // PRISMA rapport : P, C, O et NOT renseignés conservés dans le cadrage clinique + notes explicites en Section C
      const summary = generatePrismaSummaryData({ count: 50 }, blocksWithCO, pico, undefined, undefined, 'fr');
      const thesisText = generateThesisMethodologyText(
        pico,
        '("Atrial Fibrillation"[Mesh])',
        "('atrial fibrillation'/exp)",
        summary,
        undefined,
        undefined,
        '([mh "Atrial Fibrillation"]) NOT ([mh "Animals"] NOT [mh "Humans"])',
        'fr',
        undefined,
        undefined,
        settingsDisabledCO
      );

      expect(thesisText).toContain(
        "Patients pédiatriques (évalué au dépouillement ; non exclu par NOT dans l'équation)"
      );
      expect(thesisText).toContain("l'axe Exclusion (NOT) n'est pas exclu par NOT");
      expect(thesisText).toContain('Warfarine');
      expect(thesisText).toContain('AVC ischémique');
      expect(thesisText).toContain('Comparateur (C)');
      expect(thesisText).toContain('non intersecté par AND');
      expect(thesisText).toContain('Emtree');
      expect(thesisText).toContain('Cochrane Library');
      expect(thesisText).toContain('pré-repérage indicatif');
      expect(thesisText).toContain('D1–D5');
    });
  });

  describe('4. Audit & durcissement PDF PROSPERO : grec, CRLF & wrapping token-aware', () => {
    it('translittère les lettres grecques et normalise \\r\\n -> \\n dans sanitizePdfWinAnsi', () => {
      const input = 'TNF-α / IFN-γ / β-blockers / 50 μg / 10 µg / Δ-score\r\nLigne 2\rLigne 3';
      const cleaned = sanitizePdfWinAnsi(input);

      expect(cleaned).toBe('TNF-alpha / IFN-gamma / beta-blockers / 50 ug / 10 ug / Delta-score\nLigne 2\nLigne 3');
      expect(cleaned).not.toContain('\r');
    });

    it('découpe les équations longues sans JAMAIS casser [Mesh], [tiab], :ti,ab,kw ou [mh "..."] au milieu d\'un token', () => {
      const longPubMed =
        '(("Atrial Fibrillation"[Mesh] OR "atrial fibrillation"[tiab] OR "paroxysmal atrial fibrillation"[tiab] OR "persistent atrial fibrillation"[tiab]) AND ("Sodium-Glucose Transporter 2 Inhibitors"[Mesh] OR "empagliflozin"[tiab] OR "dapagliflozin"[tiab]))';
      const wrappedPubMed = wrapBooleanQueryForPdf(longPubMed, 64);

      expect(wrappedPubMed.length).toBeGreaterThan(2);
      for (const line of wrappedPubMed) {
        expect(line.length).toBeLessThanOrEqual(64);
        // Aucun token [Mesh] ou [tiab] orphelin ou tronqué
        expect(line).not.toMatch(/^\[(?:Mesh|tiab|Majr)/);
      }
      expect(wrappedPubMed.join(' ')).toContain('"Atrial Fibrillation"[Mesh]');
      expect(wrappedPubMed.join(' ')).toContain('"Sodium-Glucose Transporter 2 Inhibitors"[Mesh]');
      expect(wrappedPubMed.join(' ')).toContain('"paroxysmal atrial fibrillation"[tiab]');

      const longCochrane =
        '([mh "Atrial Fibrillation"] OR "atrial fibrillation":ti,ab,kw OR "nonvalvular atrial fibrillation":ti,ab,kw OR "paroxysmal atrial fibrillation":ti,ab,kw) AND ([mh "Ischemic Stroke"] OR "ischemic stroke":ti,ab,kw) NOT ([mh "Animals"] NOT [mh "Humans"])';
      const wrappedCochrane = wrapBooleanQueryForPdf(longCochrane, 60);

      expect(wrappedCochrane.length).toBeGreaterThan(2);
      for (const line of wrappedCochrane) {
        expect(line).not.toMatch(/^:ti,ab,kw/);
        expect(line).not.toMatch(/\[mh\s+"[^"]+$/);
      }
      expect(wrappedCochrane.join(' ')).toContain('[mh "Atrial Fibrillation"]');
      expect(wrappedCochrane.join(' ')).toContain('[mh "Ischemic Stroke"]');
      expect(wrappedCochrane.join(' ')).toContain('"nonvalvular atrial fibrillation":ti,ab,kw');
    });
  });

  describe('5. Internationalisation PRISMA (generatePrismaSummaryData & generatePrismaReportText FR vs EN)', () => {
    it('respecte strictement locale fr et en dans generatePrismaSummaryData et generatePrismaReportText', () => {
      const screened: ScreenedArticle[] = [
        {
          id: 'pmid:60001',
          pmid: '60001',
          title: 'Included trial',
          authors: 'Smith J',
          source: 'BMJ',
          pubDate: '2025',
          abstract: 'Randomized trial.',
          meshHeadings: [],
          url: '',
          status: 'included'
        },
        {
          id: 'pmid:60002',
          pmid: '60002',
          title: 'Excluded without reason',
          authors: 'Doe A',
          source: 'Lancet',
          pubDate: '2025',
          abstract: 'Animal study.',
          meshHeadings: [],
          url: '',
          status: 'excluded',
          exclusionReason: ''
        }
      ];

      const summaryFr = generatePrismaSummaryData({ count: 2 }, makeBlocks(), undefined, screened, undefined, 'fr');
      const summaryEn = generatePrismaSummaryData({ count: 2 }, makeBlocks(), undefined, screened, undefined, 'en');

      expect(summaryFr.eligibility.exclusionBreakdown[0]?.reason).toBe('Motif non précisé');
      expect(summaryEn.eligibility.exclusionBreakdown[0]?.reason).toBe('Reason not specified');

      const reportEn = generatePrismaReportText(
        '("Atrial Fibrillation"[Mesh])',
        {
          identifiedTotal: 2,
          pubmedCount: 2,
          embaseCount: 0,
          duplicatesRemoved: 0,
          screened: 2,
          excludedScreening: 1,
          fullTextAssessed: 1,
          excludedFullText: 0,
          includedFinal: 1,
          exclusionBreakdown: summaryEn.eligibility.exclusionBreakdown
        },
        {
          locale: 'en',
          pico: { p: 'Atrial fibrillation', i: 'Apixaban', c: '', o: 'Ischemic stroke' },
          embaseQuery: "('atrial fibrillation'/exp)",
          cochraneQuery: '([mh "Atrial Fibrillation"])'
        }
      );

      expect(reportEn).toContain('PRISMA 2020 METHODOLOGICAL REPORT');
      expect(reportEn).toContain('CHAPTER: MATERIALS AND METHODS');
      expect(reportEn).toContain('Reason not specified');
      expect(reportEn).toContain('Emtree');
      expect(reportEn).toContain('Cochrane Library');
      expect(reportEn).toContain('harmonized 5-domain pre-appraisal (D1–D5)');
    });
  });
});
