import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_ERROR_HEADER,
  inspectResponseForAuthInvalidation,
  registerAuthInvalidationListener
} from '../../src/services/authService';
import {
  parseAndValidateReviewJson,
  resolveImportedReviewId,
  sanitizeSearchSettings
} from '../../src/services/reviewStorageService';
import {
  broadcastCrossTabEvent,
  getCurrentTabInstanceId,
  subscribeCrossTabEvents,
  type CrossTabSyncEvent
} from '../../src/services/crossTabSync';
import {
  callOpenAiStructured,
  DEFAULT_FAST_MODEL,
  OpenAiAuthError
} from '../../src/services/openAiClient';
import {
  resetHetopCircuitBreaker,
  searchHetopMesh
} from '../../src/services/hetopService';
import type { PipelineSettings } from '../../src/services/multiAgentWorkflow';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetHetopCircuitBreaker();
});

describe('Lot 2 Pré-testeurs — Bus d invalidation auth, JSON strict, anti-collision, no-fallback & cross-tab', () => {
  describe('1. Angle mort #1 : bus de révocation applicatif vs 401 upstream OpenAI / HeTOP', () => {
    it('déclenche le listener uniquement lorsque X-MeSHcraft-Auth-Error est présent et ignore les 401 tiers sans cet en-tête', () => {
      const received: string[] = [];
      const unsubscribe = registerAuthInvalidationListener((code) => {
        received.push(code);
      });

      try {
        // 401 upstream tiers (ex. clé OpenAI ou HeTOP invalide) : AUCUN header X-MeSHcraft-Auth-Error
        const upstreamOpenAi401 = new Response(
          JSON.stringify({ error: { message: 'Incorrect API key provided' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
        expect(inspectResponseForAuthInvalidation(upstreamOpenAi401)).toBeNull();
        expect(received).toEqual([]);

        // 403 générique tiers sans header applicatif -> ignoré
        const upstream403 = new Response('Forbidden', { status: 403 });
        expect(inspectResponseForAuthInvalidation(upstream403)).toBeNull();
        expect(received).toEqual([]);

        // Codes applicatifs officiels -> déclenchement garanti
        for (const code of ['session_invalid', 'account_pending', 'account_rejected', 'account_revoked']) {
          const appRes = new Response(JSON.stringify({ error: code }), {
            status: code === 'session_invalid' ? 401 : 403,
            headers: {
              'Content-Type': 'application/json',
              [AUTH_ERROR_HEADER]: code
            }
          });
          expect(inspectResponseForAuthInvalidation(appRes)).toBe(code);
        }
        expect(received).toEqual([
          'session_invalid',
          'account_pending',
          'account_rejected',
          'account_revoked'
        ]);
      } finally {
        unsubscribe();
      }
    });

    it('un 401 upstream OpenAI ou HeTOP ne déclenche jamais l invalidation de session applicative', async () => {
      const invalidationCodes: string[] = [];
      const unsubscribe = registerAuthInvalidationListener((code) => {
        invalidationCodes.push(code);
      });

      try {
        // 1. OpenAI proxy renvoie 401 (clé OpenAI invalide côté utilisateur, SANS X-MeSHcraft-Auth-Error)
        vi.stubGlobal(
          'fetch',
          vi.fn(async () =>
            new Response(
              JSON.stringify({ error: { message: 'Incorrect API key provided' } }),
              { status: 401, headers: { 'Content-Type': 'application/json' } }
            )
          )
        );
        await expect(
          callOpenAiStructured({
            model: DEFAULT_FAST_MODEL,
            systemPrompt: 'sys',
            userPrompt: 'usr',
            jsonSchema: {
              name: 'test_schema',
              schema: { type: 'object', properties: {}, required: [], additionalProperties: false }
            }
          })
        ).rejects.toBeInstanceOf(OpenAiAuthError);
        expect(invalidationCodes).toEqual([]);

        // 2. HeTOP proxy renvoie 401 (identifiants HeTOP invalides, SANS X-MeSHcraft-Auth-Error)
        const hetopResult = await searchHetopMesh('diabète');
        expect(hetopResult).toBeNull();
        expect(invalidationCodes).toEqual([]);

        // 3. Par contraste, si le middleware renvoie 401 + X-MeSHcraft-Auth-Error: session_invalid -> déclenché !
        vi.stubGlobal(
          'fetch',
          vi.fn(async () =>
            new Response(JSON.stringify({ error: 'session_invalid' }), {
              status: 401,
              headers: {
                'Content-Type': 'application/json',
                [AUTH_ERROR_HEADER]: 'session_invalid'
              }
            })
          )
        );
        await expect(
          callOpenAiStructured({
            model: DEFAULT_FAST_MODEL,
            systemPrompt: 'sys',
            userPrompt: 'usr',
            jsonSchema: {
              name: 'test_schema',
              schema: { type: 'object', properties: {}, required: [], additionalProperties: false }
            }
          })
        ).rejects.toThrow();
        expect(invalidationCodes).toContain('session_invalid');
      } finally {
        unsubscribe();
      }
    });
  });

  describe('2. P0-6 : validation stricte JSON & sanitisation searchSettings avant toute persistance', () => {
    const baseValidPayload = () => ({
      schemaVersion: 2,
      id: 'rev-valid-1',
      title: 'Revue valide',
      wizardStep: 2,
      picoInputs: { p: 'Adultes', i: 'Metformine', c: 'Placebo', o: 'HbA1c', not: '' },
      screenedArticles: [],
      robEvaluations: {},
      searchSettings: { strategy: 'balanced', filters: ['humans_cochrane'] },
      resultData: {
        pubmedQuery: '("Diabetes Mellitus"[Mesh])',
        embaseQuery: "('diabetes mellitus'/exp)",
        cochraneQuery: '([mh "Diabetes Mellitus"])',
        mappedBlocks: [
          {
            picoType: 'P',
            originalText: 'Adultes diabétiques',
            descriptor: 'Diabetes Mellitus',
            meshId: 'D003920',
            descriptors: [{ descriptor: 'Diabetes Mellitus', meshId: 'D003920' }],
            entryTerms: ['diabetes mellitus']
          }
        ]
      }
    });

    it('rejette mappedBlocks=[null], mappedBlocks=[{}], embaseQuery/critiqueReport/filters corrompus', () => {
      // 1. mappedBlocks: [null]
      const nullBlock = baseValidPayload();
      (nullBlock.resultData.mappedBlocks as unknown[]) = [null];
      expect(parseAndValidateReviewJson(JSON.stringify(nullBlock)).ok).toBe(false);

      // 2. mappedBlocks: [{}]
      const emptyBlock = baseValidPayload();
      (emptyBlock.resultData.mappedBlocks as unknown[]) = [{}];
      expect(parseAndValidateReviewJson(JSON.stringify(emptyBlock)).ok).toBe(false);

      // 3. structuredAxis malformé (groups non tableau)
      const badAxis = baseValidPayload();
      (badAxis.resultData.mappedBlocks[0] as Record<string, unknown>).structuredAxis = {
        picoType: 'P',
        groups: 'invalid'
      };
      expect(parseAndValidateReviewJson(JSON.stringify(badAxis)).ok).toBe(false);

      // 4. embaseQuery non string
      const badEmbase = baseValidPayload();
      (badEmbase.resultData as Record<string, unknown>).embaseQuery = 42;
      expect(parseAndValidateReviewJson(JSON.stringify(badEmbase)).ok).toBe(false);

      // 5. critiqueReport non objet
      const badCritique = baseValidPayload();
      (badCritique.resultData as Record<string, unknown>).critiqueReport = 'corrupted';
      expect(parseAndValidateReviewJson(JSON.stringify(badCritique)).ok).toBe(false);

      // 6. searchSettings.filters: 123 (non tableau)
      const badFilters = baseValidPayload();
      (badFilters.searchSettings as Record<string, unknown>).filters = 123;
      expect(parseAndValidateReviewJson(JSON.stringify(badFilters)).ok).toBe(false);

      // 7. sanitizeSearchSettings résiste sans lever d'exception même sur entrée corrompue
      const sanitized = sanitizeSearchSettings({
        strategy: 'balanced',
        filters: 123,
        qualifiers: 'bad'
      } as unknown as PipelineSettings);
      expect(sanitized.filters).toBeUndefined();
      expect(sanitized.qualifiers).toBeUndefined();

      // 8. Payload valide passe
      expect(parseAndValidateReviewJson(JSON.stringify(baseValidPayload())).ok).toBe(true);
    });
  });

  describe('3. P0-5 : anti-collision d identifiant à l import JSON', () => {
    it('conserve l ID s il est libre et génère un nouvel ID unique avec wasRenamed=true sur collision', () => {
      const noCollision = resolveImportedReviewId('rev-new', ['rev-1', 'rev-2'], 1_700_000_000_000);
      expect(noCollision).toEqual({ id: 'rev-new', wasRenamed: false });

      const withCollision = resolveImportedReviewId('rev-1', ['rev-1', 'rev-2'], 1_700_000_000_000);
      expect(withCollision.wasRenamed).toBe(true);
      expect(withCollision.id).not.toBe('rev-1');
      expect(withCollision.id).not.toBe('rev-2');
      expect(withCollision.id.startsWith('rev-1700000000000-')).toBe(true);
    });
  });

  describe('4. P0-4 & P0-2 : garde-fous statiques App.tsx / AuthGate.tsx / main.tsx', () => {
    it('garantit l absence du fallback ?? snapshot dans App.tsx, la présence de key={user.id} dans AuthGate.tsx et RootErrorBoundary dans main.tsx', () => {
      const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src', 'App.tsx'), 'utf8');
      const authGateSource = fs.readFileSync(
        path.resolve(process.cwd(), 'src', 'components', 'AuthGate.tsx'),
        'utf8'
      );
      const mainSource = fs.readFileSync(path.resolve(process.cwd(), 'src', 'main.tsx'), 'utf8');

      expect(appSource).not.toContain('await adapter.getReview(snapshot.id)) ?? snapshot');
      expect(authGateSource).toContain('<Fragment key={user.id}>');
      expect(mainSource).toContain('<RootErrorBoundary>');
    });
  });

  describe('5. P0-2 & P1-2 : bus BroadcastChannel inter-onglets', () => {
    it('transmet auth_changed et review_saved aux autres onglets tout en ignorant ses propres messages', () => {
      const listeners = new Set<(ev: MessageEvent) => void>();
      class FakeBroadcastChannel {
        onmessage: ((ev: MessageEvent) => void) | null = null;
        private readonly wrapper = (ev: MessageEvent) => {
          this.onmessage?.(ev);
        };
        constructor(_name: string) {
          listeners.add(this.wrapper);
        }
        postMessage(data: unknown) {
          for (const fn of listeners) {
            fn({ data } as MessageEvent);
          }
        }
        close() {
          listeners.delete(this.wrapper);
        }
      }

      vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);

      const received: CrossTabSyncEvent[] = [];
      const unsubscribe = subscribeCrossTabEvents((ev) => {
        received.push(ev);
      });

      try {
        // Message émis par le même onglet -> ignoré
        broadcastCrossTabEvent({ type: 'auth_changed', userId: 'u-1', reason: 'login' });
        expect(received).toHaveLength(0);

        // Message émis par un autre onglet -> bien reçu
        const otherTabCh = new FakeBroadcastChannel('meshcraft_sync_v1');
        otherTabCh.postMessage({
          type: 'review_saved',
          userId: 'u-1',
          reviewId: '__active_draft__',
          updatedAt: 123456,
          senderTabId: `${getCurrentTabInstanceId()}_other`,
          ts: Date.now()
        });
        otherTabCh.close();

        expect(received).toHaveLength(1);
        expect(received[0]).toMatchObject({
          type: 'review_saved',
          userId: 'u-1',
          reviewId: '__active_draft__'
        });
      } finally {
        unsubscribe();
      }
    });
  });
});
