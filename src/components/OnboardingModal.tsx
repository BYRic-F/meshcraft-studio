import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Info,
  LogOut,
  Stethoscope
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTranslation } from '../i18n';
import {
  markOnboardingCompleted,
  markOnboardingVideoSeen,
  writeOnboardingResumeStep,
  type OnboardingStep
} from '../services/onboardingState';
import LinkedAccountsPanel from './LinkedAccountsPanel';
import PrerequisitesModal from './PrerequisitesModal';
import VideoTutorialContent from './VideoTutorialContent';

export interface OnboardingModalProps {
  readonly isOpen: boolean;
  readonly step: OnboardingStep;
  readonly onStepChange: (nextStep: OnboardingStep) => void;
  readonly allRequiredSecretsValidated: boolean;
  readonly onKeysValidated: () => void;
  readonly onComplete: () => void;
}

export default function OnboardingModal({
  isOpen,
  step,
  onStepChange,
  allRequiredSecretsValidated,
  onKeysValidated,
  onComplete
}: OnboardingModalProps) {
  const { t } = useTranslation();
  const { user, logout, clearLinkCallbackNotice } = useAuth();
  const userId = user?.id ?? null;
  const [isStep2Validating, setIsStep2Validating] = useState<boolean>(false);

  // Accessibilité clavier : Escape uniquement permis à l'étape 3/3 (lorsque les clés API sont déjà validées)
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && step === 3 && allRequiredSecretsValidated) {
        event.preventDefault();
        markOnboardingCompleted(userId);
        clearLinkCallbackNotice();
        onComplete();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, step, allRequiredSecretsValidated, userId, clearLinkCallbackNotice, onComplete]);

  if (!isOpen) return null;

  const steps: ReadonlyArray<{ readonly num: OnboardingStep; readonly label: string }> = [
    { num: 1, label: t.onboarding.step1Short },
    { num: 2, label: t.onboarding.step2Short },
    { num: 3, label: t.onboarding.step3Short }
  ];

  const handleGoFromStep1To2 = () => {
    markOnboardingVideoSeen(userId);
    onStepChange(2);
  };

  const handleGoFromStep2To3 = () => {
    markOnboardingVideoSeen(userId);
    writeOnboardingResumeStep(3, userId);
    onStepChange(3);
  };

  const handleBeforeOAuthRedirect = () => {
    markOnboardingVideoSeen(userId);
    writeOnboardingResumeStep(3, userId);
  };

  const handleFinish = () => {
    markOnboardingCompleted(userId);
    clearLinkCallbackNotice();
    onComplete();
  };

  const currentHeadingTitle =
    step === 1
      ? t.onboarding.step1Title
      : step === 2
        ? t.onboarding.step2Title
        : t.onboarding.step3Title;

  const currentHeadingSubtitle =
    step === 1
      ? t.onboarding.step1Subtitle
      : step === 2
        ? t.onboarding.step2Subtitle
        : t.onboarding.step3Subtitle;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-50/95 backdrop-blur-xs"
    >
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-5xl overflow-hidden shadow-xl flex flex-col max-h-[92vh]">
        {/* En-tête sobre avec stepper 1/3 -> 2/3 -> 3/3 */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 space-y-3.5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-600 flex items-center justify-center text-white shrink-0 shadow-2xs">
                <Stethoscope className="w-5 h-5" />
              </div>
              <div className="space-y-0.5">
                <h2
                  id="onboarding-modal-title"
                  className="text-base sm:text-lg font-bold text-slate-900 tracking-tight"
                >
                  {currentHeadingTitle}
                </h2>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {currentHeadingSubtitle}
                </p>
              </div>
            </div>

            {/* Stepper académique 3 étapes */}
            <nav
              aria-label={t.onboarding.stepperAriaLabel}
              className="inline-flex items-center bg-white p-1 rounded-xl border border-slate-200/90 shrink-0 self-start md:self-center"
            >
              {steps.map((s, idx) => {
                const isActive = step === s.num;
                const isCompleted =
                  (s.num === 1 && step > 1) ||
                  (s.num === 2 && allRequiredSecretsValidated && step > 2);
                const canJump =
                  !isStep2Validating &&
                  (s.num === 1 ||
                    s.num === 2 ||
                    (s.num === 3 && allRequiredSecretsValidated));

                return (
                  <div key={s.num} className="flex items-center">
                    <button
                      type="button"
                      disabled={!canJump}
                      aria-current={isActive ? 'step' : undefined}
                      onClick={() => {
                        if (!canJump || s.num === step) return;
                        if (step === 1 && s.num > 1) markOnboardingVideoSeen(userId);
                        if (s.num === 3) writeOnboardingResumeStep(3, userId);
                        onStepChange(s.num);
                      }}
                      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                        isActive
                          ? 'bg-indigo-50 text-indigo-700 border border-indigo-200/80 cursor-default'
                          : canJump
                            ? 'text-slate-600 hover:text-slate-900 hover:bg-slate-50 cursor-pointer'
                            : 'text-slate-400 cursor-not-allowed opacity-60'
                      }`}
                    >
                      <span
                        className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 ${
                          isActive
                            ? 'bg-indigo-600 text-white'
                            : isCompleted
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {isCompleted ? <Check className="w-3 h-3" /> : s.num}
                      </span>
                      <span>
                        {t.onboarding.stepCounterPrefix.replace('{n}', String(s.num))} · {s.label}
                      </span>
                    </button>
                    {idx < steps.length - 1 && (
                      <span className="mx-0.5 text-slate-300 select-none">›</span>
                    )}
                  </div>
                );
              })}
            </nav>

            <button
              type="button"
              onClick={() => { void logout(); }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:border-rose-200 text-slate-600 hover:text-rose-700 text-xs font-medium transition-colors cursor-pointer shrink-0 self-start md:self-center"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{t.auth.signOutBtn}</span>
            </button>
          </div>
        </div>

        {/* Étape 1/3 : Découverte (vidéo facultative) */}
        {step === 1 && (
          <>
            <div className="p-6 overflow-y-auto flex-1 space-y-4">
              <VideoTutorialContent />
              <div className="px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 flex items-start gap-2.5 text-xs text-slate-700 leading-relaxed">
                <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                <span>{t.onboarding.step1ReturnHint}</span>
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <span className="text-[11px] text-slate-500">
                {t.onboarding.step1FooterHint}
              </span>
              <button
                type="button"
                onClick={handleGoFromStep1To2}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer shrink-0"
              >
                <span>{t.onboarding.nextBtn}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </>
        )}

        {/* Étape 2/3 : Clés API (seule étape bloquante, réutilise PrerequisitesModal en mode embedded) */}
        {step === 2 && (
          <PrerequisitesModal
            isOpen={true}
            embedded={true}
            onSuccess={onKeysValidated}
            onBack={() => {
              if (!isStep2Validating) onStepChange(1);
            }}
            onNextStep={handleGoFromStep2To3}
            onValidatingChange={setIsStep2Validating}
          />
        )}

        {/* Étape 3/3 : Comptes liés (facultative, résiliente aux redirections OAuth pleine page) */}
        {step === 3 && (
          <>
            <div className="p-6 overflow-y-auto flex-1 space-y-4">
              <div className="max-w-2xl mx-auto space-y-4">
                <div className="px-4 py-3 rounded-xl bg-indigo-50/60 border border-indigo-200/80 flex items-start gap-2.5 text-xs text-indigo-950 leading-relaxed">
                  <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                  <span>{t.onboarding.step3InfoBanner}</span>
                </div>

                <LinkedAccountsPanel
                  subtitleOverride={t.onboarding.step3LinkedSubtitle}
                  onBeforeOAuthRedirect={handleBeforeOAuthRedirect}
                />
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => onStepChange(2)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer self-start sm:self-auto"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{t.onboarding.backBtn}</span>
              </button>

              <button
                type="button"
                onClick={handleFinish}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer shrink-0"
              >
                <span>{t.onboarding.finishBtn}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
