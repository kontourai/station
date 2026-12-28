import { describe, expect, it } from 'vitest';
import type {
  AppErrorSurfaceCounts,
  ControlBox,
  FailedRequestRecord,
} from '../../tests/helpers/gallery-app-error-state';
import {
  type AttemptOutcome,
  appErrorSummary,
  attemptScreen,
  captureScreen,
  captureScreens,
  createRetryBudget,
  failedScreenFields,
  MAX_LOST_FILE_CAPTURES,
  MAX_SECOND_CAPTURES,
  MAX_SETTLE_WINDOW_MS,
  readSettleWindow,
  requireEveryScreen,
  type ScreenAttemptPorts,
  withLostFiles,
} from '../../tests/helpers/gallery-screen-attempt';

// The per-screen order the Gallery capture runs (tests/screenshots.spec.ts is
// a thin caller of these two functions), driven with fake page operations.

const box = (label: string, y: number): ControlBox => ({
  label,
  disabled: false,
  x: 0,
  y,
  width: 44,
  height: 44,
});
const chunkFailure: FailedRequestRecord = {
  path: '/assets/CoreUpdateLaunchCheck-DDGWUae_.js',
  appAsset: true,
  errorText: 'net::ERR_FAILED',
  resourceType: 'script',
  failedAt: 1,
  document: 'current',
};
const row: AppErrorSurfaceCounts = { 'lazy-boundary-row': 1 };

/** A fake page: `surfaces` is what each successive surface read returns. */
function fakePorts(
  options: {
    surfaces?: AppErrorSurfaceCounts[];
    failedRequests?: FailedRequestRecord[];
    controls?: ControlBox[][];
    stepError?: string;
    leaveError?: string;
    cleanupError?: string;
    settleWindowMs?: number;
    auditMs?: number;
  } = {},
) {
  const calls: string[] = [];
  let clock = 0;
  const surfaces = [...(options.surfaces ?? [])];
  const controls = [...(options.controls ?? [])];
  const ports: ScreenAttemptPorts<{ findings: [] }> = {
    capture: async (photo) => {
      calls.push('capture');
      if (options.stepError) throw new Error(options.stepError);
      await photo();
      calls.push('after-photo');
    },
    readSurfaces: async () => {
      calls.push('surfaces');
      return surfaces.shift() ?? {};
    },
    screenshot: async () => {
      calls.push('screenshot');
    },
    readControls: async () => {
      calls.push('controls');
      return controls.shift() ?? [box('Send', 100)];
    },
    audit: async () => {
      calls.push('audit');
      clock += options.auditMs ?? 0;
      return { findings: [] };
    },
    afterAudit: async () => {
      calls.push('after-audit');
    },
    fallbackScreenshot: async () => {
      calls.push('fallback');
    },
    leavePage: async () => {
      calls.push('leave-page');
      if (options.leaveError) throw new Error(options.leaveError);
    },
    cleanup: async () => {
      calls.push('cleanup');
      if (options.cleanupError) throw new Error(options.cleanupError);
    },
    now: () => clock,
    wait: async (ms) => {
      calls.push(`wait ${ms}`);
      clock += ms;
    },
    settleWindowMs: options.settleWindowMs ?? 0,
    evidence: () => ({
      failedRequests: options.failedRequests ?? [],
      omitted: 0,
      consoleErrors: ['TypeError: Failed to fetch dynamically imported module'],
    }),
  };
  return { ports, calls };
}

