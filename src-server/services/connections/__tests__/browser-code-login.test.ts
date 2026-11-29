import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { BrowserCodeLoginManager } from '../browser-code-login.js';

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

test('a CLI that closes input fails sign-in without an uncaught host error', async () => {
  const dir = makeTempDir('browser-login-closed-input-');
  const unhandled = vi.fn();
  process.prependListener('uncaughtException', unhandled);
  const manager = new BrowserCodeLoginManager({
    env: async () => process.env,
    spawn: (_command, _args, options) =>
      spawn(
        process.execPath,
        [
          '-e',
          "require('fs').closeSync(0);console.log('https://claude.com/cai/oauth/authorize?state=S&code_challenge=C');console.log('Paste code here if prompted >');setTimeout(()=>{},10000)",
        ],
        { ...options, windowsHide: true },
      ),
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
    await vi.waitFor(() => expect(manager.get(dir)?.phase).toBe('failed'));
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
  await manager.start(dir, () => true, { SESSION_HOME: sessionHome });
  await vi.waitFor(() => expect(manager.get(dir)?.phase).toBe('awaiting-code'));
  manager.submit(dir, 'AUTH#STATE', () => true);
  await vi.waitFor(() => expect(manager.get(dir)?.phase).toBe('completed'));
  // The CLI saw the session environment and no config home pointing at `dir`.
  expect(
    JSON.parse(await readFile(join(sessionHome, 'seen.json'), 'utf8')),
  ).toEqual({ configDir: null });
  // Both sign-in checks (before the spawn, after the exit) asked under it too.
  expect(verify).toHaveBeenCalledTimes(2);
});
