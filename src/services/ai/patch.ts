import {
  type CritiqueReport,
  normalizeAuditObservations
} from '../rustEngineService';
import {
  type ConceptKind,
  type PatchApplicationResult,
  type QueryPatchOp,
  type QueryPatchProposal,
  type StructuredAxis,
  isValidEnglishSearchTerm
} from '../../types/structuredQuery';
import type { AxisPatchDiffItem } from '../queryPatchEngine';
import {
  buildRoleModelCascade,
  getRoleModelConfig
} from '../modelRegistry';
import { getAiConfig } from '../aiConfigService';
import {
  DEFAULT_REASONING_MODEL,
  type OpenAiJsonSchemaSpec,
  type OpenAiStructuredResult,
  OpenAiParseError,
  callOpenAiStructured
} from '../openAiClient';
import { isOpenAiSecretConfigured } from '../secretsService';
import {
  UNTRUSTED_RECORDS_SECURITY_DIRECTIVE,
  buildUntrustedRecordsBlock,
  extractJsonFromLlmResponse,
  mapErrorToUserMessage,
  truncateUntrustedText
} from './shared';
import {
  MAX_CUMULATIVE_AUDIT_HISTORY,
  type PreviousAuditContext
} from './audit';
import type { PicoSemanticQualifications } from './picoQualification';

export const QUERY_PATCH_JSON_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'query_patch_proposal',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      rationaleFr: { type: 'string' },
      operations: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            op: {
              type: 'string',
              enum: [
                'add_group',
                'add_synonyms',
                'remove_synonyms',
                'update_broader_root',
                'set_axis_operator',
                'remove_group',
                'deactivate_axis'
              ]
            },
            axis: {
              type: ['string', 'null'],
              enum: ['P', 'I', 'C', 'O', 'NOT', null]
            },
            groupId: { type: ['string', 'null'] },
            labelFr: { type: ['string', 'null'] },
            conceptEn: { type: ['string', 'null'] },
            broaderMeshRoot: { type: ['string', 'null'] },
            kind: {
              type: ['string', 'null'],
              enum: [
                'condition',
                'demographic',
                'drug_class',
                'drug_inn',
                'procedure',
                'outcome',
                null
              ]
            },
            freeTermsEn: {
              type: ['array', 'null'],
              items: { type: 'string' }
            },
            operator: {
              type: ['string', 'null'],
              enum: ['AND', 'OR', null]
            },
            reason: { type: ['string', 'null'] }
          },
          required: [
            'op',
            'axis',
            'groupId',
            'labelFr',
            'conceptEn',
            'broaderMeshRoot',
            'kind',
            'freeTermsEn',
            'operator',
            'reason'
          ]
        }
      }
    },
    required: ['rationaleFr', 'operations']
  }
};

const VALID_PATCH_AXES = new Set<'P' | 'I' | 'C' | 'O' | 'NOT'>(['P', 'I', 'C', 'O', 'NOT']);
const VALID_PATCH_CONCEPT_KINDS = new Set<ConceptKind>([
  'condition',
  'demographic',
  'drug_class',
  'drug_inn',
  'procedure',
  'outcome'
]);

export interface ParsedQueryPatchOperationsResult {
  readonly operations: QueryPatchOp[];
  readonly droppedReasons: string[];
}

