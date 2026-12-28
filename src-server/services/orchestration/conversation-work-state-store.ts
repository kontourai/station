import { join } from 'node:path';
import { taskWorkKey } from '@kontourai/station-contracts/attention';
import { JsonFileStore } from '../infra/json-store.js';
import { FileAttentionSnoozeStore } from '../projects/attention-snooze-store.js';

/** Hidden third-party sessions kept per person; the oldest beyond this are dropped. */
export const MAX_HIDDEN_SESSIONS_PER_PERSON = 1000;

export interface WorkSnooze {
  /** Epoch ms, or null once woken. */
  until: number | null;
  revision: number;
  /** When it was put off. Absent on records from before this was kept. */
  at?: number;
}
/** Pinned chats and Tasks kept per person, with what they have unpinned. */
export const MAX_PINS_PER_PERSON = 1000;
interface WorkPin {
  /** Epoch ms, or null once unpinned. */
  pinnedAt: number | null;
  /** When the person last chose. A device that was away can't undo it. */
  at: number;
}

/** Inbox entries that are neither a chat nor a Task, such as a device request. */
export const INBOX_ENTRY_SNOOZE_PREFIX = 'inbox:';

type PersonMaps = Record<string, Record<string, string>>;

/**
 * `marks` without those of `ids`: `person`'s only, or everyone's when
 * `person` is absent. Answers nothing when no mark is left, so the field is
 * not written.
 */
