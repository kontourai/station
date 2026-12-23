/**
 * An existing chat becomes the lead of a Task.
 *
 * A Task's own start binds its Session to the Task before the engine runs
 * (`project_task_room_execution_bindings`), and everything that asks "whose
 * work is this" reads that binding. A chat a person started has none. This
 * writes it for the chat's current Session, between two turns; Sessions that
 * continue the chat later inherit it.
 *
 * Three steps over two stores, so each can be repeated after a crash:
 *  1. the Task store records the wish "this chat will lead" (its owner);
 *  2. the binding is written here, under the chat's lifecycle lock;
 *  3. the Task store associates the Session this names (`settled`).
 *
 * The binding cannot be changed or taken back, so everything that could refuse
 * is checked again under the lock, right before it is written.
 *
 * Nothing here starts, stops or interrupts an engine, and a running reply is
 * waited for: the wish is tried again when the reply ends, before the chat's
 * next turn starts (waiting messages can start one at once, and the chat might
 * otherwise never be free), and when Station starts. What cannot end by itself
 * is not waited for: it is refused with its reason, and the Task stays without
 * a lead.
 */
import { errorMessage } from '../../utils/error-message.js';

export type TaskLeadRefusal =
  /** No such chat, or its engine Session is not Station's own. */
  | 'chat-unavailable'
  /** A subagent's, an automation's or a side chat, never a person's own. */
  | 'not-a-persons-chat'
  /** It leads, or has led, another Task. */
  | 'has-led-a-task'
  /** An engine start failed and may have left something running. */
  | 'start-held'
  /** A turn ended without Station learning how. */
  | 'turn-unconfirmed'
  /** The next Session is reserved and has not started. */
  | 'next-session-pending'
  /** The Task is being moved to another Station. */
  | 'task-moving'
  /** Hosted Stations have no such binding. */
  | 'hosted';

export type TaskLeadBindResult =
  /** `sessionId` is the Session that holds the binding. */
  | { readonly kind: 'bound'; readonly sessionId: string }
  /** A reply, a start or another change of the chat is under way. */
  | { readonly kind: 'waiting' }
  | { readonly kind: 'refused'; readonly reason: TaskLeadRefusal };

export interface TaskLeadBindInput {
  readonly conversationId: string;
  readonly projectId: string;
  readonly taskId: string;
}

export interface TaskLeadBindingPorts {
  hosted(): boolean;
  currentSessionId(conversationId: string): string;
  /** Every Session of the chat, the reserved ones included. */
  sessionIds(conversationId: string): readonly string[];
  /** Whether Station itself owns the Session; undefined when it has no row. */
  stationOwned(sessionId: string): boolean | undefined;
  /** Whether a person started the chat, from its first Session's record. */
  personsOwn(conversationId: string): boolean;
  binding(
    sessionId: string,
  ): { readonly projectId: string; readonly taskId: string } | undefined;
  /** The Session answers in a shared Task room, which binds it otherwise. */
  sharedRoom(sessionId: string): boolean;
  taskMoving(input: { projectId: string; taskId: string }): boolean;
  /** An engine start of the Session is under way in this Station. */
  starting(sessionId: string): boolean;
  startHeld(sessionId: string): boolean;
  turnUnconfirmed(sessionId: string): boolean;
  /**
   * Runs `operation` with the Session's lifecycle lock held; `undefined` when
   * a turn, a start or another transition has it.
   */
  whenIdle<T>(
    sessionId: string,
    operation: (held: { readonly boundaryId: string }) => Promise<T>,
  ): Promise<{ readonly value: T } | undefined>;
  bind(input: {
    projectId: string;
    taskId: string;
    sessionId: string;
    heldLifecycleBoundaryId: string;
  }): Promise<{ readonly kind: 'bound' | 'conflict' | 'unavailable' }>;
}

