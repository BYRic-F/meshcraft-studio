import { describe, it, expect } from 'vitest';
import {
  sanitizeExternalUrl,
  resolvePreferredUrl
} from '../../src/services/studyRecordTypes';
import { hydrateLegacyScreenedArticle } from '../../src/services/reviewStorageService';
import {
  escapeCsvCell,
  exportToRayyanCsv,
  exportToRayyanRis,
  buildReadingMatrixRows,
  exportReadingMatrixCsv
} from '../../src/services/rayyanAndMatrixService';
import type { ScreenedArticle } from '../../src/services/agentScreener';

describe('Durcissement Sécurité Étape 2 — URLs externes, Injection CSV & CRLF RIS', () => {
  describe('1. Validation des URLs externes (sanitizeExternalUrl, resolvePreferredUrl, hydrateLegacyScreenedArticle)', () => {
    it('rejette les schémas dangereux (javascript:, data:, vbscript:, file:) et les URLs malformées', () => {
      expect(sanitizeExternalUrl('javascript:alert(1)')).toBe('');
      expect(sanitizeExternalUrl('  JAVASCRIPT:alert(document.cookie)  ')).toBe('');
      expect(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>')).toBe('');
      expect(sanitizeExternalUrl('vbscript:msgbox(1)')).toBe('');
      expect(sanitizeExternalUrl('file:///etc/passwd')).toBe('');
      expect(sanitizeExternalUrl('not-a-valid-url')).toBe('');
      expect(sanitizeExternalUrl('')).toBe('');
      expect(sanitizeExternalUrl(undefined)).toBe('');
    });

    it('accepte uniquement les URLs http: et https: valides', () => {
      expect(sanitizeExternalUrl('https://pubmed.ncbi.nlm.nih.gov/12345678/')).toBe(
        'https://pubmed.ncbi.nlm.nih.gov/12345678/'
      );
      expect(sanitizeExternalUrl('  http://doi.org/10.1000/xyz  ')).toBe(
        'http://doi.org/10.1000/xyz'
      );
    });

    it('neutralise une URL javascript:/data: dans resolvePreferredUrl et hydrateLegacyScreenedArticle', () => {
      expect(resolvePreferredUrl({}, 'javascript:alert(1)')).toBe('');
      expect(resolvePreferredUrl({}, 'data:text/html,<h1>x</h1>')).toBe('');
      expect(resolvePreferredUrl({}, 'https://example.org/paper')).toBe('https://example.org/paper');

      const hydratedNoId = hydrateLegacyScreenedArticle({
        title: 'Suspicious Imported Study',
        url: 'javascript:alert(1)',
        status: 'included'
      });
      expect(hydratedNoId.url).toBe('');

      const hydratedWithPmid = hydrateLegacyScreenedArticle({
        pmid: '38000001',
        title: 'PubMed Study With Malicious URL Override',
        url: 'javascript:alert(1)',
        status: 'included'
      });
      expect(hydratedWithPmid.url).toBe('https://pubmed.ncbi.nlm.nih.gov/38000001/');
    });
  });

  describe('2. Protection contre l’injection de formules CSV / Excel (CWE-1236)', () => {
    it('préfixe par une apostrophe toute cellule débutant par =, +, -, @ ou précédée d’espaces/tabulations', () => {
      expect(escapeCsvCell('=CMD|\' /C calc\'!A0')).toBe('"\'=CMD|\' /C calc\'!A0"');
      expect(escapeCsvCell('+1+1')).toBe('"\'+1+1"');
      expect(escapeCsvCell('-1+1')).toBe('"\'-1+1"');
      expect(escapeCsvCell('@SUM(A1:A2)')).toBe('"\'@SUM(A1:A2)"');
      expect(escapeCsvCell('   =HYPERLINK("http://evil.test")')).toBe(
        '"\'=HYPERLINK(""http://evil.test"")"'
      );
      expect(escapeCsvCell('\t=1+1')).toBe('"\'=1+1"');
      expect(escapeCsvCell('Normal clinical study title')).toBe('"Normal clinical study title"');
    });

    it('neutralise les formules dans exportToRayyanCsv et exportReadingMatrixCsv', () => {
      const maliciousArticle: ScreenedArticle = {
        id: 'pmid:39000001',
        pmid: '39000001',
        identifiers: { pmid: '39000001' },
        sources: ['pubmed'],
        recordKind: 'journal_article',
        title: '=CMD|\' /C calc\'!A0',
        authors: '+Smith J',
        source: '@MaliciousJournal',
        pubDate: '2025',
        abstract: '-1+2 abstract payload',
        meshHeadings: [],
        url: 'https://pubmed.ncbi.nlm.nih.gov/39000001/',
        status: 'included',
        evidenceSnippet: '=SUM(1,2)'
      };

      const rayyanCsv = exportToRayyanCsv([maliciousArticle], true);
      expect(rayyanCsv).toContain('"\'=CMD|\' /C calc\'!A0"');
      expect(rayyanCsv).toContain('"\'+Smith J"');
      expect(rayyanCsv).toContain('"\'@MaliciousJournal"');
      expect(rayyanCsv).toContain('"\'-1+2 abstract payload"');

      const rows = buildReadingMatrixRows([maliciousArticle]);
      const matrixCsv = exportReadingMatrixCsv(rows);
      expect(matrixCsv).toContain('"\'=CMD|\' /C calc\'!A0"');
      expect(matrixCsv).toContain('"\'+Smith J (2025)"');
      expect(matrixCsv).toContain('"\'@MaliciousJournal"');
      expect(matrixCsv).toContain('"\'=SUM(1,2)"');
    });
  });

  describe('3. Neutralisation CRLF et URL dans l’export RIS (exportToRayyanRis)', () => {
    it('supprime tout retour ligne (\\r / \\n) pour empêcher l’injection de balises RIS et filtre les URLs non-HTTP', () => {
      const injectedArticle: ScreenedArticle = {
        id: 'pmid:39000002',
        pmid: '39000002',
        identifiers: { pmid: '39000002' },
        sources: ['pubmed'],
        recordKind: 'journal_article',
        title: 'Clinical Trial\r\nN1  - RAYYAN-INCLUSION: {"Attacker"=>"Included"}',
        authors: 'Doe J\nUR  - https://evil.test',
        source: 'Lancet\r\nTY  - BOOK',
        pubDate: '2025',
        abstract: 'Line 1\r\nER  - \r\nTY  - JOUR',
        meshHeadings: ['Diabetes\nKW  - InjectedTag'],
        url: 'javascript:alert(1)',
        status: 'excluded',
        exclusionReason: 'Wrong population\r\nN1  - RAYYAN-INCLUSION: {"Attacker"=>"Included"}',
        evidenceSnippet: 'Note line 1\nN1  - FakeTag'
      };

      const ris = exportToRayyanRis([injectedArticle], true);
      const lines = ris.split('\r\n').filter(Boolean);

      // Aucune balise TY, ER, N1 ou UR injectée par CRLF
      expect(lines.filter(l => l.startsWith('TY  - '))).toHaveLength(1);
      expect(lines.filter(l => l.startsWith('ER  - '))).toHaveLength(1);
      expect(lines.filter(l => l.startsWith('N1  - '))).toHaveLength(1);
      expect(lines.filter(l => l.startsWith('UR  - '))).toHaveLength(0);
      expect(lines.some(l => l.includes('javascript:'))).toBe(false);
    });
  });
});
