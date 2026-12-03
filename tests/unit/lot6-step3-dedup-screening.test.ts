import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  CanonicalStudyRecord,
  SourceImportBatch,
  extractFirstAuthorSurname,
  isConferenceAbstractRecord,
  isTrialRegistryOrProtocolRecord,
  normalizeDoi,
  normalizeTitleForDedup
} from '../../src/services/studyRecordTypes';
import { parseRisContent } from '../../src/services/risParserService';
import {
  deduplicateAndMergeCorpus,
  mergeImportBatchIdempotent,
  mergeStudyRecords
} from '../../src/services/deduplicationService';
import {
  applyScreeningPrecautionGuardrail,
  normalizePubMedToCanonical,
  runAgentScreeningDeep
} from '../../src/services/agentScreener';
import {
  PRISMA_EXCLUSION_LABELS_FR,
  clearAiScreeningCache,
  compressAbstractForLlm,
  computePicoFingerprint,
  normalizeScreeningDateRange,
  saveAiConfig
} from '../../src/services/localAiService';
import {
  applyRayyanDecisions,
  normalizeRayyanExclusionReason,
  parseRayyanImport
} from '../../src/services/rayyanAndMatrixService';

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

function makeRecord(overrides: Partial<CanonicalStudyRecord>): CanonicalStudyRecord {
  return {
    id: overrides.id ?? 'fp:default',
    pmid: overrides.pmid ?? '',
    doi: overrides.doi,
    identifiers: overrides.identifiers ?? {},
    sources: overrides.sources ?? ['pubmed'],
    recordKind: overrides.recordKind ?? 'article',
    title: overrides.title ?? 'Default clinical trial title for systematic review',
    authors: overrides.authors ?? 'Dupont J',
    source: overrides.source ?? 'BMJ',
    pubDate: overrides.pubDate ?? '2024',
    volume: overrides.volume,
    issue: overrides.issue,
    startPage: overrides.startPage,
    endPage: overrides.endPage,
    abstract: overrides.abstract ?? 'Randomized controlled trial evaluating clinical outcomes in adults.',
    meshHeadings: overrides.meshHeadings ?? [],
    publicationTypes: overrides.publicationTypes ?? ['Journal Article'],
    url: overrides.url ?? '',
    status: overrides.status ?? 'pending'
  };
}

