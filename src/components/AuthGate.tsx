import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  CheckCircle2,
  Clock,
  Globe,
  LogOut,
  RefreshCw,
  ShieldAlert,
  Stethoscope,
  XCircle
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTranslation } from '../i18n';
import { getOAuthLoginUrl } from '../services/authService';

interface CallbackErrorState {
  readonly code: string;
  readonly expectedProvider: string | null;
}

function readAndCleanCallbackErrorFromUrl(): CallbackErrorState | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('auth_error')?.trim() || '';
    const expectedProvider = url.searchParams.get('expected')?.trim() || null;
    if (!code) return null;
    url.searchParams.delete('auth_error');
    url.searchParams.delete('expected');
    const cleanSearch = url.searchParams.toString();
    const cleanUrl = `${url.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${url.hash}`;
    window.history.replaceState({}, '', cleanUrl);
    return { code, expectedProvider };
  } catch {
    return null;
  }
}

function formatProviderDisplayName(raw: string | null): string {
  if (!raw) return 'OAuth';
  const lower = raw.toLowerCase();
  if (lower === 'google') return 'Google';
  if (lower === 'microsoft') return 'Microsoft';
  if (lower === 'orcid') return 'ORCID';
  return raw;
}

export default function AuthGate({ children }: { readonly children: ReactNode }) {
  const {
    loading,
    authenticated,
    user,
    preferences,
    availableProviders,
    authLoadError,
    sessionExpiredNotice,
    refreshAuth,
    updatePendingNote,
    logout
  } = useAuth();
  const { locale, setLocale, t } = useTranslation();
  const [callbackError] = useState<CallbackErrorState | null>(() => readAndCleanCallbackErrorFromUrl());
  const [isRechecking, setIsRechecking] = useState<boolean>(false);
  const [noteDraft, setNoteDraft] = useState<string>(() => user?.requestNote ?? '');
  const [syncedNoteKey, setSyncedNoteKey] = useState<string>(() => `${user?.id ?? ''}::${user?.requestNote ?? ''}`);
  const [isSavingNote, setIsSavingNote] = useState<boolean>(false);
  const [noteFeedback, setNoteFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const lastSyncedLocaleRef = useRef<string | null>(null);

  const currentNoteKey = `${user?.id ?? ''}::${user?.requestNote ?? ''}`;
  if (currentNoteKey !== syncedNoteKey) {
    setSyncedNoteKey(currentNoteKey);
    setNoteDraft(user?.requestNote ?? '');
  }

  // Synchronise la langue UI depuis les préférences D1 au premier chargement authentifié
  useEffect(() => {
    if (preferences?.locale && lastSyncedLocaleRef.current !== preferences.locale) {
      lastSyncedLocaleRef.current = preferences.locale;
      setLocale(preferences.locale);
    }
    if (!authenticated) {
      lastSyncedLocaleRef.current = null;
    }
  }, [authenticated, preferences?.locale, setLocale]);

  const resolveCallbackErrorText = (err: CallbackErrorState): string => {
    switch (err.code) {
      case 'provider_conflict':
        return t.auth.errorProviderConflict.replace(
          '{provider}',
          formatProviderDisplayName(err.expectedProvider)
        );
      case 'unverified_email':
        return t.auth.errorUnverifiedEmail;
      case 'oauth_denied':
        return t.auth.errorOauthDenied;
      case 'invalid_state':
        return t.auth.errorInvalidState;
      default:
        return t.auth.errorGeneric;
    }
  };

  const handleRecheck = async () => {
    setIsRechecking(true);
    try {
      await refreshAuth();
    } finally {
      setIsRechecking(false);
    }
  };

  const handleSavePendingNote = async () => {
    if (isSavingNote) return;
    setIsSavingNote(true);
    setNoteFeedback(null);
    try {
      const saved = await updatePendingNote(noteDraft);
      setNoteDraft(saved ?? '');
      setNoteFeedback({ ok: true, message: t.auth.pendingNoteSaved });
    } catch (err: unknown) {
      setNoteFeedback({
        ok: false,
        message: err instanceof Error && err.message ? err.message : t.auth.pendingNoteError
      });
    } finally {
      setIsSavingNote(false);
    }
  };

  const renderLocaleToggle = () => (
    <button
      type="button"
      onClick={() => setLocale(locale === 'fr' ? 'en' : 'fr')}
      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
    >
      <Globe className="w-3.5 h-3.5 text-slate-500" />
      <span className="uppercase">{locale}</span>
    </button>
  );

  // 1. Chargement initial de session
  if (loading && !authenticated) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 font-sans text-slate-900">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm p-8 text-center space-y-4">
          <div className="w-12 h-12 mx-auto rounded-xl bg-indigo-600 flex items-center justify-center text-white shadow-xs">
            <Stethoscope className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-bold text-slate-900 tracking-tight">{t.appTitle}</h1>
            <p className="text-xs text-slate-500">{t.auth.checkingSession}</p>
          </div>
          <div className="flex justify-center pt-1">
            <RefreshCw className="w-5 h-5 text-indigo-600 animate-spin" />
          </div>
        </div>
      </div>
    );
  }

  // 2. Utilisateur non authentifié -> écran de connexion bloquant (aucun mode invité)
  if (!authenticated || !user) {
    const showGoogle = availableProviders.includes('google');
    const showMicrosoft = availableProviders.includes('microsoft');
    const showOrcid = availableProviders.includes('orcid');

    return (
      <div className="min-h-screen bg-slate-50 flex flex-col font-sans text-slate-900">
        <div className="w-full max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white shadow-xs">
              <Stethoscope className="w-4 h-4" />
            </div>
            <span className="text-sm font-bold text-slate-900 tracking-tight">{t.appTitle}</span>
          </div>
          {renderLocaleToggle()}
        </div>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-6 py-6 border-b border-slate-100 bg-slate-50/60 space-y-2">
              <h1 className="text-xl font-bold text-slate-900 tracking-tight">
                {t.auth.loginTitle}
              </h1>
              <p className="text-xs text-slate-600 leading-relaxed">
                {t.auth.loginSubtitle}
              </p>
            </div>

            <div className="p-6 space-y-4">
              {authLoadError && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2">
                  <p>{t.auth.loadErrorMessage}</p>
                  <button
                    type="button"
                    onClick={() => void handleRecheck()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-900 font-semibold hover:bg-amber-100/60 transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRechecking ? 'animate-spin' : ''}`} />
                    <span>{t.auth.retryBtn}</span>
                  </button>
                </div>
              )}

              {sessionExpiredNotice && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 font-medium">
                  {t.auth.sessionExpiredBanner}
                </div>
              )}

              {callbackError && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium">
                  {resolveCallbackErrorText(callbackError)}
                </div>
              )}

              {!authLoadError && availableProviders.length === 0 ? (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  {t.auth.noProvidersConfigured}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {showGoogle && (
                    <a
                      href={getOAuthLoginUrl('google')}
                      className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold shadow-2xs transition-colors"
                    >
                      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87Z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24Z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.29 14.29A7.18 7.18 0 0 1 4.91 12c0-.8.14-1.57.38-2.29v-3.1H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.39l4-3.1Z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l4 3.1C6.23 6.87 8.88 4.76 12 4.76Z"
                        />
                      </svg>
                      <span>{t.auth.continueWithGoogle}</span>
                    </a>
                  )}

                  {showMicrosoft && (
                    <a
                      href={getOAuthLoginUrl('microsoft')}
                      className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold shadow-2xs transition-colors"
                    >
                      <svg className="w-4 h-4 shrink-0" viewBox="0 0 21 21" aria-hidden="true">
                        <rect x="1" y="1" width="9" height="9" fill="#F25022" />
                        <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
                        <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
                        <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
                      </svg>
                      <span>{t.auth.continueWithMicrosoft}</span>
                    </a>
                  )}

                  {showOrcid && (
                    <a
                      href={getOAuthLoginUrl('orcid')}
                      className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold shadow-2xs transition-colors"
                    >
                      <svg className="w-4 h-4 shrink-0" viewBox="0 0 256 256" aria-hidden="true">
                        <circle cx="128" cy="128" r="128" fill="#A6CE39" />
                        <path
                          fill="#FFFFFF"
                          d="M86.3 186.2H70.9V79.1h15.4v107.1zM108.9 79.1h41.6c39.6 0 57 28.3 57 53.6 0 27.5-21.5 53.6-56.8 53.6h-41.8V79.1zm15.4 93.3h24.5c34.9 0 42.9-26.5 42.9-39.7C191.7 111.2 178 93 148 93h-23.7v79.4zM78.6 56.8c-5.7 0-10.3 4.6-10.3 10.3s4.6 10.3 10.3 10.3 10.3-4.6 10.3-10.3-4.6-10.3-10.3-10.3z"
                        />
                      </svg>
                      <span>{t.auth.continueWithOrcid}</span>
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
        </main>
      </div>
    );
  }

  // 3. Compte connecté mais en attente d'approbation administrateur
  if (user.status === 'pending') {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col font-sans text-slate-900">
        <div className="w-full max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white shadow-xs">
              <Stethoscope className="w-4 h-4" />
            </div>
            <span className="text-sm font-bold text-slate-900 tracking-tight">{t.appTitle}</span>
          </div>
          {renderLocaleToggle()}
        </div>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm p-6 space-y-5">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600 shrink-0">
                <Clock className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h1 className="text-base font-bold text-slate-900">{t.auth.pendingTitle}</h1>
                <p className="text-xs text-slate-600 leading-relaxed">{t.auth.pendingSubtitle}</p>
              </div>
            </div>

            <div className="px-3.5 py-3 rounded-xl bg-slate-50 border border-slate-200 text-xs">
              <div className="text-slate-500">{t.auth.pendingAccountLabel}</div>
              <div className="font-semibold text-slate-900 mt-0.5">{user.displayName}</div>
              <div className="text-slate-600 font-mono text-[11px]">
                {user.email || t.auth.noEmailOrcidLabel}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="pending-request-note" className="text-xs font-medium text-slate-700">
                  {t.auth.pendingNoteLabel}
                </label>
                <span
                  className={`text-[11px] font-mono ${
                    noteDraft.length > 300 ? 'text-rose-600 font-semibold' : 'text-slate-400'
                  }`}
                >
                  {noteDraft.length}/300
                </span>
              </div>
              <textarea
                id="pending-request-note"
                rows={3}
                maxLength={300}
                value={noteDraft}
                onChange={(e) => {
                  setNoteFeedback(null);
                  setNoteDraft(e.target.value);
                }}
                placeholder={t.auth.pendingNotePlaceholder}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-600 resize-none"
              />
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  disabled={isSavingNote || noteDraft.trim().length > 300}
                  onClick={() => void handleSavePendingNote()}
                  className="inline-flex items-center justify-center px-3.5 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 text-indigo-700 text-xs font-semibold transition-colors cursor-pointer"
                >
                  {isSavingNote ? t.auth.pendingNoteSavingBtn : t.auth.pendingNoteSaveBtn}
                </button>
              </div>
              {noteFeedback && (
                <div
                  className={`px-3 py-2 rounded-lg border flex items-center gap-2 text-xs font-medium ${
                    noteFeedback.ok
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {noteFeedback.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  )}
                  <span>{noteFeedback.message}</span>
                </div>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                disabled={isRechecking}
                onClick={() => void handleRecheck()}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRechecking ? 'animate-spin' : ''}`} />
                <span>{isRechecking ? t.auth.checkingStatusBtn : t.auth.checkStatusBtn}</span>
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{t.auth.signOutBtn}</span>
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // 4. Compte refusé ou révoqué
  if (user.status === 'rejected' || user.status === 'revoked') {
    const isRejected = user.status === 'rejected';
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col font-sans text-slate-900">
        <div className="w-full max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white shadow-xs">
              <Stethoscope className="w-4 h-4" />
            </div>
            <span className="text-sm font-bold text-slate-900 tracking-tight">{t.appTitle}</span>
          </div>
          {renderLocaleToggle()}
        </div>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-md bg-white border border-rose-200 rounded-2xl shadow-sm p-6 space-y-5">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h1 className="text-base font-bold text-slate-900">
                  {isRejected ? t.auth.rejectedTitle : t.auth.revokedTitle}
                </h1>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {isRejected ? t.auth.rejectedSubtitle : t.auth.revokedSubtitle}
                </p>
              </div>
            </div>

            {user.statusNote && (
              <div className="px-3.5 py-3 rounded-xl bg-rose-50/70 border border-rose-200 text-xs text-rose-900">
                <div className="font-semibold text-rose-800">{t.auth.adminNoteLabel}</div>
                <p className="mt-1">{user.statusNote}</p>
              </div>
            )}

            <div className="px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 font-mono">
              {user.email || user.displayName}
            </div>

            <button
              type="button"
              onClick={() => void logout()}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{t.auth.signOutBtn}</span>
            </button>
          </div>
        </main>
      </div>
    );
  }

  // 5. Utilisateur authentifié et approuvé -> déverrouillage complet du studio
  // `key={user.id}` garantit le démontage/remontage complet de l'état React lors d'une bascule de compte.
  return <Fragment key={user.id}>{children}</Fragment>;
}
