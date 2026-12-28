import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  isProviderTriggeredTurn,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { foldUsageEvents } from '@kontourai/station-shared/usage-fold';
import type { EventBus } from '../orchestration/event-bus.js';
import type { OrchestrationTurnAdmission } from '../orchestration/orchestration-service.js';
import { foldPersonWait, type PersonWait } from './person-wait.js';
import type {
  AttachedMonitorTrigger,
  MonitorTerminal,
} from './scheduler-ledger.js';

type MonitorSession = {
  triggerId: string;
  taskId: string;
  sessionId: string;
  deadlineAt: number;
  limits: { maxTurns: number; maxTokens: number };
  signal: AbortSignal;
  deadlineTimer?: ReturnType<typeof setTimeout>;
  /** Set once a limit stopped the turn, so later events do not stop it again. */
  stopped?: boolean;
  initialTurnId?: string;
  /** Pre-existing turns on a persistent thread excluded from this run's budget. */
  ignoreTurnIds?: ReadonlySet<string>;
  /** In a chat that was there before, only what follows the run's own turn. */
  ownTurnOnly?: boolean;
  /** Latest canonical terminal event for this Task's observed turns. */
  terminalAt?: number;
  terminalTurnId?: string;
  onInitialTurnStarted: (task: {
    taskId: string;
    sessionId: string;
    turnId: string;
  }) => void;
};

type TaskBudget = Pick<
  MonitorSession,
  'sessionId' | 'initialTurnId' | 'deadlineAt' | 'limits' | 'ownTurnOnly'
>;

/** Why the supervisor interrupted a turn. */
export type MonitorStopCause = 'limit' | 'person-wait-ceiling';

type MonitorTaskTurnSupervisorOptions = {
  eventBus: EventBus;
  registerTurnAdmission: (admission: OrchestrationTurnAdmission) => () => void;
  interruptTurn: (
    sessionId: string,
    cause: MonitorStopCause,
  ) => Promise<unknown>;
  listEvents: (sessionId: string) => readonly CanonicalRuntimeEvent[];
  /**
   * Pause the wall deadline while the Session waits on a person (an open
   * blocking approval or input request), and interrupt the turn once the
   * waits add up to `ceilingMs`. Absent: the deadline is wall-clock time.
   */
  personWait?: { ceilingMs: number };
};
/** What `foldPersonWait` reads. */
export const PERSON_WAIT_METHODS: ReadonlySet<CanonicalRuntimeEvent['method']> =
  new Set<CanonicalRuntimeEvent['method']>([
    'request.opened',
    'request.resolved',
    'turn.completed',
    'turn.aborted',
    'session.exited',
  ]);

/**
 * Owns the narrow execution envelope for an externally-triggered Task.  It
 * observes the provider's canonical `turn.started` rather than accepting a
 * dispatch id as a turn receipt, and is the only extra admission observer
 * installed for monitor sessions.
 */
export class MonitorTaskTurnSupervisor {
  private readonly sessions = new Map<string, MonitorSession>();
  private readonly unsubscribeAdmission: () => void;
  private readonly unsubscribeEvents: () => void;

  constructor(private readonly options: MonitorTaskTurnSupervisorOptions) {
    this.unsubscribeAdmission = options.registerTurnAdmission((input) =>
      this.admit(input.threadId),
    );
    this.unsubscribeEvents = options.eventBus.subscribe((message) => {
      if (message.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
      const event = message.data?.event as CanonicalRuntimeEvent | undefined;
      if (event) this.observe(event);
    });
  }

  arm(input: {
    triggerId: string;
    taskId: string;
    sessionId: string;
    deadlineAt: number;
    limits: { maxTurns: number; maxTokens: number };
    signal: AbortSignal;
    initialTurnId?: string;
    ignoreTurnIds?: ReadonlySet<string>;
    ownTurnOnly?: boolean;
    onInitialTurnStarted: MonitorSession['onInitialTurnStarted'];
  }): void {
    const current = this.sessions.get(input.sessionId);
    if (current) return;
    const session: MonitorSession = { ...input };
    this.sessions.set(input.sessionId, session);
    this.schedule(session);
    if (input.signal.aborted) this.stop(session);
    else
      input.signal.addEventListener('abort', () => this.stop(session), {
        once: true,
      });
    // The event store is the restart authority. Process its full bounded
    // window even when the ledger already retained the initial turn id: the
    // persisted usage and terminal timestamp are still needed to recreate an
    // exact receipt before a new EventBus event arrives.
    for (const event of this.options.listEvents(session.sessionId)) {
      this.observe(event);
    }
  }

  /**
   * #4511: an adopted amendment changes a supervised Session's budget in
   * place. A narrower budget already exceeded stops the turn at the next
   * observation, exactly as if it had been the original limit.
   */
  update(
    sessionId: string,
    next: {
      deadlineAt: number;
      limits: { maxTurns: number; maxTokens: number };
    },
  ): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.limits = next.limits;
    if (next.deadlineAt !== session.deadlineAt) {
      session.deadlineAt = next.deadlineAt;
      session.stopped = false;
      this.schedule(session);
    }
  }

