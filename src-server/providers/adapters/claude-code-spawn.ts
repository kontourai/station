import { type ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type {
  SpawnedProcess,
  SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk';
import {
  type ChildWorkloadNotice,
  type ChildWorkloadOutcome,
  childWorkloadOutcome,
  spawnChildWorkload,
  watchChildWorkloadNotices,
} from '@kontourai/station-shared/child-workload';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import {
  assertEngineAllowedByManagedPolicy,
  managedEngineBinaryPathLocked,
  managedEngineLaunch,
  managedEngineLaunchRefusal,
} from '../../security/managed-engine-limits.js';
import { terminateProcessTree } from '../../services/infra/process-utils.js';
import { WORKLOAD_SESSION_ENV } from '../../services/infra/workload-budget.js';
import {
  ClaudePermissionAsks,
  ClaudePermissionFrameTap,
  noteClaudeHostFrame,
} from './claude-permission-frames.js';

/** Characters of stderr kept for an exit error (the SDK's own bound). */
const STDERR_TAIL_LENGTH = 2048;
/** How long an exit waits for stderr to close (the SDK's own grace). */
const STDERR_DRAIN_GRACE_MS = 200;
/**
 * #6858: how long a stopped Claude may take to exit before it is killed. It
 * may be saving a refreshed login, which a kill would lose. With the kill
 * confirmation below this stays under the 5 s `station stop` allows Station.
 */
const TERMINATE_GRACE_MS = 3_000;
const KILL_CONFIRM_MS = 1_000;
/**
 * At shutdown Station stops engines in two steps (idle room Sessions, then the
 * rest). The first step has this long in all; an engine first asked to exit in
 * the second still gets {@link SHUTDOWN_LATE_GRACE_MS}. With an engine in each
 * step that ignores both the request and the kill, that is 4 s, which leaves
 * the last of those 5 s to the rest of the shutdown.
 */
export const SHUTDOWN_GRACE_MS = 2_000;
export const SHUTDOWN_LATE_GRACE_MS = 1_000;
export const SHUTDOWN_KILL_CONFIRM_MS = 500;
/** Delivered to `exit` listeners once stderr has drained. */
const EXIT_AFTER_STDERR_DRAINED = 'station-exit-after-stderr-drained';

type SpawnChild = (
  command: string,
  args: readonly string[],
  options: Parameters<typeof nodeSpawn>[2],
) => ChildProcess;

/** What one engine spawn launches. */
export interface ClaudeSpawnLaunch {
  command: string;
  args: readonly string[];
  cwd: string | undefined;
  env: Record<string, string | undefined>;
}

/**
 * #2494: rewrites a launch before it is spawned (a confinement provider
 * wrapping it in `sandbox-exec`). Whatever it returns is exactly what is
 * spawned; a throw fails the spawn.
 */
export type ClaudeSpawnWrap = (launch: ClaudeSpawnLaunch) => ClaudeSpawnLaunch;

/** The engine process of one Claude session and what Station reads from it. */
export type ClaudeEngineProcess = {
  /** The permission asks read from the engine's stdout (#2932). */
  asks: ClaudePermissionAsks;
  /** The SDK's `spawnClaudeCodeProcess` option. */
  spawn: (options: SpawnOptions) => SpawnedProcess;
  /** The redacted end of the engine's stderr, empty when it wrote none. */
  stderrTail: () => string;
  /**
   * Prevents future spawns and requires the owned engine processes to exit:
   * asks first, kills what is left once `graceMs` has passed, and fails when
   * that is still running `killConfirmMs` later.
   */
  terminate: (graceMs?: number, killConfirmMs?: number) => Promise<void>;
  /**
   * Whether an engine process was spawned and none is running now: the
   * process's own `exit`, observed. False before a spawn.
   */
  exited: () => boolean;
  /**
   * #2494: the command and arguments the latest engine process was actually
   * spawned with, as passed to the spawn call; `undefined` before one.
   */
  spawned: () => { command: string; args: readonly string[] } | undefined;
  /**
   * Observe each engine process's own exit, with its workload outcome when
   * it ran in a managed scope. Returns the unsubscribe.
   */
  onExit: (listener: (exit: ClaudeEngineExit) => void) => () => void;
  /**
   * #5113: observe the running engine process's workload notices (its own
   * scope's memory transitions). Each spawned process is watched until it
   * exits. Returns the unsubscribe.
   */
  onWorkloadNotice: (
    listener: (notice: ChildWorkloadNotice) => void,
  ) => () => void;
};

/** One engine process's observed exit. */
export interface ClaudeEngineExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** The scope's outcome; undefined when the engine had no managed scope. */
  readonly workloadOutcome?: Promise<ChildWorkloadOutcome | undefined>;
}

function tailOf(text: string): string {
  if (text.length <= STDERR_TAIL_LENGTH) return text;
  const tail = text.slice(-STDERR_TAIL_LENGTH);
  const first = tail.charCodeAt(0);
  // Never start on the low half of a surrogate pair.
  return first >= 0xdc00 && first <= 0xdfff ? tail.slice(1) : tail;
}

/**
 * #4520: the SDK's launch with a managed policy's pins merged in: pinned
 * arguments after the SDK's own, pinned environment over it. The pinned
 * executable reaches the SDK as `pathToClaudeCodeExecutable` (the adapter's
 * `resolveClaudeExecutable`), and the SDK either spawns it or runs it with
 * Node; a launch that runs neither (the bundled copy, because the pinned
 * path is missing or cannot be spawned) is refused here instead of starting
 * an engine the policy did not choose.
 */
export function managedClaudeLaunch(options: {
  command: string;
  args: readonly string[];
  env: Record<string, string | undefined>;
}): Omit<ClaudeSpawnLaunch, 'cwd'> {
  // #4515: every Claude CLI the SDK starts comes through here.
  assertEngineAllowedByManagedPolicy('claude');
  // Only a locked pin is the program run. An unlocked one is a fallback behind
  // the connection's own program, which the SDK is then handed instead.
  const pinned = managedEngineBinaryPathLocked('claude');
  if (
    pinned !== undefined &&
    options.command !== pinned &&
    !options.args.includes(pinned)
  )
    throw managedEngineLaunchRefusal(
      'claude',
      `the pinned executable ${pinned} could not be launched`,
    );
  // The executable is already the SDK's choice; only arguments and the
  // environment are merged.
  const { args, env } = managedEngineLaunch(
    'claude',
    { command: options.command, args: options.args, env: options.env },
    'station',
  );
  return { command: options.command, args, env };
}

/**
 * #2932: owns the Claude CLI spawn so Station can read the permission asks
 * on its stdout. Agent SDK 0.3.278 reads `stdout` from whatever its
 * `spawnClaudeCodeProcess` option returns, and gives a custom spawner none
 * of its default handling. This reproduces that default
 * (`ProcessTransport.spawnLocalProcess`), with stdout piped through
 * {@link ClaudePermissionFrameTap}:
 *
 * - the same `spawn` call: piped stdio, the SDK's forwarded abort signal, the
 *   env as given, no shell, `windowsHide: true`;
 * - `exit` reaches listeners only after stderr has closed, or 200 ms after
 *   the process exit, and stderr is then unreferenced;
 * - `kill`, `killed`, `exitCode`, `signalCode` and `stdin` are the child's
 *   own. Writes to stdin are observed, never changed.
 *
 * One thing cannot be reproduced. The SDK appends its own stderr tail to the
 * exit error it builds, and that tail is private to its transport, so with a
 * custom spawner the error carries none. The tail is kept here instead, and
 * {@link claudeExitDetailWithStderr} appends it where Station reports the
 * error. The SDK also adds its `--debug-file` argument only for its own
 * spawn; that applies when SDK debug logging is on.
 */
export function createClaudeEngineProcess(
  spawnChild: SpawnChild = spawnChildWorkload,
  wrap?: ClaudeSpawnWrap,
  /** The Station session this engine serves, for workload attribution. */
  sessionId?: string,
): ClaudeEngineProcess {
  const asks = new ClaudePermissionAsks();
  let stderrTail = '';
  let retired = false;
  let spawned: { command: string; args: readonly string[] } | undefined;
  const children = new Set<ChildProcess>();
  const exitListeners = new Set<(exit: ClaudeEngineExit) => void>();
  const noticeListeners = new Set<(notice: ChildWorkloadNotice) => void>();

  const spawn = (options: SpawnOptions): SpawnedProcess => {
    if (retired)
      throw new Error('The Claude engine process owner has retired.');
    const launch: ClaudeSpawnLaunch = {
      cwd: options.cwd,
      ...managedClaudeLaunch(options),
    };
    const { command, args, cwd, env } = wrap ? wrap(launch) : launch;
    spawned = { command, args: [...args] };
    const child = spawnChild(command, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      signal: options.signal,
      env: sessionId ? { ...env, [WORKLOAD_SESSION_ENV]: sessionId } : env,
      windowsHide: true,
    });
    children.add(child);
    const workloadOutcome = childWorkloadOutcome(child);
    const stopWatchingNotices = watchChildWorkloadNotices(child, (notice) => {
      for (const listener of [...noticeListeners]) listener(notice);
    });
    child.once('exit', (code, signal) => {
      stopWatchingNotices?.();
      children.delete(child);
      const exit: ClaudeEngineExit = {
        code,
        signal,
        ...(workloadOutcome ? { workloadOutcome } : {}),
      };
      for (const listener of [...exitListeners]) listener(exit);
    });
    const { stdin, stdout, stderr } = child;
    if (!stdin || !stdout || !stderr)
      throw new Error('Claude Code process was spawned without piped stdio.');

    // The SDK keeps the child's own stdin; its writes are only observed, to
    // learn which response answers `initialize` (it carries replayed asks).
    const writeToStdin = stdin.write.bind(stdin) as (
      ...args: unknown[]
    ) => boolean;
    stdin.write = ((...args: unknown[]) => {
      noteClaudeHostFrame(asks, args[0]);
      return writeToStdin(...args);
    }) as typeof stdin.write;

    const tap = new ClaudePermissionFrameTap(asks);
    stdout.pipe(tap);
    // `pipe` forwards no errors; the SDK's reader must still see one.
    stdout.on('error', (error) => tap.destroy(error));

    stderrTail = '';
    const decoder = new StringDecoder('utf8');
    let stderrClosed = false;
    let exited = false;
    let delivered = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    stderr.on('data', (chunk: Buffer) => {
      if (delivered) return;
      stderrTail += decoder.write(chunk);
      if (stderrTail.length > 2 * STDERR_TAIL_LENGTH)
        stderrTail = tailOf(stderrTail);
    });
    stderr.on('error', () => undefined);
    const deliverExit = () => {
      if (delivered) return;
      delivered = true;
      if (graceTimer) clearTimeout(graceTimer);
      child.emit(EXIT_AFTER_STDERR_DRAINED, child.exitCode, child.signalCode);
      const socket = stderr as { unref?: () => void };
      if (typeof socket.unref === 'function') socket.unref();
      else stderr.destroy();
    };
    stderr.once('close', () => {
      stderrTail += decoder.end();
      stderrClosed = true;
      if (exited) deliverExit();
    });
    child.once('exit', () => {
      exited = true;
      if (stderrClosed) deliverExit();
      else graceTimer = setTimeout(deliverExit, STDERR_DRAIN_GRACE_MS);
    });

    const eventName = (event: 'exit' | 'error') =>
      event === 'exit' ? EXIT_AFTER_STDERR_DRAINED : event;
    type Listener = (...args: never[]) => void;
    return {
      stdin,
      stdout: tap,
      get killed() {
        return child.killed;
      },
      get exitCode() {
        return child.exitCode;
      },
      get signalCode() {
        return child.signalCode;
      },
      kill: child.kill.bind(child),
      on: (event: 'exit' | 'error', listener: Listener) => {
        child.on(eventName(event), listener as (...args: unknown[]) => void);
      },
      once: (event: 'exit' | 'error', listener: Listener) => {
        child.once(eventName(event), listener as (...args: unknown[]) => void);
      },
      off: (event: 'exit' | 'error', listener: Listener) => {
        child.off(eventName(event), listener as (...args: unknown[]) => void);
      },
    };
  };

  return {
    asks,
    spawn,
    stderrTail: () => tailOf(redactSecrets(stderrTail)).trim(),
    spawned: () => spawned,
    exited: () => spawned !== undefined && children.size === 0,
    onExit(listener) {
      exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
    onWorkloadNotice(listener) {
      noticeListeners.add(listener);
      return () => noticeListeners.delete(listener);
    },
    async terminate(
      graceMs = TERMINATE_GRACE_MS,
      killConfirmMs = KILL_CONFIRM_MS,
    ) {
      retired = true;
      await Promise.all(
        [...children].map((child) =>
          terminateProcessTree(child, {
            graceMs,
            killConfirmMs,
            taskkillTimeoutMs: KILL_CONFIRM_MS,
            processGroup: false,
          }),
        ),
      );
    },
  };
}

/** The SDK's exit errors, as it words them without a stderr tail. */
const CLAUDE_EXIT_WITHOUT_STDERR =
  /^Claude Code process (?:exited with code \S+|terminated by signal \S+)$/;

/**
 * The SDK's exit error text with the engine's stderr tail appended the way
 * the SDK's own spawn words it (`. stderr: <tail>`). Any other text, and an
 * exit with no stderr, is returned unchanged.
 */
export function claudeExitDetailWithStderr(
  detail: string,
  stderrTail: string | undefined,
): string {
  return stderrTail && CLAUDE_EXIT_WITHOUT_STDERR.test(detail)
    ? `${detail}. stderr: ${stderrTail}`
    : detail;
}
