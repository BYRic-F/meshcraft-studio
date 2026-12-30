import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import Header, { WizardStepNumber } from './components/Header';
import PicoForm from './components/PicoForm';
import AgentStepper from './components/AgentStepper';
import EquationOutput from './components/EquationOutput';
import PrismaFlowchart from './components/PrismaFlowchart';
import HistoryDrawer from './components/HistoryDrawer';
import OnboardingModal from './components/OnboardingModal';
import VideoTutorialModal from './components/VideoTutorialModal';
import {
  readOnboardingCompleted,
  readOnboardingResumeStep,
  readOnboardingVideoSeen,
  resolveInitialOnboardingState,
  type OnboardingStep
} from './services/onboardingState';
import AiSettingsModal from './components/AiSettingsModal';
import AuthGate from './components/AuthGate';
import AdminUsersModal from './components/AdminUsersModal';
import AccountModal from './components/AccountModal';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { LanguageProvider, useTranslation } from './i18n';

import {
  runMultiAgentPipeline,
  applyIncrementalPatchPipeline,
  applyLocalQueryUpdateToResult,
  applyManualAiAuditReportToResult,
  applyAxisToggleToReviewState,
  buildEffectivePipelineSettings,
  buildQuerySyntax,
  isMappedBlockActive,
  normalizeLegacyPicoFingerprint,
  resolveFreshReviewSettings,
  resolvePostCommitNoOpFingerprint,
  resolveManualAuditContext,
  computePicoGenerationFingerprint,
  computeRefinementStateFingerprint,
  hasMissingPubMedTitleSample,
  isPubMedCountStaleForResult,
  shouldInvalidateScreeningForPubMedUpdate,
  shouldResetScreeningAfterPatchCommit,
  canAccessWizardStep,
  resolveAllPharmaClassesByGroupIdFromBlocks,
  PicoInputs,
  PipelineSettings,
  MappedBlock,
  CritiqueReport,
  normalizeAuditObservation
} from './services/multiAgentWorkflow';
import {
  applyQueryPatchTransaction,
  buildAxisPatchDiffPreview,
  buildPicoPreviewFromAxes,
  formatAppliedOpsChangesSummary
} from './services/queryPatchEngine';
import { generatePrismaSummaryData } from './services/prismaReport';
import { isHetopConfigured } from './services/hetopService';
import { hasNcbiApiKey, MAX_PUBMED_IMPORT_LIMIT } from './services/pubmedApi';
import { areAllRequiredSecretsValidated } from './services/secretsService';
import {
  checkLocalAiStatus,
  LocalModelStatus,
  aiProposeQueryPatch,
  AuditRefinementResult,
  getAiConfig,
  resolveActiveModelForTask,
  aiAuditAndCritiqueQuery,
  AxisMeshResolutionSummary,
  mapErrorToUserMessage,
  Rob2ArticleEvaluation,
  sanitizePicoConcept,
  stripInlineExclusionClauses,
  stripIatrogenicTermsFromOutcome
} from './services/localAiService';
import type { CompiledAxisInventory, StructuredAxis } from './types/structuredQuery';
import type { ScreenedArticle } from './services/agentScreener';
import {
  getArticleKey,
  type CorpusDeduplicationStats,
  type SourceImportBatch
} from './services/studyRecordTypes';
import type { ProsperoDraftRecord, ProsperoReviewProgress } from './services/prosperoService';
import {
  SavedReviewSnapshot,
  StorageQuotaExceededError,
  isQuotaExceededError,
  parseAndValidateReviewJson,
  resolveImportedReviewId,
  serializeReviewToJson,
  buildDefaultReviewTitle,
  hasMeaningfulDraftContent,
  computeReviewSummary,
  sanitizeSearchSettings
} from './services/reviewStorageService';
import {
  createCloudReviewStorageAdapter,
  persistLocalDraftSnapshot,
  purgeLocalReviewDatabases,
  type CloudReviewStorageAdapter,
  type CloudSyncState
} from './services/cloudReviewStorageAdapter';
import { subscribeCrossTabEvents } from './services/crossTabSync';
import { registerAuthInvalidationListener } from './services/authService';
import {
  queryPubMedRust as queryPubMedLive,
  evaluatePressIndexDeterministic,
  finalizePressStatus
} from './services/rustEngineService';

type PipelineResultData = Awaited<ReturnType<typeof runMultiAgentPipeline>>;

const EMPTY_PICO_INPUTS: PicoInputs = {
  p: '',
  i: '',
  c: '',
  o: '',
  not: ''
};

const DEFAULT_SETTINGS: PipelineSettings = {
  strategy: 'balanced',
  qualifiers: [],
  filters: ['humans_cochrane'],
  activePico: { p: true, i: true, c: false, o: true, not: false },
  screeningMode: 'all',
  useTruncation: true,
  dateRange: {
    enabled: false,
    startYear: '',
    endYear: '',
    startDate: undefined,
    endDate: undefined
  }
};

function isPicoInputsCandidate(value: unknown): value is PicoInputs {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if ('nativeEvent' in candidate || 'target' in candidate) return false;
  return typeof candidate.p === 'string' || typeof candidate.i === 'string';
}

function isPipelineSettingsCandidate(value: unknown): value is PipelineSettings {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if ('nativeEvent' in candidate || 'target' in candidate) return false;
  return 'strategy' in candidate || 'activePico' in candidate;
}

