export type MultiBaseAuditTarget = 'embase' | 'cochrane';

export type MultiBaseCheckSeverity = 'ok' | 'info' | 'warning';

export type MultiBaseCheckCode =
  | 'embase_syntax_ok'
  | 'embase_syntax_unbalanced'
  | 'embase_pubmed_tag_leak'
  | 'embase_quoted_truncation_warning'
  | 'embase_internal_apostrophe_warning'
  | 'embase_emtree_candidates_info'
  | 'embase_inverted_comma_warning'
  | 'embase_nonhuman_ok'
  | 'embase_nonhuman_missing_warning'
  | 'cochrane_syntax_ok'
  | 'cochrane_syntax_unbalanced'
  | 'cochrane_foreign_tag_leak'
  | 'cochrane_multiline_warning'
  | 'cochrane_animal_filter_ok'
  | 'cochrane_animal_filter_missing_warning'
  | 'cochrane_date_range_info'
  | 'cochrane_peco_observational_info';

export interface MultiBaseTranslationCheck {
  readonly code: MultiBaseCheckCode;
  readonly severity: MultiBaseCheckSeverity;
  readonly examples?: readonly string[];
}

export interface MultiBaseTranslationAuditResult {
  readonly target: MultiBaseAuditTarget;
  readonly hasWarnings: boolean;
  readonly checks: readonly MultiBaseTranslationCheck[];
}

function areDelimitersBalanced(query: string, checkSingleQuotes: boolean): boolean {
  let parenDepth = 0;
  let bracketDepth = 0;
  let doubleQuotes = 0;
  let singleQuotes = 0;
  let inDoubleQuote = false;

  for (const ch of query) {
    if (ch === '"') {
      doubleQuotes += 1;
      inDoubleQuote = !inDoubleQuote;
    } else if (ch === "'" && !inDoubleQuote) {
      singleQuotes += 1;
    } else if (!inDoubleQuote) {
      if (ch === '(') parenDepth += 1;
      else if (ch === ')') {
        parenDepth -= 1;
        if (parenDepth < 0) return false;
      } else if (ch === '[') bracketDepth += 1;
      else if (ch === ']') {
        bracketDepth -= 1;
        if (bracketDepth < 0) return false;
      }
    }
  }

  if (parenDepth !== 0 || bracketDepth !== 0 || doubleQuotes % 2 !== 0) {
    return false;
  }
  if (checkSingleQuotes && singleQuotes % 2 !== 0) {
    return false;
  }
  return true;
}

function scanEmbaseSingleQuotedLiterals(query: string): {
  readonly quotedTruncExamples: string[];
  readonly internalApostropheExamples: string[];
} {
  const quotedTruncExamples: string[] = [];
  const seenQuotedTrunc = new Set<string>();
  const internalApostropheExamples: string[] = [];
  const seenInternalApos = new Set<string>();

  const registerTrunc = (literal: string) => {
    const clean = literal.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seenQuotedTrunc.has(key) && quotedTruncExamples.length < 3) {
      seenQuotedTrunc.add(key);
      quotedTruncExamples.push(clean);
    }
  };

  const registerApos = (snippet: string) => {
    const clean = snippet.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seenInternalApos.has(key) && internalApostropheExamples.length < 3) {
      seenInternalApos.add(key);
      internalApostropheExamples.push(clean);
    }
  };

  // Scanner séquentiel des vrais littéraux '...' hors segments entre guillemets doubles "..."
  let inQuote = false;
  let inDoubleQuote = false;
  let quoteStart = -1;
  for (let i = 0; i < query.length; i += 1) {
    const ch = query[i];
    if (ch === '"' && !inQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (inDoubleQuote || ch !== "'") continue;
    if (!inQuote) {
      inQuote = true;
      quoteStart = i;
      continue;
    }
    const rest = query.slice(i + 1);
    const validClose =
      rest.length === 0 ||
      /^[\x2f:)\],]/.test(rest) ||
      /^\s+(?:OR\b|AND\b|NOT\b|\)|\]|$)/i.test(rest);
    if (!validClose) {
      const nextSpaceOrDelim = rest.search(/[\x2f:)\]]/);
      const endIdx = nextSpaceOrDelim >= 0 ? i + 1 + nextSpaceOrDelim : Math.min(query.length, i + 25);
      registerApos(query.slice(quoteStart, endIdx));
      // Reste dans le littéral ouvert pour absorber l'apostrophe interne
      continue;
    }
    const literal = query.slice(quoteStart, i + 1);
    if (literal.includes('*')) {
      registerTrunc(literal);
    }
    if (literal.includes('’')) {
      registerApos(literal);
    }
    inQuote = false;
    quoteStart = -1;
  }

  return { quotedTruncExamples, internalApostropheExamples };
}

/**
 * Contrôle déterministe 100 % hors-ligne (zéro appel LLM, zéro réseau) de la traduction
 * booléenne Embase.com ou Cochrane CENTRAL affichée à l'Étape 2.
 */
