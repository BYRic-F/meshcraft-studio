import { useState } from 'react';
import {
  CheckCircle2,
  Link2,
  Unlink,
  XCircle
} from 'lucide-react';
import { useAuth, type LinkCallbackNotice } from '../contexts/AuthContext';
import { useTranslation } from '../i18n';
import {
  getOAuthLinkUrl,
  type OAuthProvider
} from '../services/authService';

export interface LinkedAccountsPanelProps {
  /** Texte descriptif optionnel remplaçant le sous-titre standard. */
  readonly subtitleOverride?: string;
  /** Appelé immédiatement avant la redirection OAuth pleine page (ex. pour persister l'étape d'onboarding). */
  readonly onBeforeOAuthRedirect?: (provider: OAuthProvider) => void;
  /** Incrémenter pour réinitialiser le feedback local lors d'une réouverture de modale. */
  readonly resetSignal?: number;
}

interface FeedbackState {
  readonly ok: boolean;
  readonly message: string;
}

const ALL_OAUTH_PROVIDERS: readonly OAuthProvider[] = ['google', 'microsoft', 'orcid'];

function getProviderDisplayLabel(provider: string | null): string {
  const lower = (provider || '').toLowerCase();
  if (lower === 'google') return 'Google';
  if (lower === 'microsoft') return 'Microsoft';
  if (lower === 'orcid') return 'ORCID';
  return provider || 'OAuth';
}

export default function LinkedAccountsPanel({
  subtitleOverride,
  onBeforeOAuthRedirect,
  resetSignal = 0
}: LinkedAccountsPanelProps) {
  const { t } = useTranslation();
  const {
    identities,
    availableProviders,
    linkCallbackNotice,
    clearLinkCallbackNotice,
    unlinkIdentity
  } = useAuth();

  const [prevResetSignal, setPrevResetSignal] = useState<number>(resetSignal);
  const [unlinkingProvider, setUnlinkingProvider] = useState<OAuthProvider | null>(null);
  const [identityFeedback, setIdentityFeedback] = useState<FeedbackState | null>(null);

  if (resetSignal !== prevResetSignal) {
    setPrevResetSignal(resetSignal);
    setIdentityFeedback(null);
  }

  const resolveLinkNoticeFeedback = (notice: LinkCallbackNotice): FeedbackState => {
    const label = getProviderDisplayLabel(notice.provider);
    if (notice.ok) {
      return {
        ok: true,
        message: t.auth.linkSuccessMsg.replace('{provider}', label)
      };
    }
    switch (notice.code) {
      case 'identity_already_linked':
        return { ok: false, message: t.auth.linkErrorAlreadyLinked.replace('{provider}', label) };
      case 'provider_already_linked':
        return { ok: false, message: t.auth.linkErrorProviderAlreadyLinked.replace('{provider}', label) };
      case 'session_mismatch':
        return { ok: false, message: t.auth.linkErrorSessionMismatch };
      case 'auth_required':
        return { ok: false, message: t.auth.linkErrorAuthRequired };
      case 'oauth_denied':
        return { ok: false, message: t.auth.linkErrorOauthDenied.replace('{provider}', label) };
      default:
        return { ok: false, message: t.auth.linkErrorGeneric };
    }
  };

  const handleUnlinkProvider = async (provider: OAuthProvider) => {
    if (unlinkingProvider) return;
    setUnlinkingProvider(provider);
    setIdentityFeedback(null);
    clearLinkCallbackNotice();
    try {
      await unlinkIdentity(provider);
      setIdentityFeedback({
        ok: true,
        message: t.auth.unlinkSuccessMsg.replace('{provider}', getProviderDisplayLabel(provider))
      });
    } catch (err: unknown) {
      setIdentityFeedback({
        ok: false,
        message: err instanceof Error && err.message ? err.message : t.auth.unlinkErrorGeneric
      });
    } finally {
      setUnlinkingProvider(null);
    }
  };

  const activeFeedback =
    identityFeedback ?? (linkCallbackNotice ? resolveLinkNoticeFeedback(linkCallbackNotice) : null);

  return (
    <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 space-y-3">
      <div className="space-y-0.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
          <Link2 className="w-3.5 h-3.5 text-indigo-600" />
          <span>{t.auth.linkedAccountsTitle}</span>
        </div>
        <p className="text-[11px] text-slate-500 leading-relaxed">
          {subtitleOverride ?? t.auth.linkedAccountsSubtitle}
        </p>
      </div>

      {activeFeedback && (
        <div
          className={`px-3 py-2 rounded-lg border flex items-center gap-2 text-xs font-medium ${
            activeFeedback.ok
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {activeFeedback.ok ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
          )}
          <span>{activeFeedback.message}</span>
        </div>
      )}

      <div className="space-y-2">
        {ALL_OAUTH_PROVIDERS.map((provider) => {
          const linked = identities.find((item) => item.provider === provider);
          const isAvailable = availableProviders.includes(provider);
          const isLastIdentity = identities.length <= 1;
          const isUnlinkingThis = unlinkingProvider === provider;
          const label = getProviderDisplayLabel(provider);

          return (
            <div
              key={provider}
              className="px-3.5 py-2.5 rounded-lg bg-white border border-slate-200 flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-slate-900">{label}</span>
                  {linked ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      <span>{t.auth.linkedBadge}</span>
                    </span>
                  ) : isAvailable ? (
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200 text-[10px] font-semibold">
                      {t.auth.notLinkedBadge}
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-400 border border-slate-200 text-[10px] font-medium">
                      {t.auth.notConfiguredBadge}
                    </span>
                  )}
                </div>
                {linked && (
                  <div className="text-[11px] text-slate-500 font-mono truncate mt-0.5">
                    {linked.email || linked.displayName || label}
                  </div>
                )}
              </div>

              <div className="shrink-0">
                {linked ? (
                  <button
                    type="button"
                    disabled={isLastIdentity || isUnlinkingThis}
                    title={isLastIdentity ? t.auth.cannotUnlinkLastHint : undefined}
                    onClick={() => void handleUnlinkProvider(provider)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-40 disabled:cursor-not-allowed text-rose-700 text-[11px] font-semibold cursor-pointer transition-colors"
                  >
                    <Unlink className="w-3 h-3" />
                    <span>
                      {isUnlinkingThis ? t.auth.unlinkingBtn : t.auth.unlinkBtn}
                    </span>
                  </button>
                ) : isAvailable ? (
                  <a
                    href={getOAuthLinkUrl(provider)}
                    onClick={() => onBeforeOAuthRedirect?.(provider)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold transition-colors"
                  >
                    <Link2 className="w-3 h-3" />
                    <span>{t.auth.linkBtn}</span>
                  </a>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
