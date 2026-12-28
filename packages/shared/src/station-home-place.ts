import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** What a Station leaves in a data folder that it has set up. */
export const STATION_HOME_MARK = '.station-home-schema.json';

/** Nobody whose chats are in a folder is kept out of it, wherever it is. */
export const holdsStationData = (homeDir: string): boolean =>
  existsSync(join(homeDir, STATION_HOME_MARK));

/**
 * Where `path` really is, made already or not: links and drives followed.
 * Undefined when Windows doesn't say; the typed path is no answer then.
 */
export function realPath(path: string): string | undefined {
  const full = resolve(path);
  let there = full;
  while (!existsSync(there) && dirname(there) !== there) there = dirname(there);
  try {
    return join(realpathSync.native(there), relative(there, full));
  } catch {
    return undefined;
  }
}

/** Written as `\\server`, behind a drive letter, or reached through a link. */
export const isNetworkPath = (real: string): boolean => real.startsWith('\\\\');

const leftAlone = new Set<string>();
const spelled = (path: string) => `${resolve(path)}\\`.toLowerCase();

/** Windows: Station works here as before, and changes no owner and no right. */
export function leaveAlone(...paths: string[]): void {
  for (const path of paths) leftAlone.add(spelled(path));
}

export function isLeftAlone(path: string): boolean {
  const here = spelled(path);
  for (const place of leftAlone) if (here.startsWith(place)) return true;
  return false;
}
