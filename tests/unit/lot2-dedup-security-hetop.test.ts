import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  deduplicateAndMergeCorpus,
  ensureBaselinePubMedBatch,
  mergeImportBatchIdempotent
} from '../../src/services/deduplicationService';
import type {
  CanonicalStudyRecord,
  SourceImportBatch
} from '../../src/services/studyRecordTypes';
import {
  MAX_IMPORT_FILE_SIZE_BYTES,
  MAX_IMPORT_FILE_SIZE_MB,
  validateImportFileSize
} from '../../src/services/reviewStorageService';
import {
  exportToRayyanCsv,
  parseCsvRecords
} from '../../src/services/rayyanAndMatrixService';
import type { ScreenedArticle } from '../../src/services/agentScreener';
import {
  buildHetopUpstreamUrl,
  onRequest as hetopOnRequest,
  sanitizeAndValidateHetopSearch
} from '../../functions/api/hetop/[[path]]';
import {
  bytesToBase64,
  encryptSecret,
  importVaultMasterKey
} from '../../functions/_shared/vault';
import type { AuthenticatedUser } from '../../functions/_shared/types';

async function createHetopVaultTestContext(allowedOrigin?: string) {
  const masterKeyB64 = bytesToBase64(new Uint8Array(32).map((_, i) => (i + 3) % 256));
  const masterKey = await importVaultMasterKey({ VAULT_MASTER_KEY: masterKeyB64 });
  const encrypted = await encryptSecret(masterKey, {
    userId: 'user-lot2',
    provider: 'hetop',
    plaintext: JSON.stringify({ username: 'user', password: 'pass' })
  });
  const db = {
    prepare: () => ({
      bind: () => ({
        first: async () => ({
          user_id: 'user-lot2',
          provider: 'hetop',
          ciphertext_b64: encrypted.ciphertextB64,
          iv_b64: encrypted.ivB64,
          key_version: 1,
          updated_at: Date.now()
        })
      })
    })
  } as unknown as D1Database;
  const user: AuthenticatedUser = {
    id: 'user-lot2',
    email: 'lot2@chu.fr',
    displayName: 'Lot2',
    role: 'user',
    status: 'approved',
    statusNote: null,
    locale: 'fr',
    fastModel: null,
    reasoningModel: null
  };
  return {
    env: {
      DB: db,
      VAULT_MASTER_KEY: masterKeyB64,
      ...(allowedOrigin ? { ALLOWED_ORIGIN: allowedOrigin } : {})
    },
    data: { user }
  };
}

function makeStudy(overrides: Partial<CanonicalStudyRecord>): CanonicalStudyRecord {
  return {
    id: overrides.id ?? 'fp:default',
    pmid: overrides.pmid ?? '',
    doi: overrides.doi,
    identifiers: overrides.identifiers ?? {},
    sources: overrides.sources ?? ['pubmed'],
    recordKind: overrides.recordKind ?? 'article',
    title: overrides.title ?? 'Randomized controlled trial of anticoagulants in atrial fibrillation',
    authors: overrides.authors ?? 'Dupont J',
    source: overrides.source ?? 'NEJM',
    pubDate: overrides.pubDate ?? '2025',
    abstract: overrides.abstract ?? 'Clinical trial abstract.',
    meshHeadings: overrides.meshHeadings ?? [],
    publicationTypes: overrides.publicationTypes ?? ['Journal Article'],
    url: overrides.url ?? '',
    status: overrides.status ?? 'pending'
  };
}

