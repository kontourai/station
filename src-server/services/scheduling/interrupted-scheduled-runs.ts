/**
 * What became of an automation's run that a Station restart cut off.
 *
 * The run's turn is in its chat. After a restart, interrupted-turn recovery
 * closes that turn there and the person may press Continue, which sends one
 * turn under a key derived from the interruption. Both are in the chat's own
 * record, so the run is followed by reading it: nothing here starts, sends or
 * repeats anything.
 */
import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import {
  automationRunClientTurnId,
  type SchedulerLogEntry,
} from '@kontourai/station-contracts/scheduler';
import { turnInterruptedContinueClientTurnId } from '@kontourai/station-shared/conversation-message';
import type { EventStore } from '../orchestration/event-store.js';
import {
  INTERRUPTED_TURN_ABORT_EVENT_PREFIX,
  INTERRUPTED_TURN_REQUEST_REASON,
} from '../orchestration/interrupted-turn-recovery.js';
import {
  queuedRunRefusal,
  readStoredScheduledTurnTerminal,
  SCHEDULED_TURN_TERMINAL_METHODS,
  type ScheduledTurnStore,
  UNRECORDED_TURN_ENDING,
} from './scheduled-conversation-runs.js';
import type {
  InterruptedRunFinding,
  InterruptedSchedulerRun,
} from './scheduler-ledger.js';

export interface InterruptedScheduledRunsPorts {
  store: ScheduledTurnStore &
    Pick<
      EventStore,
      | 'conversationSessions'
      | 'latestEventByMethod'
      | 'turnStartedByClientTurn'
      | 'readProjectTaskRoomExecutionBinding'
    >;
  /** The key the run's turn was sent under, where it is not the plain one. */
  turnKey?(jobName: string, key: string): string;
  /** The inbox entry under a key, as `ThreadInboxDelivery.entry` shows it. */
  entry(
    conversationId: string,
    clientTurnId: string,
  ): ConversationInboxEntry | undefined;
}

/** Continues followed in one go; each is a restart during the one before. */
const MAX_CONTINUES = 50;

/** Undefined: the chat has nothing to say about the run yet. */
export function readInterruptedScheduledRun(
  ports: InterruptedScheduledRunsPorts,
  run: InterruptedSchedulerRun,
): InterruptedRunFinding | undefined {
  const { store } = ports;
  const sessionIds = [
    ...new Set([
      run.conversationId,
      ...store
        .conversationSessions(run.conversationId)
        .map(({ sessionId }) => sessionId),
    ]),
  ];
  const turnUnder = (clientTurnId: string) => {
    for (const sessionId of sessionIds) {
      const turnId = store.turnStartedByClientTurn(sessionId, clientTurnId);
      if (turnId) return { sessionId, turnId };
    }
    return undefined;
  };

  const plainKey = automationRunClientTurnId(run.runId);
  const key = ports.turnKey?.(run.jobName, plainKey) ?? plainKey;
  const entry = ports.entry(run.conversationId, key);
  let turn =
    turnUnder(key) ??
    (entry?.sessionId && entry.turnId
      ? { sessionId: entry.sessionId, turnId: entry.turnId }
      : undefined);
  if (!turn) {
    // It was still in the chat's queue, which outlives a restart: it is sent
    // from there, or taken out for the queue's own reasons.
    if (entry?.state === 'queued' || entry?.state === 'sending')
      return { kind: 'running' };
    // Station can't tell whether it reached the chat: nothing goes on for sure.
    if (entry?.state === 'unconfirmed')
      return { kind: 'interrupted', at: entry.updatedAt, by: 'working' };
    const refusal = queuedRunRefusal(entry);
    return (
      refusal && { ...refusal, at: refusal.at ?? new Date().toISOString() }
    );
  }

  let interrupted: InterruptedRunFinding | undefined;
  for (let followed = 0; followed < MAX_CONTINUES; followed += 1) {
    const output = turnOutput(store, run, turn);
    const cut = interruptionOf(store, turn);
    if (!cut) return stateOf(store, turn, output);
    interrupted = {
      kind: 'interrupted',
      at: cut.at,
      by: cut.by,
      output,
      ...(isLatestTurn(store, sessionIds, turn)
        ? { isChatsLatest: true as const }
        : {}),
    };
    const next = turnUnder(turnInterruptedContinueClientTurnId(cut.boundaryId));
    if (!next) return interrupted;
    turn = next;
  }
  return interrupted;
}

