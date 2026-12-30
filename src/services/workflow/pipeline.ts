import {
  queryPubMedRust as queryPubMedLive,
  evaluatePressIndexDeterministic,
  finalizePressStatus,
  type CritiqueReport,
  type AuditObservationEntry,
  type MeshDescriptorItem,
  type PicoAxisRoleRust
} from '../rustEngineService';
import { resolveStructuredAxisMesh } from '../meshDatabase';
import { MAX_PUBMED_IMPORT_LIMIT } from '../pubmedApi';
import {
  getNormalizedInnExpansionsByClass,
  summarizeInnExpansionsByClass,
  type StructuredAxis,
  type CompiledAxisInventory,
  type ConceptGroup,
  type InnClassExpansionEntry,
  type QueryPatchProposal,
  type PatchApplicationResult
} from '../../types/structuredQuery';
import {
  applyQueryPatchTransaction,
  resolveDirtyGroupsIncrementalWithMetadata
} from '../queryPatchEngine';
import { isOpenAiSecretConfigured } from '../secretsService';
import {
  aiExtractClinicalPico,
  aiNormalizePicoConcepts,
  aiAuditAndCritiqueQuery,
  DEFAULT_REASONING_MODEL,
  appendCumulativeAuditHistory,
  getAiConfig,
  getActiveProviderLabel,
  mapErrorToUserMessage,
  sanitizePicoConcept,
  stripInlineExclusionClauses,
  inferDeterministicAxisQualification,
  stripIatrogenicTermsFromOutcome,
  type AxisMeshResolutionSummary,
  type PreviousAuditContext,
  type PostCommitAuditSummary,
  type AuditIterationHistoryEntry,
  type ClinicalPicoExtractionResult,
  type NormalizedPicoConceptsMap
} from '../localAiService';
import {
  normalizeToRustAxisRole,
  computePicoGenerationFingerprint,
  isMappedBlockActive,
  computeRefinementStateFingerprint,
  type PicoInputs,
  type PipelineSettings,
  type MappedBlock,
  type PipelineExecutionResult
} from './shared';
import {
  deduplicateInterventionComparatorCollisions,
  deduplicatePopulationOutcomeMeshOverlap,
  buildQuerySyntax
} from './queryCompiler';
import {
  resolveAllPharmaClassesByGroupIdFromBlocks,
  reconcileMappedBlocksWithPharmaIndex
} from './editorialGuards';

export async function parseClinicalAbstractNLP(rawText: string): Promise<ClinicalPicoExtractionResult> {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new Error("Veuillez saisir une question clinique ou un résumé avant de lancer l'extraction IA.");
  }

  if (!isOpenAiSecretConfigured()) {
    throw new Error(
      "Une clé API OpenAI est requise pour la structuration automatique. Ouvrez les Paramètres pour configurer votre clé."
    );
  }

  return await aiExtractClinicalPico(trimmed);
}

