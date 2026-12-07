import assert from 'node:assert/strict';
import test from 'node:test';
import { collapseHourTitleClones } from './dedupeHourClones.ts';

function task(id, ymd, hour, extra = {}) {
  const [y, m, d] = ymd.split('-').map(Number);
  const start = new Date(y, m - 1, d, hour, 0, 0, 0);
  return {
    id,
    title: extra.title ?? 'Треня',
    category: 'personal',
    startAt: start.toISOString(),
    endAt: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
    status: extra.status ?? 'active',
    important: false,
    reminderOffsetMinutes: null,
    order: 1,
    createdAt: extra.createdAt ?? start.toISOString(),
    updatedAt: extra.createdAt ?? start.toISOString(),
    ...extra,
  };
}

test('keeps a single card', () => {
  const { tasks, removedIds } = collapseHourTitleClones([task('a', '2026-12-07', 7)]);
  assert.equal(tasks.length, 1);
  assert.equal(removedIds.length, 0);
});

test('collapses same title in the same hour, keeps the repeat', () => {
  const { tasks, removedIds } = collapseHourTitleClones([
    task('one-off', '2026-12-07', 7, { createdAt: '2026-12-07T04:00:00.000Z' }),
    task('series', '2026-12-07', 7, {
      repeatSeriesId: 's1',
      repeatWeekdays: [1, 2, 3, 4, 5],
      createdAt: '2026-12-01T04:00:00.000Z',
    }),
  ]);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, 'series');
  assert.deepEqual(removedIds, ['one-off']);
});

test('does not collapse the same title in different hours', () => {
  const { tasks, removedIds } = collapseHourTitleClones([
    task('a', '2026-12-07', 7),
    task('b', '2026-12-07', 8),
  ]);
  assert.equal(tasks.length, 2);
  assert.equal(removedIds.length, 0);
});

test('keeps completed mark on the winner', () => {
  const { tasks } = collapseHourTitleClones([
    task('live', '2026-12-07', 7, { status: 'active', repeatSeriesId: 's1' }),
    task('done', '2026-12-07', 7, { status: 'completed' }),
  ]);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, 'live');
  assert.equal(tasks[0].status, 'completed');
});
