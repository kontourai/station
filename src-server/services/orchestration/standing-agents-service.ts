import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  type CreateStandingAgent,
  type CreateStandingAgentRoutine,
  STANDING_AGENT_ROUTINE_PREFIX,
  type StandingAgentChannelOption,
  type StandingAgentChannelRef,
  type StandingAgentPeerStatus,
  type StandingAgentPlacement,
  type StandingAgentRecord,
  type StandingAgentRoutineLink,
  standingAgentIdForRoutine,
  standingAgentIdForRoutineTurn,
  type UpdateStandingAgent,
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

const PREVIEW_OFF = 'The Standing Agents preview is off.';
const BINDING_UNAVAILABLE =
  'The routine’s Standing Agent binding is unavailable.';
const HOME_FULL_ACCESS =
  'Choose a home chat with restricted approvals. This chat uses Full access.';
const PEER_REASON: Record<StandingAgentPeerStatus, string> = {
  peer_authorized:
    'Routine management is available from the Station that owns this chat.',
  peer_unpaired: 'Pair this Station again to check the home chat.',
  peer_unreachable: 'The peer Station is unreachable.',
  peer_unauthorized: 'The peer Station did not authorize access.',
};

type StoredAgent = StandingAgentRecord & {
  ownerId: string;
  removing?: true;
  /** Wave 1 channel references were annotations, never delivery grants. */
  reachFrom?: StandingAgentChannelRef[];
};
type State = Record<string, StoredAgent>;

export class StandingAgentError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 503,
    readonly publicMessage: string,
    readonly code?: string,
  ) {
    super(publicMessage);
  }
}

type Person = {
  userId: string;
  mayMutate(conversationId: string): boolean;
  recheck(): void;
  operator?(): boolean;
};

type Ports = {
  homeDir: string;
  scheduler(): SchedulerService | undefined;
  enabled(): boolean;
  peers(): { id: string; name: string }[];
  peerStatus?(agent: StandingAgentRecord): Promise<StandingAgentPeerStatus>;
  webhookSources?(): { id: string; name: string }[];
  channels?(
    conversationId: string,
    userId: string,
  ): Omit<StandingAgentChannelOption, 'bound'>[];
  ownsHome?(conversationId: string, userId: string): boolean;
  chatHasFullAccess(conversationId: string): boolean;
  start(agent: StandingAgentRecord, person: Person): Promise<void>;
};

function publicRecord({
  ownerId: _owner,
  removing: _removing,
  reachFrom,
  ...agent
}: StoredAgent): StandingAgentRecord {
  return { ...agent, channels: reachFrom ?? [] };
}

const sameChannel = (
  left: StandingAgentChannelRef,
  right: StandingAgentChannelRef,
) => left.kind === right.kind && left.id === right.id;

export function standingAgentRoutineTurnKey(
  jobName: string,
  key: string,
): string {
  const agentId = standingAgentIdForRoutine(jobName);
  return agentId ? `standing-agent:${agentId}:${key}` : key;
}

