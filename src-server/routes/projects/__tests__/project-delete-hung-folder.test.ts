/**
 * A folder on a network drive that hangs. Reading a FIFO that nobody writes
 * blocks in the system call, as a hung drive does: no timer can end it.
 */
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { AttachedPathProbe } from '../../../services/orchestration/attached-session-path-probe.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { createProjectRoutes } from '../projects.js';

const HANGING_CHILD = new URL(
  '../../../services/orchestration/__tests__/fixtures/attached-session-hanging-path-child.ts',
  import.meta.url,
);
const tempDir = trackTempDirs();
let home: string;
let drive: string;
let probe: AttachedPathProbe;
let app: ReturnType<typeof createProjectRoutes>;

beforeEach(async () => {
  home = tempDir('station-hung-folder-');
  drive = join(home, 'drive');
  mkdirSync(drive);
  probe = new AttachedPathProbe({
    childEntry: HANGING_CHILD,
    deadlineMs: 1_500,
  });
  const storage = new FileStorageAdapter(home);
  const projects = new ProjectService(storage);
  for (const slug of ['atlas', 'pier'])
    await projects.createProject({
      name: slug,
      slug,
      ...(slug === 'pier' ? { workingDirectory: drive } : {}),
    } as ProjectConfig);
  app = createProjectRoutes(projects, storage, home, {
    folders: probe,
  } as never);
});

afterEach(() => {
  probe.close();
  try {
    const { O_WRONLY, O_NONBLOCK } = constants;
    closeSync(openSync(join(drive, '.hang'), O_WRONLY | O_NONBLOCK));
  } catch {
    // Nobody reads it.
  }
});

async function body(response: Response) {
  return (await response.json()) as {
    data: { guests: string[] | null };
    error?: string;
  };
}

const preview = async () =>
  (await body(await app.request('/atlas/deletion-preview'))).data;

test('a folder that answers does not stand in the way', async () => {
  expect((await preview()).guests).toEqual([]);
  symlinkSync(join(home, 'projects', 'atlas'), join(home, 'link'));
  expect(await probe.realPath(join(home, 'link'))).toContain('atlas');
}, 40_000);

test.skipIf(process.platform === 'win32')(
  "while another Project's drive hangs, Station answers and Delete is refused",
  async () => {
    // Ready, so that only the drive is slow.
    expect(await probe.realPath(home)).toBeTruthy();
    execFileSync('mkfifo', [join(drive, '.hang')], { windowsHide: true });

    let asked = false;
    const question = preview().finally(() => {
      asked = true;
    });
    for (let i = 0; i < 5; i += 1)
      expect((await app.request('/atlas')).status).toBe(200);
    expect(asked).toBe(false);
    expect((await question).guests).toBeNull();

    const refused = await app.request('/atlas', { method: 'DELETE' });
    expect(refused.status).toBe(409);
    expect((await body(refused)).error).toContain('can’t tell');
    expect(existsSync(join(home, 'projects', 'atlas'))).toBe(true);
  },
  40_000,
);
