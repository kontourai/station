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

import { execGitSync } from '../../../utils/git-exec.js';
import { spawnSignInProgram } from '../../connections/device-code-login.js';
import {
  GitHubSignInManager,
  gitKeepsOwnGitHubSignIn,
} from '../github-sign-in.js';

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
    account: async () => (has('signed-in') ? 'maya' : undefined),
    gitReady: async () => true,
    gitKeepsOwn: async () => false,
    onlyForStation: async () => false,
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
afterEach(() => {
  manager.close();
  vi.unstubAllEnvs();
});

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

/** Git's settings of a pretend person, in a home folder of their own. */
function gitSettings(...entries: Array<[string, string]>) {
  const home = temp('station-github-git-home-');
  const file = join(home, '.gitconfig');
  writeFileSync(file, '');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('XDG_CONFIG_HOME', home);
  vi.stubEnv('GIT_CONFIG_GLOBAL', file);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const [key, value] of entries)
    execGitSync(['config', '--file', file, '--add', key, value], { cwd: home });
}
const GITHUB = 'credential.https://github.com.helper';
const TOOL = "!'/Applications/GitHub Tools/gh' auth git-credential";

test.each<[string, boolean, Array<[string, string]>]>([
  ['nothing', false, []],
  [
    'the keychain for everything',
    false,
    [['credential.helper', 'osxkeychain']],
  ],
  [
    "GitHub's own tool",
    false,
    [
      [GITHUB, ''],
      [GITHUB, TOOL],
    ],
  ],
  [
    "the tool's Windows spelling",
    false,
    [[GITHUB, "!'C:\\GitHub CLI\\gh.exe' auth git-credential"]],
  ],
  [
    'a company helper for another address',
    false,
    [['credential.https://git.example.com.helper', 'company']],
  ],
  ['a company helper', true, [[GITHUB, 'company --github']]],
  ['a helper of a similar name', true, [[GITHUB, '!/opt/ghost/ghost auth']]],
  [
    'one for the address with a slash',
    true,
    [['credential.https://github.com/.helper', 'company']],
  ],
  [
    'one for shared snippets, which the tool replaces too',
    true,
    [['credential.https://gist.github.com.helper', 'company']],
  ],
  [
    'the tool, set up over an older helper',
    false,
    [
      [GITHUB, 'company'],
      [GITHUB, ''],
      [GITHUB, TOOL],
    ],
  ],
  ['nothing on purpose', true, [[GITHUB, '']]],
])('Git with %s: keeps its own is %s', async (_name, keeps, entries) => {
  gitSettings(...entries);
  expect(await gitKeepsOwnGitHubSignIn()).toBe(keeps);
});
