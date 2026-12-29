import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  DirectWebDriver,
  SCRIPT_TIMEOUT_MS,
  webDriverFailureKind,
} from '../../tests/tauri-shell/direct-webdriver';
import {
  captureSidecarExit,
  publicSidecarExit,
} from '../../tests/tauri-shell/packaged-start-diagnostic.js';
import {
  type HomeStep,
  waitForHome,
} from '../../tests/tauri-shell/packaged-start-page.js';
import {
  reportVisible,
  VisibilityDeadline,
} from '../../tests/tauri-shell/report-visible.js';
import {
  packagedComparisonEnv,
  SHELL_E2E_LANES,
  tauriShellBinaryCandidates,
} from '../run-tauri-shell-e2e.mjs';

const root = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

describe('Tauri embedded WebDriver boundary', () => {
  test('requires the requested older build only for packaged start', () => {
    const request = { STATION_TAURI_E2E_OLDER_SHA: 'a'.repeat(40) };
    const comparison = {
      ...request,
      STATION_TAURI_E2E_OLDER_BINARY: '/older app/station',
    };
    expect(() => packagedComparisonEnv('packaged-start', request)).toThrow(
      /older binary/,
    );
    expect(
      packagedComparisonEnv('packaged-start', {
        ...comparison,
        UNRELATED: 'private',
      }),
    ).toEqual(comparison);
    expect(packagedComparisonEnv('packaged-start', {})).toEqual({});
    expect(packagedComparisonEnv('device-pane', comparison)).toEqual({});
  });

  describe('packaged Home diagnostics', () => {
    afterEach(() => vi.unstubAllGlobals());

    function homeDriver(failAt: number, code: string) {
      const driver = new DirectWebDriver(23783);
      driver.sessionId = 'private-session';
      let calls = 0;
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const { script, value } = JSON.parse(String(init.body));
        if (++calls === failAt) {
          return Response.json(
            { value: { error: code, message: 'private message' } },
            { status: 500 },
          );
        }
        if (url.endsWith('/element')) {
          expect(value).toBe('main .start-composer textarea');
          return Response.json({ value: { ELEMENT: 'composer' } });
        }
        const document = {
          readyState: 'complete',
          visibilityState: 'visible',
          querySelector: () => ({
            innerText: 'private page',
            querySelectorAll: () => [],
          }),
        };
        return Response.json({
          value: runInNewContext(`(function(){${script}})()`, { document }),
        });
      });
      return driver;
    }

    test.each([
      [1, 'invalid session id', 'ready-state', 'invalid session id'],
      [2, 'javascript error', 'visibility', 'javascript error'],
      [2, 'no such window', 'visibility', 'no such window'],
      [2, 'private code', 'visibility', 'other webdriver error'],
      [3, 'no such window', 'on-screen', 'no such window'],
      [4, 'no such frame', 'find-element', 'no such frame'],
    ] as const)(
      'reports only safe facts when request %i fails with %s',
      async (at, code, step, kind) => {
        let homeStep: HomeStep | undefined;
        const attempt = waitForHome(homeDriver(at, code), (current) => {
          homeStep = current;
        });
        await expect(attempt).rejects.toMatchObject({ webDriverError: code });
        const failure = await attempt.catch((error) => ({
          homeStep,
          errorKind: webDriverFailureKind(error),
        }));
        expect(failure).toEqual({ homeStep: step, errorKind: kind });
      },
    );

    test('a lost visibility reply preserves the initial state and dispatches only once', async () => {
      const driver = new DirectWebDriver(23783);
      driver.sessionId = 'fixture';
      const events = vi.fn();
      const document = {
        readyState: 'complete',
        visibilityState: 'hidden',
        hidden: true,
        dispatchEvent: events,
      };
      let calls = 0;
      const timeouts = vi.fn();
      driver.onScriptTimeout = timeouts;
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        const { script } = JSON.parse(String(init.body));
        const value = runInNewContext(`(function(){${script}})()`, {
          document,
          Event,
        });
        if (++calls === 2) {
          // WebKit ran the script before the driver lost its reply.
          return Response.json(
            { value: { error: 'script timeout' } },
            { status: 500 },
          );
        }
        return Response.json({ value });
      });
      await expect(reportVisible(driver)).resolves.toBe('hidden');
      expect(calls).toBe(3);
      expect(document.visibilityState).toBe('visible');
      expect(document.hidden).toBe(false);
      expect(events).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'visibilitychange' }),
      );
      expect(timeouts).toHaveBeenCalledExactlyOnceWith(
        expect.any(Number),
        expect.any(Number),
      );
    });

    test('a timeout before execution is recorded even when Home subsequently opens', async () => {
      const driver = homeDriver(2, 'script timeout');
      const timeouts = vi.fn();
      driver.onScriptTimeout = timeouts;
      const steps: HomeStep[] = [];
      await waitForHome(driver, (step) => steps.push(step));
      expect(steps).toEqual([
        'ready-state',
        'visibility',
        'on-screen',
        'find-element',
      ]);
      expect(timeouts).toHaveBeenCalledTimes(1);
    });

    test('page readiness and visibility share a deadline with a distinct failure', async () => {
      const driver = new DirectWebDriver(23783);
      driver.sessionId = 'fixture';
      const budget = new AbortController();
      const timeout = vi
        .spyOn(AbortSignal, 'timeout')
        .mockReturnValueOnce(budget.signal);
      const timeouts = vi.fn();
      driver.onScriptTimeout = timeouts;
      const signals: AbortSignal[] = [];
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        signals.push(init.signal!);
        if (signals.length === 1) return Response.json({ value: true });
        if (signals.length === 3) budget.abort();
        return Response.json(
          { value: { error: 'script timeout' } },
          { status: 500 },
        );
      });
      try {
        await expect(reportVisible(driver)).rejects.toBeInstanceOf(
          VisibilityDeadline,
        );
        expect(timeout).toHaveBeenNthCalledWith(1, 60000);
        expect(timeouts).toHaveBeenCalledTimes(2);
        expect(signals).toHaveLength(3);
        expect(signals.every((signal) => signal.aborted)).toBe(true);
      } finally {
        timeout.mockRestore();
      }
    });

    test('looks at the page again after a missing composer and accepts a later match', async () => {
      const steps: HomeStep[] = [];
      await waitForHome(homeDriver(4, 'no such element'), (step) =>
        steps.push(step),
      );
      expect(steps).toEqual([
        'ready-state',
        'visibility',
        'on-screen',
        'find-element',
        'on-screen',
        'find-element',
      ]);
    });

    test('distinguishes exhausting the polling budget from a single script timeout', async () => {
      const driver = new DirectWebDriver(23783);
      const outcome = await driver
        .waitUntil(() => false, {
          timeout: 0,
          timeoutMsg: 'private',
        })
        .catch(webDriverFailureKind);
      expect(outcome).toBe('wait timeout');
      expect(webDriverFailureKind(new Error('private'))).toBe('unknown');
    });
  });

  test('publishes only bounded exit facts through the WebDriver response envelope', async () => {
    const status = {
      phase: 'failed',
      attempt: 5,
      failClosed: false,
      lastExitCode: 1,
      detail: [
        'const sample = "STATION_HOME_UPDATE_UNFINISHED: private";',
        'Error: Station requires Node.js 24.x (found v22.24.0). /private',
      ].join('\n'),
      message: 'private',
      bootId: 'private',
      errorLogPath: '/private',
    };
    const driver = new DirectWebDriver(4444);
    driver.sessionId = 'session-under-test';
    const invoke = vi.fn(async () => status);
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const { script, args } = JSON.parse(String(init.body));
      expect(args).toEqual([]);
      const value = await new Promise((done) => {
        runInNewContext(`(function(){${script}})(done)`, {
          window: { __TAURI_INTERNALS__: { invoke } },
          setTimeout,
          clearTimeout,
          done,
        });
      });
      expect(JSON.stringify(value)).not.toContain('private');
      return Response.json({ value });
    });
    try {
      expect(await captureSidecarExit(driver)).toEqual({
        phase: 'failed',
        attempt: 5,
        failClosed: false,
        exit: 1,
        refusal: null,
        mentionsUpdate: true,
        errorKind: 'unsupported-node',
        nodeMajor: 22,
      });
      expect(invoke).toHaveBeenCalledWith('bundled_server_status');
      invoke.mockRejectedValueOnce(new Error('private'));
      expect(await captureSidecarExit(driver)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('rejects unknown exit values and recognizes a real refusal', () => {
    const refusal = publicSidecarExit({
      phase: '/private',
      attempt: 98765,
      lastExitCode: 'private',
      detail: 'STATION_HOME_UPDATE_UNFINISHED: private\nTypeError: private',
    });
    expect(refusal).toMatchObject({
      phase: 'unknown',
      attempt: null,
      exit: null,
      refusal: 'STATION_HOME_UPDATE_UNFINISHED',
      errorKind: 'TypeError',
    });
    expect(JSON.stringify(refusal)).not.toContain('private');
  });

  test('keeps the real-keyring relay lane explicit', () => {
    for (const name of [
      'native-relay-key-prepare',
      'native-relay-key-approval',
    ]) {
      expect(SHELL_E2E_LANES.find((lane) => lane.name === name)?.manual).toBe(
        true,
      );
    }
    expect(
      SHELL_E2E_LANES.filter((lane) => !lane.manual).map((lane) => lane.name),
    ).toEqual(['plugin-host-security', 'device-pane']);
  });

  test('keeps the automation server optional, explicit, and out of releases', () => {
    const cargo = read('src-desktop/Cargo.toml');
    const rust = read('src-desktop/src/lib.rs');
    const webdriverConfig = JSON.parse(
      read('src-desktop/tauri.webdriver.conf.json'),
    );
    const webdriverRunner = read('tests/tauri-shell/direct-webdriver.ts');
    const release = read('.github/workflows/release.yml');

    expect(cargo).toContain('webdriver = ["dep:tauri-plugin-wdio-webdriver"]');
    expect(cargo).toContain(
      'tauri-plugin-wdio-webdriver = { version = "=2.0.0-next.1", optional = true }',
    );
    expect(rust).toContain('#[cfg(all(not(mobile), feature = "webdriver"))]');
    expect(rust).toContain(
      'builder.plugin(tauri_plugin_wdio_webdriver::init())',
    );
    expect(webdriverConfig.identifier).toBe('io.kontourai.station.webdriver');
    expect(rust).toContain(
      'if !cfg!(debug_assertions) || app_identifier != "io.kontourai.station.webdriver"',
    );
    expect(rust).toContain('keyring_core::mock::Store::new()');
    expect(webdriverRunner).toContain("STATION_TAURI_E2E_MOCK_CREDENTIAL: '1'");
    expect(webdriverRunner).toContain('TAURI_WEBDRIVER_PORT');
    expect(webdriverRunner).not.toContain('@wdio/');
    expect(release).not.toContain('tauri.webdriver.conf.json');
    expect(release).not.toMatch(/--features[= ]+webdriver/);
    expect(release).not.toContain('STATION_TAURI_E2E_MOCK_CREDENTIAL');
  });

  test('keeps release WebView inspection opt-in while retaining the Nightly diagnostic configuration', () => {
    const cargo = read('src-desktop/Cargo.toml');
    const sharedDependencies = cargo
      .split('[dependencies]')[1]
      ?.split('[target.')[0];
    const tauri = sharedDependencies?.match(/^tauri = (.+)$/m)?.[1];
    expect(tauri).toBeDefined();
    expect(tauri).not.toContain('"devtools"');
    expect(cargo).toContain('native-devtools = ["tauri/devtools"]');
    expect(
      JSON.parse(read('src-desktop/tauri.nightly.conf.json')).build.features,
    ).toEqual(['native-devtools']);
    expect(
      JSON.parse(read('src-desktop/tauri.conf.json')).build.features ?? [],
    ).not.toContain('native-devtools');
  });

  test('packaged key recovery cannot fall back to the bare debug executable', () => {
    const candidates = tauriShellBinaryCandidates('/repo', 'darwin', true);
    expect(candidates).toHaveLength(2);
    for (const candidate of candidates) {
      expect(candidate).toContain(
        join('Station Tauri Shell E2E.app', 'Contents', 'MacOS'),
      );
    }
    expect(tauriShellBinaryCandidates('/repo', 'linux', true)).toEqual([]);
  });

  test('resolves only bounded platform-specific binary locations', () => {
    expect(tauriShellBinaryCandidates('/repo', 'win32')).toEqual([
      join('/repo', 'src-desktop', 'target', 'debug', 'station.exe'),
    ]);
    expect(tauriShellBinaryCandidates('/repo', 'linux')).toEqual([
      join('/repo', 'src-desktop', 'target', 'debug', 'station'),
    ]);
    expect(tauriShellBinaryCandidates('/repo', 'darwin')).toContain(
      join(
        '/repo',
        'src-desktop',
        'target',
        'debug',
        'bundle',
        'macos',
        'Station Tauri Shell E2E.app',
        'Contents',
        'MacOS',
        'station',
      ),
    );
  });

  /**
   * #2091. `findElement` used to answer `undefined` for every failure its
   * request can produce, so a dead session read as "the page does not have
   * this element" and every desktop lane printed a product-shaped timeout for
   * a harness fault.
   *
   * WHY THIS IS A UNIT TEST AND NOT A LANE ASSERTION. All four `findElement`
   * callers sit inside a `waitUntil` predicate, and on the SUCCESS path a throw
   * and an `undefined` are indistinguishable, so a green lane cannot tell the
   * two implementations apart. Confirmed by injection: narrowing to an error
   * code that can never match still passed the whole `device-pane` lane. The
   * difference the change buys is in the FAILURE message, which is exactly the
   * discrimination below. A lane run remains the proof that the not-found
   * answer is still `undefined` in production (`device-pane` is green with this
   * narrowing).
   *
   * `waitUntil` used to record EVERY predicate throw into `lastError` and keep
   * polling regardless. Narrowing `findElement` revived that machinery — before
   * it, the predicate never threw at all and `lastError` stayed `undefined`, so
   * the `Last error:` suffix the class was built for could not be produced.
   * `SESSION_FATAL_WEBDRIVER_ERRORS` is the layer above: see the block below.
   */
  describe('findElement answers only for a genuinely missing element (#2091)', () => {
    afterEach(() => vi.unstubAllGlobals());

    function connected(
      respond: (url: string) => Promise<unknown> | unknown,
    ): DirectWebDriver {
      const driver = new DirectWebDriver(4444);
      driver.sessionId = 'session-under-test';
      vi.stubGlobal('fetch', (url: string) =>
        Promise.resolve(respond(String(url))),
      );
      return driver;
    }

    const payload = (status: number, value: unknown) => ({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve({ value }),
    });

    test('a W3C no-such-element answer is `undefined`, as every wait expects', async () => {
      const driver = connected(() =>
        payload(404, {
          error: 'no such element',
          message: 'Unable to locate element: .missing',
          stacktrace: '',
        }),
      );
      await expect(driver.findElement('.missing')).resolves.toBeUndefined();
    });

    test('a found element still resolves to its reference', async () => {
      const driver = connected(() =>
        payload(200, { 'element-6066-11e4-a52e-4f735466cecf': 'element-1' }),
      );
      await expect(driver.findElement('.present')).resolves.toBe('element-1');
    });

    test('a transport failure propagates instead of reading as absence', async () => {
      const driver = new DirectWebDriver(4444);
      driver.sessionId = 'session-under-test';
      vi.stubGlobal('fetch', () =>
        Promise.reject(new TypeError('fetch failed: connection refused')),
      );
      await expect(driver.findElement('.anything')).rejects.toThrow(
        /connection refused/,
      );
    });

    test('a different WebDriver error propagates and names itself', async () => {
      // The one that mattered: a session the driver has forgotten. Answering
      // `undefined` here is what turned "the shell is gone" into "the pane
      // never appeared".
      const driver = connected(() =>
        payload(404, {
          error: 'invalid session id',
          message: 'Session does not exist',
          stacktrace: '',
        }),
      );
      await expect(driver.findElement('.anything')).rejects.toThrow(
        /invalid session id/,
      );
    });

    test('a non-success status carrying no error code still propagates', async () => {
      const driver = connected(() => payload(500, {}));
      await expect(driver.findElement('.anything')).rejects.toThrow(
        /WebDriver POST .* failed/,
      );
    });

    test('looking for an element with no session says so', async () => {
      // `sessionPath` throws before any request is made, and the old bare
      // catch swallowed that too.
      const driver = new DirectWebDriver(4444);
      await expect(driver.findElement('.anything')).rejects.toThrow(
        /session is not connected/,
      );
    });
  });

  /**
   * The layer above `findElement`'s narrowing.
   *
   * Once a fault propagates OUT of the predicate, `waitUntil` decides what
   * happens to it. Recording every throw into `lastError` and polling on means
   * a session that has ENDED is retried for the whole 30-60s budget and then
   * reported behind the lane's own product-shaped headline — "The Device pane
   * never appeared in the shell." with the WebDriver refusal appended as a
   * suffix. The harness fault reads as secondary to a product claim the
   * harness was never in a position to observe, which is the misdirection
   * #2091 removed one layer down.
   *
   * These drive `waitUntil` ITSELF rather than a helper that feeds it, because
   * the decision under test is the catch in the loop, not the predicate.
   */
  describe('waitUntil stops polling a fault a retry cannot clear', () => {
    afterEach(() => vi.unstubAllGlobals());

    function refusing(code: string): DirectWebDriver {
      const driver = new DirectWebDriver(4444);
      driver.sessionId = 'session-under-test';
      vi.stubGlobal('fetch', () =>
        Promise.resolve({
          ok: false,
          status: 404,
          json: () =>
            Promise.resolve({
              value: {
                error: code,
                message: `driver says: ${code}`,
                stacktrace: '',
              },
            }),
        }),
      );
      return driver;
    }

    test('an ended session is reported as itself, not as the lane sentence', async () => {
      const driver = refusing('invalid session id');
      const started = Date.now();
      // 8_000 rather than the lane's real 30_000, deliberately: a wait that
      // polls to ITS deadline must still finish inside vitest's own budget, or
      // the pre-fix behaviour reds as `Test timed out in 30000ms` — a vitest
      // artifact — instead of as the assertion that names what went wrong.
      // Confirmed by injection: with the narrowing removed this now fails on
      // `expected ... to match /invalid session id/`, naming the defect.
      await expect(
        driver.waitUntil(
          async () => Boolean(await driver.findElement('.pane')),
          {
            timeout: 8_000,
            timeoutMsg: 'The Device pane never appeared in the shell.',
          },
        ),
      ).rejects.toThrow(/invalid session id/);
      // The budget is not spent before saying so. Bounded well under the
      // 8_000 it was given, and well over any plausible single round trip, so
      // this discriminates "returned promptly" from "polled to the deadline"
      // without pinning a machine-speed number.
      expect(Date.now() - started).toBeLessThan(3_000);
    });

    test('the refusal is not delivered behind a claim about the product', async () => {
      const driver = refusing('no such window');
      await expect(
        driver.waitUntil(
          async () => Boolean(await driver.findElement('.pane')),
          {
            timeout: 8_000,
            timeoutMsg: 'The Device pane never appeared in the shell.',
          },
        ),
      ).rejects.toThrow(
        // The thrown error is the driver's own, so the lane's sentence — which
        // asserts a product fact nothing observed — is absent entirely.
        expect.objectContaining({
          message: expect.not.stringContaining('never appeared in the shell'),
        }),
      );
    });

    test('a fault a retry CAN clear is still retried, then summarised', async () => {
      // The power guard. If everything propagated, the loop would be pointless
      // and this test would fail — a wait that begins while the shell is still
      // starting legitimately sees these.
      let attempts = 0;
      const driver = new DirectWebDriver(4444);
      driver.sessionId = 'session-under-test';
      vi.stubGlobal('fetch', () => {
        attempts += 1;
        return Promise.reject(
          new TypeError('fetch failed: connection refused'),
        );
      });
      await expect(
        driver.waitUntil(
          async () => Boolean(await driver.findElement('.pane')),
          {
            timeout: 600,
            interval: 50,
            timeoutMsg: 'The Device pane never appeared in the shell.',
          },
        ),
      ).rejects.toThrow(
        /never appeared in the shell.*Last error:.*connection refused/s,
      );
      expect(attempts).toBeGreaterThan(1);
    });

    test('a transient refusal keeps polling and can still succeed', async () => {
      let attempts = 0;
      const driver = new DirectWebDriver(4444);
      driver.sessionId = 'session-under-test';
      vi.stubGlobal('fetch', () => {
        attempts += 1;
        if (attempts < 3)
          return Promise.resolve({
            ok: false,
            status: 404,
            json: () =>
              Promise.resolve({
                value: {
                  error: 'stale element reference',
                  message: 'stale',
                  stacktrace: '',
                },
              }),
          });
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              value: { 'element-6066-11e4-a52e-4f735466cecf': 'element-1' },
            }),
        });
      });
      await expect(
        driver.waitUntil(
          async () => Boolean(await driver.findElement('.pane')),
          {
            timeout: 5_000,
            interval: 10,
            timeoutMsg: 'The Device pane never appeared in the shell.',
          },
        ),
      ).resolves.toBeUndefined();
      expect(attempts).toBe(3);
    });
  });

  test('navigateApp waits for the shell URL before resolving a pane route', async () => {
    const driver = new DirectWebDriver(4444);
    driver.sessionId = 'session-under-test';
    const reads = ['about:blank', 'tauri://localhost/index.html'];
    const navigations: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (init.method === 'GET') return Response.json({ value: reads.shift() });
      navigations.push(JSON.parse(String(init.body)));
      return Response.json({ value: null });
    });
    try {
      await driver.navigateApp('/?surface=device');
      expect(reads).toEqual([]);
      expect(navigations).toEqual([
        { url: 'tauri://localhost/?surface=device' },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe('the script timeout is applied, not merely requested (#2089)', () => {
    afterEach(() => vi.unstubAllGlobals());

    /**
     * Answers like the real embedded driver, which IGNORES
     * `capabilities.timeouts` and only moves on `POST /timeouts`. `adopts`
     * false is that driver before this was fixed; true is it after.
     */
    function driverThatOnlyHonoursThePostCommand(adopts: boolean) {
      const calls: string[] = [];
      let script = 30_000;
      vi.stubGlobal(
        'fetch',
        (url: string, init?: { method?: string; body?: string }) => {
          const path = String(url).replace('http://127.0.0.1:4444', '');
          const method = init?.method ?? 'GET';
          calls.push(`${method} ${path}`);
          if (path === '/status') return Promise.resolve(ok({}));
          if (path === '/session') {
            // The capability is echoed back UNAPPLIED, exactly as observed.
            return Promise.resolve(
              ok({
                sessionId: 'session-under-test',
                capabilities: { timeouts: { script: 30_000 } },
              }),
            );
          }
          if (path === '/session/session-under-test/timeouts') {
            if (method === 'POST') {
              if (adopts) script = JSON.parse(init?.body ?? '{}').script;
              return Promise.resolve(ok(null));
            }
            return Promise.resolve(
              ok({ implicit: 0, pageLoad: 300_000, script }),
            );
          }
          throw new Error(`unexpected ${method} ${path}`);
        },
      );
      return calls;
    }

    const ok = (value: unknown) => ({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ value }),
    });

    test('connect() sends the timeouts command rather than trusting the capability', async () => {
      const calls = driverThatOnlyHonoursThePostCommand(true);
      await new DirectWebDriver(4444).connect();
      expect(calls).toContain('POST /session/session-under-test/timeouts');
      // And reads it back, which is what makes the value a derivation rather
      // than a constant nothing applied.
      expect(calls).toContain('GET /session/session-under-test/timeouts');
    });

    test('a driver that will not adopt the bound fails connect() instead of running on the default', async () => {
      driverThatOnlyHonoursThePostCommand(false);
      // Built from the constant rather than transcribing it. The subject here
      // is the REFUSAL — that an unadopted bound stops the session instead of
      // silently running on the driver's 30 s default — and that is true at
      // any value. The value itself carries a different invariant, pinned
      // below, and this assertion moving with the constant is what keeps the
      // two from being confused for one another.
      await expect(new DirectWebDriver(4444).connect()).rejects.toThrow(
        new RegExp(
          `did not adopt the script timeout: asked for ${SCRIPT_TIMEOUT_MS}ms, session reports .*"script":30000`,
        ),
      );
    });
  });

  /**
   * #2109. The bound above is PER ATTEMPT, and `waitUntil` re-checks its own
   * budget only after the predicate returns — so a per-attempt bound longer
   * than the budget wrapping it means every wait gets exactly one attempt and
   * the retry loop cannot run.
   *
   * That is not hypothetical and it is not a race. At a 120 s bound against
   * these budgets, ten runs of the plugin-host lane on an idle host produced
   * 8 passes at 26-39 s and 2 failures at 125-126 s, both `script timeout`,
   * with an 86-second hole between the two groups: either the probe got
   * through or it blocked for the whole bound, once. At 5 s: 10 of 10, and
   * instrumentation showed the readiness wait genuinely taking 2-3 attempts
   * where it could previously take only one.
   *
   * So the ordering is the invariant, not either number. This reads the lane
   * budgets out of the suites themselves, because a budget added later is
   * exactly how this would come back.
   */
  test('every driver-backed lane budget fits more than one attempt (#2109)', () => {
    const lanes = [
      'tests/tauri-shell/plugin-host-security.e2e.ts',
      'tests/tauri-shell/device-pane.e2e.ts',
    ];

    // Only waits whose PREDICATE reaches the driver are governed by the script
    // bound. A `waitUntil` polling in-process state (`hits.requests.length`)
    // never issues `execute/sync`, so its budget is a product decision about
    // how long to wait, and holding it to this ordering would force an
    // unrelated change. Found by this guard reporting a 5 s budget on exactly
    // such a wait the first time it ran.
    const driverBacked = /waitUntil\(([\s\S]*?)timeout:\s*([\d_]+)/g;
    const budgets = lanes.flatMap((lane) =>
      [...read(lane).matchAll(driverBacked)]
        .filter(([, predicate]) =>
          /browser\.execute|findElement/.test(predicate),
        )
        .map(([, , ms]) => ({ lane, ms: Number(ms.replaceAll('_', '')) })),
    );

    // Guards the guard twice over: a regex that stopped matching, or a filter
    // that excluded everything, would both pass vacuously.
    expect(budgets.length).toBeGreaterThanOrEqual(6);

    for (const { lane, ms } of budgets) {
      expect(
        ms,
        `${lane} has a ${ms}ms wait budget against a ${SCRIPT_TIMEOUT_MS}ms ` +
          'per-attempt script bound. A budget must fit at least two attempts, ' +
          'or its retry loop cannot run and the wait gets one shot (#2109).',
      ).toBeGreaterThanOrEqual(SCRIPT_TIMEOUT_MS * 2);
    }
  });

  test('does not install unrelated external browser drivers', () => {
    // Station has one pnpm lockfile. Reading a removed npm lockfile made this
    // policy test fail before it could establish anything about the resolved
    // dependency graph.
    const lock = read('pnpm-lock.yaml');
    expect(lock).not.toMatch(/^\s{2}edgedriver@/m);
    expect(lock).not.toMatch(/^\s{2}geckodriver@/m);
  });
});
