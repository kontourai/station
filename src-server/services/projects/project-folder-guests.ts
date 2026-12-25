import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import type { ProjectBinding } from '@kontourai/station-contracts/project-identity';
import { listProjectSlugs } from '../../domain/file-storage-helpers.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { withinDeadline } from '../../utils/bounded-async.js';
import { isCanonicalPathWithin } from '../../utils/path-containment.js';
import { expandTilde } from '../../utils/paths.js';
import {
  type AttachedPathProbe,
  sharedAttachedPathProbe,
} from '../orchestration/attached-session-path-probe.js';
import { ProjectBindingsStore } from './project-binding-store.js';
import { PROJECT_FOLDER_ENTRIES } from './project-deletion-preview.js';

/**
 * Reads folders in the helper process: one on a drive that no longer answers
 * would block Station itself.
 */
export type FolderReader = Pick<AttachedPathProbe, 'realPath' | 'repository'>;

/** The question before Delete doesn't wait longer than this for a slow drive. */
const REPOSITORY_LIMIT_MS = 2_000;

/**
 * What the Project works in and Delete leaves alone. A folder whose repository
 * can't be read in time is a folder: that is true either way.
 */
export async function projectCheckout(
  homeDir: string,
  project: Pick<ProjectConfig, 'id' | 'workingDirectory'>,
  folders: FolderReader = sharedAttachedPathProbe(),
  limitMs = REPOSITORY_LIMIT_MS,
): Promise<'repository' | 'folder' | false> {
  const folder =
    project.workingDirectory && resolve(expandTilde(project.workingDirectory));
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
    folders.repository(folder),
    limitMs,
    () => undefined,
  ).catch(() => undefined);
  return located ? 'repository' : 'folder';
}

/**
 * Folders a person chose that lie inside the folder Station keeps for this
 * Project: a checkout, another Project's documents, a library that isn't this
 * Project's. Delete removes that folder as a whole, so it can't go while one
 * of them is there. Throws while any of them can't be read.
 */
export async function guestsInProjectFolder(
  project: Pick<ProjectConfig, 'id' | 'slug'>,
  sources: {
    homeDir: string;
    storage: Pick<IStorageAdapter, 'getProject' | 'listKnowledgeStoreRoots'>;
    /** Where the Tasks of any Project work. */
    workspaceRoots: readonly string[];
  },
  folders: FolderReader = sharedAttachedPathProbe(),
): Promise<string[]> {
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
  const paths = [
    ...new Set(chosen.filter((path): path is string => Boolean(path))),
  ];
  // At once: the reader gives up on all of them when one doesn't answer.
  const found = await Promise.all(paths.map((path) => folders.realPath(path)));
  if (found.includes(undefined))
    throw new Error('A folder that Station works in did not answer');
  const inside = paths.filter((_, index) => {
    const at = found[index];
    // What isn't there can't be lost.
    return typeof at === 'string' && isCanonicalPathWithin(real, at);
  });
  return [...new Set(inside.map((path) => resolve(expandTilde(path))))].sort();
}
