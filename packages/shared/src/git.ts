import { execFileSync } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { dirname, posix, resolve } from 'node:path';
import { outputDespiteHolder } from './windows-system-utility.mjs';

/**
 * macOS ships `/usr/bin/git` on every Mac, but without Apple's developer
 * tools it is only a stand-in: running it opens the system's "install the
 * command line developer tools" window.
 */
const APPLE_GIT = '/usr/bin/git';

/** `/var/empty` belongs to root and stays empty, so starting this is `ENOENT`. */
export const MISSING_GIT = '/var/empty/git';

/** The program a path starts, links followed; undefined when it starts none. */
export function programAt(path: string): string | undefined {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile() ? realpathSync(path) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The first git on the search path that can be started, by its full path. A
 * relative or empty folder is another one wherever git is started, so nothing
 * can be said of what is in it and it never counts.
 */
function firstGit(
  env: NodeJS.ProcessEnv,
  program: (path: string) => string | undefined = programAt,
): string | undefined {
  return (env.PATH ?? '/usr/bin:/bin')
    .split(posix.delimiter)
    .filter((directory) => posix.isAbsolute(directory))
    .map((directory) => posix.join(directory, 'git'))
    .find((path) => program(path) !== undefined);
}

/** What `xcode-select -p` answered, by the `DEVELOPER_DIR` it was asked with. */
const selectedDeveloperDirs = new Map<string, string | undefined>();

function askForDeveloperDir(chosen: string): string | undefined {
  try {
    return (
      execFileSync('/usr/bin/xcode-select', ['-p'], {
        encoding: 'utf-8',
        env: chosen ? { DEVELOPER_DIR: chosen } : {},
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        timeout: 2_000,
      }).trim() || undefined
    );
  } catch {
    return undefined;
  }
}

/**
 * The git program to start: `git`, or on a Mac whose only git is Apple's
 * stand-in, a path that does not exist. Every way of starting it then fails
 * with the `ENOENT` of a computer without git, and no window opens because
 * Station asked git something.
 *
 * The folders Apple documents (`xcode-select(1)`) are looked at on every call,
 * so tools installed later are noticed without a restart. Only when they hold
 * no git is `xcode-select -p` asked, once: it opens nothing, and it can name a
 * folder that is gone, so its answer counts only if git is in it.
 */
export function gitCommand(
  env: NodeJS.ProcessEnv = process.env,
  host: {
    platform: NodeJS.Platform;
    exists: (path: string) => boolean;
    /** The program a path starts, links followed; undefined for none. */
    program: (path: string) => string | undefined;
    developerDir: (env: NodeJS.ProcessEnv) => string | undefined;
  } = {
    platform: process.platform,
    exists: existsSync,
    program: programAt,
    developerDir: (asked) => {
      const key = asked.DEVELOPER_DIR ?? '';
      if (!selectedDeveloperDirs.has(key))
        selectedDeveloperDirs.set(key, askForDeveloperDir(key));
      return selectedDeveloperDirs.get(key);
    },
  },
): string {
  if (host.platform !== 'darwin') return 'git';
  const holdsGit = (directory: string) =>
    host.exists(posix.join(directory, 'usr/bin/git')) ||
    host.exists(posix.join(directory, 'Contents/Developer/usr/bin/git'));
  const chosen = env.DEVELOPER_DIR || '/var/db/xcode_select_link';
  if (holdsGit(chosen)) return 'git';
  const first = firstGit(env, host.program);
  if (!first || host.program(first) !== APPLE_GIT) return 'git';
  const selected = host.developerDir(env);
  if (selected && holdsGit(selected)) return 'git';
  // The default search, for tools installed after the question was asked.
  const installed =
    !env.DEVELOPER_DIR &&
    !host.exists('/var/db/xcode_select_link') &&
    [
      '/Applications/Xcode.app/Contents/Developer',
      '/Library/Developer/CommandLineTools',
    ].some(holdsGit);
  return installed ? 'git' : MISSING_GIT;
}

/**
 * The git that starts with `env`, by its full path: the first on the search
 * path that can be started, and never Apple's stand-in. It is the same program
 * from whatever folder it is started. Not for Windows, whose search is its own.
 */
export function gitProgram(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return gitCommand(env) === MISSING_GIT ? undefined : firstGit(env);
}

/**
 * Return a copy of `process.env` with `GIT_DIR`/`GIT_WORK_TREE` removed so an
 * inherited value can't silently retarget the spawned git at the wrong repo
 * (issue #104). Mirrors `src-server/utils/git-exec.ts#gitEnv`; kept local to
 * avoid a cross-package dependency from this leaf shared module.
 */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return env;
}

