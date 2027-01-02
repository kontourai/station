import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import type {
  ProjectDeletionChannels,
  ProjectDeletionCount,
  ProjectDeletionPreview,
} from '@kontourai/station-contracts/project-deletion';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { isCanonicalPathWithin } from '../../utils/path-containment.js';
import { countWalkthroughs } from '../walkthroughs/walkthrough-service.js';
import { ProjectMemoryStore } from './project-memory-store.js';

type Count = () => number | Promise<number>;

/**
 * Everything that is stored in a Project's folder, which Delete removes as a
 * whole. A name that is missing here is still counted, as an other file, so
 * the question before Delete never leaves out something that goes.
 */
export const PROJECT_FOLDER_ENTRIES: ReadonlySet<string> = new Set([
  'project.json',
  'manifest.json',
  'layouts',
  'knowledge',
  'memory',
  'walkthroughs',
  'skills',
  'plugin-data',
]);

export interface ProjectDeletionSources {
  storage: Pick<IStorageAdapter, 'listLayouts' | 'listKnowledgeStoreRoots'>;
  homeDir: string;
  knowledgeDocuments?: Count;
  /** Absent when this Station has no Library. */
  libraryFiles?: Count;
  browserData?: () => boolean;
  terminalHistory?: () => Promise<boolean>;
  /** Reviews, proposed changes and Factory runs. */
  workRecords?: () => boolean;
  schedules?: Count;
  runningSessions?: Count;
  tasks?: Count;
  sessions?: Count;
  checkout?: () => Promise<'repository' | 'folder' | false>;
  /** The Project's folder, as a person reads it. */
  folder?: string;
  /** Copies of all data that failed updates left. */
  olderCopies?: () => Promise<'in-updates' | 'somewhere' | false>;
  /** Folders of something else inside this Project's own. */
  guests?: () => Promise<string[]>;
  /** Absent when this Station has no channels. */
  channels?: () => ProjectDeletionChannels;
  automations?: Count;
  /** Schedules that work here and don't belong to it. */
  schedulesHere?: Count;
  agents?: Count;
  /** A count that could not be read is reported as unknown, never as 0. */
  unreadable: (what: string, error: unknown) => void;
}

async function entries(path: string): Promise<string[]> {
  try {
    return (await readdir(path)).filter((name) => name !== '.DS_Store');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** What deleting `project` removes, stops and keeps, read from the records themselves. */
export async function readProjectDeletion(
  project: Pick<ProjectConfig, 'id' | 'slug'>,
  sources: ProjectDeletionSources,
): Promise<ProjectDeletionPreview> {
  const { storage, homeDir } = sources;
  const folder = join(homeDir, 'projects', project.slug);
  const known = async <T>(
    what: string,
    read: (() => T | Promise<T>) | undefined,
  ): Promise<T | null> => {
    if (!read) return null;
    try {
      return await read();
    } catch (error) {
      sources.unreadable(what, error);
      return null;
    }
  };
  const count = (what: string, read: Count | undefined) =>
    known<number>(what, read) as Promise<ProjectDeletionCount>;

  // An earlier Station stored a library inside the Project's folder. That one
  // goes with it; every other library keeps its place.
  const libraries = await known('knowledge libraries', async () => {
    const roots = storage
      .listKnowledgeStoreRoots()
      .filter(
        (root) =>
          root.scope.kind === 'project' &&
          (root.projectId
            ? root.projectId === project.id
            : root.scope.projectSlug === project.slug),
      );
    const goes = roots.filter((root) =>
      isCanonicalPathWithin(folder, root.storeRoot),
    );
    return {
      removed: goes.map((root) => root.storeRoot),
      kept: roots
        .filter((root) => !goes.includes(root))
        .map((root) => root.displayName),
    };
  });

  return {
    removes: {
      layouts: await count(
        'views',
        () => storage.listLayouts(project.slug).length,
      ),
      knowledgeDocuments: await count(
        'knowledge documents',
        sources.knowledgeDocuments,
      ),
      memoryNotes: await count(
        'memory notes',
        async () =>
          (await new ProjectMemoryStore(homeDir).listNotes(project.slug))
            .length,
      ),
      recordings: await count('recordings', () =>
        countWalkthroughs(homeDir, project.slug),
      ),
      skills: await count(
        'skills',
        async () => (await entries(join(folder, 'skills'))).length,
      ),
      appData: await count(
        'app data',
        async () => (await entries(join(folder, 'plugin-data'))).length,
      ),
      knowledgeLibraries: libraries?.removed.length ?? null,
      otherFiles: await count('other files', async () => {
        const inside = libraries?.removed ?? [];
        return (await entries(folder)).filter(
          (name) =>
            !PROJECT_FOLDER_ENTRIES.has(name) &&
            !inside.some((root) =>
              isCanonicalPathWithin(join(folder, name), root),
            ),
        ).length;
      }),
      ...(sources.libraryFiles
        ? { libraryFiles: await count('Library files', sources.libraryFiles) }
        : {}),
      ...(sources.browserData
        ? { browserData: await known('Browser data', sources.browserData) }
        : {}),
      ...(sources.terminalHistory
        ? {
            terminalHistory: await known(
              'terminal history',
              sources.terminalHistory,
            ),
          }
        : {}),
      ...(sources.workRecords
        ? { workRecords: await known('reviews', sources.workRecords) }
        : {}),
      schedules: await count('schedules', sources.schedules),
    },
    stops: {
      runningSessions: await count('running chats', sources.runningSessions),
    },
    keeps: {
      tasks: await count('Tasks', sources.tasks),
      sessions: await count('chats', sources.sessions),
      automations: await count('automations', sources.automations),
      ...(sources.schedulesHere
        ? { schedules: await count('schedules here', sources.schedulesHere) }
        : {}),
      agents: await count('agents', sources.agents),
      ...(sources.checkout
        ? { checkout: await known('checkout', sources.checkout) }
        : {}),
      ...(sources.folder ? { folder: sources.folder } : {}),
      ...(sources.olderCopies
        ? { olderCopies: await known('older copies', sources.olderCopies) }
        : {}),
      knowledgeLibraries: libraries?.kept ?? null,
    },
    ...(sources.guests
      ? { guests: await known('folders inside', sources.guests) }
      : {}),
    ...(sources.channels
      ? { channels: await known('channels', sources.channels) }
      : {}),
  };
}
