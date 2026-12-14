import Dexie, { type EntityTable } from 'dexie';
import type { Task, UserSettings } from '../types';
import { DEFAULT_SETTINGS } from '../constants/categories';
import { parseAppLocale } from '../utils/appLocale';
import { rebaseConcurrentEdits } from '../utils/cloudSyncPolicy';

export class TiLiDB extends Dexie {
  tasks!: EntityTable<Task, 'id'>;
  settings!: EntityTable<UserSettings & { id: string }, 'id'>;

  constructor() {
    super('tili-calendar');
    this.version(1).stores({
      tasks: 'id, startAt, endAt, category, status',
      settings: 'id',
    });
    this.version(2).stores({
      tasks: 'id, startAt, endAt, category, status, lumiActionItemId',
      settings: 'id',
    });
    this.version(3).stores({
      tasks: 'id, startAt, endAt, category, status, lumiActionItemId, repeatSeriesId',
      settings: 'id',
    });
  }
}

export const db = new TiLiDB();

export async function getSettings(): Promise<UserSettings> {
  const row = await db.settings.get('main');
  if (!row) return { ...DEFAULT_SETTINGS };
  const { id: _ignored, ...stored } = row as UserSettings & { id: string };
  const merged = { ...DEFAULT_SETTINGS, ...stored };
  const offsets = [0, 5, 15, 30, 60, 1440];
  if (!offsets.includes(merged.reminderBeforeMin)) merged.reminderBeforeMin = 15;
  merged.locale = parseAppLocale(merged.locale) ?? DEFAULT_SETTINGS.locale;
  return merged;
}

export async function saveSettings(settings: UserSettings) {
  await db.settings.put({ ...settings, id: 'main' });
}

export async function getAllTasks() {
  return db.tasks.orderBy('startAt').toArray();
}

export async function getTasksForRange(startISO: string, endISO: string) {
  return db.tasks
    .where('startAt')
    .between(startISO, endISO, true, true)
    .toArray();
}

export async function saveTask(task: Task) {
  await db.tasks.put(task);
}

export async function saveTasks(tasks: Task[]) {
  if (tasks.length === 0) return;
  await db.tasks.bulkPut(tasks);
}

export async function deleteTask(id: string) {
  await db.tasks.delete(id);
}

export async function deleteTasks(ids: string[]) {
  if (ids.length === 0) return;
  await db.tasks.bulkDelete(ids);
}

export async function seedIfEmpty(seed: Task[]) {
  const count = await db.tasks.count();
  if (count === 0) {
    await db.tasks.bulkAdd(seed);
  }
}

export async function exportData() {
  const tasks = await getAllTasks();
  const settings = await getSettings();
  return JSON.stringify({ tasks, settings, exportedAt: new Date().toISOString() }, null, 2);
}

export async function clearAllData() {
  await db.tasks.clear();
}

export async function replaceAllTasks(tasks: Task[]) {
  await db.transaction('rw', db.tasks, async () => {
    await db.tasks.clear();
    if (tasks.length > 0) await db.tasks.bulkPut(tasks);
  });
}

/** Apply a pull only on unchanged data; rebase newer edits over a confirmed upload. */
export async function commitSyncedTasks(
  tasks: Task[], expected: Task[], allowed: () => boolean, uploaded: boolean,
) {
  return db.transaction('rw', db.tasks, async () => {
    const current = await getAllTasks();
    const changed = JSON.stringify(current) !== JSON.stringify(expected);
    if (!allowed() || (changed && !uploaded)) return null;
    const next = changed ? rebaseConcurrentEdits(tasks, expected, current) : tasks;
    await db.tasks.clear();
    if (next.length > 0) await db.tasks.bulkPut(next);
    return { changed };
  });
}
