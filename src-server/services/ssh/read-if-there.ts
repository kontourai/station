import { readFileSync } from 'node:fs';

/**
 * The text of a file, or `undefined` when there is none. Only that counts as
 * missing. `existsSync` also says no about a file it can't look at, and what is
 * then made anew would take the place of what the owner once decided.
 */
export function readIfThere(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
