/**
 * Bus de synchronisation inter-onglets (BroadcastChannel avec repli sur `storage` event).
 *
 * Couvre deux cas critiques sur un même navigateur :
 * 1. Bascule / déconnexion de compte (`auth_changed`) : chaque onglet ouvert invalide
 *    immédiatement son adaptateur D1/IDB et resynchronise sa session (anti-fuite inter-comptes).
 * 2. Écriture d'une revue / brouillon sur le même compte (`review_saved`) : les onglets inactifs
 *    annulent leurs debounces périmés et savent qu'un autre onglet a écrit plus récemment.
 */

export const CROSS_TAB_CHANNEL_NAME = 'meshcraft_sync_v1';
export const CROSS_TAB_STORAGE_KEY = 'meshcraft_cross_tab_event_v1';

export type CrossTabSyncEvent =
  | {
      readonly type: 'auth_changed';
      readonly userId: string | null;
      readonly reason: 'login' | 'logout' | 'session_expired';
      readonly senderTabId: string;
      readonly ts: number;
    }
  | {
      readonly type: 'review_saved';
      readonly userId: string;
      readonly reviewId: string;
      readonly updatedAt: number;
      readonly senderTabId: string;
      readonly ts: number;
    };

export type CrossTabSyncEventInput =
  | {
      readonly type: 'auth_changed';
      readonly userId: string | null;
      readonly reason: 'login' | 'logout' | 'session_expired';
    }
  | {
      readonly type: 'review_saved';
      readonly userId: string;
      readonly reviewId: string;
      readonly updatedAt: number;
    };

const TAB_INSTANCE_ID = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

export function getCurrentTabInstanceId(): string {
  return TAB_INSTANCE_ID;
}

function isValidCrossTabEvent(raw: unknown): raw is CrossTabSyncEvent {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.senderTabId !== 'string' || typeof obj.ts !== 'number') return false;
  if (obj.type === 'auth_changed') {
    return (
      (obj.userId === null || typeof obj.userId === 'string') &&
      (obj.reason === 'login' || obj.reason === 'logout' || obj.reason === 'session_expired')
    );
  }
  if (obj.type === 'review_saved') {
    return (
      typeof obj.userId === 'string' &&
      typeof obj.reviewId === 'string' &&
      typeof obj.updatedAt === 'number'
    );
  }
  return false;
}

function safeLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function broadcastCrossTabEvent(input: CrossTabSyncEventInput): void {
  const payload: CrossTabSyncEvent =
    input.type === 'auth_changed'
      ? {
          type: 'auth_changed',
          userId: input.userId,
          reason: input.reason,
          senderTabId: TAB_INSTANCE_ID,
          ts: Date.now()
        }
      : {
          type: 'review_saved',
          userId: input.userId,
          reviewId: input.reviewId,
          updatedAt: input.updatedAt,
          senderTabId: TAB_INSTANCE_ID,
          ts: Date.now()
        };

  let sentViaBroadcastChannel = false;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(CROSS_TAB_CHANNEL_NAME);
      ch.postMessage(payload);
      ch.close();
      sentViaBroadcastChannel = true;
    }
  } catch {
    // Repli storage ci-dessous
  }

  // Toujours émettre via localStorage si BroadcastChannel est indisponible
  if (!sentViaBroadcastChannel) {
    const storage = safeLocalStorage();
    if (storage) {
      try {
        storage.setItem(CROSS_TAB_STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // Quota ou navigation privée stricte : no-op
      }
    }
  }
}

export function subscribeCrossTabEvents(
  listener: (event: CrossTabSyncEvent) => void
): () => void {
  const deliver = (raw: unknown): void => {
    if (!isValidCrossTabEvent(raw)) return;
    if (raw.senderTabId === TAB_INSTANCE_ID) return;
    listener(raw);
  };

  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(CROSS_TAB_CHANNEL_NAME);
      channel.onmessage = (msg: MessageEvent) => {
        deliver(msg.data);
      };
    }
  } catch {
    channel = null;
  }

  const onStorage = (ev: StorageEvent): void => {
    if (ev.key !== CROSS_TAB_STORAGE_KEY || !ev.newValue) return;
    try {
      deliver(JSON.parse(ev.newValue));
    } catch {
      // Ignore payload malformé
    }
  };

  const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  if (hasWindow) {
    window.addEventListener('storage', onStorage);
  }

  return () => {
    if (channel) {
      try {
        channel.close();
      } catch {
        // no-op
      }
    }
    if (hasWindow) {
      window.removeEventListener('storage', onStorage);
    }
  };
}
