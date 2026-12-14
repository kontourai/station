import { randomUUID } from 'node:crypto';
import type { ProjectMembershipScope as Scope } from '@kontourai/station-contracts/project-membership';
import { z } from 'zod/v3';
import {
  type MirrorJournal,
  type MirrorState,
  roomDigest,
  unavailable,
} from './project-room-mirror-journal.js';
import type {
  ProjectRoomReplicaTransfer,
  ProjectRoomStore,
} from './project-room-store.js';

const id = z.string().min(1).max(512);
export const roomTransfer = z
  .object({
    operationId: z.string().uuid(),
    sourceStationId: id,
    targetStationId: id,
    sourceLocalProjectId: id,
    targetLocalProjectId: id,
    portableProjectId: id,
  })
  .strict();
const snapshot = z
  .object({
    digest: roomDigest,
    data: z
      .string()
      .min(1)
      .max(1024 * 1024),
  })
  .strict();
const version = z.number().int().safe().nonnegative();
const ticket = z.string().uuid();
export const mirrorCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('prepare'), snapshot }).strict(),
  z.object({ kind: z.literal('arm'), snapshot }).strict(),
  z
    .object({
      kind: z.literal('heartbeat'),
      version,
      heartbeat: version,
      digest: roomDigest,
    })
    .strict(),
  z
    .object({ kind: z.literal('grant'), version, digest: roomDigest, ticket })
    .strict(),
  z.object({ kind: z.literal('publish'), version, snapshot, ticket }).strict(),
]);
export type MirrorCommand = z.infer<typeof mirrorCommand>;
type Current = () => void;

interface Mirror {
  rooms: ProjectRoomStore;
  journal: MirrorJournal;
  transfer: ProjectRoomReplicaTransfer;
  now: () => number;
}

// The standby is also the arbiter. Admission and promotion compete for
// exactly the same durable ready state. Losing contact cannot revoke a grant.
export function createRoomStandby({ rooms, journal, transfer, now }: Mirror) {
  function receive(scope: Scope, command: MirrorCommand, current: Current) {
    current();
    const state = journal.read();
    const check = () => {
      current();
      journal.requireState(state);
    };
    if (
      state &&
      (state.phase === 'ready' ||
        (command.kind === 'grant' && state.phase === 'granted')) &&
      rooms.readReplicaStage(scope, transfer, check) !== state.digest
    )
      unavailable();
    switch (command.kind) {
      case 'prepare':
        if (state) unavailable();
        rooms.stageReplica(scope, transfer, command.snapshot, check);
        return;
      case 'arm': {
        const { digest } = command.snapshot;
        if (
          state &&
          (state.version !== 0 ||
            state.digest !== digest ||
            state.phase !== 'ready')
        )
          unavailable();
        // A lost arm acknowledgement can be retried, but replay of an
        // earlier packet must not postpone takeover.
        if (state) return;
        rooms.stageReplica(scope, transfer, command.snapshot, check);
        current();
        journal.change(state, {
          phase: 'ready',
          version: 0,
          heartbeat: 0,
          digest,
          ticket: null,
          updated: now(),
        });
        return;
      }
      case 'heartbeat':
        if (
          state?.phase !== 'ready' ||
          state.version !== command.version ||
          state.digest !== command.digest ||
          command.heartbeat <= state.heartbeat
        )
          unavailable();
        journal.change(state, {
          ...state,
          heartbeat: command.heartbeat,
          updated: now(),
        });
        return;
      case 'grant':
        if (
          !state ||
          state.version !== command.version ||
          state.digest !== command.digest
        )
          unavailable();
        if (state.phase === 'granted' && state.ticket === command.ticket)
          return;
        if (state.phase !== 'ready') unavailable();
        journal.change(state, {
          ...state,
          phase: 'granted',
          ticket: command.ticket,
          updated: now(),
        });
        return;
      case 'publish': {
        const { digest } = command.snapshot;
        if (!state || state.ticket !== command.ticket) unavailable();
        if (
          state.phase === 'ready' &&
          state.version === command.version + 1 &&
          state.digest === digest
        )
          return;
        if (state.phase !== 'granted' || state.version !== command.version)
          unavailable();
        rooms.stageReplica(scope, transfer, command.snapshot, check);
        current();
        journal.change(state, {
          ...state,
          phase: 'ready',
          version: state.version + 1,
          digest,
          updated: now(),
        });
        return;
      }
    }
  }
  function tick(scope: Scope, current: Current) {
    current();
    let state = journal.read();
    if (state?.phase === 'ready' && now() - state.updated >= 90_000) {
      // Persist the decision before making any channel writable. A crash
      // between the two commits can only continue the same promotion.
      state = journal.change(state, {
        ...state,
        phase: 'promoting',
        updated: now(),
      });
    }
    if (state?.phase !== 'promoting') return;
    const decision = state;
    rooms.activateReplica(scope, transfer, decision.digest, () => {
      current();
      journal.requireState(decision);
    });
    current();
    journal.change(decision, { ...decision, phase: 'active', updated: now() });
  }
  return { receive, tick };
}

