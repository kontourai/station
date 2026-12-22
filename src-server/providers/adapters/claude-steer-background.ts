import { errorMessage } from '../../utils/error-message.js';
import {
  type ClaudeSdkTurnState,
  unreadClaudeSteerTurnId,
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
}

export interface ClaudeSteerBackgroundState extends ClaudeSdkTurnState {
  stopping?: boolean;
  activeToolCalls?: Map<string, ClaudeForegroundToolCall>;
  /** Tool calls with a move scheduled or in flight. */
  steerMoves?: Set<string>;
  /** Claude refused to background work in this session (it is disabled). */
  steerMovesUnavailable?: true;
}

export interface ClaudeSteerBackgroundPorts {
  backgroundTasks?: (toolUseId: string) => Promise<boolean>;
  onUnavailable: (reason: string) => void;
}

function blocksUnreadSteer(
  record: ClaudeSteerBackgroundState,
  toolCallId: string,
): boolean {
  const call = record.activeToolCalls?.get(toolCallId);
  const turnId = unreadClaudeSteerTurnId(record);
  return (
    !record.stopping &&
    !record.steerMovesUnavailable &&
    turnId !== undefined &&
    call !== undefined &&
    call.turnId === turnId &&
    !call.backgrounded &&
    MOVABLE_TOOLS.has(call.toolName)
  );
}

/**
 * Schedules a move for every call an unread steer is waiting on. Called when
 * a steer is sent and after each engine message, so a call that starts while
 * the steer is still unread is covered too. Cheap when no steer is unread.
 */
export function moveWorkForUnreadClaudeSteer(
  record: ClaudeSteerBackgroundState,
  ports: ClaudeSteerBackgroundPorts,
): void {
  const { backgroundTasks } = ports;
  if (!backgroundTasks || unreadClaudeSteerTurnId(record) === undefined) return;
  for (const [toolCallId, call] of record.activeToolCalls ?? []) {
    if (!blocksUnreadSteer(record, toolCallId)) continue;
    record.steerMoves ??= new Set();
    const moves = record.steerMoves;
    if (moves.has(toolCallId)) continue;
    moves.add(toolCallId);
    const attempt = async (attemptsLeft: number): Promise<void> => {
      if (!blocksUnreadSteer(record, toolCallId)) {
        moves.delete(toolCallId);
        return;
      }
      try {
        if (await backgroundTasks(toolCallId)) {
          const moved = record.activeToolCalls?.get(toolCallId);
          if (moved) moved.backgrounded = true;
          moves.delete(toolCallId);
          return;
        }
      } catch (error) {
        moves.delete(toolCallId);
        // A closing session rejects its control requests; that is not news.
        if (record.stopping || record.steerMovesUnavailable) return;
        record.steerMovesUnavailable = true;
        ports.onUnavailable(errorMessage(error));
        return;
      }
      if (attemptsLeft <= 1) moves.delete(toolCallId);
      else schedule(MOVE_RETRY_MS, attemptsLeft - 1);
    };
    const schedule = (delayMs: number, attemptsLeft: number) => {
      setTimeout(() => void attempt(attemptsLeft), delayMs).unref?.();
    };
    const ranForMs = Date.now() - (call.startedAtMs ?? Date.now());
    schedule(Math.max(0, STEER_GRACE_MS - ranForMs), MOVE_ATTEMPTS_MAX);
  }
}
