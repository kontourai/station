import type { KernelCommand, KernelResult } from './commands.js';
import {
  assertAcceptInvocationCommand,
  assertInvocationTerminalFact,
  assertInvocationTerminalQuery,
  assertInvocationTerminalRetirement,
  findInvocationTerminal,
  sameTerminalData,
} from './decisions/invocation-terminal.js';
import { compareCodePoints } from './decisions/order.js';
import {
  type CommitParticipant,
  type KernelContext,
  type KernelStorage,
  KernelStorageClosedError,
  type KernelTransaction,
} from './port.js';
import type {
  InboxEntryRecord,
  InvocationTerminalFact,
  InvocationTerminalRetirement,
  RequestKeyId,
  RequestKeyRecord,
  SteerReceiptRecord,
  TurnBoundaryRecord,
  TurnDedupRecord,
} from './records.js';
import { isParticipantRefusal, runKernelTransactionStep } from './step.js';

interface MemoryImage {
  readonly steerReceipts: Map<string, SteerReceiptRecord>;
  readonly turnDedup: Map<string, TurnDedupRecord>;
  readonly turnDedupResolvedAt: Map<string, number>;
  /** Evicted keys and when they were evicted. */
  readonly turnDedupExpired: Map<string, number>;
  readonly turnBoundaries: Map<string, TurnBoundaryRecord>;
  readonly turnTerminals: Map<
    string,
    {
      legacy: Set<string>;
      invocations: Map<string, InvocationTerminalFact>;
      retirements: Map<string, InvocationTerminalRetirement>;
    }
  >;
  /** Map insertion order is the request keys' insertion order. */
  readonly requestKeys: Map<string, RequestKeyRecord>;
  readonly inbox: Map<string, InboxEntryRecord>;
}

function emptyImage(): MemoryImage {
  return {
    steerReceipts: new Map(),
    turnDedup: new Map(),
    turnDedupResolvedAt: new Map(),
    turnDedupExpired: new Map(),
    turnBoundaries: new Map(),
    turnTerminals: new Map(),
    requestKeys: new Map(),
    inbox: new Map(),
  };
}

/**
 * What survives a "process": the committed image. Opening a storage on the
 * same volume again is the in-memory equivalent of reopening a database file.
 * A volume holds nothing a transaction did not commit.
 */
export class MemoryKernelVolume {
  /** Brands the class: a plain object or a string is not a volume. */
  readonly #volume = true;

  /** Whether `value` is a volume this module made. */
  static isVolume(value: unknown): value is MemoryKernelVolume {
    return typeof value === 'object' && value !== null && #volume in value;
  }
}

interface VolumeState {
  /** Replaced wholesale at each commit; never mutated in place. */
  committed: MemoryImage;
  /**
   * A command is running against this volume. Per volume, not per handle: a
   * nested command through a second handle would commit first and then be
   * overwritten by the outer commit.
   */
  inFlight: boolean;
}

/** Held here, not on the volume, so nothing outside this module can reach it. */
const volumes = new WeakMap<MemoryKernelVolume, VolumeState>();

function stateOf(volume: MemoryKernelVolume): VolumeState {
  let state = volumes.get(volume);
  if (!state) {
    state = { committed: emptyImage(), inFlight: false };
    volumes.set(volume, state);
  }
  return state;
}

const requestKeyId = (id: RequestKeyId): string =>
  JSON.stringify([id.callerSessionId, id.tool, id.key]);

const inboxEntryId = (inboxId: string, key: string): string =>
  JSON.stringify([inboxId, key]);

const OPEN_INBOX_STATES: ReadonlySet<InboxEntryRecord['state']> = new Set([
  'queued',
  'placing',
  'unconfirmed',
]);
const REFUSED_INBOX_STATES: ReadonlySet<InboxEntryRecord['state']> = new Set([
  'refused',
]);
const SETTLED_INBOX_STATES: ReadonlySet<InboxEntryRecord['state']> = new Set([
  'placed',
  'refused',
  'cancelled',
]);

