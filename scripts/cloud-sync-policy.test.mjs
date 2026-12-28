import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calendarLocalAhead,
  lumiLocalAhead,
  canPushLocalSnapshot,
  decideCloudBootstrap,
  mergeCalendarChanges,
  mergeTaskSnapshots,
  rebaseConcurrentEdits,
  recoverUnsentCalendarTasks,
} from '../src/utils/cloudSyncPolicy.ts';

const base = {
  accountEmail: 'a@example.com',
  localOwnerEmail: 'a@example.com',
  pendingUpload: false,
  localDirty: false,
  localEmpty: false,
  localRevision: 3,
  remoteRevision: 3,
};

test('migrates non-empty guest data only after explicit registration', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    localOwnerEmail: '',
    pendingUpload: true,
    localRevision: 0,
    remoteRevision: 0,
  }), 'push-local');
});

test('does not migrate data owned by account A into newly registered account B', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    accountEmail: 'b@example.com',
    localOwnerEmail: 'a@example.com',
    pendingUpload: true,
    localRevision: 0,
    remoteRevision: 0,
  }), 'apply-remote');
});

test('forces remote snapshot on A to B account switch even at equal revisions', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    accountEmail: 'b@example.com',
    localOwnerEmail: 'a@example.com',
  }), 'apply-remote');
});

test('forces remote snapshot when returning from B to A', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    accountEmail: 'a@example.com',
    localOwnerEmail: 'b@example.com',
  }), 'apply-remote');
});

test('treats legacy unowned browser data as unsafe for an existing account', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    localOwnerEmail: '',
  }), 'apply-remote');
});

test('pulls server state whenever revisions differ', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    remoteRevision: 4,
  }), 'apply-remote');
});

test('pushes a persisted local edit only for the owning account', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    localDirty: true,
  }), 'push-local');
});

test('does nothing when owner and revisions match and data is clean', () => {
  assert.equal(decideCloudBootstrap(base), 'idle');
});

test('does not push leftover local data when the new account cloud is empty', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    accountEmail: 'b@example.com',
    localOwnerEmail: 'a@example.com',
    pendingUpload: false,
    localRevision: 0,
    remoteRevision: 0,
  }), 'apply-remote');
});

test('does not migrate guest leftover into a cloud that already has data', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    localOwnerEmail: '',
    pendingUpload: true,
    localRevision: 0,
    remoteRevision: 4,
  }), 'apply-remote');
});

test('periodic pull with equal revisions still replaces data after account switch', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    accountEmail: 'tilkerman@example.com',
    localOwnerEmail: 'other@example.com',
    localRevision: 0,
    remoteRevision: 0,
  }), 'apply-remote');
});

test('does not create a cloud revision for an empty guest migration', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    localOwnerEmail: '',
    pendingUpload: true,
    localEmpty: true,
    localRevision: 0,
    remoteRevision: 0,
  }), 'apply-remote');
});

test('lagging device with a new local task merges then uploads instead of discarding it', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    localDirty: true,
    remoteRevision: 4,
  }), 'merge-and-push');
});

test('owning device with local edits and matching revision just pushes', () => {
  assert.equal(decideCloudBootstrap({
    ...base,
    localDirty: true,
  }), 'push-local');
});

test('merge keeps a locally created task that the server snapshot does not have', () => {
  const remote = [{
    id: 'a', title: 'phone', category: 'work', startAt: '1', endAt: '2',
    status: 'active', important: false, reminderOffsetMinutes: null, order: 1,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }];
  const local = [
    remote[0],
    {
      id: 'b', title: 'windows', category: 'personal', startAt: '3', endAt: '4',
      status: 'active', important: false, reminderOffsetMinutes: null, order: 1,
      createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
    },
  ];
  const merged = mergeTaskSnapshots(remote, local);
  assert.equal(merged.length, 2);
  assert.ok(merged.some((task) => task.id === 'b' && task.title === 'windows'));
});

test('a task that exists only on this phone is ahead of the server copy', () => {
  const remote = [{
    id: 'a', title: 'Morning', category: 'work', startAt: '1', endAt: '2',
    status: 'active', important: false, reminderOffsetMinutes: null, order: 1,
    createdAt: '2026-12-27T18:00:00.000Z', updatedAt: '2026-12-27T18:00:00.000Z',
  }];
  const local = [
    remote[0],
    {
      id: 'galina', title: 'к галине', category: 'personal', startAt: '3', endAt: '4',
      status: 'active', important: false, reminderOffsetMinutes: null, order: 1,
      createdAt: '2026-12-27T19:00:00.000Z', updatedAt: '2026-12-27T19:00:00.000Z',
    },
  ];
  assert.equal(calendarLocalAhead(remote, local), true);
  const merged = mergeCalendarChanges(remote, local, new Set(['a']));
  assert.ok(merged.some((task) => task.id === 'galina'));
});

