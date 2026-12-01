import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  CanonicalStudyRecord,
  SourceImportBatch,
  normalizeDoi,
  normalizeTitleForDedup
} from '../../src/services/studyRecordTypes';
import { parseRisContent } from '../../src/services/risParserService';
import { deduplicateAndMergeCorpus } from '../../src/services/deduplicationService';
import { normalizePubMedToCanonical } from '../../src/services/agentScreener';

const FIXTURES_DIR = path.join(process.cwd(), 'tests', 'fixtures', 'ris');

function makeRecord(overrides: Partial<CanonicalStudyRecord>): CanonicalStudyRecord {
  return {
    id: overrides.id ?? 'fp:default',
    pmid: overrides.pmid ?? '',
    doi: overrides.doi,
    identifiers: overrides.identifiers ?? {},
    sources: overrides.sources ?? ['pubmed'],
    recordKind: overrides.recordKind ?? 'article',
    title: overrides.title ?? 'Default Clinical Trial Title for Testing Purposes',
    authors: overrides.authors ?? 'Smith J, Doe A',
    source: overrides.source ?? 'Journal of Clinical Medicine',
    pubDate: overrides.pubDate ?? '2025',
    abstract: overrides.abstract ?? 'Detailed clinical abstract text.',
    meshHeadings: overrides.meshHeadings ?? [],
    publicationTypes: overrides.publicationTypes ?? ['Journal Article'],
    url: overrides.url ?? '',
    status: overrides.status ?? 'pending',
    exclusionReason: overrides.exclusionReason,
    evidenceSnippet: overrides.evidenceSnippet,
    evaluatedBy: overrides.evaluatedBy
  };
}

