import { sessionOutputLabel } from '@kontourai/station-basis-pane/session-inventory-view';
import type { StationSessionOutputRow } from '@kontourai/station-contracts/session-inventory';

/** A file's own name, whichever way its path is written. */
export const basename = (path: string) => path.split(/[\\/]/).at(-1) || path;

/** The dialog shows the full file path separately, below the title. */
export function outputName(output: StationSessionOutputRow['output']): string {
  const { label, descriptor } = output;
  return !label && descriptor.kind === 'workspace-file'
    ? basename(descriptor.relativePath)
    : sessionOutputLabel(output);
}