export function createRoomSource({
  rooms,
  journal,
  transfer,
  now,
  send,
}: Mirror & {
  send(command: MirrorCommand, current: Current): Promise<void>;
}) {
  const exportCurrent = (scope: Scope, current: Current) =>
    rooms.exportReplica(scope, transfer, current);
  async function start(scope: Scope, current: Current) {
    const snapshot = exportCurrent(scope, current);
    await send({ kind: 'prepare', snapshot }, current);
    current();
    rooms.protectReplica(scope, transfer, snapshot.digest, () => {
      current();
      journal.requireState(undefined);
    });
    return journal.change(undefined, {
      phase: 'arming',
      version: 0,
      heartbeat: 0,
      digest: snapshot.digest,
      ticket: null,
      updated: now(),
    });
  }
  async function publish(scope: Scope, state: MirrorState, current: Current) {
    if (state.phase !== 'settling' || !state.ticket) unavailable();
    const snapshot = exportCurrent(scope, current);
    journal.requireState(state);
    await send(
      {
        kind: 'publish',
        version: state.version,
        snapshot,
        ticket: state.ticket,
      },
      current,
    );
    current();
    journal.change(state, {
      ...state,
      phase: 'ready',
      digest: snapshot.digest,
      version: state.version + 1,
      updated: now(),
    });
  }
  async function reserve(state: MirrorState, current: Current) {
    if (state.phase !== 'granted' || !state.ticket) unavailable();
    await send(
      {
        kind: 'grant',
        version: state.version,
        digest: state.digest,
        ticket: state.ticket,
      },
      current,
    );
    current();
    journal.requireState(state);
  }
  function consume(state: MirrorState) {
    return journal.change(state, {
      ...state,
      phase: 'settling',
      updated: now(),
    });
  }
  async function tick(scope: Scope, current: Current) {
    current();
    const state = journal.read() ?? (await start(scope, current));
    if (
      rooms.readReplicaProtection(scope, current)?.operationId !==
      transfer.operationId
    )
      unavailable();
    switch (state.phase) {
      case 'arming': {
        const snapshot = exportCurrent(scope, current);
        if (snapshot.digest !== state.digest) unavailable();
        await send({ kind: 'arm', snapshot }, current);
        current();
        journal.change(state, { ...state, phase: 'ready', updated: now() });
        break;
      }
      case 'ready': {
        // Persist before sending so restart never reuses a heartbeat after a lost reply.
        const next = journal.change(state, {
          ...state,
          heartbeat: state.heartbeat + 1,
        });
        await send(
          {
            kind: 'heartbeat',
            heartbeat: next.heartbeat,
            digest: state.digest,
            version: state.version,
          },
          current,
        );
        current();
        journal.change(next, { ...next, updated: now() });
        break;
      }
      case 'granted':
        // The previous process might have committed before it died. Consume
        // the ticket first, then publish the actual bytes. Never replay user code.
        await reserve(state, current);
        await publish(scope, consume(state), current);
        break;
      case 'settling':
        await publish(scope, state, current);
        break;
      default:
        unavailable();
    }
  }
  async function write<T>(
    scope: Scope,
    current: Current,
    operation: () => T,
  ): Promise<T> {
    current();
    const state = journal.read();
    if (
      state?.phase !== 'ready' ||
      exportCurrent(scope, current).digest !== state.digest
    )
      unavailable();
    const attempt = journal.change(state, {
      ...state,
      phase: 'granted',
      ticket: randomUUID(),
      updated: now(),
    });
    await reserve(attempt, current);
    try {
      return rooms.withReplicaWrite(scope, transfer, operation, () => {
        current();
        journal.requireState(attempt);
      });
    } finally {
      // Publish even on refusal. A lost response leaves a durable recovery
      // point and never turns a locally successful append into a remote ACK.
      current();
      await publish(scope, consume(attempt), current);
    }
  }
  return { tick, write };
}
