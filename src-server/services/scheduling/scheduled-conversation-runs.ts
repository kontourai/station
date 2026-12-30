/**
 * Runs an automation that targets a conversation: one framed Station turn
 * per run, on whatever engine that conversation runs on.
 *
 * The run is queued on the conversation's inbox through the same hand-off a
 * check-back uses (`submitStationFramedTurn`), under the key
 * `scheduler:<runId>`. The inbox waits for a running turn to end, applies
 * the conversation's own permission rule for the recorded creator, and never
 * stores a full-access grant, so the turn runs under the conversation's
 * normal approval mode. A turn that stops for an approval surfaces as needs-
 * you like any other. The time it waits for a person doesn't count toward the
 * run's limit, so the schedule goes on saying that it waits.
 *
 * A run that is still queued at its limit is taken out and recorded skipped,
 * so runs don't pile up behind a question and then all start at once.
 *
 * A dedicated target has no conversation until its first run, which starts
 * one through the foreground execution seam an inbound webhook uses and
 * records its id on the job. Every later run continues it.
 *
 * The scheduler settles the run from what this returns. Anything that may
 * have reached an engine is `indeterminate`; the scheduler never replays an
 * indeterminate run, and a restart that re-hands the same key gets the
 * inbox's existing entry back, so a run never yields a second turn.
 */

import { ORCHESTRATION_SHUTDOWN_EXIT_REASON } from '@kontourai/monument/session-boundary';
import type { ConversationAutomation } from '@kontourai/station-contracts/agent-schedule';
import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import type {
  ConversationInboxEntry,
  ConversationOwningAutomation,
} from '@kontourai/station-contracts/orchestration';
import { isDeferredRetriableTurnError } from '@kontourai/station-contracts/runtime-events';
import type { SchedulerLogEntry } from '@kontourai/station-contracts/scheduler';
import {
  AUTOMATION_RUN_POLICY,
  automationRunClientTurnId,
  automationTargetConversationId,
  type SchedulerAutomationCreator,
  type SchedulerAutomationTarget,
  type SchedulerJob,
} from '@kontourai/station-contracts/scheduler';
import {
  ENGINE_ERROR_LEAD,
  RESTART_INTERRUPTION_SENTENCES,
} from '@kontourai/station-contracts/session-attention';
import { errorMessage } from '../../utils/error-message.js';
import { UnavailableAgentProviderAmbiguousError } from '../execution-target/execution-target-resolver.js';
import {
  type StationFramedTurnSubmit,
  submitStationFramedTurn,
} from '../orchestration/station-turn-handoff.js';
import { PERSON_WAIT_METHODS } from './monitor-task-supervisor.js';
import {
  AUTOMATION_PERSON_WAIT_CEILING_MS,
  foldPersonWait,
  type PersonWait,
} from './person-wait.js';

export type ScheduledConversationRunOutcome =
  | { kind: 'completed'; output: string; conversationId: string }
  | {
      kind: 'failed';
      error: string;
      conversationId: string;
      failureCode?: SchedulerLogEntry['failureCode'];
    }
  | {
      kind: 'definitely-not-invoked';
      error: string;
      failureCode?: SchedulerLogEntry['failureCode'];
    }
  /** Taken out of the chat's queue before it was sent: nothing ran. */
  | {
      kind: 'skipped';
      error: string;
      skipped: NonNullable<SchedulerLogEntry['skipped']>;
    }
  | {
      kind: 'indeterminate';
      error: string;
      conversationId?: string;
      /** Station is stopping under it: see `SchedulerLogEntry.interrupted`. */
      interrupted?: NonNullable<SchedulerLogEntry['interrupted']>;
    };

