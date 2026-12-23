/**
 * POST /api/ai/chat
 *
 * Proxy serveur zéro-egress vers OpenAI (`https://api.openai.com/v1/chat/completions`).
 * - Protégé par `functions/api/_middleware.ts` (`status === 'approved'` + CSRF `Origin`).
 * - Fail-closed `503 vault_unavailable` si `VAULT_MASTER_KEY` absente/invalide.
 * - Plafond de payload entrant : 2 Mo (`413 payload_too_large`).
 * - Allowlist stricte du modèle dérivée de `src/config/models.json` (`400 invalid_model`).
 * - Déchiffre la clé `openai` de l'utilisateur connecté depuis `user_secrets` (`422 openai_key_not_configured` si absente).
 * - URL cible strictement codée en dur (zéro SSRF) ; toute erreur upstream est assainie via `redactSecretFromText`.
 */

import modelsConfig from '../../../src/config/models.json';
import { jsonResponse, sha256Hex } from '../../_shared/auth';
import type { Env, PagesFunctionData } from '../../_shared/types';
import {
  VaultDecryptError,
  VaultUnavailableError,
  importVaultMasterKey,
  loadDecryptedUserSecret,
  redactSecretFromText,
  utf8ByteLength
} from '../../_shared/vault';

const OPENAI_CHAT_COMPLETIONS_URL = 'https://api.openai.com/v1/chat/completions';
const MAX_CHAT_BODY_BYTES = 2 * 1024 * 1024; // 2 Mo
const OPENAI_PROXY_TIMEOUT_MS = 90_000;
const ALLOWED_OPENAI_MODELS = new Set<string>(Object.keys(modelsConfig.models));
const ALLOWED_OPENAI_ROLES = new Set<string>(Object.keys(modelsConfig.roles));

interface FinOpsTelemetryLog {
  readonly event: 'openai_finops';
  readonly role: string;
  readonly model: string;
  readonly prompt_tokens: number | null;
  readonly cached_tokens: number | null;
  readonly completion_tokens: number | null;
  readonly reasoning_tokens: number | null;
  readonly latency_ms: number;
  readonly http_status: number;
}

function extractUsageForTelemetry(rawOkJson: string): {
  readonly prompt_tokens: number | null;
  readonly cached_tokens: number | null;
  readonly completion_tokens: number | null;
  readonly reasoning_tokens: number | null;
} {
  try {
    const parsed = JSON.parse(rawOkJson) as {
      usage?: {
        prompt_tokens?: unknown;
        completion_tokens?: unknown;
        prompt_tokens_details?: { cached_tokens?: unknown };
        completion_tokens_details?: { reasoning_tokens?: unknown };
      };
    };
    const u = parsed?.usage;
    if (!u || typeof u !== 'object') {
      return {
        prompt_tokens: null,
        cached_tokens: null,
        completion_tokens: null,
        reasoning_tokens: null
      };
    }
    return {
      prompt_tokens: typeof u.prompt_tokens === 'number' ? u.prompt_tokens : null,
      cached_tokens:
        typeof u.prompt_tokens_details?.cached_tokens === 'number'
          ? u.prompt_tokens_details.cached_tokens
          : 0,
      completion_tokens: typeof u.completion_tokens === 'number' ? u.completion_tokens : null,
      reasoning_tokens:
        typeof u.completion_tokens_details?.reasoning_tokens === 'number'
          ? u.completion_tokens_details.reasoning_tokens
          : 0
    };
  } catch {
    return {
      prompt_tokens: null,
      cached_tokens: null,
      completion_tokens: null,
      reasoning_tokens: null
    };
  }
}

function emitFinOpsTelemetryLog(entry: FinOpsTelemetryLog): void {
  console.info(JSON.stringify(entry));
}

function sanitizeUpstreamErrorPayload(
  rawText: string,
  decryptedKey: string,
  status: number
): { readonly error: { readonly message: string; readonly code?: string; readonly type?: string } } {
  const safeFallbackMsg = `Erreur serveur OpenAI (HTTP ${status}).`;
  if (!rawText.trim()) {
    return { error: { message: safeFallbackMsg } };
  }
  try {
    const parsed = JSON.parse(rawText) as {
      error?: { message?: unknown; code?: unknown; type?: unknown };
    };
    const rawMsg =
      typeof parsed?.error?.message === 'string' && parsed.error.message.trim().length > 0
        ? parsed.error.message
        : safeFallbackMsg;
    const safeMsg = redactSecretFromText(rawMsg, [decryptedKey]).slice(0, 600);
    const safeCode =
      typeof parsed?.error?.code === 'string'
        ? redactSecretFromText(parsed.error.code, [decryptedKey]).slice(0, 100)
        : undefined;
    const safeType =
      typeof parsed?.error?.type === 'string'
        ? redactSecretFromText(parsed.error.type, [decryptedKey]).slice(0, 100)
        : undefined;
    return {
      error: {
        message: safeMsg,
        ...(safeCode ? { code: safeCode } : {}),
        ...(safeType ? { type: safeType } : {})
      }
    };
  } catch {
    const safeText = redactSecretFromText(rawText, [decryptedKey]).slice(0, 400);
    return { error: { message: safeText || safeFallbackMsg } };
  }
}

