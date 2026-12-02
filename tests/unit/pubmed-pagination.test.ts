import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  MAX_PUBMED_IMPORT_LIMIT,
  PUBMED_EFETCH_BATCH_SIZE,
  fetchExtendedPubMedArticles,
  fetchArticlesDetailsForIds,
  setNcbiApiKey
} from '../../src/services/pubmedApi';

function buildMinimalPubmedXml(pmids: readonly string[]): string {
  const articles = pmids
    .map(
      (pmid) => `<PubmedArticle>
  <MedlineCitation>
    <PMID>${pmid}</PMID>
    <Article>
      <Journal><Title>Test Journal</Title><JournalIssue><PubDate><Year>2025</Year></PubDate></JournalIssue></Journal>
      <ArticleTitle>Study ${pmid}</ArticleTitle>
      <Abstract><AbstractText>Abstract for study ${pmid}.</AbstractText></Abstract>
    </Article>
  </MedlineCitation>
</PubmedArticle>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?><PubmedArticleSet>${articles}</PubmedArticleSet>`;
}

function extractRequestParams(input: RequestInfo | URL, init?: RequestInit): {
  url: string;
  method: string;
  params: URLSearchParams;
} {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method || 'GET').toUpperCase();
  const bodyStr = typeof init?.body === 'string' ? init.body : '';
  const queryStr = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
  return {
    url,
    method,
    params: new URLSearchParams(bodyStr || queryStr)
  };
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

describe('Pagination PubMed Étape 3 (lots de 500, plafond 5 000, progression)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('exporte les constantes de plafond 5 000 et taille de lot 500', () => {
    expect(MAX_PUBMED_IMPORT_LIMIT).toBe(5000);
    expect(PUBMED_EFETCH_BATCH_SIZE).toBe(500);
  });

  it('pagine 1 200 PMIDs en 3 lots efetch (500 + 500 + 200) en POST (> 200) sans troncature à 1 000', async () => {
    const ids = Array.from({ length: 1200 }, (_, idx) => String(30000001 + idx));
    const efetchBatches: Array<{ count: number; method: string }> = [];
    const progressEvents: Array<{ loaded: number; total: number }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, method, params } = extractRequestParams(input, init);
        if (url.includes('efetch.fcgi')) {
          const batchIds = (params.get('id') || '').split(',').filter(Boolean);
          efetchBatches.push({ count: batchIds.length, method });
          return new Response(buildMinimalPubmedXml(batchIds), {
            status: 200,
            headers: { 'Content-Type': 'application/xml' }
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      })
    );

    const articles = await fetchExtendedPubMedArticles(
      '"Asthma"[Mesh]',
      1200,
      [],
      (loaded, total) => progressEvents.push({ loaded, total }),
      ids
    );

    expect(articles).toHaveLength(1200);
    expect(efetchBatches.map((b) => b.count)).toEqual([500, 500, 200]);
    expect(efetchBatches[0].method).toBe('POST');
    expect(efetchBatches[1].method).toBe('POST');
    expect(progressEvents).toEqual([
      { loaded: 0, total: 1200 },
      { loaded: 500, total: 1200 },
      { loaded: 1000, total: 1200 },
      { loaded: 1200, total: 1200 }
    ]);
  });

  it('coupe proprement au plafond dur de 5 000 notices lorsque count > 5 000 (esearch retmax=5000 + 10 lots de 500)', async () => {
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    vi.stubGlobal('localStorage', createMemoryStorage());
    setNcbiApiKey('test_ncbi_key_123456');

    const totalServerIds = Array.from({ length: 6500 }, (_, idx) => String(40000001 + idx));
    let esearchRetmax = '';
    const efetchSizes: number[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, params } = extractRequestParams(input, init);
        if (url.includes('esearch.fcgi')) {
          esearchRetmax = params.get('retmax') || '';
          const retmaxNum = parseInt(esearchRetmax, 10) || 0;
          return new Response(
            JSON.stringify({
              esearchresult: {
                count: String(totalServerIds.length),
                querytranslation: '"Migraine Disorders"[Mesh]',
                idlist: totalServerIds.slice(0, retmaxNum)
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('efetch.fcgi')) {
          const batchIds = (params.get('id') || '').split(',').filter(Boolean);
          efetchSizes.push(batchIds.length);
          return new Response(buildMinimalPubmedXml(batchIds), {
            status: 200,
            headers: { 'Content-Type': 'application/xml' }
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      })
    );

    const articles = await fetchExtendedPubMedArticles('"Migraine Disorders"[Mesh]', 6500);

    expect(esearchRetmax).toBe('5000');
    expect(efetchSizes).toEqual([500, 500, 500, 500, 500, 500, 500, 500, 500, 500]);
    expect(articles).toHaveLength(5000);
  });

  it('réessaie automatiquement un lot efetch en cas de HTTP 429 transitoire', async () => {
    let attempts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { url, params } = extractRequestParams(input, init);
        if (url.includes('efetch.fcgi')) {
          attempts++;
          if (attempts === 1) {
            return new Response('Too Many Requests', { status: 429 });
          }
          const batchIds = (params.get('id') || '').split(',').filter(Boolean);
          return new Response(buildMinimalPubmedXml(batchIds), {
            status: 200,
            headers: { 'Content-Type': 'application/xml' }
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      })
    );

    const articles = await fetchArticlesDetailsForIds(['50000001', '50000002']);
    expect(attempts).toBe(2);
    expect(articles).toHaveLength(2);
  });
});
