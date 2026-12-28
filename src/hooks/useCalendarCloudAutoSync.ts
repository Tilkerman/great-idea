import { useCallback, useEffect, useRef } from 'react';
import type { UserSession } from '../types';
import { commitSyncedTasks, getAllTasks } from '../db';
import { isCloudAccountEnabled, runCloudFetchThatCanOutlivePage } from '../utils/accountApi';
import {
  clearCloudDataDirty,
  consumePendingCalendarUpload,
  markCloudDataDirty,
  peekPendingCalendarUpload,
  readCloudDataOwner,
  readCloudDirtyVersion,
  writeCloudDataOwner,
} from '../utils/cloudSyncPending';
import { calendarLocalAhead, decideCloudBootstrap, mergeCalendarChanges, recoverUnsentCalendarTasks } from '../utils/cloudSyncPolicy';
import { collapseHourTitleClones } from '../utils/dedupeHourClones';
import {
  pullCalendarFromCloud,
  pushCalendarToCloud,
  readCalendarBaseIds,
  readCalendarSyncRevision,
  writeCalendarBaseIds,
  writeCalendarSyncRevision,
} from '../utils/calendarSync';

const PUSH_DEBOUNCE_MS = 300;
const PULL_INTERVAL_MS = 8_000;
const RETRY_MS = 1_200;

let schedulePushRef: (() => void) | null = null;

function persistCalendarDirtyFromSession() {
  try {
    const raw = localStorage.getItem('tili-session');
    if (!raw) return;
    const session = JSON.parse(raw) as { isGuest?: boolean; email?: string; emailVerified?: boolean };
    if (session.isGuest || !session.email || session.emailVerified !== true) return;
    markCloudDataDirty('calendar', session.email);
  } catch {
    /* private mode */
  }
}

/** Call after any local calendar task mutation (cloud account). */
export function notifyCalendarCloudDirty() {
  persistCalendarDirtyFromSession();
  schedulePushRef?.();
}

function cloudSyncActive(session: UserSession): boolean {
  return isCloudAccountEnabled() && !session.isGuest && session.emailVerified === true;
}

