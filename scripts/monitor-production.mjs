import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Owner-only production monitor for TiLi.
 *
 * Covers the failure classes that break real use:
 * - landing / app shell / SW mismatch / stale CDN vs gh-pages
 * - API + DB, first-party proxy on tili.su, CORS fallback on api.tili.su
 * - dual-session login, calendar + Lumi sync round-trip, CAS revision_conflict
 * - push health + VAPID path
 *
 * Alerts only the owner (Unisender email and optional Telegram). Ordinary users
 * never get these messages. An incident opens after two consecutive failures
 * (~20 min at the 10-minute cron) so a one-off deploy blip stays quiet.
 *
 * Setup: scripts/configure-production-monitor.sh
 * Manual: node scripts/monitor-production.mjs
 * Test mail: TILI_MONITOR_TEST_MAIL=true node scripts/monitor-production.mjs
 * Checks only: TILI_MONITOR_DRY_RUN=true node scripts/monitor-production.mjs
 */

const APP = 'https://tili.su';
const API = 'https://api.tili.su';
const PAGES = 'https://raw.githubusercontent.com/Tilkerman/great-idea/gh-pages';
export const PROBE_EMAIL = 'tili-monitor@probe.invalid';
const PROBE_PREFIX = 'tili-monitor:';
const REQUEST_TIMEOUT = 12_000;

const names = {
  landing: 'Лендинг tili.su',
  app: 'Приложение: HTML, сборка, manifest и service worker',
  release: 'Доставка свежего релиза с GitHub Pages на tili.su',
  api: 'API и подключение к базе данных',
  proxy: 'Прокси tili.su → api.tili.su для входа и синхронизации',
  fallback: 'Резервный вход через api.tili.su',
  auth: 'Вход из двух независимых сессий',
  calendar: 'Облачная синхронизация календаря',
  lumi: 'Облачная синхронизация Lumi',
  push: 'Сервис напоминаний и ключи Web Push',
};

class ProbeError extends Error {}

function requireCheck(ok, message) {
  if (!ok) throw new ProbeError(message);
}

async function request(url, options = {}, expected = 200) {
  const { json, ...init } = options;
  const headers = { ...init.headers };
  if (json !== undefined) headers['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(url, {
      ...init,
      headers,
      body: json === undefined ? undefined : JSON.stringify(json),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT),
      redirect: 'error',
    });
  } catch {
    throw new ProbeError('Сетевой сбой, таймаут или неожиданный редирект');
  }
  requireCheck(response.status === expected, `HTTP ${response.status}, ожидался ${expected}`);
  return response;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    throw new ProbeError('Ответ не является JSON');
  }
}

function sessionCookieFrom(response) {
  const lines = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean);
  for (const line of lines) {
    const match = String(line).match(/(?:^|,\s*)(tili_session=[\w-]+)/);
    if (match) return match[1];
  }
  throw new ProbeError('Сервер не установил cookie входа');
}

export function appAssets(html) {
  const js = html.match(/src="(\/app\/assets\/index-[\w-]+\.js)"/)?.[1];
  const css = html.match(/href="(\/app\/assets\/index-[\w-]+\.css)"/)?.[1];
  requireCheck(js && css, 'В HTML нет JS или CSS приложения');
  return { js, css };
}

async function checkApp() {
  const html = await (await request(`${APP}/app/`)).text();
  const { js, css } = appAssets(html);
  const [script, stylesheet, manifest, worker] = await Promise.all([
    request(APP + js),
    request(APP + css),
    request(`${APP}/app/manifest.webmanifest`),
    request(`${APP}/app/sw.js`),
  ]);
  requireCheck(/javascript/i.test(script.headers.get('content-type') ?? ''), 'JS выдаётся с неверным типом');
  requireCheck(/text\/css/i.test(stylesheet.headers.get('content-type') ?? ''), 'CSS выдаётся с неверным типом');
  const [jsText, cssText, webmanifest, sw] = await Promise.all([
    script.text(), stylesheet.text(), readJson(manifest), worker.text(),
  ]);
  requireCheck(jsText.length > 100 && cssText.length > 100, 'JS или CSS приложения пустой');
  requireCheck(new URL(webmanifest.start_url, `${APP}/app/`).href === `${APP}/app/`, 'Неверный start_url для PWA');
  requireCheck(sw.includes(js.split('/').at(-1)) && sw.includes(css.split('/').at(-1)),
    'Service worker и HTML используют разные версии приложения');
}

