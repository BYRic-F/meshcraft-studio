import { describe, it, expect } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import type { CellObject } from 'write-excel-file/universal-single-thread';
import { buildReadingMatrixRows } from '../../src/services/rayyanAndMatrixService';
import {
  buildReadingMatrixXlsxPayload,
  generateReadingMatrixXlsxArrayBuffer
} from '../../src/services/matrixExcelExport';
import type { ScreenedArticle } from '../../src/services/agentScreener';
import type { Rob2ArticleEvaluation } from '../../src/services/localAiService';

function extractZipEntryUtf8(buffer: ArrayBuffer, targetName: string): string | null {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const decoder = new TextDecoder('utf-8');
  let offset = 0;

  while (offset + 30 <= bytes.length) {
    const signature = view.getUint32(offset, true);
    if (signature !== 0x04034b50) break;
    const compressionMethod = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const fileNameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + fileNameLength));
    const dataStart = nameStart + fileNameLength + extraLength;
    const dataEnd = dataStart + compressedSize;

    if (name === targetName) {
      const slice = bytes.subarray(dataStart, dataEnd);
      if (compressionMethod === 0) return decoder.decode(slice);
      if (compressionMethod === 8) return inflateRawSync(slice).toString('utf8');
      return null;
    }

    offset = dataEnd;
  }

  return null;
}

