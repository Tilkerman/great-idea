const webpush = require('web-push');
const { S3Client, GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
const {
  isLumiDaily,
  ownerOf,
  applyDeviceReminders,
  unionOwnerTaskReminders,
  stripDueTaskReminders,
} = require('./reminderLogic');

const ALLOWED_ORIGINS = new Set([
  'https://tili.su',
  'https://www.tili.su',
  'https://tilkerman.github.io',
]);
let allowOrigin = 'https://tili.su';
const BUCKET = process.env.S3_BUCKET || 'tili-push-box';
const FILE = 'devices.json';

const s3 = new S3Client({
  region: 'ru-central1',
  endpoint: 'https://storage.yandexcloud.net',
  credentials: {
    accessKeyId: process.env.S3_KEY,
    secretAccessKey: process.env.S3_SECRET,
  },
});

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json',
  };
}

function reply(statusCode, body) {
  return {
    statusCode,
    headers: corsHeaders(),
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

function readBody(event) {
  if (!event.body) return {};
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function routeOf(event, body) {
  const blob = `${event.path || ''} ${event.url || ''} ${event.originalRequest?.url || ''}`;
  const action = (event.queryStringParameters || {}).action || body.action;
  if (action) return String(action);
  if (blob.includes('subscribe')) return 'subscribe';
  if (blob.includes('reminders')) return 'reminders';
  if (blob.includes('tick')) return 'tick';
  return 'health';
}

async function loadDevices() {
  try {
    const out = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: FILE }));
    const text = await out.Body.transformToString();
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : {};
  } catch (err) {
    if (err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404) return {};
    throw err;
  }
}

async function saveDevices(devices) {
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: FILE,
    Body: JSON.stringify(devices),
    ContentType: 'application/json',
  }));
}

function configureVapid() {
  const publicKey = process.env.VAPID_PUBLIC;
  const privateKey = process.env.VAPID_PRIVATE;
  const subject = process.env.VAPID_SUBJECT || 'mailto:johnbassil@yandex.ru';
  if (!publicKey || !privateKey) return false;
  webpush.setVapidDetails(subject, publicKey, privateKey);
  return true;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function nextLumiFireAt(fireAt, now) {
  let t = Number(fireAt) || now;
  while (t <= now) t += DAY_MS;
  return t;
}

function reminderPayload(row) {
  const lumi = isLumiDaily(row);
  return JSON.stringify({
    title: row.title,
    body: row.body,
    tag: lumi ? 'lumi-daily' : `task-${row.id}`,
    taskId: lumi ? '' : row.id,
    open: lumi ? 'lumi' : 'task',
  });
}

async function sendToDevice(devices, device, row) {
  if (!device?.subscription) return 'skip';
  try {
    await webpush.sendNotification(device.subscription, reminderPayload(row), {
      TTL: 86400,
      urgency: 'high',
    });
    return 'sent';
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) {
      delete devices[device.deviceId];
      return 'gone';
    }
    return 'fail';
  }
}

async function sendDue(devices) {
  if (!configureVapid()) return { sent: 0, error: 'no-vapid' };
  const now = Date.now();
  let sent = 0;
  const owners = new Set();
  for (const device of Object.values(devices)) {
    const owner = ownerOf(device);
    if (owner) owners.add(owner);
  }

  for (const owner of owners) {
    const union = unionOwnerTaskReminders(devices, owner);
    const due = union.filter((row) => Number(row.fireAt) <= now);
    const retry = [];
    const sentIds = new Set();
    for (const row of due) {
      let delivered = false;
      let failed = false;
      for (const device of Object.values(devices)) {
        if (!device || ownerOf(device) !== owner || !device.subscription) continue;
        const result = await sendToDevice(devices, device, row);
        if (result === 'sent') {
          sent += 1;
          delivered = true;
        } else if (result === 'fail') {
          failed = true;
        }
      }
      if (delivered) sentIds.add(row.id);
      else if (failed) retry.push({ ...row, fireAt: now + 60_000 });
    }
    for (const device of Object.values(devices)) {
      if (!device || ownerOf(device) !== owner) continue;
      const kept = stripDueTaskReminders(device.reminders, sentIds, now);
      const retryIds = new Set(retry.map((row) => row.id));
      device.reminders = kept.filter((row) => !retryIds.has(row.id)).concat(
        retry.filter((row) => !(kept.some((item) => item.id === row.id))),
      );
    }
  }

  for (const device of Object.values(devices)) {
    if (!device?.subscription) continue;
    if (ownerOf(device)) {
      const next = [];
      for (const row of device.reminders || []) {
        if (!isLumiDaily(row)) {
          next.push(row);
          continue;
        }
        if (Number(row.fireAt) > now) {
          next.push(row);
          continue;
        }
        const result = await sendToDevice(devices, device, row);
        if (result === 'sent') sent += 1;
        if (result === 'gone') break;
        next.push({
          ...row,
          kind: 'lumi-daily',
          fireAt: result === 'fail' ? now + 60_000 : nextLumiFireAt(row.fireAt, now),
        });
      }
      if (devices[device.deviceId]) device.reminders = next;
      continue;
    }

    const due = [];
    const next = [];
    for (const row of device.reminders || []) {
      if (Number(row.fireAt) > now) {
        next.push(row);
        continue;
      }
      due.push(row);
      if (isLumiDaily(row)) {
        next.push({ ...row, kind: 'lumi-daily', fireAt: nextLumiFireAt(row.fireAt, now) });
      }
    }
    device.reminders = next;
    for (const row of due) {
      const result = await sendToDevice(devices, device, row);
      if (result === 'sent') sent += 1;
      if (result === 'gone') break;
      if (result === 'fail') {
        device.reminders.push({ ...row, fireAt: now + 60_000 });
      }
    }
  }
  return { sent };
}

