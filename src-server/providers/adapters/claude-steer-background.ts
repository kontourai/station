import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { readClaudeCommandLifecycle } from './claude-sdk-turns.js';

/**
 * #6859: lets Claude read a steer while a command or subagent is running.
 *
 * The engine reads a steer only between tool calls, so one sent during a long
 * foreground call waits for that call. `Query.backgroundTasks(toolUseId)` is
 * the SDK's Ctrl+B: the call returns at once with a "running in the
 * background" result, the engine reads the steer in the SAME turn, and the
 * work goes on and reports through its `task_notification`, exactly like work
 * Claude backgrounded itself.
 *
 * What the engine does (live probe, claude 2.1.346):
 * - A call can be moved only once its `task_started` (`is_backgrounded:
 *   false`) arrived; before that the SDK answers `false`. A subagent's comes
 *   at once, a shell command's after it has run for a few seconds. So that
 *   frame starts the grace, never the `tool_use` block, whose call may still
 *   be waiting for an approval or for an earlier call.
 * - Shell calls of one message run one after another, and moving one starts
 *   the next. `make` then `make test` must not become a race, so a call stays
 *   in the foreground while a later call of its message has not started.
 */

/** How long a call may run in the foreground before a steer moves it. */
export const CLAUDE_STEER_GRACE_MS = 3_000;
const RETRY_DELAY_MS = 1_000;
const MAX_ATTEMPTS = 5;

interface TopLevelCall {
  /** The assistant message that issued the call: its batch. */
  messageId: string | undefined;
  /** The engine's id for the call's task, once it reported one. */
  taskId?: string;
  /** When the call may next be moved; absent while it cannot be. */
  movableAt?: number;
  attempts: number;
  moving?: boolean;
  /** It no longer blocks the turn, though its result may not be in yet. */
  backgrounded?: boolean;
}

export interface ClaudeSteerBackgroundOptions {
  backgroundTask: (toolUseId: string) => Promise<boolean>;
  /** Whether this turn is still running, and nobody asked to stop it. */
  isTurnLive: (turnId: string) => boolean;
  /** Whether this CLI reports when it takes each user message. */
  reportsLifecycle: () => boolean;
  onGaveUp: (details: { toolUseId: string; error?: unknown }) => void;
}

export class ClaudeSteerBackground {
  /** Steer uuid → its turn, until the engine takes the steer. */
  private readonly unread = new Map<string, string>();
  /** Open top-level calls, in the order Claude issued them. */
  private readonly calls = new Map<string, TopLevelCall>();
  /** A reply is still streaming, so it may yet add calls to its batch. */
  private replyStreaming = false;
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(private readonly options: ClaudeSteerBackgroundOptions) {}

  steerSent(steerUuid: string, turnId: string): void {
    this.unread.set(steerUuid, turnId);
    // A new steer gets its own tries at a call an earlier one gave up on.
    for (const call of this.calls.values()) call.attempts = 0;
    this.evaluate();
  }

  /** Called after the turn ledger has taken in `message`. */
  observe(message: SDKMessage): void {
    this.track(message);
    this.evaluate();
  }

  /** Re-reads whether the turn is live, e.g. once a Stop was requested. */
  refresh(): void {
    this.evaluate();
  }

  dispose(): void {
    this.disposed = true;
    this.unread.clear();
    this.calls.clear();
    this.clearTimer();
  }

  private track(message: SDKMessage): void {
    const lifecycle = readClaudeCommandLifecycle(message);
    if (lifecycle) {
      if (lifecycle.state !== 'queued')
        this.unread.delete(lifecycle.command_uuid);
      return;
    }
    if (message.type === 'result') {
      // The turn is over: what still runs was already in the background.
      this.unread.clear();
      this.calls.clear();
      this.replyStreaming = false;
      return;
    }
    if (message.type === 'stream_event') {
      if (message.parent_tool_use_id !== null) return;
      if (message.event.type === 'message_start') {
        this.replyStreaming = true;
        // Without lifecycle messages, the next reply is the evidence that
        // the engine took what was waiting.
        if (!this.options.reportsLifecycle()) this.unread.clear();
      } else if (message.event.type === 'message_stop') {
        this.replyStreaming = false;
      }
      return;
    }
    if (message.type === 'assistant' || message.type === 'user') {
      if (message.parent_tool_use_id !== null) return;
      const content = message.message?.content;
      if (!Array.isArray(content)) return;
      for (const block of content) {
        if (message.type === 'assistant' && block.type === 'tool_use')
          this.calls.set(block.id, {
            messageId: message.message.id,
            attempts: 0,
          });
        else if (block.type === 'tool_result')
          this.calls.delete(block.tool_use_id);
      }
      return;
    }
    if (message.type !== 'system') return;
    if (message.subtype === 'task_started') {
      // A subagent's own command names a call that is not top-level.
      const call = message.tool_use_id
        ? this.calls.get(message.tool_use_id)
        : undefined;
      if (!call) return;
      call.taskId = message.task_id;
      if (message.is_backgrounded === false)
        call.movableAt = Date.now() + CLAUDE_STEER_GRACE_MS;
      else call.backgrounded = true;
      return;
    }
    if (
      message.subtype === 'task_updated' &&
      message.patch?.is_backgrounded === true
    ) {
      for (const call of this.calls.values())
        if (call.taskId === message.task_id) call.backgrounded = true;
    }
  }

  private evaluate(): void {
    this.clearTimer();
    for (const [uuid, turnId] of this.unread)
      if (!this.options.isTurnLive(turnId)) this.unread.delete(uuid);
    if (this.disposed || this.unread.size === 0 || this.replyStreaming) return;
    const now = Date.now();
    let next = Number.POSITIVE_INFINITY;
    for (const [toolUseId, call] of this.calls) {
      if (
        call.movableAt === undefined ||
        call.backgrounded ||
        call.moving ||
        call.attempts >= MAX_ATTEMPTS ||
        this.holdsBackLaterCall(toolUseId, call)
      )
        continue;
      if (call.movableAt <= now) void this.move(toolUseId, call);
      else next = Math.min(next, call.movableAt);
    }
    if (next === Number.POSITIVE_INFINITY) return;
    this.timer = setTimeout(() => this.evaluate(), next - now);
    this.timer.unref?.();
  }

  /** Whether a later call of the same message is still waiting to start. */
  private holdsBackLaterCall(toolUseId: string, call: TopLevelCall): boolean {
    let later = false;
    for (const [id, other] of this.calls) {
      if (later && other.messageId === call.messageId && !other.taskId)
        return true;
      if (id === toolUseId) later = true;
    }
    return false;
  }

  private async move(toolUseId: string, call: TopLevelCall): Promise<void> {
    call.moving = true;
    call.attempts += 1;
    let moved = false;
    let error: unknown;
    try {
      moved = await this.options.backgroundTask(toolUseId);
    } catch (cause) {
      error = cause;
    }
    call.moving = false;
    if (moved) {
      call.backgrounded = true;
    } else {
      call.movableAt = Date.now() + RETRY_DELAY_MS;
      // A call that finished meanwhile is a normal refusal, not a failure.
      if (
        call.attempts >= MAX_ATTEMPTS &&
        !this.disposed &&
        this.calls.get(toolUseId) === call
      )
        this.options.onGaveUp({ toolUseId, error });
    }
    this.evaluate();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
