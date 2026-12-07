import type { Task } from '../types';
import { getDateStrFromTask, getHourFromTask } from './hourSlot';
import { taskBelongsToRepeat } from './taskRepeat';

function normTitle(title: string | undefined) {
  return (title ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function cloneKey(task: Task) {
  return `${getDateStrFromTask(task)}|${getHourFromTask(task)}|${normTitle(task.title)}`;
}

function stamp(task: Task) {
  return task.createdAt || task.updatedAt || '';
}

function pickWinner(group: Task[]): Task {
  const ranked = [...group].sort((a, b) => {
    const aRep = taskBelongsToRepeat(a) ? 1 : 0;
    const bRep = taskBelongsToRepeat(b) ? 1 : 0;
    if (aRep !== bRep) return bRep - aRep;
    const aDone = a.status === 'completed' ? 1 : 0;
    const bDone = b.status === 'completed' ? 1 : 0;
    if (aDone !== bDone) return bDone - aDone;
    const byAge = stamp(a).localeCompare(stamp(b));
    if (byAge !== 0) return byAge;
    return a.id.localeCompare(b.id);
  });
  return ranked[0];
}

/** Same hour + same title → keep one. Repeats and completed win. Empty titles are left alone. */
export function collapseHourTitleClones(tasks: Task[]): { tasks: Task[]; removedIds: string[] } {
  const groups = new Map<string, Task[]>();
  const passthrough: Task[] = [];
  for (const task of tasks) {
    if (!normTitle(task.title)) {
      passthrough.push(task);
      continue;
    }
    const key = cloneKey(task);
    const list = groups.get(key);
    if (list) list.push(task);
    else groups.set(key, [task]);
  }

  const kept: Task[] = [...passthrough];
  const removedIds: string[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      kept.push(group[0]);
      continue;
    }
    const winner = pickWinner(group);
    const done = group.some((row) => row.status === 'completed');
    kept.push(done && winner.status !== 'completed' ? { ...winner, status: 'completed' } : winner);
    for (const row of group) {
      if (row.id !== winner.id) removedIds.push(row.id);
    }
  }
  return { tasks: kept, removedIds };
}
