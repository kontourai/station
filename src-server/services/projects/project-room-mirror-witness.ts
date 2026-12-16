import { z } from 'zod/v3';
import {
  type MirrorJournal,
  roomDigest,
  unavailable,
} from './project-room-mirror-journal.js';

const count = z.number().int().safe().nonnegative();
const position = { version: count, digest: roomDigest };
const ticket = z.string().uuid();
export const witnessCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('probe') }).strict(),
  z.object({ kind: z.literal('enroll'), digest: roomDigest }).strict(),
  z
    .object({ kind: z.literal('heartbeat'), ...position, heartbeat: count })
    .strict(),
  z.object({ kind: z.literal('grant'), ...position, ticket }).strict(),
  z.object({ kind: z.literal('settle'), ...position, ticket }).strict(),
  z.object({ kind: z.literal('promote'), ...position }).strict(),
]);
type WitnessCommand = z.infer<typeof witnessCommand>;
export type WitnessSend = (
  command: WitnessCommand,
  current: () => void,
) => Promise<void>;

// Admission and takeover race on one durable row. The witness knows only
// which checkpoint can be promoted, never the contents of that checkpoint.
export function applyWitnessCommand(
  journal: MirrorJournal,
  command: WitnessCommand,
  now: number,
) {
  const state = journal.read();
  if (command.kind === 'probe') {
    if (state) unavailable();
    return;
  }
  if (command.kind === 'enroll') {
    if (!state) {
      journal.change(undefined, {
        phase: 'ready',
        digest: command.digest,
        heartbeat: 0,
        ticket: null,
        version: 0,
        updated: now,
      });
    } else if (
      state.phase !== 'ready' ||
      state.version !== 0 ||
      state.digest !== command.digest
    ) {
      unavailable();
    }
    return;
  }
  if (!state) unavailable();
  if (command.kind === 'settle') {
    if (state.ticket !== command.ticket) unavailable();
    if (
      state.phase === 'ready' &&
      state.version === command.version + 1 &&
      state.digest === command.digest
    )
      return;
    if (state.phase !== 'granted' || state.version !== command.version)
      unavailable();
    journal.change(state, {
      ...state,
      phase: 'ready',
      digest: command.digest,
      version: state.version + 1,
      updated: now,
    });
    return;
  }
  if (command.version !== state.version || command.digest !== state.digest)
    unavailable();
  switch (command.kind) {
    case 'heartbeat':
      if (state.phase !== 'ready' || command.heartbeat <= state.heartbeat)
        unavailable();
      journal.change(state, {
        ...state,
        heartbeat: command.heartbeat,
        updated: now,
      });
      return;
    case 'grant':
      if (state.phase === 'granted' && state.ticket === command.ticket) return;
      if (state.phase !== 'ready') unavailable();
      journal.change(state, {
        ...state,
        phase: 'granted',
        ticket: command.ticket,
        updated: now,
      });
      return;
    case 'promote':
      if (state.phase === 'active') return;
      if (state.phase !== 'ready' || now - state.updated < 90_000)
        unavailable();
      journal.change(state, { ...state, phase: 'active', updated: now });
  }
}
