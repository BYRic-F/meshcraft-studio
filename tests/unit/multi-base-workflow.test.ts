import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { parseRisContent } from '../../src/services/risParserService';
import {
  deduplicateAndMergeCorpus,
  mergeImportBatchIdempotent
} from '../../src/services/deduplicationService';
import {
  CanonicalStudyRecord,
  SourceImportBatch,
  computeContentFingerprint,
  formatPrimaryIdentifierLabel,
  getArticleKey,
  isTrialRegistryOrProtocolRecord
} from '../../src/services/studyRecordTypes';
import {
  computeScreeningMetrics,
  normalizePubMedToCanonical,
  runAgentScreeningDeep
} from '../../src/services/agentScreener';
import {
  aiEvaluateBatchRoB2,
  clearAiScreeningCache,
  inferStudyDesignFromText,
  saveAiConfig,
  selectUnassessedRobBatch
} from '../../src/services/localAiService';
import {
  applyRayyanDecisions,
  buildReadingMatrixRows,
  exportReadingMatrixMarkdown,
  exportToRayyanCsv,
  exportToRayyanRis,
  parseRayyanImport
} from '../../src/services/rayyanAndMatrixService';
import {
  generatePrismaReportText,
  generatePrismaSummaryData,
  reconcileExclusionBreakdown
} from '../../src/services/prismaReport';

const FIXTURES_DIR = path.join(process.cwd(), 'tests', 'fixtures', 'ris');

function readFixture(fileName: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, fileName), 'utf8');
}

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

