export type OnboardingStep = 1 | 2 | 3;

export const ONBOARDING_VIDEO_SEEN_KEY = 'meshcraft_onboarding_video_seen_v1';
export const ONBOARDING_RESUME_STEP_KEY = 'meshcraft_onboarding_resume_step_v1';
export const ONBOARDING_COMPLETED_KEY = 'meshcraft_onboarding_completed_v1';

/** Durée de validité du marqueur de reprise post-redirection OAuth (30 min). */
export const ONBOARDING_RESUME_TTL_MS = 30 * 60 * 1000;

export const VIDEO_TUTORIAL_YOUTUBE_ID = 'o72DAvBTWrk';
export const VIDEO_TUTORIAL_DURATION = '08:11';

export type VideoChapterKey =
  | 'presentation'
  | 'step1'
  | 'step2'
  | 'step3'
  | 'step4'
  | 'reviews'
  | 'account';

export interface VideoChapterSpec {
  readonly key: VideoChapterKey;
  readonly startSeconds: number;
  readonly timecode: string;
}

export const VIDEO_TUTORIAL_CHAPTERS: readonly VideoChapterSpec[] = [
  { key: 'presentation', startSeconds: 0, timecode: '00:00' },
  { key: 'step1', startSeconds: 34, timecode: '00:34' },
  { key: 'step2', startSeconds: 92, timecode: '01:32' },
  { key: 'step3', startSeconds: 213, timecode: '03:33' },
  { key: 'step4', startSeconds: 329, timecode: '05:29' },
  { key: 'reviews', startSeconds: 454, timecode: '07:34' },
  { key: 'account', startSeconds: 468, timecode: '07:48' }
];

export function buildYouTubeNoCookieEmbedUrl(startSeconds: number): string {
  const safeStart = Math.max(0, Math.floor(Number.isFinite(startSeconds) ? startSeconds : 0));
  return `https://www.youtube-nocookie.com/embed/${VIDEO_TUTORIAL_YOUTUBE_ID}?start=${safeStart}&autoplay=1&rel=0`;
}

function scopedStorageKey(baseKey: string, userId?: string | null): string {
  const cleanId = (userId || '').trim();
  return cleanId ? `${baseKey}:${cleanId}` : baseKey;
}

function safeGetStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return (globalThis as unknown as { localStorage?: Storage }).localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export function readOnboardingVideoSeen(userId?: string | null): boolean {
  const storage = safeGetStorage();
  if (!storage) return false;
  try {
    return storage.getItem(scopedStorageKey(ONBOARDING_VIDEO_SEEN_KEY, userId)) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingVideoSeen(userId?: string | null): void {
  const storage = safeGetStorage();
  if (!storage) return;
  try {
    storage.setItem(scopedStorageKey(ONBOARDING_VIDEO_SEEN_KEY, userId), '1');
  } catch {
    // Stockage indisponible (navigation privée stricte) : no-op silencieux
  }
}

export function readOnboardingCompleted(userId?: string | null): boolean {
  const storage = safeGetStorage();
  if (!storage) return false;
  try {
    return storage.getItem(scopedStorageKey(ONBOARDING_COMPLETED_KEY, userId)) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingCompleted(userId?: string | null): void {
  const storage = safeGetStorage();
  if (!storage) return;
  try {
    storage.setItem(scopedStorageKey(ONBOARDING_COMPLETED_KEY, userId), '1');
    storage.setItem(scopedStorageKey(ONBOARDING_VIDEO_SEEN_KEY, userId), '1');
    storage.removeItem(scopedStorageKey(ONBOARDING_RESUME_STEP_KEY, userId));
    storage.removeItem(ONBOARDING_RESUME_STEP_KEY);
  } catch {
    // no-op
  }
}

interface StoredResumePayload {
  readonly step: OnboardingStep;
  readonly expiresAt: number;
}

export function readOnboardingResumeStep(
  userId?: string | null,
  nowMs: number = Date.now()
): OnboardingStep | null {
  const storage = safeGetStorage();
  if (!storage) return null;
  const key = scopedStorageKey(ONBOARDING_RESUME_STEP_KEY, userId);
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredResumePayload>;
    if (
      (parsed.step === 1 || parsed.step === 2 || parsed.step === 3) &&
      typeof parsed.expiresAt === 'number' &&
      Number.isFinite(parsed.expiresAt)
    ) {
      if (parsed.expiresAt > nowMs) {
        return parsed.step;
      }
      storage.removeItem(key);
      return null;
    }
    storage.removeItem(key);
  } catch {
    try {
      storage.removeItem(key);
    } catch {
      // no-op
    }
  }
  return null;
}

export function writeOnboardingResumeStep(
  step: OnboardingStep,
  userId?: string | null,
  nowMs: number = Date.now()
): void {
  const storage = safeGetStorage();
  if (!storage) return;
  try {
    const payload: StoredResumePayload = {
      step,
      expiresAt: nowMs + ONBOARDING_RESUME_TTL_MS
    };
    storage.setItem(
      scopedStorageKey(ONBOARDING_RESUME_STEP_KEY, userId),
      JSON.stringify(payload)
    );
    // Réinitialise le drapeau `completed` pour permettre la reprise de l'étape 3/3 après redirection OAuth
    storage.removeItem(scopedStorageKey(ONBOARDING_COMPLETED_KEY, userId));
    storage.removeItem(ONBOARDING_COMPLETED_KEY);
  } catch {
    // no-op
  }
}

export function clearOnboardingResumeStep(userId?: string | null): void {
  const storage = safeGetStorage();
  if (!storage) return;
  try {
    storage.removeItem(scopedStorageKey(ONBOARDING_RESUME_STEP_KEY, userId));
    storage.removeItem(ONBOARDING_RESUME_STEP_KEY);
  } catch {
    // no-op
  }
}

/**
 * Purge les anciennes clés d'onboarding non scopées (`meshcraft_onboarding_*_v1`) au logout
 * pour garantir une isolation stricte entre comptes sur un même navigateur.
 */
export function purgeLegacyUnscopedOnboardingKeys(): void {
  const storage = safeGetStorage();
  if (!storage) return;
  try {
    storage.removeItem(ONBOARDING_VIDEO_SEEN_KEY);
    storage.removeItem(ONBOARDING_RESUME_STEP_KEY);
    storage.removeItem(ONBOARDING_COMPLETED_KEY);
  } catch {
    // no-op
  }
}

export interface OnboardingInitialDecision {
  readonly shouldOpen: boolean;
  readonly initialStep: OnboardingStep;
}

/**
 * Matrice de décision déterministe au montage (après résolution de AuthGate et chargement des secrets) :
 * - Cas A : reprise post-OAuth sur étape 3/3 (resumeStep === 3, non terminé, clés valides) -> ouvre sur 3/3.
 * - Cas B : clés API non valides -> ouvre sur 2/3 si la vidéo a déjà été vue, sinon sur 1/3.
 * - Cas C : compte déjà configuré (clés valides et pas de reprise étape 3/3) -> accès direct à l'outil.
 */
export function resolveInitialOnboardingState(params: {
  readonly allRequiredSecretsValidated: boolean;
  readonly videoSeen: boolean;
  readonly resumeStep: OnboardingStep | null;
  readonly completed: boolean;
}): OnboardingInitialDecision {
  if (params.resumeStep === 3 && !params.completed && params.allRequiredSecretsValidated) {
    return { shouldOpen: true, initialStep: 3 };
  }
  if (!params.allRequiredSecretsValidated) {
    return { shouldOpen: true, initialStep: params.videoSeen ? 2 : 1 };
  }
  return { shouldOpen: false, initialStep: 1 };
}