describe('Déduplication multi-bases par fusion (Survivorship) & normalisation', () => {
  it('normalizeTitleForDedup retire les crochets [...] PubMed et translittère ı, ø, æ et U+2010', () => {
    expect(normalizeTitleForDedup('[Non-specific chronic low back pain in adults].')).toBe(
      'non specific chronic low back pain in adults'
    );
    expect(
      normalizeTitleForDedup(
        'Quality of life in patıents with chronıc non‐specific low back pain (Børsheim)'
      )
    ).toBe('quality of life in patients with chronic non specific low back pain borsheim');
  });

  it('fusionne PubMed + Embase via C5 (PMID) et DOI en conservant survivor.id et les décisions existantes', () => {
    const embaseRaw = fs.readFileSync(path.join(FIXTURES_DIR, 'records.ris'), 'utf8');
    const embaseParsed = parseRisContent(embaseRaw, { fileName: 'records.ris' });
    const embaseRec0 = embaseParsed.records[0]; // PMID 42966026, DOI 10.1016/j.physio.2026.102370

    const pubmedExisting = normalizePubMedToCanonical({
      pmid: '42966026',
      doi: '10.1016/j.physio.2026.102370',
      title: embaseRec0.title,
      authors: 'Zhu Z, Chiarotto A',
      source: 'Physiotherapy',
      pubDate: '2026',
      abstract: '' // PubMed sans résumé -> le résumé Embase doit survivre
    });
    const decidedExisting: CanonicalStudyRecord = {
      ...pubmedExisting,
      status: 'included',
      evidenceSnippet: 'Validé manuellement',
      evaluatedBy: 'manual'
    };

    const batches: SourceImportBatch[] = [
      {
        batchId: 'b-pubmed',
        source: 'pubmed',
        importedAt: 1000,
        rawRecordCount: 1,
        registryRecordCount: 0
      },
      {
        batchId: 'b-embase',
        source: 'embase',
        fileName: 'records.ris',
        importedAt: 2000,
        rawRecordCount: embaseParsed.rawRecordCount,
        registryRecordCount: 0
      }
    ];

    const res = deduplicateAndMergeCorpus([decidedExisting], embaseParsed.records, batches);

    expect(res.mergedDuplicatesCount).toBe(1);
    expect(res.addedRecordsCount).toBe(5);
    expect(res.records).toHaveLength(6);

    const merged0 = res.records[0];
    expect(merged0.id).toBe('pmid:42966026');
    expect(merged0.sources).toEqual(['pubmed', 'embase']);
    expect(merged0.identifiers.pmid).toBe('42966026');
    expect(merged0.identifiers.embaseId).toBe('2051170234');
    expect(merged0.identifiers.embasePui).toBe('L2051170234');
    expect(merged0.abstract).toContain('GLA:D');
    expect(merged0.status).toBe('included');
    expect(merged0.evaluatedBy).toBe('manual');

    expect(res.stats.totalIdentifiedDatabases).toBe(7);
    expect(res.stats.totalIdentifiedRegisters).toBe(0);
    expect(res.stats.duplicatesRemoved).toBe(1);
    expect(res.stats.uniqueCorpusCount).toBe(6);
  });

  it('fusionne PubMed + CENTRAL via C3 (PUBMED 21508915 sans DOI) et via embaseId normalisé', () => {
    const centralRaw = fs.readFileSync(path.join(FIXTURES_DIR, 'citation-export (1).ris'), 'utf8');
    const centralParsed = parseRisContent(centralRaw, { fileName: 'citation-export (1).ris' });

    const pubmed21508915 = normalizePubMedToCanonical({
      pmid: '21508915',
      title: 'Quality of life improved by multidisciplinary back school program',
      authors: 'Morone G, Paolucci T',
      source: 'Eur J Phys Rehabil Med',
      pubDate: '2011',
      abstract: 'Original PubMed abstract'
    });

    const embaseNoPmid = makeRecord({
      id: 'embase:623793174',
      identifiers: { embaseId: '623793174', embasePui: 'L623793174' },
      sources: ['embase'],
      title: 'Electroacupuncture as a complement to usual care (alias sans DOI)',
      authors: 'Heo I',
      pubDate: '2018'
    });

    const res = deduplicateAndMergeCorpus([pubmed21508915, embaseNoPmid], centralParsed.records);

    // 2 doublons : 21508915 (via C3 PUBMED) et 623793174 (via C3 EMBASE)
    expect(res.mergedDuplicatesCount).toBe(2);
    expect(res.records).toHaveLength(7);

    const moroneMerged = res.records.find((r) => r.identifiers.pmid === '21508915');
    expect(moroneMerged?.sources).toEqual(['pubmed', 'cochrane_central']);
    expect(moroneMerged?.identifiers.cochraneId).toBe('CN-00896162');

    const heoMerged = res.records.find((r) => r.identifiers.embaseId === '623793174');
    expect(heoMerged?.id).toBe('embase:623793174');
    expect(heoMerged?.sources).toEqual(['embase', 'cochrane_central']);
    expect(heoMerged?.identifiers.pmid).toBe('29773696');
  });

  it('fusionne par titre normalisé sans ID (U+0131 + crochets PubMed + tolérance année ±1 Ahead of print)', () => {
    const pubmedBracketed = makeRecord({
      id: 'fp:pubmed1',
      identifiers: {},
      sources: ['pubmed'],
      title: '[Quality of life improved by multidisciplinary back school program in patients with chronic non-specific low back pain].',
      authors: 'Morone G',
      pubDate: '2026',
      abstract: ''
    });

    const risVariant = makeRecord({
      id: 'fp:ris1',
      identifiers: {},
      sources: ['embase'],
      title: 'Quality of life improved by multidisciplinary back school program in patıents with chronıc non‐specific low back pain',
      authors: 'Morone, G.',
      pubDate: '2027',
      abstract: 'Full structured abstract from Embase Ahead of print.'
    });

    const res = deduplicateAndMergeCorpus([pubmedBracketed], [risVariant]);
    expect(res.mergedDuplicatesCount).toBe(1);
    expect(res.records).toHaveLength(1);
    expect(res.records[0].id).toBe('fp:pubmed1');
    expect(res.records[0].sources).toEqual(['pubmed', 'embase']);
    expect(res.records[0].abstract).toContain('Full structured abstract');
  });

  it('titre court (< 25 car.) : fusionne UNIQUEMENT si titre + nom de famille du 1er auteur + année exacte concordent', () => {
    const baseShort = makeRecord({
      id: 'fp:short1',
      identifiers: {},
      sources: ['pubmed'],
      title: 'Back pain trial',
      authors: 'Dupont J',
      pubDate: '2024'
    });

    const sameAllThree = makeRecord({
      id: 'fp:short2',
      identifiers: {},
      sources: ['embase'],
      title: 'Back pain trial',
      authors: 'Dupont, Jean',
      pubDate: '2024'
    });

    const diffAuthor = makeRecord({
      id: 'fp:short3',
      identifiers: {},
      sources: ['embase'],
      title: 'Back pain trial',
      authors: 'Martin P',
      pubDate: '2024'
    });

    const diffYear = makeRecord({
      id: 'fp:short4',
      identifiers: {},
      sources: ['cochrane_central'],
      title: 'Back pain trial',
      authors: 'Dupont J',
      pubDate: '2025'
    });

    const res = deduplicateAndMergeCorpus([baseShort], [sameAllThree, diffAuthor, diffYear]);
    expect(res.mergedDuplicatesCount).toBe(1);
    expect(res.addedRecordsCount).toBe(2);
    expect(res.records).toHaveLength(3);
    expect(res.records[0].sources).toEqual(['pubmed', 'embase']);
  });

  it('ne fusionne JAMAIS un trial_registry avec un article publié ni ne fusionne deux DOIs distincts', () => {
    const centralRaw = fs.readFileSync(path.join(FIXTURES_DIR, 'citation-export (1).ris'), 'utf8');
    const centralParsed = parseRisContent(centralRaw, { fileName: 'citation-export (1).ris' });
    // CN-01644482 (Journal article, mentions NCT01966250) et CN-01874495 (Trial registry record)
    const cn1644482 = centralParsed.records.find((r) => r.identifiers.cochraneId === 'CN-01644482')!;
    const cn1874495 = centralParsed.records.find((r) => r.identifiers.cochraneId === 'CN-01874495')!;

    // Même si un essai publié a le même titre qu'un registre, ils doivent rester séparés
    const fakeArticleSameTitle = makeRecord({
      id: 'pmid:99999999',
      pmid: '99999999',
      identifiers: { pmid: '99999999', registryIds: ['KCT0001939'] },
      sources: ['pubmed'],
      recordKind: 'article',
      title: cn1874495.title,
      authors: 'Kim H',
      pubDate: '2016'
    });

    const res = deduplicateAndMergeCorpus([cn1644482, fakeArticleSameTitle], [cn1874495]);
    expect(res.mergedDuplicatesCount).toBe(0);
    expect(res.records).toHaveLength(3);

    // Conflit de DOI explicite même avec titre identique : pas de fusion
    const doiA = makeRecord({
      id: 'doi:10.1000/aaa',
      doi: '10.1000/aaa',
      identifiers: { doi: '10.1000/aaa' },
      title: 'Multicenter randomized trial of physical therapy for chronic pain',
      pubDate: '2025'
    });
    const doiB = makeRecord({
      id: 'doi:10.1000/bbb',
      doi: '10.1000/bbb',
      identifiers: { doi: '10.1000/bbb' },
      title: 'Multicenter randomized trial of physical therapy for chronic pain',
      pubDate: '2025'
    });
    const resConflict = deduplicateAndMergeCorpus([doiA], [doiB]);
    expect(resConflict.mergedDuplicatesCount).toBe(0);
    expect(resConflict.records).toHaveLength(2);
  });

  it('calcule exactement la ventilation PRISMA 2020 Bases vs Registres sur la combinaison des 3 fixtures', () => {
    const reviews = parseRisContent(readFixtureText('citation-export.ris'), {
      fileName: 'citation-export.ris'
    });
    const central = parseRisContent(readFixtureText('citation-export (1).ris'), {
      fileName: 'citation-export (1).ris'
    });
    const embase = parseRisContent(readFixtureText('records.ris'), {
      fileName: 'records.ris'
    });

    const batches: SourceImportBatch[] = [
      {
        batchId: 'b-rev',
        source: reviews.detectedSource,
        fileName: 'citation-export.ris',
        importedAt: 1,
        rawRecordCount: reviews.rawRecordCount,
        registryRecordCount: reviews.registryRecordCount
      },
      {
        batchId: 'b-cen',
        source: central.detectedSource,
        fileName: 'citation-export (1).ris',
        importedAt: 2,
        rawRecordCount: central.rawRecordCount,
        registryRecordCount: central.registryRecordCount
      },
      {
        batchId: 'b-emb',
        source: embase.detectedSource,
        fileName: 'records.ris',
        importedAt: 3,
        rawRecordCount: embase.rawRecordCount,
        registryRecordCount: embase.registryRecordCount
      }
    ];

    const res = deduplicateAndMergeCorpus(
      [],
      [...reviews.records, ...central.records, ...embase.records],
      batches
    );

    expect(res.stats.rawBySource.cochrane_reviews).toBe(6);
    expect(res.stats.rawBySource.cochrane_central).toBe(7);
    expect(res.stats.rawBySource.embase).toBe(6);
    expect(res.stats.rawBySource.pubmed).toBe(0);
    expect(res.stats.totalIdentifiedDatabases).toBe(16); // 6 reviews + 4 central articles + 6 embase
    expect(res.stats.totalIdentifiedRegisters).toBe(3);  // 3 central trial_registry
    expect(res.stats.totalIdentified).toBe(19);
    expect(res.stats.uniqueCorpusCount).toBe(19);
    expect(res.stats.duplicatesRemoved).toBe(0);
  });

  it('Lot A · durcit normalizeDoi (rejet URL clinicaltrials.gov) tout en conservant url et registryIds lors du parsing RIS', () => {
    expect(normalizeDoi('10.1001/jama.2025.1234')).toBe('10.1001/jama.2025.1234');
    expect(normalizeDoi('https://doi.org/10.1056/NEJMoa2022190')).toBe('10.1056/nejmoa2022190');
    expect(normalizeDoi('doi:10.1016/j.lancet.2024.01.001')).toBe('10.1016/j.lancet.2024.01.001');
    expect(normalizeDoi('https://clinicaltrials.gov/study/nct06972056')).toBeUndefined();
    expect(normalizeDoi('http://example.org/study/12345')).toBeUndefined();

    const risWithCtGovInDo = [
      'TY  - JOUR',
      'TI  - Randomized Double-Blind Clinical Trial of Drug X in Acute Stroke',
      'AB  - Phase 3 randomized trial evaluating safety and efficacy.',
      'DO  - https://clinicaltrials.gov/study/nct06972056',
      'PY  - 2025',
      'DB  - Embase',
      'ER  -'
    ].join('\n');

    const parsed = parseRisContent(risWithCtGovInDo, { fileName: 'embase-nct.ris' });
    expect(parsed.records).toHaveLength(1);
    const rec = parsed.records[0];
    expect(rec.doi).toBeUndefined();
    expect(rec.identifiers.doi).toBeUndefined();
    expect(rec.url).toBe('https://clinicaltrials.gov/study/nct06972056');
    expect(rec.identifiers.registryIds).toContain('NCT06972056');
    expect(rec.recordKind).toBe('trial_registry');
    expect(parsed.registryRecordCount).toBe(1);

    // Dédoublonnage inter-bases via registryIndex sur NCT06972056
    const centralDup = parseRisContent(
      [
        'TY  - JOUR',
        'TI  - Study of Drug X in Acute Stroke (CENTRAL copy)',
        'M3  - Trial Registry Record',
        'AN  - CN-02999999',
        'C3  - CT.gov NCT06972056',
        'PY  - 2025',
        'ER  -'
      ].join('\n')
    );
    const merged = deduplicateAndMergeCorpus(parsed.records, centralDup.records);
    expect(merged.records).toHaveLength(1);
    expect(merged.mergedDuplicatesCount).toBe(1);
    expect(merged.records[0].sources).toEqual(['embase', 'cochrane_central']);
  });

  it('Lot A · déduplique les variantes US/UK (ischaemic/ischemic) et les titres bilingues [...] tout en bloquant Erratum et notices sans année ni auteur', () => {
    // 1. Variantes US/UK : ischaemic/ischemic + randomised/randomized + paediatric/pediatric
    const pubmedUs = makeRecord({
      id: 'pmid:41000001',
      pmid: '41000001',
      identifiers: { pmid: '41000001' },
      sources: ['pubmed'],
      title: 'Randomized multicenter trial in pediatric ischemic stroke management',
      authors: 'Martin P, Dupont J',
      source: 'Stroke',
      pubDate: '2025'
    });
    const embaseUk = makeRecord({
      id: 'embase:99887766',
      pmid: '',
      identifiers: { embaseId: '99887766' },
      sources: ['embase'],
      title: 'Randomised multicentre trial in paediatric ischaemic stroke management',
      authors: 'Martin P.',
      source: 'Stroke (UK)',
      pubDate: '2025'
    });
    // Embase importé en premier, puis PubMed -> survivor.id stable mais métadonnées PubMed promues
    const mergedUsUk = deduplicateAndMergeCorpus([embaseUk], [pubmedUs]);
    expect(mergedUsUk.records).toHaveLength(1);
    expect(mergedUsUk.mergedDuplicatesCount).toBe(1);
    expect(mergedUsUk.records[0].id).toBe('embase:99887766');
    expect(mergedUsUk.records[0].sources).toEqual(['pubmed', 'embase']);
    expect(mergedUsUk.records[0].title).toBe(pubmedUs.title);
    expect(mergedUsUk.records[0].source).toBe('Stroke');

    // 2. Titre bilingue Embase "Titre FR [English title]" vs PubMed "[English title]."
    const pubmedTranslated = makeRecord({
      id: 'pmid:41000002',
      pmid: '41000002',
      identifiers: { pmid: '41000002' },
      sources: ['pubmed'],
      title: '[Multidisciplinary rehabilitation for chronic low back pain in primary care].',
      authors: 'Lefevre A',
      pubDate: '2024'
    });
    const embaseBilingual = makeRecord({
      id: 'embase:99887767',
      pmid: '',
      identifiers: { embaseId: '99887767' },
      sources: ['embase'],
      title: 'Rééducation multidisciplinaire de la lombalgie chronique [Multidisciplinary rehabilitation for chronic low back pain in primary care]',
      authors: 'Lefevre A',
      pubDate: '2024'
    });
    const mergedBilingual = deduplicateAndMergeCorpus([pubmedTranslated], [embaseBilingual]);
    expect(mergedBilingual.records).toHaveLength(1);
    expect(mergedBilingual.mergedDuplicatesCount).toBe(1);

    // 3. Blocage Erratum vs article original (même titre, même année, même auteur)
    const originalArticle = makeRecord({
      id: 'pmid:41000003',
      pmid: '41000003',
      identifiers: { pmid: '41000003' },
      sources: ['pubmed'],
      title: 'Long-term outcomes of thrombectomy in acute ischemic stroke patients',
      authors: 'Bernard L',
      pubDate: '2025',
      publicationTypes: ['Journal Article']
    });
    const erratumNotice = makeRecord({
      id: 'embase:99887768',
      pmid: '',
      identifiers: { embaseId: '99887768' },
      sources: ['embase'],
      title: 'Long-term outcomes of thrombectomy in acute ischemic stroke patients',
      authors: 'Bernard L',
      pubDate: '2025',
      publicationTypes: ['Published Erratum']
    });
    const mergedErratum = deduplicateAndMergeCorpus([originalArticle], [erratumNotice]);
    expect(mergedErratum.records).toHaveLength(2);
    expect(mergedErratum.mergedDuplicatesCount).toBe(0);

    // 4. Non-fusion sans année ni auteur vérifiable (évite les faux positifs)
    const undatedNoAuthorA = makeRecord({
      id: 'fp:undated-a',
      sources: ['embase'],
      title: 'Clinical evaluation of telemonitoring in chronic heart failure patients',
      authors: '',
      pubDate: ''
    });
    const undatedNoAuthorB = makeRecord({
      id: 'fp:undated-b',
      sources: ['other_ris'],
      title: 'Clinical evaluation of telemonitoring in chronic heart failure patients',
      authors: '',
      pubDate: ''
    });
    const mergedUndated = deduplicateAndMergeCorpus([undatedNoAuthorA], [undatedNoAuthorB]);
    expect(mergedUndated.records).toHaveLength(2);
    expect(mergedUndated.mergedDuplicatesCount).toBe(0);
  });
});

function readFixtureText(fileName: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, fileName), 'utf8');
}
