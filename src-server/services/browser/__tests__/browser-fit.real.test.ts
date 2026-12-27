/**
 * The page fits the screen of the person in control, in a REAL installed
 * Chromium: a phone and a desktop take turns on one page. What was typed
 * stays, the page keeps its place, and it is never loaded again.
 *
 * Runs against an INSTALLED Chromium only (never a download); without one
 * every case reports an explicit skip.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  claimHumanControl,
  type LiveSurfaceEntry,
  LiveSurfaceRegistry,
  releaseHumanControl,
} from '../../live-surface/registry.js';
import {
  authorizeBrowserAgentCaller,
  type BrowserAgentAuthority,
} from '../browser-agent-authority.js';
import { BrowserAutomation } from '../browser-automation.js';
import { createLocalBrowserHostResolver } from '../browser-host.js';
import { BrowserLiveSurfaces } from '../browser-live-surfaces.js';
import { BrowserProjectSettingsStore } from '../browser-project-settings.js';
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
import { playwrightChromium } from './real-chromium-selection.js';

// Before every other hook, so it removes after the browser has ended.
const makeTempDir = trackTempDirs({ lifetime: 'file' });
const acquisition = new ChromiumAcquisition(
  makeTempDir('station-tabs-acq-'),
  defaultChromiumAcquisitionDeps(),
).status();
const executablePath =
  playwrightChromium() ??
  (acquisition.state === 'found-system'
    ? acquisition.executablePath
    : undefined);
const SKIP_REASON = `no installed Chromium was found (acquisition state: ${acquisition.state}); this real-browser test never downloads one`;

const LINGER_MS = 400;
const OPERATOR = 'human:local:operator';
const person = (device: string) =>
  ({ kind: 'human', principal: OPERATOR, device }) as const;

/** A form above a long list whose lines wrap differently on a phone. */
const LIST = Array.from(
  { length: 150 },
  (_, line) =>
    `<li id="line-${line}">${line}: ${'High at the north pier and low again later. '.repeat(1 + (line % 4))}</li>`,
).join('');
const PAGE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>page</title>
<style>body{margin:0;font:16px/1.4 sans-serif}@media(max-width:600px){#wide{display:none}}</style>
<p id="wide">desktop layout</p>
<form><input id="boat"><textarea id="note"></textarea><input id="day" type="checkbox"></form><ul>${LIST}</ul>
<script>window.loaded = Math.random(); window.frames_ = 0;</script>`;

describe('one page, a phone and a desktop, in a real Chromium', () => {
  let fixture: Server;
  let base = '';
  let home = '';
  let sessions: BrowserSessionRegistry;
  let surfaces: LiveSurfaceRegistry;
  let binder: BrowserLiveSurfaces;
  let automation: BrowserAutomation;
  let agent: BrowserAgentAuthority;

  const entry = (id: string): LiveSurfaceEntry =>
    surfaces.get(binder.surfaceIdFor(id)!)!;
  const read = async <T>(id: string, expression: string): Promise<T> => {
    const live = sessions.liveTarget(id)!;
    const { result } = await live.host
      .cdp()
      .send<{ result: { value: T } }>(
        'Runtime.evaluate',
        { expression, returnByValue: true },
        live.target.cdpSessionId,
      );
    return result.value;
  };
  const open = async (path: string) => {
    const { browserSessionId: id } = await sessions.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      // The agent's own chat: only its agents may use the page.
      threadId: 'run-1',
      url: base + path,
      actor: { kind: 'operator' },
    });
    await vi.waitFor(
      async () =>
        expect(await read(id, 'document.readyState + frames_ % 1')).toBe(
          'complete0',
        ),
      10_000,
    );
    return id;
  };
  beforeAll(async () => {
    if (!executablePath) return;
    fixture = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(PAGE);
    });
    const port = await new Promise<number>((resolve) =>
      fixture.listen(0, '127.0.0.1', () =>
        resolve((fixture.address() as AddressInfo).port),
      ),
    );
    base = `http://127.0.0.1:${port}`;
    home = makeTempDir('station-tabs-real-');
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
            executablePath,
            egressPolicy: {
              listeners: () => listeners,
              interfaceAddresses: localInterfaceAddresses,
              reach: { kind: 'operator' },
            },
            launchTimeoutMs: 120_000,
            awakeLingerMs: LINGER_MS,
          }),
      ),
    });
    surfaces = new LiveSurfaceRegistry();
    binder = new BrowserLiveSurfaces({
      sessions,
      surfaces,
      authorizeProject: async () => ({ kind: 'operator' }),
    });
    automation = new BrowserAutomation({
      sessions,
      surfaces,
      surfaceIdFor: (id) => binder.surfaceIdFor(id),
      settings: new BrowserProjectSettingsStore(home),
      locatorEngine: async () => undefined,
      dialogWaitingForPerson: (id) => !!binder.pendingDialogFor(id),
    } as ConstructorParameters<typeof BrowserAutomation>[0]);
    const decision = await authorizeBrowserAgentCaller(
      {
        sessionId: 'run-1',
        assurance: 'bound',
        principal: { id: OPERATOR, elevationEligible: true },
        localProjectId: 'alpha',
        projectIdSource: 'session-record',
      } as Parameters<typeof authorizeBrowserAgentCaller>[0],
      async () => ({ kind: 'operator' }),
    );
    if (!decision.ok) throw new Error('the agent was not authorized');
    agent = decision.authority;
  }, 180_000);

  afterEach(async () => {
    if (!sessions) return;
    for (const { browserSessionId, state } of sessions.listSessions())
      if (state !== 'closed')
        await sessions.closeSession(browserSessionId, { kind: 'operator' });
  });

  afterAll(async () => {
    if (!executablePath) return;
    await binder?.dispose().catch(() => {});
    await sessions?.shutdown().catch(() => {});
    await surfaces?.dispose().catch(() => {});
    await new Promise<void>((r) => (fixture ? fixture.close(() => r()) : r()));
  }, 60_000);

  const PHONE = { width: 350, height: 580, deviceScaleFactor: 2, mobile: true };
  const DESK = { width: 788, height: 654, deviceScaleFactor: 1 };
  const yes = async () => true;
  const viewer = (device: string) => ({
    principal: OPERATOR,
    device,
    pane: `${device}-pane`,
  });
  const report = (id: string, device: string, size: typeof DESK) =>
    binder.fit.report(id, viewer(device), size, { kind: 'operator' }, yes);
  const take = async (id: string, device: string) => {
    expect(claimHumanControl(entry(id), person(device)).ok).toBe(true);
    await vi.waitFor(() => expect(binder.fit.settled(id)).toBe(true));
  };
  const layout = (id: string) =>
    read(
      id,
      `[innerWidth, innerHeight, matchMedia('(pointer: coarse)').matches, wide.offsetWidth > 0].join()`,
    );
  /** The first line of the list in view. */
  const top = (id: string) =>
    read<string>(
      id,
      `[...document.querySelectorAll('li')].find((e) => e.getBoundingClientRect().bottom > 2).id`,
    );

  test('from desktop to phone and back: typed text, the place in the list and the page itself stay', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const id = await open('/form');
    await report(id, 'desk', DESK);
    await report(id, 'phone', PHONE);
    await take(id, 'desk');
    expect(await layout(id)).toBe('788,654,false,true');
    const loaded = await read(id, 'loaded');
    await read(
      id,
      `boat.value = 'Sea Otter'; note.value = 'half a no'; day.checked = true; document.getElementById('line-80').scrollIntoView(); 1`,
    );
    const stays = async () => {
      await vi.waitFor(async () => expect(await top(id)).toBe('line-80'));
      expect(
        await read(id, `[boat.value, note.value, day.checked].join()`),
      ).toBe('Sea Otter,half a no,true');
      expect(await read(id, 'loaded')).toBe(loaded);
    };
    await stays();
    await take(id, 'phone');
    expect(await layout(id)).toBe('350,580,true,false');
    await stays();
    // Turned, still a phone.
    await report(id, 'phone', { ...PHONE, width: 700, height: 300 });
    expect(await layout(id)).toBe('700,300,true,true');
    await stays();
    await take(id, 'desk');
    expect(await layout(id)).toBe('788,654,false,true');
    await stays();
  }, 60_000);

  test('an agent’s position from before the phone took over is refused, and nothing on the page is pressed', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const id = await open('/agent');
    await automation.status(agent);
    await read(
      id,
      `window.pressed = 0; addEventListener('mousedown', () => pressed++, true); 1`,
    );
    await report(id, 'phone', PHONE);
    await take(id, 'phone');
    releaseHumanControl(
      entry(id),
      person('phone'),
      entry(id).lease.snapshot().epoch,
    );
    const at = { x: 120, y: 200 };
    expect(await automation.click(agent, id, at)).toMatchObject({
      ok: false,
      code: 'page-resized',
      pageSize: { width: 350, height: 580 },
    });
    expect(await read(id, 'pressed')).toBe(0);
    expect(await automation.click(agent, id, at)).toMatchObject({ ok: true });
    expect(await read(id, 'pressed')).toBe(1);
  }, 60_000);

  test('a page in an endless loop keeps its size, and nobody waits long for it', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const id = await open('/stuck');
    await report(id, 'desk', DESK);
    await read(id, `setTimeout(() => { while (true) {} }, 20) && 1`);
    await new Promise((r) => setTimeout(r, 200));
    const before = sessions.getSession(id)!.viewport;
    const started = Date.now();
    await binder.fit
      .fitNow(id, viewer('desk'), { kind: 'operator' }, yes)
      .catch(() => {});
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(binder.fit.settled(id)).toBe(true);
    expect(sessions.getSession(id)!.viewport).toEqual(before);
    expect(before).not.toEqual(DESK);
  }, 60_000);
});
