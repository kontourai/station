import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { readWorkspaceFile } from '../native-output-declaration.js';

const makeTempDir = trackTempDirs();

test.skipIf(process.platform === 'win32')(
  'a named pipe is refused at once instead of holding the call',
  async () => {
    const root = realpathSync(makeTempDir('station-declared-pipe-'));
    const made = spawnSync('mkfifo', [join(root, 'pipe')], {
      windowsHide: true,
    });
    expect(made.status).toBe(0);
    await expect(
      readWorkspaceFile({ root, requestedPath: 'pipe', mediaType: undefined }),
    ).rejects.toThrow('regular workspace file');
  },
  10_000,
);
