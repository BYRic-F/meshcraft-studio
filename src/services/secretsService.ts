/**
 * Service client pour le coffre-fort de secrets serveur (`/api/secrets/*`).
 *
 * Règle zéro-egress :
 * - Ne stocke JAMAIS aucune clé API ou mot de passe dans `localStorage`, `sessionStorage`,
 *   IndexedDB ou en mémoire applicative globale.
 * - Maintient uniquement en mémoire les métadonnées non sensibles retournées par le serveur
 *   (`configured`, `hint` masqué, `updatedAt`).
 * - Inspecte `X-MeSHcraft-Auth-Error` sur chaque réponse `/api/secrets/*`.
 */

import { inspectResponseForAuthInvalidation } from './authService';

export type SecretProvider = 'openai' | 'hetop' | 'ncbi';

export interface SecretProviderStatus {
  readonly configured: boolean;
  readonly isValidated: boolean;
  readonly validatedAt: string | null;
  readonly hint: string | null;
  readonly updatedAt: number | null;
}

export interface SecretsStatusMap {
  readonly openai: SecretProviderStatus;
  readonly hetop: SecretProviderStatus;
  readonly ncbi: SecretProviderStatus;
}

export interface InitialSetupValidationParams {
  readonly openaiKeyInput: string;
  readonly ncbiKeyInput: string;
  readonly hetopUserInput: string;
  readonly hetopPassInput: string;
  readonly saveOpenAi: (apiKey: string) => Promise<unknown>;
  readonly saveNcbi: (apiKey: string) => Promise<unknown>;
  readonly saveHetop: (username: string, password: string) => Promise<unknown>;
  readonly testOpenAi: () => Promise<{ readonly ok: boolean; readonly message: string }>;
  readonly testNcbi: () => Promise<{ readonly ok: boolean; readonly message: string }>;
  readonly testHetop: () => Promise<{ readonly ok: boolean; readonly message: string }>;
  readonly onSavedProvider?: (provider: SecretProvider) => void;
  readonly onTestingChange?: (provider: SecretProvider, testing: boolean) => void;
}

export interface InitialSetupValidationResult {
  readonly allPassed: boolean;
  readonly failedProviders: readonly SecretProvider[];
  readonly openai: { readonly ok: boolean; readonly message: string };
  readonly ncbi: { readonly ok: boolean; readonly message: string };
  readonly hetop: { readonly ok: boolean; readonly message: string };
}

export interface SecretTestResult {
  readonly ok: boolean;
  readonly code?: 'invalid_key' | 'rate_limited' | 'upstream_error' | 'not_configured';
  readonly latencyMs?: number;
  readonly httpStatus?: number;
  readonly message: string;
}

export interface SaveOpenAiSecretPayload {
  readonly apiKey: string;
}

export interface SaveHetopSecretPayload {
  readonly username: string;
  readonly password: string;
}

export type SaveSecretPayload = SaveOpenAiSecretPayload | SaveHetopSecretPayload;

export interface TestSecretPayload {
  readonly apiKey?: string;
  readonly username?: string;
  readonly password?: string;
}

const EMPTY_PROVIDER_STATUS: SecretProviderStatus = {
  configured: false,
  isValidated: false,
  validatedAt: null,
  hint: null,
  updatedAt: null
};

const DEFAULT_SECRETS_STATUS: SecretsStatusMap = {
  openai: { ...EMPTY_PROVIDER_STATUS },
  hetop: { ...EMPTY_PROVIDER_STATUS },
  ncbi: { ...EMPTY_PROVIDER_STATUS }
};

const LEGACY_CLIENT_SECRET_KEYS: readonly string[] = [
  'meshcraft_ai_config',
  'meshcraft_hetop_creds',
  'meshcraft_ncbi_api_key'
];

type SecretsStatusListener = (status: SecretsStatusMap) => void;

let cachedSecretsStatus: SecretsStatusMap = {
  openai: { ...EMPTY_PROVIDER_STATUS },
  hetop: { ...EMPTY_PROVIDER_STATUS },
  ncbi: { ...EMPTY_PROVIDER_STATUS }
};
let hasLoadedServerStatus = false;
const statusListeners = new Set<SecretsStatusListener>();

function notifyListeners(): void {
  const snapshot = getCachedSecretsStatus();
  for (const listener of statusListeners) {
    listener(snapshot);
  }
}

export function subscribeSecretsStatus(listener: SecretsStatusListener): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export function getCachedSecretsStatus(): SecretsStatusMap {
  return {
    openai: { ...cachedSecretsStatus.openai },
    hetop: { ...cachedSecretsStatus.hetop },
    ncbi: { ...cachedSecretsStatus.ncbi }
  };
}

export function hasLoadedServerSecretsStatus(): boolean {
  return hasLoadedServerStatus;
}

export function isOpenAiSecretConfigured(): boolean {
  return cachedSecretsStatus.openai.configured;
}

export function isHetopSecretConfigured(): boolean {
  return cachedSecretsStatus.hetop.configured;
}

export function isNcbiSecretConfigured(): boolean {
  return cachedSecretsStatus.ncbi.configured;
}

