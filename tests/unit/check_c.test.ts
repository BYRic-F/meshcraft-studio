import { afterEach, describe, it, expect, vi } from 'vitest';
import { searchNcbiMesh } from '../../src/services/meshDatabase';

describe('Check Comparator Resolution', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('doit court-circuiter (Hard Drop) un comparateur passif tel que Alimentation habituelle sans aucun appel réseau', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('Aucun appel fetch réseau ne doit être effectué pour un comparateur passif');
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await searchNcbiMesh('Alimentation habituelle ou absence de restriction');
    expect(res).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
