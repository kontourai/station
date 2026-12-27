import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  execGit,
  GitCloneIncomplete,
  spawnCancellableGit,
  spawnGit,
} from '../git-exec.js';

const temp = trackTempDirs();

test.skipIf(process.platform === 'win32')(
  'cancellable clone uses the same argv and sanitized environment as spawnGit and execGit',
  async () => {
    const cwd = temp('git-clone-parity-');
    const capture = join(cwd, 'capture.json');
    writeFileSync(
      join(cwd, 'git'),
      `#!/usr/bin/env node
const fs = require('node:fs');
if (!process.argv.includes('clone')) process.exit(1);
fs.writeFileSync(process.env.CLONE_CAPTURE, JSON.stringify({ args: process.argv.slice(2), env: process.env }));

`,
      { mode: 0o755 },
    );
    const options = {
      cwd,
      env: {
        PATH: `${cwd}:${process.env.PATH}`,
        CLONE_CAPTURE: capture,
        GIT_DIR: cwd,
      },
      hardening: { allowFileProtocol: true },
    };
    const args = ['clone', '--', join(cwd, 'mirror'), join(cwd, 'checkout')];
    const [status] = await once(spawnGit(args, options), 'close');
    expect(status).toBe(0);
    const normal = JSON.parse(readFileSync(capture, 'utf8'));
    await spawnCancellableGit(args, options, new AbortController().signal)
      .completed;
    expect(JSON.parse(readFileSync(capture, 'utf8'))).toEqual(normal);
    await execGit(args, options);
    expect(JSON.parse(readFileSync(capture, 'utf8'))).toEqual(normal);
    expect(normal.env.GIT_ALLOW_PROTOCOL).toBe('https:ssh:file');
    expect(normal.env.GIT_DIR).toBeUndefined();
  },
);

test.skipIf(process.platform === 'win32')(
  'cancellable clone rechecks authority after Git credential settings and before starting clone',
  () => {
    const cwd = temp('git-clone-current-');
    const path = join(cwd, 'git');
    writeFileSync(
      path,
      `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(process.argv.includes('clone') ? 'launched' : 'checked', '');
process.exit(1);

`,
      { mode: 0o755 },
    );
    const assertCurrent = vi.fn(() => {
      try {
        readFileSync(join(cwd, 'checked'));
      } catch {
        return;
      }
      throw new Error('Authority ended');
    });
    expect(() =>
      spawnCancellableGit(
        ['clone', '--', join(cwd, 'mirror'), 'checkout'],
        { cwd, env: { PATH: `${cwd}:${process.env.PATH}` }, assertCurrent },
        new AbortController().signal,
      ),
    ).toThrow('Authority ended');
    expect(assertCurrent).toHaveBeenCalledTimes(2);
    expect(() => readFileSync(join(cwd, 'launched'))).toThrow(/ENOENT/);
  },
);

test.skipIf(process.platform === 'win32').each([
  [
    "could not read Username for 'https://github.com': terminal prompts disabled",
    'github.com',
  ],
  [
    "could not read Password for 'https://maya:secret@github.com': terminal prompts disabled",
    'github.com',
  ],
  ["Authentication failed for 'https://github.com/a/b.git/'", undefined],
  ["repository 'https://github.com/a/b.git/' not found", undefined],
])(
  'a clone that failed says only which host git had no sign-in for: %s',
  async (output, host) => {
    const cwd = temp('git-clone-sign-in-');
    writeFileSync(
      join(cwd, 'git'),
      `#!/usr/bin/env node
if (process.argv.includes('clone')) console.error(${JSON.stringify(`Cloning into 'checkout'...\nfatal: ${output}`)});
process.exit(process.argv.includes('clone') ? 128 : 1);
`,
      { mode: 0o755 },
    );
    const failure = await spawnCancellableGit(
      ['clone', '--', 'https://github.com/a/b.git', 'checkout'],
      { cwd, env: { PATH: `${cwd}:${process.env.PATH}` } },
      new AbortController().signal,
    ).completed.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(GitCloneIncomplete);
    expect({ ...(failure as GitCloneIncomplete) }).toEqual(
      host ? { noSignInFor: host } : { noSignInFor: undefined },
    );
    expect(String((failure as Error).stack)).not.toContain('secret');
  },
);

test
  .skipIf(process.platform === 'win32')
  .each<[string, string | undefined, string[]]>([
    [
      'nothing',
      undefined,
      ['', "!'/station/tools/gh/bin/gh' auth git-credential"],
    ],
    ['an entry of their own', 'company --github', ['company --github']],
  ])(
  "Station's own GitHub tool is lent to one clone, over settings with %s",
  async (_name, own, expected) => {
    const cwd = temp('git-clone-lent-tool-');
    const home = temp('git-clone-lent-home-');
    const config = join(home, '.gitconfig');
    const key = 'credential.https://github.com.helper';
    writeFileSync(config, '');
    vi.stubEnv('GIT_CONFIG_GLOBAL', config);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    try {
      if (own) await execGit(['config', '--file', config, '--add', key, own]);
      const before = readFileSync(config, 'utf8');
      const capture = join(cwd, 'capture');
      const { stdout } = await execGit(['--exec-path']);
      writeFileSync(
        join(cwd, 'git'),
        `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args.includes('clone')) {
  const found = Object.keys(process.env).filter((name) => /^GIT_CONFIG_KEY_/.test(name) && process.env[name] === ${JSON.stringify(key)}).map((name) => process.env[name.replace('KEY', 'VALUE')]);
  require('node:fs').writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ found, named: args.join(' ').includes('/station/tools') }));
  process.exit(0);
}
process.exit(spawnSync(${JSON.stringify(join(stdout.trim(), 'git'))}, args, { stdio: 'inherit' }).status ?? 1);
`,
        { mode: 0o755 },
      );
      await spawnCancellableGit(
        ['clone', '--', 'https://github.com/a/b.git', 'checkout'],
        {
          cwd,
          env: { PATH: `${cwd}:${process.env.PATH}` },
          hardening: { githubTool: '/station/tools/gh/bin/gh' },
        },
        new AbortController().signal,
      ).completed;
      expect(JSON.parse(readFileSync(capture, 'utf8'))).toEqual({
        found: expected,
        named: false,
      });
      expect(readFileSync(config, 'utf8')).toBe(before);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