describe('Export Excel (.xlsx) — Matrice de synthèse Étape 4', () => {
  const baseArticles: ScreenedArticle[] = [
    {
      id: 'pmid:60000001',
      pmid: '60000001',
      identifiers: { pmid: '60000001', doi: '10.1000/obs.1', pmcid: 'PMC1234567' },
      sources: ['pubmed'],
      title: 'Cohort study of PPI exposure and CKD',
      authors: 'Lazarus B, Chen Y',
      source: 'JAMA Intern Med',
      pubDate: '2016',
      abstract: 'Prospective cohort of 10,482 adults evaluating PPI use and incident CKD.',
      meshHeadings: [],
      publicationTypes: ['Observational Study'],
      status: 'included',
      url: 'https://pubmed.ncbi.nlm.nih.gov/60000001/'
    },
    {
      id: 'pmid:60000002',
      pmid: '60000002',
      identifiers: { pmid: '60000002' },
      sources: ['pubmed'],
      title: 'Abstract-only observational report',
      authors: 'Martin P',
      source: 'Nephrol Dial Transplant',
      pubDate: '2024',
      abstract: 'Retrospective analysis without full-text review yet.',
      meshHeadings: [],
      publicationTypes: ['Cohort Studies'],
      status: 'maybe',
      url: 'https://pubmed.ncbi.nlm.nih.gov/60000002/'
    }
  ];

  it('construit 13 colonnes de base sans données extraites et formate les statuts ROBINS-I vs pré-repérage résumé', () => {
    const evaluations: Record<string, Rob2ArticleEvaluation> = {
      'pmid:60000001': {
        recordId: 'pmid:60000001',
        pmid: '60000001',
        tool: 'robins_i',
        sourceType: 'fulltext_pmc',
        studyDesign: 'observational',
        d1: 'high',
        d2: 'low',
        d3: 'low',
        d4: 'low',
        d5: 'moderate',
        overall: 'high',
        robinsI: {
          d1: 'serious',
          d2: 'low',
          d3: 'moderate',
          d4: 'low',
          d5: 'low',
          d6: 'low',
          d7: 'low',
          overall: 'serious'
        },
        justification: 'Facteurs de confusion résiduels sur indication.'
      },
      'pmid:60000002': {
        recordId: 'pmid:60000002',
        pmid: '60000002',
        tool: 'rob2',
        sourceType: 'abstract',
        studyDesign: 'observational',
        d1: 'moderate',
        d2: 'moderate',
        d3: 'moderate',
        d4: 'moderate',
        d5: 'moderate',
        overall: 'moderate',
        justification: 'Pré-repérage résumé.'
      }
    };

    const matrixRows = buildReadingMatrixRows(baseArticles, evaluations, {
      includeMaybe: true,
      locale: 'fr'
    });
    const payload = buildReadingMatrixXlsxPayload(matrixRows, 'fr');

    expect(payload.hasExtractedColumns).toBe(false);
    expect(payload.columns).toHaveLength(13);
    expect(payload.sheetName).toBe('Matrice de synthèse');
    expect(payload.rows).toHaveLength(3); // 1 header + 2 studies

    // Vérifie le style de l'en-tête (gras, fond gris clair, wrap)
    const headerCells = payload.rows[0] as CellObject[];
    expect(headerCells[0].value).toBe('Référence');
    expect(headerCells[0].fontWeight).toBe('bold');
    expect(headerCells[0].backgroundColor).toBe('#F1F5F9');
    expect(headerCells[0].wrap).toBe(true);

    // Ligne 1 : étude ROBINS-I plein texte PMC -> "Sérieux" (et non "Élevé") + détail 7 domaines
    const row1 = payload.rows[1] as CellObject[];
    expect(row1[8].value).toContain('ROBINS-I');
    expect(row1[8].value).toContain('D1:Sérieux');
    expect(row1[8].value).toContain('D7:Faible');
    expect(row1[9].value).toBe('Sérieux');
    expect(row1[10].value).toBe('Texte intégral (PMC XML)');
    expect(row1[11].wrap).toBe(true);

    // Ligne 2 : étude résumé seul -> "En attente (pré-repérage : Modéré)"
    const row2 = payload.rows[2] as CellObject[];
    expect(row2[9].value).toBe('En attente (pré-repérage : Modéré)');
    expect(row2[10].value).toBe('Résumé seul');

    // Vérifie la cohérence des largeurs de colonnes
    expect(payload.columns[0].width).toBeGreaterThanOrEqual(14);
    expect(payload.columns[0].width).toBeLessThanOrEqual(20);
    expect(payload.columns[11].width).toBeGreaterThanOrEqual(35);
  });

  it('ajoute les 8 colonnes cliniques extraites (21 colonnes au total) et génère un binaire .xlsx valide avec en-tête figé', async () => {
    const evaluations: Record<string, Rob2ArticleEvaluation> = {
      'pmid:60000001': {
        recordId: 'pmid:60000001',
        pmid: '60000001',
        tool: 'robins_i',
        sourceType: 'fulltext_pdf',
        studyDesign: 'observational',
        d1: 'high',
        d2: 'low',
        d3: 'low',
        d4: 'low',
        d5: 'low',
        overall: 'high',
        robinsI: {
          d1: 'moderate',
          d2: 'low',
          d3: 'low',
          d4: 'low',
          d5: 'low',
          d6: 'low',
          d7: 'low',
          overall: 'moderate'
        },
        extractedData: {
          sampleSize: 'N = 10 482 (ARIC)',
          populationSetting: 'Adultes en communauté (USA)',
          interventionRegimen: 'IPP (usage courant)',
          comparatorRegimen: 'Non-utilisateurs / Anti-H2',
          followUpDuration: '13,9 ans (médiane)',
          primaryOutcomeResult: 'HR ajusté 1,50 (IC 95 % 1,14–1,96)',
          keyAdverseEvents: 'IRC incidente',
          fundingAndCoi: 'NIH / NIDDK'
        }
      }
    };

    const matrixRows = buildReadingMatrixRows([baseArticles[0]], evaluations, {
      includeMaybe: false,
      locale: 'en'
    });
    const payload = buildReadingMatrixXlsxPayload(matrixRows, 'en');

    expect(payload.hasExtractedColumns).toBe(true);
    expect(payload.columns).toHaveLength(21);
    expect(payload.sheetName).toBe('Synthesis matrix');

    const row1 = payload.rows[1] as CellObject[];
    expect(row1[9].value).toBe('Moderate');
    expect(row1[10].value).toBe('Full-text PDF');
    expect(row1[13].value).toBe('N = 10 482 (ARIC)');
    expect(row1[18].value).toBe('HR ajusté 1,50 (IC 95 % 1,14–1,96)');

    // Génère le véritable fichier .xlsx (archive ZIP OOXML)
    const buffer = await generateReadingMatrixXlsxArrayBuffer(matrixRows, 'en');
    const bytes = new Uint8Array(buffer);
    expect(bytes.byteLength).toBeGreaterThan(2000);
    // Signature magique ZIP : PK\x03\x04
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);

    // Vérifie le XML interne de la feuille : ligne figée (ySplit="1"), autoFilter, styles et sharedStrings
    const sheetXml = extractZipEntryUtf8(buffer, 'xl/worksheets/sheet1.xml');
    expect(sheetXml).not.toBeNull();
    expect(sheetXml).toContain('ySplit="1"');
    expect(sheetXml).toContain('state="frozen"');
    expect(sheetXml).toContain('<autoFilter ref="A1:U2"/>');

    const sharedStringsXml = extractZipEntryUtf8(buffer, 'xl/sharedStrings.xml');
    expect(sharedStringsXml).not.toBeNull();
    expect(sharedStringsXml).toContain('N = 10 482 (ARIC)');
    expect(sharedStringsXml).toContain('Primary outcome result');

    const stylesXml = extractZipEntryUtf8(buffer, 'xl/styles.xml');
    expect(stylesXml).not.toBeNull();
    expect(stylesXml).toContain('wrapText="1"');
    expect(stylesXml).toContain('<b/>');
  });
});
