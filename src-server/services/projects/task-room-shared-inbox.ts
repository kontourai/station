import { isDeepStrictEqual } from 'node:util';
import type { InboxEntryRecord } from '@kontourai/monument';
import type { SharedResultRef } from '@kontourai/station-contracts/task-room-work';
import type { EventStore } from '../orchestration/event-store.js';
import type { SharedTaskRoomTurn } from '../orchestration/shared-task-room-turn.js';
import type { ThreadInboxStore } from '../orchestration/thread-inbox.js';
import {
  type SharedAgentBinding,
  validSharedAgentBinding,
} from './task-room-shared-admission.js';
import {
  runSharedTaskInference,
  sharedTurnCommand,
} from './task-room-shared-inference.js';
import {
  digest,
  type RetainedSharedTurn,
} from './task-room-shared-placement.js';

type Turn = RetainedSharedTurn<SharedAgentBinding>;
type Drive = 'waiting' | 'advanced' | 'held';
type Receiver = Omit<Parameters<typeof runSharedTaskInference>[0], 'claim'>;
interface Ports extends Receiver {
  store: ThreadInboxStore;
  nudge(inboxId: string): void;
  events: Pick<
    EventStore,
    | 'bindSharedTaskRoomTurn'
    | 'readSharedTaskRoomTurn'
    | 'settleSharedTaskRoomTurn'
  >;
  roomProjectId(binding: SharedAgentBinding): string | undefined;
  publish(
    turn: SharedTaskRoomTurn,
    markdown: string,
    current: () => boolean,
  ): Promise<SharedResultRef | undefined>;
}

// Only opaque pointers go in the personal inbox engine. The journal retains
// the exact request and actor even after the engine retires terminal rows.
function pointer({ original, originalDigest }: Turn) {
  const {
    binding: { thread, shareId, actorId },
    intent,
  } = original;
  return {
    inboxId: `shared-task:v1:${digest({ thread, shareId })}`,
    key: digest({ actorId, operationId: intent.operationId }),
    digest: originalDigest,
  };
}

function matches(turn: Turn, entry: InboxEntryRecord) {
  const expected = pointer(turn);
  return (
    entry.inboxId === expected.inboxId &&
    entry.key === expected.key &&
    entry.digest === expected.digest &&
    entry.kind === 'follow-up' &&
    entry.payload === JSON.stringify({ sharedTask: 1, digest: expected.digest })
  );
}

function turnRecord(
  turn: Turn,
  head: InboxEntryRecord,
  inferenceDigest: string,
  roomProjectId: string | undefined,
): SharedTaskRoomTurn | undefined {
  const identity = {
    sessionId: turn.original.binding.thread.originSessionId,
    turnId: head.key,
    claimId: digest({
      inboxId: head.inboxId,
      key: head.key,
      sequence: head.sequence,
      inferenceDigest,
    }),
    inferenceDigest,
  };
  const { binding, inputDigest, intent } = turn.original;

  if (
    !roomProjectId ||
    (roomProjectId !== binding.scope.localProjectId &&
      roomProjectId !== binding.scope.localProjectSlug)
  )
    return;
  return {
    ...identity,
    roomProjectId,
    shareId: binding.shareId,
    thread: binding.thread,
    actorId: binding.actorId,
    operationId: intent.operationId,
    inputDigest,
    agentId: intent.agentId,
    modelId: intent.modelId,
    definitionFingerprint: binding.definitionFingerprint,
    computeDigest: binding.computeDigest,
    agent: binding.agent,
    compute: binding.compute,
  };
}

