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
  updatePendingRequestNote,
  updateUserPreferences,
  type AuthUser,
  type OAuthProvider,
  type UserPreferences
} from '../services/authService';
import { clearAllCredentials, getAiConfig, saveAiConfig } from '../services/aiConfigService';
import { purgeLocalReviewDatabases } from '../services/cloudReviewStorageAdapter';
import {
  getSecretsStatus,
  purgeLegacyClientSecrets,
  resetCachedSecretsStatus,
  subscribeSecretsStatus,
  type SecretsStatusMap
} from '../services/secretsService';

export interface AuthContextValue {
  readonly loading: boolean;
  readonly authenticated: boolean;
  readonly user: AuthUser | null;
  readonly preferences: UserPreferences | null;
  readonly secretsStatus: SecretsStatusMap | null;
  readonly pendingUsersCount: number;
  readonly availableProviders: readonly OAuthProvider[];
  readonly authLoadError: boolean;
  readonly refreshAuth: () => Promise<void>;
  readonly refreshSecretsStatus: () => Promise<SecretsStatusMap | null>;
  readonly setPendingUsersCount: (count: number) => void;
  readonly updatePendingNote: (note: string) => Promise<string | null>;
  readonly logout: () => Promise<void>;
  readonly updatePreferences: (patch: Partial<UserPreferences>) => Promise<UserPreferences | null>;
}

const AuthContext = createContext<AuthContextValue>({
  loading: true,
  authenticated: false,
  user: null,
  preferences: null,
  secretsStatus: null,
  pendingUsersCount: 0,
  availableProviders: [],
  authLoadError: false,
  refreshAuth: async () => {},
  refreshSecretsStatus: async () => null,
  setPendingUsersCount: () => {},
  updatePendingNote: async () => null,
  logout: async () => {},
  updatePreferences: async () => null
});

export function AuthProvider({ children }: { readonly children: ReactNode }) {
  const [loading, setLoading] = useState<boolean>(true);
  const [authenticated, setAuthenticated] = useState<boolean>(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [secretsStatus, setSecretsStatus] = useState<SecretsStatusMap | null>(null);
  const [pendingUsersCount, setPendingUsersCount] = useState<number>(0);
  const [availableProviders, setAvailableProviders] = useState<readonly OAuthProvider[]>([]);
  const [authLoadError, setAuthLoadError] = useState<boolean>(false);
  const isMountedRef = useRef<boolean>(true);

  const refreshSecretsStatus = useCallback(async (): Promise<SecretsStatusMap | null> => {
    try {
      const next = await getSecretsStatus();
      if (isMountedRef.current) {
        setSecretsStatus(next);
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
        setAuthenticated(true);
        setUser(me.user);
        setPendingUsersCount(
          me.user.role === 'admin' && typeof me.pendingUsersCount === 'number'
            ? me.pendingUsersCount
            : 0
        );
        const prefs = me.preferences ?? { locale: 'fr', fastModel: null, reasoningModel: null };
        setPreferences(prefs);
        if (me.user.status === 'approved') {
          void purgeLocalReviewDatabases(me.user.id);
          if (prefs.fastModel || prefs.reasoningModel) {
            const currentAi = getAiConfig();
            saveAiConfig({
              ...currentAi,
              ...(prefs.fastModel ? { fastModel: prefs.fastModel } : {}),
              ...(prefs.reasoningModel ? { reasoningModel: prefs.reasoningModel } : {})
            });
          }
          await refreshSecretsStatus();
        } else {
          resetCachedSecretsStatus();
          setSecretsStatus(null);
          void purgeLocalReviewDatabases();
        }
      } else {
        setAuthenticated(false);
        setUser(null);
        setPreferences(null);
        setPendingUsersCount(0);
        resetCachedSecretsStatus();
        setSecretsStatus(null);
        void purgeLocalReviewDatabases();
      }
    },
    [refreshSecretsStatus]
  );

  const refreshAuth = useCallback(async () => {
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
      setPreferences(null);
      resetCachedSecretsStatus();
      setSecretsStatus(null);
      setAuthLoadError(true);
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [applyAuthMePayload]);

  useEffect(() => {
    isMountedRef.current = true;
    purgeLegacyClientSecrets();
    let active = true;

    const unsubscribeSecrets = subscribeSecretsStatus((next) => {
      if (isMountedRef.current) {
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
        setPreferences(null);
        setPendingUsersCount(0);
        resetCachedSecretsStatus();
        setSecretsStatus(null);
        setAuthLoadError(true);
      })
      .finally(() => {
        if (active && isMountedRef.current) {
          setLoading(false);
        }
      });

    const unsubscribeAuth = registerAuthInvalidationListener(() => {
      void refreshAuth();
    });
    return () => {
      active = false;
      isMountedRef.current = false;
      unsubscribeAuth();
      unsubscribeSecrets();
    };
  }, [applyAuthMePayload, refreshAuth]);

  const logout = useCallback(async () => {
    try {
      await logoutSession();
    } catch {
      // Déconnexion locale même en cas d'erreur réseau transitoire
    } finally {
      purgeLegacyClientSecrets();
      clearAllCredentials();
      resetCachedSecretsStatus();
      await purgeLocalReviewDatabases();
      if (isMountedRef.current) {
        setAuthenticated(false);
        setUser(null);
        setPreferences(null);
        setPendingUsersCount(0);
        setSecretsStatus(null);
      }
    }
  }, []);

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
        preferences,
        secretsStatus,
        pendingUsersCount,
        availableProviders,
        authLoadError,
        refreshAuth,
        refreshSecretsStatus,
        setPendingUsersCount,
        updatePendingNote,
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
