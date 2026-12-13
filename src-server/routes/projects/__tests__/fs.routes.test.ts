import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  bindRuntimeLocalOperator,
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';

/** Every temporary tree is removed in an after-hook, even when a test fails before its own cleanup. */
const makeTempDir = trackTempDirs();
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
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
    readdir: vi.fn(actual.readdir),
    stat: vi.fn(actual.stat),
  };
});

const { lstat, open, readdir, stat } = await import('node:fs/promises');
const realFs =
  await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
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
      },
    ]);
  });

  describe('which folders are Git repositories', () => {
    const OPERATOR: RuntimeAuthenticatedRequestPrincipal = {
      kind: 'credential',
      credential: 'operator',
      authority: 'operator-credential',
      source: 'bearer',
    };
    const REMOTE_READ_ONLY: RuntimeAuthenticatedRequestPrincipal = {
      kind: 'credential',
      credential: 'phone',
      authority: 'device-credential',
      deviceId: 'phone',
      source: 'session',
      pairingSource: 'pairing-code',
    };
    // One of the owner's own paired devices on a personal Station: the auth
    // boundary stamps it `standing: 'owner-device'`, which binds the owner
    // flag. It differs from REMOTE_READ_ONLY in that one fact.
    const OWNER_DEVICE: RuntimeAuthenticatedRequestPrincipal = {
      ...REMOTE_READ_ONLY,
      credential: 'owner-phone',
      deviceId: 'owner-phone',
      standing: 'owner-device',
    };
    const INTERNAL: RuntimeAuthenticatedRequestPrincipal = {
      kind: 'internal',
      credential: 'internal-token',
      authority: undefined,
      source: 'bearer',
      locality: 'home-possession',
    };

    function listingAs(
      principal: RuntimeAuthenticatedRequestPrincipal,
      headers: Record<string, string> = {},
    ) {
      const app = new Hono();
      app.use('*', async (c, next) => {
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, principal);
        bindRuntimeLocalOperator(c.req.raw);
        await next();
      });
      app.route('/', createFsRoutes());
      return (path: string) =>
        app.request(`/browse?path=${encodeURIComponent(path)}`, { headers });
    }

    function marked(body: {
      data: { entries: Array<{ name: string; isGitRepository?: boolean }> };
    }) {
      return Object.fromEntries(
        body.data.entries.map((entry) => [entry.name, entry.isGitRepository]),
      );
    }

    // What a worktree's .git file may hold, and whether Git would accept it.
    // A pointer is looked up only after its path passes the network and device
    // path check, so the refused ones never reach the filesystem at all.
    const POINTERS: Record<string, { text: string; repository: boolean }> = {
      'crlf-worktree': {
        text: 'gitdir: ../main-git/worktrees/wt\r\n',
        repository: true,
      },
      'no-newline-worktree': {
        text: 'gitdir: ../main-git/worktrees/wt',
        repository: true,
      },
      'spaced-worktree': {
        text: 'gitdir: ../main git/worktrees/wt\n',
        repository: true,
      },
      'empty-pointer': { text: 'gitdir: ', repository: false },
      'empty-pointer-newline': { text: 'gitdir: \n', repository: false },
      'dangling-pointer': {
        text: 'gitdir: ../nowhere/at/all\n',
        repository: false,
      },
      'pointer-without-head': {
        text: 'gitdir: ../main-git\n',
        repository: false,
      },
      'trailing-space-pointer': {
        text: 'gitdir: ../main-git/worktrees/wt   \n',
        repository: false,
      },
      'trailing-space-no-newline-pointer': {
        text: 'gitdir: ../main-git/worktrees/wt   ',
        repository: false,
      },
      'trailing-dot-pointer': {
        text: 'gitdir: ../main-git/worktrees/wt.\n',
        repository: false,
      },
      'no-space-pointer': {
        text: 'gitdir:../main-git/worktrees/wt\n',
        repository: false,
      },
      'two-space-pointer': {
        text: 'gitdir:  ../main-git/worktrees/wt\n',
        repository: false,
      },
      'extra-line-pointer': {
        text: 'gitdir: ../main-git/worktrees/wt\nsecond line\n',
        repository: false,
      },
      // Git strips every trailing line ending (checked against real git below).
      'two-newlines-pointer': {
        text: 'gitdir: ../main-git/worktrees/wt\n\n',
        repository: true,
      },
      'oversized-pointer': {
        text: `gitdir: ../${'a'.repeat(5000)}\n`,
        repository: false,
      },
      'unc-pointer': {
        text: 'gitdir: \\\\127.0.0.1\\share\\repo\\.git\n',
        repository: false,
      },
      'unc-slashes-pointer': {
        text: 'gitdir: //127.0.0.1/share/repo/.git\n',
        repository: false,
      },
      'extended-pointer': {
        text: 'gitdir: \\\\?\\C:\\repo\\.git\n',
        repository: false,
      },
      'device-pointer': {
        text: 'gitdir: \\\\.\\C:\\repo\\.git\n',
        repository: false,
      },
      'nt-object-pointer': {
        text: 'gitdir: \\??\\UNC\\host\\share\n',
        repository: false,
      },
    };

    function folderOfRepositories() {
      const parent = makeTempDir('station-browse-git-');
      // A real repository, a worktree's pointer file, and three look-alikes.
      mkdirSync(join(parent, 'a-repo', '.git'), { recursive: true });
      writeFileSync(
        join(parent, 'a-repo', '.git', 'HEAD'),
        'ref: refs/heads/main\n',
      );
      // A worktree: its pointer names a git directory that exists, by a
      // relative path as git writes it.
      mkdirSync(join(parent, 'main-git', 'worktrees', 'wt'), {
        recursive: true,
      });
      writeFileSync(
        join(parent, 'main-git', 'worktrees', 'wt', 'HEAD'),
        'ref: refs/heads/wt\n',
      );
      mkdirSync(join(parent, 'a-worktree'));
      writeFileSync(
        join(parent, 'a-worktree', '.git'),
        'gitdir: ../main-git/worktrees/wt\n',
      );
      // Worktree pointers as Git reads them: the exact "gitdir: " prefix, one
      // line, an optional line ending, spaces in the path kept.
      mkdirSync(join(parent, 'main git', 'worktrees', 'wt'), {
        recursive: true,
      });
      writeFileSync(
        join(parent, 'main git', 'worktrees', 'wt', 'HEAD'),
        'ref: refs/heads/wt\n',
      );
      for (const [name, text] of Object.entries(POINTERS)) {
        mkdirSync(join(parent, name));
        writeFileSync(join(parent, name, '.git'), text.text);
      }
      mkdirSync(join(parent, 'text-file-called-git'));
      writeFileSync(
        join(parent, 'text-file-called-git', '.git'),
        'not a repository\n',
      );
      mkdirSync(join(parent, 'empty-git-folder', '.git'), { recursive: true });
      mkdirSync(join(parent, 'a-plain-folder'));
      return parent;
    }

    test('the operator in person is told which folders are repositories, by structure', async () => {
      const parent = folderOfRepositories();
      try {
        const body = await json(await listingAs(OPERATOR)(parent));
        expect(marked(body)).toEqual({
          'a-plain-folder': false,
          'a-repo': true,
          'a-worktree': true,
          'empty-git-folder': false,
          'main git': false,
          'main-git': false,
          'text-file-called-git': false,
          ...Object.fromEntries(
            Object.entries(POINTERS).map(([name, pointer]) => [
              name,
              pointer.repository,
            ]),
          ),
        });
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    });

    test('an owner device on a personal Station is told, as the operator in person is', async () => {
      const parent = folderOfRepositories();
      try {
        const asOperator = marked(
          await json(await listingAs(OPERATOR)(parent)),
        );
        const asOwnerDevice = marked(
          await json(await listingAs(OWNER_DEVICE)(parent)),
        );
        expect(asOwnerDevice).toEqual(asOperator);
        expect(asOwnerDevice['a-repo']).toBe(true);
        expect(asOwnerDevice['a-worktree']).toBe(true);
        expect(asOwnerDevice['a-plain-folder']).toBe(false);
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    });

    test('an owner device that an agent is driving is not told', async () => {
      const parent = folderOfRepositories();
      try {
        const body = await json(
          await listingAs(OWNER_DEVICE, {
            [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
          })(parent),
        );
        for (const entry of body.data.entries)
          expect(entry).not.toHaveProperty('isGitRepository');
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    });

    test.each([
      ['a read-only remote credential', REMOTE_READ_ONLY, {}],
      ["Station's internal principal acting for an agent", INTERNAL, {}],
      [
        "an agent's call on the operator's credential",
        OPERATOR,
        { [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL },
      ],
    ] as const)(
      '%s gets the listing as before, with no Git fact about any folder',
      async (_label, principal, headers) => {
        const parent = folderOfRepositories();
        try {
          const res = await listingAs(principal, { ...headers })(parent);
          expect(res.status).toBe(200);
          const body = await json(res);
          expect(
            body.data.entries.map((entry: { name: string }) => entry.name),
          ).toEqual(
            [
              'a-plain-folder',
              'a-repo',
              'a-worktree',
              'empty-git-folder',
              'main git',
              'main-git',
              'text-file-called-git',
              ...Object.keys(POINTERS),
            ].sort((a, b) => a.localeCompare(b)),
          );
          for (const entry of body.data.entries)
            expect(entry).not.toHaveProperty('isGitRepository');
        } finally {
          rmSync(parent, { recursive: true, force: true });
        }
      },
    );

    test('a symlink named .git is never followed', async (ctx) => {
      const parent = makeTempDir('station-browse-link-');
      try {
        const target = join(parent, 'elsewhere', '.git');
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, 'HEAD'), 'ref: refs/heads/main\n');
        mkdirSync(join(parent, 'linked'));
        try {
          symlinkSync(target, join(parent, 'linked', '.git'), 'dir');
        } catch {
          // Reported as skipped, not passed: nothing was proven on this host.
          ctx.skip('this host cannot make symlinks');
          return;
        }
        const body = await json(await listingAs(OPERATOR)(parent));
        expect(marked(body).linked).toBe(false);
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    });

    describe('a .git file replaced between the type check and the read', () => {
      // The pointer the replacement carries is a valid one: without the check
      // that binds the read to the file that was opened, the folder would be
      // reported as a repository on the strength of a file nobody inspected.
      const VALID = 'gitdir: ../main-git/worktrees/wt\n';

      function folderWithPointer(text: string) {
        const parent = makeTempDir('station-browse-swap-');
        mkdirSync(join(parent, 'main-git', 'worktrees', 'wt'), {
          recursive: true,
        });
        writeFileSync(
          join(parent, 'main-git', 'worktrees', 'wt', 'HEAD'),
          'ref: refs/heads/wt\n',
        );
        mkdirSync(join(parent, 'swapped'));
        writeFileSync(join(parent, 'swapped', '.git'), text);
        return parent;
      }

      /** Runs `replace` just before the next `open`, the way a concurrent
       * writer between the `lstat` and the `open` would. */
      function replaceBeforeOpen(replace: () => void) {
        vi.mocked(open).mockImplementationOnce(async (...args) => {
          replace();
          return realFs.open(...args);
        });
      }

      test('control: the replacement, in place from the start, is a repository', async () => {
        const parent = folderWithPointer(VALID);
        try {
          const body = await json(await listingAs(OPERATOR)(parent));
          expect(marked(body).swapped).toBe(true);
        } finally {
          rmSync(parent, { recursive: true, force: true });
        }
      });

      test('another regular file swapped in is not read as the marker', async () => {
        const parent = folderWithPointer('not a repository\n');
        try {
          const marker = join(parent, 'swapped', '.git');
          writeFileSync(join(parent, 'swapped', 'replacement'), VALID);
          replaceBeforeOpen(() =>
            renameSync(join(parent, 'swapped', 'replacement'), marker),
          );
          const body = await json(await listingAs(OPERATOR)(parent));
          expect(marked(body).swapped).toBe(false);
          expect(readFileSync(marker, 'utf8')).toBe(VALID);
        } finally {
          rmSync(parent, { recursive: true, force: true });
        }
      });

      test('two different Windows file ids that round to one Number are not the same file', async () => {
        const parent = folderWithPointer(VALID);
        // Distinct ids a JavaScript Number cannot tell apart (measured on a
        // real volume: both read back as 23925373026306332).
        const first = 23925373026306332n;
        const second = 23925373026306333n;
        expect(Number(first)).toBe(Number(second));
        const marker = join(parent, 'swapped', '.git');
        /** Stats as the route asks for them: exact when it asks for BigInt. */
        const withId = (stats: object, id: bigint, bigint: boolean) =>
          Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, {
            ino: bigint ? id : Number(id),
          });
        /** Give this one marker the ids \`lstat\` and the opened handle report. */
        const reportIds = (lstatId: bigint, openedId: bigint) => {
          vi.mocked(lstat).mockImplementation((async (
            path: string,
            options?: { bigint?: boolean },
          ) => {
            const stats = await realFs.lstat(path, options as never);
            return path === marker
              ? withId(stats, lstatId, options?.bigint === true)
              : stats;
          }) as never);
          vi.mocked(open).mockImplementation((async (
            path: string,
            ...rest: never[]
          ) => {
            const handle = await realFs.open(path, ...rest);
            if (path !== marker) return handle;
            const real = handle.stat.bind(handle);
            handle.stat = (async (options?: { bigint?: boolean }) =>
              withId(
                await real(options as never),
                openedId,
                options?.bigint === true,
              )) as never;
            return handle;
          }) as never);
        };
        try {
          reportIds(first, second);
          const different = await json(await listingAs(OPERATOR)(parent));
          expect(marked(different).swapped).toBe(false);

          // Control: the very same id on both sides is the same file.
          reportIds(second, second);
          const same = await json(await listingAs(OPERATOR)(parent));
          expect(marked(same).swapped).toBe(true);
        } finally {
          vi.mocked(lstat).mockImplementation(realFs.lstat as never);
          vi.mocked(open).mockImplementation(realFs.open as never);
          rmSync(parent, { recursive: true, force: true });
        }
      });

      test('a link swapped in is not followed', async (ctx) => {
        const parent = folderWithPointer('not a repository\n');
        try {
          writeFileSync(join(parent, 'swapped-target'), VALID);
          const link = join(parent, 'swapped', 'replacement');
          try {
            symlinkSync(join(parent, 'swapped-target'), link, 'file');
          } catch {
            ctx.skip('this host cannot make symlinks');
            return;
          }
          replaceBeforeOpen(() =>
            renameSync(link, join(parent, 'swapped', '.git')),
          );
          const body = await json(await listingAs(OPERATOR)(parent));
          expect(marked(body).swapped).toBe(false);
        } finally {
          rmSync(parent, { recursive: true, force: true });
        }
      });
    });

    test('folders past the check limit are left unmarked, never marked as not Git', async () => {
      const parent = makeTempDir('station-browse-wide-');
      try {
        for (let index = 0; index < 505; index += 1) {
          mkdirSync(join(parent, `d${String(index).padStart(3, '0')}`));
        }
        const body = await json(await listingAs(OPERATOR)(parent));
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

    test('a network or device path read from a pointer is never looked up', async () => {
      const parent = makeTempDir('station-browse-net-');
      try {
        for (const name of [
          'unc-pointer',
          'unc-slashes-pointer',
          'extended-pointer',
          'device-pointer',
          'nt-object-pointer',
        ]) {
          mkdirSync(join(parent, name));
          writeFileSync(join(parent, name, '.git'), POINTERS[name]?.text ?? '');
        }
        vi.mocked(stat).mockClear();

        const body = await json(await listingAs(OPERATOR)(parent));

        expect(Object.values(marked(body))).toEqual([
          false,
          false,
          false,
          false,
          false,
        ]);
        // The only lookups are the folder's own listing and entry checks, all
        // inside the listed folder. On Windows none names a host, a device or
        // an object-namespace path; on POSIX the same pointer text is only an
        // odd relative file name, so staying inside the folder is the claim.
        const looked = vi
          .mocked(stat)
          .mock.calls.map(([target]) => String(target));
        for (const target of looked) {
          expect(target === parent || target.startsWith(parent + sep)).toBe(
            true,
          );
          if (process.platform === 'win32')
            expect(target).not.toMatch(/127\.0\.0\.1|^[\\/]{2}|\\\?|\\\.|UNC/);
        }
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    });

    test('agrees with real git about which worktree pointers are a repository', async () => {
      const parent = makeTempDir('station-browse-agree-');
      const run = (cwd: string, ...args: string[]) =>
        execFileSync('git', args, {
          cwd,
          encoding: 'utf8',
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined },
        });
      try {
        const main = join(parent, 'main');
        mkdirSync(main);
        run(main, 'init', '-q', '-b', 'main');
        writeFileSync(join(main, 'f.txt'), 'x\n');
        run(main, 'add', 'f.txt');
        run(
          main,
          '-c',
          'user.name=t',
          '-c',
          'user.email=t@example.invalid',
          'commit',
          '-q',
          '-m',
          'i',
        );
        run(main, 'worktree', 'add', '-q', join(parent, 'real-wt'), '-b', 'wt');
        const exact = readFileSync(join(parent, 'real-wt', '.git'), 'utf8')
          .replace(/^gitdir: /, '')
          .replace(/\r?\n$/, '');
        const variants: Record<string, string> = {
          exact: `gitdir: ${exact}\n`,
          'no trailing newline': `gitdir: ${exact}`,
          crlf: `gitdir: ${exact}\r\n`,
          'one trailing space': `gitdir: ${exact} \n`,
          'trailing spaces and newline': `gitdir: ${exact}   \n`,
          'trailing spaces, no newline': `gitdir: ${exact}   `,
          'trailing dot': `gitdir: ${exact}.\n`,
          'no space after colon': `gitdir:${exact}\n`,
          'two spaces after colon': `gitdir:  ${exact}\n`,
          'extra line': `gitdir: ${exact}\nsecond\n`,
          'two newlines': `gitdir: ${exact}\n\n`,
        };
        const names = Object.keys(variants);
        names.forEach((name, index) => {
          mkdirSync(join(parent, `v${index}`));
          writeFileSync(
            join(parent, `v${index}`, '.git'),
            variants[name] ?? '',
          );
        });
        const body = await json(await listingAs(OPERATOR)(parent));
        const marks = marked(body);

        for (const [index, name] of names.entries()) {
          let gitAccepts = true;
          try {
            run(join(parent, `v${index}`), 'rev-parse', '--git-dir');
          } catch {
            gitAccepts = false;
          }
          expect(
            marks[`v${index}`],
            `${name}: Station says ${marks[`v${index}`]}, git says ${gitAccepts}`,
          ).toBe(gitAccepts);
        }
        // The controls really are the two sides of the question.
        expect(marks.v0).toBe(true);
        expect(marks.v4).toBe(false);
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    });
  });
});
