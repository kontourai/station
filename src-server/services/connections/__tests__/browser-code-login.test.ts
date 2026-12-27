import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { spawnOwnedChild } from '../../infra/process-utils.js';
import { BrowserCodeLoginManager } from '../browser-code-login.js';
import { LoginAttemptRegistry } from '../login-attempts.js';

const makeTempDir = trackTempDirs();
const managers: BrowserCodeLoginManager[] = [];
afterEach(async () => {
  for (const m of managers.splice(0)) m.close();
});
test('the CLI receives the browser code privately and only verified auth completes sign-in', async () => {
  const dir = makeTempDir('browser-login-test-');
  const script = `import{writeFileSync}from'node:fs';import{join}from'node:path';console.log('If the browser did not open: https://claude.com/cai/oauth/authorize?state=STATE&code_challenge=CHALLENGE');console.log('Paste code here if prompted >');process.stdin.once('data',chunk=>{if(chunk.toString().trim()!=='AUTH#STATE')process.exit(2);writeFileSync(join(process.env.CLAUDE_CONFIG_DIR,'verified'),'yes');process.exit(0);});`;
  const manager = new BrowserCodeLoginManager({
    env: async () => process.env,
    spawn: (command, args, options) => {
      expect(command).toBe('claude');
      expect(args).toEqual(['auth', 'login', '--claudeai']);
      return spawn(process.execPath, ['--input-type=module', '-e', script], {
        ...options,
        windowsHide: true,
      });
    },
    verify: async (_engine, profile) => {
      try {
        await readFile(join(profile, 'verified'));
        return { state: 'authenticated' };
      } catch {
        return { state: 'unauthenticated' };
      }
    },
    capabilities: async () => ({
      engine: 'claude',
      observedAt: new Date().toISOString(),
      evidence: [
        {
          mechanism: 'browser-code',
          argument: '--claudeai',
          observedCommand: ['claude', 'auth', 'login', '--help'],
          observedMatch: '--claudeai',
        },
      ],
    }),
  });
  managers.push(manager);
  await manager.start(dir, () => true);
  await vi.waitFor(() => expect(manager.get(dir)?.phase).toBe('awaiting-code'));
  expect(() => manager.submit(dir, 'AUTH#STATE', () => false)).toThrow(
    'no longer accepting',
  );
  manager.submit(dir, 'AUTH#STATE', () => true);
  await vi.waitFor(() => expect(manager.get(dir)?.phase).toBe('completed'));
  expect(JSON.stringify(manager.get(dir))).not.toContain('AUTH#STATE');
});

test('an account Claude refused can sign in again although its status says signed in', async () => {
  const dir = makeTempDir('browser-login-again-');
  const script = `console.log('https://claude.com/cai/oauth/authorize?state=STATE&code_challenge=CHALLENGE');console.log('Paste code here if prompted >');process.stdin.once('data',chunk=>process.exit(chunk.toString().trim()==='AUTH#STATE'?0:2));`;
  const manager = new BrowserCodeLoginManager({
    env: async () => process.env,
    spawn: (_command, _args, options) =>
      spawn(process.execPath, ['--input-type=module', '-e', script], {
        ...options,
        windowsHide: true,
      }),
    // What a lapsed login answers before, during and after.
    verify: async () => ({ state: 'authenticated' }),
    capabilities: async () => ({
      engine: 'claude',
      observedAt: new Date().toISOString(),
      evidence: [
        {
          mechanism: 'browser-code',
          argument: '--claudeai',
          observedCommand: ['claude', 'auth', 'login', '--help'],
          observedMatch: '--claudeai',
        },
      ],
    }),
  });
  managers.push(manager);
  await expect(manager.start(dir, () => true)).rejects.toThrow(
    'This account is already signed in.',
  );
  const onSignedIn = vi.fn();
  const signIn = async (code: string) => {
    await manager.start(dir, () => true, undefined, undefined, undefined, {
      refused: true,
      onSignedIn,
    });
    await vi.waitFor(() =>
      expect(manager.get(dir)?.phase).toBe('awaiting-code'),
    );
    manager.submit(dir, code, () => true);
  };
  await signIn('WRONG#CODE');
  await vi.waitFor(() => expect(manager.get(dir)?.phase).toBe('failed'));
  expect(onSignedIn).not.toHaveBeenCalled();
  await vi.waitFor(() => signIn('AUTH#STATE'));
  await vi.waitFor(() => expect(manager.get(dir)?.phase).toBe('completed'));
  expect(onSignedIn).toHaveBeenCalledOnce();
});

