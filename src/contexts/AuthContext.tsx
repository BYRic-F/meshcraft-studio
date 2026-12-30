import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode
} from 'react';
import {
  fetchAuthMe,
  logoutSession,
  registerAuthInvalidationListener,
  unlinkProviderIdentityRequest,
  updatePendingRequestNote,
  updateUserPreferences,
  type AuthUser,
  type OAuthProvider,
  type UserIdentity,
  type UserPreferences
} from '../services/authService';
import { clearAllCredentials, saveAiConfig } from '../services/aiConfigService';
import { clearAiScreeningCache } from '../services/ai/screening';
import { purgeLocalReviewDatabases } from '../services/cloudReviewStorageAdapter';
import { broadcastCrossTabEvent, subscribeCrossTabEvents } from '../services/crossTabSync';
import { clearMeshResolutionCaches } from '../services/meshDatabase';
import { purgeLegacyUnscopedOnboardingKeys } from '../services/onboardingState';
import { resetSessionOpenAiUsage } from '../services/openAiClient';
import {
  getSecretsStatus,
  hasLoadedServerSecretsStatus,
  purgeLegacyClientSecrets,
  resetCachedSecretsStatus,
  subscribeSecretsStatus,
  type SecretsStatusMap
} from '../services/secretsService';

function resetAllInMemoryUserCaches(): void {
  clearAllCredentials();
  clearMeshResolutionCaches();
  clearAiScreeningCache();
  resetSessionOpenAiUsage();
}

export interface LinkCallbackNotice {
  readonly ok: boolean;
  readonly provider: string | null;
  readonly code: string;
}

function readAndCleanLinkCallbackFromUrl(): LinkCallbackNotice | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const linkedProvider = url.searchParams.get('linked')?.trim() || '';
    const linkError = url.searchParams.get('link_error')?.trim() || '';
    const errorProvider = url.searchParams.get('provider')?.trim() || null;
    if (!linkedProvider && !linkError) return null;
    url.searchParams.delete('linked');
    url.searchParams.delete('link_error');
    url.searchParams.delete('provider');
    const cleanSearch = url.searchParams.toString();
    const cleanUrl = `${url.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${url.hash}`;
    window.history.replaceState({}, '', cleanUrl);
    if (linkedProvider) {
      return { ok: true, provider: linkedProvider, code: 'linked' };
    }
    return { ok: false, provider: errorProvider, code: linkError };
  } catch {
    return null;
  }
}

export interface AuthContextValue {
  readonly loading: boolean;
  readonly authenticated: boolean;
  readonly user: AuthUser | null;
  readonly identities: readonly UserIdentity[];
  readonly preferences: UserPreferences | null;
  readonly secretsStatus: SecretsStatusMap | null;
  readonly secretsLoaded: boolean;
  readonly pendingUsersCount: number;
  readonly availableProviders: readonly OAuthProvider[];
  readonly authLoadError: boolean;
  readonly sessionExpiredNotice: boolean;
  readonly clearSessionExpiredNotice: () => void;
  readonly linkCallbackNotice: LinkCallbackNotice | null;
  readonly clearLinkCallbackNotice: () => void;
  readonly refreshAuth: () => Promise<void>;
  readonly refreshSecretsStatus: () => Promise<SecretsStatusMap | null>;
  readonly setPendingUsersCount: (count: number) => void;
  readonly updatePendingNote: (note: string) => Promise<string | null>;
  readonly unlinkIdentity: (provider: OAuthProvider) => Promise<readonly UserIdentity[]>;
  readonly logout: () => Promise<void>;
  readonly updatePreferences: (patch: Partial<UserPreferences>) => Promise<UserPreferences | null>;
}

const AuthContext = createContext<AuthContextValue>({
  loading: true,
  authenticated: false,
  user: null,
  identities: [],
  preferences: null,
  secretsStatus: null,
  secretsLoaded: false,
  pendingUsersCount: 0,
  availableProviders: [],
  authLoadError: false,
  sessionExpiredNotice: false,
  clearSessionExpiredNotice: () => {},
  linkCallbackNotice: null,
  clearLinkCallbackNotice: () => {},
  refreshAuth: async () => {},
  refreshSecretsStatus: async () => null,
  setPendingUsersCount: () => {},
  updatePendingNote: async () => null,
  unlinkIdentity: async () => [],
  logout: async () => {},
  updatePreferences: async () => null
});

