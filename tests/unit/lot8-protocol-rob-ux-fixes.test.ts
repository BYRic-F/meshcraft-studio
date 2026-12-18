import { describe, it, expect, vi, afterEach } from 'vitest';
import type { MappedBlock, PicoInputs, PipelineSettings } from '../../src/services/multiAgentWorkflow';
import {
  buildDeterministicProsperoData,
  exportProsperoMarkdown
} from '../../src/services/prosperoService';
import { generatePrismaReportText } from '../../src/services/prismaReport';
import {
  DEFAULT_FAST_MODEL,
  aiScreenBatchArticles,
  clearAiScreeningCache,
  inferStudyDesignFromText,
  saveAiConfig,
  selectUnassessedRobBatch
} from '../../src/services/localAiService';
import { runAgentScreeningDeep, type RawPubMedArticleInput } from '../../src/services/agentScreener';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    }
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  clearAiScreeningCache();
});

describe('Lot 8 — BUG-8 (parité C protocole/équation), QUALITÉ-2 (cohortes observational) & UX-4 (progression unifiée)', () => {
  describe('1. BUG-8 — Comparateur actif C retiré du AND électronique mais conservé dans le protocole clinique', () => {
    const daptPico: PicoInputs = {
      p: 'Patients sous double antiagrégation plaquettaire (DAPT)',
      i: 'Inhibiteurs de la pompe à protons (IPP)',
      c: 'Antagonistes des récepteurs H2 (anti-H2)',
      o: 'Hémorragie gastro-intestinale',
      not: ''
    };

    const daptBlocks: MappedBlock[] = [
      {
        picoType: 'P',
        originalText: daptPico.p,
        descriptor: 'Dual Anti-Platelet Therapy',
        meshId: 'D000090842',
        descriptors: [
          { descriptor: 'Dual Anti-Platelet Therapy', meshId: 'D000090842', noExp: false, isMajor: false }
        ],
        entryTerms: ['dual antiplatelet therapy']
      },
      {
        picoType: 'I',
        originalText: daptPico.i,
        descriptor: 'Proton Pump Inhibitors',
        meshId: 'D054328',
        descriptors: [
          { descriptor: 'Proton Pump Inhibitors', meshId: 'D054328', noExp: false, isMajor: false }
        ],
        entryTerms: ['proton pump inhibitors']
      },
      {
        picoType: 'C',
        originalText: daptPico.c,
        descriptor: 'Histamine H2 Antagonists',
        meshId: 'D006635',
        descriptors: [
          { descriptor: 'Histamine H2 Antagonists', meshId: 'D006635', noExp: false, isMajor: false }
        ],
        entryTerms: ['histamine h2 antagonists']
      },
      {
        picoType: 'O',
        originalText: daptPico.o,
        descriptor: 'Gastrointestinal Hemorrhage',
        meshId: 'D005767',
        descriptors: [
          { descriptor: 'Gastrointestinal Hemorrhage', meshId: 'D005767', noExp: false, isMajor: false }
        ],
        entryTerms: ['gastrointestinal bleeding']
      }
    ];

    const settingsCDeactivated: PipelineSettings = {
      approach: 'pico',
      strategy: 'balanced',
      filters: ['humans_cochrane'],
      activePico: { p: true, i: true, c: false, o: true, not: false }
    };

    const pubmedWithoutC =
      '("Dual Anti-Platelet Therapy"[Mesh]) AND ("Proton Pump Inhibitors"[Mesh]) AND ("Gastrointestinal Hemorrhage"[Mesh])';

    it('préserve C dans PROSPERO (Section 2, Section 12, caveat Section 6) tout en excluant ses MeSH de Section 12.3', () => {
      const prospero = buildDeterministicProsperoData({
        picoInputs: daptPico,
        settings: settingsCDeactivated,
        mappedBlocks: daptBlocks,
        pubmedQuery: pubmedWithoutC,
        embaseQuery: "('dual antiplatelet therapy'/exp) AND ('proton pump inhibitor'/exp)",
        cochraneQuery: '([mh "Dual Anti-Platelet Therapy"]) AND ([mh "Proton Pump Inhibitors"])',
        selectedDatabases: ['pubmed'],
        reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
      });

      expect(prospero.section2.hasComparator).toBe(true);
      expect(prospero.section2.comparatorMode).toContain('compares intervention(s)');
      expect(prospero.section2.defaultComparatorTags).toEqual(['Histamine H2 Antagonists']);
      expect(prospero.section12.originalLanguageNote).toContain('Antagonistes des récepteurs H2');
      // Parité stricte Section 12.3 : Histamine H2 Antagonists absent de la requête -> absent de meshHeadings
      expect(prospero.section12.meshHeadings).toContain('Proton Pump Inhibitors');
      expect(prospero.section12.meshHeadings).not.toContain('Histamine H2 Antagonists');
      // Caveat explicite Section 6
      expect(prospero.section6.searchStrategyCaveats.join(' ')).toContain('Comparator axis (C)');
      expect(prospero.section6.searchStrategyCaveats.join(' ')).toContain('AND');

      const md = exportProsperoMarkdown(prospero);
      expect(md).toContain('Comparator axis (C)');
      expect(md).toContain('Histamine H2 Antagonists');

      // Comparateur vide ou « Aucun » reste bien sans comparateur
      const noCompProspero = buildDeterministicProsperoData({
        picoInputs: { ...daptPico, c: 'Aucun comparateur' },
        settings: settingsCDeactivated,
        mappedBlocks: daptBlocks,
        pubmedQuery: pubmedWithoutC,
        embaseQuery: '',
        cochraneQuery: '',
        reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
      });
      expect(noCompProspero.section2.hasComparator).toBe(false);
      expect(noCompProspero.section2.comparatorMode).toContain('does not have any comparator');
    });

    it('préserve C dans PRISMA Sections A & B et documente son omission du AND électronique en Section C (FR et EN)', () => {
      const stats = {
        identifiedTotal: 120,
        pubmedCount: 120,
        embaseCount: 0,
        cochraneCount: 0,
        duplicatesRemoved: 0,
        screened: 50,
        excludedScreening: 30,
        fullTextAssessed: 20,
        excludedFullText: 0,
        includedFinal: 15
      };

      const frReport = generatePrismaReportText(pubmedWithoutC, stats, {
        pico: daptPico,
        locale: 'fr',
        settings: settingsCDeactivated,
        mappedBlocks: daptBlocks
      });
      expect(frReport).toContain('Antagonistes des récepteurs H2 (anti-H2)');
      expect(frReport).not.toContain('Aucun comparateur spécifié');
      expect(frReport).toContain("l'axe Comparateur (C) n'est pas intersecté par AND");

      const enReport = generatePrismaReportText(pubmedWithoutC, stats, {
        pico: daptPico,
        locale: 'en',
        settings: settingsCDeactivated,
        mappedBlocks: daptBlocks
      });
      expect(enReport).toContain('Antagonistes des récepteurs H2 (anti-H2)');
      expect(enReport).toContain('Comparator axis (C) is not intersected with AND');
    });

    it('indique au screener IA que C actif retiré du AND reste exigible au dépouillement (jamais "non discriminant")', async () => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      clearAiScreeningCache();
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-lot8-screener',
        model: DEFAULT_FAST_MODEL
      });

      const capturedSystems: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || '{}')) as {
            messages?: Array<{ role: string; content: string }>;
          };
          capturedSystems.push(body.messages?.find((m) => m.role === 'system')?.content || '');
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      results: [
                        {
                          pmid: '1',
                          status: 'excluded',
                          exclusionCategory: 'comparator',
                          evidenceSnippet: 'Essai IPP vs placebo seul, sans bras anti-H2'
                        }
                      ]
                    })
                  }
                }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        })
      );

      await aiScreenBatchArticles(
        [
          {
            id: 'pmid:777001',
            pmid: '777001',
            title: 'Omeprazole versus placebo in patients receiving dual antiplatelet therapy',
            abstract: 'Randomized trial comparing omeprazole versus placebo on GI bleeding under DAPT.',
            publicationTypes: ['Randomized Controlled Trial']
          }
        ],
        daptPico,
        undefined,
        {
          activePico: { p: true, i: true, c: false, o: true }
        }
      );

      expect(capturedSystems).toHaveLength(1);
      expect(capturedSystems[0]).toContain(
        "Axes retirés du AND de l'équation électronique pour la sensibilité mais ACTIFS dans le protocole clinique au dépouillement : C"
      );
      expect(capturedSystems[0]).toContain('exclusionCategory "comparator"');
      expect(capturedSystems[0]).not.toMatch(/non discriminants[\s\S]*?:\s*C\b/i);
    });
  });

  describe('2. QUALITÉ-2 — Cohortes / études observationnelles sans PT PubMed inférées en observational (ROBINS-I)', () => {
    it('classe en observational les cohortes rétrospectives, registres, scores de propension et Journal Articles cliniques sans PT dédié', () => {
      // 1) Journal Article avec "Retrospective review comparing..."
      expect(
        inferStudyDesignFromText(
          'Gastrointestinal bleeding with PPI versus H2RA under DAPT',
          'We performed a retrospective review comparing 1,420 consecutive patients treated with PPI or H2RA.',
          ['Journal Article']
        )
      ).toBe('observational');

      // 2) Journal Article basé sur un score de propension / base médico-administrative (sans le mot "cohort")
      expect(
        inferStudyDesignFromText(
          'Proton pump inhibitors and H2 blockers in patients on dual antiplatelet therapy',
          'Using a nationwide claims database with propensity-matched analysis, 18,500 patients were followed for GI bleeding.',
          ['Journal Article']
        )
      ).toBe('observational');

      // 3) Journal Article clinique minimaliste sans mot-clé de design explicite -> observational par défaut (pas other N/A)
      expect(
        inferStudyDesignFromText(
          'Comparison of esomeprazole and famotidine after coronary stenting',
          'A total of 412 patients receiving aspirin and clopidogrel were evaluated for upper gastrointestinal hemorrhage incidence.',
          ['Journal Article']
        )
      ).toBe('observational');

      // 4) Récupération via evidenceSnippet du screening quand le résumé est très succinct
      expect(
        inferStudyDesignFromText(
          'Gastroprotection after PCI',
          'Short summary of outcomes.',
          [],
          undefined,
          { evidenceSnippet: 'Retrospective cohort of 850 PCI patients under DAPT' }
        )
      ).toBe('observational');

      // Éligible au lot RoB / ROBINS-I
      const batch = selectUnassessedRobBatch(
        [
          {
            id: 'pmid:37295199',
            pmid: '37295199',
            title: 'PPI versus H2RA in DAPT patients',
            abstract: 'A nationwide health insurance database analysis of 12,000 consecutive patients.',
            publicationTypes: ['Journal Article']
          }
        ],
        {}
      );
      expect(batch).toHaveLength(1);
    });

    it('préserve other/review pour les vraies revues narratives, éditoriaux, guidelines et revues systématiques', () => {
      expect(
        inferStudyDesignFromText(
          'Gastroprotection in DAPT: a narrative review',
          'This narrative review discusses pharmacological options and clinical guidance.',
          ['Journal Article']
        )
      ).toBe('other');

      expect(
        inferStudyDesignFromText(
          'Editorial: choosing PPI or H2RA in cardiology',
          'Commentary on recent clinical practice guideline recommendations.',
          ['Editorial']
        )
      ).toBe('other');

      expect(
        inferStudyDesignFromText(
          'PPI versus H2RA in DAPT: a systematic review and meta-analysis',
          'We performed a systematic review and meta-analysis of 14 trials.',
          ['Journal Article', 'Systematic Review']
        )
      ).toBe('review');

      expect(
        inferStudyDesignFromText(
          'Gastroprotection under dual antiplatelet therapy: a scoping review',
          'This scoping review maps available evidence.',
          ['Journal Article']
        )
      ).toBe('review');
    });
  });

  describe('3. UX-4 — Barre de progression Étape 3 harmonisée sur le dénominateur global', () => {
    it('n affiche jamais de dénominateur réduit contradictoire (/ totalForLlm) et fait progresser current jusqu à total', async () => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      clearAiScreeningCache();
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-lot8-progress',
        model: DEFAULT_FAST_MODEL
      });

      // 5 notices au total : 2 pré-filtrées localement (1 Editorial, 1 sans résumé) + 3 envoyées à l'IA
      const articles: RawPubMedArticleInput[] = [
        {
          pmid: '1001',
          title: 'Editorial comment on DAPT',
          abstract: 'Short editorial commentary without original data.',
          publicationTypes: ['Editorial']
        },
        {
          pmid: '1002',
          title: 'Study without abstract in PubMed',
          abstract: '',
          publicationTypes: ['Journal Article']
        },
        {
          pmid: '1003',
          title: 'PPI vs H2RA cohort 1',
          abstract: 'Retrospective cohort of 500 DAPT patients comparing omeprazole and famotidine.',
          publicationTypes: ['Journal Article']
        },
        {
          pmid: '1004',
          title: 'PPI vs H2RA cohort 2',
          abstract: 'Prospective registry of 600 DAPT patients comparing pantoprazole and famotidine.',
          publicationTypes: ['Journal Article']
        },
        {
          pmid: '1005',
          title: 'PPI vs H2RA RCT',
          abstract: 'Randomized controlled trial of 300 DAPT patients comparing esomeprazole vs famotidine.',
          publicationTypes: ['Randomized Controlled Trial']
        }
      ];

      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      results: [
                        { pmid: '1', status: 'included', exclusionCategory: null, evidenceSnippet: 'Cohorte DAPT IPP vs H2' },
                        { pmid: '2', status: 'included', exclusionCategory: null, evidenceSnippet: 'Registre DAPT IPP vs H2' },
                        { pmid: '3', status: 'included', exclusionCategory: null, evidenceSnippet: 'ECR DAPT IPP vs H2' }
                      ]
                    })
                  }
                }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        )
      );

      const progressEvents: Array<{ current: number; total: number; message: string }> = [];
      await runAgentScreeningDeep(
        articles,
        {
          p: 'Patients sous DAPT',
          i: 'IPP',
          c: 'anti-H2',
          o: 'Hémorragie digestive'
        },
        (current, total, message) => {
          progressEvents.push({ current, total, message });
        }
      );

      expect(progressEvents.length).toBeGreaterThanOrEqual(2);
      // Premier événement immédiatement après pré-filtrage : 2 / 5 (jamais 3 / 5 avant traitement)
      expect(progressEvents[0].current).toBe(2);
      expect(progressEvents[0].total).toBe(5);
      // Dernier événement à la complétion : 5 / 5
      const lastEvent = progressEvents[progressEvents.length - 1];
      expect(lastEvent.current).toBe(5);
      expect(lastEvent.total).toBe(5);

      // Aucun message ne mentionne le dénominateur réduit "/ 3" ; tous mentionnent "/ 5" et les 2 pré-filtrées
      for (const evt of progressEvents) {
        expect(evt.total).toBe(5);
        expect(evt.message).toContain('/ 5');
        expect(evt.message).not.toContain('/ 3');
        expect(evt.message).toContain('2 pré-filtrées localement');
      }
    });
  });
});
