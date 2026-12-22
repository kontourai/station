import { errorMessage } from '../../utils/error-message.js';
import {
  type ClaudeSdkTurnState,
  claudeTurnStopRequested,
  unreadClaudeSteer,
} from './claude-sdk-turns.js';

/**
 * #6859: lets Claude read a steer while a command or subagent is running.
 *
 * Claude takes a mid-turn message at its next tool-round boundary, so one
 * sent during a long foreground call waits for that call to end. The SDK's
 * `backgroundTasks(toolUseId)` (Ctrl+B in the terminal) ends the round now:
 * the call returns "running in the background", the work goes on, and its
 * result arrives as a task notification.
 *
 * Only calls that block the steered turn are moved, only while the steer is
 * still unread, and only once they have run for {@link STEER_GRACE_MS}, so a
 * short command finishes in place.
 */
const STEER_GRACE_MS = 3_000;
/**
 * `backgroundTasks` answers false until Claude has registered the call as a
 * task, which can take a few seconds, and while it waits for an approval.
 */
const MOVE_RETRY_MS = 1_000;
const MOVE_ATTEMPTS_MAX = 15;

/** Tools whose foreground call Claude can move to the background. */
const MOVABLE_TOOLS = new Set(['Bash', 'PowerShell', 'Task', 'Agent']);

export interface ClaudeForegroundToolCall {
  toolName: string;
  turnId?: string;
  startedAtMs?: number;
  /** Started in the background, or moved there since. */
  backgrounded?: true;
  registeredAsTask?: true;
}

export interface ClaudeSteerBackgroundState extends ClaudeSdkTurnState {
  stopping?: boolean;
  activeToolCalls?: Map<string, ClaudeForegroundToolCall>;
  activeTasks?: ReadonlyMap<string, { taskId: string; toolCallId: string }>;
  /** Moves already scheduled, by steer, call and registration. */
  steerMoves?: Set<string>;
  /**
   * Calls Station moved to the background, or is asking to, by tool call id.
   * One request per call is out at a time, and only a call Claude confirmed
   * moving for it is Station's to stop: the person can move one meanwhile.
   * Stopping their turn must end them too (see {@link stopWorkMovedForSteer}).
   */
  movedForSteer?: Map<
    string,
    { turnId: string; state: 'asking' | 'moved'; taskId?: string }
  >;
  /** Claude refused to background work in this session (it is disabled). */
  steerMovesUnavailable?: true;
}

export interface ClaudeSteerBackgroundPorts {
  backgroundTasks?: (toolUseId: string) => Promise<boolean>;
  stopTask: (taskId: string) => Promise<void>;
  onUnavailable: (reason: string) => void;
  onStopFailed: (reason: string) => void;
}

/** Whether this call is what the steer `uuid` is still waiting on. */
function blocksSteer(
  record: ClaudeSteerBackgroundState,
  uuid: string,
  toolCallId: string,
): boolean {
  const call = record.activeToolCalls?.get(toolCallId);
  const steer = unreadClaudeSteer(record);
  return (
    !record.stopping &&
    !record.steerMovesUnavailable &&
    steer?.uuid === uuid &&
    call !== undefined &&
    call.turnId === steer.turnId &&
    !call.backgrounded &&
    MOVABLE_TOOLS.has(call.toolName)
  );
}

/**
 * Schedules a move for every call an unread steer is waiting on. Called when
 * a steer is sent and after each engine message, so a call that starts while
 * the steer is still unread is covered too. Cheap when no steer is unread.
 *
 * Each steer asks for a call at most {@link MOVE_ATTEMPTS_MAX} times, and once
 * more that often after Claude registers it as a task: a call that waited
 * longer than the first round for an approval can be moved only then.
 */
export function moveWorkForUnreadClaudeSteer(
  record: ClaudeSteerBackgroundState,
  ports: ClaudeSteerBackgroundPorts,
): void {
  stopWorkMovedForSteer(record, ports);
  const { backgroundTasks } = ports;
  const steer = unreadClaudeSteer(record);
  if (!steer) {
    record.steerMoves?.clear();
    return;
  }
  if (!backgroundTasks) return;
  for (const [toolCallId, call] of record.activeToolCalls ?? []) {
    if (!blocksSteer(record, steer.uuid, toolCallId)) continue;
    const key = JSON.stringify([
      steer.uuid,
      toolCallId,
      call.registeredAsTask === true,
    ]);
    record.steerMoves ??= new Set();
    if (record.steerMoves.has(key)) continue;
    record.steerMoves.add(key);
    const attempt = async (attemptsLeft: number): Promise<void> => {
      if (!blocksSteer(record, steer.uuid, toolCallId)) return;
      record.movedForSteer ??= new Map();
      const moved = record.movedForSteer;
      if (moved.get(toolCallId)?.state === 'asking') {
        if (attemptsLeft > 1) schedule(MOVE_RETRY_MS, attemptsLeft - 1);
        return;
      }
      const entry = {
        turnId: steer.turnId,
        state: 'asking' as 'asking' | 'moved',
      };
      moved.set(toolCallId, entry);
      try {
        if (await backgroundTasks(toolCallId)) {
          entry.state = 'moved';
          const movedCall = record.activeToolCalls?.get(toolCallId);
          if (movedCall) movedCall.backgrounded = true;
          stopWorkMovedForSteer(record, ports);
          return;
        }
        moved.delete(toolCallId);
      } catch (error) {
        moved.delete(toolCallId);
        // A closing session rejects its control requests; that is not news.
        if (record.stopping || record.steerMovesUnavailable) return;
        record.steerMovesUnavailable = true;
        ports.onUnavailable(errorMessage(error));
        return;
      }
      if (attemptsLeft > 1) schedule(MOVE_RETRY_MS, attemptsLeft - 1);
    };
    const schedule = (delayMs: number, attemptsLeft: number) => {
      setTimeout(() => void attempt(attemptsLeft), delayMs).unref?.();
    };
    const ranForMs = Date.now() - (call.startedAtMs ?? Date.now());
    schedule(Math.max(0, STEER_GRACE_MS - ranForMs), MOVE_ATTEMPTS_MAX);
  }
}

/**
 * Ends the work Station moved to the background for a turn that was stopped.
 * An interrupt spares background tasks (`perTaskStopAffordance`), but the
 * person did not put this one there: without the move, Stop would have ended
 * it. Called after the interrupt, when a move succeeds, and after each engine
 * message, because the task's id can arrive after any of them.
 */
export function stopWorkMovedForSteer(
  record: ClaudeSteerBackgroundState,
  ports: Pick<ClaudeSteerBackgroundPorts, 'stopTask' | 'onStopFailed'>,
): void {
  if (!record.movedForSteer?.size || record.stopping) return;
  for (const [toolCallId, entry] of record.movedForSteer) {
    if (entry.state !== 'moved') continue;
    const task = [...(record.activeTasks?.values() ?? [])].find(
      (candidate) => candidate.toolCallId === toolCallId,
    );
    // Seen running and gone since: it settled, and is nobody's to stop.
    if (!task && entry.taskId) record.movedForSteer.delete(toolCallId);
    if (!task) continue;
    entry.taskId = task.taskId;
    if (!claudeTurnStopRequested(record, entry.turnId)) continue;
    record.movedForSteer.delete(toolCallId);
    ports
      .stopTask(task.taskId)
      .catch((error: unknown) => ports.onStopFailed(errorMessage(error)));
  }
}
