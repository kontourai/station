import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { type Browser, chromium, type Page } from '@playwright/test';
import {
  UI_MIME_TYPES,
  uiRequestHandler,
} from '../packages/cli/src/commands/lifecycle.js';
import { E2E_STATION_COMPATIBILITY } from '../tests/helpers/current-station-contract.js';
import {
  fulfillStationShellRead,
  SHELL_FIXTURE_ENVIRONMENT_ID,
} from '../tests/helpers/station-shell-fixtures.js';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { readFirstPaintApproval } from './lib/ui-first-paint-approval.mjs';
import {
  compareFirstPaint,
  FIRST_PAINT_MERGE_ALLOWANCE_BYTES,
  FIRST_PAINT_TOTAL_LIMIT_BYTES,
  type FirstPaintPair,
  type FirstPaintRequest,
  loadFirstPaintAssetSizes,
  FIRST_PAINT_PAIR_COUNT as pairCount,
  summarizeFirstPaintRequests,
} from './lib/ui-first-paint-measurement.mjs';

const selector = '.home-view [aria-label="What would you like done?"]';
const marker = 'cold-home-composer-painted';
const timeout = 90_000;
const viewport = { width: 1440, height: 900 };
const network = {
  offline: false,
  latency: 100,
  downloadThroughput: 200_000,
  uploadThroughput: 100_000,
  connectionType: 'cellular4g',
} as const;
const cpuRate = 4;
const appConfig = {
  builtinAgentEngineConnectionId: null,
  firstRun: { status: 'skipped' },
};

async function fixtureHome(page: Page, origin: string, unexpected: string[]) {
  await page.route(
    (url) => url.origin !== origin,
    (route) => route.abort(),
  );
  await page.route(`${origin}/.well-known/station/v1`, (route) =>
    route.fulfill({
      json: {
        schemaVersion: 1,
        environmentId: SHELL_FIXTURE_ENVIRONMENT_ID,
        authentication: { scheme: 'bearer', protocolVersion: 1 },
        transports: { http: 1, sse: 1, websocket: 1 },
        compatibility: E2E_STATION_COMPATIBILITY,
        capabilities: {},
      },
    }),
  );
  const reads: Record<string, unknown> = {
    '/api/settings/managed-policy': { success: true, data: { state: 'none' } },
    '/api/setup-imports/sources': { success: true, data: [] },
    '/api/config/app': { success: true, data: appConfig },
    '/api/system/identity': {
      environmentId: SHELL_FIXTURE_ENVIRONMENT_ID,
      instanceId: 'cold-home',
      bootId: 'cold-home-boot',
      sha: '1111111111111111111111111111111111111111',
    },
    '/api/system/status': {
      ready: true,
      acp: { connected: false, connections: [] },
      clis: {},
      prerequisites: [],
      providers: {
        configuredChatReady: true,
        configured: [],
        detected: { ollama: false, bedrock: false },
      },
    },
    '/config/app': { success: true, data: appConfig },
    '/notifications': { success: true, data: [] },
    '/api/me/notifications': { success: true, data: [] },
    '/acp/connections': { success: true, data: [] },
  };
  await page.route(
    (url) =>
      url.origin === origin &&
      (url.pathname.startsWith('/api/') ||
        Object.hasOwn(reads, url.pathname) ||
        url.pathname === '/events'),
    async (route) => {
      const request = route.request();
      const method = request.method();
      const pathname = new URL(request.url()).pathname;
      if (method === 'POST' && pathname === '/api/presence/focus') {
        return route.fulfill({ status: 204 });
      }
      if (method === 'GET') {
        if (Object.hasOwn(reads, pathname))
          return route.fulfill({ json: reads[pathname] });
        if (pathname === '/events') {
          return route.fulfill({
            headers: { 'content-type': 'text/event-stream' },
            body: 'data: {"event":"connected"}\n\n',
          });
        }
        if (await fulfillStationShellRead(route)) return;
      }
      unexpected.push(`${method} ${pathname}`);
      return route.abort();
    },
  );

  await page.addInitScript(`(() => {
      const { selector, marker, environmentId } = ${JSON.stringify({
        selector,
        marker,
        environmentId: SHELL_FIXTURE_ENVIRONMENT_ID,
      })};
      localStorage.setItem(
        'station-connect-connections',
        JSON.stringify([
          {
            id: 'cold-home',
            name: 'Cold Home Station',
            url: location.origin,
            environmentId,
            lastConnected: Date.now(),
          },
        ]),
      );
      localStorage.setItem('station-connect-connections-active', 'cold-home');
      function composerVisible() {
        const composer = document.querySelector(selector);
        if (!composer || document.querySelector('.station-startup-frame'))
          return false;
        const rect = composer.getBoundingClientRect();
        const style = getComputedStyle(composer);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          rect.top >= 0 &&
          rect.bottom <= innerHeight &&
          style.display !== 'none' &&
          style.visibility === 'visible' &&
          style.opacity !== '0'
        );
      }
      function check(visibleOnPreviousFrame) {
        const visible = composerVisible();
        if (visible && visibleOnPreviousFrame) {
          performance.mark(marker);
        } else {
          requestAnimationFrame(() => check(visible));
        }
      }
      requestAnimationFrame(() => check(false));
    })();`);
}

