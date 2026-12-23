/**
 * Façade de ré-export du moteur déterministe (100 % TypeScript pur) pour MeSHcraft Studio.
 *
 * L'implémentation est découpée en sous-modules cohérents (DAG acyclique) sous `src/services/engine/*`.
 * Ordre impératif : `./engine/textNormalization` est ré-exporté avant `./engine/pressAudit`
 * afin de préserver l'absence de TDZ avec `meshDatabase.ts`.
 * Ce module préserve intégralement la surface publique historique (62 symboles, zéro rupture d'import).
 */

export type {
  PubMedArticle,
  StratifiedTitleSample,
  PubMedResponse,
  MeshDescriptorItem,
  MeshDetails,
  PicoAxisRoleRust,
  MeshDescriptorNodeRust,
  ConceptGroupInputRust,
  AxisCompilationInputRust,
  CompiledAxisOutputRust,
  ArityFilterResultRust
} from './engine/textNormalization';

export {
  normalizeMonolexicalBaseStem,
  filterInnArityTwRust,
  isWhoInnMorphologicalTerm,
  computeDerivationalStemsRust,
  normalizeNlmEntryForTiabRust,
  sanitizeEmbaseLiteralRust,
  quoteEmbaseLiteralRust,
  formatEmbaseDescriptorTermRust,
  isIupacOrLabCodeTerm,
  pruneByPrefixSubsumptionRust,
  resolveEffectiveDescriptorQualifiers,
  subheadingToCentralCodeRust
} from './engine/textNormalization';

export * from './engine/axisCompiler';
export * from './engine/auditObservations';
export * from './engine/pressAudit';
export * from './engine/multiBaseAudit';
