import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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
import {
  saveAiConfig,
  getAiConfig,
  clearAllCredentials,
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL
} from '../../src/services/localAiService';
import type { ScreenedArticle } from '../../src/services/agentScreener';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    }
  };
}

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

  describe('4. CSP public/_headers & Stockage sessionStorage exclusif OpenAI', () => {
    beforeEach(() => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      vi.stubGlobal('localStorage', createMemoryStorage());
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('public/_headers autorise uniquement OpenAI et NCBI Entrez dans connect-src (sans Gemini ni Anthropic)', () => {
      const headersPath = path.resolve(process.cwd(), 'public', '_headers');
      const content = fs.readFileSync(headersPath, 'utf8');
      const connectSrcMatch = content.match(/connect-src\s+([^;\r\n]+)/i);
      expect(connectSrcMatch).not.toBeNull();
      const connectSrc = connectSrcMatch ? connectSrcMatch[1] : '';

      expect(connectSrc).toContain('https://api.openai.com');
      expect(connectSrc).toContain('https://eutils.ncbi.nlm.nih.gov');
      expect(content).not.toContain('generativelanguage.googleapis.com');
      expect(content).not.toContain('api.anthropic.com');
    });

    it('saveAiConfig, getAiConfig et clearAllCredentials utilisent exclusivement sessionStorage (zéro localStorage) et migrent le schéma OpenAI', () => {
      const saved = saveAiConfig({
        provider: 'openai',
        apiKey: '  "sk-proj-test-session-123456"  ',
        fastModel: DEFAULT_FAST_MODEL,
        reasoningModel: DEFAULT_REASONING_MODEL
      });

      expect(saved).toEqual({
        provider: 'openai',
        apiKey: 'sk-proj-test-session-123456',
        fastModel: DEFAULT_FAST_MODEL,
        reasoningModel: DEFAULT_REASONING_MODEL
      });
      expect(sessionStorage.getItem('meshcraft_ai_config')).not.toBeNull();
      expect(localStorage.getItem('meshcraft_ai_config')).toBeNull();

      // Migration silencieuse d'un ancien payload mixte (gpt-4o-mini / gpt-4o retirés -> repli sur les défauts actifs)
      sessionStorage.setItem(
        'meshcraft_ai_config',
        JSON.stringify({
          provider: 'gemini',
          geminiApiKey: 'AIzaSyLegacyIgnoredKey',
          openaiApiKey: 'sk-legacy-migrated-987654',
          openaiBatchModel: 'gpt-4o-mini',
          openaiModel: 'gpt-4o'
        })
      );
      const migrated = getAiConfig();
      expect(migrated).toEqual({
        provider: 'openai',
        apiKey: 'sk-legacy-migrated-987654',
        fastModel: DEFAULT_FAST_MODEL,
        reasoningModel: DEFAULT_REASONING_MODEL
      });

      // Rejet des modèles hors liste blanche -> repli sur les défauts
      sessionStorage.setItem(
        'meshcraft_ai_config',
        JSON.stringify({
          provider: 'openai',
          apiKey: 'sk-valid-key-0001',
          fastModel: 'gemini-flash-lite-latest',
          reasoningModel: 'claude-3-5-sonnet-latest'
        })
      );
      const sanitized = getAiConfig();
      expect(sanitized.fastModel).toBe(DEFAULT_FAST_MODEL);
      expect(sanitized.reasoningModel).toBe(DEFAULT_REASONING_MODEL);

      // Purge complète des credentials
      localStorage.setItem('meshcraft_ai_config', '{"stale":true}');
      const cleared = clearAllCredentials();
      expect(cleared).toEqual({
        provider: 'openai',
        apiKey: '',
        fastModel: DEFAULT_FAST_MODEL,
        reasoningModel: DEFAULT_REASONING_MODEL
      });
      expect(sessionStorage.getItem('meshcraft_ai_config')).toBeNull();
      expect(localStorage.getItem('meshcraft_ai_config')).toBeNull();
    });
  });
});
