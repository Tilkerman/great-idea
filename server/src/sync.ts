import type { Pool } from 'pg';
import type { SessionUser } from './auth.js';

type SyncRow = {
  revision: string;
  snapshot: unknown;
  updated_at: Date;
};

type SyncTable = 'calendar_sync_state' | 'lumi_sync_state';

async function compareAndSwap(
  db: Pool,
  table: SyncTable,
  userId: string,
  { baseRevision, snapshot }: { baseRevision: number; snapshot: unknown },
): Promise<number | null> {
  const json = JSON.stringify(snapshot);
  const result = baseRevision === 0
    ? await db.query<{ revision: string }>(
      `insert into ${table} (user_id, revision, snapshot, updated_at)
       values ($1, 1, $2::jsonb, now())
       on conflict (user_id) do nothing
       returning revision::text`,
      [userId, json],
    )
    : await db.query<{ revision: string }>(
      `update ${table}
       set revision = revision + 1, snapshot = $3::jsonb, updated_at = now()
       where user_id = $1 and revision = $2
       returning revision::text`,
      [userId, baseRevision, json],
    );
  return result.rows[0] ? Number(result.rows[0].revision) : null;
}

export async function readCalendarSync(db: Pool, userId: string) {
  const result = await db.query<SyncRow>(
    `select revision::text, snapshot, updated_at
     from calendar_sync_state
     where user_id = $1`,
    [userId],
  );
  const row = result.rows[0];
  if (!row) {
    return { revision: 0, snapshot: [], updatedAt: null };
  }
  return {
    revision: Number(row.revision),
    snapshot: row.snapshot,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function writeCalendarSync(
  db: Pool,
  userId: string,
  input: { baseRevision: number; snapshot: unknown },
): Promise<{ ok: true; revision: number } | { ok: false; code: 'revision_conflict'; revision: number; snapshot: unknown }> {
  const revision = await compareAndSwap(db, 'calendar_sync_state', userId, input);
  if (revision !== null) return { ok: true, revision };
  const current = await readCalendarSync(db, userId);
  return { ok: false, code: 'revision_conflict', revision: current.revision, snapshot: current.snapshot };
}

export async function readLumiSync(db: Pool, userId: string) {
  const result = await db.query<SyncRow>(
    `select revision::text, snapshot, updated_at
     from lumi_sync_state
     where user_id = $1`,
    [userId],
  );
  const row = result.rows[0];
  if (!row) {
    return { revision: 0, snapshot: {}, updatedAt: null };
  }
  return {
    revision: Number(row.revision),
    snapshot: row.snapshot,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function writeLumiSync(
  db: Pool,
  userId: string,
  input: { baseRevision: number; snapshot: unknown },
): Promise<{ ok: true; revision: number } | { ok: false; code: 'revision_conflict'; revision: number; snapshot: unknown }> {
  const revision = await compareAndSwap(db, 'lumi_sync_state', userId, input);
  if (revision !== null) return { ok: true, revision };
  const current = await readLumiSync(db, userId);
  return { ok: false, code: 'revision_conflict', revision: current.revision, snapshot: current.snapshot };
}

export type { SessionUser };
