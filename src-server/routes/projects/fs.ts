import { constants as fsConstants } from 'node:fs';
import { lstat, open, readdir, stat } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { Hono } from 'hono';
import { isOperatorInPersonNotAgent } from '../../security/coding-authority.js';
import { resolvePluginValidateSource } from '../../services/plugins/plugin-validate-source.js';
import { fileTreeOps } from '../../telemetry/metrics.js';
import { createLogger } from '../../utils/logger.js';
import { pathAccessFailure } from '../../utils/path-access-failure.js';
import { expandTilde } from '../../utils/paths.js';

const logger = createLogger({ name: 'fs-routes' });

/**
 * The Windows drive-listing level ("This PC"). A bare `\\` cannot be a real
 * browsable directory (on Windows it is the device-namespace prefix, where
 * `readdir` refuses it), so it can never shadow a user folder. Only the
 * win32 branch below ever interprets it; POSIX servers never emit it as a
 * `parent`, so they never need to receive it either.
 */
const WINDOWS_DRIVES_PATH = '\\';

/**
 * How many folders in one listing are checked for a Git marker, and how many
 * checks run at once. A listing wider than the cap leaves the rest unmarked,
 * which the client reads as "not known", never as "not a repository".
 */
const GIT_MARKER_CHECK_LIMIT = 500;
const GIT_MARKER_CHECK_CONCURRENCY = 32;
/** A worktree's `.git` file is one short line; read no more than this of it. */
const POINTER_READ_BYTES = 4096;

const DRIVE_ROOT_PATTERN = /^[A-Za-z]:\\?$/;
const DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

/** `C:\` and `C:/` are drive roots; the bare `C:` form is drive-RELATIVE
 * (the process's cwd on that drive) and must never be navigated to as a
 * root. */
function driveRoot(letter: string): string {
  return `${letter}:\\`;
}

/**
 * Navigation parent of a resolved listing path, or null when the listing is
 * the top of the hierarchy. Windows drive roots sit under the virtual drive
 * listing; a POSIX root IS the top. Everything else is plain `dirname`
 * (Windows UNC parents fall out of this and stay browsable-or-erroring like
 * any other path). `dirname` of a root returns the root itself, which is why
 * roots are matched first.
 */
function browseParentOf(platform: string, resolvedPath: string): string | null {
  if (platform === 'win32') {
    if (DRIVE_ROOT_PATTERN.test(resolvedPath)) return WINDOWS_DRIVES_PATH;
    const parent = win32.dirname(resolvedPath);
    return parent === resolvedPath ? null : parent;
  }
  if (resolvedPath === '/') return null;
  return posix.dirname(resolvedPath);
}

/**
 * A full child path for an entry: the resolved listing path plus the name,
 * joined with the listing's own separator so Windows paths stay backslash-
 * canonical (`C:\` + `Projects`, not `C:\/Projects`).
 */
function joinEntryPath(
  pathTools: typeof posix,
  resolvedPath: string,
  name: string,
): string {
  const endsWithSeparator = resolvedPath.endsWith(pathTools.sep);
  return `${endsWithSeparator ? resolvedPath : `${resolvedPath}${pathTools.sep}`}${name}`;
}

/** Drive letters that exist on this Windows host, checked in parallel. A
 * letter that errors (absent, no media, locked) is simply not listed. */
async function listWindowsDrives(): Promise<string[]> {
  const drives = await Promise.all(
    DRIVE_LETTERS.map(async (letter) => {
      try {
        await stat(driveRoot(letter));
        return letter;
      } catch {
        return null;
      }
    }),
  );
  return drives.filter((letter): letter is string => letter !== null);
}

/**
 * Whether `folder` is a Git repository by structure, not by name alone: its
 * `.git` is a real directory that holds a `HEAD` file, or a real file whose
 * "gitdir:" line names a directory that exists and holds one (a worktree's). An ordinary file or folder called `.git`
 * does not count, and a symlink named `.git` is never followed.
 */
