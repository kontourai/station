import type {
  WorktreeCleanupPreservation,
  WorktreeUnsavedWork,
} from '@kontourai/station-contracts/workspace-isolation';

const PRESERVATION_LABEL = {
  submodules: 'Kept for submodules',
  'unsafe-config': 'Kept because of Git settings',
  'status-unavailable': 'Kept because changes could not be checked',
  'unsaved-work': 'Kept because its work isn’t saved anywhere else',
  'unfinished-operation': 'Kept because a Git merge or rebase isn’t finished',
  'other-branch': 'Kept because it is on another branch',
  'agent-failed': 'Kept because its agent failed',
};

const MAX_NAME = 32;
/** Station stops counting ignored files here. */
const MANY = 1000;

/** "node_modules/local", or its last part when that is too long for a line. */
function shortPlace(folder: string): string {
  const place = folder.replace(/\/$/, '');
  return place.length <= MAX_NAME ? place : `…/${shortName(place)}`;
}

/** The file's own name, cut in the middle so its ending stays readable. */
function shortName(path: string): string {
  const name = path.split('/').filter(Boolean).at(-1) ?? path;
  return name.length <= MAX_NAME
    ? name
    : `${name.slice(0, MAX_NAME - 13)}…${name.slice(-12)}`;
}

/**
 * "2 files and 1 commit aren’t saved anywhere else". One file is named, and
 * so is a file Git ignores: nothing else on the screen would mention it. A
 * repository inside the copy comes first.
 */
export function unsavedWorkLabel(
  unsaved: WorktreeUnsavedWork,
): string | undefined {
  const { commits, ignored = 0, repositories = 0 } = unsaved;
  if (unsaved.files + commits === 0) return undefined;
  const files = unsaved.files - repositories;
  const names = unsaved.names?.slice(repositories);
  const count = (value: number) => (value >= MANY ? `${value}+` : `${value}`);
  const name = names?.[0] && (files === 1 || ignored > 0) ? names[0] : '';
  const more = files - 1;
  const parts = [
    ...(repositories === 1 && unsaved.names?.[0]
      ? [`A Git repository in ${shortPlace(unsaved.names[0])}`]
      : repositories > 0
        ? [`${count(repositories)} Git repositories`]
        : []),
    ...(name ? [shortName(name)] : []),
    ...(name && more > 0
      ? [`${count(more)} more ${more === 1 ? 'file' : 'files'}`]
      : !name && files > 0
        ? [`${count(files)} ${files === 1 ? 'file' : 'files'}`]
        : []),
    ...(commits > 0
      ? [`${count(commits)} ${commits === 1 ? 'commit' : 'commits'}`]
      : []),
  ];
  const last = parts.pop();
  const what = parts.length > 0 ? `${parts.join(', ')} and ${last}` : last;
  return `${what} ${unsaved.files + commits === 1 ? 'isn’t' : 'aren’t'} saved anywhere else`;
}

/** Why a separate copy is still there. */
export function worktreePreservationLabel({
  reason,
  unsaved,
}: WorktreeCleanupPreservation): string {
  return (
    (reason === 'unsaved-work' && unsaved && unsavedWorkLabel(unsaved)) ||
    PRESERVATION_LABEL[reason]
  );
}
