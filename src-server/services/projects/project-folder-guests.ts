import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import type { ProjectBinding } from '@kontourai/station-contracts/project-identity';
import { listProjectSlugs } from '../../domain/file-storage-helpers.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { withinDeadline } from '../../utils/bounded-async.js';
import { isCanonicalPathWithin } from '../../utils/path-containment.js';
import { expandTilde } from '../../utils/paths.js';
import { sharedAttachedPathProbe } from '../orchestration/attached-session-path-probe.js';
import type { RepositoryLookup } from '../orchestration/attached-session-repository.js';
import { ProjectBindingsStore } from './project-binding-store.js';
import { PROJECT_FOLDER_ENTRIES } from './project-deletion-preview.js';

/** The question before Delete doesn't wait longer than this for a slow drive. */
const REPOSITORY_LIMIT_MS = 2_000;

/**
 * What the Project works in and Delete leaves alone. A folder whose repository
 * can't be read in time is a folder: that is true either way.
 */
export async function projectCheckout(
  homeDir: string,
  project: Pick<ProjectConfig, 'id' | 'workingDirectory'>,
  // In the helper process: a folder on a drive that no longer answers would
  // block Station itself.
  locate: RepositoryLookup = (path) =>
    sharedAttachedPathProbe().repository(path),
  limitMs = REPOSITORY_LIMIT_MS,
): Promise<'repository' | 'folder' | false> {
  const folder = project.workingDirectory;
  let bound: ProjectBinding[] = [];
  try {
    bound = new ProjectBindingsStore(homeDir)
      .read()
      .bindings.filter(({ projectId }) => projectId === project.id);
  } catch (error) {
    if (!folder) throw error;
  }
  if (bound.some(({ kind }) => kind === 'git-checkout')) return 'repository';
  if (!folder) return bound.length > 0 ? 'folder' : false;
  const located = await withinDeadline(
    locate(folder),
    limitMs,
    () => undefined,
  ).catch(() => undefined);
  return located ? 'repository' : 'folder';
}

/**
 * Folders a person chose that lie inside the folder Station keeps for this
 * Project: a checkout, another Project's documents, a library that isn't this
 * Project's. Delete removes that folder as a whole, so it can't go while one
 * of them is there.
 */
export function guestsInProjectFolder(
  project: Pick<ProjectConfig, 'id' | 'slug'>,
  sources: {
    homeDir: string;
    storage: Pick<IStorageAdapter, 'getProject' | 'listKnowledgeStoreRoots'>;
    /** Where the Tasks of any Project work. */
    workspaceRoots: readonly string[];
  },
): string[] {
  const { homeDir, storage } = sources;
  const folder = join(homeDir, 'projects', project.slug);
  if (!existsSync(folder)) return [];
  const chosen: (string | undefined)[] = [
    ...sources.workspaceRoots,
    ...new ProjectBindingsStore(homeDir)
      .read()
      .bindings.map(({ path }) => path),
    ...storage
      .listKnowledgeStoreRoots()
      .filter(
        ({ scope, projectId }) =>
          scope.kind !== 'project' ||
          (projectId
            ? projectId !== project.id
            : scope.projectSlug !== project.slug),
      )
      .map(({ storeRoot }) => storeRoot),
  ];
  // By folder: reading them all at once would fail with the first damaged one.
  for (const slug of listProjectSlugs(homeDir))
    try {
      const { workingDirectory, knowledgeNamespaces } =
        storage.getProject(slug);
      // Expanded below, with the others.
      chosen.push(workingDirectory);
      if (slug !== project.slug)
        for (const { storageDir } of knowledgeNamespaces ?? [])
          chosen.push(storageDir);
    } catch (error) {
      // A Project that can't be read doesn't stop another one's Delete, unless
      // there is something in the folder that could be what it names.
      const unknown = readdirSync(folder).some(
        (name) => name !== '.DS_Store' && !PROJECT_FOLDER_ENTRIES.has(name),
      );
      if (unknown) throw error;
    }
  const real = realpathSync.native(folder);
  const inside = chosen.flatMap((path) => {
    if (!path) return [];
    const full = resolve(expandTilde(path));
    // What isn't there can't be lost.
    if (!existsSync(full)) return [];
    return isCanonicalPathWithin(real, realpathSync.native(full)) ? [full] : [];
  });
  return [...new Set(inside)].sort();
}
