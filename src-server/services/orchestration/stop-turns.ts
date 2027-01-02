/**
 * Interrupt a set of running turns until none is left or the wait ends.
 *
 * Callers refuse new turns first. A turn admitted just before that becomes
 * active after the first look, and the next look stops it.
 */
import { PROJECT_LIFECYCLE_STOP_WAIT_MS } from '@kontourai/station-contracts/project-lifecycle';

export interface TurnStop {
  interrupted: number;
  stillRunning: number;
  failed: number;
}

export interface StopTurnsOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Defaults to `PROJECT_LIFECYCLE_STOP_WAIT_MS`. */
  stopWaitMs?: number;
  /** How often the sweep looks again. */
  pollMs?: number;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function stopTurns(
  runningThreadIds: () => readonly string[],
  interruptTurn: (threadId: string) => Promise<void>,
  options: StopTurnsOptions = {},
): Promise<TurnStop> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const deadline =
    now() + (options.stopWaitMs ?? PROJECT_LIFECYCLE_STOP_WAIT_MS);
  const pollMs = options.pollMs ?? 100;
  const asked = new Set<string>();
  let failed = 0;
  for (;;) {
    const running = runningThreadIds();
    for (const threadId of running) {
      if (asked.has(threadId)) continue;
      asked.add(threadId);
      // An engine can leave its interrupt pending even after the turn ends.
      // The active turn list owns completion and the deadline bounds polling.
      void interruptTurn(threadId).catch(() => {
        failed += 1;
      });
    }
    const remaining = deadline - now();
    if (running.length === 0 || remaining <= 0)
      return {
        interrupted: asked.size,
        stillRunning: running.length,
        failed,
      };
    await sleep(Math.min(pollMs, remaining));
  }
}
