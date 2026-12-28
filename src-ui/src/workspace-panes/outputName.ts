import type { StationSessionOutputRow } from '@kontourai/station-contracts/session-inventory';

/** A file's own name, whichever way its path is written. */
export const basename = (path: string) => path.split(/[\\/]/).at(-1) || path;

/** What the agent called it, else the file's own name or the pull request. */
export function outputName({
  descriptor,
  label,
}: StationSessionOutputRow['output']): string {
  if (label) return label;
  return descriptor.kind === 'workspace-file'
    ? basename(descriptor.relativePath)
    : `${descriptor.repository.owner}/${descriptor.repository.name} #${descriptor.ref}`;
}
