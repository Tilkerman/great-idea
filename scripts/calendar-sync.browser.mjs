import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Run a local Vite server with VITE_ACCOUNT_API_URL set to that server.
const origin = process.env.SYNC_TEST_ORIGIN ?? 'http://127.0.0.1:5192';
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const email = 'sync-test@example.com';
const user = { id: 'sync-user', email, displayName: 'Sync test', emailVerified: true };
const task = (id, hour) => {
  const start = new Date();
  start.setHours(hour, 0, 0, 0);
  return {
    id, title: id, category: 'work', status: 'active', important: false, order: 0,
    startAt: start.toISOString(), endAt: new Date(+start + 3_600_000).toISOString(),
    createdAt: start.toISOString(), updatedAt: start.toISOString(), reminderOffsetMinutes: 15,
  };
};
const serverTask = task('Existing server task', 11);
const offlineTask = task('Task saved while signed out', 13);
const laterTask = task('Second edit during upload', 14);
const phoneTask = task('From another device', 15);
let authenticated = false;
let revision = 1;
let snapshot = [serverTask];
let attempts = 0;
const { promise: firstPut, resolve: uploadStarted } = Promise.withResolvers();
const { promise: allowFirstPut, resolve: releaseUpload } = Promise.withResolvers();
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(15_000);
  await page.route('**/__sync_seed', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Sync seed</title>' }));
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const common = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' };
    const send = (json, status = 200) => route.fulfill({ json, status, headers: common });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      ...common, 'access-control-allow-methods': 'GET,PUT,POST,OPTIONS',
      'access-control-allow-headers': 'accept-language,content-type,x-tili-sync-account',
    } });
    if (path === '/v1/auth/login') {
      assert.equal(req.postDataJSON().email, email);
      authenticated = true;
      return send({ user });
    }
    if (!authenticated) return send({ error: 'invalid_session' }, 401);
    if (path === '/v1/auth/session') return send({ user });
    if (path === '/v1/sync/lumi') return send({ revision: 1, snapshot: {} });
    if (path !== '/v1/sync/calendar') return send({});
    assert.equal(req.headers()['x-tili-sync-account'], encodeURIComponent(email));
    if (req.method() === 'GET') return send({ revision, snapshot });
    const upload = req.postDataJSON();
    attempts++;
    if (attempts === 1) {
      assert.ok(upload.snapshot.some(({ id }) => id === offlineTask.id));
      uploadStarted();
      await allowFirstPut;
    }
    if (attempts === 2) {
      snapshot.push(phoneTask);
      revision++;
    }
    if (upload.baseRevision !== revision) return send({ error: 'revision_conflict', revision, snapshot }, 409);
    snapshot = upload.snapshot;
    return send({ revision: ++revision });
  });

  await page.goto(`${origin}/__sync_seed`);
  await page.evaluate(async ({ email, serverTask, offlineTask }) => {
    localStorage.setItem('tili-session', JSON.stringify({ isGuest: false, name: 'Sync test', email, emailVerified: true }));
    for (const key of ['tili-onboarding-done', 'tili-onboarding-desktop-done', 'tili-onboarding-mobile-done', 'tili-analytics-on-by-default']) {
      localStorage.setItem(key, '1');
    }
    localStorage.setItem('tili-cloud-data-owner-calendar', email);
    localStorage.setItem(`tili-calendar-sync-revision:${email}`, '1');
    // Older builds could lose the dirty marker. A same-account reconnect recovers the missing task.
    const { saveTasks } = await import('/src/db/index.ts');
    await saveTasks([serverTask, offlineTask]);
  }, { email, serverTask, offlineTask });
  await page.goto(origin);
  await page.getByRole('button', { name: 'Войти снова' }).click();
  assert.equal(await page.locator('input[type=email]').inputValue(), email);
  await page.getByRole('button', { name: 'Далее', exact: true }).click();
  await page.locator('input[type=password]').fill('test-password-only');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await Promise.race([firstPut, new Promise((_, reject) => {
    const timeout = setTimeout(() => reject(new Error('The task was not uploaded after reconnecting')), 20_000);
    timeout.unref();
  })]);
  await page.evaluate(async (entry) => {
    const { saveTask } = await import('/src/db/index.ts');
    const { notifyCalendarCloudDirty } = await import('/src/hooks/useCalendarCloudAutoSync.ts');
    await saveTask(entry);
    notifyCalendarCloudDirty();
  }, laterTask);
  releaseUpload();
  await page.waitForFunction(({ email }) => localStorage.getItem(`tili-calendar-sync-revision:${email}`) === '4', { email });
  assert.deepEqual(snapshot.map(({ id }) => id).sort(), [serverTask, offlineTask, laterTask, phoneTask].map(({ id }) => id).sort());
  assert.equal(snapshot.find(({ id }) => id === offlineTask.id).reminderOffsetMinutes, 15);
  assert.equal(await page.getByRole('button', { name: 'Войти снова' }).count(), 0);
  console.log('Browser: stale login prompt, same-account re-login, old offline task recovered, concurrent edit and conflict preserved.');
} finally {
  releaseUpload();
  await browser.close();
}
