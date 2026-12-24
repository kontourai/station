import type { ChildProcess } from 'node:child_process';
import { expect } from 'vitest';

const said = new WeakMap<ChildProcess, { text: string }>();

/** Keeps what a child writes to its error output, for `expectExit`. */
export function keepErrors<T extends ChildProcess>(child: T): T {
  const kept = { text: '' };
  said.set(child, kept);
  child.stderr?.on('data', (chunk) => {
    kept.text += chunk;
  });
  return child;
}

/**
 * Waits for a child that `keepErrors` was given at its start. If it ends in
 * another way than expected, the failure shows its error output: the number
 * alone doesn't say why.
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
  expect(
    ended,
    `The child process ended in another way than expected. It said:\n${said.get(child)?.text || '(nothing)'}`,
  ).toEqual({ code: expected, signal: null });
}
