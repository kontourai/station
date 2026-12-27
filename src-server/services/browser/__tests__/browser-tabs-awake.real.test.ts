/**
 * Several tabs of one Project in a REAL installed Chromium: Chromium shows
 * one tab per window and pauses the others, while Station shows each in a
 * pane of its own. Every tab somebody watches or an agent works in must
 * draw and take input; one nobody uses must pause, and come back at once.
 *
 * Also what a held mouse button does in a real page: a slider, a text
 * selection and drag and drop.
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
  dispatchHumanInput,
  type LiveSurfaceEntry,
  LiveSurfaceRegistry,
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

/** Counts its own animation frames and pauses like a video page does. */
const PAGE = `<!doctype html><title>page</title>
<style>body{margin:0;height:100vh;user-select:none}
#go,#link{position:absolute;left:40px;width:160px;height:60px}
#go{top:40px}#link{top:140px}
#slider{position:absolute;left:300px;top:40px;width:300px}
#text{position:absolute;left:300px;top:120px;width:600px;margin:0;user-select:text}
#card{position:absolute;left:300px;top:200px;width:80px;height:40px;background:coral}
#drop{position:absolute;left:300px;top:320px;width:200px;height:90px;background:#cde}
</style>
<button id="go">Go</button><a id="link" target="_blank" href="/linked">Open</a>
<input id="slider" type="range" min="0" max="100" value="20">
<p id="text">The tide is high at the north pier at nine and low again at three.</p>
<div id="card" draggable="true">card</div><div id="drop">drop here</div>
<script>
window.clicks = 0; window.frames_ = 0; window.playing = true; window.dropped = false;
go.addEventListener('click', () => clicks++);
document.addEventListener('visibilitychange', () => { playing = !document.hidden; });
drop.ondragover = (e) => e.preventDefault();
drop.ondrop = () => { dropped = true; };
(function tick() { frames_++; document.body.style.background = 'hsl(' + frames_ % 360 + ' 60% 90%)'; requestAnimationFrame(tick); })();
</script>`;

/** The agent's chat. A tab somebody opened is no agent's until they let it. */
const CHAT = 'conv-1';

/** It went through; a refusal is shown with its reason. */
const worked = (result: { ok: boolean }, who = '') =>
  expect(result.ok, `${who} ${JSON.stringify(result)}`).toBe(true);