describe('Workflow multi-bases Lot 2 (hors-ligne : LLM index de lot, RoB N/A registres, idempotence, Rayyan, PRISMA)', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    clearAiScreeningCache();
    saveAiConfig({
      provider: 'openai',
      apiKey: 'sk-test-lot2'
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearAiScreeningCache();
  });

  it('Screening IA par index court de lot ("1".."N") sans casse sur IDs opaques (doi:/embase:/fp:/trial_registry)', async () => {
    const reviews = parseRisContent(readFixture('citation-export.ris'), {
      fileName: 'citation-export.ris'
    });
    const central = parseRisContent(readFixture('citation-export (1).ris'), {
      fileName: 'citation-export (1).ris'
    });

    const cd4057 = reviews.records[0]; // id = doi:10.1002/14651858.cd004057.pub3 (sans PMID)
    const cnRegistry = central.records.find((r) => r.recordKind === 'trial_registry')!; // CN-02583478
    const fpRecord: CanonicalStudyRecord = {
      id: 'fp:abc12345def67890',
      pmid: '',
      identifiers: {},
      sources: ['other_ris'],
      recordKind: 'article',
      title: 'Patient education trial without DOI or PMID',
      authors: 'Durand P',
      source: 'Clin Rehabil',
      pubDate: '2025',
      abstract: 'Randomized trial evaluating therapeutic patient education in chronic low back pain.',
      meshHeadings: [],
      publicationTypes: ['Journal Article'],
      url: '',
      status: 'pending'
    };
    const pubmedRecord = normalizePubMedToCanonical({
      pmid: '29773696',
      title: 'Electroacupuncture in chronic back pain',
      authors: 'Heo I',
      source: 'BMJ Open',
      pubDate: '2018',
      abstract: 'Pilot randomized controlled trial on non-acute low back pain.'
    });

    const corpus = [cd4057, cnRegistry, fpRecord, pubmedRecord];
    let capturedPrompt = '';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        capturedPrompt = body.messages?.map((m) => m.content || '').join('\n') || '';
        // Le LLM ne reçoit que les 3 notices non pré-filtrées (cnRegistry est court-circuité en amont)
        // et renvoie uniquement les index courts "1".."3" dans "pmid"
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify([
                    {
                      pmid: '1',
                      status: 'included',
                      evidenceSnippet: 'Revue Cochrane pertinente sur l’éducation thérapeutique.'
                    },
                    {
                      pmid: '2',
                      status: 'maybe',
                      evidenceSnippet: 'Résultats partiels à vérifier sur texte intégral.'
                    },
                    {
                      pmid: '3',
                      status: 'included',
                      evidenceSnippet: 'Essai contrôlé randomisé éligible.'
                    }
                  ])
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    const report = await runAgentScreeningDeep(
      corpus,
      {
        p: 'Adultes avec lombalgie chronique',
        i: 'Éducation thérapeutique',
        c: '',
        o: 'Douleur et qualité de vie'
      },
      undefined,
      undefined,
      undefined,
      undefined,
      { activeFilters: ['systematic'] }
    );

    expect(capturedPrompt).toContain('"idLot":"1"');
    expect(capturedPrompt).toContain('"idLot":"3"');
    expect(capturedPrompt).not.toContain('"idLot":"4"');
    expect(report.totalScreened).toBe(4);
    expect(report.totalIncluded).toBe(2);
    expect(report.totalExcluded).toBe(0);
    expect(report.totalMaybe).toBe(2);

    expect(report.screenedArticles[0].id).toBe(cd4057.id);
    expect(report.screenedArticles[0].status).toBe('included');
    expect(report.screenedArticles[1].id).toBe(cnRegistry.id);
    expect(report.screenedArticles[1].status).toBe('maybe');
    expect(report.screenedArticles[1].evaluatedBy).toBe('local_guardrail');
    expect(report.screenedArticles[2].id).toBe('fp:abc12345def67890');
    expect(report.screenedArticles[2].status).toBe('maybe');
    expect(report.screenedArticles[3].id).toBe('pmid:29773696');
    expect(report.screenedArticles[3].status).toBe('included');
  });

  it('RoB 2 : exclut automatiquement les trial_registry et revues systématiques (N/A) et évalue les IDs opaques via index court "1".."N"', async () => {
    const reviews = parseRisContent(readFixture('citation-export.ris'), {
      fileName: 'citation-export.ris'
    });
    const central = parseRisContent(readFixture('citation-export (1).ris'), {
      fileName: 'citation-export (1).ris'
    });
    const embase = parseRisContent(readFixture('records.ris'), {
      fileName: 'records.ris'
    });

    // CN-01874495 est un Trial registry record dont le titre contient "Randomized Controlled Clinical Trial"
    const registryWithRctTitle = central.records.find(
      (r) => r.identifiers.cochraneId === 'CN-01874495'
    )!;
    const cochraneReview = reviews.records[0]; // revue systématique Cochrane -> hors grille RoB 2 (AMSTAR 2, N/A)
    const embaseStudy = embase.records[0];     // id = pmid:42966026
    const opaqueDoiRct = {
      ...embaseStudy,
      id: 'doi:10.1056/nejmoa2026001',
      pmid: '',
      title: 'Randomized double-blind trial of drug A versus placebo in elderly patients',
      abstract: 'In this randomized controlled trial, 450 patients were randomly allocated to drug A or placebo.',
      publicationTypes: ['Randomized Controlled Trial'],
      identifiers: { doi: '10.1056/nejmoa2026001' }
    };

    const scoped = [
      { ...registryWithRctTitle, status: 'included' as const },
      { ...cochraneReview, status: 'included' as const },
      { ...opaqueDoiRct, status: 'included' as const },
      { ...embaseStudy, status: 'included' as const }
    ];

    const eligibleForRob = selectUnassessedRobBatch(scoped, {});
    expect(eligibleForRob).toHaveLength(2);
    expect(eligibleForRob.some((a) => a.id === registryWithRctTitle.id)).toBe(false);
    expect(eligibleForRob.some((a) => a.id === cochraneReview.id)).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify([
                    {
                      pmid: '1',
                      studyDesign: 'rct',
                      d1: 'low',
                      d2: 'low',
                      d3: 'moderate',
                      d4: 'low',
                      d5: 'low',
                      justification: 'Essai contrôlé randomisé en double aveugle bien décrit.'
                    },
                    {
                      pmid: '2',
                      studyDesign: 'observational',
                      d1: 'moderate',
                      d2: 'moderate',
                      d3: 'low',
                      d4: 'low',
                      d5: 'moderate',
                      justification: 'Cohorte observationnelle prospective bien décrite.'
                    }
                  ])
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    const robMap = await aiEvaluateBatchRoB2(eligibleForRob);
    expect(robMap.size).toBe(2);
    expect(robMap.get(opaqueDoiRct.id)?.overall).toBe('moderate');
    expect(robMap.get(opaqueDoiRct.id)?.recordId).toBe(opaqueDoiRct.id);
    expect(robMap.get(embaseStudy.id)?.studyDesign).toBe('observational');

    // Vérifie la matrice de lecture : trial_registry et revue systématique (AMSTAR 2) apparaissent en N/A
    const robRecord: Record<string, (typeof robMap extends Map<string, infer V> ? V : never)> = {};
    for (const [k, v] of robMap.entries()) {
      robRecord[k] = v;
    }
    const matrix = buildReadingMatrixRows(scoped, robRecord);
    expect(matrix).toHaveLength(4);
    expect(matrix[0].riskOfBiasOverall).toBe('na');
    expect(matrix[0].identifierLabel).toBe('CENTRAL: CN-01874495');
    expect(matrix[1].riskOfBiasOverall).toBe('na');
    expect(matrix[1].sourcesLabel).toBe('Cochrane Reviews');
    expect(matrix[2].riskOfBiasOverall).toBe('moderate');
  });

  it('Idempotence & fusion non destructive : réimporter records.ris est idempotent et PubMed fusionne sans écraser les RIS', () => {
    const embaseText = readFixture('records.ris');
    const embaseParsed = parseRisContent(embaseText, { fileName: 'records.ris' });
    const embaseHash = computeContentFingerprint(embaseText);

    const embaseBatch: SourceImportBatch = {
      batchId: `ris:embase:${embaseHash}`,
      source: 'embase',
      fileName: 'records.ris',
      contentHash: embaseHash,
      importedAt: 1000,
      rawRecordCount: embaseParsed.rawRecordCount,
      registryRecordCount: embaseParsed.registryRecordCount
    };

    // 1er import
    const firstBatchMerge = mergeImportBatchIdempotent([], embaseBatch);
    expect(firstBatchMerge.wasDuplicateBatch).toBe(false);
    const afterFirstImport = deduplicateAndMergeCorpus([], embaseParsed.records, firstBatchMerge.batches);
    expect(afterFirstImport.records).toHaveLength(6);

    // 2e import du même fichier
    const secondBatchMerge = mergeImportBatchIdempotent(firstBatchMerge.batches, {
      ...embaseBatch,
      importedAt: 2000
    });
    expect(secondBatchMerge.wasDuplicateBatch).toBe(true);
    expect(secondBatchMerge.batches).toHaveLength(1);

    // Chargement PubMed ultérieur (contenant 1 doublon 42966026 + 1 notice PubMed inédite)
    const pubmedRecords = [
      normalizePubMedToCanonical({
        pmid: '42966026',
        doi: '10.1016/j.physio.2026.102370',
        title: embaseParsed.records[0].title,
        authors: 'Zhu Z',
        source: 'Physiotherapy',
        pubDate: '2026',
        abstract: ''
      }),
      normalizePubMedToCanonical({
        pmid: '99887766',
        title: 'Unique PubMed study on low back pain',
        authors: 'Martin L',
        source: 'Spine',
        pubDate: '2025',
        abstract: 'Randomized study.'
      })
    ];
    const pubmedBatch: SourceImportBatch = {
      batchId: 'pubmed:q1',
      source: 'pubmed',
      importedAt: 3000,
      rawRecordCount: pubmedRecords.length,
      registryRecordCount: 0
    };
    const batchesWithPubmed = mergeImportBatchIdempotent(secondBatchMerge.batches, pubmedBatch).batches;
    const afterPubmed = deduplicateAndMergeCorpus(
      afterFirstImport.records,
      pubmedRecords,
      batchesWithPubmed
    );

    expect(afterPubmed.records).toHaveLength(7); // 6 Embase + 1 PubMed unique
    expect(afterPubmed.stats.rawBySource.pubmed).toBe(2);
    expect(afterPubmed.stats.rawBySource.embase).toBe(6);
    expect(afterPubmed.stats.duplicatesRemoved).toBe(1);
    expect(afterPubmed.stats.uniqueCorpusCount).toBe(7);

    // PRISMA 2020 + texte Méthodes sans "(estimation)"
    const prismaSummary = generatePrismaSummaryData(
      { count: 2 },
      [{ picoType: 'P' }],
      undefined,
      afterPubmed.records,
      afterPubmed.stats
    );
    expect(prismaSummary.identification.embaseEstimatedHits).toBe(6);
    expect(prismaSummary.identification.duplicatesRemoved).toBe(1);

    const reportText = generatePrismaReportText(
      '("Low Back Pain"[Mesh])',
      {
        identifiedTotal: prismaSummary.identification.totalIdentified,
        pubmedCount: prismaSummary.identification.pubmedHits,
        embaseCount: prismaSummary.identification.embaseEstimatedHits,
        duplicatesRemoved: prismaSummary.identification.duplicatesRemoved,
        screened: 0,
        excludedScreening: 0,
        fullTextAssessed: 0,
        excludedFullText: 0,
        includedFinal: 0
      }
    );
    expect(reportText).not.toContain('(estimation)');
    expect(reportText).toContain('Embase (Elsevier) : 6');
  });

  it('Aller-retour Rayyan (.ris et .csv) sur notices multi-bases avec et sans PMID', () => {
    const reviews = parseRisContent(readFixture('citation-export.ris'), {
      fileName: 'citation-export.ris'
    });
    const embase = parseRisContent(readFixture('records.ris'), {
      fileName: 'records.ris'
    });

    const cochraneNoPmid = reviews.records[0]; // doi:10.1002/14651858.cd004057.pub3, pmid=''
    const embaseWithPmid = embase.records[0];  // pmid:42966026
    const cohort = [cochraneNoPmid, embaseWithPmid];

    const exportedRis = exportToRayyanRis(cohort, false);
    const exportedCsv = exportToRayyanCsv(cohort, false);

    // La colonne pmid du CSV reste vide pour Cochrane CD004057 (jamais de faux PMID)
    const csvLines = exportedCsv.split('\r\n');
    expect(csvLines[1]).toContain(`"${getArticleKey(cochraneNoPmid)}"`);
    expect(csvLines[1]).toContain(',"",');

    // Simule des décisions Rayyan ajoutées dans N1 (RIS) et dans la colonne notes (CSV)
    const rayyanRisWithVotes = exportedRis
      .replace(
        'ID  - doi:10.1002/14651858.cd004057.pub3\r\n',
        'ID  - doi:10.1002/14651858.cd004057.pub3\r\nN1  - RAYYAN-INCLUSION: {"A"=>"Included", "B"=>"Included"}\r\n'
      )
      .replace(
        'ID  - pmid:42966026\r\n',
        'ID  - pmid:42966026\r\nN1  - RAYYAN-INCLUSION: {"A"=>"Excluded", "B"=>"Excluded"} | RAYYAN-EXCLUSION-REASONS: Wrong intervention\r\n'
      );

    const parsedRisDecisions = parseRayyanImport(rayyanRisWithVotes);
    const appliedFromRis = applyRayyanDecisions(cohort, parsedRisDecisions);
    expect(appliedFromRis[0].status).toBe('included');
    expect(appliedFromRis[0].evaluatedBy).toBe('rayyan');
    expect(appliedFromRis[1].status).toBe('excluded');
    expect(appliedFromRis[1].exclusionReason).toBe('Intervention / Exposition non conforme');

    // Vérifie aussi le réimport CSV Rayyan sur une notice sans PMID
    const rayyanCsvWithVotes = [
      csvLines[0],
      csvLines[1].replace(/""$/, '"RAYYAN-INCLUSION: {""A""=>""Included""}"'),
      csvLines[2].replace(/""$/, '"RAYYAN-INCLUSION: {""A""=>""Maybe""}"')
    ].join('\r\n');

    const parsedCsvDecisions = parseRayyanImport(rayyanCsvWithVotes);
    const appliedFromCsv = applyRayyanDecisions(cohort, parsedCsvDecisions);
    expect(appliedFromCsv[0].status).toBe('included');
    expect(appliedFromCsv[1].status).toBe('maybe');
  });

  it('prismaReport en mode aperçu partiel : arithmétique locale explicite, en attente, accords et indentation B.2', () => {
    const partialStats = {
      rawBySource: {
        pubmed: 1000,
        embase: 6,
        cochrane_reviews: 3,
        cochrane_central: 10,
        other_ris: 0
      },
      totalIdentifiedRaw: 1019,
      totalIdentifiedDatabases: 1017,
      totalIdentifiedRegisters: 2,
      duplicatesRemoved: 1,
      uniqueCorpusCount: 1018
    };

    const screenedSample = [
      normalizePubMedToCanonical({
        pmid: '100',
        title: 'Included study',
        authors: 'A',
        source: 'BMJ',
        pubDate: '2025',
        abstract: 'Abstract 1'
      }),
      normalizePubMedToCanonical({
        pmid: '101',
        title: 'Pending study',
        authors: 'B',
        source: 'BMJ',
        pubDate: '2025',
        abstract: 'Abstract 2'
      })
    ];
    screenedSample[0].status = 'included';

    const summary = generatePrismaSummaryData(
      { count: 5596 },
      [{ picoType: 'P' }],
      undefined,
      screenedSample,
      partialStats
    );

    expect(summary.identification.pubmedHits).toBe(5596);
    expect(summary.identification.pubmedLoadedCount).toBe(1000);
    expect(summary.identification.pubmedUnloadedCount).toBe(4596);
    expect(summary.identification.loadedRawTotal).toBe(1019);
    expect(summary.identification.totalIdentified).toBe(5615);
    expect(summary.identification.uniqueRecordsAfterDedup).toBe(1018);
    expect(summary.screening.recordsPending).toBe(1);

    const partialReport = generatePrismaReportText(
      '("Low Back Pain"[Mesh])',
      {
        identifiedTotal: 5615,
        pubmedCount: 5596,
        pubmedLoadedCount: 1000,
        embaseCount: 6,
        cochraneReviewsCount: 3,
        cochraneCentralCount: 10,
        registersCount: 2,
        duplicatesRemoved: 1,
        screened: 52,
        pendingScreening: 966,
        excludedScreening: 30,
        fullTextAssessed: 22,
        pendingFullText: 10,
        excludedFullText: 0,
        includedFinal: 12
      },
      {
        pico: {
          p: 'Adultes avec lombalgie chronique',
          i: 'Éducation thérapeutique',
          c: '',
          o: 'Douleur',
          not: 'Études pédiatriques'
        }
      }
    );

    const normalized = partialReport.replace(/[\u00a0\u202f]/g, ' ');
    expect(normalized).toContain('1 000 chargées en aperçu ; 4 596 non chargées');
    expect(normalized).toContain('1 019 chargées sur 5 615 identifiées');
    expect(normalized).toContain('1 018 uniques');
    expect(normalized).toContain('1 doublon éliminé sur le corpus chargé');
    expect(normalized).toContain('52 références examinées (966 en attente)');
    expect(normalized).toContain('3. Références examinées sur titre/résumé : 52 (966 en attente)');

    // Vérification de l'alignement strict des puces de la section B.2 Critères d'exclusion
    const exclusionSectionMatch = normalized.match(
      /2\. Critères d'exclusion :\n([\s\S]*?)\n\n\nC\. STRATÉGIE/
    );
    expect(exclusionSectionMatch).not.toBeNull();
    const exclusionLines = (exclusionSectionMatch?.[1] ?? '').split('\n');
    expect(exclusionLines).toHaveLength(3);
    for (const line of exclusionLines) {
      expect(line.startsWith('   - ')).toBe(true);
    }

    // Accord pluriel pour >= 2 doublons
    const pluralReport = generatePrismaReportText('("Low Back Pain"[Mesh])', {
      identifiedTotal: 5615,
      pubmedCount: 5596,
      pubmedLoadedCount: 1000,
      embaseCount: 6,
      cochraneReviewsCount: 3,
      cochraneCentralCount: 10,
      duplicatesRemoved: 2,
      screened: 52,
      excludedScreening: 30,
      fullTextAssessed: 22,
      excludedFullText: 0,
      includedFinal: 12
    });
    expect(pluralReport).toContain('2 doublons éliminés sur le corpus chargé');

    // Mode standard (tout PubMed chargé) : aucune mention d'aperçu partiel
    const fullReport = generatePrismaReportText('("Low Back Pain"[Mesh])', {
      identifiedTotal: 219,
      pubmedCount: 200,
      pubmedLoadedCount: 200,
      embaseCount: 6,
      cochraneReviewsCount: 3,
      cochraneCentralCount: 10,
      duplicatesRemoved: 1,
      screened: 218,
      pendingScreening: 0,
      excludedScreening: 180,
      fullTextAssessed: 38,
      excludedFullText: 0,
      includedFinal: 20
    });
    expect(fullReport).not.toContain('chargées en aperçu');
    expect(fullReport).not.toContain('non chargées');
    expect(fullReport).not.toContain('en attente)');
    expect(fullReport).toContain('1 doublon éliminé');
    expect(fullReport).not.toContain('1 doublons');
  });

  it('Rapport PRISMA : garantit que la somme des motifs d\'exclusion égale toujours le total des exclus (motifs vides/absents, >5 motifs, FR/EN et texte intégral)', () => {
    const sumReasonCounts = (block: string): number =>
      Array.from(block.matchAll(/\(n = (\d+)\)/g)).reduce(
        (acc, match) => acc + Number.parseInt(match[1], 10),
        0
      );

    // 1. computeScreeningMetrics avec motifs undefined, vides et espaces -> FR & EN
    const excludedCorpus: CanonicalStudyRecord[] = [
      { ...normalizePubMedToCanonical({ pmid: '50000001', title: 'S1', authors: 'A', source: 'J', pubdate: '2025', abstract: 'Abs' }), status: 'excluded', exclusionReason: 'Population hors périmètre' },
      { ...normalizePubMedToCanonical({ pmid: '50000002', title: 'S2', authors: 'B', source: 'J', pubdate: '2025', abstract: 'Abs' }), status: 'excluded', exclusionReason: '' },
      { ...normalizePubMedToCanonical({ pmid: '50000003', title: 'S3', authors: 'C', source: 'J', pubdate: '2025', abstract: 'Abs' }), status: 'excluded', exclusionReason: '   ' },
      { ...normalizePubMedToCanonical({ pmid: '50000004', title: 'S4', authors: 'D', source: 'J', pubdate: '2025', abstract: 'Abs' }), status: 'excluded' }
    ];

    const metricsFr = computeScreeningMetrics(excludedCorpus, 'fr');
    expect(metricsFr.totalExcluded).toBe(4);
    expect(metricsFr.exclusionBreakdown.map(b => [b.reason, b.count])).toEqual([
      ['Population hors périmètre', 1],
      ['Motif non précisé', 3]
    ]);

    const metricsEn = computeScreeningMetrics(excludedCorpus, 'en');
    expect(metricsEn.exclusionBreakdown.map(b => [b.reason, b.count])).toEqual([
      ['Population hors périmètre', 1],
      ['Reason not specified', 3]
    ]);

    // 2. Rapport complet : 83 exclus, 6 motifs nommés (79) + 1 motif vide (1) + 3 absents = 83
    //    et 7 exclus sur texte intégral (4 nommés + 1 vide + 2 absents = 7)
    const reportFr = generatePrismaReportText(
      '("Parkinson Disease"[Mesh])',
      {
        identifiedTotal: 120,
        pubmedCount: 120,
        embaseCount: 0,
        duplicatesRemoved: 0,
        screened: 120,
        excludedScreening: 83,
        fullTextAssessed: 37,
        pendingFullText: 10,
        excludedFullText: 7,
        includedFinal: 20,
        exclusionBreakdown: [
          { reason: 'Population hors périmètre', count: 35 },
          { reason: 'Intervention / exposition hors périmètre', count: 20 },
          { reason: 'Critère de jugement hors périmètre', count: 10 },
          { reason: 'Type d\'étude non éligible', count: 8 },
          { reason: 'Modèle préclinique / animal', count: 4 },
          { reason: 'Résumé de congrès sans texte intégral', count: 2 },
          { reason: '   ', count: 1 }
        ],
        fullTextExclusionBreakdown: [
          { reason: 'Protocole sans résultats exploitables', count: 4 },
          { reason: '', count: 1 }
        ]
      },
      { locale: 'fr' }
    );

    // Vérification FLUX DE SÉLECTION DÉTAILLÉ (titre/résumé)
    const flowScreeningMatch = reportFr.match(
      /4\. Références exclues sur titre\/résumé : 83\n([\s\S]*?)\n5\. Textes intégraux/
    );
    expect(flowScreeningMatch).not.toBeNull();
    expect(flowScreeningMatch?.[1]).toContain('Résumé de congrès sans texte intégral (n = 2)');
    expect(flowScreeningMatch?.[1]).toContain('Motif non précisé (n = 4)');
    expect(sumReasonCounts(flowScreeningMatch?.[1] ?? '')).toBe(83);

    // Vérification Section D (titre/résumé)
    const sectionDScreeningMatch = reportFr.match(
      /Motifs d'exclusion \(Titre\/Résumé\) :\n([\s\S]*?)\n4\. Éligibilité sur texte intégral/
    );
    expect(sectionDScreeningMatch).not.toBeNull();
    expect(sectionDScreeningMatch?.[1]).toContain('Motif non précisé (n = 4)');
    expect(sumReasonCounts(sectionDScreeningMatch?.[1] ?? '')).toBe(83);

    // Vérification FLUX DE SÉLECTION DÉTAILLÉ + Section D (texte intégral)
    const flowFullTextMatch = reportFr.match(
      /6\. Textes intégraux exclus : 7\n([\s\S]*?)\n7\. Articles inclus/
    );
    expect(flowFullTextMatch).not.toBeNull();
    expect(flowFullTextMatch?.[1]).toContain('Protocole sans résultats exploitables (n = 4)');
    expect(flowFullTextMatch?.[1]).toContain('Motif non précisé (n = 3)');
    expect(sumReasonCounts(flowFullTextMatch?.[1] ?? '')).toBe(7);

    const sectionDFullTextMatch = reportFr.match(
      /Motifs d'exclusion \(Texte intégral\) :\n([\s\S]*?)\n5\. Inclusion finale/
    );
    expect(sectionDFullTextMatch).not.toBeNull();
    expect(sectionDFullTextMatch?.[1]).toContain('Motif non précisé (n = 3)');
    expect(sumReasonCounts(sectionDFullTextMatch?.[1] ?? '')).toBe(7);

    // 3. Locale EN : bucket "Reason not specified" + réconciliation exacte
    const reconciledEn = reconcileExclusionBreakdown(
      [
        { reason: 'Wrong population', count: 80 },
        { reason: undefined, count: 1 }
      ],
      83,
      'en'
    );
    expect(reconciledEn).toEqual([
      { reason: 'Wrong population', count: 80 },
      { reason: 'Reason not specified', count: 3 }
    ]);
    expect(reconciledEn.reduce((acc, item) => acc + item.count, 0)).toBe(83);
  });

  it('Matrice de synthèse : formate strictement PMID, vrais DOI, NCT (majuscules) et URLs génériques sans faux préfixe DOI', () => {
    expect(formatPrimaryIdentifierLabel({ pmid: '40123456' })).toBe('PMID: 40123456');
    expect(formatPrimaryIdentifierLabel({ identifiers: { doi: '10.1001/jama.2025.1234' } })).toBe(
      'DOI: 10.1001/jama.2025.1234'
    );
    expect(
      formatPrimaryIdentifierLabel({ identifiers: { doi: 'https://doi.org/10.1056/NEJMoa2022190' } })
    ).toBe('DOI: 10.1056/NEJMoa2022190');
    expect(
      formatPrimaryIdentifierLabel({ doi: 'doi.org/10.1016/j.lancet.2024.01.001' })
    ).toBe('DOI: 10.1016/j.lancet.2024.01.001');
    expect(
      formatPrimaryIdentifierLabel({
        identifiers: { doi: 'https://clinicaltrials.gov/study/nct06972056' }
      })
    ).toBe('NCT: NCT06972056');
    expect(
      formatPrimaryIdentifierLabel({ identifiers: { registryIds: ['nct01234567'] } })
    ).toBe('NCT: NCT01234567');
    expect(
      formatPrimaryIdentifierLabel({
        identifiers: { doi: 'https://trialsearch.who.int/Trial2.aspx?TrialID=ISRCTN12345678' }
      })
    ).toBe('URL: https://trialsearch.who.int/Trial2.aspx?TrialID=ISRCTN12345678');
    expect(
      formatPrimaryIdentifierLabel({ url: 'http://example.org/study/42', id: 'fp:abcdef0123456789' })
    ).toBe('URL: http://example.org/study/42');

    // Vérification bout-en-bout dans buildReadingMatrixRows et exportReadingMatrixMarkdown
    const matrixArticles: CanonicalStudyRecord[] = [
      {
        id: 'pmid:40123456',
        pmid: '40123456',
        identifiers: { pmid: '40123456' },
        sources: ['pubmed'],
        recordKind: 'article',
        title: 'Randomized trial of intervention A',
        authors: 'Dupont J',
        source: 'Lancet',
        pubDate: '2025',
        abstract: 'Objective: evaluate efficacy.',
        meshHeadings: [],
        url: 'https://pubmed.ncbi.nlm.nih.gov/40123456/',
        status: 'included'
      },
      {
        id: 'doi:10.1001/jama.2025.1234',
        pmid: '',
        doi: '10.1001/jama.2025.1234',
        identifiers: { doi: '10.1001/jama.2025.1234' },
        sources: ['embase'],
        recordKind: 'article',
        title: 'Cohort study with DOI',
        authors: 'Martin P',
        source: 'JAMA',
        pubDate: '2025',
        abstract: 'Prospective cohort.',
        meshHeadings: [],
        url: 'https://doi.org/10.1001/jama.2025.1234',
        status: 'included'
      },
      {
        id: 'doi:https://clinicaltrials.gov/study/nct06972056',
        pmid: '',
        doi: 'https://clinicaltrials.gov/study/nct06972056',
        identifiers: { doi: 'https://clinicaltrials.gov/study/nct06972056' },
        sources: ['other_ris'],
        recordKind: 'trial_registry',
        title: 'ClinicalTrials registry entry',
        authors: '',
        source: 'ClinicalTrials.gov',
        pubDate: '2025',
        abstract: 'Recruiting trial.',
        meshHeadings: [],
        url: 'https://clinicaltrials.gov/study/nct06972056',
        status: 'included'
      },
      {
        id: 'doi:https://example.org/reports/trial-99',
        pmid: '',
        doi: 'https://example.org/reports/trial-99',
        identifiers: { doi: 'https://example.org/reports/trial-99' },
        sources: ['other_ris'],
        recordKind: 'article',
        title: 'Grey literature report with generic URL',
        authors: 'Bernard L',
        source: 'WHO',
        pubDate: '2025',
        abstract: 'Summary report.',
        meshHeadings: [],
        url: 'https://example.org/reports/trial-99',
        status: 'included'
      }
    ];

    const rows = buildReadingMatrixRows(matrixArticles);
    expect(rows.map(r => r.identifierLabel)).toEqual([
      'PMID: 40123456',
      'DOI: 10.1001/jama.2025.1234',
      'NCT: NCT06972056',
      'URL: https://example.org/reports/trial-99'
    ]);

    const markdown = exportReadingMatrixMarkdown(rows);
    expect(markdown).toContain('| PMID: 40123456 |');
    expect(markdown).toContain('| DOI: 10.1001/jama.2025.1234 |');
    expect(markdown).toContain('| NCT: NCT06972056 |');
    expect(markdown).toContain('| URL: https://example.org/reports/trial-99 |');
    expect(markdown).not.toContain('DOI: https://clinicaltrials.gov/');
    expect(markdown).not.toContain('DOI: https://example.org/');
  });

  it('Lot A · classe les registres NCT en trial_registry (Hors grille N/A, exclus de RoB 2) sans faux positif sur un ECR publié citant un NCT', () => {
    // 1. Fiche ClinicalTrials.gov importée d'Embase sans M3 = Trial Registry Record, avec "randomized double-blind" dans le texte
    const embaseNctRecord: CanonicalStudyRecord = {
      id: 'registry:NCT06972056',
      pmid: '',
      identifiers: { registryIds: ['NCT06972056'] },
      sources: ['embase'],
      recordKind: 'article', // même si un enregistrement legacy avait recordKind='article'
      title: 'A Randomized Double-Blind Clinical Trial of Drug X in Heart Failure',
      authors: '',
      source: 'ClinicalTrials.gov',
      pubDate: '2025',
      abstract: 'Phase 3 randomized double-blind placebo-controlled clinical trial.',
      meshHeadings: [],
      publicationTypes: ['Journal Article'],
      url: 'https://clinicaltrials.gov/study/nct06972056',
      status: 'included'
    };

    // 2. ECR publié sur PubMed avec PMID + vrai DOI qui cite NCT06972056 dans son résumé
    const publishedRctWithNct: CanonicalStudyRecord = {
      id: 'pmid:40888777',
      pmid: '40888777',
      doi: '10.1056/nejmoa2025123',
      identifiers: {
        pmid: '40888777',
        doi: '10.1056/nejmoa2025123',
        registryIds: ['NCT06972056']
      },
      sources: ['pubmed'],
      recordKind: 'article',
      title: 'Drug X in Patients with Chronic Heart Failure: A Randomized Controlled Trial',
      authors: 'Dupont J, Martin P',
      source: 'N Engl J Med',
      pubDate: '2025',
      abstract: 'In this double-blind randomized controlled trial (ClinicalTrials.gov number, NCT06972056), 1200 patients were assigned...',
      meshHeadings: [],
      publicationTypes: ['Randomized Controlled Trial', 'Journal Article'],
      url: 'https://pubmed.ncbi.nlm.nih.gov/40888777/',
      status: 'included'
    };

    expect(isTrialRegistryOrProtocolRecord(embaseNctRecord)).toBe(true);
    expect(isTrialRegistryOrProtocolRecord(publishedRctWithNct)).toBe(false);

    expect(
      inferStudyDesignFromText(
        embaseNctRecord.title,
        embaseNctRecord.abstract,
        embaseNctRecord.publicationTypes,
        embaseNctRecord.recordKind,
        embaseNctRecord
      )
    ).toBe('trial_registry');
    expect(
      inferStudyDesignFromText(
        publishedRctWithNct.title,
        publishedRctWithNct.abstract,
        publishedRctWithNct.publicationTypes,
        publishedRctWithNct.recordKind,
        publishedRctWithNct
      )
    ).toBe('rct');

    // selectUnassessedRobBatch doit exclure la fiche NCT et ne retenir que l'ECR publié
    const robCandidates = selectUnassessedRobBatch([embaseNctRecord, publishedRctWithNct], {});
    expect(robCandidates).toHaveLength(1);
    expect(robCandidates[0].pmid).toBe('40888777');

    // Même si une ancienne évaluation RoB existait pour la fiche NCT, la matrice force trial_registry + Hors grille (N/A)
    const staleRobEvaluations = {
      [embaseNctRecord.id]: {
        recordId: embaseNctRecord.id,
        pmid: embaseNctRecord.id,
        d1: 'moderate' as const,
        d2: 'moderate' as const,
        d3: 'moderate' as const,
        d4: 'moderate' as const,
        d5: 'moderate' as const,
        overall: 'moderate' as const,
        studyDesign: 'rct' as const,
        justification: 'Ancienne cotation erronée'
      }
    };
    const rows = buildReadingMatrixRows([embaseNctRecord, publishedRctWithNct], staleRobEvaluations);
    expect(rows[0].studyDesign).toBe('trial_registry');
    expect(rows[0].studyDesignLabel).toBe("Registre / Protocole d'essai");
    expect(rows[0].riskOfBiasOverall).toBe('na');
    expect(rows[1].studyDesign).toBe('rct');
    expect(rows[1].studyDesignLabel).toBe('Essai contrôlé randomisé (ECR)');
    expect(rows[1].riskOfBiasOverall).toBe('unassessed');
  });

  it('Lot A · adapte dynamiquement la Section B du rapport PRISMA selon includedDesignCounts sans altérer le texte standard', () => {
    const baseStats = {
      identifiedTotal: 50,
      pubmedCount: 40,
      embaseCount: 10,
      duplicatesRemoved: 5,
      screened: 45,
      excludedScreening: 35,
      fullTextAssessed: 10,
      excludedFullText: 0,
      includedFinal: 10
    };

    // 1. Cas standard (aucun trial_registry ni other) -> texte standard figé, aucune note de cohérence
    const standardReport = generatePrismaReportText(
      '("Heart Failure"[Mesh])',
      baseStats,
      {
        includedDesignCounts: { rct: 6, observational: 4 }
      }
    );
    expect(standardReport).toContain('éditoriaux d\'opinion et protocoles sans résultats exploitables');
    expect(standardReport).not.toContain('Note de cohérence méthodologique');

    // 2. Cas avec registres NCT et revues narratives/autres parmi les incluses -> B.2 nuancée + note de cohérence factuelle
    const mixedReport = generatePrismaReportText(
      '("Heart Failure"[Mesh])',
      baseStats,
      {
        includedDesignCounts: { rct: 7, trial_registry: 2, other: 1 }
      }
    );
    expect(mixedReport).toContain('registres/protocoles d\'essais en cours recensés à titre indicatif');
    expect(mixedReport).toContain('3. Note de cohérence méthodologique (sélection après tri titre/résumé)');
    expect(mixedReport).toContain('2 registres/protocoles d\'essai et 1 revue narrative/recommandation/autre');
    expect(mixedReport).toContain('hors grille d\'évaluation des biais (N/A)');
  });
});