export async function runMultiAgentPipeline(
  picoInputs: PicoInputs,
  settings: PipelineSettings,
  onStepProgress?: (stepId: number, status: string, message: string) => void
): Promise<PipelineExecutionResult> {
  onStepProgress?.(1, 'running', "Structuration des axes PICO & critères d'exclusion...");
  await new Promise((r) => setTimeout(r, 80));

  const activeBlocks = settings.activePico || { p: true, i: true, c: true, o: true, not: true };
  const activeConcepts: Array<{ type: 'P' | 'I' | 'C' | 'O' | 'NOT'; label: string; text: string }> = [];

  if (activeBlocks.p && picoInputs.p?.trim()) {
    activeConcepts.push({
      type: 'P',
      label: 'Population',
      text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.p))
    });
  }
  if (activeBlocks.i && picoInputs.i?.trim()) {
    activeConcepts.push({
      type: 'I',
      label: 'Intervention',
      text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.i))
    });
  }
  if (activeBlocks.c && picoInputs.c?.trim()) {
    activeConcepts.push({
      type: 'C',
      label: 'Comparaison',
      text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.c))
    });
  }
  if (activeBlocks.o && picoInputs.o?.trim()) {
    const cleanOutcome = stripIatrogenicTermsFromOutcome(
      stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.o))
    );
    if (cleanOutcome) {
      activeConcepts.push({ type: 'O', label: 'Outcome', text: cleanOutcome });
    }
  }
  if (activeBlocks.not && picoInputs.not?.trim()) {
    activeConcepts.push({ type: 'NOT', label: 'Exclusion', text: sanitizePicoConcept(picoInputs.not) });
  }

  // COURT-CIRCUIT STRICT (Hard Drop) :
  // 1. Tout axe qualifié en `passive_comparator` ("Absence d'exposition", "Placebo", "Soins courants") est éliminé avant tout appel NLM/HeTOP.
  // 2. Tout axe qualifié en `demographic_unrestricted` ("Adultes en soins primaires", "Population générale") est éliminé dès lors qu'au moins un axe clinique (I ou O) est présent.
  let droppedComparatorReason: 'passive_comparator' | 'unresolved_mesh' | undefined;
  const hasSpecificClinicalAxis = activeConcepts.some((c) => c.type === 'I' || c.type === 'O');
  const filteredConcepts = activeConcepts.filter((item) => {
    const qual = inferDeterministicAxisQualification(item.type, item.text);
    if (qual.axisRole === 'passive_comparator') {
      if (item.type === 'C') {
        droppedComparatorReason = 'passive_comparator';
      }
      return false;
    }
    if (qual.axisRole === 'demographic_unrestricted' && hasSpecificClinicalAxis) {
      return false;
    }
    return true;
  });

  const coreConcepts = filteredConcepts.filter((c) => c.type !== 'NOT');
  if (coreConcepts.length === 0) {
    onStepProgress?.(1, 'error', "0 axe PICO actif. Renseignez au moins la Population (P) ou l'Intervention (I).");
      const critiqueReport: CritiqueReport = {
        score: 0,
        pressStatus: 'revision_required',
        pressAlertCount: 1,
        observations: ["🔴 Aucun axe PICO n'est actif. L'audit nécessite au moins un axe Population ou Intervention renseigné."],
        recommendations: ['Renseignez vos termes cliniques (Population ou Intervention) et vérifiez que leurs cases sont cochées.']
      };
      return {
        pubmedQuery: '',
        embaseQuery: '',
        cochraneQuery: '',
        mappedBlocks: [],
        structuredAxes: [],
        compiledInventory: [],
        liveResult: { count: 0, queryTranslation: '', articles: [], error: 'Aucun concept clinique PICO actif sélectionné.' },
        usedFallback: false,
        critiqueReport
      };
  }

  onStepProgress?.(
    1,
    'completed',
    `${filteredConcepts.length} axe(s) structuré(s) (dont ${filteredConcepts.filter((c) => c.type === 'NOT').length} exclusion).`
  );

  onStepProgress?.(2, 'running', 'Normalisation des concepts biomédicaux & vérification officielle HeTOP / NCBI MeSH...');

  // Normalisation LLM en concepts atomiques { conceptFr, conceptEn, synonymsTiab } pour tout axe sans concepts déjà normalisés
  const axesNeedingNormalization: Array<{ readonly key: 'p' | 'i' | 'c' | 'o' | 'not'; readonly text: string }> = [];
  for (const item of filteredConcepts) {
    const qualification = inferDeterministicAxisQualification(item.type, item.text);
    if (
      qualification.axisRole === 'passive_comparator' ||
      (qualification.axisRole === 'demographic_unrestricted' && hasSpecificClinicalAxis)
    ) {
      continue;
    }
    const axisKey = item.type.toLowerCase() as 'p' | 'i' | 'c' | 'o' | 'not';
    const existingAtomics = settings.qualifications?.[axisKey]?.atomicConcepts;
    if (!existingAtomics || existingAtomics.length === 0) {
      const queryTarget =
        item.type === 'O' && qualification.coreClinicalConcept
          ? qualification.coreClinicalConcept
          : item.text;
      axesNeedingNormalization.push({ key: axisKey, text: queryTarget });
    }
  }

  let normalizedConceptsMap: NormalizedPicoConceptsMap = {};
  if (axesNeedingNormalization.length > 0) {
    normalizedConceptsMap = await aiNormalizePicoConcepts(axesNeedingNormalization);
  }

  const mappedBlocks: MappedBlock[] = [];
  for (const item of filteredConcepts) {
    const qualification = inferDeterministicAxisQualification(item.type, item.text);
    if (
      qualification.axisRole === 'passive_comparator' ||
      (qualification.axisRole === 'demographic_unrestricted' && hasSpecificClinicalAxis)
    ) {
      continue;
    }

    const queryTarget =
      item.type === 'O' && qualification.coreClinicalConcept
        ? qualification.coreClinicalConcept
        : item.text;

    const axisKey = item.type.toLowerCase() as 'p' | 'i' | 'c' | 'o' | 'not';
    const englishHints = settings.qualifications?.[axisKey]?.englishCoreTerms;
    const atomicConcepts =
      settings.qualifications?.[axisKey]?.atomicConcepts ?? normalizedConceptsMap[axisKey];

    const { structuredAxis, meshDetails, descriptorMetadata } = await resolveStructuredAxisMesh(
      queryTarget,
      item.type,
      englishHints,
      atomicConcepts
    );

    if (!meshDetails && item.type === 'C' && !droppedComparatorReason) {
      droppedComparatorReason = 'unresolved_mesh';
    }

    if (meshDetails) {
      const descriptorsList =
        meshDetails.descriptors && meshDetails.descriptors.length > 0
          ? meshDetails.descriptors
          : meshDetails.meshId === 'Concept-SCR'
            ? []
            : [
                {
                  descriptor: meshDetails.descriptor,
                  meshId: meshDetails.meshId,
                  noExp: false,
                  isMajor: false,
                  allowedSubheadings: meshDetails.allowedSubheadings,
                  treeNumbers: meshDetails.treeNumbers,
                  isPharmacologicalSubstance: meshDetails.isPharmacologicalSubstance
                }
              ];

      const hasPharmaClassDescriptor = descriptorsList.some(
        (d) =>
          (d.treeNumbers ?? []).some((tn) => tn.trim().toUpperCase().startsWith('D27')) ||
          /\b(?:agents|drugs|inhibitors|antagonists|agonists|blockers|stimulants|depressants|therapeutics|preparations|compounds|derivatives|hormones|antibiotics|analgesics|anesthetics|vaccines|receptors|enzymes|analogues|analogs)\b/i.test(
            d.descriptor
          ) ||
          !d.isPharmacologicalSubstance
      );

      const isPharmaAxis =
        !hasPharmaClassDescriptor &&
        (qualification.axisRole === 'drug_inn_list' ||
          (descriptorsList.length > 1 && descriptorsList.every((d) => Boolean(d.isPharmacologicalSubstance))));

      const resolvedRole: PicoAxisRoleRust = isPharmaAxis
        ? 'drug_inn_list'
        : hasPharmaClassDescriptor && qualification.axisRole === 'drug_inn_list'
          ? 'therapeutic_class'
          : normalizeToRustAxisRole(item.type, qualification.axisRole);

      const explicitQualifiers =
        item.type !== 'NOT' && item.type !== 'C' ? [...(settings.qualifiers || [])] : [];
      const mergedQualifiers = Array.from(
        new Set([...explicitQualifiers, ...qualification.impliedSubheadings])
      );

      mappedBlocks.push({
        picoType: item.type,
        originalText: item.text,
        descriptor: meshDetails.descriptor,
        meshId: meshDetails.meshId || 'D-MeSH',
        descriptors: descriptorsList,
        entryTerms: meshDetails.entryTerms || [meshDetails.descriptor.toLowerCase()],
        truncationTerms: meshDetails.truncationTerms || [],
        selectedQualifiers: mergedQualifiers,
        allowedSubheadings: meshDetails.allowedSubheadings || [],
        axisRole: resolvedRole,
        impliedSubheadings: [...qualification.impliedSubheadings],
        isPharmacologicalSubstance: isPharmaAxis,
        structuredAxis,
        descriptorMetadata: Object.fromEntries(descriptorMetadata.entries()),
        ...(meshDetails.unresolvedMeshTerms && meshDetails.unresolvedMeshTerms.length > 0
          ? { unresolvedMeshTerms: meshDetails.unresolvedMeshTerms }
          : {})
      });
    }
  }

  const deduplicatedBlocks = deduplicatePopulationOutcomeMeshOverlap(
    deduplicateInterventionComparatorCollisions(mappedBlocks)
  );

  const totalDescriptors = deduplicatedBlocks.reduce((acc, b) => acc + b.descriptors.length, 0);
  const totalSynonyms = deduplicatedBlocks.reduce((acc, b) => acc + b.entryTerms.length, 0);
  onStepProgress?.(
    2,
    'completed',
    `${totalDescriptors} descripteur(s) MeSH et ${totalSynonyms} termes d'entrée identifiés.`
  );

  onStepProgress?.(3, 'running', 'Compilation algébrique déterministe (Filtre [tw], Dominance dérivationnelle, Subsomption)...');
  await new Promise((r) => setTimeout(r, 80));

  const { pubmedQuery, embaseQuery, cochraneQuery, compiledInventory } = buildQuerySyntax(deduplicatedBlocks, settings);

  onStepProgress?.(3, 'completed', 'Équations booléennes multi-bases construites.');

  onStepProgress?.(4, 'running', "Interrogation de l'API PubMed en direct (Best Match, échantillon stratifié)...");

  const liveResult = await queryPubMedLive(pubmedQuery, { maxResults: MAX_PUBMED_IMPORT_LIMIT, sort: 'relevance' });

  const sampleNote =
    liveResult.articles.length > 0
      ? ` (échantillon stratifié de ${liveResult.articles.length} titres prêt pour l'audit)`
      : '';
  onStepProgress?.(
    4,
    'completed',
    `${liveResult.count.toLocaleString('fr-FR')} article(s) trouvé(s) sur PubMed${sampleNote}.`
  );

  const critiqueReport = await evaluateQueryPressAndAudit({
    pubmedQuery,
    embaseQuery,
    cochraneQuery,
    mappedBlocks: deduplicatedBlocks,
    compiledInventory,
    activeCoreAxesCount: coreConcepts.length,
    liveResult,
    totalSynonyms,
    picoInputs,
    activeBlocks,
    settings,
    activeUserAxes: filteredConcepts.map((c) => ({ picoType: c.type, text: c.text })),
    onStepProgress
  });

  const structuredAxes = deduplicatedBlocks
    .map((b) => b.structuredAxis)
    .filter((axis): axis is StructuredAxis => Boolean(axis));

  return {
    pubmedQuery,
    embaseQuery,
    cochraneQuery,
    lastCountedPubMedQuery: liveResult.error ? undefined : pubmedQuery,
    picoFingerprint: computePicoGenerationFingerprint(picoInputs, settings),
    mappedBlocks: deduplicatedBlocks,
    structuredAxes,
    compiledInventory,
    droppedComparatorReason,
    liveResult,
    usedFallback: false,
    critiqueReport
  };
}

