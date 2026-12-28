import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export interface ProjectOutsideHome {
  name: string;
  /** As people write it: `~/Station/harbor-map`. */
  folder: string;
}

const isWithin = (parent: string, path: string) => {
  const way = relative(parent, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
};

/** The real place, also of a folder that isn't there at the moment. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The Projects whose files lie outside a Station home, so that no backup of it
 * holds them. A Project that can't be read is left out: the backup itself
 * decides about broken files.
 */
export function projectsOutsideHome(
  homeDir: string,
  user: string = homedir(),
): ProjectOutsideHome[] {
  const root = join(homeDir, 'projects');
  const home = real(resolve(homeDir));
  let slugs: string[];
  try {
    slugs = readdirSync(root).sort();
  } catch {
    return [];
  }
  return slugs.flatMap((slug) => {
    let project: { name?: unknown; workingDirectory?: unknown };
    try {
      project = JSON.parse(
        readFileSync(join(root, slug, 'project.json'), 'utf8'),
      );
    } catch {
      return [];
    }
    const stored = project?.workingDirectory;
    if (typeof stored !== 'string' || !stored.trim()) return [];
    const folder = resolve(stored.trim().replace(/^~(?=$|[\\/])/, () => user));
    if (isWithin(home, real(folder))) return [];
    return [
      {
        name: typeof project.name === 'string' ? project.name : slug,
        folder:
          folder !== user && isWithin(user, folder)
            ? `~${folder.slice(user.length)}`
            : folder,
      },
    ];
  });
}

/** Said at the end of a backup, or nothing when it holds every Project. */
export function describeProjectsOutsideHome(
  projects: readonly ProjectOutsideHome[],
): string | undefined {
  const [first] = projects;
  if (!first) return undefined;
  return projects.length === 1
    ? `The Project ${first.name} keeps its files outside Station, in ${first.folder}. They aren't in this backup. Back up that folder as well.`
    : `${projects.length} Projects keep their files outside Station, for example ${first.folder}. They aren't in this backup. Back up those folders as well.`;
}
