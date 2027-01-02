import {
  chmodSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  PROJECT_LIBRARY_LIST_MAX_UPLOADS,
  PROJECT_LIBRARY_MAX_UPLOAD_BYTES,
  PROJECT_LIBRARY_UPLOAD_MAX_BYTES,
} from '@kontourai/station-contracts/project-library';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  ProjectLibraryUnavailableError,
  ProjectLibraryUploads,
} from '../../../services/projects/project-library-uploads.js';
import { libraryStation, PROJECT } from './helpers/project-library-fixture.js';

const makeTempDir = trackTempDirs();
const upload = '/api/projects/research/library/uploads';

test('refuses a declared length over 25 MB and a body longer than its declared length', async () => {
  const { app, home } = libraryStation();
  for (const declared of [PROJECT_LIBRARY_UPLOAD_MAX_BYTES + 1, 1]) {
    const response = await app.request(`${upload}?path=two.txt`, {
      method: 'PUT',
      body: '12',
      headers: { 'content-length': String(declared) },
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      code: 'library-file-too-large',
      persisted: false,
    });
  }
  expect(existsSync(join(home, 'project-library', PROJECT.id))).toBe(false);
});

test.each([
  '../x',
  '%2e%2e/x',
  '.private/x',
  '/absolute.txt',
  'C:/absolute.txt',
])('refuses a path that cannot stay in the Library: %s', async (path) => {
  const { app } = libraryStation();
  const query = path.startsWith('%') ? path : encodeURIComponent(path);
  expect(
    (
      await app.request(`${upload}?path=${query}`, {
        method: 'PUT',
        body: 'no',
      })
    ).status,
  ).toBe(400);
});

test('refuses reads and writes through a symlinked ancestor before creating directories', async () => {
  const { app, home } = libraryStation();
  const external = makeTempDir('library-ancestor-');
  const folder = join(home, 'project-library', PROJECT.id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(external, 'file.txt'), 'outside');
  symlinkSync(external, join(folder, 'link'), 'junction');
  expect(
    (
      await app.request(`${upload}?path=link%2Fnew%2Ffile.txt`, {
        method: 'PUT',
        body: 'no',
      })
    ).status,
  ).toBe(400);
  expect(existsSync(join(external, 'new'))).toBe(false);
  expect(
    (await app.request(`${upload}/content?path=link%2Ffile.txt`)).status,
  ).toBe(400);
});

test('over 2 GiB refuses with library-full and an overwrite counts only its size difference', async () => {
  const { app, home } = libraryStation();
  const folder = join(home, 'project-library', PROJECT.id);
  mkdirSync(folder, { recursive: true });
  for (
    let remaining = PROJECT_LIBRARY_MAX_UPLOAD_BYTES, index = 0;
    remaining > 0;
    index++
  ) {
    const bytes = Math.min(remaining, PROJECT_LIBRARY_UPLOAD_MAX_BYTES);
    const path = join(folder, `fixture-${index}.bin`);
    writeFileSync(path, '');
    truncateSync(path, bytes);
    remaining -= bytes;
  }
  const answer = await app.request(`${upload}?path=new.txt`, {
    method: 'PUT',
    body: 'one',
  });
  expect(answer.status).toBe(413);
  expect(await answer.json()).toMatchObject({
    code: 'library-full',
    persisted: false,
  });
  expect(existsSync(join(folder, 'new.txt'))).toBe(false);
  expect(
    (
      await app.request(`${upload}?path=fixture-0.bin`, {
        method: 'PUT',
        body: 'one',
      })
    ).status,
  ).toBe(201);
});

test('two uploads at the 2,000-file boundary admit exactly one', async () => {
  const { app, home } = libraryStation();
  const folder = join(home, 'project-library', PROJECT.id);
  mkdirSync(folder, { recursive: true });
  for (let index = 0; index < PROJECT_LIBRARY_LIST_MAX_UPLOADS - 1; index++)
    writeFileSync(join(folder, `fixture-${index}.txt`), '');
  const attempts = await Promise.all(
    ['note-a.txt', 'note-b.txt'].map((path) =>
      app.request(`${upload}?path=${path}`, { method: 'PUT', body: path }),
    ),
  );
  expect(attempts.map(({ status }) => status).sort()).toEqual([201, 413]);
  const refusal = attempts.find(({ status }) => status === 413)!;
  expect(await refusal.json()).toMatchObject({
    code: 'library-full',
    persisted: false,
  });
  expect(
    ['note-a.txt', 'note-b.txt'].filter((path) =>
      existsSync(join(folder, path)),
    ),
  ).toHaveLength(1);
  writeFileSync(join(folder, 'legacy-extra.txt'), '');
  const listed = await app.request('/api/projects/research/library');
  expect(listed.status).toBe(200);
  expect(await listed.json()).toMatchObject({ data: { truncated: true } });
});

test('delete rechecks the admitted operator before removing the bytes', async () => {
  let confirmations = Infinity;
  const { app, home } = libraryStation(() => confirmations-- > 0);
  expect(
    (
      await app.request(`${upload}?path=note.txt`, {
        method: 'PUT',
        body: 'one',
      })
    ).status,
  ).toBe(201);
  confirmations = 1;
  expect(
    (await app.request(`${upload}?path=note.txt`, { method: 'DELETE' })).status,
  ).toBe(404);
  expect(
    existsSync(join(home, 'project-library', PROJECT.id, 'note.txt')),
  ).toBe(true);
});

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'an upload the host refuses answers a permission refusal, not an invalid path',
  async () => {
    const { app, home } = libraryStation();
    const folder = join(home, 'project-library', PROJECT.id, 'locked');
    mkdirSync(folder, { recursive: true });
    chmodSync(folder, 0o555);
    try {
      const response = await app.request(`${upload}?path=locked%2Fnote.txt`, {
        method: 'PUT',
        body: 'note',
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        code: 'library-permission-denied',
        persisted: false,
      });
    } finally {
      chmodSync(folder, 0o755);
    }
    expect(existsSync(join(folder, 'note.txt'))).toBe(false);
  },
);

test.each([
  ['filesystem-unsupported', '0x6969'],
  ['proc-unavailable', undefined],
  ['coarse-timestamps', 'hfs'],
] as const)(
  'a host that cannot verify Library files answers 503 library-%s with its filesystem',
  async (reason, fsType) => {
    const { app } = libraryStation();
    const read = vi
      .spyOn(ProjectLibraryUploads.prototype, 'read')
      .mockRejectedValueOnce(
        new ProjectLibraryUnavailableError('cannot verify', reason, fsType),
      );
    try {
      const response = await app.request(`${upload}/content?path=note.txt`);
      expect(response.status).toBe(503);
      const body = (await response.json()) as {
        fsType?: string;
        error: string;
      };
      expect(body).toMatchObject({
        success: false,
        code: `library-${reason}`,
        persisted: false,
      });
      expect(body.fsType).toBe(fsType);
      expect(body.error).toMatch(/Library can't verify files/);
    } finally {
      read.mockRestore();
    }
  },
);