describe('LOT 6 — Durcissement Étape 3 (Bramer 2016, PRISMA 2020, Screening IA contextuel & Rayyan)', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    clearAiScreeningCache();
    saveAiConfig({
      provider: 'openai',
      apiKey: 'sk-test-lot6-step3'
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearAiScreeningCache();
  });

  it('1. Fusion PubMed article complet (RCT + Journal Article) + Embase (Conference Abstract) retire Conference Abstract et évite le plafonnement', () => {
    const pubmedFull = makeRecord({
      id: 'pmid:39111222',
      pmid: '39111222',
      doi: '10.1056/nejmoa2401111',
      identifiers: { pmid: '39111222', doi: '10.1056/nejmoa2401111' },
      sources: ['pubmed'],
      title: 'Empagliflozin in heart failure with preserved ejection fraction',
      publicationTypes: ['Journal Article', 'Randomized Controlled Trial']
    });
    const embaseAbstract = makeRecord({
      id: 'doi:10.1056/nejmoa2401111',
      pmid: '',
      doi: '10.1056/nejmoa2401111',
      identifiers: { doi: '10.1056/nejmoa2401111', embasePui: 'L640001234' },
      sources: ['embase'],
      title: 'Empagliflozin in heart failure with preserved ejection fraction',
      publicationTypes: ['Conference Abstract', 'Meeting Abstract']
    });

    const mergedForward = mergeStudyRecords(pubmedFull, embaseAbstract);
    const mergedReverse = mergeStudyRecords(embaseAbstract, pubmedFull);

    for (const merged of [mergedForward, mergedReverse]) {
      expect(merged.publicationTypes).toContain('Randomized Controlled Trial');
      expect(merged.publicationTypes).toContain('Journal Article');
      expect(merged.publicationTypes).not.toContain('Conference Abstract');
      expect(merged.publicationTypes).not.toContain('Meeting Abstract');
      expect(isConferenceAbstractRecord(merged)).toBe(false);

      const guarded = applyScreeningPrecautionGuardrail(merged, {
        status: 'included',
        evidenceSnippet: 'ECR multicentrique inclus'
      });
      expect(guarded.status).toBe('included');
    }
  });

  it('2. Parsing .ris : support PT + M3, fallback PMID via AN/ID, extraction VL/IS/SP/EP et détection protocole RIS par le titre', () => {
    const risPayload = [
      'TY  - JOUR',
      'TI  - Efficacy of colchicine in acute coronary syndrome',
      'AU  - Tardif, Jean-Claude',
      'JO  - New England Journal of Medicine',
      'PY  - 2024',
      'VL  - 390',
      'IS  - 14',
      'SP  - 1255',
      'EP  - 1266',
      'AN  - 38991234',
      'PT  - Randomized Controlled Trial',
      'PT  - Multicenter Study',
      'AB  - Double-blind randomized trial evaluating low-dose colchicine.',
      'ER  - ',
      '',
      'TY  - JOUR',
      'TI  - Study protocol for a randomized controlled trial of intermittent fasting in type 2 diabetes',
      'AU  - Martin, Sophie',
      'JO  - Trials',
      'PY  - 2025',
      'ID  - pmid:39887766',
      'M3  - Journal Article',
      'AB  - Rationale and design of a multicenter trial.',
      'ER  - ',
      '',
      'TY  - JOUR',
      'DB  - Embase',
      'TI  - Embase record whose AN must not become a fake PMID',
      'AU  - Bernard, Luc',
      'PY  - 2024',
      'AN  - 642345678',
      'M3  - Article',
      'ER  - '
    ].join('\r\n');

    const parsed = parseRisContent(risPayload, { fileName: 'pubmed-export.ris' });
    expect(parsed.records).toHaveLength(3);

    const first = parsed.records[0];
    expect(first.pmid).toBe('38991234');
    expect(first.identifiers.pmid).toBe('38991234');
    expect(first.publicationTypes).toContain('Randomized Controlled Trial');
    expect(first.publicationTypes).toContain('Multicenter Study');
    expect(first.volume).toBe('390');
    expect(first.issue).toBe('14');
    expect(first.startPage).toBe('1255');
    expect(first.endPage).toBe('1266');

    const second = parsed.records[1];
    expect(second.pmid).toBe('39887766');
    expect(isTrialRegistryOrProtocolRecord(second)).toBe(true);
    expect(parsed.registryRecordCount).toBe(1);

    // Embase numeric AN must NOT be misread as a PMID
    const third = parsed.records[2];
    expect(third.pmid).toBe('');
    expect(third.identifiers.pmid).toBeUndefined();
  });

  it('3. Normalisation DOI/grec/suffixes langue, blocage faux doublons (auteurs, 12 vs 24 months, Part 1 vs Part 2) et appariement Bramer souple sécurisé', () => {
    expect(normalizeDoi('https://doi.org/10.1056/NEJMoa2401111?utm_source=pubmed;')).toBe(
      '10.1056/nejmoa2401111'
    );
    expect(normalizeDoi('doi:10.1016/j.lancet.2024.01.002).')).toBe('10.1016/j.lancet.2024.01.002');

    expect(normalizeTitleForDedup('Anti-TNF-α therapy in Crohn disease [Article in French]')).toBe(
      normalizeTitleForDedup('Anti-TNF-alpha therapy in Crohn disease')
    );
    expect(normalizeTitleForDedup('Interleukin-1β and TGF-β1 blockade [In German]')).toBe(
      normalizeTitleForDedup('Interleukin-1beta and TGF-beta1 blockade')
    );

    // Noms composés tout en majuscules format RIS/Embase non tronqués par la regex d'initiales PubMed
    expect(extractFirstAuthorSurname('DE BOER, P.')).toBe('de boer');
    expect(extractFirstAuthorSurname('DE BOER, P.')).toBe(extractFirstAuthorSurname('De Boer P'));
    expect(extractFirstAuthorSurname('VAN DER BERG, J.')).toBe('van der berg');
    expect(extractFirstAuthorSurname('DEL RIO, M.')).toBe('del rio');

    // Faux doublon bloqué : même titre générique, même année, mais 1ers auteurs différents
    const genericA = makeRecord({
      id: 'fp:gen-a',
      title: 'Intermittent fasting in patients with type 2 diabetes mellitus',
      authors: 'Smith J',
      pubDate: '2024',
      sources: ['pubmed']
    });
    const genericB = makeRecord({
      id: 'fp:gen-b',
      title: 'Intermittent fasting in patients with type 2 diabetes mellitus',
      authors: 'Dupont M',
      pubDate: '2024',
      sources: ['embase']
    });
    const resGeneric = deduplicateAndMergeCorpus([genericA], [genericB], []);
    expect(resGeneric.records).toHaveLength(2);
    expect(resGeneric.mergedDuplicatesCount).toBe(0);

    // Faux doublon bloqué : 12 months vs 24 months (même auteur, même année, Jaccard très élevé)
    const months12 = makeRecord({
      id: 'fp:m12',
      title: 'Cardiovascular efficacy and safety of empagliflozin at 12 months in diabetic heart failure',
      authors: 'Anker SD',
      pubDate: '2024',
      sources: ['pubmed']
    });
    const months24 = makeRecord({
      id: 'fp:m24',
      title: 'Cardiovascular efficacy and safety of empagliflozin at 24 months in diabetic heart failure',
      authors: 'Anker SD',
      pubDate: '2024',
      sources: ['embase']
    });
    const resMonths = deduplicateAndMergeCorpus([months12], [months24], []);
    expect(resMonths.records).toHaveLength(2);

    // Faux doublon bloqué : Part 1 vs Part 2 (et chiffres romains Part I vs Part II)
    const part1 = makeRecord({
      id: 'fp:p1',
      title: 'European guidelines on antihypertensive drug management in elderly adults: Part 1',
      authors: 'Williams B',
      pubDate: '2024',
      sources: ['pubmed']
    });
    const part2 = makeRecord({
      id: 'fp:p2',
      title: 'European guidelines on antihypertensive drug management in elderly adults: Part 2',
      authors: 'Williams B',
      pubDate: '2024',
      sources: ['embase']
    });
    const resParts = deduplicateAndMergeCorpus([part1], [part2], []);
    expect(resParts.records).toHaveLength(2);

    // Appariement souple sécurisé Bramer 2016 : Jaccard >= 0.90, mêmes nombres, même 1er auteur, même année
    const bramerA = makeRecord({
      id: 'fp:bramer-a',
      title: 'Effects of intermittent fasting on body weight insulin resistance lipid profile and blood pressure in adults with obesity: randomized clinical trial',
      authors: 'Varady KA',
      pubDate: '2024',
      sources: ['pubmed']
    });
    const bramerB = makeRecord({
      id: 'fp:bramer-b',
      title: 'Effects of intermittent fasting on body weight insulin resistance lipid profile and blood pressure in adults with obesity: randomized controlled clinical trial',
      authors: 'Varady K',
      pubDate: '2024',
      sources: ['embase']
    });
    const resBramer = deduplicateAndMergeCorpus([bramerA], [bramerB], []);
    expect(resBramer.records).toHaveLength(1);
    expect(resBramer.mergedDuplicatesCount).toBe(1);
    expect(resBramer.records[0].sources).toEqual(['pubmed', 'embase']);

    // Appariement souple Bramer 2016 via coordonnées bibliographiques (VL + SP) même si année absente sur une notice
    const bramerBibA = makeRecord({
      id: 'fp:bramer-bib-a',
      title: 'Long term cardiovascular and renal outcomes of sodium glucose cotransporter 2 inhibition in chronic kidney disease: multicenter clinical trial',
      authors: 'Perkovic V',
      pubDate: '2024',
      volume: '390',
      startPage: '1120',
      sources: ['pubmed']
    });
    const bramerBibB = makeRecord({
      id: 'fp:bramer-bib-b',
      title: 'Long term cardiovascular and renal outcomes of sodium glucose cotransporter 2 inhibition in chronic kidney disease: multicenter randomized clinical trial',
      authors: 'Perkovic V.',
      pubDate: '',
      volume: '390',
      startPage: '1120',
      sources: ['embase']
    });
    const resBramerBib = deduplicateAndMergeCorpus([bramerBibA], [bramerBibB], []);
    expect(resBramerBib.records).toHaveLength(1);
    expect(resBramerBib.mergedDuplicatesCount).toBe(1);
  });

  it('4. Comptabilité PRISMA : RIS mixte CENTRAL+CDSR ventilé par source réelle, ré-import Embase 100 % recouvrant ignoré, registryRecordCount PubMed calculé', () => {
    const mixedCochraneRis = [
      'TY  - JOUR',
      'TI  - Cochrane systematic review of exercise therapy for chronic low back pain',
      'AU  - Hayden, Jill A',
      'JO  - Cochrane Database of Systematic Reviews',
      'DO  - 10.1002/14651858.CD009790.pub2',
      'PY  - 2024',
      'M3  - Systematic Review',
      'ER  - ',
      '',
      'TY  - JOUR',
      'TI  - Exercise versus usual care in chronic low back pain: randomized trial',
      'AU  - Lopez, Maria',
      'JO  - Spine',
      'ID  - CN-02445566',
      'PY  - 2024',
      'M3  - Randomized Controlled Trial',
      'ER  - '
    ].join('\r\n');

    const parsedMixed = parseRisContent(mixedCochraneRis, { fileName: 'cochrane-mixed.ris' });
    expect(parsedMixed.rawBySource.cochrane_reviews).toBe(1);
    expect(parsedMixed.rawBySource.cochrane_central).toBe(1);

    const mixedBatch: SourceImportBatch = {
      batchId: 'ris:cochrane_mixed:h1',
      source: parsedMixed.detectedSource,
      contentHash: 'hash-mixed-1',
      importedAt: 1000,
      rawRecordCount: parsedMixed.rawRecordCount,
      registryRecordCount: parsedMixed.registryRecordCount,
      rawBySource: parsedMixed.rawBySource
    };
    const mergedMixed = deduplicateAndMergeCorpus([], parsedMixed.records, [mixedBatch]);
    expect(mergedMixed.stats.rawBySource.cochrane_reviews).toBe(1);
    expect(mergedMixed.stats.rawBySource.cochrane_central).toBe(1);
    expect(mergedMixed.stats.totalIdentified).toBe(2);

    // Ré-import Embase avec contentHash différent mais 100 % recouvrant : ne gonfle pas totalIdentified ni duplicatesRemoved
    const embaseRecs = [
      makeRecord({
        id: 'doi:10.1000/embase-1',
        doi: '10.1000/embase-1',
        identifiers: { doi: '10.1000/embase-1' },
        sources: ['embase'],
        title: 'Embase study alpha on antihypertensives'
      }),
      makeRecord({
        id: 'doi:10.1000/embase-2',
        doi: '10.1000/embase-2',
        identifiers: { doi: '10.1000/embase-2' },
        sources: ['embase'],
        title: 'Embase study beta on antihypertensives'
      })
    ];
    const embaseBatch1: SourceImportBatch = {
      batchId: 'ris:embase:hash-v1',
      source: 'embase',
      contentHash: 'hash-v1',
      importedAt: 1000,
      rawRecordCount: 2,
      registryRecordCount: 0,
      rawBySource: { embase: 2 }
    };
    const afterFirst = deduplicateAndMergeCorpus([], embaseRecs, [embaseBatch1]);
    expect(afterFirst.stats.totalIdentified).toBe(2);
    expect(afterFirst.stats.duplicatesRemoved).toBe(0);

    // Deuxième export Embase (horodatage différent -> contentHash différent, mêmes notices)
    const embaseBatch2: SourceImportBatch = {
      batchId: 'ris:embase:hash-v2',
      source: 'embase',
      contentHash: 'hash-v2',
      importedAt: 2000,
      rawRecordCount: 2,
      registryRecordCount: 0,
      rawBySource: { embase: 2 }
    };
    const reimportPreview = deduplicateAndMergeCorpus(afterFirst.records, embaseRecs, [embaseBatch1]);
    expect(reimportPreview.isFullyOverlappingReimport).toBe(true);

    const batchMerge = mergeImportBatchIdempotent([embaseBatch1], embaseBatch2, {
      isFullyOverlappingReimport: reimportPreview.isFullyOverlappingReimport
    });
    expect(batchMerge.wasDuplicateBatch).toBe(true);
    expect(batchMerge.wasOverlappingReimport).toBe(true);
    expect(batchMerge.batches).toHaveLength(1);
    expect(reimportPreview.stats.totalIdentified).toBe(2);
    expect(reimportPreview.stats.duplicatesRemoved).toBe(0);

    // Calcul réel de registryRecordCount sur PubMed
    const pubmedRecords = [
      normalizePubMedToCanonical({
        pmid: '39000001',
        title: 'Study protocol for a randomized trial of SGLT2 inhibitors',
        authors: 'Roy A',
        source: 'BMJ Open',
        pubDate: '2025',
        publicationTypes: ['Journal Article', 'Clinical Trial Protocol']
      }),
      normalizePubMedToCanonical({
        pmid: '39000002',
        title: 'Empagliflozin reduces renal progression in CKD',
        authors: 'Herrington W',
        source: 'NEJM',
        pubDate: '2024',
        publicationTypes: ['Journal Article', 'Randomized Controlled Trial']
      })
    ];
    const pubmedRegistryCount = pubmedRecords.filter((rec) => isTrialRegistryOrProtocolRecord(rec)).length;
    expect(pubmedRegistryCount).toBe(1);

    // Export Embase contenant 2 articles Embase + 1 revue publiée dans "Cochrane Database of Systematic Reviews"
    // -> les 3 notices doivent rester attribuées à 'embase' (jamais reclassées en 'cochrane_reviews')
    const embaseWithCochraneJournalRis = [
      'TY  - JOUR',
      'DB  - Embase',
      'TI  - Empagliflozin in heart failure: multicenter randomized trial',
      'AU  - Anker, Stefan D',
      'JO  - European Heart Journal',
      'U2  - L205000001',
      'PY  - 2024',
      'M3  - Article',
      'ER  - ',
      '',
      'TY  - JOUR',
      'DB  - Embase',
      'TI  - Dapagliflozin in chronic kidney disease: clinical outcomes',
      'AU  - Heerspink, Hiddo J L',
      'JO  - Lancet',
      'U2  - L205000002',
      'PY  - 2024',
      'M3  - Article',
      'ER  - ',
      '',
      'TY  - JOUR',
      'DB  - Embase',
      'TI  - SGLT2 inhibitors for heart failure in adults',
      'AU  - Taylor, Rod S',
      'JO  - Cochrane Database of Systematic Reviews',
      'DO  - 10.1002/14651858.CD013456.pub2',
      'PY  - 2024',
      'M3  - Review',
      'ER  - '
    ].join('\r\n');

    const parsedEmbaseWithCdsr = parseRisContent(embaseWithCochraneJournalRis, {
      fileName: 'embase-export.ris'
    });
    expect(parsedEmbaseWithCdsr.detectedSource).toBe('embase');
    expect(parsedEmbaseWithCdsr.rawBySource.embase).toBe(3);
    expect(parsedEmbaseWithCdsr.rawBySource.cochrane_reviews).toBeUndefined();
    expect(parsedEmbaseWithCdsr.records.every((rec) => rec.sources.length === 1 && rec.sources[0] === 'embase')).toBe(
      true
    );
  });

  it('5. Screener IA : contexte complet (rawClinicalQuestion, PECO, filtre RCT) dans systemPrompt & promptCacheKey, compression structurée RESULTS/CONCLUSIONS, fallback PECO et evaluatedBy local_guardrail', async () => {
    // Vérification compression structurée sur un abstract PubMed de ~2 400 caractères
    const longStructuredAbstract = [
      `BACKGROUND: ${'Chronic kidney disease progression in patients with type 2 diabetes remains a major clinical burden worldwide despite standard renin-angiotensin blockade. '.repeat(5)}`,
      `METHODS: ${'We conducted a multicenter randomized double-blind placebo-controlled trial enrolling 4,200 adult patients followed for 36 months across 280 centers. '.repeat(4)}`,
      `RESULTS: ${'SGLT2 inhibition significantly reduced composite kidney failure or cardiovascular death (HR 0.72, 95% CI 0.64-0.82, p<0.001) with consistent safety across eGFR strata. '.repeat(5)}`,
      `CONCLUSIONS: Empagliflozin slowed kidney disease progression and lowered cardiovascular mortality with an acceptable safety profile.`
    ].join(' ');
    expect(longStructuredAbstract.length).toBeGreaterThan(2000);

    const compressed = compressAbstractForLlm(longStructuredAbstract, 1100);
    expect(compressed.length).toBeLessThanOrEqual(1100);
    expect(compressed).toContain('METHODS:');
    expect(compressed).toContain('RESULTS:');
    expect(compressed).toContain('CONCLUSIONS:');
    expect(compressed).toContain('HR 0.72');
    expect(compressed).toContain('acceptable safety profile');

    // Vérification empreinte distincte selon le contexte de dépouillement
    const basePico = {
      p: 'Adultes atteints de diabète de type 2',
      i: 'Inhibiteurs SGLT2',
      c: 'Placebo',
      o: 'Progression rénale'
    };
    const fpDefault = computePicoFingerprint(basePico);

    // dateRange 'all' / vide ignoré dans le fingerprint, et raccourcis relatifs ('5y', '10y') normalisés
    expect(normalizeScreeningDateRange('all')).toBe('');
    expect(normalizeScreeningDateRange('5y', 2026)).toBe('2021 – 2026');
    expect(normalizeScreeningDateRange('10y', 2026)).toBe('2016 – 2026');
    expect(computePicoFingerprint(basePico, { dateRange: 'all' })).toBe(fpDefault);

    const fpWithCtx = computePicoFingerprint(basePico, {
      approach: 'peco',
      rawClinicalQuestion: 'Adultes diabétiques de type 2 (hors insuffisance rénale terminale dialysée)',
      activeFilters: ['rct']
    });
    expect(fpWithCtx).not.toBe(fpDefault);

    let capturedSystem = '';
    let capturedUser = '';
    let capturedCacheKey = '';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ role?: string; content?: string }>;
          prompt_cache_key?: string;
        };
        capturedSystem = body.messages?.find((m) => m.role === 'system')?.content || '';
        capturedUser = body.messages?.find((m) => m.role === 'user')?.content || '';
        capturedCacheKey = body.prompt_cache_key || '';
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    results: [
                      {
                        pmid: '1',
                        status: 'included',
                        exclusionCategory: null,
                        evidenceSnippet: null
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

    const report = await runAgentScreeningDeep(
      [
        {
          pmid: '40100001',
          title: 'SGLT2 inhibition and renal outcomes in type 2 diabetes',
          authors: 'Wanner C',
          source: 'NEJM',
          pubDate: '2024',
          abstract: longStructuredAbstract,
          publicationTypes: ['Randomized Controlled Trial']
        },
        {
          pmid: '40100002',
          title: 'Brief report without abstract in diabetes care',
          authors: 'Klein R',
          source: 'Diabetes Care',
          pubDate: '2024',
          abstract: '',
          publicationTypes: ['Journal Article']
        }
      ],
      basePico,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        approach: 'peco',
        rawClinicalQuestion: 'Adultes diabétiques de type 2 (hors insuffisance rénale terminale dialysée)',
        activeFilters: ['rct'],
        dateRange: '2016 – 2026',
        activePico: { p: true, i: true, c: false, o: true }
      }
    );

    expect(capturedSystem).toContain('PECO');
    expect(capturedSystem).toContain('hors insuffisance rénale terminale dialysée');
    expect(capturedSystem).toContain('RESTRICTION DE PLAN D\'ÉTUDE ACTIVE');
    expect(capturedSystem).toContain('RÈGLE COCHRANE ANTI-FAUX-NÉGATIF');
    expect(capturedSystem).toContain('Axes PICO/PECO désactivés');
    expect(capturedCacheKey).toMatch(/^meshcraft:screen:v1:/);
    // L'abstract envoyé au LLM conserve bien RESULTS et CONCLUSIONS
    expect(capturedUser).toContain('RESULTS:');
    expect(capturedUser).toContain('CONCLUSIONS:');

    // Fallback adaptatif PECO quand evidenceSnippet est null
    const includedArt = report.screenedArticles.find((a) => a.pmid === '40100001')!;
    expect(includedArt.status).toBe('included');
    expect(includedArt.evidenceSnippet).toBe('Conforme aux critères PECO');
    expect(includedArt.evaluatedBy).toBe('openai');

    // Notice sans résumé : court-circuitée localement, JAMAIS attribuée à 'openai'
    const noAbstractArt = report.screenedArticles.find((a) => a.pmid === '40100002')!;
    expect(noAbstractArt.status).toBe('maybe');
    expect(noAbstractArt.evaluatedBy).toBe('local_guardrail');
    expect(noAbstractArt.evaluatedBy).not.toBe('openai');
  });

  it('6. Fiche CENTRAL détectée comme registre + normalisation des motifs Rayyan vers PRISMA FR + garde-fou année/auteur sur repli par titre', () => {
    const centralRegistry = makeRecord({
      id: 'cochrane:CN-02991122',
      pmid: '',
      doi: undefined,
      identifiers: { cochraneId: 'CN-02991122', registryIds: ['NCT05881234'] },
      sources: ['cochrane_central'],
      source: 'Cochrane Central Register of Controlled Trials',
      title: 'Efficacy of drug X versus placebo in adults with hypertension',
      publicationTypes: ['Journal Article']
    });
    expect(isTrialRegistryOrProtocolRecord(centralRegistry)).toBe(true);

    // Normalisation des motifs Rayyan anglais vers PRISMA_EXCLUSION_LABELS_FR
    expect(normalizeRayyanExclusionReason('Wrong population')).toBe(PRISMA_EXCLUSION_LABELS_FR.population);
    expect(normalizeRayyanExclusionReason('Wrong intervention')).toBe(PRISMA_EXCLUSION_LABELS_FR.intervention);
    expect(normalizeRayyanExclusionReason('Wrong exposure')).toBe(PRISMA_EXCLUSION_LABELS_FR.intervention);
    expect(normalizeRayyanExclusionReason('Wrong comparator')).toBe(PRISMA_EXCLUSION_LABELS_FR.comparator);
    expect(normalizeRayyanExclusionReason('Wrong outcome')).toBe(PRISMA_EXCLUSION_LABELS_FR.outcome);
    expect(normalizeRayyanExclusionReason('Wrong study design')).toBe(PRISMA_EXCLUSION_LABELS_FR.study_design);
    expect(normalizeRayyanExclusionReason('Wrong publication type')).toBe(PRISMA_EXCLUSION_LABELS_FR.study_design);
    expect(normalizeRayyanExclusionReason('Background article')).toBe(PRISMA_EXCLUSION_LABELS_FR.study_design);
    expect(normalizeRayyanExclusionReason('Duplicate')).toBe(PRISMA_EXCLUSION_LABELS_FR.other);
    expect(normalizeRayyanExclusionReason('Foreign language')).toBe(PRISMA_EXCLUSION_LABELS_FR.other);
    expect(normalizeRayyanExclusionReason('Motif clinique personnalisé')).toBe('Motif clinique personnalisé');

    // Garde-fou année (±1) / 1er auteur sur le repli par titre normalisé dans applyRayyanDecisions
    const rayyanCsv = [
      'key,title,authors,journal,year,pmid,doi,abstract,notes',
      '"rayyan-99","Cardiovascular outcomes of intermittent fasting in adults","Smith J","Lancet",2024,"","","Abstract text.","RAYYAN-INCLUSION: {""DrA""=>""Excluded""} | RAYYAN-EXCLUSION-REASONS: Wrong study design"'
    ].join('\n');

    const decisions = parseRayyanImport(rayyanCsv);
    const matchingArticle = makeRecord({
      id: 'fp:match-1',
      pmid: '',
      title: 'Cardiovascular outcomes of intermittent fasting in adults',
      authors: 'Smith J, Doe A',
      pubDate: '2023', // ±1 an + même 1er auteur -> accepté
      status: 'pending'
    });
    const wrongAuthorArticle = makeRecord({
      id: 'fp:mismatch-author',
      pmid: '',
      title: 'Cardiovascular outcomes of intermittent fasting in adults',
      authors: 'Dupont P', // 1er auteur différent -> bloqué
      pubDate: '2024',
      status: 'pending'
    });
    const wrongYearArticle = makeRecord({
      id: 'fp:mismatch-year',
      pmid: '',
      title: 'Cardiovascular outcomes of intermittent fasting in adults',
      authors: 'Smith J',
      pubDate: '2018', // écart > 1 an -> bloqué
      status: 'pending'
    });

    const applied = applyRayyanDecisions(
      [matchingArticle, wrongAuthorArticle, wrongYearArticle],
      decisions
    );

    expect(applied[0].status).toBe('excluded');
    expect(applied[0].exclusionReason).toBe(PRISMA_EXCLUSION_LABELS_FR.study_design);
    expect(applied[0].evaluatedBy).toBe('rayyan');

    expect(applied[1].status).toBe('pending');
    expect(applied[2].status).toBe('pending');
  });
});
