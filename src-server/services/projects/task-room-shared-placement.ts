import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { canonicalJson } from '@kontourai/relay';
import { isWellFormedUnicode } from '@kontourai/station-contracts/task-graph';
import {
  isSharedResultRef,
  isSharedWithdrawalCommand,
  type SharedAgentRequest,
  type SharedContextSnapshot,
  type SharedResultRef,
  type SharedWithdrawalCommand,
  type SharedWorkState,
} from '@kontourai/station-contracts/task-room-work';
import { z } from 'zod/v3';
import type {
  SharedOriginal,
  SharedReservationBinding,
  SharedReservationRequest,
} from './task-room-shared-reservation.js';

export const INFERENCE_SPACE = ' '.repeat(192 * 1024);
export const TERMINAL_SPACE = ' '.repeat(4 * 1024);

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const reference = z.custom<SharedResultRef>(isSharedResultRef);
const answer = z
  .object({ reference, markdown: z.string() })
  .strict()
  .refine(
    ({ reference, markdown }) =>
      isWellFormedUnicode(markdown) &&
      createHash('sha256').update(markdown).digest('hex') ===
        reference.contentDigest,
  );
const inference = z
  .object({
    history: z.array(answer).max(160),
    inferenceDigest: hash,
    dispatched: z.boolean(),
    stateDigest: hash,
  })
  .strict();
const publication = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('published'), reference }).strict(),
  z
    .object({
      kind: z.literal('no-answer'),
      reason: z.enum(['cancelled', 'failed']),
    })
    .strict(),
]);
const refusal = z
  .object({
    kind: z.literal('refused'),
    reason: z.enum(['access', 'capacity', 'unavailable', 'input']),
  })
  .strict();
const terminal = z
  .object({
    disposition: z.union([
      publication,
      refusal,
      z.object({ kind: z.literal('withdrawn') }).strict(),
    ]),
    terminalDigest: hash,
  })
  .strict();

type Inference = z.infer<typeof inference>;
type Disposition = z.infer<typeof terminal>['disposition'];
type History = SharedContextSnapshot['results'];
type Attest<B> = (binding: B, intent: SharedAgentRequest) => boolean;

export interface SharedAdvanceRequest<B extends SharedReservationBinding>
  extends Pick<SharedReservationRequest<B>, 'validBinding' | 'current'> {
  command: SharedWithdrawalCommand;
  action:
    | {
        kind: 'place';
        readPublished(
          reference: SharedResultRef,
        ): Promise<History[number] | undefined>;
      }
    | { kind: 'dispatch'; inferenceDigest: string }
    | {
        kind: 'settle';
        inferenceDigest: string;
        publication: z.infer<typeof publication>;
        authoritative: Attest<B>;
      }
    | {
        kind: 'refuse';
        reason: z.infer<typeof refusal>['reason'];
        authoritative: Attest<B>;
      }
    | { kind: 'withdraw'; actorId: string };
}

export type SharedAdvanceOutcome<B> =
  | { kind: 'waiting'; reason: 'predecessor' | 'publication' }
  | { kind: 'denied'; reason: 'access' | 'conflict' | 'input' | 'state' }
  | { kind: 'withdrawn' }
  | { kind: 'settled' }
  | { kind: 'unconfirmed' }
  | z.infer<typeof refusal>
  | ({ kind: 'prepared' } & SharedInference<B>)
  | ({ kind: 'dispatch' } & SharedInference<B>);

interface SharedInference<B> {
  original: SharedOriginal<B>;
  history: History;
  inferenceDigest: string;
}

export interface RetainedSharedTurn<B> {
  original: SharedOriginal<B>;
  originalDigest: string;
  placed?: Inference;
  disposition?: Disposition;
}

export function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function fits(value: unknown, space: string) {
  // Use the journal's real nesting and indentation, including escaped bytes.
  const bytes = (slot: unknown) =>
    Buffer.byteLength(JSON.stringify({ shared: [{ slot }] }, null, 2));
  return bytes(value) <= bytes('') + space.length;
}

function placedState(
  originalDigest: string,
  history: History,
  dispatched: boolean,
) {
  const inferenceDigest = digest({ originalDigest, history });
  return {
    history,
    inferenceDigest,
    dispatched,
    stateDigest: digest({ inferenceDigest, dispatched }),
  };
}

function terminalState(
  originalDigest: string,
  placed: Inference | undefined,
  disposition: Disposition,
) {
  return {
    disposition,
    terminalDigest: digest({
      originalDigest,
      stateDigest: placed?.stateDigest,
      disposition,
    }),
  };
}

