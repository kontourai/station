/**
 * Station Service Worker — opens the request named by a Web Push approval.
 * Other notifications may supply provider actions.
 */

// Replaced by the web build; development and native shells never cache.
// The build injects the listener's own asset and document rules
// (packages/shared/src/ui-document-policy.ts), so the two cannot drift.
const OFFLINE_BUILD = /* STATION_OFFLINE_BUILD */ null;
const SHELL_CACHE = `station-shell-${OFFLINE_BUILD?.version}`;
const IMMUTABLE_ASSET = OFFLINE_BUILD && new RegExp(OFFLINE_BUILD.immutable);

// How long a download may stand still. A page without its first script has no
// code that could notice, so it has to end in an error here.
const STILL_MS = 30_000;

/**
 * The one way this worker downloads a file. From the question to the last byte
 * a download that stands still is ended, whoever reads it and whatever it
 * answers. `whole` is a complete copy, or rejects; `stop` ends the download for
 * whoever throws its answer away.
 */
async function download(request, options, given) {
  const end = new AbortController();
  const stop = () => end.abort();
  let still;
  const moved = () => {
    clearTimeout(still);
    still = setTimeout(stop, STILL_MS);
  };
  given?.addEventListener('abort', stop);
  if (given?.aborted) stop();
  moved();
  try {
    const response = await fetch(request, { ...options, signal: end.signal });
    moved();
    // Read beside the answer: a page that reads slowly is no standstill.
    const whole = wholeBody(response.clone(), moved).finally(() =>
      clearTimeout(still),
    );
    whole.catch(() => {});
    return { response, whole, stop };
  } catch (error) {
    clearTimeout(still);
    throw error;
  }
}

/** One of this build's own files, without cookies or bearer headers. */
async function anonymousDownload(url, given) {
  const asset = IMMUTABLE_ASSET.test(
    new URL(url, self.location.origin).pathname.slice(1),
  );
  const file = await download(
    url,
    {
      credentials: 'omit',
      cache: asset ? 'default' : 'no-cache',
      redirect: 'error',
    },
    given,
  );
  if (file.response.type === 'opaque' || !isWhole(file.response, asset)) {
    file.stop();
    throw new Error('Offline shell unavailable');
  }
  return file;
}

/**
 * Whether an answer is the whole file. 206 is only a piece of one. Some servers
 * send their page for a file they don't have.
 */
function isWhole(response, asset) {
  return (
    response.status === 200 &&
    !(asset && /^text\/html/i.test(response.headers.get('content-type') ?? ''))
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      if (OFFLINE_BUILD) {
        const cache = await caches.open(SHELL_CACHE);
        // Each stored response is fetched without cookies, bearer headers or a query.
        await Promise.all(
          OFFLINE_BUILD.precache.map(async (url) => {
            const response = await (await anonymousDownload(url)).whole;
            if (url === '/offline-shell.json') {
              const headers = new Headers({
                'Content-Type': 'text/html; charset=utf-8',
                'Referrer-Policy': 'no-referrer',
                'X-Content-Type-Options': 'nosniff',
              });
              headers.set('Content-Security-Policy', OFFLINE_BUILD.csp);
              headers.set('Cache-Control', 'no-store');
              const { html } = await response.json();
              if (typeof html !== 'string')
                throw new Error('Invalid offline shell');
              await cache.put('/offline.html', new Response(html, { headers }));
            } else await cache.put(url, response);
          }),
        );
      }
      await self.skipWaiting();
    })(),
  );
});
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('station-shell-') && name !== SHELL_CACHE)
          await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  ),
);

// Multiple signed-in tabs can share the same download. Keep capacity for
// foreground requests and retry missing chunks on a later visit.
let warming;
async function warmWorkspace() {
  const cache = await caches.open(SHELL_CACHE);
  const urls = OFFLINE_BUILD.warm;
  for (let i = 0; i < urls.length; i += 4) {
    await Promise.allSettled(
      urls.slice(i, i + 4).map(async (url) => {
        if (!(await cache.match(url)))
          await cache.put(url, await (await anonymousDownload(url)).whole);
      }),
    );
  }
}

self.addEventListener('message', (event) => {
  if (
    event.data !== 'station:warm-workspace' ||
    !OFFLINE_BUILD ||
    self.navigator.connection?.saveData
  )
    return;
  warming ??= warmWorkspace().finally(() => {
    warming = undefined;
  });
  event.waitUntil(warming);
});

// How long a page waits for this device's storage before the network answers.
const STORAGE_WAIT_MS = 1_000;
// How long when the network has nothing to offer but a failure.
const LAST_WAIT_MS = 5_000;

