import { useCallback, useEffect, useRef } from 'react';
import type { UserSession } from '../types';
import { isCloudAccountEnabled, runCloudFetchThatCanOutlivePage } from '../utils/accountApi';
import {
  dispatchLumiCloudSynced,
  registerLumiCloudDirtyNotifier,
} from '../utils/lumiCloudDirty';
import {
  clearCloudDataDirty,
  consumePendingLumiUpload,
  markCloudDataDirty,
  peekPendingLumiUpload,
  readCloudDataOwner,
  readCloudDirtyVersion,
  writeCloudDataOwner,
} from '../utils/cloudSyncPending';
import { decideCloudBootstrap, lumiLocalAhead } from '../utils/cloudSyncPolicy';
import {
  commitSyncedLumiSnapshot,
  mergeLumiSnapshots,
  pullLumiFromCloud,
  pushLumiToCloud,
  readLocalLumiSnapshot,
  readLumiSyncRevision,
  writeLumiSyncRevision,
  type LumiSnapshot,
} from '../utils/lumiSync';

const PUSH_DEBOUNCE_MS = 300;
const PULL_INTERVAL_MS = 8_000;

function cloudSyncActive(session: UserSession): boolean {
  return isCloudAccountEnabled() && !session.isGuest && session.emailVerified === true;
}

function snapshotEmpty(snapshot: LumiSnapshot): boolean {
  return snapshot.desires.length === 0
    && snapshot.contacts.length === 0
    && snapshot.actionItems.length === 0
    && snapshot.feedbacks.length === 0;
}

export function useLumiCloudAutoSync(session: UserSession) {
  const active = cloudSyncActive(session);
  const accountEmail = (session.email ?? '').trim().toLowerCase();
  const pushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushAgain = useRef(false);
  const busyAccount = useRef('');
  const activeAccount = useRef(active ? accountEmail : '');
  activeAccount.current = active ? accountEmail : '';

  const isCurrentAccount = useCallback(
    () => activeAccount.current === accountEmail && accountEmail.length > 0,
    [accountEmail],
  );

  const reconcile = useCallback(async () => {
    if (!active || !isCurrentAccount()) return;
    if (busyAccount.current === accountEmail) return;
    busyAccount.current = accountEmail;
    try {
      const remote = await pullLumiFromCloud(accountEmail);
      if (!remote || !isCurrentAccount()) return;
      const dirtyVersion = readCloudDirtyVersion('lumi', accountEmail);
      const localOwnerEmail = readCloudDataOwner('lumi');
      const localRevision = readLumiSyncRevision(accountEmail);
      const local = await readLocalLumiSnapshot();
      const sameBase = () => isCurrentAccount()
        && readCloudDataOwner('lumi') === localOwnerEmail
        && readLumiSyncRevision(accountEmail) === localRevision;
      const unchanged = () => sameBase() && readCloudDirtyVersion('lumi', accountEmail) === dirtyVersion;
      if (!unchanged()) {
        flushAgain.current = true;
        return;
      }
      let action = decideCloudBootstrap({
        accountEmail,
        localOwnerEmail,
        pendingUpload: peekPendingLumiUpload(accountEmail),
        localDirty: dirtyVersion !== null,
        localEmpty: snapshotEmpty(local),
        localRevision,
        remoteRevision: remote.revision,
      });
      const sameAccount = localOwnerEmail.trim().toLowerCase() === accountEmail;
      if (
        sameAccount
        && (action === 'idle' || action === 'apply-remote')
        && lumiLocalAhead(remote.snapshot, local)
      ) {
        action = 'merge-and-push';
      }

      if (action === 'idle') return;
      const snapshot = action === 'apply-remote' ? remote.snapshot
        : action === 'merge-and-push' ? mergeLumiSnapshots(remote.snapshot, local) : local;
      let revision = remote.revision;
      const uploaded = action !== 'apply-remote';
      if (uploaded) {
        const result = await pushLumiToCloud(snapshot, revision, accountEmail);
        if ('conflict' in result) return;
        revision = result.revision;
      }
      const committed = await commitSyncedLumiSnapshot(snapshot, local, uploaded ? sameBase : unchanged, uploaded);
      if (!committed || !isCurrentAccount()) return;
      writeLumiSyncRevision(revision, accountEmail);
      writeCloudDataOwner('lumi', accountEmail);
      if (committed.changed) markCloudDataDirty('lumi', accountEmail);
      else clearCloudDataDirty('lumi', accountEmail, dirtyVersion);
      consumePendingLumiUpload(accountEmail);
      dispatchLumiCloudSynced();
    } catch (err) {
      console.warn('[lumi-sync] reconcile failed', err);
    } finally {
      if (busyAccount.current === accountEmail) busyAccount.current = '';
      if (flushAgain.current && isCurrentAccount()) {
        flushAgain.current = false;
        void runCloudFetchThatCanOutlivePage(() => reconcile());
      }
    }
  }, [active, accountEmail, isCurrentAccount]);

  const schedulePush = useCallback(() => {
    if (!active) return;
    markCloudDataDirty('lumi', accountEmail);
    if (pushTimer.current) clearTimeout(pushTimer.current);
    pushTimer.current = setTimeout(() => {
      pushTimer.current = null;
      void reconcile();
    }, PUSH_DEBOUNCE_MS);
  }, [active, accountEmail, reconcile, session]);

  useEffect(() => {
    registerLumiCloudDirtyNotifier(schedulePush);
    return () => registerLumiCloudDirtyNotifier(null);
  }, [schedulePush]);

  useEffect(() => () => {
    if (pushTimer.current) {
      clearTimeout(pushTimer.current);
      pushTimer.current = null;
    }
  }, [accountEmail]);

  useEffect(() => {
    if (!active) return;
    void reconcile();
  }, [active, accountEmail, reconcile]);

  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      void reconcile();
    }, PULL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [active, reconcile]);

  const flushNow = useCallback(() => {
    if (!active) return;
    if (pushTimer.current) {
      clearTimeout(pushTimer.current);
      pushTimer.current = null;
    }
    if (busyAccount.current === accountEmail) {
      flushAgain.current = true;
      return;
    }
    void runCloudFetchThatCanOutlivePage(() => reconcile());
  }, [active, accountEmail, reconcile]);

  useEffect(() => {
    if (!active) return;
    const onResume = () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
        return;
      }
      void reconcile();
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('freeze', flushNow);
    window.addEventListener('pageshow', onResume);
    window.addEventListener('focus', onResume);
    window.addEventListener('online', onResume);
    return () => {
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('pagehide', flushNow);
      window.removeEventListener('freeze', flushNow);
      window.removeEventListener('pageshow', onResume);
      window.removeEventListener('focus', onResume);
      window.removeEventListener('online', onResume);
    };
  }, [active, flushNow, reconcile]);
}
