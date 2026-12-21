import { useState, useEffect, useRef } from 'react';
import {
  Settings,
  RefreshCw,
  X,
  Key,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Trash2,
  ShieldCheck,
  Link2,
  Unlink
} from 'lucide-react';
import {
  getAiConfig,
  saveAiConfig,
  clearAllCredentials,
  testAiConnectionLive,
  LocalModelStatus,
  AiConfig,
  OPENAI_ALLOWED_MODELS,
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL
} from '../services/localAiService';
import { validateOpenAiModel } from '../services/openAiClient';
import { testNcbiConnection } from '../services/pubmedApi';
import {
  resetHetopCircuitBreaker,
  testHetopConnection
} from '../services/hetopService';
import {
  buildMaskedSecretPlaceholder,
  deleteSecret,
  saveSecret,
  type SecretProviderStatus
} from '../services/secretsService';
import { useTranslation } from '../i18n';
import { useAuth, type LinkCallbackNotice } from '../contexts/AuthContext';
import { getOAuthLinkUrl, type OAuthProvider } from '../services/authService';

interface AiSettingsModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onStatusChange?: (status: LocalModelStatus) => void;
}

interface FeedbackState {
  readonly ok: boolean;
  readonly message: string;
}

function formatSecretDate(timestamp: number | null, locale: string): string | null {
  if (!timestamp || !Number.isFinite(timestamp)) return null;
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'fr-FR', {
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(new Date(timestamp));
  } catch {
    return null;
  }
}

function formatConfiguredBadge(
  status: SecretProviderStatus | undefined,
  configuredLabel: string,
  unconfiguredLabel: string
): string {
  if (!status?.configured) return unconfiguredLabel;
  return status.hint ? `${configuredLabel} ${status.hint}` : configuredLabel;
}

function SecretFeedbackBanner({ feedback }: { readonly feedback: FeedbackState }) {
  return (
    <div
      className={`px-3 py-2 rounded-lg border flex items-center gap-2 text-xs font-medium ${
        feedback.ok
          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
          : 'bg-rose-50 border-rose-200 text-rose-800'
      }`}
    >
      {feedback.ok ? (
        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
      ) : (
        <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
      )}
      <span>{feedback.message}</span>
    </div>
  );
}

const ALL_OAUTH_PROVIDERS: readonly OAuthProvider[] = ['google', 'microsoft', 'orcid'];

function getProviderDisplayLabel(provider: string | null): string {
  const lower = (provider || '').toLowerCase();
  if (lower === 'google') return 'Google';
  if (lower === 'microsoft') return 'Microsoft';
  if (lower === 'orcid') return 'ORCID';
  return provider || 'OAuth';
}

