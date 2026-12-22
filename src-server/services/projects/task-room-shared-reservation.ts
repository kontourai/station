import { isDeepStrictEqual } from 'node:util';
import {
  isSharedAgentRequest,
  isSharedThreadRef,
  type SharedAgentRequest,
  type SharedContextSnapshot,
  type SharedTaskIdentity,
  type SharedThreadRef,
  type SharedWorkState,
} from '@kontourai/station-contracts/task-room-work';
import {
  captureSharedTaskRoomContext,
  type PublishedTaskRoomContext,
} from './task-room-context.js';
import {
  digest,
  INFERENCE_SPACE,
  type RetainedSharedTurn,
  restoreSharedTurn,
  sharedWorkState,
  TERMINAL_SPACE,
} from './task-room-shared-placement.js';

const MAX_ORIGINAL_BYTES = 64 * 1024;

export interface SharedReservationBinding {
  actorId: string;
  shareId: string;
  thread: SharedThreadRef;
  standing: object;
  agent: object;
  compute: object;
  definitionFingerprint: string;
  computeDigest: string;
}

/** The server's admission owner supplies the closed binding schema and live checks. */
export interface SharedReservationRequest<B extends SharedReservationBinding> {
  task: SharedTaskIdentity;
  actorId: string;
  intent: SharedAgentRequest;
  validBinding(value: unknown, intent: SharedAgentRequest): value is B;
  capture(): Promise<B | undefined>;
  current(binding: B, intent: SharedAgentRequest): boolean;
  readContext(): Promise<PublishedTaskRoomContext | undefined>;
}

export interface SharedOriginal<B> {
  ordinal: number;
  binding: B;
  intent: SharedAgentRequest;
  inputDigest: string;
  context: SharedContextSnapshot;
}

export type SharedReservationOutcome<B> =
  | {
      kind: 'refused';
      reason:
        | 'access'
        | 'input'
        | 'capacity'
        | 'conflict'
        | 'context'
        | 'thread'
        | 'definition';
    }
  | { kind: 'unconfirmed' }
  | ({
      kind: 'reserved';
      replayed: boolean;
      state: SharedWorkState;
    } & SharedOriginal<B>);

function sameTask(a: SharedTaskIdentity, b: SharedTaskIdentity): boolean {
  return (
    a.taskId === b.taskId &&
    a.projectId === b.projectId &&
    a.taskCreatedAt === b.taskCreatedAt
  );
}

function matches(
  intent: SharedAgentRequest,
  task: SharedTaskIdentity,
  actorId: string,
): boolean {
  return (
    intent.expectedActorId === actorId &&
    intent.taskCreatedAt === task.taskCreatedAt &&
    (intent.target.kind === 'new-thread' ||
      sameTask(intent.target.thread, task)) &&
    intent.context.results.every((ref) => sameTask(ref, task))
  );
}

function bound<B extends SharedReservationBinding>(
  request: Pick<SharedReservationRequest<B>, 'validBinding'>,
  value: unknown,
  intent: SharedAgentRequest,
): value is B {
  return (
    request.validBinding(value, intent) &&
    isSharedThreadRef(value.thread) &&
    matches(intent, value.thread, value.actorId) &&
    (intent.target.kind === 'new-thread' ||
      isDeepStrictEqual(intent.target.thread, value.thread))
  );
}

function restore<B extends SharedReservationBinding>(
  request: Pick<SharedReservationRequest<B>, 'validBinding'>,
  raw: unknown,
  prior: RetainedSharedTurn<B>[],
): RetainedSharedTurn<B> | undefined {
  const ordinal = prior.length + 1;
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== 4) return;
  const row = raw as Record<string, unknown>;
  if (
    !row.original ||
    typeof row.original !== 'object' ||
    Object.keys(row.original).length !== 5 ||
    Buffer.byteLength(JSON.stringify(row.original)) > MAX_ORIGINAL_BYTES
  )
    return;
  const original = row.original as Record<string, unknown>;
  const { binding, intent, context, inputDigest } = original;
  if (
    original.ordinal !== ordinal ||
    !isSharedAgentRequest(intent) ||
    !bound(request, binding, intent) ||
    (intent.expectedDefinitionFingerprint !== undefined &&
      intent.expectedDefinitionFingerprint !== binding.definitionFingerprint) ||
    inputDigest !== digest(intent)
  )
    return;
  const captured = captureSharedTaskRoomContext(
    binding.thread,
    intent.context,
    context,
  );
  if (!captured || !isDeepStrictEqual(captured, context)) return;
  return restoreSharedTurn(
    row,
    { ordinal, binding, intent, inputDigest, context: captured },
    prior,
  );
}

