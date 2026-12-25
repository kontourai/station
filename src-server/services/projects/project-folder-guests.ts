import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { listProjectSlugs } from '../../domain/file-storage-helpers.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { isCanonicalPathWithin } from '../../utils/path-containment.js';
import { expandTilde } from '../../utils/paths.js';
import { ProjectBindingsStore } from './project-binding-store.js';
import { PROJECT_FOLDER_ENTRIES } from './project-deletion-preview.js';

export function hasCheckout(
  homeDir: string,
  project: Pick<ProjectConfig, 'id' | 'workingDirectory'>,
): boolean {
  return (
    // Only whether there is one.
    Boolean(project.workingDirectory) ||
    new ProjectBindingsStore(homeDir)
      .read()
      .bindings.some(({ projectId }) => projectId === project.id)
  );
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