/** The saved copy, or nothing: storage that fails is not an answer. */
async function savedCopy(pathname) {
  try {
    return await (await caches.open(SHELL_CACHE)).match(pathname);
  } catch {
    return undefined;
  }
}

/** Nor is storage that hangs. */
const within = (reading, waitMs) =>
  Promise.race([
    reading,
    new Promise((resolve) => setTimeout(resolve, waitMs)),
  ]);

/** The first reading that finds a copy, or nothing once all have ended. */
const firstFound = (readings) =>
  new Promise((resolve) => {
    let left = readings.length;
    for (const reading of readings)
      reading.then((copy) => {
        left -= 1;
        if (copy || !left) resolve(copy);
      });
  });

/**
 * An answer with all of its file; a body that breaks off rejects. `moved`, if
 * given, hears of every piece.
 */
async function wholeBody(response, moved) {
  if (response.type === 'error') return response;
  const pieces = [];
  const reader = response.body?.getReader();
  for (;;) {
    const { done, value } = (await reader?.read()) ?? { done: true };
    if (done) break;
    moved?.();
    pieces.push(value);
  }
  const headers = new Headers(response.headers);
  // The body is unpacked by now.
  headers.delete('content-encoding');
  headers.delete('content-length');
  const { status, statusText } = response;
  return new Response(new Blob(pieces), { status, statusText, headers });
}

/** One of this build's own files. */
async function serveAsset(event, url) {
  const reading = savedCopy(url.pathname);
  const known = await within(
    reading.then((copy) => ({ copy })),
    STORAGE_WAIT_MS,
  );
  if (known?.copy) return known.copy;
  // Nothing is saved: the page can have the answer as it arrives.
  if (known) return fromNetwork(event, url, reading);
  // Storage is more often slow than broken, and the network may stop halfway:
  // whichever has the whole file first answers, and the other one is let go.
  const stop = new AbortController();
  const network = fromNetwork(event, url, reading, stop.signal)
    .then((response) => wholeBody(response))
    // It always ends in an answer: storage that hangs never gives one.
    .catch(
      async () => (await within(reading, LAST_WAIT_MS)) ?? Response.error(),
    );
  event.waitUntil(network);
  const first = await firstFound([reading, network]);
  stop.abort();
  return first;
}

/**
 * Always answers, if only with a failure. A save that is refused or never ends
 * costs nobody the page.
 */
async function fromNetwork(event, url, reading, given) {
  // Keeps the worker awake until the file has ended.
  const beside = ({ whole }, save) =>
    event.waitUntil(whole.then(save).catch(() => {}));
  try {
    const first = await anonymousDownload(url.href, given);
    beside(first, async (whole) =>
      (await caches.open(SHELL_CACHE)).put(url.pathname, whole),
    );
    return first.response;
  } catch {
    // Asked once more, as the page itself would have.
    const second = await download(event.request, {}, given).catch(
      () => undefined,
    );
    const answer = second?.response;
    if (
      answer &&
      isWhole(answer, IMMUTABLE_ASSET.test(url.pathname.slice(1)))
    ) {
      beside(second);
      return answer;
    }
    // Anything else is no better than no answer: a slow copy beats it.
    // The first reading goes on, and a new one runs beside it: the first may
    // hang, and another tab may have saved the file since.
    const late = await within(
      firstFound([reading, savedCopy(url.pathname)]),
      LAST_WAIT_MS,
    );
    // The page may read why, but never run a piece of a file.
    if (late || !answer || answer.status === 206) {
      second?.stop();
      return late ?? Response.error();
    }
    beside(second);
    return answer;
  }
}

self.addEventListener('fetch', (event) => {
  if (!OFFLINE_BUILD) return;
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.search ||
    request.headers.has('authorization') ||
    request.headers.has('range')
  )
    return;
  // Navigation responses can carry auth redirects and per-request CSP nonces.
  // Pass them through unchanged; fallback uses ONLY the generated static shell.
  if (request.mode === 'navigate') {
    if (
      /^\/(?:api|events|auth|account|sign-in|sign-out|register|\.well-known)(?:\/|$)/.test(
        url.pathname,
      )
    )
      return;
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (![502, 503, 504].includes(response.status)) return response;
          return (
            (await within(savedCopy('/offline.html'), LAST_WAIT_MS)) || response
          );
        } catch {
          return (
            (await within(savedCopy('/offline.html'), LAST_WAIT_MS)) ||
            Response.error()
          );
        }
      })(),
    );
    return;
  }
  const immutable = IMMUTABLE_ASSET.test(url.pathname.slice(1));
  const staticShell = OFFLINE_BUILD.precache.includes(url.pathname);
  if (!immutable && !staticShell) return;
  event.respondWith(serveAsset(event, url));
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    return;
  }

  const {
    title = 'Station',
    body = '',
    category = 'general',
    approvalId,
    notificationId,
    apiBase = '',
    url,
    actions: customActions,
  } = data;

  // Determine notification tag and actions based on payload type
  const isApproval = !!approvalId || category === 'approval-request';
  const tag = approvalId
    ? `approval-${approvalId}`
    : `notification-${notificationId || Date.now()}`;
  const actions = isApproval
    ? [{ action: 'open', title: 'Open' }]
    : (customActions || []).map((a) => ({ action: a.id, title: a.label }));

  const showPromise = self.registration.showNotification(title, {
    body,
    icon: '/favicon.png',
    badge: '/favicon.png',
    tag,
    requireInteraction: isApproval || category === 'urgent',
    data: { approvalId, notificationId, apiBase, category, url },
    actions,
  });

  event.waitUntil(showPromise);
});

