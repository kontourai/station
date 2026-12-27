import type { ChildProcess } from 'node:child_process';
import { expect } from 'vitest';

const said = new WeakMap<ChildProcess, { text: string; since: number }>();
/** The reason stands at the end of what a process says. */
const SHOWN_CHARACTERS = 4_000;

/** Keeps what a child writes to its error output, for `expectExit`. */
export function keepErrors<T extends ChildProcess>(child: T): T {
  const kept = { text: '', since: Date.now() };
  said.set(child, kept);
  child.stderr?.on('data', (chunk) => {
    kept.text += chunk;
  });
  return child;
}

/**
 * Waits for a child that `keepErrors` was given at its start. If it ends in
 * another way than expected, the failure shows how, after how long, and the end
 * of its error output: the number alone doesn't say why.
 */
export async function expectExit(
  child: ChildProcess,
  expected: number,
): Promise<void> {
  const ended = await new Promise<{
    code: number | null;
    signal: string | null;
  }>((resolve, reject) => {
    child.once('error', reject);
    // `close`, not `exit`: the last of its output can still be on the way.
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const kept = said.get(child);
  const seconds = kept ? ((Date.now() - kept.since) / 1000).toFixed(1) : '?';
  expect(
    ended,
    `The child process ended with code ${ended.code}, signal ${ended.signal}, ${seconds} s after its start. It said:\n${kept?.text.slice(-SHOWN_CHARACTERS) || '(nothing)'}`,
  ).toEqual({ code: expected, signal: null });
}