/** How long a question about a checkout on this computer may take. */
const GIT_ANSWER_LIMIT_MS = 5_000;

/** git gave no whole answer within its limit: a wedged git, or half a line. */
export class GitDidNotAnswerError extends Error {
  constructor(options?: ErrorOptions) {
    super('git did not answer in time', options);
    this.name = 'GitDidNotAnswerError';
  }
}

/**
 * Ask git one question in `cwd` and return its one line. A git that ended by
 * refusing (`not a git repository`) throws what Node reports.
 */
function git(args: string[], cwd: string): string {
  const env = gitEnv();
  let output: string;
  try {
    output = outputDespiteHolder(execFileSync, gitCommand(env), args, {
      cwd,
      encoding: 'utf-8' as const,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env,
      timeout: GIT_ANSWER_LIMIT_MS,
    });
  } catch (error) {
    const { code, status } = error as { code?: string; status?: unknown };
    if (code === 'ETIMEDOUT' && typeof status !== 'number')
      throw new GitDidNotAnswerError({ cause: error });
    throw error;
  }
  if (!/^[^\r\n]+\r?\n$/.test(output)) throw new GitDidNotAnswerError();
  return output.trim();
}

/**
 * The full HEAD sha of the checkout at `cwd`, bounded by `timeoutMs` so a
 * wedged git (credential helper, lock, network filesystem) cannot stall a
 * caller that runs unattended, such as a service supervisor. Uses the same
 * GIT_DIR/GIT_WORK_TREE-scrubbed environment as the helpers above. Throws when
 * git fails, times out, or answers with something that is not a sha.
 */
export function readGitHeadSha(cwd: string, timeoutMs = 5_000): string {
  const env = gitEnv();
  const sha = outputDespiteHolder(
    execFileSync,
    gitCommand(env),
    ['rev-parse', '--verify', 'HEAD'],
    {
      cwd,
      encoding: 'utf-8' as const,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env,
      timeout: timeoutMs,
    },
  ).trim();
  if (!/^[0-9a-f]{40,64}$/i.test(sha)) {
    throw new Error(`git rev-parse HEAD returned ${JSON.stringify(sha)}`);
  }
  return sha;
}

/**
 * Resolve git info from a hint directory. Falls back through process.argv
 * for bundled environments where import.meta.url may not resolve correctly.
 */
export function resolveGitInfo(hint?: string): {
  gitRoot: string;
  branch: string;
  hash: string;
  remote?: string;
} {
  const candidates = [hint, process.cwd()].filter(Boolean) as string[];
  const serverEntry = process.argv.find(
    (arg) => arg.includes('src-server') || arg.includes('dist-server'),
  );
  if (serverEntry) candidates.splice(1, 0, dirname(resolve(serverEntry)));

  let gitRoot: string | undefined;
  for (const directory of candidates) {
    try {
      gitRoot = git(['rev-parse', '--show-toplevel'], directory);
      break;
    } catch (error) {
      // Another folder would only wait for the same git again.
      if (error instanceof GitDidNotAnswerError) throw error;
    }
  }
  if (!gitRoot) throw new Error('Not a git repository');

  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], gitRoot);
  const hash = git(['rev-parse', 'HEAD'], gitRoot).substring(0, 7);

  let remote: string | undefined;
  try {
    remote = git(['remote', 'get-url', 'origin'], gitRoot);
  } catch {}

  return { gitRoot, branch, hash, remote };
}
