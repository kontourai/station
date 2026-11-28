import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  fileTreeOps: { add: vi.fn() },
}));

// Passes through to the real filesystem unless a test arms one rejection, so
// the cases that can be driven for real stay real and only the errnos that
// cannot be produced portably (EACCES under a root test runner, EIO at all)
// are synthesized.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: vi.fn(actual.readdir),
    stat: vi.fn(actual.stat),
  };
});

const { readdir, stat } = await import('node:fs/promises');
const { createFsRoutes } = await import('../fs.js');

function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

function fakeDirectoryEntry(name: string, isDirectory = true) {
  // `as never`: the mock's resolved-value type is the generic-carrying
  // `Dirent<NonSharedBuffer>` of this @types/node, whose type parameter is
  // not exported; the structural fake satisfies every member the route uses.
  return { name, isDirectory: () => isDirectory } as never;
}

describe('FS Routes', () => {
  test('GET /browse returns directories for home', async () => {
    const app = createFsRoutes();
    const body = await json(await app.request('/browse'));
    expect(body.data.path).toBe(homedir());
    expect(Array.isArray(body.data.entries)).toBe(true);
  });
  test('GET /browse with explicit path', async () => {
    const app = createFsRoutes();
    const body = await json(await app.request('/browse?path=/tmp'));
    expect(body.data.path).toBe('/tmp');
  });

  // archive#3158 — the four cases below used to share one 404 reading "Path
  // not found or permission denied", which told a user on the project-creation
  // folder picker to check two unrelated things and gave the remedy for
  // neither. Each asserts its own cause; passing three of four is a fail.
  test('GET /browse reports a missing path as missing', async () => {
    const app = createFsRoutes();
    const res = await app.request('/browse?path=/nonexistent/path/xyz');
    expect(res.status).toBe(404);
    expect((await json(res)).error).toBe('Folder not found');
  });

  test('GET /browse reports an unreadable directory as permission denied', async () => {
    vi.mocked(readdir).mockRejectedValueOnce(errnoError('EACCES'));
    const app = createFsRoutes();
    const res = await app.request('/browse?path=/tmp');
    expect(res.status).toBe(403);
    expect((await json(res)).error).toBe(
      'Permission denied reading this folder',
    );
  });

  test('GET /browse treats EPERM as permission denied too', async () => {
    // EPERM is the Windows spelling of the very case this split exists to
    // name, and deleting `case 'EPERM'` reddened nothing — the weakest point
    // in the suite (archive#3158 review). The guard runs on Windows CI.
    vi.mocked(readdir).mockRejectedValueOnce(errnoError('EPERM'));
    const res = await createFsRoutes().request('/browse?path=/tmp');
    expect(res.status).toBe(403);
    expect((await json(res)).error).toBe(
      'Permission denied reading this folder',
    );
  });

  test('GET /browse reports an over-long path as a bad request', async () => {
    // Client input, not a server fault. It used to fall to the default
    // branch: a 500 plus an error-level write into the durable server log,
    // for a pasted path.
    vi.mocked(readdir).mockRejectedValueOnce(errnoError('ENAMETOOLONG'));
    const res = await createFsRoutes().request('/browse?path=/tmp');
    expect(res.status).toBe(400);
    expect((await json(res)).error).toContain('too long');
  });

  test('GET /browse reports an unusable path as a bad request, not a 500', async () => {
    // A NUL byte makes readdir throw a TypeError with ERR_INVALID_ARG_VALUE —
    // not an errno — so it reached the unclassified branch.
    const invalid = Object.assign(new TypeError('bad path'), {
      code: 'ERR_INVALID_ARG_VALUE',
    });
    vi.mocked(readdir).mockRejectedValueOnce(invalid);
    const res = await createFsRoutes().request('/browse?path=/tmp');
    expect(res.status).toBe(400);
    expect((await json(res)).error).toContain('not valid');
  });

  test('GET /browse reports a file path as a file, not as missing', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'fs-routes-')), 'notes.txt');
    writeFileSync(file, 'x');
    const app = createFsRoutes();

    const res = await app.request(
      `/browse?path=${encodeURIComponent(join(file, 'child'))}`,
    );

    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe(
      'That path is a file, not a directory',
    );
  });

  test('GET /browse does not claim not-found for an unclassified failure', async () => {
    vi.mocked(readdir).mockRejectedValueOnce(errnoError('EIO'));
    const app = createFsRoutes();
    const res = await app.request('/browse?path=/tmp');
    expect(res.status).toBe(500);
    expect((await json(res)).error).toBe('Folder could not be read');
  });

  // Regression: `~/<subdir>` must expand the tilde to the home directory, not
  // resolve relative to cwd (which produced <cwd>/~/<subdir> and 404'd, killing
  // autocomplete for every path past the first segment). Bare `~` always worked;
  // the gap was the subpath case.
  test('GET /browse expands ~ in a subpath, not relative to cwd', async () => {
    const app = createFsRoutes();
    const home = await json(await app.request('/browse?path=~'));
    const firstDir = home.data.entries[0];
    expect(firstDir).toBeDefined();

    const body = await json(
      await app.request(`/browse?path=~/${encodeURIComponent(firstDir.name)}`),
    );
    expect(body.success).toBe(true);
    expect(body.data.path).toBe(join(homedir(), firstDir.name));
    expect(body.data.path).not.toContain('/~/');
  });

  // The navigation contract: `parent` is server-derived so the UI never
  // re-encodes path semantics (its old POSIX-only `..` regex could not climb
  // backslash paths at all), `label` names navigation-only levels, and
  // `selectable: false` keeps those levels out of the Select button.
  test('GET /browse reports the POSIX root as the top of the hierarchy', async () => {
    const app = createFsRoutes();
    const body = await json(await app.request('/browse?path=/'));
    expect(body.data.path).toBe('/');
    expect(body.data.parent).toBeNull();
    expect(body.data.selectable).toBe(true);
  });

  test('GET /browse parents a POSIX listing at its dirname and carries entry paths', async () => {
    const app = createFsRoutes();
    const body = await json(await app.request('/browse?path=/tmp'));
    expect(body.data.path).toBe('/tmp');
    expect(body.data.parent).toBe('/');
    for (const entry of body.data.entries) {
      expect(entry.path).toBe(`/tmp/${entry.name}`);
    }
  });

  // Windows branches run on any CI host: the platform is injected at the
  // factory and `readdir`/`stat` are armed, so no real Windows filesystem is
  // required to prove the contract.
  test('GET /browse lists present Windows drives at the drives level', async () => {
    vi.mocked(stat).mockImplementation(async (path) => {
      if (path === 'C:\\' || path === 'D:\\') {
        return {} as import('node:fs').Stats;
      }
      throw errnoError('ENOENT');
    });
    try {
      const app = createFsRoutes({ platform: 'win32' });
      const body = await json(
        await app.request(`/browse?path=${encodeURIComponent('\\')}`),
      );

      expect(body.success).toBe(true);
      expect(body.data.path).toBe('\\');
      expect(body.data.label).toBe('This PC');
      expect(body.data.selectable).toBe(false);
      expect(body.data.parent).toBeNull();
      expect(body.data.entries).toEqual([
        { name: 'C:', path: 'C:\\', isDirectory: true },
        { name: 'D:', path: 'D:\\', isDirectory: true },
      ]);
    } finally {
      vi.mocked(stat).mockRestore();
    }
  });

  test('GET /browse parents a Windows drive root at the drives level', async () => {
    vi.mocked(readdir).mockResolvedValueOnce([
      fakeDirectoryEntry('Projects'),
      fakeDirectoryEntry('notes.txt', false),
    ]);
    const app = createFsRoutes({ platform: 'win32' });

    const body = await json(
      await app.request(`/browse?path=${encodeURIComponent('C:\\')}`),
    );

    expect(body.data.path).toBe('C:\\');
    expect(body.data.parent).toBe('\\');
    // Directories only, and the entry carries its full backslash-canonical
    // path so the picker never joins separators itself.
    expect(body.data.entries).toEqual([
      {
        name: 'Projects',
        path: 'C:\\Projects',
        isDirectory: true,
        isGitRepository: false,
      },
    ]);
  });

  test('GET /browse derives a Windows subdirectory parent and joins children', async () => {
    vi.mocked(readdir).mockResolvedValueOnce([fakeDirectoryEntry('app')]);
    const app = createFsRoutes({ platform: 'win32' });

    const body = await json(
      await app.request(`/browse?path=${encodeURIComponent('C:/Projects')}`),
    );

    // Forward slashes from the client normalize to the canonical backslash
    // form, so the picker's up-navigation and child paths agree regardless
    // of which separator the user typed.
    expect(body.data.path).toBe('C:\\Projects');
    expect(body.data.parent).toBe('C:\\');
    expect(body.data.entries).toEqual([
      {
        name: 'app',
        path: 'C:\\Projects\\app',
        isDirectory: true,
        isGitRepository: false,
      },
    ]);
  });

  test('GET /browse marks which folders are Git repositories, for a real folder and a worktree file', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'station-browse-git-'));
    try {
      mkdirSync(join(parent, 'a-repo', '.git'), { recursive: true });
      mkdirSync(join(parent, 'a-worktree'));
      writeFileSync(join(parent, 'a-worktree', '.git'), 'gitdir: elsewhere\n');
      mkdirSync(join(parent, 'a-plain-folder'));
      const body = await json(
        await createFsRoutes().request(
          `/browse?path=${encodeURIComponent(parent)}`,
        ),
      );
      const marked = Object.fromEntries(
        body.data.entries.map(
          (entry: { name: string; isGitRepository?: boolean }) => [
            entry.name,
            entry.isGitRepository,
          ],
        ),
      );
      expect(marked).toEqual({
        'a-plain-folder': false,
        'a-repo': true,
        'a-worktree': true,
      });
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test('GET /browse leaves folders past the check limit unmarked, never marked as not Git', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'station-browse-wide-'));
    try {
      for (let index = 0; index < 505; index += 1) {
        mkdirSync(join(parent, `d${String(index).padStart(3, '0')}`));
      }
      const body = await json(
        await createFsRoutes().request(
          `/browse?path=${encodeURIComponent(parent)}`,
        ),
      );
      const entries = body.data.entries as Array<{
        isGitRepository?: boolean;
      }>;
      expect(entries).toHaveLength(505);
      expect(
        entries.filter((entry) => entry.isGitRepository === false),
      ).toHaveLength(500);
      expect(
        entries.filter((entry) => !('isGitRepository' in entry)),
      ).toHaveLength(5);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
