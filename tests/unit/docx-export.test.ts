import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  generateMethodsReportDocxBytes,
  generateProsperoGuideDocxBytes,
  generateReadingMatrixDocxBytes
} from '../../src/services/docxExportService';
import { buildDeterministicProsperoData } from '../../src/services/prosperoService';
import { buildPrismaReportDocument } from '../../src/services/prismaReport';
import { buildReadingMatrixRows } from '../../src/services/rayyanAndMatrixService';
import { getRoleModelConfig } from '../../src/services/modelRegistry';
import type { ScreenedArticle } from '../../src/services/agentScreener';
import type { Rob2ArticleEvaluation } from '../../src/services/localAiService';

/**
 * Lecteur ZIP minimal pur Node (`node:zlib`) via Central Directory pour extraire les entrées
 * OOXML d'un fichier `.docx` sans aucune dépendance externe.
 */
function extractZipEntryUtf8(zipBytes: Uint8Array, entryName: string): string | null {
  const buf = Buffer.from(zipBytes);
  // Signature PK\x03\x04 en début d'archive
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) {
    return null;
  }

  // Recherche de l'End of Central Directory (0x06054b50) depuis la fin
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const compressionMethod = buf.readUInt16LE(cdOffset + 10);
    const compressedSize = buf.readUInt32LE(cdOffset + 20);
    const nameLength = buf.readUInt16LE(cdOffset + 28);
    const extraLength = buf.readUInt16LE(cdOffset + 30);
    const commentLength = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLength).toString('utf8');

    if (name === entryName) {
      const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const compressedData = buf.subarray(dataStart, dataStart + compressedSize);
      if (compressionMethod === 0) {
        return compressedData.toString('utf8');
      }
      if (compressionMethod === 8) {
        return inflateRawSync(compressedData).toString('utf8');
      }
      throw new Error(`Unsupported ZIP compression method: ${compressionMethod}`);
    }

    cdOffset += 46 + nameLength + extraLength + commentLength;
  }

  return null;
}

