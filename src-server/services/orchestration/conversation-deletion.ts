/**
 * Deleting a chat for good: the order, the refusals, and what happens beside
 * the chat's own rows. `OrchestrationService` holds the chat's locks and its
 * engine; the stores that share no transaction with it are ports.
 *
 * The order is what makes a stop at any moment safe:
 * 1. The note is written. Nothing is removed.
 * 2. Automations that run in the chat are paused, each written down first.
 * 3. Under every lock: asked again whether the chat may go.
 * 4. The origins of chats split from it are kept, and the note says
 *    `removing`. Either both or neither.
 * 5. The rows go, a few at a time, since a long chat has many. The note says
 *    `removed`.
 * 6. Records beside the database, attached files, the archive, the engine's own
 *    copy, the write-ahead file, the monitoring log. Each is safe to repeat and
 *    is asked for again until it answers.
 *
 * Two things need no step: a wake-up without its row never sends, and every
 * Session's delete already tells the open devices that may read it.
 *
 * Before 4, the next start gives the delete up and turns the automations on
 * again. From 4 on, it finishes.
 */
import type {
  ConversationDeletionPreview,
  ConversationDeletionRefusal,
  DeleteConversationResult,
} from '@kontourai/station-contracts/orchestration';
import { isLocalOperatorPrincipalId } from '../../security/narrowed-operator-device.js';
import { errorMessage } from '../../utils/error-message.js';
import {
  type ConversationDeletion,
  ConversationDeletionOverlapError,
  type ConversationDeletionStep,
  type ConversationDeletionStore,
  type DeletedSession,
} from './conversation-deletion-store.js';

/** A chat that stays, with the reason a person can act on. */
export class ConversationDeletionRefusedError extends Error {
  readonly code: ConversationDeletionRefusal;

  constructor(code: ConversationDeletionRefusal, message: string) {
    super(message);
    this.name = 'ConversationDeletionRefusedError';
    this.code = code;
  }
}

/** Who asks for a delete. Without a person there is none. */
export interface ConversationDeletionCaller {
  userId?: string;
  /** Acts as the Station's operator (`createOperatorStanding`). */
  asOperator?: boolean;
}

/** What Station knows of the people behind recorded owners. */
export interface ConversationOwners {
  /** The operator, or a device of theirs. */
  operators(ownerId: string): boolean;
  /** The operator has still to say whose this device or login is. */
  asked(ownerId: string): boolean;
}

/**
 * Whose chat it is, which is not the same as who may read it. A chat goes for
 * its recorded owner. What is the operator's goes only for the operator with
 * full standing: a device of theirs that was paired for less has their name,
 * and doesn't delete their chats. While the operator has still to say whose a
 * device or login is, what it made goes for nobody: it may be the operator's.
 */
export function mayDeleteConversationOf(
  ownerId: string | undefined,
  caller: ConversationDeletionCaller,
  owners: ConversationOwners,
): boolean {
  if (!ownerId || !caller.userId || owners.asked(ownerId)) return false;
  if (caller.asOperator === true && owners.operators(ownerId)) return true;
  return (
    ownerId === caller.userId && !isLocalOperatorPrincipalId(caller.userId)
  );
}

/**
 * Says what helps, to somebody whose chat it is or may be. Everybody else
 * learns only that it is not theirs.
 */
export function chatIsNotTheirs(
  ownerIds: readonly (string | undefined)[],
  caller: ConversationDeletionCaller,
  owners: ConversationOwners,
): ConversationDeletionRefusedError {
  const kept = ownerIds.filter(
    (ownerId) => !mayDeleteConversationOf(ownerId, caller, owners),
  );
  const all = (test: (ownerId: string) => boolean) =>
    kept.length > 0 &&
    kept.every((ownerId) => ownerId !== undefined && test(ownerId));
  return new ConversationDeletionRefusedError(
    'chat_not_yours',
    all(
      (ownerId) =>
        owners.asked(ownerId) &&
        (caller.asOperator === true || ownerId === caller.userId),
    )
      ? 'First this Station’s owner has to say whose device this chat was started on.'
      : caller.asOperator !== true &&
          caller.userId !== undefined &&
          isLocalOperatorPrincipalId(caller.userId) &&
          all(owners.operators)
        ? 'This device can’t delete chats. Use one with full access.'
        : 'Only the person this chat belongs to can delete it.',
  );
}
export const chatIsWorking = () =>
  new ConversationDeletionRefusedError(
    'chat_working',
    'This chat is working. Stop it first, then delete it.',
  );
