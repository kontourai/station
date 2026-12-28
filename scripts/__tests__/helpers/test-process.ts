import type {
  ChildProcess,
  ExecFileSyncOptions,
  SpawnSyncOptions,
} from 'node:child_process';
import { basename } from 'node:path';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from '../../lib/bounded-capture.mjs';

// Vitest cannot run its timeout callback while a synchronous call is blocked.
// Node waits for the child even after sending the timeout signal.
const DEFAULT_TIMEOUT_MS = 120_000;

export function testProcessLimit(timeout = DEFAULT_TIMEOUT_MS) {
  return {
    timeout: timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS,
    killSignal: 'SIGKILL' as const,
  };
}

function timedOut(command: string, ms: number, args: readonly string[] = []) {
  // Name a Node script without printing inline code or credential arguments.
  const script = args.find((arg) => /^[^\s=]+\.[cm]?[jt]s$/.test(arg));
  const label = script
    ? `${basename(command)} ${basename(script)}`
    : basename(command);
  return new Error(`${label} timed out after ${ms}ms`);
}

export function spawnSync<O extends SpawnSyncOptions>(
  command: string,
  args: readonly string[],
  options: O,
  allowedSignal?: NodeJS.Signals,
) {
  const limit = testProcessLimit(options.timeout);
  const result = spawnSyncBounded(command, args, { ...options, ...limit });
  if (
    result.error &&
    'code' in result.error &&
    result.error.code === 'ETIMEDOUT'
  )
    throw timedOut(command, limit.timeout, args);
  if (result.error) throw result.error;
  // An unexpected signal must never satisfy a negative status assertion.
  if (result.signal && result.signal !== allowedSignal)
    throw new Error(`${basename(command)} died by ${result.signal}`);
  return result;
}

export function execFileSync<O extends ExecFileSyncOptions>(
  command: string,
  args: readonly string[],
  options: O,
) {
  const limit = testProcessLimit(options.timeout);
  try {
    return execFileSyncBounded(command, args, { ...options, ...limit });
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ETIMEDOUT'
    )
      throw timedOut(command, limit.timeout, args);
    throw error;
  }
}

/** Include pipe closure in the deadline, even after the leader has exited. */
export function waitForTestChild(
  child: ChildProcess,
  command: string,
  ms: number,
) {
  return new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      reject(timedOut(command, ms));
    }, ms);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      if (status === null) reject(new Error(`${command} died by ${signal}`));
      else resolve(status);
    });
  });
}