export default function AiSettingsModal({ isOpen, onClose, onStatusChange }: AiSettingsModalProps) {
  const { t, locale } = useTranslation();
  const {
    identities,
    availableProviders,
    linkCallbackNotice,
    clearLinkCallbackNotice,
    unlinkIdentity,
    updatePreferences,
    secretsStatus,
    refreshSecretsStatus
  } = useAuth();
  const [config, setConfig] = useState<AiConfig>(() => getAiConfig());
  const [unlinkingProvider, setUnlinkingProvider] = useState<OAuthProvider | null>(null);
  const [identityFeedback, setIdentityFeedback] = useState<FeedbackState | null>(null);

  const [openaiKeyInput, setOpenaiKeyInput] = useState<string>('');
  const [openaiFeedback, setOpenaiFeedback] = useState<FeedbackState | null>(null);
  const [isSavingOpenai, setIsSavingOpenai] = useState<boolean>(false);
  const [isDeletingOpenai, setIsDeletingOpenai] = useState<boolean>(false);

  const [ncbiKeyInput, setNcbiKeyInput] = useState<string>('');
  const [ncbiFeedback, setNcbiFeedback] = useState<FeedbackState | null>(null);
  const [isCheckingNcbi, setIsCheckingNcbi] = useState<boolean>(false);
  const [isSavingNcbi, setIsSavingNcbi] = useState<boolean>(false);
  const [isDeletingNcbi, setIsDeletingNcbi] = useState<boolean>(false);

  const [hetopUser, setHetopUser] = useState<string>('');
  const [hetopPass, setHetopPass] = useState<string>('');
  const [hetopFeedback, setHetopFeedback] = useState<FeedbackState | null>(null);
  const [isCheckingHetop, setIsCheckingHetop] = useState<boolean>(false);
  const [isSavingHetop, setIsSavingHetop] = useState<boolean>(false);
  const [isDeletingHetop, setIsDeletingHetop] = useState<boolean>(false);

  const [prevIsOpen, setPrevIsOpen] = useState<boolean>(isOpen);
  const [status, setStatus] = useState<LocalModelStatus | null>(null);
  const [isChecking, setIsChecking] = useState<boolean>(false);
  const [isSavingAll, setIsSavingAll] = useState<boolean>(false);
  const [savedSuccess, setSavedSuccess] = useState<boolean>(false);
  const [clearedSuccess, setClearedSuccess] = useState<boolean>(false);

  const onStatusChangeRef = useRef(onStatusChange);
  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setConfig(getAiConfig());
      setOpenaiKeyInput('');
      setOpenaiFeedback(null);
      setNcbiKeyInput('');
      setNcbiFeedback(null);
      setHetopUser('');
      setHetopPass('');
      setHetopFeedback(null);
      setIdentityFeedback(null);
      setSavedSuccess(false);
      setClearedSuccess(false);
    }
  }

  const handleTestConnection = async (overrideKey?: string, confToTest?: AiConfig) => {
    setIsChecking(true);
    const effectiveKey = overrideKey !== undefined ? overrideKey : openaiKeyInput.trim();
    const activeConf: AiConfig = {
      ...(confToTest || config),
      provider: 'openai',
      apiKey: effectiveKey
    };
    try {
      const res = await testAiConnectionLive(activeConf);
      setStatus(res);
      setOpenaiFeedback({ ok: res.online, message: res.message });
      onStatusChangeRef.current?.(res);
      if (!effectiveKey) {
        void refreshSecretsStatus();
      }
    } finally {
      setIsChecking(false);
    }
  };

  const handleSaveOpenaiSecret = async () => {
    const trimmed = openaiKeyInput.trim();
    if (!trimmed || isSavingOpenai) return;
    setIsSavingOpenai(true);
    setOpenaiFeedback(null);
    try {
      await saveSecret('openai', { apiKey: trimmed });
      setOpenaiKeyInput('');
      setOpenaiFeedback({ ok: true, message: t.settingsModal.secretSavedSuccess });
      await refreshSecretsStatus();
      await handleTestConnection('');
    } catch (err: unknown) {
      setOpenaiFeedback({
        ok: false,
        message: err instanceof Error ? err.message : t.settingsModal.secretStatusUnconfigured
      });
    } finally {
      setIsSavingOpenai(false);
    }
  };

  const handleDeleteOpenaiSecret = async () => {
    if (isDeletingOpenai) return;
    setIsDeletingOpenai(true);
    setOpenaiFeedback(null);
    try {
      await deleteSecret('openai');
      setOpenaiKeyInput('');
      setOpenaiFeedback({ ok: true, message: t.settingsModal.secretDeletedSuccess });
      await refreshSecretsStatus();
      const offlineStatus: LocalModelStatus = {
        online: false,
        provider: 'OpenAI',
        models: [],
        activeModel: config.reasoningModel,
        batchModel: config.fastModel,
        message: t.settingsModal.secretDeletedSuccess
      };
      setStatus(offlineStatus);
      onStatusChangeRef.current?.(offlineStatus);
    } catch (err: unknown) {
      setOpenaiFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Erreur lors de la suppression.'
      });
    } finally {
      setIsDeletingOpenai(false);
    }
  };

  const handleTestNcbi = async (useStoredOnly = false) => {
    setIsCheckingNcbi(true);
    try {
      const trimmed = useStoredOnly ? '' : ncbiKeyInput.trim();
      const res = trimmed ? await testNcbiConnection(trimmed) : await testNcbiConnection();
      setNcbiFeedback({ ok: res.ok, message: res.message });
      if (!trimmed) {
        void refreshSecretsStatus();
      }
    } finally {
      setIsCheckingNcbi(false);
    }
  };

  const handleSaveNcbiSecret = async () => {
    const trimmed = ncbiKeyInput.trim();
    if (!trimmed || isSavingNcbi) return;
    setIsSavingNcbi(true);
    setNcbiFeedback(null);
    try {
      await saveSecret('ncbi', { apiKey: trimmed });
      setNcbiKeyInput('');
      setNcbiFeedback({ ok: true, message: t.settingsModal.secretSavedSuccess });
      await refreshSecretsStatus();
      await handleTestNcbi(true);
    } catch (err: unknown) {
      setNcbiFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Erreur lors de l’enregistrement NCBI.'
      });
    } finally {
      setIsSavingNcbi(false);
    }
  };

  const handleDeleteNcbiSecret = async () => {
    if (isDeletingNcbi) return;
    setIsDeletingNcbi(true);
    setNcbiFeedback(null);
    try {
      await deleteSecret('ncbi');
      setNcbiKeyInput('');
      setNcbiFeedback({ ok: true, message: t.settingsModal.secretDeletedSuccess });
      await refreshSecretsStatus();
    } catch (err: unknown) {
      setNcbiFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Erreur lors de la suppression NCBI.'
      });
    } finally {
      setIsDeletingNcbi(false);
    }
  };

  const handleTestHetop = async (useStoredOnly = false) => {
    setIsCheckingHetop(true);
    try {
      const hasDraft = !useStoredOnly && Boolean(hetopUser.trim() && hetopPass.trim());
      const res = hasDraft
        ? await testHetopConnection(hetopUser.trim(), hetopPass.trim())
        : await testHetopConnection();
      setHetopFeedback({ ok: res.success, message: res.message });
      if (!hasDraft) {
        void refreshSecretsStatus();
      }
    } finally {
      setIsCheckingHetop(false);
    }
  };

  const handleSaveHetopSecret = async () => {
    const trimmedUser = hetopUser.trim();
    const trimmedPass = hetopPass.trim();
    if (!trimmedUser || !trimmedPass || isSavingHetop) return;
    setIsSavingHetop(true);
    setHetopFeedback(null);
    try {
      await saveSecret('hetop', { username: trimmedUser, password: trimmedPass });
      setHetopUser('');
      setHetopPass('');
      resetHetopCircuitBreaker();
      setHetopFeedback({ ok: true, message: t.settingsModal.secretSavedSuccess });
      await refreshSecretsStatus();
      await handleTestHetop(true);
    } catch (err: unknown) {
      setHetopFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Erreur lors de l’enregistrement HeTOP.'
      });
    } finally {
      setIsSavingHetop(false);
    }
  };

  const handleDeleteHetopSecret = async () => {
    if (isDeletingHetop) return;
    setIsDeletingHetop(true);
    setHetopFeedback(null);
    try {
      await deleteSecret('hetop');
      setHetopUser('');
      setHetopPass('');
      resetHetopCircuitBreaker();
      setHetopFeedback({ ok: true, message: t.settingsModal.secretDeletedSuccess });
      await refreshSecretsStatus();
    } catch (err: unknown) {
      setHetopFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Erreur lors de la suppression HeTOP.'
      });
    } finally {
      setIsDeletingHetop(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    let active = true;

    const runInit = async () => {
      const latestSecrets = await refreshSecretsStatus();
      if (!active) return;
      if (latestSecrets?.openai.configured) {
        setIsChecking(true);
        try {
          const res = await testAiConnectionLive(getAiConfig());
          if (active) {
            setStatus(res);
            onStatusChangeRef.current?.(res);
          }
        } finally {
          if (active) setIsChecking(false);
        }
      } else {
        setStatus({
          online: false,
          provider: 'OpenAI',
          models: [...OPENAI_ALLOWED_MODELS],
          activeModel: getAiConfig().reasoningModel,
          batchModel: getAiConfig().fastModel,
          message: t.settingsModal.secretStatusUnconfigured
        });
      }
    };

    void runInit();
    return () => {
      active = false;
    };
  }, [isOpen, refreshSecretsStatus, t.settingsModal.secretStatusUnconfigured]);

  const handleSave = async () => {
    if (isSavingAll) return;
    setIsSavingAll(true);
    try {
      let savedNcbi = false;
      let savedHetop = false;
      if (openaiKeyInput.trim()) {
        await saveSecret('openai', { apiKey: openaiKeyInput.trim() });
        setOpenaiKeyInput('');
        setOpenaiFeedback({ ok: true, message: t.settingsModal.secretSavedSuccess });
      }
      if (ncbiKeyInput.trim()) {
        await saveSecret('ncbi', { apiKey: ncbiKeyInput.trim() });
        setNcbiKeyInput('');
        setNcbiFeedback({ ok: true, message: t.settingsModal.secretSavedSuccess });
        savedNcbi = true;
      }
      if (hetopUser.trim() && hetopPass.trim()) {
        await saveSecret('hetop', { username: hetopUser.trim(), password: hetopPass.trim() });
        setHetopUser('');
        setHetopPass('');
        resetHetopCircuitBreaker();
        setHetopFeedback({ ok: true, message: t.settingsModal.secretSavedSuccess });
        savedHetop = true;
      }

      const updated = saveAiConfig({
        provider: 'openai',
        fastModel: config.fastModel,
        reasoningModel: config.reasoningModel
      });
      setConfig(updated);
      await updatePreferences({
        fastModel: updated.fastModel,
        reasoningModel: updated.reasoningModel
      });
      await refreshSecretsStatus();

      setClearedSuccess(false);
      setSavedSuccess(true);
      await Promise.all([
        handleTestConnection('', updated),
        ...(savedNcbi ? [handleTestNcbi(true)] : []),
        ...(savedHetop ? [handleTestHetop(true)] : [])
      ]);
      setTimeout(() => setSavedSuccess(false), 2500);
    } catch (err: unknown) {
      setOpenaiFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Erreur lors de la sauvegarde.'
      });
    } finally {
      setIsSavingAll(false);
    }
  };

  const handleClearAllCredentials = async () => {
    try {
      await Promise.allSettled([
        deleteSecret('openai'),
        deleteSecret('ncbi'),
        deleteSecret('hetop')
      ]);
    } finally {
      const emptyConfig = clearAllCredentials();
      setConfig(emptyConfig);
      setOpenaiKeyInput('');
      setOpenaiFeedback(null);
      setNcbiKeyInput('');
      setNcbiFeedback(null);
      setHetopUser('');
      setHetopPass('');
      setHetopFeedback(null);
      setIdentityFeedback(null);
      setSavedSuccess(false);
      setClearedSuccess(true);
      await refreshSecretsStatus();
      const offlineStatus: LocalModelStatus = {
        online: false,
        provider: 'OpenAI',
        models: [],
        activeModel: emptyConfig.reasoningModel,
        batchModel: emptyConfig.fastModel,
        message: t.settingsModal.footerClearedFeedback
      };
      setStatus(offlineStatus);
      onStatusChangeRef.current?.(offlineStatus);
      setTimeout(() => setClearedSuccess(false), 3000);
    }
  };

  if (!isOpen) return null;

  const statusText = isChecking
    ? t.settingsModal.testingStatus
    : (status?.message || t.settingsModal.checkingStatus)
        .replace(/^(?:🟢|🟡|🔴|✅|⚠️|\s)+/u, '')
        .trim();

  const isStatusOnline = Boolean(!isChecking && status?.online);
  const isStatusError = Boolean(!isChecking && status && !status.online);
  const openaiConfigured = Boolean(secretsStatus?.openai.configured);
  const ncbiConfigured = Boolean(secretsStatus?.ncbi.configured);
  const hetopConfigured = Boolean(secretsStatus?.hetop.configured);
  const openaiUpdatedLabel = formatSecretDate(secretsStatus?.openai.updatedAt ?? null, locale);
  const ncbiUpdatedLabel = formatSecretDate(secretsStatus?.ncbi.updatedAt ?? null, locale);
  const hetopUpdatedLabel = formatSecretDate(secretsStatus?.hetop.updatedAt ?? null, locale);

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

  const handleCloseModal = () => {
    clearLinkCallbackNotice();
    onClose();
  };

  const activeIdentityFeedback =
    identityFeedback ?? (linkCallbackNotice ? resolveLinkNoticeFeedback(linkCallbackNotice) : null);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-xl overflow-hidden shadow-xl flex flex-col max-h-[90vh]">
        {/* En-tête sobre */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 bg-slate-50/70">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-600 shrink-0">
              <Settings className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 leading-tight">
                {t.settingsModal.title}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {t.settingsModal.subtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCloseModal}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Corps de la modale */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1 text-sm text-slate-700">
          {/* Note discrète sur le chiffrement serveur AES-256-GCM */}
          <div className="px-3.5 py-2.5 rounded-xl bg-indigo-50/60 border border-indigo-200/80 flex items-center gap-2.5 text-xs text-indigo-900">
            <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0" />
            <span>{t.settingsModal.vaultSecurityNote}</span>
          </div>

          {/* Bandeau d'état discret */}
          <div
            className={`px-4 py-3 rounded-xl border flex items-center justify-between gap-3 ${
              isStatusOnline
                ? 'bg-emerald-50/60 border-emerald-200'
                : isStatusError
                  ? 'bg-rose-50/60 border-rose-200'
                  : 'bg-slate-50 border-slate-200'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  isChecking
                    ? 'bg-indigo-500 animate-pulse'
                    : isStatusOnline
                      ? 'bg-emerald-500'
                      : isStatusError
                        ? 'bg-rose-500'
                        : 'bg-amber-500'
                }`}
              />
              <span
                className={`text-xs font-medium break-words ${
                  isStatusOnline
                    ? 'text-emerald-900'
                    : isStatusError
                      ? 'text-rose-900'
                      : 'text-slate-800'
                }`}
              >
                {statusText}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleTestConnection()}
              disabled={isChecking || (!openaiConfigured && !openaiKeyInput.trim())}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
              <span>
                {isChecking ? t.settingsModal.testingConnectionBtn : t.settingsModal.testConnectionBtn}
              </span>
            </button>
          </div>

          {/* Section 1 : Clé API OpenAI (coffre serveur) et modèles */}
          <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-slate-800">
                  {t.settingsModal.sectionApiAndModels}
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold font-mono ${
                    openaiConfigured
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-slate-100 text-slate-500 border border-slate-200'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      openaiConfigured ? 'bg-emerald-500' : 'bg-slate-400'
                    }`}
                  />
                  <span>
                    {formatConfiguredBadge(
                      secretsStatus?.openai,
                      t.settingsModal.secretStatusConfigured,
                      t.settingsModal.secretStatusUnconfigured
                    )}
                  </span>
                </span>
              </div>
              <a
                href="https://platform.openai.com/api-keys"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
              >
                <Key className="w-3 h-3" />
                <span>{t.settingsModal.getApiKeyLink}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            {openaiUpdatedLabel && (
              <p className="text-[11px] text-slate-500">
                {t.settingsModal.secretUpdatedAt.replace('{date}', openaiUpdatedLabel)}
              </p>
            )}

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">
                {t.settingsModal.apiKeyLabelOpenai}
              </label>
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                aria-label={t.settingsModal.apiKeyLabelOpenai}
                value={openaiKeyInput}
                onChange={(e) => {
                  setOpenaiFeedback(null);
                  setOpenaiKeyInput(e.target.value);
                }}
                className={`w-full px-3 py-2 rounded-lg bg-white text-slate-900 text-xs font-mono focus:outline-none focus:border-indigo-600 border ${
                  openaiConfigured
                    ? 'border-slate-300 placeholder:text-slate-600'
                    : 'border-amber-300 placeholder:text-slate-400'
                }`}
                placeholder={
                  openaiConfigured
                    ? buildMaskedSecretPlaceholder(secretsStatus?.openai.hint)
                    : t.settingsModal.apiKeyPlaceholderOpenai
                }
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isSavingOpenai || !openaiKeyInput.trim()}
                  onClick={() => void handleSaveOpenaiSecret()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-[11px] font-semibold cursor-pointer disabled:cursor-not-allowed"
                >
                  <span>
                    {isSavingOpenai ? t.settingsModal.secretSavingBtn : t.settingsModal.secretSaveBtn}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={isChecking || (!openaiConfigured && !openaiKeyInput.trim())}
                  onClick={() => void handleTestConnection()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${isChecking ? 'animate-spin' : ''}`} />
                  <span>{t.settingsModal.testConnectionBtn}</span>
                </button>
                {openaiConfigured && (
                  <button
                    type="button"
                    disabled={isDeletingOpenai}
                    onClick={() => void handleDeleteOpenaiSecret()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 text-[11px] font-semibold cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>{t.settingsModal.secretDeleteBtn}</span>
                  </button>
                )}
              </div>
              {openaiFeedback && <SecretFeedbackBanner feedback={openaiFeedback} />}
            </div>

            <div className="space-y-3 pt-2 border-t border-slate-200">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  {t.settingsModal.fastModelLabel}
                </label>
                <select
                  value={validateOpenAiModel(config.fastModel, DEFAULT_FAST_MODEL)}
                  onChange={(e) => setConfig({ ...config, fastModel: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-slate-900 text-xs font-mono focus:outline-none focus:border-indigo-600"
                >
                  {OPENAI_ALLOWED_MODELS.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">
                  {t.settingsModal.reasoningModelLabel}
                </label>
                <select
                  value={validateOpenAiModel(config.reasoningModel, DEFAULT_REASONING_MODEL)}
                  onChange={(e) => setConfig({ ...config, reasoningModel: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-slate-900 text-xs font-mono focus:outline-none focus:border-indigo-600"
                >
                  {OPENAI_ALLOWED_MODELS.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Section 2 : Accès aux bases médicales — NCBI PubMed + HeTOP (coffre serveur) */}
          <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 space-y-4">
            <div className="text-xs font-semibold text-slate-800">
              {t.settingsModal.sectionMedicalBases}
            </div>

            {/* 2a. Clé API NCBI PubMed (chiffrée côté serveur, gabarit harmonisé) */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <label className="text-xs font-medium text-slate-700">
                    {t.settingsModal.ncbiKeyLabel}
                  </label>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold font-mono ${
                      ncbiConfigured
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-500 border border-slate-200'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        ncbiConfigured ? 'bg-emerald-500' : 'bg-slate-400'
                      }`}
                    />
                    <span>
                      {formatConfiguredBadge(
                        secretsStatus?.ncbi,
                        t.settingsModal.secretStatusConfigured,
                        t.settingsModal.secretStatusUnconfigured
                      )}
                    </span>
                  </span>
                </div>
                <a
                  href="https://www.ncbi.nlm.nih.gov/account/settings/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
                >
                  <Key className="w-3 h-3" />
                  <span>{t.settingsModal.ncbiKeyLink}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              {ncbiUpdatedLabel && (
                <p className="text-[11px] text-slate-500">
                  {t.settingsModal.secretUpdatedAt.replace('{date}', ncbiUpdatedLabel)}
                </p>
              )}

              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                aria-label={t.settingsModal.ncbiKeyLabel}
                value={ncbiKeyInput}
                onChange={(e) => {
                  setNcbiFeedback(null);
                  setNcbiKeyInput(e.target.value);
                }}
                className={`w-full px-3 py-2 rounded-lg bg-white text-slate-900 text-xs font-mono focus:outline-none focus:border-indigo-600 border ${
                  ncbiConfigured
                    ? 'border-slate-300 placeholder:text-slate-600'
                    : 'border-amber-300 placeholder:text-slate-400'
                }`}
                placeholder={
                  ncbiConfigured
                    ? buildMaskedSecretPlaceholder(secretsStatus?.ncbi.hint)
                    : t.settingsModal.ncbiKeyPlaceholder
                }
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-500">
                  {t.settingsModal.ncbiKeyHelp}
                </p>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isSavingNcbi || !ncbiKeyInput.trim()}
                    onClick={() => void handleSaveNcbiSecret()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-[11px] font-semibold cursor-pointer disabled:cursor-not-allowed"
                  >
                    <span>
                      {isSavingNcbi ? t.settingsModal.secretSavingBtn : t.settingsModal.secretSaveBtn}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={isCheckingNcbi || (!ncbiConfigured && ncbiKeyInput.trim().length < 8)}
                    onClick={() => void handleTestNcbi()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${isCheckingNcbi ? 'animate-spin' : ''}`} />
                    <span>{isCheckingNcbi ? t.settingsModal.ncbiTestingBtn : t.settingsModal.ncbiTestBtn}</span>
                  </button>
                  {ncbiConfigured && (
                    <button
                      type="button"
                      disabled={isDeletingNcbi}
                      onClick={() => void handleDeleteNcbiSecret()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 text-[11px] font-semibold cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>{t.settingsModal.secretDeleteBtn}</span>
                    </button>
                  )}
                </div>
              </div>

              {ncbiFeedback && <SecretFeedbackBanner feedback={ncbiFeedback} />}
            </div>

            {/* 2b. Compte HeTOP / CISMeF (chiffré côté serveur, gabarit harmonisé) */}
            <div className="pt-3 border-t border-slate-200 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-medium text-slate-700">
                    {t.settingsModal.hetopTitle}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold font-mono ${
                      hetopConfigured
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-500 border border-slate-200'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        hetopConfigured ? 'bg-emerald-500' : 'bg-slate-400'
                      }`}
                    />
                    <span>
                      {formatConfiguredBadge(
                        secretsStatus?.hetop,
                        t.settingsModal.secretStatusConfigured,
                        t.settingsModal.hetopStatusUnconfigured
                      )}
                    </span>
                  </span>
                </div>
                <a
                  href="https://www.hetop.eu/hetop/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
                >
                  <span>{t.settingsModal.hetopLink}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              {hetopUpdatedLabel && (
                <p className="text-[11px] text-slate-500">
                  {t.settingsModal.secretUpdatedAt.replace('{date}', hetopUpdatedLabel)}
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600">
                    {t.settingsModal.hetopUsernameLabel}
                  </label>
                  <input
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={hetopUser}
                    onChange={(e) => {
                      setHetopFeedback(null);
                      setHetopUser(e.target.value);
                    }}
                    className={`w-full px-3 py-2 rounded-lg bg-white text-slate-900 text-xs focus:outline-none focus:border-indigo-600 border ${
                      hetopConfigured
                        ? 'border-slate-300 font-mono placeholder:text-slate-600'
                        : 'border-amber-300 placeholder:text-slate-400'
                    }`}
                    placeholder={
                      hetopConfigured
                        ? buildMaskedSecretPlaceholder(secretsStatus?.hetop.hint)
                        : t.settingsModal.hetopUsernamePlaceholder
                    }
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600">
                    {t.settingsModal.hetopPasswordLabel}
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={hetopPass}
                    onChange={(e) => {
                      setHetopFeedback(null);
                      setHetopPass(e.target.value);
                    }}
                    className={`w-full px-3 py-2 rounded-lg bg-white text-slate-900 text-xs focus:outline-none focus:border-indigo-600 border ${
                      hetopConfigured
                        ? 'border-slate-300 font-mono placeholder:text-slate-600'
                        : 'border-amber-300 placeholder:text-slate-400'
                    }`}
                    placeholder={
                      hetopConfigured
                        ? buildMaskedSecretPlaceholder(null)
                        : t.settingsModal.hetopPasswordPlaceholder
                    }
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-500">
                  {t.settingsModal.hetopHelp}
                </p>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isSavingHetop || !hetopUser.trim() || !hetopPass.trim()}
                    onClick={() => void handleSaveHetopSecret()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-[11px] font-semibold cursor-pointer disabled:cursor-not-allowed"
                  >
                    <span>
                      {isSavingHetop ? t.settingsModal.secretSavingBtn : t.settingsModal.secretSaveBtn}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={isCheckingHetop || (!hetopConfigured && (!hetopUser.trim() || !hetopPass.trim()))}
                    onClick={() => void handleTestHetop()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${isCheckingHetop ? 'animate-spin' : ''}`} />
                    <span>{t.settingsModal.hetopTestBtn}</span>
                  </button>
                  {hetopConfigured && (
                    <button
                      type="button"
                      disabled={isDeletingHetop}
                      onClick={() => void handleDeleteHetopSecret()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 text-[11px] font-semibold cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>{t.settingsModal.secretDeleteBtn}</span>
                    </button>
                  )}
                </div>
              </div>

              {hetopFeedback && <SecretFeedbackBanner feedback={hetopFeedback} />}
            </div>
          </div>

          {/* Section 3 : Comptes liés (Google, Microsoft, ORCID) */}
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

            {activeIdentityFeedback && <SecretFeedbackBanner feedback={activeIdentityFeedback} />}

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
                    className="px-3 py-2.5 rounded-lg bg-white border border-slate-200 flex items-center justify-between gap-3"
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
        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500 flex items-center gap-1.5 min-w-0">
            {savedSuccess ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span className="font-semibold text-emerald-700">
                  {t.settingsModal.footerSavedFeedback}
                </span>
              </>
            ) : clearedSuccess ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span className="font-semibold text-amber-700">
                  {t.settingsModal.footerClearedFeedback}
                </span>
              </>
            ) : (
              <span>{t.settingsModal.footerLocalNote}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleClearAllCredentials()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{t.settingsModal.clearKeysBtn}</span>
            </button>
            <button
              type="button"
              onClick={handleCloseModal}
              className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              {t.settingsModal.closeBtn}
            </button>
            <button
              type="button"
              disabled={isSavingAll}
              onClick={() => void handleSave()}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {isSavingAll ? t.settingsModal.secretSavingBtn : t.settingsModal.saveBtn}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