describe('Lot 2 — Déduplication Étape 3, Sécurité Client-Side & Proxy HeTOP', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('1. Arithmétique de déduplication & lot PubMed synthétisé (P0-3)', () => {
    it('synthétise un lot PubMed cohérent si absent de importBatches et garantit loaded - duplicatesRemoved === unique', () => {
      const existingPubmed: CanonicalStudyRecord[] = [
        makeStudy({ id: 'pmid:1001', pmid: '1001', doi: '10.1000/a1', identifiers: { pmid: '1001', doi: '10.1000/a1' }, sources: ['pubmed'], title: 'Trial A1 in atrial fibrillation' }),
        makeStudy({ id: 'pmid:1002', pmid: '1002', doi: '10.1000/a2', identifiers: { pmid: '1002', doi: '10.1000/a2' }, sources: ['pubmed'], title: 'Trial A2 in atrial fibrillation' }),
        makeStudy({ id: 'pmid:1003', pmid: '1003', doi: '10.1000/a3', identifiers: { pmid: '1003', doi: '10.1000/a3' }, sources: ['pubmed'], title: 'Trial A3 in atrial fibrillation' }),
        makeStudy({ id: 'pmid:1004', pmid: '1004', doi: '10.1000/a4', identifiers: { pmid: '1004', doi: '10.1000/a4' }, sources: ['pubmed'], title: 'Trial A4 in atrial fibrillation' }),
        makeStudy({ id: 'pmid:1005', pmid: '1005', doi: '10.1000/a5', identifiers: { pmid: '1005', doi: '10.1000/a5' }, sources: ['pubmed'], title: 'Trial A5 in atrial fibrillation' })
      ];

      // Embase RIS : 2 doublons avec PubMed (a1, a2) + 2 nouvelles notices (e1, e2)
      const incomingEmbase: CanonicalStudyRecord[] = [
        makeStudy({ id: 'doi:10.1000/a1', doi: '10.1000/a1', identifiers: { doi: '10.1000/a1', embaseId: 'E1' }, sources: ['embase'], title: 'Trial A1 in atrial fibrillation' }),
        makeStudy({ id: 'doi:10.1000/a2', doi: '10.1000/a2', identifiers: { doi: '10.1000/a2', embaseId: 'E2' }, sources: ['embase'], title: 'Trial A2 in atrial fibrillation' }),
        makeStudy({ id: 'doi:10.1000/e1', doi: '10.1000/e1', identifiers: { doi: '10.1000/e1', embaseId: 'E3' }, sources: ['embase'], title: 'Embase exclusive study E1' }),
        makeStudy({ id: 'doi:10.1000/e2', doi: '10.1000/e2', identifiers: { doi: '10.1000/e2', embaseId: 'E4' }, sources: ['embase'], title: 'Embase exclusive study E2' })
      ];

      // Cas P0-3 : importBatches ne contient QUE le lot Embase (aucun lot PubMed préexistant)
      const embaseOnlyBatches: SourceImportBatch[] = [
        {
          batchId: 'ris:embase:h1',
          source: 'embase',
          fileName: 'embase.ris',
          contentHash: 'h1',
          importedAt: 2000,
          rawRecordCount: 4,
          registryRecordCount: 0,
          rawBySource: { embase: 4 }
        }
      ];

      const merged = deduplicateAndMergeCorpus(existingPubmed, incomingEmbase, embaseOnlyBatches);

      expect(merged.addedRecordsCount).toBe(2);
      expect(merged.mergedDuplicatesCount).toBe(2);
      expect(merged.stats.rawBySource.pubmed).toBe(5);
      expect(merged.stats.rawBySource.embase).toBe(4);
      expect(merged.stats.totalIdentified).toBe(9);
      expect(merged.stats.uniqueCorpusCount).toBe(7);
      expect(merged.stats.duplicatesRemoved).toBe(2);
      // Invariants stricts
      expect(merged.stats.totalIdentified - merged.stats.duplicatesRemoved).toBe(
        merged.stats.uniqueCorpusCount
      );
      expect(merged.stats.duplicatesRemoved).toBeGreaterThanOrEqual(merged.mergedDuplicatesCount);
    });

    it('cumule exactement les compteurs sur 2 imports RIS successifs (Embase puis CENTRAL)', () => {
      const pubmedBaseline: CanonicalStudyRecord[] = [
        makeStudy({ id: 'pmid:2001', pmid: '2001', doi: '10.2000/p1', identifiers: { pmid: '2001', doi: '10.2000/p1' }, sources: ['pubmed'], title: 'Study P1' }),
        makeStudy({ id: 'pmid:2002', pmid: '2002', doi: '10.2000/p2', identifiers: { pmid: '2002', doi: '10.2000/p2' }, sources: ['pubmed'], title: 'Study P2' }),
        makeStudy({ id: 'pmid:2003', pmid: '2003', doi: '10.2000/p3', identifiers: { pmid: '2003', doi: '10.2000/p3' }, sources: ['pubmed'], title: 'Study P3' }),
        makeStudy({ id: 'pmid:2004', pmid: '2004', doi: '10.2000/p4', identifiers: { pmid: '2004', doi: '10.2000/p4' }, sources: ['pubmed'], title: 'Study P4' }),
        makeStudy({ id: 'pmid:2005', pmid: '2005', doi: '10.2000/p5', identifiers: { pmid: '2005', doi: '10.2000/p5' }, sources: ['pubmed'], title: 'Study P5' })
      ];

      // Étape 1 : import Embase (4 notices : 2 doublons PubMed + 2 nouvelles) sans lot PubMed initial
      const embaseRecords: CanonicalStudyRecord[] = [
        makeStudy({ id: 'doi:10.2000/p1', doi: '10.2000/p1', identifiers: { doi: '10.2000/p1', embaseId: 'L1' }, sources: ['embase'], title: 'Study P1' }),
        makeStudy({ id: 'doi:10.2000/p2', doi: '10.2000/p2', identifiers: { doi: '10.2000/p2', embaseId: 'L2' }, sources: ['embase'], title: 'Study P2' }),
        makeStudy({ id: 'doi:10.2000/e1', doi: '10.2000/e1', identifiers: { doi: '10.2000/e1', embaseId: 'L3' }, sources: ['embase'], title: 'Study E1' }),
        makeStudy({ id: 'doi:10.2000/e2', doi: '10.2000/e2', identifiers: { doi: '10.2000/e2', embaseId: 'L4' }, sources: ['embase'], title: 'Study E2' })
      ];

      let batches = ensureBaselinePubMedBatch(pubmedBaseline, []);
      const embaseBatch: SourceImportBatch = {
        batchId: 'ris:embase:batch1',
        source: 'embase',
        contentHash: 'batch1',
        importedAt: 1000,
        rawRecordCount: 4,
        registryRecordCount: 0,
        rawBySource: { embase: 4 }
      };
      batches = mergeImportBatchIdempotent(batches, embaseBatch).batches;
      const afterEmbase = deduplicateAndMergeCorpus(pubmedBaseline, embaseRecords, batches);

      expect(afterEmbase.addedRecordsCount).toBe(2);
      expect(afterEmbase.mergedDuplicatesCount).toBe(2);
      expect(afterEmbase.stats.totalIdentified).toBe(9);
      expect(afterEmbase.stats.duplicatesRemoved).toBe(2);
      expect(afterEmbase.stats.uniqueCorpusCount).toBe(7);
      expect(afterEmbase.stats.totalIdentified - afterEmbase.stats.duplicatesRemoved).toBe(
        afterEmbase.stats.uniqueCorpusCount
      );

      // Étape 2 : import CENTRAL (4 notices : 1 doublon PubMed p3 + 1 doublon Embase e1 + 2 nouvelles c1, c2)
      const centralRecords: CanonicalStudyRecord[] = [
        makeStudy({ id: 'cn:1', doi: '10.2000/p3', identifiers: { doi: '10.2000/p3', cochraneId: 'CN-001' }, sources: ['cochrane_central'], title: 'Study P3' }),
        makeStudy({ id: 'cn:2', doi: '10.2000/e1', identifiers: { doi: '10.2000/e1', cochraneId: 'CN-002' }, sources: ['cochrane_central'], title: 'Study E1' }),
        makeStudy({ id: 'cn:3', doi: '10.2000/c1', identifiers: { doi: '10.2000/c1', cochraneId: 'CN-003' }, sources: ['cochrane_central'], title: 'Study C1' }),
        makeStudy({ id: 'cn:4', doi: '10.2000/c2', identifiers: { doi: '10.2000/c2', cochraneId: 'CN-004' }, sources: ['cochrane_central'], title: 'Study C2' })
      ];

      const centralBatch: SourceImportBatch = {
        batchId: 'ris:cochrane_central:batch2',
        source: 'cochrane_central',
        contentHash: 'batch2',
        importedAt: 2000,
        rawRecordCount: 4,
        registryRecordCount: 0,
        rawBySource: { cochrane_central: 4 }
      };
      batches = mergeImportBatchIdempotent(batches, centralBatch).batches;
      const afterCentral = deduplicateAndMergeCorpus(afterEmbase.records, centralRecords, batches);

      expect(afterCentral.addedRecordsCount).toBe(2);
      expect(afterCentral.mergedDuplicatesCount).toBe(2);
      expect(afterCentral.stats.rawBySource.pubmed).toBe(5);
      expect(afterCentral.stats.rawBySource.embase).toBe(4);
      expect(afterCentral.stats.rawBySource.cochrane_central).toBe(4);
      expect(afterCentral.stats.totalIdentified).toBe(13);
      expect(afterCentral.stats.duplicatesRemoved).toBe(4);
      expect(afterCentral.stats.uniqueCorpusCount).toBe(9);
      expect(afterCentral.stats.totalIdentified - afterCentral.stats.duplicatesRemoved).toBe(
        afterCentral.stats.uniqueCorpusCount
      );
      expect(afterCentral.stats.duplicatesRemoved).toBeGreaterThanOrEqual(
        afterCentral.mergedDuplicatesCount
      );
    });
  });

  describe('2. Garde-fou taille de fichier avant file.text() (P1-Lot B.2)', () => {
    it('rejette un fichier dépassant 25 Mo avant tout appel à file.text()', async () => {
      expect(MAX_IMPORT_FILE_SIZE_BYTES).toBe(25 * 1024 * 1024);

      const exactLimit = validateImportFileSize({ name: 'ok.ris', size: MAX_IMPORT_FILE_SIZE_BYTES });
      expect(exactLimit.ok).toBe(true);

      const oversizedTextSpy = vi.fn(async () => 'should-not-be-read');
      const oversizedFile = {
        name: 'huge_export.ris',
        size: MAX_IMPORT_FILE_SIZE_BYTES + 1,
        text: oversizedTextSpy
      };

      const check = validateImportFileSize(oversizedFile);
      expect(check.ok).toBe(false);
      if (!check.ok) {
        expect(check.fileName).toBe('huge_export.ris');
        expect(check.maxSizeMb).toBe(MAX_IMPORT_FILE_SIZE_MB);
        expect(Number(check.actualSizeMb)).toBeGreaterThanOrEqual(25);
      }

      // Simule la garde avant lecture : file.text() ne doit jamais être appelé
      if (check.ok) {
        await oversizedFile.text();
      }
      expect(oversizedTextSpy).not.toHaveBeenCalled();
    });
  });

  describe('3. Export CSV Rayyan : BOM UTF-8 & sanitisation des URLs dangereuses (P1/P2)', () => {
    it('préfixe le CSV par le BOM UTF-8 et neutralise les URLs javascript: et data:', () => {
      const cohort: ScreenedArticle[] = [
        {
          id: 'pmid:39900001',
          pmid: '39900001',
          identifiers: { pmid: '39900001' },
          sources: ['pubmed'],
          recordKind: 'article',
          title: 'Étude clinique épidémiologique — efficacité & tolérance',
          authors: 'Évrard C',
          source: 'Revue Médecine Interne',
          pubDate: '2025',
          abstract: 'Résumé accentué : fibrillation atriale.',
          meshHeadings: [],
          url: 'javascript:alert(document.cookie)',
          status: 'included'
        },
        {
          id: 'pmid:39900002',
          pmid: '39900002',
          identifiers: { pmid: '39900002' },
          sources: ['pubmed'],
          recordKind: 'article',
          title: 'Data URI test study',
          authors: 'Martin L',
          source: 'BMJ',
          pubDate: '2025',
          abstract: 'Test abstract.',
          meshHeadings: [],
          url: 'data:text/html,<script>alert(1)</script>',
          status: 'maybe'
        },
        {
          id: 'pmid:39900003',
          pmid: '39900003',
          identifiers: { pmid: '39900003' },
          sources: ['pubmed'],
          recordKind: 'article',
          title: 'Safe HTTPS study',
          authors: 'Bernard P',
          source: 'Lancet',
          pubDate: '2025',
          abstract: 'Safe abstract.',
          meshHeadings: [],
          url: 'https://pubmed.ncbi.nlm.nih.gov/39900003/',
          status: 'pending'
        }
      ];

      const csv = exportToRayyanCsv(cohort, false);

      // BOM UTF-8 présent en tête pour Excel Windows
      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(csv).not.toContain('javascript:');
      expect(csv).not.toContain('data:text/html');

      const parsedRows = parseCsvRecords(csv);
      // 1 header + 3 articles
      expect(parsedRows).toHaveLength(4);
      expect(parsedRows[0][0]).toBe('key');
      expect(parsedRows[0][7]).toBe('url');
      // Colonne url (index 7) neutralisée pour javascript: et data:, préservée pour https:
      expect(parsedRows[1][7]).toBe('');
      expect(parsedRows[2][7]).toBe('');
      expect(parsedRows[3][7]).toBe('https://pubmed.ncbi.nlm.nih.gov/39900003/');
    });
  });

  describe('4. Durcissement du proxy HeTOP : Origin 403 & allowlist query string (P1-Lot B.2)', () => {
    it('renvoie 403 Forbidden sur Origin non autorisé (GET et OPTIONS) sans appeler fetch amont', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const getReq = new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*', {
        method: 'GET',
        headers: {
          Origin: 'https://evil.attacker.example',
          Authorization: 'Basic dXNlcjpwYXNz'
        }
      });
      const getRes = await hetopOnRequest({
        request: getReq,
        params: { path: ['searchConcepts', 'asthme', 'fr', '*'] },
        env: { ALLOWED_ORIGIN: 'https://meshcraft.pages.dev' }
      });
      expect(getRes.status).toBe(403);

      const optReq = new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://evil.attacker.example'
        }
      });
      const optRes = await hetopOnRequest({
        request: optReq,
        params: { path: ['searchConcepts', 'asthme', 'fr', '*'] },
        env: { ALLOWED_ORIGIN: 'https://meshcraft.pages.dev' }
      });
      expect(optRes.status).toBe(403);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('accepte une origine autorisée (prod, dev local et same-origin sans header Origin)', async () => {
      const vaultCtxProd = await createHetopVaultTestContext('https://meshcraft.pages.dev');
      const vaultCtxLocal = await createHetopVaultTestContext();
      const fetchSpy = vi.fn(async () =>
        new Response(JSON.stringify({ totalResults: 1, concepts: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      );
      vi.stubGlobal('fetch', fetchSpy);

      // 1) Origine prod autorisée
      const prodRes = await hetopOnRequest({
        request: new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*', {
          method: 'GET',
          headers: {
            Origin: 'https://meshcraft.pages.dev'
          }
        }),
        params: { path: ['searchConcepts', 'asthme', 'fr', '*'] },
        ...vaultCtxProd
      });
      expect(prodRes.status).toBe(200);
      expect(prodRes.headers.get('Access-Control-Allow-Origin')).toBe('https://meshcraft.pages.dev');

      // 2) Same-origin sans header Origin
      const sameOriginNoHeaderRes = await hetopOnRequest({
        request: new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*', {
          method: 'GET'
        }),
        params: { path: ['searchConcepts', 'asthme', 'fr', '*'] },
        ...vaultCtxProd
      });
      expect(sameOriginNoHeaderRes.status).toBe(200);

      // 3) Dev local (Vite :5173 -> Pages local :8788)
      const localDevRes = await hetopOnRequest({
        request: new Request('http://localhost:8788/api/hetop/searchConcepts/asthme/fr/*', {
          method: 'GET',
          headers: {
            Origin: 'http://localhost:5173'
          }
        }),
        params: { path: ['searchConcepts', 'asthme', 'fr', '*'] },
        ...vaultCtxLocal
      });
      expect(localDevRes.status).toBe(200);
      expect(localDevRes.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    it('filtre strictement incomingUrl.search (allowlist HeTOP, rejet paramètres inconnus et caractères de contrôle)', async () => {
      const fetchSpy = vi.fn(async () =>
        new Response(JSON.stringify({ totalResults: 1, concepts: [] }), { status: 200 })
      );
      vi.stubGlobal('fetch', fetchSpy);

      // Paramètres allowlist valides
      const valid = sanitizeAndValidateHetopSearch('?nb=20&lang=fr&format=json');
      expect(valid).toEqual({ ok: true, search: '?nb=20&lang=fr&format=json' });
      expect(
        buildHetopUpstreamUrl(['searchConcepts', 'asthme', 'fr', '*'], '?nb=10&terminology=MSH')
      ).toBe('https://www.hetop.eu/CISMeFhetopservice/REST/searchConcepts/asthme/fr/*?nb=10&terminology=MSH');

      // Paramètre inconnu -> rejeté
      expect(sanitizeAndValidateHetopSearch('?evil=1').ok).toBe(false);
      // Caractères de contrôle bruts ou encodés -> rejetés
      expect(sanitizeAndValidateHetopSearch('?nb=10%0d%0aX-Injected:1').ok).toBe(false);
      expect(sanitizeAndValidateHetopSearch('?nb=10\r\n').ok).toBe(false);
      expect(() =>
        buildHetopUpstreamUrl(['searchConcepts', 'asthme', 'fr', '*'], '?unknown=foo')
      ).toThrow();

      // Vérification HTTP 400 sur onRequest avec paramètre inconnu (sans appel fetch)
      const badQueryRes = await hetopOnRequest({
        request: new Request(
          'https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*?unknownParam=1',
          {
            method: 'GET',
            headers: {
              Origin: 'https://meshcraft.pages.dev',
              Authorization: 'Basic dXNlcjpwYXNz'
            }
          }
        ),
        params: { path: ['searchConcepts', 'asthme', 'fr', '*'] },
        env: { ALLOWED_ORIGIN: 'https://meshcraft.pages.dev' }
      });
      expect(badQueryRes.status).toBe(400);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Vérification HTTP 200 avec paramètre allowlist valide
      const vaultCtxQuery = await createHetopVaultTestContext('https://meshcraft.pages.dev');
      const goodQueryRes = await hetopOnRequest({
        request: new Request(
          'https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*?nb=15&format=json',
          {
            method: 'GET',
            headers: {
              Origin: 'https://meshcraft.pages.dev'
            }
          }
        ),
        params: { path: ['searchConcepts', 'asthme', 'fr', '*'] },
        ...vaultCtxQuery
      });
      expect(goodQueryRes.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
        'https://www.hetop.eu/CISMeFhetopservice/REST/searchConcepts/asthme/fr/*?nb=15&format=json'
      );
    });
  });
});
