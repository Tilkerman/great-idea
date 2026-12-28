import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  applyDeviceReminders,
  unionOwnerTaskReminders,
  stripDueTaskReminders,
} = require('../cloud/yandex/tili-push/reminderLogic.js');

const galina = {
  id: 'galina',
  kind: 'task',
  fireAt: 1_800_000_000_000,
  title: 'к галине',
  body: 'Напоминание',
};
const other = {
  id: 'mac-task',
  kind: 'task',
  fireAt: 1_800_000_100_000,
  title: 'созвон',
  body: 'Напоминание',
};

test('a computer without the phone task cannot erase that reminder from the union', () => {
  const devices = {
    phone: { deviceId: 'phone', owner: 'a@example.com', reminders: [galina] },
    mac: { deviceId: 'mac', owner: 'a@example.com', reminders: [other] },
  };
  const union = unionOwnerTaskReminders(devices, 'a@example.com');
  assert.deepEqual(union.map((row) => row.id).sort(), ['galina', 'mac-task']);
});

test('saving one device list keeps that device snapshot and does not invent deletions for others', () => {
  const now = galina.fireAt - 60_000;
  const phone = applyDeviceReminders([galina], [galina], now);
  const mac = applyDeviceReminders([other], [other], now);
  assert.deepEqual(phone.map((row) => row.id), ['galina']);
  assert.deepEqual(mac.map((row) => row.id), ['mac-task']);
  const union = unionOwnerTaskReminders({
    phone: { owner: 'a@example.com', reminders: phone },
    mac: { owner: 'a@example.com', reminders: mac },
  }, 'a@example.com');
  assert.equal(union.some((row) => row.id === 'galina'), true);
});

test('a due reminder stays until tick, even if a later snapshot omitted it', () => {
  const now = galina.fireAt + 1_000;
  const kept = applyDeviceReminders([galina], [other], now);
  assert.equal(kept.some((row) => row.id === 'galina'), true);
  assert.equal(kept.some((row) => row.id === 'mac-task'), true);
});

test('after send, due task reminders leave every device of that account', () => {
  const now = galina.fireAt + 1_000;
  const next = stripDueTaskReminders([galina, other], new Set(['galina']), now);
  assert.deepEqual(next.map((row) => row.id), ['mac-task']);
});