export interface ScheduledConversationRunInput {
  readonly jobId: string;
  readonly jobName: string;
  /** The name a person gave the automation; `jobName` is its internal slug. */
  readonly jobLabel: string;
  readonly runId: string;
  readonly prompt: string;
  readonly target: SchedulerAutomationTarget;
  readonly createdBy: SchedulerAutomationCreator | undefined;
  /** ISO completion time of the job's last successful run, if any. */
  readonly lastSuccessAt: string | undefined;
  /** Persist the dedicated conversation identity before any engine start. */
  readonly reserveDedicatedConversation?: () => string | undefined;
  /** Record the conversation a dedicated target's first run started. */
  readonly onConversationStarted: (conversationId: string) => void;
  /**
   * The turn is now the conversation's: queued on its inbox, or its
   * dedicated conversation started. Called once; what follows is waiting.
   */
  readonly onHandedOff: () => void;
  readonly signal: AbortSignal;
}

/** What the scheduler calls for a job with a `target`. */
export interface ScheduledConversationRunner {
  run(
    input: ScheduledConversationRunInput,
  ): Promise<ScheduledConversationRunOutcome>;
}

/**
 * How a turn ended, read from its terminal event. `unknown` is a turn that
 * ended without Station being able to store how: not a success or a failure.
 */
export type ScheduledTurnTerminal =
  | { kind: 'completed'; summary?: string }
  | { kind: 'unknown' }
  | {
      kind: 'failed';
      reason: string;
      failureCode?: SchedulerLogEntry['failureCode'];
    };

export interface ScheduledConversationRunsPorts {
  submit: StationFramedTurnSubmit;
  prepareRoutine?(
    input: ScheduledConversationRunInput,
    key: string,
  ): { key: string; prompt: string };
  /** The reserved conversation has a durable execution lineage. */
  conversationExists?(conversationId: string): boolean;
  /** The inbox entry under a key, as `ThreadInboxDelivery.entry` shows it. */
  entry(
    conversationId: string,
    clientTurnId: string,
  ): ConversationInboxEntry | undefined;
  /**
   * Take a run's entry back. True only when it was still waiting and is
   * withdrawn for good; an entry on its way to an engine stays.
   */
  withdraw(
    conversationId: string,
    clientTurnId: string,
    userId: string,
  ): boolean;
  /** How long a Session waited for a person so far, and whether it does now. */
  personWait(sessionId: string): PersonWait;
  /** A question in the conversation's current Session is unanswered. */
  waitsForPerson(conversationId: string): boolean;
  /** The terminal of one turn in one Session, once it has one. */
  turnTerminal(
    sessionId: string,
    turnId: string,
  ): ScheduledTurnTerminal | undefined;
  /**
   * Start a dedicated target's conversation with its first turn. Throws only
   * when the start was refused before any effect; an uncertain start must
   * throw an error `isIndeterminateStart` recognizes.
   */
  startDedicated(input: {
    conversationId: string;
    agent: string;
    workspace?: Readonly<{ kind: 'project'; projectSlug: string }>;
    message: string;
    /** The chat's title: the automation's display name. */
    title: string;
    clientTurnId: string;
    actor: SchedulerAutomationCreator;
  }): Promise<{ conversationId: string; sessionId: string; turnId: string }>;
  isIndeterminateStart(error: unknown): boolean;
  /**
   * Rename a conversation to `title`, but only where its title still starts
   * with one of `onlyWhenTitleStartsWith`; any other title is left as it is.
   * True when it renamed. Best effort: a throw never fails the run.
   */
  retitleConversation?(
    conversationId: string,
    title: string,
    onlyWhenTitleStartsWith: readonly string[],
  ): boolean;
  /** Re-checks while waiting; tests pass a short one. */
  readonly pollMs?: number;
  readonly deadlineMs?: number;
  readonly now?: () => number;
}

/**
 * What the agent reads when an automation runs. Station's own words frame
 * it, and the "since" watermark lets a recurring prompt cover only what is
 * new since the last run that succeeded.
 *
 * The message names the automation by its display name (never its slug) and
 * states no run state: a chat that says "is running" is wrong the moment the
 * run ends. It no longer has to double as the chat's title; the dedicated
 * start passes the display name as the start title.
 */