function MeSHcraftStudioShell() {
  const { locale, t } = useTranslation();

  const [wizardStep, setWizardStep] = useState<WizardStepNumber>(1);
  const [isAiSettingsOpen, setIsAiSettingsOpen] = useState(false);
  const [isUpdatingQuery, setIsUpdatingQuery] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [picoInputs, setPicoInputs] = useState<PicoInputs>(EMPTY_PICO_INPUTS);
  const [rawClinicalQuestion, setRawClinicalQuestion] = useState<string>('');

  const [settings, setSettings] = useState<PipelineSettings>(DEFAULT_SETTINGS);
  const [reviewResetKey, setReviewResetKey] = useState<number>(0);
  const [reviewSessionId, setReviewSessionId] = useState<number>(0);

  const [currentStep, setCurrentStep] = useState<number>(0);
  const [stepLogs, setStepLogs] = useState<Record<number, { status: string; message: string }>>({});
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [isRefiningAudit, setIsRefiningAudit] = useState<boolean>(false);
  const [isScreeningActive, setIsScreeningActive] = useState<boolean>(false);
  const [isRobOrPdfActive, setIsRobOrPdfActive] = useState<boolean>(false);
  const [refinementCount, setRefinementCount] = useState<number>(0);
  const [resultData, setResultData] = useState<PipelineResultData | null>(null);
  const [screenedArticles, setScreenedArticles] = useState<ScreenedArticle[]>([]);
  const [robEvaluations, setRobEvaluations] = useState<Record<string, Rob2ArticleEvaluation>>({});
  const [importBatches, setImportBatches] = useState<SourceImportBatch[]>([]);
  const [deduplicationStats, setDeduplicationStats] = useState<CorpusDeduplicationStats | undefined>(
    undefined
  );
  const [prosperoId, setProsperoId] = useState<string>('');
  const [prosperoDraft, setProsperoDraft] = useState<ProsperoDraftRecord | null>(null);
  const [hydratedQuery, setHydratedQuery] = useState<string>('');

  const [activeReviewId, setActiveReviewId] = useState<string | null>(null);
  const [activeReviewTitle, setActiveReviewTitle] = useState<string>('');
  const [savedReviews, setSavedReviews] = useState<SavedReviewSnapshot[]>([]);
  const [justSavedStep2, setJustSavedStep2] = useState<boolean>(false);
  const [hasUnsavedReviewChanges, setHasUnsavedReviewChanges] = useState<boolean>(false);
  const hasUnsavedReviewChangesRef = useRef<boolean>(false);
  const [baselineSyncNonce, setBaselineSyncNonce] = useState<number>(0);
  const pendingBaselineCaptureRef = useRef<boolean>(true);
  const skipNextAutosaveRef = useRef<boolean>(false);
  const lastTrackedContentRef = useRef<{
    picoInputs: PicoInputs;
    rawClinicalQuestion: string;
    settings: PipelineSettings;
    resultData: PipelineResultData | null;
    refinementCount: number;
    screenedArticles: ScreenedArticle[];
    robEvaluations: Record<string, Rob2ArticleEvaluation>;
    importBatches: SourceImportBatch[];
    deduplicationStats: CorpusDeduplicationStats | undefined;
    prosperoId: string;
    prosperoDraft: ProsperoDraftRecord | null;
  } | null>(null);
  const lastAutosaveContentRef = useRef<{
    activeReviewId: string | null;
    picoInputs: PicoInputs;
    rawClinicalQuestion: string;
    settings: PipelineSettings;
    resultData: PipelineResultData | null;
    refinementCount: number;
    screenedArticles: ScreenedArticle[];
    robEvaluations: Record<string, Rob2ArticleEvaluation>;
    importBatches: SourceImportBatch[];
    deduplicationStats: CorpusDeduplicationStats | undefined;
    prosperoId: string;
    prosperoDraft: ProsperoDraftRecord | null;
  } | null>(null);
  const [isRunningAiAudit, setIsRunningAiAudit] = useState<boolean>(false);
  const [isAiAuditStale, setIsAiAuditStale] = useState<boolean>(false);
  const isDraftHydratedRef = useRef<boolean>(false);
  const hasUserEditedRef = useRef<boolean>(false);
  const pipelineEpochRef = useRef<number>(0);
  const reviewContextEpochRef = useRef<number>(0);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resultDataRef = useRef<PipelineResultData | null>(null);

  useEffect(() => {
    resultDataRef.current = resultData;
  }, [resultData]);

  const {
    user,
    secretsStatus,
    secretsLoaded,
    pendingUsersCount,
    setPendingUsersCount,
    linkCallbackNotice,
    logout,
    updatePreferences,
    refreshAuth
  } = useAuth();
  const [cloudSyncState, setCloudSyncState] = useState<CloudSyncState>({ status: 'synced' });
  const cloudAdapterRef = useRef<CloudReviewStorageAdapter | null>(null);
  const wasScreeningActiveRef = useRef<boolean>(false);
  const wasRobOrPdfActiveRef = useRef<boolean>(false);

  const markNamedReviewDirty = useCallback(() => {
    if (activeReviewId !== null) {
      hasUnsavedReviewChangesRef.current = true;
      setHasUnsavedReviewChanges(true);
    }
  }, [activeReviewId]);

  const persistActiveDraftSafely = useCallback(
    async (payload: SavedReviewSnapshot, immediateCloud = false) => {
      const adapter = cloudAdapterRef.current;
      if (!adapter) return;
      const { id: _unused, ...draftWithoutId } = payload;
      void _unused;
      try {
        if (immediateCloud) {
          await adapter.saveActiveDraftImmediate(draftWithoutId);
        } else {
          await adapter.saveActiveDraft(draftWithoutId);
        }
      } catch (err: unknown) {
        if (isQuotaExceededError(err)) {
          setErrorBanner((err as Error).message);
        }
      }
    },
    []
  );

  const persistImmediateDraft = useCallback(
    (overrides: {
      readonly resultData: PipelineResultData | null;
      readonly picoInputs?: PicoInputs;
      readonly settings?: PipelineSettings;
      readonly wizardStep?: WizardStepNumber;
      readonly activeReviewId?: string | null;
      readonly activeReviewTitle?: string;
      readonly refinementCount?: number;
      readonly screenedArticles?: ScreenedArticle[];
      readonly robEvaluations?: Record<string, Rob2ArticleEvaluation>;
      readonly importBatches?: SourceImportBatch[];
      readonly deduplicationStats?: CorpusDeduplicationStats | undefined;
      readonly prosperoId?: string;
      readonly prosperoDraft?: ProsperoDraftRecord | null;
      readonly hasUnsavedNamedReviewChanges?: boolean;
    }) => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      const nextPico = overrides.picoInputs ?? picoInputs;
      const nextResult = overrides.resultData;
      if (!hasMeaningfulDraftContent(nextPico, nextResult)) return;
      const nextSettings = overrides.settings ?? settings;
      const nextWizardStep = overrides.wizardStep ?? wizardStep;
      const nextActiveReviewId =
        overrides.activeReviewId !== undefined ? overrides.activeReviewId : activeReviewId;
      const nextActiveReviewTitle =
        overrides.activeReviewTitle !== undefined ? overrides.activeReviewTitle : activeReviewTitle;
      const nextRefinementCount = overrides.refinementCount ?? refinementCount;
      const nextScreened = overrides.screenedArticles ?? screenedArticles;
      const nextRob = overrides.robEvaluations ?? robEvaluations;
      const nextImportBatches = overrides.importBatches ?? importBatches;
      const nextDedup =
        'deduplicationStats' in overrides ? overrides.deduplicationStats : deduplicationStats;
      const nextProsperoId =
        'prosperoId' in overrides ? (overrides.prosperoId ?? '') : prosperoId;
      const nextProsperoDraft =
        'prosperoDraft' in overrides ? (overrides.prosperoDraft ?? null) : prosperoDraft;
      const now = Date.now();
      const title =
        (nextActiveReviewTitle || '').trim() || buildDefaultReviewTitle(nextPico);
      const payload: SavedReviewSnapshot = {
        schemaVersion: 2,
        id: '__draft_tmp__',
        title,
        createdAt: now,
        updatedAt: now,
        wizardStep: nextWizardStep,
        summary: computeReviewSummary(nextResult, nextScreened, nextRob),
        picoInputs: { ...nextPico },
        ...(rawClinicalQuestion.trim() ? { rawClinicalQuestion: rawClinicalQuestion.trim() } : {}),
        searchSettings: sanitizeSearchSettings(nextSettings),
        resultData: nextResult,
        refinementCount: nextRefinementCount,
        screenedArticles: nextScreened,
        robEvaluations: nextRob,
        ...(nextImportBatches.length > 0 ? { importBatches: [...nextImportBatches] } : {}),
        ...(nextDedup ? { deduplicationStats: nextDedup } : {}),
        ...(nextProsperoId.trim() ? { prosperoId: nextProsperoId.trim() } : {}),
        ...(nextProsperoDraft ? { prosperoDraft: nextProsperoDraft } : {}),
        sourceReviewId: nextActiveReviewId,
        hasUnsavedNamedReviewChanges:
          overrides.hasUnsavedNamedReviewChanges !== undefined
            ? overrides.hasUnsavedNamedReviewChanges
            : Boolean(nextActiveReviewId && hasUnsavedReviewChangesRef.current)
      };
      void persistActiveDraftSafely(payload, true);
    },
    [
      activeReviewId,
      activeReviewTitle,
      picoInputs,
      rawClinicalQuestion,
      wizardStep,
      settings,
      refinementCount,
      screenedArticles,
      robEvaluations,
      importBatches,
      deduplicationStats,
      prosperoId,
      prosperoDraft,
      persistActiveDraftSafely
    ]
  );

  const isBusyStep2 = isGenerating || isUpdatingQuery || isRefiningAudit || isRunningAiAudit;
  const step2LockEpochRef = useRef<number | null>(null);
  const step2LockCounterRef = useRef<number>(0);

  const confirmScreeningResetIfNeeded = (willReset: boolean): boolean => {
    if (!willReset || screenedArticles.length === 0) return true;
    if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true;
    return window.confirm(
      t.step2.confirmRecalculateResetScreening.replace('{count}', String(screenedArticles.length))
    );
  };

  const [isHistoryOpen, setIsHistoryOpen] = useState<boolean>(false);
  const [isAdminModalOpen, setIsAdminModalOpen] = useState<boolean>(false);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState<boolean>(false);
  const [isOnboardingOpen, setIsOnboardingOpen] = useState<boolean>(false);
  const [onboardingStep, setOnboardingStep] = useState<OnboardingStep>(1);
  const [isVideoTutorialOpen, setIsVideoTutorialOpen] = useState<boolean>(false);
  const [lastNoOpPatchFingerprint, setLastNoOpPatchFingerprint] = useState<string | null>(null);
  const [isHetopConnected, setIsHetopConnected] = useState<boolean>(() => isHetopConfigured());
  const effectiveIsHetopConnected = Boolean(secretsStatus?.hetop.configured ?? isHetopConnected);
  const [aiStatus, setAiStatus] = useState<LocalModelStatus | null>(null);

  const effectiveAdminPendingCount = user?.role === 'admin' ? pendingUsersCount : 0;

  const handleUserPicoChange = useCallback(
    (updater: React.SetStateAction<PicoInputs>) => {
      hasUserEditedRef.current = true;
      setPicoInputs(updater);
    },
    []
  );

  const handleUserRawQuestionChange = useCallback((value: string) => {
    hasUserEditedRef.current = true;
    setRawClinicalQuestion(value);
  }, []);

  const handleUserSettingsChange = useCallback(
    (updater: React.SetStateAction<PipelineSettings>) => {
      hasUserEditedRef.current = true;
      setSettings(updater);
    },
    []
  );

  const handleGenerate = async (
    customInputs?: unknown,
    customSettings?: unknown,
    options?: { readonly bypassBusyLock?: boolean; readonly skipScreeningConfirm?: boolean }
  ): Promise<boolean> => {
    const acquiredLock = !options?.bypassBusyLock;
    if (acquiredLock && (step2LockEpochRef.current !== null || isBusyStep2)) return false;
    if (!options?.skipScreeningConfirm && !confirmScreeningResetIfNeeded(true)) {
      return false;
    }

    let myLockEpoch: number | null = null;
    if (acquiredLock) {
      myLockEpoch = ++step2LockCounterRef.current;
      step2LockEpochRef.current = myLockEpoch;
    }
    hasUserEditedRef.current = true;
    const epoch = ++pipelineEpochRef.current;

    const inputsToUse: PicoInputs = isPicoInputsCandidate(customInputs) ? customInputs : picoInputs;
    const rawSettingsToUse: PipelineSettings = isPipelineSettingsCandidate(customSettings)
      ? customSettings
      : settings;
    const isRefinementFallback = Boolean(
      isPipelineSettingsCandidate(customSettings) && customSettings.previousAudit
    );
    const { nextSettings: settingsToUse, shouldResetReviewIdentity } = resolveFreshReviewSettings(
      rawSettingsToUse,
      isRefinementFallback
    );

    setIsGenerating(true);
    setErrorBanner(null);
    setLastNoOpPatchFingerprint(null);
    if (shouldResetReviewIdentity) {
      setRefinementCount(0);
      if (settings.previousAudit) {
        setSettings((prev) => (prev.previousAudit ? { ...prev, previousAudit: undefined } : prev));
      }
    }
    setCurrentStep(1);
    setStepLogs({});

    try {
      const result = await runMultiAgentPipeline(
        inputsToUse,
        settingsToUse,
        (stepId: number, status: string, message: string) => {
          if (pipelineEpochRef.current !== epoch) return;
          setCurrentStep(stepId);
          setStepLogs(prev => ({
            ...prev,
            [stepId]: { status, message }
          }));
        }
      );
      if (pipelineEpochRef.current !== epoch) return false;
      const syncedPico = isPicoInputsCandidate(customInputs) ? picoInputs : inputsToUse;
      const syncedFingerprint = computePicoGenerationFingerprint(syncedPico, settingsToUse);
      const nextResultData: PipelineResultData = {
        ...result,
        picoFingerprint: syncedFingerprint
      };
      resultDataRef.current = nextResultData;
      setResultData(nextResultData);
      if (shouldResetReviewIdentity) {
        reviewContextEpochRef.current += 1;
        setActiveReviewId(null);
        setActiveReviewTitle('');
        setProsperoId('');
        setProsperoDraft(null);
        pendingBaselineCaptureRef.current = true;
        setBaselineSyncNonce((n) => n + 1);
        hasUnsavedReviewChangesRef.current = false;
        setHasUnsavedReviewChanges(false);
        setJustSavedStep2(false);
        setReviewResetKey(prev => prev + 1);
      }
      setIsAiAuditStale(false);
      setScreenedArticles([]);
      setRobEvaluations({});
      setImportBatches([]);
      setDeduplicationStats(undefined);
      setHydratedQuery('');
      setReviewSessionId(prev => prev + 1);
      setCurrentStep(6);
      setWizardStep(2);
      if (!shouldResetReviewIdentity) {
        markNamedReviewDirty();
      }
      persistImmediateDraft({
        resultData: nextResultData,
        picoInputs: syncedPico,
        settings: settingsToUse,
        wizardStep: 2,
        activeReviewId: shouldResetReviewIdentity ? null : activeReviewId,
        activeReviewTitle: shouldResetReviewIdentity ? '' : activeReviewTitle,
        refinementCount: shouldResetReviewIdentity ? 0 : refinementCount,
        screenedArticles: [],
        robEvaluations: {},
        importBatches: [],
        deduplicationStats: undefined,
        ...(shouldResetReviewIdentity ? { prosperoId: '', prosperoDraft: null } : {})
      });
      if (result.critiqueReport?.auditError) {
        setErrorBanner(result.critiqueReport.auditError);
      }
      return true;
    } catch (err: unknown) {
      if (pipelineEpochRef.current !== epoch) return false;
      setErrorBanner(mapErrorToUserMessage(err));
      return false;
    } finally {
      if (pipelineEpochRef.current === epoch) {
        setIsGenerating(false);
      }
      if (myLockEpoch !== null && step2LockEpochRef.current === myLockEpoch) {
        step2LockEpochRef.current = null;
      }
    }
  };

  const handlePreviewAuditRefinement = async (): Promise<AuditRefinementResult | null> => {
    if (!resultData?.critiqueReport || step2LockEpochRef.current !== null || isBusyStep2) return null;
    const currentFingerprint = computeRefinementStateFingerprint(resultData.pubmedQuery, settings);
    if (lastNoOpPatchFingerprint === currentFingerprint) {
      return null;
    }
    const myLockEpoch = ++step2LockCounterRef.current;
    step2LockEpochRef.current = myLockEpoch;
    const epoch = ++pipelineEpochRef.current;
    const currentReport = resultData.critiqueReport;
    setIsRefiningAudit(true);
    setErrorBanner(null);
    try {
      const effectiveAxes: StructuredAxis[] =
        resultData.structuredAxes && resultData.structuredAxes.length > 0
          ? resultData.structuredAxes
          : resultData.mappedBlocks
              .map((b) => b.structuredAxis)
              .filter((axis): axis is StructuredAxis => Boolean(axis));

      if (effectiveAxes.length === 0) {
        return null;
      }

      const proposal = await aiProposeQueryPatch(
        effectiveAxes,
        currentReport,
        picoInputs,
        settings.activePico,
        {
          articleCount: resultData.liveResult?.count,
          pubmedQuery: resultData.pubmedQuery,
          previousAudit: settings.previousAudit
        }
      );
      if (pipelineEpochRef.current !== epoch) return null;
      const initialComparatorActive = Boolean(settings.activePico?.c && picoInputs.c?.trim());
      const pharmaClassesByGroupId = await resolveAllPharmaClassesByGroupIdFromBlocks(
        resultData.mappedBlocks,
        settings.approach
      );
      if (pipelineEpochRef.current !== epoch) return null;
      const patchPreview = applyQueryPatchTransaction(effectiveAxes, proposal, {
        initialComparatorActive,
        articleCount: resultData.liveResult?.count,
        disableTruncation: settings.useTruncation === false,
        ...(pharmaClassesByGroupId.size > 0 ? { pharmaClassesByGroupId } : {})
      });
      const hasApplicableOps = patchPreview.appliedOps.length > 0;
      if (!hasApplicableOps) {
        setLastNoOpPatchFingerprint(currentFingerprint);
      }
      const axisDiffs = hasApplicableOps
        ? buildAxisPatchDiffPreview(effectiveAxes, patchPreview)
        : [];
      const refinedPico = hasApplicableOps
        ? buildPicoPreviewFromAxes(patchPreview.nextAxes, picoInputs)
        : { ...picoInputs };
      const nextActivePico = hasApplicableOps
        ? {
            p: patchPreview.nextAxes.find((a) => a.picoType === 'P')?.active ?? settings.activePico?.p ?? true,
            i: patchPreview.nextAxes.find((a) => a.picoType === 'I')?.active ?? settings.activePico?.i ?? true,
            c: patchPreview.nextAxes.find((a) => a.picoType === 'C')?.active ?? Boolean(settings.activePico?.c),
            o: patchPreview.nextAxes.find((a) => a.picoType === 'O')?.active ?? settings.activePico?.o ?? true,
            not: patchPreview.nextAxes.find((a) => a.picoType === 'NOT')?.active ?? Boolean(settings.activePico?.not)
          }
        : settings.activePico;
      return {
        refinedPico,
        activePico: nextActivePico,
        explanation: proposal.rationaleFr,
        patchProposal: proposal,
        patchPreview,
        axisDiffs,
        ...(proposal.droppedMalformedOps && proposal.droppedMalformedOps.length > 0
          ? { droppedMalformedOps: proposal.droppedMalformedOps }
          : {})
      };
    } catch (err: unknown) {
      if (pipelineEpochRef.current !== epoch) return null;
      setErrorBanner(mapErrorToUserMessage(err));
      return null;
    } finally {
      if (pipelineEpochRef.current === epoch) {
        setIsRefiningAudit(false);
      }
      if (step2LockEpochRef.current === myLockEpoch) {
        step2LockEpochRef.current = null;
      }
    }
  };

  const handleCommitAuditRefinement = async (preview: AuditRefinementResult): Promise<boolean> => {
    if (step2LockEpochRef.current !== null || isBusyStep2) return false;
    const isIncrementalPath = Boolean(
      preview.patchProposal && resultData?.structuredAxes && resultData.structuredAxes.length > 0
    );
    const hasPlannedOps = !isIncrementalPath || (preview.patchPreview?.appliedOps.length ?? 1) > 0;
    if (hasPlannedOps && !confirmScreeningResetIfNeeded(true)) {
      return false;
    }

    const myLockEpoch = ++step2LockCounterRef.current;
    step2LockEpochRef.current = myLockEpoch;
    try {
      setErrorBanner(null);
    const mergedQualifications = {
      ...(settings.qualifications || {}),
      ...(preview.qualifications || {})
    };
    const nextActive = preview.activePico
      ? {
        p: preview.activePico.p ?? settings.activePico?.p ?? true,
        i: preview.activePico.i ?? settings.activePico?.i ?? true,
        c: preview.activePico.c ?? settings.activePico?.c ?? false,
        o: preview.activePico.o ?? settings.activePico?.o ?? true,
        not: preview.activePico.not ?? settings.activePico?.not ?? false
      }
      : settings.activePico;

    const previousWarnings = (resultData?.critiqueReport?.observations || [])
      .map((obs) => normalizeAuditObservation(obs))
      .filter((item): item is NonNullable<typeof item> => Boolean(item && item.severity === 'warning'))
      .map((item) => item.text);

    const currentStructuredAxes: StructuredAxis[] =
      resultData?.structuredAxes && resultData.structuredAxes.length > 0
        ? resultData.structuredAxes
        : (resultData?.mappedBlocks || [])
            .map((b) => b.structuredAxis)
            .filter((axis): axis is StructuredAxis => Boolean(axis));

    let computedChangesSummary = '';
    if (preview.patchPreview) {
      computedChangesSummary = formatAppliedOpsChangesSummary(
        currentStructuredAxes,
        preview.patchPreview.appliedOps
      );
    } else {
      const diffParts: string[] = [];
      for (const axisKey of ['p', 'i', 'c', 'o', 'not'] as const) {
        const beforeVal = (picoInputs[axisKey] || '').trim();
        const afterVal = (preview.refinedPico[axisKey] || '').trim();
        if (beforeVal !== afterVal) {
          diffParts.push(`${axisKey.toUpperCase()}: "${beforeVal}" -> "${afterVal}"`);
        }
      }
      computedChangesSummary = diffParts.join(' ; ');
    }

    const nextCount = refinementCount + 1;

    const newSettings: PipelineSettings = {
      ...settings,
      qualifications:
        Object.keys(mergedQualifications).length > 0 ? mergedQualifications : settings.qualifications,
      activePico: nextActive,
      strategy: preview.strategy || settings.strategy,
      previousAudit: {
        iteration: nextCount + 1,
        previousWarnings,
        changesSummary: computedChangesSummary || t.step2.refineDefaultChangesSummary,
        ...(settings.previousAudit?.history
          ? { history: settings.previousAudit.history }
          : {}),
        ...(preview.patchPreview
          ? {
              appliedOps: preview.patchPreview.appliedOps,
              rejectedOps: preview.patchPreview.rejectedOps
            }
          : {})
      }
    };

    if (preview.patchProposal && resultData?.structuredAxes && resultData.structuredAxes.length > 0) {
      const epoch = ++pipelineEpochRef.current;
      setIsRefiningAudit(true);
      try {
        // Découplage strict : l'affinage modifie les axes de l'équation (structuredAxes / mappedBlocks),
        // mais préserve intégralement le cadrage clinique initial saisi par l'utilisateur (`picoInputs`)
        // pour PROSPERO et le rapport PRISMA (Sections A et B).
        const patchOutcome = await applyIncrementalPatchPipeline({
          currentResult: resultData,
          picoInputs,
          settings: newSettings,
          proposal: preview.patchProposal,
          onStepProgress: (stepId: number, status: string, message: string) => {
            if (pipelineEpochRef.current !== epoch) return;
            setCurrentStep(stepId);
            setStepLogs(prev => ({
              ...prev,
              [stepId]: { status, message }
            }));
          }
        });
        if (pipelineEpochRef.current !== epoch) return false;
        const committedChangesSummary =
          formatAppliedOpsChangesSummary(
            currentStructuredAxes,
            patchOutcome.patchResult.appliedOps
          ) || computedChangesSummary || t.step2.refineDefaultChangesSummary;
        const persistedSettings: PipelineSettings = {
          ...newSettings,
          previousAudit: {
            iteration: nextCount + 1,
            previousWarnings,
            changesSummary: committedChangesSummary,
            appliedOps: patchOutcome.patchResult.appliedOps,
            rejectedOps: patchOutcome.patchResult.rejectedOps,
            rolledBackGroupIds: patchOutcome.rolledBackGroupIds,
            ...(patchOutcome.postCommitSummary
              ? { postCommitSummary: patchOutcome.postCommitSummary }
              : {}),
            ...(patchOutcome.auditHistory ? { history: patchOutcome.auditHistory } : {}),
            ...(patchOutcome.lastAuditedFingerprint
              ? { lastAuditedFingerprint: patchOutcome.lastAuditedFingerprint }
              : {})
          }
        };
        const shouldResetScreening = shouldResetScreeningAfterPatchCommit(
          patchOutcome.postCommitSummary?.queryChanged,
          patchOutcome.patchResult.appliedOps.length
        );
        const nextNoOpFingerprint = resolvePostCommitNoOpFingerprint({
          queryChanged: patchOutcome.postCommitSummary?.queryChanged ?? true,
          nextPubmedQuery: patchOutcome.result.pubmedQuery,
          nextSettings: persistedSettings
        });
        setRefinementCount(nextCount);
        setLastNoOpPatchFingerprint(nextNoOpFingerprint);
        setSettings(persistedSettings);
        resultDataRef.current = patchOutcome.result;
        setResultData(patchOutcome.result);
        setIsAiAuditStale(false);
        if (shouldResetScreening) {
          setScreenedArticles([]);
          setRobEvaluations({});
          setImportBatches([]);
          setDeduplicationStats(undefined);
          setHydratedQuery('');
          setReviewSessionId(prev => prev + 1);
        }
        setCurrentStep(6);
        markNamedReviewDirty();
        persistImmediateDraft({
          resultData: patchOutcome.result,
          settings: persistedSettings,
          wizardStep: 2,
          refinementCount: nextCount,
          ...(shouldResetScreening
            ? {
                screenedArticles: [],
                robEvaluations: {},
                importBatches: [],
                deduplicationStats: undefined
              }
            : {})
        });
        setStepLogs(prev => ({
          ...prev,
          2: {
            status: 'completed',
            message: t.step2.patchIncrementalAppliedNotice
              .replace('{applied}', String(patchOutcome.patchResult.appliedOps.length))
              .replace('{dirty}', String(patchOutcome.patchResult.dirtyGroupIds.length))
          }
        }));
        if (patchOutcome.result.critiqueReport?.auditError) {
          setErrorBanner(patchOutcome.result.critiqueReport.auditError);
        }
        return true;
      } catch (err: unknown) {
        if (pipelineEpochRef.current !== epoch) return false;
        setErrorBanner(mapErrorToUserMessage(err));
        return false;
      } finally {
        if (pipelineEpochRef.current === epoch) {
          setIsRefiningAudit(false);
        }
      }
    }

    const succeeded = await handleGenerate(preview.refinedPico, newSettings, {
      bypassBusyLock: true,
      skipScreeningConfirm: true
    });
    if (!succeeded) {
      return false;
    }
    setSettings(newSettings);
    setRefinementCount(nextCount);
    return true;
    } finally {
      if (step2LockEpochRef.current === myLockEpoch) {
        step2LockEpochRef.current = null;
      }
    }
  };

  const handleUpdateSecondaryQuery = useCallback(
    (target: 'embase' | 'cochrane', query: string) => {
      if (step2LockEpochRef.current !== null || isBusyStep2) return;
      hasUserEditedRef.current = true;
      hasUnsavedReviewChangesRef.current = true;
      setHasUnsavedReviewChanges(true);
      setJustSavedStep2(false);
      setResultData((prev) => {
        if (!prev) return prev;
        const updated =
          target === 'embase'
            ? { ...prev, embaseQuery: query }
            : { ...prev, cochraneQuery: query };
        resultDataRef.current = updated;
        return updated;
      });
    },
    [isBusyStep2]
  );

  const handleToggleEmbaseExcludeConferenceAbstracts = useCallback(
    (exclude: boolean) => {
      if (step2LockEpochRef.current !== null || isBusyStep2) return;
      hasUserEditedRef.current = true;
      hasUnsavedReviewChangesRef.current = true;
      setHasUnsavedReviewChanges(true);
      setJustSavedStep2(false);
      const nextSettings: PipelineSettings = {
        ...settings,
        excludeEmbaseConferenceAbstracts: exclude
      };
      setSettings(nextSettings);
      const currentResult = resultDataRef.current ?? resultData;
      if (!currentResult) return;
      const rebuilt = buildQuerySyntax(
        [...currentResult.mappedBlocks],
        buildEffectivePipelineSettings(nextSettings)
      );
      setResultData((prev) => {
        if (!prev) return prev;
        const updated: PipelineResultData = {
          ...prev,
          embaseQuery: rebuilt.embaseQuery
        };
        resultDataRef.current = updated;
        return updated;
      });
    },
    [isBusyStep2, settings, resultData]
  );

  const handleSyncBlocksAndQueries = useCallback(
    (payload: {
      readonly mappedBlocks: MappedBlock[];
      readonly pubmedQuery: string;
      readonly embaseQuery: string;
      readonly cochraneQuery: string;
      readonly compiledInventory?: CompiledAxisInventory[];
    }) => {
      if (step2LockEpochRef.current !== null || isBusyStep2) return;
      hasUserEditedRef.current = true;
      hasUnsavedReviewChangesRef.current = true;
      setHasUnsavedReviewChanges(true);
      setJustSavedStep2(false);
      const currentResult = resultDataRef.current;
      const pubmedChanged = Boolean(
        currentResult &&
          payload.pubmedQuery.trim() !== (currentResult.pubmedQuery || '').trim()
      );
      if (pubmedChanged) {
        setIsAiAuditStale(true);
        setLastNoOpPatchFingerprint(null);
      }
      setResultData((prev) => {
        if (!prev) return prev;
        const { nextResult } = applyLocalQueryUpdateToResult(prev, payload);
        resultDataRef.current = nextResult;
        return nextResult;
      });
    },
    [isBusyStep2]
  );

  const handleToggleAxisActive = useCallback(
    (picoType: MappedBlock['picoType'], nextActive: boolean) => {
      const currentResult = resultDataRef.current ?? resultData;
      if (!currentResult || step2LockEpochRef.current !== null || isBusyStep2) return;
      const outcome = applyAxisToggleToReviewState({
        currentResult,
        picoInputs,
        currentSettings: settings,
        picoType,
        nextActive
      });
      if (!outcome.changed) return;

      hasUserEditedRef.current = true;
      hasUnsavedReviewChangesRef.current = true;
      setHasUnsavedReviewChanges(true);
      setJustSavedStep2(false);
      setIsAiAuditStale(true);
      setLastNoOpPatchFingerprint(null);
      setSettings(outcome.nextSettings);
      resultDataRef.current = outcome.nextResult;
      setResultData(outcome.nextResult);
      persistImmediateDraft({
        resultData: outcome.nextResult,
        settings: outcome.nextSettings
      });
    },
    [resultData, isBusyStep2, picoInputs, settings, persistImmediateDraft]
  );

  const handleUpdatePubMedQuery = async (
    newQuery: string,
    syncPayload?: {
      readonly mappedBlocks?: MappedBlock[];
      readonly embaseQuery?: string;
      readonly cochraneQuery?: string;
      readonly compiledInventory?: CompiledAxisInventory[];
    },
    options?: { readonly preserveQualitativeAudit?: boolean; readonly bypassBusyLock?: boolean }
  ): Promise<{ readonly ok: true; readonly updatedResult: PipelineResultData } | { readonly ok: false }> => {
    const activeResultData = resultDataRef.current ?? resultData;
    const acquiredLock = !options?.bypassBusyLock;
    if (!activeResultData || (acquiredLock && (step2LockEpochRef.current !== null || isBusyStep2))) {
      return { ok: false };
    }
    const normalizedNewQuery = newQuery.trim();
    if (!normalizedNewQuery) return { ok: false };

    let myLockEpoch: number | null = null;
    if (acquiredLock) {
      myLockEpoch = ++step2LockCounterRef.current;
      step2LockEpochRef.current = myLockEpoch;
    }
    try {
      const lastCounted = (activeResultData.lastCountedPubMedQuery || '').trim();
      const isAlreadyCountedForQuery = Boolean(
        lastCounted &&
          lastCounted === normalizedNewQuery &&
          !activeResultData.liveResult?.error &&
          !hasMissingPubMedTitleSample(activeResultData.liveResult)
      );

      if (isAlreadyCountedForQuery) {
        if (syncPayload) {
          const nextBlocks = syncPayload.mappedBlocks ?? activeResultData.mappedBlocks;
          const nextAxes = nextBlocks
            .map((b) => b.structuredAxis)
            .filter((a): a is StructuredAxis => Boolean(a));
          const syncedAlreadyCounted: PipelineResultData = {
            ...activeResultData,
            mappedBlocks: nextBlocks,
            structuredAxes: nextAxes.length > 0 ? nextAxes : activeResultData.structuredAxes,
            compiledInventory: syncPayload.compiledInventory ?? activeResultData.compiledInventory,
            embaseQuery: syncPayload.embaseQuery ?? activeResultData.embaseQuery,
            cochraneQuery: syncPayload.cochraneQuery ?? activeResultData.cochraneQuery
          };
          resultDataRef.current = syncedAlreadyCounted;
          setResultData(syncedAlreadyCounted);
          markNamedReviewDirty();
          persistImmediateDraft({ resultData: syncedAlreadyCounted });
          return { ok: true, updatedResult: syncedAlreadyCounted };
        }
        return { ok: true, updatedResult: activeResultData };
      }

      const willInvalidateScreening =
        screenedArticles.length > 0 &&
        shouldInvalidateScreeningForPubMedUpdate({
          lastCountedQuery: lastCounted,
          hydratedQuery,
          normalizedNewQuery
        });
      if (!confirmScreeningResetIfNeeded(willInvalidateScreening)) {
        return { ok: false };
      }

      const epoch = ++pipelineEpochRef.current;
      setIsUpdatingQuery(true);
      setErrorBanner(null);
      const effectiveBlocks = syncPayload?.mappedBlocks ?? activeResultData.mappedBlocks;
      const effectiveEmbase = syncPayload?.embaseQuery ?? activeResultData.embaseQuery;
      const effectiveCochrane = syncPayload?.cochraneQuery ?? activeResultData.cochraneQuery;
      const derivedAxes = (effectiveBlocks || [])
        .map((b) => b.structuredAxis)
        .filter((a): a is StructuredAxis => Boolean(a));
      const nextStructuredAxes =
        derivedAxes.length > 0 ? derivedAxes : activeResultData.structuredAxes;
      const effectiveCompiledInventory =
        syncPayload?.compiledInventory ?? activeResultData.compiledInventory;

      try {
        const live = await queryPubMedLive(newQuery, { maxResults: MAX_PUBMED_IMPORT_LIMIT, sort: 'relevance' });
        if (pipelineEpochRef.current !== epoch) return { ok: false };

        if (live.error) {
          setResultData((prev) => {
            if (!prev) return prev;
            const erroredResult: PipelineResultData = {
              ...prev,
              mappedBlocks: syncPayload?.mappedBlocks ?? prev.mappedBlocks,
              structuredAxes: nextStructuredAxes ?? prev.structuredAxes,
              compiledInventory: syncPayload?.compiledInventory ?? prev.compiledInventory,
              pubmedQuery: newQuery,
              embaseQuery: syncPayload?.embaseQuery ?? prev.embaseQuery,
              cochraneQuery: syncPayload?.cochraneQuery ?? prev.cochraneQuery,
              liveResult: live
            };
            resultDataRef.current = erroredResult;
            return erroredResult;
          });
          setErrorBanner(live.error);
          return { ok: false };
        }

        const activeBlocks = settings.activePico || { p: true, i: true, c: false, o: true, not: false };
        const activeMappedBlocks = (effectiveBlocks || []).filter((b) => isMappedBlockActive(b));
        const totalSynonyms = activeMappedBlocks.reduce(
          (acc, b) => acc + (b.entryTerms?.length || 0),
          0
        );
        const coreCount = activeMappedBlocks.filter((b) => b.picoType !== 'NOT').length;

        const activeUserAxes = [
          ...(activeBlocks.p && picoInputs.p?.trim()
            ? [{ picoType: 'P' as const, text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.p)) }]
            : []),
          ...(activeBlocks.i && picoInputs.i?.trim()
            ? [{ picoType: 'I' as const, text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.i)) }]
            : []),
          ...(activeBlocks.c && picoInputs.c?.trim()
            ? [{ picoType: 'C' as const, text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.c)) }]
            : []),
          ...(activeBlocks.o && picoInputs.o?.trim()
            ? [{
                picoType: 'O' as const,
                text: stripIatrogenicTermsFromOutcome(
                  stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.o))
                )
              }].filter(item => item.text.length > 0)
            : []),
          ...(activeBlocks.not && picoInputs.not?.trim()
            ? [{ picoType: 'NOT' as const, text: sanitizePicoConcept(picoInputs.not) }]
            : [])
        ];

        const pressReport = evaluatePressIndexDeterministic({
          pubmedQuery: newQuery,
          embaseQuery: effectiveEmbase,
          cochraneQuery: effectiveCochrane,
          blocks: effectiveBlocks || [],
          activeCoreAxesCount: coreCount,
          articleCount: live.count,
          totalSynonyms,
          hasActiveComparator: Boolean(activeBlocks.c && picoInputs.c?.trim()),
          hasActiveNot: Boolean(activeBlocks.not && picoInputs.not?.trim()),
          hasStrictHumansFilter: Boolean(settings.filters?.includes('humans')),
          compiledInventory: effectiveCompiledInventory,
          activeUserAxes
        });

        const prevCritique = activeResultData.critiqueReport;
        const shouldPreserveQualitative = Boolean(
          options?.preserveQualitativeAudit && prevCritique
        );
        const finalized = finalizePressStatus(
          pressReport,
          shouldPreserveQualitative ? prevCritique!.observations : pressReport.observations,
          live.count,
          false
        );
        const updatedCritique: CritiqueReport = shouldPreserveQualitative
          ? {
              ...prevCritique!,
              score: pressReport.score,
              pressBreakdown: pressReport.pressBreakdown,
              pressStatus: finalized.pressStatus,
              pressAlertCount: finalized.pressAlertCount
            }
          : {
              ...pressReport,
              pressStatus: finalized.pressStatus,
              pressAlertCount: finalized.pressAlertCount,
              evaluatorModel: t.step2.deterministicPressOnlyModel
            };

        if (pipelineEpochRef.current !== epoch) return { ok: false };
        const queryChangedFromLastCount = lastCounted !== normalizedNewQuery;
        const screeningInvalidated = shouldInvalidateScreeningForPubMedUpdate({
          lastCountedQuery: lastCounted,
          hydratedQuery,
          normalizedNewQuery
        });
        hasUserEditedRef.current = true;
        hasUnsavedReviewChangesRef.current = true;
        setHasUnsavedReviewChanges(true);
        setJustSavedStep2(false);
        if (queryChangedFromLastCount) {
          setIsAiAuditStale(true);
        }
        const baseForUpdate = resultDataRef.current ?? activeResultData;
        const updatedResult: PipelineResultData = {
          ...baseForUpdate,
          mappedBlocks: syncPayload?.mappedBlocks ?? baseForUpdate.mappedBlocks,
          structuredAxes: nextStructuredAxes ?? baseForUpdate.structuredAxes,
          compiledInventory: syncPayload?.compiledInventory ?? baseForUpdate.compiledInventory,
          pubmedQuery: newQuery,
          lastCountedPubMedQuery: newQuery,
          embaseQuery: syncPayload?.embaseQuery ?? baseForUpdate.embaseQuery,
          cochraneQuery: syncPayload?.cochraneQuery ?? baseForUpdate.cochraneQuery,
          liveResult: live,
          critiqueReport: updatedCritique
        };
        resultDataRef.current = updatedResult;
        setResultData(updatedResult);
        if (screeningInvalidated) {
          setScreenedArticles([]);
          setRobEvaluations({});
          setImportBatches([]);
          setDeduplicationStats(undefined);
          setHydratedQuery('');
          setReviewSessionId(prev => prev + 1);
        }
        persistImmediateDraft({
          resultData: updatedResult,
          ...(screeningInvalidated
            ? {
                screenedArticles: [],
                robEvaluations: {},
                importBatches: [],
                deduplicationStats: undefined
              }
            : {})
        });
        return { ok: true, updatedResult };
      } catch (err: unknown) {
        if (pipelineEpochRef.current !== epoch) return { ok: false };
        setErrorBanner(mapErrorToUserMessage(err));
        return { ok: false };
      } finally {
        if (pipelineEpochRef.current === epoch) {
          setIsUpdatingQuery(false);
        }
      }
    } finally {
      if (myLockEpoch !== null && step2LockEpochRef.current === myLockEpoch) {
        step2LockEpochRef.current = null;
      }
    }
  };

  const handleRunManualAiAudit = async (
    overrideResult?: PipelineResultData,
    options?: { readonly bypassBusyLock?: boolean }
  ): Promise<void> => {
    const initialResultData = overrideResult ?? resultDataRef.current ?? resultData;
    const acquiredLock = !options?.bypassBusyLock;
    if (!initialResultData || isPicoStale) return;
    if (
      acquiredLock &&
      (step2LockEpochRef.current !== null || (!overrideResult && isBusyStep2))
    ) {
      return;
    }

    let myLockEpoch: number | null = null;
    if (acquiredLock) {
      myLockEpoch = ++step2LockCounterRef.current;
      step2LockEpochRef.current = myLockEpoch;
    }
    try {
      const wasAuditStaleBeforeManualRun =
        Boolean(overrideResult) ||
        isAiAuditStale ||
        isPubMedCountStaleForResult(initialResultData);
      const auditContextEpoch = reviewContextEpochRef.current;
      let freshResultData = initialResultData;
      const needsPubMedRehydration =
        isPubMedCountStaleForResult(initialResultData) ||
        hasMissingPubMedTitleSample(initialResultData.liveResult);
      if (needsPubMedRehydration) {
        const recounted = await handleUpdatePubMedQuery(
          initialResultData.pubmedQuery,
          undefined,
          { preserveQualitativeAudit: true, bypassBusyLock: true }
        );
        if (reviewContextEpochRef.current !== auditContextEpoch) {
          return;
        }
        if (!recounted.ok) {
          setErrorBanner((prev) => prev || t.step2.pubmedRecountRequiredForAudit);
          return;
        }
        freshResultData = recounted.updatedResult;
      }

      if (reviewContextEpochRef.current !== auditContextEpoch) {
        return;
      }

      const effectiveLiveResult = freshResultData.liveResult;

      const epoch = ++pipelineEpochRef.current;
      setIsRunningAiAudit(true);
      setErrorBanner(null);

      const effectiveBlocks = freshResultData.mappedBlocks || [];
      const effectiveCompiledInventory = freshResultData.compiledInventory;
      const pubmedQuery = freshResultData.pubmedQuery || '';
      const liveCount = effectiveLiveResult?.count ?? 0;
      const activeBlocks = settings.activePico || { p: true, i: true, c: false, o: true, not: false };
      const activeMappedBlocks = effectiveBlocks.filter((b) => isMappedBlockActive(b));
      const totalSynonyms = activeMappedBlocks.reduce((acc, b) => acc + (b.entryTerms?.length || 0), 0);
      const coreCount = activeMappedBlocks.filter((b) => b.picoType !== 'NOT').length;

      const activeUserAxes = [
        ...(activeBlocks.p && picoInputs.p?.trim()
          ? [{ picoType: 'P' as const, text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.p)) }]
          : []),
        ...(activeBlocks.i && picoInputs.i?.trim()
          ? [{ picoType: 'I' as const, text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.i)) }]
          : []),
        ...(activeBlocks.c && picoInputs.c?.trim()
          ? [{ picoType: 'C' as const, text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.c)) }]
          : []),
        ...(activeBlocks.o && picoInputs.o?.trim()
          ? [{
              picoType: 'O' as const,
              text: stripIatrogenicTermsFromOutcome(
                stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.o))
              )
            }].filter(item => item.text.length > 0)
          : []),
        ...(activeBlocks.not && picoInputs.not?.trim()
          ? [{ picoType: 'NOT' as const, text: sanitizePicoConcept(picoInputs.not) }]
          : [])
      ];

      const pressReport = evaluatePressIndexDeterministic({
        pubmedQuery,
        embaseQuery: freshResultData.embaseQuery || '',
        cochraneQuery: freshResultData.cochraneQuery || '',
        blocks: effectiveBlocks,
        activeCoreAxesCount: coreCount,
        articleCount: liveCount,
        totalSynonyms,
        hasActiveComparator: Boolean(activeBlocks.c && picoInputs.c?.trim()),
        hasActiveNot: Boolean(activeBlocks.not && picoInputs.not?.trim()),
        hasStrictHumansFilter: Boolean(settings.filters?.includes('humans')),
        compiledInventory: effectiveCompiledInventory,
        activeUserAxes
      });

      const deterministicPressAlerts: string[] = (pressReport.pressBreakdown || [])
        .filter((item) => item.status === 'warning' || item.status === 'penalty')
        .map((item) => `${item.label} : ${item.detail}`);

      try {
        const aiConfig = getAiConfig();
        const sampleTitles = (effectiveLiveResult?.articles || []).map(a => a.title).filter(Boolean);
        const descriptorsList = activeMappedBlocks.map((b: MappedBlock) => b.descriptor).filter(Boolean);
        const effectiveAuditPico: PicoInputs = {
          p: activeBlocks.p ? picoInputs.p : '',
          i: activeBlocks.i ? picoInputs.i : '',
          c: activeBlocks.c ? picoInputs.c : '',
          o: activeBlocks.o ? picoInputs.o : '',
          not: activeBlocks.not ? (picoInputs.not || '') : ''
        };
        const meshResolutionByAxis: AxisMeshResolutionSummary[] = activeMappedBlocks.map((b) => ({
          axis: b.picoType,
          validatedDescriptors: b.descriptors
            .filter((d) => Boolean(d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom'))
            .map((d) => d.descriptor),
          unresolvedTerms: b.unresolvedMeshTerms ?? []
        }));
        const currentAuditFingerprint = computeRefinementStateFingerprint(pubmedQuery, settings);
        const manualAuditDecision = resolveManualAuditContext({
          isAiAuditStale: wasAuditStaleBeforeManualRun,
          currentFingerprint: currentAuditFingerprint,
          previousAudit: settings.previousAudit
        });
        if (manualAuditDecision.shouldResetNoOpFingerprint) {
          setLastNoOpPatchFingerprint(null);
        }
        if (manualAuditDecision.shouldResetPreviousAudit) {
          setSettings((prev) => (prev.previousAudit ? { ...prev, previousAudit: undefined } : prev));
        }
        const critique = await aiAuditAndCritiqueQuery(
          effectiveAuditPico,
          pubmedQuery,
          descriptorsList,
          liveCount,
          sampleTitles,
          manualAuditDecision.previousAuditToUse,
          effectiveLiveResult?.stratifiedSample,
          meshResolutionByAxis,
          effectiveCompiledInventory,
          deterministicPressAlerts
        );
        if (pipelineEpochRef.current !== epoch) return;
        if (critique) {
          const finalized = finalizePressStatus(pressReport, critique.observations, liveCount, false);
          const nextCritiqueReport: CritiqueReport = {
            score: pressReport.score,
            pressBreakdown: pressReport.pressBreakdown,
            pressStatus: finalized.pressStatus,
            pressAlertCount: finalized.pressAlertCount,
            observations: critique.observations,
            recommendations: critique.recommendations,
            ...(critique.structuredRecommendations
              ? { structuredRecommendations: critique.structuredRecommendations }
              : {}),
            ...(critique.suggestedPharmaClassHints && critique.suggestedPharmaClassHints.length > 0
              ? { suggestedPharmaClassHints: critique.suggestedPharmaClassHints }
              : {}),
            ...(critique.suggestedRemovableConcepts && critique.suggestedRemovableConcepts.length > 0
              ? { suggestedRemovableConcepts: critique.suggestedRemovableConcepts }
              : {}),
            ...(critique.suggestedAxesToTest !== undefined
              ? { suggestedAxesToTest: critique.suggestedAxesToTest }
              : {}),
            source: critique.source ?? aiConfig.provider,
            evaluatorModel: critique.evaluatorModel || resolveActiveModelForTask(aiConfig, 'reasoning')
          };
          const latestBeforeAuditCommit = resultDataRef.current ?? freshResultData;
          const auditedResult = applyManualAiAuditReportToResult(
            latestBeforeAuditCommit,
            nextCritiqueReport
          );
          resultDataRef.current = auditedResult;
          setIsAiAuditStale(false);
          setResultData(auditedResult);
          markNamedReviewDirty();
          persistImmediateDraft({ resultData: auditedResult });
        }
      } catch (auditErrRaw: unknown) {
        if (pipelineEpochRef.current !== epoch) return;
        setErrorBanner(mapErrorToUserMessage(auditErrRaw));
      } finally {
        if (pipelineEpochRef.current === epoch) {
          setIsRunningAiAudit(false);
        }
      }
    } finally {
      if (myLockEpoch !== null && step2LockEpochRef.current === myLockEpoch) {
        step2LockEpochRef.current = null;
      }
    }
  };

  const handleRefreshPubMedAndAudit = async (
    newQuery?: string,
    syncPayload?: {
      readonly mappedBlocks?: MappedBlock[];
      readonly embaseQuery?: string;
      readonly cochraneQuery?: string;
      readonly compiledInventory?: CompiledAxisInventory[];
    }
  ): Promise<void> => {
    const current = resultDataRef.current ?? resultData;
    const targetQuery = (newQuery ?? current?.pubmedQuery ?? '').trim();
    if (!current || !targetQuery || step2LockEpochRef.current !== null || isBusyStep2 || isPicoStale) {
      return;
    }
    const myLockEpoch = ++step2LockCounterRef.current;
    step2LockEpochRef.current = myLockEpoch;
    try {
      const res = await handleUpdatePubMedQuery(targetQuery, syncPayload, {
        preserveQualitativeAudit: true,
        bypassBusyLock: true
      });
      if (!res.ok) return;
      await handleRunManualAiAudit(res.updatedResult, { bypassBusyLock: true });
    } finally {
      if (step2LockEpochRef.current === myLockEpoch) {
        step2LockEpochRef.current = null;
      }
    }
  };

  const isApprovedUser = user?.status === 'approved';
  const serverSecretsLoaded = secretsLoaded;
  const allRequiredSecretsValidated = areAllRequiredSecretsValidated(secretsStatus);
  const isOpenAiServerValidated = Boolean(
    secretsStatus?.openai.configured && secretsStatus?.openai.isValidated
  );

  useEffect(() => {
    if (!isApprovedUser || !serverSecretsLoaded) {
      return;
    }
    let active = true;
    const syncInitialSetupGate = async () => {
      await Promise.resolve();
      if (!active) return;
      const cfg = getAiConfig();
      const userId = user?.id ?? null;
      const decision = resolveInitialOnboardingState({
        allRequiredSecretsValidated,
        videoSeen: readOnboardingVideoSeen(userId),
        resumeStep: readOnboardingResumeStep(userId),
        completed: readOnboardingCompleted(userId)
      });

      if (allRequiredSecretsValidated) {
        setAiStatus({
          online: true,
          provider: 'OpenAI',
          models: [],
          activeModel: resolveActiveModelForTask(cfg, 'reasoning'),
          batchModel: resolveActiveModelForTask(cfg, 'batch'),
          message: 'OpenAI prêt.'
        });
        if (decision.shouldOpen && decision.initialStep === 3) {
          setOnboardingStep(3);
          setIsOnboardingOpen(true);
          return;
        }
        if (!isOnboardingOpen && linkCallbackNotice) {
          setIsAccountModalOpen(true);
        }
        return;
      }

      setAiStatus({
        online: isOpenAiServerValidated,
        provider: 'OpenAI',
        models: [],
        activeModel: resolveActiveModelForTask(cfg, 'reasoning'),
        batchModel: resolveActiveModelForTask(cfg, 'batch'),
        message: isOpenAiServerValidated
          ? 'OpenAI prêt.'
          : 'Configuration initiale requise.'
      });
      if (!isAiSettingsOpen && !isOnboardingOpen) {
        setOnboardingStep(decision.initialStep);
        setIsOnboardingOpen(true);
      }
    };
    void syncInitialSetupGate();
    return () => {
      active = false;
    };
  }, [
    isApprovedUser,
    user?.id,
    serverSecretsLoaded,
    allRequiredSecretsValidated,
    isOpenAiServerValidated,
    isAiSettingsOpen,
    isOnboardingOpen,
    linkCallbackNotice
  ]);

  const buildSnapshotPayload = useCallback(
    (id: string, titleOverride?: string, existingCreatedAt?: number): SavedReviewSnapshot => {
      const now = Date.now();
      const title =
        (titleOverride || activeReviewTitle || '').trim() || buildDefaultReviewTitle(picoInputs);
      return {
        schemaVersion: 2,
        id,
        title,
        createdAt: existingCreatedAt ?? now,
        updatedAt: now,
        wizardStep,
        summary: computeReviewSummary(resultData, screenedArticles, robEvaluations),
        picoInputs: { ...picoInputs },
        ...(rawClinicalQuestion.trim() ? { rawClinicalQuestion: rawClinicalQuestion.trim() } : {}),
        searchSettings: sanitizeSearchSettings(settings),
        resultData,
        refinementCount,
        screenedArticles,
        robEvaluations,
        ...(importBatches.length > 0 ? { importBatches: [...importBatches] } : {}),
        ...(deduplicationStats ? { deduplicationStats } : {}),
        ...(prosperoId.trim() ? { prosperoId: prosperoId.trim() } : {}),
        ...(prosperoDraft ? { prosperoDraft } : {}),
        ...(id === '__draft_tmp__'
          ? {
              sourceReviewId: activeReviewId,
              hasUnsavedNamedReviewChanges: Boolean(
                activeReviewId && hasUnsavedReviewChangesRef.current
              )
            }
          : {})
      };
    },
    [
      activeReviewId,
      activeReviewTitle,
      picoInputs,
      rawClinicalQuestion,
      wizardStep,
      resultData,
      screenedArticles,
      robEvaluations,
      importBatches,
      deduplicationStats,
      prosperoId,
      prosperoDraft,
      settings,
      refinementCount
    ]
  );

  const applyRestoredSnapshot = useCallback(
    (
      snapshot: SavedReviewSnapshot,
      isNamedReview: boolean,
      knownSavedReviews?: readonly SavedReviewSnapshot[]
    ) => {
      pipelineEpochRef.current += 1;
      reviewContextEpochRef.current += 1;
      step2LockEpochRef.current = null;
      if (isNamedReview) {
        hasUserEditedRef.current = true;
      }
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      setIsGenerating(false);
      setIsRefiningAudit(false);
      setIsUpdatingQuery(false);
      setIsRunningAiAudit(false);
      setIsAiAuditStale(false);
      setIsScreeningActive(false);
      setIsRobOrPdfActive(false);
      let restoredUnsaved = false;
      if (!isNamedReview && snapshot.sourceReviewId) {
        if (typeof snapshot.hasUnsavedNamedReviewChanges === 'boolean') {
          restoredUnsaved = snapshot.hasUnsavedNamedReviewChanges;
        } else if (knownSavedReviews) {
          const matchedSaved = knownSavedReviews.find((r) => r.id === snapshot.sourceReviewId);
          if (matchedSaved) {
            restoredUnsaved =
              snapshot.summary.robAssessedCount !== matchedSaved.summary.robAssessedCount ||
              snapshot.summary.screenedCount !== matchedSaved.summary.screenedCount ||
              snapshot.summary.includedCount !== matchedSaved.summary.includedCount;
          }
        }
      }
      pendingBaselineCaptureRef.current = true;
      setBaselineSyncNonce((n) => n + 1);
      if (!isNamedReview) {
        skipNextAutosaveRef.current = true;
      }
      hasUnsavedReviewChangesRef.current = restoredUnsaved;
      setHasUnsavedReviewChanges(restoredUnsaved);
      setJustSavedStep2(false);
      const restoredSettings = sanitizeSearchSettings(snapshot.searchSettings);
      setPicoInputs({ ...snapshot.picoInputs });
      setRawClinicalQuestion(snapshot.rawClinicalQuestion || '');
      setSettings(restoredSettings);
      setReviewResetKey(prev => prev + 1);
      setReviewSessionId(prev => prev + 1);
      const restoredResultData: PipelineResultData | null = snapshot.resultData
        ? {
            ...snapshot.resultData,
            lastCountedPubMedQuery:
              snapshot.resultData.lastCountedPubMedQuery ??
              (snapshot.resultData.liveResult?.error ? undefined : snapshot.resultData.pubmedQuery),
            picoFingerprint:
              normalizeLegacyPicoFingerprint(snapshot.resultData.picoFingerprint) ??
              computePicoGenerationFingerprint(snapshot.picoInputs, restoredSettings),
            structuredAxes:
              snapshot.resultData.structuredAxes ??
              snapshot.resultData.mappedBlocks
                .map((b) => b.structuredAxis)
                .filter((a): a is StructuredAxis => Boolean(a)),
            compiledInventory: snapshot.resultData.compiledInventory ?? [],
            usedFallback: snapshot.resultData.usedFallback ?? false
          }
        : null;
      resultDataRef.current = restoredResultData;
      setResultData(restoredResultData);
      setRefinementCount(snapshot.refinementCount || 0);
      setLastNoOpPatchFingerprint(null);
      setScreenedArticles([...snapshot.screenedArticles]);
      setRobEvaluations({ ...snapshot.robEvaluations });
      setImportBatches(snapshot.importBatches ? [...snapshot.importBatches] : []);
      setDeduplicationStats(snapshot.deduplicationStats);
      setProsperoId(snapshot.prosperoId || '');
      setProsperoDraft(snapshot.prosperoDraft ?? null);
      const restoredQuery = (snapshot.resultData?.pubmedQuery || '').trim();
      setHydratedQuery(snapshot.screenedArticles.length > 0 && restoredQuery ? restoredQuery : '');
      setWizardStep(snapshot.resultData ? snapshot.wizardStep : 1);
      setErrorBanner(null);
      if (isNamedReview) {
        setActiveReviewId(snapshot.id);
        setActiveReviewTitle(snapshot.title);
      } else {
        setActiveReviewId(snapshot.sourceReviewId ?? null);
        setActiveReviewTitle(snapshot.title || '');
      }
    },
    []
  );

  const buildLatestDraftForExpiryRef = useRef<(() => Omit<SavedReviewSnapshot, 'id'> | null) | null>(null);
  const externalTabUpdatedRef = useRef<boolean>(false);
  const resumeReviewEpochRef = useRef<number>(0);

  // Cycle de vie de l'adaptateur Cloud D1 + cache IndexedDB scopé (strictement réservé aux comptes approuvés)
  useEffect(() => {
    if (!user || user.status !== 'approved') {
      cloudAdapterRef.current?.dispose();
      cloudAdapterRef.current = null;
      isDraftHydratedRef.current = false;
      externalTabUpdatedRef.current = false;
      return;
    }

    let active = true;
    externalTabUpdatedRef.current = false;
    const currentUserId = user.id;

    const flushDraftBeforeSessionExpiry = () => {
      const latestDraft = buildLatestDraftForExpiryRef.current?.() ?? null;
      if (latestDraft) {
        void persistLocalDraftSnapshot(currentUserId, latestDraft).catch(() => {});
      }
    };

    const adapter = createCloudReviewStorageAdapter({
      userId: currentUserId,
      onSyncStateChange: (nextState) => {
        if (active) setCloudSyncState(nextState);
      },
      onAuthError: (errorCode) => {
        if (errorCode === 'session_invalid') {
          flushDraftBeforeSessionExpiry();
        }
        if (active) {
          void refreshAuth();
        }
      }
    });
    cloudAdapterRef.current = adapter;

    const unsubscribeAuthInvalidation = registerAuthInvalidationListener((errorCode) => {
      if (errorCode === 'session_invalid') {
        flushDraftBeforeSessionExpiry();
      }
    });

    const unsubscribeCrossTab = subscribeCrossTabEvents((event) => {
      if (!active) return;
      if (event.type === 'auth_changed' && event.userId !== currentUserId) {
        if (autoSaveTimerRef.current) {
          clearTimeout(autoSaveTimerRef.current);
          autoSaveTimerRef.current = null;
        }
        adapter.dispose();
        isDraftHydratedRef.current = false;
        void refreshAuth();
        return;
      }
      if (event.type === 'review_saved' && event.userId === currentUserId) {
        if (autoSaveTimerRef.current) {
          clearTimeout(autoSaveTimerRef.current);
          autoSaveTimerRef.current = null;
        }
        adapter.cancelPendingDraftSync();
        externalTabUpdatedRef.current = true;
        void adapter
          .listReviews()
          .then((reviews) => {
            if (active) setSavedReviews(reviews);
          })
          .catch(() => {});
      }
    });

    const hydrateStorage = async () => {
      try {
        await purgeLocalReviewDatabases(currentUserId);
        if (!active) return;
        const [reviews, draft] = await Promise.all([
          adapter.listReviews(),
          adapter.loadActiveDraft()
        ]);
        if (!active) return;
        setSavedReviews(reviews);
        if (draft && !hasUserEditedRef.current) {
          applyRestoredSnapshot(draft, false, reviews);
        }
      } catch {
        // Les erreurs d'auth sont déjà gérées via onAuthError
      } finally {
        if (active) {
          isDraftHydratedRef.current = true;
        }
      }
    };
    void hydrateStorage();

    return () => {
      active = false;
      isDraftHydratedRef.current = false;
      unsubscribeAuthInvalidation();
      unsubscribeCrossTab();
      adapter.dispose();
      if (cloudAdapterRef.current === adapter) {
        cloudAdapterRef.current = null;
      }
    };
  }, [user, applyRestoredSnapshot, refreshAuth]);

  const flushPendingDraft = useCallback((immediateCloud = false) => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (!isDraftHydratedRef.current || externalTabUpdatedRef.current) return;
    if (!hasMeaningfulDraftContent(picoInputs, resultData)) {
      if (immediateCloud) {
        void cloudAdapterRef.current?.flushPendingSync();
      }
      return;
    }
    const payload = buildSnapshotPayload('__draft_tmp__');
    void persistActiveDraftSafely(payload, immediateCloud);
  }, [picoInputs, resultData, buildSnapshotPayload, persistActiveDraftSafely]);

  useEffect(() => {
    buildLatestDraftForExpiryRef.current = () => {
      if (!isDraftHydratedRef.current) return null;
      if (!hasMeaningfulDraftContent(picoInputs, resultData)) return null;
      return buildSnapshotPayload('__draft_tmp__');
    };
  }, [picoInputs, resultData, buildSnapshotPayload]);

  // Suivi O(1) des modifications non enregistrées dans la revue nommée active (Étapes 1–4)
  useEffect(() => {
    const currentSnapshotRefs = {
      picoInputs,
      rawClinicalQuestion,
      settings,
      resultData,
      refinementCount,
      screenedArticles,
      robEvaluations,
      importBatches,
      deduplicationStats,
      prosperoId,
      prosperoDraft
    };
    if (!isDraftHydratedRef.current || pendingBaselineCaptureRef.current) {
      lastTrackedContentRef.current = currentSnapshotRefs;
      if (isDraftHydratedRef.current) {
        pendingBaselineCaptureRef.current = false;
      }
      return;
    }
    const prev = lastTrackedContentRef.current;
    lastTrackedContentRef.current = currentSnapshotRefs;
    if (!prev || activeReviewId === null) return;
    const contentChanged =
      prev.picoInputs !== picoInputs ||
      prev.rawClinicalQuestion !== rawClinicalQuestion ||
      prev.settings !== settings ||
      prev.resultData !== resultData ||
      prev.refinementCount !== refinementCount ||
      prev.screenedArticles !== screenedArticles ||
      prev.robEvaluations !== robEvaluations ||
      prev.importBatches !== importBatches ||
      prev.deduplicationStats !== deduplicationStats ||
      prev.prosperoId !== prosperoId ||
      prev.prosperoDraft !== prosperoDraft;
    if (contentChanged && !hasUnsavedReviewChangesRef.current) {
      hasUnsavedReviewChangesRef.current = true;
      setHasUnsavedReviewChanges(true);
    }
  }, [
    baselineSyncNonce,
    activeReviewId,
    picoInputs,
    rawClinicalQuestion,
    settings,
    resultData,
    refinementCount,
    screenedArticles,
    robEvaluations,
    importBatches,
    deduplicationStats,
    prosperoId,
    prosperoDraft
  ]);

  // Synchronisation immédiate à la fin d'une vague de screening (transition true -> false)
  useEffect(() => {
    const wasActive = wasScreeningActiveRef.current;
    wasScreeningActiveRef.current = isScreeningActive;
    if (wasActive && !isScreeningActive && isDraftHydratedRef.current) {
      flushPendingDraft(true);
    }
  }, [isScreeningActive, flushPendingDraft]);

  // Synchronisation immédiate à la fin d'un batch RoB / PDF / PMC (transition true -> false)
  useEffect(() => {
    const wasActive = wasRobOrPdfActiveRef.current;
    wasRobOrPdfActiveRef.current = isRobOrPdfActive;
    if (wasActive && !isRobOrPdfActive && isDraftHydratedRef.current) {
      flushPendingDraft(true);
    }
  }, [isRobOrPdfActive, flushPendingDraft]);

  // Auto-sauvegarde locale anti-F5 (debounce 1 000 ms -> IndexedDB scopé + debounce 3 s -> D1)
  useEffect(() => {
    const currentAutosaveContent = {
      activeReviewId,
      picoInputs,
      rawClinicalQuestion,
      settings,
      resultData,
      refinementCount,
      screenedArticles,
      robEvaluations,
      importBatches,
      deduplicationStats,
      prosperoId,
      prosperoDraft
    };
    const prevAutosaveContent = lastAutosaveContentRef.current;
    lastAutosaveContentRef.current = currentAutosaveContent;

    if (!isDraftHydratedRef.current || isScreeningActive) return;
    if (skipNextAutosaveRef.current) {
      skipNextAutosaveRef.current = false;
      return;
    }
    if (!hasMeaningfulDraftContent(picoInputs, resultData)) return;

    const contentOrReviewChanged =
      !prevAutosaveContent ||
      prevAutosaveContent.activeReviewId !== activeReviewId ||
      prevAutosaveContent.picoInputs !== picoInputs ||
      prevAutosaveContent.rawClinicalQuestion !== rawClinicalQuestion ||
      prevAutosaveContent.settings !== settings ||
      prevAutosaveContent.resultData !== resultData ||
      prevAutosaveContent.refinementCount !== refinementCount ||
      prevAutosaveContent.screenedArticles !== screenedArticles ||
      prevAutosaveContent.robEvaluations !== robEvaluations ||
      prevAutosaveContent.importBatches !== importBatches ||
      prevAutosaveContent.deduplicationStats !== deduplicationStats ||
      prevAutosaveContent.prosperoId !== prosperoId ||
      prevAutosaveContent.prosperoDraft !== prosperoDraft;

    if (externalTabUpdatedRef.current && !contentOrReviewChanged) {
      return;
    }
    externalTabUpdatedRef.current = false;

    const timer = setTimeout(() => {
      autoSaveTimerRef.current = null;
      const payload = buildSnapshotPayload('__draft_tmp__');
      void persistActiveDraftSafely(payload, false);
    }, 1000);
    autoSaveTimerRef.current = timer;

    return () => {
      clearTimeout(timer);
      if (autoSaveTimerRef.current === timer) {
        autoSaveTimerRef.current = null;
      }
    };
  }, [
    isScreeningActive,
    activeReviewId,
    picoInputs,
    rawClinicalQuestion,
    settings,
    resultData,
    refinementCount,
    screenedArticles,
    robEvaluations,
    importBatches,
    deduplicationStats,
    prosperoId,
    prosperoDraft,
    wizardStep,
    buildSnapshotPayload,
    persistActiveDraftSafely
  ]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingDraft(true);
      }
    };
    const onPageHide = () => {
      // Sur pagehide (fermeture onglet / F5), ne jamais lancer de PUT cloud partiel
      // dont on ne pourrait pas lire `updatedAt` : tentative locale IDB uniquement.
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      if (
        !isDraftHydratedRef.current ||
        externalTabUpdatedRef.current ||
        !user?.id ||
        !hasMeaningfulDraftContent(picoInputs, resultData)
      ) {
        return;
      }
      const { id: _unused, ...draftWithoutId } = buildSnapshotPayload('__draft_tmp__');
      void _unused;
      void persistLocalDraftSnapshot(user.id, draftWithoutId).catch(() => {});
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const hasPendingWork = Boolean(
        cloudAdapterRef.current?.hasPendingSync() ||
          autoSaveTimerRef.current !== null ||
          isScreeningActive ||
          isRobOrPdfActive
      );
      if (hasPendingWork) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [
    flushPendingDraft,
    user,
    picoInputs,
    resultData,
    buildSnapshotPayload,
    isScreeningActive,
    isRobOrPdfActive
  ]);

  const downloadReviewSnapshotJson = useCallback((snapshot: SavedReviewSnapshot) => {
    const json = serializeReviewToJson(snapshot);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const safeSlug =
      snapshot.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/gi, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48) || 'revue_meshcraft';
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeSlug}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const handleExportCurrentReviewJson = useCallback(() => {
    const id = activeReviewId || `rev-${Date.now()}`;
    const snapshot = buildSnapshotPayload(id, activeReviewTitle || undefined);
    downloadReviewSnapshotJson(snapshot);
  }, [activeReviewId, activeReviewTitle, buildSnapshotPayload, downloadReviewSnapshotJson]);

  const handleExportSavedReviewJson = useCallback(
    async (snapshot: SavedReviewSnapshot): Promise<void> => {
      const adapter = cloudAdapterRef.current;
      const fullSnapshot = adapter ? await adapter.getReview(snapshot.id) : null;
      if (!fullSnapshot) {
        setErrorBanner(t.reviewsDrawer.exportReviewErrorFeedback);
        throw new Error(t.reviewsDrawer.exportReviewErrorFeedback);
      }
      downloadReviewSnapshotJson(fullSnapshot);
    },
    [downloadReviewSnapshotJson, t.reviewsDrawer.exportReviewErrorFeedback]
  );

  const handleResumeSavedReview = useCallback(
    async (snapshot: SavedReviewSnapshot): Promise<void> => {
      const adapter = cloudAdapterRef.current;
      const epoch = ++resumeReviewEpochRef.current;
      const fullSnapshot = adapter ? await adapter.getReview(snapshot.id) : null;
      if (epoch !== resumeReviewEpochRef.current) {
        return;
      }
      if (!fullSnapshot) {
        setErrorBanner(t.reviewsDrawer.loadReviewErrorFeedback);
        throw new Error(t.reviewsDrawer.loadReviewErrorFeedback);
      }
      externalTabUpdatedRef.current = false;
      applyRestoredSnapshot(fullSnapshot, true);
    },
    [applyRestoredSnapshot, t.reviewsDrawer.loadReviewErrorFeedback]
  );

  const handleSaveCurrentReview = async (customTitle?: string): Promise<void> => {
    const adapter = cloudAdapterRef.current;
    if (!adapter) return;
    try {
      const existing = activeReviewId ? savedReviews.find(r => r.id === activeReviewId) : undefined;
      const reviewId = existing?.id || `rev-${Date.now()}`;
      const snapshot = buildSnapshotPayload(reviewId, customTitle, existing?.createdAt);
      const saved = await adapter.saveReview(snapshot);
      pendingBaselineCaptureRef.current = true;
      setBaselineSyncNonce((n) => n + 1);
      hasUnsavedReviewChangesRef.current = false;
      setHasUnsavedReviewChanges(false);
      setActiveReviewId(saved.id);
      setActiveReviewTitle(saved.title);
      const updatedList = await adapter.listReviews();
      setSavedReviews(updatedList);
      // Réaligner immédiatement le brouillon actif (sourceReviewId + hasUnsavedNamedReviewChanges: false)
      // afin qu'un rechargement ultérieur ne lève aucun faux positif de divergence.
      persistImmediateDraft({
        resultData,
        activeReviewId: saved.id,
        activeReviewTitle: saved.title,
        hasUnsavedNamedReviewChanges: false
      });
      setJustSavedStep2(true);
      setTimeout(() => setJustSavedStep2(false), 2500);
    } catch (err: unknown) {
      if (err instanceof StorageQuotaExceededError) {
        setErrorBanner(err.message);
      }
      throw err;
    }
  };

  const handleDeleteReview = async (id: string): Promise<void> => {
    const adapter = cloudAdapterRef.current;
    if (!adapter) return;
    try {
      await adapter.deleteReview(id);
      if (activeReviewId === id) {
        setActiveReviewId(null);
        setActiveReviewTitle('');
      }
      const updatedList = await adapter.listReviews();
      setSavedReviews(updatedList);
    } catch (err: unknown) {
      setErrorBanner(mapErrorToUserMessage(err));
      throw err;
    }
  };

  const handleImportReviewJson = async (
    rawJson: string
  ): Promise<{ ok: boolean; error?: string; renamedOnCollision?: boolean }> => {
    const adapter = cloudAdapterRef.current;
    if (!adapter) {
      return { ok: false, error: t.reviewsDrawer.loadReviewErrorFeedback };
    }
    const parsed = parseAndValidateReviewJson(rawJson);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    hasUserEditedRef.current = true;
    externalTabUpdatedRef.current = false;
    try {
      const existingIds = [
        ...savedReviews.map((r) => r.id),
        ...(activeReviewId ? [activeReviewId] : [])
      ];
      const resolvedId = resolveImportedReviewId(parsed.snapshot.id, existingIds);
      const snapshotToSave: SavedReviewSnapshot = resolvedId.wasRenamed
        ? { ...parsed.snapshot, id: resolvedId.id }
        : parsed.snapshot;
      const saved = await adapter.saveReview(snapshotToSave);
      const updatedList = await adapter.listReviews();
      setSavedReviews(updatedList);
      applyRestoredSnapshot(saved, true);
      return { ok: true, renamedOnCollision: resolvedId.wasRenamed };
    } catch (err: unknown) {
      if (isQuotaExceededError(err)) {
        const message =
          err instanceof StorageQuotaExceededError
            ? err.message
            : new StorageQuotaExceededError(undefined, err).message;
        setErrorBanner(message);
        return { ok: false, error: message };
      }
      return { ok: false, error: mapErrorToUserMessage(err) };
    }
  };

  const handleStartNewReview = async (): Promise<void> => {
    pipelineEpochRef.current += 1;
    reviewContextEpochRef.current += 1;
    step2LockEpochRef.current = null;
    hasUserEditedRef.current = true;
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    await cloudAdapterRef.current?.clearActiveDraft();
    setIsGenerating(false);
    setIsRefiningAudit(false);
    setIsUpdatingQuery(false);
    setIsRunningAiAudit(false);
    setIsAiAuditStale(false);
    setIsScreeningActive(false);
    setIsRobOrPdfActive(false);
    pendingBaselineCaptureRef.current = true;
    setBaselineSyncNonce((n) => n + 1);
    hasUnsavedReviewChangesRef.current = false;
    setHasUnsavedReviewChanges(false);
    setJustSavedStep2(false);
    setPicoInputs(EMPTY_PICO_INPUTS);
    setRawClinicalQuestion('');
    setSettings(DEFAULT_SETTINGS);
    setReviewResetKey(prev => prev + 1);
    setReviewSessionId(prev => prev + 1);
    resultDataRef.current = null;
    setResultData(null);
    setScreenedArticles([]);
    setRobEvaluations({});
    setImportBatches([]);
    setDeduplicationStats(undefined);
    setProsperoId('');
    setProsperoDraft(null);
    setHydratedQuery('');
    setRefinementCount(0);
    setLastNoOpPatchFingerprint(null);
    setActiveReviewId(null);
    setActiveReviewTitle('');
    setCurrentStep(0);
    setStepLogs({});
    setErrorBanner(null);
    setWizardStep(1);
  };

  const hasUnsavedChangesInNamedReview = Boolean(
    activeReviewId !== null && hasUnsavedReviewChanges
  );
  const canSaveCurrent = hasMeaningfulDraftContent(picoInputs, resultData);
  const isCurrentSaved = Boolean(
    !hasUnsavedReviewChanges && (justSavedStep2 || (activeReviewId && savedReviews.some(r => r.id === activeReviewId)))
  );
  const prismaData = useMemo(
    () =>
      resultData
        ? generatePrismaSummaryData(
            resultData.liveResult,
            resultData.mappedBlocks,
            picoInputs,
            screenedArticles,
            deduplicationStats,
            locale
          )
        : null,
    [resultData, picoInputs, screenedArticles, deduplicationStats, locale]
  );

  const reviewProgress: ProsperoReviewProgress = useMemo(() => {
    let totalScreened = 0;
    let robEvaluatedCount = 0;
    for (const art of screenedArticles) {
      if (art.status === 'included' || art.status === 'maybe' || art.status === 'excluded') {
        totalScreened += 1;
      }
      if (art.status === 'included') {
        const key = getArticleKey(art);
        if (robEvaluations[key] || (art.pmid && robEvaluations[art.pmid])) {
          robEvaluatedCount += 1;
        }
      }
    }
    return {
      corpusLoadedCount: screenedArticles.length,
      totalScreened,
      robEvaluatedCount
    };
  }, [screenedArticles, robEvaluations]);

  const currentPicoFingerprint = useMemo(
    () => computePicoGenerationFingerprint(picoInputs, settings),
    [picoInputs, settings]
  );
  const isPicoStale = Boolean(
    resultData?.picoFingerprint && resultData.picoFingerprint !== currentPicoFingerprint
  );
  const isPubMedCountStale = isPubMedCountStaleForResult(resultData);

  const handleSelectWizardStep = (targetStep: WizardStepNumber): void => {
    if (isGenerating || isRefiningAudit) return;
    if (targetStep === 1) {
      setWizardStep(1);
      return;
    }
    if (!resultData || isPicoStale) {
      setWizardStep(1);
      return;
    }
    if (
      !canAccessWizardStep(targetStep, {
        hasResults: Boolean(resultData),
        isGenerating,
        isPicoStale,
        isPubMedCountStale,
        isUpdatingQuery,
        isRefiningAudit,
        currentStep: wizardStep
      })
    ) {
      return;
    }
    setWizardStep(targetStep);
  };

  const isPatchStabilized = Boolean(
    resultData &&
      lastNoOpPatchFingerprint === computeRefinementStateFingerprint(resultData.pubmedQuery, settings)
  );

  return (
    <div className="min-h-screen flex flex-col font-sans bg-slate-50 text-slate-900">
      <Header
        onOpenHistory={() => setIsHistoryOpen(true)}
        onOpenPrerequisites={() => {
          setOnboardingStep(2);
          setIsOnboardingOpen(true);
        }}
        onOpenAiSettings={() => setIsAiSettingsOpen(true)}
        onOpenVideoTutorial={() => setIsVideoTutorialOpen(true)}
        isHetopConnected={effectiveIsHetopConnected}
        hasNcbiKey={Boolean(secretsStatus?.ncbi.configured ?? hasNcbiApiKey())}
        isAiOnline={aiStatus?.online ?? false}
        aiProvider={getAiConfig().provider}
        historyCount={savedReviews.length}
        hasUnsavedNamedReviewChanges={hasUnsavedChangesInNamedReview}
        isGenerating={isGenerating}
        wizardStep={wizardStep}
        onSelectWizardStep={(step) => { handleSelectWizardStep(step); }}
        hasResults={Boolean(resultData)}
        isPicoStale={isPicoStale}
        isPubMedCountStale={isPubMedCountStale}
        isUpdatingQuery={isUpdatingQuery}
        user={user}
        adminPendingCount={effectiveAdminPendingCount}
        onOpenAdminModal={() => setIsAdminModalOpen(true)}
        onOpenAccountModal={() => setIsAccountModalOpen(true)}
        onLogout={() => { void logout(); }}
        onLocaleChange={(nextLocale) => { void updatePreferences({ locale: nextLocale }); }}
        syncState={cloudSyncState}
        onRetrySync={() => { void cloudAdapterRef.current?.retryPendingSync().catch(() => {}); }}
      />

      <main className={`flex-1 ${wizardStep === 4 ? 'max-w-[1440px]' : 'max-w-7xl'} w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6`}>
        {/* Bandeau bloquant de désynchronisation PICO Étape 1 → Étapes 2–4 */}
        {isPicoStale && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-xs font-bold text-amber-950">{t.header.picoStaleBannerTitle}</p>
              <p className="text-xs text-amber-900">{t.header.picoStaleBannerDesc}</p>
            </div>
            <button
              type="button"
              disabled={isGenerating}
              onClick={() => void handleGenerate()}
              className="shrink-0 inline-flex items-center justify-center px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
            >
              {t.header.picoStaleRegenerateBtn}
            </button>
          </div>
        )}

        {/* Bandeau d'erreur convivial et non bloquant */}
        {errorBanner && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex items-center justify-between gap-3">
            <p className="text-xs font-medium text-amber-900">{errorBanner}</p>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-xs font-semibold text-amber-800 hover:text-amber-950 px-2.5 py-1 rounded-md border border-amber-300 bg-white"
            >
              ✕
            </button>
          </div>
        )}

        {/* ÉTAPE 1 : Question Clinique & Structuration PICO/PECO */}
        {wizardStep === 1 && (
          <div className="space-y-5">
            <PicoForm
              key={reviewResetKey}
              picoInputs={picoInputs}
              setPicoInputs={handleUserPicoChange}
              rawClinicalQuestion={rawClinicalQuestion}
              onRawClinicalQuestionChange={handleUserRawQuestionChange}
              settings={settings}
              setSettings={handleUserSettingsChange}
              onGenerate={() => void handleGenerate()}
              isGenerating={isGenerating}
              onOpenAiSettings={() => setIsAiSettingsOpen(true)}
            />
            {(isGenerating || currentStep > 0) && (
              <AgentStepper
                currentStep={currentStep}
                stepLogs={stepLogs}
              />
            )}
          </div>
        )}

        {/* ÉTAPE 2 : Validation Terminologique MeSH & Équations Multi-Bases */}
        {wizardStep === 2 && resultData && (
          <div className="space-y-5">
            {(isGenerating || isRefiningAudit) && (
              <AgentStepper
                currentStep={currentStep}
                stepLogs={stepLogs}
              />
            )}
            <EquationOutput
              key={reviewResetKey}
              resultData={resultData}
              picoInputs={picoInputs}
              rawClinicalQuestion={rawClinicalQuestion}
              settings={settings}
              onSaveHistory={() => { void handleSaveCurrentReview(); }}
              isSaved={isCurrentSaved}
              onPreviewAuditRefinement={() => handlePreviewAuditRefinement()}
              onCommitAuditRefinement={(preview) => handleCommitAuditRefinement(preview)}
              isRefiningAudit={isRefiningAudit}
              isPatchStabilized={isPatchStabilized}
              refinementCount={refinementCount}
              onUpdatePubMedQuery={async (q, syncPayload) => {
                const res = await handleUpdatePubMedQuery(q, syncPayload, {
                  preserveQualitativeAudit: true
                });
                return res.ok;
              }}
              onRefreshPubMedAndAudit={async (q, syncPayload) => {
                await handleRefreshPubMedAndAudit(q, syncPayload);
              }}
              onUpdateSecondaryQuery={handleUpdateSecondaryQuery}
              onToggleEmbaseExcludeConferenceAbstracts={handleToggleEmbaseExcludeConferenceAbstracts}
              onSyncBlocksAndQueries={handleSyncBlocksAndQueries}
              onToggleAxisActive={handleToggleAxisActive}
              isGenerating={isGenerating}
              isUpdatingQuery={isUpdatingQuery}
              isPubMedCountStale={isPubMedCountStale}
              onRunAiAudit={() => { void handleRunManualAiAudit(); }}
              isRunningAiAudit={isRunningAiAudit}
              isAiAuditStale={isAiAuditStale}
              onBackToStep1={() => setWizardStep(1)}
              onGoToStep3={() => { handleSelectWizardStep(3); }}
              reviewProgress={reviewProgress}
              prosperoDraft={prosperoDraft}
              onProsperoDraftChange={setProsperoDraft}
            />
          </div>
        )}

        {/* ÉTAPES 3 & 4 : Screening Assisté, Pont Rayyan, Matrice de Lecture, RoB 2 & PRISMA 2020 */}
        {/* Maintenu monté dès que resultData existe pour préserver l'état de screening entre les étapes */}
        {resultData && prismaData && (
          <div className={wizardStep === 3 || wizardStep === 4 ? 'block' : 'hidden'}>
            <PrismaFlowchart
              prismaData={prismaData}
              pico={picoInputs}
              pubmedQuery={resultData.pubmedQuery || ''}
              embaseQuery={resultData.embaseQuery || ''}
              cochraneQuery={resultData.cochraneQuery || ''}
              realArticles={resultData.liveResult?.articles || []}
              pubmedIdList={resultData.liveResult?.idList}
              screenedArticles={screenedArticles}
              onScreenedArticlesChange={setScreenedArticles}
              robEvaluations={robEvaluations}
              onRobEvaluationsChange={setRobEvaluations}
              importBatches={importBatches}
              onImportBatchesChange={setImportBatches}
              deduplicationStats={deduplicationStats}
              onDeduplicationStatsChange={setDeduplicationStats}
              hydratedForQuery={hydratedQuery}
              onCorpusLoadedForQuery={setHydratedQuery}
              isActive={wizardStep === 3}
              wizardMode={wizardStep === 3 ? 'step3' : wizardStep === 4 ? 'step4' : 'hidden'}
              onBackToStep2={() => { handleSelectWizardStep(2); }}
              onGoToStep4={() => { handleSelectWizardStep(4); }}
              onBackToStep3={() => { handleSelectWizardStep(3); }}
              prosperoId={prosperoId}
              onProsperoIdChange={setProsperoId}
              settings={settings}
              mappedBlocks={resultData.mappedBlocks}
              rawClinicalQuestion={rawClinicalQuestion}
              reviewSessionId={reviewSessionId}
              onScreeningActiveChange={setIsScreeningActive}
              onRobActivityChange={setIsRobOrPdfActive}
            />
          </div>
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white py-5 text-center text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <p className="font-medium text-slate-600">
            {t.appTitle} — {t.footer.leftText}
          </p>
          <p className="text-slate-400 text-[11px]">
            {t.footer.rightText}
          </p>
        </div>
      </footer>

      <HistoryDrawer
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        reviews={savedReviews}
        activeReviewId={activeReviewId}
        hasUnsavedChangesInNamedReview={hasUnsavedChangesInNamedReview}
        defaultTitle={activeReviewTitle || buildDefaultReviewTitle(picoInputs)}
        canSaveCurrent={canSaveCurrent}
        hasActiveSession={Boolean(resultData || screenedArticles.length > 0)}
        onSaveCurrent={handleSaveCurrentReview}
        onResumeReview={handleResumeSavedReview}
        onDeleteReview={handleDeleteReview}
        onImportReviewJson={handleImportReviewJson}
        onNewReview={handleStartNewReview}
        onExportCurrentJson={handleExportCurrentReviewJson}
        onExportReviewJson={handleExportSavedReviewJson}
      />

      {isOnboardingOpen && (
        <OnboardingModal
          isOpen={isOnboardingOpen}
          step={onboardingStep}
          onStepChange={setOnboardingStep}
          allRequiredSecretsValidated={allRequiredSecretsValidated}
          onKeysValidated={() => {
            setIsHetopConnected(true);
            const cfg = getAiConfig();
            setAiStatus({
              online: true,
              provider: 'OpenAI',
              models: [],
              activeModel: resolveActiveModelForTask(cfg, 'reasoning'),
              batchModel: resolveActiveModelForTask(cfg, 'batch'),
              message: 'OpenAI prêt.'
            });
          }}
          onComplete={() => {
            setIsOnboardingOpen(false);
          }}
        />
      )}

      {isVideoTutorialOpen && (
        <VideoTutorialModal
          isOpen={isVideoTutorialOpen}
          onClose={() => setIsVideoTutorialOpen(false)}
        />
      )}

      {isAiSettingsOpen && (
        <AiSettingsModal
          isOpen={isAiSettingsOpen}
          onClose={() => {
            setIsAiSettingsOpen(false);
            setIsHetopConnected(isHetopConfigured());
            checkLocalAiStatus().then(st => setAiStatus(st)).catch(() => { });
          }}
          onStatusChange={(st) => setAiStatus(st)}
        />
      )}

      {user?.role === 'admin' && isAdminModalOpen && (
        <AdminUsersModal
          isOpen={isAdminModalOpen}
          onClose={() => setIsAdminModalOpen(false)}
          onPendingCountChange={setPendingUsersCount}
        />
      )}

      {isAccountModalOpen && (
        <AccountModal
          isOpen={isAccountModalOpen}
          onClose={() => setIsAccountModalOpen(false)}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <LanguageProvider>
      <AuthProvider>
        <AuthGate>
          <MeSHcraftStudioShell />
        </AuthGate>
      </AuthProvider>
    </LanguageProvider>
  );
}