self.addEventListener('notificationclick', (event) => {
  const { action } = event;
  const { approvalId, notificationId, category, apiBase, url } =
    event.notification.data || {};

  event.notification.close();

  // Requests go to this worker's own Station, never to a base the payload
  // names elsewhere.
  const stationBase = sameOriginApiBase(apiBase);

  if (
    !approvalId &&
    category !== 'approval-request' &&
    notificationId &&
    action
  ) {
    event.waitUntil(
      fetch(
        `${stationBase}/notifications/${encodeURIComponent(notificationId)}/action/${encodeURIComponent(action)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        },
      ).catch(() => {}),
    );
    return;
  }

  // Default tap — focus an existing tab and hand it the link, so the running
  // app opens it in place (on the Station the link names) instead of
  // reloading; a tab that does not answer (an older bundle, or one still
  // loading) is navigated to the link instead. With no tab, open one.
  const targetUrl = sameOriginTarget(url);
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        const existing =
          clients.find((c) => c.focused) ?? clients.find((c) => c.focus);
        if (existing) {
          return Promise.resolve(existing.focus())
            .then(() => askClientToOpen(existing, targetUrl))
            .then((handled) => {
              if (handled || !('navigate' in existing)) return undefined;
              return existing.navigate(targetUrl).catch(() => undefined);
            });
        }
        return self.clients.openWindow(targetUrl);
      }),
  );
});

/** How long a tab has to say it opened the link before it is navigated. */
const OPEN_ANSWER_TIMEOUT_MS = 1500;

/**
 * Asks a tab's running app to open `targetUrl` (`station-notification-open`,
 * answered by `NotificationStationOpener`). Resolves whether it answered.
 */
function askClientToOpen(client, targetUrl) {
  if (
    typeof client.postMessage !== 'function' ||
    typeof MessageChannel === 'undefined'
  )
    return Promise.resolve(false);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), OPEN_ANSWER_TIMEOUT_MS);
    channel.port1.onmessage = (message) => {
      clearTimeout(timer);
      resolve(Boolean(message.data?.handled));
    };
    try {
      client.postMessage(
        { type: 'station-notification-open', url: targetUrl },
        [channel.port2],
      );
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

/**
 * The tap's destination as an absolute URL on this worker's own origin, or
 * the inbox. The server already keeps push links on Station; this refuses
 * anything else (an absolute URL, `//host`, a path whose dot segments
 * resolve off-origin) in case a payload ever carries one. The absolute,
 * resolved URL is used as is, so it is never re-parsed as `//host`.
 */
function sameOriginTarget(url) {
  const origin = self.location.origin;
  if (typeof url === 'string' && url && !url.includes('\\')) {
    try {
      const target = new URL(url, `${origin}/`);
      if (
        (target.protocol === 'https:' || target.protocol === 'http:') &&
        target.origin === origin &&
        !target.pathname.startsWith('//')
      )
        return target.href;
    } catch {
      // Unparseable: the inbox.
    }
  }
  return new URL('/notifications', `${origin}/`).href;
}

/**
 * The API base for a tap's request: the payload's `apiBase` only when it is
 * on this worker's own origin (an http(s) URL, any path, no trailing slash),
 * else this origin. A payload can name where its request goes, never a
 * different host.
 */
function sameOriginApiBase(apiBase) {
  const origin = self.location.origin;
  if (typeof apiBase === 'string' && apiBase && !apiBase.includes('\\')) {
    try {
      const base = new URL(apiBase, `${origin}/`);
      if (
        (base.protocol === 'https:' || base.protocol === 'http:') &&
        base.origin === origin &&
        !base.pathname.startsWith('//')
      )
        return `${base.origin}${base.pathname.replace(/\/+$/, '')}`;
    } catch {
      // Unparseable: this origin.
    }
  }
  return origin;
}
