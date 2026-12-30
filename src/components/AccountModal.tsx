import { useState } from 'react';
import { X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTranslation } from '../i18n';
import { computeUserInitials } from '../services/authService';
import LinkedAccountsPanel from './LinkedAccountsPanel';

interface AccountModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
}

export default function AccountModal({ isOpen, onClose }: AccountModalProps) {
  const { t } = useTranslation();
  const { user, clearLinkCallbackNotice } = useAuth();
  const [prevIsOpen, setPrevIsOpen] = useState<boolean>(isOpen);
  const [resetSignal, setResetSignal] = useState<number>(0);

  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setResetSignal((prev) => prev + 1);
    }
  }

  if (!isOpen || !user) return null;

  const handleClose = () => {
    clearLinkCallbackNotice();
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs"
    >
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg overflow-hidden shadow-xl flex flex-col max-h-[88vh]">
        {/* En-tête profil utilisateur */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 bg-slate-50/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-full bg-indigo-100 border border-indigo-200 text-indigo-800 text-xs font-bold flex items-center justify-center shrink-0">
              {computeUserInitials(user.displayName, user.email)}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  id="account-modal-title"
                  className="text-base font-bold text-slate-900 leading-tight truncate"
                >
                  {t.auth.accountModalTitle}
                </h2>
                {user.role === 'admin' && (
                  <span className="px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-[10px] font-semibold">
                    {t.auth.roleAdminBadge}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-700 font-medium truncate mt-0.5">
                {user.displayName}
              </p>
              <p className="text-[11px] text-slate-500 font-mono truncate">
                {user.email || t.auth.noEmailOrcidLabel}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label={t.auth.accountCloseBtn}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Corps : Comptes liés partagé */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1 text-sm text-slate-700">
          <LinkedAccountsPanel resetSignal={resetSignal} />
        </div>

        {/* Pied de modale */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50/70 flex justify-end">
          <button
            type="button"
            onClick={handleClose}
            className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
          >
            {t.auth.accountCloseBtn}
          </button>
        </div>
      </div>
    </div>
  );
}
