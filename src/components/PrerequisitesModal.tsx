import { useState, useEffect, useRef } from 'react';
import {
  Stethoscope,
  Key,
  Database,
  FileText,
  ExternalLink,
  RefreshCw,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  XCircle
} from 'lucide-react';
import {
  testNcbiConnection,
  NcbiConnectionTestResult
} from '../services/pubmedApi';
import {
  resetHetopCircuitBreaker,
  testHetopConnection
} from '../services/hetopService';
import {
  getAiConfig,
  testAiConnectionLive,
  LiveAiConnectionResult
} from '../services/localAiService';
import {
  buildMaskedSecretPlaceholder,
  saveSecret,
  runInitialSetupValidation,
  type SecretProvider
} from '../services/secretsService';
import { useAuth } from '../contexts/AuthContext';
import { useTranslation } from '../i18n';

interface PrerequisitesModalProps {
  readonly isOpen: boolean;
  readonly onSuccess: () => void;
  /** Mode intégré dans le wizard d'onboarding (étape 2/3) : conserve la validation sans fermer la modale et affiche Retour / Suivant. */
  readonly embedded?: boolean;
  readonly onBack?: () => void;
  readonly onNextStep?: () => void;
  readonly onValidatingChange?: (validating: boolean) => void;
}

function PrerequisiteFeedbackBox({
  ok,
  message
}: {
  readonly ok: boolean;
  readonly message: string;
}) {
  return (
    <div
      className={`px-3 py-2 rounded-lg border flex items-center gap-2 text-xs font-medium ${
        ok
          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
          : 'bg-rose-50 border-rose-200 text-rose-800'
      }`}
    >
      {ok ? (
        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
      ) : (
        <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
      )}
      <span>{message}</span>
    </div>
  );
}

