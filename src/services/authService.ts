/**
 * Client léger d'authentification, préférences utilisateur et administration des accès.
 *
 * Inspecte exclusivement le header `X-MeSHcraft-Auth-Error` pour détecter une invalidation
 * de session ou une révocation applicative, sans jamais confondre avec un 401 d'API tierce.
 */

export type OAuthProvider = 'google' | 'microsoft' | 'orcid';
export type UserRole = 'user' | 'admin';
export type UserStatus = 'pending' | 'approved' | 'rejected' | 'revoked';
export type LocalePreference = 'fr' | 'en';
export type AdminUserAction = 'approve' | 'reject' | 'revoke';

export const AUTH_ERROR_HEADER = 'X-MeSHcraft-Auth-Error';

export interface UserIdentity {
  readonly provider: OAuthProvider;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly createdAt: string;
}

export interface AuthUser {
  readonly id: string;
  readonly email: string | null;
  readonly displayName: string;
  readonly role: UserRole;
  readonly status: UserStatus;
  readonly statusNote: string | null;
  readonly requestNote?: string | null;
}

export interface UserPreferences {
  readonly locale: LocalePreference;
  readonly fastModel: string | null;
  readonly reasoningModel: string | null;
}

export interface AuthMeResponse {
  readonly authenticated: boolean;
  readonly availableProviders: readonly OAuthProvider[];
  readonly user?: AuthUser;
  readonly identities?: readonly UserIdentity[];
  readonly preferences?: UserPreferences;
  readonly pendingUsersCount?: number;
}

export interface AdminUserListItem {
  readonly id: string;
  readonly email: string | null;
  readonly displayName: string;
  readonly role: UserRole;
  readonly status: UserStatus;
  readonly statusNote: string | null;
  readonly request_note: string | null;
  readonly last_login_at: number | null;
  readonly reviews_count: number;
  readonly providers: readonly string[];
  readonly approvedAt: number | null;
  readonly revokedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly isRootAdmin: boolean;
}

export interface AdminUsersResponse {
  readonly users: readonly AdminUserListItem[];
  readonly pendingCount: number;
  readonly currentUserId: string;
}

type AuthInvalidationListener = (errorCode: string) => void;
const authInvalidationListeners = new Set<AuthInvalidationListener>();

export function registerAuthInvalidationListener(listener: AuthInvalidationListener): () => void {
  authInvalidationListeners.add(listener);
  return () => {
    authInvalidationListeners.delete(listener);
  };
}

/**
 * Inspecte une réponse `/api/*` interne. Ne déclenche une invalidation que si le header
 * applicatif `X-MeSHcraft-Auth-Error` est explicitement présent (jamais sur un 401 tiers).
 */
export function inspectResponseForAuthInvalidation(res: Response): string | null {
  const code = res.headers.get(AUTH_ERROR_HEADER)?.trim() || null;
  if (
    code === 'session_invalid' ||
    code === 'account_pending' ||
    code === 'account_rejected' ||
    code === 'account_revoked'
  ) {
    for (const listener of authInvalidationListeners) {
      listener(code);
    }
    return code;
  }
  return null;
}

export function isOAuthProvider(value: unknown): value is OAuthProvider {
  return value === 'google' || value === 'microsoft' || value === 'orcid';
}

export function getOAuthLoginUrl(provider: OAuthProvider): string {
  return `/api/auth/login/${provider}`;
}

export function getOAuthLinkUrl(provider: OAuthProvider): string {
  return `/api/auth/login/${provider}?intent=link`;
}

export function computeUserInitials(displayName: string, email: string | null): string {
  const cleanedName = (displayName || '').trim();
  if (cleanedName) {
    const parts = cleanedName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return cleanedName.slice(0, 2).toUpperCase();
  }
  const localPart = (email || '').split('@')[0]?.trim() || 'U';
  return localPart.slice(0, 2).toUpperCase();
}

export async function fetchAuthMe(): Promise<AuthMeResponse> {
  const res = await fetch('/api/auth/me', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = (await res.json()) as Partial<AuthMeResponse>;
  const availableProviders = Array.isArray(data.availableProviders)
    ? data.availableProviders.filter(isOAuthProvider)
    : [];
  if (!data.authenticated || !data.user) {
    return { authenticated: false, availableProviders };
  }
  const identities: UserIdentity[] = Array.isArray(data.identities)
    ? data.identities
        .filter((item): item is UserIdentity => Boolean(item && isOAuthProvider(item.provider)))
        .map((item) => ({
          provider: item.provider,
          email: typeof item.email === 'string' ? item.email : null,
          displayName: typeof item.displayName === 'string' ? item.displayName : null,
          createdAt: typeof item.createdAt === 'string' ? item.createdAt : ''
        }))
    : [];
  return {
    authenticated: true,
    availableProviders,
    user: data.user,
    identities,
    preferences: data.preferences ?? {
      locale: 'fr',
      fastModel: null,
      reasoningModel: null
    },
    ...(typeof data.pendingUsersCount === 'number'
      ? { pendingUsersCount: data.pendingUsersCount }
      : {})
  };
}

export async function unlinkProviderIdentityRequest(
  provider: OAuthProvider
): Promise<readonly UserIdentity[]> {
  const res = await fetch(`/api/auth/identities/${encodeURIComponent(provider)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' }
  });
  inspectResponseForAuthInvalidation(res);
  if (!res.ok) {
    const errPayload = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(errPayload?.message || `HTTP ${res.status}`);
  }
  const data = (await res.json().catch(() => null)) as { identities?: unknown } | null;
  if (!Array.isArray(data?.identities)) {
    return [];
  }
  return data.identities
    .filter((item): item is UserIdentity => Boolean(item && isOAuthProvider((item as UserIdentity).provider)))
    .map((item) => ({
      provider: item.provider,
      email: typeof item.email === 'string' ? item.email : null,
      displayName: typeof item.displayName === 'string' ? item.displayName : null,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : ''
    }));
}

export async function updatePendingRequestNote(note: string): Promise<string | null> {
  const res = await fetch('/api/auth/me/note', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({ note })
  });
  inspectResponseForAuthInvalidation(res);
  if (!res.ok) {
    const errPayload = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(errPayload?.message || `HTTP ${res.status}`);
  }
  const data = (await res.json().catch(() => null)) as { requestNote?: string | null } | null;
  return typeof data?.requestNote === 'string' ? data.requestNote : null;
}

export async function logoutSession(): Promise<void> {
  await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' }
  });
}

export async function updateUserPreferences(
  patch: Partial<UserPreferences>
): Promise<UserPreferences | null> {
  const res = await fetch('/api/preferences', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(patch)
  });
  inspectResponseForAuthInvalidation(res);
  if (!res.ok) {
    return null;
  }
  const data = (await res.json().catch(() => null)) as { preferences?: UserPreferences } | null;
  return data?.preferences ?? null;
}

export async function fetchAdminUsers(): Promise<AdminUsersResponse> {
  const res = await fetch('/api/admin/users', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' }
  });
  inspectResponseForAuthInvalidation(res);
  if (!res.ok) {
    const errPayload = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(errPayload?.message || `HTTP ${res.status}`);
  }
  return (await res.json()) as AdminUsersResponse;
}

export async function updateAdminUserStatus(
  userId: string,
  action: AdminUserAction,
  note?: string
): Promise<void> {
  const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/status`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      action,
      ...(note && note.trim() ? { note: note.trim() } : {})
    })
  });
  inspectResponseForAuthInvalidation(res);
  if (!res.ok) {
    const errPayload = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(errPayload?.message || `HTTP ${res.status}`);
  }
}
