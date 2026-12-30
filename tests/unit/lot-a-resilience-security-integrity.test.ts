import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OpenAiAuthError,
  OpenAiFatalRequestError
} from '../../src/services/openAiClient';
import { setCachedSecretsStatus, resetCachedSecretsStatus } from '../../src/services/secretsService';
import { mapErrorToUserMessage } from '../../src/services/ai/shared';
import {
  isFatalAuthErrorMessage,
  runRoB2BatchEvaluationIsolated
} from '../../src/services/ai/rob2';
import { runFullTextPdfAnalysisBatch } from '../../src/services/ai/robFullText';
import { runAgentScreeningDeep } from '../../src/services/agentScreener';
import { fetchAndExtractPmcXml } from '../../src/services/pmcXmlExtractor';
import {
  computeReviewSummary,
  parseAndValidateReviewJson,
  serializeReviewToJson,
  type SavedReviewSnapshot
} from '../../src/services/reviewStorageService';
import { AUTH_ERROR_HEADER } from '../../src/services/authService';
import type { CanonicalStudyRecord } from '../../src/services/studyRecordTypes';

function makeArticle(index: number, overrides?: Partial<CanonicalStudyRecord>): CanonicalStudyRecord {
  const pmid = String(70000000 + index);
  return {
    id: `pmid:${pmid}`,
    pmid,
    identifiers: { pmid },
    sources: ['pubmed'],
    recordKind: 'article',
    title: `Randomized controlled trial ${index} on heart failure`,
    authors: `Smith J, Doe A`,
    source: 'NEJM',
    pubDate: '2024',
    abstract:
      'Methods: Double-blind randomized controlled trial of 400 adults comparing drug A versus placebo for 12 months. Results: Primary endpoint reduced significantly (HR 0.72, 95% CI 0.58-0.89).',
    meshHeadings: ['Heart Failure'],
    publicationTypes: ['Randomized Controlled Trial', 'Journal Article'],
    url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    status: 'pending',
    ...overrides
  };
}

function makePdfMeta(sha: string) {
  return {
    fileName: `${sha}.pdf`,
    pageCount: 8,
    sha256: sha,
    charCount: 15000,
    extractedAt: '2026-12-30T10:00:00Z'
  };
}

