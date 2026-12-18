import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HETOP_SEARCH_TIMEOUT_MS,
  clearHetopCredentials,
  resetHetopCircuitBreaker,
  searchHetopMesh,
  setHetopCredentials
} from '../../src/services/hetopService';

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
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    }
  };
}

function makeHetopOkResponse(code: string, labelEn: string): Response {
  return new Response(
    JSON.stringify({
      totalResults: 1,
      concepts: [
        {
          terminology: 'MeSH',
          code,
          preferredLabelEn: labelEn,
          synonyms: [labelEn.toLowerCase()]
        }
      ]
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

describe('hetopService — timeout 4,5 s, coupe-circuit résilient & déduplication en vol', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    vi.stubGlobal('localStorage', createMemoryStorage());
    resetHetopCircuitBreaker();
    setHetopCredentials('hetop_user', 'hetop_pass');
  });

  afterEach(() => {
    clearHetopCredentials();
    resetHetopCircuitBreaker();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('utilise AbortSignal.timeout(4500) pour searchHetopMesh', async () => {
    expect(HETOP_SEARCH_TIMEOUT_MS).toBe(4500);
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = vi.fn(async () => makeHetopOkResponse('D001249', 'Asthma'));
    vi.stubGlobal('fetch', fetchMock);

    const res = await searchHetopMesh('asthme');
    expect(res?.meshId).toBe('D001249');
    expect(timeoutSpy).toHaveBeenCalledWith(4500);
  });

  it('n arme le coupe-circuit réseau qu après 2 échecs consécutifs et remet le compteur à 0 après un 200', async () => {
    let callIndex = 0;
    const fetchMock = vi.fn(async () => {
      callIndex += 1;
      // Appel 1 : 1er timeout -> ne coupe pas encore HeTOP
      if (callIndex === 1) {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      }
      // Appel 2 : 200 -> réinitialise le compteur d'échecs consécutifs à 0
      if (callIndex === 2) {
        return makeHetopOkResponse('D001249', 'Asthma');
      }
      // Appel 3 : nouvel échec isolé (compteur = 1) -> ne coupe pas encore
      if (callIndex === 3) {
        throw new Error('Network error 1');
      }
      // Appel 4 : 2e échec consécutif (compteur = 2) -> arme le cooldown de 60 s
      if (callIndex === 4) {
        throw new Error('Network error 2');
      }
      return makeHetopOkResponse('D006973', 'Hypertension');
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await searchHetopMesh('diabete')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const asthma = await searchHetopMesh('asthme');
    expect(asthma?.meshId).toBe('D001249');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    expect(await searchHetopMesh('migraine')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    expect(await searchHetopMesh('epilepsie')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // Cooldown actif : aucun appel réseau supplémentaire
    expect(await searchHetopMesh('hypertension')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each([401, 403, 429])(
    'arme immédiatement le coupe-circuit de 60 s sur HTTP %i',
    async (status) => {
      const fetchMock = vi.fn(async () => new Response('{}', { status }));
      vi.stubGlobal('fetch', fetchMock);

      expect(await searchHetopMesh('asthme')).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // L'appel suivant sur un autre terme est court-circuité sans requête réseau
      expect(await searchHetopMesh('diabete')).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it('déduplique les appels simultanés identiques en vol (Promise.all) sur la clé normalisée', async () => {
    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    const pendingBatch = Promise.all([
      searchHetopMesh('Adulte'),
      searchHetopMesh('adulte'),
      searchHetopMesh('  ADULTE  ')
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolveFetch(makeHetopOkResponse('D000328', 'Adult'));

    const [r1, r2, r3] = await pendingBatch;
    expect(r1?.meshId).toBe('D000328');
    expect(r2).toEqual(r1);
    expect(r3).toEqual(r1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Un appel ultérieur est servi par le cache RAM sans nouvel appel réseau
    const cached = await searchHetopMesh('adulte');
    expect(cached?.meshId).toBe('D000328');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
