/**
 * #6862: the script a job runs before its agent, so a quiet run uses no
 * tokens. The exit code is the whole contract (`SCHEDULER_CHECK_EXIT`): 0
 * runs the agent, 42 means nothing to do, and anything else is a failed run,
 * so a broken script is never mistaken for a quiet one.
 *
 * The script runs on Station's computer as Station's account. Who may set or
 * start one is decided at the scheduler routes (`mayRunCommandsOnHost`).
 *
 * Not on Windows: there the command runs through the Job guard, whose control
 * channel is the pipe this would have to close, and nothing here has been
 * run on it. {@link checkScriptsSupported} says so to the routes and the UI.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { statSync } from 'node:fs';
import {
  checkTimeLimitText,
  SCHEDULER_CHECK_EXIT,
  SCHEDULER_CHECK_LIMITS,
  type SchedulerCheckRecord,
  type SchedulerJobCheck,
} from '@kontourai/station-contracts/scheduler';
import { childProcessEnvironment } from '../../utils/child-process-environment.js';
import { errorMessage } from '../../utils/error-message.js';
import { registerDetachedOwnedChild } from '../infra/process-utils.js';
import {
  signalName,
  spawnCommandProcess,
} from '../terminal/command-process.js';

/** The `checkScriptsEnabled` row in Settings. */
export const CHECK_SCRIPTS_SETTINGS_PATH =
  '/settings?view=agent-runs&highlight=check-scripts';

export function checkScriptsSupported(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform !== 'win32';
}

/** Why a job with a check script is held: it neither runs nor is dropped. */
export type CheckScriptHold = 'unsupported' | 'setting-off' | 'needs-review';

const HOLD_WORDS: Record<CheckScriptHold, string> = {
  unsupported: 'Check scripts are not available on a Windows Station.',
  'setting-off':
    'The Check scripts setting is off. Turn it on in Settings → General → Agent runs.',
  'needs-review':
    'This automation was imported with a check script. Review the script in Edit and save it to run this automation.',
};

export class CheckScriptHeldError extends Error {
  constructor(readonly hold: CheckScriptHold) {
    super(HOLD_WORDS[hold]);
    this.name = 'CheckScriptHeldError';
  }
}

export type CheckScriptResult = Readonly<{
  record: SchedulerCheckRecord;
  /** Why the run failed, for the run row; present only on a failure. */
  error?: string;
}>;

/** The script did not start, because check scripts may not run now. */
export type CheckScriptNotRun = Readonly<{ held: CheckScriptHold }>;

/** A check that never started, as a failed run records it. */
export function checkNotStarted(error: unknown): CheckScriptResult {
  return {
    record: { outcome: 'failed', reason: 'could-not-start', durationSecs: 0 },
    error: `The check script could not start: ${errorMessage(error)}`,
  };
}

/**
 * Runs `check` in `cwd` until it and every process it started have ended, or
 * its time or output runs out, or `signal` aborts. The time limit covers the
 * ending too. `held` is asked again right before the script starts. The
 * script's output is only counted, never stored: it can hold credentials,
 * and the run row is read by people who could not run the script.
 */
export async function runCheckScript(
  check: SchedulerJobCheck,
  cwd: string,
  options: {
    signal?: AbortSignal;
    held?: () => CheckScriptHold | undefined;
  } = {},
): Promise<CheckScriptResult | CheckScriptNotRun> {
  const { signal } = options;
  const startedAt = performance.now();
  const failed = (
    reason: NonNullable<SchedulerCheckRecord['reason']>,
    error: string,
    exitCode?: number,
  ): CheckScriptResult => ({
    record: {
      outcome: 'failed',
      reason,
      ...(exitCode === undefined ? {} : { exitCode }),
      durationSecs: (performance.now() - startedAt) / 1000,
    },
    error,
  });
  if (signal?.aborted)
    return failed('stopped', 'Station stopped before the check script ran.');
  // Named here, because a missing folder otherwise reads as a missing shell.
  if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory())
    return checkNotStarted(
      new Error("the automation's folder does not exist."),
    );
  if (!checkScriptsSupported()) return { held: 'unsupported' };
  let heldNow: CheckScriptHold | undefined;
  let running: Awaited<ReturnType<typeof spawnCommandProcess>>;
  try {
    running = await spawnCommandProcess(
      {
        command: '/bin/sh',
        args: ['-c', check.script],
        cwd,
        env: childProcessEnvironment(),
        outputCapBytes: SCHEDULER_CHECK_LIMITS.maxOutputBytes,
        ownDescendants: true,
      },
      (command, args, spawnOptions) => {
        heldNow = options.held?.();
        if (heldNow) throw new CheckScriptHeldError(heldNow);
        const child = nodeSpawn(command, [...args], {
          ...spawnOptions,
          windowsHide: true,
        });
        // Nobody answers a prompt: a script that reads gets end of file.
        child.stdin?.on('error', () => {});
        child.stdin?.end();
        // If Station dies first, the next start ends what the script left.
        registerDetachedOwnedChild(child, 'scheduled check script');
        return child;
      },
    );
  } catch (error) {
    if (heldNow) return { held: heldNow };
    return checkNotStarted(error);
  }
  type Exit = Parameters<Parameters<typeof running.onExit>[0]>[0];
  const state: { stopped?: 'timeout' | 'stopped'; exit?: Exit } = {};
  let ending!: () => void;
  const ended = new Promise<void>((resolve) => {
    ending = resolve;
  });
  running.onExit((event) => {
    state.exit = event;
    ending();
  });
  const stop = (reason: 'timeout' | 'stopped') => {
    state.stopped ??= reason;
    ending();
  };
  const onAbort = () => stop('stopped');
  const timer = setTimeout(
    () => stop('timeout'),
    (check.timeoutSecs ?? SCHEDULER_CHECK_LIMITS.defaultTimeoutSecs) * 1000,
  );
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  try {
    // Its own exit starts the ending of whatever it left running, and a stop
    // starts it early. Either way `terminate` answers for all of it, within
    // its own deadline, so a process that refuses to die cannot hold the run.
    await ended;
    const survived = await running.terminate().then(
      () => false,
      () => true,
    );
    const left = survived ? ' A process it started may still be running.' : '';
    const { exit } = state;
    if (state.stopped === 'timeout')
      return failed(
        'timeout',
        `The check script was stopped after ${checkTimeLimitText(check.timeoutSecs)}.${left}`,
      );
    if (state.stopped)
      return failed(
        'stopped',
        `Station stopped while the check script was running.${left}`,
      );
    if (survived)
      return failed(
        'timeout',
        `The check script ended, but a process it started did not stop.`,
      );
    if (exit?.outputCapped)
      return failed(
        'output-limit',
        `The check script was stopped: it wrote more than ${SCHEDULER_CHECK_LIMITS.maxOutputBytes / 1024} KB.`,
      );
    if (!exit || exit.signal)
      return failed(
        'signal',
        `The check script was ended by ${signalName(exit?.signal) ?? 'a signal'}.`,
      );
    const durationSecs = (performance.now() - startedAt) / 1000;
    if (exit.exitCode === SCHEDULER_CHECK_EXIT.work)
      return { record: { outcome: 'work', exitCode: 0, durationSecs } };
    if (exit.exitCode === SCHEDULER_CHECK_EXIT.nothingToDo)
      return {
        record: {
          outcome: 'nothing-to-do',
          exitCode: exit.exitCode,
          durationSecs,
        },
      };
    return failed(
      'exit',
      `The check script failed with exit code ${exit.exitCode}.`,
      exit.exitCode,
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
