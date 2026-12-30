import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  isPubMedCountStaleForResult,
  shouldInvalidateScreeningForPubMedUpdate,
  shouldResetScreeningAfterPatchCommit,
  type MappedBlock
} from '../../src/services/multiAgentWorkflow';
import {
  executeDemographicExclusionToggle,
  type DemographicToggleSnapshot
} from '../../src/components/equation/useEquationMutations';

function buildDemographicBlock(excludedByCochraneDefault: boolean): MappedBlock {
  const agedMeta = {
    descriptor: 'Aged',
    meshId: 'D000368',
    noExp: false,
    isMajor: false
  };
  return {
    picoType: 'P',
    originalText: 'Adultes âgés avec diabète de type 2',
    descriptor: 'Diabetes Mellitus, Type 2',
    descriptors: excludedByCochraneDefault
      ? [{ descriptor: 'Diabetes Mellitus, Type 2', meshId: 'D003924', noExp: false, isMajor: false }]
      : [
          { descriptor: 'Diabetes Mellitus, Type 2', meshId: 'D003924', noExp: false, isMajor: false },
          agedMeta
        ],
    descriptorMetadata: {
      Aged: agedMeta
    },
    entryTerms: ['type 2 diabetes'],
    meshId: 'D003924',
    structuredAxis: {
      picoType: 'P',
      active: true,
      operatorBetweenGroups: 'AND',
      groups: [
        {
          id: 'p-1',
          labelFr: 'Diabète de type 2',
          conceptEn: 'Type 2 diabetes',
          kind: 'clinical',
          meshDescriptors: ['Diabetes Mellitus, Type 2'],
          scrTerms: [],
          freeTermsEn: ['type 2 diabetes']
        },
        {
          id: 'p-2',
          labelFr: 'Sujets âgés',
          conceptEn: 'Older adults',
          kind: 'demographic',
          excludedByCochraneDefault,
          meshDescriptors: ['Aged'],
          scrTerms: [],
          freeTermsEn: ['older adults', 'elderly']
        }
      ]
    }
  };
}