test('a CLI that closes input fails sign-in without an uncaught host error', async () => {
  const dir = makeTempDir('browser-login-closed-input-');
  const unhandled = vi.fn();
  process.prependListener('uncaughtException', unhandled);
  const manager = new BrowserCodeLoginManager({
    env: async () => process.env,
    spawn: (_command, _args, options) => {
      const child = spawn(
        process.execPath,
        [
          '-e',
          "require('fs').closeSync(0);console.log('https://claude.com/cai/oauth/authorize?state=S&code_challenge=C');console.log('Paste code here if prompted >');setTimeout(()=>{},10000)",
        ],
        { ...options, windowsHide: true },
      );
      // Windows can accept a write after the child closes fd 0. Close the
      // parent end too so the real stream reports the refused write.
      if (process.platform === 'win32') child.stdin.end();
      return child;
    },
    verify: async () => ({ state: 'unauthenticated' }),
    capabilities: async () => ({
      engine: 'claude',
      observedAt: new Date().toISOString(),
      evidence: [
        {
          mechanism: 'browser-code',
          argument: '--claudeai',
          observedCommand: ['claude', 'auth', 'login', '--help'],
          observedMatch: '--claudeai',
        },
      ],
    }),
  });
  managers.push(manager);
  try {
    await manager.start(dir, () => true);
    await vi.waitFor(() =>
      expect(manager.get(dir)?.phase).toBe('awaiting-code'),
    );
    manager.submit(dir, 'SAMPLE#CODE', () => true);
    await vi.waitFor(() =>
      expect(manager.get(dir)).toMatchObject({
        phase: 'failed',
        reason:
          'The code could not reach Claude. Check sign-in status before trying again.',
      }),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(unhandled).not.toHaveBeenCalled();
  } finally {
    process.removeListener('uncaughtException', unhandled);
    manager.close();
  }
});

test('the default account signs in under the environment its sessions run with, not a config home Station made up', async () => {
  const dir = makeTempDir('browser-login-default-dir-');
  const sessionHome = makeTempDir('browser-login-default-home-');
  const script = `import{writeFileSync}from'node:fs';import{join}from'node:path';console.log('https://claude.com/cai/oauth/authorize?state=STATE&code_challenge=CHALLENGE');console.log('Paste code here if prompted >');process.stdin.once('data',()=>{writeFileSync(join(process.env.SESSION_HOME,'seen.json'),JSON.stringify({configDir:process.env.CLAUDE_CONFIG_DIR??null}));process.exit(0);});`;
  const verify = vi.fn(
    async (_engine: string, _dir: string, _deps: unknown, home?: unknown) => {
      expect(home).toEqual({ SESSION_HOME: sessionHome });
      try {
        await readFile(join(sessionHome, 'seen.json'));
        return { state: 'authenticated' as const };
      } catch {
        return { state: 'unauthenticated' as const };
      }
    },
  );
  const manager = new BrowserCodeLoginManager({
    // The host's own environment: no config home override of its own.
    env: async () => {
      const { CLAUDE_CONFIG_DIR: _ignored, ...rest } = process.env;
      return rest;
    },
    spawn: (_command, _args, options) =>
      spawn(process.execPath, ['--input-type=module', '-e', script], {
        ...options,
        windowsHide: true,
      }),
    verify: verify as never,
    capabilities: async () => ({
      engine: 'claude',
      observedAt: new Date().toISOString(),
      evidence: [
        {
          mechanism: 'browser-code',
          argument: '--claudeai',
          observedCommand: ['claude', 'auth', 'login', '--help'],
          observedMatch: '--claudeai',
        },
      ],
    }),
  });
  managers.push(manager);
  const homeEnv = { SESSION_HOME: sessionHome };
  await manager.start(dir, () => true, homeEnv);
  await vi.waitFor(() =>
    expect(manager.get(dir, homeEnv)?.phase).toBe('awaiting-code'),
  );
  manager.submit(dir, 'AUTH#STATE', () => true, homeEnv);
  await vi.waitFor(() =>
    expect(manager.get(dir, homeEnv)?.phase).toBe('completed'),
  );
  // The CLI saw the session environment and no config home pointing at `dir`.
  expect(
    JSON.parse(await readFile(join(sessionHome, 'seen.json'), 'utf8')),
  ).toEqual({ configDir: null });
  // Both sign-in checks (before the spawn, after the exit) asked under it too.
  expect(verify).toHaveBeenCalledTimes(2);
});

const CLAUDE_BROWSER_CAPABILITY = async () => ({
  engine: 'claude' as const,
  observedAt: new Date().toISOString(),
  evidence: [
    {
      mechanism: 'browser-code' as const,
      argument: '--claudeai',
      observedCommand: ['claude', 'auth', 'login', '--help'],
      observedMatch: '--claudeai',
    },
  ],
});

test('Claude accepts its compact authorization prompt only on the provider endpoint', async () => {
  const dir = makeTempDir('browser-login-compact-');
  const token = 'r-' + 'a'.repeat(43);
  const link = `https://claude.ai/oauth/authorize?${token}`;
  const invalid = [
    link.replace('claude.ai', 'claude.ai.example.org'),
    link.replace('claude.ai', 'claude.ai:8443'),
    link.replace('claude.ai', 'user@claude.ai'),
    link.replace('/oauth/authorize', '/other'),
    link.replace('claude.ai', 'claude.com'),
    link.slice(0, -1),
    link + '&extra=1',
    link + '#fragment',
  ];
  // An earlier, invalid URL must not win over the real prompt.
  const manager = new BrowserCodeLoginManager({
    env: async () => process.env,
    spawn: (_command, _args, options) =>
      spawn(
        process.execPath,
        [
          '-e',
          `console.log(${JSON.stringify([...invalid, 'Paste code here if prompted >', link].join('\n'))});process.stdin.resume();`,
        ],
        options,
      ),
    verify: async () => ({ state: 'unauthenticated' }),
    capabilities: CLAUDE_BROWSER_CAPABILITY,
    terminate: async (child) => {
      child.kill();
    },
  });
  managers.push(manager);
  await manager.start(dir, () => true);
  await vi.waitFor(() =>
    expect(manager.get(dir)).toMatchObject({
      phase: 'awaiting-code',
      verificationUri: link,
    }),
  );
  expect(manager.cancel(dir)?.phase).toBe('cancelled');
});

/** A login that prints its prompt and then waits, with a descendant of its own. */
const WAITING_LOGIN_WITH_DESCENDANT = (pidFile: string) =>
  `const{spawn}=require('node:child_process');const{writeFileSync}=require('node:fs');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});writeFileSync(${JSON.stringify(pidFile)},String(c.pid));console.log('https://claude.com/cai/oauth/authorize?state=S&code_challenge=C');console.log('Paste code here if prompted >');setInterval(()=>{},1000);`;

test('a retry waits until the cancelled login’s whole process tree is gone', async () => {
  const dir = makeTempDir('browser-login-cleanup-');
  const pidFile = join(dir, 'descendant.pid');
  const attempts = new LoginAttemptRegistry();
  const manager = new BrowserCodeLoginManager({
    env: async () => process.env,
    // Station's owned child, as production spawns it; the default termination
    // (the owned-process tree kill the Codex login uses) stops it.
    spawn: (command, args, options) => {
      expect(command).toBe('claude');
      void args;
      return spawnOwnedChild(
        process.execPath,
        ['-e', WAITING_LOGIN_WITH_DESCENDANT(pidFile)],
        { env: options.env, stdio: ['pipe', 'pipe', 'pipe'] },
      ).proc as never;
    },
    verify: async () => ({ state: 'unauthenticated' }),
    capabilities: CLAUDE_BROWSER_CAPABILITY,
    attempts,
  });
  managers.push(manager);
  await manager.start(dir, () => true);
  await vi.waitFor(() => expect(manager.get(dir)?.phase).toBe('awaiting-code'));
  await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true));
  const descendant = Number(await readFile(pidFile, 'utf8'));
  const alive = () => {
    try {
      process.kill(descendant, 0);
      return true;
    } catch {
      return false;
    }
  };
  expect(alive()).toBe(true);

  manager.cancel(dir);
  // Straight away the tree is still being stopped: a retry is refused rather
  // than starting a second login beside it.
  await expect(manager.start(dir, () => true)).rejects.toThrow(
    /still stopping/,
  );

  // Once cleanup is confirmed a retry is accepted, and the descendant is gone.
  await vi.waitFor(
    async () => {
      await manager.start(dir, () => true);
    },
    { timeout: 20_000, interval: 250 },
  );
  expect(alive()).toBe(false);
}, 60_000);