export const MASKED_SECRET_BULLETS = '••••••••••••••••';

/**
 * Construit un placeholder purement visuel (jamais placé dans `value`)
 * pour un secret déjà enregistré dans le coffre serveur :
 * - avec suffixe masqué (`••••8409` → `••••••••••••8409`, `••••e.fr` → `••••••••••••e.fr`),
 * - sans suffixe (`null` ou `••••` → `••••••••••••••••`).
 */
export function buildMaskedSecretPlaceholder(hint?: string | null): string {
  const suffix = (hint ?? '').replace(/^•+/u, '').trim();
  if (!suffix) return MASKED_SECRET_BULLETS;
  return `••••••••••••${suffix}`;
}

/**
 * Retourne `true` uniquement lorsque les 3 clés requises (OpenAI, NCBI PubMed, HeTOP)
 * sont présentes ET ont été validées côté serveur (`isValidated === true`).
 */
export function areAllRequiredSecretsValidated(status: SecretsStatusMap | null): boolean {
  if (!status) return false;
  return (
    status.openai.configured &&
    status.openai.isValidated &&
    status.ncbi.configured &&
    status.ncbi.isValidated &&
    status.hetop.configured &&
    status.hetop.isValidated
  );
}

/**
 * Orchestre le clic sur « Valider » de l'écran Configuration initiale :
 * 1. Enregistre les clés saisies/modifiées.
 * 2. Lance les tests de connexion sur les 3 fournisseurs (OpenAI, NCBI, HeTOP) avec suivi de chargement par clé.
 * 3. N'autorise l'entrée (`allPassed === true`) que si les 3 tests passent au vert.
 */
export async function runInitialSetupValidation(
  params: InitialSetupValidationParams
): Promise<InitialSetupValidationResult> {
  const trimmedOpenAi = params.openaiKeyInput.trim();
  if (trimmedOpenAi) {
    await params.saveOpenAi(trimmedOpenAi);
    params.onSavedProvider?.('openai');
  }

  const trimmedNcbi = params.ncbiKeyInput.trim();
  if (trimmedNcbi) {
    await params.saveNcbi(trimmedNcbi);
    params.onSavedProvider?.('ncbi');
  }

  const trimmedHetopUser = params.hetopUserInput.trim();
  const trimmedHetopPass = params.hetopPassInput.trim();
  if (trimmedHetopUser && trimmedHetopPass) {
    await params.saveHetop(trimmedHetopUser, trimmedHetopPass);
    params.onSavedProvider?.('hetop');
  }

  const runProviderTest = async (
    provider: SecretProvider,
    fn: () => Promise<{ readonly ok: boolean; readonly message: string }>
  ): Promise<{ readonly ok: boolean; readonly message: string }> => {
    params.onTestingChange?.(provider, true);
    try {
      return await fn();
    } catch (err: unknown) {
      return {
        ok: false,
        message: err instanceof Error && err.message ? err.message : 'Échec du test de connexion.'
      };
    } finally {
      params.onTestingChange?.(provider, false);
    }
  };

  const [openai, ncbi, hetop] = await Promise.all([
    runProviderTest('openai', params.testOpenAi),
    runProviderTest('ncbi', params.testNcbi),
    runProviderTest('hetop', params.testHetop)
  ]);

  const failedProviders: SecretProvider[] = [];
  if (!openai.ok) failedProviders.push('openai');
  if (!ncbi.ok) failedProviders.push('ncbi');
  if (!hetop.ok) failedProviders.push('hetop');

  return {
    allPassed: failedProviders.length === 0,
    failedProviders,
    openai,
    ncbi,
    hetop
  };
}

export function setCachedSecretsStatus(patch: Partial<SecretsStatusMap>): SecretsStatusMap {
  cachedSecretsStatus = {
    openai: patch.openai ? { ...patch.openai } : { ...cachedSecretsStatus.openai },
    hetop: patch.hetop ? { ...patch.hetop } : { ...cachedSecretsStatus.hetop },
    ncbi: patch.ncbi ? { ...patch.ncbi } : { ...cachedSecretsStatus.ncbi }
  };
  notifyListeners();
  return getCachedSecretsStatus();
}

export function resetCachedSecretsStatus(): void {
  cachedSecretsStatus = {
    openai: { ...DEFAULT_SECRETS_STATUS.openai },
    hetop: { ...DEFAULT_SECRETS_STATUS.hetop },
    ncbi: { ...DEFAULT_SECRETS_STATUS.ncbi }
  };
  hasLoadedServerStatus = false;
  notifyListeners();
}

/**
 * Efface définitivement toute ancienne clé API OpenAI ou identifiant HeTOP
 * qui traînerait encore dans `localStorage` ou `sessionStorage`.
 */
export function purgeLegacyClientSecrets(): void {
  for (const key of LEGACY_CLIENT_SECRET_KEYS) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(key);
      }
    } catch {
      // Ignorer si storage indisponible
    }
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(key);
      }
    } catch {
      // Ignorer si storage indisponible
    }
  }
}

