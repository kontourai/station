/**
 * Authorizes Agent stewardship and stops held work (#6397).
 *
 * A hold is written first, so the start checks refuse new turns, and running
 * turns are then interrupted through the orchestration's own `interruptTurn`.
 * That is the order Project Pause uses.
 */
import {
  type AgentSteward,
  type AgentStewardshipAction,
  type AgentStewardshipRecord,
  type AgentStewardshipView,
  agentHoldMessage,
} from '@kontourai/station-contracts/agent-stewardship';
import {
  type StopTurnsOptions,
  stopTurns,
  type TurnStop,
} from '../orchestration/stop-turns.js';
import {
  AgentStewardshipRefusal,
  type AgentStewardshipStore,
} from './agent-stewardship-store.js';

export interface StewardshipActor {
  readonly person: AgentSteward;
  /** Station operator, or an Admin or Owner of the Project. */
  readonly administers: boolean;
  /** Holds what a maintainer must hold: may run work in the Project. */
  readonly eligible: boolean;
  readonly operator: boolean;
}

export interface AgentStewardshipServiceDeps extends StopTurnsOptions {
  readonly store: AgentStewardshipStore;
  /** Whether this person may run work in the Project now. */
  mayMaintain(projectId: string, principalId: string): boolean;
  listActiveTurnThreadIds(): string[];
  /** The Agent a session represents and, when different, the one it runs. */
  resolveSessionAgentIds(threadId: string): readonly string[];
  interruptTurn(threadId: string): Promise<void>;
  /** Ends live voice with the Agent, which runs outside orchestration. */
  endVoice?(slug: string): Promise<number>;
  /** Tell the person an Agent was offered to. A failure loses no offer. */
  offered?(offer: {
    slug: string;
    projectId: string;
    to: AgentSteward;
    by: AgentSteward;
    revision: number;
  }): void;
}

export class AgentStewardshipService {
  constructor(private readonly deps: AgentStewardshipServiceDeps) {}

  view(
    slug: string,
    projectId: string,
    actor: StewardshipActor,
    /** Read only for a caller who may offer the Agent. */
    candidates: () => readonly AgentSteward[],
  ): AgentStewardshipView {
    const stored = this.deps.store.record(slug);
    const record = this.current(stored, projectId);
    const may = allowed(record, actor);
    return {
      agentId: slug,
      revision: record?.revision ?? 0,
      history: record?.history ?? [],
      ...(record?.maintainer ? { maintainer: record.maintainer } : {}),
      ...(record?.offer ? { offer: record.offer } : {}),
      ...(record?.suspended ? { suspended: record.suspended } : {}),
      ...(record?.maintainerLeftAt
        ? { maintainerLeftAt: record.maintainerLeftAt }
        : {}),
      may,
      ...(may.includes('offer')
        ? {
            candidates: candidates().filter(
              (person) =>
                record?.maintainerLeftAt ||
                person.principalId !== record?.maintainer?.principalId,
            ),
          }
        : {}),
      // Other members' running work stays private to the operator.
      ...(actor.operator
        ? {
            activity: this.running(slug).length
              ? ('working' as const)
              : ('idle' as const),
          }
        : {}),
      canMessage: actor.operator && !agentHoldMessage(record),
    };
  }

  async apply(
    input: {
      slug: string;
      projectId: string;
      action: AgentStewardshipAction;
      expectedRevision: number;
      to?: string;
      candidates: () => readonly AgentSteward[];
    },
    /** Resolves the caller again; runs under the store's lock. */
    actor: () => Promise<StewardshipActor>,
  ): Promise<AgentStewardshipView> {
    const { slug, projectId, action } = input;
    const first = await actor();
    const to = input.to
      ? input.candidates().find((person) => person.principalId === input.to)
      : undefined;
    if (action === 'offer' && !to)
      throw new AgentStewardshipRefusal(
        'conflict',
        'That person can’t run work in this Project.',
      );
    const record = await this.deps.store.apply(
      {
        slug,
        projectId,
        action,
        from: input.expectedRevision,
        actor: first.person,
        to,
      },
      async () => {
        const fresh = await actor();
        const now = this.current(this.deps.store.record(slug), projectId);
        if (
          fresh.person.principalId !== first.person.principalId ||
          !allowed(now, fresh).includes(action) ||
          (to && !this.deps.mayMaintain(projectId, to.principalId))
        )
          throw new AgentStewardshipRefusal(
            'forbidden',
            'You can’t make this change now.',
          );
      },
    );
    if (action === 'offer' && record.offer)
      this.deps.offered?.({
        slug,
        projectId,
        to: record.offer.to,
        by: record.offer.by,
        revision: record.revision,
      });
    return this.view(slug, projectId, await actor(), input.candidates);
  }