test('a cancel by attempt id before the start spawns leaves nothing running, and only that attempt is stopped', async () => {
  const dir = makeTempDir('browser-login-attempt-');
  const attempts = new LoginAttemptRegistry();
  const spawned = vi.fn();
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const manager = new BrowserCodeLoginManager({
    env: async () => process.env,
    spawn: (() => {
      spawned();
      throw new Error('must not spawn');
    }) as never,
    verify: async () => {
      await hold;
      return { state: 'unauthenticated' };
    },
    capabilities: CLAUDE_BROWSER_CAPABILITY,
    attempts,
  });
  managers.push(manager);

  const starting = manager.start(
    dir,
    () => true,
    undefined,
    'attempt-aaaaaaaa',
  );
  // Still asking the engine: nothing is registered, and the cancel by id lands.
  manager.cancel(dir, undefined, 'attempt-aaaaaaaa');
  release();
  const record = await starting;

  expect(record?.phase).toBe('cancelled');
  expect(spawned).not.toHaveBeenCalled();
  expect(manager.get(dir)).toBeUndefined();
  // And a start that arrives after the cancel is refused outright.
  expect(
    (await manager.start(dir, () => true, undefined, 'attempt-aaaaaaaa')).phase,
  ).toBe('cancelled');
});

test('two spellings of one credential directory are one login; a different namespace is another', async () => {
  const dir = makeTempDir('browser-login-spelling-');
  let spawned = 0;
  const manager = new BrowserCodeLoginManager({
    env: async () => process.env,
    spawn: (_c, _a, options) => {
      spawned += 1;
      return spawn(
        process.execPath,
        [
          '-e',
          "console.log('https://claude.com/cai/oauth/authorize?state=S&code_challenge=C');console.log('Paste code here if prompted >');setInterval(()=>{},1000)",
        ],
        { ...options, windowsHide: true },
      );
    },
    verify: async () => ({ state: 'unauthenticated' }),
    capabilities: CLAUDE_BROWSER_CAPABILITY,
    terminate: async (child) => {
      child.kill();
    },
  });
  managers.push(manager);
  const first = await manager.start(dir, () => true);
  const spelled = join(dir, '..', join(dir).split(/[\\/]/).pop() as string);
  const second = await manager.start(spelled, () => true);
  expect(second.startedAt).toBe(first.startedAt);
  // Two starts can share a millisecond; one more process cannot be shared.
  expect(spawned).toBe(1);
  await manager.start(dir, () => true, { SOME_HOME: dir });
  expect(spawned).toBe(2);
});

