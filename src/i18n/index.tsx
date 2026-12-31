import React, { createContext, useContext, useState } from 'react';
import type { MultiBaseCheckCode } from '../services/rustEngineService';

export type LocaleCode = 'fr' | 'en';

export interface TranslationDictionary {
  readonly appTitle: string;
  readonly appSubtitle: string;
  readonly header: {
    readonly historyBtn: string;
    readonly unsavedNamedReviewTitle: string;
    readonly settingsBtn: string;
    readonly languageMenuItem: string;
    readonly videoTutorialMenuItem: string;
    readonly videoTutorialDurationShort: string;
    readonly step1Short: string;
    readonly step2Short: string;
    readonly step3Short: string;
    readonly step4Short: string;
    readonly picoStaleBannerTitle: string;
    readonly picoStaleBannerDesc: string;
    readonly picoStaleRegenerateBtn: string;
    readonly picoStaleStepBlockedTitle: string;
  };
  readonly step1: {
    readonly badge: string;
    readonly title: string;
    readonly subtitle: string;
    readonly modeStructured: string;
    readonly modeFreeText: string;
    readonly frameworkApproachLabel: string;
    readonly frameworkPico: string;
    readonly frameworkPeco: string;
    readonly pLabel: string;
    readonly pPlaceholder: string;
    readonly iLabelPico: string;
    readonly iLabelPeco: string;
    readonly iPlaceholderPico: string;
    readonly iPlaceholderPeco: string;
    readonly cLabel: string;
    readonly cTooltip: string;
    readonly cPlaceholder: string;
    readonly oLabel: string;
    readonly oPlaceholder: string;
    readonly notLabel: string;
    readonly notTooltip: string;
    readonly notPlaceholder: string;
    readonly freeTextLabel: string;
    readonly freeTextPlaceholder: string;
    readonly extractBtn: string;
    readonly extractingBtn: string;
    readonly applyExtractionBtn: string;
    readonly openAiSettingsBtn: string;
    readonly aiExtractedWith: string;
    readonly sampleFasting: string;
    readonly sampleSglt2: string;
    readonly sampleParkinson: string;
    readonly sampleFastingText: string;
    readonly sampleSglt2Text: string;
    readonly sampleParkinsonText: string;
    readonly expertRefinementTitle: string;
    readonly expertActiveSingle: string;
    readonly expertActivePlural: string;
    readonly sensitivityLabel: string;
    readonly sensBalanced: string;
    readonly sensSpecific: string;
    readonly dateRangeLabel: string;
    readonly dateFrom: string;
    readonly dateTo: string;
    readonly dateFromPlaceholder: string;
    readonly dateToPlaceholder: string;
    readonly dateEnable: string;
    readonly dateEnabled: string;
    readonly filtersLabel: string;
    readonly filterHumansCochrane: string;
    readonly filterRct: string;
    readonly filterSystematic: string;
    readonly qualifiersLabel: string;
    readonly generateCta: string;
    readonly generatingCta: string;
  };
  readonly step2: {
    readonly badge: string;
    readonly title: string;
    readonly subtitle: string;
    readonly meshColumnTitle: string;
    readonly addConceptPlaceholder: string;
    readonly addBtn: string;
    readonly noExplodeLabel: string;
    readonly majorTopicLabel: string;
    readonly equationColumnTitle: string;
    readonly pubmedHitsLabel: string;
    readonly auditScoreLabel: string;
    readonly pressStatusCompliant: string;
    readonly pressStatusNeedsRefinement: string;
    readonly pressStatusRevisionRequired: string;
    readonly pressAlertSingle: string;
    readonly pressAlertPlural: string;
    readonly strategyConvergedBadge: string;
    readonly pubmedErrorBannerPrefix: string;
    readonly pubmedUnavailableValue: string;
    readonly auditObservationsTitle: string;
    readonly pressBreakdownTitle: string;
    readonly auditMotherStrategyScopeHint: string;
    readonly multiBaseCheckBadgeOffline: string;
    readonly embaseCheckTitle: string;
    readonly cochraneCheckTitle: string;
    readonly embaseExcludeConfAbstractsLabel: string;
    readonly embaseExcludeConfAbstractsHint: string;
    readonly embaseExcludeConfAbstractsDisabledHint: string;
    readonly embaseResetManualEditBtn: string;
    readonly multiBaseChecks: Readonly<Record<MultiBaseCheckCode, string>>;
    readonly showMoreSynonymsWord: string;
    readonly collapseSynonymsBtn: string;
    readonly freeTextConceptBadge: string;
    readonly droppedComparatorNotice: string;
    readonly unresolvedComparatorNotice: string;
    readonly demographicDeferredNotice: string;
    readonly demographicActiveNotice: string;
    readonly demographicIncludeAndBtn: string;
    readonly demographicDeferCochraneBtn: string;
    readonly optimizePicoBtn: string;
    readonly refiningPicoBtn: string;
    readonly refinePreviewTitle: string;
    readonly refineApplyBtn: string;
    readonly refineCancelBtn: string;
    readonly refineCloseBtn: string;
    readonly refineBeforeLabel: string;
    readonly refineAfterLabel: string;
    readonly refineActivatedBadge: string;
    readonly refineDeactivatedBadge: string;
    readonly refineNoChangesNotice: string;
    readonly refinedSuccessBanner: string;
    readonly patchOpsTitle: string;
    readonly patchAppliedCountLabel: string;
    readonly patchRejectedCountLabel: string;
    readonly patchPendingNlmBadge: string;
    readonly patchSubsumedByAxisNote: string;
    readonly patchOpAddGroup: string;
    readonly patchOpAddSynonyms: string;
    readonly patchOpRemoveSynonyms: string;
    readonly patchOpUpdateBroaderRoot: string;
    readonly patchOpSetOperator: string;
    readonly patchOpRemoveGroup: string;
    readonly patchOpDeactivateAxis: string;
    readonly patchGuardrailTitle: string;
    readonly patchMalformedOpsTitle: string;
    readonly patchIncrementalAppliedNotice: string;
    readonly patchNoAppliedOpsNotice: string;
    readonly patchNoChangesCompliantNotice: string;
    readonly patchStabilizedBadge: string;
    readonly editorialDecisionBadge: string;
    readonly editorialDecisionPanelTitle: string;
    readonly editorialDecisionPanelHint: string;
    readonly editorialDecisionReadyHint: string;
    readonly ownerTagScreening: string;
    readonly axisActiveLabel: string;
    readonly axisDisabledLabel: string;
    readonly axisExcludedFromQueryBadge: string;
    readonly axisCannotDisableLastTooltip: string;
    readonly editorialShortcutDisableOutcomeBtn: string;
    readonly editorialShortcutDisableComparatorBtn: string;
    readonly editorialShortcutEditPicoBtn: string;
    readonly editorialShortcutAddPharmaClassBtn: string;
    readonly removeDescriptorTooltip: string;
    readonly cannotRemoveLastDescriptorTooltip: string;
    readonly addQualifierBtn: string;
    readonly qualifiersPickerTitle: string;
    readonly addPharmaClassBtn: string;
    readonly pharmaClassSearchPlaceholder: string;
    readonly pharmaClassReplaceGenericLabel: string;
    readonly pharmaClassNoResults: string;
    readonly pharmaClassMoleculesCount: string;
    readonly refreshPubMedAndAuditBtn: string;
    readonly refreshingPubMedAndAuditBtn: string;
    readonly testVolumeOnlyBtn: string;
    readonly resetFromBlocksLink: string;
    readonly staleAuditPreservedBanner: string;
    readonly compliantChecksSummarySingle: string;
    readonly compliantChecksSummaryPlural: string;
    readonly editorialDetailsToggleLabel: string;
    readonly editorialShortcutRemoveDescriptorBtn: string;
    readonly editorialSuggestedPharmaChip: string;
    readonly attentionAutoPatchSectionLabel: string;
    readonly attentionScreeningSectionLabel: string;
    readonly attentionInformativeSectionLabel: string;
    readonly copyQueryBtn: string;
    readonly copiedLabel: string;
    readonly openOnPubMedBtn: string;
    readonly pubmedUrlTooLongWarning: string;
    readonly saveBtn: string;
    readonly savedBtn: string;
    readonly pharmaDrawerTitle: string;
    readonly pharmaCytokineDrawerTitle: string;
    readonly pharmaAtc4DrawerTitle: string;
    readonly pharmaFranceScopeBannerTitle: string;
    readonly pharmaFranceScopeBannerHint: string;
    readonly pharmaIntlScopeBannerTitle: string;
    readonly pharmaIncludeInternationalToggle: string;
    readonly pharmaOutsideFranceBadge: string;
    readonly pharmaExcludedSuperclassNotice: string;
    readonly pharmaExcludedCuratedSuperclassNotice: string;
    readonly pharmaSelectedSummary: string;
    readonly pharmaSelectAllBtn: string;
    readonly pharmaClearAllBtn: string;
    readonly pharmaCombinationOnlyBadge: string;
    readonly pharmaAlreadyInAxisBadge: string;
    readonly pharmaCustomBadge: string;
    readonly pharmaCustomInputPlaceholder: string;
    readonly pharmaCustomAddBtn: string;
    readonly pharmaSnapshotTraceBadge: string;
    readonly pharmaSnapshotTraceIntlBadge: string;
    readonly pharmaSnapshotStaleWarning: string;
    readonly pharmaScopeHint: string;
    readonly pubmedCountStaleBadge: string;
    readonly pubmedRecountingBeforeStep3: string;
    readonly pubmedRecountRequiredForStep3: string;
    readonly pubmedRecountRequiredForAudit: string;
    readonly confirmRecalculateResetScreening: string;
    readonly step3BlockedRecountHint: string;
    readonly refineDefaultChangesSummary: string;
    readonly rerunAiAuditBtn: string;
    readonly rerunningAiAuditBtn: string;
    readonly aiAuditStaleHint: string;
    readonly deterministicPressOnlyModel: string;
    readonly benchmarkTitle: string;
    readonly benchmarkHelper: string;
    readonly benchmarkPlaceholder: string;
    readonly benchmarkVerifyBtn: string;
    readonly benchmarkCoverageSummary: string;
    readonly benchmarkFoundLabel: string;
    readonly benchmarkMissingLabel: string;
    readonly backToStep1: string;
    readonly goToStep3: string;
  };
  readonly step3: {
    readonly badge: string;
    readonly title: string;
    readonly subtitle: string;
    readonly filterAll: string;
    readonly filterIncluded: string;
    readonly filterMaybe: string;
    readonly filterExcluded: string;
    readonly filterPending: string;
    readonly searchPlaceholder: string;
    readonly runAiScreeningBtn: string;
    readonly runAiNext50Btn: string;
    readonly runAiAllPendingBtn: string;
    readonly confirmAllTitle: string;
    readonly confirmAllApplyBtn: string;
    readonly confirmAllCancelBtn: string;
    readonly stopScreeningBtn: string;
    readonly screenedProgressUnit: string;
    readonly allScreenedBadge: string;
    readonly importedFilesSingular: string;
    readonly importedFilesPlural: string;
    readonly rayyanGroupTitle: string;
    readonly exportRayyanRisBtn: string;
    readonly exportRayyanCsvBtn: string;
    readonly partialSuffix: string;
    readonly importRayyanBtn: string;
    readonly includeAiNotesLabel: string;
    readonly partialPreviewBanner: string;
    readonly openOnPubMedBtn: string;
    readonly copyQueryBtn: string;
    readonly copiedLabel: string;
    readonly loadingCorpusLabel: string;
    readonly retryLoadBtn: string;
    readonly expandPageAbstractsBtn: string;
    readonly collapsePageAbstractsBtn: string;
    readonly paginationPrev: string;
    readonly paginationNext: string;
    readonly paginationPageLabel: string;
    readonly paginationOfLabel: string;
    readonly statusIncludedBadge: string;
    readonly statusMaybeBadge: string;
    readonly statusExcludedBadge: string;
    readonly evaluatorRayyan: string;
    readonly evaluatorManual: string;
    readonly evaluatorLocalGuardrail: string;
    readonly exclusionReasonPrefix: string;
    readonly clinicalNotePrefix: string;
    readonly exclusionReasons: readonly string[];
    readonly noAbstractFallback: string;
    readonly manualNoteIncluded: string;
    readonly manualNoteMaybe: string;
    readonly manualNoteExcluded: string;
    readonly manualNoteExcludedPrefix: string;
    readonly rayyanImportEmpty: string;
    readonly rayyanImportSuccess: string;
    readonly btnInclude: string;
    readonly btnMaybe: string;
    readonly btnExclude: string;
    readonly showAbstract: string;
    readonly hideAbstract: string;
    readonly cochranePrecautionNote: string;
    readonly backToStep2: string;
    readonly goToStep4: string;
    readonly multiBaseImportTitle: string;
    readonly multiBaseImportBtn: string;
    readonly multiBaseImportHint: string;
    readonly multiBaseImportEmpty: string;
    readonly multiBaseImportDuplicate: string;
    readonly multiBaseImportSuccess: string;
    readonly importFileTooLargeError: string;
    readonly screeningBatchErrorFallback: string;
    readonly screeningBatchPartialPending: string;
    readonly sourceAllLabel: string;
    readonly sourcePubmedLabel: string;
    readonly sourceEmbaseLabel: string;
    readonly sourceCochraneReviewsLabel: string;
    readonly sourceCochraneCentralLabel: string;
    readonly sourceOtherRisLabel: string;
    readonly trialRegistryFilterLabel: string;
    readonly trialRegistryBadge: string;
    readonly trialRegistryAuthorsFallback: string;
    readonly dedupDuplicateSingular: string;
    readonly dedupDuplicatePlural: string;
    readonly dedupSummaryBanner: string;
    readonly dedupSummaryPartialBanner: string;
    readonly retryFailedScreeningBtn: string;
    readonly abstractMissingBadge: string;
    readonly abstractShortBadge: string;
    readonly abstractTruncatedBadge: string;
    readonly maybeSubAll: string;
    readonly maybeSubAiUncertainty: string;
    readonly maybeSubProtocolsRegistries: string;
    readonly maybeSubConference: string;
    readonly maybeSubNoAbstract: string;
  };
  readonly step4: {
    readonly badge: string;
    readonly title: string;
    readonly subtitle: string;
    readonly tabFlowchart: string;
    readonly tabRob2: string;
    readonly tabMatrix: string;
    readonly tabReport: string;
    readonly scopeLabel: string;
    readonly scopeIncludedOnly: string;
    readonly scopeIncludedAndMaybe: string;
    readonly statusIncludedShort: string;
    readonly statusMaybeShort: string;
    readonly emptyScopeTitle: string;
    readonly emptyScopeDesc: string;
    readonly emptyScopeGoStep3Btn: string;
    readonly phase1Tag: string;
    readonly phase1Title: string;
    readonly phase1PubmedLabel: string;
    readonly phase1PubmedPartialDetail: string;
    readonly phase1UnloadedNote: string;
    readonly phase1OtherLabel: string;
    readonly phase1EmbaseLabel: string;
    readonly phase1CochraneReviewsLabel: string;
    readonly phase1CochraneCentralLabel: string;
    readonly phase1RegistersLabel: string;
    readonly phase1DedupTag: string;
    readonly phase1DedupTitle: string;
    readonly phase1DedupUniqueNote: string;
    readonly phase1DedupPartialNote: string;
    readonly robRegistryNaNote: string;
    readonly designRegistryTag: string;
    readonly phase2Tag: string;
    readonly phase2Title: string;
    readonly phase2PendingNote: string;
    readonly phase2CappedNote: string;
    readonly phase2ExcludedTag: string;
    readonly phase2ExcludedTitle: string;
    readonly phase2OtherReasons: string;
    readonly phase3Tag: string;
    readonly phase3Title: string;
    readonly phase3Breakdown: string;
    readonly phase3PendingTag: string;
    readonly phase3PendingTitle: string;
    readonly phase4Tag: string;
    readonly phase4Title: string;
    readonly robTitle: string;
    readonly robSubtitle: string;
    readonly robDisclaimer: string;
    readonly robRunNext20Btn: string;
    readonly robRunAllBtn: string;
    readonly robStopBtn: string;
    readonly robConfirmAllTitle: string;
    readonly robConfirmApplyBtn: string;
    readonly robConfirmCancelBtn: string;
    readonly robProgressLabel: string;
    readonly robDoneFeedback: string;
    readonly robPartialFeedback: string;
    readonly robFailedFeedback: string;
    readonly robStoppedFeedback: string;
    readonly robAssessedProgress: string;
    readonly robAllAssessedBadge: string;
    readonly robColStudy: string;
    readonly robColD1: string;
    readonly robColD2: string;
    readonly robColD3: string;
    readonly robColD4: string;
    readonly robColD5: string;
    readonly robColOverall: string;
    readonly robLevelLow: string;
    readonly robLevelModerate: string;
    readonly robLevelHigh: string;
    readonly robLevelUnassessed: string;
    readonly robLevelNa: string;
    readonly robNaNote: string;
    readonly robReviewNaNote: string;
    readonly robManualJustification: string;
    readonly robManualEvaluator: string;
    readonly designRctTag: string;
    readonly designReviewTag: string;
    readonly designObsTag: string;
    readonly designOtherTag: string;
    readonly downloadSvgBtn: string;
    readonly downloadPngHdBtn: string;
    readonly robSourceAbstractBadge: string;
    readonly robSourceFulltextPdfBadge: string;
    readonly robSourceFulltextPmcBadge: string;
    readonly robSourceManualBadge: string;
    readonly robImageTableWarnBadge: string;
    readonly robExportSectionLabel: string;
    readonly robExportFullTextOnlyToggle: string;
    readonly robExportRobvisCsvBtn: string;
    readonly robExportTrafficLightLabel: string;
    readonly robExportSummaryLabel: string;
    readonly pdfDropzoneTitle: string;
    readonly pdfDropzonePrivacyNote: string;
    readonly pdfDropzoneBtn: string;
    readonly pdfDropzoneExtractingLabel: string;
    readonly pdfQueueMatchedLabel: string;
    readonly pdfQueueUnmatchedLabel: string;
    readonly pdfQueueRejectedLabel: string;
    readonly pdfQueueSelectStudyPlaceholder: string;
    readonly pdfQueueRemoveBtn: string;
    readonly pdfQueueClearAllBtn: string;
    readonly pdfQueueAnalyzeBtn: string;
    readonly pdfQueueForceReanalyzeLabel: string;
    readonly pdfQueueForceReanalyzeHint: string;
    readonly pdfQueueConfirmManyTitle: string;
    readonly pdfQueueConfirmManyApply: string;
    readonly pdfQueueStopBtn: string;
    readonly pdfQueueProgressLabel: string;
    readonly pdfMatchMethodDoi: string;
    readonly pdfMatchMethodPmid: string;
    readonly pdfMatchMethodTitle: string;
    readonly pdfMatchMethodManual: string;
    readonly pdfAnalysisDoneFeedback: string;
    readonly pdfAnalysisPartialFeedback: string;
    readonly pdfAnalysisStoppedFeedback: string;
    readonly pmcAnalyzeBtn: string;
    readonly pmcCheckAndAnalyzeBtn: string;
    readonly pmcResolvingIdsLabel: string;
    readonly pmcDownloadingLabel: string;
    readonly pmcAnalysisDoneFeedback: string;
    readonly pmcAnalysisWithUnavailableFeedback: string;
    readonly pmcAnalysisWithNetworkErrorsFeedback: string;
    readonly pmcUnavailableSuffix: string;
    readonly pmcAllUnavailableFeedback: string;
    readonly pmcAllNetworkErrorFeedback: string;
    readonly pmcAllAlreadyPdfFeedback: string;
    readonly pmcNoneFoundFeedback: string;
    readonly pmcDrawerBadge: string;
    readonly pmcDrawerImageTableWarn: string;
    readonly robRowImportPdfBtn: string;
    readonly robRowDetailsBtn: string;
    readonly robRowHideDetailsBtn: string;
    readonly robRowDoiLink: string;
    readonly robRowPubMedLink: string;
    readonly robSectionRctTitle: string;
    readonly robSectionObsTitle: string;
    readonly robSectionOtherTitle: string;
    readonly robinsIColD1: string;
    readonly robinsIColD2: string;
    readonly robinsIColD3: string;
    readonly robinsIColD4: string;
    readonly robinsIColD5: string;
    readonly robinsIColD6: string;
    readonly robinsIColD7: string;
    readonly robinsILevelLow: string;
    readonly robinsILevelModerate: string;
    readonly robinsILevelSerious: string;
    readonly robinsILevelCritical: string;
    readonly robinsILevelNi: string;
    readonly robDrawerToolRob2Label: string;
    readonly robDrawerToolRobinsILabel: string;
    readonly robDrawerPagesUnit: string;
    readonly robDrawerTruncatedBadge: string;
    readonly robDrawerMultiConcernsWarn: string;
    readonly robDrawerComputedLabel: string;
    readonly robDrawerOverriddenBadge: string;
    readonly robDrawerResetOverrideBtn: string;
    readonly robDrawerOverrideLabel: string;
    readonly robDrawerOverrideReasonPlaceholder: string;
    readonly robDrawerNoQuote: string;
    readonly robDrawerPageBadge: string;
    readonly robDrawerJustificationTitle: string;
    readonly robDrawerSqLegend: string;
    readonly robSqLabelY: string;
    readonly robSqLabelPY: string;
    readonly robSqLabelPN: string;
    readonly robSqLabelN: string;
    readonly robSqLabelNI: string;
    readonly robPreviewToggleShow: string;
    readonly robPreviewToggleHide: string;
    readonly matrixColExtracted: string;
    readonly matrixImportPdfHint: string;
    readonly matrixFieldSampleSize: string;
    readonly matrixFieldPopulation: string;
    readonly matrixFieldIntervention: string;
    readonly matrixFieldComparator: string;
    readonly matrixFieldFollowUp: string;
    readonly matrixFieldPrimaryOutcome: string;
    readonly matrixFieldAdverseEvents: string;
    readonly matrixFieldFunding: string;
    readonly matrixTitle: string;
    readonly matrixSubtitle: string;
    readonly matrixColStudy: string;
    readonly matrixColDesignStatus: string;
    readonly matrixColSummary: string;
    readonly matrixColRob: string;
    readonly exportXlsxBtn: string;
    readonly exportDocxBtn: string;
    readonly exportingDocxBtn: string;
    readonly runRobBatchBtn: string;
    readonly reportTitle: string;
    readonly reportMatrixSectionTitle: string;
    readonly reportMatrixExportNote: string;
    readonly reportMatrixMoreRows: string;
    readonly reportMatrixOpenTabBtn: string;
    readonly reportMatrixEmptyNote: string;
    readonly reportMatrixMarkdownHeading: string;
    readonly copyReportBtn: string;
    readonly downloadReportBtn: string;
    readonly backToStep3: string;
  };
  readonly settingsModal: {
    readonly title: string;
    readonly subtitle: string;
    readonly checkingStatus: string;
    readonly testingStatus: string;
    readonly testConnectionBtn: string;
    readonly testingConnectionBtn: string;
    readonly sectionApiAndModels: string;
    readonly apiKeyLabelOpenai: string;
    readonly apiKeyPlaceholderOpenai: string;
    readonly getApiKeyLink: string;
    readonly prepaidNote: string;
    readonly sectionMedicalBases: string;
    readonly ncbiKeyLabel: string;
    readonly ncbiKeyPlaceholder: string;
    readonly ncbiKeyHelp: string;
    readonly ncbiKeyLink: string;
    readonly ncbiTestBtn: string;
    readonly ncbiTestingBtn: string;
    readonly hetopTitle: string;
    readonly hetopLink: string;
    readonly hetopUsernameLabel: string;
    readonly hetopUsernamePlaceholder: string;
    readonly hetopPasswordLabel: string;
    readonly hetopPasswordPlaceholder: string;
    readonly hetopHelp: string;
    readonly hetopTestBtn: string;
    readonly hetopStatusConfigured: string;
    readonly hetopStatusUnconfigured: string;
    readonly vaultSecurityNote: string;
    readonly secretStatusConfigured: string;
    readonly secretStatusUnconfigured: string;
    readonly secretUpdatedAt: string;
    readonly secretSaveBtn: string;
    readonly secretSavingBtn: string;
    readonly secretDeleteBtn: string;
    readonly secretSavedSuccess: string;
    readonly secretDeletedSuccess: string;
    readonly secretReplacePlaceholderOpenai: string;
    readonly secretReplacePlaceholderNcbi: string;
    readonly footerLocalNote: string;
    readonly footerSavedFeedback: string;
    readonly footerClearedFeedback: string;
    readonly clearKeysBtn: string;
    readonly closeBtn: string;
    readonly saveBtn: string;
  };
  readonly reviewsDrawer: {
    readonly title: string;
    readonly subtitle: string;
    readonly reviewTitleLabel: string;
    readonly reviewTitlePlaceholder: string;
    readonly saveCurrentBtn: string;
    readonly updateCurrentBtn: string;
    readonly savedFeedback: string;
    readonly importJsonBtn: string;
    readonly importSuccessFeedback: string;
    readonly importRenamedFeedback: string;
    readonly importInvalidErrorFeedback: string;
    readonly importReadErrorFeedback: string;
    readonly importFileTooLargeError: string;
    readonly newReviewBtn: string;
    readonly confirmNewReviewText: string;
    readonly confirmNewReviewApply: string;
    readonly confirmNewReviewCancel: string;
    readonly savedListTitle: string;
    readonly emptyTitle: string;
    readonly emptyDesc: string;
    readonly activeBadge: string;
    readonly stepBadge: string;
    readonly statsSummary: string;
    readonly resumeBtn: string;
    readonly resumingBtn: string;
    readonly exportJsonBtn: string;
    readonly deleteBtn: string;
    readonly confirmDeleteBtn: string;
    readonly cancelDeleteBtn: string;
    readonly quotaExceededError: string;
    readonly saveErrorFeedback: string;
    readonly deleteErrorFeedback: string;
    readonly newReviewErrorFeedback: string;
    readonly loadReviewErrorFeedback: string;
    readonly exportReviewErrorFeedback: string;
    readonly exportCurrentJsonBtn: string;
    readonly unsavedDraftBannerTitle: string;
    readonly unsavedDraftBannerDesc: string;
    readonly openUpToDateBadge: string;
    readonly updateCardBtn: string;
    readonly reloadSavedBtn: string;
    readonly confirmReloadActiveText: string;
    readonly confirmSwitchReviewText: string;
    readonly confirmSaveFirstBtn: string;
    readonly confirmReloadAnywayBtn: string;
    readonly confirmOpenWithoutSavingBtn: string;
  };
  readonly prerequisitesModal: {
    readonly title: string;
    readonly subtitle: string;
    readonly guideBannerTitle: string;
    readonly guideBannerDesc: string;
    readonly guidePdfLabel: string;
    readonly guidePdfShortLabel: string;
    readonly badgeRequired: string;
    readonly badgeOptional: string;
    readonly aiBlockTitle: string;
    readonly aiKeyLabelOpenai: string;
    readonly aiKeyPlaceholderOpenai: string;
    readonly aiPortalOpenai: string;
    readonly prepaidNote: string;
    readonly testAiBtn: string;
    readonly testingAiBtn: string;
    readonly aiStatusReadyHint: string;
    readonly aiStatusMissingHint: string;
    readonly ncbiBlockTitle: string;
    readonly ncbiPlaceholder: string;
    readonly ncbiPortalLink: string;
    readonly ncbiHelp: string;
    readonly ncbiTestBtn: string;
    readonly ncbiTestingBtn: string;
    readonly ncbiStatusConfigured: string;
    readonly hetopBlockTitle: string;
    readonly hetopUsernameLabel: string;
    readonly hetopUsernamePlaceholder: string;
    readonly hetopPasswordLabel: string;
    readonly hetopPasswordPlaceholder: string;
    readonly hetopHelp: string;
    readonly hetopPortalLink: string;
    readonly hetopTestBtn: string;
    readonly hetopTestingBtn: string;
    readonly hetopStatusConfigured: string;
    readonly statusValidatedBadge: string;
    readonly statusPendingValidationBadge: string;
    readonly statusMissingBadge: string;
    readonly statusTestingBadge: string;
    readonly openaiCreditNote: string;
    readonly validateBtn: string;
    readonly validatingBtn: string;
    readonly validationFailedSummary: string;
    readonly providerLabelOpenai: string;
    readonly providerLabelNcbi: string;
    readonly providerLabelHetop: string;
    readonly footerHintReady: string;
    readonly footerHintMissingAi: string;
    readonly enterStudioBtn: string;
  };
  readonly prospero: {
    readonly accordionTitle: string;
    readonly badgeReady: string;
    readonly badgeStale: string;
    readonly badgeDeterministicOnly: string;
    readonly prospectiveWarningTitle: string;
    readonly prospectiveWarningBody: string;
    readonly openProsperoBtn: string;
    readonly copyAntecedentBtn: string;
    readonly downloadPdfBtn: string;
    readonly downloadingPdfBtn: string;
    readonly generateAiBtn: string;
    readonly regenerateAiBtn: string;
    readonly generatingAiBtn: string;
    readonly exportDocxBtn: string;
    readonly exportingDocxBtn: string;
    readonly missingApiKeyWarning: string;
    readonly staleDraftNotice: string;
    readonly copyBtn: string;
    readonly copiedBtn: string;
    readonly copyListBtn: string;
    readonly wordsUnit: string;
    readonly aiPendingPlaceholder: string;
    readonly optionalEmptyAfterAi: string;
    readonly contextAdjustmentHint: string;
    readonly teamInputLabel: string;
    readonly sec1Title: string;
    readonly sec2Title: string;
    readonly sec3Title: string;
    readonly sec3RecommendationLabel: string;
    readonly sec3NeverRefuseNote: string;
    readonly sec4Title: string;
    readonly sec4Body: string;
    readonly sec5Title: string;
    readonly sec5Body: string;
    readonly sec6Title: string;
    readonly sec7Title: string;
    readonly sec7ExtractionNote: string;
    readonly sec8Title: string;
    readonly sec9Title: string;
    readonly sec9RecommendationHint: string;
    readonly sec10Title: string;
    readonly sec11Title: string;
    readonly sec11Body: string;
    readonly sec12Title: string;
    readonly sec12CoiNote: string;
    readonly step3CrdLabel: string;
    readonly step3CrdPlaceholder: string;
    readonly step3CrdFormatHint: string;
  };
  readonly footer: {
    readonly leftText: string;
    readonly rightText: string;
  };
  readonly auth: {
    readonly checkingSession: string;
    readonly loginTitle: string;
    readonly loginSubtitle: string;
    readonly restrictedAccessNote: string;
    readonly continueWithGoogle: string;
    readonly continueWithMicrosoft: string;
    readonly continueWithOrcid: string;
    readonly noProvidersConfigured: string;
    readonly loadErrorMessage: string;
    readonly sessionExpiredBanner: string;
    readonly retryBtn: string;
    readonly errorProviderConflict: string;
    readonly errorUnverifiedEmail: string;
    readonly errorOauthDenied: string;
    readonly errorInvalidState: string;
    readonly errorGeneric: string;
    readonly pendingTitle: string;
    readonly pendingSubtitle: string;
    readonly pendingAccountLabel: string;
    readonly pendingNoteLabel: string;
    readonly pendingNotePlaceholder: string;
    readonly pendingNoteSaveBtn: string;
    readonly pendingNoteSavingBtn: string;
    readonly pendingNoteSaved: string;
    readonly pendingNoteError: string;
    readonly checkStatusBtn: string;
    readonly checkingStatusBtn: string;
    readonly rejectedTitle: string;
    readonly rejectedSubtitle: string;
    readonly revokedTitle: string;
    readonly revokedSubtitle: string;
    readonly adminNoteLabel: string;
    readonly signOutBtn: string;
    readonly roleAdminBadge: string;
    readonly adminAccessBtn: string;
    readonly accountMenuItem: string;
    readonly accountModalTitle: string;
    readonly accountCloseBtn: string;
    readonly linkedAccountsTitle: string;
    readonly linkedAccountsSubtitle: string;
    readonly linkedBadge: string;
    readonly notLinkedBadge: string;
    readonly notConfiguredBadge: string;
    readonly linkBtn: string;
    readonly unlinkBtn: string;
    readonly unlinkingBtn: string;
    readonly cannotUnlinkLastHint: string;
    readonly linkSuccessMsg: string;
    readonly linkErrorAlreadyLinked: string;
    readonly linkErrorProviderAlreadyLinked: string;
    readonly linkErrorSessionMismatch: string;
    readonly linkErrorAuthRequired: string;
    readonly linkErrorOauthDenied: string;
    readonly linkErrorGeneric: string;
    readonly unlinkSuccessMsg: string;
    readonly unlinkErrorGeneric: string;
    readonly noEmailOrcidLabel: string;
  };
  readonly sync: {
    readonly synced: string;
    readonly syncing: string;
    readonly offline: string;
    readonly error: string;
    readonly payloadTooLarge: string;
    readonly retryBtn: string;
  };
  readonly adminModal: {
    readonly title: string;
    readonly subtitle: string;
    readonly refreshBtn: string;
    readonly tabPending: string;
    readonly tabApproved: string;
    readonly tabBlocked: string;
    readonly tabAll: string;
    readonly emptyList: string;
    readonly notePlaceholder: string;
    readonly approveBtn: string;
    readonly rejectBtn: string;
    readonly revokeBtn: string;
    readonly selfProtectedHint: string;
    readonly rootAdminBadge: string;
    readonly statusPending: string;
    readonly statusApproved: string;
    readonly statusRejected: string;
    readonly statusRevoked: string;
    readonly createdAtPrefix: string;
    readonly lastLoginPrefix: string;
    readonly lastLoginNever: string;
    readonly reviewsCountSingular: string;
    readonly reviewsCountPlural: string;
    readonly requestNoteLabel: string;
    readonly noEmailLabel: string;
    readonly loadError: string;
    readonly closeBtn: string;
  };
  readonly videoTutorial: {
    readonly modalTitle: string;
    readonly modalSubtitle: string;
    readonly iframeTitle: string;
    readonly playAriaLabel: string;
    readonly facadeTitle: string;
    readonly facadeStartHint: string;
    readonly privacyFacadeNote: string;
    readonly chaptersHeading: string;
    readonly closeBtn: string;
    readonly chapters: {
      readonly presentation: string;
      readonly step1: string;
      readonly step2: string;
      readonly step3: string;
      readonly step4: string;
      readonly reviews: string;
      readonly account: string;
    };
  };
  readonly onboarding: {
    readonly stepperAriaLabel: string;
    readonly stepCounterPrefix: string;
    readonly step1Short: string;
    readonly step2Short: string;
    readonly step3Short: string;
    readonly step1Title: string;
    readonly step1Subtitle: string;
    readonly step1ReturnHint: string;
    readonly step1FooterHint: string;
    readonly step2Title: string;
    readonly step2Subtitle: string;
    readonly step2ValidateBtn: string;
    readonly step2AllValidatedHint: string;
    readonly step3Title: string;
    readonly step3Subtitle: string;
    readonly step3InfoBanner: string;
    readonly step3LinkedSubtitle: string;
    readonly backBtn: string;
    readonly nextBtn: string;
    readonly finishBtn: string;
  };
}

