import { useEffect } from 'react';
import { PlayCircle, X } from 'lucide-react';
import { useTranslation } from '../i18n';
import { VIDEO_TUTORIAL_DURATION } from '../services/onboardingState';
import VideoTutorialContent from './VideoTutorialContent';

export interface VideoTutorialModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly wizardStep?: 1 | 2 | 3 | 4;
}

export default function VideoTutorialModal({
  isOpen,
  onClose,
  wizardStep
}: VideoTutorialModalProps) {
  const { locale, t } = useTranslation();

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const durationBadge = locale === 'en' ? `${VIDEO_TUTORIAL_DURATION} · FR` : VIDEO_TUTORIAL_DURATION;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="video-tutorial-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-xs"
    >
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-5xl overflow-hidden shadow-xl flex flex-col max-h-[92vh]">
        {/* En-tête sobre */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-600 shrink-0">
              <PlayCircle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  id="video-tutorial-modal-title"
                  className="text-base font-bold text-slate-900 tracking-tight"
                >
                  {t.videoTutorial.modalTitle}
                </h2>
                <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 font-mono text-[10px] font-semibold text-slate-600">
                  {durationBadge}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {t.videoTutorial.modalSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.videoTutorial.closeBtn}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Corps : lecteur vidéo + sommaire 7 chapitres */}
        <div className="p-6 overflow-y-auto flex-1">
          <VideoTutorialContent contextualWizardStep={wizardStep} />
        </div>

        {/* Pied de modale */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50/70 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
          >
            {t.videoTutorial.closeBtn}
          </button>
        </div>
      </div>
    </div>
  );
}