export const dependentsUnreadable = () =>
  new ConversationDeletionRefusedError(
    'chat_unreadable',
    'Station can’t check what depends on this chat right now. Try again in a moment.',
  );

/** Waiting does not help here, so the reason says what does. */
export const archiveUnreadable = (
  fileName: string,
  problem: 'damaged' | 'missing',
) =>
  new ConversationDeletionRefusedError(
    'chat_unreadable',
    `Station can’t delete this chat because the file that holds your older chats, “${fileName}” in Station’s own folder, is ${problem}. Put that file back from a backup, then try again. Your other chats are not affected.`,
  );

/** For chats that are gone from Station, while that file still holds words. */
export const archiveKeepsWords = (fileName: string) =>
  `The file that holds your older chats, “${fileName}” in Station’s own folder, is damaged, so words of what you deleted may still be in it. Put that file back from a backup, and Station takes them out by itself.`;

/** A Station that does not answer cannot keep the chat. */
export function remoteWorkRefusal(
  elsewhere: readonly WorkElsewhere[],
): ConversationDeletionRefusedError | undefined {
  const working = elsewhere.find(({ state }) => state === 'working');
  return (
    working &&
    new ConversationDeletionRefusedError(
      'chat_remote_work',
      `${working.station} is still working for this chat. Stop that work first, then delete the chat.`,
    )
  );
}

/** A message, start or answer for a chat that is deleted. Never retried. */
export class ConversationDeletedError extends Error {
  readonly code = 'chat_deleted';

  constructor() {
    super('This chat was deleted.');
    this.name = 'ConversationDeletedError';
  }
}

export type ConversationDeletionOutcome = DeleteConversationResult['outcome'];

/** `none`: this engine has no copy that Station may delete. */
export type EngineCopyOutcome = 'deleted' | 'not-found' | 'none';

/**
 * When the chat a Session belongs to began, by all its Sessions. An engine's
 * conversation that is older was there before Station's chat.
 */
export function chatStartedAt(
  { conversationId }: DeletedSession,
  sessions: readonly DeletedSession[],
): string | undefined {
  return sessions
    .flatMap((other) =>
      other.conversationId === conversationId && other.createdAt
        ? other.createdAt
        : [],
    )
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
}

/**
 * The ids of the messages Station sent in the chat a Session belongs to, by
 * all its Sessions: they share one conversation of the engine.
 */
export function chatSentMessageIds(
  { conversationId }: DeletedSession,
  sessions: readonly DeletedSession[],
): string[] {
  return sessions.flatMap((other) =>
    other.conversationId === conversationId ? (other.sentMessageIds ?? []) : [],
  );
}

/** When what is left is tried again: soon at first, then less often. */
const RETRY_AFTER_MS = [5_000, 30_000, 120_000, 600_000] as const;

/** Work this chat handed to another Station, by that Station's name. */
export interface WorkElsewhere {
  station: string;
  /** `unknown`: the Station did not answer, or is no longer paired. */
  state: 'working' | 'ended' | 'unknown';
}

/** What lives outside the chat's own database. */
export interface ConversationDeletionPorts {
  /**
   * Why these chats must stay, or nothing. Asked once before and once under
   * the locks, right before the delete. Throws when something it must know
   * cannot be read: then the chat stays too.
   */
  refusal(
    conversationIds: readonly string[],
  ): Promise<ConversationDeletionRefusedError | undefined>;
  /**
   * What these chats handed to other Stations. It asks them, for a few
   * seconds at most, so it is never called while the chat's locks are held.
   */
  workElsewhere(conversationIds: readonly string[]): Promise<WorkElsewhere[]>;
  /** What the delete would touch and leave, by name, for the question. */
  touched(
    conversationIds: readonly string[],
    sessionIds: readonly string[],
  ): Promise<
    Pick<
      ConversationDeletionPreview,
      'automations' | 'closedTasks' | 'sharedAnswers' | 'separateCopies'
    >
  >;
  /**
   * Pauses every automation that runs in these chats. `remember` is called
   * with their ids before the first one is paused. Looks for a run only after
   * that, so none can begin in between, and refuses when there is one; the
   * caller then turns them on again.
   */
  pauseAutomations(
    conversationIds: readonly string[],
    remember: (automationIds: string[]) => void,
  ): Promise<void>;
  /** Turns on again only those this delete paused. Safe to repeat. */
  resumeAutomations(automationIds: readonly string[]): Promise<void>;
  /**
   * What is kept beside the database: notifications, settled, snoozed and
   * hidden marks, read marks. Ids of every Session and chat. Safe to repeat.
   */
  clearRecords(ids: readonly string[]): Promise<void>;
  /** Takes these chats out of the monitoring log. It reads all of it. */
  clearMonitoringLog(ids: readonly string[]): Promise<void>;
  /** Whether a chat Station has no Session of is kept as a file. */
  keptAsFile(conversationId: string): Promise<boolean>;
}