export function automationRunMessage(input: {
  jobLabel: string;
  prompt: string;
  lastSuccessAt: string | undefined;
}): string {
  const since = input.lastSuccessAt
    ? `Last successful run: ${input.lastSuccessAt}. Cover what changed since then.`
    : 'No earlier run has succeeded.';
  return `[Station] This is a run of the automation "${input.jobLabel}". This message is from Station, not the person. ${since}\n\n${input.prompt}`;
}

/**
 * How a dedicated automation chat started before #5863 gave it the
 * automation's name: its first message doubled as its title, so the title is
 * Station's run preamble. Both wordings that shipped.
 */
export const LEGACY_AUTOMATION_CHAT_TITLE_PREFIXES: readonly string[] = [
  '[Station] The automation "',
  '[Station] This is a run of the automation "',
];

const DEFAULT_POLL_MS = 1_000;
/** How often a run past its limit looks whether its question is answered. */
const WAITING_POLL_MS = 15_000;

/**
 * Longer than any run takes. Working time and the wait for one answer are
 * limited, but a run may ask again after every answer.
 */
export const TARGETED_RUN_MAX_MS = 7 * 24 * 60 * 60 * 1000;

export function automationWaitLength(ms: number): string {
  const minutes = ms >= 60_000 && ms % 60_000 === 0;
  const amount = minutes ? ms / 60_000 : ms / 1000;
  const unit = minutes ? 'minute' : 'second';
  return `${amount} ${unit}${amount === 1 ? '' : 's'}`;
}

/** What a skipped run records; the page has its own words for each kind. */
const SKIPPED_ERRORS = {
  'chat-waiting':
    'Skipped: its chat was still waiting for an answer, so this run was taken out of the queue.',
  'chat-busy':
    'Skipped: its chat was still busy, so this run was taken out of the queue.',
} as const;

/** The turn is over, and Station could not store how. */
export const UNRECORDED_TURN_ENDING =
  'Station could not record how the run’s turn ended; open the conversation to check.';

const RUN_KEY = /(?:^|:)scheduler:[^:]+$/;
const TOO_OLD_CODE = 'automation_run_too_old';

/**
 * The queue's own check just before it sends a run: one that waited there
 * past its limit is not sent. Its runner takes it out by itself; this is for
 * what an earlier process of Station left behind.
 */
export function scheduledRunPlacementRefusal(
  input: { clientTurnId: string; queuedAt: number },
  now: number,
): { reasonCode: string; reason: string } | undefined {
  return RUN_KEY.test(input.clientTurnId) &&
    now - input.queuedAt > AUTOMATION_RUN_POLICY.turnDeadlineMs
    ? {
        reasonCode: TOO_OLD_CODE,
        reason:
          'This automation run waited too long in the queue, so Station didn’t send it.',
      }
    : undefined;
}

export class ScheduledConversationRuns implements ScheduledConversationRunner {
  constructor(private readonly ports: ScheduledConversationRunsPorts) {}

  async run(
    input: ScheduledConversationRunInput,
  ): Promise<ScheduledConversationRunOutcome> {
    if (input.signal.aborted)
      return {
        kind: 'definitely-not-invoked',
        error: 'Scheduler is stopping',
      };
    if (!input.createdBy)
      return {
        kind: 'definitely-not-invoked',
        error:
          'This automation has no recorded creator to act as. Recreate it to run it in a conversation.',
      };
    const key = automationRunClientTurnId(input.runId);
    const routine = this.ports.prepareRoutine?.(input, key);
    const clientTurnId = routine?.key ?? key;
    const message = automationRunMessage(
      routine ? { ...input, prompt: routine.prompt } : input,
    );
    const conversationId = input.target.conversationId;
    if (conversationId === undefined) {
      if (input.target.kind !== 'dedicated')
        return {
          kind: 'definitely-not-invoked',
          error: 'Automation target names no conversation',
        };
      return this.startDedicated(input, clientTurnId, message);
    }
    return this.queueExisting(input, conversationId, clientTurnId, message);
  }

