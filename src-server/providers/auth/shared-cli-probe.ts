import { createHash } from 'node:crypto';
import { raceWithSignal, throwIfAborted } from '../../utils/bounded-async.js';
import type { CliAuthState, CliCommandResult } from './cli-auth.js';

/**
 * How long a good answer serves later readers. Adding one engine makes the
 * agents, engines, model picker and status reads ask within a few seconds.
 */
const REUSE_MS = 5_000;

/**
 * How long a Keychain answer serves. macOS may ask the person for access, and
 * its dialog takes the focus: read again on every return to the app, it would
 * ask forever. A refusal, or a dialog nobody answered, holds longest.
 */
const KEYCHAIN_REUSE_MS = 60_000;
const KEYCHAIN_REFUSAL_MS = 10 * 60_000;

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

/** One engine was saved or removed, or a person asked about it again. */
export function clearCliProbes(): void {
  probes.clear();
  keychainReads.clear();
}

/**
 * A sign-in changed, on whichever engine: no answer from before holds, also
 * where it is kept for longer than here.
 */
export function forgetCliProbes(): void {
  clearCliProbes();
  for (const forgotten of forgottenListeners) forgotten();
}

const forgottenListeners = new Set<() => void>();

/** For whoever keeps more than these answers about the same engines. */
export function onCliProbesForgotten(forgotten: () => void): () => void {
  forgottenListeners.add(forgotten);
  return () => forgottenListeners.delete(forgotten);
}

type KeychainAnswer = CliAuthState | undefined;
interface KeychainRead {
  answer: Promise<KeychainAnswer>;
  until?: number;
  refused?: true;
}
const keychainReads = new Map<string, KeychainRead>();

/** For a reader that needs the credential itself: don't ask again yet. */
export function keychainRefused(login: string): boolean {
  const known = keychainReads.get(login);
  return known?.refused === true && Date.now() < (known.until ?? 0);
}

export function noteKeychainRefusal(login: string): void {
  keychainReads.set(login, {
    answer: Promise.resolve('unknown'),
    until: Date.now() + KEYCHAIN_REFUSAL_MS,
    refused: true,
  });
}

/**
 * One Keychain read for everyone who asks about the same login. Only the
 * sign-in state is kept, never the credential. "No such login" is not reused,
 * so a new sign-in shows at the next look.
 */
export function shareKeychainRead(
  login: string,
  read: () => Promise<KeychainAnswer>,
): Promise<KeychainAnswer> {
  const known = keychainReads.get(login);
  if (known && (known.until === undefined || Date.now() < known.until))
    return known.answer;
  const entry: KeychainRead = {
    answer: read().then(
      (answer) => {
        if (keychainReads.get(login) !== entry) return answer;
        if (answer === undefined) keychainReads.delete(login);
        else if (answer === 'unknown') noteKeychainRefusal(login);
        else entry.until = Date.now() + KEYCHAIN_REUSE_MS;
        return answer;
      },
      (error: unknown) => {
        if (keychainReads.get(login) === entry) keychainReads.delete(login);
        throw error;
      },
    ),
  };
  keychainReads.set(login, entry);
  return entry.answer;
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
    // It was silent for everybody; asking at once again only waits twice.
    if (result?.code === 0 || result?.timedOut) return result;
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
