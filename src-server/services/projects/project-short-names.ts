import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { InboundWebhookConfiguration } from '@kontourai/station-contracts/inbound-webhook';
import { listProjectSlugs } from '../../domain/file-storage-helpers.js';
import { AutomationStore } from '../automation/automation-store.js';
import type { EventStore } from '../orchestration/event-store.js';
import { InboundWebhookConfigurationStore } from '../webhooks/inbound-webhook-store.js';
import { ProjectDeletionCleanup } from './project-deletion-cleanup.js';

/**
 * Tasks, chats, agents and automations can name their Project by its short
 * name, and stay when it is deleted. A new Project with that short name would
 * get them. So a short name isn't given out while something still names it.
 *
 * This is worked out from what is there, not from a list: it also holds for
 * Projects that were deleted earlier, and a name is free again as soon as the
 * last thing that names it is gone.
 */
export interface ShortNameRemains {
  tasks: number;
  chats: number;
  agents: number;
  automations: number;
  /** Something lies in the work folder Station made for it. */
  files: boolean;
  /** Its deletion isn't finished. */
  deleting: boolean;
}

export interface ShortNameSources {
  homeDir: string;
  /** The Project each Task names. */
  taskProjects(): readonly string[];
  /** Chats by the short name they were last started with, in any spelling. */
  chatIds(slug: string): readonly string[];
  agentProjects(): Promise<readonly (string | undefined)[]>;
  automations(): ReturnType<AutomationStore['read']>;
  webhooks(): InboundWebhookConfiguration;
  /** The Projects whose deletion isn't finished. */
  deleting(): Promise<readonly string[]>;
}

export class ShortNameInUseError extends Error {
  constructor(
    readonly takenSlug: string,
    readonly suggestedSlug: string,
  ) {
    // Not by what: the caller may not be the one whose things they are.
    super(
      `The short name “${takenSlug}” is already used. “${suggestedSlug}” is free.`,
    );
    this.name = 'ShortNameInUseError';
  }
}

/** On a Mac, names that differ only in case are the same folder. */
export const sameShortName = (a: string | undefined, b: string) =>
  a?.toLowerCase() === b.toLowerCase();

async function names(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as { code: string }).code))
      return [];
    throw error;
  }
}

export class ProjectShortNames {
  constructor(private readonly sources: ShortNameSources) {}

  /** What an earlier Project of this name left. Throws when that is unknown. */
  async remains(slug: string): Promise<ShortNameRemains> {
    const { sources } = this;
    const its = (name: string | undefined) => sameShortName(name, slug);
    const { rules, sources: watched } = sources.automations();
    const grants = [
      ...watched.flatMap((source) => source.grants ?? []),
      ...rules.map(({ action }) => action),
    ].filter(({ projectId }) => its(projectId));
    const hooks = (sources.webhooks().tokens ?? [])
      .flatMap((token) => token.starts ?? [])
      .filter(({ projectSlug }) => its(projectSlug));
    return {
      tasks: sources.taskProjects().filter(its).length,
      chats: new Set([
        ...sources.chatIds(slug),
        ...(await this.chatFiles(slug)),
      ]).size,
      agents: (await sources.agentProjects()).filter(its).length,
      automations: grants.length + hooks.length,
      files: await this.hasFiles(slug),
      deleting: (await sources.deleting()).some(its),
    };
  }

  /** Nobody can say that it is free: a Project has it, something names it, or it can't be found out. */
  async isUsed(slug: string): Promise<boolean> {
    if (this.living(slug)) return true;
    return Object.values(await this.remains(slug)).some(Boolean);
  }

  /** `base`, or the first of `base-2`, `base-3`, … that is free. */
  async free(base: string): Promise<string> {
    try {
      if (!(await this.isUsed(base))) return base;
      for (let suffix = 2; suffix < 100; suffix++)
        if (!(await this.isUsed(`${base}-${suffix}`)))
          return `${base}-${suffix}`;
    } catch {
      // Something can't be read. A name nobody can have had is still free, so
      // that a damaged file doesn't keep anybody from making a Project.
    }
    return `${base}-${randomBytes(3).toString('hex')}`;
  }

  /** For a short name somebody chose. */
  async assertFree(slug: string): Promise<void> {
    if (await this.isUsed(slug).catch(() => true))
      throw new ShortNameInUseError(slug, await this.free(slug));
  }

  /** A Project has exactly this one. */
  isProject(slug: string): boolean {
    return listProjectSlugs(this.sources.homeDir).includes(slug);
  }

  private living(slug: string): boolean {
    return listProjectSlugs(this.sources.homeDir).some((name) =>
      sameShortName(name, slug),
    );
  }

  /** Chats of Station's own agents, and imported ones, are kept as files too. */
  private async chatFiles(slug: string): Promise<string[]> {
    const agents = join(this.sources.homeDir, 'agents');
    const ids: string[] = [];
    for (const agent of await names(agents)) {
      const folder = join(agents, agent, 'memory', 'conversations');
      for (const file of await names(folder)) {
        if (!file.endsWith('.json')) continue;
        const text = await readFile(join(folder, file), 'utf8');
        if (!text.toLowerCase().includes(JSON.stringify(slug.toLowerCase())))
          continue;
        try {
          const { id, metadata } = JSON.parse(text);
          if (sameShortName(metadata?.projectSlug, slug)) ids.push(String(id));
        } catch {
          // Damaged, and it names the Project.
          ids.push(file);
        }
      }
    }
    return ids;
  }

  private async hasFiles(slug: string): Promise<boolean> {
    const workspaces = join(this.sources.homeDir, 'workspaces');
    for (const name of await names(workspaces))
      if (
        sameShortName(name, slug) &&
        (await names(join(workspaces, name))).some(
          (entry) => entry !== '.DS_Store',
        )
      )
        return true;
    return false;
  }
}

/** From everything a Station keeps. Each is read when a Project is made. */
export function stationShortNames(station: {
  homeDir: string;
  events: Pick<EventStore, 'chatIdsOfProjectSlug'>;
  tasks(): readonly { projectId: string }[];
  agents(): Promise<readonly { project?: string }[]>;
}): ProjectShortNames {
  const { homeDir } = station;
  return new ProjectShortNames({
    homeDir,
    taskProjects: () => station.tasks().map(({ projectId }) => projectId),
    chatIds: (slug) => station.events.chatIdsOfProjectSlug(slug),
    agentProjects: async () =>
      (await station.agents()).map(({ project }) => project),
    automations: () => new AutomationStore(homeDir).read(),
    webhooks: () => new InboundWebhookConfigurationStore(homeDir).read(),
    deleting: () =>
      new ProjectDeletionCleanup(homeDir, {
        steps: [],
        report: () => {},
      }).unfinished(),
  });
}

/**
 * Said before somebody brings a Project back under its old short name, or
 * `undefined` when nothing of it is there. Names only what exists.
 */
export function describeShortNameRemains(
  name: string,
  { tasks, chats, agents, automations, files }: ShortNameRemains,
): string | undefined {
  const counted = (count: number, one: string) =>
    count ? [`${count} ${one}${count === 1 ? '' : 's'}`] : [];
  const things = [
    ...counted(tasks, 'Task'),
    ...counted(chats, 'chat'),
    ...counted(agents, 'agent'),
    ...counted(automations, 'automation'),
    ...(files ? ['files in its folder'] : []),
  ];
  if (!things.length) return undefined;
  const last = things.pop()!;
  const list = things.length ? `${things.join(', ')} and ${last}` : last;
  return `“${name}” was here before. Its ${list} will belong to it again.`;
}
