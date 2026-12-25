import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What a `git` on the PATH can do wrong. `missing` writes nothing, so the PATH
 * must hold only `dir`.
 */
export type GitFault =
  | 'missing'
  | 'no developer tools'
  | 'slow'
  | 'other owner';

const SCRIPTS: Record<Exclude<GitFault, 'missing'>, string> = {
  // A new Mac: /usr/bin/git exists and only offers to install the real one.
  'no developer tools':
    'echo "xcode-select: note: No developer tools were found, requesting install." >&2; exit 1',
  // Longer than Station waits.
  slow: 'exec /bin/sleep 30',
  'other owner':
    'echo "fatal: detected dubious ownership in repository at \'/repo\'" >&2; exit 128',
};

/** Fills `dir` for one fault and returns it as the whole PATH. */
export function standInGitPath(dir: string, fault: GitFault): string {
  if (fault !== 'missing') {
    const file = join(dir, 'git');
    writeFileSync(file, `#!/bin/sh\n${SCRIPTS[fault]}\n`);
    chmodSync(file, 0o755);
  }
  return dir;
}