async function measure(browser: Browser, origin: string) {
  const context = await browser.newContext({
    viewport,
    serviceWorkers: 'block',
  });
  const errors: string[] = [];
  const unexpected: string[] = [];
  try {
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await fixtureHome(page, origin, unexpected);

    const cdp = await context.newCDPSession(page);
    const byId = new Map<string, FirstPaintRequest>();
    const requests: FirstPaintRequest[] = [];
    cdp.on('Network.requestWillBeSent', (event) => {
      const previous = byId.get(event.requestId);
      if (previous && event.redirectResponse)
        previous.response = event.redirectResponse;
      const request = {
        url: event.request.url,
        type: event.type,
        startedMs: event.wallTime * 1000,
      };
      requests.push(request);
      byId.set(event.requestId, request);
    });
    cdp.on('Network.responseReceived', (event) => {
      const request = byId.get(event.requestId);
      if (request) {
        request.response = event.response;
        request.type = event.type;
      }
    });
    cdp.on('Network.loadingFailed', (event) => {
      const request = byId.get(event.requestId);
      if (request) request.failure = event.errorText;
    });
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.setBypassServiceWorker', { bypass: true });
    await cdp.send('Network.emulateNetworkConditions', network);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });

    await page.goto(origin, { waitUntil: 'commit', timeout });
    const paint = await page.waitForFunction(
      (name) => {
        const mark = performance.getEntriesByName(name)[0];
        return (
          mark && {
            wallMs: performance.timeOrigin + mark.startTime,
            sinceNavigationMs: mark.startTime,
          }
        );
      },
      marker,
      { timeout },
    );
    const { wallMs, sinceNavigationMs } = await paint.jsonValue();

    // A request started before paint still costs its full encoded body.
    const deadline = performance.now() + 30_000;
    while (
      performance.now() < deadline &&
      requests.some(
        (request) =>
          request.startedMs < wallMs &&
          /^https?:/.test(request.url) &&
          !request.response &&
          !request.failure,
      )
    ) {
      await delay(50);
    }
    if (errors.length || unexpected.length)
      throw new Error('Cold Home fixture did not settle cleanly');
    return summarizeFirstPaintRequests(
      requests,
      origin,
      wallMs,
      sinceNavigationMs,
    );
  } catch (error) {
    if (errors.length || unexpected.length) {
      throw new Error(
        JSON.stringify({ pageErrors: errors, unexpectedRequests: unexpected }),
        { cause: error },
      );
    }
    throw error;
  } finally {
    await context.close();
  }
}

function assetHandler(dir: string) {
  fs.accessSync(path.join(dir, 'index.html'));
  return uiRequestHandler({
    http,
    crypto,
    fs,
    path,
    dir,
    mime: UI_MIME_TYPES,
    inject: '<script>window.__API_BASE__=window.location.origin</script>',
    upstreamPort: 0,
    backendPrefixes: [],
  });
}

function printAmbiguousAssets({
  ambiguousAssets,
}: ReturnType<typeof compareFirstPaint>) {
  console.log(
    `Cold Home ambiguous assets (2–5 of ${pairCount} starts):${ambiguousAssets.length ? '' : ' none'}`,
  );
  for (const {
    identity,
    occurrence,
    baseStarts,
    candidateStarts,
  } of ambiguousAssets) {
    const line = `${identity} #${occurrence}: ${baseStarts}/${pairCount} → ${candidateStarts}/${pairCount} starts`;
    if (baseStarts === 0)
      console.warn(`WARNING: candidate-only ambiguous asset ${line}`);
    else console.log(line);
  }
}