function applyOrigin(event) {
  const headers = event?.headers || {};
  const origin = headers.origin || headers.Origin || '';
  allowOrigin = ALLOWED_ORIGINS.has(origin) ? origin : 'https://tili.su';
}

module.exports.handler = async function (event) {
  applyOrigin(event);
  const devices = await loadDevices();

  if (Array.isArray(event.messages)) {
    const result = await sendDue(devices);
    await saveDevices(devices);
    return reply(200, { ok: true, ...result });
  }

  const method = event.httpMethod || 'GET';
  if (method === 'OPTIONS') return reply(204, '');

  const body = readBody(event);
  const route = routeOf(event, body);

  if (method === 'GET' || route === 'health') {
    return reply(200, {
      ok: true,
      service: 'tili-push',
      devices: Object.keys(devices).length,
      vapid: configureVapid(),
    });
  }

  if (route === 'subscribe') {
    const deviceId = String(body.deviceId || '');
    const subscription = body.subscription;
    if (!deviceId || !subscription || !subscription.endpoint) {
      return reply(400, { ok: false, error: 'bad-subscribe' });
    }
    const prev = devices[deviceId] || { deviceId, reminders: [] };
    prev.subscription = subscription;
    const owner = String(body.owner || '').trim().toLowerCase();
    if (owner) prev.owner = owner;
    devices[deviceId] = prev;
    await saveDevices(devices);
    return reply(200, { ok: true });
  }

  if (route === 'reminders') {
    const deviceId = String(body.deviceId || '');
    if (!deviceId) return reply(400, { ok: false, error: 'no-device' });
    const prev = devices[deviceId] || { deviceId, subscription: null, reminders: [] };
    const incoming = Array.isArray(body.reminders) ? body.reminders : [];
    prev.reminders = applyDeviceReminders(prev.reminders, incoming, Date.now());
    const owner = String(body.owner || prev.owner || '').trim().toLowerCase();
    if (owner) prev.owner = owner;
    devices[deviceId] = prev;
    await saveDevices(devices);
    return reply(200, { ok: true, count: prev.reminders.length });
  }

  if (route === 'test') {
    const deviceId = String(body.deviceId || '');
    if (!deviceId) return reply(400, { ok: false, error: 'no-device' });
    if (!configureVapid()) return reply(503, { ok: false, error: 'no-vapid' });
    const device = devices[deviceId];
    if (!device?.subscription?.endpoint) return reply(404, { ok: false, error: 'no-subscription' });
    try {
      await webpush.sendNotification(
        device.subscription,
        JSON.stringify({
          title: 'TiLi',
          body: 'Проверка уведомления',
          tag: 'tili-test',
          taskId: '',
          open: 'task',
        }),
      );
      return reply(200, { ok: true, sent: 1 });
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        delete devices[deviceId];
        await saveDevices(devices);
        return reply(410, { ok: false, error: 'gone' });
      }
      return reply(502, { ok: false, error: 'send-fail' });
    }
  }

  if (route === 'tick') {
    const result = await sendDue(devices);
    await saveDevices(devices);
    return reply(200, { ok: true, ...result });
  }

  return reply(200, { ok: true, service: 'tili-push', devices: Object.keys(devices).length });
};
