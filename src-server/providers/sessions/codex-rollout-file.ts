/**
 * #6854: Codex compresses an idle session's `rollout-*.jsonl` to
 * `rollout-*.jsonl.zst` and removes the plain file. Both names are the same
 * rollout.
 */
const PLAIN = '.jsonl';
const COMPRESSED = '.jsonl.zst';

export function isCompressedCodexRollout(path: string): boolean {
  return path.endsWith(COMPRESSED);
}

export function isCodexRolloutName(path: string): boolean {
  return path.endsWith(PLAIN) || isCompressedCodexRollout(path);
}

/** The plain `.jsonl` name of a rollout, whichever form it is stored in. */
export function plainCodexRolloutName(path: string): string {
  return isCompressedCodexRollout(path) ? path.slice(0, -'.zst'.length) : path;
}

/** The same rollout's name in its other form. */
export function otherCodexRolloutName(path: string): string {
  return isCompressedCodexRollout(path)
    ? plainCodexRolloutName(path)
    : `${path}.zst`;
}
