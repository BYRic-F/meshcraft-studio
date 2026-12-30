import { useState } from 'react';
import {
  Play,
  PlayCircle,
  Shield,
  Stethoscope
} from 'lucide-react';
import { useTranslation } from '../i18n';
import {
  VIDEO_TUTORIAL_CHAPTERS,
  VIDEO_TUTORIAL_DURATION,
  buildYouTubeNoCookieEmbedUrl,
  getChapterIndexForWizardStep,
  type VideoChapterKey
} from '../services/onboardingState';

export interface VideoTutorialContentProps {
  /** Étape active du workflow (1–4) lors d'une réouverture autonome depuis le menu compte. */
  readonly contextualWizardStep?: 1 | 2 | 3 | 4;
}

export default function VideoTutorialContent({
  contextualWizardStep
}: VideoTutorialContentProps) {
  const { locale, t } = useTranslation();
  const initialChapterIndex = contextualWizardStep
    ? getChapterIndexForWizardStep(contextualWizardStep)
    : 0;

  const [selectedChapterIdx, setSelectedChapterIdx] = useState<number>(initialChapterIndex);
  const [isPlayerLoaded, setIsPlayerLoaded] = useState<boolean>(false);
  const [embedStartSeconds, setEmbedStartSeconds] = useState<number>(
    VIDEO_TUTORIAL_CHAPTERS[initialChapterIndex]?.startSeconds ?? 0
  );
  const [embedSessionNonce, setEmbedSessionNonce] = useState<number>(0);

  const chapterLabel = (key: VideoChapterKey): string => t.videoTutorial.chapters[key];

  const handlePlayAtChapter = (chapterIndex: number) => {
    const chapter = VIDEO_TUTORIAL_CHAPTERS[chapterIndex] ?? VIDEO_TUTORIAL_CHAPTERS[0];
    setSelectedChapterIdx(chapterIndex);
    setEmbedStartSeconds(chapter.startSeconds);
    setIsPlayerLoaded(true);
    setEmbedSessionNonce((prev) => prev + 1);
  };

  const activeChapter = VIDEO_TUTORIAL_CHAPTERS[selectedChapterIdx] ?? VIDEO_TUTORIAL_CHAPTERS[0];
  const durationBadge = locale === 'en' ? `${VIDEO_TUTORIAL_DURATION} · FR` : VIDEO_TUTORIAL_DURATION;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Colonne gauche (8/12) : Façade locale 100 % sans appel réseau -> iframe youtube-nocookie au clic */}
        <div className="lg:col-span-8 space-y-2">
          <div className="relative aspect-video w-full rounded-xl overflow-hidden border border-slate-200 bg-slate-900 shadow-xs">
            {isPlayerLoaded ? (
              <iframe
                key={`${embedStartSeconds}-${embedSessionNonce}`}
                src={buildYouTubeNoCookieEmbedUrl(embedStartSeconds)}
                title={t.videoTutorial.iframeTitle}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
                className="w-full h-full border-0"
              />
            ) : (
              <button
                type="button"
                onClick={() => handlePlayAtChapter(selectedChapterIdx)}
                aria-label={t.videoTutorial.playAriaLabel}
                className="group relative w-full h-full text-left flex flex-col justify-between p-5 sm:p-7 bg-slate-900 hover:bg-slate-900/95 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                {/* Motif géométrique académique discret en SVG pur (0 requête externe) */}
                <svg
                  aria-hidden="true"
                  viewBox="0 0 800 450"
                  preserveAspectRatio="xMidYMid slice"
                  className="pointer-events-none absolute inset-0 w-full h-full opacity-20"
                >
                  <defs>
                    <pattern id="meshcraft-video-grid" width="36" height="36" patternUnits="userSpaceOnUse">
                      <path d="M 36 0 L 0 0 0 36" fill="none" stroke="#94a3b8" strokeWidth="0.6" />
                    </pattern>
                  </defs>
                  <rect width="800" height="450" fill="url(#meshcraft-video-grid)" />
                  <circle cx="680" cy="80" r="140" fill="#4f46e5" fillOpacity="0.35" />
                  <circle cx="110" cy="390" r="120" fill="#6366f1" fillOpacity="0.22" />
                </svg>

                {/* Barre supérieure de la façade */}
                <div className="relative z-10 flex items-center justify-between gap-3">
                  <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-800/90 border border-slate-700/80 text-slate-200 text-[11px] font-semibold">
                    <Stethoscope className="w-3.5 h-3.5 text-indigo-400" />
                    <span>MeSHcraft Studio</span>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg bg-slate-800/90 border border-slate-700/80 font-mono text-[11px] font-semibold text-slate-200">
                    {durationBadge}
                  </span>
                </div>

                {/* Centre : bouton Lecture sobre & schéma 4 étapes */}
                <div className="relative z-10 flex flex-col items-center justify-center text-center gap-3.5 my-auto py-2">
                  <span className="w-16 h-16 rounded-2xl bg-indigo-600 group-hover:bg-indigo-500 text-white shadow-lg flex items-center justify-center transition-transform group-hover:scale-105">
                    <Play className="w-7 h-7 fill-current ml-0.5" />
                  </span>
                  <div className="space-y-1 max-w-md">
                    <div className="text-sm sm:text-base font-bold text-white tracking-tight">
                      {t.videoTutorial.facadeTitle}
                    </div>
                    <div className="text-xs text-slate-300">
                      {t.videoTutorial.facadeChapterPreview
                        .replace('{timecode}', activeChapter.timecode)
                        .replace('{chapter}', chapterLabel(activeChapter.key))}
                    </div>
                  </div>
                  <div className="hidden sm:flex items-center gap-1.5 text-[10px] font-medium text-slate-300/90 pt-1">
                    {(['1 · PICO', '2 · MeSH', '3 · Rayyan', '4 · PRISMA / RoB'] as const).map(
                      (pill, idx) => (
                        <span key={pill} className="inline-flex items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded bg-slate-800/80 border border-slate-700/70">
                            {pill}
                          </span>
                          {idx < 3 && <span className="text-slate-600">›</span>}
                        </span>
                      )
                    )}
                  </div>
                </div>

                {/* Mention confidentialité sans cookie */}
                <div className="relative z-10 flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
                  <Shield className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span>{t.videoTutorial.privacyFacadeNote}</span>
                </div>
              </button>
            )}
          </div>

          <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <PlayCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>
              {t.videoTutorial.activeChapterCaption
                .replace('{timecode}', activeChapter.timecode)
                .replace('{chapter}', chapterLabel(activeChapter.key))}
            </span>
          </p>
        </div>

        {/* Colonne droite (4/12) : Sommaire vertical des 7 chapitres */}
        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-slate-50/70 overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-slate-200 bg-white flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-900">
              {t.videoTutorial.chaptersHeading}
            </span>
            <span className="font-mono text-[11px] font-semibold text-slate-500">
              {durationBadge}
            </span>
          </div>
          <nav aria-label={t.videoTutorial.chaptersHeading} className="p-2 space-y-1">
            {VIDEO_TUTORIAL_CHAPTERS.map((chapter, idx) => {
              const isSelected = idx === selectedChapterIdx;
              const isCurrentStepChapter =
                Boolean(contextualWizardStep) && chapter.wizardStep === contextualWizardStep;

              return (
                <button
                  key={chapter.key}
                  type="button"
                  onClick={() => handlePlayAtChapter(idx)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg border transition-colors cursor-pointer flex items-start gap-2.5 ${
                    isSelected
                      ? 'bg-indigo-50 border-indigo-200 text-indigo-950 shadow-2xs'
                      : 'bg-white/80 border-transparent hover:border-slate-200 hover:bg-white text-slate-700'
                  }`}
                >
                  <span
                    className={`font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded shrink-0 mt-0.5 ${
                      isSelected
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {chapter.timecode}
                  </span>
                  <span className="text-xs leading-snug flex-1 min-w-0">
                    <span className={isSelected ? 'font-semibold' : 'font-medium'}>
                      {chapterLabel(chapter.key)}
                    </span>
                    {isCurrentStepChapter && (
                      <span className="ml-1.5 inline-block px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-700 text-[10px] font-semibold align-middle">
                        {t.videoTutorial.currentStepBadge}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>
    </div>
  );
}
