import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createLogger } from '../../../utils/logger.js';
import { stopLiveProcessGroups } from '../../../utils/process-group-exec.js';
import { buildPlugin } from '../plugin-bundles.js';

const makeTempDir = trackTempDirs();
const originalPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = originalPath;
  stopLiveProcessGroups();
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test.skipIf(process.platform === 'win32')(
  'Station stopping takes npm along, with what npm started, and builds nothing',
  async () => {
    const plugin = realpathSync(makeTempDir('station-plugin-npm-stop-'));
    mkdirSync(join(plugin, 'src'));
    writeFileSync(join(plugin, 'src/index.tsx'), 'export default {};');
    const manifest = { name: 'shift-notes', version: '1.0.0' };
    writeFileSync(join(plugin, 'package.json'), JSON.stringify(manifest));
    writeFileSync(
      join(plugin, 'plugin.json'),
      JSON.stringify({ ...manifest, entrypoint: './src/index.tsx' }),
    );
    const bin = makeTempDir('station-plugin-npm-bin-');
    writeFileSync(
      join(bin, 'npm'),
      '#!/bin/sh\nsleep 8 &\necho "$$ $!" > pids.tmp && mv pids.tmp pids\nwait\n',
      { mode: 0o755 },
    );
    process.env.PATH = `${bin}:/usr/bin:/bin`;
    const logger = createLogger({ name: 'plugin-build-test' });

    const built = buildPlugin(plugin, 'shift-notes', logger);
    const failed = expect(built).rejects.toThrow(/^Build failed: npm couldn't/);
    await vi.waitFor(
      () => expect(existsSync(join(plugin, 'pids'))).toBe(true),
      { timeout: 5000 },
    );
    const pids = readFileSync(join(plugin, 'pids'), 'utf8')
      .trim()
      .split(' ')
      .map(Number);
    expect(pids.map(alive)).toEqual([true, true]);

    stopLiveProcessGroups();

    await failed;
    await vi.waitFor(() => expect(pids.map(alive)).toEqual([false, false]), {
      timeout: 5000,
    });
    expect(existsSync(join(plugin, 'dist'))).toBe(false);
  },
);
