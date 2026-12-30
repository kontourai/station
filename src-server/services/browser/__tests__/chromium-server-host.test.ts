import { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as processUtils from '../../infra/process-utils.js';
import type { CdpTransport } from '../browser-host.js';
import { CdpTransportClosedError } from '../cdp-pipe-transport.js';
import { ChromiumScreencastProducer } from '../chromium-screencast-producer.js';
import {
  BEST_EFFORT_DENIED_PERMISSIONS,
  BrowserHostExitedError,
  BrowserHostPolicyError,
  buildChromiumArgs,
  type ChromiumHostEvent,
  type ChromiumLauncher,
  ChromiumServerHost,
  chromiumEnvironment,
  decidePausedRequest,
  launchChromiumProcess,
  MANDATORY_DENIED_PERMISSIONS,
  PAGE_SESSION_CDP_ALLOWLIST,
  type PreviewDiagnostic,
  SERVED_DOCUMENT_URL,
} from '../hosts/chromium-server-host.js';
import { deriveStationListeners } from '../station-listeners.js';

function launcherFixture(sink?: (event: PreviewDiagnostic) => void) {
  const proc = new ChildProcess();
  proc.stderr = new PassThrough();
  const pipes: ChildProcess['stdio'] = [
    null,
    null,
    proc.stderr,
    new PassThrough(),
    new PassThrough(),
  ];
  Object.defineProperty(proc, 'stdio', { value: pipes });
  const spawn = vi
    .spyOn(processUtils, 'spawnOwnedChild')
    .mockReturnValue({ proc, release: vi.fn() });
  const observed: PreviewDiagnostic[] = [];
  const launch = launchChromiumProcess({
    executablePath: 'fixture',
    args: [],
    onDiagnostic: (event) => {
      observed.push(event);
      sink?.(event);
    },
  });
  let finished = false;
  return {
    proc,
    observed,
    launch,
    async finish(
      code: number | null = 0,
      signal: NodeJS.Signals | null = null,
    ) {
      if (finished) return;
      finished = true;
      proc.stderr?.emit('end');
      proc.emit('exit', code, signal);
      await launch.exited;
      spawn.mockRestore();
    },
  };
}

test('production launcher observes zero exit before stderr drain without exposing its tail', async () => {
  const { proc, observed, launch, finish } = launcherFixture();
  try {
    proc.stderr?.emit('data', Buffer.from('secret-canary SIGABRT\n'));
    proc.emit('exit', 0, null);
    expect(observed).toContainEqual({
      type: 'child-exit',
      code: 0,
      signal: 'none',
    });
    proc.stderr?.emit('end');
    await expect(launch.exited).resolves.toContain('code 0');
    expect(JSON.stringify(observed)).not.toContain('secret-canary');
  } finally {
    await finish();
  }
});

test.each([
  [null, 'SIGABRT'],
  [23, null],
] as const)(
  'production launcher retains abnormal exit code %s and signal %s',
  async (code, signal) => {
    const f = launcherFixture();
    try {
      f.proc.emit('exit', code, signal);
      expect(f.observed).toContainEqual({
        type: 'child-exit',
        code,
        signal: signal ?? 'none',
      });
    } finally {
      await f.finish();
    }
  },
);

test('production stderr classification survives every marker split, CRLF and partial final lines', async () => {
  const literals = [
    ['sandbox', 'No usable sandbox!'],
    ['assertion', 'Check failed'],
    ['assertion', 'DCHECK'],
    ['fatal', 'FATAL'],
    ['abort', 'Received signal 6'],
    ['signal', 'SIGSEGV'],
    ['oom', 'Allocation failed'],
    ['stack', 'Stack trace:'],
  ] as const;
  for (const [category, literal] of literals) {
    for (let split = 0; split <= literal.length; split++) {
      const f = launcherFixture();
      try {
        const prefix = Buffer.from('secret-canary https://private.invalid/ € ');
        f.proc.stderr?.emit('data', prefix.subarray(0, prefix.length - 2));
        f.proc.stderr?.emit('data', prefix.subarray(prefix.length - 2));
        const data = Buffer.from(`${literal}\r\n${literal}`);
        const at = split;
        f.proc.stderr?.emit('data', data.subarray(0, at));
        f.proc.stderr?.emit('data', data.subarray(at));
        await f.finish();
        const summary = f.observed.find((event) => event.type === 'stderr');
        expect(summary?.type === 'stderr' && summary.counts[category]).toBe(2);
        expect(JSON.stringify(f.observed)).not.toMatch(
          /secret-canary|private\.invalid|€/,
        );
      } finally {
        await f.finish();
      }
    }
  }
});

test.each([0, 1])(
  'production stderr scan admits only complete markers inside its exact byte cap (+%s)',
  async (extra) => {
    const f = launcherFixture();
    try {
      f.proc.stderr?.emit(
        'data',
        Buffer.from(`${'\n'.repeat(32768 + extra - 7)}SIGABRT`),
      );
      await f.finish();
      expect(f.observed.find((event) => event.type === 'stderr')).toMatchObject(
        {
          scanned: 32768,
          scanExhausted: extra === 1,
          counts: { abort: extra === 0 ? 1 : 0 },
        },
      );
    } finally {
      await f.finish();
    }
  },
);

test('production stderr keeps prefix and scan bounds while consuming floods after saturation', async () => {
  const f = launcherFixture();
  try {
    f.proc.stderr?.emit(
      'data',
      Buffer.from(`${'x'.repeat(251)}FATAL\n${'x'.repeat(256)}SIGABRT\n`),
    );
    f.proc.stderr?.emit('data', Buffer.alloc(100_000, 120));
    f.proc.stderr?.emit('data', Buffer.from('\nSIGSEGV\n'));
    await f.finish();
    const summary = f.observed.find((event) => event.type === 'stderr');
    expect(summary).toMatchObject({
      counts: { fatal: 1, abort: 0, signal: 0 },
      scanned: 32768,
      observed: 65535,
      scanExhausted: true,
      overlongLine: true,
      saturated: true,
    });
    expect(f.observed.filter((event) => event.type === 'stderr')).toHaveLength(
      2,
    );
  } finally {
    await f.finish();
  }
});

test('throwing production launch diagnostic sinks cannot replace exit or pipe settlement', async () => {
  const f = launcherFixture(() => {
    throw new Error('sink failure');
  });
  try {
    const launch = f.launch;
    const pending = launch.transport.send('Browser.getVersion');
    const result = Promise.allSettled([pending]);
    f.proc.stdio[4]?.emit('end');
    f.proc.stderr?.emit('end');
    f.proc.emit('exit', 0, null);
    await expect(launch.exited).resolves.toContain('code 0');
    expect((await result)[0].status).toBe('rejected');
    await expect(launch.transport.closed).resolves.toBeUndefined();
  } finally {
    await f.finish();
  }
});

const LISTENERS = deriveStationListeners({
  serverPort: 4100,
  configuredOrigins: ['http://localhost:4200'],
});
const VIEWPORT = { width: 800, height: 600, deviceScaleFactor: 1 };

interface SentCall {
  method: string;
  params?: object;
  sessionId?: string;
}

interface FakeHooks {
  /** Runs when a target is created, before createTarget answers. */
  onCreate?: (targetId: string) => void;
  /** Awaited before attachToTarget answers. */
  beforeAttach?: () => Promise<void>;
}

function fakeTransport(
  respond: (call: SentCall) => unknown = () => ({}),
  hooks: FakeHooks = {},
) {
  const calls: SentCall[] = [];
  const listeners = new Map<string, Set<(p: unknown, s?: string) => void>>();
  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => {
    resolveClosed = r;
  });
  let targetSeq = 0;
  const transport: CdpTransport = {
    async send<R>(method: string, params?: object, sessionId?: string) {
      const call = { method, params, sessionId };
      calls.push(call);
      if (method === 'Target.createTarget') {
        targetSeq += 1;
        hooks.onCreate?.(`T${targetSeq}`);
        return { targetId: `T${targetSeq}` } as R;
      }
      if (method === 'Target.attachToTarget') {
        await hooks.beforeAttach?.();
        return {
          sessionId: `S-${(params as { targetId: string }).targetId}`,
        } as R;
      }
      const result = respond(call);
      if (result instanceof Error) throw result;
      return (result ?? {}) as R;
    },
    on(event, fn) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
      return () => set.delete(fn);
    },
    async close() {
      resolveClosed();
    },
    closed,
  };
  const emit = (event: string, params: unknown, sessionId?: string) => {
    for (const fn of listeners.get(event) ?? []) fn(params, sessionId);
  };
  return { transport, calls, emit };
}

