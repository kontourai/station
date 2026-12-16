import { hash } from 'node:crypto';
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

const version = z.number().int().safe().positive();
export const copyCommand = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('copy'),
      version,
      snapshot: z
        .object({
          digest: roomDigest,
          data: z
            .string()
            .min(1)
            .max(1024 * 1024),
        })
        .strict(),
    })
    .strict(),
  z
    .object({ kind: z.literal('activate'), version, digest: roomDigest })
    .strict(),
]);
export type CopyCommand = z.infer<typeof copyCommand>;
type Current = () => void;

export function createRoomCopy({
  rooms,
  journal,
  transfer,
  now,
  send,
}: {
  rooms: ProjectRoomStore;
  journal: MirrorJournal;
  transfer: ProjectRoomReplicaTransfer;
  now: () => number;
  send?: (command: CopyCommand, current: Current) => Promise<void>;
}) {
  const guard = (state: MirrorState | undefined, current: Current) => () => {
    current();
    journal.requireState(state);
  };

  // Reserve each version before exposing its bytes. A missed reply can leave
  // a gap, but retries can never attach different bytes to that version.
  function intent(
    state: MirrorState | undefined,
    sequence: number,
    digest: string,
  ) {
    if (state) {
      if (state.phase !== 'ready' && state.phase !== 'copying') unavailable();
      if (sequence < state.version) unavailable();
      if (sequence === state.version) {
        if (state.digest !== digest) unavailable();
        return state;
      }
    }
    return journal.change(state, {
      phase: 'copying',
      version: sequence,
      digest,
      heartbeat: 0,
      ticket: null,
      standbyVersion:
        state?.phase === 'ready' ? state.version : (state?.standbyVersion ?? 0),
      updated: state?.updated ?? 0,
    });
  }
  function confirm(state: MirrorState) {
    return journal.change(state, {
      ...state,
      phase: 'ready',
      standbyVersion: state.version,
      updated: now(),
    });
  }

  async function receive(scope: Scope, input: CopyCommand, current: Current) {
    if (send) unavailable();
    current();
    const command = copyCommand.parse(input);
    const state = journal.read();
    if (command.kind === 'copy') {
      const { snapshot } = command;
      if (hash('sha256', snapshot.data) !== snapshot.digest) unavailable();
      const pending = intent(state, command.version, snapshot.digest);
      const check = guard(pending, current);
      if (pending.phase === 'ready') {
        if (rooms.readReplicaStage(scope, transfer, check) !== snapshot.digest)
          unavailable();
        return;
      }
      rooms.stageReplica(scope, transfer, snapshot, check);
      current();
      confirm(pending);
      return;
    }
    if (
      !state ||
      state.version !== command.version ||
      state.digest !== command.digest
    )
      unavailable();
    const check = guard(state, current);
    if (state.phase === 'active') {
      if (rooms.readReplicaActivation(scope, transfer, check) !== state.digest)
        unavailable();
      return;
    }
    if (state.phase !== 'ready' && state.phase !== 'moving') unavailable();
    if (
      state.phase === 'ready' &&
      rooms.readReplicaStage(scope, transfer, check) !== state.digest
    )
      unavailable();
    const moving =
      state.phase === 'moving'
        ? state
        : journal.change(state, { ...state, phase: 'moving' });
    rooms.activateReplica(
      scope,
      transfer,
      moving.digest,
      guard(moving, current),
    );
    current();
    journal.change(moving, { ...moving, phase: 'active' });
  }

  async function finish(scope: Scope, state: MirrorState, current: Current) {
    if (!send || (state.phase !== 'ready' && state.phase !== 'moving'))
      unavailable();
    if (
      rooms.readReplicaSeal(scope, transfer, guard(state, current)) !==
      state.digest
    )
      unavailable();
    // A crash after the room transaction can leave the journal at ready.
    // The permanent, exact seal is sufficient proof to resume this move.
    const moving =
      state.phase === 'moving'
        ? state
        : journal.change(state, { ...state, phase: 'moving' });
    await send(
      { kind: 'activate', version: moving.version, digest: moving.digest },
      guard(moving, current),
    );
    current();
    journal.change(moving, { ...moving, phase: 'moved' });
  }

  async function synchronize(scope: Scope, current: Current, move: boolean) {
    if (!send) unavailable();
    current();
    const state = journal.read();
    const check = guard(state, current);
    const seal = rooms.readReplicaSeal(scope, transfer, check);
    if (seal) {
      if (!state || seal !== state.digest) unavailable();
      if (state.phase === 'moved') return;
      return finish(scope, state, current);
    }
    if (state && state.phase !== 'ready' && state.phase !== 'copying')
      unavailable();
    const snapshot = rooms.exportReplica(scope, transfer, check);
    const same = !!state && state.digest === snapshot.digest;
    if (!move && same && state.phase === 'ready') return;
    const pending = intent(
      state,
      same ? state.version : (state?.version ?? 0) + 1,
      snapshot.digest,
    );
    // No network call runs under a room writer transaction. Move always
    // obtains a fresh acknowledgement, even when the digest is unchanged.
    await send(
      { kind: 'copy', version: pending.version, snapshot },
      guard(pending, current),
    );
    current();
    const ready = confirm(pending);
    if (!move) return;
    // The store re-exports under BEGIN IMMEDIATE. Any intervening write
    // leaves the source writable and requires another operator decision.
    rooms.sealReplica(scope, transfer, ready.digest, guard(ready, current));
    await finish(scope, ready, current);
  }

  function behind(scope: Scope, current: Current) {
    current();
    if (!send) return false;
    const state = journal.read();
    if (!state || state.phase === 'copying') return true;
    if (state.phase !== 'ready') return false;
    const check = guard(state, current);
    const seal = rooms.readReplicaSeal(scope, transfer, check);
    if (seal) {
      if (seal !== state.digest) unavailable();
      return false;
    }
    return rooms.exportReplica(scope, transfer, check).digest !== state.digest;
  }
  async function tick(scope: Scope, current: Current) {
    current();
    if (send) await synchronize(scope, current, false);
  }
  return {
    tick,
    receive,
    move: (scope: Scope, current: Current) => synchronize(scope, current, true),
    behind,
  };
}