describe('Lot A — Résilience IA, sécurité secrets & intégrité scientifique', () => {
  beforeEach(() => {
    setCachedSecretsStatus({
      openai: {
        configured: true,
        isValidated: true,
        validatedAt: '2026-12-30T09:00:00Z',
        hint: '••••1234',
        updatedAt: Date.now()
      }
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetCachedSecretsStatus();
  });

  describe('1. Coupe-circuits fatals 429 insufficient_quota & 401 session_invalid', () => {
    it('mapErrorToUserMessage et isFatalAuthErrorMessage reconnaissent session expirée et quota épuisé', () => {
      const sessionMsgFr = mapErrorToUserMessage(
        new OpenAiAuthError('Session expirée ou accès non autorisé. Veuillez vous reconnecter.'),
        'fr'
      );
      expect(sessionMsgFr.toLowerCase()).toContain('session expir');
      expect(isFatalAuthErrorMessage(new Error(sessionMsgFr))).toBe(true);

      const quotaMsgFr = mapErrorToUserMessage(
        new OpenAiFatalRequestError('insufficient_quota: exceeded your current quota', 429),
        'fr'
      );
      expect(quotaMsgFr.toLowerCase()).toContain('crédit atteinte');
      expect(isFatalAuthErrorMessage(new Error(quotaMsgFr))).toBe(true);

      const quotaMsgEn = mapErrorToUserMessage(
        new OpenAiFatalRequestError('insufficient_quota: exceeded your current quota', 429),
        'en'
      );
      expect(quotaMsgEn.toLowerCase()).toContain('credit limit');
      expect(isFatalAuthErrorMessage(new Error(quotaMsgEn))).toBe(true);

      expect(isFatalAuthErrorMessage(new OpenAiFatalRequestError('quota', 429))).toBe(true);
      expect(isFatalAuthErrorMessage(new OpenAiAuthError('invalid'))).toBe(true);
    });

    it('runAgentScreeningDeep stoppe dès la 1re vague sur 429 insufficient_quota', async () => {
      const fetchMock = vi.fn(async () => {
        return new Response(
          JSON.stringify({
            error: {
              code: 'insufficient_quota',
              message: 'You exceeded your current quota, please check your plan and billing details.'
            }
          }),
          { status: 429, headers: { 'Content-Type': 'application/json' } }
        );
      });
      vi.stubGlobal('fetch', fetchMock);

      const articles = Array.from({ length: 45 }, (_, i) => makeArticle(i + 1));
      await expect(
        runAgentScreeningDeep(
          articles,
          { p: 'Heart failure', i: 'Drug A', c: 'Placebo', o: 'Mortality' },
          undefined,
          undefined,
          undefined,
          undefined,
          { approach: 'pico' }
        )
      ).rejects.toThrow(/crédit atteinte|credit limit|quota/i);

      // Seul le 1er lot (warm-up) a été tenté ; les lots suivants n'ont PAS été appelés
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('runRoB2BatchEvaluationIsolated stoppe dès le 1er lot sur 429 insufficient_quota et sur 401 session_invalid', async () => {
      const articles = Array.from({ length: 45 }, (_, i) => makeArticle(i + 1, { status: 'included' }));

      const quotaFetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: { code: 'insufficient_quota', message: 'You exceeded your current quota.' }
          }),
          { status: 429, headers: { 'Content-Type': 'application/json' } }
        )
      );
      vi.stubGlobal('fetch', quotaFetch);
      await expect(
        runRoB2BatchEvaluationIsolated(articles, { batchSize: 20, concurrency: 2 })
      ).rejects.toThrow(/crédit atteinte|credit limit|quota/i);
      expect(quotaFetch).toHaveBeenCalledTimes(1);

      const sessionFetch = vi.fn(async () =>
        new Response(JSON.stringify({ error: 'session_invalid' }), {
          status: 401,
          headers: {
            'Content-Type': 'application/json',
            [AUTH_ERROR_HEADER]: 'session_invalid'
          }
        })
      );
      vi.stubGlobal('fetch', sessionFetch);
      await expect(
        runRoB2BatchEvaluationIsolated(articles, { batchSize: 20, concurrency: 2 })
      ).rejects.toThrow(/session expir|unauthorized/i);
      expect(sessionFetch).toHaveBeenCalledTimes(1);
    });

    it('runFullTextPdfAnalysisBatch stoppe dès la 1re étude sur 429 insufficient_quota sans incrémenter completedCount', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: { code: 'insufficient_quota', message: 'You exceeded your current quota.' }
          }),
          { status: 429, headers: { 'Content-Type': 'application/json' } }
        )
      );
      vi.stubGlobal('fetch', fetchMock);

      const items = [1, 2, 3].map((i) => ({
        article: makeArticle(i, { status: 'included' }),
        preparedPdfText: '[Page 1]\nRandomized controlled trial full text content for testing.',
        pdfMeta: makePdfMeta(`sha-${i}`)
      }));

      const res = await runFullTextPdfAnalysisBatch(items, { concurrency: 2 });
      expect(res.fatalError).toBeTruthy();
      expect(res.completedCount).toBe(0);
      // 1re étude = 2 appels parallèles (rob_fulltext + extract_study_data) ; études 2 & 3 jamais appelées
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('fetchAndExtractPmcXml retourne fatal_auth sur 401 session_invalid et missing_key sur 422', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(JSON.stringify({ error: 'session_invalid' }), {
            status: 401,
            headers: {
              'Content-Type': 'application/json',
              [AUTH_ERROR_HEADER]: 'session_invalid'
            }
          })
        )
      );
      const authRes = await fetchAndExtractPmcXml('PMC1234567');
      expect(authRes.status).toBe('fatal_auth');

      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(JSON.stringify({ error: 'ncbi_key_not_configured' }), {
            status: 422,
            headers: { 'Content-Type': 'application/json' }
          })
        )
      );
      const keyRes = await fetchAndExtractPmcXml('PMC1234567');
      expect(keyRes.status).toBe('missing_key');
    });
  });

  describe('2. Non-empoisonnement sur échec partiel PDF & plafond bissection RoB', () => {
    it('échec partiel RoB (500) + Matrice OK sur RCT sans RoB préalable ne crée pas overall: "na"', async () => {
      const matrixPayload = {
        sampleSize: '400',
        populationSetting: 'Adults with HF',
        interventionRegimen: 'Drug A 10mg',
        comparatorRegimen: 'Placebo',
        followUpDuration: '12 months',
        primaryOutcomeResult: 'HR 0.72',
        keyAdverseEvents: 'None',
        fundingAndCoi: 'Academic',
        pages: {}
      };
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { role?: string };
        if (body.role === 'rob_fulltext') {
          return new Response('Internal Error', { status: 500 });
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify(matrixPayload) } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });
      vi.stubGlobal('fetch', fetchMock);

      const art = makeArticle(99, { status: 'included' });
      const res = await runFullTextPdfAnalysisBatch(
        [
          {
            article: art,
            preparedPdfText: '[Page 1]\nRandomized controlled trial full text content.',
            pdfMeta: makePdfMeta('sha-partial-99')
          }
        ],
        { concurrency: 1 }
      );

      expect(res.failedRobCount).toBe(1);
      expect(res.failedMatrixCount).toBe(0);
      expect(res.evaluations.has(art.id)).toBe(false);
      expect(res.outcomes[0]?.evaluation).toBeUndefined();
      expect(res.outcomes[0]?.extractedData?.sampleSize).toBe('400');
      expect(res.outcomes[0]?.robError).toBeTruthy();
    });

    it('runRoB2BatchEvaluationIsolated borne la bissection JSON invalide à profondeur 1 (3 appels pour 8 études)', async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'not valid json {{{' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      vi.stubGlobal('fetch', fetchMock);

      const articles = Array.from({ length: 8 }, (_, i) => makeArticle(i + 1, { status: 'included' }));
      const outcome = await runRoB2BatchEvaluationIsolated(articles, {
        batchSize: 20,
        concurrency: 1
      });

      // 8 -> (4, 4) ; plus aucune bissection supplémentaire en (2, 2)
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(outcome.failedBatches).toBe(2);
    });
  });

  describe('3. Intégrité scientifique : compteurs RoB et clés DOI sensibles au round-trip JSON', () => {
    it('computeReviewSummary exclut les études excluded/pending de robAssessedCount', () => {
      const includedArt = makeArticle(1, { status: 'included' });
      const excludedArt = makeArticle(2, { status: 'excluded' });
      const pendingArt = makeArticle(3, { status: 'pending' });
      const robMap = {
        [includedArt.id]: {
          recordId: includedArt.id,
          pmid: includedArt.pmid,
          d1: 'low' as const,
          d2: 'low' as const,
          d3: 'low' as const,
          d4: 'low' as const,
          d5: 'low' as const,
          overall: 'low' as const
        },
        [excludedArt.id]: {
          recordId: excludedArt.id,
          pmid: excludedArt.pmid,
          d1: 'high' as const,
          d2: 'high' as const,
          d3: 'high' as const,
          d4: 'high' as const,
          d5: 'high' as const,
          overall: 'high' as const
        },
        [pendingArt.id]: {
          recordId: pendingArt.id,
          pmid: pendingArt.pmid,
          d1: 'moderate' as const,
          d2: 'moderate' as const,
          d3: 'moderate' as const,
          d4: 'moderate' as const,
          d5: 'moderate' as const,
          overall: 'moderate' as const
        }
      };

      const summary = computeReviewSummary(null, [includedArt, excludedArt, pendingArt], robMap);
      expect(summary.includedCount).toBe(1);
      expect(summary.robAssessedCount).toBe(1);

      const summaryAllExcluded = computeReviewSummary(
        null,
        [{ ...includedArt, status: 'excluded' }, excludedArt],
        robMap
      );
      expect(summaryAllExcluded.includedCount).toBe(0);
      expect(summaryAllExcluded.robAssessedCount).toBe(0);
    });

    it('préserve doi:10.1002/secretion.123 dans robEvaluations au round-trip JSON tout en strippant un apiKey interne', () => {
      const doiKey = 'doi:10.1002/secretion.123';
      const doiArt: CanonicalStudyRecord = {
        ...makeArticle(500, { status: 'included' }),
        id: doiKey,
        pmid: '',
        doi: '10.1002/secretion.123',
        identifiers: { doi: '10.1002/secretion.123' },
        sources: ['embase']
      };
      const snapshot: SavedReviewSnapshot = {
        schemaVersion: 2,
        id: 'rev-doi-secret',
        title: 'Test DOI secretion',
        createdAt: 1700000000000,
        updatedAt: 1700000001000,
        wizardStep: 4,
        summary: {
          pubmedHits: 1,
          loadedArticlesCount: 1,
          screenedCount: 1,
          includedCount: 1,
          robAssessedCount: 1
        },
        picoInputs: { p: 'P', i: 'I', c: '', o: 'O', not: '' },
        searchSettings: { strategy: 'balanced' },
        resultData: null,
        refinementCount: 0,
        screenedArticles: [doiArt],
        robEvaluations: {
          [doiKey]: {
            recordId: doiKey,
            pmid: '',
            d1: 'low',
            d2: 'low',
            d3: 'low',
            d4: 'low',
            d5: 'low',
            overall: 'low',
            justification: 'Validé sur texte intégral',
            ...({ apiKey: 'sk-should-be-stripped' } as Record<string, unknown>)
          }
        }
      };

      const serialized = serializeReviewToJson(snapshot);
      expect(serialized).toContain(doiKey);
      expect(serialized).not.toContain('sk-should-be-stripped');

      const parsed = parseAndValidateReviewJson(serialized);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.snapshot.robEvaluations[doiKey]).toBeDefined();
        expect(parsed.snapshot.robEvaluations[doiKey].overall).toBe('low');
        expect(parsed.snapshot.summary.robAssessedCount).toBe(1);
        expect(JSON.stringify(parsed.snapshot)).not.toContain('sk-should-be-stripped');
      }
    });
  });
});