export function useCalendarCloudAutoSync(session: UserSession, refreshTasks: () => Promise<void>, recovering: boolean) {
  const active = cloudSyncActive(session);
  const accountEmail = (session.email ?? '').trim().toLowerCase();
  const pushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushAgain = useRef(false);
  const retryLeft = useRef(0);
  const busyAccount = useRef('');
  const activeAccount = useRef(active ? accountEmail : '');
  activeAccount.current = active ? accountEmail : '';

  const isCurrentAccount = useCallback(
    () => activeAccount.current === accountEmail && accountEmail.length > 0,
    [accountEmail],
  );

  const reconcile = useCallback(async (): Promise<void> => {
    if (!active || !isCurrentAccount()) return;
    if (busyAccount.current === accountEmail) return;
    busyAccount.current = accountEmail;
    let retry = false;
    const askAgain = () => {
      flushAgain.current = true;
    };
    try {
      const remote = await pullCalendarFromCloud(accountEmail);
      if (!remote || !isCurrentAccount()) return;
      const dirtyVersion = readCloudDirtyVersion('calendar', accountEmail);
      const localOwnerEmail = readCloudDataOwner('calendar');
      const localRevision = readCalendarSyncRevision(accountEmail);
      const localTasks = await getAllTasks();
      const sameBase = () => isCurrentAccount()
        && readCloudDataOwner('calendar') === localOwnerEmail
        && readCalendarSyncRevision(accountEmail) === localRevision;
      const unchanged = () => sameBase() && readCloudDirtyVersion('calendar', accountEmail) === dirtyVersion;
      if (!unchanged()) {
        askAgain();
        return;
      }
      let action = decideCloudBootstrap({
        accountEmail,
        localOwnerEmail,
        pendingUpload: peekPendingCalendarUpload(accountEmail),
        localDirty: dirtyVersion !== null,
        localEmpty: localTasks.length === 0,
        localRevision,
        remoteRevision: remote.revision,
      });
      const base = readCalendarBaseIds(localRevision, accountEmail);
      const sameAccount = localOwnerEmail.trim().toLowerCase() === accountEmail;
      if (
        sameAccount
        && (action === 'idle' || action === 'apply-remote')
        && calendarLocalAhead(remote.snapshot, localTasks, base)
      ) {
        action = 'merge-and-push';
      }
      const recovered = action === 'idle' && recovering
        ? recoverUnsentCalendarTasks(remote.snapshot, localTasks, base) : null;
      if (action === 'idle' && !recovered) {
        if (!base) writeCalendarBaseIds(localRevision, accountEmail, remote.snapshot);
        return;
      }
      const snapshot = recovered ?? collapseHourTitleClones(action === 'apply-remote' ? remote.snapshot
        : action === 'merge-and-push' ? mergeCalendarChanges(remote.snapshot, localTasks, base)
          : localTasks).tasks;
      let revision = remote.revision;
      const uploaded = action !== 'apply-remote';
      if (uploaded) {
        const result = await pushCalendarToCloud(snapshot, revision, accountEmail);
        if ('conflict' in result) {
          retry = true;
          return;
        }
        revision = result.revision;
        const before = new Map(localTasks.map((task) => [task.id, task.updatedAt || task.createdAt || '']));
        const latest = await getAllTasks();
        const editedWhileSending = latest.some((task) => {
          const stamp = task.updatedAt || task.createdAt || '';
          const prev = before.get(task.id);
          return prev == null || stamp > prev;
        });
        if (editedWhileSending) {
          markCloudDataDirty('calendar', accountEmail);
          askAgain();
        }
      }
      const committed = await commitSyncedTasks(snapshot, localTasks, uploaded ? sameBase : unchanged, uploaded);
      if (!committed || !isCurrentAccount()) return;
      writeCalendarBaseIds(revision, accountEmail, snapshot);
      writeCalendarSyncRevision(revision, accountEmail);
      writeCloudDataOwner('calendar', accountEmail);
      if (committed.changed || flushAgain.current) {
        markCloudDataDirty('calendar', accountEmail);
        retry = true;
      }
      else clearCloudDataDirty('calendar', accountEmail, dirtyVersion);
      window.dispatchEvent(new Event('tili-calendar-cloud-pushed'));
      consumePendingCalendarUpload(accountEmail);
      await refreshTasks();
    } catch (err) {
      console.warn('[calendar-sync] reconcile failed', err);
      if (retryLeft.current > 0) {
        retryLeft.current -= 1;
        askAgain();
      } else {
        retry = true;
      }
    } finally {
      if (busyAccount.current === accountEmail) busyAccount.current = '';
      const again = flushAgain.current;
      flushAgain.current = false;
      if (again && isCurrentAccount()) {
        retryLeft.current = Math.max(retryLeft.current, 2);
        void runCloudFetchThatCanOutlivePage(() => reconcile());
        return;
      }
      retryLeft.current = 0;
      if (retry && isCurrentAccount() && !pushTimer.current) {
        pushTimer.current = setTimeout(() => {
          pushTimer.current = null;
          void reconcile();
        }, RETRY_MS);
      }
    }
  }, [active, accountEmail, isCurrentAccount, refreshTasks, recovering]);

  const schedulePush = useCallback(() => {
    if (!active) return;
    markCloudDataDirty('calendar', accountEmail);
    if (pushTimer.current) clearTimeout(pushTimer.current);
    pushTimer.current = setTimeout(() => {
      pushTimer.current = null;
      void reconcile();
    }, PUSH_DEBOUNCE_MS);
  }, [active, accountEmail, reconcile, session]);

  useEffect(() => {
    schedulePushRef = schedulePush;
    return () => {
      if (schedulePushRef === schedulePush) schedulePushRef = null;
    };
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