function normalizeProviderStatus(raw: unknown): SecretProviderStatus {
  if (!raw || typeof raw !== 'object') {
    return { ...EMPTY_PROVIDER_STATUS };
  }
  const obj = raw as Record<string, unknown>;
  const configured = obj.configured === true;
  const validatedAt =
    configured && typeof obj.validatedAt === 'string' && obj.validatedAt.trim().length > 0
      ? obj.validatedAt.trim()
      : null;
  const isValidated = configured && (obj.isValidated === true || validatedAt !== null);
  return {
    configured,
    isValidated,
    validatedAt,
    hint: configured && typeof obj.hint === 'string' ? obj.hint : null,
    updatedAt:
      configured && typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
        ? obj.updatedAt
        : null
  };
}

export async function getSecretsStatus(): Promise<SecretsStatusMap> {
  const res = await fetch('/api/secrets', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' }
  });
  inspectResponseForAuthInvalidation(res);
  if (!res.ok) {
    const errPayload = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(errPayload?.message || `HTTP ${res.status}`);
  }
  const data = (await res.json()) as { openai?: unknown; hetop?: unknown; ncbi?: unknown };
  hasLoadedServerStatus = true;
  return setCachedSecretsStatus({
    openai: normalizeProviderStatus(data?.openai),
    hetop: normalizeProviderStatus(data?.hetop),
    ncbi: normalizeProviderStatus(data?.ncbi)
  });
}

export async function saveSecret(
  provider: 'openai' | 'ncbi',
  payload: SaveOpenAiSecretPayload
): Promise<SecretProviderStatus>;
export async function saveSecret(
  provider: 'hetop',
  payload: SaveHetopSecretPayload
): Promise<SecretProviderStatus>;
export async function saveSecret(
  provider: SecretProvider,
  payload: SaveSecretPayload
): Promise<SecretProviderStatus>;
export async function saveSecret(
  provider: SecretProvider,
  payload: SaveSecretPayload
): Promise<SecretProviderStatus> {
  const res = await fetch(`/api/secrets/${encodeURIComponent(provider)}`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(payload)
  });
  inspectResponseForAuthInvalidation(res);
  if (!res.ok) {
    const errPayload = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(errPayload?.message || `Impossible d'enregistrer le secret (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as Record<string, unknown>;
  const nextStatus = normalizeProviderStatus(data);
  setCachedSecretsStatus({ [provider]: nextStatus } as Partial<SecretsStatusMap>);
  return nextStatus;
}

export async function deleteSecret(provider: SecretProvider): Promise<void> {
  const res = await fetch(`/api/secrets/${encodeURIComponent(provider)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' }
  });
  inspectResponseForAuthInvalidation(res);
  if (!res.ok) {
    const errPayload = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(errPayload?.message || `Impossible de supprimer le secret (HTTP ${res.status}).`);
  }
  setCachedSecretsStatus({ [provider]: { ...EMPTY_PROVIDER_STATUS } } as Partial<SecretsStatusMap>);
}

export async function testSecret(
  provider: SecretProvider,
  payload?: TestSecretPayload
): Promise<SecretTestResult> {
  const startMs = Date.now();
  try {
    const hasBody = Boolean(
      payload &&
        ((typeof payload.apiKey === 'string' && payload.apiKey.trim().length > 0) ||
          (typeof payload.username === 'string' && payload.username.trim().length > 0) ||
          (typeof payload.password === 'string' && payload.password.trim().length > 0))
    );
    const res = await fetch(`/api/secrets/${encodeURIComponent(provider)}/test`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        Accept: 'application/json'
      },
      ...(hasBody ? { body: JSON.stringify(payload) } : {}),
      signal: AbortSignal.timeout(12_000)
    });
    inspectResponseForAuthInvalidation(res);

    const latencyMs = Math.max(1, Date.now() - startMs);
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      code?: SecretTestResult['code'];
      latencyMs?: number;
      httpStatus?: number;
      message?: string;
    } | null;

    if (!res.ok) {
      return {
        ok: false,
        code: res.status === 429 ? 'rate_limited' : 'upstream_error',
        latencyMs,
        httpStatus: res.status,
        message: data?.message || `Erreur serveur (HTTP ${res.status}).`
      };
    }

    return {
      ok: data?.ok === true,
      ...(data?.code ? { code: data.code } : {}),
      latencyMs: typeof data?.latencyMs === 'number' ? data.latencyMs : latencyMs,
      ...(typeof data?.httpStatus === 'number' ? { httpStatus: data.httpStatus } : {}),
      message:
        typeof data?.message === 'string' && data.message.trim().length > 0
          ? data.message
          : data?.ok
            ? 'Connexion réussie.'
            : 'Échec de la vérification.'
    };
  } catch (err: unknown) {
    const latencyMs = Math.max(1, Date.now() - startMs);
    const raw = (err instanceof Error ? err.message : String(err)).toLowerCase();
    const message =
      raw.includes('timeout') || raw.includes('timed out') || raw.includes('aborted')
        ? 'Le serveur a mis trop de temps à répondre (délai dépassé).'
        : 'Impossible de joindre le serveur de vérification.';
    return {
      ok: false,
      code: 'upstream_error',
      latencyMs,
      message
    };
  }
}
