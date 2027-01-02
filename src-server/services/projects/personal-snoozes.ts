import { taskWorkKey } from '@kontourai/station-contracts/attention';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import {
  conversationAcknowledgementKey,
  type IsOwnerDevice,
} from '../orchestration/conversation-acknowledgement-store.js';
import {
  type ConversationWorkStateStore,
  INBOX_ENTRY_SNOOZE_PREFIX,
  type WorkSnooze,
} from '../orchestration/conversation-work-state-store.js';
import type { FileAttentionSnoozeStore } from './attention-snooze-store.js';

/** One thing a person can put off, and since when it has waited for them. */
export interface SnoozeSubject {
  /** The Inbox entry. */
  id: string;
  /** What the snooze is kept under: see `chatOrTaskSnoozeKey`. */
  key: string;
  since: string;
}

/** A Task shares its chat's snooze: the two are one thing to put off. */
export const chatOrTaskSnoozeKey = (
  taskId: string,
  conversationId: string | undefined,
) => conversationId ?? taskWorkKey(taskId);

export const entrySnoozeKey = (entryId: string) =>
  `${INBOX_ENTRY_SNOOZE_PREFIX}${entryId}`;

/** Whether a snooze still holds for something that has waited since `since`. */
function isSnoozed(
  snooze: WorkSnooze | undefined,
  since: string,
  now: number,
): snooze is WorkSnooze & { until: number } {
  return (
    snooze?.until != null &&
    snooze.until > now &&
    // Records from before the time was kept hold until they end.
    (snooze.at === undefined || Date.parse(since) <= snooze.at)
  );
}

/**
 * The one record of what a person has put off, whether they did it on Home, in
 * the chat list or in the Inbox, and on whichever of their devices. It is the
 * chat list's own store (`conversation-work-state.json`).
 *
 * The Inbox used to keep a record per sign-in in `attention-snoozes.json`.
 * Those are taken over the first time their entry is read again: the later
 * time wins, and nothing the person has since woken is put back.
 */
export class PersonalSnoozes {
  constructor(
    private readonly store: Pick<
      ConversationWorkStateStore,
      'readSnoozes' | 'changeSnoozes'
    >,
    private readonly earlier?: Pick<FileAttentionSnoozeStore, 'take'>,
    private readonly isOwnerDevice?: IsOwnerDevice,
  ) {}

  /** Until when each entry is put off; one that is awake is absent. */
  read(
    authority: SessionReadAuthority,
    subjects: readonly SnoozeSubject[],
    now: number,
  ): ReadonlyMap<string, string> {
    const result = new Map<string, string>();
    const person = conversationAcknowledgementKey(
      authority,
      this.isOwnerDevice,
    );
    if (!person || subjects.length === 0) return result;
    const snoozes = this.store.readSnoozes(person);
    const changes = new Map<string, { until: number | null; at: number }>();
    const taken = this.earlier?.take(
      subjects.map(({ id }) => id),
      (userId) =>
        userId === authority.userId ||
        conversationAcknowledgementKey(
          { ...authority, userId },
          this.isOwnerDevice,
        ) === person,
    );
    for (const { id, key, since } of subjects) {
      const old = taken?.get(id);
      if (!old || old.version < since) continue;
      const until = Date.parse(old.until);
      const kept = changes.get(key) ?? snoozes[key];
      const woken = snoozes[key]?.until === null;
      if (!woken && until > now && until > (kept?.until ?? 0))
        changes.set(key, { until, at: Date.parse(old.version) });
    }
    // Entries of one chat are put off together, and wake together.
    const latest = new Map<string, string>();
    for (const { key, since } of subjects)
      if (since > (latest.get(key) ?? '')) latest.set(key, since);
    for (const [key, since] of latest) {
      const change = changes.get(key);
      const snooze = change ? { revision: 0, ...change } : snoozes[key];
      if (isSnoozed(snooze, since, now)) {
        const until = new Date(snooze.until).toISOString();
        for (const subject of subjects)
          if (subject.key === key) result.set(subject.id, until);
        // It asks again: awake here means awake on Home and in the list too.
      } else if (snooze?.until != null && snooze.until > now)
        changes.set(key, { until: null, at: now });
    }
    if (changes.size > 0) this.store.changeSnoozes(person, changes, now);
    return result;
  }

  /**
   * Whether this person has put the chat off. `since` is when it came to need
   * them: something newer than the snooze is not put off. Without it, there is
   * nothing they are needed for, and the snooze simply holds.
   */
  holds(
    authority: SessionReadAuthority,
    conversationId: string,
    since: string | undefined,
    now: number,
  ): boolean {
    return this.holdsForRead(authority)(conversationId, since, now);
  }

  /** One synchronous pass only. Keep the records, never a chat's verdict. */
  holdsForRead(authority: SessionReadAuthority) {
    let snapshot:
      | { person: string; snoozes: Record<string, WorkSnooze> }
      | undefined;
    return (conversationId: string, since: string | undefined, now: number) => {
      const person = conversationAcknowledgementKey(
        authority,
        this.isOwnerDevice,
      );
      if (!person) return false;
      if (snapshot?.person !== person)
        snapshot = { person, snoozes: this.store.readSnoozes(person) };
      return isSnoozed(
        snapshot.snoozes[conversationId],
        since ?? new Date(0).toISOString(),
        now,
      );
    };
  }

  /** Answers whether there is a person whose snooze this could be. */
  change(
    authority: SessionReadAuthority,
    key: string,
    until: number | null,
    now: number,
  ): boolean {
    const person = conversationAcknowledgementKey(
      authority,
      this.isOwnerDevice,
    );
    if (!person) return false;
    this.store.changeSnoozes(person, new Map([[key, { until, at: now }]]), now);
    return true;
  }
}
