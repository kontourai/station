/**
 * Git for a first snapshot, with a history, a list and settings of Station's
 * own. The person's settings, templates, hooks and filters have no part in it;
 * the two that matter here are read once and handed over (`personSettings`).
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { TRACK_CHANGES_START } from '@kontourai/station-contracts/track-changes';
import { NO_GLOBAL_GIT_CONFIG_ENV } from '@kontourai/station-shared/git-no-global-config';
import { execGit } from '../../../utils/git-exec.js';

const GIT_MS = 10 * 60_000;
const EMAIL = 'station@station.local';

export type Git = (
  args: string[],
  input?: string,
  onWarning?: (said: string) => void,
) => Promise<string>;

export interface PersonSettings {
  /** The ignore rules a person keeps for all their folders. */
  excludesFile: string;
  branch: string;
}

/** Read in `scratch`, so no repository has a say in it. */
export async function personSettings(scratch: string): Promise<PersonSettings> {
  const read = (...args: string[]) =>
    execGit(['config', ...args], {
      cwd: scratch,
      encoding: 'utf-8',
      timeout: GIT_MS,
    })
      .then(({ stdout }) => stdout.trim())
      .catch(() => '');
  const [excludesFile, branch] = await Promise.all([
    read('--type=path', '--get', 'core.excludesFile'),
    read('--get', 'init.defaultBranch'),
  ]);
  return {
    excludesFile:
      excludesFile ||
      join(
        process.env.XDG_CONFIG_HOME || join(homedir(), '.config'),
        'git',
        'ignore',
      ),
    branch: branch || 'main',
  };
}

/** Settings of nobody: no file of the person's or the system's is read. */
const clean = (home: string): NodeJS.ProcessEnv => ({
  ...NO_GLOBAL_GIT_CONFIG_ENV,
  GIT_ATTR_NOSYSTEM: '1',
  GIT_LITERAL_PATHSPECS: '1',
  // An older git doesn't know the first two: then there is nothing here.
  HOME: home,
  XDG_CONFIG_HOME: home,
  LC_ALL: 'C',
  GIT_AUTHOR_NAME: TRACK_CHANGES_START.author,
  GIT_AUTHOR_EMAIL: EMAIL,
  GIT_COMMITTER_NAME: TRACK_CHANGES_START.author,
  GIT_COMMITTER_EMAIL: EMAIL,
});

/** An empty history in `at`, without a template of anybody. */
export async function initHistory(
  at: string,
  home: string,
  branch = 'main',
): Promise<void> {
  await execGit(
    ['init', '--quiet', '--template=', `--initial-branch=${branch}`],
    { cwd: at, encoding: 'utf-8', timeout: GIT_MS, env: clean(home) },
  );
}

/** Git on the history `gitDir` and the files of `folder`. */
export function cleanGit(
  folder: string,
  gitDir: string,
  home: string,
  excludesFile = '',
): Git {
  return async (args, input, onWarning) => {
    const { stdout, stderr } = await execGit(
      [
        `--git-dir=${gitDir}`,
        `--work-tree=${folder}`,
        '-c',
        `core.excludesFile=${excludesFile}`,
        '-c',
        'core.attributesFile=',
        '-c',
        'core.longpaths=true',
        ...args,
      ],
      {
        cwd: folder,
        encoding: 'utf-8',
        timeout: GIT_MS,
        maxBuffer: 64 * 1024 * 1024,
        env: clean(home),
        ...(input === undefined ? {} : { input }),
      },
    );
    onWarning?.(stderr);
    return stdout;
  };
}

export const names = (answer: string) => answer.split('\0').filter(Boolean);
