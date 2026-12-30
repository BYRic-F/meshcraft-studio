import { useEffect, useRef, useState } from 'react';
import {
  Stethoscope,
  History,
  Settings,
  Check,
  Globe,
  ShieldCheck,
  LogOut,
  Cloud,
  CloudOff,
  RefreshCw,
  AlertTriangle,
  Link2,
  PlayCircle
} from 'lucide-react';
import { useTranslation, type LocaleCode } from '../i18n';
import { canAccessWizardStep } from '../services/multiAgentWorkflow';
import { computeUserInitials, type AuthUser } from '../services/authService';
import type { CloudSyncState } from '../services/cloudReviewStorageAdapter';

export type WizardStepNumber = 1 | 2 | 3 | 4;

export interface HeaderProps {
  readonly wizardStep: WizardStepNumber;
  readonly onSelectWizardStep: (step: WizardStepNumber) => void;
  readonly hasResults: boolean;
  readonly isPicoStale?: boolean;
  readonly isPubMedCountStale?: boolean;
  readonly isUpdatingQuery?: boolean;
  readonly onOpenHistory: () => void;
  readonly onOpenPrerequisites?: () => void;
  readonly onOpenAiSettings?: () => void;
  readonly isHetopConnected?: boolean;
  readonly hasNcbiKey?: boolean;
  readonly isAiOnline?: boolean;
  readonly aiProvider?: string;
  readonly historyCount: number;
  readonly hasUnsavedNamedReviewChanges?: boolean;
  readonly isGenerating: boolean;
  readonly user?: AuthUser | null;
  readonly adminPendingCount?: number;
  readonly onOpenAdminModal?: () => void;
  readonly onOpenAccountModal?: () => void;
  readonly onOpenVideoTutorial?: () => void;
  readonly onLogout?: () => void;
  readonly onLocaleChange?: (nextLocale: LocaleCode) => void;
  readonly syncState?: CloudSyncState;
  readonly onRetrySync?: () => void;
}