describe('one attempt', () => {
  it('reads again as soon as the audit ends unless a settle window is set', async () => {
    const byDefault = fakePorts({ auditMs: 300 });
    const outcome = await attemptScreen(byDefault.ports);
    expect(byDefault.calls.some((call) => call.startsWith('wait'))).toBe(false);
    if (outcome.ok) expect(outcome.controlMovement.windowMs).toBe(300);
    const widened = fakePorts({ auditMs: 300, settleWindowMs: 1000 });
    const widenedOutcome = await attemptScreen(widened.ports);
    expect(widened.calls).toContain('wait 700');
    if (widenedOutcome.ok)
      expect(widenedOutcome.controlMovement.windowMs).toBe(1000);
  });

  it('accepts a settle window only from the environment, bounded', () => {
    expect(readSettleWindow({})).toBe(0);
    expect(readSettleWindow({ STATION_E2E_GALLERY_SETTLE_WINDOW_MS: '' })).toBe(
      0,
    );
    expect(
      readSettleWindow({ STATION_E2E_GALLERY_SETTLE_WINDOW_MS: '1000' }),
    ).toBe(1000);
    expect(MAX_SETTLE_WINDOW_MS).toBe(5000);
    for (const bad of ['0', '-5', '1.5', '5001', 'soon'])
      expect(
        () => readSettleWindow({ STATION_E2E_GALLERY_SETTLE_WINDOW_MS: bad }),
        bad,
      ).toThrow(/integer from 1 to 5000/);
  });

  it('checks for a surface before the photo and after the audit, then leaves the page and cleans up', async () => {
    const { ports, calls } = fakePorts();
    const outcome = await attemptScreen(ports);
    expect(outcome.ok).toBe(true);
    expect(calls).toEqual([
      'capture',
      'surfaces',
      'controls',
      'screenshot',
      'after-photo',
      'audit',
      'controls',
      'surfaces',
      'after-audit',
      'leave-page',
      'cleanup',
    ]);
    if (outcome.ok)
      expect(outcome.controlMovement).toEqual({
        compared: 1,
        moved: 0,
        largest: null,
        windowMs: 0,
      });
  });

  it('does not photograph or audit a surface that is there before the photo', async () => {
    const { ports, calls } = fakePorts({
      surfaces: [row],
      failedRequests: [chunkFailure],
    });
    const outcome = await attemptScreen(ports);
    expect(outcome).toMatchObject({
      ok: false,
      photoTaken: false,
      message:
        'app-error-surface: lazy-boundary-row; failed chunk requests: /assets/CoreUpdateLaunchCheck-<hash>.js',
      appError: { phase: 'before capture' },
    });
    expect(calls).not.toContain('screenshot');
    expect(calls).not.toContain('audit');
    // The failed state is photographed before the page is left.
    expect(calls.slice(-3)).toEqual(['fallback', 'leave-page', 'cleanup']);
  });

  it('cleans up even when the page cannot be left', async () => {
    const { ports, calls } = fakePorts({ leaveError: 'page crashed' });
    await expect(attemptScreen(ports)).rejects.toThrow('page crashed');
    expect(calls.at(-1)).toBe('cleanup');
  });

  it('fails a screen whose cleanup fails, and keeps what went wrong before it', async () => {
    const { ports, calls } = fakePorts({ cleanupError: 'room still there' });
    expect(await attemptScreen(ports)).toEqual({
      ok: false,
      message: 'cleanup failed: room still there',
      appError: null,
      photoTaken: true,
      cleanupError: 'cleanup failed: room still there',
    });
    expect(calls.slice(-2)).toEqual(['leave-page', 'cleanup']);
    const both = fakePorts({
      stepError: 'no Send button',
      cleanupError: 'room still there',
    });
    expect(await attemptScreen(both.ports)).toMatchObject({
      ok: false,
      message: 'no Send button',
      cleanupError: 'cleanup failed: room still there',
    });
  });

  it('fails a surface that appeared after the photo and keeps the photo', async () => {
    const { ports, calls } = fakePorts({
      surfaces: [{}, row],
      failedRequests: [chunkFailure],
      controls: [[box('Send', 100)], [box('Retry', 0), box('Send', 180)]],
    });
    const outcome = await attemptScreen(ports);
    expect(outcome).toMatchObject({
      ok: false,
      photoTaken: true,
      appError: {
        phase: 'after capture',
        controlsAfterPhoto: { changed: true, added: ['Retry'] },
        controlMovement: { moved: 1, largest: { control: 'Send', dy: 80 } },
      },
    });
    expect(calls).toContain('audit');
    expect(calls).not.toContain('after-audit');
    // The real photo stays; the viewport-only fallback would overwrite it.
    expect(calls).not.toContain('fallback');
  });

  it('names a step failure by the surface on the page, and an ordinary one by its error', async () => {
    const withSurface = await attemptScreen(
      fakePorts({ surfaces: [row], stepError: 'locator timeout' }).ports,
    );
    expect(withSurface).toMatchObject({
      ok: false,
      message: 'app-error-surface: lazy-boundary-row; no failed chunk request',
      appError: { phase: 'during capture', stepError: 'locator timeout' },
    });
    const ordinary = await attemptScreen(
      fakePorts({ stepError: 'expect(locator).toBeVisible() failed' }).ports,
    );
    expect(ordinary).toMatchObject({
      ok: false,
      appError: null,
      message: 'expect(locator).toBeVisible() failed',
    });
  });
});

