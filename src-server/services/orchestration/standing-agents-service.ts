import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import type {
  CreateStandingAgent,
  CreateStandingAgentRoutine,
  StandingAgentRecord,
  StandingAgentRoutineLink,
  UpdateStandingAgent,
} from '@kontourai/station-contracts/standing-agents';
import {
  GrantsFileStore,
  GrantsStoreUnavailableError,
} from '../plugins/grants-file-store.js';
import { SchedulerJobNotFoundError } from '../scheduling/builtin-scheduler.js';
import {
  SchedulerScheduleInvalidError,
  type SchedulerService,
} from '../scheduling/scheduler-service.js';

const JOB_PREFIX = 'standing-agent-';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ROUTINE_NAME = new RegExp(`^${JOB_PREFIX}(${UUID})-(${UUID})$`);
const ROUTINE_TURN = new RegExp(`^standing-agent:(${UUID}):scheduler:`);
const PREVIEW_OFF = 'The Standing Agents preview is off.';
const BINDING_UNAVAILABLE =
  'The routine’s Standing Agent binding is unavailable.';
const HOME_FULL_ACCESS =
  'Choose a home chat with restricted approvals. This chat uses Full access.';

type StoredAgent = StandingAgentRecord & { ownerId: string; removing?: true };
type State = Record<string, StoredAgent>;

export class StandingAgentError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 503,
    readonly publicMessage: string,
  ) {
    super(publicMessage);
  }
}

type Person = {
  userId: string;
  mayMutate(conversationId: string): boolean;
  recheck(): void;
};

type Ports = {
  homeDir: string;
  scheduler(): SchedulerService | undefined;
  enabled(): boolean;
  peers(): { id: string; name: string }[];
  chatHasFullAccess(conversationId: string): boolean;
  start(agent: StandingAgentRecord, person: Person): Promise<void>;
};

function publicRecord({
  ownerId: _owner,
  removing: _removing,
  ...agent
}: StoredAgent): StandingAgentRecord {
  return agent;
}

export function standingAgentRoutineTurnKey(
  jobName: string,
  key: string,
): string {
  const agentId = ROUTINE_NAME.exec(jobName)?.[1];
  return agentId ? `standing-agent:${agentId}:${key}` : key;
}

function routineLink(job: SchedulerJob): StandingAgentRoutineLink {
  return {
    id: job.name,
    name: job.displayName ?? job.name,
    enabled: job.enabled,
    cron: job.schedule?.kind === 'cron' ? job.schedule.expr : job.cron,
    nextRun: job.nextRun,
  };
}