interface Dependencies {
  notes: ConversationDeletionStore;
  ports: ConversationDeletionPorts;
  /** Most of the rows, a few at a time (`removeConversationInSlices`). */
  removeInSlices(note: ConversationDeletion): Promise<void>;
  /** Removes the rows the note names (`EventStore.removeConversation`). */
  removeRows(note: ConversationDeletion, afterSlices: boolean): void;
  /** Throws while the archived copies can't be removed. */
  clearArchive(note: ConversationDeletion): Promise<void>;
  /** The files of messages that wait in the chat. */
  waitingFiles(sessions: readonly DeletedSession[]): string[];
  /** Files only this chat used; false: one is still there, ask again later. */
  clearAttachments(note: ConversationDeletion): boolean;
  /**
   * Claude's own copy, for chats Station started, and never one that is older
   * than the chat or that a person went on with elsewhere. Every other engine keeps its own, and the question says so.
   */
  deleteEngineCopy(
    session: DeletedSession,
    startedAt: string | undefined,
    sentMessageIds: readonly string[],
  ): Promise<EngineCopyOutcome>;
  /** False while another connection reads or writes. */
  emptyWriteAhead(): boolean;
  /** What a person can do about this failure; nothing when it passes itself. */
  explain?(error: unknown): string | undefined;
  logger: {
    warn(message: string, details?: Record<string, unknown>): void;
  };
  now?: () => Date;
}

export class ConversationDeletionFlow {
  /** One finish at a time for each chat, a retry included. */
  private readonly running = new Map<
    string,
    Promise<ConversationDeletionOutcome>
  >();
  /** Chats whose delete is between its note and its answer. */
  private readonly deleting = new Set<string>();
  private readonly retries = new Map<
    string,
    { attempt: number; timer: ReturnType<typeof setTimeout> }
  >();
  /**
   * Chats whose engine did not say that it stopped, in this run of Station. It
   * may write its copy again, so that copy is deleted again until Station has
   * been restarted, which ends its engines.
   */
  private readonly mayWriteAgain = new Set<string>();
  /** Why a deleted chat is not completely gone, where a person can help. */
  private readonly leftBecause = new Map<string, string>();
  private logClearing: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(private readonly deps: Dependencies) {}

  /**
   * Steps 1 to 5. `underLocks` runs `remove` while it holds every lock of the
   * chat, after its own second check; it throws to keep the chat.
   */
  async delete(input: {
    conversationId: string;
    ownerUserId?: string;
    sessions: readonly DeletedSession[];
    /**
     * A copied chat that goes with all others of its Project. The caller ends
     * with `clearMonitoringLog`, once for all of them.
     */
    mayReturn?: boolean;
    underLocks: (steps: {
      askAgain: () => Promise<void>;
      remove: (engineMayRun: boolean) => void;
    }) => Promise<void>;
  }): Promise<ConversationDeletionOutcome> {
    const { conversationId } = input;
    if (this.deleting.has(conversationId))
      throw new ConversationDeletionRefusedError(
        'chat_busy',
        'This chat is already being deleted.',
      );
    this.deleting.add(conversationId);
    try {
      // Another one was done while this one was still looking.
      const earlier = await this.goOn(conversationId);
      if (earlier) return earlier;
      // An earlier attempt may still owe automations their start. Its note
      // names them, so it is settled before a new one takes its place.
      if (this.deps.notes.read(conversationId)?.state === 'prepared')
        await this.giveUp(conversationId);
      await this.removeOnce(input);
    } finally {
      this.deleting.delete(conversationId);
    }
    return this.finish(conversationId, input.mayReturn);
  }

