/**
 * Utilitaires partagés hors routage Pages pour les endpoints `/api/reviews/*` (D1).
 *
 * Garantit :
 * - validation stricte de `reviewId`, `recordId` et `position` ;
 * - sanitisation défensive `stripSensitiveKeys` avant persistance D1 ;
 * - calcul exact de taille UTF-8 pour respecter la limite D1 (2 Mo/ligne) ;
 * - exécution par lots <= 100 instructions (`executeInBatches`) sans jamais dépasser
 *   la limite D1 de 100 paramètres par requête.
 */

export const ACTIVE_DRAFT_ID = '__active_draft__';
export const MAX_PROTOCOL_SUMMARY_BYTES = 1_500_000; // 1,5 Mo UTF-8 (sous limite D1 2 Mo)
export const MAX_RECORD_ITEM_BYTES = 200_000; // 200 Ko UTF-8 par notice / évaluation RoB
export const D1_BATCH_CHUNK_SIZE = 100;

const REVIEW_ID_REGEX = /^[a-zA-Z0-9_-]{1,80}$/;
const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|openai[_-]?api[_-]?key|hetop[_-]?(?:api[_-]?key|pass(?:word)?|user)|password|passwd|secret|token|authorization|credentials)/i;

const textEncoder = new TextEncoder();

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isValidReviewId(id: unknown): id is string {
  return typeof id === 'string' && REVIEW_ID_REGEX.test(id);
}

export function isValidRecordId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.trim().length > 0 &&
    id.length <= 256 &&
    !hasControlChar(id)
  );
}

export function isValidPosition(pos: unknown): pos is number {
  return typeof pos === 'number' && Number.isInteger(pos) && pos >= 0;
}

export function utf8ByteLength(str: string): number {
  return textEncoder.encode(str).byteLength;
}

export function stripSensitiveKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitiveKeys(item));
  }
  if (isPlainObject(value)) {
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) continue;
      clean[key] = stripSensitiveKeys(val);
    }
    return clean;
  }
  return value;
}

export async function assertReviewOwnership(
  db: D1Database,
  userId: string,
  reviewId: string
): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS found FROM reviews WHERE user_id = ?1 AND id = ?2 LIMIT 1`)
    .bind(userId, reviewId)
    .first<{ readonly found: number }>();
  return Boolean(row);
}

export async function executeInBatches(
  db: D1Database,
  statements: readonly D1PreparedStatement[],
  chunkSize = D1_BATCH_CHUNK_SIZE
): Promise<void> {
  if (statements.length === 0) return;
  const safeChunkSize = Math.max(1, Math.min(D1_BATCH_CHUNK_SIZE, Math.floor(chunkSize)));
  for (let i = 0; i < statements.length; i += safeChunkSize) {
    const slice = statements.slice(i, i + safeChunkSize);
    await db.batch(slice);
  }
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