async function checkRelease() {
  const [live, branch] = await Promise.all([request(`${APP}/app/`), request(`${PAGES}/app/index.html`)]);
  const [liveAssets, branchAssets] = (await Promise.all([live.text(), branch.text()])).map(appAssets);
  requireCheck(liveAssets.js === branchAssets.js && liveAssets.css === branchAssets.css,
    'На tili.su отдаётся не та сборка, что в ветке gh-pages');
}

async function login(password) {
  const response = await request(`${APP}/v1/auth/login`, {
    method: 'POST',
    json: { email: PROBE_EMAIL, password },
  });
  const { user } = await readJson(response);
  requireCheck(user?.email === PROBE_EMAIL && user.emailVerified === true, 'Тестовый аккаунт не подтверждён');
  return sessionCookieFrom(response);
}

const accountHeader = encodeURIComponent(PROBE_EMAIL);
const signed = (cookie) => ({ cookie, 'x-tili-sync-account': accountHeader });

async function verifySession(cookie) {
  const { user } = await readJson(await request(`${APP}/v1/auth/session`, { headers: signed(cookie) }));
  requireCheck(user?.email === PROBE_EMAIL && user.emailVerified === true, 'Открылась не тестовая сессия');
}

function probeEntries(snapshot, kind) {
  const entries = kind === 'calendar' ? snapshot : snapshot?.desires ?? [];
  requireCheck(Array.isArray(entries) && entries.every((x) => typeof x?.id === 'string' && x.id.startsWith(PROBE_PREFIX)),
    'В тестовом аккаунте обнаружены посторонние записи; изменения остановлены');
  if (kind === 'lumi') {
    requireCheck(snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
      && Object.entries(snapshot).every(([key, value]) => key === 'desires' || (Array.isArray(value) && !value.length)),
    'В тестовом аккаунте обнаружены посторонние данные Lumi; изменения остановлены');
  }
  return entries;
}

async function syncRoundTrip(kind, writer, reader) {
  const url = `${APP}/v1/sync/${kind}`;
  const encode = (items) => kind === 'calendar' ? items : { desires: items, contacts: [], lifeAreas: [], feedbacks: [], actionItems: [] };
  const get = async (cookie) => {
    const state = await readJson(await request(url, { headers: signed(cookie) }));
    requireCheck(Number.isSafeInteger(state.revision) && state.revision >= 0, 'Нет версии облачной записи');
    return { ...state, entries: probeEntries(state.snapshot, kind) };
  };
  const put = async (cookie, baseRevision, rows, expected = 200) => readJson(await request(url, {
    method: 'PUT',
    headers: signed(cookie),
    json: { baseRevision, snapshot: encode(rows) },
  }, expected));

  const start = await get(writer);
  const entry = { id: PROBE_PREFIX + randomUUID(), title: 'Synthetic health check' };
  try {
    const written = await put(writer, start.revision, [entry]);
    requireCheck(written.revision === start.revision + 1, 'Запись не увеличила версию');
    const other = await get(reader);
    requireCheck(other.revision === written.revision && other.entries.some((x) => x.id === entry.id),
      'Вторая сессия не прочитала только что записанное дело');
    const conflict = await put(reader, start.revision, [], 409);
    requireCheck(conflict.error === 'revision_conflict', 'Сервер не защитил более свежую версию');
  } finally {
    const latest = await get(writer);
    if (latest.entries.length) await put(writer, latest.revision, []);
  }
  requireCheck((await get(reader)).entries.length === 0, 'Вторая сессия не увидела удаление тестовой записи');
}

async function checkPush() {
  const health = await readJson(await request(`${APP}/v1/push?action=health`));
  requireCheck(health.ok === true && health.service === 'tili-push', 'Нет ответа сервиса напоминаний');
  const tick = await readJson(await request(`${APP}/v1/push`, {
    method: 'POST',
    json: { action: 'tick' },
  }));
  requireCheck(tick.error !== 'no-vapid', 'На api.tili.su нет VAPID — баннеры с сервера не уйдут');
  if (health.vapid === false) {
    throw new ProbeError('На api.tili.su нет VAPID — баннеры с сервера не уйдут');
  }
  const result = await readJson(await request(`${APP}/v1/push`, {
    method: 'POST',
    json: { action: 'test', deviceId: `tili-monitor-${randomUUID()}` },
  }, 404));
  requireCheck(result.error === 'no-subscription', 'Web Push не дошёл до проверки подписки');
}

