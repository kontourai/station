import { join } from 'node:path';
import { JsonFileStore } from '../infra/json-store.js';

/** Hidden third-party sessions kept per person; the oldest beyond this are dropped. */
export const MAX_HIDDEN_SESSIONS_PER_PERSON = 1000;

type Snooze = { until: number | null; revision: number };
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
    snoozes?: Record<string, Record<string, Snooze>>;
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
  constructor(dataDir: string) {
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
   */
  forget(ids: readonly string[]): void {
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
    const autoSettled = prune(settledData.autoSettled ?? {});
    if (settled || snoozes || autoSettled)
      this.store.write({
        ...settledData,
        ...(settled && { settled }),
        ...(snoozes && { snoozes }),
        ...(autoSettled && { autoSettled }),
      });
    const hiddenData = this.hiddenStore.read();
    const hidden = prune(hiddenData.hidden);
    if (hidden) this.hiddenStore.write({ ...hiddenData, hidden });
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
  readSnoozes(person: string): Record<string, Snooze> {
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
    this.store.write({
      ...data,
      snoozes: {
        ...data.snoozes,
        [person]: {
          ...entries,
          [id]: { until, revision: expectedRevision + 1 },
        },
      },
    });
    return true;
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
    if (person === undefined && snoozes) {
      for (const entries of Object.values(snoozes)) {
        for (const id of conversationIds) {
          const entry = entries[id];
          if (entry?.until == null) continue;
          entries[id] = { until: null, revision: entry.revision + 1 };
          changed = true;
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
    return changed;
  }
}
