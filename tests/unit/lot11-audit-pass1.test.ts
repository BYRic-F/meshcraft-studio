import { describe, it, expect, vi } from 'vitest';
import {
  ACTIVE_DRAFT_ID,
  hydrateLegacyScreenedArticle,
  loadActiveDraft,
  parseAndValidateReviewJson,
  saveActiveDraft
} from '../../src/services/reviewStorageService';
import { parseRisContent } from '../../src/services/risParserService';
import {
  extractBracketedEnglishTitleForDedup,
  normalizeTitleForDedup
} from '../../src/services/studyRecordTypes';
import { deduplicateAndMergeCorpus } from '../../src/services/deduplicationService';
import {
  generatePrismaSummaryData,
  generateThesisMethodologyText,
  reconcileExclusionBreakdown
} from '../../src/services/prismaReport';
import { buildDeterministicProsperoData } from '../../src/services/prosperoService';
import { escapeCsvCell, escapeMarkdownTableCell } from '../../src/services/rayyanAndMatrixService';
import { normalizeAndValidateHetopPath } from '../../functions/api/hetop/[[path]]';
import { enDictionary, frDictionary } from '../../src/i18n';
import type { ScreenedArticle } from '../../src/services/agentScreener';

describe('Lot 11 — Passe 1/3 (v2.1.3) : Persistance, RIS, Déduplication, PRISMA/PROSPERO & Sécurité', () => {
  describe('1. P1-11 & P2-01 — Hydratation Bramer 2016 & résilience IndexedDB ACTIVE_DRAFT_ID', () => {
    it('préserve volume, issue, startPage et endPage dans hydrateLegacyScreenedArticle', () => {
      const article: ScreenedArticle = {
        id: 'doi:10.1000/bramer.2025.1',
        pmid: '',
        doi: '10.1000/bramer.2025.1',
        title: 'Randomized trial of SGLT2 inhibitors in type 2 diabetes',
        authors: 'Dupont J, Martin L',
        source: 'Lancet',
        pubDate: '2025',
        volume: '405',
        issue: '10482',
        startPage: '1120',
        endPage: '1131',
        abstract: 'Methods and results.',
        meshHeadings: [],
        url: 'https://doi.org/10.1000/bramer.2025.1',
        status: 'included'
      };

      const hydrated = hydrateLegacyScreenedArticle(article);
      expect(hydrated.volume).toBe('405');
      expect(hydrated.issue).toBe('10482');
      expect(hydrated.startPage).toBe('1120');
      expect(hydrated.endPage).toBe('1131');
    });

    it('ne supprime pas ACTIVE_DRAFT_ID sur AbortError en écriture, mais le supprime si corrompu en lecture', async () => {
      const deletedOnWrite: string[] = [];
      const deletedOnRead: string[] = [];
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const originalIndexedDb = globalThis.indexedDB;

      // Cas A : AbortError transitoire lors de putRecord(ACTIVE_DRAFT_ID)
      const writeAbortDb = {
        open: vi.fn(() => {
          const req: { result?: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
            onsuccess: null,
            onerror: null
          };
          queueMicrotask(() => {
            req.result = {
              close: vi.fn(),
              transaction: () => {
                const tx: {
                  error: Error | null;
                  oncomplete: (() => void) | null;
                  onerror: (() => void) | null;
                  onabort: (() => void) | null;
                  objectStore: () => { put: () => void; delete: (k: string) => void };
                } = {
                  error: null,
                  oncomplete: null,
                  onerror: null,
                  onabort: null,
                  objectStore: () => ({
                    put: () => {
                      const abortErr = new Error('Transaction aborted on page reload');
                      abortErr.name = 'AbortError';
                      tx.error = abortErr;
                      queueMicrotask(() => tx.onabort?.());
                    },
                    delete: (k: string) => {
                      deletedOnWrite.push(k);
                      queueMicrotask(() => tx.oncomplete?.());
                    }
                  })
                };
                return tx;
              }
            };
            req.onsuccess?.();
          });
          return req;
        })
      };

      Object.defineProperty(globalThis, 'indexedDB', {
        value: writeAbortDb,
        configurable: true,
        writable: true
      });

      try {
        const saved = await saveActiveDraft({
          schemaVersion: 2,
          title: 'Brouillon actif',
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
          wizardStep: 2,
          summary: { pubmedCount: 12, screenedCount: 0, includedCount: 0, robEvaluatedCount: 0 },
          picoInputs: { p: 'Adults', i: 'Statins', c: 'Placebo', o: 'MACE', not: '' },
          searchSettings: { strategy: 'balanced' },
          resultData: null,
          refinementCount: 0,
          screenedArticles: [],
          robEvaluations: {}
        });
        expect(saved.id).toBe(ACTIVE_DRAFT_ID);
        expect(deletedOnWrite).toEqual([]);
      } finally {
        Object.defineProperty(globalThis, 'indexedDB', {
          value: originalIndexedDb,
          configurable: true,
          writable: true
        });
      }

      // Cas B : corruption structurelle avérée en lecture de ACTIVE_DRAFT_ID
      const corruptReadDb = {
        open: vi.fn(() => {
          const req: { result?: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
            onsuccess: null,
            onerror: null
          };
          queueMicrotask(() => {
            req.result = {
              close: vi.fn(),
              transaction: () => {
                const tx: {
                  error: Error | null;
                  oncomplete: (() => void) | null;
                  onerror: (() => void) | null;
                  onabort: (() => void) | null;
                  objectStore: () => {
                    get: () => { result?: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null };
                    delete: (k: string) => void;
                  };
                } = {
                  error: null,
                  oncomplete: null,
                  onerror: null,
                  onabort: null,
                  objectStore: () => ({
                    get: () => {
                      const getReq: {
                        result?: unknown;
                        onsuccess: (() => void) | null;
                        onerror: (() => void) | null;
                      } = {
                        result: { id: ACTIVE_DRAFT_ID, corrupted: true },
                        onsuccess: null,
                        onerror: null
                      };
                      queueMicrotask(() => getReq.onsuccess?.());
                      return getReq;
                    },
                    delete: (k: string) => {
                      deletedOnRead.push(k);
                      queueMicrotask(() => tx.oncomplete?.());
                    }
                  })
                };
                return tx;
              }
            };
            req.onsuccess?.();
          });
          return req;
        })
      };

      Object.defineProperty(globalThis, 'indexedDB', {
        value: corruptReadDb,
        configurable: true,
        writable: true
      });

      try {
        const loaded = await loadActiveDraft();
        expect(loaded).toBeNull();
        expect(deletedOnRead).toContain(ACTIVE_DRAFT_ID);
      } finally {
        Object.defineProperty(globalThis, 'indexedDB', {
          value: originalIndexedDb,
          configurable: true,
          writable: true
        });
        errorSpy.mockRestore();
      }
    });
  });

  describe('2. P1-11 — Parser RIS multi-lignes après tag vide & extraction PMID (PM, UR, C5)', () => {
    it('préserve TI/AB commençant à la ligne suivant un tag vide et extrait PMID depuis PM, UR et C5', () => {
      const ris = [
        'TY  - JOUR',
        'TI  -',
        'Effect of dapagliflozin in heart failure',
        'AB  - ',
        'Background: Multicenter randomized trial.',
        'Results: Significant reduction in hospitalization.',
        'PM  - 34567890',
        'PY  - 2024',
        'ER  -',
        '',
        'TY  - JOUR',
        'TI  - Trial with PubMed URL only',
        'UR  - https://pubmed.ncbi.nlm.nih.gov/35678901/',
        'PY  - 2024',
        'ER  -',
        '',
        'TY  - JOUR',
        'TI  - Trial with prefixed C5 PMID',
        'C5  - PMID: 36789012',
        'PY  - 2025',
        'ER  -'
      ].join('\r\n');

      const parsed = parseRisContent(ris, 'zotero-export.ris');
      expect(parsed.records).toHaveLength(3);

      expect(parsed.records[0].title).toBe('Effect of dapagliflozin in heart failure');
      expect(parsed.records[0].abstract).toContain('Background: Multicenter randomized trial.');
      expect(parsed.records[0].abstract).toContain('Results: Significant reduction in hospitalization.');
      expect(parsed.records[0].pmid).toBe('34567890');

      expect(parsed.records[1].pmid).toBe('35678901');
      expect(parsed.records[2].pmid).toBe('36789012');
    });
  });

  describe('3. P2-04 — Normalisation NFKD (ligatures) & titres bilingues [Article in French]', () => {
    it('décompose les ligatures typographiques (ﬁ/ﬂ) et extrait le titre anglais malgré [Article in French]', () => {
      expect(normalizeTitleForDedup('Efﬁcacy and safety of ﬂuoxetine in adults')).toBe(
        'efficacy and safety of fluoxetine in adults'
      );

      expect(
        extractBracketedEnglishTitleForDedup(
          'Étude randomisée en soins primaires [Randomized controlled clinical trial in primary care] [Article in French].'
        )
      ).toBe('randomized controlled clinical trial in primary care');

      expect(
        extractBracketedEnglishTitleForDedup(
          '[Étude randomisée] [Randomized controlled clinical trial in primary care].'
        )
      ).toBe('randomized controlled clinical trial in primary care');

      const pubmedRec = hydrateLegacyScreenedArticle({
        id: 'pmid:39000001',
        pmid: '39000001',
        sources: ['pubmed'],
        title: 'Efficacy of statins in older adults with diabetes mellitus',
        authors: 'Martin A',
        source: 'BMJ',
        pubDate: '2024',
        abstract: 'RCT abstract',
        meshHeadings: [],
        url: 'https://pubmed.ncbi.nlm.nih.gov/39000001/',
        status: 'pending'
      });
      const embaseLigatureRec = hydrateLegacyScreenedArticle({
        id: 'embase:99999',
        pmid: '',
        sources: ['embase'],
        title: 'Ef\uFB01cacy of statins in older adults with diabetes mellitus',
        authors: 'Martin A',
        source: 'BMJ',
        pubDate: '2024',
        abstract: 'RCT abstract',
        meshHeadings: [],
        url: '',
        status: 'pending'
      });

      const merged = deduplicateAndMergeCorpus([pubmedRec], [embaseLigatureRec], 'embase');
      expect(merged.records).toHaveLength(1);
      expect(merged.mergedDuplicatesCount).toBe(1);
    });
  });

  describe('4. P1-09, P1-10 & P2-13 — PRISMA FR/EN, study_design neutre, PROSPERO P/NOT & CENTRAL', () => {
    it('traduit bidirectionnellement les motifs PRISMA FR ↔ EN et normalise study_design', () => {
      const enBreakdown = reconcileExclusionBreakdown(
        [
          { reason: 'Population hors périmètre', count: 3 },
          { reason: "Plan d'étude exclu (revue narrative, éditorial, protocole, cas isolé)", count: 4 },
          { reason: 'Modèle préclinique (animal ou in vitro)', count: 2 }
        ],
        9,
        'en'
      );

      expect(enBreakdown).toEqual([
        { reason: 'Study design or publication type outside protocol scope', count: 4 },
        { reason: 'Out-of-scope population', count: 3 },
        { reason: 'Preclinical model (animal or in vitro)', count: 2 }
      ]);

      const frBreakdown = reconcileExclusionBreakdown(
        [
          { reason: 'Study design or publication type outside protocol scope', count: 2 },
          { reason: 'Non-eligible comparator', count: 1 }
        ],
        3,
        'fr'
      );
      expect(frBreakdown).toEqual([
        { reason: "Plan d'étude ou type de publication hors protocole", count: 2 },
        { reason: 'Comparateur non conforme', count: 1 }
      ]);

      expect(frDictionary.step3.exclusionReasons[4]).toBe(
        "Plan d'étude ou type de publication hors protocole"
      );
      expect(enDictionary.step3.exclusionReasons[4]).toBe(
        'Study design or publication type outside protocol scope'
      );
      expect(enDictionary.prospero.sec3NeverRefuseNote).not.toContain('ne jamais cocher');
    });

    it('affiche la note CENTRAL humans_cochrane, mentionne CENTRAL avec otherRisHits > 0, et préserve P/NOT décochés dans PROSPERO', () => {
      const pico = {
        p: 'Adultes en soins primaires',
        i: 'Inhibiteurs du SGLT2',
        c: 'Sulfonylurées',
        o: 'MACE',
        not: 'Diabète de type 1'
      };
      const settings = {
        strategy: 'balanced' as const,
        filters: ['humans_cochrane', 'rct'],
        activePico: { p: false, i: true, c: false, o: false, not: false }
      };

      const prismaData = generatePrismaSummaryData(
        { count: 10 },
        [],
        pico,
        undefined,
        {
          rawBySource: {
            pubmed: 10,
            embase: 0,
            cochrane_reviews: 0,
            cochrane_central: 0,
            other_ris: 5
          },
          totalIdentified: 15,
          totalIdentifiedDatabases: 15,
          totalIdentifiedRegisters: 0,
          duplicatesRemoved: 1,
          duplicatesRemovedIntraSource: 0,
          duplicatesRemovedInterSource: 1,
          uniqueCorpusCount: 14,
          pubmedUnloadedCount: 0
        },
        'fr'
      );

      const methodsFr = generateThesisMethodologyText(
        pico,
        '("SGLT2"[tiab])',
        "'sglt2':ti,ab,kw",
        prismaData,
        undefined,
        undefined,
        '("sglt2"):ti,ab,kw NOT ([mh "Animals"] NOT [mh "Humans"])',
        'fr',
        undefined,
        undefined,
        settings
      );

      expect(methodsFr).toContain('Embase (Elsevier) et Cochrane CENTRAL');
      expect(methodsFr).toContain('NOT ([mh "Animals"] NOT [mh "Humans"])');

      const prospero = buildDeterministicProsperoData({
        picoInputs: pico,
        settings,
        mappedBlocks: [],
        pubmedQuery: '("SGLT2"[tiab])',
        embaseQuery: "'sglt2':ti,ab,kw",
        cochraneQuery: '("sglt2"):ti,ab,kw NOT ([mh "Animals"] NOT [mh "Humans"])',
        reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
      });

      expect(prospero.section12.originalLanguageNote).toContain('Population : Adultes en soins primaires');
      expect(prospero.section12.originalLanguageNote).toContain('Exclusions (NOT) : Diabète de type 1');
      expect(
        prospero.section6.searchStrategyCaveats.some((c) => c.includes('Population axis (P)'))
      ).toBe(true);
      expect(
        prospero.section6.searchStrategyCaveats.some((c) => c.includes('Exclusion criteria axis (NOT)'))
      ).toBe(true);
      expect(
        prospero.section6.searchStrategyCaveats.some((c) =>
          c.includes('NOT ([mh "Animals"] NOT [mh "Humans"])')
        )
      ).toBe(true);
    });
  });

  describe('5. P2-06 — Validation JSON altéré dans parseAndValidateReviewJson', () => {
    it('assainit authors/pubDate invalides et filtre les importBatches corrompus sans lever TypeError ni produire NaN', () => {
      const tampered = JSON.stringify({
        schemaVersion: 2,
        id: 'rev-tampered',
        title: 'Revue altérée',
        picoInputs: { p: 'Adults', i: 'Drug A', c: '', o: '', not: '' },
        screenedArticles: [
          {
            id: 'pmid:12345678',
            pmid: '12345678',
            title: 'Valid title with malformed authors',
            authors: 123,
            pubDate: 2024,
            status: 'invalid_status'
          }
        ],
        robEvaluations: {
          'pmid:12345678': null
        },
        importBatches: [
          null,
          { source: 'embase' },
          {
            id: 'b-valid',
            source: 'embase',
            label: 'embase.ris',
            rawRecordCount: 42,
            importedAt: 1700000000000
          }
        ]
      });

      const res = parseAndValidateReviewJson(tampered);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.snapshot.screenedArticles[0].authors).toBe('');
        expect(res.snapshot.screenedArticles[0].pubDate).toBe('2024');
        expect(res.snapshot.screenedArticles[0].status).toBe('pending');
        expect(res.snapshot.importBatches).toHaveLength(1);
        expect(res.snapshot.importBatches?.[0].rawRecordCount).toBe(42);
        expect(Object.keys(res.snapshot.robEvaluations)).toHaveLength(0);
      }
    });
  });

  describe('6. P2-05 — Sécurité proxy HeTOP & échappement CSV / Markdown', () => {
    it('rejette ?, #, %3f et %23 dans normalizeAndValidateHetopPath et accepte les chemins valides', () => {
      expect(normalizeAndValidateHetopPath('searchConcepts/asthme/fr/*')).toBe(
        'searchConcepts/asthme/fr/*'
      );
      expect(normalizeAndValidateHetopPath('searchConcepts/asthme?max=9999/fr/*')).toBeNull();
      expect(normalizeAndValidateHetopPath('searchConcepts/asthme#frag/fr/*')).toBeNull();
      expect(normalizeAndValidateHetopPath('searchConcepts/asthme%3fmax=9999/fr/*')).toBeNull();
      expect(normalizeAndValidateHetopPath('searchConcepts/asthme%3Fmax=9999/fr/*')).toBeNull();
      expect(normalizeAndValidateHetopPath('searchConcepts/asthme%23frag/fr/*')).toBeNull();
    });

    it('neutralise \\r isolé dans escapeCsvCell et les liens Markdown obfusqués par entités numériques', () => {
      const csv = escapeCsvCell("Étude clinique\r=CMD|'/C calc'!A0");
      expect(csv).not.toContain('\r');
      expect(csv).toBe('"Étude clinique =CMD|\'/C calc\'!A0"');

      const md = escapeMarkdownTableCell("Titre\r[Voir](&#x6a;avascript:alert(1))");
      expect(md).not.toContain('\r');
      expect(md).not.toContain('&#x6a;avascript:');
      expect(md).toContain('Voir');
    });
  });
});