async function run(baseDir: string, candidateDir: string, output?: string) {
  const handlers = {
    base: assetHandler(baseDir),
    candidate: assetHandler(candidateDir),
  };
  let current: keyof typeof handlers = 'base';
  const server = http.createServer((request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405).end();
      return;
    }
    handlers[current](request, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (
      !address ||
      typeof address === 'string' ||
      [3000, 3141].includes(address.port)
    ) {
      throw new Error('Cold Home fixture requires an isolated loopback port');
    }
    const origin = `http://127.0.0.1:${address.port}`;
    const browser = await chromium.launch();
    const pairs: FirstPaintPair[] = [];
    try {
      for (let index = 0; index < pairCount; index++) {
        current = index % 2 === 0 ? 'base' : 'candidate';
        const first = await measure(browser, origin);
        current = current === 'base' ? 'candidate' : 'base';
        const second = await measure(browser, origin);
        const pair =
          current === 'candidate'
            ? { base: first, candidate: second }
            : { base: second, candidate: first };
        pairs.push(pair);
        const metrics = ({
          requests,
          encodedBytes,
          composerPaintMs,
        }: typeof first) => ({
          requests,
          encodedBytes,
          composerPaintMs: Math.round(composerPaintMs),
        });
        console.log(
          JSON.stringify({
            pair: index + 1,
            base: metrics(pair.base),
            candidate: metrics(pair.candidate),
          }),
        );
      }
    } finally {
      await browser.close();
    }

    const result = compareFirstPaint(
      pairs,
      loadFirstPaintAssetSizes(baseDir),
      loadFirstPaintAssetSizes(candidateDir),
    );
    printAmbiguousAssets(result);
    const approved =
      !result.ok &&
      (await readFirstPaintApproval(process.env, (args: string[]) =>
        execFileSyncBounded('git', args, {
          encoding: 'utf8',
          windowsHide: true,
        }).trim(),
      ));
    const verdict = result.ok || approved ? 'PASS' : 'FAIL';
    const summary = `Cold Home first paint: ${verdict} | charged requests ${result.base.requests} → ${result.candidate.requests} (Δ ${result.delta.requests}) | normalized Brotli JS bytes ${result.base.encodedBytes} → ${result.candidate.encodedBytes} (Δ ${result.delta.encodedBytes})${approved ? ' | Owner approved the increase (first-paint-approved)' : ''}`;
    console.log(summary);
    if (!result.ok) {
      console.log(
        `One merge may add ${FIRST_PAINT_MERGE_ALLOWANCE_BYTES} B and no request, while the total stays within ${FIRST_PAINT_TOTAL_LIMIT_BYTES} B.`,
      );
      for (const asset of result.assets) {
        console.log(
          `${asset.identity} #${asset.occurrence}: ${asset.baseStarts}/${pairCount} → ${asset.candidateStarts}/${pairCount} starts, ${asset.baseBytes} → ${asset.candidateBytes} B`,
        );
      }
    }
    if (output) {
      fs.writeFileSync(
        output,
        JSON.stringify(
          { viewport, network, cpuRate, pairs, result, approved },
          null,
          2,
        ) + '\n',
      );
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${summary}\n`);
    }
    if (verdict === 'FAIL') {
      if (process.env.GITHUB_OUTPUT) {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, 'regression=true\n');
      }
      process.exitCode = 1;
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

const [baseDir, candidateDir, output, ...extra] = process.argv.slice(2);
if (!baseDir || !candidateDir || extra.length) {
  throw new Error(
    'Usage: npm run ui:first-paint -- BASE_BUILD_DIR CANDIDATE_BUILD_DIR [REPORT_JSON]',
  );
}
try {
  await run(path.resolve(baseDir), path.resolve(candidateDir), output);
} catch (error) {
  const message =
    'Cold Home first paint: infrastructure failure, not a regression';
  console.error(message, error);
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${message}\n`);
  process.exitCode = 1;
}
