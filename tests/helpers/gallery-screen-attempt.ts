import {
  APP_ERROR_SURFACE_EXEMPT_SCREENS,
  type AppErrorObservation,
  type AppErrorPhase,
  type AppErrorSurfaceCounts,
  AppErrorSurfaceFailure,
  type ControlBox,
  type ControlMovement,
  type ControlNameDiff,
  chunkLoadFailed,
  describeLostFile,
  diffControlNames,
  type FailedRequestRecord,
  failedScreenReason,
  formatAppErrorIdentity,
  hasAppErrorSurface,
  type LostOwnFile,
  lostAppFiles,
  measureControlMovement,
  withoutAssetHash,
} from './gallery-app-error-state';

/**
 * The Gallery's screens and their capture attempts, as a unit a test can
 * drive: the loop over screens and the run's second-capture budget
 * (`captureScreens`), the error-surface checks around the photo and the audit,
 * and whether a failed attempt earns a second capture.
 * `tests/screenshots.spec.ts` supplies the page operations as ports and keeps
 * every mechanic; this module carries no Playwright import, so its unit test
 * drives it with fakes and `gallery-app-error-state.browser.test.ts` drives it
 * against a real page.
 */
export interface ScreenAttemptPorts<Audit> {
  /**
   * The screen's own steps, from setup to the photo. Must call `photo` exactly
   * where the screenshot belongs; anything it does after `photo` returns
   * (a screen's post-shot diagnostic) still happens before the audit.
   */
  capture(photo: () => Promise<void>): Promise<void>;
  readSurfaces(): Promise<AppErrorSurfaceCounts>;
  /** The full-page photo. */
  screenshot(): Promise<void>;
  /** Visible controls with their boxes. */
  readControls(): Promise<ControlBox[]>;
  /** The product assertions; an audit that throws is the port's to record. */
  audit(): Promise<Audit>;
  /** Screen-specific checks once the audit has passed its surface check. */
  afterAudit(): Promise<void>;
  /** A viewport image of the failed state, used only when no photo was taken. */
  fallbackScreenshot(): Promise<void>;
  /**
   * Replaces the screen's page before `cleanup` takes away what it shows, so
   * the app cannot react to that and disturb the next screen.
   */
  leavePage(): Promise<void>;
  cleanup(): Promise<void>;
  /** Milliseconds on a monotonic clock, and a plain wait. */
  now(): number;
  wait(ms: number): Promise<void>;
  /**
   * The shortest time from the photo to the second read; 0, the default,
   * reads as soon as the audit ends (`readSettleWindow`).
   */
  settleWindowMs: number;
  /** This attempt's failed requests and console errors so far. */
  evidence(): {
    failedRequests: FailedRequestRecord[];
    omitted: number;
    consoleErrors: string[];
    /** Station's own files the page never got (`createFailedRequestLog`). */
    lostOwnFiles?: LostOwnFile[];
  };
}

export type AttemptOutcome<Audit> =
  | {
      ok: true;
      audit: Audit;
      atPhoto: ControlBox[];
      controlsAfterPhoto: ControlNameDiff;
      controlMovement: ControlMovement;
      /**
       * Station's own files this page never got. The screen came up without
       * them, so its photo may show less than a person would see.
       */
      lostOwnFiles?: LostOwnFile[];
    }
  | {
      ok: false;
      /** The thrown error, or the surface identity for a surface failure. */
      message: string;
      appError: AppErrorObservation | null;
      /** Whether the photo was taken (and is the file on disk). */
      photoTaken: boolean;
      /** Why the screen's cleanup failed, beside whatever else went wrong. */
      cleanupError?: string;
      /**
       * App files the page did not get, for a failure without a surface: an
       * icon that never came fails its check without saying why.
       */
      lostFiles?: string[];
      /** Station's own files this page never got, whatever failed. */
      lostOwnFiles?: LostOwnFile[];
    };

/**
 * The longest settle window `STATION_E2E_GALLERY_SETTLE_WINDOW_MS` may ask
 * for. Off by default: a 1 s pad measured about 1,010 ms on untouched screens,
 * roughly four minutes on a 242-screen capture, for report-only data.
 */
