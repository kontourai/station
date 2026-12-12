import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { canonicalJson } from '@kontourai/relay';
import {
  isSharedAgentRequest,
  isSharedThreadRef,
  type SharedAgentRequest,
  type SharedContextSnapshot,
  type SharedTaskIdentity,
  type SharedThreadRef,
} from '@kontourai/station-contracts/task-room-work';
import {
  captureSharedTaskRoomContext,
  type PublishedTaskRoomContext,
} from './task-room-context.js';

const MAX_ORIGINAL_BYTES = 64 * 1024;
const INFERENCE_SPACE = ' '.repeat(192 * 1024);
const TERMINAL_SPACE = ' '.repeat(4 * 1024);

export interface SharedReservationBinding {
  actorId: string;
  shareId: string;
  thread: SharedThreadRef;
  standing: object;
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

interface Original<B> {
  ordinal: number;
  binding: B;
  intent: SharedAgentRequest;
  inputDigest: string;
  context: SharedContextSnapshot;
}

export type SharedReservationOutcome<B> =
  | {
      kind: 'refused';
      reason: 'access' | 'input' | 'capacity' | 'conflict' | 'context';
    }
  | { kind: 'unconfirmed' }
  | ({ kind: 'reserved'; replayed: boolean } & Original<B>);

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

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
  request: SharedReservationRequest<B>,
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
  request: SharedReservationRequest<B>,
  raw: unknown,
  ordinal: number,
): Original<B> | undefined {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== 4) return;
  const row = raw as Record<string, unknown>;
  if (
    row.inferenceSpace !== INFERENCE_SPACE ||
    row.terminalSpace !== TERMINAL_SPACE ||
    !row.original ||
    typeof row.original !== 'object' ||
    Object.keys(row.original).length !== 5 ||
    row.originalDigest !== digest(row.original) ||
    Buffer.byteLength(JSON.stringify(row.original)) > MAX_ORIGINAL_BYTES
  )
    return;
  const original = row.original as Record<string, unknown>;
  const { binding, intent, context, inputDigest } = original;
  if (
    original.ordinal !== ordinal ||
    !isSharedAgentRequest(intent) ||
    !bound(request, binding, intent) ||
    inputDigest !== digest(intent)
  )
    return;
  const captured = captureSharedTaskRoomContext(
    binding.thread,
    intent.context,
    context,
  );
  if (!captured || !isDeepStrictEqual(captured, context)) return;
  return { ordinal, binding, intent, inputDigest, context: captured };
}

function key(actorId: string, taskId: string, operationId: string): string {
  return JSON.stringify([actorId, taskId, operationId]);
}

/** Called under the journal mutation lock, before any mutable source is consulted. */
export async function prepareSharedReservation<
  B extends SharedReservationBinding,
>(
  request: SharedReservationRequest<B>,
  selection: Pick<SharedReservationRequest<B>, 'actorId' | 'task' | 'intent'>,
  rows: readonly unknown[],
  full: boolean,
): Promise<SharedReservationOutcome<B>> {
  const { intent, task, actorId } = selection;
  if (!isSharedAgentRequest(intent) || !matches(intent, task, actorId))
    return { kind: 'refused', reason: 'input' };
  const originals = new Map<string, Original<B>>();
  for (const [index, row] of rows.entries()) {
    const item = restore(request, row, index + 1);
    if (!item) return { kind: 'unconfirmed' };
    const id = key(
      item.binding.actorId,
      item.binding.thread.taskId,
      item.intent.operationId,
    );
    if (originals.has(id)) return { kind: 'unconfirmed' };
    originals.set(id, item);
  }
  const inputDigest = digest(intent);
  const previous = originals.get(key(actorId, task.taskId, intent.operationId));
  if (previous) {
    if (
      !sameTask(previous.binding.thread, task) ||
      previous.inputDigest !== inputDigest
    )
      return { kind: 'refused', reason: 'conflict' };
    return { kind: 'reserved', replayed: true, ...previous };
  }
  if (full) return { kind: 'refused', reason: 'capacity' };
  const binding = structuredClone(await request.capture());
  if (
    !bound(request, binding, intent) ||
    !sameTask(binding.thread, task) ||
    request.current(structuredClone(binding), structuredClone(intent)) !== true
  )
    return { kind: 'refused', reason: 'access' };
  const source = structuredClone(await request.readContext());
  const context =
    source && captureSharedTaskRoomContext(task, intent.context, source);
  if (!context) return { kind: 'refused', reason: 'context' };
  const original = {
    ordinal: rows.length + 1,
    binding,
    intent,
    inputDigest,
    context,
  };
  if (Buffer.byteLength(JSON.stringify(original)) > MAX_ORIGINAL_BYTES)
    return { kind: 'refused', reason: 'capacity' };
  return { kind: 'reserved', replayed: false, ...original };
}

export function sharedReservationRow<B>(
  reservation: Extract<SharedReservationOutcome<B>, { kind: 'reserved' }>,
) {
  const { kind: _kind, replayed: _replayed, ...original } = reservation;
  return {
    original,
    originalDigest: digest(original),
    inferenceSpace: INFERENCE_SPACE,
    terminalSpace: TERMINAL_SPACE,
  };
}
