import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { hashPassword } from '../dist/auth.js';

const database = process.env.SYNC_TEST_DATABASE_URL;
const origin = process.env.SYNC_TEST_ORIGIN;
assert.ok(database && origin, 'Use a disposable database and API for this test');
const db = new Pool({ connectionString: database });
const email = `sync-test-${randomUUID()}@example.com`;
const password = randomUUID();

async function request(path, { cookie, method = 'GET', json, account = email } = {}) {
  const headers = { 'x-tili-sync-account': encodeURIComponent(account) };
  if (cookie) headers.cookie = cookie;
  if (json !== undefined) headers['content-type'] = 'application/json';
  return fetch(`${origin}${path}`, {
    method,
    headers,
    body: json === undefined ? undefined : JSON.stringify(json),
  });
}

async function login() {
  const response = await request('/v1/auth/login', { method: 'POST', json: { email, password } });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';', 1)[0];
}

try {
  await db.query(
    'insert into users (email, display_name, password_hash, email_verified_at) values ($1,$2,$3,now())',
    [email, 'Sync integration test', await hashPassword(password)],
  );
  for (const kind of ['calendar', 'lumi']) {
    const [desktop, phone] = await Promise.all([login(), login()]);
    assert.equal((await request('/v1/auth/session', { cookie: desktop })).status, 200);
    assert.equal((await request('/v1/auth/session', { cookie: desktop, account: 'wrong@example.com' })).status, 401);
    const path = `/v1/sync/${kind}`;
    const put = (cookie, baseRevision, snapshot) => request(path, {
      cookie, method: 'PUT', json: { baseRevision, snapshot },
    });
    const make = (...ids) => kind === 'calendar' ? ids.map((id) => ({ id })) : { desires: ids.map((id) => ({ id })) };
    assert.equal((await request(path, { cookie: desktop, account: 'wrong@example.com' })).status, 401);
    for (const baseRevision of [0, 1]) {
      const inputs = [make(`desktop-${baseRevision}`), make(`phone-${baseRevision}`)];
      const responses = await Promise.all([put(desktop, baseRevision, inputs[0]), put(phone, baseRevision, inputs[1])]);
      assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
      const winner = responses.findIndex(({ status }) => status === 200);
      const conflict = await responses[1 - winner].json();
      assert.equal(conflict.revision, baseRevision + 1);
      assert.deepEqual(conflict.snapshot, inputs[winner]);
      const get = await request(path, { cookie: phone });
      assert.deepEqual((await get.json()).snapshot, inputs[winner]);
    }

    await db.query('update auth_sessions set revoked_at = now() where user_id = (select id from users where email = $1)', [email]);
    assert.equal((await put(desktop, 2, make('offline-edit'))).status, 401);
    const refreshed = await login();
    assert.equal((await put(refreshed, 2, make('offline-edit'))).status, 200);
    assert.deepEqual((await (await request(path, { cookie: refreshed })).json()).snapshot, make('offline-edit'));
  }
  console.log('Calendar and Lumi: verified account binding, concurrent creation and updates, and retry after re-login.');
} finally {
  await db.query('delete from users where email = $1', [email]);
  await db.end();
}
