/**
 * The folders of the tools Station fetched for itself. They are searched last,
 * so a copy the person has always comes first, and nothing outside Station's
 * own home names them. The paths stay the same from version to version.
 */
import { join, resolve } from 'node:path';
import { resolveHomeDir } from '../../utils/paths.js';

export const githubToolFolder = (home: string) =>
  join(home, 'tools', 'gh', 'bin');

export function stationToolFolders(home?: string): string[] {
  // This is only a PATH supplement. If the home cannot be admitted, never
  // search it, but keep the caller's existing programs available.
  try {
    return [githubToolFolder(home ?? resolveHomeDir())];
  } catch {
    return [];
  }
}

/** Whether the `gh` Station found is the one it fetched itself. */
export const isStationsGitHubTool = (
  file: string,
  home = resolveHomeDir(),
): boolean => resolve(file, '..') === resolve(githubToolFolder(home));