function agentContext(agent: StandingAgentRecord): string {
  const notes = agent.memory.map((note) => note.text).join('\n\n');
  return [
    `Standing Agent: ${agent.name}`,
    agent.instructions,
    notes && `Memory notes:\n${notes}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function standingAgentSetupMessage(agent: StandingAgentRecord): string {
  return `${agentContext(agent)}\n\nAcknowledge setup. Wait for a message or routine before doing work.`;
}

export class StandingAgentsService {
  private readonly store: GrantsFileStore<State>;

  constructor(private readonly ports: Ports) {
    this.store = new GrantsFileStore<State>({
      filePath: join(ports.homeDir, 'config', 'standing-agents.json'),
      storeLabel: 'Standing Agents',
      emptyValue: {},
      makeUnavailableError: (path, detail, cause) =>
        new GrantsStoreUnavailableError(path, detail, { cause }),
      shapeProblems: (value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value))
          return ['Expected a map of Standing Agents.'];
        for (const [id, entry] of Object.entries(value)) {
          if (
            !entry ||
            entry.id !== id ||
            typeof entry.ownerId !== 'string' ||
            typeof entry.home?.conversationId !== 'string' ||
            typeof entry.home.started !== 'boolean' ||
            !['local', 'peer'].includes(entry.host?.kind) ||
            typeof entry.name !== 'string' ||
            typeof entry.instructions !== 'string' ||
            !Array.isArray(entry.memory) ||
            !Array.isArray(entry.channels)
          )
            return ['Invalid Standing Agent record.'];
        }
        return [];
      },
    });
  }

  inventory(userId: string, operator: boolean) {
    return {
      agents: Object.values(this.store.read())
        .filter((row) => row.ownerId === userId)
        .map(publicRecord),
      peers: operator ? this.ports.peers() : [],
    };
  }

  private owned(state: State, userId: string, id: string): StoredAgent {
    const agent = state[id];
    if (agent?.ownerId !== userId)
      throw new StandingAgentError(404, 'Standing Agent not found.');
    return agent;
  }

  read(userId: string, id: string): StandingAgentRecord {
    return publicRecord(this.owned(this.store.read(), userId, id));
  }

  async create(
    person: Person,
    input: CreateStandingAgent,
  ): Promise<StandingAgentRecord> {
    const id = randomUUID();
    const now = new Date().toISOString();
    const agent: StoredAgent = {
      id,
      ownerId: person.userId,
      name: input.name,
      agentSlug: input.agentSlug,
      instructions: input.instructions,
      host: input.host,
      home: {
        conversationId: input.conversationId ?? `standing-agent:${id}`,
        started: input.conversationId !== undefined,
      },
      channels: [],
      memory: [],
      createdAt: now,
      updatedAt: now,
    };
    await this.store.mutate(id, (state) => {
      person.recheck();
      if (input.host.kind === 'peer') {
        const stationId = input.host.stationId;
        if (!this.ports.peers().some((peer) => peer.id === stationId))
          throw new StandingAgentError(404, 'Saved Station not found.');
        if (input.conversationId)
          throw new StandingAgentError(
            400,
            'Create the home chat on the selected Station.',
          );
      }
      if (input.conversationId && !person.mayMutate(input.conversationId))
        throw new StandingAgentError(404, 'Conversation not found.');
      if (
        input.conversationId &&
        this.ports.chatHasFullAccess(input.conversationId)
      )
        throw new StandingAgentError(409, HOME_FULL_ACCESS);
      if (
        input.conversationId &&
        Object.values(state).some(
          (row) =>
            row.host.kind === 'local' &&
            row.home.conversationId === input.conversationId,
        )
      )
        throw new StandingAgentError(
          409,
          'This conversation already has a Standing Agent.',
        );
      return { ...state, [id]: agent };
    });
    return publicRecord(agent);
  }

  async update(
    person: Person,
    id: string,
    patch: UpdateStandingAgent,
  ): Promise<StandingAgentRecord> {
    const state = await this.store.mutate(id, (state) => {
      person.recheck();
      const agent = this.owned(state, person.userId, id);
      return {
        ...state,
        [id]: { ...agent, ...patch, updatedAt: new Date().toISOString() },
      };
    });
    return publicRecord(this.owned(state, person.userId, id));
  }

  async delete(person: Person, id: string): Promise<void> {
    const marked = await this.store.mutate(
      id,
      (state) => {
        person.recheck();
        const current = this.owned(state, person.userId, id);
        return { ...state, [id]: { ...current, removing: true } };
      },
      { skipUnchanged: true },
    );
    const agent = this.owned(marked, person.userId, id);
    if (agent.host.kind === 'local' && agent.home.started) {
      const scheduler = this.scheduler();
      const jobs = await scheduler.listJobs();
      person.recheck();
      for (const job of jobs) {
        if (
          job.provider !== 'built-in' ||
          ROUTINE_NAME.exec(job.name)?.[1] !== id
        )
          continue;
        try {
          await scheduler.removeJob(job.name, job);
        } catch (error) {
          if (!(error instanceof SchedulerJobNotFoundError)) throw error;
        }
      }
    }
    await this.store.mutate(
      id,
      (state) => {
        person.recheck();
        delete state[id];
        return state;
      },
      { skipUnchanged: true },
    );
  }

  async start(person: Person, id: string): Promise<StandingAgentRecord> {
    const snapshot = await this.store.mutate(
      id,
      (state) => {
        person.recheck();
        this.activeAgent(state, person.userId, id);
        return state;
      },
      { skipUnchanged: true },
    );
    const agent = this.owned(snapshot, person.userId, id);
    if (agent.home.started) return publicRecord(agent);
    person.recheck();
    await this.ports.start(publicRecord(agent), person);
    const state = await this.store.mutate(
      id,
      (state) => {
        person.recheck();
        const current = this.activeAgent(state, person.userId, id);
        return {
          ...state,
          [id]: { ...current, home: { ...current.home, started: true } },
        };
      },
      { skipUnchanged: true },
    );
    return publicRecord(this.owned(state, person.userId, id));
  }

  private scheduler(): SchedulerService {
    const scheduler = this.ports.scheduler();
    if (!scheduler)
      throw new StandingAgentError(503, 'Routines are unavailable.');
    return scheduler;
  }

  private matching(
    job: SchedulerJob,
    agent: StandingAgentRecord,
    userId: string,
  ): boolean {
    return (
      job.provider === 'built-in' &&
      ROUTINE_NAME.exec(job.name)?.[1] === agent.id &&
      job.createdBy?.userId === userId &&
      job.target?.kind === 'conversation' &&
      job.target.conversationId === agent.home.conversationId
    );
  }

  async routines(
    person: Person,
    id: string,
  ): Promise<StandingAgentRoutineLink[]> {
    const agent = this.read(person.userId, id);
    if (
      agent.host.kind !== 'local' ||
      !agent.home.started ||
      !person.mayMutate(agent.home.conversationId)
    )
      return [];
    const jobs = await this.scheduler().listJobs();
    person.recheck();
    return jobs
      .filter((job) => this.matching(job, agent, person.userId))
      .map(routineLink);
  }

  private activeAgent(state: State, userId: string, id: string): StoredAgent {
    const agent = this.owned(state, userId, id);
    if (agent.removing)
      throw new StandingAgentError(409, 'Standing Agent removal is pending.');
    return agent;
  }

  private localHome(person: Person, id: string, state: State): StoredAgent {
    const agent = this.activeAgent(state, person.userId, id);
    if (agent.host.kind !== 'local')
      throw new StandingAgentError(
        409,
        'Manage routines on the Station that owns the chat.',
      );
    if (!agent.home.started || !person.mayMutate(agent.home.conversationId))
      throw new StandingAgentError(
        409,
        'Open the Standing Agent’s home chat before setting up routines.',
      );
    person.recheck();
    return agent;
  }

  async createRoutine(
    person: Person,
    id: string,
    input: CreateStandingAgentRoutine,
  ) {
    this.localHome(person, id, this.store.read());
    const scheduler = this.scheduler();
    try {
      await scheduler.previewSchedule(input.cron, 1, 'UTC');
    } catch (error) {
      if (error instanceof SchedulerScheduleInvalidError)
        throw new StandingAgentError(400, 'Enter a valid UTC cron schedule.');
      throw error;
    }
    // Pair local job creation with the removal marker across processes.
    await this.store.withReadLease(async (state) => {
      const agent = this.localHome(person, id, state);
      await scheduler.createJob({
        name: `${JOB_PREFIX}${id}-${randomUUID()}`,
        displayName: input.name,
        schedule: { kind: 'cron', expr: input.cron, timezone: 'UTC' },
        prompt: input.prompt,
        enabled: false,
        target: {
          kind: 'conversation',
          conversationId: agent.home.conversationId,
        },
        createdBy: { userId: person.userId },
      });
    });
  }

  async actOnRoutine(
    person: Person,
    id: string,
    name: string,
    action: 'enable' | 'disable' | 'run' | 'delete',
  ) {
    this.localHome(person, id, this.store.read());
    const scheduler = this.scheduler();
    const jobs = await scheduler.listJobs();
    const agent = this.localHome(person, id, this.store.read());
    const job = jobs.find(
      (job) => job.name === name && this.matching(job, agent, person.userId),
    );
    if (!job) throw new StandingAgentError(404, 'Routine not found.');
    if (action === 'run') {
      const { outcome, runId } = await scheduler.runJob(name, job);
      return { outcome, runId };
    }
    if (action === 'enable') await scheduler.enableJob(name, job);
    if (action === 'disable') await scheduler.disableJob(name, job);
    if (action === 'delete') await scheduler.removeJob(name, job);
  }

  routineRefusal(
    job: Pick<
      SchedulerJob,
      'name' | 'target' | 'createdBy' | 'monitor' | 'projectId'
    >,
  ): string | undefined {
    const id = ROUTINE_NAME.exec(job.name)?.[1];
    if (!id) return undefined;
    if (!this.ports.enabled()) return PREVIEW_OFF;
    let agent: StoredAgent | undefined;
    try {
      agent = this.store.read()[id];
    } catch (error) {
      if (!(error instanceof GrantsStoreUnavailableError)) throw error;
      return 'Standing Agent settings are unavailable.';
    }
    if (
      !agent?.home.started ||
      agent.removing ||
      agent.host.kind !== 'local' ||
      job.target?.kind !== 'conversation' ||
      job.target.conversationId !== agent.home.conversationId ||
      agent.ownerId !== job.createdBy?.userId ||
      job.monitor ||
      job.projectId
    )
      return BINDING_UNAVAILABLE;
    if (this.ports.chatHasFullAccess(agent.home.conversationId))
      return HOME_FULL_ACCESS;
  }

  routinePrompt(jobName: string, prompt: string): string {
    const id = ROUTINE_NAME.exec(jobName)?.[1];
    if (!id) return prompt;
    try {
      const agent = this.store.read()[id];
      return agent
        ? `${agentContext(agent)}\n\nRoutine instructions:\n${prompt}`
        : prompt;
    } catch (error) {
      if (!(error instanceof GrantsStoreUnavailableError)) throw error;
      return prompt;
    }
  }

  placementRefusal(
    conversationId: string,
    clientTurnId: string,
    userId: string,
  ):
    | {
        reasonCode:
          | 'standing_agent_preview_disabled'
          | 'standing_agent_binding_unavailable';
        reason: string;
      }
    | undefined {
    const id = ROUTINE_TURN.exec(clientTurnId)?.[1];
    if (!id) return undefined;
    if (!this.ports.enabled())
      return {
        reasonCode: 'standing_agent_preview_disabled',
        reason: PREVIEW_OFF,
      };
    let agent: StoredAgent | undefined;
    try {
      agent = this.store.read()[id];
    } catch (error) {
      if (!(error instanceof GrantsStoreUnavailableError)) throw error;
      return {
        reasonCode: 'standing_agent_binding_unavailable',
        reason: BINDING_UNAVAILABLE,
      };
    }
    if (
      !agent?.home.started ||
      agent.removing ||
      agent.host.kind !== 'local' ||
      agent.home.conversationId !== conversationId ||
      agent.ownerId !== userId
    )
      return {
        reasonCode: 'standing_agent_binding_unavailable',
        reason: BINDING_UNAVAILABLE,
      };
    if (this.ports.chatHasFullAccess(conversationId))
      return {
        reasonCode: 'standing_agent_binding_unavailable',
        reason: HOME_FULL_ACCESS,
      };
  }
}