describe('several tabs in one real Chromium', () => {
  let fixture: Server;
  let base = '';
  let home = '';
  let sessions: BrowserSessionRegistry;
  let surfaces: LiveSurfaceRegistry;
  let binder: BrowserLiveSurfaces;
  let automation: BrowserAutomation;
  let agent: BrowserAgentAuthority;
  const watching = new Set<{ close(): void }>();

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
  /** What a pane does: attach to the page's stream and take its frames. */
  const watch = (id: string, device: string) => {
    const viewer = entry(id).hub.attach(
      { maxFps: 10, quality: 40, maxWidth: 640, maxHeight: 640 },
      { principal: OPERATOR, device },
    );
    const seen = {
      frames: 0,
      close: () => {
        watching.delete(seen);
        viewer.close();
      },
    };
    watching.add(seen);
    void (async () => {
      for (;;) {
        const record = await viewer.next();
        if (!record) return;
        if (record.kind === 'frame') seen.frames += 1;
      }
    })();
    return seen;
  };
  const drawsOn = async (seen: { frames: number }) => {
    const before = seen.frames;
    await vi.waitFor(
      () => expect(seen.frames).toBeGreaterThan(before + 2),
      5_000,
    );
  };
  const send = (
    id: string,
    device: string,
    events: Parameters<typeof dispatchHumanInput>[3],
  ) => {
    const surface = entry(id);
    claimHumanControl(surface, person(device));
    return dispatchHumanInput(
      surface,
      person(device),
      surface.lease.snapshot().epoch,
      events,
    );
  };
  const drag = (
    id: string,
    from: { x: number; y: number },
    to: { x: number; y: number },
  ) =>
    send(id, 'desk', [
      { kind: 'pointer', type: 'move', ...from },
      {
        kind: 'pointer',
        type: 'down',
        ...from,
        button: 'left',
        clickCount: 1,
      },
      ...Array.from({ length: 10 }, (_, step) => ({
        kind: 'pointer' as const,
        type: 'move' as const,
        x: from.x + ((to.x - from.x) * (step + 1)) / 10,
        y: from.y + ((to.y - from.y) * (step + 1)) / 10,
      })),
      { kind: 'pointer', type: 'up', ...to, button: 'left', clickCount: 1 },
    ]);
  const click = (id: string, device: string, x = 120, y = 70) =>
    send(id, device, [
      { kind: 'pointer', type: 'move', x, y },
      { kind: 'pointer', type: 'down', x, y, button: 'left', clickCount: 1 },
      { kind: 'pointer', type: 'up', x, y, button: 'left', clickCount: 1 },
    ]);
  /** With `letAgent`, the person lets the agent's chat use the tab. */
  const open = async (path: string, letAgent = false) => {
    const { browserSessionId: id } = await sessions.createSession({
      projectId: 'alpha',
      projectSlug: 'alpha',
      url: base + path,
      actor: { kind: 'operator' },
    });
    if (letAgent) sessions.setSessionChat(id, CHAT, { kind: 'operator' });
    await vi.waitFor(
      async () =>
        expect(await read(id, 'document.readyState + frames_ % 1')).toBe(
          'complete0',
        ),
      10_000,
    );
    return id;
  };
  const paused = async (id: string) => {
    const before = await read<number>(id, 'frames_');
    await new Promise((r) => setTimeout(r, 300));
    return (await read<number>(id, 'frames_')) === before;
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
        conversationId: CHAT,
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
    for (const seen of [...watching]) seen.close();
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

  test('two tabs open on two devices are both live', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const first = await open('/first');
    const onDesk = watch(first, 'desk');
    await drawsOn(onDesk);
    const second = await open('/second');
    const onPhone = watch(second, 'phone');
    await drawsOn(onPhone);
    await drawsOn(onDesk);
    worked(await click(first, 'desk'));
    worked(await click(second, 'phone'));
    worked(await click(first, 'desk'));
    expect(await read(first, 'clicks')).toBe(2);
    expect(await read(second, 'clicks')).toBe(1);
  }, 60_000);

  test('a link that opens a new tab leaves the first one live', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const first = await open('/first');
    const seen = watch(first, 'desk');
    await drawsOn(seen);
    worked(await click(first, 'desk', 60, 150));
    const linked = await vi.waitFor(() => {
      const found = sessions
        .listSessions()
        .find((s) => s.state === 'live' && s.browserSessionId !== first);
      expect(found).toBeDefined();
      return found!.browserSessionId;
    }, 10_000);
    await drawsOn(seen);
    worked(await click(first, 'desk'));
    expect(await read(first, 'clicks')).toBe(1);
    await drawsOn(watch(linked, 'desk'));
  }, 60_000);

  test('a tab nobody uses pauses and tells its page; coming back shows it at once and the first click lands', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const first = await open('/first');
    const seen = watch(first, 'desk');
    await drawsOn(seen);
    const second = await open('/second');
    watch(second, 'desk');
    seen.close();
    await vi.waitFor(async () => expect(await paused(first)).toBe(true), 5_000);
    // What a video page goes by.
    expect(await read(first, 'playing')).toBe(false);
    expect(await read(second, 'playing')).toBe(true);
    const back = watch(first, 'desk');
    worked(await click(first, 'desk'));
    expect(await read(first, 'clicks')).toBe(1);
    await drawsOn(back);
    expect(await read(first, 'playing')).toBe(true);
  }, 60_000);

  test('an agent works in one tab nobody watches while a person uses another', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const theirs = await open('/agent', true);
    // A position counts only on a page the agent has seen.
    worked(await automation.snapshot(agent, theirs));
    const mine = await open('/person');
    const seen = watch(mine, 'desk');
    await drawsOn(seen);
    await vi.waitFor(
      async () => expect(await paused(theirs)).toBe(true),
      5_000,
    );
    const [clicked, ...own] = await Promise.all([
      automation.click(agent, theirs, { x: 120, y: 70 }),
      click(mine, 'desk'),
      click(mine, 'desk'),
    ]);
    worked(clicked);
    for (const result of own) worked(result);
    expect(await read(theirs, 'clicks')).toBe(1);
    expect(await read(mine, 'clicks')).toBe(2);
    await drawsOn(seen);
    await vi.waitFor(
      async () => expect(await paused(theirs)).toBe(true),
      5_000,
    );
  }, 60_000);

  /** A page that is asleep, in a state where it cannot be woken. */
  const stuck = async (expression: string) => {
    const id = await open('/stuck', true);
    const other = await open('/other');
    const seen = watch(other, 'desk');
    await drawsOn(seen);
    expect(await paused(id)).toBe(true);
    // A dialog waits for a person only while one is in control.
    claimHumanControl(entry(id), person('desk'));
    await read(id, `setTimeout(() => { ${expression} }, 20) && 1`);
    await new Promise((r) => setTimeout(r, 300));
    return { id, seen };
  };
  /** Somebody opens the pane, sees nothing yet, and leaves again. */
  const lookAndLeave = async (id: string) => {
    const started = Date.now();
    watch(id, 'phone').close();
    await entry(id).hub.settled();
    expect(Date.now() - started).toBeLessThan(5_000);
  };

  test('a page behind an open dialog holds nobody up: the agent hears of it, a viewer can leave', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const { id, seen } = await stuck("alert('hello')");
    const dialog = await vi.waitFor(() => {
      const waiting = binder.pendingDialogFor(id);
      expect(waiting).toBeDefined();
      return waiting!;
    }, 5_000);
    const started = Date.now();
    expect(await automation.click(agent, id, { x: 120, y: 70 })).toMatchObject({
      ok: false,
      code: 'dialog-open',
    });
    expect(Date.now() - started).toBeLessThan(3_000);
    await lookAndLeave(id);
    await drawsOn(seen);
    // Answered, the page is awake and works.
    const back = watch(id, 'desk');
    expect(
      await binder.answerDialog(
        id,
        dialog.dialogId,
        { accept: true },
        { kind: 'operator' },
      ),
    ).toMatchObject({ ok: true });
    await drawsOn(back);
    worked(await click(id, 'desk'));
    expect(await read(id, 'clicks')).toBe(1);
  }, 60_000);

  test('a page in an endless loop holds nobody up either', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const { id, seen } = await stuck('while (true) {}');
    const started = Date.now();
    const answer = await automation.snapshot(agent, id);
    expect(answer).toMatchObject({ ok: false });
    // The page's own fault, not the agent being kept out of the tab.
    expect(answer).not.toMatchObject({ code: 'session-not-found' });
    expect(Date.now() - started).toBeLessThan(30_000);
    await lookAndLeave(id);
    await drawsOn(seen);
  }, 60_000);

  test('dragging moves a slider, selects text and drops a card, for a person and for an agent', async (ctx) => {
    if (!executablePath) return ctx.skip(SKIP_REASON);
    const at = {
      slider: [
        { x: 366, y: 50 },
        { x: 560, y: 50 },
      ],
      text: [
        { x: 320, y: 128 },
        { x: 600, y: 128 },
      ],
      card: [
        { x: 340, y: 220 },
        { x: 400, y: 365 },
      ],
    } as const;
    for (const who of ['person', 'agent']) {
      const id = await open(`/${who}`, who === 'agent');
      watch(id, 'desk');
      if (who === 'agent') worked(await automation.snapshot(agent, id));
      const pull = async ([from, to]: (typeof at)[keyof typeof at]) =>
        worked(
          who === 'person'
            ? await drag(id, from, to)
            : await automation.drag(agent, id, from, to),
          who,
        );
      await pull(at.slider);
      expect(await read<number>(id, '+slider.value'), who).toBeGreaterThan(70);
      await pull(at.text);
      expect(
        (await read<string>(id, 'String(getSelection())')).length,
        who,
      ).toBeGreaterThan(10);
      await pull(at.card);
      expect(await read(id, 'dropped'), who).toBe(true);
    }
  }, 60_000);
});
