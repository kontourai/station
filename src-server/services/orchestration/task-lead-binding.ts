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
 * is checked again under the lock, right before it is written. That includes
 * whether the person may still do this (`TaskLeadPermission`): a wish can wait
 * a long time. A binding that was written already is never asked about again.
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
  | 'hosted'
  /** The person may no longer continue the chat or change the Task. */
  | 'not-allowed';

/** Whether the person who wished it may still do it, asked under the lock. */
export type TaskLeadPermission =
  /** `current` is asked once more, right as the binding is written. */
  | { readonly kind: 'granted'; readonly current: () => boolean }
  /** A definite no. Throw when it could not be read: the wish then stays. */
  | { readonly kind: 'denied' }
  /** This wish is no longer pending: settled, replaced or taken back. */
  | { readonly kind: 'gone' };

export type TaskLeadBindResult =
  /** `sessionId` is the Session that holds the binding. */
  | { readonly kind: 'bound'; readonly sessionId: string }
  /** A reply, a start or another change of the chat is under way. */
  | { readonly kind: 'waiting' }
  /** Nobody wishes this any more, so there is nothing to report. */
  | { readonly kind: 'gone' }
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
    mayWrite: () => boolean;
  }): Promise<{ readonly kind: 'bound' | 'conflict' | 'unavailable' }>;
  permission(): Promise<TaskLeadPermission>;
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
    // Twice, for a permission that changed between the answer and the write.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // First, so that a chat already bound is reported whoever may do what.
      const before = inspect();
      if (!('bindSession' in before)) return before;
      const permission = await ports.permission();
      if (permission.kind === 'denied') return refused('not-allowed');
      if (permission.kind === 'gone') return { kind: 'gone' } as const;
      const now = inspect();
      if (!('bindSession' in now)) return now;
      // The chat moved to another Session while this waited for the lock.
      if (now.bindSession !== sessionId) return { kind: 'waiting' } as const;
      const bound = await ports.bind({
        projectId: input.projectId,
        taskId: input.taskId,
        sessionId,
        heldLifecycleBoundaryId: held.boundaryId,
        mayWrite: permission.current,
      });
      if (bound.kind === 'bound') return { kind: 'bound', sessionId } as const;
      if (bound.kind === 'conflict') return refused('has-led-a-task');
      if (ports.taskMoving(input)) return refused('task-moving');
      if (permission.current()) break;
    }
    return { kind: 'waiting' } as const;
  });
  if (locked) return locked.value;
  // What refused the lock may be the kind that never ends by itself.
  const after = inspect();
  return 'bindSession' in after ? { kind: 'waiting' } : after;
}

/**
 * The Task store's record that a chat will lead a Task. It is handed back as
 * it was given, so the store can keep in it what names this one wish.
 */
export interface TaskLeadWish extends TaskLeadBindInput {}

export interface TaskLeadWishPorts {
  /** Every wish not settled yet, oldest first. */
  pending(): readonly TaskLeadWish[];
  /**
   * The chat's wish; called before each of its turns, so keep it cheap. It
   * says nothing about permission: a wish left out here is never settled.
   */
  forConversation(conversationId: string): TaskLeadWish | undefined;
  /**
   * Whether exactly this wish is still pending and its person may still
   * continue the chat and change the Task. Asked under the chat's lock, only
   * before a new binding. Throw when it can't be read now.
   */
  permission(wish: TaskLeadWish): Promise<TaskLeadPermission>;
  /**
   * The chat is bound, or cannot lead: associate it, or drop the wish and say
   * why. May be called again for the same wish after a crash.
   */
  settled(
    wish: TaskLeadWish,
    result: Exclude<TaskLeadBindResult, { kind: 'waiting' | 'gone' }>,
  ): Promise<void>;
}

/** Until a wish is tried again that nothing else tried: longer each time. */
const RETRY_MS = 30_000;
const RETRY_MAX_MS = 5 * 60_000;

/** Tries each wish again whenever its chat may have become free. */
export class TaskLeadWishes {
  /** A chat at rest may see no turn for days, so a wish asks again by itself. */
  private readonly later = new Map<string, NodeJS.Timeout>();
  /** The pause before each open wish's next try, and what the log said last. */
  private readonly open = new Map<string, { pause: number; said?: string }>();
  private closed = false;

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
      permission: () => Promise<TaskLeadPermission>,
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
    if (this.closed) return Promise.resolve();
    clearTimeout(this.later.get(conversationId));
    this.later.delete(conversationId);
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
      const message = errorMessage(error);
      const open = this.openWish(conversationId);
      // Once for each reason: a store may stay unreadable for days.
      if (open.said !== message)
        this.logger.warn('A chat could not become the lead of its Task yet', {
          conversationId,
          error: message,
        });
      open.said = message;
      this.tryLater(conversationId);
    } finally {
      this.running.delete(conversationId);
    }
  }

  private openWish(conversationId: string) {
    const open = this.open.get(conversationId) ?? { pause: RETRY_MS };
    this.open.set(conversationId, open);
    return open;
  }

  private tryLater(conversationId: string): void {
    if (this.closed || this.later.has(conversationId)) return;
    const open = this.openWish(conversationId);
    const timer = setTimeout(() => {
      this.later.delete(conversationId);
      void this.attempt(conversationId);
    }, open.pause);
    open.pause = Math.min(open.pause * 2, RETRY_MAX_MS);
    timer.unref();
    this.later.set(conversationId, timer);
  }

  /** Station is stopping; what is left is tried when it starts again. */
  close(): void {
    this.closed = true;
    for (const timer of this.later.values()) clearTimeout(timer);
    this.later.clear();
  }

  private async settle(conversationId: string): Promise<void> {
    const wish = this.wishes.forConversation(conversationId);
    if (!wish) {
      this.open.delete(conversationId);
      return;
    }
    const result = await this.bind(wish, () => this.wishes.permission(wish));
    // The end of the reply comes first; this is for a chat that stays at rest.
    if (result.kind === 'waiting') return this.tryLater(conversationId);
    if (result.kind !== 'gone') await this.wishes.settled(wish, result);
    this.open.delete(conversationId);
    // Another wish may have taken its place in the meantime.
    if (this.wishes.forConversation(conversationId))
      this.tryLater(conversationId);
  }
}