  /**
   * The time this Session has waited on a person, when the supervisor
   * pauses for it and supervises the Session; otherwise undefined.
   */
  personWait(sessionId: string, now = Date.now()): PersonWait | undefined {
    const session = this.sessions.get(sessionId);
    if (!this.options.personWait || !session) return undefined;
    return foldPersonWait(this.runEvents(session), now);
  }

  /** A chat's own earlier waits are not the run's. */
  private runEvents(
    session: Pick<
      MonitorSession,
      'sessionId' | 'initialTurnId' | 'ownTurnOnly'
    >,
  ): readonly CanonicalRuntimeEvent[] {
    const events = this.options.listEvents(session.sessionId);
    if (!session.ownTurnOnly) return events;
    const first = events.findIndex(
      (event) =>
        event.method === 'turn.started' &&
        event.turnId === session.initialTurnId,
    );
    return first < 0 ? [] : events.slice(first);
  }

  /**
   * Whether a supervised Session's budget is spent: its deadline passed, or
   * its turns or tokens reached their limit, so no further turn would be
   * admitted. Reads only; it stops nothing.
   */
  limitReached(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    return session !== undefined && this.exceeded(session);
  }

  abandon(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session?.deadlineTimer) clearTimeout(session.deadlineTimer);
    this.sessions.delete(sessionId);
  }

  release(triggerId: string): void {
    for (const [sessionId, session] of this.sessions) {
      if (session.triggerId !== triggerId) continue;
      if (session.deadlineTimer) clearTimeout(session.deadlineTimer);
      this.sessions.delete(sessionId);
      return;
    }
  }

  adopt(
    trigger: AttachedMonitorTrigger,
    signal: AbortSignal,
    onInitialTurnStarted: MonitorSession['onInitialTurnStarted'],
  ): void {
    if (!trigger.task.sessionId) return;
    this.arm({
      triggerId: trigger.triggerId,
      taskId: trigger.task.taskId,
      sessionId: trigger.task.sessionId,
      deadlineAt: Date.parse(trigger.deadlineAt),
      limits: trigger.limits,
      signal,
      initialTurnId: trigger.task.turnId,
      onInitialTurnStarted,
    });
  }

  receipt(
    trigger: AttachedMonitorTrigger,
  ): { turns: number; tokens: number; runtimeMs: number } | undefined {
    const observed = trigger.task.sessionId
      ? this.sessions.get(trigger.task.sessionId)
      : undefined;
    // A later trigger may be observed in the same Session.
    const live =
      observed?.triggerId === trigger.triggerId ? observed : undefined;
    const events = live
      ? this.taskEvents(live)
      : this.releasedTaskEvents(trigger);
    const session = live ?? {
      initialTurnId: trigger.task.turnId,
      ...this.lastTerminal(events),
    };
    const usage = this.usage(events);
    if (!usage || session.terminalAt === undefined) return undefined;
    const latestTurnId = [...events]
      .reverse()
      .find((event) => event.method === 'turn.started')?.turnId;
    if (!latestTurnId || session.terminalTurnId !== latestTurnId)
      return undefined;
    const started = events.find(
      (event) =>
        event.method === 'turn.started' &&
        event.turnId === session.initialTurnId,
    );
    const startedAt = started ? Date.parse(started.createdAt) : NaN;
    if (!Number.isFinite(startedAt)) return undefined;
    return {
      turns: usage.turns,
      tokens: usage.tokens,
      runtimeMs: Math.max(0, session.terminalAt - startedAt),
    };
  }

  /**
   * The stored events of a Task whose observer is gone, read without arming
   * it again. Only the turn the ledger retained identifies the Task, and a
   * turn started after settlement belongs to whoever continued the Session.
   * Empty unless every remaining turn ended and reported usage.
   */
  private releasedTaskEvents(
    trigger: AttachedMonitorTrigger,
  ): CanonicalRuntimeEvent[] {
    const { sessionId, turnId } = trigger.task;
    if (!sessionId || !turnId || !trigger.settledAt) return [];
    const settledAt = Date.parse(trigger.settledAt);
    if (!Number.isFinite(settledAt)) return [];
    const events = this.taskEvents(
      { sessionId, initialTurnId: turnId },
      this.options
        .listEvents(sessionId)
        .filter(
          (event) =>
            event.method !== 'turn.started' ||
            !(Date.parse(event.createdAt) > settledAt),
        ),
    );
    const complete = [...new Set(events.map((event) => event.turnId))].every(
      (id) => {
        const turn = events.filter((event) => event.turnId === id);
        return this.lastTerminal(turn) && this.usage(turn);
      },
    );
    return complete ? events : [];
  }

  private lastTerminal(
    events: readonly CanonicalRuntimeEvent[],
  ): Pick<MonitorSession, 'terminalAt' | 'terminalTurnId'> | undefined {
    const event = [...events]
      .reverse()
      .find(
        ({ method, createdAt }) =>
          (method === 'turn.completed' || method === 'turn.aborted') &&
          Number.isFinite(Date.parse(createdAt)),
      );
    return (
      event && {
        terminalAt: Date.parse(event.createdAt),
        terminalTurnId: event.turnId,
      }
    );
  }

  enforce(triggers: readonly AttachedMonitorTrigger[]): MonitorTerminal[] {
    return triggers.flatMap((trigger) => {
      const session = trigger.task.sessionId
        ? this.sessions.get(trigger.task.sessionId)
        : undefined;
      if (!session) return [];
      if (!this.exceeded(session)) return [];
      this.stop(session);
      const receipt = this.receipt(trigger);
      // A live token/deadline fence stops the active provider turn now, but
      // does not invent a terminal runtime receipt before the provider emits
      // one. The next scheduler reconciliation records that exact event.
      if (!receipt) return [];
      return [
        {
          triggerId: trigger.triggerId,
          terminal: 'indeterminate' as const,
          usage: receipt,
        },
      ];
    });
  }

  close(): void {
    this.unsubscribeAdmission();
    this.unsubscribeEvents();
    for (const session of this.sessions.values()) {
      if (session.deadlineTimer) clearTimeout(session.deadlineTimer);
    }
    this.sessions.clear();
  }

  private admit(
    sessionId: string,
  ): { allowed: true } | { allowed: false; reason: string } {
    const session = this.sessions.get(sessionId);
    if (!session) return { allowed: true };
    if (this.exceeded(session)) {
      this.stop(session);
      return {
        allowed: false,
        reason: 'External monitor execution limit reached',
      };
    }
    return { allowed: true };
  }

  /**
   * Whether a limit is reached. The turn count is read from the turns that
   * completed, whether or not any of them reported token usage: a missing
   * token total means only that the token limit cannot be judged.
   */
  private exceeded(session: MonitorSession): boolean {
    return session.signal.aborted || this.budgetReached(session, Date.now());
  }

  /** A waiting step has no armed Session. Its working clock stopped when the wait opened. */
  budgetReached(session: TaskBudget, at: number): boolean {
    const events = this.runEvents(session);
    const wait = this.options.personWait
      ? foldPersonWait(events, at)
      : undefined;
    const usage = foldUsageEvents(this.taskEvents(session, [...events]));
    return (
      (wait?.waitingSince === undefined &&
        at >= session.deadlineAt + (wait?.waitedMs ?? 0)) ||
      usage.turns >= session.limits.maxTurns ||
      (usage.totalTokens !== undefined &&
        Number.isFinite(usage.totalTokens) &&
        usage.totalTokens >= session.limits.maxTokens)
    );
  }

  private observeTurnStarted(
    event: Extract<CanonicalRuntimeEvent, { method: 'turn.started' }>,
  ): void {
    const session = this.sessions.get(event.threadId);
    if (!session || session.initialTurnId) return;
    // #2324: the monitor's own turn is the one its prompt started. A turn the
    // engine opened on its own before it is not that turn; once the monitor's
    // turn has started, a later one still counts toward the task's budgets
    // (every start after the initial one does).
    if (isProviderTriggeredTurn(event)) return;
    if (session.ignoreTurnIds?.has(event.turnId)) return;
    session.initialTurnId = event.turnId;
    session.onInitialTurnStarted({
      taskId: session.taskId,
      sessionId: session.sessionId,
      turnId: event.turnId,
    });
  }

  private observe(event: CanonicalRuntimeEvent): void {
    if (this.options.personWait && PERSON_WAIT_METHODS.has(event.method)) {
      const session = this.sessions.get(event.threadId);
      if (session) this.schedule(session);
    }
    if (event.method === 'turn.started') this.observeTurnStarted(event);
    else if (event.method === 'token-usage.updated') this.observeUsage(event);
    else if (
      event.method === 'turn.completed' ||
      event.method === 'turn.aborted'
    )
      this.observeTerminal(event);
  }

  private observeUsage(
    event: Extract<CanonicalRuntimeEvent, { method: 'token-usage.updated' }>,
  ): void {
    const session = this.sessions.get(event.threadId);
    if (!session?.initialTurnId) return;
    const usage = this.usage(this.taskEvents(session));
    if (usage && usage.tokens >= session.limits.maxTokens) this.stop(session);
  }

  private observeTerminal(
    event: Extract<
      CanonicalRuntimeEvent,
      { method: 'turn.completed' | 'turn.aborted' }
    >,
  ): void {
    const session = this.sessions.get(event.threadId);
    if (!session?.initialTurnId) return;
    const belongsToTask = this.taskEvents(session).some(
      (candidate) =>
        candidate.method === 'turn.started' &&
        candidate.turnId === event.turnId,
    );
    if (!belongsToTask) return;
    const at = Date.parse(event.createdAt);
    if (Number.isFinite(at)) {
      session.terminalAt = at;
      session.terminalTurnId = event.turnId;
    }
  }

  private usage(events: CanonicalRuntimeEvent[]) {
    // No reporter: this supervisor has no logger seam, and its own guard
    // below already refuses a non-finite total. A refused figure is read as
    // absent here and reported by the transcript read of the same thread,
    // which is the surface a human actually looks at.
    const usage = foldUsageEvents(events);
    if (usage.totalTokens === undefined || !Number.isFinite(usage.totalTokens))
      return undefined;
    return { turns: usage.turns, tokens: usage.totalTokens };
  }

  private taskEvents(
    session: Pick<MonitorSession, 'sessionId' | 'initialTurnId'>,
    events = this.options.listEvents(session.sessionId),
  ): CanonicalRuntimeEvent[] {
    if (!session.initialTurnId) return [];
    const first = events.findIndex(
      (event) =>
        event.method === 'turn.started' &&
        event.turnId === session.initialTurnId,
    );
    if (first < 0) return [];
    const turns = new Set<string>();
    for (const event of events.slice(first)) {
      if (event.method === 'turn.started') turns.add(event.turnId);
    }
    return events
      .slice(first)
      .filter((event) => (event.turnId ? turns.has(event.turnId) : false));
  }

  /**
   * (Re)arms the one timer for a Session: the deadline while the Agent can
   * work, or the waiting ceiling while a person's answer is awaited. It
   * re-reads the event log when it fires, so a missed event cannot stop a
   * turn early.
   */
  private schedule(session: MonitorSession): void {
    if (session.deadlineTimer) clearTimeout(session.deadlineTimer);
    session.deadlineTimer = undefined;
    if (this.sessions.get(session.sessionId) !== session || session.stopped)
      return;
    const now = Date.now();
    const wait = this.personWait(session.sessionId, now);
    const ceilingMs = this.options.personWait?.ceilingMs;
    if (wait?.waitingSince !== undefined && ceilingMs !== undefined) {
      if (wait.waitedMs >= ceilingMs) {
        this.stop(session, 'person-wait-ceiling');
        return;
      }
      session.deadlineTimer = setTimeout(
        () => this.schedule(session),
        ceilingMs - wait.waitedMs,
      );
      return;
    }
    const deadlineAt = session.deadlineAt + (wait?.waitedMs ?? 0);
    if (!Number.isFinite(deadlineAt)) return;
    if (wait && now >= deadlineAt) {
      this.stop(session);
      return;
    }
    session.deadlineTimer = setTimeout(
      () => (wait ? this.schedule(session) : this.stop(session)),
      Math.max(0, deadlineAt - now),
    );
  }

  private stop(
    session: MonitorSession,
    cause: MonitorStopCause = 'limit',
  ): void {
    if (session.deadlineTimer) clearTimeout(session.deadlineTimer);
    session.deadlineTimer = undefined;
    session.stopped = true;
    void this.options
      .interruptTurn(session.sessionId, cause)
      .catch(() => undefined);
  }
}