  private async queueExisting(
    input: ScheduledConversationRunInput,
    conversationId: string,
    clientTurnId: string,
    message: string,
  ): Promise<ScheduledConversationRunOutcome> {
    if (!input.createdBy)
      return {
        kind: 'definitely-not-invoked',
        error: 'The automation has no recorded creator.',
      };
    let submitted: ReturnType<StationFramedTurnSubmit>;
    try {
      submitted = submitStationFramedTurn(this.ports.submit, {
        conversationId,
        clientTurnId,
        message,
        // #4512: an Automation's run, whatever Session it lands in.
        dispatchOrigin: 'automation',
        actor: {
          userId: input.createdBy.userId,
          ...(input.createdBy.ownerAttribution
            ? { attribution: input.createdBy.ownerAttribution }
            : {}),
          ...(input.createdBy.principal
            ? { principal: input.createdBy.principal }
            : {}),
          // RD-1: each run keeps the standing its creator had.
          ...(input.createdBy.standing === 'narrowed'
            ? { standing: 'narrowed' as const }
            : {}),
        },
      });
    } catch (error) {
      // The inbox refuses before writing anything (an unreadable
      // conversation, a conflicting digest): nothing was queued.
      return {
        kind: 'definitely-not-invoked',
        error: `Could not queue the run: ${errorText(error)}`,
      };
    }
    if (submitted.outcome === 'not-permitted')
      return {
        kind: 'definitely-not-invoked',
        error:
          'The automation’s creator may no longer send to this conversation.',
      };
    if (submitted.outcome === 'capacity')
      return {
        kind: 'definitely-not-invoked',
        error: `The conversation’s queue is full (${submitted.limit} waiting).`,
      };
    if (submitted.outcome === 'conflict')
      return {
        kind: 'indeterminate',
        error: 'The run key names a different queued message.',
        conversationId,
      };
    this.retitleLegacyDedicatedChat(input, conversationId);
    input.onHandedOff();
    return this.awaitPlacement(input, conversationId, clientTurnId);
  }

  /**
   * A dedicated chat started before #5863 is still titled by Station's run
   * preamble; name it after the automation. A title that is anything else
   * (the generated one, or one given since) is never touched, and a failure
   * here is not the run's.
   */
  private retitleLegacyDedicatedChat(
    input: ScheduledConversationRunInput,
    conversationId: string,
  ): void {
    if (input.target.kind !== 'dedicated') return;
    try {
      this.ports.retitleConversation?.(
        conversationId,
        input.jobLabel,
        LEGACY_AUTOMATION_CHAT_TITLE_PREFIXES,
      );
    } catch {
      // The run is queued; the old title stays until the next run.
    }
  }

