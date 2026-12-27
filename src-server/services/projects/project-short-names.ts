import { randomInt } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ProjectSlugConflict } from '@kontourai/station-contracts/project';
import { listProjectSlugs } from '../../domain/file-storage-helpers.js';
import { projectsNamedByDelegationGrants } from '../../security/confinement/delegation-grants.js';
import { errorMessage } from '../../utils/error-message.js';
import { AutomationStore } from '../automation/automation-store.js';
import { DiscordGatewayConfigurationStore } from '../discord/discord-gateway-config-store.js';
import type { EventStore } from '../orchestration/event-store.js';
import { workspacesOfSchedules } from '../scheduling/scheduler-ledger.js';
import { InboundWebhookConfigurationStore } from '../webhooks/inbound-webhook-store.js';
import { ProjectDeletionCleanup } from './project-deletion-cleanup.js';
import { reviewedProjects } from './project-deletion-stores.js';
import { ProposedChangeService } from './proposed-change-service.js';

/**
 * Tasks, chats, agents, automations and more can name their Project by its
 * short name, and stay when it is deleted. A new Project with that short name
 * would get them. So a short name isn't given out while something names it.
 *
 * This is worked out from what is there, not from a list: it also holds for
 * Projects that were deleted earlier, and a name is free again as soon as the
 * last thing that names it is gone.
 *
 * What only points at a Project doesn't count: boards, bookmarks, read marks,
 * and what a browser remembers. It gives the new one nothing of the old.
 * `project-short-names.scan.test.ts` asks for a decision about each place.
 */
export type ShortNameUse =
  | 'tasks'
  | 'chats'
  | 'agents'
  | 'automations'
  | 'schedules'
  | 'rules'
  | 'changes'
  | 'reviews'
  | 'folders'
  /** Its deletion isn't finished. */
  | 'deleting';

export interface ShortNameSource {
  use: ShortNameUse;
  /** For the log, when it can't be read. */
  what: string;
  /** One entry for each thing. Throws when that is unknown. */
  names(): readonly string[] | Promise<readonly string[]>;
}

export type ShortNameRemains = Readonly<Record<ShortNameUse, number>>;

export class ShortNameInUseError extends Error {
  constructor(
    private readonly takenSlug: string,
    private readonly suggestedSlug: string,
    private readonly known = true,
  ) {
    // Not by what: the caller may not be the one whose things they are.
    super(
      known
        ? `The short name “${takenSlug}” is already used. “${suggestedSlug}” is free.`
        : `Station can’t tell now whether the short name “${takenSlug}” is free. “${suggestedSlug}” is.`,
    );
    this.name = 'ShortNameInUseError';
  }

  /** What a route answers, with 409. */
  answer() {
    return {
      success: false as const,
      error: this.message,
      ...(this.known
        ? {
            data: {
              takenSlug: this.takenSlug,
              suggestedSlug: this.suggestedSlug,
            } satisfies ProjectSlugConflict,
          }
        : { code: 'project_short_name_unknown' }),
    };
  }
}

/** On a Mac, names that differ only in case are the same folder. */
const sameShortName = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();

const isAbsent = (error: unknown) =>
  ['ENOENT', 'ENOTDIR'].includes((error as { code: string }).code);

async function names(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch (error) {
    if (isAbsent(error)) return [];
    throw error;
  }
}

export class ProjectShortNames {
  constructor(
    private readonly homeDir: string,
    private readonly sources: readonly ShortNameSource[],
    private readonly report: (message: string, meta: object) => void,
  ) {}

  /** What an earlier Project of this name left. Throws when that is unknown. */
  async remains(slug: string): Promise<ShortNameRemains> {
    const count: Record<ShortNameUse, number> = {
      tasks: 0,
      chats: 0,
      agents: 0,
      automations: 0,
      schedules: 0,
      rules: 0,
      changes: 0,
      reviews: 0,
      folders: 0,
      deleting: 0,
    };
    for (const { use, names } of await this.used())
      count[use] += names.filter((name) => sameShortName(name, slug)).length;
    return count;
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
    if (!taken) throw new ShortNameInUseError(slug, unheardOf(slug), false);
    if (taken.has(slug.toLowerCase()))
      throw new ShortNameInUseError(slug, firstFree(slug, taken));
  }

