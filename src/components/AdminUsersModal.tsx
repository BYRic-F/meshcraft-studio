import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  X,
  XCircle
} from 'lucide-react';
import {
  computeUserInitials,
  fetchAdminUsers,
  updateAdminUserStatus,
  type AdminUserAction,
  type AdminUserListItem
} from '../services/authService';
import { useTranslation } from '../i18n';

interface AdminUsersModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onPendingCountChange?: (count: number) => void;
}

type StatusFilterTab = 'pending' | 'approved' | 'blocked' | 'all';

export default function AdminUsersModal({
  isOpen,
  onClose,
  onPendingCountChange
}: AdminUsersModalProps) {
  const { locale, t } = useTranslation();
  const [users, setUsers] = useState<readonly AdminUserListItem[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<StatusFilterTab>('pending');
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [notesByUserId, setNotesByUserId] = useState<Record<string, string>>({});

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await fetchAdminUsers();
      setUsers(data.users);
      setCurrentUserId(data.currentUserId);
      onPendingCountChange?.(data.pendingCount);
    } catch {
      setErrorMsg(t.adminModal.loadError);
    } finally {
      setLoading(false);
    }
  }, [onPendingCountChange, t.adminModal.loadError]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    fetchAdminUsers()
      .then((data) => {
        if (!active) return;
        setErrorMsg(null);
        setUsers(data.users);
        setCurrentUserId(data.currentUserId);
        onPendingCountChange?.(data.pendingCount);
      })
      .catch(() => {
        if (active) setErrorMsg(t.adminModal.loadError);
      });
    return () => {
      active = false;
    };
  }, [isOpen, onPendingCountChange, t.adminModal.loadError]);

  if (!isOpen) return null;

  const pendingCount = users.filter((u) => u.status === 'pending').length;
  const approvedCount = users.filter((u) => u.status === 'approved').length;
  const blockedCount = users.filter((u) => u.status === 'rejected' || u.status === 'revoked').length;

  const filteredUsers = users.filter((u) => {
    if (activeTab === 'pending') return u.status === 'pending';
    if (activeTab === 'approved') return u.status === 'approved';
    if (activeTab === 'blocked') return u.status === 'rejected' || u.status === 'revoked';
    return true;
  });

  const handleAction = async (userId: string, action: AdminUserAction) => {
    setBusyUserId(userId);
    setErrorMsg(null);
    try {
      const note = notesByUserId[userId] || '';
      await updateAdminUserStatus(userId, action, note);
      setNotesByUserId((prev) => {
        const next = { ...prev };
        delete next[userId];
        return next;
      });
      await loadUsers();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : t.adminModal.loadError);
    } finally {
      setBusyUserId(null);
    }
  };

  const renderStatusBadge = (status: AdminUserListItem['status']) => {
    if (status === 'approved') {
      return (
        <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold">
          {t.adminModal.statusApproved}
        </span>
      );
    }
    if (status === 'pending') {
      return (
        <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold">
          {t.adminModal.statusPending}
        </span>
      );
    }
    return (
      <span className="px-2 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-semibold">
        {status === 'rejected' ? t.adminModal.statusRejected : t.adminModal.statusRevoked}
      </span>
    );
  };

  const formatDate = (ts: number) => {
    try {
      return new Date(ts).toLocaleDateString(locale === 'en' ? 'en-GB' : 'fr-FR');
    } catch {
      return '';
    }
  };

  const tabs: ReadonlyArray<{ readonly id: StatusFilterTab; readonly label: string; readonly count: number }> = [
    { id: 'pending', label: t.adminModal.tabPending, count: pendingCount },
    { id: 'approved', label: t.adminModal.tabApproved, count: approvedCount },
    { id: 'blocked', label: t.adminModal.tabBlocked, count: blockedCount },
    { id: 'all', label: t.adminModal.tabAll, count: users.length }
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl overflow-hidden shadow-xl flex flex-col max-h-[88vh]">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 bg-slate-50/70">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-600 shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 leading-tight">{t.adminModal.title}</h2>
              <p className="text-xs text-slate-500 mt-0.5">{t.adminModal.subtitle}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadUsers()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-medium transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t.adminModal.refreshBtn}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t.adminModal.closeBtn}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="px-6 pt-3 pb-2 border-b border-slate-200 flex flex-wrap gap-1.5 bg-white">
          {tabs.map((tab) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                    isSelected ? 'bg-indigo-500 text-white' : 'bg-white text-slate-700'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-3">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium">
              {errorMsg}
            </div>
          )}

          {filteredUsers.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              {t.adminModal.emptyList}
            </div>
          ) : (
            filteredUsers.map((item) => {
              const isProtected = item.id === currentUserId || item.isRootAdmin;
              const isBusy = busyUserId === item.id;
              return (
                <div
                  key={item.id}
                  className="p-4 rounded-xl border border-slate-200 bg-white space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-xs font-bold flex items-center justify-center shrink-0">
                        {computeUserInitials(item.displayName, item.email)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 truncate">
                            {item.displayName}
                          </span>
                          {renderStatusBadge(item.status)}
                          {item.isRootAdmin && (
                            <span className="px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 text-[10px] font-semibold">
                              {t.adminModal.rootAdminBadge}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-600 font-mono truncate">
                          {item.email || t.adminModal.noEmailLabel}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span>
                            {t.adminModal.createdAtPrefix} {formatDate(item.createdAt)}
                          </span>
                          {item.providers.length > 0 && <span>· {item.providers.join(', ')}</span>}
                          <span>
                            · {t.adminModal.lastLoginPrefix}{' '}
                            {item.last_login_at ? formatDate(item.last_login_at) : t.adminModal.lastLoginNever}
                          </span>
                          <span className="font-medium text-slate-500">
                            · {item.reviews_count}{' '}
                            {item.reviews_count === 1
                              ? t.adminModal.reviewsCountSingular
                              : t.adminModal.reviewsCountPlural}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {item.status !== 'approved' && (
                        <button
                          type="button"
                          disabled={isBusy || item.id === currentUserId}
                          title={item.id === currentUserId ? t.adminModal.selfProtectedHint : undefined}
                          onClick={() => void handleAction(item.id, 'approve')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{t.adminModal.approveBtn}</span>
                        </button>
                      )}

                      {item.status === 'pending' && (
                        <button
                          type="button"
                          disabled={isBusy || isProtected}
                          title={isProtected ? t.adminModal.selfProtectedHint : undefined}
                          onClick={() => void handleAction(item.id, 'reject')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-40 disabled:cursor-not-allowed text-rose-700 text-xs font-semibold transition-colors cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>{t.adminModal.rejectBtn}</span>
                        </button>
                      )}

                      {item.status === 'approved' && (
                        <button
                          type="button"
                          disabled={isBusy || isProtected}
                          title={isProtected ? t.adminModal.selfProtectedHint : undefined}
                          onClick={() => void handleAction(item.id, 'revoke')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-40 disabled:cursor-not-allowed text-rose-700 text-xs font-semibold transition-colors cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>{t.adminModal.revokeBtn}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {item.request_note && (
                    <div className="text-xs text-indigo-950 bg-indigo-50/60 border border-indigo-200/80 rounded-lg px-3 py-2">
                      <span className="font-semibold text-indigo-900">{t.adminModal.requestNoteLabel} :</span>{' '}
                      {item.request_note}
                    </div>
                  )}

                  {!isProtected && (
                    <input
                      type="text"
                      maxLength={300}
                      value={notesByUserId[item.id] ?? ''}
                      onChange={(e) =>
                        setNotesByUserId((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      placeholder={t.adminModal.notePlaceholder}
                      className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-indigo-500 focus:outline-none text-xs text-slate-700"
                    />
                  )}

                  {item.statusNote && (
                    <div className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg px-2.5 py-1.5">
                      <span className="font-semibold text-slate-700">{t.auth.adminNoteLabel} :</span>{' '}
                      {item.statusNote}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