export const MAX_SETTLE_WINDOW_MS = 5000;

/**
 * The investigation-only settle window: 0 unless
 * `STATION_E2E_GALLERY_SETTLE_WINDOW_MS` asks for a positive integer up to
 * `MAX_SETTLE_WINDOW_MS`, which delays the second read (the after-audit surface
 * check and the control record) to at least that long after the photo.
 */
export function readSettleWindow(
  env: Record<string, string | undefined>,
): number {
  const raw = env.STATION_E2E_GALLERY_SETTLE_WINDOW_MS;
  if (raw === undefined || raw === '') return 0;
  if (!/^[1-9][0-9]*$/.test(raw) || Number(raw) > MAX_SETTLE_WINDOW_MS)
    throw new Error(
      `STATION_E2E_GALLERY_SETTLE_WINDOW_MS must be an integer from 1 to ${MAX_SETTLE_WINDOW_MS}.`,
    );
  return Number(raw);
}

/**
 * One attempt at a screen, then its page left and its cleanup run. A cleanup
 * that fails fails this screen: what it left behind can disturb later ones, so
 * the run must not pass, but their results are kept. A page that cannot be left
 * still throws, because no later screen could open in it.
 */
export async function attemptScreen<Audit>(
  ports: ScreenAttemptPorts<Audit>,
): Promise<AttemptOutcome<Audit>> {
  let outcome: AttemptOutcome<Audit>;
  let cleanupError: string | undefined;
  try {
    outcome = await attemptOnPage(ports);
  } finally {
    try {
      await ports.leavePage();
    } finally {
      try {
        await ports.cleanup();
      } catch (error) {
        cleanupError = `cleanup failed: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
  }
  if (cleanupError === undefined) return outcome;
  return outcome.ok
    ? {
        ok: false,
        message: cleanupError,
        appError: null,
        photoTaken: true,
        cleanupError,
        ...(outcome.lostOwnFiles ? { lostOwnFiles: outcome.lostOwnFiles } : {}),
      }
    : { ...outcome, cleanupError };
}

async function attemptOnPage<Audit>(
  ports: ScreenAttemptPorts<Audit>,
): Promise<AttemptOutcome<Audit>> {
  let photoTaken = false;
  let photoAt = 0;
  let atPhoto: ControlBox[] = [];
  const observe = (
    surfaces: AppErrorSurfaceCounts,
    phase: AppErrorPhase,
    extra: Partial<AppErrorObservation> = {},
  ): AppErrorObservation => {
    const { failedRequests, omitted, consoleErrors } = ports.evidence();
    return {
      surfaces,
      phase,
      failedRequests,
      failedRequestsOmitted: omitted,
      consoleErrors,
      ...extra,
    };
  };
  try {
    await ports.capture(async () => {
      // An error surface is not a state to photograph or audit.
      const before = await ports.readSurfaces();
      if (hasAppErrorSurface(before))
        throw new AppErrorSurfaceFailure(observe(before, 'before capture'));
      // Read as close to the photo as possible: the baseline for what moves.
      atPhoto = await ports.readControls();
      photoAt = ports.now();
      await ports.screenshot();
      photoTaken = true;
    });
    const audit = await ports.audit();
    // By default the second read follows the audit directly, so a change
    // that lands after the audit ends is not seen; an investigation can
    // widen the window (readSettleWindow).
    const elapsed = ports.now() - photoAt;
    if (elapsed < ports.settleWindowMs)
      await ports.wait(ports.settleWindowMs - elapsed);
    const atAudit = await ports.readControls();
    const windowMs = Math.round(ports.now() - photoAt);
    const controlsAfterPhoto = diffControlNames(
      atPhoto.map(({ label }) => label),
      atAudit.map(({ label }) => label),
    );
    const controlMovement = {
      ...measureControlMovement(atPhoto, atAudit),
      windowMs,
    };
    // A surface that appeared after the photo means the audit judged a page
    // that was never photographed (run 43704347024).
    const after = await ports.readSurfaces();
    if (hasAppErrorSurface(after))
      throw new AppErrorSurfaceFailure(
        observe(after, 'after capture', {
          controlsAfterPhoto,
          controlMovement,
        }),
      );
    await ports.afterAudit();
    const { lostOwnFiles = [] } = ports.evidence();
    return {
      ok: true,
      audit,
      atPhoto,
      controlsAfterPhoto,
      controlMovement,
      ...(lostOwnFiles.length > 0 ? { lostOwnFiles } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    let appError =
      error instanceof AppErrorSurfaceFailure ? error.observation : null;
    if (!appError) {
      // A step that threw with a surface on the page is named by it.
      try {
        const surfaces = await ports.readSurfaces();
        if (hasAppErrorSurface(surfaces))
          appError = observe(surfaces, 'during capture', {
            stepError: message.split('\n')[0],
          });
      } catch {
        /* nothing readable: an ordinary failure */
      }
    }
    // Keep the photo when one was taken; otherwise show what rendered.
    if (!photoTaken) await ports.fallbackScreenshot().catch(() => {});
    const { failedRequests, lostOwnFiles = [] } = ports.evidence();
    const lostFiles = appError ? [] : lostAppFiles(failedRequests);
    return {
      ok: false,
      message: appError ? formatAppErrorIdentity(appError) : message,
      appError,
      photoTaken,
      ...(lostFiles.length > 0 ? { lostFiles } : {}),
      ...(lostOwnFiles.length > 0 ? { lostOwnFiles } : {}),
    };
  }
}

/**
 * Second captures allowed per run. Measured: 7 certain and 3 probable of 312
 * finished runs between 2026-11-13 and 2026-11-15 met a transient, each on
 * one screen; five leaves room for that while a systemic break (every screen
 * failing) adds at most five captures, not 242.
 */
export const MAX_SECOND_CAPTURES = 5;

export function createRetryBudget(max = MAX_SECOND_CAPTURES) {
  let used = 0;
  let refused = 0;
  return {
    take() {
      if (used >= max) {
        refused++;
        return false;
      }
      used++;
      return true;
    },
    get used() {
      return used;
    },
    get refused() {
      return refused;
    },
    max,
  };
}
export type RetryBudget = ReturnType<typeof createRetryBudget>;

/**
 * Why a failed first attempt is not captured again, or null when it is. Only
 * a surface together with a failed app chunk request of the current document
 * is retried, once per screen, within the run's budget: a surface without one
 * is a render error or a chunk the server answered, and an ordinary failure
 * has no surface. The request alone proves nothing (healthy screens have had
 * aborted chunk requests), so a render error that coincides with one is
 * retried too.
 */
function secondCaptureRefusal(
  outcome: AttemptOutcome<unknown>,
  screen: string,
):
  | 'passed'
  | 'cleanup-failed'
  | 'no-surface'
  | 'exempt'
  | 'no-failed-chunk-request'
  | null {
  if (outcome.ok) return 'passed';
  // What the first attempt left behind would be in the second one's way.
  if (outcome.cleanupError !== undefined) return 'cleanup-failed';
  if (!outcome.appError) return 'no-surface';
  if (APP_ERROR_SURFACE_EXEMPT_SCREENS.has(screen)) return 'exempt';
  if (!chunkLoadFailed(outcome.appError)) return 'no-failed-chunk-request';
  return null;
}

export interface SecondCaptureRecord {
  screen: string;
  /** The first attempt's identity, as attribution would see it. */
  identity: string;
  first: AppErrorObservation;
  /** The first attempt's image, kept beside the gallery. */
  firstFile: string | null;
  /**
   * `passed`: a transient. `budget-exhausted`: not captured again. The rest
   * failed the screen.
   */
  second:
    | 'passed'
    | 'app-error-surface'
    | 'failed'
    | 'threw'
    | 'budget-exhausted';
}

/**
 * Second captures a run allows for screens that came up without one of
 * Station's own files. They have a budget of their own, so they never use up
 * the one that saves a screen from an error surface.
 */
export const MAX_LOST_FILE_CAPTURES = 5;

/** A screen that came up, on either capture, without one of Station's own files. */
export interface LostFileRecord {
  screen: string;
  /** What the first capture did not get. */
  files: LostOwnFile[];
  /** What the second capture did not get, when there was one. */
  secondFiles: LostOwnFile[];
  /** The first capture's image, kept beside the gallery. */
  firstFile: string | null;
  /**
   * `passed`: every file came the second time; a note, not a finding.
   * `lost-again`: a finding, and at least one file was lost on both captures.
   * `lost-other`: a finding, and every file was lost on the second capture
   * alone. `failed`: the second capture failed the screen.
   * `budget-exhausted`: not captured again; the first capture stands.
   */
  second:
    | 'passed'
    | 'lost-again'
    | 'lost-other'
    | 'failed'
    | 'budget-exhausted';
}

/**
 * The second capture's files, by whether the first lost the very same one.
 * Exact paths: two builds of one name are two files.
 */
function compareLosses(files: LostOwnFile[], secondFiles: LostOwnFile[]) {
  const before = new Set(files.map(({ path }) => path));
  return {
    again: secondFiles.filter(({ path }) => before.has(path)),
    only: secondFiles.filter(({ path }) => !before.has(path)),
  };
}

const lossNames = (files: LostOwnFile[]) =>
  files.map(describeLostFile).join(', ');

/** What a second capture that came up says about lost files. */
function lossOutcome(files: LostOwnFile[], secondFiles: LostOwnFile[]) {
  const { again, only } = compareLosses(files, secondFiles);
  return {
    second:
      again.length > 0
        ? ('lost-again' as const)
        : only.length > 0
          ? ('lost-other' as const)
          : ('passed' as const),
    text: [
      ...(again.length > 0
        ? [`lost on both captures: ${lossNames(again)}`]
        : []),
      ...(only.length > 0
        ? [`lost only on the second capture: ${lossNames(only)}`]
        : []),
    ].join('; '),
  };
}

export type ScreenResult<Audit> = {
  final: AttemptOutcome<Audit>;
  attempts: 1 | 2;
  /** Every error line for a failed screen, the first being its identity. */
  errorLines: string[];
  record: SecondCaptureRecord | null;
  lostFiles?: LostFileRecord;
};

/**
 * The audit with a finding for each of Station's own files that the final
 * photo lacks after a second capture, which `scripts/gallery-ui-findings.mjs`
 * judges like any other. It does not matter why there was a second capture:
 * there is no third, so nothing shows that the file would come. An audit that
 * could not run is left alone: it fails the screen already.
 */
export function withLostFiles<Audit extends object>(
  audit: Audit,
  result: Pick<ScreenResult<Audit>, 'final' | 'lostFiles'>,
): Audit {
  const { final, lostFiles } = result;
  if (
    !lostFiles ||
    !['lost-again', 'lost-other'].includes(lostFiles.second) ||
    !final.ok ||
    !('findings' in audit) ||
    !Array.isArray(audit.findings)
  )
    return audit;
  const { again, only } = compareLosses(lostFiles.files, lostFiles.secondFiles);
  // One finding for each name without its hash, as the allowlist knows it.
  const details = new Map<string, string[]>();
  const add = (files: LostOwnFile[], when: string) => {
    for (const { path, error } of files) {
      const identity = `lost-file:${withoutAssetHash(path)}`;
      details.set(identity, [
        ...(details.get(identity) ?? []),
        `${when} (${error})`,
      ]);
    }
  };
  add(again, 'on both captures');
  add(only, 'on the second capture alone');
  return {
    ...audit,
    findings: [
      ...audit.findings,
      ...[...details].map(([identity, when]) => ({
        identity,
        detail: `one of Station's own files did not load, ${when.join('; ')}`,
      })),
    ],
  };
}

