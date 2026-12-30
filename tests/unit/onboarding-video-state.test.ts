import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ONBOARDING_COMPLETED_KEY,
  ONBOARDING_RESUME_STEP_KEY,
  ONBOARDING_RESUME_TTL_MS,
  ONBOARDING_VIDEO_SEEN_KEY,
  VIDEO_TUTORIAL_CHAPTERS,
  buildYouTubeNoCookieEmbedUrl,
  clearOnboardingResumeStep,
  markOnboardingCompleted,
  markOnboardingVideoSeen,
  purgeLegacyUnscopedOnboardingKeys,
  readOnboardingCompleted,
  readOnboardingResumeStep,
  readOnboardingVideoSeen,
  resolveInitialOnboardingState,
  writeOnboardingResumeStep
} from '../../src/services/onboardingState';
import {
  getAiConfig,
  saveAiConfig
} from '../../src/services/aiConfigService';
import {
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL
} from '../../src/services/openAiClient';
import {
  hasLoadedServerSecretsStatus,
  resetCachedSecretsStatus,
  subscribeSecretsStatus
} from '../../src/services/secretsService';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

describe('Onboarding 3 étapes & Tutoriel vidéo YouTube sans cookie', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('1. Matrice de décision initiale (Cas A / B / C) & résilience OAuth', () => {
    it('Cas B1 : clés non valides et vidéo non vue -> ouvre sur Étape 1/3', () => {
      const decision = resolveInitialOnboardingState({
        allRequiredSecretsValidated: false,
        videoSeen: false,
        resumeStep: null,
        completed: false
      });
      expect(decision).toEqual({ shouldOpen: true, initialStep: 1 });
    });

    it('Cas B2 : clés non valides après passage étape 1 -> rouvre directement sur Étape 2/3', () => {
      markOnboardingVideoSeen('user-1');
      expect(readOnboardingVideoSeen('user-1')).toBe(true);
      expect(readOnboardingVideoSeen('user-2')).toBe(false);

      const decision = resolveInitialOnboardingState({
        allRequiredSecretsValidated: false,
        videoSeen: readOnboardingVideoSeen('user-1'),
        resumeStep: null,
        completed: false
      });
      expect(decision).toEqual({ shouldOpen: true, initialStep: 2 });
    });

    it('Cas A : retour de redirection OAuth avec resume_step=3 -> rouvre directement sur Étape 3/3', () => {
      const now = 1_700_000_000_000;
      writeOnboardingResumeStep(3, 'user-1', now);
      expect(readOnboardingResumeStep('user-1', now + 60_000)).toBe(3);

      const decision = resolveInitialOnboardingState({
        allRequiredSecretsValidated: true,
        videoSeen: true,
        resumeStep: readOnboardingResumeStep('user-1', now + 60_000),
        completed: readOnboardingCompleted('user-1')
      });
      expect(decision).toEqual({ shouldOpen: true, initialStep: 3 });

      // Expiration automatique après 30 min (TTL)
      expect(readOnboardingResumeStep('user-1', now + ONBOARDING_RESUME_TTL_MS + 1)).toBeNull();
    });

    it('Cas C : compte déjà configuré ou onboarding terminé -> ne rouvre pas le wizard', () => {
      writeOnboardingResumeStep(3, 'user-1');
      markOnboardingCompleted('user-1');

      expect(readOnboardingCompleted('user-1')).toBe(true);
      expect(readOnboardingResumeStep('user-1')).toBeNull();

      const decision = resolveInitialOnboardingState({
        allRequiredSecretsValidated: true,
        videoSeen: readOnboardingVideoSeen('user-1'),
        resumeStep: readOnboardingResumeStep('user-1'),
        completed: readOnboardingCompleted('user-1')
      });
      expect(decision).toEqual({ shouldOpen: false, initialStep: 1 });

      // Nettoyage manuel explicite de resumeStep
      writeOnboardingResumeStep(3, 'user-2');
      clearOnboardingResumeStep('user-2');
      expect(readOnboardingResumeStep('user-2')).toBeNull();
    });

    it('P1-6 : cloisonne strictement par userId, ignore raw="3" sans TTL, efface completed sur writeOnboardingResumeStep(3) et purge les clés legacy', () => {
      // Clés legacy non scopées présentes sur le navigateur (ex. compte précédent)
      localStorage.setItem(ONBOARDING_VIDEO_SEEN_KEY, '1');
      localStorage.setItem(ONBOARDING_COMPLETED_KEY, '1');
      localStorage.setItem(ONBOARDING_RESUME_STEP_KEY, '3');

      // Nouveau compte user-fresh : ne doit JAMAIS hériter des clés non scopées
      expect(readOnboardingVideoSeen('user-fresh')).toBe(false);
      expect(readOnboardingCompleted('user-fresh')).toBe(false);
      expect(readOnboardingResumeStep('user-fresh')).toBeNull();

      // Rejet strict de raw === '3' sans TTL même sur clé scopée
      localStorage.setItem(`${ONBOARDING_RESUME_STEP_KEY}:user-fresh`, '3');
      expect(readOnboardingResumeStep('user-fresh')).toBeNull();

      // Un utilisateur ayant déjà complété l'onboarding qui repasse par 3/3 (liaison OAuth)
      // voit son drapeau `completed` réinitialisé par writeOnboardingResumeStep(3, userId)
      markOnboardingCompleted('user-returning');
      expect(readOnboardingCompleted('user-returning')).toBe(true);
      const now = 1_700_000_000_000;
      writeOnboardingResumeStep(3, 'user-returning', now);
      expect(readOnboardingCompleted('user-returning')).toBe(false);
      expect(readOnboardingResumeStep('user-returning', now + 5_000)).toBe(3);

      const decision = resolveInitialOnboardingState({
        allRequiredSecretsValidated: true,
        videoSeen: readOnboardingVideoSeen('user-returning'),
        resumeStep: readOnboardingResumeStep('user-returning', now + 5_000),
        completed: readOnboardingCompleted('user-returning')
      });
      expect(decision).toEqual({ shouldOpen: true, initialStep: 3 });

      // Purge explicite des clés legacy non scopées au logout (sans affecter les clés scopées)
      purgeLegacyUnscopedOnboardingKeys();
      expect(localStorage.getItem(ONBOARDING_VIDEO_SEEN_KEY)).toBeNull();
      expect(localStorage.getItem(ONBOARDING_COMPLETED_KEY)).toBeNull();
      expect(localStorage.getItem(ONBOARDING_RESUME_STEP_KEY)).toBeNull();
      expect(readOnboardingResumeStep('user-returning', now + 5_000)).toBe(3);
    });
  });

  describe('2. Chapitres vidéo & URL YouTube sans cookie', () => {
    it('expose les 7 raccourcis de chapitres et construit une URL youtube-nocookie.com', () => {
      expect(VIDEO_TUTORIAL_CHAPTERS).toHaveLength(7);
      expect(VIDEO_TUTORIAL_CHAPTERS.map((c) => c.startSeconds)).toEqual([
        0, 34, 92, 213, 329, 454, 468
      ]);

      expect(buildYouTubeNoCookieEmbedUrl(0)).toBe(
        'https://www.youtube-nocookie.com/embed/o72DAvBTWrk?start=0&autoplay=1&rel=0'
      );
      expect(buildYouTubeNoCookieEmbedUrl(92)).toBe(
        'https://www.youtube-nocookie.com/embed/o72DAvBTWrk?start=92&autoplay=1&rel=0'
      );
    });
  });

  describe('3. Garde-fou CSP & Referrer-Policy dans public/_headers', () => {
    it('autorise strictement frame-src youtube-nocookie.com et Referrer-Policy strict-origin-when-cross-origin sans ouvrir img-src ni connect-src', () => {
      const headersPath = path.resolve(process.cwd(), 'public', '_headers');
      const content = fs.readFileSync(headersPath, 'utf8');
      expect(content).toContain('frame-src https://www.youtube-nocookie.com');
      expect(content).toContain('Referrer-Policy: strict-origin-when-cross-origin');
      expect(content).toContain("img-src 'self' data: blob:;");
      expect(content).not.toContain('i.ytimg.com');
      expect(content).toContain("connect-src 'self';");
    });
  });

  describe('4. Anti-régression hydratation secrets & ouverture intempestive Étape 2/3', () => {
    it('saveAiConfig({ fastModel, reasoningModel }) sans apiKey n émet aucun événement secretsStatus et garde hasLoadedServerSecretsStatus() === false', () => {
      resetCachedSecretsStatus();
      expect(hasLoadedServerSecretsStatus()).toBe(false);

      const emitted: unknown[] = [];
      const unsubscribe = subscribeSecretsStatus((next) => {
        emitted.push(next);
      });

      try {
        const saved = saveAiConfig({
          fastModel: DEFAULT_FAST_MODEL,
          reasoningModel: DEFAULT_REASONING_MODEL
        });
        expect(saved.fastModel).toBe(DEFAULT_FAST_MODEL);
        expect(saved.reasoningModel).toBe(DEFAULT_REASONING_MODEL);
        expect(emitted).toHaveLength(0);
        expect(hasLoadedServerSecretsStatus()).toBe(false);

        // Un patch partiel sur un seul modèle préserve l'autre modèle en mémoire
        const partial = saveAiConfig({ fastModel: DEFAULT_FAST_MODEL });
        expect(partial.reasoningModel).toBe(getAiConfig().reasoningModel);
        expect(emitted).toHaveLength(0);
      } finally {
        unsubscribe();
      }
    });

    it('couvre les 4 scénarios d onboarding (3/3 + localStorage vide, < 3/3 -> 1/3 puis 2/3, maintien pendant < 3/3 -> 3/3, retour OAuth 3/3)', () => {
      // Scénario 1 : 3/3 validés en D1 + localStorage vierge (autre PC / navigation privée) -> ne s'ouvre JAMAIS
      expect(
        resolveInitialOnboardingState({
          allRequiredSecretsValidated: true,
          videoSeen: readOnboardingVideoSeen('user-clean'),
          resumeStep: readOnboardingResumeStep('user-clean'),
          completed: readOnboardingCompleted('user-clean')
        })
      ).toEqual({ shouldOpen: false, initialStep: 1 });

      // Scénario 2 : < 3/3 -> ouvre 1/3 puis 2/3 après avoir vu la vidéo
      expect(
        resolveInitialOnboardingState({
          allRequiredSecretsValidated: false,
          videoSeen: false,
          resumeStep: null,
          completed: false
        })
      ).toEqual({ shouldOpen: true, initialStep: 1 });

      markOnboardingVideoSeen('user-new');
      expect(
        resolveInitialOnboardingState({
          allRequiredSecretsValidated: false,
          videoSeen: readOnboardingVideoSeen('user-new'),
          resumeStep: null,
          completed: false
        })
      ).toEqual({ shouldOpen: true, initialStep: 2 });

      // Scénario 3 : retour OAuth étape 3/3 (resumeStep === 3 avec TTL valide + 3/3 validés) -> rouvre 3/3
      const now = 1_700_000_000_000;
      writeOnboardingResumeStep(3, 'user-oauth', now);
      expect(
        resolveInitialOnboardingState({
          allRequiredSecretsValidated: true,
          videoSeen: true,
          resumeStep: readOnboardingResumeStep('user-oauth', now + 10_000),
          completed: readOnboardingCompleted('user-oauth')
        })
      ).toEqual({ shouldOpen: true, initialStep: 3 });

      // Scénario 4 (contrat statique AuthContext & App) :
      // - AuthContext n'étale plus ...getAiConfig() dans saveAiConfig et expose secretsLoaded
      // - App.tsx utilise secretsLoaded (jamais secretsStatus !== null) et ne ferme pas une modale déjà ouverte
      //   lors de la transition < 3/3 -> 3/3 afin de laisser l'utilisateur passer à l'étape 3/3
      const authCtxSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src', 'contexts', 'AuthContext.tsx'),
        'utf8'
      );
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src', 'App.tsx'), 'utf8');
      expect(authCtxSrc).not.toContain('...currentAi');
      expect(authCtxSrc).toContain('hasLoadedServerSecretsStatus()');
      expect(appSrc).toContain('const serverSecretsLoaded = secretsLoaded;');
      expect(appSrc).not.toContain('const serverSecretsLoaded = secretsStatus !== null;');
    });
  });
});
