import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  aiScreenBatchArticles,
  cleanAbstractTextForLlm,
  clearAiScreeningCache,
  compressAbstractForLlm,
  computePicoFingerprint,
  saveAiConfig
} from '../../src/services/localAiService';
import {
  SCREENING_BATCH_SIZE,
  SCREENING_CONCURRENCY,
  evaluateDeterministicScreeningPreFilter,
  runAgentScreeningDeep,
  type ScreenedArticle
} from '../../src/services/agentScreener';
import { getRoleModelConfig } from '../../src/services/modelRegistry';
import { hydrateLegacyScreenedArticle } from '../../src/services/reviewStorageService';
import type { MappedBlock } from '../../src/services/multiAgentWorkflow';
import {
  buildStep2QualificationsList,
  buildStep2ScopeSummary,
  classifyMaybeArticleSubFilter,
  computeMaybeSubFilterCounts,
  extractDiscriminantPubTypePills,
  filterScreenedArticles,
  getAbstractStatusKind
} from '../../src/components/prisma/prismaHelpers';

function makeOpenAiOk(payload: unknown, model?: string): Response {
  const screenCfg = getRoleModelConfig('screen_batch');
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-test',
      model: model ?? screenCfg.primary,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: typeof payload === 'string' ? payload : JSON.stringify(payload)
          },
          finish_reason: 'stop'
        }
      ],
      usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 }
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