function safeError(error) {
  return error instanceof ProbeError ? error.message : 'Не удалось завершить проверку';
}

export async function runChecks(password) {
  const observed = {};
  const capture = async (id, check) => {
    try {
      await check();
      observed[id] = null;
      return true;
    } catch (error) {
      observed[id] = safeError(error);
      return false;
    }
  };
  const publicChecks = Promise.all([
    capture('landing', async () => {
      const body = await (await request(`${APP}/`)).text();
      requireCheck(/<title[^>]*>[^<]*TiLi/i.test(body), 'Лендинг не содержит страницы TiLi');
    }),
    capture('app', checkApp),
    capture('release', checkRelease),
    capture('api', async () => {
      const health = await readJson(await request(`${API}/healthz`));
      requireCheck(health.ok === true, 'API не подтвердил доступность базы');
    }),
    capture('proxy', async () => {
      const response = await request(`${APP}/v1/auth/session`, {}, 401);
      const result = await readJson(response);
      requireCheck(result.error === 'invalid_session', 'Прокси не доводит auth до API');
    }),
    capture('fallback', async () => {
      const response = await request(`${API}/v1/auth/session`, { headers: { origin: APP } }, 401);
      const result = await readJson(response);
      requireCheck(result.error === 'invalid_session' && response.headers.get('access-control-allow-origin') === APP
        && response.headers.get('access-control-allow-credentials') === 'true',
        'Резервный адрес не разрешает авторизованные запросы с tili.su');
    }),
    capture('push', checkPush),
  ]);
  const sessions = [];
  try {
    const authenticated = await capture('auth', async () => {
      const results = await Promise.allSettled([login(password), login(password)]);
      for (const result of results) if (result.status === 'fulfilled') sessions.push(result.value);
      const failure = results.find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;
      requireCheck(sessions[0] !== sessions[1], 'Сервер не создал две независимые сессии');
      await Promise.all(sessions.map(verifySession));
    });
    if (authenticated) {
      await Promise.all(['calendar', 'lumi'].map((kind) =>
        capture(kind, () => syncRoundTrip(kind, sessions[0], sessions[1]))));
    }
  } finally {
    await Promise.allSettled(sessions.map((cookie) =>
      request(`${APP}/v1/auth/logout`, { method: 'POST', headers: signed(cookie) }, 204)));
    await publicChecks;
  }
  return observed;
}

export function advanceIncidents(previous, observed) {
  const next = { ...previous };
  const opened = [];
  const recovered = [];
  for (const [id, failure] of Object.entries(observed)) {
    const old = previous[id];
    if (failure) {
      const failures = Math.min(2, (old?.failures ?? 0) + 1);
      next[id] = { failures, open: Boolean(old?.open || failures >= 2), detail: failure };
      if (next[id].open && !old?.open) opened.push(id);
    } else {
      if (old?.open) recovered.push(id);
      delete next[id];
    }
  }
  return { next, opened, recovered };
}

const escapeHtml = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function hasTelegram(env) {
  return Boolean(env.TILI_MONITOR_TELEGRAM_BOT_TOKEN && env.TILI_MONITOR_TELEGRAM_CHAT_ID);
}

function hasMail(env) {
  return Boolean(env.TILI_MONITOR_OWNER && env.TILI_MONITOR_SENDER && env.TILI_MONITOR_MAIL_KEY);
}

export async function sendOwnerMail(subject, lines, env) {
  requireCheck(/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(env.TILI_MONITOR_OWNER),
    'Для оповещений нужен ровно один адрес владельца');
  const text = lines.join('\n');
  const response = await request('https://goapi.unisender.ru/ru/transactional/api/v1/email/send.json', {
    method: 'POST',
    headers: { 'x-api-key': env.TILI_MONITOR_MAIL_KEY },
    json: {
      message: {
        recipients: [{ email: env.TILI_MONITOR_OWNER }],
        from_email: env.TILI_MONITOR_SENDER,
        from_name: 'TiLi — мониторинг',
        subject,
        global_language: 'ru',
        body: { plaintext: text, html: `<pre>${escapeHtml(text)}</pre>` },
      },
    },
  });
  const result = await readJson(response);
  requireCheck(result.status === 'success', 'Почтовый сервис не подтвердил отправку владельцу');
}

