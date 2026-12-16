import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSyncBounded } from './bounded-capture.mjs';
import { mergeBaseWith } from './git-ref.mjs';
import { readGitObjects } from './review-git.mjs';

const SOURCE = /(?:\.[cm]?[jt]sx?$|(?:^|\/)package\.json$)/;
const git = (args) =>
  execFileSyncBounded('git', args, { encoding: 'utf8', windowsHide: true });

// Raw object IDs keep partial staging, alternate Git indexes and filenames
// containing newlines out of the cat-file protocol.
function trackedSources(staged) {
  const base = staged ? null : mergeBaseWith('origin/main');
  if (!staged && !base)
    throw new Error('Cannot determine the merge base with origin/main');
  const fields = git([
    'diff',
    '--raw',
    '--no-abbrev',
    '--no-renames',
    '--no-relative',
    '-z',
    ...(staged ? ['--cached'] : [base]),
    '--',
  ]).split('\0');
  const changes = [];
  for (let i = 0; i < fields.length - 1; i += 2) {
    const [oldMode, mode, oldId, id, status] = fields[i].slice(1).split(' ');
    const file = fields[i + 1];
    if (status === 'U')
      throw new Error('Resolve unmerged files before checking implementation');
    if (!SOURCE.test(file) || !mode.startsWith('100')) continue;
    const before = oldMode.startsWith('100') ? oldId : null;
    const after = staged ? id : null;
    if (staged && /^0+$/.test(id)) throw new Error('Expected a staged blob');
    changes.push({ file, before, after });
  }
  return changes;
}

export function changedSources(staged) {
  const changes = trackedSources(staged);
  if (!staged) {
    const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']);
    for (const file of untracked.split('\0')) {
      if (SOURCE.test(file) && lstatSync(file).isFile()) changes.push({ file });
    }
  }
  const ids = [
    ...new Set(
      changes.flatMap(({ before, after }) => [before, after]).filter(Boolean),
    ),
  ];
  const bytes = readGitObjects(process.cwd(), ids);
  const blobs = new Map(
    ids.map((id, i) => {
      if (!bytes[i]) throw new Error('Missing source blob');
      return [id, bytes[i].toString('utf8')];
    }),
  );
  return changes.map(({ file, before, after }) => {
    if (
      !after &&
      (!lstatSync(file).isFile() || realpathSync(file) !== resolve(file))
    )
      throw new Error(`Refusing redirected source ${JSON.stringify(file)}`);
    return {
      file,
      before: before ? blobs.get(before) : '',
      after: after ? blobs.get(after) : readFileSync(file, 'utf8'),
    };
  });
}