function withoutMarks(
  marks: PersonMaps | undefined,
  ids: readonly string[],
  person?: string,
): PersonMaps | undefined {
  if (!marks) return undefined;
  const next: PersonMaps = {};
  for (const [key, entries] of Object.entries(marks)) {
    const kept =
      person !== undefined && key !== person
        ? entries
        : Object.fromEntries(
            Object.entries(entries).filter(([id]) => !ids.includes(id)),
          );
    if (Object.keys(kept).length > 0) next[key] = kept;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Personal resolution state, independent of turn completion, read state and dismissal.
 *
 * `autoSettled` (#5105) marks a settled record the Station wrote because the
 * chat's pull requests merged: per person and chat, the same time as that
 * `settled` record. It is display only and is written by
 * `settleAutomatically` alone, in the one write that settles the chat.
 *
 * A mark says the Station settled the chat and nobody has touched that
 * settlement since. So a settle by hand and a reopen each remove the chat's
 * mark, in the one write they already make: a chat a person settles is never
 * left with a mark, whatever its settled time is. Marks of other chats are
 * carried through as found. A file with no marks is written without the
 * field.
 */
export class ConversationWorkStateStore {
  private readonly store: JsonFileStore<{
    version: 1;
    settled: PersonMaps;
    autoSettled?: PersonMaps;
    snoozes?: Record<string, Record<string, WorkSnooze>>;
    pins?: Record<string, Record<string, WorkPin>>;
  }>;
  /**
   * Third-party sessions a person hid from their inbox, keyed by Session
   * thread id. A separate file, so a writer of the settled map can never drop
   * hidden records.
   */
  private readonly hiddenStore: JsonFileStore<{
    version: 1;
    hidden: Record<string, Record<string, string>>;
  }>;
  /** Read here only to forget: `PersonalSnoozes` takes the rest over. */
  private readonly formerInboxSnoozes: FileAttentionSnoozeStore;
  constructor(dataDir: string) {
    this.formerInboxSnoozes = new FileAttentionSnoozeStore(dataDir);
    this.store = new JsonFileStore(
      join(dataDir, 'conversation-work-state.json'),
      { version: 1, settled: {} },
      { durableAtomicWrite: true, onCorruption: 'throw' },
    );
    this.hiddenStore = new JsonFileStore(
      join(dataDir, 'conversation-inbox-hidden.json'),
      { version: 1, hidden: {} },
      { durableAtomicWrite: true, onCorruption: 'throw' },
    );
  }
  readHidden(person: string): Record<string, string> {
    return { ...this.hiddenStore.read().hidden[person] };
  }
  setHidden(
    person: string,
    sessionId: string,
    hidden: boolean,
    at: string,
  ): void {
    const data = this.hiddenStore.read();
    const entries = { ...data.hidden[person] };
    if (hidden) entries[sessionId] = at;
    else if (Object.hasOwn(entries, sessionId)) delete entries[sessionId];
    else return;
    const bounded = Object.fromEntries(
      Object.entries(entries)
        .sort((left, right) => right[1].localeCompare(left[1]))
        .slice(0, MAX_HIDDEN_SESSIONS_PER_PERSON),
    );
    this.hiddenStore.write({
      version: 1,
      hidden: { ...data.hidden, [person]: bounded },
    });
  }
  /**
   * Drops every person's settled and hidden records for `ids` (a deleted
   * conversation and its aliases), so the per-person maps do not outlive
   * what they describe. Writes only a map that held one of them.
   *
   * `taskIds` are the Tasks the conversation belonged to that stay. They shared
   * its snooze, so each keeps it under its own name. A pin is not shared: the
   * chat's goes with it.
   */
  forget(ids: readonly string[], taskIds: readonly string[] = []): void {
    const prune = <T>(map: Record<string, Record<string, T>>) => {
      let changed = false;
      const next: Record<string, Record<string, T>> = {};
      for (const [person, entries] of Object.entries(map)) {
        const kept = { ...entries };
        for (const id of ids)
          if (Object.hasOwn(kept, id)) {
            delete kept[id];
            changed = true;
          }
        next[person] = kept;
      }
      return changed ? next : null;
    };
    const settledData = this.store.read();
    const settled = prune(settledData.settled);
    const snoozes = prune(settledData.snoozes ?? {});
    for (const [person, entries] of Object.entries(snoozes ?? {})) {
      const before = settledData.snoozes?.[person] ?? {};
      const shared = ids.map((id) => before[id]).find((entry) => entry?.until);
      if (shared)
        for (const taskId of taskIds) {
          const key = taskWorkKey(taskId);
          entries[key] = {
            ...shared,
            revision: (before[key]?.revision ?? 0) + 1,
          };
        }
    }
    const autoSettled = prune(settledData.autoSettled ?? {});
    const pins = prune(settledData.pins ?? {});
    if (settled || snoozes || autoSettled || pins)
      this.store.write({
        ...settledData,
        ...(settled && { settled }),
        ...(snoozes && { snoozes }),
        ...(autoSettled && { autoSettled }),
        ...(pins && { pins }),
      });
    const hiddenData = this.hiddenStore.read();
    const hidden = prune(hiddenData.hidden);
    if (hidden) this.hiddenStore.write({ ...hiddenData, hidden });
    this.store.forgetPrevious();
    this.hiddenStore.forgetPrevious();
    this.formerInboxSnoozes.forget(ids);
  }
  // An offline first snooze has no persisted record to invalidate. Remember
  // recent wake events without writing to disk for every unsnoozed request.
  // After restart or eviction, an older snapshot can no longer prove currency.
  private wakeFloor = Date.now();
  private lastSnapshot = this.wakeFloor;
  private readonly wakes = new Map<string, number>();
  snoozeSnapshot(): number {
    return this.lastSnapshot;
  }
  private recordWake(ids: readonly string[]) {
    const at = Math.max(Date.now(), this.lastSnapshot + 1);
    this.lastSnapshot = at;
    for (const id of ids) {
      this.wakes.delete(id);
      this.wakes.set(id, at);
      if (this.wakes.size > 4096) {
        const oldest = this.wakes.entries().next().value;
        if (oldest) {
          this.wakeFloor = oldest[1];
          this.wakes.delete(oldest[0]);
        }
      }
    }
  }
  readSnoozes(person: string): Record<string, WorkSnooze> {
    return { ...this.store.read().snoozes?.[person] };
  }
  // Compare only this chat. A phone reconnecting after a wake must not
  // hide the chat again, even when no other snooze is currently active.
  setSnooze(
    person: string,
    id: string,
    until: number | null,
    expectedRevision: number,
    snapshot = this.snoozeSnapshot(),
  ): boolean {
    if (
      snapshot > this.lastSnapshot ||
      snapshot < (this.wakes.get(id) ?? this.wakeFloor)
    )
      return false;
    const data = this.store.read();
    const entries = data.snoozes?.[person] ?? {};
    if ((entries[id]?.revision ?? 0) !== expectedRevision) return false;
    const now = Date.now();
    this.writeSnoozes(data, person, new Map([[id, { until, at: now }]]), now);
    return true;
  }
  /**
   * Changes made on the Station itself, in one write. Each takes the next
   * revision, so a device that was away can't replay an older choice over it.
   */
  changeSnoozes(
    person: string,
    changes: ReadonlyMap<string, { until: number | null; at: number }>,
    now: number,
  ): void {
    this.writeSnoozes(this.store.read(), person, changes, now);
  }
  private readonly snoozeListeners = new Set<() => void>();
  /** Told after a snooze was made, changed or ended early. */
  onSnoozesChanged(listener: () => void): () => void {
    this.snoozeListeners.add(listener);
    return () => this.snoozeListeners.delete(listener);
  }
  private tellSnoozesChanged(): void {
    for (const listener of this.snoozeListeners) listener();
  }
  /** The one place a snooze is written or woken for one person. */
  private writeSnoozes(
    data: ReturnType<typeof this.store.read>,
    person: string,
    changes: ReadonlyMap<string, { until: number | null; at: number }>,
    now: number,
  ): void {
    const entries = Object.fromEntries(
      Object.entries(data.snoozes?.[person] ?? {}).filter(
        // No device replays these, so an ended one has nothing left to say.
        ([id, { until }]) =>
          !id.startsWith(INBOX_ENTRY_SNOOZE_PREFIX) || (until ?? 0) > now,
      ),
    );
    for (const [id, { until, at }] of changes) {
      if (until === null && id.startsWith(INBOX_ENTRY_SNOOZE_PREFIX))
        delete entries[id];
      else
        entries[id] = { until, at, revision: (entries[id]?.revision ?? 0) + 1 };
    }
    this.store.write({
      ...data,
      snoozes: { ...data.snoozes, [person]: entries },
    });
    this.tellSnoozesChanged();
  }
  /** What `person` has pinned, each with when. */
  readPins(person: string): Record<string, number> {
    return Object.fromEntries(
      Object.entries(this.store.read().pins?.[person] ?? {}).flatMap(
        ([id, { pinnedAt }]) => (pinnedAt === null ? [] : [[id, pinnedAt]]),
      ),
    );
  }
  /**
   * The one place a pin is written. `at` is when the person chose it: of two
   * devices the later choice stands, so a pin a browser still remembers can't
   * undo an unpin made since.
   */
  setPin(person: string, id: string, pinned: boolean, at: number): void {
    const data = this.store.read();
    const entries = data.pins?.[person] ?? {};
    const before = entries[id];
    if (before && before.at >= at) return;
    const next = {
      ...entries,
      [id]: { pinnedAt: pinned ? (before?.pinnedAt ?? at) : null, at },
    };
    const kept = Object.entries(next)
      .sort(
        ([, a], [, b]) =>
          Number(b.pinnedAt !== null) - Number(a.pinnedAt !== null) ||
          b.at - a.at,
      )
      .slice(0, MAX_PINS_PER_PERSON);
    this.store.write({
      ...data,
      pins: { ...data.pins, [person]: Object.fromEntries(kept) },
    });
  }
  read(person: string): Record<string, string> {
    return { ...this.store.read().settled[person] };
  }
  set(
    person: string,
    conversationId: string,
    settled: boolean,
    at: string,
  ): void {
    const data = this.store.read();
    const entries = settled
      ? { ...data.settled[person], [conversationId]: at }
      : { ...data.settled[person] };
    if (!settled) delete entries[conversationId];
    // A person's own settle or reopen: the chat's automatic mark goes with
    // it, in this same write.
    const autoSettled = withoutMarks(
      data.autoSettled,
      [conversationId],
      person,
    );
    this.store.write({
      ...data,
      settled: { ...data.settled, [person]: entries },
      autoSettled,
    });
  }
  /** When each of `person`'s chats was settled because its pull requests merged. */
  readAutoSettled(person: string): Record<string, string> {
    return { ...this.store.read().autoSettled?.[person] };
  }
  /**
   * #5105: settles `conversationId` for `person` because its pull requests
   * merged, unless it is settled already. One write of this one file puts
   * the settled record and its automatic mark, so both are there or neither
   * is. The same write drops every automatic mark whose chat is no longer
   * settled, so the marks never outnumber the settled records. Answers
   * whether it settled the chat.
   */
  settleAutomatically(
    person: string,
    conversationId: string,
    at: string,
  ): boolean {
    const data = this.store.read();
    if (Object.hasOwn(data.settled[person] ?? {}, conversationId)) return false;
    const settled: PersonMaps = {
      ...data.settled,
      [person]: { ...data.settled[person], [conversationId]: at },
    };
    const autoSettled: PersonMaps = {};
    for (const [key, marks] of Object.entries({
      ...data.autoSettled,
      [person]: { ...data.autoSettled?.[person], [conversationId]: at },
    })) {
      const kept = Object.fromEntries(
        Object.entries(marks).filter(([id]) =>
          Object.hasOwn(settled[key] ?? {}, id),
        ),
      );
      if (Object.keys(kept).length > 0) autoSettled[key] = kept;
    }
    this.store.write({ ...data, settled, autoSettled });
    return true;
  }
  /**
   * Clears the settled record for any of `conversationIds` (aliases of one
   * conversation): `person`'s only, or everyone's when `person` is absent.
   * Writes only when a record existed; answers whether one did.
   */
  reopen(conversationIds: readonly string[], person?: string): boolean {
    const data = this.store.read();
    let changed = false;
    const settled: Record<string, Record<string, string>> = {};
    for (const [key, entries] of Object.entries(data.settled)) {
      if (person !== undefined && key !== person) {
        settled[key] = entries;
        continue;
      }
      const kept = { ...entries };
      for (const id of conversationIds)
        if (Object.hasOwn(kept, id)) {
          delete kept[id];
          changed = true;
        }
      settled[key] = kept;
    }
    // A request, failure or stop reopens the chat for everyone. A normal
    // send reopens only its sender's settlement and leaves snoozes alone.
    if (person === undefined) this.recordWake(conversationIds);
    const snoozes = data.snoozes;
    let woken = false;
    if (person === undefined && snoozes) {
      for (const entries of Object.values(snoozes)) {
        for (const id of conversationIds) {
          const entry = entries[id];
          if (entry?.until == null) continue;
          entries[id] = { until: null, revision: entry.revision + 1 };
          changed = true;
          woken = true;
        }
      }
    }
    // The reopened chats' automatic marks go in the same write.
    const autoSettled = withoutMarks(data.autoSettled, conversationIds, person);
    if (changed)
      this.store.write({
        ...data,
        settled,
        autoSettled,
      });
    if (woken) this.tellSnoozesChanged();
    return changed;
  }
}