export async function sendOwnerTelegram(subject, lines, env) {
  const text = [subject, '', ...lines].join('\n');
  const response = await request(`https://api.telegram.org/bot${env.TILI_MONITOR_TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    json: {
      chat_id: env.TILI_MONITOR_TELEGRAM_CHAT_ID,
      text: text.slice(0, 3900),
      disable_web_page_preview: true,
    },
  });
  const result = await readJson(response);
  requireCheck(result.ok === true, 'Telegram не подтвердил отправку владельцу');
}

async function notifyOwner(subject, lines, env) {
  const tasks = [];
  if (hasMail(env)) tasks.push(sendOwnerMail(subject, lines, env).then(() => 'mail'));
  if (hasTelegram(env)) tasks.push(sendOwnerTelegram(subject, lines, env).then(() => 'telegram'));
  requireCheck(tasks.length > 0, 'Нужна почта владельца или Telegram для оповещений');
  const results = await Promise.allSettled(tasks);
  const ok = results.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  requireCheck(ok.length > 0, 'Ни один канал оповещения не сработал');
  return ok;
}

function buildMessage(observed, next, opened, recovered, env) {
  const test = env.TILI_MONITOR_TEST_MAIL === 'true';
  const active = Object.entries(next).filter(([, state]) => state.open);
  const pending = Object.entries(next).filter(([id, state]) => !state.open && observed[id]);
  const lines = [
    ...(test ? ['Тестовое оповещение владельцу TiLi. Пользователям сообщения не отправляются.', ''] : []),
    ...active.map(([id, state]) => `Не работает: ${names[id]} — ${state.detail}`),
    ...recovered.map((id) => `Восстановлено: ${names[id]}`),
    ...(test ? pending.map(([id, state]) => `Первая ошибка, перепроверим: ${names[id]} — ${state.detail}`) : []),
    ...(test && !active.length && !recovered.length && !pending.length ? ['Все основные проверки пройдены.'] : []),
    '',
    `Проверено: ${new Date().toISOString()}`,
    ...(env.GITHUB_RUN_ID ? [`Запуск: https://github.com/Tilkerman/great-idea/actions/runs/${env.GITHUB_RUN_ID}`] : []),
  ];
  const subject = opened.length
    ? 'TiLi: обнаружен сбой'
    : recovered.length
      ? 'TiLi: работа восстановлена'
      : 'TiLi: тест оповещений владельца';
  return { subject, lines, test };
}

async function main(env) {
  requireCheck(env.TILI_MONITOR_PASSWORD, 'Не настроено: TILI_MONITOR_PASSWORD');
  requireCheck(env.TILI_MONITOR_PASSWORD.length >= 24, 'Нужен отдельный случайный пароль тестового аккаунта');
  requireCheck(hasMail(env) || hasTelegram(env),
    'Нужен канал оповещения: почта (TILI_MONITOR_OWNER/SENDER/MAIL_KEY) и/или Telegram');

  const dryRun = env.TILI_MONITOR_DRY_RUN === 'true';
  const statePath = env.TILI_MONITOR_STATE ?? '.tili-monitor/state.json';
  let previous = {};
  try {
    previous = JSON.parse(await readFile(statePath, 'utf8'));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw new ProbeError('Не удалось прочитать состояние мониторинга');
  }

  const observed = await runChecks(env.TILI_MONITOR_PASSWORD);
  const { next, opened, recovered } = advanceIncidents(previous, observed);
  const { subject, lines, test } = buildMessage(observed, next, opened, recovered, env);

  if (!dryRun && (test || opened.length || recovered.length)) {
    const channels = await notifyOwner(subject, lines, env);
    console.log(`Owner notification accepted via ${channels.join(', ')}.`);
  } else if (dryRun && (test || opened.length || recovered.length)) {
    console.log(`[dry-run] would notify: ${subject}`);
    console.log(lines.join('\n'));
  }

  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(statePath, JSON.stringify(next));
  const incident = Object.values(next).some((state) => state.open);
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, `incident=${incident}\n`);
  console.log(`Completed ${Object.keys(observed).length} production checks; incident: ${incident ? 'open' : 'none'}.`);
  if (Object.values(observed).some(Boolean)) {
    for (const [id, detail] of Object.entries(observed)) {
      if (detail) console.log(`  fail ${id}: ${detail}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env).catch((error) => {
    console.error(safeError(error));
    process.exitCode = 1;
  });
}