const profiles: string[] = [];
const hosts: ChromiumServerHost[] = [];
afterEach(async () => {
  // Every launch owns a real loopback egress proxy; release them all.
  for (const host of hosts.splice(0)) await host.shutdown().catch(() => {});
  for (const dir of profiles.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function harness(
  respond?: (call: SentCall) => unknown,
  hooks?: FakeHooks,
  previewOptions: {
    requireRestrictedWebRtc?: boolean;
    faviconEnabled?: () => boolean;
    popupAdoptionTimeoutMs?: number;
    awakeLingerMs?: number;
  } = {},
) {
  const fake = fakeTransport(respond, hooks);
  let exit!: (reason: string) => void;
  const exited = new Promise<string>((r) => {
    exit = r;
  });
  const terminate = vi.fn(async () => exit('terminated'));
  const launcher = vi.fn<ChromiumLauncher>(() => ({
    transport: fake.transport,
    pid: 4242,
    exited,
    terminate,
  }));
  const events: ChromiumHostEvent[] = [];
  const host = new ChromiumServerHost({
    executablePath: '/fake/chrome',
    ...previewOptions,
    egressPolicy: {
      listeners: () => LISTENERS,
      interfaceAddresses: () => [],
      reach: { kind: 'operator' },
    },
    launcher,
    onEvent: (event) => events.push(event),
  });
  hosts.push(host);
  const profileDir = mkdtempSync(join(tmpdir(), 'station-browser-profile-'));
  profiles.push(profileDir);
  return { ...fake, host, launcher, terminate, exit, events, profileDir };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('launch arguments and environment', () => {
  test('headless pipe launch with the per-profile dir, all traffic through the egress proxy', () => {
    const args = buildChromiumArgs({
      profileDir: '/p',
      proxyServer: 'http://127.0.0.1:5555',
    });
    expect(args).toEqual(
      expect.arrayContaining([
        '--headless=new',
        '--remote-debugging-pipe',
        '--user-data-dir=/p',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--proxy-server=http://127.0.0.1:5555',
        '--proxy-bypass-list=<-loopback>',
        '--disable-quic',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--disable-extensions',
        '--disable-component-extensions-with-background-pages',
        '--no-startup-window',
      ]),
    );
    // No launch URL: the host creates every page target itself.
    expect(args).not.toContain('about:blank');
    expect(args.some((arg) => arg.startsWith('--remote-debugging-port'))).toBe(
      false,
    );
    // Sandboxed frames keep their own process. Turning that off would avoid
    // Chrome 158's blank-page abort, but it removes a process boundary around
    // untrusted content; the agent evaluate guard handles the abort instead.
    expect(
      args.filter((arg) => /IsolateSandboxedIframes|site-isolation/i.test(arg)),
    ).toEqual([]);
  });

  test('refuses to build a launch without a loopback egress proxy', () => {
    for (const proxyServer of [
      '',
      'http://10.0.0.1:8080',
      'socks5://127.0.0.1:1080',
    ]) {
      expect(() =>
        buildChromiumArgs({ profileDir: '/p', proxyServer }),
      ).toThrow(/egress proxy/);
    }
  });

  test("the browser never inherits Station's secrets", () => {
    const env = chromiumEnvironment({
      PATH: '/usr/bin',
      HOME: '/Users/me',
      LANG: 'en_US.UTF-8',
      ANTHROPIC_API_KEY: 'sk-secret',
      STATION_INTERNAL_API_TOKEN: 'tok',
      GITHUB_TOKEN: 'gh',
      AWS_SECRET_ACCESS_KEY: 'aws',
    });
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/me',
      LANG: 'en_US.UTF-8',
    });
  });
});

describe('decidePausedRequest', () => {
  const context = {
    stationListeners: LISTENERS,
    popupFrameIds: new Set(['POP']),
  };
  test.each([
    ['http://127.0.0.1:4100/api/system', 'XHR', undefined, 'station-self'],
    ['http://localhost:4200/', 'Document', undefined, 'station-self'],
    ['http://probe.localhost:4101/', 'Fetch', undefined, 'station-self'],
    ['file:///etc/passwd', 'Document', undefined, 'disallowed-url'],
    ['https://u:p@example.com/', 'Document', undefined, 'disallowed-url'],
    ['https://example.com/', 'Document', 'POP', 'popup'],
  ])('%s (%s) is failed as %s', (url, resourceType, frameId, reason) => {
    expect(
      decidePausedRequest({ url, resourceType, frameId }, context),
    ).toEqual({
      action: 'fail',
      reason,
    });
  });

  test.each([
    ['http://127.0.0.1:5173/', 'Document'],
    ['https://example.com/app.js', 'Script'],
    ['http://localhost:4104/', 'Fetch'],
  ])('%s (%s) continues', (url, resourceType) => {
    expect(
      decidePausedRequest({ url, resourceType, frameId: 'F' }, context),
    ).toEqual({
      action: 'continue',
    });
  });
});

describe('ChromiumServerHost with a fake browser', () => {
  test('installs every enforcement before the first target exists', async () => {
    const { host, calls, profileDir, launcher } = harness();
    const target = await host.openTarget({ profileDir, viewport: VIEWPORT });
    expect(target).toEqual({ targetId: 'T1', cdpSessionId: 'S-T1' });
    expect(
      calls.some((call) => call.method === 'Runtime.evaluate'),
      'ordinary Browser hosts must not evaluate preview policy diagnostics',
    ).toBe(false);
    expect(launcher).toHaveBeenCalledTimes(1);
    const methods = calls.map((c) => c.method);
    const firstTarget = methods.indexOf('Target.createTarget');
    const before = calls.slice(0, firstTarget);
    expect(before).toContainEqual({
      method: 'Browser.setDownloadBehavior',
      params: { behavior: 'deny', eventsEnabled: true },
      sessionId: undefined,
    });
    for (const name of [
      'geolocation',
      'notifications',
      'camera',
      'microphone',
      'clipboard-read',
    ]) {
      expect(before).toContainEqual({
        method: 'Browser.setPermission',
        params: { permission: { name }, setting: 'denied' },
        sessionId: undefined,
      });
    }
    const fetchEnable = before.find((c) => c.method === 'Fetch.enable');
    expect(fetchEnable?.sessionId).toBeUndefined();
    expect(fetchEnable?.params).toEqual({
      patterns: [
        { urlPattern: '*', resourceType: 'Document', requestStage: 'Request' },
        { urlPattern: '*:4100/*', requestStage: 'Request' },
        { urlPattern: '*:4101/*', requestStage: 'Request' },
        { urlPattern: '*:4102/*', requestStage: 'Request' },
        { urlPattern: '*:4103/*', requestStage: 'Request' },
        { urlPattern: '*:4200/*', requestStage: 'Request' },
      ],
    });
    // The launch went through the egress proxy.
    const args = launcher.mock.calls[0]?.[0].args ?? [];
    expect(args.find((arg) => arg.startsWith('--proxy-server='))).toMatch(
      /^--proxy-server=http:\/\/127\.0\.0\.1:\d+$/,
    );
    expect(before.map((c) => c.method)).toContain('Target.setDiscoverTargets');
    expect(calls).toContainEqual({
      method: 'Emulation.setDeviceMetricsOverride',
      params: { width: 800, height: 600, deviceScaleFactor: 1, mobile: false },
      sessionId: 'S-T1',
    });
  });

  test('a refused mandatory enforcement step tears the launch down (fail closed)', async () => {
    const { host, profileDir, terminate, calls } = harness((call) =>
      call.method === 'Browser.setDownloadBehavior' ? new Error('nope') : {},
    );
    await expect(
      host.openTarget({ profileDir, viewport: VIEWPORT }),
    ).rejects.toThrow('nope');
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(calls.map((c) => c.method)).not.toContain('Target.createTarget');
    await expect(
      host.openTarget({ profileDir, viewport: VIEWPORT }),
    ).rejects.toBeInstanceOf(BrowserHostExitedError);
  });

  test.each(['Target.attachToTarget', 'Page.navigate'])(
    'a sandbox refusal during %s survives the pipe closing before exit',
    async (method) => {
      const closed = () => {
        setTimeout(() => exit('browser stopped'), 0);
        throw new CdpTransportClosedError(method, 'closed');
      };
      const { host, launcher, profileDir, exit } = harness(
        (call) => (call.method === method ? closed() : {}),
        method === 'Target.attachToTarget'
          ? { beforeAttach: async () => closed() }
          : {},
      );
      const launch = launcher.getMockImplementation()!;
      let drained = false;
      launcher.mockImplementationOnce((request) => {
        const child = launch(request);
        return {
          ...child,
          exited: child.exited.then((reason) => {
            drained = true;
            return reason;
          }),
          failure: () => (drained ? 'mac-sandbox-blocked' : undefined),
        };
      });
      const open = async () => {
        const page = await host.openTarget({ profileDir, viewport: VIEWPORT });
        await host
          .cdp()
          .send(
            'Page.navigate',
            { url: 'https://example.com/' },
            page.cdpSessionId,
          );
      };
      await expect(open()).rejects.toMatchObject({
        name: 'BrowserHostExitedError',
        failure: 'mac-sandbox-blocked',
        reason: 'browser stopped',
      });
    },
  );

  test('navigation settles even if the browser never reports an exit after the pipe closes', async () => {
    const { host, profileDir } = harness(({ method }) =>
      method === 'Page.navigate'
        ? new CdpTransportClosedError(method, 'closed')
        : {},
    );
    const page = await host.openTarget({ profileDir, viewport: VIEWPORT });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const request = host
        .cdp()
        .send(
          'Page.navigate',
          { url: 'https://example.com/' },
          page.cdpSessionId,
        );
      const result = request.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(2001);
      expect(await result).toBeInstanceOf(BrowserHostExitedError);
    } finally {
      vi.useRealTimers();
    }
  });

  test('paused requests: Station-bound and out-of-scope documents fail, the rest continue', async () => {
    const { host, profileDir, emit, calls, events } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    emit('Fetch.requestPaused', {
      requestId: 'r1',
      request: { url: 'http://127.0.0.1:4100/api' },
      resourceType: 'XHR',
      frameId: 'T1',
    });
    emit('Fetch.requestPaused', {
      requestId: 'r2',
      request: { url: 'file:///etc/hosts' },
      resourceType: 'Document',
      frameId: 'T1',
    });
    emit('Fetch.requestPaused', {
      requestId: 'r3',
      request: { url: 'http://127.0.0.1:5173/' },
      resourceType: 'Document',
      frameId: 'T1',
    });
    await flush();
    expect(calls).toContainEqual({
      method: 'Fetch.failRequest',
      params: { requestId: 'r1', errorReason: 'BlockedByClient' },
      sessionId: undefined,
    });
    expect(calls).toContainEqual({
      method: 'Fetch.failRequest',
      params: { requestId: 'r2', errorReason: 'BlockedByClient' },
      sessionId: undefined,
    });
    expect(calls).toContainEqual({
      method: 'Fetch.continueRequest',
      params: { requestId: 'r3' },
      sessionId: undefined,
    });
    expect(events.filter((e) => e.kind === 'request-blocked')).toHaveLength(2);
  });

  test('a served document loads once, only into the target that asked for it', async () => {
    // Chrome 158 aborts when an about:blank page adds a sandboxed srcdoc
    // frame (#4917), so the preview's page must have a real site.
    let emitEvent: (
      event: string,
      params: unknown,
      sessionId?: string,
    ) => void = () => {};
    const { host, profileDir, emit, calls } = harness((call) => {
      if (
        call.method === 'Page.navigate' &&
        (call.params as { url?: string }).url === SERVED_DOCUMENT_URL
      ) {
        // While T1's document is still waiting, another frame asks for the
        // same address first: it must not receive T1's document.
        emitEvent('Fetch.requestPaused', {
          requestId: 'other-while-pending',
          request: { url: SERVED_DOCUMENT_URL },
          resourceType: 'Document',
          frameId: 'T9',
        });
        emitEvent('Fetch.requestPaused', {
          requestId: 'served',
          request: { url: SERVED_DOCUMENT_URL },
          resourceType: 'Document',
          frameId: 'T1',
        });
        emitEvent('Page.loadEventFired', {}, call.sessionId);
      }
      return {};
    });
    emitEvent = emit;
    const html = '<!doctype html><body>bootstrap ✓</body>';
    await host.openTarget({ profileDir, viewport: VIEWPORT, document: html });
    expect(calls).toContainEqual({
      method: 'Page.navigate',
      params: { url: SERVED_DOCUMENT_URL },
      sessionId: 'S-T1',
    });
    expect(calls).toContainEqual({
      method: 'Fetch.fulfillRequest',
      params: {
        requestId: 'served',
        responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'text/html; charset=utf-8' },
          { name: 'Referrer-Policy', value: 'no-referrer' },
        ],
        body: Buffer.from(html, 'utf8').toString('base64'),
      },
      sessionId: undefined,
    });
    // One-shot and per target: a later request for the same URL, from this
    // target or another, is never answered with the document.
    emit('Fetch.requestPaused', {
      requestId: 'again',
      request: { url: SERVED_DOCUMENT_URL },
      resourceType: 'Document',
      frameId: 'T1',
    });
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    emit('Fetch.requestPaused', {
      requestId: 'other',
      request: { url: SERVED_DOCUMENT_URL },
      resourceType: 'Document',
      frameId: 'T2',
    });
    await flush();
    expect(
      calls
        .filter((c) => c.method === 'Fetch.fulfillRequest')
        .map((c) => (c.params as { requestId: string }).requestId),
    ).toEqual(['served']);
  });

  test('a popup from our target is closed and its URL loads in the opener', async () => {
    const { host, profileDir, emit, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    emit('Target.targetCreated', {
      targetInfo: { targetId: 'P1', type: 'page', url: '', openerId: 'T1' },
    });
    // The popup's own document request is failed rather than loaded.
    emit('Fetch.requestPaused', {
      requestId: 'rp',
      request: { url: 'https://example.com/w' },
      resourceType: 'Document',
      frameId: 'P1',
    });
    await flush();
    expect(calls).toContainEqual({
      method: 'Fetch.failRequest',
      params: { requestId: 'rp', errorReason: 'BlockedByClient' },
      sessionId: undefined,
    });
    expect(calls).toContainEqual({
      method: 'Target.closeTarget',
      params: { targetId: 'P1' },
      sessionId: undefined,
    });
    expect(calls).toContainEqual({
      method: 'Page.navigate',
      params: { url: 'https://example.com/w' },
      sessionId: 'S-T1',
    });
  });

  test('an admitted popup keeps its exact target and continues the original POST without replaying navigation', async () => {
    const { host, profileDir, emit, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const phone = {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    };
    await host.cdp().send('Emulation.setDeviceMetricsOverride', phone, 'S-T1');
    const closed = vi.fn();
    host.onTargetClosed(closed);
    const adopted = vi.fn(() => true);
    host.onPopup(adopted);
    emit('Target.targetCreated', {
      targetInfo: { targetId: 'POST', type: 'page', url: '', openerId: 'T1' },
    });
    emit('Fetch.requestPaused', {
      requestId: 'post-request',
      request: {
        url: 'https://example.com/submit',
        method: 'POST',
        postData: 'value=kept',
      },
      resourceType: 'Document',
      frameId: 'POST',
    });
    await flush();
    expect(adopted).toHaveBeenCalledExactlyOnceWith(
      'T1',
      { targetId: 'POST', cdpSessionId: 'S-POST' },
      'https://example.com/submit',
    );
    expect(calls).toContainEqual({
      method: 'Fetch.continueRequest',
      params: { requestId: 'post-request' },
      sessionId: undefined,
    });
    expect(
      calls.filter(
        (c) =>
          c.method === 'Page.navigate' || c.method === 'Target.closeTarget',
      ),
    ).toEqual([]);
    await host.cdp().send('Page.reload', {}, 'S-POST');
    expect(calls.at(-1)?.sessionId).toBe('S-POST');
    expect(calls).toContainEqual({
      method: 'Emulation.setDeviceMetricsOverride',
      params: phone,
      sessionId: 'S-POST',
    });
    emit('Target.targetDestroyed', { targetId: 'POST' });
    expect(closed).toHaveBeenCalledExactlyOnceWith('POST');
    await expect(
      host.cdp().send('Page.reload', {}, 'S-POST'),
    ).rejects.toThrow();
  });

  test("an adopted popup's held document request continues before the setup that needs its document", async () => {
    // Chromium does not answer Page.enable on a popup while the popup's own
    // document request is held paused; it answers once that request is let
    // through. Waiting on Page.enable before continuing it deadlocked.
    let continued!: () => void;
    const requestContinued = new Promise<void>((r) => {
      continued = r;
    });
    const { host, profileDir, emit, calls } = harness((call) => {
      if (
        call.method === 'Fetch.continueRequest' &&
        (call.params as { requestId?: string }).requestId === 'pop-request'
      )
        continued();
      if (call.method === 'Page.enable' && call.sessionId === 'S-POP')
        return requestContinued.then(() => ({}));
      return {};
    });
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const adopted = vi.fn(() => true);
    host.onPopup(adopted);
    const closed = vi.fn();
    host.onTargetClosed(closed);
    emit('Target.targetCreated', {
      targetInfo: { targetId: 'POP', type: 'page', url: '', openerId: 'T1' },
    });
    emit('Fetch.requestPaused', {
      requestId: 'pop-request',
      request: { url: 'https://example.com/pop' },
      resourceType: 'Document',
      frameId: 'POP',
    });
    await vi.waitFor(
      () =>
        expect(calls).toContainEqual({
          method: 'Emulation.setDeviceMetricsOverride',
          params: { ...VIEWPORT, mobile: false },
          sessionId: 'S-POP',
        }),
      { timeout: 2_000 },
    );
    expect(adopted).toHaveBeenCalledExactlyOnceWith(
      'T1',
      { targetId: 'POP', cdpSessionId: 'S-POP' },
      'https://example.com/pop',
    );
    // Setup finished (above) only because the request was let go first.
    expect(calls).toContainEqual({
      method: 'Fetch.continueRequest',
      params: { requestId: 'pop-request' },
      sessionId: undefined,
    });
    expect(calls).not.toContainEqual({
      method: 'Target.closeTarget',
      params: { targetId: 'POP' },
      sessionId: undefined,
    });
    expect(closed).not.toHaveBeenCalled();
  });

  test('an adopted popup that is closed is not folded or adopted again by its late events', async () => {
    const { host, profileDir, emit, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const adopted = vi.fn(() => true);
    host.onPopup(adopted);
    emit('Target.targetCreated', {
      targetInfo: { targetId: 'GONE', type: 'page', url: '', openerId: 'T1' },
    });
    emit('Fetch.requestPaused', {
      requestId: 'gone-request',
      request: { url: 'https://example.com/gone' },
      resourceType: 'Document',
      frameId: 'GONE',
    });
    await vi.waitFor(() => expect(adopted).toHaveBeenCalledTimes(1));
    await flush();
    await host.closeTarget('GONE');
    // Chromium still reports the closing target, with its opener and URL.
    emit('Target.targetInfoChanged', {
      targetInfo: {
        targetId: 'GONE',
        type: 'page',
        url: 'https://example.com/gone',
        openerId: 'T1',
      },
    });
    await flush();
    expect(adopted).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.method === 'Page.navigate')).toEqual([]);
    expect(
      calls.filter((c) => c.method === 'Target.attachToTarget').length,
    ).toBe(2);
  });

  for (const stall of ['attach', 'setup'] as const)
    test(`a popup whose ${stall} never answers is closed, its request failed or let go, and its tab slot released`, async () => {
      const never = new Promise<void>(() => {});
      const { host, profileDir, emit, calls } = harness(
        (call) =>
          stall === 'setup' &&
          call.method === 'Page.enable' &&
          call.sessionId === 'S-STUCK'
            ? never
            : {},
        stall === 'attach'
          ? {
              beforeAttach: () => {
                attaching += 1;
                return attaching > 1 ? never : Promise.resolve();
              },
            }
          : {},
        { popupAdoptionTimeoutMs: 100 },
      );
      let attaching = 0;
      await host.openTarget({ profileDir, viewport: VIEWPORT });
      host.onPopup(() => true);
      emit('Target.targetCreated', {
        targetInfo: {
          targetId: 'STUCK',
          type: 'page',
          url: '',
          openerId: 'T1',
        },
      });
      emit('Fetch.requestPaused', {
        requestId: 'stuck-request',
        request: { url: 'https://example.com/stuck' },
        resourceType: 'Document',
        frameId: 'STUCK',
      });
      await vi.waitFor(
        () =>
          expect(calls).toContainEqual({
            method: 'Target.closeTarget',
            params: { targetId: 'STUCK' },
            sessionId: undefined,
          }),
        { timeout: 2_000 },
      );
      // Refused before admission: the held request is failed, never loaded.
      if (stall === 'attach')
        expect(calls).toContainEqual({
          method: 'Fetch.failRequest',
          params: {
            requestId: 'stuck-request',
            errorReason: 'BlockedByClient',
          },
          sessionId: undefined,
        });
      // The slot is released: an untracked page is no longer kept waiting
      // behind an adoption that will never finish.
      emit('Target.targetCreated', {
        targetInfo: { targetId: 'STRAY', type: 'page', url: 'about:blank' },
      });
      await vi.waitFor(
        () =>
          expect(calls).toContainEqual({
            method: 'Target.closeTarget',
            params: { targetId: 'STRAY' },
            sessionId: undefined,
          }),
        { timeout: 3_000 },
      );
    });

  test('a popup finishing attachment after its opener closes is refused and its request fails', async () => {
    let unblock = () => {};
    let hold = false;
    const { host, profileDir, emit, calls } = harness(undefined, {
      beforeAttach: () =>
        hold
          ? new Promise<void>((resolve) => {
              unblock = resolve;
            })
          : Promise.resolve(),
    });
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const adopted = vi.fn(() => true);
    host.onPopup(adopted);
    hold = true;
    emit('Target.targetCreated', {
      targetInfo: { targetId: 'LATE', type: 'page', url: '', openerId: 'T1' },
    });
    emit('Fetch.requestPaused', {
      requestId: 'late-request',
      request: { url: 'https://example.com/' },
      resourceType: 'Document',
      frameId: 'LATE',
    });
    await host.closeTarget('T1');
    unblock();
    await flush();
    expect(adopted).not.toHaveBeenCalled();
    expect(calls).toContainEqual({
      method: 'Target.closeTarget',
      params: { targetId: 'LATE' },
      sessionId: undefined,
    });
    expect(calls).toContainEqual({
      method: 'Fetch.failRequest',
      params: { requestId: 'late-request', errorReason: 'BlockedByClient' },
      sessionId: undefined,
    });
    await expect(
      host.cdp().send('Page.reload', {}, 'S-LATE'),
    ).rejects.toThrow();
  });

  test('a popup never gets an exemption from Station listener interception', async () => {
    const { host, profileDir, emit, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const adopted = vi.fn(() => true);
    host.onPopup(adopted);
    emit('Target.targetCreated', {
      targetInfo: { targetId: 'SELF', type: 'page', url: '', openerId: 'T1' },
    });
    emit('Fetch.requestPaused', {
      requestId: 'self-request',
      request: { url: 'http://127.0.0.1:4100/' },
      resourceType: 'Document',
      frameId: 'SELF',
    });
    await flush();
    expect(adopted).not.toHaveBeenCalled();
    expect(calls).toContainEqual({
      method: 'Fetch.failRequest',
      params: { requestId: 'self-request', errorReason: 'BlockedByClient' },
      sessionId: undefined,
    });
  });

  test('a popup to an out-of-scope URL is closed without navigating the opener', async () => {
    const { host, profileDir, emit, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    emit('Target.targetInfoChanged', {
      targetInfo: {
        targetId: 'P2',
        type: 'page',
        url: 'file:///etc/hosts',
        openerId: 'T1',
      },
    });
    await flush();
    expect(calls).toContainEqual({
      method: 'Target.closeTarget',
      params: { targetId: 'P2' },
      sessionId: undefined,
    });
    expect(calls.filter((c) => c.method === 'Page.navigate')).toEqual([]);
  });

  test('review B2: a page target this host did not create is closed after a grace', async () => {
    const { host, profileDir, emit, calls, events } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    emit('Target.targetCreated', {
      targetInfo: {
        targetId: 'X',
        type: 'page',
        url: 'view-source:https://a.example/',
      },
    });
    await flush();
    expect(calls.filter((c) => c.method === 'Target.closeTarget')).toEqual([]);
    await new Promise((r) => setTimeout(r, 1_100));
    expect(calls).toContainEqual({
      method: 'Target.closeTarget',
      params: { targetId: 'X' },
      sessionId: undefined,
    });
    expect(events).toContainEqual({
      kind: 'untracked-target-closed',
      targetId: 'X',
      url: 'view-source:https://a.example/',
    });
  });

  test('the closing set is bounded: the 257th entry evicts the first, whose late events stay ignored while it is also destroyed', async () => {
    const { host, profileDir, emit, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    for (let i = 0; i < 257; i += 1) await host.closeTarget(`C${i}`);
    // C0 was evicted from `closing`; the browser then reports it destroyed.
    emit('Target.targetDestroyed', { targetId: 'C0' });
    const late = (id: string) =>
      emit('Target.targetInfoChanged', {
        targetInfo: { targetId: id, type: 'page', url: 'about:blank' },
      });
    late('C0'); // evicted from closing, held by destroyed: ignored
    late('C1'); // still in closing: ignored
    late('C256'); // the 257th entry: in closing, ignored
    await new Promise((r) => setTimeout(r, 1_100));
    const closes = (id: string) =>
      calls.filter(
        (c) =>
          c.method === 'Target.closeTarget' &&
          (c.params as { targetId?: string }).targetId === id,
      ).length;
    // Each was closed once by closeTarget above; none again.
    for (const id of ['C0', 'C1', 'C256']) expect(closes(id)).toBe(1);
  });

  test('an id evicted from both the closing and destroyed sets is treated as an unknown page by a late event', async () => {
    const { host, profileDir, emit, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    for (let i = 0; i < 257; i += 1) await host.closeTarget(`C${i}`);
    // C0 was evicted from `closing` and was never reported destroyed.
    for (const id of ['C0', 'C1'])
      emit('Target.targetInfoChanged', {
        targetInfo: { targetId: id, type: 'page', url: 'about:blank' },
      });
    await new Promise((r) => setTimeout(r, 1_100));
    const closes = (id: string) =>
      calls.filter(
        (c) =>
          c.method === 'Target.closeTarget' &&
          (c.params as { targetId?: string }).targetId === id,
      ).length;
    expect(closes('C0')).toBe(2); // the first close, then the untracked policy
    expect(closes('C1')).toBe(1); // still remembered: ignored
  });

  test('a target already destroyed is not closed again when its info arrives late', async () => {
    const { host, profileDir, emit, calls, events } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    // Ours, then closed: Chromium may still report its info afterwards.
    emit('Target.targetDestroyed', { targetId: 'T1' });
    emit('Target.targetInfoChanged', {
      targetInfo: { targetId: 'T1', type: 'page', url: 'about:blank' },
    });
    // Unknown, destroyed during its grace.
    emit('Target.targetCreated', {
      targetInfo: { targetId: 'X', type: 'page', url: 'about:blank' },
    });
    emit('Target.targetDestroyed', { targetId: 'X' });
    await new Promise((r) => setTimeout(r, 1_100));
    expect(calls.filter((c) => c.method === 'Target.closeTarget')).toEqual([]);
    expect(events.filter((e) => e.kind === 'untracked-target-closed')).toEqual(
      [],
    );
  });

  test('our own target is never mistaken for an untracked one, however slow the attach', async () => {
    let emitCreated: ((id: string) => void) | undefined;
    const { host, profileDir, calls, emit } = harness(undefined, {
      onCreate: (id) => emitCreated?.(id),
      beforeAttach: () => new Promise((r) => setTimeout(r, 1_300)),
    });
    emitCreated = (id) =>
      emit('Target.targetCreated', {
        targetInfo: { targetId: id, type: 'page', url: 'about:blank' },
      });
    const target = await host.openTarget({ profileDir, viewport: VIEWPORT });
    await new Promise((r) => setTimeout(r, 1_200));
    expect(calls).not.toContainEqual({
      method: 'Target.closeTarget',
      params: { targetId: target.targetId },
      sessionId: undefined,
    });
  });

  test('review B2: page targets present at launch are closed before any of ours', async () => {
    const { host, profileDir, calls } = harness((call) =>
      call.method === 'Target.getTargets'
        ? {
            targetInfos: [
              { targetId: 'LAUNCH', type: 'page', url: 'about:blank' },
              { targetId: 'W', type: 'service_worker', url: 'x' },
            ],
          }
        : {},
    );
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const methods = calls.map(
      (c) => `${c.method}:${JSON.stringify(c.params ?? {})}`,
    );
    const closed = methods.indexOf('Target.closeTarget:{"targetId":"LAUNCH"}');
    expect(closed).toBeGreaterThan(-1);
    expect(closed).toBeLessThan(
      methods.findIndex((m) => m.startsWith('Target.createTarget')),
    );
    expect(methods).not.toContain('Target.closeTarget:{"targetId":"W"}');
  });

  test('review S3: subframes may be about:srcdoc but not data:/blob:/filesystem:', async () => {
    const { host, profileDir, emit, calls, events } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    emit(
      'Page.frameNavigated',
      { frame: { id: 'F1', url: 'about:srcdoc', parentId: 'T1' } },
      'S-T1',
    );
    emit(
      'Page.frameNavigated',
      { frame: { id: 'F2', url: 'https://ok.example/', parentId: 'T1' } },
      'S-T1',
    );
    await flush();
    expect(calls.filter((c) => c.method === 'Page.navigate')).toEqual([]);
    for (const [id, url] of [
      ['F3', 'data:text/html,x'],
      ['F4', 'blob:https://a.example/uuid'],
      ['F5', 'filesystem:https://a.example/temporary/x'],
    ]) {
      emit(
        'Page.frameNavigated',
        { frame: { id, url, parentId: 'T1' } },
        'S-T1',
      );
      await flush();
      expect(calls).toContainEqual({
        method: 'Page.navigate',
        params: { url: 'about:blank', frameId: id },
        sessionId: 'S-T1',
      });
      expect(events).toContainEqual({
        kind: 'committed-url-refused',
        targetId: 'T1',
        url,
        frame: 'subframe',
        outcome: 'replaced-after-commit',
      });
    }
  });

  test('a committed out-of-scope main-frame URL is navigated away', async () => {
    const { host, profileDir, emit, calls, events } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    emit(
      'Page.frameNavigated',
      { frame: { url: 'chrome-error://chromewebdata/' } },
      'S-T1',
    );
    emit(
      'Page.frameNavigated',
      { frame: { url: 'data:text/html,x' } },
      'S-OTHER',
    );
    await flush();
    expect(calls.filter((c) => c.method === 'Page.navigate')).toEqual([]);
    emit('Page.frameNavigated', { frame: { url: 'data:text/html,x' } }, 'S-T1');
    await flush();
    expect(calls).toContainEqual({
      method: 'Page.navigate',
      params: { url: 'about:blank' },
      sessionId: 'S-T1',
    });
    expect(events).toContainEqual({
      kind: 'committed-url-refused',
      targetId: 'T1',
      frame: 'main',
      outcome: 'replaced-after-commit',
      url: 'data:text/html,x',
    });
  });

  test('the public cdp() channel refuses host-owned methods and out-of-scope navigation', async () => {
    const { host, profileDir, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const cdp = host.cdp();
    for (const method of [
      'Fetch.disable',
      'Fetch.enable',
      'Fetch.continueRequest',
      'Browser.setDownloadBehavior',
      'Page.setDownloadBehavior',
      'Browser.grantPermissions',
      'Target.createTarget',
      'Target.createBrowserContext',
    ]) {
      await expect(cdp.send(method, {})).rejects.toMatchObject({
        name: 'BrowserHostPolicyError',
        code: 'host-owned-method',
      });
    }
    for (const url of [
      'file:///etc/passwd',
      'data:text/html,x',
      'chrome://version',
      'view-source:https://a.b/',
      'javascript:1',
    ]) {
      await expect(
        cdp.send('Page.navigate', { url }, 'S-T1'),
      ).rejects.toBeInstanceOf(BrowserHostPolicyError);
    }
    const before = calls.length;
    await cdp.send('Page.navigate', { url: 'https://example.com/' }, 'S-T1');
    expect(calls.slice(before)).toEqual([
      {
        method: 'Page.navigate',
        params: { url: 'https://example.com/' },
        sessionId: 'S-T1',
      },
    ]);
  });

  test('review B2: the cdp() allow-list is pinned, entry for entry', () => {
    expect([...PAGE_SESSION_CDP_ALLOWLIST]).toEqual([
      'Page.navigate',
      'Page.reload',
      'Page.stopLoading',
      'Page.getNavigationHistory',
      'Page.navigateToHistoryEntry',
      'Page.enable',
      'Page.getFrameTree',
      'Page.getLayoutMetrics',
      'Page.captureScreenshot',
      'Page.startScreencast',
      'Page.stopScreencast',
      'Page.screencastFrameAck',
      'Page.handleJavaScriptDialog',
      'Page.createIsolatedWorld',
      'Input.dispatchMouseEvent',
      'Input.dispatchKeyEvent',
      'Input.dispatchTouchEvent',
      'Input.insertText',
      'Input.imeSetComposition',
      'Runtime.enable',
      'Runtime.evaluate',
      'Runtime.callFunctionOn',
      'Runtime.getProperties',
      'Runtime.releaseObject',
      'Runtime.releaseObjectGroup',
      'Runtime.awaitPromise',
      'DOM.enable',
      'DOM.getDocument',
      'DOM.querySelector',
      'DOM.querySelectorAll',
      'DOM.describeNode',
      'DOM.resolveNode',
      'DOM.requestNode',
      'DOM.getBoxModel',
      'DOM.getContentQuads',
      'DOM.getOuterHTML',
      'DOM.getAttributes',
      'DOM.getNodeForLocation',
      'DOM.scrollIntoViewIfNeeded',
      'DOM.focus',
      'Accessibility.enable',
      'Accessibility.disable',
      'Accessibility.getFullAXTree',
      'Accessibility.getPartialAXTree',
      'Accessibility.queryAXTree',
      'Accessibility.getRootAXNode',
      'Accessibility.getChildAXNodes',
      'Emulation.setDeviceMetricsOverride',
      'Emulation.clearDeviceMetricsOverride',
      'Emulation.setEmulatedMedia',
      'Emulation.setTouchEmulationEnabled',
      'Network.enable',
      'Network.disable',
      'Log.enable',
    ]);
    expect(
      PAGE_SESSION_CDP_ALLOWLIST.some((m) =>
        /^(Target|Browser|Fetch|Storage)\./.test(m),
      ),
    ).toBe(false);
    expect(PAGE_SESSION_CDP_ALLOWLIST).not.toContain('DOM.setFileInputFiles');
  });

  test('the denied permission lists are pinned', () => {
    expect([...MANDATORY_DENIED_PERMISSIONS]).toEqual([
      'geolocation',
      'notifications',
      'camera',
      'microphone',
      'clipboard-read',
    ]);
    expect([...BEST_EFFORT_DENIED_PERMISSIONS]).toEqual([
      'midi',
      'background-sync',
      'persistent-storage',
      'screen-wake-lock',
      'display-capture',
      'idle-detection',
      'local-fonts',
      'window-management',
      'payment-handler',
      'nfc',
      'storage-access',
    ]);
  });

  test('review B2: channel-smuggling and browser-level methods never reach the browser', async () => {
    const { host, profileDir, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const cdp = host.cdp();
    const before = calls.length;
    for (const [method, params] of [
      ['Target.attachToTarget', { targetId: 'T1', flatten: false }],
      ['Target.sendMessageToTarget', { sessionId: 'x', message: '{}' }],
      ['Target.attachToBrowserTarget', {}],
      ['Target.getTargets', {}],
      ['Target.closeTarget', { targetId: 'T1' }],
      ['Browser.getVersion', {}],
      [
        'Browser.setPermission',
        { permission: { name: 'geolocation' }, setting: 'granted' },
      ],
      ['DOM.setFileInputFiles', { files: ['/etc/passwd'] }],
      ['Storage.clearDataForOrigin', {}],
      ['Network.setRequestInterception', {}],
      ['Runtime.runScript', {}],
    ] as const) {
      await expect(cdp.send(method, params, 'S-T1')).rejects.toMatchObject({
        code: 'host-owned-method',
      });
    }
    expect(calls.slice(before)).toEqual([]);
  });

  test('review B2: allowed methods only run on a page session this host opened', async () => {
    const { host, profileDir, calls, emit } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const cdp = host.cdp();
    const before = calls.length;
    await expect(
      cdp.send('Runtime.evaluate', { expression: '1' }),
    ).rejects.toMatchObject({
      code: 'foreign-session',
    });
    await expect(
      cdp.send('Runtime.evaluate', { expression: '1' }, 'S-SOMEONE-ELSE'),
    ).rejects.toMatchObject({ code: 'foreign-session' });
    expect(calls.slice(before)).toEqual([]);
    await cdp.send('Runtime.evaluate', { expression: '1' }, 'S-T1');
    expect(calls.at(-1)).toEqual({
      method: 'Runtime.evaluate',
      params: { expression: '1' },
      sessionId: 'S-T1',
    });
    // Events from other sessions or the browser itself are not delivered.
    const seen: Array<string | undefined> = [];
    cdp.on('Page.loadEventFired', (_p, sessionId) => seen.push(sessionId));
    emit('Page.loadEventFired', {}, 'S-T1');
    emit('Page.loadEventFired', {}, 'S-OTHER');
    emit('Page.loadEventFired', {});
    expect(seen).toEqual(['S-T1']);
  });

  test('round 2: clipboard- and eval-capable parameters are refused on allowed methods', async () => {
    const { host, profileDir, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const cdp = host.cdp();
    const before = calls.length;
    for (const [method, params] of [
      [
        'Runtime.evaluate',
        { expression: 'copy(document.cookie)', includeCommandLineAPI: true },
      ],
      [
        'Runtime.callFunctionOn',
        { functionDeclaration: 'x', includeCommandLineAPI: true },
      ],
      [
        'Input.dispatchKeyEvent',
        { type: 'keyDown', key: 'c', commands: ['copy'] },
      ],
      [
        'Input.dispatchKeyEvent',
        { type: 'keyDown', key: 'v', commands: 'paste' },
      ],
      ['Page.reload', { scriptToEvaluateOnLoad: 'alert(1)' }],
      [
        'Page.createIsolatedWorld',
        { frameId: 'F', worldName: 'w', grantUniveralAccess: true },
      ],
      [
        'Page.createIsolatedWorld',
        { frameId: 'F', worldName: 'w', grantUniversalAccess: true },
      ],
    ] as const) {
      await expect(cdp.send(method, params, 'S-T1')).rejects.toMatchObject({
        code: 'param-not-allowed',
      });
    }
    expect(calls.slice(before)).toEqual([]);
    // The same methods without those parameters still work.
    await cdp.send(
      'Runtime.evaluate',
      { expression: '1', includeCommandLineAPI: false },
      'S-T1',
    );
    await cdp.send(
      'Input.dispatchKeyEvent',
      { type: 'keyDown', key: 'a', commands: [] },
      'S-T1',
    );
    await cdp.send('Page.reload', {}, 'S-T1');
    await cdp.send(
      'Page.createIsolatedWorld',
      { frameId: 'F', worldName: 'w', grantUniveralAccess: false },
      'S-T1',
    );
    expect(calls.slice(before).map((c) => c.method)).toEqual([
      'Runtime.evaluate',
      'Input.dispatchKeyEvent',
      'Page.reload',
      'Page.createIsolatedWorld',
    ]);
  });

  test('nit: params are checked and sent as one plain copy (getters cannot switch values)', async () => {
    const { host, profileDir, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    let reads = 0;
    const tricky = {
      get url() {
        reads += 1;
        return reads === 1 ? 'https://ok.example/' : 'file:///etc/passwd';
      },
    };
    await host.cdp().send('Page.navigate', tricky, 'S-T1');
    expect(calls.at(-1)).toEqual({
      method: 'Page.navigate',
      params: { url: 'https://ok.example/' },
      sessionId: 'S-T1',
    });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const before = calls.length;
    await expect(
      host.cdp().send('Runtime.evaluate', circular, 'S-T1'),
    ).rejects.toMatchObject({
      code: 'param-not-allowed',
    });
    expect(calls.length).toBe(before);
  });

  test('round 2: a popup reported with only openerFrameId still folds into its opener', async () => {
    const { host, profileDir, emit, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    emit('Target.targetInfoChanged', {
      targetInfo: {
        targetId: 'P9',
        type: 'page',
        url: 'https://example.com/np',
        openerFrameId: 'T1',
      },
    });
    await flush();
    expect(calls).toContainEqual({
      method: 'Target.closeTarget',
      params: { targetId: 'P9' },
      sessionId: undefined,
    });
    expect(calls).toContainEqual({
      method: 'Page.navigate',
      params: { url: 'https://example.com/np' },
      sessionId: 'S-T1',
    });
  });

  test("the screencast producer's dialog answer and touch cancel pass the guarded channel (behaviour, not the pin)", async () => {
    // The real-Chromium test skips without an installed browser, so this is
    // what proves the producer's CDP calls are ones the guard forwards.
    const { host, profileDir, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const producer = new ChromiumScreencastProducer({
      surfaceId: 'browser:x:g1',
      cdp: host.cdp(),
      cdpSessionId: 'S-T1',
    });
    const before = calls.length;
    await producer.dispatch({
      kind: 'pointer',
      type: 'down',
      x: 1,
      y: 1,
      button: 'left',
      pointerType: 'touch',
    });
    await producer.cancelHeldInput({
      buttons: ['left'],
      keys: [],
      pointer: { x: 1, y: 1 },
      pointerType: 'touch',
      buttonPointerTypes: { left: 'touch' },
    });
    await host
      .cdp()
      .send('Page.handleJavaScriptDialog', { accept: false }, 'S-T1');
    expect(calls.slice(before).map((call) => call.method)).toEqual([
      'Input.dispatchTouchEvent',
      'Input.dispatchTouchEvent',
      'Page.handleJavaScriptDialog',
    ]);
    producer.dispose();
  });

  test('favicon observation is preview-gated and ignores unrelated finished requests', async () => {
    let enabled = false;
    const icon = Buffer.from('89504e470d0a1a0a00000000', 'hex').toString(
      'base64',
    );
    const { host, profileDir, calls, emit } = harness(
      (call) =>
        call.method === 'Network.getResponseBody'
          ? { body: icon, base64Encoded: true }
          : {},
      undefined,
      { faviconEnabled: () => enabled },
    );
    const seen: Array<string | undefined> = [];
    host.onFaviconChanged((_target, value) => seen.push(value));
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    expect(calls.some((call) => call.method === 'Network.enable')).toBe(false);
    enabled = true;
    emit(
      'Page.frameNavigated',
      { frame: { id: 'frame', url: 'https://example.test/' } },
      'S-T1',
    );
    await flush();
    expect(
      calls.filter((call) => call.method === 'Network.enable'),
    ).toHaveLength(1);
    emit(
      'Network.responseReceived',
      {
        requestId: 'icon',
        response: {
          url: 'https://example.test/favicon.ico',
          mimeType: 'image/png',
        },
      },
      'S-T1',
    );
    emit(
      'Network.loadingFinished',
      { requestId: 'icon', encodedDataLength: 12 },
      'S-T1',
    );
    await flush();
    expect(seen).toEqual([`data:image/png;base64,${icon}`]);
    emit(
      'Network.responseReceived',
      {
        requestId: 'other',
        response: {
          url: 'https://example.test/other.png',
          mimeType: 'image/png',
        },
      },
      'S-T1',
    );
    emit(
      'Network.loadingFinished',
      { requestId: 'other', encodedDataLength: 12 },
      'S-T1',
    );
    emit(
      'Network.loadingFinished',
      { requestId: 'icon', encodedDataLength: 12 },
      'S-T1',
    );
    await flush();
    expect(seen).toHaveLength(1);
    expect(
      calls.filter((call) => call.method === 'Network.getResponseBody'),
    ).toHaveLength(2);
    enabled = false;
    emit(
      'Network.loadingFinished',
      { requestId: 'icon', encodedDataLength: 12 },
      'S-T1',
    );
    await flush();
    expect(
      calls.filter((call) => call.method === 'Network.getResponseBody'),
    ).toHaveLength(2);
  });

  test('a parsed page title is read back after the document loads, not left at the URL placeholder', async () => {
    let title = 'example.com';
    const { host, profileDir, emit } = harness((call) =>
      call.method === 'Target.getTargetInfo'
        ? { targetInfo: { targetId: 'T1', type: 'page', title } }
        : {},
    );
    const seen: Array<[string, string]> = [];
    host.onTitleChanged((targetId, value) => seen.push([targetId, value]));
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    // Chromium's only event at commit carries the host as the title.
    emit('Target.targetInfoChanged', {
      targetInfo: { targetId: 'T1', type: 'page', title: 'example.com' },
    });
    title = 'Example Domain';
    // Another target's load does not read this one.
    emit('Page.domContentEventFired', {}, 'S-T9');
    await flush();
    expect(seen).toEqual([['T1', 'example.com']]);
    emit('Page.domContentEventFired', {}, 'S-T1');
    await flush();
    expect(seen.at(-1)).toEqual(['T1', 'Example Domain']);
  });

  test('a mobile viewport is opened with touch emulation on', async () => {
    const { host, profileDir, calls } = harness();
    await host.openTarget({
      profileDir,
      viewport: { width: 393, height: 852, deviceScaleFactor: 3, mobile: true },
    });
    const emulation = calls.filter((call) =>
      call.method.startsWith('Emulation.'),
    );
    expect(emulation.map((call) => [call.method, call.params])).toEqual([
      [
        'Emulation.setDeviceMetricsOverride',
        { width: 393, height: 852, deviceScaleFactor: 3, mobile: true },
      ],
      ['Emulation.setTouchEmulationEnabled', { enabled: true }],
    ]);
  });

  test('a page stays awake while anybody holds it, and pauses a while after the last one let go', async () => {
    const { host, profileDir, calls } = harness(undefined, undefined, {
      awakeLingerMs: 40,
    });
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const sent = () =>
      calls
        .filter((c) => c.method === 'Emulation.setFocusEmulationEnabled')
        .map((c) => [c.sessionId, (c.params as { enabled: boolean }).enabled]);
    expect(sent()).toEqual([]);
    const watcher = await host.keepAwake('T1');
    const agent = await host.keepAwake('T1');
    expect(sent()).toEqual([['S-T1', true]]);
    watcher();
    watcher();
    await new Promise((r) => setTimeout(r, 90));
    expect(sent()).toEqual([['S-T1', true]]);
    agent();
    const back = await host.keepAwake('T1');
    await new Promise((r) => setTimeout(r, 90));
    expect(sent()).toEqual([['S-T1', true]]);
    back();
    await vi.waitFor(() =>
      expect(sent()).toEqual([
        ['S-T1', true],
        ['S-T1', false],
      ]),
    );
    (await host.keepAwake('T1'))();
    expect(sent().at(-1)).toEqual(['S-T1', true]);
    await host.closeTarget('T1');
    const closed = sent().length;
    await new Promise((r) => setTimeout(r, 90));
    expect(sent()).toHaveLength(closed);
    (await host.keepAwake('T1'))();
    expect(sent()).toHaveLength(closed);
  });

  test('a page that does not answer is waited for a second, once, and can be let go', async () => {
    const { host, profileDir } = harness((call) =>
      call.method === 'Emulation.setFocusEmulationEnabled'
        ? new Promise(() => {})
        : {},
    );
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    vi.useFakeTimers();
    try {
      const woken = vi.fn();
      const first = host.keepAwake('T1');
      void first.then(woken);
      await vi.advanceTimersByTimeAsync(900);
      expect(woken).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(woken).toHaveBeenCalledOnce();
      // Whoever comes next does not wait for it again.
      const next = await host.keepAwake('T1');
      (await first)();
      next();
    } finally {
      vi.useRealTimers();
    }
  });

  test('history navigation is refused when the entry is out of scope', async () => {
    const { host, profileDir } = harness((call) =>
      call.method === 'Page.getNavigationHistory'
        ? {
            entries: [
              { id: 1, url: 'https://ok.example/' },
              { id: 2, url: 'data:text/html,x' },
            ],
          }
        : {},
    );
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    await expect(
      host.cdp().send('Page.navigateToHistoryEntry', { entryId: 2 }, 'S-T1'),
    ).rejects.toMatchObject({ code: 'url-not-allowed' });
    await host
      .cdp()
      .send('Page.navigateToHistoryEntry', { entryId: 1 }, 'S-T1');
  });

  test('a second profile directory is refused: one process per profile', async () => {
    const { host, profileDir } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    await expect(
      host.openTarget({
        profileDir: `${profileDir}-other`,
        viewport: VIEWPORT,
      }),
    ).rejects.toMatchObject({ code: 'profile-mismatch' });
  });

  test('process exit reaches onExit once and the host becomes unusable', async () => {
    const { host, profileDir, exit } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const reasons: string[] = [];
    host.onExit((reason) => reasons.push(reason));
    exit('browser process exited (code none, signal SIGKILL)');
    await flush();
    expect(reasons).toEqual([
      'browser process exited (code none, signal SIGKILL)',
    ]);
    await expect(
      host.openTarget({ profileDir, viewport: VIEWPORT }),
    ).rejects.toBeInstanceOf(BrowserHostExitedError);
    await expect(
      host.cdp().send('Runtime.evaluate', {}),
    ).rejects.toBeInstanceOf(BrowserHostExitedError);
    // A late subscriber still learns about the exit.
    const late = await new Promise<string>((resolve) => host.onExit(resolve));
    expect(late).toMatch(/SIGKILL/);
  });

  test('shutdown terminates the process tree and reports shutdown', async () => {
    const { host, profileDir, terminate, calls } = harness();
    await host.openTarget({ profileDir, viewport: VIEWPORT });
    const reasons: string[] = [];
    host.onExit((reason) => reasons.push(reason));
    await host.shutdown();
    expect(calls.map((c) => c.method)).toContain('Browser.close');
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(reasons).toEqual(['shutdown']);
  });
});

describe('effective preview WebRTC policy at browser startup', () => {
  const preferenceUrl = (calls: readonly SentCall[]) => {
    const params = [...calls]
      .reverse()
      .find((call) => call.method === 'Target.createTarget')?.params;
    if (!params || !('url' in params) || typeof params.url !== 'string')
      throw new Error(
        'The probe target must exist before its document is read',
      );
    return params.url;
  };
  const committedDocument = (call: SentCall, calls: readonly SentCall[]) => {
    if (call.method === 'Page.getFrameTree')
      return {
        frameTree: {
          frame: {
            id: 'main',
            loaderId: 'prefs-loader',
            url: preferenceUrl(calls),
          },
        },
      };
    if (call.method === 'Page.createIsolatedWorld')
      return { executionContextId: 41 };
    return undefined;
  };

  test('binds the policy read to the committed document instead of the initial complete blank document', async () => {
    let committed = false;
    let h: ReturnType<typeof harness>;
    h = harness(
      async (call) => {
        committedDocument(call, h.calls);
        if (call.sessionId === 'S-T1' && call.method === 'Page.enable') {
          committed = true;
          h.emit(
            'Page.frameNavigated',
            {
              frame: {
                id: 'main',
                loaderId: 'prefs-loader',
                url: preferenceUrl(h.calls),
              },
            },
            call.sessionId,
          );
        }
        if (call.method === 'Page.getFrameTree')
          return {
            frameTree: {
              frame: {
                id: 'main',
                loaderId: 'blank-loader',
                url:
                  call.sessionId === 'S-T1'
                    ? 'about:blank'
                    : preferenceUrl(h.calls),
              },
            },
          };
        if (call.method === 'Page.createIsolatedWorld')
          return { executionContextId: 41 };
        if (call.method === 'Runtime.callFunctionOn') {
          const params = call.params as {
            functionDeclaration: string;
            executionContextId?: number;
            arguments: { value: string }[];
            awaitPromise?: boolean;
          };
          const prefs = committed && params.executionContextId === 41;
          const evaluation: Promise<unknown> = runInNewContext(
            `(${params.functionDeclaration})`,
            {
              location: {
                href: prefs ? preferenceUrl(h.calls) : 'about:blank',
              },
              document: {
                readyState: 'complete',
                body: {
                  innerText: prefs
                    ? JSON.stringify(
                        preferenceUrl(h.calls).endsWith('ip_handling_policy')
                          ? 'disable_non_proxied_udp'
                          : [],
                      )
                    : '',
                },
              },
            },
          )(...params.arguments.map((argument) => argument.value));
          const value = params.awaitPromise ? await evaluation : undefined;
          return { result: { value } };
        }
        return {};
      },
      undefined,
      { requireRestrictedWebRtc: true },
    );
    await expect(
      h.host.openTarget({ profileDir: h.profileDir, viewport: VIEWPORT }),
    ).resolves.toEqual({ targetId: 'T3', cdpSessionId: 'S-T3' });
  });

  test.each(['another session', 'subframe'])(
    'a prefs commit from %s cannot qualify the probe',
    async (origin) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let h: ReturnType<typeof harness>;
      h = harness(
        (call) => {
          committedDocument(call, h.calls);
          if (call.sessionId === 'S-T1' && call.method === 'Page.enable')
            h.emit(
              'Page.frameNavigated',
              {
                frame: {
                  id: origin === 'subframe' ? 'child' : 'main',
                  loaderId: 'prefs-loader',
                  url: preferenceUrl(h.calls),
                  ...(origin === 'subframe' ? { parentId: 'main' } : {}),
                },
              },
              origin === 'another session' ? 'foreign-session' : call.sessionId,
            );
          if (call.method === 'Page.getFrameTree')
            return {
              frameTree: {
                frame: {
                  id: 'main',
                  loaderId: 'blank-loader',
                  url: 'about:blank',
                },
              },
            };
          return {};
        },
        undefined,
        { requireRestrictedWebRtc: true },
      );
      try {
        const opening = h.host.openTarget({
          profileDir: h.profileDir,
          viewport: VIEWPORT,
        });
        const rejected = expect(opening).rejects.toMatchObject({
          code: 'webrtc-policy-unverified',
        });
        await new Promise(setImmediate);
        await vi.advanceTimersByTimeAsync(3001);
        await rejected;
        expect(
          h.calls.some((call) => call.method === 'Page.createIsolatedWorld'),
        ).toBe(false);
        expect(
          h.calls.filter((call) => call.method === 'Target.createTarget'),
        ).toHaveLength(1);
      } finally {
        await h.host.shutdown();
        vi.useRealTimers();
      }
    },
  );

  test.each(['loader replacement', 'context destroyed', 'contexts cleared'])(
    '%s before the policy answer refuses authored targets',
    async (change) => {
      let h: ReturnType<typeof harness>;
      h = harness(
        (call) => {
          committedDocument(call, h.calls);
          if (call.method === 'Page.getFrameTree')
            return {
              frameTree: {
                frame: {
                  id: 'main',
                  loaderId: 'prefs-loader',
                  url: preferenceUrl(h.calls),
                },
              },
            };
          if (call.method === 'Page.createIsolatedWorld')
            return { executionContextId: 41 };
          if (call.method === 'Runtime.callFunctionOn') {
            if (change === 'loader replacement')
              h.emit(
                'Page.frameNavigated',
                {
                  frame: {
                    id: 'main',
                    loaderId: 'replacement-loader',
                    url: preferenceUrl(h.calls),
                  },
                },
                call.sessionId,
              );
            else if (change === 'context destroyed')
              h.emit(
                'Runtime.executionContextDestroyed',
                { executionContextId: 41 },
                call.sessionId,
              );
            else h.emit('Runtime.executionContextsCleared', {}, call.sessionId);
            return {
              result: {
                value: {
                  policy: 'disable_non_proxied_udp',
                  urlOverrides: false,
                },
              },
            };
          }
          return {};
        },
        undefined,
        { requireRestrictedWebRtc: true },
      );
      await expect(
        h.host.openTarget({ profileDir: h.profileDir, viewport: VIEWPORT }),
      ).rejects.toMatchObject({ code: 'webrtc-policy-unverified' });
      expect(
        h.calls.filter((call) => call.method === 'Target.createTarget'),
      ).toHaveLength(1);
      expect(h.terminate).toHaveBeenCalledOnce();
    },
  );

  test('cold target startup leaves time to verify policy before admitting authored content', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let attaches = 0;
    let h: ReturnType<typeof harness>;
    h = harness(
      async (call) => {
        const document = committedDocument(call, h.calls);
        if (document) return document;
        if (call.sessionId === 'S-T1' && call.method === 'Page.enable')
          await new Promise((resolve) => setTimeout(resolve, 700));
        if (call.method === 'Runtime.callFunctionOn') {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return {
            result: {
              value: {
                policy: 'disable_non_proxied_udp',
                urlOverrides: false,
              },
            },
          };
        }
        return {};
      },
      {
        beforeAttach: async () => {
          if (attaches++ === 0)
            await new Promise((resolve) => setTimeout(resolve, 3_300));
        },
      },
      { requireRestrictedWebRtc: true },
    );
    try {
      const opening = h.host.openTarget({
        profileDir: h.profileDir,
        viewport: VIEWPORT,
      });
      const settled = opening.then(
        (target) => ({ target }),
        (error: unknown) => ({ error }),
      );
      await new Promise(setImmediate);
      await vi.advanceTimersByTimeAsync(3_001);
      expect(
        h.calls.filter((call) => call.method === 'Target.createTarget'),
      ).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_300);
      expect(
        h.calls.filter((call) => call.method === 'Runtime.callFunctionOn'),
      ).toHaveLength(2);
      expect(await settled).toEqual({
        target: { targetId: 'T3', cdpSessionId: 'S-T3' },
      });
    } finally {
      await h.host.shutdown();
      vi.useRealTimers();
    }
  });

  test('an overdue first attachment closes the probe and cannot resume verification', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = harness(
      () => ({}),
      {
        beforeAttach: () =>
          new Promise((resolve) => setTimeout(resolve, 5_100)),
      },
      { requireRestrictedWebRtc: true },
    );
    try {
      const opening = h.host.openTarget({
        profileDir: h.profileDir,
        viewport: VIEWPORT,
      });
      const refused = expect(opening).rejects.toMatchObject({
        code: 'webrtc-policy-unverified',
      });
      await new Promise(setImmediate);
      await vi.advanceTimersByTimeAsync(5_001);
      await refused;
      expect(h.calls).toContainEqual({
        method: 'Target.closeTarget',
        params: { targetId: 'T1' },
        sessionId: undefined,
      });
      expect(h.terminate).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(100);
      expect(h.calls.some((call) => call.method === 'Page.enable')).toBe(false);
      expect(
        h.calls.filter((call) => call.method === 'Target.createTarget'),
      ).toHaveLength(1);
    } finally {
      await h.host.shutdown();
      vi.useRealTimers();
    }
  });

  test('a policy read beyond three seconds refuses authored targets and closes its probe', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let policyRead = false;
    let h: ReturnType<typeof harness>;
    h = harness(
      (call) => {
        const document = committedDocument(call, h.calls);
        if (document) return document;
        if (call.method === 'Page.navigate')
          h.emit('Page.loadEventFired', {}, call.sessionId);
        if (call.method === 'Runtime.callFunctionOn') {
          policyRead = true;
          return new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  result: {
                    value: {
                      policy: 'disable_non_proxied_udp',
                      urlOverrides: false,
                    },
                  },
                }),
              3001,
            ),
          );
        }
        return {};
      },
      undefined,
      { requireRestrictedWebRtc: true },
    );
    try {
      const opening = h.host.openTarget({
        profileDir: h.profileDir,
        viewport: VIEWPORT,
      });
      const rejected = expect(opening).rejects.toMatchObject({
        code: 'webrtc-policy-unverified',
      });
      await new Promise(setImmediate);
      await vi.advanceTimersByTimeAsync(3001);
      await rejected;
      expect(policyRead).toBe(true);
      expect(
        h.calls.filter((call) => call.method === 'Target.createTarget'),
      ).toHaveLength(1);
      expect(h.calls).toContainEqual({
        method: 'Target.closeTarget',
        params: { targetId: 'T1' },
        sessionId: undefined,
      });
      expect(h.terminate).toHaveBeenCalledOnce();
    } finally {
      await h.host.shutdown();
      vi.useRealTimers();
    }
  });

  test.each([
    [
      'restrictive',
      { policy: 'disable_non_proxied_udp', urlOverrides: false },
      true,
    ],
    [
      'managed unrestricted override',
      { policy: 'default', urlOverrides: false },
      false,
    ],
    [
      'URL-specific overrides',
      { policy: 'disable_non_proxied_udp', urlOverrides: true },
      false,
    ],
    ['unreadable diagnostic', undefined, false],
    [
      'optional URL preference unregistered',
      { policy: 'disable_non_proxied_udp', urlOverrides: 'unregistered' },
      true,
    ],
    [
      'malformed URL preference',
      { policy: 'disable_non_proxied_udp', urlOverrides: 'malformed' },
      false,
    ],
  ] as const)(
    '%s permits authored targets only when the effective policy is verified',
    async (_label, value, allowed) => {
      let h: ReturnType<typeof harness>;
      h = harness(
        async (call) => {
          const document = committedDocument(call, h.calls);
          if (document) return document;
          if (call.method === 'Page.navigate')
            h.emit('Page.loadEventFired', {}, call.sessionId);
          if (call.method === 'Runtime.callFunctionOn') {
            const url = preferenceUrl(h.calls);
            const body = url.endsWith('ip_handling_policy')
              ? (JSON.stringify(value?.policy) ?? 'not JSON')
              : value?.urlOverrides === 'unregistered'
                ? 'Preference not found: webrtc.ip_handling_url'
                : value?.urlOverrides === 'malformed'
                  ? 'not JSON'
                  : JSON.stringify(value?.urlOverrides ? [{}] : []);
            const params = call.params as {
              functionDeclaration: string;
              arguments: { value: string }[];
            };
            const evaluated = await runInNewContext(
              `(${params.functionDeclaration})`,
              {
                location: { href: url },
                document: { readyState: 'complete', body: { innerText: body } },
              },
            )(...params.arguments.map((argument) => argument.value));
            return { result: { value: evaluated } };
          }
          return {};
        },
        undefined,
        { requireRestrictedWebRtc: true },
      );
      const opening = h.host.openTarget({
        profileDir: h.profileDir,
        viewport: VIEWPORT,
      });
      if (allowed) {
        await expect(opening).resolves.toEqual({
          targetId: 'T3',
          cdpSessionId: 'S-T3',
        });
        const close = h.calls.findIndex(
          (call) =>
            call.method === 'Target.closeTarget' &&
            (call.params as { targetId?: string }).targetId === 'T1',
        );
        const creates = h.calls.flatMap((call, index) =>
          call.method === 'Target.createTarget' ? [index] : [],
        );
        expect(close).toBeGreaterThan(creates[0]);
        expect(close).toBeLessThan(creates[1]);
        if (_label === 'restrictive') {
          const diagnostic = () =>
            h.events.flatMap((event) =>
              event.kind === 'preview-diagnostic' ? [event.diagnostic] : [],
            );
          const probeCloses = diagnostic().filter(
            (event) =>
              event.type === 'close' &&
              event.origin === 'policy-cleanup' &&
              event.state === 'sent',
          );
          expect(probeCloses).toHaveLength(2);
          expect(
            new Set(
              probeCloses.map(
                (event) => event.type === 'close' && event.target,
              ),
            ).size,
          ).toBe(2);
          for (let i = 0; i < 100; i++)
            h.emit('Target.targetDestroyed', {
              targetId: `private-target-${i}`,
            });
          h.emit('Target.targetDestroyed', { targetId: 'x'.repeat(129) });
          expect(diagnostic().at(-1)).toMatchObject({
            type: 'close',
            target: null,
            exhausted: true,
          });
          expect(JSON.stringify(diagnostic())).not.toMatch(
            /private-target|"overflow"/,
          );
          const push = vi.spyOn(h.events, 'push').mockImplementation(() => {
            throw new Error('sink failure');
          });
          try {
            await expect(h.host.closeTarget('T3')).resolves.toBeUndefined();
          } finally {
            push.mockRestore();
          }
        }
      } else {
        await expect(opening).rejects.toMatchObject({
          code: 'webrtc-policy-unverified',
        });
        expect(
          h.calls.filter((call) => call.method === 'Target.createTarget'),
        ).toHaveLength(
          _label === 'URL-specific overrides' ||
            _label === 'malformed URL preference'
            ? 2
            : 1,
        );
        expect(h.terminate).toHaveBeenCalledOnce();
      }
    },
  );
});
