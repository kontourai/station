import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CliAuthState, CliCommandResult } from '../cli-auth.js';
import {
  forgetCliProbes,
  keychainRefused,
  shareCliProbe,
  shareKeychainRead,
} from '../shared-cli-probe.js';

const ok = (stdout = 'fine'): CliCommandResult => ({
  stdout,
  stderr: '',
  code: 0,
});
const signedOut: CliCommandResult = {
  stdout: '',
  stderr: 'Not logged in',
  code: 1,
};

/** A program whose runs finish when the test says so. */
function program() {
  const runs: Array<{
    args: string[];
    signal: AbortSignal;
    finish: (result: CliCommandResult) => void;
  }> = [];
  const run = (_command: string, args: string[], signal: AbortSignal) =>
    new Promise<CliCommandResult>((resolve, reject) => {
      runs.push({ args, signal, finish: resolve });
      signal.addEventListener('abort', () => reject(signal.reason));
    });
  const ask = (
    args = ['login', 'status'],
    signal?: AbortSignal,
    env?: Record<string, string>,
  ) => shareCliProbe(run, '/bin/codex', args, signal, env);
  return { runs, ask };
}

beforeEach(() => {
  vi.useFakeTimers();
  forgetCliProbes();
});
afterEach(() => vi.useRealTimers());

describe('one run for everyone who asks', () => {
  test('readers that ask together share one run, and those just after reuse its answer', async () => {
    const { runs, ask } = program();
    const together = [ask(), ask(), ask()];
    expect(runs).toHaveLength(1);
    runs[0]!.finish(ok());
    expect(await Promise.all(together)).toEqual([ok(), ok(), ok()]);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(await ask()).toEqual(ok());
    expect(runs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    void ask();
    expect(runs).toHaveLength(2);
  });

  test('silence is shared too: nobody waits for the same program twice', async () => {
    const { runs, ask } = program();
    const together = [ask(), ask()];
    const silent = { stdout: '', stderr: '', code: 1, timedOut: true as const };
    runs[0]!.finish(silent);
    expect(await Promise.all(together)).toEqual([silent, silent]);
    expect(runs).toHaveLength(1);
  });

  test('another command, or the same one for another account, is its own run', () => {
    const { runs, ask } = program();
    void ask(['--version']);
    void ask(['login', 'status']);
    void ask(['login', 'status'], undefined, { CODEX_HOME: '/other' });
    expect(runs).toHaveLength(3);
  });

  test('a signed-out answer is not reused, so finishing a sign-in shows at once', async () => {
    const { runs, ask } = program();
    const before = ask();
    runs[0]!.finish(signedOut);
    expect(await before).toEqual(signedOut);
    const after = ask();
    expect(runs).toHaveLength(2);
    runs[1]!.finish(ok());
    expect(await after).toEqual(ok());
  });

  test('those who joined a run that began before the sign-in ask once more, together', async () => {
    const { runs, ask } = program();
    const first = ask();
    const joined = [ask(), ask()];
    runs[0]!.finish(signedOut);
    expect(await first).toEqual(signedOut);
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toHaveLength(2);
    runs[1]!.finish(ok());
    expect(await Promise.all(joined)).toEqual([ok(), ok()]);
  });

  test('a change forgets the answer, also one still on its way', async () => {
    const { runs, ask } = program();
    const old = ask();
    forgetCliProbes();
    const fresh = ask();
    expect(runs).toHaveLength(2);
    runs[1]!.finish(ok('new'));
    expect(await fresh).toEqual(ok('new'));
    runs[0]!.finish(ok('old'));
    expect(await old).toEqual(ok('old'));
    expect(await ask()).toEqual(ok('new'));
  });

  test('a reader that leaves does not stop the program for the others; the last one does', async () => {
    const { runs, ask } = program();
    const leaving = new AbortController();
    const last = new AbortController();
    const one = ask(undefined, leaving.signal);
    const two = ask(undefined, last.signal);
    leaving.abort(new Error('closed'));
    await expect(one).rejects.toThrow('closed');
    expect(runs[0]!.signal.aborted).toBe(false);
    last.abort(new Error('closed too'));
    await expect(two).rejects.toThrow('closed too');
    expect(runs[0]!.signal.aborted).toBe(true);
    void ask();
    expect(runs).toHaveLength(2);
  });

  test('signing out somewhere else shows within the five seconds and one check', async () => {
    const { runs, ask } = program();
    const signedIn = ask();
    runs[0]!.finish(ok('Logged in'));
    await signedIn;
    // Signed out in a terminal; Station is not told.
    await vi.advanceTimersByTimeAsync(5_000);
    const next = ask();
    expect(runs).toHaveLength(2);
    runs[1]!.finish(signedOut);
    expect(await next).toEqual(signedOut);
    // And it stays asked, not remembered, until someone signs in.
    void ask();
    expect(runs).toHaveLength(3);
  });
});

describe('the Keychain', () => {
  test('a refusal holds ten minutes, a sign-in one, and a missing login not at all', async () => {
    const read = vi.fn<() => Promise<CliAuthState | undefined>>();
    const ask = () => shareKeychainRead('login', read);

    read.mockResolvedValue(undefined);
    await ask();
    await ask();
    expect(read).toHaveBeenCalledTimes(2);

    read.mockResolvedValue('authenticated');
    await Promise.all([ask(), ask()]);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(await ask()).toBe('authenticated');
    expect(read).toHaveBeenCalledTimes(3);
    expect(keychainRefused('login')).toBe(false);

    await vi.advanceTimersByTimeAsync(2_000);
    read.mockResolvedValue('unknown');
    await ask();
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(await ask()).toBe('unknown');
    expect(read).toHaveBeenCalledTimes(4);
    // The reader that needs the credential itself doesn't ask either.
    expect(keychainRefused('login')).toBe(true);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(keychainRefused('login')).toBe(false);
    await ask();
    expect(read).toHaveBeenCalledTimes(5);
  });

  test('an answer to a read from before a change is not kept', async () => {
    let finish = (_answer: CliAuthState) => {};
    const first = shareKeychainRead(
      'login',
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    forgetCliProbes();
    finish('unknown');
    await first;
    expect(keychainRefused('login')).toBe(false);
  });
});
