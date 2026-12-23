import type { Task } from '../types';
import { collapseHourTitleClones } from './dedupeHourClones';

export type CloudBootstrapAction = 'apply-remote' | 'push-local' | 'merge-and-push' | 'idle';

export type CloudBootstrapState = {
  accountEmail: string;
  localOwnerEmail: string;
  pendingUpload: boolean;
  localDirty: boolean;
  localEmpty: boolean;
  localRevision: number;
  remoteRevision: number;
};

function identity(email: string): string {
  return email.trim().toLowerCase();
}

export function canPushLocalSnapshot(
  accountEmail: string,
  localOwnerEmail: string,
  pendingUpload: boolean,
): boolean {
  const account = identity(accountEmail);
  const owner = identity(localOwnerEmail);
  return owner === account || (!owner && pendingUpload);
}

/**
 * The server is authoritative unless this browser explicitly carries a
 * one-time guest migration created during registration.
 *
 * Pending upload may copy local data only into an empty cloud of the same
 * (or still unowned) account. Switching A → B always loads B from the server,
 * even when both revisions are 0 and leftover tasks are still on screen.
 */
export function decideCloudBootstrap(state: CloudBootstrapState): CloudBootstrapAction {
  const account = identity(state.accountEmail);
  const owner = identity(state.localOwnerEmail);
  const emptyCloud = state.remoteRevision === 0;

  if (state.pendingUpload && emptyCloud && !state.localEmpty
    && canPushLocalSnapshot(account, owner, state.pendingUpload)) {
    return 'push-local';
  }

  if (owner !== account) return 'apply-remote';

  const canPush = canPushLocalSnapshot(account, owner, state.pendingUpload);
  const revMismatch = state.remoteRevision !== state.localRevision;

  // Lagging device with local edits: keep both the server snapshot and the
  // new local task, then upload the union. Never skip the server snapshot.
  if (state.localDirty && canPush && revMismatch) return 'merge-and-push';
  if (state.localDirty && canPush) return 'push-local';
  if (revMismatch) return 'apply-remote';
  return 'idle';
}

function stamp(row: { updatedAt?: string; createdAt?: string; completedAt?: string | null }): string {
  return row.updatedAt || row.completedAt || row.createdAt || '';
}

export function mergeById<T extends { id: string; updatedAt?: string; createdAt?: string }>(
  remote: T[],
  local: T[],
): T[] {
  const map = new Map<string, T>();
  for (const row of remote) {
    if (row?.id) map.set(row.id, row);
  }
  for (const row of local) {
    if (!row?.id) continue;
    const prev = map.get(row.id);
    if (!prev || stamp(row) >= stamp(prev)) map.set(row.id, row);
  }
  return [...map.values()];
}

export function mergeTaskSnapshots(remote: Task[], local: Task[]): Task[] {
  return collapseHourTitleClones(mergeById(remote, local)).tasks;
}

export function mergeCalendarChanges(remote: Task[], local: Task[], baseIds: ReadonlySet<string> | null): Task[] {
  if (!baseIds) return mergeTaskSnapshots(remote, local);
  const remoteIds = new Set(remote.map((task) => task.id));
  const localIds = new Set(local.map((task) => task.id));
  // Absence is a deletion only for tasks present at the shared base revision.
  return mergeTaskSnapshots(
    remote.filter((task) => !baseIds.has(task.id) || localIds.has(task.id)),
    local.filter((task) => !baseIds.has(task.id) || remoteIds.has(task.id)),
  );
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const row = value as Record<string, unknown>;
  return `{${Object.keys(row).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(row[key])}`).join(',')}}`;
}

function rowDiffers(left: unknown, right: unknown): boolean {
  return stableStringify(left) !== stableStringify(right);
}

function collectionLocalAhead<T extends { id: string; updatedAt?: string; createdAt?: string; completedAt?: string | null }>(
  remote: T[],
  local: T[],
  baseIds: ReadonlySet<string> | null = null,
): boolean {
  const remoteById = new Map(remote.filter((row) => row?.id).map((row) => [row.id, row]));
  const localIds = new Set(local.filter((row) => row?.id).map((row) => row.id));
  if (local.some((row) => {
    if (!row?.id) return false;
    const other = remoteById.get(row.id);
    if (!other) return true;
    if (stamp(row) > stamp(other)) return true;
    return stamp(row) === stamp(other) && rowDiffers(row, other);
  })) return true;
  if (!baseIds) return false;
  return [...baseIds].some((id) => remoteById.has(id) && !localIds.has(id));
}

/** A local completion or edit that the server snapshot has not absorbed yet. */
export function calendarLocalAhead(
  remote: Task[],
  local: Task[],
  baseIds: ReadonlySet<string> | null = null,
): boolean {
  return collectionLocalAhead(remote, local, baseIds);
}

export function lumiLocalAhead(
  remote: { desires: { id: string; createdAt?: string; completedAt?: string | null }[]; contacts: { id: string; updatedAt?: string; createdAt?: string }[]; lifeAreas: { id: string; updatedAt?: string }[]; feedbacks: { id: string; createdAt?: string }[]; actionItems: { id: string; createdAt?: string; completedAt?: string | null }[] },
  local: { desires: { id: string; createdAt?: string; completedAt?: string | null }[]; contacts: { id: string; updatedAt?: string; createdAt?: string }[]; lifeAreas: { id: string; updatedAt?: string }[]; feedbacks: { id: string; createdAt?: string }[]; actionItems: { id: string; createdAt?: string; completedAt?: string | null }[] },
): boolean {
  return collectionLocalAhead(remote.desires, local.desires)
    || collectionLocalAhead(remote.contacts, local.contacts)
    || collectionLocalAhead(remote.lifeAreas, local.lifeAreas)
    || collectionLocalAhead(remote.feedbacks, local.feedbacks)
    || collectionLocalAhead(remote.actionItems, local.actionItems);
}

/** Older builds could clear the dirty flag without uploading a newly created task. */
export function recoverUnsentCalendarTasks(remote: Task[], local: Task[], baseIds: ReadonlySet<string> | null): Task[] | null {
  const remoteIds = new Set(remote.map((row) => row.id));
  const unsent = local.filter((row) => !remoteIds.has(row.id) && !baseIds?.has(row.id));
  if (!unsent.length) return null;
  const recovered = mergeTaskSnapshots(remote, unsent);
  return recovered.some((row) => !remoteIds.has(row.id)) ? recovered : null;
}

/** Reapply edits and deletions committed locally while a snapshot was in flight. */
export function rebaseConcurrentEdits<T extends { id: string }>(saved: T[], sentFrom: T[], current: T[]): T[] {
  const rows = new Map(saved.map((row) => [row.id, row]));
  const before = new Map(sentFrom.map((row) => [row.id, JSON.stringify(row)]));
  for (const row of current) {
    if (JSON.stringify(row) !== before.get(row.id)) rows.set(row.id, row);
    before.delete(row.id);
  }
  for (const deletedId of before.keys()) rows.delete(deletedId);
  return [...rows.values()];
}