type Outcome = AttemptOutcome<{ findings: [] }>;
const passed: Outcome = {
  ok: true,
  audit: { findings: [] },
  atPhoto: [],
  controlsAfterPhoto: { changed: false, added: [], removed: [], omitted: 0 },
  controlMovement: { compared: 0, moved: 0, largest: null },
};
const surfaceFailure = (
  failedRequests: FailedRequestRecord[],
): Extract<Outcome, { ok: false }> => ({
  ok: false,
  message: 'identity',
  appError: {
    surfaces: row,
    phase: 'before capture',
    failedRequests,
    failedRequestsOmitted: 0,
    consoleErrors: [],
  },
  photoTaken: false,
});
const ordinaryFailure: Outcome = {
  ok: false,
  message: 'expect(locator).toBeVisible() failed',
  appError: null,
  photoTaken: false,
};

async function run(
  outcomes: Array<Outcome | Error>,
  budget = createRetryBudget(),
) {
  const attempts: number[] = [];
  const logs: string[] = [];
  const result = await captureScreen(
    'home',
    async (n) => {
      attempts.push(n);
      const next = outcomes.shift() as Outcome | Error;
      if (next instanceof Error) throw next;
      return next;
    },
    budget,
    {
      keepFirstImage: () => 'transients/home.attempt-1.png',
      log: (line) => logs.push(line),
    },
  );
  return { result, attempts, logs };
}

describe('the second capture', () => {
  it('captures again once when the live page lost a chunk download, and records a transient', async () => {
    const { result, attempts, logs } = await run([
      surfaceFailure([chunkFailure]),
      passed,
    ]);
    expect(attempts).toEqual([1, 2]);
    expect(result.final.ok).toBe(true);
    expect(result.record).toMatchObject({
      second: 'passed',
      firstFile: 'transients/home.attempt-1.png',
      identity:
        'app-error-surface: lazy-boundary-row; failed chunk requests: /assets/CoreUpdateLaunchCheck-<hash>.js',
    });
    expect(logs[0]).toMatch(
      /^::warning title=Gallery transient app error::home /,
    );
  });

  it('fails a second time like the first, never a third', async () => {
    const { result, attempts } = await run([
      surfaceFailure([chunkFailure]),
      surfaceFailure([chunkFailure]),
    ]);
    expect(attempts).toEqual([1, 2]);
    expect(result.final.ok).toBe(false);
    expect(result.record?.second).toBe('app-error-surface');
  });

  it('does not capture again a surface without a failed chunk request (a render error), or an ordinary failure', async () => {
    for (const first of [
      surfaceFailure([]),
      surfaceFailure([{ ...chunkFailure, document: 'previous' }]),
      surfaceFailure([{ ...chunkFailure, resourceType: 'fetch' }]),
      // A cross-origin script is not one of the app's chunks.
      surfaceFailure([
        { ...chunkFailure, path: 'cdn.invalid/assets/x.js', appAsset: false },
      ]),
      ordinaryFailure,
    ]) {
      const { result, attempts } = await run([first, passed]);
      expect(attempts).toEqual([1]);
      expect(result.final.ok).toBe(false);
      expect(result.record).toBeNull();
    }
  });

  it(`stops after ${MAX_SECOND_CAPTURES} second captures in a run and says so once`, async () => {
    expect(MAX_SECOND_CAPTURES).toBe(5);
    const budget = createRetryBudget();
    const logs: string[] = [];
    for (let screen = 0; screen < 7; screen++) {
      const outcome = await run(
        [surfaceFailure([chunkFailure]), passed],
        budget,
      );
      logs.push(
        ...outcome.logs.filter((line) => !line.startsWith('::warning')),
      );
      expect(outcome.attempts, `screen ${screen}`).toEqual(
        screen < 5 ? [1, 2] : [1],
      );
      if (screen >= 5) {
        expect(outcome.result.final.ok).toBe(false);
        expect(outcome.result.record?.second).toBe('budget-exhausted');
      }
    }
    expect(logs).toEqual([
      'Gallery second captures exhausted (5 this run); home and any later app error surface fail without one.',
    ]);
  });

  it('fails the one screen with both errors when the second capture throws, and lets the capture go on', async () => {
    const { result } = await run([
      surfaceFailure([chunkFailure]),
      new Error('cleanup: expected 0 rooms, received 1\nCall log: ...'),
    ]);
    expect(result.final.ok).toBe(false);
    expect(result.record?.second).toBe('threw');
    expect(result.errorLines).toEqual([
      'app-error-surface: lazy-boundary-row; failed chunk requests: /assets/CoreUpdateLaunchCheck-<hash>.js',
      'second capture threw: cleanup: expected 0 rooms, received 1',
    ]);
  });

  it('reports a failed cleanup after the failure before it, and does not capture that screen again', async () => {
    const { result, attempts } = await run([
      {
        ...surfaceFailure([chunkFailure]),
        cleanupError: 'cleanup failed: room still there',
      },
      passed,
    ]);
    expect(attempts).toEqual([1]);
    expect(result.final.ok).toBe(false);
    expect(result.errorLines).toEqual([
      'identity',
      'cleanup failed: room still there',
    ]);
  });

  it('lets a first attempt that throws propagate: its page could not be left', async () => {
    await expect(run([new Error('page crashed')])).rejects.toThrow(
      'page crashed',
    );
  });
});