describe('Step 3 Pre-Screening Optimization Suite', () => {
  beforeEach(() => {
    clearAiScreeningCache();
    saveAiConfig({
      provider: 'openai',
      apiKey: 'sk-test-screening-opt',
      fastModel: getRoleModelConfig('screen_batch').primary
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('1. Abstract compression without amputation & enriched record payload', () => {
    it('preserves Objective/Background alongside Methods, Results, Conclusions and registry IDs on long structured abstracts', () => {
      const longStructured = [
        'BACKGROUND: Primary care adults with chronic insomnia frequently use melatonin or z-drugs. ' + 'Context detail. '.repeat(45),
        'METHODS: Multicenter double-blind randomized controlled trial in 420 ambulatory adults (NCT04123456). ' + 'Protocol detail. '.repeat(55),
        'RESULTS: Mean PSQI score improved by -3.2 points versus placebo (p < 0.001) with shorter sleep latency. ' + 'Statistical result. '.repeat(70),
        'CONCLUSIONS: Melatonin significantly improved validated sleep quality measures in ambulatory adults. ' + 'Clinical summary. '.repeat(40)
      ].join('\n');

      const compressed = compressAbstractForLlm(longStructured, 1500);
      expect(compressed.length).toBeLessThanOrEqual(1520);
      expect(compressed).toContain('BACKGROUND:');
      expect(compressed).toContain('METHODS:');
      expect(compressed).toContain('RESULTS:');
      expect(compressed).toContain('CONCLUSIONS:');
      expect(compressed).toContain('NCT04123456');
    });

    it('keeps abstracts <= 3000 chars intact with abstractTruncated=false, and flags > 3000 chars with abstractTruncated=true + pubDate/source', async () => {
      const normalAbstract = 'Randomized double-blind trial in primary care adults evaluating sleep quality via PSQI over 8 weeks. '.repeat(18);
      const longAbstract =
        'OBJECTIVE: Evaluate sleep quality in primary care. ' +
        'METHODS: ' + 'Detailed ambulatory RCT methodology. '.repeat(45) +
        'RESULTS: ' + 'PSQI and ISI scores improved significantly versus placebo. '.repeat(55) +
        'CONCLUSIONS: ' + 'Sustained clinical benefit observed. '.repeat(20);

      expect(cleanAbstractTextForLlm(normalAbstract).cleaned.length).toBeLessThanOrEqual(3000);
      expect(cleanAbstractTextForLlm(longAbstract).cleaned.length).toBeGreaterThan(3000);

      let capturedUserContent = '';
      let capturedSystemContent = '';
      let capturedCacheKey = '';

      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || '{}')) as {
            messages?: Array<{ role: string; content: string }>;
            prompt_cache_key?: string;
          };
          capturedSystemContent = body.messages?.find(m => m.role === 'system')?.content || '';
          capturedUserContent = body.messages?.find(m => m.role === 'user')?.content || '';
          capturedCacheKey = body.prompt_cache_key || '';
          return makeOpenAiOk({
            results: [
              { pmid: '1', status: 'included', exclusionCategory: null, evidenceSnippet: 'RCT PSQI improved' },
              { pmid: '2', status: 'included', exclusionCategory: null, evidenceSnippet: 'Long RCT PSQI improved' }
            ]
          });
        })
      );

      await aiScreenBatchArticles(
        [
          {
            pmid: '90000001',
            title: 'Normal length RCT',
            abstract: normalAbstract,
            pubDate: '2024 May',
            source: 'BMJ',
            publicationTypes: ['Randomized Controlled Trial']
          },
          {
            pmid: '90000002',
            title: 'Long structured RCT',
            abstract: longAbstract,
            pubDate: '2025 Jan',
            source: 'Lancet',
            publicationTypes: ['Randomized Controlled Trial']
          }
        ],
        { p: 'Adultes en soins primaires', i: 'Mélatonine', c: 'Placebo', o: 'Qualité du sommeil' },
        undefined,
        {
          approach: 'pico',
          dateRange: '2020 – 2026',
          step2ScopeSummary: ['I: MeSH: Melatonin | DCI/ATC: melatonin | Synonymes: circadian agonist'],
          qualifications: ['therapeutic use'],
          activeNotAxis: true
        }
      );

      expect(capturedCacheKey).toMatch(/^meshcraft:screen:v3:/);
      // Extract untrusted JSON records
      const jsonMatch = /<untrusted_records>\s*([\s\S]*?)\s*<\/untrusted_records>/.exec(capturedUserContent);
      expect(jsonMatch).not.toBeNull();
      const payload = JSON.parse(jsonMatch![1]) as {
        records: Array<{
          idLot: string;
          abstractTruncated: boolean;
          pubDate?: string;
          source?: string;
          abstract: string;
        }>;
      };
      expect(payload.records).toHaveLength(2);
      expect(payload.records[0].abstractTruncated).toBe(false);
      expect(payload.records[0].pubDate).toBe('2024 May');
      expect(payload.records[0].source).toBe('BMJ');
      expect(payload.records[0].abstract).toBe(cleanAbstractTextForLlm(normalAbstract).cleaned);

      expect(payload.records[1].abstractTruncated).toBe(true);
      expect(payload.records[1].pubDate).toBe('2025 Jan');
      expect(payload.records[1].source).toBe('Lancet');

      // Prompt calibration checks
      expect(capturedSystemContent).toContain('Contexte de soins (soins primaires / ambulatoire)');
      expect(capturedSystemContent).toContain('mesure clinique validée');
      expect(capturedSystemContent).toContain('"abstractTruncated": true');
      expect(capturedSystemContent).toContain('Utiliser le champ "pubDate"');
      expect(capturedSystemContent).toContain('Périmètre terminologique validé à l\'Étape 2');
      expect(capturedSystemContent).toContain('Melatonin');
      expect(capturedSystemContent).toContain('therapeutic use');
    });
  });

  describe('2. Step 2 context summary, fingerprint & fallback cache hit + evaluatedModel', () => {
    it('builds bounded Step 2 scope excluding inactive axes and updates computePicoFingerprint', () => {
      const blocks: MappedBlock[] = [
        {
          picoType: 'I',
          active: true,
          originalText: 'IPP',
          descriptor: 'Proton Pump Inhibitors',
          meshId: 'D054328',
          descriptors: [{ descriptor: 'Proton Pump Inhibitors', meshId: 'D054328', noExp: false, isMajor: false }],
          entryTerms: ['PPI', 'acid suppression'],
          expandedInnTerms: ['omeprazole', 'esomeprazole', 'pantoprazole'],
          innExpansionMeta: { meshUi: 'D054328', scope: 'FR_BDPM', generatedAt: '2026-01-01T00:00:00Z' },
          selectedQualifiers: ['adverse effects']
        },
        {
          picoType: 'O',
          active: false,
          originalText: 'Insuffisance rénale',
          descriptor: 'Kidney Failure, Chronic',
          meshId: 'D007676',
          descriptors: [{ descriptor: 'Kidney Failure, Chronic', meshId: 'D007676', noExp: false, isMajor: false }],
          entryTerms: ['chronic kidney disease'],
          selectedQualifiers: ['chemically induced']
        }
      ];

      const summary = buildStep2ScopeSummary(blocks);
      expect(summary).toHaveLength(1);
      expect(summary[0]).toContain('I:');
      expect(summary[0]).toContain('Proton Pump Inhibitors');
      expect(summary[0]).toContain('omeprazole');
      expect(summary[0]).not.toContain('Kidney Failure');

      const quals = buildStep2QualificationsList({ qualifiers: ['therapeutic use'] }, blocks);
      expect(quals).toContain('therapeutic use');
      expect(quals).toContain('adverse effects');
      expect(quals).not.toContain('chemically induced');

      const pico = { p: 'Adults', i: 'PPI', c: '', o: 'CKD' };
      const fpBase = computePicoFingerprint(pico, { approach: 'peco' });
      const fpWithStep2 = computePicoFingerprint(pico, {
        approach: 'peco',
        step2ScopeSummary: summary,
        qualifications: quals,
        activeNotAxis: true
      });
      expect(fpWithStep2).not.toBe(fpBase);
    });

    it('hits local cache on second call after primary->fallback switch and preserves evaluatedModel + evaluatedBy=openai', async () => {
      const screenCfg = getRoleModelConfig('screen_batch');
      const fallbackModel = screenCfg.fallbacks[0];
      expect(fallbackModel).toBeTruthy();

      let fetchCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          fetchCalls += 1;
          const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
          if (body.model === screenCfg.primary) {
            return new Response(
              JSON.stringify({ error: { message: 'Temporary overload', type: 'server_error' } }),
              { status: 503, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return makeOpenAiOk(
            {
              results: [
                { pmid: '1', status: 'included', exclusionCategory: null, evidenceSnippet: 'Fallback RCT match' }
              ]
            },
            fallbackModel
          );
        })
      );

      const sampleArticle = {
        pmid: '91000001',
        title: 'Primary care RCT of drug A vs placebo',
        authors: 'Dupont J',
        source: 'BMJ',
        pubDate: '2025',
        abstract: 'Randomized double-blind trial in 300 primary care patients demonstrating significant benefit on clinical endpoint.',
        publicationTypes: ['Randomized Controlled Trial'],
        meshHeadings: ['Humans']
      };
      const pico = { p: 'Adults', i: 'Drug A', c: 'Placebo', o: 'Clinical endpoint' };

      const report1 = await runAgentScreeningDeep([sampleArticle], pico);
      expect(report1.totalIncluded).toBe(1);
      expect(report1.screenedArticles[0].evaluatedBy).toBe('openai');
      expect(report1.screenedArticles[0].evaluatedModel).toBe(fallbackModel);

      const callsAfterFirstRun = fetchCalls;
      expect(callsAfterFirstRun).toBeGreaterThanOrEqual(2);

      // Second call must hit local cache under fallbackModel with 0 extra network calls
      const res2 = await aiScreenBatchArticles([sampleArticle], pico);
      expect(fetchCalls).toBe(callsAfterFirstRun);
      expect(res2).toHaveLength(1);
      expect(res2[0].evaluatedModel).toBe(fallbackModel);

      // Storage hydration preserves evaluatedModel
      const hydrated = hydrateLegacyScreenedArticle(report1.screenedArticles[0]);
      expect(hydrated.evaluatedBy).toBe('openai');
      expect(hydrated.evaluatedModel).toBe(fallbackModel);
    });
  });

  describe('3. Zero-token deterministic pre-filters & false-maybe elimination', () => {
    it('excludes retracted articles, errata and pure guidelines (unless paired with eligible study type)', () => {
      const retracted = evaluateDeterministicScreeningPreFilter({
        title: 'Retracted study on statins',
        abstract: '',
        publicationTypes: ['Journal Article', 'Retracted Publication']
      });
      expect(retracted?.status).toBe('excluded');
      expect(retracted?.evaluatedBy).toBe('local_guardrail');

      const erratum = evaluateDeterministicScreeningPreFilter({
        title: 'Erratum to drug trial',
        abstract: '',
        publicationTypes: ['Published Erratum']
      });
      expect(erratum?.status).toBe('excluded');

      const pureGuideline = evaluateDeterministicScreeningPreFilter({
        title: 'Clinical practice guideline for insomnia',
        abstract: '',
        publicationTypes: ['Practice Guideline']
      });
      expect(pureGuideline?.status).toBe('excluded');

      const guidelineWithSr = evaluateDeterministicScreeningPreFilter(
        {
          title: 'Guideline with systematic review',
          abstract: 'We conducted a systematic review of randomized trials to support clinical recommendations.',
          publicationTypes: ['Practice Guideline', 'Systematic Review']
        },
        { activeFilters: ['systematic'] }
      );
      expect(guidelineWithSr).toBeNull();
    });

    it('excludes records strictly outside active dateRange when pubDate year is unambiguous, and keeps unparsable pubDate', () => {
      const tooOld = evaluateDeterministicScreeningPreFilter(
        {
          title: 'Old RCT',
          abstract: 'Randomized clinical trial of therapy X in 200 patients.',
          pubDate: '2012 Mar',
          publicationTypes: ['Randomized Controlled Trial']
        },
        { dateRange: '2015 – 2025' }
      );
      expect(tooOld?.status).toBe('excluded');
      expect(tooOld?.evidenceSnippet).toContain('2012');

      const inWindow = evaluateDeterministicScreeningPreFilter(
        {
          title: 'Recent RCT',
          abstract: 'Randomized clinical trial of therapy X in 200 patients.',
          pubDate: '2021 Jun',
          publicationTypes: ['Randomized Controlled Trial']
        },
        { dateRange: '2015 – 2025' }
      );
      expect(inWindow).toBeNull();

      const missingYear = evaluateDeterministicScreeningPreFilter(
        {
          title: 'Undated RCT',
          abstract: 'Randomized clinical trial of therapy X in 200 patients.',
          pubDate: 'In Press',
          publicationTypes: ['Randomized Controlled Trial']
        },
        { dateRange: '2015 – 2025' }
      );
      expect(missingYear).toBeNull();
    });

    it('excludes pure preclinical animal records (Animals without Humans) and preserves mixed Animals+Humans records', () => {
      const animalOnly = evaluateDeterministicScreeningPreFilter(
        {
          title: 'Effects of drug X in Sprague-Dawley rats',
          abstract: 'Experimental study evaluating mechanisms in rodents.',
          meshHeadings: ['Animals', 'Rats, Sprague-Dawley', 'Sleep/drug effects'],
          publicationTypes: ['Journal Article']
        },
        { activeFilters: ['humans_cochrane'] }
      );
      expect(animalOnly?.status).toBe('excluded');
      expect(animalOnly?.exclusionReason).toMatch(/préclinique/i);

      const mixedHumansAnimals = evaluateDeterministicScreeningPreFilter(
        {
          title: 'Translational study in mice and patients',
          abstract: 'Combined experimental and human cohort study evaluating biomarker and sleep scores.',
          meshHeadings: ['Animals', 'Humans', 'Mice'],
          publicationTypes: ['Journal Article']
        },
        { activeFilters: ['humans_cochrane'] }
      );
      expect(mixedHumansAnimals).toBeNull();
    });

    it('excludes SR/MA protocols and abstractless pure narrative reviews when !allowsSecondaryLiterature', () => {
      const srProtocolPrimaryReview = evaluateDeterministicScreeningPreFilter(
        {
          title: 'Melatonin for insomnia: protocol for a systematic review and meta-analysis',
          abstract: 'This protocol describes a planned systematic review.',
          publicationTypes: ['Journal Article']
        },
        { approach: 'pico', activeFilters: ['rct'] }
      );
      expect(srProtocolPrimaryReview?.status).toBe('excluded');

      const srProtocolSecondaryReview = evaluateDeterministicScreeningPreFilter(
        {
          title: 'Melatonin for insomnia: protocol for a systematic review and meta-analysis',
          abstract: 'This protocol describes a planned systematic review.',
          publicationTypes: ['Journal Article']
        },
        { approach: 'pico', activeFilters: ['systematic'] }
      );
      expect(srProtocolSecondaryReview?.status).toBe('maybe');

      // Pure narrative Review with empty abstract must be excluded (NOT maybe!)
      const narrativeNoAbstract = evaluateDeterministicScreeningPreFilter(
        {
          title: 'Current perspectives on insomnia management in primary care',
          abstract: '',
          publicationTypes: ['Journal Article', 'Review']
        },
        { approach: 'pico' }
      );
      expect(narrativeNoAbstract?.status).toBe('excluded');

      // Review + primary study pubType is NOT excluded deterministically
      const reviewWithRct = evaluateDeterministicScreeningPreFilter(
        {
          title: 'Trial and overview of insomnia therapy',
          abstract: 'Randomized double-blind trial in 180 adults evaluating sleep efficiency.',
          publicationTypes: ['Review', 'Randomized Controlled Trial']
        },
        { approach: 'pico' }
      );
      expect(reviewWithRct).toBeNull();
    });
  });

  describe('4. Concurrency/batch constants & failedRecordKeys for targeted retry', () => {
    it('exports BATCH_SIZE=15, CONCURRENCY=4 and returns failedRecordKeys on partial sub-batch failure', async () => {
      expect(SCREENING_BATCH_SIZE).toBe(15);
      expect(SCREENING_CONCURRENCY).toBe(4);

      const corpus = Array.from({ length: 17 }, (_, idx) => ({
        pmid: String(92000001 + idx),
        title: `Study #${idx + 1}`,
        authors: 'Author A',
        source: 'BMJ',
        pubDate: '2025',
        abstract: 'Randomized clinical trial assessing sleep quality in ambulatory adults over 12 weeks.'
      }));

      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          const bodyStr = String(init?.body || '');
          if (bodyStr.includes('Study #1\\"')) {
            return makeOpenAiOk({
              results: corpus.slice(0, 15).map((_, idx) => ({
                pmid: String(idx + 1),
                status: 'included',
                exclusionCategory: null,
                evidenceSnippet: 'Batch 1 ok'
              }))
            });
          }
          return makeOpenAiOk('invalid-json-response');
        })
      );

      const report = await runAgentScreeningDeep(corpus, {
        p: 'Adults',
        i: 'Intervention',
        c: 'Placebo',
        o: 'Sleep quality'
      });

      expect(report.totalIncluded).toBe(15);
      expect(report.failedPendingCount).toBe(2);
      expect(report.failedRecordKeys).toEqual(['pmid:92000016', 'pmid:92000017']);
    });
  });

  describe('5. Step 3 UI pure helpers (abstract badges, pubType pills, maybe sub-filters)', () => {
    it('classifies abstract status kinds cleanly (missing, short, normal=null, truncated)', () => {
      expect(getAbstractStatusKind('')).toBe('missing');
      expect(getAbstractStatusKind('Too short text')).toBe('missing');
      expect(getAbstractStatusKind('No abstract available for this record.')).toBe('missing');
      expect(getAbstractStatusKind('Short abstract describing a pilot trial of 40 patients in primary care.')).toBe('short');
      expect(getAbstractStatusKind('Normal clinical trial abstract. '.repeat(25))).toBeNull();
      expect(getAbstractStatusKind('Very long clinical abstract text. '.repeat(120))).toBe('truncated');
    });

    it('filters PubMed noise and caps discriminant publicationTypes pills at max 2', () => {
      expect(
        extractDiscriminantPubTypePills([
          'Journal Article',
          'Research Support, Non-U.S. Gov\'t',
          'English Abstract',
          'Randomized Controlled Trial',
          'Multicenter Study',
          'Comparative Study'
        ])
      ).toEqual(['RCT', 'Multicenter']);

      expect(
        extractDiscriminantPubTypePills(['Journal Article', 'Research Support, N.I.H., Extramural'])
      ).toEqual([]);

      expect(
        extractDiscriminantPubTypePills(['Journal Article', 'Retracted Publication', 'Randomized Controlled Trial'])
      ).toEqual(['Retracted', 'RCT']);
    });

    it('classifies maybe sub-filters, counts them accurately and filters articles', () => {
      const base = {
        authors: 'Author A',
        source: 'BMJ',
        pubDate: '2025',
        meshHeadings: [],
        url: 'https://pubmed.ncbi.nlm.nih.gov/1/'
      };
      const articles: ScreenedArticle[] = [
        {
          ...base,
          id: 'pmid:1',
          pmid: '1',
          title: 'Trial protocol for insomnia',
          abstract: 'Study protocol for a randomized trial.',
          recordKind: 'trial_registry',
          publicationTypes: ['Clinical Trial Protocol'],
          status: 'maybe'
        },
        {
          ...base,
          id: 'pmid:2',
          pmid: '2',
          title: 'Conference abstract on sleep',
          abstract: 'Meeting abstract presented at annual sleep congress.',
          publicationTypes: ['Conference Abstract'],
          status: 'maybe'
        },
        {
          ...base,
          id: 'pmid:3',
          pmid: '3',
          title: 'Article without abstract',
          abstract: '',
          publicationTypes: ['Journal Article'],
          status: 'maybe'
        },
        {
          ...base,
          id: 'pmid:4',
          pmid: '4',
          title: 'Ambiguous clinical trial',
          abstract: 'Randomized study in adults with partially reported outcome metrics requiring full-text check.',
          publicationTypes: ['Randomized Controlled Trial'],
          status: 'maybe'
        },
        {
          ...base,
          id: 'pmid:5',
          pmid: '5',
          title: 'Included trial',
          abstract: 'Clear RCT meeting all PICO criteria.',
          publicationTypes: ['Randomized Controlled Trial'],
          status: 'included'
        }
      ];

      expect(classifyMaybeArticleSubFilter(articles[0])).toBe('protocols_registries');
      expect(classifyMaybeArticleSubFilter(articles[1])).toBe('conference');
      expect(classifyMaybeArticleSubFilter(articles[2])).toBe('no_abstract');
      expect(classifyMaybeArticleSubFilter(articles[3])).toBe('ai_uncertainty');

      const counts = computeMaybeSubFilterCounts(articles);
      expect(counts).toEqual({
        all: 4,
        ai_uncertainty: 1,
        protocols_registries: 1,
        conference: 1,
        no_abstract: 1
      });

      expect(filterScreenedArticles(articles, 'maybe', 'all', '', 'ai_uncertainty').map(a => a.pmid)).toEqual(['4']);
      expect(filterScreenedArticles(articles, 'maybe', 'all', '', 'no_abstract').map(a => a.pmid)).toEqual(['3']);
      expect(filterScreenedArticles(articles, 'maybe', 'all', '', 'all')).toHaveLength(4);
    });
  });
});
