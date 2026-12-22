/**
 * #6862: the script a job runs before its agent, so a quiet run uses no
 * tokens. The exit code is the whole contract (`SCHEDULER_CHECK_EXIT`): 0
 * runs the agent, 42 means nothing to do, and anything else is a failed run,
 * so a broken script is never mistaken for a quiet one.
 *
 * The script runs on Station's computer as Station's account. Who may set one
 * is decided at the scheduler routes (`mayRunCommandsOnHost`).
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { statSync } from 'node:fs';
import {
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

export const CHECK_SCRIPTS_PREVIEW = {
  id: 'scheduled-check-scripts',
  label: 'Check scripts',
} as const;

export type CheckScriptResult = Readonly<{
  record: SchedulerCheckRecord;
  /** Why the run failed, for the run row; present only on a failure. */
  error?: string;
}>;

function shellCommand(script: string): { command: string; args: string[] } {
  return process.platform === 'win32'
    ? {
        command: process.env.comspec ?? process.env.ComSpec ?? 'cmd.exe',
        args: ['/d', '/s', '/c', `"${script}"`],
      }
    : { command: '/bin/sh', args: ['-c', script] };
}

/**
 * Runs `check` in `cwd` until it exits, its time or output runs out, or
 * `signal` aborts. Stopping it ends its whole process tree. The script's
 * output is only counted, never stored: it can hold credentials, and the run
 * row is read by people who could not run the script.
 */
export async function runCheckScript(
  check: SchedulerJobCheck,
  cwd: string,
  signal?: AbortSignal,
): Promise<CheckScriptResult> {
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
    return failed(
      'could-not-start',
      "The check script could not start: the automation's folder does not exist.",
    );
  let running: Awaited<ReturnType<typeof spawnCommandProcess>>;
  try {
    running = await spawnCommandProcess(
      {
        ...shellCommand(check.script),
        cwd,
        env: childProcessEnvironment(),
        outputCapBytes: SCHEDULER_CHECK_LIMITS.maxOutputBytes,
      },
      (command, args, options) => {
        const child = nodeSpawn(command, [...args], {
          ...options,
          windowsHide: true,
        });
        // Nobody answers a prompt: a script that reads gets end of file.
        child.stdin?.on('error', () => {});
        child.stdin?.end();
        // If Station dies first, the next start ends what the script left.
        if (options.detached)
          registerDetachedOwnedChild(child, 'scheduled check script');
        return child;
      },
    );
  } catch (error) {
    return failed(
      'could-not-start',
      `The check script could not start: ${errorMessage(error)}`,
    );
  }
  const timeoutSecs =
    check.timeoutSecs ?? SCHEDULER_CHECK_LIMITS.defaultTimeoutSecs;
  const stopped: { reason?: 'timeout' | 'stopped'; survived?: true } = {};
  let ended!: () => void;
  const stopFinished = new Promise<void>((resolve) => {
    ended = resolve;
  });
  const stop = (reason: 'timeout' | 'stopped') => {
    if (stopped.reason) return;
    stopped.reason = reason;
    void running
      .terminate()
      .catch(() => {
        stopped.survived = true;
      })
      .finally(ended);
  };
  const onAbort = () => stop('stopped');
  const timer = setTimeout(() => stop('timeout'), timeoutSecs * 1000);
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  try {
    // A process that refuses to die never reports an exit; the stop's own
    // deadline then decides the run.
    const exit = await Promise.race([
      new Promise<Parameters<Parameters<typeof running.onExit>[0]>[0]>(
        (resolve) => running.onExit(resolve),
      ),
      stopFinished.then(() => undefined),
    ]);
    if (stopped.reason) {
      await stopFinished;
      const tail = stopped.survived ? ' Part of it may still be running.' : '';
      return stopped.reason === 'timeout'
        ? failed(
            'timeout',
            `The check script was stopped after ${timeoutSecs} seconds.${tail}`,
          )
        : failed(
            'stopped',
            `Station stopped while the check script was running.${tail}`,
          );
    }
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