  /** Why the Agent can't take work now, for catalogs and direct turns. */
  holdReason(slug: string): string | undefined {
    const record = this.deps.store.record(slug);
    return record && agentHoldMessage(this.current(record, record.projectId));
  }

  /**
   * Registered with `OrchestrationService.registerTurnAdmission`. It also
   * covers a departure committed a moment ago and not yet recorded.
   */
  admitTurn(input: {
    threadId: string;
  }): { allowed: true } | { allowed: false; reason: string } {
    const records = this.deps.store.records();
    const held = new Map<string, string>();
    for (const [slug, record] of Object.entries(records)) {
      const reason = agentHoldMessage(this.current(record, record.projectId));
      if (reason) held.set(slug, reason);
    }
    if (held.size === 0) return { allowed: true };
    for (const slug of this.deps.resolveSessionAgentIds(input.threadId)) {
      const reason = held.get(slug);
      if (reason) return { allowed: false, reason };
    }
    return { allowed: true };
  }

  /**
   * Record every maintainer who can no longer run work, then stop their
   * Agents. Called at startup and after each membership change.
   */
  async reconcile(projectId?: string): Promise<void> {
    for (const [slug, record] of Object.entries(this.deps.store.records())) {
      const maintainer = record.maintainer?.principalId;
      if (
        !maintainer ||
        record.maintainerLeftAt ||
        (projectId && record.projectId !== projectId)
      )
        continue;
      const gone = () => !this.deps.mayMaintain(record.projectId, maintainer);
      if (
        gone() &&
        (await this.deps.store.markMaintainerLeft(slug, maintainer, gone))
      )
        await this.stop(slug);
    }
  }

  /** The record as it stands now, for the Project the Agent is in now. */
  private current(
    record: AgentStewardshipRecord | undefined,
    projectId: string,
  ): AgentStewardshipRecord | undefined {
    if (record && record.projectId !== projectId) {
      const { maintainer: _, offer: _offer, ...rest } = record;
      return { ...rest, projectId, history: [] };
    }
    if (
      !record?.maintainer ||
      record.maintainerLeftAt ||
      this.deps.mayMaintain(projectId, record.maintainer.principalId)
    )
      return record;
    return { ...record, maintainerLeftAt: new Date().toISOString() };
  }

  private running(slug: string): string[] {
    return this.deps
      .listActiveTurnThreadIds()
      .filter((threadId) =>
        this.deps.resolveSessionAgentIds(threadId).includes(slug),
      );
  }

  /** Interrupts the Agent's running turns. Call only once it is held. */
  async stop(slug: string): Promise<TurnStop> {
    const [turns, voice] = await Promise.all([
      stopTurns(
        () => this.running(slug),
        (threadId) => this.deps.interruptTurn(threadId),
        this.deps,
      ),
      this.deps.endVoice?.(slug) ?? 0,
    ]);
    return { ...turns, interrupted: turns.interrupted + voice };
  }
}

function allowed(
  record: AgentStewardshipRecord | undefined,
  actor: StewardshipActor,
): AgentStewardshipAction[] {
  const active = record?.maintainer && !record.maintainerLeftAt;
  const maintains =
    !!active && record.maintainer?.principalId === actor.person.principalId;
  const manages = actor.administers || maintains;
  const recipient = record?.offer?.to.principalId === actor.person.principalId;
  const actions: AgentStewardshipAction[] = [];
  if (!active && actor.administers && actor.eligible) actions.push('claim');
  if (manages) actions.push('offer');
  if (recipient && actor.eligible) actions.push('accept');
  if (recipient) actions.push('decline');
  if (record?.offer && manages) actions.push('cancel');
  if (manages) actions.push(record?.suspended ? 'resume' : 'suspend');
  return actions;
}
