import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type Mock,
  test,
  vi,
} from 'vitest';
import {
  GITHUB_SIGN_IN_CODE_TIMEOUT_MS,
  GITHUB_SIGN_IN_TIMEOUT_MS,
  type GitHubSignInDeps,
  GitHubSignInManager,
  readGitHubCode,
} from '../github-sign-in.js';

// What gh 2.x prints on stderr when it has no terminal, colours included.
const PROMPT =
  '\n\u001b[0;33m!\u001b[0m First copy your one-time code: \u001b[0;1;39m4F2A-91CD\u001b[0m\n\u001b[0;1;39mOpen this URL\u001b[0m to continue in your web browser: https://github.com/login/device\n';

class Program extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stop = vi.fn(async () => {});
}

let programs: Array<Program & { args: readonly string[] }>;
let signedIn: Array<boolean | undefined>;
/** The active account first; signing it out leaves the others. */
let accounts: string[];
let allowed: boolean;
let deps: { [K in keyof GitHubSignInDeps]: GitHubSignInDeps[K] } & {
  changed: Mock<() => void>;
};
let manager: GitHubSignInManager;

beforeEach(() => {
  vi.useFakeTimers();
  programs = [];
  signedIn = [false, true];
  accounts = ['maya', 'maya-work'];
  allowed = true;
  deps = {
    // While signing in the answers come in order; signing out reads `accounts`.
    account: async () => {
      if (signedIn.length === 0) return accounts[0];
      const answer = signedIn.shift();
      return answer === undefined ? undefined : answer ? 'maya' : null;
    },
    gitReady: async () => true,
    gitKeepsOwn: async () => false,
    onlyForStation: async () => false,
    program: async () => ({ file: '/tools/gh', env: { PATH: '/tools' } }),
    spawn: (_file, args) => {
      const program = Object.assign(new Program(), { args });
      programs.push(program);
      // Letting Git use the sign-in succeeds by itself.
      if (args.includes('setup-git'))
        queueMicrotask(() => program.emit('exit', 0));
      return program;
    },
    changed: vi.fn<() => void>(),
    now: Date.now,
    schedule: (run, delayMs) => {
      const timer = setTimeout(run, delayMs);
      return () => clearTimeout(timer);
    },
  };
  manager = new GitHubSignInManager(deps);
});
afterEach(() => {
  manager.close();
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
async function start() {
  manager.start(() => allowed);
  await settle();
}
async function startWithCode() {
  await start();
  programs[0].stderr.write(PROMPT);
  await settle();
}

describe('readGitHubCode', () => {
  test('reads the code from both sentences gh has for it', () => {
    expect(readGitHubCode(PROMPT)).toBe('4F2A-91CD');
    expect(
      readGitHubCode('! One-time code (4F2A-91CD) copied to clipboard\n'),
    ).toBe('4F2A-91CD');
  });
  test('takes nothing else for a code', () => {
    expect(readGitHubCode('! First copy your one-time code: ')).toBeUndefined();
    expect(readGitHubCode('gh version 2.97.0 ABCD-1234')).toBeUndefined();
    expect(
      readGitHubCode('one-time code: 4F2A-91CD-EVIL-0001'),
    ).toBeUndefined();
  });
});

describe('GitHubSignInManager', () => {
  test('shows the code, then confirms with GitHub, lets Git use it and drops the code', async () => {
    await startWithCode();
    expect(programs[0].args).toEqual([
      'auth',
      'login',
      '--hostname',
      'github.com',
      '--web',
      '--scopes',
      'workflow',
    ]);
    expect(manager.status()).toMatchObject({
      phase: 'awaiting-approval',
      userCode: '4F2A-91CD',
    });
    expect(deps.changed).not.toHaveBeenCalled();
    programs[0].emit('exit', 0);
    await settle();
    expect(programs[1].args).toEqual([
      'auth',
      'setup-git',
      '--hostname',
      'github.com',
    ]);
    expect(manager.status()).toEqual({
      phase: 'completed',
      expiresAt: expect.any(String),
    });
    expect(deps.changed).toHaveBeenCalledOnce();
  });

  test('a code printed in two pieces is still read whole', async () => {
    await start();
    programs[0].stderr.write('! First copy your one-time code: 4F2A-9');
    await settle();
    expect(manager.status()?.phase).toBe('starting');
    programs[0].stderr.write('1CD\n');
    await settle();
    expect(manager.status()?.userCode).toBe('4F2A-91CD');
  });

  test.each([false, undefined])(
    'a clean end alone is no sign-in when GitHub answers %s',
    async (answer) => {
      signedIn = [false, answer];
      await startWithCode();
      programs[0].emit('exit', 0);
      await settle();
      expect(manager.status()).toMatchObject({
        phase: 'failed',
        reason: 'not-confirmed',
      });
      expect(programs).toHaveLength(1);
      expect(deps.changed).not.toHaveBeenCalled();
    },
  );

  test('an account that is signed in already needs no code; only Git is told', async () => {
    signedIn = [true];
    await start();
    expect(manager.status()?.phase).toBe('completed');
    expect(programs.map(({ args }) => args[1])).toEqual(['setup-git']);
  });

  test.each([true, undefined])(
    "Git's settings stay as they are when they name another sign-in or can't be read (%s)",
    async (keepsOwn) => {
      deps.gitKeepsOwn = async () => keepsOwn;
      await startWithCode();
      programs[0].emit('exit', 0);
      await settle();
      expect(programs).toHaveLength(1);
      expect(await manager.view()).toEqual({
        signIn: { phase: 'completed', expiresAt: expect.any(String) },
        ...(keepsOwn ? { gitKeepsOwnSignIn: true } : {}),
      });
    },
  );

  test("Station's own copy of the tool never gets into the person's Git settings", async () => {
    deps.onlyForStation = async () => true;
    await startWithCode();
    programs[0].emit('exit', 0);
    await settle();
    expect(programs).toHaveLength(1);
    expect(await manager.view()).toEqual({
      signIn: { phase: 'completed', expiresAt: expect.any(String) },
      gitKeepsOwnSignIn: false,
      onlyForStation: true,
    });
  });

  test("a client's polls don't read Git's settings again", async () => {
    const read = vi.fn(async () => false);
    deps.gitKeepsOwn = read;
    expect(await manager.view()).toEqual({
      signIn: null,
      gitKeepsOwnSignIn: false,
    });
    await startWithCode();
    await manager.view();
    expect((await manager.view()).signIn?.userCode).toBe('4F2A-91CD');
    expect(read).toHaveBeenCalledOnce();
  });

  test('without Git or the tool nothing starts, and it says which', async () => {
    deps.gitReady = async () => false;
    await start();
    expect(manager.status()?.reason).toBe('git-missing');
    signedIn = [false];
    deps.gitReady = async () => true;
    deps.program = async () => undefined;
    await start();
    expect(manager.status()?.reason).toBe('tool-missing');
    expect(programs).toEqual([]);
  });

  test('no code: said when the tool ends without one and when a minute passes', async () => {
    await start();
    programs[0].stderr.write('error connecting to github.com\n');
    programs[0].emit('exit', 1);
    await settle();
    expect(manager.status()?.reason).toBe('no-code');
    signedIn = [false];
    await start();
    await vi.advanceTimersByTimeAsync(GITHUB_SIGN_IN_CODE_TIMEOUT_MS);
    expect(manager.status()?.reason).toBe('no-code');
    expect(programs[1].stop).toHaveBeenCalledOnce();
  });

  test('a code nobody enters ends the tool when it runs out', async () => {
    await startWithCode();
    await vi.advanceTimersByTimeAsync(GITHUB_SIGN_IN_TIMEOUT_MS);
    expect(manager.status()).toEqual({
      phase: 'failed',
      reason: 'expired',
      expiresAt: expect.any(String),
    });
    expect(programs[0].stop).toHaveBeenCalledOnce();
  });

  test('Cancel ends the tool, and its late end changes nothing', async () => {
    await startWithCode();
    expect(manager.cancel()?.phase).toBe('cancelled');
    programs[0].emit('exit', 0);
    await settle();
    expect(manager.status()?.phase).toBe('cancelled');
    expect(programs[0].stop).toHaveBeenCalledOnce();
    expect(deps.changed).not.toHaveBeenCalled();
  });

  test('losing the right to sign in ends a waiting one by itself', async () => {
    await startWithCode();
    allowed = false;
    await vi.advanceTimersByTimeAsync(6_000);
    expect(programs[0].stop).toHaveBeenCalledOnce();
    expect(manager.status()).not.toHaveProperty('userCode');
  });

  test('losing it while Station still looks for the tool starts nothing', async () => {
    let found: (() => void) | undefined;
    deps.program = () =>
      new Promise((resolve) => {
        found = () => resolve({ file: '/tools/gh', env: {} });
      });
    await start();
    allowed = false;
    found?.();
    await settle();
    expect(programs).toEqual([]);
    expect(manager.status()?.phase).toBe('cancelled');
  });

  test('a second press joins the running one; after its end a new one starts', async () => {
    await startWithCode();
    expect(manager.start(() => true).userCode).toBe('4F2A-91CD');
    expect(programs).toHaveLength(1);
    manager.cancel();
    signedIn = [false];
    await start();
    expect(programs).toHaveLength(2);
  });

  test('a new one waits until the tool of the last one has really ended', async () => {
    await startWithCode();
    let gone: (() => void) | undefined;
    programs[0].stop.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          gone = resolve;
        }),
    );
    manager.cancel();
    signedIn = [false];
    await start();
    expect(programs).toHaveLength(1);
    gone?.();
    await settle();
    expect(programs).toHaveLength(2);
  });

  test("Station's end ends the tool and starts no other", async () => {
    await startWithCode();
    manager.close();
    expect(programs[0].stop).toHaveBeenCalledOnce();
    expect(manager.start(() => true).phase).toBe('cancelled');
    await settle();
    expect(programs).toHaveLength(1);
  });

  test('a sign-in stands even if Git could not be set up to use it', async () => {
    const spawn = deps.spawn;
    deps.spawn = (file, args, options) => {
      const program = spawn(file, args, options);
      if (args.includes('setup-git')) throw new Error('no such program');
      return program;
    };
    await startWithCode();
    programs[0].emit('exit', 0);
    await settle();
    expect(manager.status()?.phase).toBe('completed');
  });
});

