import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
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
  chatProjects(): readonly { chatId: string; projectSlug: string }[];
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

/** Every name that something uses now, one entry for each thing. */
interface UsedNames {
  projects: readonly string[];
  tasks: readonly string[];
  /** Chat ID to name. */
  chats: ReadonlyMap<string, string>;
  agents: readonly string[];
  automations: readonly string[];
  folders: readonly string[];
  deleting: readonly string[];
}

export class ProjectShortNames {
  constructor(private readonly sources: ShortNameSources) {}

  /** What an earlier Project of this name left. Throws when that is unknown. */
  async remains(slug: string): Promise<ShortNameRemains> {
    const used = await this.used();
    const count = (names: Iterable<string>) =>
      [...names].filter((name) => sameShortName(name, slug)).length;
    return {
      tasks: count(used.tasks),
      chats: count(used.chats.values()),
      agents: count(used.agents),
      automations: count(used.automations),
      files: count(used.folders) > 0,
      deleting: count(used.deleting) > 0,
    };
  }

  /** `base`, or the first of `base-2`, `base-3`, … that nothing uses. */
  async free(base: string): Promise<string> {
    const taken = await this.taken().catch(() => undefined);
    // Something can't be read. A name nobody can have had is still free, so
    // that a damaged file doesn't keep anybody from making a Project.
    return taken ? firstFree(base, taken) : unheardOf(base);
  }

  /** For a short name somebody chose. */
  async assertFree(slug: string): Promise<void> {
    const taken = await this.taken().catch(() => undefined);
    if (taken && !taken.has(slug.toLowerCase())) return;
    throw new ShortNameInUseError(
      slug,
      taken ? firstFree(slug, taken) : unheardOf(slug),
    );
  }

  /** A Project has exactly this one. */
  isProject(slug: string): boolean {
    return listProjectSlugs(this.sources.homeDir).includes(slug);
  }

  private async taken(): Promise<Set<string>> {
    const { chats, ...names } = await this.used();
    return new Set(
      [...Object.values(names).flat(), ...chats.values()].map((name) =>
        name.toLowerCase(),
      ),
    );
  }

  /** Read once for a creation, however many names are tried. */
  private async used(): Promise<UsedNames> {
    const { sources } = this;
    const { rules, sources: watched } = sources.automations();
    const chats = await this.chatFiles();
    for (const { chatId, projectSlug } of sources.chatProjects())
      chats.set(chatId, projectSlug);
    return {
      projects: listProjectSlugs(sources.homeDir),
      tasks: sources.taskProjects(),
      chats,
      agents: (await sources.agentProjects()).filter(
        (name) => name !== undefined,
      ),
      automations: [
        ...watched.flatMap((source) => source.grants ?? []),
        ...rules.map(({ action }) => action),
        ...(sources.webhooks().tokens ?? []).flatMap((token) =>
          (token.starts ?? []).map(({ projectSlug }) => ({
            projectId: projectSlug,
          })),
        ),
      ].flatMap(({ projectId }) => projectId ?? []),
      folders: await this.foldersWithFiles(),
      deleting: await sources.deleting(),
    };
  }

  /** Chats of Station's own agents, and imported ones, are kept as files too. */
  private async chatFiles(): Promise<Map<string, string>> {
    const agents = join(this.sources.homeDir, 'agents');
    const files: string[] = [];
    for (const agent of await names(agents)) {
      const folder = join(agents, agent, 'memory', 'conversations');
      for (const file of await names(folder))
        if (file.endsWith('.json')) files.push(join(folder, file));
    }
    const chats = new Map<string, string>();
    for (let from = 0; from < files.length; from += 64)
      await Promise.all(
        files.slice(from, from + 64).map(async (path) => {
          const text = await readFile(path, 'utf8');
          const name = projectOfChat(text);
          if (name) chats.set(basename(path, '.json'), name);
        }),
      );
    return chats;
  }

  /** The names of work folders that aren't empty. */
  private async foldersWithFiles(): Promise<string[]> {
    const workspaces = join(this.sources.homeDir, 'workspaces');
    const used: string[] = [];
    for (const name of await names(workspaces))
      if (
        (await names(join(workspaces, name))).some(
          (entry) => entry !== '.DS_Store',
        )
      )
        used.push(name);
    return used;
  }
}

function projectOfChat(text: string): string | undefined {
  try {
    const name = JSON.parse(text)?.metadata?.projectSlug;
    return typeof name === 'string' ? name : undefined;
  } catch {
    // A damaged one may still say it.
    return /"projectSlug"\s*:\s*"([^"\\]+)"/.exec(text)?.[1];
  }
}

function firstFree(base: string, taken: ReadonlySet<string>): string {
  let name = base;
  for (let suffix = 2; taken.has(name.toLowerCase()); suffix++)
    name = `${base}-${suffix}`;
  return name;
}

const unheardOf = (base: string) => `${base}-${randomBytes(3).toString('hex')}`;

/** From everything a Station keeps. Each is read when a Project is made. */
export function stationShortNames(station: {
  homeDir: string;
  events: Pick<EventStore, 'chatProjects'>;
  tasks(): readonly { projectId: string }[];
  agents(): Promise<readonly { project?: string }[]>;
}): ProjectShortNames {
  const { homeDir } = station;
  return new ProjectShortNames({
    homeDir,
    taskProjects: () => station.tasks().map(({ projectId }) => projectId),
    chatProjects: () => station.events.chatProjects(),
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
