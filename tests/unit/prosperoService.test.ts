import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  PROSPERO_WORD_LIMITS,
  ProsperoDraftRecord,
  buildDeterministicProsperoData,
  countWords,
  exportProsperoMarkdown,
  generateProsperoEnglishDraft,
  isWithinProsperoWordLimit
} from '../../src/services/prosperoService';
import {
  buildCochraneCentralPdfNote,
  sanitizePdfWinAnsi
} from '../../src/services/prosperoPdfExport';
import { generatePrismaReportText } from '../../src/services/prismaReport';
import {
  SavedReviewSnapshot,
  parseAndValidateReviewJson,
  resetInMemoryReviewStoreForTests,
  sanitizeSearchSettings,
  saveReview,
  serializeReviewToJson
} from '../../src/services/reviewStorageService';
import { DEFAULT_FAST_MODEL, saveAiConfig } from '../../src/services/localAiService';
import { applyQueryPatchTransaction } from '../../src/services/queryPatchEngine';
import type { MappedBlock, PicoInputs, PipelineSettings } from '../../src/services/multiAgentWorkflow';
import type { StructuredAxis } from '../../src/types/structuredQuery';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    }
  };
}

describe('Lot B · Service PROSPERO 2025/2026, WinAnsi PDF, Persistance & PRISMA Item 24', () => {
  const sampleBlocks: MappedBlock[] = [
    {
      picoType: 'P',
      originalText: 'Insuffisance cardiaque chronique',
      descriptor: 'Heart Failure',
      meshId: 'D006333',
      descriptors: [
        { descriptor: 'Heart Failure', meshId: 'D006333', noExp: false, isMajor: false },
        { descriptor: 'Heart Failure', meshId: 'D006333', noExp: false, isMajor: false }
      ],
      entryTerms: ['heart failure']
    },
    {
      picoType: 'I',
      originalText: 'Inhibiteurs de SGLT2',
      descriptor: 'Sodium-Glucose Transporter 2 Inhibitors',
      meshId: 'D000077203',
      descriptors: [
        { descriptor: 'Sodium-Glucose Transporter 2 Inhibitors', meshId: 'D000077203', noExp: false, isMajor: false }
      ],
      entryTerms: ['empagliflozin']
    },
    {
      picoType: 'C',
      originalText: 'Placebo',
      descriptor: 'Placebos',
      meshId: 'D010919',
      descriptors: [
        { descriptor: 'Placebos', meshId: 'D010919', noExp: false, isMajor: false }
      ],
      entryTerms: ['placebo']
    },
    {
      picoType: 'NOT',
      originalText: 'Enfants',
      descriptor: 'Child',
      meshId: 'D002648',
      descriptors: [
        { descriptor: 'Child', meshId: 'D002648', noExp: false, isMajor: false },
        { descriptor: 'Pediatrics', meshId: 'D010372', noExp: false, isMajor: false }
      ],
      entryTerms: ['child']
    }
  ];

  const samplePico: PicoInputs = {
    p: 'Adultes atteints d\'insuffisance cardiaque chronique',
    i: 'Inhibiteurs de SGLT2 (empagliflozine)',
    c: 'Placebo ou traitement standard',
    o: 'Hospitalisations pour insuffisance cardiaque et mortalité cardiovasculaire',
    not: 'Population pédiatrique'
  };

  beforeEach(() => {
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    resetInMemoryReviewStoreForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('1. buildDeterministicProsperoData : tags PICO HeTOP/NCBI, filtrage strict activePico, exclusion blocs NOT, sources conditionnelles, dates/langues, outils RoB et jalons stage', () => {
    const settings: PipelineSettings = {
      strategy: 'balanced',
      filters: ['humans_cochrane'],
      activePico: { p: true, i: true, c: false, o: false, not: true },
      dateRange: {
        enabled: true,
        startYear: 2015,
        endYear: ''
      }
    };

    // Avant screening/RoB
    const beforeScreening = buildDeterministicProsperoData({
      picoInputs: samplePico,
      settings,
      mappedBlocks: sampleBlocks,
      pubmedQuery:
        '("Heart Failure"[Mesh]) AND ("Sodium-Glucose Transporter 2 Inhibitors"[Mesh]) AND ("english"[la])',
      embaseQuery: "('heart failure'/exp)",
      cochraneQuery: '([mh "Heart Failure"])',
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });

    // Tags PICO : C renseigné reste présent dans le protocole clinique (Section 2),
    // mais reste strictement exclu des MeSH de l'équation (Section 12.3) quand activePico.c === false
    expect(beforeScreening.section1.defaultConditionTags).toEqual(['Heart Failure']);
    expect(beforeScreening.section2.defaultInterventionTags).toEqual([
      'Sodium-Glucose Transporter 2 Inhibitors'
    ]);
    expect(beforeScreening.section2.defaultComparatorTags).toEqual(['Placebos']);
    expect(beforeScreening.section12.meshHeadings).toEqual([
      'Heart Failure',
      'Sodium-Glucose Transporter 2 Inhibitors'
    ]);
    expect(beforeScreening.section12.meshHeadings).not.toContain('Placebos');
    expect(beforeScreening.section12.meshHeadings).not.toContain('Child');
    expect(beforeScreening.section12.meshHeadings).not.toContain('Pediatrics');

    // Comparator préservé dans le protocole clinique (parité C = O) + caveat Section 6
    expect(beforeScreening.section2.hasComparator).toBe(true);
    expect(beforeScreening.section2.comparatorMode).toBe(
      'This review compares intervention(s) with a control or other intervention(s)'
    );
    expect(beforeScreening.section6.searchStrategyCaveats.join(' ')).toContain('Comparator axis (C)');

    // Sources conditionnelles (Embase/CENTRAL traduits signalés à confirmer tant que non sélectionnés/importés)
    expect(beforeScreening.section6.mainSources[0]).toBe('PubMed');
    expect(beforeScreening.section6.mainSources[1]).toContain('Embase');
    expect(beforeScreening.section6.mainSources[1]).toContain('to be confirmed');
    expect(beforeScreening.section6.mainSources[2]).toContain('CENTRAL');
    expect(beforeScreening.section6.mainSources[2]).toContain('to be confirmed');
    expect(beforeScreening.section6.searchStrategyCaveats.join(' ')).toContain('Emtree');
    expect(beforeScreening.section6.searchStrategyCaveats.join(' ')).toContain('date');
    expect(beforeScreening.section6.unpublishedStudies).toEqual([
      'We will search for published studies'
    ]);
    expect(beforeScreening.section6.unpublishedOptionalNote).toContain(
      'We will search for unpublished studies'
    );
    expect(beforeScreening.section12.originalLanguageNote).toMatch(
      /^Original language review topic \(French\): /
    );
    expect(beforeScreening.section6.hasLanguageRestriction).toBe(true);
    expect(beforeScreening.section6.hasDateRestriction).toBe(true);
    expect(beforeScreening.section6.dateStartBound).toBe('2015');
    expect(beforeScreening.section6.dateEndBound).toBe('up to date of searching');

    // Outils RoB par défaut (ECR + non-randomisées) et Section 9
    expect(beforeScreening.section2.studyDesignCheckboxes).toEqual([
      'Randomised studies',
      'Non-randomised studies'
    ]);
    expect(beforeScreening.section7.tools).toEqual(['Cochrane RoB-2', 'ROBINS-I']);
    expect(beforeScreening.section9.recommendedSynthesisOption).toBe('Formal synthesis is planned');

    // Jalons avant screening/RoB
    expect(beforeScreening.section10.stages).toEqual({
      pilotWork: 'Completed',
      formalSearching: 'Not started',
      screening: 'Not started',
      dataExtraction: 'Not started',
      riskOfBias: 'Not started',
      dataSynthesis: 'Not started'
    });
    expect(beforeScreening.section10.hasProspectiveWarning).toBe(false);

    // Après chargement + screening + RoB et profil PECO (exposition) + filtre systematic
    const afterScreening = buildDeterministicProsperoData({
      picoInputs: { ...samplePico, c: '' },
      settings: {
        strategy: 'balanced',
        filters: ['humans_cochrane', 'systematic'],
        qualifications: {
          o: {
            axisRole: 'induced_syndrome',
            impliedSubheadings: ['chemically induced'],
            coreClinicalConcept: 'parkinsonism',
            englishCoreTerms: ['parkinsonism']
          }
        }
      },
      mappedBlocks: sampleBlocks,
      pubmedQuery: '("Heart Failure"[Mesh])',
      embaseQuery: '',
      cochraneQuery: '',
      reviewProgress: { corpusLoadedCount: 120, totalScreened: 45, robEvaluatedCount: 8 }
    });

    expect(afterScreening.section2.hasComparator).toBe(false);
    expect(afterScreening.section2.comparatorMode).toBe(
      'This review does not have any comparator(s) or control(s)'
    );
    expect(afterScreening.section2.studyDesignCheckboxes).toEqual(['Non-randomised studies']);
    expect(afterScreening.section7.tools).toEqual(['ROBINS-E / ROBINS-I', 'AMSTAR-2']);
    expect(afterScreening.section1.reviewType).toBe(
      'Observational / Exposure (aetiology) systematic review (human participants)'
    );
    expect(afterScreening.section6.mainSources).toEqual(['PubMed']);
    expect(afterScreening.section6.hasLanguageRestriction).toBe(false);
    expect(afterScreening.section6.languageRestrictions).toBe('No search language restrictions');
    expect(afterScreening.section10.stages.formalSearching).toBe('Started');
    expect(afterScreening.section10.stages.screening).toBe('Started');
    expect(afterScreening.section10.stages.riskOfBias).toBe('Started');
    expect(afterScreening.section10.hasProspectiveWarning).toBe(true);
  });

  it('2. Préserve picoInputs.o dans le protocole PROSPERO lorsque activePico.o === false (Cochrane/PRESS) et gère sans crash picoInputs.o === ""', async () => {
    saveAiConfig({ provider: 'openai', apiKey: 'sk-test-prospero-1234567890' });

    const capturedPrompts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages?: Array<{ role: string; content: string }>;
        };
        const userMsg = body.messages?.find((m) => m.role === 'user')?.content ?? '';
        capturedPrompts.push(userMsg);

        const aiPayload = {
          reviewTitle:
            'Effectiveness of sodium glucose cotransporter two inhibitors in adults with chronic heart failure: a systematic review',
          conditionTags: ['Heart Failure'],
          conditionClarification: 'Chronic heart failure in adult patients.',
          rationaleTemplate:
            'Sodium glucose cotransporter two inhibitors are increasingly prescribed in chronic heart failure [To be completed by the review team: summarize clinical uncertainty and rationale].',
          reviewObjectives:
            'To evaluate the effectiveness and safety of sodium glucose cotransporter two inhibitors compared with standard care in adults with chronic heart failure.',
          topicTags: ['cardiovascular mortality', 'heart failure hospitalization', 'glycemic agents'],
          populationInclusion: 'Adult patients diagnosed with chronic heart failure.',
          populationExclusion: 'Pediatric populations and animal models.',
          interventionTags: ['Sodium-Glucose Transporter 2 Inhibitors'],
          interventionInclusion: 'Oral sodium glucose cotransporter two inhibitor therapy.',
          interventionExclusion: 'Preclinical or in vitro exposure.',
          comparatorTags: ['Placebos'],
          comparatorInclusion: 'Placebo or standard heart failure care.',
          comparatorExclusion: '',
          studyDesignIncluded: 'Randomised controlled trials and prospective cohort studies.',
          studyDesignExcluded: 'Editorials, animal studies, and protocols without published results.',
          context:
            '[Default: no restriction] Studies conducted in any country, healthcare setting, or care level will be eligible.',
          mainOutcomes: userMsg.includes('Hospitalisations')
            ? 'Heart failure hospitalizations \u2014 cardiovascular mortality.[Measurement instrument(s): to be specified]. [Time point(s): to be specified]. [Effect measure: e.g., RR, OR, MD, SMD - to be confirmed].'
            : '',
          additionalOutcomes: ''
        };

        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify(aiPayload) } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    // Cas A : activePico.o === false mais picoInputs.o est renseigné -> conservé dans le protocole clinique PROSPERO
    const draftWithUncheckedO = await generateProsperoEnglishDraft({
      picoInputs: samplePico,
      settings: { activePico: { p: true, i: true, c: false, o: false, not: false } },
      mappedBlocks: sampleBlocks,
      pubmedQuery: '("Heart Failure"[Mesh])',
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });
    expect(capturedPrompts[0]).toContain(samplePico.o);
    expect(capturedPrompts[0]).toContain(
      'ACTIVE clinical protocol criterion — omitted from boolean AND query for recall'
    );
    expect(capturedPrompts[0]).toContain(
      'ACTIVE clinical protocol exclusion criterion — omitted from boolean NOT query for recall'
    );
    expect(draftWithUncheckedO.fields.mainOutcomes).toContain('Heart failure hospitalizations - cardiovascular mortality');
    expect(draftWithUncheckedO.fields.mainOutcomes).not.toContain('\u2014');
    // Vérifie l'espace garanti avant '[' et le retrait du préfixe méta [Default: ...] sur context
    expect(draftWithUncheckedO.fields.mainOutcomes).toContain('mortality. [Measurement instrument(s)');
    expect(draftWithUncheckedO.fields.mainOutcomes).not.toContain('mortality.[');
    expect(draftWithUncheckedO.fields.context).toBe(
      'Studies conducted in any country, healthcare setting, or care level will be eligible.'
    );
    expect(countWords(draftWithUncheckedO.fields.mainOutcomes)).toBeGreaterThanOrEqual(5);

    // Cas B : picoInputs.o === '' -> fallback >= 5 mots sans crash
    const draftWithEmptyO = await generateProsperoEnglishDraft({
      picoInputs: { ...samplePico, o: '' },
      settings: { activePico: { p: true, i: true, c: false, o: false, not: false } },
      mappedBlocks: sampleBlocks,
      pubmedQuery: '("Heart Failure"[Mesh])',
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });
    expect(countWords(draftWithEmptyO.fields.mainOutcomes)).toBeGreaterThanOrEqual(5);
    expect(draftWithEmptyO.fields.mainOutcomes).toContain('[To be specified by the review team');
  });

  it('3. countWords et validation des bornes PROSPERO_WORD_LIMITS', () => {
    expect(countWords('')).toBe(0);
    expect(countWords('   \n\t  ')).toBe(0);
    expect(countWords('Effectiveness of exercise therapy in chronic low back pain')).toBe(9);
    expect(isWithinProsperoWordLimit('Short title', PROSPERO_WORD_LIMITS.reviewTitle)).toBe(false);
    expect(
      isWithinProsperoWordLimit(
        'Effectiveness of structured exercise therapy in adults with chronic low back pain',
        PROSPERO_WORD_LIMITS.reviewTitle
      )
    ).toBe(true);
    expect(
      isWithinProsperoWordLimit(
        Array.from({ length: 35 }, () => 'word').join(' '),
        PROSPERO_WORD_LIMITS.reviewTitle
      )
    ).toBe(false);
    expect(PROSPERO_WORD_LIMITS.rationaleTemplate).toEqual({ min: 5, max: 250 });
    expect(PROSPERO_WORD_LIMITS.studyDesignExcluded).toEqual({ min: 0, max: 150 });
  });

  it('4. sanitizePdfWinAnsi préserve les accents Latin-1 français, la syntaxe booléenne exacte et normalise les glyphes hors WinAnsi', () => {
    const raw =
      'Cœur & Œdème : l’étude “randomisée” \u2014 é, è, ê, à, ç, ù, î, ô \u2014 âge ≥ 18 ans, score ≤ 5 • phase 1 → 2…\u00A0fin\u202F!';
    const cleaned = sanitizePdfWinAnsi(raw);

    expect(cleaned).toContain('Coeur & OEdème');
    expect(cleaned).toContain("l'étude");
    expect(cleaned).toContain('"randomisée"');
    expect(cleaned).toContain('é, è, ê, à, ç, ù, î, ô');
    expect(cleaned).toContain('>= 18 ans');
    expect(cleaned).toContain('<= 5');
    expect(cleaned).toContain('- phase 1 -> 2...');
    expect(cleaned).not.toMatch(/[\u0152\u0153\u2018\u2019\u201C\u201D\u2013\u2014\u2026\u2264\u2265\u2022\u2192\u00A0\u202F]/);

    // Préservation stricte de la syntaxe booléenne PubMed / Embase / Cochrane CENTRAL
    const booleanQueries = [
      '("Migraine Disorders"[Mesh] OR "migraine"[tiab] OR migrain*[tiab]) AND ("Topiramate"[Mesh])',
      "('migraine disorders'/exp OR migrain*:ti,ab,kw OR 'status migrainosus':ti,ab,kw)",
      '([mh "Migraine Disorders"] OR "migraine":ti,ab,kw) NOT ([mh "Animals"] NOT [mh "Humans"])'
    ];
    for (const q of booleanQueries) {
      expect(sanitizePdfWinAnsi(q)).toBe(q);
    }
  });

  it('5. Anti-régression stripSensitiveKeys / normalizeSnapshotForStorage : préserve intégralement prosperoId et prosperoDraft (dont topicTags)', async () => {
    const fullDraft: ProsperoDraftRecord = {
      generatedAt: '2026-12-01T10:00:00.000Z',
      sourceFingerprint: '0123456789abcdef',
      modelUsed: DEFAULT_FAST_MODEL,
      fields: {
        reviewTitle: 'Effectiveness of sodium glucose cotransporter two inhibitors in chronic heart failure',
        conditionTags: ['Heart Failure'],
        conditionClarification: 'Adults with symptomatic chronic heart failure.',
        rationaleTemplate:
          'Clinical rationale template with explicit markers [To be completed by the review team: epidemiological context].',
        reviewObjectives:
          'To evaluate efficacy and safety of SGLT2 inhibitors compared with placebo in chronic heart failure.',
        topicTags: ['cardiovascular mortality', 'hospitalization risk', 'heart failure management'],
        populationInclusion: 'Adults aged 18 years or older with chronic heart failure.',
        populationExclusion: 'Pediatric patients.',
        interventionTags: ['Sodium-Glucose Transporter 2 Inhibitors'],
        interventionInclusion: 'Empagliflozin or dapagliflozin at any therapeutic dose.',
        interventionExclusion: 'Preclinical exposures.',
        comparatorTags: ['Placebos'],
        comparatorInclusion: 'Placebo or usual standard care.',
        comparatorExclusion: 'No active comparator exclusion.',
        studyDesignIncluded: 'Randomised controlled trials and observational cohorts.',
        studyDesignExcluded: 'Editorials, animal studies, and protocols without results.',
        context: 'All clinical care settings [adjust if geographic/setting restriction applies].',
        mainOutcomes:
          'Heart failure hospitalization and cardiovascular mortality [Measurement instrument(s): to be specified].',
        additionalOutcomes: 'All-cause mortality and adverse renal events.'
      }
    };

    const snapshot: SavedReviewSnapshot = {
      schemaVersion: 2,
      id: 'rev-prospero-test',
      title: 'Test PROSPERO persistence',
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      wizardStep: 3,
      summary: {
        pubmedHits: 42,
        loadedArticlesCount: 0,
        screenedCount: 0,
        includedCount: 0,
        robAssessedCount: 0
      },
      picoInputs: samplePico,
      searchSettings: { strategy: 'balanced', filters: ['humans_cochrane'] },
      resultData: null,
      refinementCount: 0,
      screenedArticles: [],
      robEvaluations: {},
      prosperoId: 'CRD42026123456',
      prosperoDraft: fullDraft
    };

    const saved = await saveReview(snapshot);
    expect(saved.prosperoId).toBe('CRD42026123456');
    expect(saved.prosperoDraft).toEqual(fullDraft);
    expect(saved.prosperoDraft?.fields.topicTags).toEqual(fullDraft.fields.topicTags);

    const exportedJson = serializeReviewToJson(saved);
    const parsed = parseAndValidateReviewJson(exportedJson);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.snapshot.prosperoId).toBe('CRD42026123456');
      expect(parsed.snapshot.prosperoDraft).toEqual(fullDraft);
      expect(parsed.snapshot.prosperoDraft?.fields.topicTags).toHaveLength(3);
    }

    // Export Markdown guideSmoke check
    const det = buildDeterministicProsperoData({
      picoInputs: samplePico,
      mappedBlocks: sampleBlocks,
      pubmedQuery: '("Heart Failure"[Mesh])',
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });
    const md = exportProsperoMarkdown(det, fullDraft);
    expect(md).toContain('## Section 1 - Review title and basic details');
    expect(md).toContain('## Section 9 - Planned data synthesis');
    expect(md).toContain('**Recommended PROSPERO option**: Formal synthesis is planned');
    expect(md).not.toContain('No formal data synthesis / Formal synthesis is planned');
    expect(md).toContain('## Section 12 - Additional information & MeSH Headings');
    expect(md).not.toContain('\u2014');
    expect(md).toContain('cardiovascular mortality, hospitalization risk, heart failure management');
  });

  it('6. generatePrismaReportText injecte prosperoId en en-tête et Section A (PRISMA item 24) et ne change rien quand absent', () => {
    const stats = {
      identifiedTotal: 100,
      pubmedCount: 100,
      embaseCount: 0,
      duplicatesRemoved: 0,
      screened: 100,
      excludedScreening: 80,
      fullTextAssessed: 20,
      excludedFullText: 0,
      includedFinal: 15
    };

    const withCrd = generatePrismaReportText(
      '("Heart Failure"[Mesh])',
      stats,
      {
        pico: samplePico,
        prosperoId: 'CRD42026123456'
      }
    );
    expect(withCrd).toContain('Enregistrement PROSPERO : CRD42026123456');
    expect(withCrd).toContain(
      '• Enregistrement du protocole (PRISMA 2020, item 24) : PROSPERO [CRD42026123456]'
    );

    const withoutCrd = generatePrismaReportText(
      '("Heart Failure"[Mesh])',
      stats,
      {
        pico: samplePico
      }
    );
    expect(withoutCrd).not.toContain('Enregistrement PROSPERO');
    expect(withoutCrd).not.toContain('PRISMA 2020, item 24');
  });

  it('7. Découplage affinage équation vs cadrage clinique : retirer un bloc MeSH de P préserve picoInputs (PROSPERO & PRISMA) tout en retirant le descripteur de meshHeadings et en invalidant sourceFingerprint', () => {
    const clinicalPico: PicoInputs = {
      p: 'Adultes atteints de migraine (hors insuffisance rénale sévère)',
      i: 'Topiramate',
      c: 'Placebo',
      o: 'Réduction du nombre de jours de migraine par mois',
      not: ''
    };

    const initialAxes: StructuredAxis[] = [
      {
        picoType: 'P',
        active: true,
        interGroupOperator: 'AND',
        groups: [
          {
            id: 'p_migraine',
            labelFr: 'Migraine',
            conceptEn: 'migraine',
            kind: 'disease',
            meshDescriptors: ['Migraine Disorders'],
            scrTerms: [],
            freeTermsEn: ['migraine'],
            truncations: ['migrain*'],
            status: 'mesh'
          },
          {
            id: 'p_renal',
            labelFr: 'Insuffisance rénale sévère',
            conceptEn: 'renal insufficiency',
            kind: 'disease',
            meshDescriptors: ['Renal Insufficiency'],
            scrTerms: [],
            freeTermsEn: ['renal insufficiency'],
            truncations: [],
            status: 'mesh'
          }
        ]
      },
      {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i_topiramate',
            labelFr: 'Topiramate',
            conceptEn: 'topiramate',
            kind: 'drug_inn',
            meshDescriptors: ['Topiramate'],
            scrTerms: [],
            freeTermsEn: ['topiramate'],
            truncations: [],
            status: 'mesh'
          }
        ]
      }
    ];

    const blocksBeforePatch: MappedBlock[] = [
      {
        picoType: 'P',
        originalText: 'Migraine, Insuffisance rénale sévère',
        descriptor: 'Migraine Disorders',
        meshId: 'D008881',
        descriptors: [
          { descriptor: 'Migraine Disorders', meshId: 'D008881', noExp: false, isMajor: false },
          { descriptor: 'Renal Insufficiency', meshId: 'D051437', noExp: false, isMajor: false }
        ],
        entryTerms: ['migraine', 'renal insufficiency'],
        structuredAxis: initialAxes[0]
      },
      {
        picoType: 'I',
        originalText: 'Topiramate',
        descriptor: 'Topiramate',
        meshId: 'D000077237',
        descriptors: [
          { descriptor: 'Topiramate', meshId: 'D000077237', noExp: false, isMajor: false }
        ],
        entryTerms: ['topiramate'],
        structuredAxis: initialAxes[1]
      }
    ];

    // Patch d'affinage retirant `p_renal` de l'axe P de l'équation pour améliorer la sensibilité
    const patchRes = applyQueryPatchTransaction(initialAxes, {
      rationaleFr: 'Retirer Renal Insufficiency de l’équation P (critère d’exclusion à gérer au screening).',
      operations: [{ op: 'remove_group', axis: 'P', groupId: 'p_renal' }]
    });
    expect(patchRes.appliedOps).toHaveLength(1);
    const patchedPAxis = patchRes.nextAxes.find((a) => a.picoType === 'P')!;
    expect(patchedPAxis.groups.map((g) => g.id)).toEqual(['p_migraine']);

    const blocksAfterPatch: MappedBlock[] = [
      {
        ...blocksBeforePatch[0],
        originalText: 'Migraine',
        descriptors: [
          { descriptor: 'Migraine Disorders', meshId: 'D008881', noExp: false, isMajor: false }
        ],
        entryTerms: ['migraine'],
        structuredAxis: patchedPAxis
      },
      blocksBeforePatch[1]
    ];

    const queryBefore = '("Migraine Disorders"[Mesh] AND "Renal Insufficiency"[Mesh]) AND ("Topiramate"[Mesh])';
    const queryAfter = '("Migraine Disorders"[Mesh]) AND ("Topiramate"[Mesh])';

    const prosperoBefore = buildDeterministicProsperoData({
      picoInputs: clinicalPico,
      mappedBlocks: blocksBeforePatch,
      pubmedQuery: queryBefore,
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });
    const prosperoAfter = buildDeterministicProsperoData({
      picoInputs: clinicalPico, // cadrage clinique initial intact
      mappedBlocks: blocksAfterPatch,
      pubmedQuery: queryAfter,
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });

    // 1. Le cadrage clinique initial reste intact dans PROSPERO (y compris "(hors insuffisance rénale sévère)")
    expect(prosperoAfter.section12.originalLanguageNote).toContain(
      'Adultes atteints de migraine (hors insuffisance rénale sévère)'
    );
    // 2. Le descripteur retiré disparaît bien de meshHeadings et des tags de condition
    expect(prosperoBefore.section12.meshHeadings).toContain('Renal Insufficiency');
    expect(prosperoAfter.section12.meshHeadings).toEqual(['Migraine Disorders', 'Topiramate']);
    expect(prosperoAfter.section12.meshHeadings).not.toContain('Renal Insufficiency');
    expect(prosperoAfter.section1.defaultConditionTags).toEqual(['Migraine Disorders']);
    // 3. Le fingerprint PROSPERO change pour signaler un brouillon à régénérer
    expect(prosperoAfter.sourceFingerprint).not.toBe(prosperoBefore.sourceFingerprint);

    // 4. Le rapport PRISMA (Sections A et B) conserve aussi le cadrage clinique initial
    const prismaReport = generatePrismaReportText(
      queryAfter,
      {
        identifiedTotal: 50,
        pubmedCount: 50,
        embaseCount: 0,
        duplicatesRemoved: 0,
        screened: 0,
        excludedScreening: 0,
        fullTextAssessed: 0,
        excludedFullText: 0,
        includedFinal: 0
      },
      { pico: clinicalPico }
    );
    expect(prismaReport).toContain('• Population (P)                  : Adultes atteints de migraine (hors insuffisance rénale sévère)');
    expect(prismaReport).toContain('- Population cible (P) : Adultes atteints de migraine (hors insuffisance rénale sévère)');
    expect(prismaReport).not.toContain('"Renal Insufficiency"[Mesh]');
  });

  it('8. Transmet intégralement les exclusions de picoInputs.p (ex. hors insuffisance rénale sévère) et picoInputs.not dans le payload LLM PROSPERO', async () => {
    saveAiConfig({ provider: 'openai', apiKey: 'sk-test-prospero-exclusions-999' });

    let capturedSystem = '';
    let capturedUser = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages?: Array<{ role: string; content: string }>;
        };
        capturedSystem = body.messages?.find((m) => m.role === 'system')?.content ?? '';
        capturedUser = body.messages?.find((m) => m.role === 'user')?.content ?? '';

        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    reviewTitle: 'Effectiveness of topiramate compared with placebo in adults with migraine: a systematic review',
                    conditionTags: ['Migraine Disorders'],
                    conditionClarification: '',
                    rationaleTemplate:
                      'This systematic review evaluates topiramate compared with placebo in adults with migraine. [To be completed by the review team: clinical background, evidence gap, and rationale for this review.]',
                    reviewObjectives:
                      'To evaluate the effectiveness of topiramate compared with placebo on monthly migraine days in adults with migraine.',
                    topicTags: ['migraine prophylaxis', 'monthly migraine days', 'anticonvulsant therapy'],
                    populationInclusion: 'Adults diagnosed with migraine.',
                    populationExclusion: 'Patients with severe renal insufficiency and pediatric populations.',
                    interventionTags: ['Topiramate'],
                    interventionInclusion: 'Topiramate therapy.',
                    interventionExclusion: '',
                    comparatorTags: ['Placebos'],
                    comparatorInclusion: 'Placebo.',
                    comparatorExclusion: '',
                    studyDesignIncluded: 'Randomised controlled trials and non-randomised studies.',
                    studyDesignExcluded: 'Editorials, preclinical animal studies, and protocols without published results.',
                    context: 'Studies conducted in any country, healthcare setting, or care level will be eligible.',
                    mainOutcomes:
                      'Reduction in monthly migraine days. [Measurement instrument(s): to be specified]. [Time point(s): to be specified]. [Effect measure: e.g., RR, OR, MD, SMD - to be confirmed].',
                    additionalOutcomes: ''
                  })
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    const picoWithExclusions: PicoInputs = {
      p: 'Adultes atteints de migraine (hors insuffisance rénale sévère)',
      i: 'Topiramate',
      c: 'Placebo',
      o: 'Réduction du nombre de jours de migraine par mois',
      not: 'Population pédiatrique'
    };

    const draft = await generateProsperoEnglishDraft({
      picoInputs: picoWithExclusions,
      settings: { activePico: { p: true, i: true, c: true, o: false, not: true } },
      mappedBlocks: sampleBlocks,
      pubmedQuery: '("Migraine Disorders"[Mesh]) AND ("Topiramate"[Mesh])',
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });

    expect(capturedUser).toContain('Adultes atteints de migraine (hors insuffisance rénale sévère)');
    expect(capturedUser).toContain('Population pédiatrique');
    expect(capturedSystem).toContain('MANDATORY PRIORITY RULE');
    expect(capturedSystem).toContain('populationExclusion');
    expect(draft.fields.populationExclusion).toContain('severe renal insufficiency');
  });

  it('9. Mode PECO explicite (settings.approach = "peco") : reviewType observationnel, Non-randomised studies, ROBINS-E / ROBINS-I, persistance et consigne sans comparateur', async () => {
    const pecoSettings: PipelineSettings = {
      approach: 'peco',
      strategy: 'balanced',
      filters: ['humans_cochrane']
    };

    // Vérification de la persistance de approach dans sanitizeSearchSettings
    expect(sanitizeSearchSettings(pecoSettings).approach).toBe('peco');

    const pecoData = buildDeterministicProsperoData({
      picoInputs: {
        p: 'Adultes en soins primaires',
        i: 'Exposition aux antipsychotiques',
        c: '',
        o: 'Survenue d\'un syndrome parkinsonien secondaire',
        not: ''
      },
      settings: pecoSettings,
      mappedBlocks: sampleBlocks,
      pubmedQuery: '("Antipsychotic Agents"[Mesh]) AND ("Parkinsonian Disorders"[Mesh])',
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });

    expect(pecoData.section1.reviewType).toBe(
      'Observational / Exposure (aetiology) systematic review (human participants)'
    );
    expect(pecoData.section2.studyDesignCheckboxes).toEqual(['Non-randomised studies']);
    expect(pecoData.section7.tools).toContain('ROBINS-E / ROBINS-I');
    expect(pecoData.section2.hasComparator).toBe(false);

    // Si le filtre rct est explicitement coché en PECO, Randomised studies reste respecté
    const pecoWithRct = buildDeterministicProsperoData({
      picoInputs: { p: 'Adultes', i: 'Exposition X', c: '', o: 'Issue Y', not: '' },
      settings: { approach: 'peco', filters: ['humans_cochrane', 'rct'] },
      mappedBlocks: sampleBlocks,
      pubmedQuery: '("Heart Failure"[Mesh])',
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });
    expect(pecoWithRct.section2.studyDesignCheckboxes).toEqual(['Randomised studies']);
    expect(pecoWithRct.section7.tools).toContain('Cochrane RoB-2');
    expect(pecoWithRct.section7.tools).toContain('ROBINS-E / ROBINS-I');

    // Vérification que le prompt LLM interdit "compared with no specified comparator"
    saveAiConfig({ provider: 'openai', apiKey: 'sk-test-peco-no-comp-123456' });
    let capturedSystem = '';
    let capturedUser = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages?: Array<{ role: string; content: string }>;
        };
        capturedSystem = body.messages?.find((m) => m.role === 'system')?.content ?? '';
        capturedUser = body.messages?.find((m) => m.role === 'user')?.content ?? '';
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    reviewTitle:
                      'Association between antipsychotic exposure and secondary parkinsonism in adults in primary care: a systematic review',
                    conditionTags: ['Parkinsonian Disorders'],
                    conditionClarification: '',
                    rationaleTemplate:
                      'This systematic review evaluates the association between antipsychotic exposure and secondary parkinsonism in adults. [To be completed by the review team: clinical background, evidence gap, and rationale for this review.]',
                    reviewObjectives:
                      'To evaluate the association between antipsychotic exposure and secondary parkinsonism in adults in primary care.',
                    topicTags: ['drug-induced parkinsonism', 'primary care', 'antipsychotic adverse effects'],
                    populationInclusion: 'Adults in primary care.',
                    populationExclusion: '',
                    interventionTags: ['Antipsychotic Agents'],
                    interventionInclusion: 'Exposure to antipsychotic agents.',
                    interventionExclusion: '',
                    comparatorTags: [],
                    comparatorInclusion: '',
                    comparatorExclusion: '',
                    studyDesignIncluded: 'Non-randomised observational studies.',
                    studyDesignExcluded: 'Editorials, preclinical studies, and protocols without results.',
                    context: 'Studies conducted in any country, healthcare setting, or care level will be eligible.',
                    mainOutcomes:
                      'Occurrence of secondary parkinsonism. [Measurement instrument(s): to be specified]. [Time point(s): to be specified]. [Effect measure: e.g., RR, OR, MD, SMD - to be confirmed].',
                    additionalOutcomes: ''
                  })
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    await generateProsperoEnglishDraft({
      picoInputs: {
        p: 'Adultes en soins primaires',
        i: 'Exposition aux antipsychotiques',
        c: '',
        o: 'Survenue d\'un syndrome parkinsonien secondaire',
        not: ''
      },
      settings: pecoSettings,
      mappedBlocks: sampleBlocks,
      pubmedQuery: '("Antipsychotic Agents"[Mesh]) AND ("Parkinsonian Disorders"[Mesh])',
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });

    expect(capturedUser).toContain('Observational / Exposure (aetiology) systematic review (human participants)');
    expect(capturedSystem).toContain('NEVER write "versus no specified comparator"');
    expect(capturedSystem).toContain('compared with no specified comparator');
  });

  it('10. Micro-finitions PROSPERO : noms de bases propres dans Selection process note, note PDF CENTRAL conditionnelle et Markdown 100 % anglais', () => {
    const detAll = buildDeterministicProsperoData({
      picoInputs: samplePico,
      settings: {
        strategy: 'balanced',
        filters: [],
        activePico: { p: true, i: true, c: false, o: true, not: false }
      },
      mappedBlocks: sampleBlocks,
      pubmedQuery: '("Heart Failure"[Mesh]) AND ("Sodium-Glucose Transporter 2 Inhibitors"[Mesh])',
      embaseQuery: "('heart failure'/exp) AND ('sglt2 inhibitor'/exp)",
      cochraneQuery: '([mh "Heart Failure"]) AND ([mh "Sodium-Glucose Transporter 2 Inhibitors"])',
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });

    // 1. Main sources conserve les annotations détaillées, mais Selection process note utilise des noms propres sans crochets
    expect(detAll.section6.mainSources.join(' ')).toContain('[translated strategy ready');
    expect(detAll.section6.selectionProcessNote).toContain(
      'Records retrieved from PubMed, Embase, and Cochrane CENTRAL will be imported'
    );
    expect(detAll.section6.selectionProcessNote).not.toContain('[translated strategy ready');

    // Adaptation dynamique aux bases actives (2 bases -> "PubMed and Embase")
    const detTwo = buildDeterministicProsperoData({
      picoInputs: samplePico,
      settings: { strategy: 'balanced', filters: [] },
      mappedBlocks: sampleBlocks,
      pubmedQuery: '("Heart Failure"[Mesh])',
      embaseQuery: "('heart failure'/exp)",
      cochraneQuery: '',
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });
    expect(detTwo.section6.selectionProcessNote).toContain(
      'Records retrieved from PubMed and Embase will be imported'
    );
    expect(detTwo.section6.selectionProcessNote).not.toContain('Cochrane CENTRAL');

    // 2. Note PDF Cochrane CENTRAL conditionnelle selon présence du filtre non destructif
    const centralWithoutHuman = '([mh "Heart Failure"]) AND ([mh "Sodium-Glucose Transporter 2 Inhibitors"])';
    const centralWithHuman = `${centralWithoutHuman} NOT ([mh "Animals"] NOT [mh "Humans"])`;

    const noteWithoutHuman = buildCochraneCentralPdfNote(centralWithoutHuman);
    expect(noteWithoutHuman).toContain('apply date limits directly in Cochrane Library filters.');
    expect(noteWithoutHuman).not.toContain('NOT ([mh "Animals"] NOT [mh "Humans"])');

    const noteWithHuman = buildCochraneCentralPdfNote(centralWithHuman);
    expect(noteWithHuman).toContain('apply date limits directly in Cochrane Library filters.');
    expect(noteWithHuman).toContain(
      'Human filtering uses non-destructive NOT ([mh "Animals"] NOT [mh "Humans"]).'
    );

    // 3. Export Markdown PROSPERO sans annotations FR résiduelles
    const md = exportProsperoMarkdown(detAll, null);
    expect(md).toContain(
      '- **Country**: France [To be completed if co-authors are based in other countries]'
    );
    expect(md).toContain(
      '- **Published studies**: We will search for published studies (Optional: tick "We will search for unpublished studies" only if trial registries or grey literature are included)'
    );
    expect(md).not.toContain('À compléter');
    expect(md).not.toContain('Optionnel');
    expect(md).not.toMatch(/co-auteurs|littérature grise/i);
  });
});