describe('Exports Word natifs (.docx) — PROSPERO, Chapitre Méthodes PRISMA 2020 & Matrice (FR / EN)', () => {
  const rctIncluded: ScreenedArticle = {
    id: 'pmid:1001',
    pmid: '1001',
    title: 'Empagliflozin in Chronic Heart Failure Trial',
    authors: 'Smith J, Doe A',
    journal: 'NEJM',
    pubDate: '2025',
    abstract: 'Double-blind randomized controlled trial evaluating empagliflozin vs placebo.',
    status: 'included',
    studyDesign: 'rct'
  };

  const obsIncluded: ScreenedArticle = {
    id: 'pmid:1002',
    pmid: '1002',
    title: 'Real-world cohort of SGLT2 inhibitors',
    authors: 'Lazarus B, Martin P',
    journal: 'JAMA Intern Med',
    pubDate: '2024',
    abstract: 'Prospective observational cohort of 12,000 patients.',
    status: 'included',
    studyDesign: 'observational'
  };

  const maybeArticle: ScreenedArticle = {
    id: 'pmid:1003',
    pmid: '1003',
    title: 'MaybeStudyOnly2024 Unconfirmed Eligibility',
    authors: 'PendingAuthor Z',
    journal: 'BMJ Open',
    pubDate: '2024',
    abstract: 'Abstract insufficient for full adjudication.',
    status: 'maybe',
    studyDesign: 'rct'
  };

  const robEvaluations: Record<string, Rob2ArticleEvaluation> = {
    'pmid:1001': {
      recordId: 'pmid:1001',
      pmid: '1001',
      tool: 'rob2',
      sourceType: 'fulltext_pdf',
      studyDesign: 'rct',
      d1: 'low',
      d2: 'low',
      d3: 'moderate',
      d4: 'low',
      d5: 'low',
      overall: 'moderate',
      extractedData: {
        sampleSize: 'N = 3,730',
        primaryOutcomeResult: 'HR 0.75 (95% CI 0.65-0.86)',
        pages: { sampleSize: 4, primaryOutcomeResult: 6 }
      }
    },
    'pmid:1002': {
      recordId: 'pmid:1002',
      pmid: '1002',
      tool: 'robins_i',
      sourceType: 'fulltext_pmc',
      studyDesign: 'observational',
      d1: 'high',
      d2: 'moderate',
      d3: 'low',
      d4: 'low',
      d5: 'moderate',
      overall: 'high',
      robinsI: {
        d1: 'serious',
        d2: 'moderate',
        d3: 'low',
        d4: 'low',
        d5: 'moderate',
        d6: 'low',
        d7: 'low',
        overall: 'serious'
      },
      extractedData: {
        sampleSize: 'N = 12,000',
        followUpDuration: 'Median 3.2 years',
        sectionLabels: { sampleSize: 'Results' }
      }
    }
  };

  it('génère un fichier PROSPERO .docx valide (ZIP PK + word/document.xml) contenant les 12 sections', async () => {
    const deterministic = buildDeterministicProsperoData({
      picoInputs: {
        p: 'Adultes insuffisants cardiaques',
        i: 'Inhibiteurs de SGLT2',
        c: 'Placebo',
        o: 'Hospitalisation pour insuffisance cardiaque'
      },
      mappedBlocks: [
        {
          picoType: 'P',
          originalText: 'Adultes insuffisants cardiaques',
          descriptor: 'Heart Failure',
          meshId: 'D006333',
          descriptors: [{ descriptor: 'Heart Failure', meshId: 'D006333', noExp: false, isMajor: false }],
          entryTerms: ['heart failure']
        }
      ],
      pubmedQuery: '("Heart Failure"[Mesh])',
      embaseQuery: "('heart failure'/exp)",
      cochraneQuery: '[mh "Heart Failure"]',
      reviewProgress: { corpusLoadedCount: 100, totalScreened: 50, robEvaluatedCount: 2 }
    });

    const bytes = await generateProsperoGuideDocxBytes(deterministic, null);
    expect(bytes[0]).toBe(0x50); // P
    expect(bytes[1]).toBe(0x4b); // K
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);

    const xml = extractZipEntryUtf8(bytes, 'word/document.xml');
    expect(xml).not.toBeNull();
    for (let s = 1; s <= 12; s += 1) {
      expect(xml).toContain(`Section ${s} -`);
    }
    expect(xml).toContain('Heart Failure');
    expect(xml).toContain('PROSPERO 2025/2026 Registration Guide');
  });

  it('génère le Chapitre Méthodes PRISMA 2020 .docx en FR et EN (sections A–F, modèles models.json, paysage annexe, RoB 2 / ROBINS-I, verrouillage incluses uniquement)', async () => {
    const stats = {
      identifiedTotal: 240,
      pubmedCount: 180,
      embaseCount: 40,
      cochraneCount: 20,
      cochraneCentralCount: 20,
      registersCount: 12,
      duplicatesRemoved: 30,
      screened: 210,
      excludedScreening: 200,
      fullTextAssessed: 10,
      pendingFullText: 1,
      excludedFullText: 8,
      includedFinal: 2
    };
    const pico = {
      p: 'Adultes insuffisants cardiaques',
      i: 'Inhibiteurs de SGLT2',
      c: 'Placebo',
      o: 'Hospitalisation pour insuffisance cardiaque'
    };

    const expectedModels = Array.from(
      new Set([
        getRoleModelConfig('extract_pico').primary,
        getRoleModelConfig('audit_press').primary,
        getRoleModelConfig('screen_batch').primary,
        getRoleModelConfig('rob_fulltext').primary,
        getRoleModelConfig('extract_study_data').primary
      ])
    );

    // Passe volontairement une liste mixte (included + maybe) pour vérifier le verrouillage strict included-only
    const mixedRowsFr = buildReadingMatrixRows(
      [rctIncluded, obsIncluded, maybeArticle],
      robEvaluations,
      { includeMaybe: true, locale: 'fr' }
    );
    const reportDocFr = buildPrismaReportDocument('("Heart Failure"[Mesh])', stats, {
      pico,
      embaseQuery: "('heart failure'/exp)",
      cochraneQuery: '[mh "Heart Failure"]',
      locale: 'fr',
      robEvaluations,
      includedRecordKeys: ['pmid:1001', 'pmid:1002']
    });

    const bytesFr = await generateMethodsReportDocxBytes(reportDocFr, mixedRowsFr, 'fr');
    expect(bytesFr[0]).toBe(0x50);
    expect(bytesFr[1]).toBe(0x4b);
    const xmlFr = extractZipEntryUtf8(bytesFr, 'word/document.xml')!;
    expect(xmlFr).toBeTruthy();
    expect(xmlFr).toContain('A. CADRAGE ET QUESTION DE RECHERCHE CLINIQUE');
    expect(xmlFr).toContain('B. CRITÈRES D');
    expect(xmlFr).toContain('C. STRATÉGIE DE RECHERCHE DOCUMENTAIRE');
    expect(xmlFr).toContain('D. PROCESSUS DE SÉLECTION');
    expect(xmlFr).toContain('E. ÉVALUATION DU RISQUE DE BIAIS');
    expect(xmlFr).toContain('ICMJE / PRISMA-trAIce');
    expect(xmlFr).toContain('&quot;Heart Failure&quot;[Mesh]');
    expect(xmlFr).toContain('&apos;heart failure&apos;/exp');
    expect(xmlFr).toContain('[mh &quot;Heart Failure&quot;]');
    for (const modelId of expectedModels) {
      expect(xmlFr).toContain(modelId);
    }
    expect(xmlFr).toContain('<w:tbl>');
    expect(xmlFr).toContain('w:w="16838" w:h="11906" w:orient="landscape"');
    expect(xmlFr).toContain('RoB 2 D1:Faible / D2:Faible / D3:Modéré / D4:Faible / D5:Faible');
    expect(xmlFr).toContain('ROBINS-I D1:Sérieux / D2:Modéré / D3:Faible / D4:Faible / D5:Modéré / D6:Faible / D7:Faible');
    expect(xmlFr).toContain('Smith J');
    expect(xmlFr).toContain('Lazarus B');
    // Verrouillage strict : l'étude `maybe` ne doit JAMAIS figurer dans l'annexe du Chapitre Méthodes
    expect(xmlFr).not.toContain('MaybeStudyOnly2024');
    expect(xmlFr).not.toContain('PendingAuthor Z');

    // Version EN
    const mixedRowsEn = buildReadingMatrixRows(
      [rctIncluded, obsIncluded, maybeArticle],
      robEvaluations,
      { includeMaybe: true, locale: 'en' }
    );
    const reportDocEn = buildPrismaReportDocument('("Heart Failure"[Mesh])', stats, {
      pico,
      embaseQuery: "('heart failure'/exp)",
      cochraneQuery: '[mh "Heart Failure"]',
      locale: 'en',
      robEvaluations,
      includedRecordKeys: ['pmid:1001', 'pmid:1002']
    });
    const bytesEn = await generateMethodsReportDocxBytes(reportDocEn, mixedRowsEn, 'en');
    const xmlEn = extractZipEntryUtf8(bytesEn, 'word/document.xml')!;
    expect(xmlEn).toContain('A. CLINICAL FRAMING AND RESEARCH QUESTION');
    expect(xmlEn).toContain('F. ARTIFICIAL INTELLIGENCE DISCLOSURE (ICMJE / PRISMA-trAIce)');
    expect(xmlEn).toContain('APPENDIX — INCLUDED STUDIES SYNTHESIS MATRIX (n = 2)');
    expect(xmlEn).toContain('RoB 2 D1:Low / D2:Low / D3:Moderate / D4:Low / D5:Low');
    expect(xmlEn).toContain('ROBINS-I D1:Serious / D2:Moderate / D3:Low / D4:Low / D5:Moderate / D6:Low / D7:Low');
    expect(xmlEn).toContain('w:orient="landscape"');
    expect(xmlEn).not.toContain('MaybeStudyOnly2024');
  });

  it('génère la Matrice de synthèse .docx en paysage (FR et EN) avec données extraites plein texte et respect du périmètre actif', async () => {
    const rowsFr = buildReadingMatrixRows(
      [rctIncluded, obsIncluded, maybeArticle],
      robEvaluations,
      { includeMaybe: true, locale: 'fr' }
    );
    const bytesFr = await generateReadingMatrixDocxBytes(rowsFr, 'fr', { includeMaybe: true });
    expect(bytesFr[0]).toBe(0x50);
    expect(bytesFr[1]).toBe(0x4b);

    const xmlFr = extractZipEntryUtf8(bytesFr, 'word/document.xml')!;
    expect(xmlFr).toContain('w:w="16838" w:h="11906" w:orient="landscape"');
    expect(xmlFr).toContain('<w:tbl>');
    expect(xmlFr).toContain('<w:tblHeader/>');
    expect(xmlFr).toContain('Données cliniques extraites (Texte intégral)');
    expect(xmlFr).toContain('N = 3,730 (p. 4)');
    expect(xmlFr).toContain('HR 0.75 (95% CI 0.65-0.86) (p. 6)');
    expect(xmlFr).toContain('N = 12,000 (Results)');
    expect(xmlFr).toContain('RoB 2 D1:Faible');
    expect(xmlFr).toContain('ROBINS-I D1:Sérieux');
    // Quand le périmètre actif inclut Maybe, l'étude Maybe est bien présente dans la matrice
    expect(xmlFr).toContain('MaybeStudyOnly2024');

    const rowsEn = buildReadingMatrixRows([rctIncluded], robEvaluations, {
      includeMaybe: false,
      locale: 'en'
    });
    const bytesEn = await generateReadingMatrixDocxBytes(rowsEn, 'en', { includeMaybe: false });
    const xmlEn = extractZipEntryUtf8(bytesEn, 'word/document.xml')!;
    expect(xmlEn).toContain('w:orient="landscape"');
    expect(xmlEn).toContain('Extracted clinical data (Full text)');
    expect(xmlEn).toContain('Active scope: Included studies only');
    expect(xmlEn).toContain('RoB 2 D1:Low');
  });
});
