import { useState } from 'react';
import {
  CheckCircle2,
  Link2,
  Unlink,
  X,
  XCircle
} from 'lucide-react';
import { useAuth, type LinkCallbackNotice } from '../contexts/AuthContext';
import { useTranslation } from '../i18n';
import {
  computeUserInitials,
  getOAuthLinkUrl,
  type OAuthProvider
} from '../services/authService';

interface AccountModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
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

export default function AccountModal({ isOpen, onClose }: AccountModalProps) {
  const { t } = useTranslation();
  const {
    user,
    identities,
    availableProviders,
    linkCallbackNotice,
    clearLinkCallbackNotice,
    unlinkIdentity
  } = useAuth();

  const [prevIsOpen, setPrevIsOpen] = useState<boolean>(isOpen);
  const [unlinkingProvider, setUnlinkingProvider] = useState<OAuthProvider | null>(null);
  const [identityFeedback, setIdentityFeedback] = useState<FeedbackState | null>(null);

  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setIdentityFeedback(null);
    }
  }

  if (!isOpen || !user) return null;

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

  const handleClose = () => {
    clearLinkCallbackNotice();
    onClose();
  };

  const activeFeedback =
    identityFeedback ?? (linkCallbackNotice ? resolveLinkNoticeFeedback(linkCallbackNotice) : null);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg overflow-hidden shadow-xl flex flex-col max-h-[88vh]">
        {/* En-tête profil utilisateur */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 bg-slate-50/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-full bg-indigo-100 border border-indigo-200 text-indigo-800 text-xs font-bold flex items-center justify-center shrink-0">
              {computeUserInitials(user.displayName, user.email)}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-slate-900 leading-tight truncate">
                  {t.auth.accountModalTitle}
                </h2>
                {user.role === 'admin' && (
                  <span className="px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-[10px] font-semibold">
                    {t.auth.roleAdminBadge}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-700 font-medium truncate mt-0.5">
                {user.displayName}
              </p>
              <p className="text-[11px] text-slate-500 font-mono truncate">
                {user.email || t.auth.noEmailOrcidLabel}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label={t.auth.accountCloseBtn}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Corps : Comptes liés */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1 text-sm text-slate-700">
          <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 space-y-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <Link2 className="w-3.5 h-3.5 text-indigo-600" />
                <span>{t.auth.linkedAccountsTitle}</span>
              </div>
              <p className="text-[11px] text-slate-500">
                {t.auth.linkedAccountsSubtitle}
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
        </div>

        {/* Pied de modale */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50/70 flex justify-end">
          <button
            type="button"
            onClick={handleClose}
            className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
          >
            {t.auth.accountCloseBtn}
          </button>
        </div>
      </div>
    </div>
  );
}
