/**
 * Real-Chromium integration for the Browser pane's live surface (#90 wave 2):
 * a server session registers a screencast surface, a viewer receives real
 * frames, human input changes the page, a dialog a person's click opens is
 * held for that person without wedging the surface, and the page's console
 * and a screenshot are read from the real browser.
 *
 * Runs against an INSTALLED Chrome/Edge only (never a download). With none
 * installed every case reports an explicit skip naming why: a missing
 * prerequisite is not a pass.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSurfaceRecord } from '@kontourai/station-contracts/live-surface';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { jpegSize } from '../../live-surface/jpeg-size.js';
import {
  dispatchHumanInput,
  type LiveSurfaceEntry,
  LiveSurfaceRegistry,
} from '../../live-surface/registry.js';
import { createLocalBrowserHostResolver } from '../browser-host.js';
import { BrowserLiveSurfaces } from '../browser-live-surfaces.js';
import { BrowserSessionRegistry } from '../browser-session-registry.js';
import {
  ChromiumAcquisition,
  defaultChromiumAcquisitionDeps,
} from '../chromium-acquisition.js';
import { ChromiumServerHost } from '../hosts/chromium-server-host.js';
import {
  deriveStationListeners,
  localInterfaceAddresses,
} from '../station-listeners.js';

const acquisitionHome = mkdtempSync(join(tmpdir(), 'station-screencast-acq-'));
const acquisitionStatus = new ChromiumAcquisition(
  acquisitionHome,
  defaultChromiumAcquisitionDeps(),
).status();
const executablePath =
  acquisitionStatus.state === 'found-system'
    ? acquisitionStatus.executablePath
    : undefined;
const SKIP_REASON = `no installed Google Chrome / Microsoft Edge / Chromium was found (acquisition state: ${acquisitionStatus.state}); this real-browser test never downloads one`;

const FIXTURE = `<!doctype html><html><head><title>fixture</title>
<style>body{margin:0;font:16px sans-serif}button{position:absolute;width:200px;height:80px}</style>
</head><body>
<p id="out">idle</p>
<button id="go" style="left:40px;top:100px">Go</button>
<button id="nag" style="left:40px;top:260px">Nag</button>
<button id="ask" style="left:300px;top:100px">Ask</button>
<button id="noisy" style="left:300px;top:260px">Noisy</button>
<script>
document.getElementById('ask').addEventListener('click', () => {
  const name = prompt('Your name?', 'Ada');
  document.getElementById('out').textContent = 'name:' + name;
});
document.getElementById('noisy').addEventListener('click', () => {
  console.error('fixture error', 7);
  setTimeout(() => { throw new TypeError('fixture boom'); }, 0);
});
document.getElementById('go').addEventListener('click', () => {
  document.getElementById('out').textContent = 'clicked';
});
document.getElementById('nag').addEventListener('click', () => {
  alert('are you sure?');
  document.getElementById('out').textContent = 'after-alert';
});
</script></body></html>`;

// No <meta name=viewport>: on a mobile viewport Chrome lays this out at 980
// CSS px and shows it zoomed out to fit. Two full-width bands far down the
// page, so a tap mapped without the page zoom lands above both of them.
const NO_META_FIXTURE = `<!doctype html><html><head><title>nometa</title>
<style>body{margin:0}.band{position:absolute;left:0;width:100%;height:300px}</style>
</head><body>
<p id="out" style="position:absolute;top:0;margin:0">idle</p>
<div id="tap" class="band" style="top:1000px;background:#08f"></div>
<div id="click" class="band" style="top:1500px;background:#f80"></div>
<script>
document.getElementById('tap').addEventListener('click', () => {
  document.getElementById('out').textContent = 'tapped';
});
document.getElementById('click').addEventListener('click', () => {
  document.getElementById('out').textContent = 'clicked';
});
</script></body></html>`;

const HUMAN = {
  kind: 'human',
  principal: 'human:local:operator',
  device: 'device:test',
} as const;

describe('Browser live surface against a real installed Chromium', () => {
  let fixture: Server;
  let fixtureUrl = '';
  let home = '';
  let sessions: BrowserSessionRegistry;
  let surfaces: LiveSurfaceRegistry;
  let binder: BrowserLiveSurfaces;
  let browserSessionId = '';

  const live = () => sessions.liveTarget(browserSessionId)!;
  const evaluate = async (expression: string) => {
    const target = live();
    const result = await target.host
      .cdp()
      .send<{ result: { value?: unknown } }>(
        'Runtime.evaluate',
        { expression, returnByValue: true },
        target.target.cdpSessionId,
      );
    return result.result.value;
  };
  const poll = async <T>(
    read: () => Promise<T>,
    accept: (value: T) => boolean,
    timeoutMs = 15_000,
  ): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      let value: T | undefined;
      try {
        value = await read();
        if (accept(value)) return value;
      } catch {
        // A read racing a navigation is retried.
      }
      if (Date.now() > deadline) return value as T;
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const entry = (): LiveSurfaceEntry => {
    const surfaceId = binder.surfaceIdFor(browserSessionId);
    if (!surfaceId) throw new Error('the live session has no surface');
    const found = surfaces.get(surfaceId);
    if (!found) throw new Error(`surface ${surfaceId} is not registered`);
    return found;
  };
  const click = (x: number, y: number) => {
    const surface = entry();
    return dispatchHumanInput(surface, HUMAN, surface.lease.snapshot().epoch, [
      { kind: 'pointer', type: 'move', x, y },
      { kind: 'pointer', type: 'down', x, y, button: 'left', clickCount: 1 },
      { kind: 'pointer', type: 'up', x, y, button: 'left', clickCount: 1 },
    ]);
  };

  beforeAll(async () => {
    if (!executablePath) return;
    const chromium = executablePath;
    fixture = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(req.url === '/no-meta' ? NO_META_FIXTURE : FIXTURE);
    });
    const port = await new Promise<number>((resolve) =>
      fixture.listen(0, '127.0.0.1', () =>
        resolve((fixture.address() as AddressInfo).port),
      ),
    );
    fixtureUrl = `http://127.0.0.1:${port}/`;
    home = mkdtempSync(join(tmpdir(), 'station-screencast-real-'));
    // A Station port that cannot collide with the fixture's.
    const stationPort = port > 60_000 ? port - 10 : port + 10;
    const listeners = deriveStationListeners({
      serverPort: stationPort,
      configuredOrigins: [`http://127.0.0.1:${stationPort}`],
    });
    sessions = new BrowserSessionRegistry({
      stationHome: home,
      hostResolver: createLocalBrowserHostResolver(
        () =>
          new ChromiumServerHost({
            executablePath: chromium,
            egressPolicy: {
              listeners: () => listeners,
              interfaceAddresses: localInterfaceAddresses,
              reach: { kind: 'operator' },
            },
            launchTimeoutMs: 120_000,
          }),
      ),
    });
    surfaces = new LiveSurfaceRegistry({ dispatchTimeoutMs: 10_000 });
    binder = new BrowserLiveSurfaces({
      sessions,
      surfaces,
      authorizeProject: async () => ({ kind: 'operator' }),
    });
    const session = await sessions.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: fixtureUrl,
      viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
      actor: { kind: 'operator' },
    });
    browserSessionId = session.browserSessionId;
    await poll(
      () => evaluate('document.readyState + "|" + document.title'),
      (value) => value === 'complete|fixture',
    );
  }, 180_000);

  afterAll(async () => {
    if (executablePath) {
      await binder?.dispose().catch(() => {});
      await sessions?.shutdown().catch(() => {});
      await surfaces?.dispose().catch(() => {});
      await new Promise<void>((r) =>
        fixture ? fixture.close(() => r()) : r(),
      );
      if (home) rmSync(home, { recursive: true, force: true });
    }
    rmSync(acquisitionHome, { recursive: true, force: true });
  }, 60_000);

  test('a viewer attached to the session surface receives real JPEG frames with the effective DSF', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const surface = entry();
    const viewer = surface.hub.attach(
      { maxFps: 10, quality: 50, maxWidth: 640, maxHeight: 640 },
      { principal: HUMAN.principal, device: HUMAN.device },
    );
    try {
      const deadline = Date.now() + 30_000;
      let frame: Extract<LiveSurfaceRecord, { kind: 'frame' }> | undefined;
      while (!frame && Date.now() < deadline) {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 5_000);
        const record = await viewer.next(abort.signal);
        clearTimeout(timer);
        if (record?.kind === 'frame') frame = record;
      }
      expect(frame, 'no frame arrived within 30 s').toBeDefined();
      const { header, body } = frame!;
      expect(header.codec).toBe('jpeg');
      expect([body[0], body[1]]).toEqual([0xff, 0xd8]);
      // A 1280 CSS px page fitted into 640 image px.
      expect(header.width).toBeLessThanOrEqual(640);
      expect(header.deviceScaleFactor).toBeCloseTo(header.width / 1280, 5);
    } finally {
      viewer.close();
    }
  }, 60_000);

  test('a click dispatched through the surface changes the page', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const result = await click(140, 140);
    expect(result).toMatchObject({ ok: true, accepted: 3 });
    expect(
      await poll(
        () => evaluate('document.getElementById("out").textContent'),
        (value) => value === 'clicked',
      ),
    ).toBe('clicked');
  }, 60_000);

  test('a touch lift with no touch in progress (a second finger, a lift after a cancel) is delivered, not a dispatch failure, and the next tap lands', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const surface = entry();
    const touch = (type: 'down' | 'up', x: number, y: number) =>
      ({
        kind: 'pointer',
        type,
        x,
        y,
        button: 'left',
        pointerType: 'touch',
      }) as const;
    await evaluate('document.getElementById("out").textContent = "idle"');
    // A phone viewer's two-finger touch: each finger reports its own lift,
    // and only the first has a touch to end.
    const twoFingers = await dispatchHumanInput(
      surface,
      HUMAN,
      surface.lease.snapshot().epoch,
      [touch('down', 600, 600), touch('up', 600, 600), touch('up', 610, 610)],
    );
    expect(twoFingers).toEqual(
      expect.objectContaining({ ok: true, accepted: 3 }),
    );
    // A lift arriving on its own, after the touch it belonged to ended.
    const strayLift = await dispatchHumanInput(
      surface,
      HUMAN,
      surface.lease.snapshot().epoch,
      [touch('up', 600, 600)],
    );
    expect(strayLift).toEqual(
      expect.objectContaining({ ok: true, accepted: 1 }),
    );
    const tap = await dispatchHumanInput(
      surface,
      HUMAN,
      surface.lease.snapshot().epoch,
      [touch('down', 140, 140), touch('up', 140, 140)],
    );
    expect(tap).toEqual(expect.objectContaining({ ok: true, accepted: 2 }));
    expect(
      await poll(
        () => evaluate('document.getElementById("out").textContent'),
        (value) => value === 'clicked',
      ),
    ).toBe('clicked');
  }, 60_000);

  test("an alert() a person's click opens waits for them:the click settles at once, the surface is not wedged, and their answer lets the page continue", async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const started = Date.now();
    const result = await click(140, 300);
    // Without the settle-on-hold contract the mouse release stays pending
    // until the registry's 10 s dispatch timeout wedges the surface.
    expect(result).toMatchObject({ ok: true, accepted: 3 });
    expect(Date.now() - started).toBeLessThan(8_000);
    const pending = binder.pendingDialogFor(browserSessionId);
    expect(pending).toMatchObject({ type: 'alert', message: 'are you sure?' });
    expect(entry().hub.state().wedged).toBe(false);
    // The handler is still inside alert(): it has not run past it.
    expect(
      sessions
        .getSession(browserSessionId)!
        .history.entries.some((action) => action.kind === 'dialog-handled'),
    ).toBe(false);
    const answer = await binder.answerDialog(
      browserSessionId,
      pending!.dialogId,
      { accept: true },
      { kind: 'operator' },
    );
    expect(answer).toMatchObject({ ok: true });
    expect(
      await poll(
        () => evaluate('document.getElementById("out").textContent'),
        (value) => value === 'after-alert',
      ),
    ).toBe('after-alert');
    expect(
      sessions.getSession(browserSessionId)!.history.entries.at(-1),
    ).toMatchObject({
      kind: 'dialog-answered',
      detail: 'alert accepted: are you sure?',
    });
    // And the surface still takes input afterwards.
    expect(await click(140, 140)).toMatchObject({ ok: true });
  }, 60_000);

  test('a prompt() answered by the person returns their text to the page', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    expect(await click(400, 140)).toMatchObject({ ok: true });
    const pending = await poll(
      async () => binder.pendingDialogFor(browserSessionId),
      (value) => value?.type === 'prompt',
    );
    expect(pending).toMatchObject({
      type: 'prompt',
      message: 'Your name?',
      defaultPrompt: 'Ada',
    });
    await binder.answerDialog(
      browserSessionId,
      pending!.dialogId,
      { accept: true, promptText: 'Grace' },
      { kind: 'operator' },
    );
    expect(
      await poll(
        () => evaluate('document.getElementById("out").textContent'),
        (value) => value === 'name:Grace',
      ),
    ).toBe('name:Grace');
  }, 60_000);

  test("the page's console.error and an uncaught exception are captured from the real browser", async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    expect(await click(400, 300)).toMatchObject({ ok: true });
    const snapshot = await poll(
      async () => binder.consoleFor(browserSessionId)!,
      (value) =>
        value.entries.some((e) => e.source === 'exception') &&
        value.entries.some((e) => e.text === 'fixture error 7'),
    );
    expect(
      snapshot.entries.find((e) => e.text === 'fixture error 7'),
    ).toMatchObject({ level: 'error', source: 'console' });
    expect(
      snapshot.entries.find((e) => e.source === 'exception')?.text,
    ).toContain('TypeError: fixture boom');
  }, 60_000);

  test('a screenshot is a real PNG of the page', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const shot = await sessions.captureScreenshot(browserSessionId);
    expect(shot.mimeType).toBe('image/png');
    expect([...shot.data.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  }, 60_000);

  test('on a phone viewport, a page with no meta viewport is tapped and clicked where it is SEEN (D1)', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    await sessions.setViewport(
      browserSessionId,
      { width: 393, height: 852, deviceScaleFactor: 3, mobile: true },
      { actor: { kind: 'operator' }, chosen: 'person' },
    );
    await sessions.navigate(browserSessionId, `${fixtureUrl}no-meta`, {
      actor: { kind: 'operator' },
    });
    await poll(
      () => evaluate('document.readyState + "|" + document.title'),
      (value) => value === 'complete|nometa',
    );
    const layoutWidth = (await evaluate(
      'document.documentElement.clientWidth',
    )) as number;
    // The premise: the page is laid out wider than the phone and zoomed out.
    expect(layoutWidth).toBeGreaterThan(900);

    // Take the latest frame of the zoomed-out page.
    const surface = entry();
    const viewer = surface.hub.attach(
      { maxFps: 10, quality: 50, maxWidth: 1200, maxHeight: 2600 },
      { principal: HUMAN.principal, device: HUMAN.device },
    );
    let header:
      | Extract<LiveSurfaceRecord, { kind: 'frame' }>['header']
      | undefined;
    try {
      const until = Date.now() + 4_000;
      while (Date.now() < until) {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 1_000);
        const record = await viewer.next(abort.signal);
        clearTimeout(timer);
        if (record?.kind === 'frame') header = record.header;
      }
    } finally {
      viewer.close();
    }
    expect(header, 'no frame of the zoomed-out page').toBeDefined();
    // Where the bands are in the IMAGE, from the page geometry alone: the
    // whole layout width fills the image width, uniformly scaled.
    const imagePerCss = header!.width / layoutWidth;
    const imageX = header!.width / 2;
    const toSurface = (imagePx: number) => imagePx / header!.deviceScaleFactor;

    // A touch tap on the first band, through the live-surface input path,
    // exactly as a viewer maps an image point.
    const tapY = toSurface(1150 * imagePerCss);
    const tap = await dispatchHumanInput(
      surface,
      HUMAN,
      surface.lease.snapshot().epoch,
      [
        {
          kind: 'pointer',
          type: 'down',
          x: toSurface(imageX),
          y: tapY,
          button: 'left',
          pointerType: 'touch',
        },
        {
          kind: 'pointer',
          type: 'up',
          x: toSurface(imageX),
          y: tapY,
          button: 'left',
          pointerType: 'touch',
        },
      ],
    );
    expect(tap).toMatchObject({ ok: true });
    expect(
      await poll(
        () => evaluate('document.getElementById("out").textContent'),
        (value) => value === 'tapped',
      ),
    ).toBe('tapped');

    // And a mouse click on the second band.
    const clickY = toSurface(1650 * imagePerCss);
    const click = await dispatchHumanInput(
      surface,
      HUMAN,
      surface.lease.snapshot().epoch,
      [
        { kind: 'pointer', type: 'move', x: toSurface(imageX), y: clickY },
        {
          kind: 'pointer',
          type: 'down',
          x: toSurface(imageX),
          y: clickY,
          button: 'left',
          clickCount: 1,
        },
        {
          kind: 'pointer',
          type: 'up',
          x: toSurface(imageX),
          y: clickY,
          button: 'left',
          clickCount: 1,
        },
      ],
    );
    expect(click).toMatchObject({ ok: true });
    expect(
      await poll(
        () => evaluate('document.getElementById("out").textContent'),
        (value) => value === 'clicked',
      ),
    ).toBe('clicked');
  }, 90_000);

  test('a page at rest comes once as fine as the screen, and again only after it moved', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    await sessions.setViewport(
      browserSessionId,
      { width: 400, height: 300, deviceScaleFactor: 2 },
      { actor: { kind: 'operator' }, chosen: 'person' },
    );
    await sessions.navigate(browserSessionId, `${fixtureUrl}no-meta`, {
      actor: { kind: 'operator' },
    });
    await poll(
      () => evaluate('document.readyState + "|" + document.title'),
      (value) => value === 'complete|nometa',
    );
    const surface = entry();
    const viewer = surface.hub.attach(
      { maxFps: 10, quality: 70, maxWidth: 960, maxHeight: 960 },
      { principal: HUMAN.principal, device: HUMAN.device },
      { stills: true },
    );
    const stop = new AbortController();
    const pictures: { box: number; pixels: number }[] = [];
    // One reader for the whole test: a cancelled wait ends a viewer.
    const reading = (async () => {
      for (;;) {
        const record = await viewer.next(stop.signal);
        if (!record) return;
        if (record.kind === 'frame')
          pictures.push({
            box: record.header.width,
            pixels: jpegSize(record.body)!.width,
          });
      }
    })();
    /** Each picture of the next `ms`: its header's width, and its real one. */
    const during = async (ms: number) => {
      const from = pictures.length;
      await new Promise((resolve) => setTimeout(resolve, ms));
      return pictures.slice(from);
    };
    const sharp = { box: 400, pixels: 800 };
    try {
      const opened = await during(4_000);
      expect(opened.at(-1)).toEqual(sharp);
      // Once: the soft picture Chromium sends after a still is not a change.
      expect(await during(3_000)).toEqual([]);
      await dispatchHumanInput(surface, HUMAN, surface.lease.snapshot().epoch, [
        { kind: 'pointer', type: 'wheel', x: 200, y: 150, deltaY: 900 },
      ]);
      const scrolled = await during(4_000);
      expect(scrolled[0]).toEqual({ box: 400, pixels: 400 });
      expect(scrolled.at(-1)).toEqual(sharp);
      expect(
        scrolled.filter(({ pixels }) => pixels === sharp.pixels),
      ).toHaveLength(1);
    } finally {
      stop.abort();
      await reading;
      viewer.close();
    }
  }, 60_000);
});