/** A Claude login that prints its link and waits, so a test can act on it. */
function waitingManager(options: { holdCapabilities?: Promise<void> } = {}) {
  const script = `console.log('https://claude.com/cai/oauth/authorize?state=S&code_challenge=C');console.log('Paste code here if prompted >');process.stdin.resume();setTimeout(()=>{},60000)`;
  const manager = new BrowserCodeLoginManager({
    env: async () => process.env,
    spawn: (_command, _args, spawnOptions) =>
      spawn(process.execPath, ['-e', script], {
        ...spawnOptions,
        windowsHide: true,
      }),
    verify: async () => ({ state: 'unauthenticated' }),
    capabilities: async () => {
      await options.holdCapabilities;
      return {
        engine: 'claude',
        observedAt: new Date().toISOString(),
        evidence: [
          {
            mechanism: 'browser-code',
            argument: '--claudeai',
            observedCommand: ['claude', 'auth', 'login', '--help'],
            observedMatch: '--claudeai',
          },
        ],
      };
    },
  });
  managers.push(manager);
  return manager;
}
const pinFor = (connectionId: string, dir: string) => ({
  connectionId,
  accountRef: null,
  engine: 'claude' as const,
  dir,
});

test('an attempt id cancels only the login in the namespace it was started in', async () => {
  const here = makeTempDir('browser-login-ns-a-');
  const elsewhere = makeTempDir('browser-login-ns-b-');
  const manager = waitingManager();
  await manager.start(
    here,
    () => true,
    undefined,
    'attempt-ns-aaaa',
    pinFor('claude', here),
  );
  await vi.waitFor(() =>
    expect(manager.get(here)?.phase).toBe('awaiting-code'),
  );

  // The right id with the wrong namespace stops nothing.
  manager.cancel(elsewhere, undefined, 'attempt-ns-aaaa');
  expect(manager.get(here)?.phase).toBe('awaiting-code');
  expect(manager.findByAttempt('attempt-ns-aaaa', elsewhere)).toBeUndefined();
  expect(manager.findByAttempt('attempt-ns-aaaa', here)).toBeDefined();

  manager.cancel(here, undefined, 'attempt-ns-aaaa');
  expect(manager.get(here)?.phase).toBe('cancelled');
});