export const frDictionary: TranslationDictionary = {
  appTitle: 'MeSHcraft Studio',
  appSubtitle: 'Assistant de revue systématique',
  header: {
    historyBtn: 'Mes revues',
    unsavedNamedReviewTitle: 'Modifications non enregistrées dans la revue en cours',
    settingsBtn: 'Paramètres & API',
    languageMenuItem: 'Langue',
    videoTutorialMenuItem: 'Tutoriel vidéo',
    videoTutorialDurationShort: '8 min',
    step1Short: 'Question & PICO',
    step2Short: 'MeSH & Équations',
    step3Short: 'Sélection & Rayyan',
    step4Short: 'Synthèse & Thèse',
    picoStaleBannerTitle: 'Cadrage PICO modifié',
    picoStaleBannerDesc: 'Cadrage PICO modifié — régénérez l\'équation pour mettre à jour les résultats et accéder aux Étapes 2 à 4.',
    picoStaleRegenerateBtn: 'Régénérer l\'équation',
    picoStaleStepBlockedTitle: 'Cadrage PICO modifié : régénérez l\'équation à l\'Étape 1 pour continuer'
  },
  step1: {
    badge: 'Étape 1 sur 4 · Cadrage Clinique',
    title: 'Formulation de la question de recherche',
    subtitle: 'Structurez votre question clinique en français (sans balises techniques). Le résolveur interrogera officiellement HeTOP et la NLM à l\'étape suivante.',
    modeStructured: 'Saisie guidée par axe',
    modeFreeText: 'Assistant de structuration IA',
    frameworkApproachLabel: 'Approche :',
    frameworkPico: 'Interventionnelle (PICO)',
    frameworkPeco: 'Observationnelle / Étiologique (PECO)',
    pLabel: 'P · Population / Pathologie cible',
    pPlaceholder: 'Ex. : Adultes en excès pondéral ou obésité, Infarctus du myocarde…',
    iLabelPico: 'I · Intervention',
    iLabelPeco: 'E · Exposition',
    iPlaceholderPico: 'Ex. : Jeûne intermittent, Colchicine, Empagliflozine…',
    iPlaceholderPeco: 'Ex. : Antipsychotiques, Halopéridol, Rispéridone…',
    cLabel: 'C · Comparateur',
    cTooltip: 'Recommandation Cochrane & PRESS : laissé inactif par défaut pour ne pas restreindre le rappel. À activer uniquement en cas de comparaison directe active.',
    cPlaceholder: 'Ex. : Alimentation habituelle, Placebo, Absence d\'exposition…',
    oLabel: 'O · Critère de jugement principal (Outcome)',
    oPlaceholder: 'Ex. : Variation du poids corporel et IMC, Mortalité…',
    notLabel: 'NOT · Critères d\'exclusion',
    notTooltip: 'Recommandation Cochrane & PRESS : laissé inactif par défaut. À activer uniquement en cas de bruit avéré, pour ne pas exclure d\'études comparatives mixtes.',
    notPlaceholder: 'Ex. : Diabète de type 2, Patients pédiatriques…',
    freeTextLabel: 'Décrivez votre sujet de recherche ou collez votre protocole / abstract :',
    freeTextPlaceholder: 'Décrivez votre sujet de thèse, votre question clinique ou collez l\'abstract de votre protocole pour pré-remplir automatiquement les axes...',
    extractBtn: 'Structurer les axes avec l\'IA',
    extractingBtn: 'Structuration sémantique en cours...',
    applyExtractionBtn: 'Pré-remplir le formulaire',
    openAiSettingsBtn: 'Paramètres & API',
    aiExtractedWith: 'Structuré par',
    sampleFasting: 'Exemple : Jeûne intermittent',
    sampleSglt2: 'Exemple : Inhibiteurs SGLT2',
    sampleParkinson: 'Exemple : Parkinsonisme médicamenteux (PECO)',
    sampleFastingText: "Évaluation de l'effet du jeûne intermittent sans restriction calorique prescrite sur la perte de poids et l'IMC chez les adultes en surpoids ou obésité, comparé à une alimentation habituelle. Exclusion du diabète de type 1.",
    sampleSglt2Text: "Chez les adultes atteints de diabète de type 2 et d'insuffisance rénale chronique, évaluation des inhibiteurs du SGLT2 (empagliflozine, dapagliflozine) comparés au placebo sur la mortalité cardiovasculaire et l'hospitalisation pour insuffisance cardiaque.",
    sampleParkinsonText: "Le syndrome parkinsonien médicamenteux peut conduire à une erreur diagnostique, à une cascade de prescriptions et à une perte fonctionnelle. La revue vise à produire une synthèse utile au médecin généraliste, centrée sur les médicaments encore commercialisés en France, en distinguant estimation du risque, signal de pharmacovigilance et observation clinique. Chez l'adulte, quels médicaments actuellement commercialisés en France et utilisés en soins primaires sont associés à la survenue d'un syndrome parkinsonien, avec quelle ampleur du risque et quel niveau de certitude des preuves publiées entre le 29 octobre 2006 et le 28 octobre 2026 ?",
    expertRefinementTitle: 'Affinage expert (optionnel)',
    expertActiveSingle: 'filtre actif',
    expertActivePlural: 'filtres actifs',
    sensitivityLabel: 'Profil de sensibilité',
    sensBalanced: 'Standard · Haute sensibilité (Cochrane)',
    sensSpecific: 'Ciblé · Haute spécificité',
    dateRangeLabel: 'Bornes de dates',
    dateFrom: 'Année début',
    dateTo: 'Année fin',
    dateFromPlaceholder: 'Ex. : 2016',
    dateToPlaceholder: 'Ex. : 2026',
    dateEnable: 'Activer',
    dateEnabled: 'Activé ✓',
    filtersLabel: 'Filtres méthodologiques',
    filterHumansCochrane: 'Exclusion animale non destructive Cochrane (Préserve les articles récents)',
    filterRct: 'Essais contrôlés randomisés (ECR)',
    filterSystematic: 'Revues systématiques & Méta-analyses',
    qualifiersLabel: 'Qualificatifs MeSH (Subheadings)',
    generateCta: 'Valider les descripteurs MeSH & Générer les équations',
    generatingCta: 'Résolution terminologique HeTOP / NLM en cours...'
  },
  step2: {
    badge: 'Étape 2 sur 4 · Validation des termes et des équations',
    title: 'Validation de la stratégie de recherche',
    subtitle: 'Contrôlez les termes médicaux retenus par axe, appliquez les ajustements suggérés et copiez vos équations pour PubMed, Embase et CENTRAL.',
    meshColumnTitle: 'Descripteurs officiels NLM / HeTOP par axe',
    addConceptPlaceholder: 'Ajouter un synonyme ou une molécule...',
    addBtn: 'Ajouter',
    noExplodeLabel: 'Sans explosion (:NoExp)',
    majorTopicLabel: 'Sujet majeur ([Majr])',
    equationColumnTitle: 'Équations booléennes & Audit méthodologique',
    pubmedHitsLabel: 'Notices PubMed identifiées',
    auditScoreLabel: 'Statut PRESS',
    pressStatusCompliant: 'Stratégie conforme',
    pressStatusNeedsRefinement: 'À affiner',
    pressStatusRevisionRequired: 'Révision requise',
    pressAlertSingle: 'alerte',
    pressAlertPlural: 'alertes',
    strategyConvergedBadge: 'Stratégie convergée',
    pubmedErrorBannerPrefix: 'Interrogation PubMed interrompue :',
    pubmedUnavailableValue: 'Erreur',
    auditObservationsTitle: 'Revue qualitative PRISMA-S / PRESS (Stratégie mère PubMed / MEDLINE)',
    pressBreakdownTitle: 'Contrôles techniques PRESS (Stratégie mère PubMed)',
    auditMotherStrategyScopeHint: 'L\'indice et l\'audit PRESS portent sur la stratégie mère PubMed / MEDLINE ; sélectionnez les onglets Embase.com ou Cochrane CENTRAL pour leur contrôle syntaxique déterministe.',
    multiBaseCheckBadgeOffline: 'Contrôle déterministe hors-ligne',
    embaseCheckTitle: 'Contrôle de traduction Embase.com (Emtree / syntaxe)',
    cochraneCheckTitle: 'Contrôle de traduction Cochrane CENTRAL',
    embaseExcludeConfAbstractsLabel: 'Exclure les résumés de congrès (NOT \'conference abstract\'/it)',
    embaseExcludeConfAbstractsHint: 'Réduit le bruit au dépouillement mais peut accroître le risque de biais de publication (littérature grise).',
    embaseExcludeConfAbstractsDisabledHint: 'Équation Embase modifiée manuellement : réinitialisez depuis les blocs pour activer/désactiver ce filtre sans écraser votre saisie.',
    embaseResetManualEditBtn: 'Réinitialiser Embase depuis les blocs',
    multiBaseChecks: {
      embase_syntax_ok: 'Syntaxe Embase équilibrée (parenthèses, crochets et apostrophes valides).',
      embase_syntax_unbalanced: 'Déséquilibre de parenthèses, crochets ou apostrophes détecté dans l\'équation Embase.',
      embase_pubmed_tag_leak: 'Balise PubMed détectée ([Mesh], [TiAb], [tw], [pt] ou [dp]) : syntaxe incompatible avec Embase.com.',
      embase_quoted_truncation_warning: 'Troncature (*) enfermée entre apostrophes ({examples}) : sur Embase.com, retirez les apostrophes autour d\'un terme tronqué (ex. parkinsonis*:ti,ab,kw).',
      embase_internal_apostrophe_warning: 'Apostrophe interne détectée dans un littéral Embase ({examples}) : supprimez ou normalisez l\'apostrophe pour éviter de casser la délimitation.',
      embase_emtree_candidates_info: 'PRISMA-S : les descripteurs \'/exp et \'/de sont dérivés des concepts MeSH ; vérifiez leur correspondance exacte dans le thésaurus Emtree sur Embase.com.',
      embase_inverted_comma_warning: 'Descripteur(s) avec virgule inversée NLM détecté(s) ({examples}) : vérifiez la forme exacte du terme Emtree dans Embase.com.',
      embase_nonhuman_ok: 'Exclusion animale Embase conforme (\'nonhuman\'/exp présent avec \'animal\'/exp).',
      embase_nonhuman_missing_warning: 'Filtre animal Cochrane actif mais \'nonhuman\'/exp absent : utilisez NOT ((\'animal\'/exp OR \'nonhuman\'/exp) NOT \'human\'/exp).',
      cochrane_syntax_ok: 'Syntaxe Cochrane CENTRAL équilibrée ([mh "..."], :ti,ab,kw et parenthèses valides).',
      cochrane_syntax_unbalanced: 'Déséquilibre de parenthèses, crochets ou guillemets détecté dans l\'équation Cochrane CENTRAL.',
      cochrane_foreign_tag_leak: 'Balise PubMed ou Embase détectée ([Mesh], [tiab], /exp ou :ti,ab,kw,de) : syntaxe incompatible avec Cochrane CENTRAL.',
      cochrane_multiline_warning: 'Retour(s) à la ligne détecté(s) : Cochrane Search Manager exige une expression mono-ligne lorsqu\'elle contient des restrictions de champs (:ti,ab,kw).',
      cochrane_animal_filter_ok: 'Exclusion animale Cochrane conforme (NOT ([mh "Animals"] NOT [mh "Humans"])).',
      cochrane_animal_filter_missing_warning: 'Filtre animal Cochrane actif mais clause NOT ([mh "Animals"] NOT [mh "Humans"]) absente de l\'équation CENTRAL.',
      cochrane_date_range_info: 'Les bornes de dates s\'appliquent directement via le filtre « Publication Year » de l\'interface Cochrane Library.',
      cochrane_peco_observational_info: 'Mode PECO (observationnel) : Cochrane CENTRAL recense principalement des essais contrôlés (RCT/CCT) et reste facultatif pour une revue observationnelle. Les filtres de dates et de sources s\'appliquent dans la barre latérale de l\'onglet Trials sur Cochrane Library.'
    },
    showMoreSynonymsWord: 'autres synonymes',
    collapseSynonymsBtn: 'Réduire',
    freeTextConceptBadge: 'Texte libre [tiab]',
    droppedComparatorNotice: 'Comparateur passif écarté automatiquement selon les recommandations Cochrane',
    unresolvedComparatorNotice: 'Comparateur écarté automatiquement (aucun descripteur MeSH NLM associé)',
    demographicDeferredNotice: 'Critère démographique reporté au dépouillement selon les recommandations Cochrane ({labels}).',
    demographicActiveNotice: 'Critère démographique activé en filtre AND dans l\'équation ({labels}).',
    demographicIncludeAndBtn: 'Activer en AND',
    demographicDeferCochraneBtn: 'Reporter au dépouillement (Cochrane)',
    optimizePicoBtn: 'Affiner le PICO selon l\'audit',
    refiningPicoBtn: 'Préparation des suggestions d\'affinage...',
    refinePreviewTitle: 'Aperçu des ajustements proposés (Avant / Après)',
    refineApplyBtn: 'Appliquer et recalculer',
    refineCancelBtn: 'Annuler',
    refineCloseBtn: 'Fermer',
    refineBeforeLabel: 'Avant',
    refineAfterLabel: 'Après',
    refineActivatedBadge: 'Axe activé',
    refineDeactivatedBadge: 'Axe désactivé',
    refineNoChangesNotice: 'Aucun champ textuel modifié : seul le profil de sensibilité ou les axes actifs sont ajustés.',
    refinedSuccessBanner: 'Descripteurs MeSH et équations PubMed, Embase et CENTRAL recalculés selon l\'audit.',
    patchOpsTitle: 'Opérations atomiques proposées',
    patchAppliedCountLabel: 'retenue(s)',
    patchRejectedCountLabel: 'bloquée(s) par garde-fou',
    patchPendingNlmBadge: 'Vérification NLM à l’application',
    patchSubsumedByAxisNote: 'Synonymes textuels déjà couverts par la troncature existante de cet axe.',
    patchOpAddGroup: 'Ajout de concept',
    patchOpAddSynonyms: 'Ajout de synonymes',
    patchOpRemoveSynonyms: 'Retrait de synonymes',
    patchOpUpdateBroaderRoot: 'Élargissement MeSH',
    patchOpSetOperator: 'Opérateur inter-groupes',
    patchOpRemoveGroup: 'Retrait de concept',
    patchOpDeactivateAxis: 'Désactivation d\'axe',
    patchGuardrailTitle: 'Opérations bloquées par les garde-fous méthodologiques',
    patchMalformedOpsTitle: 'Opérations IA écartées (format invalide)',
    patchIncrementalAppliedNotice: 'Patch atomique appliqué : {applied} opération(s), {dirty} groupe(s) résolu(s) de manière incrémentale.',
    patchNoAppliedOpsNotice: 'Aucune opération atomique valide à appliquer après filtrage par les garde-fous.',
    patchNoChangesCompliantNotice: 'Aucun ajustement automatique supplémentaire applicable.',
    patchStabilizedBadge: 'Stratégie stabilisée — aucune nouvelle opération applicable sans modifier manuellement les axes ou filtres.',
    editorialDecisionBadge: 'Affinage auto terminé · décision méthodologique requise',
    editorialDecisionPanelTitle: 'Décision méthodologique requise (étape 2 · cadrage PICO ou périmètre)',
    editorialDecisionPanelHint: 'Ces arbitrages relèvent du périmètre scientifique du chercheur (ex. périmètre des interventions, comparateurs, classes thérapeutiques ou critères de jugement) et ne sont pas modifiés automatiquement par l’IA.',
    editorialDecisionReadyHint: 'Si le compromis actuel vous convient, votre équation est prête à être copiée ou sauvegardée.',
    ownerTagScreening: 'Dépouillement',
    axisActiveLabel: 'Actif',
    axisDisabledLabel: 'Désactivé',
    axisExcludedFromQueryBadge: 'Exclu de l’équation',
    axisCannotDisableLastTooltip: 'Impossible de désactiver le dernier axe clinique actif.',
    editorialShortcutDisableOutcomeBtn: 'Désactiver l’axe O pour tester',
    editorialShortcutDisableComparatorBtn: 'Désactiver l’axe C pour tester',
    editorialShortcutEditPicoBtn: 'Modifier le PICO (Étape 1)',
    editorialShortcutAddPharmaClassBtn: '+ Ajouter une classe thérapeutique (BDPM/ATC)',
    removeDescriptorTooltip: 'Retirer ce descripteur de l’axe',
    cannotRemoveLastDescriptorTooltip: 'Impossible de retirer le dernier terme émettable de cet axe.',
    addQualifierBtn: '+ Qualif.',
    qualifiersPickerTitle: 'Sous-descripteurs MeSH autorisés (NLM)',
    addPharmaClassBtn: '+ Ajouter une classe thérapeutique (BDPM/ATC)',
    pharmaClassSearchPlaceholder: 'Classe FR/EN, code ATC4 ou DCI (ex. antipsychotiques, N05A, haloperidol)...',
    pharmaClassReplaceGenericLabel: 'Remplacer le descripteur générique actuel ({label})',
    pharmaClassNoResults: 'Aucune classe BDPM/ATC correspondante.',
    pharmaClassMoleculesCount: '{count} DCI FR',
    refreshPubMedAndAuditBtn: 'Actualiser PubMed & Audit IA',
    refreshingPubMedAndAuditBtn: 'Actualisation PubMed & Audit IA...',
    testVolumeOnlyBtn: 'Tester le volume seul',
    resetFromBlocksLink: 'Réinitialiser depuis les blocs',
    staleAuditPreservedBanner:
      'Audit basé sur la version précédente — actualisez l’audit IA pour réévaluer',
    compliantChecksSummarySingle: '1 point conforme',
    compliantChecksSummaryPlural: '{count} points conformes',
    editorialDetailsToggleLabel: 'Voir les constats détaillés ({count})',
    editorialShortcutRemoveDescriptorBtn: 'Retirer « {label} » de l’axe {axis}',
    editorialSuggestedPharmaChip: '+ {label} ({count} DCI)',
    attentionAutoPatchSectionLabel: 'Ajustements techniques suggérés',
    attentionScreeningSectionLabel: 'Points de vigilance au dépouillement',
    attentionInformativeSectionLabel: 'Notes méthodologiques & traçabilité',
    copyQueryBtn: 'Copier l\'équation',
    copiedLabel: 'Copié !',
    openOnPubMedBtn: 'Ouvrir sur PubMed',
    pubmedUrlTooLongWarning: 'Équation trop longue pour un lien URL PubMed (> 3 800 car. encodés) : utilisez « Copier l\'équation » puis collez-la directement dans PubMed.',
    saveBtn: 'Sauvegarder',
    savedBtn: 'Sauvegardé',
    pharmaDrawerTitle: 'DCI commercialisées en France (ANSM/BDPM)',
    pharmaCytokineDrawerTitle: 'Inhibiteurs de cette cible (L04AC) commercialisés en France',
    pharmaAtc4DrawerTitle: 'DCI de la sous-classe {label} ({atc4})',
    pharmaFranceScopeBannerTitle: 'Périmètre France uniquement (ANSM / BDPM)',
    pharmaFranceScopeBannerHint: 'Pour une revue internationale, activez les DCI hors France (OMS ATC) ci-dessous ou vérifiez les molécules absentes du marché français.',
    pharmaIntlScopeBannerTitle: 'Périmètre étendu : France (ANSM/BDPM) + International (OMS ATC)',
    pharmaIncludeInternationalToggle: 'Inclure DCI hors France (OMS ATC) ({count})',
    pharmaOutsideFranceBadge: 'Hors marché FR',
    pharmaExcludedSuperclassNotice: 'Classe trop large ({label}, > 35 DCI — {count} DCI recensées) : affinez en sous-classe thérapeutique pour l\'expansion DCI.',
    pharmaExcludedCuratedSuperclassNotice: 'Classe trop large ou hétérogène ({label}) : affinez en sous-classe thérapeutique pour l\'expansion DCI.',
    pharmaSelectedSummary: '{selected} / {total} sélectionnées',
    pharmaSelectAllBtn: 'Tout sélectionner',
    pharmaClearAllBtn: 'Tout décocher',
    pharmaCombinationOnlyBadge: 'Association uniquement',
    pharmaAlreadyInAxisBadge: 'Déjà dans l\'axe',
    pharmaCustomBadge: 'Hors France',
    pharmaCustomInputPlaceholder: 'Ajouter une DCI hors France (anglais, ex. edoxaban)...',
    pharmaCustomAddBtn: '+ Ajouter',
    pharmaSnapshotTraceBadge: 'ANSM/BDPM · {month}',
    pharmaSnapshotTraceIntlBadge: 'ANSM/BDPM + OMS ATC · {month}',
    pharmaSnapshotStaleWarning: 'Instantané ANSM/BDPM de plus de 90 jours ({month}) — vérifiez les nouvelles AMM récentes.',
    pharmaScopeHint: 'Injectées en texte libre [tiab] (sans troncature *) dans le bloc OR de la classe.',
    pubmedCountStaleBadge: 'Volume à recalculer',
    pubmedRecountingBeforeStep3: 'Recalcul PubMed en cours...',
    pubmedRecountRequiredForStep3: 'Le volume PubMed n\'a pas pu être recalculé pour l\'équation modifiée. Recalculez le volume avant de passer à la sélection des études.',
    pubmedRecountRequiredForAudit: 'Le volume PubMed doit être recalculé pour l\'équation modifiée avant de relancer l\'audit IA.',
    confirmRecalculateResetScreening: 'Le recalcul de l\'équation PubMed modifiée va réinitialiser les {count} notice(s) chargées/dépouillées (Étapes 3–4) ainsi que les évaluations de biais associées. Continuer ?',
    step3BlockedRecountHint: 'Équation PubMed modifiée : recalculez le volume PubMed avant de passer à la sélection des études.',
    refineDefaultChangesSummary: 'Ajustement des paramètres/axes actifs',
    rerunAiAuditBtn: 'Relancer l\'audit IA',
    rerunningAiAuditBtn: 'Audit IA en cours...',
    aiAuditStaleHint: 'Équation modifiée depuis le dernier audit qualitatif IA.',
    deterministicPressOnlyModel: 'Contrôles PRESS déterministes (Audit IA manuel)',
    benchmarkTitle: 'Vérifier la présence d\'articles connus (PMID repères)',
    benchmarkHelper: 'Optionnel : saisissez les PMID de 2 ou 3 articles clés que vous connaissez déjà pour vérifier que votre équation les retrouve bien.',
    benchmarkPlaceholder: 'Collez vos PMID de référence séparés par des virgules ou espaces (ex: 26474316, 39359014)...',
    benchmarkVerifyBtn: 'Vérifier la couverture',
    benchmarkCoverageSummary: 'Couverture : {found} / {total} PMID repères présents dans l\'échantillon ({pct}%)',
    benchmarkFoundLabel: '✓ Retrouvés :',
    benchmarkMissingLabel: '⚠ Non présents dans l\'échantillon chargé :',
    backToStep1: 'Modifier le cadrage PICO',
    goToStep3: 'Passer à la sélection des études'
  },
  step3: {
    badge: 'Étape 3 sur 4 · Sélection des études',
    title: 'Tri sur titres et résumés',
    subtitle: 'Les notices sans résumé sont classées automatiquement en « À vérifier sur texte intégral » selon les recommandations Cochrane.',
    filterAll: 'Toutes',
    filterIncluded: 'Incluses',
    filterMaybe: 'À vérifier',
    filterExcluded: 'Exclues',
    filterPending: 'En attente',
    searchPlaceholder: 'Filtrer par titre, auteur, PMID, DOI ou ID...',
    runAiScreeningBtn: 'Pré-dépouiller par IA',
    runAiNext50Btn: 'Pré-dépouiller les {n} notices en attente suivantes',
    runAiAllPendingBtn: 'Tout pré-dépouiller ({n})',
    confirmAllTitle: 'Lancer le pré-dépouillement IA sur les {n} notices en attente ?',
    confirmAllApplyBtn: 'Confirmer le lancement',
    confirmAllCancelBtn: 'Annuler',
    stopScreeningBtn: 'Arrêter',
    screenedProgressUnit: 'triées',
    allScreenedBadge: 'Toutes les notices sont triées',
    importedFilesSingular: '{n} fichier importé',
    importedFilesPlural: '{n} fichiers importés',
    rayyanGroupTitle: 'Interopérabilité Rayyan / Zotero',
    exportRayyanRisBtn: 'Export .ris',
    exportRayyanCsvBtn: 'Export .csv',
    partialSuffix: '(partiel)',
    importRayyanBtn: 'Importer décisions',
    includeAiNotesLabel: 'Inclure les notes IA dans Rayyan',
    partialPreviewBanner: 'Import PubMed limité à {loaded} / {total} notices. Pour un export PRISMA exhaustif, affinez votre équation à l\'Étape 2 ou importez un export PubMed.gov (.nbib / .csv).',
    openOnPubMedBtn: 'Ouvrir sur PubMed.gov',
    copyQueryBtn: 'Copier l\'équation',
    copiedLabel: 'Copié !',
    loadingCorpusLabel: 'Chargement PubMed : {current} / {total} notices...',
    retryLoadBtn: 'Réessayer le chargement',
    expandPageAbstractsBtn: 'Déplier les résumés de la page',
    collapsePageAbstractsBtn: 'Replier les résumés de la page',
    paginationPrev: 'Précédent',
    paginationNext: 'Suivant',
    paginationPageLabel: 'Page',
    paginationOfLabel: 'sur',
    statusIncludedBadge: 'Inclus',
    statusMaybeBadge: 'À vérifier (Texte intégral)',
    statusExcludedBadge: 'Exclu',
    evaluatorRayyan: 'Rayyan (Double lecture)',
    evaluatorManual: 'Lecteur humain',
    evaluatorLocalGuardrail: 'Garde-fou Cochrane (local)',
    exclusionReasonPrefix: 'Motif : ',
    clinicalNotePrefix: 'Note clinique : ',
    exclusionReasons: [
      'Population hors périmètre',
      'Intervention / Exposition non conforme',
      'Comparateur non conforme',
      'Critère de jugement absent ou hors périmètre',
      'Plan d\'étude ou type de publication hors protocole',
      'Modèle préclinique (animal ou in vitro)',
      'Autre motif d\'exclusion'
    ],
    noAbstractFallback: 'Aucun résumé disponible dans cette notice.',
    manualNoteIncluded: 'Inclus manuellement par le lecteur.',
    manualNoteMaybe: 'Retenu manuellement pour vérification sur texte intégral.',
    manualNoteExcluded: 'Exclu manuellement par le lecteur.',
    manualNoteExcludedPrefix: 'Exclu manuellement : ',
    rayyanImportEmpty: 'Aucune décision RAYYAN-INCLUSION détectée dans ce fichier. Vérifiez qu\'il s\'agit bien d\'un export Rayyan (.csv ou .ris).',
    rayyanImportSuccess: '{n} décision(s) de double lecture importée(s) depuis Rayyan avec succès.',
    btnInclude: 'Inclure',
    btnMaybe: 'À vérifier',
    btnExclude: 'Exclure',
    showAbstract: 'Lire le résumé',
    hideAbstract: 'Masquer le résumé',
    cochranePrecautionNote: 'L\'IA agit comme co-lecteur préparatoire : la décision finale d\'inclusion repose sur la double lecture humaine du texte intégral.',
    backToStep2: 'Retour aux équations',
    goToStep4: 'Accéder au Bilan PRISMA, Biais & Matrice',
    multiBaseImportTitle: 'Import multi-bases (.ris Cochrane / Embase)',
    multiBaseImportBtn: 'Importer .ris',
    multiBaseImportHint: 'Cochrane Reviews, CENTRAL ou Embase (déduplication automatique par fusion)',
    multiBaseImportEmpty: 'Aucune notice RIS exploitable détectée dans {file}.',
    multiBaseImportDuplicate: 'Fichier déjà importé dans ce corpus (aucun doublon ajouté).',
    multiBaseImportSuccess: 'Dernier import ({source}) : {added} nouvelle(s) notice(s) ajoutée(s) et {merged} doublon(s) fusionné(s).',
    importFileTooLargeError: 'Le fichier « {file} » ({size} Mo) dépasse la limite maximale autorisée de {max} Mo.',
    screeningBatchErrorFallback: 'Erreur de dépouillement IA.',
    screeningBatchPartialPending: '{n} notice(s) restée(s) en attente — les autres lots ont été enregistrés.',
    sourceAllLabel: 'Toutes sources',
    sourcePubmedLabel: 'PubMed',
    sourceEmbaseLabel: 'Embase',
    sourceCochraneReviewsLabel: 'Cochrane Reviews',
    sourceCochraneCentralLabel: 'CENTRAL',
    sourceOtherRisLabel: 'RIS',
    trialRegistryFilterLabel: 'Registres d\'essais',
    trialRegistryBadge: 'Registre d\'essai',
    trialRegistryAuthorsFallback: 'Enregistrement de protocole (registre)',
    dedupDuplicateSingular: 'doublon retiré (cumulé)',
    dedupDuplicatePlural: 'doublons retirés (cumulés)',
    dedupSummaryBanner: '{total} identifiées → {dups} → {unique} uniques',
    dedupSummaryPartialBanner: '{loaded} chargées sur {total} identifiées → {dups} → {unique} uniques',
    retryFailedScreeningBtn: 'Relancer les {n} notices en échec',
    abstractMissingBadge: 'Sans résumé',
    abstractShortBadge: 'Résumé court',
    abstractTruncatedBadge: 'Tronqué (>3 000 car.)',
    maybeSubAll: 'Tous',
    maybeSubAiUncertainty: 'Incertitude IA',
    maybeSubProtocolsRegistries: 'Protocoles & registres',
    maybeSubConference: 'Congrès',
    maybeSubNoAbstract: 'Sans résumé'
  },
  step4: {
    badge: 'Étape 4 sur 4 · Synthèse, biais et export thèse',
    title: 'Synthèse et export PRISMA 2020',
    subtitle: 'Consultez le diagramme PRISMA, pré-évaluez les biais méthodologiques, consolidez la matrice de synthèse et exportez votre chapitre Méthodes.',
    tabFlowchart: '1. Diagramme PRISMA 2020',
    tabRob2: '2. Risque de biais',
    tabMatrix: '3. Matrice de synthèse',
    tabReport: '4. Chapitre Méthodes',
    scopeLabel: 'Périmètre :',
    scopeIncludedOnly: 'Études incluses uniquement',
    scopeIncludedAndMaybe: 'Incluses + À vérifier',
    statusIncludedShort: 'Incluse',
    statusMaybeShort: 'À vérifier',
    emptyScopeTitle: 'Aucune étude retenue dans ce périmètre',
    emptyScopeDesc: 'Triez d\'abord vos notices en « Inclure » ou « À vérifier » à l\'Étape 3 pour alimenter l\'évaluation des biais et la matrice de synthèse.',
    emptyScopeGoStep3Btn: 'Revenir à l\'Étape 3 (Sélection)',
    phase1Tag: '1. Identification',
    phase1Title: 'Références identifiées dans les bases de données',
    phase1PubmedLabel: 'PubMed/MEDLINE',
    phase1PubmedPartialDetail: '{loaded} chargées en aperçu',
    phase1UnloadedNote: '{unloaded} notices PubMed non chargées en aperçu',
    phase1OtherLabel: 'Autres bases',
    phase1EmbaseLabel: 'Embase',
    phase1CochraneReviewsLabel: 'Cochrane Reviews',
    phase1CochraneCentralLabel: 'Cochrane CENTRAL',
    phase1RegistersLabel: 'Dont registres d\'essais',
    phase1DedupTag: 'Dédoublonnage multi-bases',
    phase1DedupTitle: 'Doublons retirés avant dépouillement',
    phase1DedupUniqueNote: '{n} notices uniques prêtes pour le screening',
    phase1DedupPartialNote: '{loaded} chargées sur {total} identifiées → {dups} → {unique} uniques ({unloaded} notices PubMed non chargées)',
    robRegistryNaNote: 'Enregistrement de protocole de registre sans résultats publiés (hors grille RoB).',
    designRegistryTag: 'Registre / Protocole d\'essai',
    phase2Tag: '2. Sélection (screening)',
    phase2Title: 'Notices examinées sur titre et résumé',
    phase2PendingNote: '{n} en attente',
    phase2CappedNote: 'Aperçu PubMed : {loaded} / {total} notices chargées ({unloaded} non chargées)',
    phase2ExcludedTag: 'Exclusions titre/résumé',
    phase2ExcludedTitle: 'Notices exclues d\'emblée',
    phase2OtherReasons: '+ {count} autres motifs ({records} notices)',
    phase3Tag: '3. Éligibilité (texte intégral)',
    phase3Title: 'Rapports retenus pour lecture intégrale',
    phase3Breakdown: 'Incluses ({included}) + À vérifier par précaution ({maybe})',
    phase3PendingTag: 'En attente de texte intégral',
    phase3PendingTitle: 'Rapports classés « À vérifier »',
    phase4Tag: '4. Retenues après tri titre/résumé',
    phase4Title: 'Incluses après tri titre/résumé (avant validation finale sur texte intégral)',
    robTitle: 'Pré-évaluation du risque de biais',
    robSubtitle: 'D1 à D5 servent de pré-indicateurs harmonisés sur résumé avant cotation finale sur texte intégral. Cliquez sur une cellule pour ajuster manuellement.',
    robDisclaimer: 'Pré-repérage indicatif sur titre et résumé — la cotation définitive (RoB 2 / ROBINS-I / AMSTAR 2) requiert la lecture du texte intégral.',
    robRunNext20Btn: 'Pré-évaluer les {n} études suivantes',
    robRunAllBtn: 'Tout pré-évaluer ({n})',
    robStopBtn: 'Arrêter',
    robConfirmAllTitle: 'Confirmer le pré-repérage IA sur les {n} études éligibles non encore évaluées ?',
    robConfirmApplyBtn: 'Lancer ({n})',
    robConfirmCancelBtn: 'Annuler',
    robProgressLabel: 'Pré-repérage méthodologique des biais ({current} / {total})…',
    robDoneFeedback: 'Pré-repérage des biais terminé pour {n} étude(s) (évaluations existantes préservées).',
    robPartialFeedback: 'Pré-repérage des biais terminé pour {n} étude(s) ({failed} lot(s) isolé(s) non évalué(s) — relancez pour compléter).',
    robFailedFeedback: 'Impossible de pré-évaluer le risque de biais pour ce lot. Vérifiez votre connexion ou réessayez.',
    robStoppedFeedback: 'Pré-repérage des biais interrompu ({n} étude(s) enregistrée(s)).',
    robAssessedProgress: '{assessed} / {eligible} évaluées',
    robAllAssessedBadge: 'Toutes les études éligibles ont été pré-évaluées',
    robColStudy: 'Étude & grille',
    robColD1: 'D1 · Sélection / Randomisation',
    robColD2: 'D2 · Déviations / Insu',
    robColD3: 'D3 · Données manquantes',
    robColD4: 'D4 · Mesure du critère',
    robColD5: 'D5 · Résultat rapporté',
    robColOverall: 'Biais global',
    robLevelLow: 'Faible',
    robLevelModerate: 'Modéré',
    robLevelHigh: 'Élevé',
    robLevelUnassessed: 'Non évalué',
    robLevelNa: 'Hors grille (N/A)',
    robNaNote: 'Format hors grille d\'évaluation des biais (revue narrative, recommandation ou autre).',
    robReviewNaNote: 'Revue systématique / méta-analyse : hors grille RoB 2 — évaluation requise via AMSTAR 2 sur texte intégral.',
    robManualJustification: 'Évaluation ajustée manuellement par le lecteur.',
    robManualEvaluator: 'Manuel',
    designRctTag: 'ECR (RoB 2)',
    designReviewTag: 'Revue syst. (AMSTAR 2)',
    designObsTag: 'Obs. (ROBINS-I / JBI)',
    designOtherTag: 'Autre (Hors grille)',
    downloadSvgBtn: 'Télécharger SVG',
    downloadPngHdBtn: 'Télécharger PNG (HD)',
    robSourceAbstractBadge: 'Résumé seul (indicatif)',
    robSourceFulltextPdfBadge: 'PDF texte intégral',
    robSourceFulltextPmcBadge: 'PMC XML OA',
    robSourceManualBadge: 'Évaluation manuelle',
    robImageTableWarnBadge: '{n} tableau(x) image · PDF conseillé',
    robExportSectionLabel: 'Exports RoB :',
    robExportFullTextOnlyToggle: 'Plein texte uniquement',
    robExportRobvisCsvBtn: 'CSV robvis',
    robExportTrafficLightLabel: 'Traffic-light',
    robExportSummaryLabel: 'Résumé RoB',
    pdfDropzoneTitle: 'Analyser vos PDF texte intégral (RoB déterministe + Matrice chiffrée)',
    pdfDropzonePrivacyNote: 'Le fichier PDF est lu localement dans votre navigateur et n\'est jamais stocké sur nos serveurs ; le texte extrait (jusqu\'à 60 000 caractères) est transmis à l\'API OpenAI via votre clé personnelle pour l\'évaluation du risque de biais et l\'extraction de la matrice.',
    pdfDropzoneBtn: 'Déposer ou choisir des PDF',
    pdfDropzoneExtractingLabel: 'Extraction locale des PDF en cours…',
    pdfQueueMatchedLabel: 'Appariés',
    pdfQueueUnmatchedLabel: 'À associer manuellement',
    pdfQueueRejectedLabel: 'Rejetés / scannés',
    pdfQueueSelectStudyPlaceholder: 'Choisir l\'étude correspondante…',
    pdfQueueRemoveBtn: 'Retirer',
    pdfQueueClearAllBtn: 'Vider la file',
    pdfQueueAnalyzeBtn: 'Analyser les {n} PDF appariés (RoB + Matrice)',
    pdfQueueForceReanalyzeLabel: 'Forcer la ré-analyse',
    pdfQueueForceReanalyzeHint: 'Par défaut, un PDF déjà analysé (empreinte SHA-256 identique) est réutilisé sans appel IA.',
    pdfQueueConfirmManyTitle: 'Confirmer l\'analyse complète texte intégral (RoB + Matrice) pour {n} PDF ?',
    pdfQueueConfirmManyApply: 'Confirmer ({n} PDF)',
    pdfQueueStopBtn: 'Arrêter',
    pdfQueueProgressLabel: 'Analyse texte intégral ({current} / {total}) : {title}',
    pdfMatchMethodDoi: 'DOI exact',
    pdfMatchMethodPmid: 'PMID exact',
    pdfMatchMethodTitle: 'Titre + Année',
    pdfMatchMethodManual: 'Manuel',
    pdfAnalysisDoneFeedback: 'Analyse texte intégral terminée pour {n} étude(s).',
    pdfAnalysisPartialFeedback: 'Analyse texte intégral terminée pour {n} étude(s) ({robErr} erreur(s) RoB, {matErr} erreur(s) matrice).',
    pdfAnalysisStoppedFeedback: 'Analyse texte intégral interrompue ({n} étude(s) enregistrée(s)).',
    pmcAnalyzeBtn: 'Analyser {n} PMC Open Access',
    pmcCheckAndAnalyzeBtn: 'Vérifier & analyser PMC Open Access',
    pmcResolvingIdsLabel: 'Recherche des identifiants PMC Open Access…',
    pmcDownloadingLabel: 'Téléchargement XML PMC ({pmcid})…',
    pmcAnalysisDoneFeedback: 'Analyse PMC Open Access terminée pour {n} étude(s).',
    pmcAnalysisWithUnavailableFeedback: 'Analyse PMC terminée pour {n} étude(s) ({unavail} non redistribuable(s) en XML — déposez le PDF).',
    pmcAnalysisWithNetworkErrorsFeedback: 'Analyse PMC terminée pour {n} étude(s) ({netErr} échec(s) réseau/NCBI{unavailSuffix}) — réessayez ou déposez les PDF manquants.',
    pmcUnavailableSuffix: ', {unavail} non redistribuable(s) en XML',
    pmcAllUnavailableFeedback: '{n} article(s) PMC non redistribuable(s) en XML (embargo éditeur) — veuillez déposer les PDF.',
    pmcAllNetworkErrorFeedback: 'Impossible de récupérer les textes intégraux PMC ({netErr} erreur(s) réseau / limite NCBI 429 ou délai dépassé{unavailSuffix}). Réessayez dans quelques secondes ou déposez vos PDF.',
    pmcAllAlreadyPdfFeedback: '{n} étude(s) déjà évaluée(s) sur PDF complet (cocher « Forcer la ré-analyse » pour relancer).',
    pmcNoneFoundFeedback: 'Aucun identifiant PMC Open Access trouvé pour cette cohorte — déposez vos PDF.',
    pmcDrawerBadge: 'PMC XML Open Access',
    pmcDrawerImageTableWarn: '{n} tableau(x) au format image non extractible en XML — déposez le PDF si les chiffres détaillés sont nécessaires.',
    robRowImportPdfBtn: 'PDF',
    robRowDetailsBtn: 'Détails SQ & citations',
    robRowHideDetailsBtn: 'Masquer SQ',
    robRowDoiLink: 'DOI',
    robRowPubMedLink: 'PubMed',
    robSectionRctTitle: 'RoB 2 — Essais contrôlés randomisés (D1–D5 · Effet d\'assignation ITT)',
    robSectionObsTitle: 'Grille adaptée de ROBINS-I — Études observationnelles / PECO (7 domaines · 17 SQ clés)',
    robSectionOtherTitle: 'Hors grille RoB (AMSTAR 2 / Registres / Autres · N/A)',
    robinsIColD1: 'D1 · Confusion',
    robinsIColD2: 'D2 · Sélection',
    robinsIColD3: 'D3 · Classification',
    robinsIColD4: 'D4 · Déviations',
    robinsIColD5: 'D5 · Données manq.',
    robinsIColD6: 'D6 · Mesure critère',
    robinsIColD7: 'D7 · Résultat rapp.',
    robinsILevelLow: 'Faible',
    robinsILevelModerate: 'Modéré',
    robinsILevelSerious: 'Sérieux',
    robinsILevelCritical: 'Critique',
    robinsILevelNi: 'NI',
    robDrawerToolRob2Label: 'RoB 2 — Effet d\'assignation (ITT · 22 SQ)',
    robDrawerToolRobinsILabel: 'Grille adaptée de ROBINS-I (7 domaines · 17 SQ clés)',
    robDrawerPagesUnit: 'pages',
    robDrawerTruncatedBadge: 'Annexe tronquée',
    robDrawerMultiConcernsWarn: 'Alerte Cochrane : ≥ 3 domaines en « Préoccupations modérées » (envisagez un risque global Élevé selon l\'impact cumulé).',
    robDrawerComputedLabel: 'Calculé :',
    robDrawerOverriddenBadge: 'Modifié manuellement',
    robDrawerResetOverrideBtn: 'Revenir au calcul Cochrane',
    robDrawerOverrideLabel: 'Override domaine :',
    robDrawerOverrideReasonPlaceholder: 'Motif court (optionnel)…',
    robDrawerNoQuote: 'Aucune citation extraite pour cette question.',
    robDrawerPageBadge: 'p. {p}',
    robDrawerJustificationTitle: 'Synthèse méthodologique :',
    robDrawerSqLegend: 'Y : Oui · PY : Probablement oui · PN : Probablement non · N : Non · NI : Non renseigné',
    robSqLabelY: 'Oui (Yes)',
    robSqLabelPY: 'Probablement oui (Probably Yes)',
    robSqLabelPN: 'Probablement non (Probably No)',
    robSqLabelN: 'Non (No)',
    robSqLabelNI: 'Non renseigné (No Information)',
    robPreviewToggleShow: 'Afficher l\'aperçu des graphiques RoB',
    robPreviewToggleHide: 'Masquer l\'aperçu des graphiques RoB',
    matrixColExtracted: 'Données cliniques extraites (Texte intégral)',
    matrixImportPdfHint: 'Importer le PDF dans l\'onglet Risque de biais pour extraire les données chiffrées.',
    matrixFieldSampleSize: 'Effectif (N)',
    matrixFieldPopulation: 'Population / Cadre',
    matrixFieldIntervention: 'Intervention',
    matrixFieldComparator: 'Comparateur',
    matrixFieldFollowUp: 'Suivi',
    matrixFieldPrimaryOutcome: 'Résultat principal',
    matrixFieldAdverseEvents: 'Événements indésirables',
    matrixFieldFunding: 'Financement / COI',
    matrixTitle: 'Matrice de synthèse des études',
    matrixSubtitle: 'Tableau consolidé par étude (référence, plan d\'étude, synthèse titre/résumé et risque de biais).',
    matrixColStudy: 'Étude (Auteur, Année, Revue, Référence)',
    matrixColDesignStatus: 'Plan d\'étude & statut',
    matrixColSummary: 'Synthèse titre/résumé',
    matrixColRob: 'Risque de biais',
    exportXlsxBtn: 'Exporter en Excel (.xlsx)',
    exportDocxBtn: 'Exporter en Word (.docx)',
    exportingDocxBtn: 'Génération Word…',
    runRobBatchBtn: 'Pré-évaluer les biais par lots (IA)',
    reportTitle: 'Chapitre Méthodes et bilan PRISMA 2020',
    reportMatrixSectionTitle: 'Aperçu de la matrice de synthèse jointe à l\'export',
    reportMatrixExportNote: 'Le tableau complet des études incluses est automatiquement intégré en annexe (format paysage) lors du téléchargement Word (.docx) et de la copie.',
    reportMatrixMoreRows: '+ {n} autre(s) étude(s) incluse(s) dans l\'export Word complet (.docx)',
    reportMatrixOpenTabBtn: 'Voir la matrice complète',
    reportMatrixEmptyNote: 'Aucune étude retenue dans le périmètre actuel (aucun tableau joint).',
    reportMatrixMarkdownHeading: '## MATRICE DE SYNTHÈSE DES ÉTUDES RETENUES',
    copyReportBtn: 'Copier le chapitre',
    downloadReportBtn: 'Télécharger en Word (.docx)',
    backToStep3: 'Retour à la sélection des articles'
  },
  settingsModal: {
    title: 'Paramètres et API',
    subtitle: 'Configuration de la clé OpenAI et des accès aux bases médicales.',
    checkingStatus: 'Vérification de la connexion en cours…',
    testingStatus: 'Test de connexion en cours…',
    testConnectionBtn: 'Tester',
    testingConnectionBtn: 'Test en cours…',
    sectionApiAndModels: '1. Clé API OpenAI',
    apiKeyLabelOpenai: 'Clé API OpenAI',
    apiKeyPlaceholderOpenai: 'sk-...',
    getApiKeyLink: 'Obtenir une clé',
    prepaidNote: 'Modèle en prépaiement OpenAI : crédit prépayé sans risque de hors-forfait automatique (ex. 5 $ couvrent ~80 à 100 revues complètes ; une session ≈ 0,05 $).',
    sectionMedicalBases: '2. Accès aux bases médicales (requis)',
    ncbiKeyLabel: 'Clé API NCBI PubMed (requis)',
    ncbiKeyPlaceholder: 'Collez votre clé NCBI…',
    ncbiKeyHelp: 'Requis — garantit un débit de 10 req/s pour l\'interrogation PubMed et la résolution MeSH.',
    ncbiKeyLink: 'Créer une clé NCBI',
    ncbiTestBtn: 'Tester NCBI',
    ncbiTestingBtn: 'Test…',
    hetopTitle: 'Compte HeTOP / CISMeF (CHU de Rouen · requis)',
    hetopLink: 'Portail HeTOP',
    hetopUsernameLabel: 'Identifiant HeTOP',
    hetopUsernamePlaceholder: 'Nom d\'utilisateur HeTOP',
    hetopPasswordLabel: 'Mot de passe HeTOP',
    hetopPasswordPlaceholder: 'Mot de passe',
    hetopHelp: 'Requis — active la résolution officielle des descripteurs MeSH francophones via HeTOP.',
    hetopTestBtn: 'Tester HeTOP',
    hetopStatusConfigured: 'Identifiants enregistrés',
    hetopStatusUnconfigured: 'Non configuré',
    vaultSecurityNote: 'Vos clés OpenAI, NCBI PubMed et HeTOP sont chiffrées côté serveur (AES-256-GCM) et jamais réexposées au navigateur.',
    secretStatusConfigured: 'Configurée',
    secretStatusUnconfigured: 'Non configurée',
    secretUpdatedAt: 'Mise à jour le {date}',
    secretSaveBtn: 'Enregistrer',
    secretSavingBtn: 'Enregistrement…',
    secretDeleteBtn: 'Supprimer',
    secretSavedSuccess: 'Secret chiffré enregistré côté serveur.',
    secretDeletedSuccess: 'Secret supprimé du coffre serveur.',
    secretReplacePlaceholderOpenai: 'Saisir une nouvelle clé pour remplacer (sk-...)…',
    secretReplacePlaceholderNcbi: 'Saisir une nouvelle clé NCBI pour remplacer…',
    footerLocalNote: 'Vos clés OpenAI, NCBI PubMed et HeTOP sont chiffrées côté serveur (AES-256-GCM) et jamais réexposées au navigateur.',
    footerSavedFeedback: 'Paramètres enregistrés.',
    footerClearedFeedback: 'Toutes les clés et comptes ont été effacés.',
    clearKeysBtn: 'Déconnecter / Effacer mes clés',
    closeBtn: 'Fermer',
    saveBtn: 'Enregistrer les clés saisies'
  },
  reviewsDrawer: {
    title: 'Mes revues',
    subtitle: 'Sauvegarde synchronisée sur votre compte (avec cache navigateur) et export portable (.json).',
    reviewTitleLabel: 'Titre de la revue en cours',
    reviewTitlePlaceholder: 'Ex. SGLT2i et insuffisance cardiaque…',
    saveCurrentBtn: 'Sauvegarder la revue en cours',
    updateCurrentBtn: 'Mettre à jour la revue',
    savedFeedback: 'Revue sauvegardée et synchronisée sur votre compte.',
    importJsonBtn: 'Importer (.json)',
    importSuccessFeedback: 'Revue importée et restaurée avec succès.',
    importRenamedFeedback: 'Une revue avec cet identifiant existait déjà : la revue importée a été enregistrée comme nouvelle copie sans écraser l\'originale.',
    importInvalidErrorFeedback: 'Fichier JSON invalide ou corrompu.',
    importReadErrorFeedback: 'Impossible de lire le fichier sélectionné.',
    importFileTooLargeError: 'Le fichier « {file} » ({size} Mo) dépasse la limite maximale autorisée de {max} Mo.',
    newReviewBtn: 'Nouvelle revue',
    confirmNewReviewText: 'Réinitialiser la session en cours pour démarrer une nouvelle revue ?',
    confirmNewReviewApply: 'Réinitialiser',
    confirmNewReviewCancel: 'Annuler',
    savedListTitle: 'Revues sauvegardées',
    emptyTitle: 'Aucune revue sauvegardée',
    emptyDesc: 'Sauvegardez votre revue en cours pour la reprendre plus tard ou l\'exporter au format .json.',
    activeBadge: 'En cours',
    stepBadge: 'Étape {step}/4',
    statsSummary: '{hits} notices · {screened} triées · {rob} biais',
    resumeBtn: 'Reprendre',
    resumingBtn: 'Chargement…',
    exportJsonBtn: 'Exporter (.json)',
    deleteBtn: 'Supprimer',
    confirmDeleteBtn: 'Confirmer',
    cancelDeleteBtn: 'Annuler',
    quotaExceededError: 'Stockage local saturé (quota navigateur atteint). Exportez cette revue en .json ou supprimez une ancienne revue.',
    saveErrorFeedback: 'Impossible de sauvegarder la revue pour le moment. Exportez-la en .json par sécurité.',
    deleteErrorFeedback: 'Impossible de supprimer cette revue pour le moment.',
    newReviewErrorFeedback: 'Impossible de réinitialiser le brouillon actif.',
    loadReviewErrorFeedback: 'Impossible de charger cette revue depuis le serveur ou le cache local. Vérifiez votre connexion et réessayez.',
    exportReviewErrorFeedback: 'Impossible de récupérer le contenu complet de cette revue pour l\'export .json. Vérifiez votre connexion et réessayez.',
    exportCurrentJsonBtn: 'Exporter la revue en cours (.json)',
    unsavedDraftBannerTitle: 'Modifications présentes dans le brouillon',
    unsavedDraftBannerDesc: 'Votre travail récent est synchronisé dans le brouillon actif, mais pas encore enregistré dans cette revue nommée.',
    openUpToDateBadge: 'Ouverte · À jour',
    updateCardBtn: 'Mettre à jour',
    reloadSavedBtn: 'Recharger la sauvegarde',
    confirmReloadActiveText: 'Abandonner les modifications non enregistrées du brouillon et recharger la dernière sauvegarde de cette revue ?',
    confirmSwitchReviewText: 'Le brouillon contient des modifications non enregistrées dans la revue active. Charger une autre revue les remplacera.',
    confirmSaveFirstBtn: 'Mettre à jour d\'abord',
    confirmReloadAnywayBtn: 'Recharger quand même',
    confirmOpenWithoutSavingBtn: 'Ouvrir sans enregistrer'
  },
  prerequisitesModal: {
    title: 'Configuration initiale · MeSHcraft Studio',
    subtitle: 'Vos clés OpenAI, NCBI PubMed et HeTOP sont chiffrées côté serveur (AES-256-GCM) et ne sont jamais réexposées au navigateur.',
    guideBannerTitle: 'Besoin d\'aide ?',
    guideBannerDesc: 'Suivez le guide illustré étape par étape pour obtenir vos 3 accès.',
    guidePdfLabel: 'Guide de 1re connexion (PDF)',
    guidePdfShortLabel: 'Guide 1re connexion',
    badgeRequired: 'Requis',
    badgeOptional: 'Optionnel',
    aiBlockTitle: '1. Clé API OpenAI',
    aiKeyLabelOpenai: 'Clé API OpenAI',
    aiKeyPlaceholderOpenai: 'sk-...',
    aiPortalOpenai: 'Obtenir une clé OpenAI',
    prepaidNote: 'Modèle en prépaiement OpenAI : crédit prépayé sans risque de hors-forfait automatique (ex. 5 $ couvrent ~80 à 100 revues complètes ; une session ≈ 0,05 $).',
    testAiBtn: 'Tester la connexion',
    testingAiBtn: 'Test en cours…',
    aiStatusReadyHint: 'Clé OpenAI renseignée — cliquez sur « Tester la connexion » pour vérifier ou accédez directement au studio.',
    aiStatusMissingHint: 'Renseignez une clé API OpenAI valide (sk-...) pour continuer.',
    ncbiBlockTitle: '2. Clé API NCBI PubMed',
    ncbiPlaceholder: 'Clé API NCBI Entrez…',
    ncbiPortalLink: 'Créer une clé NCBI gratuite',
    ncbiHelp: 'Requis — porte la limite PubMed / MeSH à 10 req/s.',
    ncbiTestBtn: 'Tester NCBI',
    ncbiTestingBtn: 'Test…',
    ncbiStatusConfigured: '10 req/s activé',
    hetopBlockTitle: '3. Identifiants HeTOP / CISMeF',
    hetopUsernameLabel: 'Identifiant HeTOP',
    hetopUsernamePlaceholder: 'Nom d\'utilisateur HeTOP',
    hetopPasswordLabel: 'Mot de passe HeTOP',
    hetopPasswordPlaceholder: 'Mot de passe',
    hetopHelp: 'Requis — active la correspondance officielle française CISMeF vers les descripteurs MeSH.',
    hetopPortalLink: 'Portail HeTOP',
    hetopTestBtn: 'Tester HeTOP',
    hetopTestingBtn: 'Test…',
    hetopStatusConfigured: 'Identifiants enregistrés',
    statusValidatedBadge: 'Validée',
    statusPendingValidationBadge: 'À valider',
    statusMissingBadge: 'Manquante',
    statusTestingBadge: 'Test en cours…',
    openaiCreditNote: 'Clé reconnue · solde prépayé vérifié au premier appel IA',
    validateBtn: 'Valider',
    validatingBtn: 'Validation des 3 clés…',
    validationFailedSummary: 'Validation bloquée — corrigez les accès en erreur : {providers}.',
    providerLabelOpenai: 'OpenAI',
    providerLabelNcbi: 'NCBI PubMed',
    providerLabelHetop: 'HeTOP / CISMeF',
    footerHintReady: 'Cliquez sur « Valider » pour enregistrer et tester automatiquement les 3 accès.',
    footerHintMissingAi: 'Renseignez les 3 accès requis (OpenAI, NCBI PubMed et HeTOP) puis cliquez sur « Valider ».',
    enterStudioBtn: 'Accéder à MeSHcraft Studio'
  },
  prospero: {
    accordionTitle: 'Préparer l\'enregistrement PROSPERO (protocole en anglais & PDF)',
    badgeReady: 'Dossier EN prêt',
    badgeStale: 'Périmé - régénérer',
    badgeDeterministicOnly: 'Déterministe + PDF prêts',
    prospectiveWarningTitle: 'Alerte d\'enregistrement prospectif (dépouillement ou RoB déjà démarré)',
    prospectiveWarningBody: 'PROSPERO interdit l\'enregistrement dès que l\'extraction des données a commencé. Déclarez exactement l\'avancement réel du jour dans la Section 10 et enregistrez avant toute extraction.',
    openProsperoBtn: 'Ouvrir PROSPERO (antériorité)',
    copyAntecedentBtn: 'Copier P + I',
    downloadPdfBtn: 'Télécharger le PDF des équations',
    downloadingPdfBtn: 'Génération PDF…',
    generateAiBtn: 'Générer le dossier anglais (IA)',
    regenerateAiBtn: 'Régénérer le dossier anglais (IA)',
    generatingAiBtn: 'Traduction & structuration EN…',
    exportDocxBtn: 'Exporter le guide Word (.docx)',
    exportingDocxBtn: 'Génération Word…',
    missingApiKeyWarning: 'Clé API OpenAI non configurée : le PDF des équations et les sections déterministes restent 100 % accessibles ; saisissez votre clé dans Paramètres & API pour générer la traduction anglaise IA.',
    staleDraftNotice: 'Le PICO ou les équations ont été modifiés depuis la dernière génération du brouillon anglais : pensez à régénérer le dossier EN.',
    copyBtn: 'Copier',
    copiedBtn: 'Copié',
    copyListBtn: 'Copier la liste',
    wordsUnit: 'mots',
    aiPendingPlaceholder: 'Cliquez sur « Générer le dossier anglais (IA) » pour pré-remplir ce champ en anglais conforme PROSPERO.',
    optionalEmptyAfterAi: 'Aucune mention spécifique générée (champ optionnel sur PROSPERO)',
    contextAdjustmentHint: 'Par défaut sans restriction géographique ou de lieu de soin - à adapter si votre revue cible un contexte précis',
    teamInputLabel: 'À saisir par l\'équipe',
    sec1Title: '1. Review title and basic details',
    sec2Title: '2. Eligibility criteria',
    sec3Title: '3. Similar reviews',
    sec3RecommendationLabel: 'Recommandation :',
    sec3NeverRefuseNote: 'ne jamais cocher le refus (affiché publiquement).',
    sec4Title: '4. Timeline of the review',
    sec4Body: '[À saisir par l\'équipe] Date de démarrage prévue/réelle et date prévisionnelle de fin de la revue.',
    sec5Title: '5. Availability of full protocol',
    sec5Body: '[Décision équipe - 4 options PROSPERO] Aucun protocole rédigé / Protocole publié (DOI) / Uploader un protocole PDF / Protocole rédigé mais non disponible (justification 5–50 mots).',
    sec6Title: '6. Searching and screening',
    sec7Title: '7. Data collection process (Risk of Bias)',
    sec7ExtractionNote: '[À saisir par l\'équipe] Préciser les variables extraites, le support (Excel/REDCap/Covidence), le double contrôle et l\'accès éventuel aux données individuelles (IPD).',
    sec8Title: '8. Outcomes to be analysed',
    sec9Title: '9. Planned data synthesis',
    sec9RecommendationHint: 'Recommandé pour toute revue systématique sur PROSPERO (cocher « No formal data synthesis » déclenche un avertissement scoping review).',
    sec10Title: '10. Current review stage & Publication',
    sec11Title: '11. Review affiliation, funding and peer review',
    sec11Body: '[À saisir par l\'équipe] Identifiants ORCID, Garant (Guarantor), affiliation institutionnelle (CHU/Faculté), financements éventuels et revue par les pairs.',
    sec12Title: '12. Additional information & MeSH Headings',
    sec12CoiNote: '[À saisir par l\'équipe] Déclaration des liens d\'intérêts (Conflicts of interest) de tous les membres.',
    step3CrdLabel: 'N° PROSPERO',
    step3CrdPlaceholder: 'CRD42026...',
    step3CrdFormatHint: 'Format attendu : commence habituellement par "CRD" (non bloquant).'
  },
  footer: {
    leftText: 'MeSHcraft Studio · Plateforme d\'ingénierie documentaire médicale & revues systématiques',
    rightText: 'Conforme PRISMA 2020, PRISMA-S & Cochrane Handbook · Thésaurus officiel HeTOP & NCBI Entrez'
  },
  auth: {
    checkingSession: 'Vérification de votre session…',
    loginTitle: 'Accès réservé aux utilisateurs autorisés',
    loginSubtitle: 'Connectez-vous avec votre compte Google, Microsoft ou ORCID pour accéder à MeSHcraft Studio. Toute première connexion nécessite la validation d\'un administrateur.',
    restrictedAccessNote: 'Plateforme privée de recherche médicale — aucun accès invité.',
    continueWithGoogle: 'Continuer avec Google',
    continueWithMicrosoft: 'Continuer avec Microsoft',
    continueWithOrcid: 'Continuer avec ORCID',
    noProvidersConfigured: 'Aucun fournisseur OAuth n\'est configuré sur cet environnement. Vérifiez GOOGLE_CLIENT_ID/SECRET, MICROSOFT_CLIENT_ID/SECRET ou ORCID_CLIENT_ID/SECRET.',
    loadErrorMessage: 'Impossible de contacter le serveur d\'authentification. Vérifiez votre connexion et réessayez.',
    sessionExpiredBanner: 'Session expirée — reconnectez-vous pour synchroniser vos modifications locales.',
    retryBtn: 'Réessayer',
    errorProviderConflict: 'Un compte existe déjà pour cette adresse email via un autre fournisseur ({provider}). Connectez-vous avec celui-ci.',
    errorUnverifiedEmail: 'Votre adresse email doit être vérifiée chez le fournisseur d\'identité pour accéder à la plateforme.',
    errorOauthDenied: 'La connexion a été annulée auprès du fournisseur d\'identité.',
    errorInvalidState: 'Session de connexion expirée ou invalide. Veuillez relancer l\'authentification.',
    errorGeneric: 'La connexion a échoué. Veuillez réessayer.',
    pendingTitle: 'Demande d\'accès en attente de validation',
    pendingSubtitle: 'Votre compte a bien été enregistré. Un administrateur de la plateforme doit approuver votre accès avant de pouvoir ouvrir MeSHcraft Studio.',
    pendingAccountLabel: 'Compte connecté',
    pendingNoteLabel: 'Contexte de votre demande (optionnel)',
    pendingNotePlaceholder: 'Nom, établissement ou sujet de thèse',
    pendingNoteSaveBtn: 'Enregistrer',
    pendingNoteSavingBtn: 'Enregistrement…',
    pendingNoteSaved: 'Contexte enregistré. Les administrateurs pourront le consulter.',
    pendingNoteError: 'Impossible d\'enregistrer votre note pour le moment.',
    checkStatusBtn: 'Vérifier le statut',
    checkingStatusBtn: 'Vérification…',
    rejectedTitle: 'Demande d\'accès non retenue',
    rejectedSubtitle: 'Votre demande d\'accès à MeSHcraft Studio n\'a pas été approuvée par un administrateur.',
    revokedTitle: 'Accès révoqué',
    revokedSubtitle: 'Votre accès à MeSHcraft Studio a été révoqué par un administrateur.',
    adminNoteLabel: 'Motif indiqué',
    signOutBtn: 'Se déconnecter',
    roleAdminBadge: 'Admin',
    adminAccessBtn: 'Accès',
    accountMenuItem: 'Mon compte & comptes liés',
    accountModalTitle: 'Mon compte',
    accountCloseBtn: 'Fermer',
    linkedAccountsTitle: 'Comptes liés',
    linkedAccountsSubtitle: 'Associez plusieurs fournisseurs (Google, Microsoft, ORCID) pour vous connecter indifféremment sur votre compte.',
    linkedBadge: 'Lié',
    notLinkedBadge: 'Non lié',
    notConfiguredBadge: 'Non configuré',
    linkBtn: 'Lier',
    unlinkBtn: 'Délier',
    unlinkingBtn: 'Déliaison…',
    cannotUnlinkLastHint: 'Impossible de délier votre dernière méthode de connexion.',
    linkSuccessMsg: 'Votre compte {provider} a bien été lié.',
    linkErrorAlreadyLinked: 'Ce compte {provider} est déjà lié à un autre utilisateur MeSHcraft Studio.',
    linkErrorProviderAlreadyLinked: 'Un compte {provider} est déjà associé à votre profil.',
    linkErrorSessionMismatch: 'Votre session a expiré pendant la liaison. Veuillez réessayer.',
    linkErrorAuthRequired: 'Vous devez être connecté avec un compte approuvé pour lier un fournisseur.',
    linkErrorOauthDenied: 'La liaison avec {provider} a été annulée.',
    linkErrorGeneric: 'Impossible de lier ce compte pour le moment.',
    unlinkSuccessMsg: 'Le compte {provider} a été délié.',
    unlinkErrorGeneric: 'Impossible de délier ce fournisseur.',
    noEmailOrcidLabel: 'Compte ORCID (sans adresse email)'
  },
  sync: {
    synced: 'Synchronisé',
    syncing: 'Synchronisation…',
    offline: 'Hors ligne (cache local)',
    error: 'Erreur de synchronisation',
    payloadTooLarge: 'Limite serveur dépassée',
    retryBtn: 'Réessayer'
  },
  adminModal: {
    title: 'Administration des accès',
    subtitle: 'Approuvez, refusez ou révoquez les comptes autorisés à utiliser MeSHcraft Studio.',
    refreshBtn: 'Actualiser',
    tabPending: 'En attente',
    tabApproved: 'Approuvés',
    tabBlocked: 'Refusés / Révoqués',
    tabAll: 'Tous',
    emptyList: 'Aucun compte dans cette catégorie.',
    notePlaceholder: 'Motif optionnel (visible par l\'utilisateur si refus/révocation)…',
    approveBtn: 'Approuver',
    rejectBtn: 'Refuser',
    revokeBtn: 'Révoquer',
    selfProtectedHint: 'Action protégée (compte courant ou administrateur racine)',
    rootAdminBadge: 'Admin racine',
    statusPending: 'En attente',
    statusApproved: 'Approuvé',
    statusRejected: 'Refusé',
    statusRevoked: 'Révoqué',
    createdAtPrefix: 'Inscrit le',
    lastLoginPrefix: 'Dernière connexion :',
    lastLoginNever: 'Aucune session active',
    reviewsCountSingular: 'revue',
    reviewsCountPlural: 'revues',
    requestNoteLabel: 'Contexte de demande',
    noEmailLabel: 'Sans email (ORCID)',
    loadError: 'Impossible de charger la liste des utilisateurs.',
    closeBtn: 'Fermer'
  },
  videoTutorial: {
    modalTitle: 'Tutoriel vidéo · MeSHcraft Studio',
    modalSubtitle: 'Présentation complète du workflow de revue systématique en 4 étapes et des réglages du compte.',
    iframeTitle: 'Démonstration vidéo de MeSHcraft Studio (YouTube sans cookie)',
    playAriaLabel: 'Lancer le tutoriel vidéo MeSHcraft Studio',
    facadeTitle: 'Démonstration complète de MeSHcraft Studio',
    facadeStartHint: '00:00 · Présentation',
    privacyFacadeNote: 'Cliquer sur Lecture charge le lecteur YouTube sans cookie (youtube-nocookie.com).',
    chaptersHeading: 'Chapitres de la vidéo',
    closeBtn: 'Fermer',
    chapters: {
      presentation: 'Présentation',
      step1: 'Étape 1 — Question clinique et cadrage PICO',
      step2: 'Étape 2 — Équations MeSH et audit de syntaxe',
      step3: 'Étape 3 — Sélection et import Rayyan',
      step4: 'Étape 4 — Synthèse, évaluation des biais (RoB 2 / ROBINS-I) et chapitre Méthodes',
      reviews: 'Mes revues, synchronisation et export JSON',
      account: 'Paramètres du compte, clés API et comptes liés'
    }
  },
  onboarding: {
    stepperAriaLabel: 'Progression de la configuration initiale',
    stepCounterPrefix: 'Étape {n}/3',
    step1Short: 'Découverte',
    step2Short: 'Clés API',
    step3Short: 'Comptes liés',
    step1Title: 'Bienvenue sur MeSHcraft Studio',
    step1Subtitle: 'Découvrez le parcours en 4 étapes avant de configurer vos accès (facultatif).',
    step1ReturnHint: 'Vous pourrez retrouver ce tutoriel à tout moment depuis le menu de votre compte (initiales en haut à droite → Tutoriel vidéo).',
    step1FooterHint: 'Étape facultative : vous pouvez passer directement à la configuration des clés API.',
    step2Title: 'Configuration des clés API',
    step2Subtitle: 'Vos clés OpenAI, NCBI PubMed et HeTOP sont chiffrées côté serveur (AES-256-GCM) et jamais réexposées au navigateur.',
    step2ValidateBtn: 'Valider mes 3 accès',
    step2AllValidatedHint: '3/3 accès validés · vous pouvez passer à l\'étape suivante',
    step3Title: 'Lier d\'autres comptes de connexion',
    step3Subtitle: 'Ajoutez un fournisseur secondaire (Google, Microsoft ou ORCID) si vous souhaitez sécuriser votre accès.',
    step3InfoBanner: 'Étape facultative : lier d\'autres comptes (Google, Microsoft, ORCID) vous permet de vous reconnecter ensuite indifféremment avec n\'importe lequel d\'entre eux.',
    step3LinkedSubtitle: 'Vous pouvez lier un compte supplémentaire maintenant ou le faire plus tard depuis votre menu profil.',
    backBtn: 'Retour',
    nextBtn: 'Suivant',
    finishBtn: 'Terminer et ouvrir l\'outil'
  }
};