  private async removeOnce(
    input: Parameters<ConversationDeletionFlow['delete']>[0],
  ): Promise<void> {
    const { notes, ports } = this.deps;
    const { conversationId, sessions } = input;
    const conversationIds = [
      ...new Set(sessions.map((session) => session.conversationId)),
    ];
    const ask = async () => {
      let refusal: ConversationDeletionRefusedError | undefined;
      try {
        refusal = await ports.refusal(conversationIds);
      } catch (error) {
        if (error instanceof ConversationDeletionRefusedError) throw error;
        this.deps.logger.warn('What depends on a chat could not be read', {
          conversationId,
          error: errorMessage(error),
        });
        refusal = dependentsUnreadable();
      }
      if (refusal) throw refusal;
    };
    await ask();
    // New work can be handed off only by a turn, which refuses the delete too.
    // A Station that does not answer cannot keep a chat here for ever.
    const working = remoteWorkRefusal(
      await ports.workElsewhere(conversationIds),
    );
    if (working) throw working;
    try {
      notes.prepare({
        conversationId,
        ownerUserId: input.ownerUserId,
        requestedAt: this.now(),
        engineMayRun: false,
        mayReturn: input.mayReturn,
        sessions,
      });
    } catch (error) {
      if (error instanceof ConversationDeletionOverlapError)
        throw new ConversationDeletionRefusedError(
          'chat_busy',
          'Part of this chat is already being deleted. Try again in a moment.',
        );
      throw error;
    }
    try {
      await ports.pauseAutomations(conversationIds, (ids) =>
        notes.rememberPaused(conversationId, ids),
      );
      await input.underLocks({
        askAgain: ask,
        remove: (engineMayRun) => {
          if (engineMayRun) {
            notes.markEngineMayRun(conversationId);
            this.mayWriteAgain.add(conversationId);
          }
          notes.startRemoving(conversationId, this.deps.waitingFiles(sessions));
        },
      });
    } catch (error) {
      // Past the point of no return the chat is gone for the person; what is
      // left is finished here, and again at the next start.
      if (notes.read(conversationId)?.state !== 'prepared') {
        this.deps.logger.warn('A chat’s deletion goes on later', {
          conversationId,
          error: errorMessage(error),
        });
        return;
      }
      try {
        await this.giveUp(conversationId);
      } catch (failure) {
        // The person gets the reason the chat stays, not this one.
        this.goOnLater(conversationId, failure);
      }
      throw error;
    }
  }

  /**
   * Goes on with a delete that removed something, and says how far it is.
   * Never throws: what fails stays on the note and is tried again by itself.
   * `logLater`: the caller clears the monitoring log, for many at once.
   */
  finish(
    conversationId: string,
    logLater = false,
  ): Promise<ConversationDeletionOutcome> {
    const current = this.running.get(conversationId);
    if (current) return current;
    const run = (async (): Promise<ConversationDeletionOutcome> => {
      try {
        const note = this.deps.notes.read(conversationId);
        if (note?.state === 'removing') {
          // Nothing writes into the chat any more, so others may go in between.
          await this.deps.removeInSlices(note);
          this.removeRows(conversationId, true);
        }
        await this.finishSteps(conversationId);
        if (!logLater) await this.clearMonitoringLog();
        // The note of a chat that may be copied again is gone by now.
        const left = this.deps.notes.read(conversationId);
        if (!left || left.state === 'complete') {
          this.forgetRetry(conversationId);
          return 'deleted';
        }
        if (
          !logLater ||
          left.stepsLeft.some((step) => step !== 'monitoring-log')
        )
          this.goOnLater(conversationId);
      } catch (error) {
        this.goOnLater(conversationId, error);
      }
      return 'finishing';
    })().finally(() => {
      this.running.delete(conversationId);
    });
    this.running.set(conversationId, run);
    return run;
  }

  /** For a deleted chat that stays `finishing` until a person does something. */
  whyUnfinished(conversationId: string): string | undefined {
    return this.leftBecause.get(conversationId);
  }

  /** For every deleted chat that waits for it. One at a time. */
  clearMonitoringLog(): Promise<void> {
    const clearing = this.logClearing.then(async () => {
      const { notes, ports } = this.deps;
      const waiting = notes.waitingFor('monitoring-log');
      if (!waiting.length) return;
      await ports.clearMonitoringLog(
        waiting.flatMap(({ sessions }) =>
          sessions.map(({ sessionId }) => sessionId),
        ),
      );
      for (const { conversationId } of waiting)
        notes.finishStep(conversationId, 'monitoring-log');
    });
    this.logClearing = clearing.catch(() => {});
    return clearing;
  }

  /** The answer for a chat whose delete was past its point of no return. */
  async goOn(
    conversationId: string,
  ): Promise<ConversationDeletionOutcome | undefined> {
    const state = this.deps.notes.read(conversationId)?.state;
    if (state === undefined || state === 'prepared') return undefined;
    return state === 'complete' ? 'deleted' : this.finish(conversationId);
  }