  /** The Projects there are, by their folders: a damaged one stops nobody. */
  projects(): readonly string[] {
    return listProjectSlugs(this.homeDir);
  }

  private async taken(): Promise<Set<string>> {
    const used = await this.used();
    return new Set(
      [...this.projects(), ...used.flatMap(({ names }) => names)].map((name) =>
        name.toLowerCase(),
      ),
    );
  }

  /** Read once for a creation, however many names are tried. */
  private async used(): Promise<
    { use: ShortNameUse; names: readonly string[] }[]
  > {
    const used: { use: ShortNameUse; names: readonly string[] }[] = [];
    let unknown: unknown;
    for (const source of this.sources)
      try {
        used.push({ use: source.use, names: await source.names() });
      } catch (error) {
        unknown ??= error;
        // All of them, so that somebody can repair them at once.
        this.report(
          'Which short names are free is unknown, because something can’t be read',
          { what: source.what, error: errorMessage(error) },
        );
      }
    if (unknown !== undefined) throw unknown;
    return used;
  }
}

function firstFree(base: string, taken: ReadonlySet<string>): string {
  let name = base;
  for (let suffix = 2; taken.has(name.toLowerCase()); suffix++)
    name = `${base}-${suffix}`;
  return name;
}

/** Letters only: a number would look like the next one in a row. */
const unheardOf = (base: string) =>
  `${base}-${Array.from({ length: 6 }, () => 'bcdfghjkmnpqrstvwxz'[randomInt(19)]).join('')}`;

/** Says which file it is, and how it can still be known. */
function nameIn(
  path: string,
  text: string,
  field: string,
  of: (record: any) => unknown,
): string | undefined {
  try {
    const name = of(JSON.parse(text));
    return typeof name === 'string' ? name : undefined;
  } catch {
    // A damaged one may still say it. Inside a text the quotes are escaped.
    const said = new RegExp(`"${field}"\\s*:\\s*"([^"\\\\]+)"`).exec(text)?.[1];
    if (said) return said;
    throw new Error(`Damaged: ${path}`);
  }
}

/**
 * From the files themselves. Station's list of agents leaves a damaged one
 * out, and asks the engines for more.
 */
async function projectsOfAgents(homeDir: string): Promise<string[]> {
  const agents = join(homeDir, 'agents');
  const found: string[] = [];
  for (const agent of await names(agents)) {
    const path = join(agents, agent, 'agent.json');
    const text = await readFile(path, 'utf8').catch((error: unknown) => {
      if (isAbsent(error)) return undefined;
      throw error;
    });
    if (text === undefined) continue;
    const name = nameIn(path, text, 'project', (record) => record?.project);
    if (name) found.push(name);
  }
  return found;
}

/** Chats of Station's own agents, and imported ones, are kept as files too. */
async function chatFiles(
  homeDir: string,
): Promise<{ chatId: string; projectSlug: string }[]> {
  const agents = join(homeDir, 'agents');
  const files: string[] = [];
  for (const agent of await names(agents)) {
    const folder = join(agents, agent, 'memory', 'conversations');
    for (const file of await names(folder))
      if (file.endsWith('.json')) files.push(join(folder, file));
  }
  const chats: { chatId: string; projectSlug: string }[] = [];
  for (let from = 0; from < files.length; from += 64)
    await Promise.all(
      files.slice(from, from + 64).map(async (path) => {
        const projectSlug = nameIn(
          path,
          await readFile(path, 'utf8'),
          'projectSlug',
          (record) => record?.metadata?.projectSlug,
        );
        if (projectSlug)
          chats.push({ chatId: basename(path, '.json'), projectSlug });
      }),
    );
  return chats;
}