const copy = <T>(value: T): T => structuredClone(value);

/** Every inbox's entries in one of `states`: by inbox, then in order. */
const inboxEntriesIn = (
  image: MemoryImage,
  states: ReadonlySet<InboxEntryRecord['state']>,
): InboxEntryRecord[] =>
  [...image.inbox.values()]
    .filter((record) => states.has(record.state))
    .sort(
      (a, b) =>
        compareCodePoints(a.inboxId, b.inboxId) || a.sequence - b.sequence,
    )
    .map(copy);

function transactionOver(image: MemoryImage): KernelTransaction {
  const threadRows = (threadId: string) =>
    [...image.turnBoundaries.values()]
      .filter((row) => row.threadId === threadId)
      .map(copy);
  const terminals = (thread: string) => {
    let area = image.turnTerminals.get(thread);
    if (!area) {
      area = {
        legacy: new Set(),
        invocations: new Map(),
        retirements: new Map(),
      };
      image.turnTerminals.set(thread, area);
    }
    return area;
  };
  return {
    steerReceipts: {
      get: (threadId, clientInputId) => {
        const row = image.steerReceipts.get(
          JSON.stringify([threadId, clientInputId]),
        );
        return row && copy(row);
      },
      put: (record) => {
        image.steerReceipts.set(
          JSON.stringify([record.threadId, record.clientInputId]),
          copy(record),
        );
      },
      deleteThread: (threadId) => {
        let removed = 0;
        for (const [key, row] of image.steerReceipts) {
          if (row.threadId === threadId) {
            image.steerReceipts.delete(key);
            removed += 1;
          }
        }
        return removed;
      },
    },
    turnDedup: {
      get: (key) => {
        const record = image.turnDedup.get(key);
        return record && copy(record);
      },
      put: (record, resolvedAt) => {
        const prior = image.turnDedup.get(record.key);
        if (
          record.value === null ||
          (prior && JSON.stringify(prior) !== JSON.stringify(record))
        )
          image.turnDedupResolvedAt.delete(record.key);
        image.turnDedup.set(record.key, copy(record));
        if (resolvedAt !== undefined && record.value !== null)
          image.turnDedupResolvedAt.set(record.key, resolvedAt);
      },
      delete: (key) => {
        image.turnDedup.delete(key);
        image.turnDedupResolvedAt.delete(key);
      },
      deletePrefix: (prefix) => {
        let removed = 0;
        for (const table of [image.turnDedup, image.turnDedupExpired])
          for (const key of [...table.keys()])
            if (key.startsWith(prefix)) {
              table.delete(key);
              removed += 1;
            }
        for (const key of image.turnDedupResolvedAt.keys())
          if (key.startsWith(prefix)) image.turnDedupResolvedAt.delete(key);
        return removed;
      },
      evictResolved: (
        { maxEntries, minResolvedEntries, resolvedRetentionMs },
        now,
      ) => {
        if (resolvedRetentionMs !== undefined) {
          for (const record of image.turnDedup.values()) {
            if (record.value === null) continue;
            const resolvedAt = image.turnDedupResolvedAt.get(record.key);
            if (resolvedAt === undefined) {
              image.turnDedupResolvedAt.set(record.key, now);
            } else if (resolvedAt <= now - resolvedRetentionMs) {
              image.turnDedup.delete(record.key);
              image.turnDedupResolvedAt.delete(record.key);
              if (!image.turnDedupExpired.has(record.key))
                image.turnDedupExpired.set(record.key, now);
            }
          }
          return;
        }
        const overflow = image.turnDedup.size - maxEntries;
        if (overflow <= 0) return;
        const resolved = [...image.turnDedup.values()].filter(
          (record) => record.value !== null,
        );
        const excess = Math.min(overflow, resolved.length - minResolvedEntries);
        if (excess <= 0) return;
        const victims = resolved
          .sort(
            (a, b) =>
              a.createdAt - b.createdAt || compareCodePoints(a.key, b.key),
          )
          .slice(0, excess);
        for (const victim of victims) {
          image.turnDedup.delete(victim.key);
          image.turnDedupResolvedAt.delete(victim.key);
          // An existing tombstone keeps its original time.
          if (!image.turnDedupExpired.has(victim.key))
            image.turnDedupExpired.set(victim.key, now);
        }
      },
      expiredAt: (key) => image.turnDedupExpired.get(key),
      deleteTombstonesBefore: (keyPrefix, cutoff) => {
        for (const [key, expiredAt] of [...image.turnDedupExpired])
          if (key.startsWith(keyPrefix) && expiredAt < cutoff)
            image.turnDedupExpired.delete(key);
      },
    },
    turnBoundary: {
      get: (boundaryId) => {
        const record = image.turnBoundaries.get(boundaryId);
        return record && copy(record);
      },
      listThread: threadRows,
      listAll: () => [...image.turnBoundaries.values()].map(copy),
      put: (record) => {
        image.turnBoundaries.set(record.boundaryId, copy(record));
      },
      delete: (boundaryId) => {
        image.turnBoundaries.delete(boundaryId);
      },
    },
    turnTerminals: {
      has: (threadId, providerTurnId) =>
        image.turnTerminals.get(threadId)?.legacy.has(providerTurnId) ?? false,
      add: (threadId, providerTurnId) => {
        terminals(threadId).legacy.add(providerTurnId);
      },
      findInvocation: (query) => {
        assertInvocationTerminalQuery(query);
        return findInvocationTerminal(
          [
            ...(image.turnTerminals.get(query.threadId)?.invocations.values() ??
              []),
          ]
            .filter((fact) => fact.invocationId === query.invocationId)
            .map(copy),
          query,
        );
      },
      addInvocation: (fact) => {
        assertInvocationTerminalFact(fact);
        const area = terminals(fact.threadId);
        const previous = area.invocations.get(fact.terminalEventId);
        if (previous && !sameTerminalData(previous, fact))
          throw new Error('Conflicting invocation terminal event.');
        area.invocations.set(fact.terminalEventId, copy(fact));
      },
      readRetirement: (thread, boundary) => {
        const witness = image.turnTerminals
          .get(thread)
          ?.retirements.get(boundary);
        return witness && copy(witness);
      },
      recordRetirement: (witness) => {
        assertInvocationTerminalRetirement(witness);
        const area = terminals(witness.boundary.threadId);
        const previous = area.retirements.get(witness.boundary.boundaryId);
        if (previous && !sameTerminalData(previous, witness))
          throw new Error('Conflicting invocation terminal retirement.');
        area.retirements.set(witness.boundary.boundaryId, copy(witness));
      },
      deleteThread: (threadId) => {
        image.turnTerminals.delete(threadId);
      },
    },
    requestKeys: {
      get: (id) => {
        const record = image.requestKeys.get(requestKeyId(id));
        return record && copy(record);
      },
      // Map.set on an existing key keeps its position: insertion order holds.
      put: (record) => {
        image.requestKeys.set(requestKeyId(record.id), copy(record));
      },
      delete: (id) => {
        image.requestKeys.delete(requestKeyId(id));
      },
      deleteCompletedCreatedBefore: (cutoff) => {
        for (const [key, record] of [...image.requestKeys])
          if (record.result !== null && record.createdAt < cutoff)
            image.requestKeys.delete(key);
      },
      countCaller: (caller, countedSince) =>
        [...image.requestKeys.values()].filter(
          (record) =>
            record.id.callerSessionId === caller &&
            (record.result !== null || record.createdAt >= countedSince),
        ).length,
      countCallerCompleted: (caller) =>
        [...image.requestKeys.values()].filter(
          (record) =>
            record.id.callerSessionId === caller && record.result !== null,
        ).length,
      countAll: (countedSince) =>
        [...image.requestKeys.values()].filter(
          (record) =>
            record.result !== null || record.createdAt >= countedSince,
        ).length,
      evictOldestCompleted: (caller, count) => {
        // A stable sort keeps insertion order among equal timestamps.
        const victims = [...image.requestKeys.entries()]
          .filter(
            ([, record]) =>
              record.id.callerSessionId === caller && record.result !== null,
          )
          .sort(([, a], [, b]) => a.createdAt - b.createdAt)
          .slice(0, count);
        for (const [key] of victims) image.requestKeys.delete(key);
      },
    },
    inbox: {
      get: (inboxId, key) => {
        const record = image.inbox.get(inboxEntryId(inboxId, key));
        return record && copy(record);
      },
      listInbox: (inboxId) =>
        [...image.inbox.values()]
          .filter((record) => record.inboxId === inboxId)
          .sort((a, b) => a.sequence - b.sequence)
          .map(copy),
      listOpen: () => inboxEntriesIn(image, OPEN_INBOX_STATES),
      listRefused: () => inboxEntriesIn(image, REFUSED_INBOX_STATES),
      put: (record) => {
        image.inbox.set(inboxEntryId(record.inboxId, record.key), copy(record));
      },
      deleteSettledBefore: (inboxId, cutoff) => {
        for (const [id, record] of [...image.inbox])
          if (
            record.inboxId === inboxId &&
            (record.kind === 'follow-up' || record.kind === 'display') &&
            (record.state !== 'cancelled' || record.placement === null) &&
            SETTLED_INBOX_STATES.has(record.state) &&
            record.updatedAt < cutoff
          )
            image.inbox.delete(id);
      },
      deleteInbox: (inboxId) => {
        let removed = 0;
        for (const [id, record] of [...image.inbox])
          if (record.inboxId === inboxId) {
            image.inbox.delete(id);
            removed += 1;
          }
        return removed;
      },
    },
  };
}