export function createSharedTaskInbox(ports: Ports) {
  const { work, store } = ports;
  const read = () => work.readSharedTurns(validSharedAgentBinding);

  /** Resume a crash between reservation and the inbox write. Always walk in
   * journal order, including when the later submitter gets here first. */
  function bridge(): boolean {
    const wake = new Set<string>();
    const held = new Set<string>();
    try {
      const turns = read();
      if (!turns) return false;
      for (const turn of turns) {
        const address = pointer(turn);
        const { inboxId, key } = address;
        if (held.has(inboxId)) continue;
        try {
          let entry = store.read(inboxId, key);
          if (!entry) {
            if (turn.disposition || turn.placed?.dispatched) continue;
            const result = store.submitShared({ ...address, now: Date.now() });
            if (result.kind !== 'accepted' && result.kind !== 'existing') {
              held.add(inboxId);
              continue;
            }
            entry = result.entry;
          }
          if (
            turn.disposition?.kind === 'withdrawn' &&
            entry.state === 'cancelled'
          )
            continue;
          if (!matches(turn, entry)) {
            held.add(inboxId);
            continue;
          }
          if (entry.state === 'queued' || entry.state === 'placing')
            wake.add(inboxId);
        } catch {
          held.add(inboxId);
        }
      }
      for (const id of wake) ports.nudge(id);
      return held.size === 0;
    } catch {
      return false;
    }
  }

  // A binding blocks source transfer until the journal has a terminal
  // disposition. Unknown dispatch deliberately keeps that barrier.
  function settleBinding(head: InboxEntryRecord, turn: Turn) {
    if (!turn.placed || !turn.disposition) return false;
    const existing = ports.events.readSharedTaskRoomTurn(
      turn.original.binding.thread.originSessionId,
      head.key,
    );
    if (!existing) {
      // A transfer may have sealed the room after we durably cleared its
      // pending marker but before Monument received the settlement. A sealed
      // room admits only an exact repeat of that previous settlement.
      if (turn.disposition.kind === 'refused' && !turn.placed.dispatched)
        return true;
      const { scope } = turn.original.binding;
      for (const id of [scope.localProjectId, scope.localProjectSlug]) {
        const expected = turnRecord(
          turn,
          head,
          turn.placed.inferenceDigest,
          id,
        );
        if (expected && ports.events.settleSharedTaskRoomTurn(expected))
          return true;
      }
      return false;
    }
    const expected = turnRecord(
      turn,
      head,
      turn.placed.inferenceDigest,
      existing.roomProjectId,
    );
    return (
      !!expected &&
      isDeepStrictEqual(expected, existing) &&
      ports.events.settleSharedTaskRoomTurn(expected)
    );
  }

  function finish(head: InboxEntryRecord, turn: Turn): Drive {
    const final = turn.disposition;
    if (!final) return 'held';
    const now = Date.now();
    if (head.state === 'queued') {
      if (final.kind === 'withdrawn')
        return store.cancelShared(head, now).kind === 'applied'
          ? 'advanced'
          : 'held';
      if (final.kind === 'refused')
        return store.refuseQueued(head, { reasonCode: final.reason }, now)
          .kind === 'applied'
          ? 'advanced'
          : 'held';
    }
    if (
      head.state === 'placing' &&
      turn.placed &&
      ((final.kind === 'refused' && !turn.placed.dispatched) ||
        (final.kind === 'no-answer' &&
          final.reason === 'cancelled' &&
          turn.placed.dispatched)) &&
      head.placement === turn.placed.inferenceDigest &&
      settleBinding(head, turn)
    )
      return store.settle(head, 'refused', { reasonCode: final.reason }, now)
        .kind === 'applied'
        ? 'advanced'
        : 'held';
    if (
      head.state === 'placing' &&
      final.kind === 'published' &&
      turn.placed?.dispatched
    ) {
      const { sessionId, turnId } = final.reference;
      if (
        head.placement !== turn.placed.inferenceDigest ||
        sessionId !== turn.original.binding.thread.originSessionId ||
        turnId !== head.key ||
        !settleBinding(head, turn)
      )
        return 'held';
      return store.settle(head, 'placed', { sessionId, turnId }, now).kind ===
        'applied'
        ? 'advanced'
        : 'held';
    }
    return 'held';
  }

  async function drive(head: InboxEntryRecord): Promise<Drive> {
    try {
      const turns = read();
      if (!turns || ports.signal.aborted) return 'held';
      const turn = turns.find((row) => matches(row, head));
      if (!turn) return 'held';
      if (turn.disposition) return finish(head, turn);
      // No clock or retry can turn a previously dispatched request back
      // into a new send. Only a terminal journal receipt can advance it.
      if (
        turn.placed?.dispatched ||
        !(
          (head.state === 'queued' && head.placement === null) ||
          (head.state === 'placing' &&
            turn.placed &&
            head.placement === turn.placed.inferenceDigest)
        )
      )
        return 'held';
      let owned: InboxEntryRecord | undefined;
      let dispatchedHere = false;
      const outcome = await runSharedTaskInference(
        {
          ...ports,
          async claim(_command, inferenceDigest, current) {
            if (!current()) return;
            const claimed =
              head.state === 'placing' && head.placement === inferenceDigest
                ? { kind: 'applied' as const, entry: head }
                : store.claimExpected(head, inferenceDigest, Date.now());
            if (claimed.kind !== 'applied') return;
            owned = claimed.entry;
            const held = () =>
              current() &&
              isDeepStrictEqual(
                store.read(head.inboxId, head.key),
                claimed.entry,
              );
            if (!held()) return;
            const roomProjectId = ports.roomProjectId(
              structuredClone(turn.original.binding),
            );
            const record = turnRecord(
              turn,
              head,
              inferenceDigest,
              roomProjectId,
            );
            if (!record) return;
            const { sessionId, turnId } = record;
            const result = await ports.events.bindSharedTaskRoomTurn(
              record,
              held,
            );
            const bound = () =>
              held() &&
              ports.roomProjectId(structuredClone(turn.original.binding)) ===
                roomProjectId &&
              isDeepStrictEqual(
                ports.events.readSharedTaskRoomTurn(sessionId, turnId),
                record,
              );
            if (result.kind !== 'bound' || !bound()) return;
            return {
              sessionId,
              turnId,
              current: bound,
              onDispatched() {
                dispatchedHere = true;
              },
              publish: (text, live) =>
                ports.publish(structuredClone(record), text, live),
            };
          },
        },
        turn.original,
      );
      if (outcome.kind === 'waiting') return 'waiting';
      if (
        !ports.signal.aborted &&
        ((outcome.kind === 'denied' && outcome.reason === 'access') ||
          (owned && !dispatchedHere && outcome.kind === 'unconfirmed'))
      ) {
        // Refusal is allowed only before the durable dispatch fence. Losing
        // a race to that fence must never release a possible effect.
        const expected = owned ?? head;
        const authoritative = (
          binding: SharedAgentBinding,
          intent: Turn['original']['intent'],
        ) =>
          !ports.signal.aborted &&
          isDeepStrictEqual(binding, turn.original.binding) &&
          isDeepStrictEqual(intent, turn.original.intent) &&
          isDeepStrictEqual(store.read(head.inboxId, head.key), expected);
        await work.advanceShared({
          command: sharedTurnCommand(turn.original),
          validBinding: validSharedAgentBinding,
          current: authoritative,
          action: {
            kind: 'refuse',
            reason: outcome.kind === 'denied' ? 'access' : 'unavailable',
            authoritative,
          },
        });
      }
      const latest = store.read(head.inboxId, head.key);
      const updated = read()?.find((row) => matches(row, head));
      if (!latest || !updated || !matches(updated, latest)) return 'held';
      if (updated.disposition) return finish(latest, updated);
      if (
        dispatchedHere &&
        isDeepStrictEqual(latest, owned) &&
        latest.state === 'placing' &&
        updated.placed?.dispatched &&
        latest.placement === updated.placed.inferenceDigest
      ) {
        store.settle(
          latest,
          'unconfirmed',
          { reasonCode: 'may_have_been_sent' },
          Date.now(),
        );
      }
      return 'held';
    } catch {
      return 'held';
    }
  }
  return {
    bridge,
    async drive(head: InboxEntryRecord) {
      const outcome = await drive(head);
      if (outcome === 'advanced') bridge();
      return outcome;
    },
  };
}