function sameThread<B extends SharedReservationBinding>(left: B, right: B) {
  return (
    left.shareId === right.shareId &&
    isDeepStrictEqual(left.thread, right.thread)
  );
}

/** Every earlier turn of this thread must have an authoritative disposition. */
function predecessors<B extends SharedReservationBinding>(
  prior: readonly RetainedSharedTurn<B>[],
  original: SharedOriginal<B>,
) {
  const refs: SharedResultRef[] = [];
  for (const item of prior) {
    if (!sameThread(item.original.binding, original.binding)) continue;
    if (!item.disposition) return;
    if (item.disposition.kind === 'published')
      refs.push(item.disposition.reference);
  }
  return refs;
}

function publishedFor<B extends SharedReservationBinding>(
  original: SharedOriginal<B>,
  ref: SharedResultRef,
) {
  const { projectId, taskId, taskCreatedAt, conversationId, originSessionId } =
    ref;
  return isDeepStrictEqual(original.binding.thread, {
    projectId,
    taskId,
    taskCreatedAt,
    conversationId,
    originSessionId,
  });
}

export function restoreSharedTurn<B extends SharedReservationBinding>(
  row: Record<string, unknown>,
  original: SharedOriginal<B>,
  prior: readonly RetainedSharedTurn<B>[],
): RetainedSharedTurn<B> | undefined {
  const originalDigest = digest(original);
  if (row.originalDigest !== originalDigest) return;
  const turn: RetainedSharedTurn<B> = { original, originalDigest };
  const released = row.inferenceSpace === null;
  if (!released && row.inferenceSpace !== INFERENCE_SPACE) {
    const parsed = inference.safeParse(row.inferenceSpace);
    if (!parsed.success || !fits(parsed.data, INFERENCE_SPACE)) return;
    const { history, dispatched } = parsed.data;
    if (
      !isDeepStrictEqual(
        history.map((item) => item.reference),
        predecessors(prior, original),
      ) ||
      !isDeepStrictEqual(
        placedState(originalDigest, history, dispatched),
        parsed.data,
      )
    )
      return;
    turn.placed = parsed.data;
  }
  if (row.terminalSpace !== TERMINAL_SPACE) {
    const parsed = terminal.safeParse(row.terminalSpace);
    if (!parsed.success || !fits(parsed.data, TERMINAL_SPACE)) return;
    const { disposition } = parsed.data;
    if (
      !isDeepStrictEqual(
        terminalState(originalDigest, turn.placed, disposition),
        parsed.data,
      ) ||
      (disposition.kind === 'withdrawn' && turn.placed) ||
      (disposition.kind === 'refused' && turn.placed?.dispatched) ||
      ((disposition.kind === 'published' || disposition.kind === 'no-answer') &&
        !turn.placed?.dispatched) ||
      (disposition.kind === 'published' &&
        !publishedFor(original, disposition.reference))
    )
      return;
    turn.disposition = disposition;
  }
  if (released && !turn.disposition) return;
  return turn;
}

export function sharedWorkState<B>(
  turn: RetainedSharedTurn<B>,
): SharedWorkState {
  const kind = turn.disposition?.kind;
  if (kind === 'withdrawn' || kind === 'refused') return kind;
  if (
    turn.disposition?.kind === 'no-answer' &&
    turn.disposition.reason === 'cancelled'
  )
    return 'refused';
  if (kind) return 'placed';
  if (turn.placed?.dispatched) return 'unconfirmed';
  return turn.placed ? 'placing' : 'waiting';
}

export interface SharedTransition<T> {
  outcome: T;
  current?: () => boolean;
  rows?: readonly unknown[];
}

function terminalOutcome(disposition: Disposition) {
  if (disposition.kind === 'refused' || disposition.kind === 'withdrawn')
    return disposition;
  return { kind: 'settled' } as const;
}