export const onRequestPost: PagesFunction<Env, string, PagesFunctionData> = async (context) => {
  const user = context.data.user;
  const db = context.env.DB;
  if (!db) {
    return jsonResponse({ error: 'service_unavailable', message: 'Base D1 indisponible.' }, 503);
  }
  if (!user || user.status !== 'approved') {
    return jsonResponse({ error: 'session_invalid', message: 'Authentification requise.' }, 401);
  }

  // Vérification fail-closed de VAULT_MASTER_KEY avant tout traitement
  try {
    await importVaultMasterKey(context.env);
  } catch (err: unknown) {
    if (err instanceof VaultUnavailableError) {
      return jsonResponse(
        { error: 'vault_unavailable', message: 'Le coffre-fort de secrets serveur est indisponible.' },
        503
      );
    }
    throw err;
  }

  // Vérification préalable de Content-Length si présent
  const contentLengthHeader = context.request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const declaredLen = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_CHAT_BODY_BYTES) {
      return jsonResponse(
        { error: 'payload_too_large', message: 'La requête dépasse la limite de 2 Mo.' },
        413
      );
    }
  }

  const rawBodyText = await context.request.text();
  if (utf8ByteLength(rawBodyText) > MAX_CHAT_BODY_BYTES) {
    return jsonResponse(
      { error: 'payload_too_large', message: 'La requête dépasse la limite de 2 Mo.' },
      413
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBodyText) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ error: 'invalid_json', message: 'Corps JSON attendu.' }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'invalid_json', message: 'JSON invalide.' }, 400);
  }

  // Allowlist stricte du modèle déclaré dans src/config/models.json
  const requestedModel = typeof body.model === 'string' ? body.model.trim() : '';
  if (!requestedModel || !ALLOWED_OPENAI_MODELS.has(requestedModel)) {
    return jsonResponse(
      {
        error: 'invalid_model',
        message: 'Le modèle OpenAI demandé ne figure pas dans la liste autorisée.'
      },
      400
    );
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return jsonResponse(
      { error: 'invalid_request', message: 'Le champ messages doit être un tableau non vide.' },
      400
    );
  }

  // Chargement et déchiffrement de la clé OpenAI de l'utilisateur courant
  let decryptedKey = '';
  try {
    const secret = await loadDecryptedUserSecret(db, context.env, user.id, 'openai');
    if (!secret) {
      return jsonResponse(
        {
          error: 'openai_key_not_configured',
          message: 'Clé API OpenAI non configurée pour votre compte.'
        },
        422
      );
    }
    decryptedKey = secret.plaintext;
  } catch (err: unknown) {
    if (err instanceof VaultUnavailableError) {
      return jsonResponse(
        { error: 'vault_unavailable', message: 'Le coffre-fort de secrets serveur est indisponible.' },
        503
      );
    }
    if (err instanceof VaultDecryptError) {
      return jsonResponse(
        {
          error: 'vault_decrypt_failed',
          message: 'Impossible de déchiffrer la clé API OpenAI. Veuillez l’enregistrer à nouveau.'
        },
        503
      );
    }
    throw err;
  }

  // Rôle interne pour télémétrie FinOps uniquement (strictement strippé avant l'envoi OpenAI)
  const requestedRole =
    typeof body.role === 'string' && ALLOWED_OPENAI_ROLES.has(body.role.trim())
      ? body.role.trim()
      : 'unknown';

  // Identifiant utilisateur pseudonymisé stable (zéro PII) pour stabiliser le routage cache OpenAI
  const safetyIdentifier = `u_${(await sha256Hex(user.id)).slice(0, 32)}`;

  // Construction d'un payload sortant strictement filtré (allowlist de champs OpenAI)
  const outboundPayload: Record<string, unknown> = {
    model: requestedModel,
    messages: body.messages,
    safety_identifier: safetyIdentifier
  };
  if (typeof body.max_completion_tokens === 'number' && Number.isFinite(body.max_completion_tokens)) {
    outboundPayload.max_completion_tokens = Math.max(
      1,
      Math.min(32768, Math.floor(body.max_completion_tokens))
    );
  }
  if (body.response_format && typeof body.response_format === 'object') {
    outboundPayload.response_format = body.response_format;
  }
  if (typeof body.reasoning_effort === 'string' && body.reasoning_effort.trim().length > 0) {
    outboundPayload.reasoning_effort = body.reasoning_effort.trim();
  }
  if (typeof body.temperature === 'number' && Number.isFinite(body.temperature)) {
    outboundPayload.temperature = body.temperature;
  }
  if (typeof body.prompt_cache_key === 'string' && body.prompt_cache_key.trim().length > 0) {
    outboundPayload.prompt_cache_key = body.prompt_cache_key.trim().slice(0, 64);
  }
  const wantsStream = body.stream === true;
  if (wantsStream) {
    outboundPayload.stream = true;
  }

  const startedAtMs = Date.now();
  try {
    const upstreamRes = await fetch(OPENAI_CHAT_COMPLETIONS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${decryptedKey}`
      },
      body: JSON.stringify(outboundPayload),
      signal: AbortSignal.timeout(OPENAI_PROXY_TIMEOUT_MS)
    });

    if (upstreamRes.ok) {
      const upstreamContentType = upstreamRes.headers.get('Content-Type') || '';
      if (wantsStream && upstreamContentType.toLowerCase().includes('text/event-stream')) {
        emitFinOpsTelemetryLog({
          event: 'openai_finops',
          role: requestedRole,
          model: requestedModel,
          prompt_tokens: null,
          cached_tokens: null,
          completion_tokens: null,
          reasoning_tokens: null,
          latency_ms: Math.max(0, Date.now() - startedAtMs),
          http_status: upstreamRes.status
        });
        return new Response(upstreamRes.body, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=UTF-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff'
          }
        });
      }

      const okText = await upstreamRes.text();
      const usageMetrics = extractUsageForTelemetry(okText);
      emitFinOpsTelemetryLog({
        event: 'openai_finops',
        role: requestedRole,
        model: requestedModel,
        ...usageMetrics,
        latency_ms: Math.max(0, Date.now() - startedAtMs),
        http_status: upstreamRes.status
      });
      const safeOkText = redactSecretFromText(okText, [decryptedKey]);
      return new Response(safeOkText, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        }
      });
    }

    const errText = await upstreamRes.text().catch(() => '');
    const sanitizedBody = sanitizeUpstreamErrorPayload(errText, decryptedKey, upstreamRes.status);
    const relayedStatus =
      upstreamRes.status === 400 ||
      upstreamRes.status === 401 ||
      upstreamRes.status === 403 ||
      upstreamRes.status === 404 ||
      upstreamRes.status === 410 ||
      upstreamRes.status === 429
        ? upstreamRes.status
        : 502;

    emitFinOpsTelemetryLog({
      event: 'openai_finops',
      role: requestedRole,
      model: requestedModel,
      prompt_tokens: null,
      cached_tokens: null,
      completion_tokens: null,
      reasoning_tokens: null,
      latency_ms: Math.max(0, Date.now() - startedAtMs),
      http_status: relayedStatus
    });

    const extraHeaders: Record<string, string> = {};
    const retryAfter = upstreamRes.headers.get('Retry-After');
    if (relayedStatus === 429 && retryAfter) {
      extraHeaders['Retry-After'] = retryAfter;
    }

    return jsonResponse(sanitizedBody, relayedStatus, extraHeaders);
  } catch (err: unknown) {
    const raw = redactSecretFromText(
      err instanceof Error ? err.message : String(err),
      [decryptedKey]
    ).toLowerCase();
    const isTimeout =
      (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
      raw.includes('timeout') ||
      raw.includes('timed out') ||
      raw.includes('aborted');

    const errorStatus = isTimeout ? 504 : 502;
    emitFinOpsTelemetryLog({
      event: 'openai_finops',
      role: requestedRole,
      model: requestedModel,
      prompt_tokens: null,
      cached_tokens: null,
      completion_tokens: null,
      reasoning_tokens: null,
      latency_ms: Math.max(0, Date.now() - startedAtMs),
      http_status: errorStatus
    });

    return jsonResponse(
      {
        error: {
          code: isTimeout ? 'upstream_timeout' : 'upstream_error',
          message: isTimeout
            ? 'Le serveur OpenAI a mis trop de temps à répondre (délai dépassé).'
            : 'Impossible de joindre le serveur OpenAI.'
        }
      },
      errorStatus
    );
  }
};