export interface MemoryKernelStorageOptions {
  readonly volume?: MemoryKernelVolume;
  /** Memory participants receive no host transaction handle. */
  readonly participants?: readonly CommitParticipant<undefined>[];
}

/**
 * The in-memory adapter. Each command runs against a private copy of the
 * committed image; the copy replaces the image only if the command and every
 * participant returned. Nothing awaits inside a command, so commands are
 * serialized. Each command copies the whole image, so this adapter is for
 * tests and small embedded use, not for large stores.
 */
export function openMemoryKernelStorage(
  options: MemoryKernelStorageOptions = {},
): KernelStorage {
  const volume = options.volume ?? new MemoryKernelVolume();
  if (!MemoryKernelVolume.isVolume(volume))
    throw new TypeError('volume must be a MemoryKernelVolume.');
  const participants = options.participants ?? [];
  let closed = false;
  return {
    async execute<C extends KernelCommand>(
      command: C,
      context: KernelContext,
    ): Promise<KernelResult<C>> {
      if (closed) throw new KernelStorageClosedError();
      if (command.type === 'turnBoundary.acceptInvocation')
        assertAcceptInvocationCommand(command);
      const state = stateOf(volume);
      // A participant that issued a command from inside this one would
      // commit first and then be overwritten by the outer commit.
      if (state.inFlight)
        throw new Error('monument commands cannot run inside another command.');
      state.inFlight = true;
      try {
        const working = copy(state.committed);
        const result = runKernelTransactionStep(
          command,
          context,
          transactionOver(working),
          participants,
          undefined,
        );
        // A refusal keeps nothing.
        if (!isParticipantRefusal(result)) state.committed = working;
        return copy(result);
      } finally {
        state.inFlight = false;
      }
    },
    async close() {
      closed = true;
    },
  };
}
