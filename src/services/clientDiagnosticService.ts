/**
 * Utilitaires purs d'assainissement et de formatage de diagnostic technique côté client
 * pour `RootErrorBoundary` (zéro PII, zéro secret, zéro contenu clinique ou de revue).
 */

export interface ClientDiagnosticInput {
  readonly errorName?: string;
  readonly errorMessage?: string;
  readonly componentStack?: string;
  readonly pathname?: string;
  readonly locale: 'fr' | 'en';
  readonly timestampIso?: string;
  readonly userAgent?: string;
}

const MAX_MESSAGE_CHARS = 300;
const MAX_STACK_LINES = 8;
const MAX_STACK_CHARS = 600;

export function sanitizeDiagnosticText(raw: string, maxChars: number): string {
  const redacted = String(raw || '')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '[REDACTED_AUTH]')
    .replace(/(api[_-]?key|token|secret|password)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/\s+/g, ' ')
    .trim();
  if (redacted.length <= maxChars) return redacted;
  return `${redacted.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function sanitizeComponentStack(rawStack?: string): string {
  if (!rawStack) return '';
  const cleanedLines = rawStack
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, MAX_STACK_LINES)
    .map((line) => `  ${sanitizeDiagnosticText(line, 120)}`);
  const joined = cleanedLines.join('\n');
  if (joined.length <= MAX_STACK_CHARS) return joined;
  return `${joined.slice(0, MAX_STACK_CHARS - 1)}…`;
}

/**
 * Construit un bloc texte compact prêt à être copié par l'utilisateur lors d'un crash UI.
 * Ne contient jamais de contenu de revue, de question PICO, d'abstract, de PDF ni de secret.
 */
export function buildSanitizedClientDiagnostic(input: ClientDiagnosticInput): string {
  const timestamp = input.timestampIso || new Date().toISOString();
  const safePath = sanitizeDiagnosticText((input.pathname || '/').split('?')[0].split('#')[0], 120) || '/';
  const safeName = sanitizeDiagnosticText(input.errorName || 'Error', 64) || 'Error';
  const safeMessage = sanitizeDiagnosticText(input.errorMessage || 'Unexpected rendering error', MAX_MESSAGE_CHARS);
  const safeStack = sanitizeComponentStack(input.componentStack);
  const safeUa = input.userAgent ? sanitizeDiagnosticText(input.userAgent, 160) : '';

  const lines: string[] = [
    'MeSHcraft Studio — Technical Diagnostic',
    `Timestamp: ${timestamp}`,
    `Locale: ${input.locale}`,
    `Path: ${safePath}`,
    `Error: ${safeName}: ${safeMessage}`
  ];

  if (safeStack) {
    lines.push('Components:', safeStack);
  }
  if (safeUa) {
    lines.push(`Browser: ${safeUa}`);
  }
  lines.push(
    input.locale === 'en'
      ? '(No review content, clinical text, or API keys included)'
      : '(Aucun contenu de revue, texte clinique ni clé API inclus)'
  );

  return lines.join('\n');
}