describe('signing out', () => {
  /** How the tool ends each `auth logout`, in order. */
  let ends: Array<{ code: number; says?: string; signsOut?: boolean }>;
  beforeEach(() => {
    ends = [{ code: 0, signsOut: true }];
    signedIn = [];
    deps.spawn = (_file, args) => {
      const program = Object.assign(new Program(), { args });
      programs.push(program);
      queueMicrotask(async () => {
        const end = ends.shift();
        if (end?.signsOut) accounts.shift();
        if (end?.says) program.stderr.write(end.says);
        await Promise.resolve();
        setTimeout(() => program.emit('exit', end?.code ?? 1), 1);
      });
      return program;
    };
  });
  const signOut = async (account = 'maya') => {
    const result = manager.signOut(account, () => allowed);
    await vi.advanceTimersByTimeAsync(10);
    return result;
  };

  test('names the account, and everything that remembers it asks again', async () => {
    expect(await signOut()).toBe('signed-out');
    expect(programs.map(({ args }) => args.join(' '))).toEqual([
      'auth logout --hostname github.com --user maya',
    ]);
    expect(deps.changed).toHaveBeenCalledOnce();
    expect((await manager.view()).signIn).toBeNull();
  });

  test('an older tool that knows one account only is asked without the name', async () => {
    ends = [
      { code: 1, says: 'unknown flag: --user\n' },
      { code: 0, signsOut: true },
    ];
    expect(await signOut()).toBe('signed-out');
    expect(programs[1].args.join(' ')).toBe(
      'auth logout --hostname github.com',
    );
  });

  test('another account than the one on the screen is never signed out', async () => {
    accounts = ['maya-work', 'maya'];
    expect(await signOut()).toBe('account-changed');
    expect(programs).toEqual([]);
  });

  test.each([
    [{ code: 1, says: 'error connecting to github.com' }],
    [{ code: 0 }],
  ])(
    'an account that is still there was not signed out, whatever the tool said (%j)',
    async (end) => {
      ends = [end];
      expect(await signOut()).toBe('failed');
      expect(programs).toHaveLength(1);
    },
  );

  test('nobody who has lost the right signs anybody out', async () => {
    allowed = false;
    expect(await signOut()).toBe('not-allowed');
    expect(programs).toEqual([]);
  });

  test('without Git nothing starts', async () => {
    deps.gitReady = async () => false;
    expect(await signOut()).toBe('failed');
    expect(programs).toEqual([]);
  });
});
