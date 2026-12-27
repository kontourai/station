/**
 * The whole way with a real child process and a pretend `gh`. The real one is
 * never looked up: the lookup itself is stood in for.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';

const lookup = vi.hoisted(() => ({ program: '' }));
vi.mock('../../../providers/auth/cli-auth.js', async (original) => ({
  ...(await original<typeof import('../../../providers/auth/cli-auth.js')>()),
  cliProgramInvocation: (_command: string, args: readonly string[]) => ({
    command: process.execPath,
    args: [lookup.program, ...args],
  }),
}));

import { spawnSignInProgram } from '../../connections/device-code-login.js';
import { GitHubSignInManager } from '../github-sign-in.js';

const temp = trackTempDirs();
let dir: string;
let manager: GitHubSignInManager;
const has = (name: string) => existsSync(join(dir, name));

beforeEach(() => {
  dir = temp('station-github-sign-in-');
  lookup.program = join(dir, 'gh.cjs');
  writeFileSync(
    lookup.program,
    `const fs = require('node:fs'), at = (n) => ${JSON.stringify(dir)} + '/' + n;
const [, verb] = process.argv.slice(2);
if (verb === 'setup-git') fs.writeFileSync(at('git'), process.argv.slice(2).join(' '));
else {
  fs.writeFileSync(at('pid'), String(process.pid));
  fs.writeFileSync(at('terminal'), String(Boolean(process.stdin.isTTY || process.stderr.isTTY)));
  process.stderr.write('! First copy your one-time code: 4F2A-91CD\\nOpen this URL to continue in your web browser: https://github.com/login/device\\n');
  setInterval(() => { if (fs.existsSync(at('approved'))) { fs.writeFileSync(at('signed-in'), ''); process.exit(0); } }, 20);
}
`,
  );
  manager = new GitHubSignInManager({
    signedIn: async () => has('signed-in'),
    gitReady: async () => true,
    program: async () => ({ file: 'gh', env: { ...process.env } }),
    spawn: spawnSignInProgram,
    changed: () => {},
    now: Date.now,
    schedule: (run, delayMs) => {
      const timer = setTimeout(run, delayMs);
      return () => clearTimeout(timer);
    },
  });
});
afterEach(() => manager.close());

test('approving the code at GitHub is all it takes', async () => {
  manager.start(() => true);
  await vi.waitFor(() => expect(manager.status()?.userCode).toBe('4F2A-91CD'));
  expect(readFileSync(join(dir, 'terminal'), 'utf8')).toBe('false');
  writeFileSync(join(dir, 'approved'), '');
  await vi.waitFor(() => expect(manager.status()?.phase).toBe('completed'));
  expect(readFileSync(join(dir, 'git'), 'utf8')).toBe(
    'auth setup-git --hostname github.com',
  );
});

test('Cancel leaves no process behind', async () => {
  manager.start(() => true);
  await vi.waitFor(() => expect(manager.status()?.userCode).toBe('4F2A-91CD'));
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
  manager.cancel();
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), {
    timeout: 8_000,
  });
});