export default function Header({
  wizardStep,
  onSelectWizardStep,
  hasResults,
  isPicoStale = false,
  isPubMedCountStale = false,
  isUpdatingQuery = false,
  onOpenHistory,
  onOpenPrerequisites,
  onOpenAiSettings,
  isHetopConnected,
  hasNcbiKey,
  isAiOnline,
  historyCount,
  hasUnsavedNamedReviewChanges = false,
  isGenerating,
  user,
  adminPendingCount = 0,
  onOpenAdminModal,
  onOpenAccountModal,
  onOpenVideoTutorial,
  onLogout,
  onLocaleChange,
  syncState,
  onRetrySync
}: HeaderProps) {
  const { locale, setLocale, t } = useTranslation();
  const [isUserMenuOpen, setIsUserMenuOpen] = useState<boolean>(false);
  const userMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isUserMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setIsUserMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsUserMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isUserMenuOpen]);

  const handleToggleLocale = () => {
    const nextLocale: LocaleCode = locale === 'fr' ? 'en' : 'fr';
    setLocale(nextLocale);
    onLocaleChange?.(nextLocale);
  };

  const accessState = {
    hasResults,
    isGenerating,
    isPicoStale,
    isPubMedCountStale,
    isUpdatingQuery,
    currentStep: wizardStep
  };
  const steps: ReadonlyArray<{ readonly num: WizardStepNumber; readonly label: string; readonly enabled: boolean }> = [
    { num: 1, label: t.header.step1Short, enabled: canAccessWizardStep(1, accessState) },
    { num: 2, label: t.header.step2Short, enabled: canAccessWizardStep(2, accessState) },
    { num: 3, label: t.header.step3Short, enabled: canAccessWizardStep(3, accessState) },
    { num: 4, label: t.header.step4Short, enabled: canAccessWizardStep(4, accessState) }
  ];

  const getBlockedTitle = (stepNum: WizardStepNumber): string | undefined => {
    if (isPicoStale && stepNum > 1) return t.header.picoStaleStepBlockedTitle;
    if ((isPubMedCountStale || isUpdatingQuery) && stepNum >= 3) {
      return t.step2.step3BlockedRecountHint;
    }
    return undefined;
  };

  const isAllConnected = Boolean(isAiOnline && (hasNcbiKey || isHetopConnected));

  return (
    <header className="border-b border-slate-200 bg-white/95 backdrop-blur-md sticky top-0 z-30 shadow-2xs">
      <div className={`${wizardStep === 4 ? 'max-w-[1440px]' : 'max-w-7xl'} mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4`}>
        {/* Logo & identité clinique */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            disabled={isGenerating}
            onClick={() => onSelectWizardStep(1)}
            className="w-9 h-9 rounded-lg bg-indigo-600 flex items-center justify-center text-white shadow-xs hover:bg-indigo-700 disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <Stethoscope className="w-5 h-5" />
          </button>
          <div>
            <div className="text-base font-bold text-slate-900 tracking-tight leading-tight">
              {t.appTitle}
            </div>
            <p className="text-[11px] text-slate-500 hidden md:block leading-tight">
              {t.appSubtitle}
            </p>
          </div>
        </div>

        {/* Stepper central interactif sur une ligne en desktop */}
        <nav aria-label="Progress" className="hidden lg:flex items-center bg-slate-100/80 p-1 rounded-xl border border-slate-200/80 shrink-0">
          {steps.map((s, idx) => {
            const isActive = wizardStep === s.num;
            const isCompleted = hasResults && wizardStep > s.num;
            return (
              <div key={s.num} className="flex items-center">
                <button
                  type="button"
                  disabled={!s.enabled}
                  title={getBlockedTitle(s.num)}
                  onClick={() => s.enabled && onSelectWizardStep(s.num)}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                    isActive
                      ? 'bg-white text-indigo-700 shadow-xs border border-slate-200/80 cursor-pointer'
                      : s.enabled
                        ? 'text-slate-600 hover:text-slate-900 hover:bg-white/60 cursor-pointer'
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
                  <span>{s.label}</span>
                </button>
                {idx < steps.length - 1 && (
                  <span className="mx-0.5 text-slate-300 select-none">›</span>
                )}
              </div>
            );
          })}
        </nav>

        {/* Actions sobres à droite : Historique, Synchronisation, Menu compte & paramètres */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isGenerating}
            onClick={onOpenHistory}
            title={hasUnsavedNamedReviewChanges ? t.header.unsavedNamedReviewTitle : undefined}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed text-slate-700 text-xs font-medium transition-colors cursor-pointer"
          >
            <History className="w-3.5 h-3.5 text-slate-500" />
            <span className="hidden sm:inline">{t.header.historyBtn}</span>
            {hasUnsavedNamedReviewChanges && (
              <span
                aria-label={t.header.unsavedNamedReviewTitle}
                className="w-2 h-2 rounded-full bg-amber-500 shrink-0"
              />
            )}
            {historyCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-slate-100 text-slate-700 text-[10px] font-bold">
                {historyCount}
              </span>
            )}
          </button>

          {syncState && (
            <div
              className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium ${
                syncState.status === 'synced'
                  ? 'border-emerald-200 bg-emerald-50/60 text-emerald-800'
                  : syncState.status === 'syncing'
                    ? 'border-indigo-200 bg-indigo-50/60 text-indigo-800'
                    : syncState.status === 'offline'
                      ? 'border-amber-200 bg-amber-50 text-amber-900'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
              title={
                syncState.status === 'synced'
                  ? t.sync.synced
                  : syncState.status === 'syncing'
                    ? t.sync.syncing
                    : syncState.status === 'offline'
                      ? t.sync.offline
                      : syncState.reason === 'payload_too_large'
                        ? t.sync.payloadTooLarge
                        : t.sync.error
              }
            >
              {syncState.status === 'synced' && <Cloud className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
              {syncState.status === 'syncing' && <RefreshCw className="w-3.5 h-3.5 text-indigo-600 animate-spin shrink-0" />}
              {syncState.status === 'offline' && <CloudOff className="w-3.5 h-3.5 text-amber-600 shrink-0" />}
              {syncState.status === 'error' && <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />}
              <span className="hidden xl:inline whitespace-nowrap">
                {syncState.status === 'synced'
                  ? t.sync.synced
                  : syncState.status === 'syncing'
                    ? t.sync.syncing
                    : syncState.status === 'offline'
                      ? t.sync.offline
                      : syncState.reason === 'payload_too_large'
                        ? t.sync.payloadTooLarge
                        : t.sync.error}
              </span>
              {(syncState.status === 'offline' || syncState.status === 'error') && onRetrySync && (
                <button
                  type="button"
                  onClick={onRetrySync}
                  className="ml-0.5 px-1.5 py-0.5 rounded bg-white/90 hover:bg-white border border-current/20 text-[10px] font-semibold cursor-pointer"
                >
                  {t.sync.retryBtn}
                </button>
              )}
            </div>
          )}

          {user ? (
            <div ref={userMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setIsUserMenuOpen((prev) => !prev)}
                aria-expanded={isUserMenuOpen}
                title={user.email || user.displayName}
                className="relative w-8 h-8 rounded-full bg-indigo-100 border border-indigo-200 hover:bg-indigo-200/80 text-indigo-800 text-xs font-bold flex items-center justify-center transition-colors cursor-pointer"
              >
                <span>{computeUserInitials(user.displayName, user.email)}</span>
                <span
                  aria-hidden="true"
                  className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-white ${
                    isAiOnline ? (isAllConnected ? 'bg-emerald-500' : 'bg-amber-500') : 'bg-rose-500'
                  }`}
                />
                {user.role === 'admin' && adminPendingCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-white text-[9px] font-bold flex items-center justify-center ring-2 ring-white">
                    {adminPendingCount}
                  </span>
                )}
              </button>

              {isUserMenuOpen && (
                <div className="absolute right-0 mt-2 w-64 rounded-xl border border-slate-200 bg-white shadow-lg py-2 z-40">
                  <div className="px-3.5 py-2 border-b border-slate-100 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-slate-900 truncate">
                        {user.displayName}
                      </span>
                      {user.role === 'admin' && (
                        <span className="px-1.5 py-0.2 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-[10px] font-semibold">
                          {t.auth.roleAdminBadge}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono truncate">
                      {user.email || t.auth.noEmailOrcidLabel}
                    </div>
                  </div>
                  <div className="px-2 pt-1.5 space-y-1">
                    {(onOpenAiSettings || onOpenPrerequisites) && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsUserMenuOpen(false);
                          (onOpenAiSettings || onOpenPrerequisites)?.();
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Settings className="w-3.5 h-3.5 text-slate-500" />
                          <span>{t.header.settingsBtn}</span>
                        </span>
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            isAiOnline ? (isAllConnected ? 'bg-emerald-500' : 'bg-amber-500') : 'bg-rose-500'
                          }`}
                        />
                      </button>
                    )}

                    {user.role === 'admin' && onOpenAdminModal && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsUserMenuOpen(false);
                          onOpenAdminModal();
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-indigo-800 hover:bg-indigo-50 transition-colors cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-2">
                          <ShieldCheck className="w-3.5 h-3.5 text-indigo-600" />
                          <span>{t.auth.adminAccessBtn}</span>
                        </span>
                        {adminPendingCount > 0 && (
                          <span className="min-w-[18px] text-center leading-4 px-1.5 rounded-full bg-amber-500 text-white text-[10px] font-bold">
                            {adminPendingCount}
                          </span>
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        handleToggleLocale();
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Globe className="w-3.5 h-3.5 text-slate-500" />
                        <span>{t.header.languageMenuItem}</span>
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 text-[10px] font-bold uppercase">
                        {locale}
                      </span>
                    </button>

                    {onOpenVideoTutorial && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsUserMenuOpen(false);
                          onOpenVideoTutorial();
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-2">
                          <PlayCircle className="w-3.5 h-3.5 text-indigo-600" />
                          <span>{t.header.videoTutorialMenuItem}</span>
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-slate-600 text-[10px] font-semibold">
                          {t.header.videoTutorialDurationShort}
                        </span>
                      </button>
                    )}

                    {(onOpenAccountModal || onLogout) && (
                      <div className="my-1 border-t border-slate-100" />
                    )}

                    {onOpenAccountModal && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsUserMenuOpen(false);
                          onOpenAccountModal();
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                      >
                        <Link2 className="w-3.5 h-3.5 text-indigo-600" />
                        <span>{t.auth.accountMenuItem}</span>
                      </button>
                    )}
                    {onLogout && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsUserMenuOpen(false);
                          onLogout();
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>{t.auth.signOutBtn}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={handleToggleLocale}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
              >
                <Globe className="w-3.5 h-3.5 text-slate-500" />
                <span className="uppercase">{locale}</span>
              </button>

              <button
                type="button"
                onClick={onOpenAiSettings || onOpenPrerequisites}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium transition-colors cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5 text-slate-300" />
                <span className="hidden sm:inline">{t.header.settingsBtn}</span>
                <span
                  className={`w-2 h-2 rounded-full ${
                    isAiOnline ? (isAllConnected ? 'bg-emerald-400' : 'bg-amber-400') : 'bg-rose-400'
                  }`}
                />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Barre d'étapes compacte sur mobile/tablette */}
      <div className="lg:hidden border-t border-slate-100 bg-slate-50 px-3 py-1.5 flex items-center justify-between gap-1 overflow-x-auto">
        {steps.map(s => {
          const isActive = wizardStep === s.num;
          return (
            <button
              key={s.num}
              type="button"
              disabled={!s.enabled}
              title={getBlockedTitle(s.num)}
              onClick={() => s.enabled && onSelectWizardStep(s.num)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap ${
                isActive
                  ? 'bg-indigo-600 text-white'
                  : s.enabled
                    ? 'text-slate-600 hover:bg-white'
                    : 'text-slate-400 opacity-50'
              }`}
            >
              <span>{s.num}.</span>
              <span>{s.label}</span>
            </button>
          );
        })}
      </div>
    </header>
  );
}