/** The names of work folders that aren't empty. */
async function foldersWithFiles(homeDir: string): Promise<string[]> {
  const workspaces = join(homeDir, 'workspaces');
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

/** From everything a Station keeps. Each is read when a Project is made. */
export function stationShortNames(station: {
  homeDir: string;
  events: Pick<EventStore, 'chatProjects'>;
  tasks(): readonly { projectId: string }[];
  report(message: string, meta: object): void;
}): ProjectShortNames {
  const { homeDir, report } = station;
  const there = (name: string | undefined): name is string => Boolean(name);
  return new ProjectShortNames(
    homeDir,
    [
      {
        use: 'tasks',
        what: 'Tasks',
        names: () => station.tasks().map(({ projectId }) => projectId),
      },
      {
        use: 'chats',
        what: 'chats',
        names: async () => {
          const chats = [
            ...(await chatFiles(homeDir)),
            ...(await station.events.chatProjects()),
          ];
          // A chat can be kept in both.
          const once = new Map(
            chats.map(({ chatId, projectSlug }) => [
              JSON.stringify([chatId, projectSlug.toLowerCase()]),
              projectSlug,
            ]),
          );
          return [...once.values()];
        },
      },
      {
        use: 'agents',
        what: 'agents',
        names: () => projectsOfAgents(homeDir),
      },
      {
        use: 'automations',
        what: 'automations',
        names: () => {
          const { rules, sources } = new AutomationStore(homeDir).read();
          return [
            ...sources.flatMap((source) => source.grants ?? []),
            ...rules.map(({ action }) => action),
          ].map(({ projectId }) => projectId);
        },
      },
      {
        use: 'automations',
        what: 'webhooks',
        names: () =>
          (new InboundWebhookConfigurationStore(homeDir).read().tokens ?? [])
            .flatMap((token) => token.starts ?? [])
            .map(({ projectSlug }) => projectSlug)
            .filter(there),
      },
      {
        use: 'schedules',
        what: 'schedules',
        names: () => workspacesOfSchedules(join(homeDir, 'scheduler')),
      },
      {
        use: 'rules',
        what: 'rules for delegated work',
        names: () => projectsNamedByDelegationGrants(homeDir),
      },
      {
        use: 'rules',
        what: 'Discord',
        names: () =>
          (
            new DiscordGatewayConfigurationStore(homeDir).read().identities ??
            []
          ).flatMap((identity) => identity.projectFileProjects ?? []),
      },
      {
        use: 'changes',
        what: 'proposed changes',
        names: () =>
          new ProposedChangeService(homeDir)
            .list()
            .map(({ projectId }) => projectId)
            .filter(there),
      },
      {
        use: 'reviews',
        what: 'reviews of pull requests',
        names: () => reviewedProjects(homeDir),
      },
      {
        use: 'folders',
        what: 'work folders',
        names: () => foldersWithFiles(homeDir),
      },
      {
        use: 'deleting',
        what: 'unfinished deletions',
        names: async () =>
          (
            await new ProjectDeletionCleanup(homeDir, {
              steps: [],
              report,
            }).unfinished()
          ).map(({ slug }) => slug),
      },
    ],
    report,
  );
}

/**
 * Said before somebody brings a Project back under its old short name, or
 * `undefined` when nothing of it is there. Names only what exists.
 */
export function describeShortNameRemains(
  name: string,
  remains: ShortNameRemains,
): string | undefined {
  const counted = (count: number, one: string) =>
    count ? [`${count} ${one}${count === 1 ? '' : 's'}`] : [];
  const things = [
    ...counted(remains.tasks, 'Task'),
    ...counted(remains.chats, 'chat'),
    ...counted(remains.agents, 'agent'),
    ...counted(remains.automations, 'automation'),
    ...counted(remains.schedules, 'schedule'),
    ...counted(remains.rules, 'rule'),
    ...counted(remains.changes, 'proposed change'),
    ...counted(remains.reviews, 'review'),
    ...(remains.folders ? ['files in its folder'] : []),
  ];
  if (!things.length) return undefined;
  const last = things.pop()!;
  const list = things.length ? `${things.join(', ')} and ${last}` : last;
  return `“${name}” was here before. Its ${list} will belong to it again.`;
}