export default function PrerequisitesModal({
  isOpen,
  onSuccess,
  embedded = false,
  onBack,
  onNextStep,
  onValidatingChange
}: PrerequisitesModalProps) {
  const { t } = useTranslation();
  const { secretsStatus, refreshSecretsStatus } = useAuth();
  const [apiKey, setApiKey] = useState<string>('');

  const [aiStatus, setAiStatus] = useState<LiveAiConnectionResult | null>(null);
  const [isTestingAi, setIsTestingAi] = useState<boolean>(false);

  const [ncbiKey, setNcbiKeyState] = useState<string>('');
  const [ncbiStatus, setNcbiStatus] = useState<NcbiConnectionTestResult | null>(null);

  const isValidatingRef = useRef<boolean>(false);
  const aiTestEpochRef = useRef<number>(0);
  const ncbiTestEpochRef = useRef<number>(0);
  const hetopTestEpochRef = useRef<number>(0);
  const [isTestingNcbi, setIsTestingNcbi] = useState<boolean>(false);

  const [hetopUser, setHetopUser] = useState<string>('');
  const [hetopPass, setHetopPass] = useState<string>('');
  const [hetopStatus, setHetopStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [isTestingHetop, setIsTestingHetop] = useState<boolean>(false);

  const [isValidating, setIsValidating] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [failedProviders, setFailedProviders] = useState<readonly SecretProvider[]>([]);

  const [prevIsOpen, setPrevIsOpen] = useState<boolean>(isOpen);
  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setApiKey('');
      setNcbiKeyState('');
      setHetopUser('');
      setHetopPass('');
      setAiStatus(null);
      setNcbiStatus(null);
      setHetopStatus(null);
      setSaveError(null);
      setFailedProviders([]);
    }
  }

  const isOpenAiConfiguredOnServer = Boolean(secretsStatus?.openai.configured);
  const isOpenAiValidatedOnServer = Boolean(secretsStatus?.openai.isValidated);
  const isNcbiConfiguredOnServer = Boolean(secretsStatus?.ncbi.configured);
  const isNcbiValidatedOnServer = Boolean(secretsStatus?.ncbi.isValidated);
  const isHetopConfiguredOnServer = Boolean(secretsStatus?.hetop.configured);
  const isHetopValidatedOnServer = Boolean(secretsStatus?.hetop.isValidated);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;

    const init = async () => {
      if (!active) return;
      await refreshSecretsStatus();
    };
    void init();
    return () => {
      active = false;
    };
  }, [isOpen, refreshSecretsStatus]);

  const handleTestAiConnection = async () => {
    if (isValidatingRef.current || isTestingAi) return;
    const epoch = ++aiTestEpochRef.current;
    setIsTestingAi(true);
    try {
      const trimmed = apiKey.trim();
      const res = await testAiConnectionLive({
        ...getAiConfig(),
        provider: 'openai',
        apiKey: trimmed
      });
      if (epoch !== aiTestEpochRef.current) return;
      setAiStatus(res);
      if (!trimmed) {
        void refreshSecretsStatus();
      }
    } finally {
      if (epoch === aiTestEpochRef.current) {
        setIsTestingAi(false);
      }
    }
  };

  const handleTestNcbiConnection = async () => {
    if (isValidatingRef.current || isTestingNcbi) return;
    const epoch = ++ncbiTestEpochRef.current;
    setIsTestingNcbi(true);
    try {
      const trimmed = ncbiKey.trim();
      const res = trimmed ? await testNcbiConnection(trimmed) : await testNcbiConnection();
      if (epoch !== ncbiTestEpochRef.current) return;
      setNcbiStatus(res);
      if (!trimmed) {
        void refreshSecretsStatus();
      }
    } finally {
      if (epoch === ncbiTestEpochRef.current) {
        setIsTestingNcbi(false);
      }
    }
  };

  const handleTestHetop = async () => {
    if (isValidatingRef.current || isTestingHetop) return;
    const epoch = ++hetopTestEpochRef.current;
    setIsTestingHetop(true);
    try {
      const hasDraft = Boolean(hetopUser.trim() && hetopPass.trim());
      const res = hasDraft
        ? await testHetopConnection(hetopUser.trim(), hetopPass.trim())
        : await testHetopConnection();
      if (epoch !== hetopTestEpochRef.current) return;
      setHetopStatus({ ok: res.success, message: res.message });
      if (!hasDraft) {
        void refreshSecretsStatus();
      }
    } finally {
      if (epoch === hetopTestEpochRef.current) {
        setIsTestingHetop(false);
      }
    }
  };

  const trimmedOpenAi = apiKey.trim();
  const trimmedNcbi = ncbiKey.trim();
  const trimmedHetopUser = hetopUser.trim();
  const trimmedHetopPass = hetopPass.trim();

  const hasOpenAiReady =
    trimmedOpenAi.length > 0 ? trimmedOpenAi.length >= 10 : isOpenAiConfiguredOnServer;
  const hasNcbiReady =
    trimmedNcbi.length > 0 ? trimmedNcbi.length >= 8 : isNcbiConfiguredOnServer;
  const hasHetopDraft = Boolean(trimmedHetopUser && trimmedHetopPass);
  const hasPartialHetopDraft = Boolean(trimmedHetopUser || trimmedHetopPass) && !hasHetopDraft;
  const hasHetopReady = hasHetopDraft
    ? true
    : hasPartialHetopDraft
      ? false
      : isHetopConfiguredOnServer;

  const isAnyProviderTesting = isTestingAi || isTestingNcbi || isTestingHetop;
  const canValidate = hasOpenAiReady && hasNcbiReady && hasHetopReady;

  const handleValidateAndEnter = async () => {
    if (!canValidate || isValidatingRef.current || isValidating || isAnyProviderTesting) return;
    isValidatingRef.current = true;
    // Invalide tout test individuel antérieur encore en vol
    aiTestEpochRef.current += 1;
    ncbiTestEpochRef.current += 1;
    hetopTestEpochRef.current += 1;
    setIsValidating(true);
    onValidatingChange?.(true);
    setSaveError(null);
    setFailedProviders([]);

    let latestAiResult: LiveAiConnectionResult | null = null;
    let latestNcbiResult: NcbiConnectionTestResult | null = null;
    let latestHetopResult: { ok: boolean; message: string } | null = null;

    try {
      const validation = await runInitialSetupValidation({
        openaiKeyInput: apiKey,
        ncbiKeyInput: ncbiKey,
        hetopUserInput: hetopUser,
        hetopPassInput: hetopPass,
        saveOpenAi: (key) => saveSecret('openai', { apiKey: key }),
        saveNcbi: (key) => saveSecret('ncbi', { apiKey: key }),
        saveHetop: (username, password) => saveSecret('hetop', { username, password }),
        onSavedProvider: (provider) => {
          if (provider === 'openai') setApiKey('');
          if (provider === 'ncbi') setNcbiKeyState('');
          if (provider === 'hetop') {
            setHetopUser('');
            setHetopPass('');
            resetHetopCircuitBreaker();
          }
        },
        onTestingChange: (provider, testing) => {
          if (provider === 'openai') setIsTestingAi(testing);
          if (provider === 'ncbi') setIsTestingNcbi(testing);
          if (provider === 'hetop') setIsTestingHetop(testing);
        },
        testOpenAi: async () => {
          const res = await testAiConnectionLive(getAiConfig());
          latestAiResult = res;
          setAiStatus(res);
          return { ok: res.online, message: res.message };
        },
        testNcbi: async () => {
          const res = await testNcbiConnection();
          latestNcbiResult = res;
          setNcbiStatus(res);
          return { ok: res.ok, message: res.message };
        },
        testHetop: async () => {
          const res = await testHetopConnection();
          const mapped = { ok: res.success, message: res.message };
          latestHetopResult = mapped;
          setHetopStatus(mapped);
          return mapped;
        }
      });

      if (!latestAiResult) {
        const cfg = getAiConfig();
        setAiStatus({
          online: validation.openai.ok,
          provider: 'OpenAI',
          models: [],
          activeModel: cfg.reasoningModel,
          batchModel: cfg.fastModel,
          message: validation.openai.message
        });
      }
      if (!latestNcbiResult) {
        setNcbiStatus({ ok: validation.ncbi.ok, latencyMs: 0, message: validation.ncbi.message });
      }
      if (!latestHetopResult) {
        setHetopStatus({ ok: validation.hetop.ok, message: validation.hetop.message });
      }

      await refreshSecretsStatus();

      if (validation.allPassed) {
        onSuccess();
      } else {
        setFailedProviders(validation.failedProviders);
      }
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : 'Erreur lors de la sauvegarde sécurisée.');
      await refreshSecretsStatus().catch(() => {});
    } finally {
      isValidatingRef.current = false;
      setIsValidating(false);
      onValidatingChange?.(false);
    }
  };

  if (!isOpen) return null;

  const hasNcbiInput = trimmedNcbi.length >= 8;
  const hasHetopInput = hasHetopDraft;

  const providerLabel = (provider: SecretProvider): string => {
    if (provider === 'openai') return t.prerequisitesModal.providerLabelOpenai;
    if (provider === 'ncbi') return t.prerequisitesModal.providerLabelNcbi;
    return t.prerequisitesModal.providerLabelHetop;
  };

  const validationSummaryError =
    failedProviders.length > 0
      ? t.prerequisitesModal.validationFailedSummary.replace(
          '{providers}',
          failedProviders.map(providerLabel).join(', ')
        )
      : null;

  const isOpenAiFailed = Boolean(aiStatus && !aiStatus.online);
  const isNcbiFailed = Boolean(ncbiStatus && !ncbiStatus.ok);
  const isHetopFailed = Boolean(hetopStatus && !hetopStatus.ok);

  const isOpenAiValidated =
    aiStatus?.online === true ||
    (aiStatus === null && !trimmedOpenAi && isOpenAiConfiguredOnServer && isOpenAiValidatedOnServer);
  const isNcbiValidated =
    ncbiStatus?.ok === true ||
    (ncbiStatus === null && !trimmedNcbi && isNcbiConfiguredOnServer && isNcbiValidatedOnServer);
  const isHetopValidated =
    hetopStatus?.ok === true ||
    (hetopStatus === null && !trimmedHetopUser && !trimmedHetopPass && isHetopConfiguredOnServer && isHetopValidatedOnServer);

  const hasUnsavedKeyDraft = Boolean(
    trimmedOpenAi || trimmedNcbi || trimmedHetopUser || trimmedHetopPass
  );
  const allThreeValidatedNow =
    isOpenAiValidated && isNcbiValidated && isHetopValidated && !hasUnsavedKeyDraft;

  const bodyContent = (
    <div className="p-6 overflow-y-auto space-y-5 flex-1 text-xs text-slate-700">
          {saveError && <PrerequisiteFeedbackBox ok={false} message={saveError} />}
          {validationSummaryError && (
            <PrerequisiteFeedbackBox ok={false} message={validationSummaryError} />
          )}

          {/* Bandeau d'aide pleine largeur vers le guide illustré de première connexion */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl border border-indigo-200/80 bg-indigo-50/60">
            <div className="flex items-start gap-2.5">
              <FileText className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
              <div className="text-xs leading-relaxed">
                <span className="font-semibold text-indigo-950">
                  {t.prerequisitesModal.guideBannerTitle}
                </span>{' '}
                <span className="text-indigo-900/80">
                  {t.prerequisitesModal.guideBannerDesc}
                </span>
              </div>
            </div>
            <a
              href="/docs/guide_premiere_connexion_meshcraft.pdf"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 bg-white hover:bg-indigo-600 hover:text-white hover:border-indigo-600 text-indigo-700 text-xs font-semibold shadow-2xs transition-colors shrink-0"
            >
              <span>{t.prerequisitesModal.guidePdfLabel}</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          {/* Bloc 1 : Clé API OpenAI (Requis) */}
          <div
            className={`p-4 rounded-xl border space-y-3.5 shadow-2xs transition-colors ${
              isOpenAiFailed
                ? 'bg-rose-50/40 border-rose-300'
                : isOpenAiConfiguredOnServer && isOpenAiValidated
                  ? 'bg-emerald-50/40 border-emerald-200'
                  : !isOpenAiConfiguredOnServer
                    ? 'bg-white border-amber-200/90'
                    : 'bg-white border-slate-200'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-bold text-slate-900">
                  {t.prerequisitesModal.aiBlockTitle}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">
                  {t.prerequisitesModal.badgeRequired}
                </span>
                {isTestingAi ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                    <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                    <span>{t.prerequisitesModal.statusTestingBadge}</span>
                  </span>
                ) : isOpenAiValidated ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold font-mono">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    <span>
                      {t.prerequisitesModal.statusValidatedBadge}{' '}
                      {!trimmedOpenAi ? secretsStatus?.openai.hint || '' : ''}
                    </span>
                  </span>
                ) : isOpenAiConfiguredOnServer ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold font-mono">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    <span>
                      {t.prerequisitesModal.statusPendingValidationBadge}{' '}
                      {secretsStatus?.openai.hint || ''}
                    </span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    <span>{t.prerequisitesModal.statusMissingBadge}</span>
                  </span>
                )}
              </div>

              <a
                href="https://platform.openai.com/api-keys"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
              >
                <span>{t.prerequisitesModal.aiPortalOpenai}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                aria-label={t.prerequisitesModal.aiKeyLabelOpenai}
                value={apiKey}
                onChange={(e) => {
                  setAiStatus(null);
                  setFailedProviders((prev) => prev.filter((p) => p !== 'openai'));
                  setApiKey(e.target.value);
                }}
                placeholder={
                  isOpenAiConfiguredOnServer
                    ? buildMaskedSecretPlaceholder(secretsStatus?.openai.hint)
                    : t.prerequisitesModal.aiKeyPlaceholderOpenai
                }
                className={`flex-1 px-3 py-2 rounded-lg bg-white text-slate-900 font-mono text-xs focus:outline-none focus:border-indigo-600 border ${
                  isOpenAiConfiguredOnServer
                    ? 'border-slate-300 placeholder:text-slate-600'
                    : 'border-amber-300 placeholder:text-slate-400'
                }`}
              />
              <button
                type="button"
                disabled={isValidating || isTestingAi || (!isOpenAiConfiguredOnServer && apiKey.trim().length < 10)}
                onClick={() => void handleTestAiConnection()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 disabled:opacity-50 text-slate-700 text-xs font-semibold cursor-pointer shrink-0 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isTestingAi ? 'animate-spin' : ''}`} />
                <span>
                  {isTestingAi ? t.prerequisitesModal.testingAiBtn : t.prerequisitesModal.testAiBtn}
                </span>
              </button>
            </div>

            {aiStatus ? (
              <PrerequisiteFeedbackBox ok={aiStatus.online} message={aiStatus.message} />
            ) : isOpenAiValidated ? (
              <p className="text-[11px] text-emerald-700">
                {t.prerequisitesModal.openaiCreditNote}
              </p>
            ) : (
              <p className="text-[11px] text-slate-500">
                {isOpenAiConfiguredOnServer || apiKey.trim().length >= 10
                  ? t.prerequisitesModal.aiStatusReadyHint
                  : t.prerequisitesModal.aiStatusMissingHint}
              </p>
            )}
          </div>

          {/* Bloc 2 : Clé API NCBI PubMed (Requis) */}
          <div
            className={`p-4 rounded-xl border space-y-3 shadow-2xs transition-colors ${
              isNcbiFailed
                ? 'bg-rose-50/40 border-rose-300'
                : isNcbiConfiguredOnServer && isNcbiValidated
                  ? 'bg-emerald-50/40 border-emerald-200'
                  : !isNcbiConfiguredOnServer
                    ? 'bg-white border-amber-200/90'
                    : 'bg-white border-slate-200'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <Key className="w-4 h-4 text-slate-500" />
                <span className="text-xs font-bold text-slate-800">
                  {t.prerequisitesModal.ncbiBlockTitle}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">
                  {t.prerequisitesModal.badgeRequired}
                </span>
                {isTestingNcbi ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                    <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                    <span>{t.prerequisitesModal.statusTestingBadge}</span>
                  </span>
                ) : isNcbiValidated ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold font-mono">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    <span>
                      {t.prerequisitesModal.statusValidatedBadge}{' '}
                      {!hasNcbiInput ? secretsStatus?.ncbi.hint || '' : ''}
                    </span>
                  </span>
                ) : (isNcbiConfiguredOnServer || hasNcbiInput) ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold font-mono">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    <span>
                      {isNcbiConfiguredOnServer && !hasNcbiInput
                        ? `${t.prerequisitesModal.statusPendingValidationBadge} ${secretsStatus?.ncbi.hint || ''}`.trim()
                        : t.prerequisitesModal.statusPendingValidationBadge}
                    </span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    <span>{t.prerequisitesModal.statusMissingBadge}</span>
                  </span>
                )}
              </div>

              <a
                href="https://account.ncbi.nlm.nih.gov/settings/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
              >
                <span>{t.prerequisitesModal.ncbiPortalLink}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={ncbiKey}
                onChange={(e) => {
                  setNcbiStatus(null);
                  setFailedProviders((prev) => prev.filter((p) => p !== 'ncbi'));
                  setNcbiKeyState(e.target.value);
                }}
                placeholder={
                  isNcbiConfiguredOnServer
                    ? buildMaskedSecretPlaceholder(secretsStatus?.ncbi.hint)
                    : t.prerequisitesModal.ncbiPlaceholder
                }
                className={`flex-1 px-3 py-2 rounded-lg bg-white text-slate-900 font-mono text-xs focus:outline-none focus:border-indigo-600 border ${
                  isNcbiConfiguredOnServer
                    ? 'border-slate-300 placeholder:text-slate-600'
                    : 'border-amber-300 placeholder:text-slate-400'
                }`}
              />
              <button
                type="button"
                disabled={isValidating || isTestingNcbi || (!isNcbiConfiguredOnServer && !hasNcbiInput)}
                onClick={() => void handleTestNcbiConnection()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 disabled:opacity-50 text-slate-700 text-xs font-semibold cursor-pointer shrink-0 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isTestingNcbi ? 'animate-spin' : ''}`} />
                <span>
                  {isTestingNcbi ? t.prerequisitesModal.ncbiTestingBtn : t.prerequisitesModal.ncbiTestBtn}
                </span>
              </button>
            </div>

            {ncbiStatus ? (
              <PrerequisiteFeedbackBox ok={ncbiStatus.ok} message={ncbiStatus.message} />
            ) : (
              <p className="text-[11px] text-slate-500 leading-relaxed">
                {t.prerequisitesModal.ncbiHelp}
              </p>
            )}
          </div>

          {/* Bloc 3 : Identifiants HeTOP / CISMeF (Requis) */}
          <div
            className={`p-4 rounded-xl border space-y-3 shadow-2xs transition-colors ${
              isHetopFailed
                ? 'bg-rose-50/40 border-rose-300'
                : isHetopConfiguredOnServer && isHetopValidated
                  ? 'bg-emerald-50/40 border-emerald-200'
                  : !isHetopConfiguredOnServer
                    ? 'bg-white border-amber-200/90'
                    : 'bg-white border-slate-200'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <Database className="w-4 h-4 text-slate-500" />
                <span className="text-xs font-bold text-slate-800">
                  {t.prerequisitesModal.hetopBlockTitle}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">
                  {t.prerequisitesModal.badgeRequired}
                </span>
                {isTestingHetop ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                    <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                    <span>{t.prerequisitesModal.statusTestingBadge}</span>
                  </span>
                ) : isHetopValidated ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold font-mono">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    <span>
                      {t.prerequisitesModal.statusValidatedBadge}{' '}
                      {!hasHetopInput ? secretsStatus?.hetop.hint || '' : ''}
                    </span>
                  </span>
                ) : (hasHetopInput || isHetopConfiguredOnServer) ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold font-mono">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    <span>
                      {isHetopConfiguredOnServer && !hasHetopInput
                        ? `${t.prerequisitesModal.statusPendingValidationBadge} ${secretsStatus?.hetop.hint || ''}`.trim()
                        : t.prerequisitesModal.statusPendingValidationBadge}
                    </span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    <span>{t.prerequisitesModal.statusMissingBadge}</span>
                  </span>
                )}
              </div>

              <a
                href="https://www.hetop.eu/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
              >
                <span>{t.prerequisitesModal.hetopPortalLink}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-600">
                  {t.prerequisitesModal.hetopUsernameLabel}
                </label>
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={hetopUser}
                  onChange={(e) => {
                    setHetopUser(e.target.value);
                    setHetopStatus(null);
                    setFailedProviders((prev) => prev.filter((p) => p !== 'hetop'));
                  }}
                  placeholder={
                    isHetopConfiguredOnServer
                      ? buildMaskedSecretPlaceholder(secretsStatus?.hetop.hint)
                      : t.prerequisitesModal.hetopUsernamePlaceholder
                  }
                  className={`w-full px-3 py-2 rounded-lg bg-white text-slate-900 text-xs focus:outline-none focus:border-indigo-600 border ${
                    isHetopConfiguredOnServer
                      ? 'border-slate-300 font-mono placeholder:text-slate-600'
                      : 'border-amber-300 placeholder:text-slate-400'
                  }`}
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-slate-600">
                  {t.prerequisitesModal.hetopPasswordLabel}
                </label>
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={hetopPass}
                  onChange={(e) => {
                    setHetopPass(e.target.value);
                    setHetopStatus(null);
                    setFailedProviders((prev) => prev.filter((p) => p !== 'hetop'));
                  }}
                  placeholder={
                    isHetopConfiguredOnServer
                      ? buildMaskedSecretPlaceholder(null)
                      : t.prerequisitesModal.hetopPasswordPlaceholder
                  }
                  className={`w-full px-3 py-2 rounded-lg bg-white text-slate-900 text-xs focus:outline-none focus:border-indigo-600 border ${
                    isHetopConfiguredOnServer
                      ? 'border-slate-300 font-mono placeholder:text-slate-600'
                      : 'border-amber-300 placeholder:text-slate-400'
                  }`}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-slate-500 flex-1 min-w-[200px]">
                {t.prerequisitesModal.hetopHelp}
              </p>
              {(hasHetopInput || isHetopConfiguredOnServer) && (
                <button
                  type="button"
                  disabled={isValidating || isTestingHetop}
                  onClick={() => void handleTestHetop()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-700 text-[11px] font-semibold cursor-pointer shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${isTestingHetop ? 'animate-spin' : ''}`} />
                  <span>
                    {isTestingHetop ? t.prerequisitesModal.hetopTestingBtn : t.prerequisitesModal.hetopTestBtn}
                  </span>
                </button>
              )}
            </div>

            {hetopStatus && (
              <PrerequisiteFeedbackBox ok={hetopStatus.ok} message={hetopStatus.message} />
            )}
          </div>
        </div>
  );

  if (embedded) {
    return (
      <>
        {bodyContent}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            {onBack && (
              <button
                type="button"
                disabled={isValidating}
                onClick={onBack}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{t.onboarding.backBtn}</span>
              </button>
            )}
            {allThreeValidatedNow ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>{t.onboarding.step2AllValidatedHint}</span>
              </span>
            ) : (
              <span className="text-[11px] text-slate-500">
                {canValidate
                  ? t.prerequisitesModal.footerHintReady
                  : t.prerequisitesModal.footerHintMissingAi}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!allThreeValidatedNow ? (
              <button
                type="button"
                disabled={!canValidate || isValidating || isAnyProviderTesting}
                onClick={() => void handleValidateAndEnter()}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                {isValidating ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-4 h-4" />
                )}
                <span>
                  {isValidating ? t.prerequisitesModal.validatingBtn : t.onboarding.step2ValidateBtn}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNextStep?.()}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm ring-2 ring-indigo-600/20 transition-colors cursor-pointer"
              >
                <span>{t.onboarding.nextBtn}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="prerequisites-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-50/95 backdrop-blur-xs"
    >
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl overflow-hidden shadow-xl flex flex-col max-h-[92vh]">
        {/* En-tête sobre thème clair */}
        <div className="px-6 py-5 border-b border-slate-200 bg-slate-50/70 flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-indigo-600 flex items-center justify-center text-white shrink-0 shadow-2xs">
            <Stethoscope className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h2
              id="prerequisites-modal-title"
              className="text-base sm:text-lg font-bold text-slate-900 tracking-tight"
            >
              {t.prerequisitesModal.title}
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              {t.prerequisitesModal.subtitle}
            </p>
          </div>
        </div>

        {/* Corps : 3 blocs harmonisés (OpenAI, NCBI PubMed, HeTOP) */}
        {bodyContent}

        {/* Pied de modale */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="text-[11px] text-slate-500">
            {canValidate
              ? t.prerequisitesModal.footerHintReady
              : t.prerequisitesModal.footerHintMissingAi}
          </span>

          <button
            type="button"
            disabled={!canValidate || isValidating || isAnyProviderTesting}
            onClick={() => void handleValidateAndEnter()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer disabled:cursor-not-allowed shrink-0"
          >
            {isValidating ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <ArrowRight className="w-4 h-4" />
            )}
            <span>
              {isValidating ? t.prerequisitesModal.validatingBtn : t.prerequisitesModal.validateBtn}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