describe("a screen that comes up without one of Station's own files", () => {
  const file = {
    path: '/assets/HeaderBreadcrumb-DDGWUae_.js',
    error: 'net::ERR_ABORTED',
  };
  /** Runs one screen whose attempts lose these files. */
  const run = async (
    losses: Array<(typeof file)[]>,
    budget = createRetryBudget(MAX_LOST_FILE_CAPTURES),
  ) => {
    const log: string[] = [];
    let attempts = 0;
    const result = await captureScreen(
      'room',
      async (n) => {
        attempts++;
        const { ports } = fakePorts();
        const evidence = ports.evidence();
        return attemptScreen({
          ...ports,
          evidence: () => ({ ...evidence, lostOwnFiles: losses[n - 1] ?? [] }),
        });
      },
      createRetryBudget(),
      { keepFirstImage: () => 'transients/room.png', log: (l) => log.push(l) },
      budget,
    );
    const audit = result.final.ok
      ? withLostFiles<{ findings: { identity: string; detail: string }[] }>(
          result.final.audit,
          result as never,
        )
      : null;
    return {
      result,
      attempts,
      log,
      findings: audit?.findings.map(({ identity }) => identity),
      details: audit?.findings.map(({ detail }) => detail),
    };
  };
  const style = { path: '/assets/index-abcdefgh.css', error: 'HTTP 404' };

  it('is captured once more, and passes with a note when the file comes', async () => {
    const { result, attempts, log, findings } = await run([[file], []]);
    expect(attempts).toBe(2);
    expect(result.final.ok).toBe(true);
    expect(findings).toEqual([]);
    expect(result.record).toBeNull();
    expect(result.lostFiles).toEqual({
      screen: 'room',
      files: [file],
      secondFiles: [],
      firstFile: 'transients/room.png',
      second: 'passed',
    });
    expect(log).toEqual([
      "::warning title=Gallery lost one of Station's files::room came up without HeaderBreadcrumb-<hash>.js (net::ERR_ABORTED); fine on the second capture",
    ]);
  });

  it('has a finding with the name when the file is lost again', async () => {
    const { result, attempts, findings } = await run([[file], [file]]);
    expect(attempts).toBe(2);
    expect(result.final.ok).toBe(true);
    expect(result.lostFiles?.second).toBe('lost-again');
    expect(findings).toEqual(['lost-file:/assets/HeaderBreadcrumb-<hash>.js']);
  });

  it('reports another file that only the second capture lost, and not the first', async () => {
    const { result, findings, details, log } = await run([[file], [style]]);
    expect(result.lostFiles).toMatchObject({
      files: [file],
      secondFiles: [style],
      second: 'lost-other',
    });
    expect(findings).toEqual(['lost-file:/assets/index-<hash>.css']);
    expect(details).toEqual([
      "one of Station's own files did not load, on the second capture alone (HTTP 404)",
    ]);
    expect(log[0]).toContain(
      'came up without HeaderBreadcrumb-<hash>.js (net::ERR_ABORTED); lost only on the second capture: index-<hash>.css (HTTP 404)',
    );
    expect(log[0]).not.toContain('both captures');
  });

  it('tells a file lost twice from one lost the second time alone', async () => {
    const { result, findings, details, log } = await run([
      [file],
      [file, style],
    ]);
    expect(result.lostFiles).toMatchObject({
      files: [file],
      secondFiles: [file, style],
      second: 'lost-again',
    });
    expect(findings).toEqual([
      'lost-file:/assets/HeaderBreadcrumb-<hash>.js',
      'lost-file:/assets/index-<hash>.css',
    ]);
    expect(details).toEqual([
      "one of Station's own files did not load, on both captures (net::ERR_ABORTED)",
      "one of Station's own files did not load, on the second capture alone (HTTP 404)",
    ]);
    expect(log[0]).toContain(
      'lost on both captures: HeaderBreadcrumb-<hash>.js (net::ERR_ABORTED); lost only on the second capture: index-<hash>.css (HTTP 404)',
    );
  });

  it('compares exact files, not names without their hash', async () => {
    const twin = { ...file, path: '/assets/HeaderBreadcrumb-abcdefgh.js' };
    const other = await run([[file], [twin]]);
    expect(other.result.lostFiles?.second).toBe('lost-other');
    expect(other.details?.[0]).toContain('on the second capture alone');
    // Two files of one name are one finding, which says both.
    const both = await run([[file], [file, twin]]);
    expect(both.findings).toEqual([
      'lost-file:/assets/HeaderBreadcrumb-<hash>.js',
    ]);
    expect(both.details?.[0]).toContain(
      'on both captures (net::ERR_ABORTED); on the second capture alone (net::ERR_ABORTED)',
    );
  });

  /** An error surface with a lost chunk, then a screen that comes up. */
  const afterAppError = async (
    first: (typeof file)[],
    second: (typeof file)[],
  ) => {
    const log: string[] = [];
    const attempts: number[] = [];
    const result = await captureScreen(
      'room',
      async (n) => {
        attempts.push(n);
        const { ports } = fakePorts(
          n === 1 ? { surfaces: [row], failedRequests: [chunkFailure] } : {},
        );
        const evidence = ports.evidence();
        return attemptScreen({
          ...ports,
          evidence: () => ({
            ...evidence,
            lostOwnFiles: n === 1 ? first : second,
          }),
        });
      },
      createRetryBudget(),
      { keepFirstImage: () => 'transients/room.png', log: (l) => log.push(l) },
    );
    if (!result.final.ok) throw new Error('the second capture came up');
    const { findings } = withLostFiles<{ findings: { identity: string }[] }>(
      result.final.audit,
      result as never,
    );
    return {
      result,
      attempts,
      log,
      findings: findings.map(({ identity }) => identity),
    };
  };

  it('reports a file still lost after an app error, and takes no third capture', async () => {
    const { result, attempts, log, findings } = await afterAppError(
      [file],
      [file],
    );
    expect(attempts).toEqual([1, 2]);
    expect(result.record?.second).toBe('passed');
    expect(result.lostFiles).toEqual({
      screen: 'room',
      files: [file],
      secondFiles: [file],
      firstFile: 'transients/room.png',
      second: 'lost-again',
    });
    expect(findings).toEqual(['lost-file:/assets/HeaderBreadcrumb-<hash>.js']);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(
      /^::warning title=Gallery lost one of Station's files::room came up on its second capture after app-error-surface: /,
    );
    expect(log[0]).toContain('lost on both captures: HeaderBreadcrumb');
  });

  it('reports another file lost after an app error, and none when all came', async () => {
    const other = await afterAppError([file], [style]);
    expect(other.attempts).toEqual([1, 2]);
    expect(other.result.lostFiles?.second).toBe('lost-other');
    expect(other.findings).toEqual(['lost-file:/assets/index-<hash>.css']);
    const whole = await afterAppError([file], []);
    expect(whole.result.lostFiles).toBeUndefined();
    expect(whole.findings).toEqual([]);
    expect(whole.log[0]).toMatch(
      /^::warning title=Gallery transient app error::/,
    );
  });

  it('is not counted as passed in the line on app errors', async () => {
    const short = (await afterAppError([file], [file])).result;
    const whole = (await afterAppError([file], [])).result;
    const records = [
      { ...whole.record!, screen: 'home' },
      { ...short.record!, screen: 'room' },
      { screen: 'task', second: 'app-error-surface' as const },
      { screen: 'chat', second: 'budget-exhausted' as const },
    ];
    expect(appErrorSummary(records, [short.lostFiles!])).toBe(
      "Gallery app error surfaces with a failed chunk request: 4 screen(s); 1 passed a second capture (transient), 1 came up on it without one of Station's own files (a finding), 1 failed it, 1 not captured again (budget of 5).",
    );
    expect(appErrorSummary([], [short.lostFiles!])).toBeNull();
  });

  it('is captured once when nothing was lost', async () => {
    const { result, attempts, log } = await run([[]]);
    expect(attempts).toBe(1);
    expect(result.lostFiles).toBeUndefined();
    expect(log).toEqual([]);
  });

  it('keeps the first capture, with a note, once the limit is used up', async () => {
    const budget = createRetryBudget(1);
    await run([[file], []], budget);
    const { result, attempts, findings, log } = await run([[file]], budget);
    expect(attempts).toBe(1);
    expect(result.final.ok).toBe(true);
    expect(result.lostFiles?.second).toBe('budget-exhausted');
    expect(findings).toEqual([]);
    expect(log[0]).toContain('not captured again (1 this run)');
  });
});