export function parseQueryPatchOperationsWithDiagnostics(
  rawOps: unknown
): ParsedQueryPatchOperationsResult {
  if (!Array.isArray(rawOps)) {
    return { operations: [], droppedReasons: [] };
  }
  const ops: QueryPatchOp[] = [];
  const droppedReasons: string[] = [];

  for (let idx = 0; idx < rawOps.length; idx += 1) {
    const item = rawOps[idx];
    if (!item || typeof item !== 'object') {
      droppedReasons.push(`Opération #${idx + 1} ignorée : objet JSON invalide.`);
      continue;
    }
    const raw = item as Record<string, unknown>;
    const op = raw.op;

    if (op === 'add_group') {
      const axis = raw.axis;
      const labelFr = typeof raw.labelFr === 'string' ? raw.labelFr.trim() : '';
      const conceptEn = typeof raw.conceptEn === 'string' ? raw.conceptEn.trim() : '';
      const kind = raw.kind;
      const broaderMeshRoot =
        typeof raw.broaderMeshRoot === 'string' && raw.broaderMeshRoot.trim().length > 0
          ? raw.broaderMeshRoot.trim()
          : null;
      const freeTermsEn = Array.isArray(raw.freeTermsEn)
        ? raw.freeTermsEn
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim())
            .filter((t) => t.length > 0 && isValidEnglishSearchTerm(t))
        : [];

      if (
        typeof axis !== 'string' ||
        !VALID_PATCH_AXES.has(axis as 'P' | 'I' | 'C' | 'O' | 'NOT')
      ) {
        droppedReasons.push(`add_group écarté : axe invalide (${String(axis ?? 'null')}).`);
        continue;
      }
      if (labelFr.length === 0) {
        droppedReasons.push(`add_group (${axis}) écarté : labelFr manquant.`);
        continue;
      }
      if (conceptEn.length === 0 || !isValidEnglishSearchTerm(conceptEn)) {
        droppedReasons.push(
          `add_group (${axis}) écarté : conceptEn invalide ou non anglais ("${conceptEn || String(raw.conceptEn ?? '')}").`
        );
        continue;
      }
      if (typeof kind !== 'string' || !VALID_PATCH_CONCEPT_KINDS.has(kind as ConceptKind)) {
        droppedReasons.push(`add_group (${axis} / "${conceptEn}") écarté : kind invalide (${String(kind ?? 'null')}).`);
        continue;
      }

      ops.push({
        op: 'add_group',
        axis: axis as 'P' | 'I' | 'C' | 'O' | 'NOT',
        labelFr,
        conceptEn,
        broaderMeshRoot,
        kind: kind as ConceptKind,
        freeTermsEn
      });
      continue;
    }

    if (op === 'add_synonyms') {
      const groupId = typeof raw.groupId === 'string' ? raw.groupId.trim() : '';
      const freeTermsEn = Array.isArray(raw.freeTermsEn)
        ? raw.freeTermsEn
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim())
            .filter((t) => t.length > 0 && isValidEnglishSearchTerm(t))
        : [];
      if (groupId.length === 0) {
        droppedReasons.push('add_synonyms écarté : groupId manquant.');
        continue;
      }
      if (freeTermsEn.length === 0) {
        droppedReasons.push(
          `add_synonyms (${groupId}) écarté : aucun synonyme anglais valide dans freeTermsEn.`
        );
        continue;
      }
      ops.push({
        op: 'add_synonyms',
        groupId,
        freeTermsEn
      });
      continue;
    }

    if (op === 'remove_synonyms') {
      const groupId = typeof raw.groupId === 'string' ? raw.groupId.trim() : '';
      const freeTermsEn = Array.isArray(raw.freeTermsEn)
        ? raw.freeTermsEn
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim())
            .filter((t) => t.length > 0)
        : [];
      if (groupId.length === 0 || freeTermsEn.length === 0) {
        droppedReasons.push(
          `remove_synonyms écarté : groupId ou freeTermsEn manquant (${groupId || 'null'}).`
        );
        continue;
      }
      ops.push({
        op: 'remove_synonyms',
        groupId,
        freeTermsEn
      });
      continue;
    }

    if (op === 'update_broader_root') {
      const groupId = typeof raw.groupId === 'string' ? raw.groupId.trim() : '';
      const broaderMeshRoot =
        typeof raw.broaderMeshRoot === 'string' ? raw.broaderMeshRoot.trim() : '';
      if (groupId.length === 0 || broaderMeshRoot.length === 0) {
        droppedReasons.push(
          `update_broader_root écarté : groupId ou broaderMeshRoot manquant (${groupId || 'null'}).`
        );
        continue;
      }
      ops.push({
        op: 'update_broader_root',
        groupId,
        broaderMeshRoot
      });
      continue;
    }

    if (op === 'set_axis_operator') {
      const axis = raw.axis;
      const operator = raw.operator;
      if (
        typeof axis === 'string' &&
        VALID_PATCH_AXES.has(axis as 'P' | 'I' | 'C' | 'O' | 'NOT') &&
        (operator === 'AND' || operator === 'OR')
      ) {
        ops.push({
          op: 'set_axis_operator',
          axis: axis as 'P' | 'I' | 'C' | 'O' | 'NOT',
          operator
        });
      } else {
        droppedReasons.push(
          `set_axis_operator écarté : axe (${String(axis ?? 'null')}) ou opérateur (${String(operator ?? 'null')}) invalide.`
        );
      }
      continue;
    }

    if (op === 'remove_group') {
      const groupId = typeof raw.groupId === 'string' ? raw.groupId.trim() : '';
      const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
      if (groupId.length > 0 && reason.length > 0) {
        ops.push({
          op: 'remove_group',
          groupId,
          reason
        });
      } else {
        droppedReasons.push(
          `remove_group écarté : groupId ou motif manquant (${groupId || 'null'}).`
        );
      }
      continue;
    }

    if (op === 'deactivate_axis') {
      const axis = raw.axis;
      const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
      if ((axis === 'C' || axis === 'O') && reason.length > 0) {
        ops.push({
          op: 'deactivate_axis',
          axis,
          reason
        });
      } else {
        droppedReasons.push(
          `deactivate_axis écarté : axe non désactivable (${String(axis ?? 'null')}) ou motif manquant.`
        );
      }
      continue;
    }

    droppedReasons.push(`Opération #${idx + 1} ignorée : type d'opération inconnu ("${String(op ?? 'null')}").`);
  }

  return { operations: ops, droppedReasons };
}