async function isGitRepositoryByStructure(
  pathTools: typeof posix,
  folder: string,
): Promise<boolean> {
  try {
    const marker = pathTools.join(folder, '.git');
    // BigInt stats: a Windows file id does not fit a Number exactly, and two
    // different files can round to the same one.
    const info = await lstat(marker, { bigint: true });
    if (info.isDirectory())
      return (await lstat(pathTools.join(marker, 'HEAD'))).isFile();
    if (!info.isFile()) return false;
    // A worktree's pointer is exactly "gitdir: <path>" and trailing line
    // endings (Git strips those, and only those), and short. Anything else (no space after
    // the colon, a second line) is a file Git rejects, so it is not a repository.
    // The checks that decide it run on the file that was OPENED. Where the OS
    // has `O_NOFOLLOW` (POSIX) a link swapped in after the `lstat` is refused
    // at open, and `O_NONBLOCK` keeps a FIFO swapped in from blocking the open.
    // Windows has neither, so there the handle's identity is the guard. On both,
    // the handle must be a regular file and the very file `lstat` saw (device
    // and file id compared exactly, as BigInt), so a replacement between the
    // two reads as "not a repository", never as the replacement's contents.
    const handle = await open(
      marker,
      fsConstants.O_RDONLY |
        (fsConstants.O_NOFOLLOW ?? 0) |
        (fsConstants.O_NONBLOCK ?? 0),
    );
    let text: string;
    try {
      const opened = await handle.stat({ bigint: true });
      if (
        !opened.isFile() ||
        opened.size > BigInt(POINTER_READ_BYTES) ||
        opened.dev !== info.dev ||
        opened.ino !== info.ino
      )
        return false;
      const buffer = Buffer.alloc(POINTER_READ_BYTES + 1);
      const { bytesRead } = await handle.read(
        buffer,
        0,
        POINTER_READ_BYTES + 1,
        0,
      );
      if (bytesRead > POINTER_READ_BYTES) return false;
      text = buffer.toString('utf8', 0, bytesRead);
    } finally {
      await handle.close();
    }
    const match = /^gitdir: ([^\r\n\0]+)[\r\n]*$/.exec(text);
    const pointer = match?.[1];
    if (!pointer?.trim()) return false;
    // The path was read from folder metadata, not chosen by the operator.
    // Looking up a network or device path (UNC, \\?\, \\.\, an automount
    // root) can itself open a connection, so those are refused on the string,
    // before any filesystem call.
    const candidate = pathTools.isAbsolute(pointer)
      ? pointer
      : pathTools.resolve(folder, pointer);
    // The check only decides whether to look: the lookup uses the pointer's own
    // bytes, never the check's tidied copy (it trims the path).
    if (!resolvePluginValidateSource(candidate).ok) return false;
    // Windows drops trailing spaces and dots from every name before it opens
    // one, so a path ending in either would find a folder Git, which reads the
    // bytes as written, does not. Git rejects those pointers; so does this.
    if (
      pathTools === win32 &&
      pointer
        .split(/[\\/]/)
        .some((part) => part !== '.' && part !== '..' && /[ .]$/.test(part))
    )
      return false;
    const target = candidate;
    if (!(await stat(target)).isDirectory()) return false;
    return (await lstat(pathTools.join(target, 'HEAD'))).isFile();
  } catch {
    return false;
  }
}

/** Marks which of the first folders in a listing are Git repositories. */
async function markGitRepositories<T extends { path: string }>(
  pathTools: typeof posix,
  directories: T[],
): Promise<Array<T & { isGitRepository?: boolean }>> {
  const marked: Array<T & { isGitRepository?: boolean }> = [...directories];
  const limit = Math.min(directories.length, GIT_MARKER_CHECK_LIMIT);
  let next = 0;
  const worker = async () => {
    while (next < limit) {
      const index = next++;
      const entry = directories[index];
      if (!entry) continue;
      marked[index] = {
        ...entry,
        isGitRepository: await isGitRepositoryByStructure(
          pathTools,
          entry.path,
        ),
      };
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(GIT_MARKER_CHECK_CONCURRENCY, limit) },
      worker,
    ),
  );
  return marked;
}

export function createFsRoutes(options: { platform?: string } = {}) {
  const platform = options.platform ?? process.platform;
  const isWindows = platform === 'win32';
  const pathTools = isWindows ? win32 : posix;

  const app = new Hono();

  app.get('/browse', async (c) => {
    try {
      const pathParam = c.req.query('path') || '~';
      fileTreeOps.add(1, { op: 'browse' });
      const expandedPath = expandTilde(pathParam);

      if (isWindows && expandedPath === WINDOWS_DRIVES_PATH) {
        const drives = await listWindowsDrives();
        return c.json({
          success: true,
          data: {
            path: WINDOWS_DRIVES_PATH,
            label: 'This PC',
            selectable: false,
            parent: null,
            entries: drives.map((letter) => ({
              name: `${letter}:`,
              path: driveRoot(letter),
              isDirectory: true,
            })),
          },
        });
      }

      const resolvedPath = pathTools.resolve(expandedPath);
      const entries = await readdir(resolvedPath, { withFileTypes: true });
      const directories = entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => ({
          name: entry.name,
          path: joinEntryPath(pathTools, resolvedPath, entry.name),
          isDirectory: true,
        }))
        .sort((a, b) => {
          const aStartsWithDot = a.name.startsWith('.');
          const bStartsWithDot = b.name.startsWith('.');
          if (aStartsWithDot !== bStartsWithDot) {
            return aStartsWithDot ? 1 : -1;
          }
          return a.name.localeCompare(b.name);
        });

      return c.json({
        success: true,
        data: {
          path: resolvedPath,
          parent: browseParentOf(platform, resolvedPath),
          selectable: true,
          // Which folders are repositories is a fact about the host beyond
          // folder names, so only the authority New Project's own form needs
          // (the one `GET /api/coding/repos` asks for with no Project) gets
          // it. Every other caller gets the listing exactly as before.
          entries: isOperatorInPersonNotAgent(c.req.raw)
            ? await markGitRepositories(pathTools, directories)
            : directories,
        },
      });
    } catch (error: unknown) {
      // This is the project-creation folder picker, so it is on the first-run
      // path: the message here is the whole diagnosis a new user gets.
      const failure = pathAccessFailure(error, 'Folder');
      if (failure.status === 500) {
        logger.error('Directory browse failed', {
          error: error instanceof Error ? error.message : 'non-Error thrown',
        });
      }
      return c.json({ success: false, error: failure.error }, failure.status);
    }
  });

  return app;
}