/** A second capture that fails this one screen instead of throwing. */
async function secondAttempt<Audit>(
  attempt: (n: 2) => Promise<AttemptOutcome<Audit>>,
): Promise<{ second: AttemptOutcome<Audit>; threw: boolean }> {
  try {
    return { second: await attempt(2), threw: false };
  } catch (error) {
    return {
      threw: true,
      second: {
        ok: false,
        message: `second capture threw: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
        appError: null,
        photoTaken: false,
      },
    };
  }
}

const errorLinesOf = (outcome: AttemptOutcome<unknown>) => {
  if (outcome.ok) return [];
  const { message, cleanupError } = outcome;
  return cleanupError === undefined || cleanupError === message
    ? [message]
    : [message, cleanupError];
};

/** The first capture came up without one of Station's own files. */
async function captureAfterLoss<Audit>(
  screen: string,
  first: AttemptOutcome<Audit>,
  files: LostOwnFile[],
  attempt: (n: 1 | 2) => Promise<AttemptOutcome<Audit>>,
  budget: RetryBudget,
  hooks: { keepFirstImage(): string | null; log(line: string): void },
): Promise<ScreenResult<Audit>> {
  const names = lossNames(files);
  const note = (text: string) =>
    hooks.log(
      `::warning title=Gallery lost one of Station's files::${screen} came up without ${names}; ${text}`,
    );
  if (!budget.take()) {
    note(`not captured again (${budget.max} this run)`);
    return {
      final: first,
      attempts: 1,
      errorLines: [],
      record: null,
      lostFiles: {
        screen,
        files,
        secondFiles: [],
        firstFile: null,
        second: 'budget-exhausted',
      },
    };
  }
  const firstFile = hooks.keepFirstImage();
  const { second } = await secondAttempt(attempt);
  const secondFiles = second.lostOwnFiles ?? [];
  const loss = lossOutcome(files, secondFiles);
  note(
    [
      ...(second.ok ? [] : ['the second capture failed']),
      ...(loss.text ? [loss.text] : []),
      ...(second.ok && loss.text ? ['which is a finding'] : []),
    ].join('; ') || 'fine on the second capture',
  );
  return {
    final: second,
    attempts: 2,
    errorLines: errorLinesOf(second),
    record: null,
    lostFiles: {
      screen,
      files,
      secondFiles,
      firstFile,
      second: second.ok ? loss.second : 'failed',
    },
  };
}

/**
 * A screen's capture: the first attempt, and a second only when
 * `secondCaptureRefusal` allows it and the budget has room. A first attempt
 * that throws (its page could not be left, say) propagates. A second that
 * throws fails this one screen with both errors, so the capture goes on.
 */
export async function captureScreen<Audit>(
  screen: string,
  attempt: (n: 1 | 2) => Promise<AttemptOutcome<Audit>>,
  budget: RetryBudget,
  hooks: {
    /** Keeps the first attempt's image; returns its gallery path or null. */
    keepFirstImage(): string | null;
    log(line: string): void;
  },
  lostFileBudget: RetryBudget = createRetryBudget(MAX_LOST_FILE_CAPTURES),
): Promise<ScreenResult<Audit>> {
  const first = await attempt(1);
  if (first.ok && first.lostOwnFiles)
    return captureAfterLoss(
      screen,
      first,
      first.lostOwnFiles,
      attempt,
      lostFileBudget,
      hooks,
    );
  if (secondCaptureRefusal(first, screen) !== null || first.ok)
    return {
      final: first,
      attempts: 1,
      errorLines: errorLinesOf(first),
      record: null,
    };
  const appError = first.appError as AppErrorObservation;
  const identity = formatAppErrorIdentity(appError);
  if (!budget.take()) {
    if (budget.refused === 1)
      hooks.log(
        `Gallery second captures exhausted (${budget.max} this run); ${screen} and any later app error surface fail without one.`,
      );
    return {
      final: first,
      attempts: 1,
      errorLines: errorLinesOf(first),
      record: {
        screen,
        identity,
        first: appError,
        firstFile: null,
        second: 'budget-exhausted',
      },
    };
  }
  const firstFile = hooks.keepFirstImage();
  const { second, threw } = await secondAttempt(attempt);
  const record: SecondCaptureRecord = {
    screen,
    identity,
    first: appError,
    firstFile,
    second: second.ok
      ? 'passed'
      : threw
        ? 'threw'
        : second.appError
          ? 'app-error-surface'
          : 'failed',
  };
  // The surface is gone, but the photo that stands can still lack a file.
  const files = first.lostOwnFiles ?? [];
  const secondFiles = second.ok ? (second.lostOwnFiles ?? []) : [];
  const loss = lossOutcome(files, secondFiles);
  if (second.ok)
    hooks.log(
      loss.second === 'passed'
        ? `::warning title=Gallery transient app error::${screen} passed on its second capture after ${identity}`
        : `::warning title=Gallery lost one of Station's files::${screen} came up on its second capture after ${identity}; ${loss.text}; which is a finding`,
    );
  return {
    final: second,
    attempts: 2,
    // A second attempt that threw keeps the first attempt's identity first.
    errorLines: threw
      ? [identity, ...errorLinesOf(second)]
      : errorLinesOf(second),
    record,
    ...(loss.second === 'passed'
      ? {}
      : {
          lostFiles: {
            screen,
            files,
            secondFiles,
            firstFile,
            second: loss.second,
          },
        }),
  };
}

/**
 * A failed screen's fields in `capture.json`. The first line of `error` is
 * the failure's identity, which `scripts/gallery-ui-findings.mjs` reports as
 * `capture-failed` (no `uiAudit`, so no layout findings for that state) and
 * attribution compares; an app error surface's identity names its failed
 * chunk requests. The bounded console and page errors stay as the last line,
 * which attribution sets aside.
 */
export function failedScreenFields(
  result: ScreenResult<unknown>,
  browserErrors: readonly string[],
): {
  ok: false;
  error: string;
  appError?: AppErrorObservation;
  lostFiles?: string[];
} {
  const { final } = result;
  return {
    ok: false,
    error: [
      ...result.errorLines,
      ...(browserErrors.length
        ? [`Browser errors: ${JSON.stringify(browserErrors)}`]
        : []),
    ].join('\n'),
    ...(!final.ok && final.appError ? { appError: final.appError } : {}),
    ...(!final.ok && final.lostFiles ? { lostFiles: final.lostFiles } : {}),
  };
}

/**
 * The run's line on second captures after an app error surface, or null when
 * there was none. A screen whose surface went away but whose photo lacks one of
 * Station's own files came up; it did not pass.
 */
export function appErrorSummary(
  secondCaptures: readonly Pick<SecondCaptureRecord, 'screen' | 'second'>[],
  lostFileCaptures: readonly Pick<LostFileRecord, 'screen'>[],
): string | null {
  if (secondCaptures.length === 0) return null;
  const incomplete = new Set(lostFileCaptures.map(({ screen }) => screen));
  const count = (
    matches: (record: (typeof secondCaptures)[number]) => boolean,
  ) => secondCaptures.filter(matches).length;
  const cameUp = count(({ second }) => second === 'passed');
  const without = count(
    ({ screen, second }) => second === 'passed' && incomplete.has(screen),
  );
  const refused = count(({ second }) => second === 'budget-exhausted');
  return `Gallery app error surfaces with a failed chunk request: ${secondCaptures.length} screen(s); ${cameUp - without} passed a second capture (transient), ${without} came up on it without one of Station's own files (a finding), ${secondCaptures.length - cameUp - refused} failed it, ${refused} not captured again (budget of ${MAX_SECOND_CAPTURES}).`;
}

/**
 * The run's last word: red unless every selected screen was captured. It names
 * each failed screen, a lost lazy chunk as such (#5028), and counts screens
 * that left no result at all.
 */
export function requireEveryScreen(
  shots: readonly {
    screen: { name: string };
    ok: boolean;
    error?: string;
    appError?: AppErrorObservation;
    lostFiles?: string[];
  }[],
  selected: number,
  log: (line: string) => void,
): void {
  const reasons = shots
    .filter((shot) => !shot.ok)
    .map(
      (shot) =>
        failedScreenReason(
          shot.screen.name,
          shot.error ?? 'screen did not render',
          shot.appError,
        ) +
        (shot.lostFiles ? ` (did not load: ${shot.lostFiles.join(', ')})` : ''),
    );
  for (const reason of reasons) log(reason);
  const ok = shots.length - reasons.length;
  if (ok !== selected)
    throw new Error(
      `every selected gallery screen should render, but ${ok} of ${selected} did; failed: ${reasons.join('; ') || 'none recorded'}`,
    );
}

/**
 * How long one attempt at a screen may take, its page left and its cleanup
 * run. A full capture averages under 6 s a screen. Leaving a page and
 * `page.evaluate` have no limit of their own, and a full capture's test limit
 * is longer than the CI job's, which ends a stuck capture without a log.
 */
const SCREEN_ATTEMPT_LIMIT_MS = 180_000;

/**
 * `attemptScreen` within a limit. Past it, this throws and so stops the run:
 * nothing can be captured in a page that no longer answers. The error names the
 * screen and what it was doing.
 */
async function attemptWithinLimit<Audit>(
  screen: string,
  ports: ScreenAttemptPorts<Audit>,
  limitMs: number,
): Promise<AttemptOutcome<Audit>> {
  let doing = 'being captured';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `Gallery screen "${screen}" was still ${doing} after ${limitMs / 1000} s, so the capture stopped there.`,
          ),
        ),
      limitMs,
    );
  });
  try {
    return await Promise.race([
      attemptScreen({
        ...ports,
        leavePage: () => {
          doing = 'leaving its page';
          return ports.leavePage();
        },
        cleanup: () => {
          doing = 'running its cleanup';
          return ports.cleanup();
        },
      }),
      limit,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** What `captureScreens` needs of a screen. */
export interface CapturedScreen<P> {
  name: string;
  /**
   * Screen-specific checks after the audit has passed its surface check
   * (the `afterAudit` port).
   */
  afterAudit?: (page: P) => Promise<void>;
}

/**
 * Every selected screen, in order, under one second-capture budget for the
 * run. `ports` builds an attempt's page operations; the screen's own
 * `afterAudit` is added here, and the failed-request log is emptied before
 * each attempt. A first attempt that throws stops the capture, after
 * `screenFinished` has run for that screen; a failed cleanup does not throw.
 */
export async function captureScreens<P, S extends CapturedScreen<P>, Audit>(
  page: P,
  screens: readonly S[],
  options: {
    /**
     * The failed-request log the attempts' `evidence` reads. Emptied here
     * before every attempt: a record left from an earlier screen keeps its
     * `current` label and would earn another screen a second capture.
     */
    failedRequests: { reset(): void };
    ports(
      screen: S,
      attempt: 1 | 2,
    ): Omit<ScreenAttemptPorts<Audit>, 'afterAudit'>;
    /** `SCREEN_ATTEMPT_LIMIT_MS` unless a test shortens it. */
    attemptLimitMs?: number;
    keepFirstImage(screen: S): string | null;
    log(line: string): void;
    screenStarted(screen: S): void;
    /**
     * The screen's result, once its attempts are over; `result.record` is
     * its second-capture record, when it has one.
     */
    screenCaptured(screen: S, result: ScreenResult<Audit>): void;
    /** Runs for every started screen, whatever happened. */
    screenFinished(screen: S): void;
  },
): Promise<void> {
  const budget = createRetryBudget();
  const lostFileBudget = createRetryBudget(MAX_LOST_FILE_CAPTURES);
  for (const screen of screens) {
    options.screenStarted(screen);
    try {
      const result = await captureScreen(
        screen.name,
        (attempt) => {
          options.failedRequests.reset();
          return attemptWithinLimit(
            screen.name,
            {
              ...options.ports(screen, attempt),
              afterAudit: async () => {
                await screen.afterAudit?.(page);
              },
            },
            options.attemptLimitMs ?? SCREEN_ATTEMPT_LIMIT_MS,
          );
        },
        budget,
        {
          keepFirstImage: () => options.keepFirstImage(screen),
          log: options.log,
        },
        lostFileBudget,
      );
      options.screenCaptured(screen, result);
    } finally {
      options.screenFinished(screen);
    }
  }
}