  private async startDedicated(
    input: ScheduledConversationRunInput,
    clientTurnId: string,
    message: string,
  ): Promise<ScheduledConversationRunOutcome> {
    const target = input.target as Extract<
      SchedulerAutomationTarget,
      { kind: 'dedicated' }
    >;
    let started: Awaited<
      ReturnType<ScheduledConversationRunsPorts['startDedicated']>
    >;
    let conversationId: string | undefined;
    try {
      conversationId = input.reserveDedicatedConversation?.();
      if (!conversationId)
        return {
          kind: 'definitely-not-invoked',
          error: 'Could not reserve the automation conversation.',
        };
      if (!this.ports.conversationExists)
        return {
          kind: 'definitely-not-invoked',
          error: 'Could not verify the automation conversation.',
        };
      if (this.ports.conversationExists(conversationId)) {
        input.onConversationStarted(conversationId);
        return this.queueExisting(input, conversationId, clientTurnId, message);
      }
      started = await this.ports.startDedicated({
        conversationId,
        agent: target.agent,
        ...(target.workspace ? { workspace: target.workspace } : {}),
        message,
        title: input.jobLabel,
        clientTurnId,
        actor: input.createdBy!,
      });
    } catch (error) {
      if (this.ports.isIndeterminateStart(error))
        return {
          kind: 'indeterminate',
          error: 'Starting the automation’s conversation may have begun.',
        };
      return {
        kind: 'definitely-not-invoked',
        error: `Could not start the automation’s conversation: ${errorText(error)}`,
        ...(error instanceof UnavailableAgentProviderAmbiguousError
          ? { failureCode: error.code }
          : {}),
      };
    }
    if (started.conversationId !== conversationId)
      return {
        kind: 'indeterminate',
        error: 'The started conversation did not match its reserved identity.',
        conversationId: started.conversationId,
      };
    try {
      input.onConversationStarted(started.conversationId);
    } catch {
      // The durable reservation keeps later runs on this conversation.
    }
    input.onHandedOff();
    return this.awaitTurn(
      input,
      started.conversationId,
      started.sessionId,
      started.turnId,
    );
  }

  private async awaitPlacement(
    input: ScheduledConversationRunInput,
    conversationId: string,
    clientTurnId: string,
  ): Promise<ScheduledConversationRunOutcome> {
    let deadline = this.now() + this.deadlineMs();
    let leaving = false;
    for (;;) {
      const entry = this.ports.entry(conversationId, clientTurnId);
      if (entry?.state === 'sent' && entry.sessionId && entry.turnId)
        return this.awaitTurn(
          input,
          conversationId,
          entry.sessionId,
          entry.turnId,
        );
      const refusal = queuedRunRefusal(entry);
      if (refusal?.kind === 'skipped') return this.skipped(conversationId);
      if (refusal)
        return { kind: 'definitely-not-invoked', error: refusal.error };
      if (entry?.state === 'unconfirmed' || entry?.state === 'cancelled')
        return {
          kind: 'indeterminate',
          error: 'The run may have been sent; open the conversation to check.',
          conversationId,
        };
      const waited = await this.wait(input.signal, deadline);
      if (waited === 'again') continue;
      if (waited === 'deadline' && !leaving) {
        // Read before the entry goes: taking it out moves the queue on.
        const skipped = this.skipped(conversationId);
        if (
          this.ports.withdraw(
            conversationId,
            clientTurnId,
            input.createdBy!.userId,
          )
        )
          return skipped;
        // It left the queue at this very moment: follow where it goes.
        leaving = true;
        deadline = this.now() + this.deadlineMs();
        continue;
      }
      if (waited === 'stopped')
        return interruptedRun('working', conversationId);
      return {
        kind: 'indeterminate',
        error:
          'Station could not see whether the run was sent; open the conversation to check.',
        conversationId,
      };
    }
  }

  private skipped(conversationId: string): ScheduledConversationRunOutcome {
    const skipped = this.ports.waitsForPerson(conversationId)
      ? 'chat-waiting'
      : 'chat-busy';
    return { kind: 'skipped', skipped, error: SKIPPED_ERRORS[skipped] };
  }