export function AuthProvider({ children }: { readonly children: ReactNode }) {
  const [loading, setLoading] = useState<boolean>(true);
  const [authenticated, setAuthenticated] = useState<boolean>(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [identities, setIdentities] = useState<readonly UserIdentity[]>([]);
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [secretsStatus, setSecretsStatus] = useState<SecretsStatusMap | null>(null);
  const [secretsLoaded, setSecretsLoaded] = useState<boolean>(false);
  const [pendingUsersCount, setPendingUsersCount] = useState<number>(0);
  const [availableProviders, setAvailableProviders] = useState<readonly OAuthProvider[]>([]);
  const [authLoadError, setAuthLoadError] = useState<boolean>(false);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<boolean>(false);
  const [linkCallbackNotice, setLinkCallbackNotice] = useState<LinkCallbackNotice | null>(() =>
    readAndCleanLinkCallbackFromUrl()
  );
  const isMountedRef = useRef<boolean>(true);
  const refreshAuthInFlightRef = useRef<Promise<void> | null>(null);
  const lastInvalidationCodeRef = useRef<string | null>(null);
  const previousAuthUserIdRef = useRef<string | null>(null);

  const clearLinkCallbackNotice = useCallback(() => {
    setLinkCallbackNotice(null);
  }, []);

  const clearSessionExpiredNotice = useCallback(() => {
    setSessionExpiredNotice(false);
  }, []);

  const refreshSecretsStatus = useCallback(async (): Promise<SecretsStatusMap | null> => {
    try {
      const next = await getSecretsStatus();
      if (isMountedRef.current) {
        setSecretsStatus(next);
        setSecretsLoaded(true);
      }
      return next;
    } catch {
      return null;
    }
  }, []);

  const applyAuthMePayload = useCallback(
    async (me: Awaited<ReturnType<typeof fetchAuthMe>>) => {
      purgeLegacyClientSecrets();
      setAvailableProviders(me.availableProviders);
      if (me.authenticated && me.user) {
        const prevUserId = previousAuthUserIdRef.current;
        const userChanged = prevUserId !== me.user.id;
        previousAuthUserIdRef.current = me.user.id;
        lastInvalidationCodeRef.current = null;
        setSessionExpiredNotice(false);
        if (userChanged) {
          resetAllInMemoryUserCaches();
          setSecretsLoaded(false);
          setSecretsStatus(null);
        }
        setAuthenticated(true);
        setUser(me.user);
        setIdentities(me.identities ?? []);
        setPendingUsersCount(
          me.user.role === 'admin' && typeof me.pendingUsersCount === 'number'
            ? me.pendingUsersCount
            : 0
        );
        const prefs = me.preferences ?? { locale: 'fr', fastModel: null, reasoningModel: null };
        setPreferences(prefs);
        if (userChanged) {
          broadcastCrossTabEvent({
            type: 'auth_changed',
            userId: me.user.id,
            reason: 'login'
          });
        }
        if (me.user.status === 'approved') {
          void purgeLocalReviewDatabases(me.user.id);
          if (prefs.fastModel || prefs.reasoningModel) {
            saveAiConfig({
              ...(prefs.fastModel ? { fastModel: prefs.fastModel } : {}),
              ...(prefs.reasoningModel ? { reasoningModel: prefs.reasoningModel } : {})
            });
          }
          await refreshSecretsStatus();
        } else {
          resetCachedSecretsStatus();
          setSecretsStatus(null);
          setSecretsLoaded(false);
          void purgeLocalReviewDatabases();
        }
      } else {
        const wasSessionInvalid = lastInvalidationCodeRef.current === 'session_invalid';
        const hadAuthenticatedUser = previousAuthUserIdRef.current !== null;
        previousAuthUserIdRef.current = null;
        setAuthenticated(false);
        setUser(null);
        setIdentities([]);
        setPreferences(null);
        setPendingUsersCount(0);
        resetAllInMemoryUserCaches();
        resetCachedSecretsStatus();
        setSecretsStatus(null);
        setSecretsLoaded(false);
        if (wasSessionInvalid) {
          // Préserve meshcraft_reviews_db_${userId} pour permettre la resynchronisation après reconnexion
          setSessionExpiredNotice(true);
        } else {
          if (hadAuthenticatedUser && lastInvalidationCodeRef.current !== 'logout') {
            setSessionExpiredNotice(true);
          } else {
            setSessionExpiredNotice(false);
          }
          if (!hadAuthenticatedUser || lastInvalidationCodeRef.current === 'logout' || lastInvalidationCodeRef.current === 'account_revoked' || lastInvalidationCodeRef.current === 'account_rejected') {
            void purgeLocalReviewDatabases();
          }
        }
      }
    },
    [refreshSecretsStatus]
  );

  const refreshAuth = useCallback(async () => {
    if (refreshAuthInFlightRef.current) {
      return refreshAuthInFlightRef.current;
    }
    const run = (async () => {
      setLoading(true);
      setAuthLoadError(false);
      try {
        const me = await fetchAuthMe();
        if (!isMountedRef.current) return;
        await applyAuthMePayload(me);
      } catch {
        if (!isMountedRef.current) return;
        setAuthenticated(false);
        setUser(null);
        setIdentities([]);
        setPreferences(null);
        resetAllInMemoryUserCaches();
        resetCachedSecretsStatus();
        setSecretsStatus(null);
        setSecretsLoaded(false);
        setAuthLoadError(true);
      } finally {
        refreshAuthInFlightRef.current = null;
        if (isMountedRef.current) {
          setLoading(false);
        }
      }
    })();
    refreshAuthInFlightRef.current = run;
    return run;
  }, [applyAuthMePayload]);

  useEffect(() => {
    isMountedRef.current = true;
    purgeLegacyClientSecrets();
    let active = true;

    const unsubscribeSecrets = subscribeSecretsStatus((next) => {
      if (!isMountedRef.current) return;
      if (next === null) {
        setSecretsStatus(null);
        return;
      }
      if (hasLoadedServerSecretsStatus()) {
        setSecretsStatus(next);
      }
    });

    fetchAuthMe()
      .then(async (me) => {
        if (!active || !isMountedRef.current) return;
        setAuthLoadError(false);
        await applyAuthMePayload(me);
      })
      .catch(() => {
        if (!active || !isMountedRef.current) return;
        setAuthenticated(false);
        setUser(null);
        setIdentities([]);
        setPreferences(null);
        setPendingUsersCount(0);
        resetAllInMemoryUserCaches();
        resetCachedSecretsStatus();
        setSecretsStatus(null);
        setSecretsLoaded(false);
        setAuthLoadError(true);
      })
      .finally(() => {
        if (active && isMountedRef.current) {
          setLoading(false);
        }
      });

    const unsubscribeAuth = registerAuthInvalidationListener((errorCode) => {
      lastInvalidationCodeRef.current = errorCode;
      if (errorCode === 'session_invalid' && isMountedRef.current) {
        setSessionExpiredNotice(true);
      }
      void refreshAuth();
    });

    const unsubscribeCrossTab = subscribeCrossTabEvents((event) => {
      if (event.type !== 'auth_changed') return;
      if (event.reason === 'logout') {
        lastInvalidationCodeRef.current = 'logout';
        void refreshAuth();
        return;
      }
      if (event.reason === 'login' && event.userId !== previousAuthUserIdRef.current) {
        lastInvalidationCodeRef.current = null;
        void refreshAuth();
      }
    });

    return () => {
      active = false;
      isMountedRef.current = false;
      unsubscribeAuth();
      unsubscribeCrossTab();
      unsubscribeSecrets();
    };
  }, [applyAuthMePayload, refreshAuth]);

  const logout = useCallback(async () => {
    lastInvalidationCodeRef.current = 'logout';
    previousAuthUserIdRef.current = null;
    // Démonter immédiatement l'arbre authentifié (adapter.dispose()) avant logoutSession()
    // afin qu'aucune requête en vol ne reçoive 401 et ne ré-écrive IDB après la purge.
    if (isMountedRef.current) {
      setAuthenticated(false);
      setUser(null);
      setIdentities([]);
      setPreferences(null);
      setPendingUsersCount(0);
      setSecretsStatus(null);
      setSecretsLoaded(false);
      setSessionExpiredNotice(false);
      setLinkCallbackNotice(null);
    }
    broadcastCrossTabEvent({
      type: 'auth_changed',
      userId: null,
      reason: 'logout'
    });
    try {
      await logoutSession();
    } catch {
      // Déconnexion locale même en cas d'erreur réseau transitoire
    } finally {
      purgeLegacyClientSecrets();
      purgeLegacyUnscopedOnboardingKeys();
      resetAllInMemoryUserCaches();
      resetCachedSecretsStatus();
      await purgeLocalReviewDatabases();
    }
  }, []);

  const unlinkIdentity = useCallback(
    async (provider: OAuthProvider): Promise<readonly UserIdentity[]> => {
      const updated = await unlinkProviderIdentityRequest(provider);
      if (isMountedRef.current) {
        setIdentities(updated);
      }
      return updated;
    },
    []
  );

  const updatePendingNote = useCallback(async (note: string): Promise<string | null> => {
    const saved = await updatePendingRequestNote(note);
    if (isMountedRef.current) {
      setUser((prev) => (prev ? { ...prev, requestNote: saved } : prev));
    }
    return saved;
  }, []);

  const updatePreferences = useCallback(
    async (patch: Partial<UserPreferences>): Promise<UserPreferences | null> => {
      if (!authenticated || user?.status !== 'approved') {
        return null;
      }
      try {
        const updated = await updateUserPreferences(patch);
        if (updated && isMountedRef.current) {
          setPreferences(updated);
        }
        return updated;
      } catch {
        return null;
      }
    },
    [authenticated, user?.status]
  );

  return (
    <AuthContext.Provider
      value={{
        loading,
        authenticated,
        user,
        identities,
        preferences,
        secretsStatus,
        secretsLoaded,
        pendingUsersCount,
        availableProviders,
        authLoadError,
        sessionExpiredNotice,
        clearSessionExpiredNotice,
        linkCallbackNotice,
        clearLinkCallbackNotice,
        refreshAuth,
        refreshSecretsStatus,
        setPendingUsersCount,
        updatePendingNote,
        unlinkIdentity,
        logout,
        updatePreferences
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