function routineLink(job: SchedulerJob): StandingAgentRoutineLink {
  return {
    id: job.name,
    name: job.displayName ?? job.name,
    enabled: job.enabled,
    cron: job.schedule?.kind === 'cron' ? job.schedule.expr : job.cron,
    eventTrigger: job.eventTrigger,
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
            !Array.isArray(entry.channels) ||
            (entry.reachFrom !== undefined &&
              (!Array.isArray(entry.reachFrom) ||
                !entry.reachFrom.every(
                  (channel: StandingAgentChannelRef) =>
                    channel &&
                    typeof channel.kind === 'string' &&
                    typeof channel.id === 'string',
                )))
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

  async placement(person: Person, id: string): Promise<StandingAgentPlacement> {
    const agent = this.activeAgent(this.store.read(), person.userId, id);
    if (agent.host.kind === 'local') {
      const canManageRoutines =
        agent.home.started && person.mayMutate(agent.home.conversationId);
      return {
        status: 'local',
        canManageRoutines,
        ...(!canManageRoutines
          ? { reason: 'Open the home chat to manage routines.' }
          : {}),
      };
    }
    const observed = person.operator?.()
      ? ((await this.ports.peerStatus?.(publicRecord(agent))) ??
        'peer_unpaired')
      : 'peer_unauthorized';
    person.recheck();
    const status = person.operator?.() ? observed : 'peer_unauthorized';
    return {
      status,
      canManageRoutines: false,
      reason: PEER_REASON[status],
    };
  }

  private requireOperator(person: Person): void {
    if (!person.operator?.())
      throw new StandingAgentError(
        403,
        'Only the Station operator can manage event sources and Reach from.',
      );
  }

  webhookSources(person: Person) {
    return person.operator?.() ? (this.ports.webhookSources?.() ?? []) : [];
  }

  private eligibleChannels(agent: StoredAgent, userId: string) {
    const { conversationId } = agent.home;
    return this.ports.ownsHome?.(conversationId, userId)
      ? (this.ports.channels?.(conversationId, userId) ?? [])
      : [];
  }

  channels(person: Person, id: string): StandingAgentChannelOption[] {
    this.requireOperator(person);
    const agent = this.activeAgent(this.store.read(), person.userId, id);
    if (
      agent.host.kind !== 'local' ||
      !agent.home.started ||
      !person.mayMutate(agent.home.conversationId)
    )
      return [];
    const options = this.eligibleChannels(agent, person.userId);
    const bound = agent.reachFrom ?? [];
    return [
      ...options.map((channel) => ({
        ...channel,
        bound: bound.some((saved) => sameChannel(saved, channel)),
      })),
      ...bound
        .filter(
          (saved) => !options.some((channel) => sameChannel(saved, channel)),
        )
        .map(
          (saved): StandingAgentChannelOption => ({
            ...saved,
            label: saved.id,
            bound: true,
            state: 'unauthorized',
          }),
        ),
    ];
  }

  async changeChannel(
    person: Person,
    id: string,
    channel: StandingAgentChannelRef,
    bind: boolean,
  ) {
    await this.store.mutate(
      id,
      (state) => {
        person.recheck();
        this.requireOperator(person);
        const agent = this.activeAgent(state, person.userId, id);
        if (
          agent.host.kind !== 'local' ||
          !agent.home.started ||
          !person.mayMutate(agent.home.conversationId)
        )
          throw new StandingAgentError(
            409,
            'Open the home chat on this Station to manage Reach from.',
          );
        const saved = agent.reachFrom ?? [];
        const retained = saved.filter((entry) => !sameChannel(entry, channel));
        if (bind) {
          if (this.ports.chatHasFullAccess(agent.home.conversationId))
            throw new StandingAgentError(409, HOME_FULL_ACCESS);
          const option = this.eligibleChannels(agent, person.userId).find(
            (entry) => sameChannel(entry, channel),
          );
          if (option?.state !== 'available')
            throw new StandingAgentError(
              403,
              'This channel is unavailable for the home chat.',
              option?.state === 'disabled'
                ? 'channel_disabled'
                : 'channel_unauthorized',
            );
          if (retained.length >= 16)
            throw new StandingAgentError(
              409,
              'Remove a channel before adding another.',
            );
        }
        return {
          ...state,
          [id]: {
            ...agent,
            reachFrom: bind ? [...retained, channel] : retained,
          },
        };
      },
      { skipUnchanged: true },
    );
  }

  channelAdmission(
    conversationId: string,
    channel: StandingAgentChannelRef,
    userId: string,
    expectedAgentId?: string,
  ):
    | { kind: 'ordinary' }
    | { kind: 'refused' }
    | { kind: 'allowed'; agentId: string } {
    const agent = Object.values(this.store.read()).find(
      (row) =>
        row.host.kind === 'local' && row.home.conversationId === conversationId,
    );
    if (!agent)
      return expectedAgentId || conversationId.startsWith('standing-agent:')
        ? { kind: 'refused' }
        : { kind: 'ordinary' };
    if (
      (expectedAgentId && expectedAgentId !== agent.id) ||
      !this.ports.enabled() ||
      agent.removing ||
      !agent.home.started ||
      agent.ownerId !== userId ||
      !this.ports.ownsHome?.(conversationId, userId) ||
      this.ports.chatHasFullAccess(conversationId) ||
      !agent.reachFrom?.some((binding) => sameChannel(binding, channel))
    )
      return { kind: 'refused' };
    return { kind: 'allowed', agentId: agent.id };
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
      const agent = this.activeAgent(state, person.userId, id);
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
      const jobs = await scheduler.listBuiltinJobs();
      person.recheck();
      for (const job of jobs) {
        if (!this.matching(job, agent, person.userId)) continue;
        person.recheck();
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
    if (agent.host.kind === 'peer') {
      const placement = await this.placement(person, id);
      if (placement.status !== 'peer_authorized')
        throw new StandingAgentError(
          409,
          placement.reason ?? BINDING_UNAVAILABLE,
          placement.status,
        );
    }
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
      standingAgentIdForRoutine(job.name) === agent.id &&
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
    const jobs = await this.scheduler().listBuiltinJobs();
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

  private async requireLocalPlacement(person: Person, id: string) {
    if (this.read(person.userId, id).host.kind === 'local') return;
    const placement = await this.placement(person, id);
    throw new StandingAgentError(
      409,
      placement.reason ?? BINDING_UNAVAILABLE,
      placement.status === 'peer_authorized'
        ? 'peer_routine_management_unavailable'
        : placement.status,
    );
  }

  private requireRestrictedHome(agent: StoredAgent) {
    if (this.ports.chatHasFullAccess(agent.home.conversationId))
      throw new StandingAgentError(
        409,
        HOME_FULL_ACCESS,
        'standing_agent_full_access',
      );
  }

  async createRoutine(
    person: Person,
    id: string,
    input: CreateStandingAgentRoutine,
  ) {
    await this.requireLocalPlacement(person, id);
    this.requireRestrictedHome(this.localHome(person, id, this.store.read()));
    const scheduler = this.scheduler();
    if (input.cron !== undefined) {
      try {
        await scheduler.previewSchedule(input.cron, 1, 'UTC');
      } catch (error) {
        if (error instanceof SchedulerScheduleInvalidError)
          throw new StandingAgentError(400, 'Enter a valid UTC cron schedule.');
        throw error;
      }
    }
    // Pair local job creation with the removal marker across processes.
    await this.store.withReadLease(async (state) => {
      const agent = this.localHome(person, id, state);
      this.requireRestrictedHome(agent);
      if (input.eventTrigger) {
        this.requireOperator(person);
        const tokenId = input.eventTrigger.tokenId;
        if (
          !this.webhookSources(person).some((source) => source.id === tokenId)
        )
          throw new StandingAgentError(
            403,
            'This webhook credential cannot wake routines.',
            'event_source_unauthorized',
          );
      }
      await scheduler.createJob({
        name: `${STANDING_AGENT_ROUTINE_PREFIX}${id}-${randomUUID()}`,
        displayName: input.name,
        ...(input.eventTrigger
          ? { eventTrigger: input.eventTrigger }
          : { schedule: { kind: 'cron', expr: input.cron, timezone: 'UTC' } }),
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
    await this.requireLocalPlacement(person, id);
    this.localHome(person, id, this.store.read());
    const scheduler = this.scheduler();
    const jobs = await scheduler.listBuiltinJobs();
    const agent = this.localHome(person, id, this.store.read());
    const job = jobs.find(
      (job) => job.name === name && this.matching(job, agent, person.userId),
    );
    if (!job) throw new StandingAgentError(404, 'Routine not found.');
    if (action === 'enable' || action === 'run')
      this.requireRestrictedHome(agent);
    if (action === 'run') {
      const { outcome, runId } = await scheduler.runJob(name, job);
      return { outcome, runId };
    }
    if (action === 'enable') await scheduler.enableJob(name, job);
    if (action === 'disable') await scheduler.disableJob(name, job);
    if (action === 'delete') await scheduler.removeJob(name, job);
  }

  async wakeWebhookRoutine(routineId: string, tokenId: string) {
    if (!this.ports.enabled() || !standingAgentIdForRoutine(routineId)) return;
    const scheduler = this.scheduler();
    const jobs = await scheduler.listBuiltinJobs();
    const job = jobs.find((job) => job.name === routineId);
    if (
      !job?.enabled ||
      job.eventTrigger?.tokenId !== tokenId ||
      !this.ports.webhookSources?.().some((source) => source.id === tokenId) ||
      this.routineRefusal(job)
    )
      return;
    try {
      const { outcome, runId } = await scheduler.runWebhookEvent(job, tokenId);
      return { outcome, runId };
    } catch (error) {
      if (error instanceof SchedulerJobNotFoundError) return;
      throw error;
    }
  }

  routineRefusal(
    job: Pick<
      SchedulerJob,
      'name' | 'target' | 'createdBy' | 'monitor' | 'projectId'
    >,
  ): string | undefined {
    const id = standingAgentIdForRoutine(job.name);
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
    const id = standingAgentIdForRoutine(jobName);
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
    const id = standingAgentIdForRoutineTurn(clientTurnId);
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
    const runId = clientTurnId.slice(`standing-agent:${id}:scheduler:`.length);
    if (!this.ports.scheduler()?.containsClaimedBuiltinJob(runId))
      return {
        reasonCode: 'standing_agent_binding_unavailable',
        reason: BINDING_UNAVAILABLE,
      };
  }
}
