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
  updateUserPreferences,
  type AuthUser,
  type OAuthProvider,
  type UserPreferences
} from '../services/authService';
import { clearAllCredentials, getAiConfig, saveAiConfig } from '../services/aiConfigService';
import { purgeLocalReviewDatabases } from '../services/cloudReviewStorageAdapter';

export interface AuthContextValue {
  readonly loading: boolean;
  readonly authenticated: boolean;
  readonly user: AuthUser | null;
  readonly preferences: UserPreferences | null;
  readonly availableProviders: readonly OAuthProvider[];
  readonly authLoadError: boolean;
  readonly refreshAuth: () => Promise<void>;
  readonly logout: () => Promise<void>;
  readonly updatePreferences: (patch: Partial<UserPreferences>) => Promise<UserPreferences | null>;
}

const AuthContext = createContext<AuthContextValue>({
  loading: true,
  authenticated: false,
  user: null,
  preferences: null,
  availableProviders: [],
  authLoadError: false,
  refreshAuth: async () => {},
  logout: async () => {},
  updatePreferences: async () => null
});

export function AuthProvider({ children }: { readonly children: ReactNode }) {
  const [loading, setLoading] = useState<boolean>(true);
  const [authenticated, setAuthenticated] = useState<boolean>(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [availableProviders, setAvailableProviders] = useState<readonly OAuthProvider[]>([]);
  const [authLoadError, setAuthLoadError] = useState<boolean>(false);
  const isMountedRef = useRef<boolean>(true);

  const applyAuthMePayload = useCallback((me: Awaited<ReturnType<typeof fetchAuthMe>>) => {
    setAvailableProviders(me.availableProviders);
    if (me.authenticated && me.user) {
      setAuthenticated(true);
      setUser(me.user);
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
      } else {
        void purgeLocalReviewDatabases();
      }
    } else {
      setAuthenticated(false);
      setUser(null);
      setPreferences(null);
      void purgeLocalReviewDatabases();
    }
  }, []);

  const refreshAuth = useCallback(async () => {
    setLoading(true);
    setAuthLoadError(false);
    try {
      const me = await fetchAuthMe();
      if (!isMountedRef.current) return;
      applyAuthMePayload(me);
    } catch {
      if (!isMountedRef.current) return;
      setAuthenticated(false);
      setUser(null);
      setPreferences(null);
      setAuthLoadError(true);
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [applyAuthMePayload]);

  useEffect(() => {
    isMountedRef.current = true;
    let active = true;
    fetchAuthMe()
      .then((me) => {
        if (!active || !isMountedRef.current) return;
        setAuthLoadError(false);
        applyAuthMePayload(me);
      })
      .catch(() => {
        if (!active || !isMountedRef.current) return;
        setAuthenticated(false);
        setUser(null);
        setPreferences(null);
        setAuthLoadError(true);
      })
      .finally(() => {
        if (active && isMountedRef.current) {
          setLoading(false);
        }
      });

    const unsubscribe = registerAuthInvalidationListener(() => {
      void refreshAuth();
    });
    return () => {
      active = false;
      isMountedRef.current = false;
      unsubscribe();
    };
  }, [applyAuthMePayload, refreshAuth]);

  const logout = useCallback(async () => {
    try {
      await logoutSession();
    } catch {
      // Déconnexion locale même en cas d'erreur réseau transitoire
    } finally {
      clearAllCredentials();
      await purgeLocalReviewDatabases();
      if (isMountedRef.current) {
        setAuthenticated(false);
        setUser(null);
        setPreferences(null);
      }
    }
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
        availableProviders,
        authLoadError,
        refreshAuth,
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