/** Whether no turn of the chat, in any of its Sessions, started after this. */
function isLatestTurn(
  store: InterruptedScheduledRunsPorts['store'],
  sessionIds: readonly string[],
  turn: Turn,
): boolean {
  const starts = sessionIds.flatMap((sessionId) => {
    const start = store.latestEventByMethod(sessionId, 'turn.started');
    return start ? [start] : [];
  });
  const latest = starts.reduce<(typeof starts)[number] | undefined>(
    (best, start) => (!best || start.createdAt > best.createdAt ? start : best),
    undefined,
  );
  return latest?.threadId === turn.sessionId && latest.turnId === turn.turnId;
}

type Turn = Readonly<{ sessionId: string; turnId: string }>;

/** Recovery's own record that this turn was cut off, and what it was doing. */
function interruptionOf(
  store: ScheduledTurnStore,
  { sessionId, turnId }: Turn,
):
  | {
      boundaryId: string;
      at: string;
      by: NonNullable<SchedulerLogEntry['interrupted']>;
    }
  | undefined {
  const rows = store.listTurnEventsByMethods(
    sessionId,
    turnId,
    ['request.resolved', 'turn.aborted'],
    100,
    undefined,
    0,
    'latest',
  );
  const abort = rows.find(({ id }) =>
    id.startsWith(INTERRUPTED_TURN_ABORT_EVENT_PREFIX),
  );
  if (!abort) return undefined;
  // Recovery settles what the turn still asked just before it closes it.
  const waited = rows.some(
    ({ payload }) =>
      payload.method === 'request.resolved' &&
      payload.blocking !== false &&
      payload.response?.reason === INTERRUPTED_TURN_REQUEST_REASON,
  );
  return {
    boundaryId: abort.id.slice(INTERRUPTED_TURN_ABORT_EVENT_PREFIX.length),
    at: abort.createdAt,
    by: waited ? 'waiting' : 'working',
  };
}

function stateOf(
  store: ScheduledTurnStore,
  { sessionId, turnId }: Turn,
  output: string,
): InterruptedRunFinding {
  const terminal = readStoredScheduledTurnTerminal(store, sessionId, turnId, {
    // Station's own stop leaves the turn to recovery; it is not its ending.
    ignoreStationStop: true,
  });
  if (!terminal) return { kind: 'running' };
  const at = endedAt(store, sessionId, turnId);
  if (terminal.kind === 'completed') return { kind: 'completed', at, output };
  if (terminal.kind === 'failed')
    return {
      kind: 'failed',
      at,
      error: terminal.reason,
      ...(terminal.failureCode ? { failureCode: terminal.failureCode } : {}),
    };
  return { kind: 'unknown', at, error: UNRECORDED_TURN_ENDING };
}

/** When the turn's last ending was recorded; an engine that just exited: now. */
function endedAt(
  store: ScheduledTurnStore,
  sessionId: string,
  turnId: string,
): string {
  const [last] = store.listTurnEventsByMethods(
    sessionId,
    turnId,
    SCHEDULED_TURN_TERMINAL_METHODS,
    1,
    undefined,
    0,
    'latest',
  );
  return last?.createdAt ?? new Date().toISOString();
}

/** What a finished run records as its output: where its work is. */
function turnOutput(
  store: InterruptedScheduledRunsPorts['store'],
  run: InterruptedSchedulerRun,
  { sessionId, turnId }: Turn,
): string {
  const task = store.readProjectTaskRoomExecutionBinding(sessionId);
  return JSON.stringify({
    ...(task ? { projectId: task.projectId, taskId: task.taskId } : {}),
    conversationId: run.conversationId,
    sessionId,
    turnId,
  });
}
