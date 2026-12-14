import type { ActionItem, Contact, Desire, Feedback, LifeAreaRating } from '../lumi/types';
import { db as lumiDb } from '../lumi/services/db';
import { cloudFetch, isCloudAccountEnabled } from './accountApi';
import { normalizeEmail } from './authLocal';
import { mergeById, rebaseConcurrentEdits } from './cloudSyncPolicy';

export type LumiSnapshot = {
  desires: Desire[];
  contacts: Contact[];
  lifeAreas: LifeAreaRating[];
  feedbacks: Feedback[];
  actionItems: ActionItem[];
};

type LumiSyncState = {
  revision: number;
  snapshot: LumiSnapshot;
  updatedAt: string | null;
};

function emptySnapshot(): LumiSnapshot {
  return { desires: [], contacts: [], lifeAreas: [], feedbacks: [], actionItems: [] };
}

function asSnapshot(value: unknown): LumiSnapshot {
  if (!value || typeof value !== 'object') return emptySnapshot();
  const row = value as Partial<LumiSnapshot>;
  return {
    desires: Array.isArray(row.desires) ? row.desires : [],
    contacts: Array.isArray(row.contacts) ? row.contacts : [],
    lifeAreas: Array.isArray(row.lifeAreas) ? row.lifeAreas : [],
    feedbacks: Array.isArray(row.feedbacks) ? row.feedbacks : [],
    actionItems: Array.isArray(row.actionItems) ? row.actionItems : [],
  };
}

export async function readLocalLumiSnapshot(): Promise<LumiSnapshot> {
  await lumiDb.open();
  const [desires, contacts, lifeAreas, feedbacks, actionItems] = await Promise.all([
    lumiDb.desires.toArray(),
    lumiDb.contacts.toArray(),
    lumiDb.lifeAreas.toArray(),
    lumiDb.feedbacks.toArray(),
    lumiDb.actionItems.toArray(),
  ]);
  return { desires, contacts, lifeAreas, feedbacks, actionItems };
}

export function mergeLumiSnapshots(remote: LumiSnapshot, local: LumiSnapshot): LumiSnapshot {
  return {
    desires: mergeById(remote.desires, local.desires),
    contacts: mergeById(remote.contacts, local.contacts),
    lifeAreas: mergeById(remote.lifeAreas, local.lifeAreas),
    feedbacks: mergeById(remote.feedbacks, local.feedbacks),
    actionItems: mergeById(remote.actionItems, local.actionItems),
  };
}

export async function commitSyncedLumiSnapshot(
  snapshot: LumiSnapshot,
  expected: LumiSnapshot,
  allowed: () => boolean,
  uploaded: boolean,
) {
  await lumiDb.open();
  return lumiDb.transaction(
    'rw',
    lumiDb.desires,
    lumiDb.contacts,
    lumiDb.lifeAreas,
    lumiDb.feedbacks,
    lumiDb.actionItems,
    async () => {
      const current = await readLocalLumiSnapshot();
      const changed = JSON.stringify(current) !== JSON.stringify(expected);
      if (!allowed() || (changed && !uploaded)) return null;
      const data = changed ? {
        desires: rebaseConcurrentEdits(snapshot.desires, expected.desires, current.desires),
        contacts: rebaseConcurrentEdits(snapshot.contacts, expected.contacts, current.contacts),
        lifeAreas: rebaseConcurrentEdits(snapshot.lifeAreas, expected.lifeAreas, current.lifeAreas),
        feedbacks: rebaseConcurrentEdits(snapshot.feedbacks, expected.feedbacks, current.feedbacks),
        actionItems: rebaseConcurrentEdits(snapshot.actionItems, expected.actionItems, current.actionItems),
      } : snapshot;
      if (JSON.stringify(data) === JSON.stringify(current)) return { changed };
      await lumiDb.desires.clear();
      await lumiDb.contacts.clear();
      await lumiDb.lifeAreas.clear();
      await lumiDb.feedbacks.clear();
      await lumiDb.actionItems.clear();
      if (data.desires.length > 0) await lumiDb.desires.bulkPut(data.desires);
      if (data.contacts.length > 0) await lumiDb.contacts.bulkPut(data.contacts);
      if (data.lifeAreas.length > 0) await lumiDb.lifeAreas.bulkPut(data.lifeAreas);
      if (data.feedbacks.length > 0) await lumiDb.feedbacks.bulkPut(data.feedbacks);
      if (data.actionItems.length > 0) await lumiDb.actionItems.bulkPut(data.actionItems);
      return { changed };
    },
  );
}

export async function pullLumiFromCloud(accountEmail: string): Promise<LumiSyncState | null> {
  if (!isCloudAccountEnabled()) return null;

  const response = await cloudFetch('/v1/sync/lumi', {
    accountEmail,
    headers: { accept: 'application/json' },
  });
  const payload = await response.json().catch(() => ({})) as {
    revision?: number;
    snapshot?: unknown;
    updatedAt?: string | null;
    error?: string;
  };
  if (!response.ok) {
    throw new Error(typeof payload.error === 'string' ? payload.error : 'sync_failed');
  }
  return {
    revision: payload.revision ?? 0,
    snapshot: asSnapshot(payload.snapshot),
    updatedAt: payload.updatedAt ?? null,
  };
}

export async function pushLumiToCloud(
  snapshot: LumiSnapshot,
  baseRevision: number,
  accountEmail: string,
): Promise<{ revision: number } | { conflict: true; revision: number; snapshot: LumiSnapshot }> {
  if (!isCloudAccountEnabled()) throw new Error('cloud_disabled');

  const response = await cloudFetch('/v1/sync/lumi', {
    method: 'PUT',
    accountEmail,
    json: { baseRevision, snapshot },
  });
  const payload = await response.json().catch(() => ({})) as {
    revision?: number;
    snapshot?: unknown;
    error?: string;
  };

  if (response.status === 409 && payload.error === 'revision_conflict') {
    return {
      conflict: true,
      revision: payload.revision ?? 0,
      snapshot: asSnapshot(payload.snapshot),
    };
  }
  if (!response.ok) throw new Error('sync_failed');
  return { revision: payload.revision ?? baseRevision + 1 };
}

const LUMI_REV_PREFIX = 'tili-lumi-sync-revision';

function lumiRevisionKey(accountEmail: string): string {
  return `${LUMI_REV_PREFIX}:${normalizeEmail(accountEmail)}`;
}

export function readLumiSyncRevision(accountEmail: string): number {
  try {
    const scoped = localStorage.getItem(lumiRevisionKey(accountEmail));
    if (scoped == null) return 0;
    const n = Number(scoped);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function writeLumiSyncRevision(revision: number, accountEmail: string) {
  try {
    localStorage.setItem(lumiRevisionKey(accountEmail), String(revision));
  } catch {
    /* private mode */
  }
}