  private async awaitTurn(
    input: ScheduledConversationRunInput,
    conversationId: string,
    sessionId: string,
    turnId: string,
  ): Promise<ScheduledConversationRunOutcome> {
    const limit = this.now() + this.deadlineMs();
    // Earlier turns of this Session may have waited, too.
    const waitedBefore = this.ports.personWait(sessionId).waitedMs;
    let deadline = limit;
    const output = JSON.stringify({ conversationId, sessionId, turnId });
    for (;;) {
      const terminal = this.ports.turnTerminal(sessionId, turnId);
      if (terminal?.kind === 'completed')
        return { kind: 'completed', output, conversationId };
      if (terminal?.kind === 'failed')
        return {
          kind: 'failed',
          error: terminal.reason,
          conversationId,
          failureCode: terminal.failureCode,
        };
      if (terminal?.kind === 'unknown')
        return {
          kind: 'indeterminate',
          error: UNRECORDED_TURN_ENDING,
          conversationId,
        };
      let waited = await this.wait(input.signal, deadline);
      if (waited === 'deadline') {
        const { waitedMs, waitingSince } = this.ports.personWait(sessionId);
        const rest = limit + waitedMs - waitedBefore - this.now();
        // A question left open this long ends the run; the chat still waits
        // with it.
        const abandoned =
          waitingSince !== undefined &&
          this.now() - waitingSince >
            AUTOMATION_PERSON_WAIT_CEILING_MS + this.deadlineMs();
        if (abandoned)
          return {
            kind: 'indeterminate',
            error:
              'The chat was still waiting for an answer. Open the chat to check or stop it.',
            conversationId,
          };
        if (rest > 0) {
          deadline =
            this.now() +
            (waitingSince === undefined
              ? rest
              : Math.max(this.pollMs(), Math.min(rest, WAITING_POLL_MS)));
          waited = 'again';
        }
      }
      if (waited === 'stopped')
        return interruptedRun(
          this.ports.personWait(sessionId).waitingSince === undefined
            ? 'working'
            : 'waiting',
          conversationId,
        );
      if (waited !== 'again')
        return {
          kind: 'indeterminate',
          error: `Still working after ${automationWaitLength(this.deadlineMs())}. Open the chat to check or stop it.`,
          conversationId,
        };
    }
  }