export function parseQueryPatchOperations(rawOps: unknown): QueryPatchOp[] {
  return parseQueryPatchOperationsWithDiagnostics(rawOps).operations;
}

/**
 * AGENT DE PATCH ATOMIQUE : Propose des opérations atomiques typées sur l'AST structuré (PICO/PECO)
 * à partir d'un rapport d'audit PRESS 2015, sans réécrire ni perdre les groupes existants.
 */
export async function aiProposeQueryPatch(
  structuredAxes: readonly StructuredAxis[],
  auditReport: CritiqueReport,
  picoContext: { p: string; i: string; c: string; o: string; not?: string },
  activePico?: { p?: boolean; i?: boolean; c?: boolean; o?: boolean; not?: boolean },
  queryContext?: {
    readonly articleCount?: number;
    readonly pubmedQuery?: string;
    readonly previousAudit?: PreviousAuditContext;
  }
): Promise<QueryPatchProposal> {
  const structuredAxesPayload = structuredAxes.map((axis) => ({
    picoType: axis.picoType,
    active: axis.active,
    interGroupOperator: axis.interGroupOperator,
    groups: axis.groups.map((g) => ({
      id: g.id,
      labelFr: g.labelFr,
      conceptEn: g.conceptEn,
      kind: g.kind,
      lockedByUser: Boolean(g.lockedByUser),
      broaderMeshRoot: g.broaderMeshRoot || null,
      meshDescriptors: g.meshDescriptors,
      scrDescriptors: g.scrTerms,
      freeTermsEn: g.freeTermsEn
    }))
  }));

  const activeSummary = activePico
    ? `P=${activePico.p !== false}, I=${activePico.i !== false}, C=${Boolean(activePico.c)}, O=${activePico.o !== false}, NOT=${Boolean(activePico.not)}`
    : 'Déterminé par les axes structurés';

  const deterministicPressAlerts = (auditReport.pressBreakdown || [])
    .filter((item) => item.status === 'warning' || item.status === 'penalty')
    .map((item) => `[${item.status.toUpperCase()}] ${item.label} : ${item.detail}`);

  const queryContextLines: string[] = [];
  if (typeof queryContext?.articleCount === 'number' && Number.isFinite(queryContext.articleCount)) {
    queryContextLines.push(`VOLUMÉTRIE PUBMED ACTUELLE : ${queryContext.articleCount} notice(s)`);
  }
  if (queryContext?.pubmedQuery && queryContext.pubmedQuery.trim().length > 0) {
    queryContextLines.push(`ÉQUATION PUBMED ACTUELLE :\n${JSON.stringify(queryContext.pubmedQuery.trim())}`);
  }
  const queryContextSection =
    queryContextLines.length > 0 ? `\n${queryContextLines.join('\n')}\n` : '';

  const previousAudit = queryContext?.previousAudit;
  const boundedHistory = previousAudit?.history
    ? previousAudit.history.slice(-MAX_CUMULATIVE_AUDIT_HISTORY)
    : [];
  const previousIterationMemory = previousAudit
    ? {
        iteration: previousAudit.iteration,
        ...(previousAudit.changesSummary
          ? { changesSummary: truncateUntrustedText(previousAudit.changesSummary, 800) }
          : {}),
        appliedOps: previousAudit.appliedOps ?? [],
        rejectedOps: previousAudit.rejectedOps ?? [],
        rolledBackGroupIds: previousAudit.rolledBackGroupIds ?? [],
        ...(previousAudit.postCommitSummary
          ? { postCommitSummary: previousAudit.postCommitSummary }
          : {}),
        ...(boundedHistory.length > 0 ? { cumulativeHistory: boundedHistory } : {})
      }
    : undefined;

  const actionableObservations = normalizeAuditObservations(auditReport.observations)
    .filter(
      (o) => o.resolutionOwner === 'auto_patchable' || o.resolutionOwner === undefined
    )
    .map((o) => ({
      severity: o.severity,
      text: truncateUntrustedText(o.text, 500),
      ...(o.resolutionOwner ? { resolutionOwner: o.resolutionOwner } : {})
    }));

  const actionableRecommendations =
    auditReport.structuredRecommendations && auditReport.structuredRecommendations.length > 0
      ? auditReport.structuredRecommendations
          .filter((r) => r.resolutionOwner === 'auto_patchable')
          .map((r) => truncateUntrustedText(r.text, 500))
      : auditReport.recommendations.map((r) => truncateUntrustedText(r, 500));

  const untrustedContextBlock = buildUntrustedRecordsBlock({
    structuredAxes: structuredAxesPayload,
    deterministicPressAlerts,
    auditScore: auditReport.score,
    observations: actionableObservations,
    recommendations: actionableRecommendations,
    ...(previousIterationMemory ? { previousIterationMemory } : {})
  });

  const prompt = `Propose un patch atomique ciblé sur les axes structurés ci-dessous pour corriger les défauts identifiés par l'audit PRESS 2015.

CADRAGE CLINIQUE PICO/PECO :
- P : ${JSON.stringify(picoContext.p || '')}
- I : ${JSON.stringify(picoContext.i || '')}
- C : ${JSON.stringify(picoContext.c || '')}
- O : ${JSON.stringify(picoContext.o || '')}
- NOT : ${JSON.stringify(picoContext.not || '')}
- Axes actifs : ${activeSummary}
${queryContextSection}
DONNÉES STRUCTURÉES & AUDIT À ANALYSER :
${untrustedContextBlock}`;

  const systemPrompt = `Tu es un médecin méthodologiste expert PRISMA-S / Cochrane Handbook générant des patches atomiques typés sur un AST de requête médicale.

RÈGLES IMPÉRATIVES POUR LES OPÉRATIONS ATOMIQUES :
1. N'émets QUE des opérations nécessaires et ciblées ; renvoie \`operations: []\` si aucune modification structurelle n'est requise.
2. INTERDICTION STRICTE de supprimer (\`remove_group\`) un groupe ayant \`lockedByUser=true\` ou \`kind="drug_inn"\`. Sur l'axe Comparateur \`C\`, \`remove_group\` reste interdit pour un comparateur actif verrouillé (\`drug_inn\` / \`lockedByUser\`), MAIS est autorisé si le comparateur est passif (ex. absence de traitement, placebo, soins courants) ou en cas de silence documentaire (< 25 notices) sur un groupe non verrouillé hors \`drug_inn\`. Sur l'axe \`NOT\`, \`remove_group\` est autorisé et recommandé pour désactiver une exclusion signalée comme injustifiée ou trop restrictive par l'audit.
3. \`conceptEn\` et \`freeTermsEn\` doivent être STRICTEMENT en anglais biomédical (sans accents français, sans balises [Mesh]/[TiAb] ni guillemets/astérisques).
4. Ne fabrique jamais de descripteur [Mesh] : utilise \`broaderMeshRoot\` (racine anglaise) ou \`freeTermsEn\`.
5. Pour les champs non applicables à une opération, passe \`null\`.
6. Tiens compte de la volumétrie PubMed et des seuils stricts de \`deactivate_axis\` :
   - \`deactivate_axis\` sur l'axe \`O\` (Critère de jugement) : autorisé lorsque l'axe \`O\` est trop restrictif selon Cochrane et que le volume est \`< 2 500\` notices (les groupes de \`O\` sont préservés de façon réversible).
   - \`deactivate_axis\` sur l'axe \`C\` (Comparateur) : autorisé UNIQUEMENT en silence documentaire (\`vol < 25\` notices) ou si l'axe \`C\` ne contient que des comparateurs passifs.
   - \`deactivate_axis\` sur \`P\` ou \`I\` : STRICTEMENT INTERDIT.
   - Si un synonyme libre trop large génère du bruit, utilise \`remove_synonyms\` sur le \`groupId\` concerné (sans jamais vider le groupe ni retirer la DCI canonique d'un groupe \`drug_inn\`).
   - Si le volume est très bas (\`< 15\` notices), ne resserre pas davantage l'équation ; si le volume est élevé (\`> 2 500\` notices) alors que les axes et DCI verrouillés sont déjà précis, rappelle que les filtres méthodologiques et bornes temporelles relèvent des réglages UI (hors schéma AST) et renvoie \`operations: []\` avec un \`rationaleFr\` explicite plutôt que de tenter une opération bloquée.
7. MÉMOIRE DES ITÉRATIONS PRÉCÉDENTES (si \`previousIterationMemory\` est fourni) : Ne repropose JAMAIS une opération déjà listée dans \`appliedOps\`, ni une opération précédemment bloquée dans \`rejectedOps\`, ni une modification équivalente sur un groupe listé dans \`rolledBackGroupIds\` (cliquet anti-régression MeSH), ni aucune opération déjà tentée/bloquée/rolled-back dans \`cumulativeHistory\`. Si \`postCommitSummary.queryChanged\` vaut \`false\` et qu'aucune autre amélioration légitime n'existe, renvoie \`operations: []\`.
8. PÉRIMÈTRE STRICT (\`auto_patchable\` uniquement) : Ne tente JAMAIS de patch cosmétique pour répondre à une décision éditoriale chercheur (\`user_editorial_decision\`, ex. inventer arbitrairement une liste de classes thérapeutiques non choisies par l'utilisateur) ni à un critère de dépouillement (\`screening_stage\`). S'il ne reste aucun défaut AST actionnable dans \`observations\` / \`recommendations\`, renvoie \`operations: []\`.

${UNTRUSTED_RECORDS_SECURITY_DIRECTIVE}

Réponds exclusivement en JSON valide conforme au schéma strict.`;

  const config = getAiConfig();
  if (!isOpenAiSecretConfigured()) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const patchRoleConfig = getRoleModelConfig('patch_ast');
  const explicitPatchOverride =
    config.reasoningModel && config.reasoningModel !== DEFAULT_REASONING_MODEL
      ? config.reasoningModel
      : undefined;
  const { primary: primaryModel, fallbacks: patchFallbacks } = buildRoleModelCascade(
    'patch_ast',
    explicitPatchOverride
  );
  let structuredResult: OpenAiStructuredResult<{
    rationaleFr?: unknown;
    operations?: unknown;
  }>;

  try {
    structuredResult = await callOpenAiStructured(
      {
        model: primaryModel,
        fallbackModels: patchFallbacks,
        systemPrompt,
        prompt,
        jsonSchema: QUERY_PATCH_JSON_SCHEMA,
        reasoningEffort: patchRoleConfig.reasoningEffort,
        maxCompletionTokens: patchRoleConfig.maxCompletionTokens,
        timeoutMs: patchRoleConfig.timeoutMs,
        promptCacheKey: 'meshcraft:patch:v1',
        role: 'patch_ast'
      },
      (raw) =>
        extractJsonFromLlmResponse<{
          rationaleFr?: unknown;
          operations?: unknown;
        }>(raw)
    );
  } catch (err: unknown) {
    if (err instanceof OpenAiParseError) {
      if (!err.rawText || !err.rawText.trim()) {
        throw new Error('Le modèle IA a renvoyé une réponse vide lors de la génération du patch.');
      }
      throw new Error("Le patch JSON renvoyé par l'IA n'a pas pu être interprété.");
    }
    throw new Error(mapErrorToUserMessage(err));
  }

  const parsed = structuredResult.data;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error("Le patch JSON renvoyé par l'IA n'a pas pu être interprété.");
  }

  const rationaleFr =
    typeof parsed.rationaleFr === 'string' && parsed.rationaleFr.trim().length > 0
      ? parsed.rationaleFr.trim()
      : 'Ajustement structurel ciblé selon les observations PRESS.';

  const parsedOps = parseQueryPatchOperationsWithDiagnostics(parsed.operations);

  return {
    rationaleFr,
    operations: parsedOps.operations,
    ...(parsedOps.droppedReasons.length > 0
      ? { droppedMalformedOps: parsedOps.droppedReasons }
      : {})
  };
}

export interface AuditRefinementResult {
  refinedPico: { p: string; i: string; c: string; o: string; not?: string };
  activePico?: { p?: boolean; i?: boolean; c?: boolean; o?: boolean; not?: boolean };
  qualifications?: PicoSemanticQualifications;
  strategy?: 'sensitive' | 'balanced' | 'specific';
  explanation: string;
  readonly patchProposal?: QueryPatchProposal;
  readonly patchPreview?: PatchApplicationResult;
  readonly axisDiffs?: readonly AxisPatchDiffItem[];
  readonly droppedMalformedOps?: readonly string[];
}