describe('every screen of a run', () => {
  /** Screens whose first attempt fails on a lost chunk download. */
  async function runScreens(
    screens: Array<{
      name: string;
      afterAudit?: (page: string) => Promise<void>;
    }>,
    options: {
      firstFails?: boolean;
      cleanupFails?: string;
      pageStuck?: string;
      hangs?: { screen: string; at: 'capture' | 'leavePage' | 'cleanup' };
    } = {},
  ) {
    const events: string[] = [];
    const results = new Map<
      string,
      Awaited<ReturnType<typeof captureScreen>>
    >();
    const hang = async (screen: string, at: string) => {
      if (options.hangs?.screen === screen && options.hangs.at === at)
        await new Promise(() => {});
    };
    const run = captureScreens('the-page', screens, {
      failedRequests: { reset: () => {} },
      ...(options.hangs ? { attemptLimitMs: 50 } : {}),
      ports: (screen, attempt) => {
        const fail = options.firstFails && attempt === 1;
        const { ports } = fakePorts({
          surfaces: fail ? [row] : [],
          failedRequests: fail ? [chunkFailure] : [],
        });
        const { afterAudit: _ignored, ...rest } = ports;
        return {
          ...rest,
          capture: async (photo) => {
            events.push(`${screen.name} attempt ${attempt}`);
            await hang(screen.name, 'capture');
            await photo();
          },
          leavePage: async () => {
            if (options.pageStuck === screen.name)
              throw new Error('page crashed');
            await hang(screen.name, 'leavePage');
          },
          cleanup: async () => {
            if (options.cleanupFails === screen.name)
              throw new Error('room still there');
            await hang(screen.name, 'cleanup');
          },
        };
      },
      keepFirstImage: (screen) => `transients/${screen.name}.attempt-1.png`,
      log: (line) => events.push(line),
      screenStarted: (screen) => events.push(`start ${screen.name}`),
      screenCaptured: (screen, result) => results.set(screen.name, result),
      screenFinished: (screen) => events.push(`finish ${screen.name}`),
    });
    return { run, events, results };
  }

  it(`shares one budget of ${MAX_SECOND_CAPTURES} second captures across the run`, async () => {
    const screens = Array.from({ length: 7 }, (_, index) => ({
      name: `screen-${index}`,
    }));
    const { run, results } = await runScreens(screens, { firstFails: true });
    await run;
    expect(
      screens.map(({ name }) => results.get(name)?.record?.second),
    ).toEqual([
      'passed',
      'passed',
      'passed',
      'passed',
      'passed',
      'budget-exhausted',
      'budget-exhausted',
    ]);
  });

  it("runs each screen's own afterAudit with the page, and fails the screen when it throws", async () => {
    const seen: string[] = [];
    const { run, results } = await runScreens([
      {
        name: 'checked',
        afterAudit: async (page) => {
          seen.push(page);
        },
      },
      { name: 'plain' },
      {
        name: 'broken',
        afterAudit: async () => {
          throw new Error('recovery did not happen');
        },
      },
    ]);
    await run;
    expect(seen).toEqual(['the-page']);
    expect(results.get('checked')?.final.ok).toBe(true);
    expect(results.get('plain')?.final.ok).toBe(true);
    expect(results.get('broken')?.final).toMatchObject({
      ok: false,
      message: 'recovery did not happen',
    });
  });

  it('keeps every other result when one cleanup fails', async () => {
    const { run, events, results } = await runScreens(
      [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
      { cleanupFails: 'b' },
    );
    await run;
    expect([...results].map(([name, { final }]) => [name, final.ok])).toEqual([
      ['a', true],
      ['b', false],
      ['c', true],
    ]);
    expect(results.get('b')?.errorLines).toEqual([
      'cleanup failed: room still there',
    ]);
    expect(events.at(-1)).toBe('finish c');
  });

  it('ends the run red, naming the screen whose cleanup failed', async () => {
    const names = ['a', 'b', 'c'];
    const verdict = async (cleanupFails?: string) => {
      const { run, results } = await runScreens(
        names.map((name) => ({ name })),
        { cleanupFails },
      );
      await run;
      const logged: string[] = [];
      const shots = [...results].map(([name, result]) => ({
        screen: { name },
        ...(result.final.ok
          ? { ok: true }
          : failedScreenFields(result, ['a console line'])),
      }));
      return {
        logged,
        end: () =>
          requireEveryScreen(shots, names.length, (line) => logged.push(line)),
      };
    };
    const red = await verdict('b');
    expect(red.end).toThrow(
      '2 of 3 did; failed: b: cleanup failed: room still there',
    );
    expect(red.logged).toEqual(['b: cleanup failed: room still there']);
    const green = await verdict();
    expect(green.end).not.toThrow();
    expect(green.logged).toEqual([]);
  });

  it('names the app files a failed screen did not get, with no error surface', async () => {
    const { ports } = fakePorts({ failedRequests: [chunkFailure] });
    const outcome = await attemptScreen({
      ...ports,
      capture: async () => {
        throw new Error('three icons are empty');
      },
    });
    const lost = `${chunkFailure.path} ${chunkFailure.errorText}`;
    expect(outcome).toMatchObject({
      ok: false,
      message: 'three icons are empty',
      lostFiles: [lost],
    });
    expect(() =>
      requireEveryScreen(
        [
          {
            screen: { name: 'a' },
            ok: false,
            error: 'three icons are empty',
            lostFiles: [lost],
          },
        ],
        1,
        () => {},
      ),
    ).toThrow(`a: three icons are empty (did not load: ${lost})`);
  });

  it('ends the run red when a selected screen left no result', () => {
    expect(() =>
      requireEveryScreen([{ screen: { name: 'a' }, ok: true }], 2, () => {}),
    ).toThrow('1 of 2 did; failed: none recorded');
  });

  it.each([
    ['capture', 'being captured'],
    ['leavePage', 'leaving its page'],
    ['cleanup', 'running its cleanup'],
  ] as const)(
    'stops a screen that hangs in its %s, and names it',
    async (at, doing) => {
      const { run, events, results } = await runScreens(
        [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
        { hangs: { screen: 'b', at } },
      );
      await expect(run).rejects.toThrow(
        `Gallery screen "b" was still ${doing} after 0.05 s`,
      );
      expect([...results.keys()]).toEqual(['a']);
      expect(events.at(-1)).toBe('finish b');
    },
  );

  it('finishes a screen whose page cannot be left, and stops there', async () => {
    const { run, events } = await runScreens(
      [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
      { pageStuck: 'b' },
    );
    await expect(run).rejects.toThrow('page crashed');
    expect(events).toEqual([
      'start a',
      'a attempt 1',
      'finish a',
      'start b',
      'b attempt 1',
      'finish b',
    ]);
  });
});