test('a code goes to the attempt that was pinned, in its namespace and for its connection', async () => {
  const here = makeTempDir('browser-login-pin-a-');
  const elsewhere = makeTempDir('browser-login-pin-b-');
  const manager = waitingManager();
  await manager.start(
    here,
    () => true,
    undefined,
    'attempt-pin-aaaa',
    pinFor('claude', here),
  );
  await vi.waitFor(() =>
    expect(manager.get(here)?.phase).toBe('awaiting-code'),
  );

  // The same id under another namespace or another connection is not this attempt.
  expect(() =>
    manager.submitByAttempt(
      'attempt-pin-aaaa',
      'CODE#X',
      () => true,
      pinFor('claude', elsewhere),
    ),
  ).toThrow('no longer accepting');
  expect(() =>
    manager.submitByAttempt(
      'attempt-pin-aaaa',
      'CODE#X',
      () => true,
      pinFor('another', here),
    ),
  ).toThrow('no longer accepting');
  expect(manager.get(here)?.phase).toBe('awaiting-code');

  expect(
    manager.submitByAttempt(
      'attempt-pin-aaaa',
      'CODE#X',
      () => true,
      pinFor('claude', here),
    ).phase,
  ).toBe('verifying');
});

test('a start that has not spawned yet still holds its connection’s namespace', async () => {
  const dir = makeTempDir('browser-login-pending-');
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const manager = waitingManager({ holdCapabilities: held });
  const starting = manager.start(
    dir,
    () => true,
    undefined,
    'attempt-pend-aaaa',
    pinFor('claude', dir),
  );
  // Asking the engine what it can do: nothing is live, but the start is under way.
  expect(manager.hasLive('claude')).toBe(true);
  expect(manager.hasLive('another')).toBe(false);
  release();
  await starting;
  expect(manager.hasLive('claude')).toBe(true);
  manager.cancel(dir, undefined, 'attempt-pend-aaaa');
  expect(manager.hasLive('claude')).toBe(false);
});

test('a cancel recorded for another namespace does not cancel the same id’s start here', async () => {
  const here = makeTempDir('browser-login-scope-a-');
  const elsewhere = makeTempDir('browser-login-scope-b-');
  const manager = waitingManager();
  // The cancel arrives before any pin or session exists, aimed at the wrong place.
  manager.cancel(elsewhere, undefined, 'attempt-scp-aaaa');

  await manager.start(
    here,
    () => true,
    undefined,
    'attempt-scp-aaaa',
    pinFor('claude', here),
  );

  await vi.waitFor(() =>
    expect(manager.get(here)?.phase).toBe('awaiting-code'),
  );
  // And a cancel for the right place still stops it before it spawns.
  const other = makeTempDir('browser-login-scope-c-');
  manager.cancel(other, undefined, 'attempt-scp-bbbb');
  manager.cancel(here, undefined, 'attempt-scp-bbbb');
  const cancelled = await manager.start(
    here,
    () => true,
    undefined,
    'attempt-scp-bbbb',
    pinFor('claude', here),
  );
  expect(cancelled.phase).toBe('cancelled');
});