  /**
   * At a start: gives up what removed nothing, finishes what did. The rows go
   * before this answers its caller at all, so a chat that is half removed is
   * never brought back; the rest needs no waiting for.
   */
  async resume(): Promise<void> {
    const unfinished = this.deps.notes.unfinished();
    for (const { conversationId, state } of unfinished) {
      if (state !== 'removing') continue;
      try {
        this.removeRows(conversationId);
      } catch (error) {
        this.goOnLater(conversationId, error);
      }
    }
    for (const { conversationId } of unfinished)
      await this.settle(conversationId, true);
    try {
      await this.clearMonitoringLog();
    } catch (error) {
      // One that tries again does it for all of them.
      const [first] = this.deps.notes.waitingFor('monitoring-log');
      if (first) this.goOnLater(first.conversationId, error);
    }
  }

  /** At the end of this Station's run. The notes say what is left. */
  stop(): void {
    this.stopped = true;
    for (const { timer } of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
  }

  private async settle(
    conversationId: string,
    logLater = false,
  ): Promise<void> {
    // A delete that is on its way settles its own note.
    if (this.stopped || this.deleting.has(conversationId)) return;
    try {
      if (this.deps.notes.read(conversationId)?.state !== 'prepared') {
        await this.finish(conversationId, logLater);
        return;
      }
      await this.giveUp(conversationId);
      this.forgetRetry(conversationId);
    } catch (error) {
      this.goOnLater(conversationId, error);
    }
  }

  private goOnLater(conversationId: string, error?: unknown): void {
    if (error !== undefined)
      this.deps.logger.warn('A chat’s deletion goes on later', {
        conversationId,
        error: errorMessage(error),
      });
    if (this.stopped) return;
    const attempt = this.retries.get(conversationId)?.attempt ?? 0;
    this.forgetRetry(conversationId);
    const timer = setTimeout(
      () => void this.settle(conversationId),
      RETRY_AFTER_MS[Math.min(attempt, RETRY_AFTER_MS.length - 1)],
    );
    timer.unref?.();
    this.retries.set(conversationId, { attempt: attempt + 1, timer });
  }

  private forgetRetry(conversationId: string): void {
    clearTimeout(this.retries.get(conversationId)?.timer);
    this.retries.delete(conversationId);
  }

  private removeRows(conversationId: string, afterSlices = false): void {
    const note = this.deps.notes.read(conversationId);
    if (note?.state === 'removing') this.deps.removeRows(note, afterSlices);
  }

  /** The automations first: a note that is gone cannot turn them on again. */
  private async giveUp(conversationId: string): Promise<void> {
    const paused =
      this.deps.notes.read(conversationId)?.pausedAutomationIds ?? [];
    if (paused.length) await this.deps.ports.resumeAutomations(paused);
    this.deps.notes.giveUp(conversationId);
  }

  private async finishSteps(conversationId: string): Promise<void> {
    const note = this.deps.notes.read(conversationId);
    if (note?.state !== 'removed') return;
    // The write-ahead file last: the others still write to the database.
    const steps: Record<
      Exclude<ConversationDeletionStep, 'monitoring-log'>,
      () => Promise<boolean>
    > = {
      records: async () => {
        await this.deps.ports.clearRecords(
          note.sessions.map((session) => session.sessionId),
        );
        return true;
      },
      attachments: async () => this.deps.clearAttachments(note),
      archive: async () => {
        await this.deps.clearArchive(note);
        return true;
      },
      'engine-copy': async () => {
        // One that fails must not keep the others.
        const results = await Promise.allSettled(
          note.sessions.map((session) =>
            this.deps.deleteEngineCopy(
              session,
              chatStartedAt(session, note.sessions),
              chatSentMessageIds(session, note.sessions),
            ),
          ),
        );
        const failed = results.find((result) => result.status === 'rejected');
        if (failed) throw failed.reason;
        const outcomes = results.map(
          (result) => result.status === 'fulfilled' && result.value,
        );
        if (this.mayWriteAgain.has(conversationId))
          return outcomes.every((outcome) => outcome === 'none');
        if (outcomes.includes('not-found'))
          this.deps.logger.warn('Claude Code’s copy of a chat was not found', {
            conversationId,
          });
        return true;
      },
      'write-ahead': async () => this.deps.emptyWriteAhead(),
    };
    this.leftBecause.delete(conversationId);
    for (const step of note.stepsLeft) {
      if (step === 'monitoring-log') continue;
      try {
        if (await steps[step]())
          this.deps.notes.finishStep(conversationId, step);
      } catch (error) {
        const why = this.deps.explain?.(error);
        if (why) this.leftBecause.set(conversationId, why);
        this.deps.logger.warn('Part of a deleted chat is cleared later', {
          conversationId,
          step,
          error: errorMessage(error),
        });
      }
    }
  }

  private now(): string {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }
}