describe('Lot B — Step 1-2 race guards, empty PubMed staleness, Q1->Q2->Q1 preservation & demographic rollback', () => {
  it('marks an empty or whitespace PubMed textarea as stale when resultData exists, while keeping null false', () => {
    expect(isPubMedCountStaleForResult(null)).toBe(false);
    expect(isPubMedCountStaleForResult(undefined)).toBe(false);

    expect(
      isPubMedCountStaleForResult({
        pubmedQuery: '',
        lastCountedPubMedQuery: '("Diabetes Mellitus"[Mesh])'
      })
    ).toBe(true);

    expect(
      isPubMedCountStaleForResult({
        pubmedQuery: '   ',
        lastCountedPubMedQuery: ''
      })
    ).toBe(true);

    expect(
      isPubMedCountStaleForResult({
        pubmedQuery: '("Diabetes Mellitus"[Mesh])',
        lastCountedPubMedQuery: '("Diabetes Mellitus"[Mesh])',
        liveResult: {
          count: 12,
          articles: [{ pmid: '123456', title: 'Sample' }]
        }
      })
    ).toBe(false);
  });

  it('preserves screening corpus on Q1 -> Q2 -> Q1 round-trip when hydratedQuery matches normalizedNewQuery', () => {
    const q1 = '("Diabetes Mellitus, Type 2"[Mesh])';
    const q2 = '("Diabetes Mellitus, Type 2"[Mesh]) AND ("Metformin"[Mesh])';

    // Aller-retour Q1 -> Q2 -> Q1 : lastCountedQuery peut être vide ou différent mais hydratedQuery === Q1
    expect(
      shouldInvalidateScreeningForPubMedUpdate({
        lastCountedQuery: '',
        hydratedQuery: q1,
        normalizedNewQuery: q1
      })
    ).toBe(false);

    expect(
      shouldInvalidateScreeningForPubMedUpdate({
        lastCountedQuery: q2,
        hydratedQuery: q1,
        normalizedNewQuery: q1
      })
    ).toBe(false);

    // Changement effectif vers Q2 : doit invalider le corpus
    expect(
      shouldInvalidateScreeningForPubMedUpdate({
        lastCountedQuery: q1,
        hydratedQuery: q1,
        normalizedNewQuery: q2
      })
    ).toBe(true);

    // Même requête que la dernière comptée (sans corpus hydraté) : pas d'invalidation
    expect(
      shouldInvalidateScreeningForPubMedUpdate({
        lastCountedQuery: q1,
        hydratedQuery: '',
        normalizedNewQuery: q1
      })
    ).toBe(false);
  });

  it('does not reset screening/RoB when a committed AST patch produces queryChanged === false or appliedOps === 0', () => {
    expect(shouldResetScreeningAfterPatchCommit(false)).toBe(false);
    expect(shouldResetScreeningAfterPatchCommit(true, 0)).toBe(false);
    expect(shouldResetScreeningAfterPatchCommit(undefined, 0)).toBe(false);
    expect(shouldResetScreeningAfterPatchCommit(true, 2)).toBe(true);
    expect(shouldResetScreeningAfterPatchCommit(undefined)).toBe(true);
  });

  it('rolls back editableBlocks and all 3 queries cleanly when demographic toggle onUpdatePubMedQuery returns false', async () => {
    const initialBlock = buildDemographicBlock(true);
    const initialSnapshot: DemographicToggleSnapshot = {
      blocks: [initialBlock],
      pubmedQuery: '("Diabetes Mellitus, Type 2"[Mesh] OR "type 2 diabetes"[tiab])',
      embaseQuery: "('non insulin dependent diabetes mellitus'/exp)",
      cochraneQuery: '[mh "Diabetes Mellitus, Type 2"]'
    };

    let currentState: DemographicToggleSnapshot = initialSnapshot;
    const applyState = vi.fn((next: DemographicToggleSnapshot) => {
      currentState = next;
    });
    const onUpdatePubMedQuery = vi.fn(async () => false);

    const ok = await executeDemographicExclusionToggle({
      blockIdx: 0,
      snapshot: initialSnapshot,
      applyState,
      onUpdatePubMedQuery
    });

    expect(ok).toBe(false);
    expect(onUpdatePubMedQuery).toHaveBeenCalledTimes(1);
    expect(applyState).toHaveBeenCalledTimes(2);
    expect(currentState).toBe(initialSnapshot);
    expect(currentState.blocks[0].structuredAxis?.groups[1].excludedByCochraneDefault).toBe(true);
    expect(currentState.blocks[0].descriptors.some((d) => d.descriptor === 'Aged')).toBe(false);
    expect(currentState.pubmedQuery).toBe(initialSnapshot.pubmedQuery);
    expect(currentState.embaseQuery).toBe(initialSnapshot.embaseQuery);
    expect(currentState.cochraneQuery).toBe(initialSnapshot.cochraneQuery);
  });

  it('rolls back cleanly if onUpdatePubMedQuery throws during demographic toggle', async () => {
    const initialSnapshot: DemographicToggleSnapshot = {
      blocks: [buildDemographicBlock(true)],
      pubmedQuery: 'INITIAL_PUBMED',
      embaseQuery: 'INITIAL_EMBASE',
      cochraneQuery: 'INITIAL_COCHRANE'
    };

    let currentState: DemographicToggleSnapshot = initialSnapshot;
    const ok = await executeDemographicExclusionToggle({
      blockIdx: 0,
      snapshot: initialSnapshot,
      applyState: (next) => {
        currentState = next;
      },
      onUpdatePubMedQuery: async () => {
        throw new Error('network failure');
      }
    });

    expect(ok).toBe(false);
    expect(currentState).toBe(initialSnapshot);
  });

  it('keeps toggled demographic group and rebuilt 3-DB queries when onUpdatePubMedQuery succeeds', async () => {
    const initialSnapshot: DemographicToggleSnapshot = {
      blocks: [buildDemographicBlock(true)],
      pubmedQuery: 'INITIAL_PUBMED',
      embaseQuery: 'INITIAL_EMBASE',
      cochraneQuery: 'INITIAL_COCHRANE'
    };

    let currentState: DemographicToggleSnapshot = initialSnapshot;
    const ok = await executeDemographicExclusionToggle({
      blockIdx: 0,
      snapshot: initialSnapshot,
      applyState: (next) => {
        currentState = next;
      },
      onUpdatePubMedQuery: async () => true
    });

    expect(ok).toBe(true);
    expect(currentState.blocks[0].structuredAxis?.groups[1].excludedByCochraneDefault).toBe(false);
    expect(currentState.blocks[0].descriptors.some((d) => d.descriptor === 'Aged')).toBe(true);
    expect(currentState.pubmedQuery).toContain('"Aged"[Mesh]');
    expect(currentState.embaseQuery).not.toBe('INITIAL_EMBASE');
    expect(currentState.cochraneQuery).not.toBe('INITIAL_COCHRANE');
  });

  it('uses numeric step2LockEpochRef (and no legacy boolean step2BusyRef) in App.tsx', () => {
    const appSource = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
    expect(appSource).not.toContain('step2BusyRef');
    expect(appSource).toContain('step2LockEpochRef');
    expect(appSource).toContain('step2LockEpochRef.current = null');
  });
});