test('a newer local completion is ahead of the server copy', () => {
  const remote = [{
    id: 'a', title: 'Morning', category: 'work', startAt: '1', endAt: '2',
    status: 'active', important: false, reminderOffsetMinutes: null, order: 1,
    createdAt: '2026-12-23T06:00:00.000Z', updatedAt: '2026-12-23T06:00:00.000Z',
  }];
  const local = [{ ...remote[0], status: 'completed', updatedAt: '2026-12-23T07:00:00.000Z' }];
  assert.equal(calendarLocalAhead(remote, local), true);
  assert.equal(calendarLocalAhead(local, remote), false);
});

test('a local deletion of a known task is ahead of the server copy', () => {
  const remote = [{
    id: 'gone', title: 'Morning', category: 'work', startAt: '1', endAt: '2',
    status: 'active', important: false, reminderOffsetMinutes: null, order: 1,
    createdAt: '2026-12-23T06:00:00.000Z', updatedAt: '2026-12-23T06:00:00.000Z',
  }];
  assert.equal(calendarLocalAhead(remote, [], new Set(['gone'])), true);
  assert.equal(calendarLocalAhead(remote, [], null), false);
});

test('a completed wish without a newer stamp is still ahead of the server copy', () => {
  const remote = {
    desires: [{ id: 'w', title: 'Wish', createdAt: '2026-12-23T06:00:00.000Z', isCompleted: false }],
    contacts: [], lifeAreas: [], feedbacks: [], actionItems: [],
  };
  const local = {
    ...remote,
    desires: [{ ...remote.desires[0], isCompleted: true, completedAt: '2026-12-23T07:00:00.000Z' }],
  };
  assert.equal(lumiLocalAhead(remote, local), true);
  assert.equal(lumiLocalAhead(local, remote), false);
});

test('merge prefers the newer updatedAt for the same id', () => {
  const remote = [{
    id: 'a', title: 'old', category: 'work', startAt: '1', endAt: '2',
    status: 'active', important: false, reminderOffsetMinutes: null, order: 1,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }];
  const local = [{
    ...remote[0],
    title: 'new',
    updatedAt: '2026-01-03T00:00:00.000Z',
  }];
  const merged = mergeTaskSnapshots(remote, local);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].title, 'new');
});

test('runtime push guard rejects a snapshot owned by another account', () => {
  assert.equal(canPushLocalSnapshot('b@example.com', 'a@example.com', false), false);
  assert.equal(canPushLocalSnapshot('b@example.com', 'a@example.com', true), false);
});

test('runtime push guard permits owner edits and explicit guest migration', () => {
  assert.equal(canPushLocalSnapshot('a@example.com', 'A@example.com', false), true);
  assert.equal(canPushLocalSnapshot('a@example.com', '', true), true);
  assert.equal(canPushLocalSnapshot('a@example.com', '', false), false);
});

test('calendar merge keeps additions from both devices and does not resurrect deletions', () => {
  const task = (id) => ({ id, title: '', updatedAt: '2026-01-01' });
  const remote = ['keep', 'deleted locally', 'from phone'].map(task);
  const local = ['keep', 'deleted remotely', 'from Windows'].map(task);
  const merged = mergeCalendarChanges(remote, local, new Set(['keep', 'deleted locally', 'deleted remotely']));
  assert.deepEqual(merged.map(({ id }) => id).sort(), ['from Windows', 'from phone', 'keep']);
});

test('rebase preserves changes made locally during an upload and keeps remote additions', () => {
  const before = [{ id: 'existing', value: 'before' }, { id: 'deleted' }];
  const uploaded = [...before, { id: 'from phone' }];
  const local = [{ id: 'existing', value: 'after' }, { id: 'added during upload' }];
  assert.deepEqual(rebaseConcurrentEdits(uploaded, before, local), [
    { id: 'existing', value: 'after' }, { id: 'from phone' }, { id: 'added during upload' },
  ]);
});

test('reconnection recovers only new local records, not known remote deletes', () => {
  const task = (id) => ({ id, title: '' });
  assert.deepEqual(
    recoverUnsentCalendarTasks([task('cloud')], [task('deleted'), task('unsent')], new Set(['cloud', 'deleted'])),
    [task('cloud'), task('unsent')],
  );
  assert.equal(recoverUnsentCalendarTasks([task('cloud')], [task('deleted')], new Set(['cloud', 'deleted'])), null);
});