export type PipelineResultData = Awaited<ReturnType<typeof runMultiAgentPipeline>>;

export interface ApplyIncrementalPatchPipelineInput {
  readonly currentResult: PipelineResultData;
  readonly picoInputs: PicoInputs;
  readonly settings: PipelineSettings;
  readonly proposal: QueryPatchProposal;
  readonly onStepProgress?: (stepId: number, status: string, message: string) => void;
  readonly resolverOverride?: (group: ConceptGroup) => Promise<ConceptGroup>;
}

export interface ApplyIncrementalPatchPipelineOutput {
  readonly result: PipelineResultData;
  readonly patchResult: PatchApplicationResult;
  readonly rolledBackGroupIds: string[];
  readonly postCommitSummary?: PostCommitAuditSummary;
  readonly auditHistory?: readonly AuditIterationHistoryEntry[];
  readonly lastAuditedFingerprint?: string;
}

async function evaluateQueryPressAndAudit(params: {
  pubmedQuery: string;
  embaseQuery: string;
  cochraneQuery: string;
  mappedBlocks: MappedBlock[];
  compiledInventory: readonly CompiledAxisInventory[];
  activeCoreAxesCount: number;
  liveResult: Awaited<ReturnType<typeof queryPubMedLive>>;
  totalSynonyms: number;
  picoInputs: PicoInputs;
  activeBlocks: { p: boolean; i: boolean; c: boolean; o: boolean; not: boolean };
  settings: PipelineSettings;
  activeUserAxes: Array<{ picoType: 'P' | 'I' | 'C' | 'O' | 'NOT'; text: string }>;
  onStepProgress?: (stepId: number, status: string, message: string) => void;
}): Promise<CritiqueReport> {
  const {
    pubmedQuery,
    embaseQuery,
    cochraneQuery,
    mappedBlocks,
    compiledInventory,
    activeCoreAxesCount,
    liveResult,
    totalSynonyms,
    picoInputs,
    activeBlocks,
    settings,
    activeUserAxes,
    onStepProgress
  } = params;

  onStepProgress?.(5, 'running', "Calcul de l'indice PRESS déterministe & revue qualitative...");
  await new Promise((r) => setTimeout(r, 100));

  const sampleTitles = (liveResult.articles || []).map((a) => a.title).filter(Boolean);
  const descriptorNames = mappedBlocks.map((b) => b.descriptor);

  const effectiveAuditPico: PicoInputs = {
    p: activeBlocks.p ? picoInputs.p : '',
    i: activeBlocks.i ? picoInputs.i : '',
    c: activeBlocks.c ? picoInputs.c : '',
    o: activeBlocks.o ? picoInputs.o : '',
    not: activeBlocks.not ? (picoInputs.not || '') : ''
  };

  const pressReport = evaluatePressIndexDeterministic({
    pubmedQuery,
    embaseQuery,
    cochraneQuery,
    blocks: mappedBlocks,
    activeCoreAxesCount,
    articleCount: liveResult.count,
    totalSynonyms,
    hasActiveComparator: Boolean(activeBlocks.c && picoInputs.c?.trim()),
    hasActiveNot: Boolean(activeBlocks.not && picoInputs.not?.trim()),
    hasStrictHumansFilter: Boolean(settings.filters?.includes('humans')),
    compiledInventory,
    activeUserAxes
  });

  const deterministicPressAlerts: string[] = (pressReport.pressBreakdown || [])
    .filter((item) => item.status === 'warning' || item.status === 'penalty')
    .map((item) => `${item.label} : ${item.detail}`);

  const aiConfig = getAiConfig();
  const providerLabel = getActiveProviderLabel(aiConfig, 'reasoning');

  onStepProgress?.(
    5,
    'running',
    `Audit clinique & méthodologique (${providerLabel})...`
  );

  let critiqueReport: CritiqueReport = pressReport;

  if (!effectiveAuditPico.p && !effectiveAuditPico.i && !effectiveAuditPico.c && !effectiveAuditPico.o) {
    critiqueReport = {
      score: 0,
      pressStatus: 'revision_required',
      pressAlertCount: 1,
      observations: ["Aucun axe PICO n'a été renseigné pour cette recherche."],
      recommendations: ["Renseignez au minimum l'axe Population (P) et Intervention (I)."],
      pressBreakdown: pressReport.pressBreakdown
    };
  } else {
    try {
      const meshResolutionByAxis: AxisMeshResolutionSummary[] = mappedBlocks.map((b) => ({
        axis: b.picoType,
        validatedDescriptors: [
          ...b.descriptors
            .filter(
              (d) =>
                Boolean(
                  d.meshId &&
                    (/^[DC]\d+$/i.test(d.meshId.trim()) ||
                      (!d.meshId.startsWith('Concept-') && d.meshId !== 'Custom'))
                )
            )
            .map((d) => d.descriptor),
          ...(b.structuredAxis?.groups
            .filter((g) => !g.excludedByCochraneDefault && g.scrTerms.length > 0)
            .flatMap((g) => g.scrTerms.map((scr) => `${scr} [SCR NLM]`)) ?? [])
        ],
        unresolvedTerms: b.unresolvedMeshTerms ?? []
      }));

      const aiCritique = await aiAuditAndCritiqueQuery(
        effectiveAuditPico,
        pubmedQuery,
        descriptorNames,
        liveResult.count,
        sampleTitles,
        settings.previousAudit,
        liveResult.stratifiedSample,
        meshResolutionByAxis,
        compiledInventory,
        deterministicPressAlerts
      );
      if (aiCritique) {
        const finalized = finalizePressStatus(
          pressReport,
          aiCritique.observations,
          liveResult.count,
          false
        );
        critiqueReport = {
          score: pressReport.score,
          pressBreakdown: pressReport.pressBreakdown,
          pressStatus: finalized.pressStatus,
          pressAlertCount: finalized.pressAlertCount,
          observations: aiCritique.observations,
          recommendations: aiCritique.recommendations,
          ...(aiCritique.structuredRecommendations
            ? { structuredRecommendations: aiCritique.structuredRecommendations }
            : {}),
          ...(aiCritique.suggestedPharmaClassHints && aiCritique.suggestedPharmaClassHints.length > 0
            ? { suggestedPharmaClassHints: aiCritique.suggestedPharmaClassHints }
            : {}),
          ...(aiCritique.suggestedRemovableConcepts && aiCritique.suggestedRemovableConcepts.length > 0
            ? { suggestedRemovableConcepts: aiCritique.suggestedRemovableConcepts }
            : {}),
          ...(aiCritique.suggestedAxesToTest !== undefined
            ? { suggestedAxesToTest: aiCritique.suggestedAxesToTest }
            : {}),
          source: aiCritique.source,
          evaluatorModel: aiCritique.evaluatorModel
        };
      }
    } catch (err: unknown) {
      const auditErr = mapErrorToUserMessage(err);
      const degradedObservations: AuditObservationEntry[] = [
        ...pressReport.observations,
        { severity: 'warning', text: `Audit qualitatif IA indisponible : ${auditErr}` }
      ];
      const finalized = finalizePressStatus(
        pressReport,
        degradedObservations,
        liveResult.count,
        false
      );
      critiqueReport = {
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
    }
  }

  const sourceLabel =
    critiqueReport?.source === 'openai'
      ? `OpenAI (${critiqueReport.evaluatorModel || DEFAULT_REASONING_MODEL})`
      : 'Contrôles PRESS';

  const statusText =
    critiqueReport.pressStatus === 'revision_required'
      ? 'Révision requise'
      : critiqueReport.pressStatus === 'needs_refinement'
        ? `À affiner (${critiqueReport.pressAlertCount || 1})`
        : 'Stratégie conforme';

  onStepProgress?.(5, 'completed', `Analyse terminée (${sourceLabel}). Statut PRESS : ${statusText}.`);
  return critiqueReport;
}

function buildUpdatedMappedBlocksFromAxes(
  resolvedAxes: readonly StructuredAxis[],
  previousBlocks: readonly MappedBlock[],
  descriptorMetadataByAxis: ReadonlyMap<'P' | 'I' | 'C' | 'O' | 'NOT', ReadonlyMap<string, MeshDescriptorItem>>,
  settings: PipelineSettings
): MappedBlock[] {
  const updatedBlocks: MappedBlock[] = [];

  for (const axis of resolvedAxes) {
    if (axis.groups.length === 0) {
      continue;
    }

    const existingBlock = previousBlocks.find((b) => b.picoType === axis.picoType);
    const mergedMetaMap = new Map<string, MeshDescriptorItem>();

    if (existingBlock?.descriptorMetadata) {
      const rawEntries: Iterable<readonly [string, MeshDescriptorItem]> =
        existingBlock.descriptorMetadata instanceof Map
          ? existingBlock.descriptorMetadata.entries()
          : Object.entries(existingBlock.descriptorMetadata as Readonly<Record<string, MeshDescriptorItem>>);
      for (const [key, item] of rawEntries) {
        if (item && typeof item === 'object') {
          mergedMetaMap.set(key, item);
        }
      }
    }

    for (const item of existingBlock?.descriptors || []) {
      if (item.descriptor && !mergedMetaMap.has(item.descriptor)) {
        mergedMetaMap.set(item.descriptor, item);
      }
    }

    const newlyResolvedMeta = descriptorMetadataByAxis.get(axis.picoType);
    if (newlyResolvedMeta) {
      for (const [key, item] of newlyResolvedMeta.entries()) {
        mergedMetaMap.set(key, item);
      }
    }

    const activeGroups = axis.groups.filter((g) => !g.excludedByCochraneDefault);
    const groupsForSummary = activeGroups.length > 0 ? activeGroups : axis.groups;

    const findInMergedMetaMap = (rawName: string): MeshDescriptorItem | undefined => {
      const direct = mergedMetaMap.get(rawName);
      if (direct) return direct;
      const clean = rawName
        .replace(/\[[^\]]+\]/g, '')
        .replace(/"/g, '')
        .split('/')[0]
        .trim()
        .toLowerCase();
      if (!clean) return undefined;
      for (const [key, item] of mergedMetaMap.entries()) {
        const cleanKey = key
          .replace(/\[[^\]]+\]/g, '')
          .replace(/"/g, '')
          .split('/')[0]
          .trim()
          .toLowerCase();
        if (cleanKey === clean || item.descriptor.trim().toLowerCase() === clean) {
          return item;
        }
      }
      return undefined;
    };

    const descriptors: MeshDescriptorItem[] = [];
    const seenDesc = new Set<string>();
    for (const group of groupsForSummary) {
      for (const descName of group.meshDescriptors) {
        if (seenDesc.has(descName)) continue;
        seenDesc.add(descName);
        const meta = findInMergedMetaMap(descName);
        if (meta) {
          descriptors.push(meta);
        } else {
          descriptors.push({
            descriptor: descName,
            meshId: 'D-MeSH',
            allowedSubheadings: [],
            noExp: false,
            isMajor: false
          });
        }
      }
    }

    const entryTerms = Array.from(
      new Set(groupsForSummary.flatMap((g) => [...g.freeTermsEn, ...g.scrTerms]))
    );
    const originalText = groupsForSummary
      .map((g) => (g.labelFr || g.conceptEn).trim())
      .filter(Boolean)
      .join(', ');

    const inferred = inferDeterministicAxisQualification(axis.picoType, originalText);
    const isNotAxis = axis.picoType === 'NOT';
    const explicitQualifiers =
      !isNotAxis && axis.picoType !== 'C' ? [...(settings.qualifiers || [])] : [];
    const mergedQualifiers = existingBlock?.selectedQualifiers
      ? [...existingBlock.selectedQualifiers]
      : explicitQualifiers;

    const primaryDescriptor =
      descriptors[0]?.descriptor ||
      groupsForSummary[0]?.conceptEn ||
      existingBlock?.descriptor ||
      originalText;
    const primaryMeshId =
      descriptors[0]?.meshId ||
      (groupsForSummary.some((g) => g.scrTerms.length > 0) ? 'Concept-SCR' : 'Concept-Libre');

    const mergedByClass: Record<string, InnClassExpansionEntry> = {};
    for (const g of groupsForSummary) {
      const groupEntries = getNormalizedInnExpansionsByClass(g);
      for (const [ui, entry] of Object.entries(groupEntries)) {
        mergedByClass[ui] = entry;
      }
    }
    const groupExpansionSummary = summarizeInnExpansionsByClass(mergedByClass);
    const existingExpansionSummary =
      !groupExpansionSummary.expandedInnTerms && existingBlock
        ? summarizeInnExpansionsByClass(getNormalizedInnExpansionsByClass(existingBlock))
        : {};
    const effectiveExpansionSummary = groupExpansionSummary.expandedInnTerms
      ? groupExpansionSummary
      : existingExpansionSummary;

    updatedBlocks.push({
      picoType: axis.picoType,
      active: axis.active,
      originalText: originalText || existingBlock?.originalText || primaryDescriptor,
      descriptor: primaryDescriptor,
      meshId: primaryMeshId,
      descriptors,
      entryTerms,
      ...(existingBlock?.attachedPharmaClassKeys && existingBlock.attachedPharmaClassKeys.length > 0
        ? { attachedPharmaClassKeys: [...existingBlock.attachedPharmaClassKeys] }
        : {}),
      ...(effectiveExpansionSummary.expandedInnTerms
        ? { expandedInnTerms: effectiveExpansionSummary.expandedInnTerms }
        : {}),
      ...(effectiveExpansionSummary.innExpansionMeta
        ? { innExpansionMeta: effectiveExpansionSummary.innExpansionMeta }
        : {}),
      ...(effectiveExpansionSummary.innExpansionsByClass
        ? { innExpansionsByClass: effectiveExpansionSummary.innExpansionsByClass }
        : {}),
      truncationTerms: existingBlock?.truncationTerms || [],
      selectedQualifiers: mergedQualifiers,
      allowedSubheadings: existingBlock?.allowedSubheadings || [],
      axisRole: existingBlock?.axisRole ?? normalizeToRustAxisRole(axis.picoType, inferred.axisRole),
      impliedSubheadings: existingBlock?.impliedSubheadings
        ? [...existingBlock.impliedSubheadings]
        : [...inferred.impliedSubheadings],
      isPharmacologicalSubstance:
        existingBlock?.isPharmacologicalSubstance ??
        groupsForSummary.every((g) => g.kind === 'drug_inn'),
      structuredAxis: axis,
      descriptorMetadata: Object.fromEntries(mergedMetaMap.entries())
    });
  }

  return updatedBlocks;
}

/**
 * Applique un patch atomique sur les axes existants, résout uniquement les groupes dirty
 * (avec cliquet anti-régression MeSH), recompile les équations et relance PubMed + PRESS + Audit.
 */
export async function applyIncrementalPatchPipeline(
  input: ApplyIncrementalPatchPipelineInput
): Promise<ApplyIncrementalPatchPipelineOutput> {
  const { currentResult, picoInputs, settings, proposal, onStepProgress, resolverOverride } = input;

  const previousAxes: StructuredAxis[] =
    currentResult.structuredAxes && currentResult.structuredAxes.length > 0
      ? currentResult.structuredAxes
      : currentResult.mappedBlocks
          .map((b) => b.structuredAxis)
          .filter((axis): axis is StructuredAxis => Boolean(axis));

  onStepProgress?.(2, 'running', 'Application du patch atomique & résolution incrémentale NLM...');

  const pharmaClassesByGroupId = await resolveAllPharmaClassesByGroupIdFromBlocks(
    currentResult.mappedBlocks,
    settings.approach
  );

  const patchResult = applyQueryPatchTransaction(previousAxes, proposal, {
    initialComparatorActive: Boolean(settings.activePico?.c && picoInputs.c?.trim()),
    articleCount: currentResult.liveResult?.count,
    disableTruncation: settings.useTruncation === false,
    ...(pharmaClassesByGroupId.size > 0 ? { pharmaClassesByGroupId } : {})
  });

  const {
    resolvedAxes,
    rolledBackGroupIds,
    resolvedCount,
    mergedGroupLabels,
    descriptorMetadataByAxis
  } = await resolveDirtyGroupsIncrementalWithMetadata(previousAxes, patchResult, resolverOverride);

  const updatedBlocks = buildUpdatedMappedBlocksFromAxes(
    resolvedAxes,
    currentResult.mappedBlocks,
    descriptorMetadataByAxis,
    settings
  );
  const deduplicatedBlocks = await reconcileMappedBlocksWithPharmaIndex(
    deduplicatePopulationOutcomeMeshOverlap(
      deduplicateInterventionComparatorCollisions(updatedBlocks)
    ),
    settings.approach
  );
  const finalStructuredAxes = deduplicatedBlocks
    .map((b) => b.structuredAxis)
    .filter((axis): axis is StructuredAxis => Boolean(axis));

  const totalDescriptors = deduplicatedBlocks.reduce((acc, b) => acc + b.descriptors.length, 0);
  const totalSynonyms = deduplicatedBlocks.reduce((acc, b) => acc + b.entryTerms.length, 0);
  onStepProgress?.(
    2,
    'completed',
    `${resolvedCount} groupe(s) résolu(s) de manière incrémentale (${totalDescriptors} descripteur(s) MeSH, ${totalSynonyms} termes).`
  );

  onStepProgress?.(3, 'running', 'Recompilation algébrique déterministe...');
  const { pubmedQuery, embaseQuery, cochraneQuery, compiledInventory } = buildQuerySyntax(
    deduplicatedBlocks,
    settings
  );
  onStepProgress?.(3, 'completed', 'Équations booléennes multi-bases recompilées.');

  onStepProgress?.(4, 'running', "Interrogation de l'API PubMed en direct (Best Match)...");
  const liveResult = await queryPubMedLive(pubmedQuery, { maxResults: MAX_PUBMED_IMPORT_LIMIT, sort: 'relevance' });
  onStepProgress?.(
    4,
    'completed',
    `${liveResult.count.toLocaleString('fr-FR')} article(s) trouvé(s) sur PubMed.`
  );

  const activeBlocks = settings.activePico || { p: true, i: true, c: true, o: true, not: true };
  const activeCoreAxesCount = deduplicatedBlocks.filter(
    (b) => b.picoType !== 'NOT' && isMappedBlockActive(b)
  ).length;

  const normalizeQueryForComparison = (raw: string): string => raw.trim().replace(/\s+/g, ' ');
  const queryChanged =
    normalizeQueryForComparison(pubmedQuery) !==
    normalizeQueryForComparison(currentResult.pubmedQuery || '');

  const groupAxisLookup = new Map<string, 'P' | 'I' | 'C' | 'O' | 'NOT'>();
  for (const ax of [...previousAxes, ...patchResult.nextAxes]) {
    for (const g of ax.groups) {
      groupAxisLookup.set(g.id, ax.picoType);
    }
  }
  const touchedAxes = new Set<'P' | 'I' | 'C' | 'O' | 'NOT'>();
  for (const op of patchResult.appliedOps) {
    if ('axis' in op && op.axis) {
      touchedAxes.add(op.axis);
    } else if ('groupId' in op && op.groupId) {
      const axisForGroup = groupAxisLookup.get(op.groupId);
      if (axisForGroup) touchedAxes.add(axisForGroup);
    }
  }
  const subsumedTerms = Array.from(
    new Set(
      compiledInventory
        .filter((inv) =>
          touchedAxes.size > 0 ? touchedAxes.has(inv.axis) : inv.axis !== 'NOT'
        )
        .flatMap((inv) => inv.prunedBySubsumption ?? [])
    )
  );

  const droppedMalformedOps =
    proposal.droppedMalformedOps && proposal.droppedMalformedOps.length > 0
      ? [...proposal.droppedMalformedOps]
      : undefined;

  const postCommitSummary: PostCommitAuditSummary = {
    queryChanged,
    ...(mergedGroupLabels && mergedGroupLabels.length > 0
      ? { mergedGroupLabels: [...mergedGroupLabels] }
      : {}),
    ...(subsumedTerms.length > 0 ? { subsumedTerms } : {}),
    ...(droppedMalformedOps ? { droppedMalformedOps } : {})
  };

  const currentIterationNumber = settings.previousAudit?.iteration ?? 2;
  const auditHistory = appendCumulativeAuditHistory(settings.previousAudit?.history, {
    iteration: currentIterationNumber,
    queryChanged,
    appliedOps: patchResult.appliedOps,
    rejectedOps: patchResult.rejectedOps,
    rolledBackGroupIds,
    ...(droppedMalformedOps ? { droppedMalformedOps } : {})
  });
  const lastAuditedFingerprint = computeRefinementStateFingerprint(pubmedQuery, settings);

  const enrichedPreviousAudit: PreviousAuditContext | undefined = settings.previousAudit
    ? {
        ...settings.previousAudit,
        appliedOps: patchResult.appliedOps,
        rejectedOps: patchResult.rejectedOps,
        rolledBackGroupIds,
        postCommitSummary,
        lastAuditedFingerprint,
        history: auditHistory
      }
    : undefined;
  const auditSettings: PipelineSettings = enrichedPreviousAudit
    ? { ...settings, previousAudit: enrichedPreviousAudit }
    : settings;

  const critiqueReport = await evaluateQueryPressAndAudit({
    pubmedQuery,
    embaseQuery,
    cochraneQuery,
    mappedBlocks: deduplicatedBlocks,
    compiledInventory,
    activeCoreAxesCount,
    liveResult,
    totalSynonyms,
    picoInputs,
    activeBlocks,
    settings: auditSettings,
    activeUserAxes: deduplicatedBlocks.map((b) => ({ picoType: b.picoType, text: b.originalText })),
    onStepProgress
  });

  return {
    result: {
      pubmedQuery,
      embaseQuery,
      cochraneQuery,
      lastCountedPubMedQuery: liveResult.error ? undefined : pubmedQuery,
      picoFingerprint: computePicoGenerationFingerprint(picoInputs, settings),
      mappedBlocks: deduplicatedBlocks,
      structuredAxes: finalStructuredAxes,
      compiledInventory,
      droppedComparatorReason: currentResult.droppedComparatorReason,
      liveResult,
      usedFallback: false,
      critiqueReport
    },
    patchResult,
    rolledBackGroupIds,
    postCommitSummary,
    auditHistory,
    lastAuditedFingerprint
  };
}
