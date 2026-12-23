import { markCloudDataDirty } from './cloudSyncPending';

let notifier: (() => void) | null = null;

export function registerLumiCloudDirtyNotifier(fn: (() => void) | null) {
  notifier = fn;
}

function persistLumiDirtyFromSession() {
  try {
    const raw = localStorage.getItem('tili-session');
    if (!raw) return;
    const session = JSON.parse(raw) as { isGuest?: boolean; email?: string; emailVerified?: boolean };
    if (session.isGuest || !session.email || session.emailVerified !== true) return;
    markCloudDataDirty('lumi', session.email);
  } catch {
    /* private mode */
  }
}

export function notifyLumiCloudDirty() {
  persistLumiDirtyFromSession();
  notifier?.();
}

export function dispatchLumiCloudSynced() {
  window.dispatchEvent(new Event('tili-lumi-cloud-sync'));
}
