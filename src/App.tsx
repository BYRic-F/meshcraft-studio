import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import Header, { WizardStepNumber } from './components/Header';
import PicoForm from './components/PicoForm';
import AgentStepper from './components/AgentStepper';
import EquationOutput from './components/EquationOutput';
import PrismaFlowchart from './components/PrismaFlowchart';
import HistoryDrawer from './components/HistoryDrawer';
import PrerequisitesModal from './components/PrerequisitesModal';
import AiSettingsModal from './components/AiSettingsModal';
import { LanguageProvider, useTranslation } from './i18n';

import {
  runMultiAgentPipeline,
  applyIncrementalPatchPipeline,
  computeRefinementStateFingerprint,
  PicoInputs,
  PipelineSettings,
  MappedBlock,
  CritiqueReport,
  normalizeAuditObservation
} from './services/multiAgentWorkflow';
import {
  applyQueryPatchTransaction,
  buildPicoPreviewFromAxes
} from './services/queryPatchEngine';
import { generatePrismaSummaryData } from './services/prismaReport';
import { isHetopConfigured } from './services/hetopService';
import { hasNcbiApiKey, MAX_PUBMED_IMPORT_LIMIT } from './services/pubmedApi';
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
import type { CorpusDeduplicationStats, SourceImportBatch } from './services/studyRecordTypes';
import type { ProsperoDraftRecord, ProsperoReviewProgress } from './services/prosperoService';
import {
  SavedReviewSnapshot,
  listReviews,
  saveReview,
  deleteReview,
  saveActiveDraft,
  loadActiveDraft,
  clearActiveDraft,
  parseAndValidateReviewJson,
  buildDefaultReviewTitle,
  hasMeaningfulDraftContent,
  computeReviewSummary,
  sanitizeSearchSettings
} from './services/reviewStorageService';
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
  const { t } = useTranslation();

  const [wizardStep, setWizardStep] = useState<WizardStepNumber>(1);
  const [isAiSettingsOpen, setIsAiSettingsOpen] = useState(false);
  const [isUpdatingQuery, setIsUpdatingQuery] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [picoInputs, setPicoInputs] = useState<PicoInputs>(EMPTY_PICO_INPUTS);
  const [rawClinicalQuestion, setRawClinicalQuestion] = useState<string>('');

  const [settings, setSettings] = useState<PipelineSettings>(DEFAULT_SETTINGS);
  const [reviewResetKey, setReviewResetKey] = useState<number>(0);

  const [currentStep, setCurrentStep] = useState<number>(0);
  const [stepLogs, setStepLogs] = useState<Record<number, { status: string; message: string }>>({});
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [isRefiningAudit, setIsRefiningAudit] = useState<boolean>(false);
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
  const isDraftHydratedRef = useRef<boolean>(false);

  const [isHistoryOpen, setIsHistoryOpen] = useState<boolean>(false);
  const [isPrerequisitesOpen, setIsPrerequisitesOpen] = useState<boolean>(false);
  const [lastNoOpPatchFingerprint, setLastNoOpPatchFingerprint] = useState<string | null>(null);
  const [isHetopConnected, setIsHetopConnected] = useState<boolean>(() => isHetopConfigured());
  const [aiStatus, setAiStatus] = useState<LocalModelStatus | null>(null);

  const handleGenerate = async (customInputs?: unknown, customSettings?: unknown): Promise<boolean> => {
    const inputsToUse: PicoInputs = isPicoInputsCandidate(customInputs) ? customInputs : picoInputs;
    const settingsToUse: PipelineSettings = isPipelineSettingsCandidate(customSettings) ? customSettings : settings;

    setIsGenerating(true);
    setErrorBanner(null);
    setLastNoOpPatchFingerprint(null);
    if (!settingsToUse.previousAudit) {
      setRefinementCount(0);
    }
    setCurrentStep(1);
    setStepLogs({});

    try {
      const result = await runMultiAgentPipeline(
        inputsToUse,
        settingsToUse,
        (stepId: number, status: string, message: string) => {
          setCurrentStep(stepId);
          setStepLogs(prev => ({
            ...prev,
            [stepId]: { status, message }
          }));
        }
      );
      setResultData(result);
      setScreenedArticles([]);
      setRobEvaluations({});
      setImportBatches([]);
      setDeduplicationStats(undefined);
      setHydratedQuery('');
      setCurrentStep(6);
      setWizardStep(2);
      if (result.critiqueReport?.auditError) {
        setErrorBanner(result.critiqueReport.auditError);
      }
      return true;
    } catch (err: unknown) {
      setErrorBanner(mapErrorToUserMessage(err));
      return false;
    } finally {
      setIsGenerating(false);
    }
  };

  const handlePreviewAuditRefinement = async (): Promise<AuditRefinementResult | null> => {
    if (!resultData?.critiqueReport || isRefiningAudit || isGenerating) return null;
    const currentFingerprint = computeRefinementStateFingerprint(resultData.pubmedQuery, settings);
    if (lastNoOpPatchFingerprint === currentFingerprint) {
      return null;
    }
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
          pubmedQuery: resultData.pubmedQuery
        }
      );
      const initialComparatorActive = Boolean(settings.activePico?.c && picoInputs.c?.trim());
      const patchPreview = applyQueryPatchTransaction(effectiveAxes, proposal, {
        initialComparatorActive,
        articleCount: resultData.liveResult?.count
      });
      const hasApplicableOps = patchPreview.appliedOps.length > 0;
      if (!hasApplicableOps) {
        setLastNoOpPatchFingerprint(currentFingerprint);
      }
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
        patchPreview
      };
    } catch (err: unknown) {
      setErrorBanner(mapErrorToUserMessage(err));
      return null;
    } finally {
      setIsRefiningAudit(false);
    }
  };

  const handleCommitAuditRefinement = async (preview: AuditRefinementResult): Promise<boolean> => {
    if (isGenerating || isRefiningAudit) return false;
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

    const diffParts: string[] = [];
    for (const axisKey of ['p', 'i', 'c', 'o', 'not'] as const) {
      const beforeVal = (picoInputs[axisKey] || '').trim();
      const afterVal = (preview.refinedPico[axisKey] || '').trim();
      if (beforeVal !== afterVal) {
        diffParts.push(`${axisKey.toUpperCase()}: "${beforeVal}" -> "${afterVal}"`);
      }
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
        changesSummary: diffParts.length > 0 ? diffParts.join(' ; ') : 'Ajustement des paramètres/axes actifs'
      }
    };

    if (preview.patchProposal && resultData?.structuredAxes && resultData.structuredAxes.length > 0) {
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
            setCurrentStep(stepId);
            setStepLogs(prev => ({
              ...prev,
              [stepId]: { status, message }
            }));
          }
        });
        setRefinementCount(nextCount);
        setLastNoOpPatchFingerprint(null);
        setSettings(newSettings);
        setResultData(patchOutcome.result);
        setScreenedArticles([]);
        setRobEvaluations({});
        setImportBatches([]);
        setDeduplicationStats(undefined);
        setHydratedQuery('');
        setCurrentStep(6);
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
        setErrorBanner(mapErrorToUserMessage(err));
        return false;
      } finally {
        setIsRefiningAudit(false);
      }
    }

    const succeeded = await handleGenerate(preview.refinedPico, newSettings);
    if (!succeeded) {
      return false;
    }
    setSettings(newSettings);
    setRefinementCount(nextCount);
    return true;
  };

  const handleUpdatePubMedQuery = async (
    newQuery: string,
    syncPayload?: {
      readonly mappedBlocks?: MappedBlock[];
      readonly embaseQuery?: string;
      readonly cochraneQuery?: string;
      readonly compiledInventory?: CompiledAxisInventory[];
    }
  ) => {
    if (!resultData || isGenerating || isUpdatingQuery) return;
    setIsUpdatingQuery(true);
    setErrorBanner(null);
    const effectiveBlocks = syncPayload?.mappedBlocks ?? resultData.mappedBlocks;
    const effectiveEmbase = syncPayload?.embaseQuery ?? resultData.embaseQuery;
    const effectiveCochrane = syncPayload?.cochraneQuery ?? resultData.cochraneQuery;
    const derivedAxes = (effectiveBlocks || [])
      .map((b) => b.structuredAxis)
      .filter((a): a is StructuredAxis => Boolean(a));
    const nextStructuredAxes =
      derivedAxes.length > 0 ? derivedAxes : resultData.structuredAxes;
    const effectiveCompiledInventory =
      syncPayload?.compiledInventory ?? resultData.compiledInventory;

    try {
      const live = await queryPubMedLive(newQuery, { maxResults: MAX_PUBMED_IMPORT_LIMIT, sort: 'relevance' });
      const activeBlocks = settings.activePico || { p: true, i: true, c: false, o: true, not: false };
      const totalSynonyms = (effectiveBlocks || []).reduce(
        (acc, b) => acc + (b.entryTerms?.length || 0),
        0
      );
      const coreCount = (effectiveBlocks || []).filter((b) => b.picoType !== 'NOT').length;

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

      const deterministicPressAlerts: string[] = (pressReport.pressBreakdown || [])
        .filter((item) => item.status === 'warning' || item.status === 'penalty')
        .map((item) => `${item.label} : ${item.detail}`);

      let updatedCritique: CritiqueReport = pressReport;
      const aiConfig = getAiConfig();
      try {
        const sampleTitles = (live.articles || []).map(a => a.title).filter(Boolean);
        const descriptorsList = (effectiveBlocks || [])
          .map((b: MappedBlock) => b.descriptor)
          .filter(Boolean);
        const effectiveAuditPico: PicoInputs = {
          p: activeBlocks.p ? picoInputs.p : '',
          i: activeBlocks.i ? picoInputs.i : '',
          c: activeBlocks.c ? picoInputs.c : '',
          o: activeBlocks.o ? picoInputs.o : '',
          not: activeBlocks.not ? (picoInputs.not || '') : ''
        };
        const meshResolutionByAxis: AxisMeshResolutionSummary[] = (effectiveBlocks || []).map((b) => ({
          axis: b.picoType,
          validatedDescriptors: b.descriptors
            .filter((d) => Boolean(d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom'))
            .map((d) => d.descriptor),
          unresolvedTerms: b.unresolvedMeshTerms ?? []
        }));
        const critique = await aiAuditAndCritiqueQuery(
          effectiveAuditPico,
          newQuery,
          descriptorsList,
          live.count,
          sampleTitles,
          undefined,
          live.stratifiedSample,
          meshResolutionByAxis,
          effectiveCompiledInventory,
          deterministicPressAlerts
        );
        if (critique) {
          const finalized = finalizePressStatus(
            pressReport,
            critique.observations,
            live.count,
            false
          );
          updatedCritique = {
            score: pressReport.score,
            pressBreakdown: pressReport.pressBreakdown,
            pressStatus: finalized.pressStatus,
            pressAlertCount: finalized.pressAlertCount,
            observations: critique.observations,
            recommendations: critique.recommendations,
            source: aiConfig.provider,
            evaluatorModel: resolveActiveModelForTask(aiConfig, 'reasoning')
          };
        }
      } catch (auditErrRaw: unknown) {
        const auditErr = mapErrorToUserMessage(auditErrRaw);
        const degradedObservations = [
          ...pressReport.observations,
          { severity: 'warning' as const, text: `Audit qualitatif IA indisponible : ${auditErr}` }
        ];
        const finalized = finalizePressStatus(
          pressReport,
          degradedObservations,
          live.count,
          false
        );
        updatedCritique = {
          ...pressReport,
          observations: degradedObservations,
          recommendations: [
            ...pressReport.recommendations,
            `Vérifiez votre configuration IA dans les Paramètres : ${auditErr}`
          ],
          pressStatus: finalized.pressStatus,
          pressAlertCount: finalized.pressAlertCount,
          evaluatorModel: 'Contrôles PRESS (Audit IA indisponible)',
          auditError: auditErr
        };
        setErrorBanner(auditErr);
      }

      const queryChanged = (resultData.pubmedQuery || '').trim() !== newQuery.trim();
      setResultData({
        ...resultData,
        mappedBlocks: effectiveBlocks,
        structuredAxes: nextStructuredAxes,
        compiledInventory: effectiveCompiledInventory,
        pubmedQuery: newQuery,
        embaseQuery: effectiveEmbase,
        cochraneQuery: effectiveCochrane,
        liveResult: live,
        critiqueReport: updatedCritique
      });
      if (queryChanged) {
        setScreenedArticles([]);
        setRobEvaluations({});
        setImportBatches([]);
        setDeduplicationStats(undefined);
        setHydratedQuery('');
      }
    } catch (err: unknown) {
      setErrorBanner(mapErrorToUserMessage(err));
    } finally {
      setIsUpdatingQuery(false);
    }
  };

  useEffect(() => {
    checkLocalAiStatus().then(st => {
      setAiStatus(st);
      if (!st?.online) {
        setIsPrerequisitesOpen(true);
      }
    }).catch(() => {
      setIsPrerequisitesOpen(true);
    });
  }, []);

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
        ...(prosperoDraft ? { prosperoDraft } : {})
      };
    },
    [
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

  const applyRestoredSnapshot = useCallback((snapshot: SavedReviewSnapshot, isNamedReview: boolean) => {
    setPicoInputs({ ...snapshot.picoInputs });
    setRawClinicalQuestion(snapshot.rawClinicalQuestion || '');
    setSettings(sanitizeSearchSettings(snapshot.searchSettings));
    setResultData(
      snapshot.resultData
        ? {
            ...snapshot.resultData,
            structuredAxes:
              snapshot.resultData.structuredAxes ??
              snapshot.resultData.mappedBlocks
                .map((b) => b.structuredAxis)
                .filter((a): a is StructuredAxis => Boolean(a)),
            compiledInventory: snapshot.resultData.compiledInventory ?? [],
            usedFallback: snapshot.resultData.usedFallback ?? false
          }
        : null
    );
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
      setActiveReviewId(null);
      setActiveReviewTitle(snapshot.title || '');
    }
  }, []);

  // Chargement initial : revues sauvegardées + restauration automatique du brouillon anti-F5
  useEffect(() => {
    let active = true;
    const hydrateStorage = async () => {
      try {
        const [reviews, draft] = await Promise.all([listReviews(), loadActiveDraft()]);
        if (!active) return;
        setSavedReviews(reviews);
        if (draft) {
          applyRestoredSnapshot(draft, false);
        }
      } finally {
        if (active) {
          isDraftHydratedRef.current = true;
        }
      }
    };
    void hydrateStorage();
    return () => {
      active = false;
    };
  }, [applyRestoredSnapshot]);

  // Auto-sauvegarde anti-F5 (debounce 1 000 ms) dès qu'un PICO ou un résultat existe
  useEffect(() => {
    if (!isDraftHydratedRef.current) return;
    if (!hasMeaningfulDraftContent(picoInputs, resultData)) return;

    const timer = setTimeout(() => {
      const payload = buildSnapshotPayload('__draft_tmp__');
      const { id: _unused, ...draftWithoutId } = payload;
      void _unused;
      void saveActiveDraft(draftWithoutId);
    }, 1000);

    return () => clearTimeout(timer);
  }, [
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
    buildSnapshotPayload
  ]);

  const handleSaveCurrentReview = async (customTitle?: string): Promise<void> => {
    const existing = activeReviewId ? savedReviews.find(r => r.id === activeReviewId) : undefined;
    const reviewId = existing?.id || `rev-${Date.now()}`;
    const snapshot = buildSnapshotPayload(reviewId, customTitle, existing?.createdAt);
    const saved = await saveReview(snapshot);
    setActiveReviewId(saved.id);
    setActiveReviewTitle(saved.title);
    const updatedList = await listReviews();
    setSavedReviews(updatedList);
    setJustSavedStep2(true);
    setTimeout(() => setJustSavedStep2(false), 2500);
  };

  const handleDeleteReview = async (id: string): Promise<void> => {
    await deleteReview(id);
    if (activeReviewId === id) {
      setActiveReviewId(null);
      setActiveReviewTitle('');
    }
    const updatedList = await listReviews();
    setSavedReviews(updatedList);
  };

  const handleImportReviewJson = async (rawJson: string): Promise<{ ok: boolean; error?: string }> => {
    const parsed = parseAndValidateReviewJson(rawJson);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    const saved = await saveReview(parsed.snapshot);
    const updatedList = await listReviews();
    setSavedReviews(updatedList);
    applyRestoredSnapshot(saved, true);
    return { ok: true };
  };

  const handleStartNewReview = async (): Promise<void> => {
    await clearActiveDraft();
    setPicoInputs(EMPTY_PICO_INPUTS);
    setRawClinicalQuestion('');
    setSettings(DEFAULT_SETTINGS);
    setReviewResetKey(prev => prev + 1);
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

  const canSaveCurrent = hasMeaningfulDraftContent(picoInputs, resultData);
  const isCurrentSaved = Boolean(justSavedStep2 || (activeReviewId && savedReviews.some(r => r.id === activeReviewId)));
  const prismaData = resultData
    ? generatePrismaSummaryData(
        resultData.liveResult,
        resultData.mappedBlocks,
        picoInputs,
        screenedArticles,
        deduplicationStats
      )
    : null;

  const reviewProgress: ProsperoReviewProgress = useMemo(() => {
    let totalScreened = 0;
    for (const art of screenedArticles) {
      if (art.status === 'included' || art.status === 'maybe' || art.status === 'excluded') {
        totalScreened += 1;
      }
    }
    return {
      corpusLoadedCount: screenedArticles.length,
      totalScreened,
      robEvaluatedCount: Object.keys(robEvaluations).length
    };
  }, [screenedArticles, robEvaluations]);

  const isPatchStabilized = Boolean(
    resultData &&
      lastNoOpPatchFingerprint === computeRefinementStateFingerprint(resultData.pubmedQuery, settings)
  );

  return (
    <div className="min-h-screen flex flex-col font-sans bg-slate-50 text-slate-900">
      <Header
        onOpenHistory={() => setIsHistoryOpen(true)}
        onOpenPrerequisites={() => setIsPrerequisitesOpen(true)}
        onOpenAiSettings={() => setIsAiSettingsOpen(true)}
        isHetopConnected={isHetopConnected}
        hasNcbiKey={hasNcbiApiKey()}
        isAiOnline={aiStatus?.online ?? false}
        aiProvider={getAiConfig().provider}
        historyCount={savedReviews.length}
        isGenerating={isGenerating}
        wizardStep={wizardStep}
        onSelectWizardStep={setWizardStep}
        hasResults={Boolean(resultData)}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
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
              setPicoInputs={setPicoInputs}
              rawClinicalQuestion={rawClinicalQuestion}
              onRawClinicalQuestionChange={setRawClinicalQuestion}
              settings={settings}
              setSettings={setSettings}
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
              onUpdatePubMedQuery={(q, syncPayload) => handleUpdatePubMedQuery(q, syncPayload)}
              isUpdatingQuery={isUpdatingQuery}
              onBackToStep1={() => setWizardStep(1)}
              onGoToStep3={() => setWizardStep(3)}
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
              wizardMode={wizardStep === 3 ? 'step3' : 'step4'}
              onBackToStep2={() => setWizardStep(2)}
              onGoToStep4={() => setWizardStep(4)}
              onBackToStep3={() => setWizardStep(3)}
              prosperoId={prosperoId}
              onProsperoIdChange={setProsperoId}
              settings={settings}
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
        defaultTitle={activeReviewTitle || buildDefaultReviewTitle(picoInputs)}
        canSaveCurrent={canSaveCurrent}
        hasActiveSession={Boolean(resultData || screenedArticles.length > 0)}
        onSaveCurrent={handleSaveCurrentReview}
        onResumeReview={(snapshot) => applyRestoredSnapshot(snapshot, true)}
        onDeleteReview={handleDeleteReview}
        onImportReviewJson={handleImportReviewJson}
        onNewReview={handleStartNewReview}
      />

      {isPrerequisitesOpen && (
        <PrerequisitesModal
          isOpen={isPrerequisitesOpen}
          onSuccess={() => {
            setIsPrerequisitesOpen(false);
            setIsHetopConnected(isHetopConfigured());
            checkLocalAiStatus().then(st => setAiStatus(st)).catch(() => { });
          }}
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
    </div>
  );
}

export default function App() {
  return (
    <LanguageProvider>
      <MeSHcraftStudioShell />
    </LanguageProvider>
  );
}
