import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { execGit, spawnCancellableGit, spawnGit } from '../git-exec.js';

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