/** Bind the chat to the Task if it may lead it and is between turns. */
export async function bindConversationAsTaskLead(
  ports: TaskLeadBindingPorts,
  input: TaskLeadBindInput,
): Promise<TaskLeadBindResult> {
  const refused = (reason: TaskLeadRefusal) =>
    ({ kind: 'refused', reason }) as const;
  /** The answer that needs no write, or the Session to bind. */
  const inspect = (): TaskLeadBindResult | { bindSession: string } => {
    if (ports.hosted()) return refused('hosted');
    const sessionId = ports.currentSessionId(input.conversationId);
    const members = new Set([
      ...ports.sessionIds(input.conversationId),
      sessionId,
    ]);
    for (const member of members) {
      if (ports.sharedRoom(member)) return refused('has-led-a-task');
      const bound = ports.binding(member);
      if (!bound) continue;
      if (bound.taskId !== input.taskId || bound.projectId !== input.projectId)
        return refused('has-led-a-task');
      // Asked again after a crash or a second press: the binding stands.
      if (member === sessionId) return { kind: 'bound', sessionId };
    }
    if (ports.starting(sessionId)) return { kind: 'waiting' };
    const owned = ports.stationOwned(sessionId);
    if (owned === undefined)
      return refused(
        members.size > 1 ? 'next-session-pending' : 'chat-unavailable',
      );
    if (!owned) return refused('chat-unavailable');
    if (!ports.personsOwn(input.conversationId))
      return refused('not-a-persons-chat');
    if (ports.taskMoving(input)) return refused('task-moving');
    if (ports.startHeld(sessionId)) return refused('start-held');
    if (ports.turnUnconfirmed(sessionId)) return refused('turn-unconfirmed');
    return { bindSession: sessionId };
  };
  const first = inspect();
  if (!('bindSession' in first)) return first;
  const sessionId = first.bindSession;
  const locked = await ports.whenIdle(sessionId, async (held) => {
    const now = inspect();
    if (!('bindSession' in now)) return now;
    // The chat moved to another Session while this waited for the lock.
    if (now.bindSession !== sessionId) return { kind: 'waiting' } as const;
    const bound = await ports.bind({
      projectId: input.projectId,
      taskId: input.taskId,
      sessionId,
      heldLifecycleBoundaryId: held.boundaryId,
    });
    if (bound.kind === 'bound') return { kind: 'bound', sessionId } as const;
    if (bound.kind === 'conflict') return refused('has-led-a-task');
    return ports.taskMoving(input)
      ? refused('task-moving')
      : ({ kind: 'waiting' } as const);
  });
  if (locked) return locked.value;
  // What refused the lock may be the kind that never ends by itself.
  const after = inspect();
  return 'bindSession' in after ? { kind: 'waiting' } : after;
}

/** The Task store's record that a chat will lead a Task. */
export interface TaskLeadWish extends TaskLeadBindInput {}

export interface TaskLeadWishPorts {
  /** Every wish not settled yet, oldest first. */
  pending(): readonly TaskLeadWish[];
  /** The chat's wish; called before each of its turns, so keep it cheap. */
  forConversation(conversationId: string): TaskLeadWish | undefined;
  /**
   * The chat is bound, or cannot lead: associate it, or drop the wish and say
   * why. May be called again for the same wish after a crash.
   */
  settled(
    wish: TaskLeadWish,
    result: Exclude<TaskLeadBindResult, { kind: 'waiting' }>,
  ): Promise<void>;
}

/** Tries each wish again whenever its chat may have become free. */
export class TaskLeadWishes {
  /**
   * One attempt per chat at a time. A second caller shares it, and it looks
   * once more before it ends: the reply may have ended after the first look.
   */
  private readonly running = new Map<
    string,
    { again: boolean; readonly done: Promise<void> }
  >();

  constructor(
    private readonly wishes: TaskLeadWishPorts,
    private readonly bind: (
      input: TaskLeadBindInput,
    ) => Promise<TaskLeadBindResult>,
    private readonly logger: {
      warn(message: string, meta?: Record<string, unknown>): void;
    },
  ) {}

  /** Station started: a wish may be bound already, or its chat free. */
  async start(): Promise<void> {
    for (const wish of this.wishes.pending())
      await this.attempt(wish.conversationId);
  }

  /**
   * The person asked, a turn of the chat ended, or its next one is about to
   * start. Never throws: a chat's turn must not fail because of its Task.
   */
  attempt(conversationId: string): Promise<void> {
    const running = this.running.get(conversationId);
    if (running) {
      running.again = true;
      return running.done;
    }
    let finish!: () => void;
    const run = {
      again: false,
      done: new Promise<void>((resolve) => {
        finish = resolve;
      }),
    };
    this.running.set(conversationId, run);
    void this.repeat(conversationId, run).finally(finish);
    return run.done;
  }

  private async repeat(
    conversationId: string,
    run: { again: boolean },
  ): Promise<void> {
    try {
      do {
        run.again = false;
        await this.settle(conversationId);
      } while (run.again);
    } catch (error) {
      this.logger.warn('A chat could not become the lead of its Task yet', {
        conversationId,
        error: errorMessage(error),
      });
    } finally {
      this.running.delete(conversationId);
    }
  }

  private async settle(conversationId: string): Promise<void> {
    const wish = this.wishes.forConversation(conversationId);
    if (!wish) return;
    const result = await this.bind(wish);
    if (result.kind !== 'waiting') await this.wishes.settled(wish, result);
  }
}