export async function advanceSharedTurn<B extends SharedReservationBinding>(
  request: SharedAdvanceRequest<B>,
  turns: RetainedSharedTurn<B>[],
  rows: readonly unknown[],
): Promise<SharedTransition<SharedAdvanceOutcome<B>>> {
  const { command, action } = request;
  const denied = (reason: 'access' | 'conflict' | 'state' | 'input') => ({
    outcome: { kind: 'denied', reason } as const,
  });
  if (!isSharedWithdrawalCommand(command)) return denied('input');
  const turn = turns.find(
    ({ original: { binding, intent } }) =>
      binding.actorId === command.expectedActorId &&
      binding.thread.taskId === command.taskId &&
      intent.operationId === command.operationId,
  );
  if (
    !turn ||
    turn.original.binding.thread.projectId !== command.projectId ||
    turn.original.binding.thread.taskCreatedAt !== command.taskCreatedAt ||
    turn.original.inputDigest !== command.inputDigest
  )
    return denied('conflict');
  const { original, originalDigest, placed, disposition } = turn;
  const { binding, intent, ordinal } = original;
  const terminalWrite = action.kind === 'settle' || action.kind === 'refuse';
  // A receiver can attest a terminal outcome after the requester loses access.
  // This check never grants permission to return context or dispatch.
  const current = () =>
    terminalWrite
      ? action.authoritative(
          structuredClone(binding),
          structuredClone(intent),
        ) === true
      : request.current(structuredClone(binding), structuredClone(intent)) ===
        true;
  if (
    (action.kind === 'withdraw' && action.actorId !== binding.actorId) ||
    !current()
  )
    return denied('access');
  const change = (
    outcome: SharedAdvanceOutcome<B>,
    patch: Record<string, unknown>,
  ): SharedTransition<SharedAdvanceOutcome<B>> => ({
    outcome,
    current,
    rows: rows.map((row, index) =>
      index === ordinal - 1 ? { ...(row as object), ...patch } : row,
    ),
  });
  const finish = (
    next: Disposition,
  ): SharedTransition<SharedAdvanceOutcome<B>> => {
    const terminalSpace = terminalState(originalDigest, placed, next);
    if (!fits(terminalSpace, TERMINAL_SPACE)) return denied('input');
    return change(terminalOutcome(next), {
      terminalSpace,
      ...(placed ? {} : { inferenceSpace: null }),
    });
  };
  if (action.kind === 'settle' || action.kind === 'dispatch') {
    if (!placed || action.inferenceDigest !== placed.inferenceDigest)
      return denied('conflict');
  }
  if (disposition) {
    if (
      (action.kind === 'settle' &&
        !isDeepStrictEqual(action.publication, disposition)) ||
      (action.kind === 'refuse' &&
        (disposition.kind !== 'refused' ||
          action.reason !== disposition.reason)) ||
      (action.kind === 'withdraw' && disposition.kind !== 'withdrawn')
    )
      return denied('conflict');
    return { outcome: terminalOutcome(disposition), current };
  }
  if (action.kind === 'withdraw')
    return placed ? denied('state') : finish({ kind: 'withdrawn' });
  if (action.kind === 'refuse') {
    if (placed?.dispatched) return denied('state');
    const parsed = refusal.safeParse({
      kind: 'refused',
      reason: action.reason,
    });
    return parsed.success ? finish(parsed.data) : denied('input');
  }
  if (action.kind === 'settle') {
    if (!placed?.dispatched) return denied('state');
    const parsed = publication.safeParse(action.publication);
    if (
      !parsed.success ||
      (parsed.data.kind === 'published' &&
        !publishedFor(original, parsed.data.reference))
    )
      return denied('input');
    return finish(parsed.data);
  }
  if (placed?.dispatched) return { outcome: { kind: 'unconfirmed' } };
  if (action.kind === 'dispatch' && placed) {
    const { history, inferenceDigest } = placed;
    return change(
      { kind: 'dispatch', original, history, inferenceDigest },
      { inferenceSpace: placedState(originalDigest, history, true) },
    );
  }
  if (action.kind !== 'place') return denied('input');
  if (placed)
    return {
      outcome: {
        kind: 'prepared',
        original,
        history: placed.history,
        inferenceDigest: placed.inferenceDigest,
      },
      current,
    };
  const refs = predecessors(turns.slice(0, ordinal - 1), original);
  if (!refs) return { outcome: { kind: 'waiting', reason: 'predecessor' } };
  const history: History[number][] = [];
  if (refs.length > 160) return finish({ kind: 'refused', reason: 'capacity' });
  for (const ref of refs) {
    const parsed = answer.safeParse(
      structuredClone(await action.readPublished(structuredClone(ref))),
    );
    if (!current()) return denied('access');
    if (!parsed.success || !isDeepStrictEqual(ref, parsed.data.reference))
      return { outcome: { kind: 'waiting', reason: 'publication' } };
    history.push(parsed.data);
  }
  const inferenceSpace = placedState(originalDigest, history, false);
  if (!fits(inferenceSpace, INFERENCE_SPACE))
    return finish({ kind: 'refused', reason: 'capacity' });
  return change(
    {
      kind: 'prepared',
      original,
      history,
      inferenceDigest: inferenceSpace.inferenceDigest,
    },
    { inferenceSpace },
  );
}