export function auditMultiBaseTranslationDeterministic(params: {
  readonly target: MultiBaseAuditTarget;
  readonly query: string;
  readonly hasHumansCochraneFilter?: boolean;
  readonly hasDateRange?: boolean;
  readonly approach?: 'pico' | 'peco';
}): MultiBaseTranslationAuditResult {
  const trimmed = (params.query || '').trim();
  const checks: MultiBaseTranslationCheck[] = [];

  if (params.target === 'embase') {
    const hasPubMedTagLeak = /\[(mesh|mh|majr|tiab|tw|pt|dp)\b/i.test(trimmed);
    const isBalanced = trimmed.length > 0 && areDelimitersBalanced(trimmed, true);

    const { quotedTruncExamples, internalApostropheExamples } = scanEmbaseSingleQuotedLiterals(trimmed);

    if (hasPubMedTagLeak) {
      checks.push({ code: 'embase_pubmed_tag_leak', severity: 'warning' });
    }
    if (!isBalanced) {
      checks.push({ code: 'embase_syntax_unbalanced', severity: 'warning' });
    }
    if (quotedTruncExamples.length > 0) {
      checks.push({
        code: 'embase_quoted_truncation_warning',
        severity: 'warning',
        examples: quotedTruncExamples
      });
    }
    if (internalApostropheExamples.length > 0) {
      checks.push({
        code: 'embase_internal_apostrophe_warning',
        severity: 'warning',
        examples: internalApostropheExamples
      });
    }
    if (
      !hasPubMedTagLeak &&
      isBalanced &&
      quotedTruncExamples.length === 0 &&
      internalApostropheExamples.length === 0
    ) {
      checks.push({ code: 'embase_syntax_ok', severity: 'ok' });
    }

    const emtreeRegex = /(?:'([^']+)'|"([^"]+)")\/(?:exp(?:\/mj)?|de|mj)\b/gi;
    let emtreeCount = 0;
    const invertedExamples: string[] = [];
    const seenInverted = new Set<string>();
    let match = emtreeRegex.exec(trimmed);
    while (match !== null) {
      emtreeCount += 1;
      const fullTag = match[0];
      const termInside = match[1] ?? match[2] ?? '';
      if (termInside.includes(',') && !/\d'?,(?=\d)/.test(termInside)) {
        const dedupKey = fullTag.toLowerCase();
        if (!seenInverted.has(dedupKey) && invertedExamples.length < 3) {
          seenInverted.add(dedupKey);
          invertedExamples.push(fullTag);
        }
      }
      match = emtreeRegex.exec(trimmed);
    }

    if (emtreeCount > 0) {
      checks.push({ code: 'embase_emtree_candidates_info', severity: 'info' });
    }
    if (invertedExamples.length > 0) {
      checks.push({
        code: 'embase_inverted_comma_warning',
        severity: 'warning',
        examples: invertedExamples
      });
    }

    const expectsAnimalExclusion =
      Boolean(params.hasHumansCochraneFilter) || /'animal'\/exp/i.test(trimmed);
    if (expectsAnimalExclusion) {
      if (/'nonhuman'\/exp/i.test(trimmed)) {
        checks.push({ code: 'embase_nonhuman_ok', severity: 'ok' });
      } else {
        checks.push({ code: 'embase_nonhuman_missing_warning', severity: 'warning' });
      }
    }
  } else {
    const hasForeignTagLeak =
      /\[(mesh|majr|tiab|tw|pt|dp)\b/i.test(trimmed) ||
      /'[^']+'\/(?:exp(?:\/mj)?|de|mj)\b/i.test(trimmed) ||
      /:ti,ab,kw,de\b/i.test(trimmed);
    const isBalanced = trimmed.length > 0 && areDelimitersBalanced(trimmed, false);
    const hasLineBreaks = /[\r\n]/.test(trimmed);

    if (hasForeignTagLeak) {
      checks.push({ code: 'cochrane_foreign_tag_leak', severity: 'warning' });
    }
    if (!isBalanced) {
      checks.push({ code: 'cochrane_syntax_unbalanced', severity: 'warning' });
    }
    if (hasLineBreaks) {
      checks.push({ code: 'cochrane_multiline_warning', severity: 'warning' });
    }
    if (!hasForeignTagLeak && isBalanced && !hasLineBreaks) {
      checks.push({ code: 'cochrane_syntax_ok', severity: 'ok' });
    }

    if (params.hasHumansCochraneFilter) {
      if (/NOT\s*\(\s*\[mh\s+"Animals"\]\s+NOT\s+\[mh\s+"Humans"\]\s*\)/i.test(trimmed)) {
        checks.push({ code: 'cochrane_animal_filter_ok', severity: 'ok' });
      } else {
        checks.push({ code: 'cochrane_animal_filter_missing_warning', severity: 'warning' });
      }
    }

    if (params.hasDateRange) {
      checks.push({ code: 'cochrane_date_range_info', severity: 'info' });
    }

    if (params.approach === 'peco') {
      checks.push({ code: 'cochrane_peco_observational_info', severity: 'info' });
    }
  }

  return {
    target: params.target,
    hasWarnings: checks.some((c) => c.severity === 'warning'),
    checks
  };
}
