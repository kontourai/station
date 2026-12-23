import { createHash } from 'node:crypto';
import { raceWithSignal, throwIfAborted } from '../../utils/bounded-async.js';
import type { CliCommandResult } from './cli-auth.js';

/**
 * How long a good answer serves later readers. Adding one engine makes the
 * agents, engines, model picker and status reads ask within a few seconds.
 */
const REUSE_MS = 5_000;

type RunProbe = (
  command: string,
  args: string[],
  signal: AbortSignal,
  env?: Record<string, string>,
) => Promise<CliCommandResult | null>;

interface Probe {
  result: Promise<CliCommandResult | null>;
  /** Set once it succeeded; until then it is running. */
  goodUntil?: number;
  waiting: number;
  stop: AbortController;
}

const probes = new Map<string, Probe>();

/**
 * Forget every answer: what they describe has just been changed (an engine was
 * saved or removed) or a person asked to look again.
 */
export function forgetCliProbes(): void {
  probes.clear();
}

/**
 * One run of an engine's read-only check (`--version`, `login status`) for
 * everyone who asks at the same time, and for {@link REUSE_MS} after it
 * succeeded.
 *
 * A failed or signed-out answer (a non-zero exit) is never reused, and a caller
 * that joined a run which then failed asks once more: that run may have begun
 * before the sign-in the caller is asking about.
 *
 * Each caller keeps its own `signal`. The program is stopped only when nobody
 * is waiting for it any more.
 */
export async function shareCliProbe(
  run: RunProbe,
  command: string,
  args: string[],
  signal?: AbortSignal,
  env?: Record<string, string>,
): Promise<CliCommandResult | null> {
  throwIfAborted(signal);
  // The environment can hold keys, so only a digest is kept.
  const key = createHash('sha256')
    .update(JSON.stringify([command, args, Object.entries(env ?? {}).sort()]))
    .digest('hex');
  const joined = current(key);
  if (joined) {
    const result = await wait(key, joined, signal);
    if (result?.code === 0) return result;
  }
  return wait(
    key,
    current(key) ?? start(key, (stop) => run(command, args, stop, env)),
    signal,
  );
}

function current(key: string): Probe | undefined {
  const probe = probes.get(key);
  return probe &&
    (probe.goodUntil === undefined || Date.now() < probe.goodUntil)
    ? probe
    : undefined;
}

async function wait(key: string, probe: Probe, signal?: AbortSignal) {
  probe.waiting += 1;
  try {
    return await raceWithSignal(probe.result, signal);
  } finally {
    probe.waiting -= 1;
    if (probe.waiting === 0 && probe.goodUntil === undefined) {
      probe.stop.abort();
      drop(key, probe);
    }
  }
}

function start(
  key: string,
  run: (stop: AbortSignal) => Promise<CliCommandResult | null>,
): Probe {
  const stop = new AbortController();
  const probe: Probe = {
    waiting: 0,
    stop,
    result: run(stop.signal).then(
      (result) => {
        if (result?.code === 0) probe.goodUntil = Date.now() + REUSE_MS;
        else drop(key, probe);
        return result;
      },
      (error: unknown) => {
        drop(key, probe);
        throw error;
      },
    ),
  };
  // A run nobody waits for any more must not reject unhandled.
  probe.result.catch(() => undefined);
  probes.set(key, probe);
  return probe;
}

/** A later run may already have taken this one's place. */
function drop(key: string, probe: Probe): void {
  if (probes.get(key) === probe) probes.delete(key);
}
