/**
 * tili.su Worker:
 * - /v1/* → api.tili.su (auth, sync, push, feedback) so cookies are first-party
 * - /app* → jsDelivr @APP_BUILD (gh-pages commit), fallback @gh-pages
 *
 * GitHub Pages custom-domain CDN can lag; jsDelivr + purge after each deploy.
 * raw.githubusercontent.com often fails from Workers (1101).
 */

const PUSH_HOST = 'api.tili.su';
const YANDEX_PUSH = 'https://functions.yandexcloud.net/d4eps3rpvttu70fnqs21';
const GH_REPO = 'Tilkerman/great-idea';

function upstreamUrls(path, env) {
  const pin = env?.APP_BUILD?.trim();
  const refs = pin && pin !== 'gh-pages' ? [pin, 'gh-pages'] : ['gh-pages'];
  return refs.flatMap((ref) => ['cdn.jsdelivr.net', 'fastly.jsdelivr.net'].map(
    (host) => `https://${host}/gh/${GH_REPO}@${ref}${path}`,
  ));
}

async function fetchAppPath(path, env) {
  for (const upstream of upstreamUrls(path, env)) {
    try {
      const res = await fetch(upstream, {
        cf: { cacheTtl: 0, cacheEverything: false },
      });
      if (res.ok) return res;
      await res.body?.cancel();
    } catch {
      // Try the same revision through the other CDN before falling back to the branch.
    }
  }
  return null;
}

function contentTypeFor(path) {
  if (path.endsWith('.html')) return 'text/html; charset=utf-8';
  if (path.endsWith('.js') || path.endsWith('.mjs')) {
    return 'application/javascript; charset=utf-8';
  }
  if (path.endsWith('.css')) return 'text/css; charset=utf-8';
  if (path.endsWith('.webmanifest') || path.endsWith('.json')) {
    return 'application/manifest+json; charset=utf-8';
  }
  if (path.endsWith('.png')) return 'image/png';
  if (path.endsWith('.svg')) return 'image/svg+xml';
  if (path.endsWith('.ico')) return 'image/x-icon';
  return 'application/octet-stream';
}

function yandexResponse(res) {
  const out = new Headers();
  const type = res.headers.get('content-type');
  if (type) out.set('content-type', type);
  return new Response(res.body, { status: res.status, headers: out });
}

async function fetchYandexPush(request) {
  const incoming = new URL(request.url);
  const upstream = new URL(YANDEX_PUSH);
  upstream.search = incoming.search;
  const headers = new Headers();
  const contentType = request.headers.get('content-type');
  if (contentType) headers.set('content-type', contentType);
  const res = await fetch(upstream.toString(), {
    method: request.method,
    headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
  });
  return yandexResponse(res);
}

async function yandexPost(body) {
  return fetch(YANDEX_PUSH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function rememberDevice(env, deviceId, owner) {
  if (!env.PUSH_DEVICES || !deviceId || !owner) return;
  await env.PUSH_DEVICES.put(`device:${deviceId}`, owner);
  const key = `owner:${owner}`;
  let ids = [];
  try {
    ids = JSON.parse(await env.PUSH_DEVICES.get(key) || '[]');
  } catch {
    ids = [];
  }
  if (!Array.isArray(ids)) ids = [];
  if (!ids.includes(deviceId)) ids.push(deviceId);
  await env.PUSH_DEVICES.put(key, JSON.stringify(ids.slice(-12)));
}

async function fanOutReminders(env, sourceId, owner, reminders) {
  if (!env.PUSH_DEVICES || !owner || !Array.isArray(reminders)) return;
  let ids = [];
  try {
    ids = JSON.parse(await env.PUSH_DEVICES.get(`owner:${owner}`) || '[]');
  } catch {
    ids = [];
  }
  if (!Array.isArray(ids)) return;
  await Promise.all(ids.filter((id) => id && id !== sourceId).map((id) => yandexPost({
    action: 'reminders',
    deviceId: id,
    owner,
    reminders,
    replace: true,
  }).catch(() => null)));
}

async function handlePushPost(request, env) {
  const raw = await request.text();
  let body = {};
  try {
    body = JSON.parse(raw);
  } catch {
    body = {};
  }
  const action = String(body.action || '');
  const deviceId = String(body.deviceId || '');
  const owner = String(body.owner || '').trim().toLowerCase();
  const upstream = await fetch(YANDEX_PUSH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw,
  });
  if (action === 'subscribe' || action === 'reminders') {
    await rememberDevice(env, deviceId, owner);
  }
  if (action === 'reminders') {
    await fanOutReminders(env, deviceId, owner, body.reminders);
  }
  return yandexResponse(upstream);
}

export default {
  async scheduled(_event, _env, ctx) {
    ctx.waitUntil(fetch(YANDEX_PUSH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'tick' }),
    }));
  },

  async fetch(request, env) {
    try {
      const url = new URL(request.url);

      if (url.pathname === '/v1/push' || url.pathname.startsWith('/v1/push/')) {
        if (request.method === 'GET' || request.method === 'HEAD') return fetchYandexPush(request);
        return handlePushPost(request, env);
      }

      if (url.pathname.startsWith('/v1/')) {
        const upstream = new URL(request.url);
        upstream.hostname = PUSH_HOST;
        upstream.protocol = 'https:';
        const headers = new Headers(request.headers);
        headers.set('Host', PUSH_HOST);
        return fetch(
          new Request(upstream.toString(), {
            method: request.method,
            headers,
            body:
              request.method !== 'GET' && request.method !== 'HEAD'
                ? request.body
                : undefined,
            redirect: 'follow',
          }),
        );
      }

      if (url.pathname === '/app' || url.pathname.startsWith('/app/')) {
        let path = url.pathname;
        if (path === '/app' || path === '/app/') path = '/app/index.html';

        // No redirect on /app/ — iOS «На экран Домой» validates manifest start_url (must be 200).
        const res = await fetchAppPath(path, env);
        if (!res) {
          return new Response(`Upstream 404: ${path}`, { status: 502 });
        }

        const isShell = path.endsWith('.html') || path.endsWith('sw.js');
        const headers = new Headers();
        headers.set('Content-Type', contentTypeFor(path));
        headers.set(
          'Cache-Control',
          isShell ? 'no-store, must-revalidate' : 'public, max-age=31536000, immutable',
        );
        if (isShell) {
          headers.set('CDN-Cache-Control', 'no-store');
          headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
        }
        return new Response(res.body, { status: 200, headers });
      }

      return new Response('Not found', { status: 404 });
    } catch (err) {
      return new Response(`Worker error: ${String(err)}`, { status: 500 });
    }
  },
};
