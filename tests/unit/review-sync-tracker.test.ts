import { describe, expect, it } from 'vitest';
import {
  computeArticleSyncDigest,
  createReviewSyncTracker,
  fnv1a64Hex
} from '../../src/services/reviewSyncTracker';
import type { CanonicalStudyRecord } from '../../src/services/studyRecordTypes';
import type { Rob2ArticleEvaluation } from '../../src/services/localAiService';

function makeStudy(index: number): CanonicalStudyRecord {
  const pmid = String(40000000 + index);
  return {
    id: `pmid:${pmid}`,
    pmid,
    identifiers: { pmid },
    sources: ['pubmed'],
    recordKind: 'article',
    title: `Clinical trial #${index} on SGLT2 inhibitors`,
    authors: `Author ${index}`,
    source: 'Lancet',
    pubDate: '2025',
    abstract: `Randomized controlled trial evaluating cardiovascular outcomes in cohort #${index}.`,
    meshHeadings: ['Humans', 'Diabetes Mellitus, Type 2'],
    publicationTypes: ['Randomized Controlled Trial'],
    url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    status: 'pending'
  };
}

function makeRobEval(recordId: string, overall: Rob2ArticleEvaluation['overall'] = 'moderate'): Rob2ArticleEvaluation {
  return {
    recordId,
    pmid: recordId.replace(/^pmid:/, ''),
    studyDesign: 'rct',
    d1: 'moderate',
    d2: 'low',
    d3: 'low',
    d4: 'low',
    d5: 'moderate',
    overall,
    justification: 'Évaluation initiale RoB 2.',
    evaluatedBy: 'OpenAI'
  };
}

describe('reviewSyncTracker — Calcul déterministe de deltas D1 (articles & RoB)', () => {
  it('produit une empreinte FNV-1a 64 bits déterministe et insensible à l ordre des clés objet', () => {
    expect(fnv1a64Hex('meshcraft')).toBe(fnv1a64Hex('meshcraft'));
    expect(fnv1a64Hex('meshcraft')).toHaveLength(16);
    expect(fnv1a64Hex('meshcraft')).not.toBe(fnv1a64Hex('meshcraft-2'));

    const a = makeStudy(1);
    const reorderedKeys = {
      status: a.status,
      url: a.url,
      publicationTypes: a.publicationTypes,
      meshHeadings: a.meshHeadings,
      abstract: a.abstract,
      pubDate: a.pubDate,
      source: a.source,
      authors: a.authors,
      title: a.title,
      recordKind: a.recordKind,
      sources: a.sources,
      identifiers: a.identifiers,
      pmid: a.pmid,
      id: a.id
    } as CanonicalStudyRecord;

    expect(computeArticleSyncDigest(a, 0)).toBe(computeArticleSyncDigest(reorderedKeys, 0));
    expect(computeArticleSyncDigest(a, 0)).not.toBe(computeArticleSyncDigest(a, 1));
  });

  it('ne produit qu 1 seul upsert et 0 suppression lorsqu une seule notice sur 2 000 est modifiée', () => {
    const tracker = createReviewSyncTracker();
    const corpus = Array.from({ length: 2000 }, (_, idx) => makeStudy(idx));

    tracker.seed(corpus, {});
    expect(tracker.getTrackedCounts()).toEqual({ articles: 2000, rob: 0 });

    // Aucun changement -> delta vide
    const initialDelta = tracker.computeArticleDelta(corpus);
    expect(initialDelta.hasChanges).toBe(false);
    expect(initialDelta.upserts).toHaveLength(0);
    expect(initialDelta.deletedIds).toHaveLength(0);

    // Modification d'une seule notice (index 1337)
    const updatedCorpus = corpus.map((item, idx) =>
      idx === 1337
        ? {
            ...item,
            status: 'included' as const,
            evidenceSnippet: 'ECR conforme PICO',
            evaluatedBy: 'manual' as const
          }
        : item
    );

    const delta = tracker.computeArticleDelta(updatedCorpus);
    expect(delta.hasChanges).toBe(true);
    expect(delta.deletedIds).toEqual([]);
    expect(delta.upserts).toHaveLength(1);
    expect(delta.upserts[0].recordId).toBe('pmid:40001337');
    expect(delta.upserts[0].position).toBe(1337);
    expect(delta.upserts[0].status).toBe('included');

    // Sans commit (ex. erreur réseau), le delta reste identique au prochain essai
    expect(tracker.computeArticleDelta(updatedCorpus).upserts).toHaveLength(1);

    // Après commit, plus aucun changement en attente
    tracker.commitArticles(updatedCorpus);
    expect(tracker.computeArticleDelta(updatedCorpus).hasChanges).toBe(false);
  });

  it('détecte précisément une suppression et un changement de position', () => {
    const tracker = createReviewSyncTracker();
    const corpus = [makeStudy(0), makeStudy(1), makeStudy(2), makeStudy(3)];
    tracker.seed(corpus, {});

    // 1. Échange de position entre index 1 et index 2
    const swapped = [corpus[0], corpus[2], corpus[1], corpus[3]];
    const swapDelta = tracker.computeArticleDelta(swapped);
    expect(swapDelta.hasChanges).toBe(true);
    expect(swapDelta.deletedIds).toEqual([]);
    expect(swapDelta.upserts.map((u) => ({ id: u.recordId, pos: u.position }))).toEqual([
      { id: 'pmid:40000002', pos: 1 },
      { id: 'pmid:40000001', pos: 2 }
    ]);
    tracker.commitArticles(swapped);

    // 2. Suppression de la notice à l'index 1 (pmid:40000002) -> décale les positions suivantes
    const afterDelete = [swapped[0], swapped[2], swapped[3]];
    const deleteDelta = tracker.computeArticleDelta(afterDelete);
    expect(deleteDelta.hasChanges).toBe(true);
    expect(deleteDelta.deletedIds).toEqual(['pmid:40000002']);
    expect(deleteDelta.upserts.map((u) => ({ id: u.recordId, pos: u.position }))).toEqual([
      { id: 'pmid:40000001', pos: 1 },
      { id: 'pmid:40000003', pos: 2 }
    ]);
  });

  it('calcule les deltas d ajout, modification et suppression sur robEvaluations', () => {
    const tracker = createReviewSyncTracker();
    const initialRob: Record<string, Rob2ArticleEvaluation> = {
      'pmid:40000001': makeRobEval('pmid:40000001', 'low'),
      'pmid:40000002': makeRobEval('pmid:40000002', 'moderate')
    };
    tracker.seed([], initialRob);
    expect(tracker.computeRobDelta(initialRob).hasChanges).toBe(false);

    const nextRob: Record<string, Rob2ArticleEvaluation> = {
      'pmid:40000001': { ...initialRob['pmid:40000001'], justification: 'Mise à jour manuelle D1.' },
      'pmid:40000003': makeRobEval('pmid:40000003', 'high')
    };
    const robDelta = tracker.computeRobDelta(nextRob);
    expect(robDelta.hasChanges).toBe(true);
    expect(robDelta.deletedIds).toEqual(['pmid:40000002']);
    expect(robDelta.upserts.map((u) => u.recordId).sort()).toEqual(['pmid:40000001', 'pmid:40000003']);

    tracker.commitRob(nextRob);
    expect(tracker.computeRobDelta(nextRob).hasChanges).toBe(false);

    tracker.reset();
    expect(tracker.getTrackedCounts()).toEqual({ articles: 0, rob: 0 });
  });
});