export const enDictionary: TranslationDictionary = {
  appTitle: 'MeSHcraft Studio',
  appSubtitle: 'Systematic review assistant',
  header: {
    historyBtn: 'My reviews',
    unsavedNamedReviewTitle: 'Unsaved changes in the active saved review',
    settingsBtn: 'Settings & API',
    languageMenuItem: 'Language',
    videoTutorialMenuItem: 'Video tutorial',
    videoTutorialDurationShort: '8 min',
    step1Short: 'Clinical PICO',
    step2Short: 'MeSH & Queries',
    step3Short: 'Screening & Rayyan',
    step4Short: 'PRISMA & Matrix',
    picoStaleBannerTitle: 'PICO framing modified',
    picoStaleBannerDesc: 'PICO framing modified — regenerate the query to update results and access Steps 2 to 4.',
    picoStaleRegenerateBtn: 'Regenerate query',
    picoStaleStepBlockedTitle: 'PICO framing modified: regenerate the query in Step 1 to continue'
  },
  step1: {
    badge: 'Step 1 of 4 · Clinical Framing',
    title: 'Research Question Formulation',
    subtitle: 'Enter concise atomic clinical concepts. Official MeSH resolution is performed dynamically via HeTOP and NCBI Entrez in Step 2.',
    modeStructured: 'Guided PICO/PECO fields',
    modeFreeText: 'AI Structuring Assistant',
    frameworkApproachLabel: 'Approach:',
    frameworkPico: 'Interventional (PICO)',
    frameworkPeco: 'Observational / Etiologic (PECO)',
    pLabel: 'P · Target Population / Condition',
    pPlaceholder: 'e.g., Adults with overweight or obesity, Myocardial infarction...',
    iLabelPico: 'I · Intervention',
    iLabelPeco: 'E · Exposure',
    iPlaceholderPico: 'e.g., Intermittent fasting, Colchicine, Empagliflozin...',
    iPlaceholderPeco: 'e.g., Antipsychotic agents, Haloperidol, Risperidone...',
    cLabel: 'C · Comparator',
    cTooltip: 'Cochrane & PRESS recommendation: inactive by default to preserve recall. Enable only for active direct comparisons.',
    cPlaceholder: 'e.g., Placebo, Standard of care, Unexposed...',
    oLabel: 'O · Primary Outcome',
    oPlaceholder: 'e.g., Weight loss, Drug-induced parkinsonism, Mortality...',
    notLabel: 'NOT · Exclusion Criteria',
    notTooltip: 'Cochrane & PRESS recommendation: inactive by default. Enable only when confirmed noise occurs, to avoid excluding mixed comparative studies.',
    notPlaceholder: 'e.g., Pediatric patients, Acute pericarditis...',
    freeTextLabel: 'Describe your research topic or paste your protocol / abstract:',
    freeTextPlaceholder: 'Describe your thesis topic, clinical question, or paste your protocol abstract to automatically pre-fill the axes...',
    extractBtn: 'Structure axes with AI',
    extractingBtn: 'Semantic structuring in progress...',
    applyExtractionBtn: 'Pre-fill form',
    openAiSettingsBtn: 'API Settings',
    aiExtractedWith: 'Structured by',
    sampleFasting: 'Sample: Intermittent Fasting',
    sampleSglt2: 'Sample: SGLT2 Inhibitors',
    sampleParkinson: 'Sample: Drug-Induced Parkinsonism (PECO)',
    sampleFastingText: 'Evaluation of the effect of intermittent fasting without prescribed caloric restriction on weight loss and BMI in adults with overweight or obesity, compared with usual diet. Excluding type 1 diabetes.',
    sampleSglt2Text: 'In adults with type 2 diabetes and chronic kidney disease, evaluation of SGLT2 inhibitors (empagliflozin, dapagliflozin) compared with placebo on cardiovascular mortality and heart failure hospitalization.',
    sampleParkinsonText: 'Drug-induced parkinsonism can lead to diagnostic error, prescribing cascades, and functional decline. In adults in primary care, which medications currently marketed in France are associated with secondary parkinsonism, with what magnitude of risk and certainty of evidence published between October 29, 2006 and October 28, 2026?',
    expertRefinementTitle: 'Expert refinement (optional)',
    expertActiveSingle: 'active filter',
    expertActivePlural: 'active filters',
    sensitivityLabel: 'Sensitivity profile',
    sensBalanced: 'Standard · High sensitivity (Cochrane)',
    sensSpecific: 'Focused · High specificity',
    dateRangeLabel: 'Date bounds',
    dateFrom: 'Start year',
    dateTo: 'End year',
    dateFromPlaceholder: 'e.g., 2016',
    dateToPlaceholder: 'e.g., 2026',
    dateEnable: 'Enable',
    dateEnabled: 'Enabled ✓',
    filtersLabel: 'Methodological filters',
    filterHumansCochrane: 'Cochrane non-destructive animal exclusion (Preserves recent articles)',
    filterRct: 'Randomized Controlled Trials (RCT)',
    filterSystematic: 'Systematic Reviews & Meta-Analyses',
    qualifiersLabel: 'MeSH Subheadings (Qualifiers)',
    generateCta: 'Validate MeSH Descriptors & Build Equations',
    generatingCta: 'Resolving official HeTOP / NLM MeSH descriptors...'
  },
  step2: {
    badge: 'Step 2 of 4 · Terms and Equations Validation',
    title: 'Search Strategy Validation',
    subtitle: 'Review the selected medical terms by axis, apply suggested adjustments, and copy your equations for PubMed, Embase, and CENTRAL.',
    meshColumnTitle: 'Official NLM / HeTOP Descriptors by Axis',
    addConceptPlaceholder: 'Add a synonym or drug name...',
    addBtn: 'Add',
    noExplodeLabel: 'No Explosion (:NoExp)',
    majorTopicLabel: 'Major Topic ([Majr])',
    equationColumnTitle: 'Boolean Queries & Methodological Audit',
    pubmedHitsLabel: 'PubMed records retrieved',
    auditScoreLabel: 'PRESS Status',
    pressStatusCompliant: 'Compliant strategy',
    pressStatusNeedsRefinement: 'Needs refinement',
    pressStatusRevisionRequired: 'Revision required',
    pressAlertSingle: 'alert',
    pressAlertPlural: 'alerts',
    strategyConvergedBadge: 'Strategy converged',
    pubmedErrorBannerPrefix: 'PubMed query failed:',
    pubmedUnavailableValue: 'Error',
    auditObservationsTitle: 'Qualitative review PRISMA-S / PRESS (Mother strategy PubMed / MEDLINE)',
    pressBreakdownTitle: 'PRESS technical checks (PubMed mother strategy)',
    auditMotherStrategyScopeHint: 'The PRESS score and review evaluate the PubMed / MEDLINE mother strategy; switch to the Embase.com or Cochrane CENTRAL tabs for their deterministic syntax checks.',
    multiBaseCheckBadgeOffline: 'Offline deterministic check',
    embaseCheckTitle: 'Embase.com translation check (Emtree / syntax)',
    cochraneCheckTitle: 'Cochrane CENTRAL translation check',
    embaseExcludeConfAbstractsLabel: 'Exclude conference abstracts (NOT \'conference abstract\'/it)',
    embaseExcludeConfAbstractsHint: 'Reduces screening noise but may increase grey-literature publication bias.',
    embaseExcludeConfAbstractsDisabledHint: 'Embase query was edited manually: reset from blocks to toggle this filter without overwriting manual edits.',
    embaseResetManualEditBtn: 'Reset Embase from blocks',
    multiBaseChecks: {
      embase_syntax_ok: 'Balanced Embase syntax (parentheses, brackets, and quotes verified).',
      embase_syntax_unbalanced: 'Unbalanced parentheses, brackets, or single quotes detected in the Embase query.',
      embase_pubmed_tag_leak: 'PubMed field tag detected ([Mesh], [TiAb], [tw], [pt], or [dp]): incompatible with Embase.com.',
      embase_quoted_truncation_warning: 'Wildcard (*) enclosed in single quotes ({examples}): on Embase.com, omit single quotes around truncated terms (e.g. parkinsonis*:ti,ab,kw).',
      embase_internal_apostrophe_warning: 'Internal apostrophe detected inside an Embase literal ({examples}): remove or normalize the apostrophe to avoid breaking quote delimitation.',
      embase_emtree_candidates_info: 'PRISMA-S: \'/exp and \'/de descriptors are derived from MeSH concepts; verify their exact Emtree equivalents in Embase.com.',
      embase_inverted_comma_warning: 'Descriptor(s) with NLM inverted comma detected ({examples}): verify the exact Emtree heading in Embase.com.',
      embase_nonhuman_ok: 'Embase animal exclusion compliant (\'nonhuman\'/exp included alongside \'animal\'/exp).',
      embase_nonhuman_missing_warning: 'Cochrane animal filter active but \'nonhuman\'/exp is missing: use NOT ((\'animal\'/exp OR \'nonhuman\'/exp) NOT \'human\'/exp).',
      cochrane_syntax_ok: 'Balanced Cochrane CENTRAL syntax ([mh "..."], :ti,ab,kw, and parentheses verified).',
      cochrane_syntax_unbalanced: 'Unbalanced parentheses, brackets, or quotes detected in the Cochrane CENTRAL query.',
      cochrane_foreign_tag_leak: 'PubMed or Embase tag detected ([Mesh], [tiab], /exp, or :ti,ab,kw,de): incompatible with Cochrane CENTRAL.',
      cochrane_multiline_warning: 'Line break(s) detected: Cochrane Search Manager requires a single-line expression when field restrictions (:ti,ab,kw) are present.',
      cochrane_animal_filter_ok: 'Cochrane animal exclusion compliant (NOT ([mh "Animals"] NOT [mh "Humans"])).',
      cochrane_animal_filter_missing_warning: 'Cochrane animal filter active but NOT ([mh "Animals"] NOT [mh "Humans"]) is missing from the CENTRAL query.',
      cochrane_date_range_info: 'Date bounds are applied directly using the native Publication Year filter in the Cochrane Library interface.',
      cochrane_peco_observational_info: 'PECO (observational) mode: Cochrane CENTRAL mainly indexes controlled clinical trials (RCTs/CCTs) and is optional for observational reviews. Date and source filters are applied in the Trials tab sidebar on Cochrane Library.'
    },
    showMoreSynonymsWord: 'more synonyms',
    collapseSynonymsBtn: 'Collapse',
    freeTextConceptBadge: 'Free text [tiab]',
    droppedComparatorNotice: 'Passive comparator automatically excluded per Cochrane recommendations',
    unresolvedComparatorNotice: 'Comparator automatically excluded (no matching NLM MeSH descriptor)',
    demographicDeferredNotice: 'Demographic criterion deferred to screening per Cochrane recommendations ({labels}).',
    demographicActiveNotice: 'Demographic criterion active as an AND filter in the query ({labels}).',
    demographicIncludeAndBtn: 'Enable as AND',
    demographicDeferCochraneBtn: 'Defer to screening (Cochrane)',
    optimizePicoBtn: 'Refine PICO from Audit',
    refiningPicoBtn: 'Preparing refinement preview...',
    refinePreviewTitle: 'Proposed PICO adjustments preview (Before / After)',
    refineApplyBtn: 'Apply and recalculate',
    refineCancelBtn: 'Cancel',
    refineCloseBtn: 'Close',
    refineBeforeLabel: 'Before',
    refineAfterLabel: 'After',
    refineActivatedBadge: 'Axis activated',
    refineDeactivatedBadge: 'Axis deactivated',
    refineNoChangesNotice: 'No text field changed: only sensitivity profile or active axes are adjusted.',
    refinedSuccessBanner: 'MeSH descriptors and PubMed, Embase, and CENTRAL equations recalculated from audit.',
    patchOpsTitle: 'Proposed atomic operations',
    patchAppliedCountLabel: 'staged',
    patchRejectedCountLabel: 'blocked by guardrail',
    patchPendingNlmBadge: 'NLM verification on apply',
    patchSubsumedByAxisNote: 'Free-text synonyms are already covered by this axis truncation.',
    patchOpAddGroup: 'Add concept',
    patchOpAddSynonyms: 'Add synonyms',
    patchOpRemoveSynonyms: 'Remove synonyms',
    patchOpUpdateBroaderRoot: 'Broader MeSH root',
    patchOpSetOperator: 'Inter-group operator',
    patchOpRemoveGroup: 'Remove concept',
    patchOpDeactivateAxis: 'Deactivate axis',
    patchGuardrailTitle: 'Operations blocked by methodological guardrails',
    patchMalformedOpsTitle: 'AI operations discarded (invalid format)',
    patchIncrementalAppliedNotice: 'Atomic patch applied: {applied} operation(s), {dirty} group(s) resolved incrementally.',
    patchNoAppliedOpsNotice: 'No valid atomic operations to apply after guardrail filtering.',
    patchNoChangesCompliantNotice: 'No additional automatic adjustment applicable.',
    patchStabilizedBadge: 'Strategy stabilized — no further patch applicable without manual axis or filter changes.',
    editorialDecisionBadge: 'Auto-refinement complete · methodological decision required',
    editorialDecisionPanelTitle: 'Methodological decision required (Step 2 · PICO scope or criteria)',
    editorialDecisionPanelHint: "These choices belong to the researcher's scientific scope (e.g. intervention, comparator, drug class, or outcome boundaries) and are not modified automatically by AI.",
    editorialDecisionReadyHint: 'If the current trade-off suits your review, your query is ready to be copied or saved.',
    ownerTagScreening: 'Screening',
    axisActiveLabel: 'Active',
    axisDisabledLabel: 'Disabled',
    axisExcludedFromQueryBadge: 'Excluded from query',
    axisCannotDisableLastTooltip: 'Cannot disable the last active clinical axis.',
    editorialShortcutDisableOutcomeBtn: 'Disable axis O to test',
    editorialShortcutDisableComparatorBtn: 'Disable C axis to test',
    editorialShortcutEditPicoBtn: 'Edit PICO (Step 1)',
    editorialShortcutAddPharmaClassBtn: '+ Add therapeutic class (BDPM/ATC)',
    removeDescriptorTooltip: 'Remove this descriptor from axis',
    cannotRemoveLastDescriptorTooltip: 'Cannot remove the last emittable term on this axis.',
    addQualifierBtn: '+ Qualif.',
    qualifiersPickerTitle: 'Allowed MeSH subheadings (NLM)',
    addPharmaClassBtn: '+ Add therapeutic class (BDPM/ATC)',
    pharmaClassSearchPlaceholder: 'FR/EN class, ATC4 code, or INN (e.g. antipsychotics, N05A, haloperidol)...',
    pharmaClassReplaceGenericLabel: 'Replace current generic descriptor ({label})',
    pharmaClassNoResults: 'No matching BDPM/ATC class.',
    pharmaClassMoleculesCount: '{count} FR INNs',
    refreshPubMedAndAuditBtn: 'Refresh PubMed & AI Audit',
    refreshingPubMedAndAuditBtn: 'Refreshing PubMed & AI Audit...',
    testVolumeOnlyBtn: 'Test hit count only',
    resetFromBlocksLink: 'Reset from blocks',
    staleAuditPreservedBanner:
      'Audit based on previous version — refresh AI audit to re-evaluate',
    compliantChecksSummarySingle: '1 compliant check',
    compliantChecksSummaryPlural: '{count} compliant checks',
    editorialDetailsToggleLabel: 'View detailed findings ({count})',
    editorialShortcutRemoveDescriptorBtn: 'Remove "{label}" from axis {axis}',
    editorialSuggestedPharmaChip: '+ {label} ({count} INNs)',
    attentionAutoPatchSectionLabel: 'Suggested technical adjustments',
    attentionScreeningSectionLabel: 'Screening-stage watchpoints',
    attentionInformativeSectionLabel: 'Methodological notes & traceability',
    copyQueryBtn: 'Copy Query',
    copiedLabel: 'Copied!',
    openOnPubMedBtn: 'Open in PubMed',
    pubmedUrlTooLongWarning: 'Query too long for a direct PubMed URL (> 3,800 encoded chars): use "Copy Query" and paste it directly into PubMed.',
    saveBtn: 'Save',
    savedBtn: 'Saved',
    pharmaDrawerTitle: 'INNs marketed in France (ANSM/BDPM)',
    pharmaCytokineDrawerTitle: 'Inhibitors of this target (L04AC) marketed in France',
    pharmaAtc4DrawerTitle: 'INNs in subclass {label} ({atc4})',
    pharmaFranceScopeBannerTitle: 'France market scope only (ANSM / BDPM)',
    pharmaFranceScopeBannerHint: 'For an international review, enable non-France INNs (WHO ATC) below or check molecules not marketed in France.',
    pharmaIntlScopeBannerTitle: 'Extended scope: France (ANSM/BDPM) + International (WHO ATC)',
    pharmaIncludeInternationalToggle: 'Include non-France INNs (WHO ATC) ({count})',
    pharmaOutsideFranceBadge: 'Outside FR market',
    pharmaExcludedSuperclassNotice: 'Class too broad ({label}, > 35 INNs — {count} INNs found): narrow to a therapeutic subclass to enable INN expansion.',
    pharmaExcludedCuratedSuperclassNotice: 'Class too broad or heterogeneous ({label}): narrow to a therapeutic subclass to enable INN expansion.',
    pharmaSelectedSummary: '{selected} / {total} selected',
    pharmaSelectAllBtn: 'Select all',
    pharmaClearAllBtn: 'Clear all',
    pharmaCombinationOnlyBadge: 'Combination only',
    pharmaAlreadyInAxisBadge: 'Already in axis',
    pharmaCustomBadge: 'Outside France',
    pharmaCustomInputPlaceholder: 'Add an INN outside France (English, e.g. edoxaban)...',
    pharmaCustomAddBtn: '+ Add',
    pharmaSnapshotTraceBadge: 'ANSM/BDPM · {month}',
    pharmaSnapshotTraceIntlBadge: 'ANSM/BDPM + WHO ATC · {month}',
    pharmaSnapshotStaleWarning: 'ANSM/BDPM snapshot is older than 90 days ({month}) — check recent approvals.',
    pharmaScopeHint: 'Injected as exact free-text [tiab] terms (no * truncation) inside the class OR block.',
    pubmedCountStaleBadge: 'Count out of date',
    pubmedRecountingBeforeStep3: 'Recalculating PubMed...',
    pubmedRecountRequiredForStep3: 'PubMed volume could not be recalculated for the modified query. Recalculate the volume before proceeding to study screening.',
    pubmedRecountRequiredForAudit: 'PubMed volume must be recalculated for the modified query before re-running the AI audit.',
    confirmRecalculateResetScreening: 'Recalculating the modified PubMed query will reset the {count} loaded/screened record(s) (Steps 3–4) and associated risk-of-bias evaluations. Continue?',
    step3BlockedRecountHint: 'PubMed query modified: recalculate PubMed volume before proceeding to study screening.',
    refineDefaultChangesSummary: 'Adjustment of active axes or search settings',
    rerunAiAuditBtn: 'Re-run AI audit',
    rerunningAiAuditBtn: 'Running AI audit...',
    aiAuditStaleHint: 'Query modified since the last AI qualitative audit.',
    deterministicPressOnlyModel: 'Deterministic PRESS checks (Manual AI audit)',
    benchmarkTitle: 'Check known articles presence (benchmark PMIDs)',
    benchmarkHelper: 'Optional: enter the PMIDs of 2 or 3 key articles you already know to verify that your equation retrieves them.',
    benchmarkPlaceholder: 'Paste reference PMIDs separated by commas or spaces...',
    benchmarkVerifyBtn: 'Check coverage',
    benchmarkCoverageSummary: 'Coverage: {found} / {total} benchmark PMIDs found in sample ({pct}%)',
    benchmarkFoundLabel: '✓ Found:',
    benchmarkMissingLabel: '⚠ Not present in loaded sample:',
    backToStep1: 'Edit PICO Framing',
    goToStep3: 'Proceed to Study Screening'
  },
  step3: {
    badge: 'Step 3 of 4 · Study selection',
    title: 'Title and abstract screening',
    subtitle: 'Records without an abstract are automatically retained for full-text review per Cochrane guidance.',
    filterAll: 'All',
    filterIncluded: 'Included',
    filterMaybe: 'Maybe',
    filterExcluded: 'Excluded',
    filterPending: 'Pending',
    searchPlaceholder: 'Filter by title, author, PMID, DOI or ID...',
    runAiScreeningBtn: 'Run AI pre-screening',
    runAiNext50Btn: 'Pre-screen next {n} pending records',
    runAiAllPendingBtn: 'Pre-screen all ({n})',
    confirmAllTitle: 'Run AI pre-screening on all {n} pending records?',
    confirmAllApplyBtn: 'Confirm run',
    confirmAllCancelBtn: 'Cancel',
    stopScreeningBtn: 'Stop',
    screenedProgressUnit: 'screened',
    allScreenedBadge: 'All records screened',
    importedFilesSingular: '{n} imported file',
    importedFilesPlural: '{n} imported files',
    rayyanGroupTitle: 'Rayyan / Zotero interoperability',
    exportRayyanRisBtn: 'Export .ris',
    exportRayyanCsvBtn: 'Export .csv',
    partialSuffix: '(partial)',
    importRayyanBtn: 'Import decisions',
    includeAiNotesLabel: 'Include AI notes in Rayyan',
    partialPreviewBanner: 'PubMed import limited to {loaded} / {total} records. For an exhaustive PRISMA export, refine your query in Step 2 or import a PubMed.gov export (.nbib / .csv).',
    openOnPubMedBtn: 'Open on PubMed.gov',
    copyQueryBtn: 'Copy query',
    copiedLabel: 'Copied!',
    loadingCorpusLabel: 'Loading PubMed: {current} / {total} records...',
    retryLoadBtn: 'Retry loading',
    expandPageAbstractsBtn: 'Expand page abstracts',
    collapsePageAbstractsBtn: 'Collapse page abstracts',
    paginationPrev: 'Previous',
    paginationNext: 'Next',
    paginationPageLabel: 'Page',
    paginationOfLabel: 'of',
    statusIncludedBadge: 'Included',
    statusMaybeBadge: 'Maybe (Full-text)',
    statusExcludedBadge: 'Excluded',
    evaluatorRayyan: 'Rayyan (Dual review)',
    evaluatorManual: 'Human reviewer',
    evaluatorLocalGuardrail: 'Cochrane guardrail (local)',
    exclusionReasonPrefix: 'Reason: ',
    clinicalNotePrefix: 'Clinical note: ',
    exclusionReasons: [
      'Out-of-scope population',
      'Non-eligible intervention / exposure',
      'Non-eligible comparator',
      'Target outcome not reported',
      'Study design or publication type outside protocol scope',
      'Preclinical model (animal or in vitro)',
      'Other exclusion reason'
    ],
    noAbstractFallback: 'No abstract available for this record.',
    manualNoteIncluded: 'Manually included by reviewer.',
    manualNoteMaybe: 'Manually marked for full-text check.',
    manualNoteExcluded: 'Manually excluded by reviewer.',
    manualNoteExcludedPrefix: 'Manually excluded: ',
    rayyanImportEmpty: 'No RAYYAN-INCLUSION decision found in this file. Please ensure it is a valid Rayyan export (.csv or .ris).',
    rayyanImportSuccess: 'Successfully imported {n} dual-review decision(s) from Rayyan.',
    btnInclude: 'Include',
    btnMaybe: 'Maybe',
    btnExclude: 'Exclude',
    showAbstract: 'Read abstract',
    hideAbstract: 'Hide abstract',
    cochranePrecautionNote: 'AI acts as a preparatory co-screener: final inclusion relies on independent human full-text review.',
    backToStep2: 'Back to Equations',
    goToStep4: 'Open PRISMA Flowchart, Bias & Matrix',
    multiBaseImportTitle: 'Multi-database import (.ris Cochrane / Embase)',
    multiBaseImportBtn: 'Import .ris',
    multiBaseImportHint: 'Cochrane Reviews, CENTRAL or Embase (automatic merge deduplication)',
    multiBaseImportEmpty: 'No valid RIS records found in {file}.',
    multiBaseImportDuplicate: 'File already imported in this corpus (no duplicates added).',
    multiBaseImportSuccess: 'Latest import ({source}): {added} new record(s) added and {merged} duplicate(s) merged.',
    importFileTooLargeError: 'File "{file}" ({size} MB) exceeds the maximum allowed size of {max} MB.',
    screeningBatchErrorFallback: 'AI screening error.',
    screeningBatchPartialPending: '{n} record(s) remained pending — other batches were saved.',
    sourceAllLabel: 'All sources',
    sourcePubmedLabel: 'PubMed',
    sourceEmbaseLabel: 'Embase',
    sourceCochraneReviewsLabel: 'Cochrane Reviews',
    sourceCochraneCentralLabel: 'CENTRAL',
    sourceOtherRisLabel: 'RIS',
    trialRegistryFilterLabel: 'Trial registries',
    trialRegistryBadge: 'Trial registry',
    trialRegistryAuthorsFallback: 'Trial registry record (protocol)',
    dedupDuplicateSingular: 'duplicate removed (total)',
    dedupDuplicatePlural: 'duplicates removed (total)',
    dedupSummaryBanner: '{total} identified → {dups} → {unique} unique',
    dedupSummaryPartialBanner: '{loaded} loaded of {total} identified → {dups} → {unique} unique',
    retryFailedScreeningBtn: 'Retry {n} failed records',
    abstractMissingBadge: 'No abstract',
    abstractShortBadge: 'Short abstract',
    abstractTruncatedBadge: 'Truncated (>3,000 chars)',
    maybeSubAll: 'All',
    maybeSubAiUncertainty: 'AI uncertainty',
    maybeSubProtocolsRegistries: 'Protocols & registries',
    maybeSubConference: 'Conference',
    maybeSubNoAbstract: 'No abstract'
  },
  step4: {
    badge: 'Step 4 of 4 · Synthesis, bias and thesis export',
    title: 'PRISMA 2020 synthesis and export',
    subtitle: 'Review the PRISMA flowchart, pre-assess methodological bias, consolidate the synthesis matrix and export your Methods section.',
    tabFlowchart: '1. PRISMA 2020 flowchart',
    tabRob2: '2. Risk of bias',
    tabMatrix: '3. Synthesis matrix',
    tabReport: '4. Methods section',
    scopeLabel: 'Scope:',
    scopeIncludedOnly: 'Included studies only',
    scopeIncludedAndMaybe: 'Included + Maybe',
    statusIncludedShort: 'Included',
    statusMaybeShort: 'Maybe',
    emptyScopeTitle: 'No studies retained in this scope',
    emptyScopeDesc: 'Screen records as "Include" or "Maybe" in Step 3 first to populate the risk of bias table and synthesis matrix.',
    emptyScopeGoStep3Btn: 'Back to Step 3 (Screening)',
    phase1Tag: '1. Identification',
    phase1Title: 'Records identified from databases',
    phase1PubmedLabel: 'PubMed/MEDLINE',
    phase1PubmedPartialDetail: '{loaded} loaded in preview',
    phase1UnloadedNote: '{unloaded} PubMed records not loaded in preview',
    phase1OtherLabel: 'Other databases',
    phase1EmbaseLabel: 'Embase',
    phase1CochraneReviewsLabel: 'Cochrane Reviews',
    phase1CochraneCentralLabel: 'Cochrane CENTRAL',
    phase1RegistersLabel: 'Trial registers included',
    phase1DedupTag: 'Multi-database deduplication',
    phase1DedupTitle: 'Duplicates removed before screening',
    phase1DedupUniqueNote: '{n} unique records ready for screening',
    phase1DedupPartialNote: '{loaded} loaded of {total} identified → {dups} → {unique} unique ({unloaded} PubMed records not loaded)',
    robRegistryNaNote: 'Trial registry record without published results (outside RoB checklist).',
    designRegistryTag: 'Trial Registry / Protocol',
    phase2Tag: '2. Screening',
    phase2Title: 'Records screened on title and abstract',
    phase2PendingNote: '{n} pending',
    phase2CappedNote: 'PubMed preview: {loaded} / {total} records loaded ({unloaded} not loaded)',
    phase2ExcludedTag: 'Title/abstract exclusions',
    phase2ExcludedTitle: 'Records excluded',
    phase2OtherReasons: '+ {count} other reasons ({records} records)',
    phase3Tag: '3. Eligibility (full text)',
    phase3Title: 'Reports sought for full-text assessment',
    phase3Breakdown: 'Included ({included}) + Maybe ({maybe})',
    phase3PendingTag: 'Pending full-text verification',
    phase3PendingTitle: 'Records marked "Maybe"',
    phase4Tag: '4. Retained after title/abstract screening',
    phase4Title: 'Included after title/abstract screening (pending final full-text validation)',
    robTitle: 'Risk of bias pre-assessment',
    robSubtitle: 'D1–D5 serve as harmonized abstract-level pre-indicators prior to final full-text appraisal. Click any cell to adjust manually.',
    robDisclaimer: 'Indicative pre-screening on title and abstract — definitive appraisal (RoB 2 / ROBINS-I / AMSTAR 2) requires full-text reading.',
    robRunNext20Btn: 'Pre-assess next {n} studies',
    robRunAllBtn: 'Pre-assess all ({n})',
    robStopBtn: 'Stop',
    robConfirmAllTitle: 'Confirm AI pre-assessment for all {n} unassessed eligible studies?',
    robConfirmApplyBtn: 'Run ({n})',
    robConfirmCancelBtn: 'Cancel',
    robProgressLabel: 'Pre-assessing methodological bias ({current} / {total})…',
    robDoneFeedback: 'Bias pre-assessment completed for {n} study(ies) (existing appraisals preserved).',
    robPartialFeedback: 'Bias pre-assessment completed for {n} study(ies) ({failed} isolated batch(es) skipped — re-run to complete).',
    robFailedFeedback: 'Unable to pre-assess risk of bias for this batch. Check your connection or try again.',
    robStoppedFeedback: 'Bias pre-assessment stopped ({n} study(ies) saved).',
    robAssessedProgress: '{assessed} / {eligible} assessed',
    robAllAssessedBadge: 'All eligible studies have been pre-assessed',
    robColStudy: 'Study & tool',
    robColD1: 'D1 · Selection / Randomization',
    robColD2: 'D2 · Deviations / Blinding',
    robColD3: 'D3 · Missing data',
    robColD4: 'D4 · Outcome measurement',
    robColD5: 'D5 · Reported result',
    robColOverall: 'Overall bias',
    robLevelLow: 'Low',
    robLevelModerate: 'Moderate',
    robLevelHigh: 'High',
    robLevelUnassessed: 'Unassessed',
    robLevelNa: 'Not applicable (N/A)',
    robNaNote: 'Format outside bias appraisal checklists (narrative review, guideline or other).',
    robReviewNaNote: 'Systematic review / meta-analysis: outside RoB 2 checklist — appraisal required via AMSTAR 2 on full text.',
    robManualJustification: 'Appraisal manually adjusted by reviewer.',
    robManualEvaluator: 'Manual',
    designRctTag: 'RCT (RoB 2)',
    designReviewTag: 'Syst. review (AMSTAR 2)',
    designObsTag: 'Obs. (ROBINS-I / JBI)',
    designOtherTag: 'Other (N/A)',
    downloadSvgBtn: 'Download SVG',
    downloadPngHdBtn: 'Download PNG (HD)',
    robSourceAbstractBadge: 'Abstract only (indicative)',
    robSourceFulltextPdfBadge: 'Full-text PDF',
    robSourceFulltextPmcBadge: 'PMC XML OA',
    robSourceManualBadge: 'Manual appraisal',
    robImageTableWarnBadge: '{n} image table(s) · PDF advised',
    robExportSectionLabel: 'RoB exports:',
    robExportFullTextOnlyToggle: 'Full-text only',
    robExportRobvisCsvBtn: 'robvis CSV',
    robExportTrafficLightLabel: 'Traffic-light',
    robExportSummaryLabel: 'RoB summary',
    pdfDropzoneTitle: 'Analyze full-text PDFs (Deterministic RoB + Quantitative matrix)',
    pdfDropzonePrivacyNote: 'The PDF file is read locally in your browser and is never stored on our servers; the extracted text (up to 60,000 characters) is sent to the OpenAI API using your personal key for risk-of-bias appraisal and matrix extraction.',
    pdfDropzoneBtn: 'Drop or choose PDFs',
    pdfDropzoneExtractingLabel: 'Extracting PDF text locally…',
    pdfQueueMatchedLabel: 'Matched',
    pdfQueueUnmatchedLabel: 'Needs manual match',
    pdfQueueRejectedLabel: 'Rejected / scanned',
    pdfQueueSelectStudyPlaceholder: 'Select matching study…',
    pdfQueueRemoveBtn: 'Remove',
    pdfQueueClearAllBtn: 'Clear queue',
    pdfQueueAnalyzeBtn: 'Analyze {n} matched PDF(s) (RoB + Matrix)',
    pdfQueueForceReanalyzeLabel: 'Force re-analysis',
    pdfQueueForceReanalyzeHint: 'By default, an already-analyzed PDF (same SHA-256 hash) is reused with 0 AI tokens.',
    pdfQueueConfirmManyTitle: 'Confirm full-text analysis (RoB + Matrix) for {n} PDFs?',
    pdfQueueConfirmManyApply: 'Confirm ({n} PDFs)',
    pdfQueueStopBtn: 'Stop',
    pdfQueueProgressLabel: 'Full-text analysis ({current} / {total}): {title}',
    pdfMatchMethodDoi: 'Exact DOI',
    pdfMatchMethodPmid: 'Exact PMID',
    pdfMatchMethodTitle: 'Title + Year',
    pdfMatchMethodManual: 'Manual',
    pdfAnalysisDoneFeedback: 'Full-text analysis completed for {n} study(ies).',
    pdfAnalysisPartialFeedback: 'Full-text analysis completed for {n} study(ies) ({robErr} RoB error(s), {matErr} matrix error(s)).',
    pdfAnalysisStoppedFeedback: 'Full-text analysis stopped ({n} study(ies) saved).',
    pmcAnalyzeBtn: 'Analyze {n} PMC Open Access',
    pmcCheckAndAnalyzeBtn: 'Check & analyze PMC Open Access',
    pmcResolvingIdsLabel: 'Resolving PMC Open Access IDs…',
    pmcDownloadingLabel: 'Downloading PMC XML ({pmcid})…',
    pmcAnalysisDoneFeedback: 'PMC Open Access analysis completed for {n} study(ies).',
    pmcAnalysisWithUnavailableFeedback: 'PMC analysis completed for {n} study(ies) ({unavail} unavailable in XML — upload PDF instead).',
    pmcAnalysisWithNetworkErrorsFeedback: 'PMC analysis completed for {n} study(ies) ({netErr} network/NCBI error(s){unavailSuffix}) — retry or upload the missing PDFs.',
    pmcUnavailableSuffix: ', {unavail} unavailable in XML',
    pmcAllUnavailableFeedback: '{n} PMC article(s) unavailable in XML (publisher embargo) — please upload the PDFs.',
    pmcAllNetworkErrorFeedback: 'Unable to retrieve PMC full texts ({netErr} network / NCBI 429 rate-limit or timeout error(s){unavailSuffix}). Retry in a few seconds or upload your PDFs.',
    pmcAllAlreadyPdfFeedback: '{n} study(ies) already appraised on full-text PDF (check "Force re-analysis" to rerun).',
    pmcNoneFoundFeedback: 'No PMC Open Access ID found for this cohort — please upload PDFs.',
    pmcDrawerBadge: 'PMC XML Open Access',
    pmcDrawerImageTableWarn: '{n} image-only table(s) could not be extracted from XML — upload the PDF if detailed table values are needed.',
    robRowImportPdfBtn: 'PDF',
    robRowDetailsBtn: 'SQ details & quotes',
    robRowHideDetailsBtn: 'Hide SQ',
    robRowDoiLink: 'DOI',
    robRowPubMedLink: 'PubMed',
    robSectionRctTitle: 'RoB 2 — Randomized controlled trials (D1–D5 · Effect of assignment ITT)',
    robSectionObsTitle: 'Adapted ROBINS-I checklist — Observational / PECO studies (7 domains · 17 key SQ)',
    robSectionOtherTitle: 'Outside RoB checklists (AMSTAR 2 / Registries / Other · N/A)',
    robinsIColD1: 'D1 · Confounding',
    robinsIColD2: 'D2 · Selection',
    robinsIColD3: 'D3 · Classification',
    robinsIColD4: 'D4 · Deviations',
    robinsIColD5: 'D5 · Missing data',
    robinsIColD6: 'D6 · Outcome meas.',
    robinsIColD7: 'D7 · Reported res.',
    robinsILevelLow: 'Low',
    robinsILevelModerate: 'Moderate',
    robinsILevelSerious: 'Serious',
    robinsILevelCritical: 'Critical',
    robinsILevelNi: 'NI',
    robDrawerToolRob2Label: 'RoB 2 — Effect of assignment (ITT · 22 SQ)',
    robDrawerToolRobinsILabel: 'Adapted ROBINS-I checklist (7 domains · 17 key SQ)',
    robDrawerPagesUnit: 'pages',
    robDrawerTruncatedBadge: 'Appendix truncated',
    robDrawerMultiConcernsWarn: 'Cochrane alert: ≥ 3 domains rated "Some concerns" (consider High overall risk if cumulative impact lowers confidence).',
    robDrawerComputedLabel: 'Computed:',
    robDrawerOverriddenBadge: 'Manually overridden',
    robDrawerResetOverrideBtn: 'Reset to Cochrane algorithm',
    robDrawerOverrideLabel: 'Domain override:',
    robDrawerOverrideReasonPlaceholder: 'Short rationale (optional)…',
    robDrawerNoQuote: 'No verbatim quote extracted for this question.',
    robDrawerPageBadge: 'p. {p}',
    robDrawerJustificationTitle: 'Methodological synthesis:',
    robDrawerSqLegend: 'Y: Yes · PY: Probably yes · PN: Probably no · N: No · NI: No information',
    robSqLabelY: 'Yes',
    robSqLabelPY: 'Probably yes',
    robSqLabelPN: 'Probably no',
    robSqLabelN: 'No',
    robSqLabelNI: 'No information',
    robPreviewToggleShow: 'Show RoB chart preview',
    robPreviewToggleHide: 'Hide RoB chart preview',
    matrixColExtracted: 'Extracted clinical data (Full-text)',
    matrixImportPdfHint: 'Import the PDF in the Risk of Bias tab to extract quantitative clinical data.',
    matrixFieldSampleSize: 'Sample size (N)',
    matrixFieldPopulation: 'Population / Setting',
    matrixFieldIntervention: 'Intervention',
    matrixFieldComparator: 'Comparator',
    matrixFieldFollowUp: 'Follow-up',
    matrixFieldPrimaryOutcome: 'Primary outcome',
    matrixFieldAdverseEvents: 'Adverse events',
    matrixFieldFunding: 'Funding / COI',
    matrixTitle: 'Study synthesis matrix',
    matrixSubtitle: 'Per-study consolidated table (reference, study design, title/abstract synthesis and risk of bias).',
    matrixColStudy: 'Study (Author, Year, Journal, Reference)',
    matrixColDesignStatus: 'Study design & status',
    matrixColSummary: 'Title/abstract synthesis',
    matrixColRob: 'Risk of bias',
    exportXlsxBtn: 'Export Excel (.xlsx)',
    exportDocxBtn: 'Export to Word (.docx)',
    exportingDocxBtn: 'Generating Word…',
    runRobBatchBtn: 'Pre-assess bias in batches (AI)',
    reportTitle: 'Methods section and PRISMA 2020 summary',
    reportMatrixSectionTitle: 'Preview of the synthesis matrix attached to export',
    reportMatrixExportNote: 'The complete table of included studies is automatically appended (landscape format) when downloading Word (.docx) or copying.',
    reportMatrixMoreRows: '+ {n} more study(ies) included in the full Word export (.docx)',
    reportMatrixOpenTabBtn: 'Open full matrix',
    reportMatrixEmptyNote: 'No studies retained in the current scope (no table attached).',
    reportMatrixMarkdownHeading: '## INCLUDED STUDIES SYNTHESIS MATRIX',
    copyReportBtn: 'Copy section',
    downloadReportBtn: 'Download Word (.docx)',
    backToStep3: 'Back to study selection'
  },
  settingsModal: {
    title: 'Settings and API',
    subtitle: 'Configure your OpenAI API key and medical database credentials.',
    checkingStatus: 'Checking connection…',
    testingStatus: 'Testing connection…',
    testConnectionBtn: 'Test',
    testingConnectionBtn: 'Testing…',
    sectionApiAndModels: '1. OpenAI API key',
    apiKeyLabelOpenai: 'OpenAI API key',
    apiKeyPlaceholderOpenai: 'sk-...',
    getApiKeyLink: 'Get API key',
    prepaidNote: 'OpenAI prepaid billing: prepaid credit with no automatic overage charges (e.g. $5 covers ~80–100 full reviews; one session ≈ $0.05).',
    sectionMedicalBases: '2. Medical database access (required)',
    ncbiKeyLabel: 'NCBI PubMed API key (required)',
    ncbiKeyPlaceholder: 'Paste your NCBI key…',
    ncbiKeyHelp: 'Required — guarantees 10 req/s throughput for PubMed search and MeSH resolution.',
    ncbiKeyLink: 'Create NCBI key',
    ncbiTestBtn: 'Test NCBI',
    ncbiTestingBtn: 'Testing…',
    hetopTitle: 'HeTOP / CISMeF account (Rouen University Hospital · required)',
    hetopLink: 'HeTOP portal',
    hetopUsernameLabel: 'HeTOP username',
    hetopUsernamePlaceholder: 'HeTOP username',
    hetopPasswordLabel: 'HeTOP password',
    hetopPasswordPlaceholder: 'Password',
    hetopHelp: 'Required — enables official French-to-English MeSH descriptor resolution via HeTOP.',
    hetopTestBtn: 'Test HeTOP',
    hetopStatusConfigured: 'Credentials saved',
    hetopStatusUnconfigured: 'Not configured',
    vaultSecurityNote: 'Your OpenAI, NCBI PubMed, and HeTOP keys are encrypted server-side (AES-256-GCM) and never re-exposed to the browser.',
    secretStatusConfigured: 'Configured',
    secretStatusUnconfigured: 'Not configured',
    secretUpdatedAt: 'Updated on {date}',
    secretSaveBtn: 'Save',
    secretSavingBtn: 'Saving…',
    secretDeleteBtn: 'Delete',
    secretSavedSuccess: 'Encrypted secret saved on server.',
    secretDeletedSuccess: 'Secret deleted from server vault.',
    secretReplacePlaceholderOpenai: 'Enter a new key to replace (sk-...)…',
    secretReplacePlaceholderNcbi: 'Enter a new NCBI key to replace…',
    footerLocalNote: 'Your OpenAI, NCBI PubMed, and HeTOP keys are encrypted server-side (AES-256-GCM) and never re-exposed to the browser.',
    footerSavedFeedback: 'Settings saved.',
    footerClearedFeedback: 'All API keys and accounts have been cleared.',
    clearKeysBtn: 'Disconnect / Clear keys',
    closeBtn: 'Close',
    saveBtn: 'Save entered keys'
  },
  reviewsDrawer: {
    title: 'My reviews',
    subtitle: 'Account-synced persistence (with browser cache) and portable .json export.',
    reviewTitleLabel: 'Current review title',
    reviewTitlePlaceholder: 'e.g., SGLT2i in chronic heart failure…',
    saveCurrentBtn: 'Save current review',
    updateCurrentBtn: 'Update saved review',
    savedFeedback: 'Review saved and synced to your account.',
    importJsonBtn: 'Import (.json)',
    importSuccessFeedback: 'Review imported and restored successfully.',
    importRenamedFeedback: 'A review with this identifier already existed: the imported review was saved as a new copy without overwriting the original.',
    importInvalidErrorFeedback: 'Invalid or corrupted JSON review file.',
    importReadErrorFeedback: 'Unable to read the selected file.',
    importFileTooLargeError: 'File "{file}" ({size} MB) exceeds the maximum allowed size of {max} MB.',
    newReviewBtn: 'New review',
    confirmNewReviewText: 'Reset the current session to start a new review?',
    confirmNewReviewApply: 'Reset',
    confirmNewReviewCancel: 'Cancel',
    savedListTitle: 'Saved reviews',
    emptyTitle: 'No saved reviews yet',
    emptyDesc: 'Save your current review to resume it later or export it as a portable .json file.',
    activeBadge: 'Active',
    stepBadge: 'Step {step}/4',
    statsSummary: '{hits} records · {screened} screened · {rob} bias',
    resumeBtn: 'Resume',
    resumingBtn: 'Loading…',
    exportJsonBtn: 'Export (.json)',
    deleteBtn: 'Delete',
    confirmDeleteBtn: 'Confirm',
    cancelDeleteBtn: 'Cancel',
    quotaExceededError: 'Local browser storage quota exceeded. Export this review as .json or delete an older saved review.',
    saveErrorFeedback: 'Unable to save this review right now. Please export it as .json as a backup.',
    deleteErrorFeedback: 'Unable to delete this review right now.',
    newReviewErrorFeedback: 'Unable to reset the active draft.',
    loadReviewErrorFeedback: 'Unable to load this review from the server or local cache. Check your connection and try again.',
    exportReviewErrorFeedback: 'Unable to retrieve the full review content for .json export. Check your connection and try again.',
    exportCurrentJsonBtn: 'Export current review (.json)',
    unsavedDraftBannerTitle: 'Unsaved changes in active draft',
    unsavedDraftBannerDesc: 'Your recent work is synced in the active draft, but not yet saved into this named review.',
    openUpToDateBadge: 'Open · Up to date',
    updateCardBtn: 'Update',
    reloadSavedBtn: 'Reload saved',
    confirmReloadActiveText: 'Discard unsaved draft changes and reload the last saved version of this review?',
    confirmSwitchReviewText: 'The active draft has unsaved changes for the current review. Loading another review will replace them.',
    confirmSaveFirstBtn: 'Update first',
    confirmReloadAnywayBtn: 'Reload anyway',
    confirmOpenWithoutSavingBtn: 'Open without saving'
  },
  prerequisitesModal: {
    title: 'Initial setup · MeSHcraft Studio',
    subtitle: 'Your OpenAI, NCBI PubMed, and HeTOP keys are encrypted server-side (AES-256-GCM) and are never re-exposed to the browser.',
    guideBannerTitle: 'Need help?',
    guideBannerDesc: 'Follow the step-by-step visual guide to set up your 3 credentials.',
    guidePdfLabel: 'First-time setup guide (PDF)',
    guidePdfShortLabel: 'Setup guide',
    badgeRequired: 'Required',
    badgeOptional: 'Optional',
    aiBlockTitle: '1. OpenAI API key',
    aiKeyLabelOpenai: 'OpenAI API key',
    aiKeyPlaceholderOpenai: 'sk-...',
    aiPortalOpenai: 'Get OpenAI key',
    prepaidNote: 'OpenAI prepaid billing: prepaid credit with no automatic overage charges (e.g. $5 covers ~80–100 full reviews; one session ≈ $0.05).',
    testAiBtn: 'Test connection',
    testingAiBtn: 'Testing…',
    aiStatusReadyHint: 'OpenAI key entered — click "Test connection" to verify or enter the studio directly.',
    aiStatusMissingHint: 'Enter a valid OpenAI API key (sk-...) to continue.',
    ncbiBlockTitle: '2. NCBI PubMed API key',
    ncbiPlaceholder: 'NCBI Entrez API key…',
    ncbiPortalLink: 'Create free NCBI key',
    ncbiHelp: 'Required — raises PubMed / MeSH throughput limit to 10 req/s.',
    ncbiTestBtn: 'Test NCBI',
    ncbiTestingBtn: 'Testing…',
    ncbiStatusConfigured: '10 req/s enabled',
    hetopBlockTitle: '3. HeTOP / CISMeF credentials',
    hetopUsernameLabel: 'HeTOP username',
    hetopUsernamePlaceholder: 'HeTOP username',
    hetopPasswordLabel: 'HeTOP password',
    hetopPasswordPlaceholder: 'Password',
    hetopHelp: 'Required — enables official French CISMeF mapping to MeSH descriptors.',
    hetopPortalLink: 'HeTOP portal',
    hetopTestBtn: 'Test HeTOP',
    hetopTestingBtn: 'Testing…',
    hetopStatusConfigured: 'Credentials saved',
    statusValidatedBadge: 'Validated',
    statusPendingValidationBadge: 'Needs validation',
    statusMissingBadge: 'Missing',
    statusTestingBadge: 'Testing…',
    openaiCreditNote: 'Key recognized · prepaid balance verified on first AI call',
    validateBtn: 'Validate',
    validatingBtn: 'Validating all 3 keys…',
    validationFailedSummary: 'Validation blocked — fix the failing credentials: {providers}.',
    providerLabelOpenai: 'OpenAI',
    providerLabelNcbi: 'NCBI PubMed',
    providerLabelHetop: 'HeTOP / CISMeF',
    footerHintReady: 'Click "Validate" to save and automatically test all 3 credentials.',
    footerHintMissingAi: 'Provide all 3 required credentials (OpenAI, NCBI PubMed, and HeTOP), then click "Validate".',
    enterStudioBtn: 'Open MeSHcraft Studio'
  },
  prospero: {
    accordionTitle: 'Prepare PROSPERO registration (English protocol & PDF)',
    badgeReady: 'EN draft ready',
    badgeStale: 'Outdated - regenerate',
    badgeDeterministicOnly: 'Deterministic + PDF ready',
    prospectiveWarningTitle: 'Prospective registration alert (screening or RoB already started)',
    prospectiveWarningBody: 'PROSPERO forbids registration once data extraction has started. Report the exact real stage as of today in Section 10 and register before any extraction.',
    openProsperoBtn: 'Open PROSPERO (prior check)',
    copyAntecedentBtn: 'Copy P + I',
    downloadPdfBtn: 'Download Search Strategy PDF',
    downloadingPdfBtn: 'Generating PDF…',
    generateAiBtn: 'Generate English draft (AI)',
    regenerateAiBtn: 'Regenerate English draft (AI)',
    generatingAiBtn: 'Translating & structuring EN…',
    exportDocxBtn: 'Export Word guide (.docx)',
    exportingDocxBtn: 'Generating Word…',
    missingApiKeyWarning: 'OpenAI API key not configured: the Search Strategy PDF and deterministic sections remain 100% available; add your key in API Settings to generate the AI English draft.',
    staleDraftNotice: 'PICO inputs or equations changed since this English draft was generated: consider regenerating it.',
    copyBtn: 'Copy',
    copiedBtn: 'Copied',
    copyListBtn: 'Copy list',
    wordsUnit: 'words',
    aiPendingPlaceholder: 'Click "Generate English draft (AI)" to populate this PROSPERO-compliant English field.',
    optionalEmptyAfterAi: 'No specific entry generated (optional field in PROSPERO)',
    contextAdjustmentHint: 'Default with no geographic or healthcare setting restriction - adjust if your review targets a specific context',
    teamInputLabel: 'Team input required',
    sec1Title: '1. Review title and basic details',
    sec2Title: '2. Eligibility criteria',
    sec3Title: '3. Similar reviews',
    sec3RecommendationLabel: 'Recommendation:',
    sec3NeverRefuseNote: 'never tick refusal (publicly displayed on PROSPERO).',
    sec4Title: '4. Timeline of the review',
    sec4Body: '[To be completed by the review team] Actual/planned start date and anticipated completion date.',
    sec5Title: '5. Availability of full protocol',
    sec5Body: '[Team decision - 4 PROSPERO options] No protocol written / Published protocol (DOI) / Upload protocol PDF / Protocol written but not available (5–50 word justification).',
    sec6Title: '6. Searching and screening',
    sec7Title: '7. Data collection process (Risk of Bias)',
    sec7ExtractionNote: '[To be completed by the review team] Specify extracted variables, data form (Excel/REDCap/Covidence), independent verification, and whether IPD will be sought.',
    sec8Title: '8. Outcomes to be analysed',
    sec9Title: '9. Planned data synthesis',
    sec9RecommendationHint: 'Recommended for any systematic review on PROSPERO (selecting "No formal data synthesis" triggers a scoping review warning).',
    sec10Title: '10. Current review stage & Publication',
    sec11Title: '11. Review affiliation, funding and peer review',
    sec11Body: '[To be completed by the review team] ORCID IDs, Guarantor, institutional affiliation, funding sources, and peer review status.',
    sec12Title: '12. Additional information & MeSH Headings',
    sec12CoiNote: '[To be completed by the review team] Conflicts of interest declaration for all review team members.',
    step3CrdLabel: 'PROSPERO ID',
    step3CrdPlaceholder: 'CRD42026...',
    step3CrdFormatHint: 'Expected format: usually starts with "CRD" (non-blocking).'
  },
  footer: {
    leftText: 'MeSHcraft Studio · Evidence-Based Medicine & Systematic Review Platform',
    rightText: 'PRISMA 2020, PRISMA-S & Cochrane Handbook Compliant · Official HeTOP & NCBI Entrez APIs'
  },
  auth: {
    checkingSession: 'Checking your session…',
    loginTitle: 'Restricted to authorized users',
    loginSubtitle: 'Sign in with Google, Microsoft, or ORCID to access MeSHcraft Studio. First-time accounts require explicit administrator approval.',
    restrictedAccessNote: 'Private clinical research workspace — guest access is disabled.',
    continueWithGoogle: 'Continue with Google',
    continueWithMicrosoft: 'Continue with Microsoft',
    continueWithOrcid: 'Continue with ORCID',
    noProvidersConfigured: 'No OAuth provider is configured on this environment. Check GOOGLE_CLIENT_ID/SECRET, MICROSOFT_CLIENT_ID/SECRET, or ORCID_CLIENT_ID/SECRET.',
    loadErrorMessage: 'Unable to reach the authentication server. Check your connection and try again.',
    sessionExpiredBanner: 'Session expired — sign in again to sync your local changes.',
    retryBtn: 'Retry',
    errorProviderConflict: 'An account already exists for this email via another provider ({provider}). Please sign in with that provider.',
    errorUnverifiedEmail: 'Your email address must be verified by your identity provider before accessing this workspace.',
    errorOauthDenied: 'Sign-in was cancelled at the identity provider.',
    errorInvalidState: 'Sign-in session expired or invalid. Please start again.',
    errorGeneric: 'Authentication failed. Please try again.',
    pendingTitle: 'Access request pending approval',
    pendingSubtitle: 'Your account has been registered. An administrator must approve your access before MeSHcraft Studio unlocks.',
    pendingAccountLabel: 'Signed-in account',
    pendingNoteLabel: 'Request context (optional)',
    pendingNotePlaceholder: 'Name, institution, or thesis topic',
    pendingNoteSaveBtn: 'Save',
    pendingNoteSavingBtn: 'Saving…',
    pendingNoteSaved: 'Context saved. Administrators will see it when reviewing your request.',
    pendingNoteError: 'Unable to save your note right now.',
    checkStatusBtn: 'Check status',
    checkingStatusBtn: 'Checking…',
    rejectedTitle: 'Access request declined',
    rejectedSubtitle: 'Your request to access MeSHcraft Studio was not approved by an administrator.',
    revokedTitle: 'Access revoked',
    revokedSubtitle: 'Your access to MeSHcraft Studio has been revoked by an administrator.',
    adminNoteLabel: 'Note',
    signOutBtn: 'Sign out',
    roleAdminBadge: 'Admin',
    adminAccessBtn: 'Access',
    accountMenuItem: 'My account & linked providers',
    accountModalTitle: 'My account',
    accountCloseBtn: 'Close',
    linkedAccountsTitle: 'Linked accounts',
    linkedAccountsSubtitle: 'Link multiple sign-in providers (Google, Microsoft, ORCID) to access your account interchangeably.',
    linkedBadge: 'Linked',
    notLinkedBadge: 'Not linked',
    notConfiguredBadge: 'Not configured',
    linkBtn: 'Link',
    unlinkBtn: 'Unlink',
    unlinkingBtn: 'Unlinking…',
    cannotUnlinkLastHint: 'Cannot unlink your last remaining sign-in method.',
    linkSuccessMsg: 'Your {provider} account has been linked.',
    linkErrorAlreadyLinked: 'This {provider} account is already linked to another MeSHcraft Studio user.',
    linkErrorProviderAlreadyLinked: 'A {provider} account is already linked to your profile.',
    linkErrorSessionMismatch: 'Your session changed or expired during linking. Please try again.',
    linkErrorAuthRequired: 'You must be signed in with an approved account to link a provider.',
    linkErrorOauthDenied: 'Linking with {provider} was cancelled.',
    linkErrorGeneric: 'Unable to link this account right now.',
    unlinkSuccessMsg: '{provider} account unlinked.',
    unlinkErrorGeneric: 'Unable to unlink this provider.',
    noEmailOrcidLabel: 'ORCID account (no email address)'
  },
  sync: {
    synced: 'Synced',
    syncing: 'Syncing…',
    offline: 'Offline (local cache)',
    error: 'Sync error',
    payloadTooLarge: 'Server size limit exceeded',
    retryBtn: 'Retry'
  },
  adminModal: {
    title: 'Access administration',
    subtitle: 'Approve, decline, or revoke user accounts allowed to access MeSHcraft Studio.',
    refreshBtn: 'Refresh',
    tabPending: 'Pending',
    tabApproved: 'Approved',
    tabBlocked: 'Declined / Revoked',
    tabAll: 'All',
    emptyList: 'No accounts in this category.',
    notePlaceholder: 'Optional note (shown to user if declined/revoked)…',
    approveBtn: 'Approve',
    rejectBtn: 'Decline',
    revokeBtn: 'Revoke',
    selfProtectedHint: 'Protected action (current account or root administrator)',
    rootAdminBadge: 'Root admin',
    statusPending: 'Pending',
    statusApproved: 'Approved',
    statusRejected: 'Declined',
    statusRevoked: 'Revoked',
    createdAtPrefix: 'Registered on',
    lastLoginPrefix: 'Last sign-in:',
    lastLoginNever: 'No active session',
    reviewsCountSingular: 'review',
    reviewsCountPlural: 'reviews',
    requestNoteLabel: 'Request context',
    noEmailLabel: 'No email (ORCID)',
    loadError: 'Unable to load the user list.',
    closeBtn: 'Close'
  },
  videoTutorial: {
    modalTitle: 'Video tutorial · MeSHcraft Studio',
    modalSubtitle: 'Complete walkthrough of the 4-step systematic review workflow and account settings (French audio).',
    iframeTitle: 'MeSHcraft Studio video walkthrough (privacy-enhanced YouTube)',
    playAriaLabel: 'Play the MeSHcraft Studio video tutorial',
    facadeTitle: 'MeSHcraft Studio full walkthrough',
    facadeStartHint: '00:00 · Overview',
    privacyFacadeNote: 'Clicking Play loads the privacy-enhanced YouTube player (youtube-nocookie.com).',
    chaptersHeading: 'Video chapters',
    closeBtn: 'Close',
    chapters: {
      presentation: 'Overview',
      step1: 'Step 1 — Clinical question and PICO framing',
      step2: 'Step 2 — MeSH queries and syntax audit',
      step3: 'Step 3 — Screening and Rayyan import',
      step4: 'Step 4 — Synthesis, bias appraisal (RoB 2 / ROBINS-I) and Methods chapter',
      reviews: 'My reviews, cloud sync and JSON export',
      account: 'Account settings, API keys and linked accounts'
    }
  },
  onboarding: {
    stepperAriaLabel: 'Initial onboarding progress',
    stepCounterPrefix: 'Step {n}/3',
    step1Short: 'Overview',
    step2Short: 'API keys',
    step3Short: 'Linked accounts',
    step1Title: 'Welcome to MeSHcraft Studio',
    step1Subtitle: 'Preview the 4-step workflow before configuring your credentials (optional).',
    step1ReturnHint: 'You can reopen this tutorial anytime from your account menu (initials in the top-right corner → Video tutorial).',
    step1FooterHint: 'Optional step: you can proceed directly to API keys setup.',
    step2Title: 'API keys setup',
    step2Subtitle: 'Your OpenAI, NCBI PubMed, and HeTOP keys are encrypted server-side (AES-256-GCM) and never re-exposed to the browser.',
    step2ValidateBtn: 'Validate my 3 credentials',
    step2AllValidatedHint: '3/3 credentials validated · ready for the next step',
    step3Title: 'Link additional sign-in accounts',
    step3Subtitle: 'Optionally add a secondary provider (Google, Microsoft, or ORCID) to make future sign-ins more resilient.',
    step3InfoBanner: 'Optional step: linking additional accounts (Google, Microsoft, ORCID) lets you sign back in later with any of them.',
    step3LinkedSubtitle: 'You can link another provider now or manage linked accounts anytime from your profile menu.',
    backBtn: 'Back',
    nextBtn: 'Next',
    finishBtn: 'Finish and open tool'
  }
};

interface I18nContextValue {
  readonly locale: LocaleCode;
  readonly setLocale: (loc: LocaleCode) => void;
  readonly t: TranslationDictionary;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'fr',
  setLocale: () => {},
  t: frDictionary
});

export function LanguageProvider({ children }: { readonly children: React.ReactNode }) {
  const [locale, setLocale] = useState<LocaleCode>('fr');
  const t = locale === 'en' ? enDictionary : frDictionary;

  return (
    <I18nContext.Provider value={{ locale, setLocale, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useTranslation(): I18nContextValue {
  return useContext(I18nContext);
}