function compatibleThread<B extends SharedReservationBinding>(
  turns: readonly RetainedSharedTurn<B>[],
  binding: B,
  intent: SharedAgentRequest,
) {
  return turns.every(({ original }) => {
    const previous = original.binding;
    if (!isDeepStrictEqual(previous.thread, binding.thread)) return true;
    if (intent.target.kind === 'new-thread') return false;
    return (
      previous.shareId === binding.shareId &&
      original.intent.agentId === intent.agentId &&
      original.intent.modelId === intent.modelId &&
      previous.definitionFingerprint === binding.definitionFingerprint &&
      previous.computeDigest === binding.computeDigest &&
      isDeepStrictEqual(previous.agent, binding.agent) &&
      isDeepStrictEqual(previous.compute, binding.compute)
    );
  });
}

export function restoreSharedJournal<B extends SharedReservationBinding>(
  request: Pick<SharedReservationRequest<B>, 'validBinding'>,
  rows: readonly unknown[],
): RetainedSharedTurn<B>[] | undefined {
  const turns: RetainedSharedTurn<B>[] = [];
  const identities = new Set<string>();
  for (const row of rows) {
    const item = restore(request, row, turns);
    if (!item) return;
    const { binding, intent } = item.original;
    if (!compatibleThread(turns, binding, intent)) return;
    const id = JSON.stringify([
      binding.actorId,
      binding.thread.taskId,
      intent.operationId,
    ]);
    if (identities.has(id)) return;
    identities.add(id);
    turns.push(item);
  }
  return turns;
}

/** Called under the journal mutation lock, before any mutable source is consulted. */
export async function prepareSharedReservation<
  B extends SharedReservationBinding,
>(
  request: SharedReservationRequest<B>,
  selection: Pick<SharedReservationRequest<B>, 'actorId' | 'task' | 'intent'>,
  turns: RetainedSharedTurn<B>[],
  full: boolean,
): Promise<SharedReservationOutcome<B>> {
  const { intent, task, actorId } = selection;
  if (!isSharedAgentRequest(intent) || !matches(intent, task, actorId))
    return { kind: 'refused', reason: 'input' };
  const inputDigest = digest(intent);
  const previous = turns.find(
    ({ original }) =>
      original.binding.actorId === actorId &&
      original.binding.thread.taskId === task.taskId &&
      original.intent.operationId === intent.operationId,
  );
  if (previous) {
    if (
      !sameTask(previous.original.binding.thread, task) ||
      previous.original.inputDigest !== inputDigest
    )
      return { kind: 'refused', reason: 'conflict' };
    return {
      kind: 'reserved',
      replayed: true,
      state: sharedWorkState(previous),
      ...previous.original,
    };
  }
  if (full) return { kind: 'refused', reason: 'capacity' };
  const binding = structuredClone(await request.capture());
  if (
    !bound(request, binding, intent) ||
    !sameTask(binding.thread, task) ||
    request.current(structuredClone(binding), structuredClone(intent)) !== true
  )
    return { kind: 'refused', reason: 'access' };
  if (!compatibleThread(turns, binding, intent))
    return { kind: 'refused', reason: 'thread' };
  if (intent.expectedDefinitionFingerprint !== binding.definitionFingerprint)
    return { kind: 'refused', reason: 'definition' };
  const source = structuredClone(await request.readContext());
  const context =
    source && captureSharedTaskRoomContext(task, intent.context, source);
  if (!context) return { kind: 'refused', reason: 'context' };
  const original = {
    ordinal: turns.length + 1,
    binding,
    intent,
    inputDigest,
    context,
  };
  if (Buffer.byteLength(JSON.stringify(original)) > MAX_ORIGINAL_BYTES)
    return { kind: 'refused', reason: 'capacity' };
  return { kind: 'reserved', replayed: false, state: 'waiting', ...original };
}

export function sharedReservationRow<B>(
  reservation: Extract<SharedReservationOutcome<B>, { kind: 'reserved' }>,
) {
  const {
    kind: _kind,
    replayed: _replayed,
    state: _state,
    ...original
  } = reservation;
  return {
    original,
    originalDigest: digest(original),
    inferenceSpace: INFERENCE_SPACE,
    terminalSpace: TERMINAL_SPACE,
  };
}