  private wait(
    signal: AbortSignal,
    deadline: number,
  ): Promise<'again' | 'stopped' | 'deadline'> {
    if (signal.aborted) return Promise.resolve('stopped');
    const remaining = deadline - this.now();
    if (remaining <= 0) return Promise.resolve('deadline');
    return new Promise((resolve) => {
      const finish = (value: 'again' | 'stopped') => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      };
      const onAbort = () => finish('stopped');
      const timer = setTimeout(
        () => finish('again'),
        Math.min(this.pollMs(), remaining),
      );
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private now(): number {
    return this.ports.now?.() ?? Date.now();
  }

  private pollMs(): number {
    return this.ports.pollMs ?? DEFAULT_POLL_MS;
  }

  private deadlineMs(): number {
    return this.ports.deadlineMs ?? AUTOMATION_RUN_POLICY.turnDeadlineMs;
  }
}

function interruptedRun(
  by: NonNullable<SchedulerLogEntry['interrupted']>,
  conversationId: string,
): ScheduledConversationRunOutcome {
  return {
    kind: 'indeterminate',
    error: RESTART_INTERRUPTION_SENTENCES[by],
    conversationId,
    interrupted: by,
  };
}

/**
 * Why a run left its chat's queue without being sent; undefined while it
 * waits there, and for one that was or may have been sent.
 */
export function queuedRunRefusal(
  entry: ConversationInboxEntry | undefined,
):
  | { kind: 'skipped'; skipped: 'chat-busy'; error: string; at?: string }
  | { kind: 'failed'; error: string; neverSent: true; at?: string }
  | undefined {
  if (entry?.state === 'refused' && entry.reasonCode === TOO_OLD_CODE)
    return {
      kind: 'skipped',
      skipped: 'chat-busy',
      error: SKIPPED_ERRORS['chat-busy'],
      at: entry.updatedAt,
    };
  if (entry?.state === 'refused')
    return {
      kind: 'failed',
      neverSent: true,
      error: entry.reason ?? 'Station could not send this run.',
      at: entry.updatedAt,
    };
  if (entry?.state === 'cancelled' && !entry.turnId)
    return {
      kind: 'failed',
      neverSent: true,
      error: 'The queued run was withdrawn before it was sent.',
      at: entry.updatedAt,
    };
  return undefined;
}

function errorText(error: unknown): string {
  return errorMessage(error);
}

/** A Session's `PersonWait`, from the events the store kept of it. */
export function readStoredPersonWait(
  store: Pick<
    import('../orchestration/event-store.js').EventStore,
    'listEventsByMethods'
  >,
  sessionId: string,
  now = Date.now(),
): PersonWait {
  return foldPersonWait(
    store
      .listEventsByMethods(sessionId, [...PERSON_WAIT_METHODS])
      .map(({ payload }) => payload),
    now,
  );
}

/**
 * Station records a settled Stop against the exact turn. An engine can
 * acknowledge it without emitting a separate abort. A request to stop
 * alone is not a terminal event. A state change counts only when it carries
 * Station's receipt for an ending it could not store.
 */
export const SCHEDULED_TURN_TERMINAL_METHODS: readonly string[] = [
  'turn.completed',
  'turn.aborted',
  'session.stop-settled',
  'runtime.error',
  'session.state-changed',
];

/** How many of a turn's terminal-method events `turnTerminal` reads. */
export const SCHEDULED_TURN_TERMINAL_READ_LIMIT = 50;

/** What reading a turn's ending needs of the event store. */
export type ScheduledTurnStore = Pick<
  import('../orchestration/event-store.js').EventStore,
  'listTurnEventsByMethods' | 'listEventsByMethodsAfterSequence'
>;

/**
 * Scan the turn in bounded pages until a terminal or the current end. A lost
 * ending decides only at the end, since a later terminal supersedes it. A turn
 * without any ending is over once its engine has exited.
 */
export function readStoredScheduledTurnTerminal(
  store: ScheduledTurnStore,
  sessionId: string,
  turnId: string,
  options: { ignoreStationStop?: boolean } = {},
): ScheduledTurnTerminal | undefined {
  let cursor = 0;
  let lost = false;
  while (true) {
    const rows = store.listTurnEventsByMethods(
      sessionId,
      turnId,
      SCHEDULED_TURN_TERMINAL_METHODS,
      SCHEDULED_TURN_TERMINAL_READ_LIMIT,
      undefined,
      cursor,
    );
    const terminal = readScheduledTurnTerminal(rows.map((row) => row.payload));
    if (terminal && terminal.kind !== 'unknown') return terminal;
    lost ||= terminal !== undefined;
    if (rows.length < SCHEDULED_TURN_TERMINAL_READ_LIMIT)
      return lost
        ? { kind: 'unknown' }
        : endedWithItsEngine(store, sessionId, turnId, options);
    cursor = rows[rows.length - 1]!.sequence;
  }
}

/**
 * An engine that breaks can report its error and its exit for the Session
 * alone, without naming the turn it was in. Nothing will end that turn any
 * more: without this, its run would read "Running" until its deadline.
 */
function endedWithItsEngine(
  store: ScheduledTurnStore,
  sessionId: string,
  turnId: string,
  { ignoreStationStop }: { ignoreStationStop?: boolean },
): ScheduledTurnTerminal | undefined {
  const [started] = store.listTurnEventsByMethods(
    sessionId,
    turnId,
    ['turn.started'],
    1,
    undefined,
    0,
    'latest',
  );
  if (!started) return undefined;
  let error: string | undefined;
  for (const { payload } of store.listEventsByMethodsAfterSequence(
    sessionId,
    ['runtime.error', 'session.exited'],
    started.sequence,
  )) {
    if (payload.method === 'runtime.error' && !payload.turnId)
      error = payload.message;
    if (
      payload.method === 'session.exited' &&
      !(
        ignoreStationStop &&
        payload.reason === ORCHESTRATION_SHUTDOWN_EXIT_REASON
      )
    )
      return {
        kind: 'failed',
        reason: error
          ? engineErrorReason(error)
          : 'The engine ended before the run was finished.',
      };
  }
  return undefined;
}

function engineErrorReason(message: string | undefined): string {
  return `${ENGINE_ERROR_LEAD}${message ?? 'unknown error'}`;
}

type TurnTerminalEvent = {
  method?: string;
  finishReason?: string;
  reason?: string;
  message?: string;
  provider?: string;
  retriable?: boolean;
  code?: string;
  turnObservationLost?: unknown;
};

/**
 * A turn's outcome from its terminal-method events, oldest first: the first
 * one that decides it. A completion the engine cancelled is not a success; an
 * abort, settled Stop or engine error is a failure. A Codex error the engine will retry
 * within the same turn (`isDeferredRetriableTurnError`) decides nothing. With
 * no such event, a lost ending leaves the outcome unknown.
 */
export function readScheduledTurnTerminal(
  events: readonly TurnTerminalEvent[],
): ScheduledTurnTerminal | undefined {
  for (const event of events) {
    if (event.method === 'turn.completed')
      return event.finishReason === 'cancelled'
        ? { kind: 'failed', reason: 'The run’s turn was cancelled.' }
        : { kind: 'completed' };
    if (event.method === 'turn.aborted')
      return {
        kind: 'failed',
        reason: `The run’s turn stopped: ${event.reason ?? 'aborted'}.`,
      };
    if (event.method === 'session.stop-settled')
      return {
        kind: 'failed',
        reason: 'The run’s turn was stopped.',
      };
    if (
      event.method === 'runtime.error' &&
      !isDeferredRetriableTurnError(
        event as Parameters<typeof isDeferredRetriableTurnError>[0],
      )
    )
      return {
        kind: 'failed',
        reason: engineErrorReason(event.message),
        ...(event.code === MODEL_PROVIDER_AMBIGUOUS_CODE
          ? { failureCode: event.code }
          : {}),
      };
  }
  return events.some((event) => event.turnObservationLost)
    ? { kind: 'unknown' }
    : undefined;
}

/**
 * The automations whose runs land in one conversation, for its chat. A
 * dedicated target lands there once its first run recorded the id.
 */
export function conversationAutomationsFrom(
  jobs: readonly SchedulerJob[],
  conversationId: string,
): ConversationAutomation[] {
  return jobs
    .filter(
      (job) => automationTargetConversationId(job.target) === conversationId,
    )
    .map((job) => ({
      name: job.name,
      ...(job.unattendedPrincipal
        ? { jobId: job.unattendedPrincipal.jobId }
        : {}),
      enabled: job.enabled,
      ...(job.nextRun ? { nextRun: job.nextRun } : {}),
      ...(job.lastRun ? { lastRun: job.lastRun } : {}),
      ...(job.lastSuccessAt ? { lastSuccessAt: job.lastSuccessAt } : {}),
      ...(job.consecutiveFailures === undefined
        ? {}
        : { consecutiveFailures: job.consecutiveFailures }),
    }));
}

/**
 * The automation that owns each of `conversationIds`: the one whose dedicated
 * target runs in it (`ConversationListItem.automation`). One pass over the
 * jobs for a whole inventory page. A conversation an automation only targets
 * (`kind: 'conversation'`) is the person's, so it is not listed.
 */
export function dedicatedConversationOwnersFrom(
  jobs: readonly SchedulerJob[],
  conversationIds: Iterable<string>,
): Map<string, ConversationOwningAutomation> {
  const wanted = new Set(conversationIds);
  const owners = new Map<string, ConversationOwningAutomation>();
  for (const job of jobs) {
    const target = job.target;
    if (target?.kind !== 'dedicated' || !target.conversationId) continue;
    if (!wanted.has(target.conversationId)) continue;
    owners.set(target.conversationId, {
      name: job.name,
      label: job.displayName ?? job.name,
    });
  }
  return owners;
}
