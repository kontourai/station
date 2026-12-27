import { boundedText, isRecord, onlyKeys } from './contract-validation.js';
import {
  isWellFormedUnicode,
  type TaskGateEvaluationReferenceInput,
} from './task-graph.js';
import type { TaskMemoryAuthor } from './task-memory.js';
import { findTwoMatches, matchesAt } from './task-review-matcher.js';
import type { SharedResultRef } from './task-room-work.js';

export { taskPlan } from './task-plan.js';

export const TASK_REVIEW_VERSION = 'station.task-review/v1' as const;

/** Every bound is a refusal, never truncation or eviction. Text uses UTF-16 code units. */
export const TASK_REVIEW_LIMITS = Object.freeze({
  threadsPerTask: 500,
  eventsPerThread: 200,
  capturesPerTask: 200,
  captureHomeBytes: 512 * 1024 * 1024,
  captureBytes: 16 * 1024 * 1024,
  captureDimension: 32768,
  artifactIdChars: 512,
  artifactRevisionChars: 256,
  authorIdChars: 256,
  anchorJsonChars: 4096,
  quoteChars: 2000,
  bodyChars: 4000,
  reasonChars: 500,
  evidenceJsonChars: 4096,
  pageUrlChars: 2048,
  labelChars: 120,
  documentChars: 1024 * 1024,
});

/** Normalize before creating offsets, selecting block lines, or relocating. Quotes must already use LF. */
export function normalizeTaskReviewText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export function safeInteger(value: unknown, min: number): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min
  );
}

function finiteNumber(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min;
}

/** Strict object parser; refuses extra keys, invalid geometry and max+1, without coercion. */
export function parseTaskReviewAnchor(value: unknown): TaskReviewAnchor | null {
  if (!isRecord(value)) return null;
  let anchor: TaskReviewAnchor;
  switch (value.kind) {
    case 'text-quote': {
      if (
        !onlyKeys(value, [
          'kind',
          'start',
          'end',
          'exact',
          'prefix',
          'suffix',
        ]) ||
        !safeInteger(value.start, 0) ||
        !safeInteger(value.end, 1) ||
        !boundedText(value.exact, TASK_REVIEW_LIMITS.quoteChars) ||
        value.end - value.start !== value.exact.length ||
        !boundedText(value.prefix, TASK_REVIEW_LIMITS.anchorJsonChars, 0) ||
        !boundedText(value.suffix, TASK_REVIEW_LIMITS.anchorJsonChars, 0) ||
        /\r/.test(value.exact + value.prefix + value.suffix)
      )
        return null;
      anchor = {
        kind: 'text-quote',
        start: value.start,
        end: value.end,
        exact: value.exact,
        prefix: value.prefix,
        suffix: value.suffix,
      };
      break;
    }
    case 'block': {
      if (
        !onlyKeys(value, ['kind', 'startLine', 'endLine']) ||
        !safeInteger(value.startLine, 1) ||
        !safeInteger(value.endLine, value.startLine)
      )
        return null;
      anchor = {
        kind: 'block',
        startLine: value.startLine,
        endLine: value.endLine,
      };
      break;
    }
    case 'region': {
      if (
        !onlyKeys(value, ['kind', 'x', 'y', 'w', 'h']) ||
        !finiteNumber(value.x, 0) ||
        !finiteNumber(value.y, 0) ||
        !finiteNumber(value.w, 0) ||
        value.w === 0 ||
        !finiteNumber(value.h, 0) ||
        value.h === 0 ||
        value.x + value.w > 1 ||
        value.y + value.h > 1
      )
        return null;
      anchor = {
        kind: 'region',
        x: value.x,
        y: value.y,
        w: value.w,
        h: value.h,
      };
      break;
    }
    case 'whole': {
      if (!onlyKeys(value, ['kind'])) return null;
      anchor = { kind: 'whole' };
      break;
    }
    default:
      return null;
  }
  return JSON.stringify(anchor).length <= TASK_REVIEW_LIMITS.anchorJsonChars
    ? anchor
    : null;
}

export function identity(value: unknown): value is string {
  return boundedText(value, TASK_REVIEW_LIMITS.artifactIdChars);
}

export function parseTaskReviewReplyRequest(
  value: unknown,
): TaskReviewReplyRequest | null {
  return isRecord(value) &&
    onlyKeys(value, ['body', 'operationId']) &&
    boundedText(value.body, TASK_REVIEW_LIMITS.bodyChars) &&
    identity(value.operationId)
    ? { body: value.body, operationId: value.operationId }
    : null;
}
export function parseTaskReviewResolveRequest(
  value: unknown,
): TaskReviewResolveRequest | null {
  if (
    !isRecord(value) ||
    !onlyKeys(value, ['reason', 'operationId']) ||
    !identity(value.operationId) ||
    (value.reason !== undefined &&
      !boundedText(value.reason, TASK_REVIEW_LIMITS.reasonChars))
  )
    return null;
  return {
    operationId: value.operationId,
    ...(value.reason !== undefined ? { reason: value.reason } : {}),
  };
}
export function parseTaskReviewReopenRequest(
  value: unknown,
): TaskReviewReopenRequest | null {
  return parseTaskReviewResolveRequest(value);
}
export function parseSharedAnswerReviewCreate(
  value: unknown,
): SharedAnswerReviewCreate | null {
  if (!isRecord(value) || !onlyKeys(value, ['anchor', 'body', 'operationId']))
    return null;
  const anchor = parseTaskReviewAnchor(value.anchor);
  const reply = parseTaskReviewReplyRequest({
    body: value.body,
    operationId: value.operationId,
  });
  return reply && (anchor?.kind === 'whole' || anchor?.kind === 'text-quote')
    ? { ...reply, anchor }
    : null;
}

export function parseSharedAnswerReviewAppend(
  value: unknown,
): SharedAnswerReviewAppend | null {
  if (!isRecord(value)) return null;
  const { kind, ...payload } = value;
  if (kind === 'reply') {
    const reply = parseTaskReviewReplyRequest(payload);
    return reply ? { kind, ...reply } : null;
  }
  if (kind === 'resolved') {
    const resolved = parseTaskReviewResolveRequest(payload);
    return resolved?.reason
      ? { kind, operationId: resolved.operationId, reason: resolved.reason }
      : null;
  }
  if (kind === 'reopened') {
    const reopened = parseTaskReviewReopenRequest(payload);
    return reopened ? { kind, ...reopened } : null;
  }
  return null;
}

export type TaskDeviceRecordingJob =
  | { id: string; state: 'starting' | 'recording' | 'stopping' }
  | { id: string; state: 'cancelled' }
  | {
      id: string;
      state: 'completed';
      result: { walkthroughId: string; commit: string };
    }
  | { id: string; state: 'failed'; code: string };

export function parseTaskDeviceRecordingJob(
  value: unknown,
): TaskDeviceRecordingJob | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value.id,
    )
  )
    return null;
  if (
    (value.state === 'starting' ||
      value.state === 'recording' ||
      value.state === 'stopping' ||
      value.state === 'cancelled') &&
    onlyKeys(value, ['id', 'state'])
  )
    return { id: value.id, state: value.state };
  if (
    value.state === 'failed' &&
    onlyKeys(value, ['id', 'state', 'code']) &&
    typeof value.code === 'string' &&
    /^[a-z0-9_-]{1,80}$/.test(value.code)
  )
    return { id: value.id, state: value.state, code: value.code };
  if (
    value.state === 'completed' &&
    onlyKeys(value, ['id', 'state', 'result']) &&
    isRecord(value.result) &&
    onlyKeys(value.result, ['walkthroughId', 'commit']) &&
    typeof value.result.walkthroughId === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(value.result.walkthroughId) &&
    typeof value.result.commit === 'string' &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value.result.commit)
  )
    return {
      id: value.id,
      state: value.state,
      result: {
        walkthroughId: value.result.walkthroughId,
        commit: value.result.commit,
      },
    };
  return null;
}

export type TaskReviewArtifactKind =
  | 'plan'
  | 'summary'
  | 'output'
  | 'answer'
  | 'capture';

export type TaskReviewRevision = string | number;

export type TaskReviewArtifactRef = { readonly digest: `sha256:${string}` } & (
  | {
      readonly kind: 'plan' | 'output' | 'capture';
      readonly id: string;
      readonly revision: string;
    }
  | {
      readonly kind: 'summary';
      readonly id: 'summary';
      readonly revision: number;
    }
  | {
      readonly kind: 'answer';
      readonly sessionId: string;
      readonly turnId: string;
      readonly revision: string;
    }
);

export type TaskReviewAnchor =
  | {
      readonly kind: 'text-quote';
      /** Zero-based, half-open UTF-16 offsets after CRLF and CR are normalized to LF. */
      readonly start: number;
      readonly end: number;
      readonly exact: string;
      readonly prefix: string;
      readonly suffix: string;
    }
  | {
      readonly kind: 'block';
      readonly startLine: number;
      readonly endLine: number;
    }
  | {
      readonly kind: 'region';
      /** Normalized rectangle wholly inside the capture, with positive area. */
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    }
  | { readonly kind: 'whole' };

export type TaskReviewAuthor = TaskMemoryAuthor;
export type TaskReviewBaseThreadState =
  | 'open'
  | 'sent'
  | 'agent-replied'
  | 'resolved';
/** Outdated is a read-time overlay; it is never an event or stored state. */
export type TaskReviewThreadState = TaskReviewBaseThreadState | 'outdated';
export type TaskReviewOutdated = boolean | 'unknown';
export type TaskReviewFilter = 'open' | 'outdated' | 'resolved';

/** Caller claims. Verification fields can only be supplied by the server. */
export interface TaskReviewEvidenceInput {
  /** Nonzero 40-hex or 64-hex object ID, parsed to lowercase; existence/type remain server-verified. */
  readonly commit?: string;
  readonly gateRefs?: readonly TaskGateEvaluationReferenceInput['ref'][];
  readonly receiptRefs?: readonly string[];
  readonly captureId?: string;
}

export interface TaskReviewEvidence extends TaskReviewEvidenceInput {
  /** True only after git cat-file verifies this commit in the Task workspace. */
  readonly commitVerified: boolean;
  /**
   * True only when every supplied gate ref resolves to a passing evaluation
   * through the gate owner. Otherwise all gate chips say "claimed". Receipt
   * refs are always claims; a ref's existence is not a passing verdict.
   */
  readonly gateVerified: boolean;
}

interface TaskReviewEventIdentity {
  readonly threadId: string;
  readonly ordinal: number;
  readonly operationId: string;
  readonly createdAt: string;
}

export type TaskReviewEvent = TaskReviewEventIdentity &
  (
    | {
        readonly kind: 'comment' | 'reply';
        readonly author: Extract<TaskReviewAuthor, { kind: 'person' }>;
        readonly body: string;
      }
    | {
        readonly kind: 'agent-reply';
        readonly deliveryKey: string;
        readonly author: Extract<TaskReviewAuthor, { kind: 'session' }>;
        readonly body: string;
        readonly evidence?: TaskReviewEvidence;
      }
    | {
        readonly kind: 'sent';
        readonly author: Extract<TaskReviewAuthor, { kind: 'person' }>;
        readonly deliveryKey: string;
      }
    | {
        readonly kind: 'send-failed';
        readonly deliveryKey: string;
        readonly author: TaskReviewAuthor;
        readonly reason: string;
      }
    | {
        readonly kind: 'resolved';
        readonly author: TaskReviewAuthor;
        readonly reason: string;
      }
    | {
        readonly kind: 'reopened';
        readonly author: Extract<TaskReviewAuthor, { kind: 'person' }>;
        readonly reason?: string;
      }
  );

/** Durable thread and ordered append-only events, scoped to one Task incarnation. */
export interface TaskReviewThread {
  readonly threadId: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly taskCreatedAt: string;
  readonly ordinal: number;
  readonly artifact: TaskReviewArtifactRef;
  readonly anchor: TaskReviewAnchor;
  /** Retained text for block/whole anchors and for displaying an outdated quote. */
  readonly quote?: string;
  readonly author: TaskReviewAuthor;
  readonly operationId: string;
  readonly createdAt: string;
  readonly events: readonly TaskReviewEvent[];
}

/** The turn a sent comment was given to, by whichever Agent was lead then. */
export interface TaskReviewLeadTurn {
  readonly agentName: string;
  readonly sessionId: string;
  readonly turnId: string;
  /** `stopped` covers a turn that was stopped, cancelled or failed. */
  readonly state: 'working' | 'finished' | 'stopped';
}

export interface TaskReviewThreadView extends TaskReviewThread {
  readonly baseState: TaskReviewBaseThreadState;
  readonly state: TaskReviewThreadState;
  readonly outdated: TaskReviewOutdated;
  /** Revision changes are shown separately from Outdated. */
  readonly currentRevision?: TaskReviewRevision;
  readonly deliveryStatus?: 'confirmed' | 'unconfirmed';
  readonly deliveryKey?: string;
  /** While `sent`, once the lead has it; absent for a reader who may not open that chat. */
  readonly leadTurn?: TaskReviewLeadTurn;
  /** Person replies after the last send remain unsent until another sent event. */
  readonly pendingFollowUp: boolean;
}

export interface TaskCapture {
  readonly captureId: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly taskCreatedAt: string;
  readonly sourceKind: 'browser' | 'device';
  readonly sourceSessionId: string;
  /** Capped, sanitized URL; never a blob path. */
  readonly pageUrl?: string;
  /** Full lowercase 40-character commit SHA from a clean workspace. */
  readonly commit: string;
  readonly mediaType: 'image/png' | 'image/jpeg';
  readonly byteLength: number;
  readonly digest: `sha256:${string}`;
  readonly width?: number;
  readonly height?: number;
  readonly label?: string;
  readonly author: TaskReviewAuthor;
  readonly operationId: string;
  readonly createdAt: string;
}

export interface TaskReviewCounts {
  /** Unresolved, non-outdated threads, including sent, agent-replied and unknown freshness. */
  readonly open: number;
  readonly outdated: number;
  readonly resolved: number;
}

export type TaskReviewItem = {
  readonly kind: TaskReviewArtifactKind;
  readonly id: string;
  readonly label: string;
  readonly counts: TaskReviewCounts;
} & (
  | {
      readonly status: 'available';
      readonly artifact: TaskReviewArtifactRef;
      readonly text?: string;
      readonly capture?: TaskCapture;
      /** Save ordinals for the current Plan and returned threads' anchored revisions. */
      readonly revisionOrdinals?: Readonly<Record<string, number>>;
    }
  | { readonly status: 'unavailable' }
);

/** Maximum UTF-16 code units in a list opening-comment preview. */
export const TASK_REVIEW_OPENING_PREVIEW_CHARS = 500;

/** List entries omit full history; expand a card through the thread-detail route. */
export type TaskReviewThreadSummary =
  | (Omit<TaskReviewThreadView, 'events'> & {
      readonly status: 'available';
      readonly eventCount: number;
      /** Opening comment with body capped at TASK_REVIEW_OPENING_PREVIEW_CHARS. */
      readonly openingEvent: Extract<
        TaskReviewEvent,
        { kind: 'comment' | 'reply' }
      > & { readonly kind: 'comment' };
      readonly lastDeliveryEvent?: Extract<
        TaskReviewEvent,
        { kind: 'sent' | 'send-failed' | 'agent-reply' }
      >;
      readonly lastEvent: TaskReviewEvent;
    })
  | {
      readonly status: 'unavailable';
      readonly state: 'unavailable';
      readonly artifact?: TaskReviewArtifactRef;
      readonly threadId: string;
      readonly ordinal: number;
      readonly eventCount: number;
    };

/** Bounded event preview without a trailing partial surrogate pair. */
export function previewTaskReviewEvent<T extends TaskReviewEvent>(event: T): T {
  return 'body' in event
    ? {
        ...event,
        body: event.body
          .slice(0, TASK_REVIEW_OPENING_PREVIEW_CHARS)
          .replace(/[\uD800-\uDBFF]$/, ''),
      }
    : event;
}

/** Project a detail view into the bounded thread-list payload. */
export function summarizeThreadView({
  events,
  ...view
}: TaskReviewThreadView): Extract<
  TaskReviewThreadSummary,
  { status: 'available' }
> {
  const openingEvent = events[0];
  if (openingEvent?.kind !== 'comment')
    throw new TypeError('Missing opening comment');
  const lastDeliveryEvent = [...events]
    .reverse()
    .find(
      (event) =>
        event.kind === 'sent' ||
        event.kind === 'send-failed' ||
        event.kind === 'agent-reply',
    );
  return {
    ...view,
    status: 'available',
    eventCount: events.length,
    openingEvent: previewTaskReviewEvent({ ...openingEvent, kind: 'comment' }),
    lastDeliveryEvent: lastDeliveryEvent
      ? previewTaskReviewEvent(lastDeliveryEvent)
      : undefined,
    lastEvent: previewTaskReviewEvent(events[events.length - 1]),
  };
}

export interface TaskReviewAuthorIdentity {
  readonly author: TaskReviewAuthor;
  readonly name: string;
  readonly startedBy?: { readonly name: string };
}

/** The live lead Agent, and whether its answer can appear in the comment. */
export interface TaskReviewLead {
  readonly agentName: string;
  /** False: it receives comments, but its answer appears only in its chat. */
  readonly canReply: boolean;
}

export interface TaskReviewView {
  readonly version: typeof TASK_REVIEW_VERSION;
  readonly taskId: string;
  readonly taskCreatedAt: string;
  readonly items: readonly TaskReviewItem[];
  readonly threads: readonly TaskReviewThreadSummary[];
  readonly authors?: readonly TaskReviewAuthorIdentity[];
  /** Absent with no live lead, or for a reader who may not open its chat. */
  readonly lead?: TaskReviewLead;
  /** Absent on legacy projections; action admission remains server-owned. */
  readonly capabilities?: TaskReviewCapabilities;
  /** Unfiltered counts, even when the request selects one state. */
  readonly counts: TaskReviewCounts;
  readonly limits: typeof TASK_REVIEW_LIMITS;
}

export interface TaskReviewCapabilities {
  readonly view: boolean;
  readonly comment: boolean;
  readonly send: boolean;
}

/** Multiplayer list producers must supply the admitted person's capabilities. */
export interface TaskReviewListProjection extends TaskReviewView {
  readonly capabilities: TaskReviewCapabilities;
}

export type TaskReviewRefusalCode =
  | 'invalid-request'
  | 'invalid-event'
  | 'invalid-transition'
  | 'not-found'
  | 'forbidden'
  | 'unavailable'
  | 'no_task_binding'
  | 'no-live-agent'
  | 'sender-not-task-owner'
  | 'message-too-large'
  | 'anchor-mismatch'
  | 'artifact-unavailable'
  | 'operation-conflict'
  | 'thread-limit'
  | 'event-limit'
  | 'capture-limit'
  | 'capture-home-limit'
  | 'workspace-changed'
  | 'workspace-unobservable'
  | 'screenshot-too-large'
  | 'capture-unavailable'
  | 'capture-corrupt'
  | 'send-failed';

export interface TaskReviewFailure {
  readonly success: false;
  readonly code: TaskReviewRefusalCode;
  readonly error: string;
}
export type TaskReviewResponse<T> =
  | { readonly success: true; readonly data: T }
  | TaskReviewFailure;

/** GET /api/tasks/:taskId/review. Open includes sent/agent-replied, excludes outdated/resolved. */
export interface TaskReviewListRequest {
  readonly state?: TaskReviewFilter;
}
export type TaskReviewListResponse = TaskReviewResponse<TaskReviewView>;

/** Member comments are scoped by the server to one immutable published answer. */
export type SharedAnswerReviewAnchor = Extract<
  TaskReviewAnchor,
  { kind: 'text-quote' | 'whole' }
>;
export type SharedAnswerReviewCreate = TaskReviewReplyRequest & {
  readonly anchor: SharedAnswerReviewAnchor;
};
export type SharedAnswerReviewAppend =
  | ({ readonly kind: 'reply' } & TaskReviewReplyRequest)
  | ({ readonly kind: 'resolved' } & Required<TaskReviewResolveRequest>)
  | ({ readonly kind: 'reopened' } & TaskReviewReopenRequest);
export type SharedAnswerReviewEvent = {
  readonly actorId: string;
  readonly createdAt: string;
} & (
  | { readonly kind: 'comment' | 'reply'; readonly body: string }
  | { readonly kind: 'resolved'; readonly reason: string }
  | { readonly kind: 'reopened'; readonly reason?: string }
);
export interface SharedAnswerReviewThread {
  /** Derived from published turns only. Never part of the member event log. */
  readonly agentReplies?: readonly {
    readonly reference: SharedResultRef;
    readonly agentId: string;
    readonly requesterId: string;
    readonly ordinals: readonly number[];
  }[];
  readonly threadId: string;
  readonly anchor: SharedAnswerReviewAnchor;
  readonly state: 'open' | 'resolved';
  readonly events: readonly SharedAnswerReviewEvent[];
}

/** All mutation operation ids are client-issued and stable across retries. */
export interface TaskReviewCreateThreadRequest {
  readonly artifact: TaskReviewArtifactRef;
  readonly anchor: TaskReviewAnchor;
  readonly quote?: string;
  readonly body: string;
  readonly operationId: string;
}
export type TaskReviewCreateThreadResponse = TaskReviewResponse<{
  readonly thread: TaskReviewThreadView;
}>;

/** POST /api/tasks/:taskId/review/threads/:threadId/replies. */
export interface TaskReviewReplyRequest {
  readonly body: string;
  readonly operationId: string;
}
export type TaskReviewReplyResponse = TaskReviewResponse<{
  readonly thread: TaskReviewThreadView;
}>;

/** POST .../threads/:threadId/resolve. The server records a default reason if omitted. */
export interface TaskReviewResolveRequest {
  readonly reason?: string;
  readonly operationId: string;
}
export type TaskReviewResolveResponse = TaskReviewResponse<{
  readonly thread: TaskReviewThreadView;
}>;

/** POST .../threads/:threadId/reopen; person-only. */
export interface TaskReviewReopenRequest {
  readonly reason?: string;
  readonly operationId: string;
}
export type TaskReviewReopenResponse = TaskReviewResponse<{
  readonly thread: TaskReviewThreadView;
}>;

/** POST /api/tasks/:taskId/review/send; nonempty, unique thread ids from this incarnation. */
export interface TaskReviewSendRequest {
  readonly mode: 'send' | 'send-and-resolve';
  readonly threadIds: readonly string[];
  readonly operationId: string;
}
export type TaskReviewSendResponse = TaskReviewResponse<{
  readonly deliveryKey: string;
  readonly status: 'queued' | 'unconfirmed' | 'failed';
  readonly threads: readonly TaskReviewThreadView[];
  readonly reason?: string;
}>;

/** POST /api/tasks/:taskId/review/captures. */
export interface TaskReviewCreateCaptureRequest {
  readonly sourceKind: TaskCapture['sourceKind'];
  readonly sourceSessionId: string;
  readonly label?: string;
  readonly operationId: string;
}
export type TaskReviewCreateCaptureResponse = TaskReviewResponse<{
  readonly capture: TaskCapture;
}>;

/** GET /api/tasks/:taskId/review/captures/:captureId/content. */
export interface TaskReviewCaptureContentRequest {
  readonly captureId: string;
}
/** Success is raw image bytes with this Content-Type, never a JSON envelope or local path. */
export type TaskReviewCaptureContentResponse =
  | {
      readonly mediaType: TaskCapture['mediaType'];
      readonly bytes: Uint8Array;
    }
  | TaskReviewFailure;

/** GET /api/orchestration/station-control/task-threads; Task comes from caller binding. */
export interface TaskThreadListRequest {
  readonly state?: TaskReviewFilter;
}
export type TaskThreadListResponse = TaskReviewResponse<{
  readonly taskId: string;
  readonly taskCreatedAt: string;
  readonly threads: readonly TaskReviewThreadView[];
  readonly counts: TaskReviewCounts;
  /** Corrupt entries omitted from threads and state counts, independent of the state filter. */
  readonly unavailableThreadCount: number;
}>;

/** POST /api/orchestration/station-control/task-thread-reply. */
export interface TaskThreadReplyRequest {
  readonly threadId: string;
  readonly deliveryKey: string;
  readonly body: string;
  readonly evidence?: TaskReviewEvidenceInput;
  readonly operationId: string;
}
export type TaskThreadReplyResponse = TaskReviewResponse<{
  readonly thread: TaskReviewThreadView;
}>;

/** POST /api/orchestration/station-control/task-thread-resolve; never changes Task status. */
export interface TaskThreadResolveRequest {
  readonly threadId: string;
  readonly reason: string;
  readonly operationId: string;
}
export type TaskThreadResolveResponse = TaskReviewResponse<{
  readonly thread: TaskReviewThreadView;
}>;

function parseAuthor(value: unknown): TaskReviewAuthor | null {
  if (!isRecord(value)) return null;
  if (
    value.kind === 'person' &&
    onlyKeys(value, ['kind', 'principalId']) &&
    boundedText(value.principalId, TASK_REVIEW_LIMITS.authorIdChars)
  )
    return { kind: 'person', principalId: value.principalId };
  if (
    value.kind === 'session' &&
    onlyKeys(value, ['kind', 'sessionId']) &&
    boundedText(value.sessionId, TASK_REVIEW_LIMITS.authorIdChars)
  )
    return { kind: 'session', sessionId: value.sessionId };
  return null;
}

/** Retained block/whole quote. Absence is optional at the owning DTO. */
export function parseTaskReviewQuote(value: unknown): string | null {
  return boundedText(value, TASK_REVIEW_LIMITS.quoteChars) &&
    !value.includes('\r')
    ? value
    : null;
}

export function parseTaskReviewArtifactRef(
  value: unknown,
): TaskReviewArtifactRef | null {
  if (
    !isRecord(value) ||
    typeof value.digest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(value.digest)
  )
    return null;
  const digest: `sha256:${string}` = `sha256:${value.digest.slice(7)}`;
  if (value.kind === 'answer') {
    if (
      !onlyKeys(value, ['kind', 'sessionId', 'turnId', 'revision', 'digest']) ||
      !identity(value.sessionId) ||
      !identity(value.turnId) ||
      !boundedText(value.revision, TASK_REVIEW_LIMITS.artifactRevisionChars)
    )
      return null;
    return {
      kind: 'answer',
      sessionId: value.sessionId,
      turnId: value.turnId,
      revision: value.revision,
      digest,
    };
  }
  if (
    !onlyKeys(value, ['kind', 'id', 'revision', 'digest']) ||
    !identity(value.id)
  )
    return null;
  if (value.kind === 'summary')
    return value.id === 'summary' && safeInteger(value.revision, 1)
      ? { kind: 'summary', id: 'summary', revision: value.revision, digest }
      : null;
  if (
    (value.kind === 'plan' ||
      value.kind === 'output' ||
      value.kind === 'capture') &&
    boundedText(value.revision, TASK_REVIEW_LIMITS.artifactRevisionChars) &&
    (value.kind !== 'capture' ||
      (/^[a-f0-9]{40}$/.test(value.revision) && !/^0+$/.test(value.revision)))
  )
    return { kind: value.kind, id: value.id, revision: value.revision, digest };
  return null;
}

/** Captures accept whole or region anchors; text artifacts accept whole, block or text-quote. */
export function checkAnchorForArtifact(
  kind: TaskReviewArtifactKind,
  anchor: TaskReviewAnchor,
): boolean {
  if (!parseTaskReviewAnchor(anchor)) return false;
  return kind === 'capture'
    ? anchor.kind === 'region' || anchor.kind === 'whole'
    : anchor.kind !== 'region';
}

export function parseTaskReviewEvidenceInput(
  value: unknown,
): TaskReviewEvidenceInput | null {
  if (
    !isRecord(value) ||
    !onlyKeys(value, ['commit', 'gateRefs', 'receiptRefs', 'captureId'])
  )
    return null;
  if (
    value.commit !== undefined &&
    (typeof value.commit !== 'string' ||
      !/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(value.commit) ||
      /^0+$/.test(value.commit))
  )
    return null;
  if (value.captureId !== undefined && !identity(value.captureId)) return null;
  const gateRefs: TaskGateEvaluationReferenceInput['ref'][] = [];
  if (value.gateRefs !== undefined) {
    if (
      !Array.isArray(value.gateRefs) ||
      value.gateRefs.length > TASK_REVIEW_LIMITS.eventsPerThread
    )
      return null;
    for (const ref of value.gateRefs) {
      if (
        !isRecord(ref) ||
        !onlyKeys(ref, ['runId', 'gateId', 'evaluationId']) ||
        !identity(ref.runId) ||
        !identity(ref.gateId) ||
        !identity(ref.evaluationId)
      )
        return null;
      gateRefs.push({
        runId: ref.runId,
        gateId: ref.gateId,
        evaluationId: ref.evaluationId,
      });
    }
  }
  const receiptRefs: string[] = [];
  if (value.receiptRefs !== undefined) {
    if (
      !Array.isArray(value.receiptRefs) ||
      value.receiptRefs.length > TASK_REVIEW_LIMITS.eventsPerThread
    )
      return null;
    for (const ref of value.receiptRefs) {
      if (!identity(ref)) return null;
      receiptRefs.push(ref);
    }
  }
  const evidence = {
    ...(typeof value.commit === 'string'
      ? { commit: value.commit.toLowerCase() }
      : {}),
    ...(value.captureId !== undefined ? { captureId: value.captureId } : {}),
    ...(value.gateRefs !== undefined ? { gateRefs } : {}),
    ...(value.receiptRefs !== undefined ? { receiptRefs } : {}),
  };
  return JSON.stringify(evidence).length <= TASK_REVIEW_LIMITS.evidenceJsonChars
    ? evidence
    : null;
}

function parseEvidence(value: unknown): TaskReviewEvidence | null {
  if (
    !isRecord(value) ||
    !onlyKeys(value, [
      'commit',
      'gateRefs',
      'receiptRefs',
      'captureId',
      'commitVerified',
      'gateVerified',
    ]) ||
    typeof value.commitVerified !== 'boolean' ||
    typeof value.gateVerified !== 'boolean'
  )
    return null;
  const { commitVerified, gateVerified, ...claims } = value;
  const input = parseTaskReviewEvidenceInput(claims);
  if (!input) return null;
  const evidence = { ...input, commitVerified, gateVerified };
  return JSON.stringify(evidence).length <= TASK_REVIEW_LIMITS.evidenceJsonChars
    ? evidence
    : null;
}

/** Validates stored event shape and its expected one-based position, without granting authority. */
export function parseTaskReviewEvent(
  value: unknown,
  ordinal: number,
): TaskReviewEvent | null {
  if (
    !isRecord(value) ||
    !safeInteger(ordinal, 1) ||
    ordinal > TASK_REVIEW_LIMITS.eventsPerThread ||
    value.ordinal !== ordinal ||
    !identity(value.threadId) ||
    !identity(value.operationId) ||
    !boundedText(value.createdAt, TASK_REVIEW_LIMITS.artifactRevisionChars)
  )
    return null;
  const author = parseAuthor(value.author);
  if (!author) return null;
  const base = {
    threadId: value.threadId,
    ordinal,
    operationId: value.operationId,
    createdAt: value.createdAt,
  };
  const keys = [
    'kind',
    'threadId',
    'ordinal',
    'operationId',
    'createdAt',
    'author',
  ];
  switch (value.kind) {
    case 'comment':
    case 'reply':
      if (
        !onlyKeys(value, [...keys, 'body']) ||
        author.kind !== 'person' ||
        (value.kind === 'comment' ? ordinal !== 1 : ordinal === 1) ||
        !boundedText(value.body, TASK_REVIEW_LIMITS.bodyChars)
      )
        return null;
      return { ...base, kind: value.kind, author, body: value.body };
    case 'agent-reply': {
      if (
        !onlyKeys(value, [...keys, 'body', 'evidence', 'deliveryKey']) ||
        !identity(value.deliveryKey) ||
        ordinal === 1 ||
        author.kind !== 'session' ||
        !boundedText(value.body, TASK_REVIEW_LIMITS.bodyChars)
      )
        return null;
      const evidence =
        value.evidence === undefined
          ? undefined
          : parseEvidence(value.evidence);
      return evidence === null
        ? null
        : {
            ...base,
            kind: 'agent-reply',
            deliveryKey: value.deliveryKey,
            author,
            body: value.body,
            ...(evidence ? { evidence } : {}),
          };
    }
    case 'sent':
      return onlyKeys(value, [...keys, 'deliveryKey']) &&
        ordinal > 1 &&
        author.kind === 'person' &&
        identity(value.deliveryKey)
        ? { ...base, kind: 'sent', author, deliveryKey: value.deliveryKey }
        : null;
    case 'send-failed':
      return onlyKeys(value, [...keys, 'reason', 'deliveryKey']) &&
        ordinal > 1 &&
        identity(value.deliveryKey) &&
        boundedText(value.reason, TASK_REVIEW_LIMITS.reasonChars)
        ? {
            ...base,
            kind: 'send-failed',
            author,
            reason: value.reason,
            deliveryKey: value.deliveryKey,
          }
        : null;
    case 'resolved':
      return onlyKeys(value, [...keys, 'reason']) &&
        ordinal > 1 &&
        boundedText(value.reason, TASK_REVIEW_LIMITS.reasonChars)
        ? { ...base, kind: value.kind, author, reason: value.reason }
        : null;
    case 'reopened':
      if (
        !onlyKeys(value, [...keys, 'reason']) ||
        ordinal === 1 ||
        author.kind !== 'person' ||
        (value.reason !== undefined &&
          !boundedText(value.reason, TASK_REVIEW_LIMITS.reasonChars))
      )
        return null;
      return {
        ...base,
        kind: 'reopened',
        author,
        ...(value.reason !== undefined ? { reason: value.reason } : {}),
      };
    default:
      return null;
  }
}

export function parseTaskReviewListRequest(
  value: unknown,
): TaskReviewListRequest | null {
  if (!isRecord(value) || !onlyKeys(value, ['state'])) return null;
  return value.state === undefined
    ? {}
    : value.state === 'open' ||
        value.state === 'outdated' ||
        value.state === 'resolved'
      ? { state: value.state }
      : null;
}
export function parseTaskThreadListRequest(
  value: unknown,
): TaskThreadListRequest | null {
  return parseTaskReviewListRequest(value);
}
export function parseTaskReviewCreateThreadRequest(
  value: unknown,
): TaskReviewCreateThreadRequest | null {
  if (
    !isRecord(value) ||
    !onlyKeys(value, ['artifact', 'anchor', 'quote', 'body', 'operationId']) ||
    !boundedText(value.body, TASK_REVIEW_LIMITS.bodyChars) ||
    !identity(value.operationId)
  )
    return null;
  const artifact = parseTaskReviewArtifactRef(value.artifact);
  const anchor = parseTaskReviewAnchor(value.anchor);
  const quote =
    value.quote === undefined ? undefined : parseTaskReviewQuote(value.quote);
  if (
    !artifact ||
    !anchor ||
    !checkAnchorForArtifact(artifact.kind, anchor) ||
    (anchor.kind === 'block' && quote === undefined) ||
    (quote !== undefined &&
      anchor.kind !== 'block' &&
      anchor.kind !== 'whole') ||
    quote === null
  )
    return null;
  return {
    artifact,
    anchor,
    body: value.body,
    operationId: value.operationId,
    ...(quote !== undefined ? { quote } : {}),
  };
}
export function parseTaskReviewSendRequest(
  value: unknown,
): TaskReviewSendRequest | null {
  if (
    !isRecord(value) ||
    !onlyKeys(value, ['threadIds', 'operationId', 'mode']) ||
    (value.mode !== undefined &&
      value.mode !== 'send' &&
      value.mode !== 'send-and-resolve') ||
    !identity(value.operationId) ||
    !Array.isArray(value.threadIds) ||
    value.threadIds.length < 1 ||
    value.threadIds.length > TASK_REVIEW_LIMITS.threadsPerTask
  )
    return null;
  const threadIds: string[] = [];
  for (const id of value.threadIds) {
    if (!identity(id)) return null;
    threadIds.push(id);
  }
  return new Set(threadIds).size === threadIds.length
    ? {
        threadIds,
        operationId: value.operationId,
        mode: value.mode === 'send-and-resolve' ? 'send-and-resolve' : 'send',
      }
    : null;
}
export function parseTaskReviewCreateCaptureRequest(
  value: unknown,
): TaskReviewCreateCaptureRequest | null {
  if (
    !isRecord(value) ||
    !onlyKeys(value, [
      'sourceKind',
      'sourceSessionId',
      'label',
      'operationId',
    ]) ||
    (value.sourceKind !== 'browser' && value.sourceKind !== 'device') ||
    !identity(value.sourceSessionId) ||
    !identity(value.operationId) ||
    (value.label !== undefined &&
      !boundedText(value.label, TASK_REVIEW_LIMITS.labelChars))
  )
    return null;
  return {
    sourceKind: value.sourceKind,
    sourceSessionId: value.sourceSessionId,
    operationId: value.operationId,
    ...(value.label !== undefined ? { label: value.label } : {}),
  };
}
export function parseTaskReviewCaptureContentRequest(
  value: unknown,
): TaskReviewCaptureContentRequest | null {
  return isRecord(value) &&
    onlyKeys(value, ['captureId']) &&
    identity(value.captureId)
    ? { captureId: value.captureId }
    : null;
}
export function parseTaskThreadReplyRequest(
  value: unknown,
): TaskThreadReplyRequest | null {
  if (
    !isRecord(value) ||
    !onlyKeys(value, [
      'threadId',
      'body',
      'evidence',
      'operationId',
      'deliveryKey',
    ]) ||
    !identity(value.deliveryKey) ||
    !identity(value.threadId) ||
    !identity(value.operationId) ||
    !boundedText(value.body, TASK_REVIEW_LIMITS.bodyChars)
  )
    return null;
  const evidence =
    value.evidence === undefined
      ? undefined
      : parseTaskReviewEvidenceInput(value.evidence);
  return evidence === null
    ? null
    : {
        threadId: value.threadId,
        deliveryKey: value.deliveryKey,
        body: value.body,
        operationId: value.operationId,
        ...(evidence ? { evidence } : {}),
      };
}
export function parseTaskThreadResolveRequest(
  value: unknown,
): TaskThreadResolveRequest | null {
  return isRecord(value) &&
    onlyKeys(value, ['threadId', 'reason', 'operationId']) &&
    identity(value.threadId) &&
    identity(value.operationId) &&
    boundedText(value.reason, TASK_REVIEW_LIMITS.reasonChars)
    ? {
        threadId: value.threadId,
        reason: value.reason,
        operationId: value.operationId,
      }
    : null;
}

/** Metadata validation does not sanitize URLs, verify commits, or verify image bytes. */
export function parseTaskCapture(value: unknown): TaskCapture | null {
  if (
    !isRecord(value) ||
    !onlyKeys(value, [
      'captureId',
      'projectId',
      'taskId',
      'taskCreatedAt',
      'sourceKind',
      'sourceSessionId',
      'pageUrl',
      'commit',
      'mediaType',
      'byteLength',
      'digest',
      'width',
      'height',
      'label',
      'author',
      'operationId',
      'createdAt',
    ])
  )
    return null;
  const request = parseTaskReviewCreateCaptureRequest({
    sourceKind: value.sourceKind,
    sourceSessionId: value.sourceSessionId,
    label: value.label,
    operationId: value.operationId,
  });
  const author = parseAuthor(value.author);
  const artifact = parseTaskReviewArtifactRef({
    kind: 'capture',
    id: value.captureId,
    revision: value.commit,
    digest: value.digest,
  });
  if (
    !request ||
    !author ||
    !artifact ||
    !identity(value.captureId) ||
    !identity(value.projectId) ||
    !identity(value.taskId) ||
    !boundedText(
      value.taskCreatedAt,
      TASK_REVIEW_LIMITS.artifactRevisionChars,
    ) ||
    !boundedText(value.createdAt, TASK_REVIEW_LIMITS.artifactRevisionChars) ||
    typeof value.commit !== 'string' ||
    !/^[a-f0-9]{40}$/.test(value.commit) ||
    (value.mediaType !== 'image/png' && value.mediaType !== 'image/jpeg') ||
    !safeInteger(value.byteLength, 1) ||
    value.byteLength > TASK_REVIEW_LIMITS.captureBytes ||
    (value.pageUrl !== undefined &&
      !boundedText(value.pageUrl, TASK_REVIEW_LIMITS.pageUrlChars)) ||
    (value.width !== undefined &&
      (!safeInteger(value.width, 1) ||
        value.width > TASK_REVIEW_LIMITS.captureDimension)) ||
    (value.height !== undefined &&
      (!safeInteger(value.height, 1) ||
        value.height > TASK_REVIEW_LIMITS.captureDimension))
  )
    return null;
  return {
    ...request,
    captureId: value.captureId,
    projectId: value.projectId,
    taskId: value.taskId,
    taskCreatedAt: value.taskCreatedAt,
    author,
    commit: value.commit,
    mediaType: value.mediaType,
    byteLength: value.byteLength,
    digest: artifact.digest,
    createdAt: value.createdAt,
    ...(value.pageUrl !== undefined ? { pageUrl: value.pageUrl } : {}),
    ...(value.width !== undefined ? { width: value.width } : {}),
    ...(value.height !== undefined ? { height: value.height } : {}),
  };
}

/** Check projected totals inside the store transaction, before writing. */
export function checkTaskReviewCapacity(counts: {
  readonly threads: number;
  readonly events: number;
  readonly captures: number;
  readonly captureHomeBytes: number;
}): TaskReviewRefusalCode | null {
  if (Object.values(counts).some((value) => !safeInteger(value, 0)))
    return 'invalid-request';
  if (counts.threads > TASK_REVIEW_LIMITS.threadsPerTask) return 'thread-limit';
  if (counts.events > TASK_REVIEW_LIMITS.eventsPerThread) return 'event-limit';
  if (counts.captures > TASK_REVIEW_LIMITS.capturesPerTask)
    return 'capture-limit';
  if (counts.captureHomeBytes > TASK_REVIEW_LIMITS.captureHomeBytes)
    return 'capture-home-limit';
  return null;
}

export type TaskReviewAppendResult =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly code: 'invalid-event' | 'event-limit' | 'invalid-transition';
    };

interface ThreadProjection {
  threadId?: string;
  operationIds: Set<string>;
  state: TaskReviewBaseThreadState | null;
  deliveryKey?: string;
  deliveryAuthor?: Extract<TaskReviewAuthor, { kind: 'person' }>;
  usedDeliveryKeys: Set<string>;
  pendingFollowUp: boolean;
}

function permitsEvent(
  projection: ThreadProjection,
  event: TaskReviewEvent,
): boolean {
  const { state, deliveryKey } = projection;
  if (event.kind === 'comment') return state === null;
  if (state === null) return false;
  switch (event.kind) {
    case 'agent-reply':
      return event.deliveryKey === deliveryKey;
    case 'send-failed':
      return (
        event.deliveryKey === deliveryKey &&
        event.author.kind === 'person' &&
        event.author.principalId === projection.deliveryAuthor?.principalId
      );
    case 'reopened':
      return state === 'resolved';
    case 'sent':
      return (
        !projection.usedDeliveryKeys.has(event.deliveryKey) &&
        (state === 'open' ||
          state === 'agent-replied' ||
          (state === 'sent' && projection.pendingFollowUp))
      );
    case 'resolved':
      return state !== 'resolved';
    case 'reply':
      return true;
  }
}

function projectThread(events: readonly unknown[]): ThreadProjection | null {
  const projection: ThreadProjection = {
    operationIds: new Set(),
    state: null,
    usedDeliveryKeys: new Set(),
    pendingFollowUp: false,
  };
  for (let index = 0; index < events.length; index++) {
    const event = parseTaskReviewEvent(events[index], index + 1);
    if (
      !event ||
      (projection.threadId !== undefined &&
        event.threadId !== projection.threadId) ||
      projection.operationIds.has(event.operationId) ||
      !permitsEvent(projection, event)
    )
      return null;
    projection.threadId = event.threadId;
    projection.operationIds.add(event.operationId);
    switch (event.kind) {
      case 'comment':
        projection.state = 'open';
        break;
      case 'reopened':
        projection.state = 'open';
        projection.deliveryKey = undefined;
        projection.deliveryAuthor = undefined;
        break;
      case 'reply':
        projection.pendingFollowUp ||= projection.usedDeliveryKeys.size > 0;
        if (projection.state === 'resolved') {
          projection.deliveryKey = undefined;
          projection.deliveryAuthor = undefined;
        }
        if (projection.state !== 'sent') projection.state = 'open';
        break;
      case 'send-failed':
        if (projection.state === 'sent') projection.state = 'open';
        break;
      case 'sent':
        projection.state = 'sent';
        projection.deliveryKey = event.deliveryKey;
        projection.deliveryAuthor = event.author;
        projection.usedDeliveryKeys.add(event.deliveryKey);
        projection.pendingFollowUp = false;
        break;
      case 'agent-reply':
        if (projection.state !== 'resolved') projection.state = 'agent-replied';
        break;
      case 'resolved':
        projection.state = 'resolved';
        break;
    }
  }
  return projection;
}

/** Pass the full history for delivery correlation. State-only calls cannot admit delivery events. */
export function canAppendTaskReviewEvent(
  historyOrState: readonly unknown[] | TaskReviewBaseThreadState | null,
  value: unknown,
): TaskReviewAppendResult {
  if (
    isRecord(value) &&
    safeInteger(value.ordinal, 1) &&
    value.ordinal > TASK_REVIEW_LIMITS.eventsPerThread
  )
    return { allowed: false, code: 'event-limit' };
  const event =
    isRecord(value) && typeof value.ordinal === 'number'
      ? parseTaskReviewEvent(value, value.ordinal)
      : null;
  if (!event) return { allowed: false, code: 'invalid-event' };
  if (
    Array.isArray(historyOrState) &&
    event.ordinal !== historyOrState.length + 1
  )
    return { allowed: false, code: 'invalid-event' };
  const projection =
    typeof historyOrState === 'string' || historyOrState === null
      ? {
          state: historyOrState,
          operationIds: new Set<string>(),
          usedDeliveryKeys: new Set<string>(),
          pendingFollowUp: false,
        }
      : projectThread(historyOrState);
  if (
    !projection ||
    (projection.threadId !== undefined &&
      event.threadId !== projection.threadId) ||
    projection.operationIds.has(event.operationId)
  )
    return { allowed: false, code: 'invalid-event' };
  return permitsEvent(projection, event)
    ? { allowed: true }
    : { allowed: false, code: 'invalid-transition' };
}

/** Throws TypeError for invalid stored histories; never projects a partial history. */
export function deriveThreadState(
  events: readonly unknown[],
): TaskReviewBaseThreadState {
  const projection = projectThread(events);
  if (!projection) throw new TypeError('Invalid task review event history');
  return projection.state ?? 'open';
}

export type TaskReviewTextQuoteLocation =
  | {
      readonly status: 'exact' | 'moved';
      readonly start: number;
      readonly end: number;
      readonly confidence: 'high' | 'low';
    }
  | { readonly status: 'ambiguous' | 'missing' | 'unknown' };

/** Immutable normalized text and relocation over that revision; cache outside the contracts module. */
export interface TaskReviewDocument {
  readonly text: string;
  readonly lineStarts: readonly number[];
  relocateTextQuote(
    anchor: Extract<TaskReviewAnchor, { kind: 'text-quote' }>,
  ): TaskReviewTextQuoteLocation;
}

/** Validate and normalize once per artifact revision; null means unavailable for relocation. */
export function prepareTaskReviewDocument(
  text: string,
): TaskReviewDocument | null {
  if (
    text.length > TASK_REVIEW_LIMITS.documentChars ||
    !isWellFormedUnicode(text)
  )
    return null;
  const normalized = normalizeTaskReviewText(text);
  const lineStarts = [0];
  for (let i = 0; i < normalized.length; i++)
    if (normalized.charCodeAt(i) === 10) lineStarts.push(i + 1);
  return Object.freeze({
    text: normalized,
    lineStarts: Object.freeze(lineStarts),
    relocateTextQuote: (
      anchor: Extract<TaskReviewAnchor, { kind: 'text-quote' }>,
    ) => relocateNormalizedTextQuote(normalized, anchor),
  });
}

/** Overlapping exact matches; both contexts disambiguate duplicates. Unique context-free matches are low confidence. */
export function relocateTextQuote(
  text: string,
  anchor: Extract<TaskReviewAnchor, { kind: 'text-quote' }>,
): TaskReviewTextQuoteLocation {
  return (
    prepareTaskReviewDocument(text)?.relocateTextQuote(anchor) ?? {
      status: 'unknown',
    }
  );
}

function relocateNormalizedTextQuote(
  text: string,
  anchor: Extract<TaskReviewAnchor, { kind: 'text-quote' }>,
): TaskReviewTextQuoteLocation {
  if (!parseTaskReviewAnchor(anchor)) return { status: 'unknown' };
  const contextual = anchor.prefix + anchor.exact + anchor.suffix;
  const contextMatches = findTwoMatches(text, contextual);
  if (contextMatches.length === 2) return { status: 'ambiguous' };
  const exactMatches = findTwoMatches(text, anchor.exact);
  if (exactMatches.length === 0) return { status: 'missing' };
  const start =
    exactMatches.length === 1
      ? exactMatches[0]
      : contextMatches.length === 0
        ? -1
        : contextMatches[0] + anchor.prefix.length;
  if (start === -1) return { status: 'ambiguous' };
  const context =
    (anchor.prefix.length > 0 &&
      start >= anchor.prefix.length &&
      matchesAt(text, anchor.prefix, start - anchor.prefix.length)) ||
    (anchor.suffix.length > 0 &&
      matchesAt(text, anchor.suffix, start + anchor.exact.length));
  return {
    status: start === anchor.start ? 'exact' : 'moved',
    start,
    end: start + anchor.exact.length,
    confidence: context ? 'high' : 'low',
  };
}

/** Current data is owner-resolved for this exact artifact, never supplied by the writer. */
export type TaskReviewCurrentArtifact =
  | { readonly status: 'unavailable' }
  | {
      readonly status: 'available';
      readonly kind: 'plan';
      readonly revision: string;
      readonly text: string;
      readonly preparedDocument?: TaskReviewDocument | null;
    }
  | {
      readonly status: 'available';
      readonly kind: 'summary';
      readonly revision: number;
      readonly text: string;
      readonly preparedDocument?: TaskReviewDocument | null;
    }
  | {
      readonly status: 'available';
      readonly kind: 'output';
      readonly revision: string;
      readonly newerOutputWithSamePath: boolean;
    }
  | {
      readonly status: 'available';
      readonly kind: 'answer' | 'capture';
      readonly revision: string;
    };

type FreshnessThread = Pick<
  TaskReviewThread,
  'artifact' | 'anchor' | 'quote' | 'events'
>;

export function deriveOutdated(
  thread: FreshnessThread,
  current: TaskReviewCurrentArtifact,
): TaskReviewOutdated {
  if (
    deriveThreadState(thread.events) === 'resolved' ||
    thread.artifact.kind === 'answer' ||
    thread.artifact.kind === 'capture'
  )
    return false;
  if (current.status === 'unavailable' || current.kind !== thread.artifact.kind)
    return 'unknown';
  if (current.revision === thread.artifact.revision) return false;
  if (current.kind === 'output') return current.newerOutputWithSamePath;
  if (current.kind !== 'plan' && current.kind !== 'summary') return 'unknown';
  if (thread.anchor.kind === 'whole') return 'unknown';
  const document =
    current.preparedDocument === undefined
      ? prepareTaskReviewDocument(current.text)
      : current.preparedDocument;
  if (!document) return 'unknown';
  const text = document.text;
  let anchor: Extract<TaskReviewAnchor, { kind: 'text-quote' }>;
  if (thread.anchor.kind === 'text-quote') anchor = thread.anchor;
  else if (thread.anchor.kind === 'block') {
    const quote = parseTaskReviewQuote(thread.quote);
    if (quote === null) return 'unknown';
    const { lineStarts } = document;
    const blockStart = lineStarts[thread.anchor.startLine - 1];
    const blockEnd = lineStarts[thread.anchor.endLine];
    if (
      blockStart !== undefined &&
      text.slice(
        blockStart,
        blockEnd === undefined ? text.length : blockEnd - 1,
      ) === quote
    )
      return false;
    const start = blockStart ?? text.length + 1;
    anchor = {
      kind: 'text-quote',
      start,
      end: start + quote.length,
      exact: quote,
      prefix: '',
      suffix: '',
    };
  } else return 'unknown';
  const result = document.relocateTextQuote(anchor);
  return result.status === 'unknown'
    ? 'unknown'
    : result.status === 'missing' || result.status === 'ambiguous';
}

/** Unknown freshness stays in Open. Only confirmed outdated threads enter Outdated. */
export function matchesTaskReviewFilter(
  view: Pick<TaskReviewThreadView, 'baseState' | 'state'>,
  filter: TaskReviewFilter,
): boolean {
  return filter === 'resolved'
    ? view.baseState === 'resolved'
    : filter === 'outdated'
      ? view.state === 'outdated'
      : view.baseState !== 'resolved' && view.state !== 'outdated';
}

export function deriveThreadView(
  thread: TaskReviewThread,
  current: TaskReviewCurrentArtifact,
  delivery?: {
    readonly deliveryKey: string;
    readonly status: 'confirmed' | 'unconfirmed';
  },
): TaskReviewThreadView {
  const projection = projectThread(thread.events);
  if (!projection) throw new TypeError('Invalid task review event history');
  const baseState = projection.state ?? 'open';
  const outdated = deriveOutdated(thread, current);
  return {
    ...thread,
    baseState,
    pendingFollowUp: projection.pendingFollowUp,
    ...(projection.deliveryKey !== undefined
      ? { deliveryKey: projection.deliveryKey }
      : {}),
    outdated,
    state: outdated === true ? 'outdated' : baseState,
    ...(current.status === 'available' && current.kind === thread.artifact.kind
      ? { currentRevision: current.revision }
      : {}),
    ...(baseState === 'sent'
      ? {
          deliveryStatus:
            delivery && delivery.deliveryKey === projection.deliveryKey
              ? delivery.status
              : 'unconfirmed',
        }
      : {}),
  };
}

export function countThreads(
  views: readonly Pick<TaskReviewThreadView, 'baseState' | 'state'>[],
): TaskReviewCounts {
  const counts = { open: 0, outdated: 0, resolved: 0 };
  for (const view of views) {
    if (matchesTaskReviewFilter(view, 'resolved')) counts.resolved++;
    else if (matchesTaskReviewFilter(view, 'outdated')) counts.outdated++;
    else counts.open++;
  }
  return counts;
}

import type {
  IndependentReviewRequestStatus,
  ReviewFinding,
  ReviewRequirementCheck,
} from './review-evidence.js';

/** Personal-host code review, separate from anchored feedback and gate verdicts. */
export interface TaskCodeReviewRequest {
  /** Omit for a general code review. Lines are one-based in the saved plan. */
  check?: { revision: string; lines: number[] };
  requestId: string;
  projectId: string;
  projectCreatedAt: string;
  taskCreatedAt: string;
  baseSha: string;
  headSha: string;
  reviewerAgentSlug: string;
}

export interface TaskCodeReviewWorkspace {
  /** Up to five active writer conversations visible to the person inspecting this checkout. */
  writers?: { conversationId: string; title: string }[];
  state: 'available' | 'unavailable';
  kind: 'task-worktree' | 'project-checkout' | 'unknown';
  path?: string;
  branch?: string;
  /** `jj` where the checkout is worked with jj, which has no branch to name. */
  versionControl?: 'jj';
  headSha?: string;
  baseSha?: string;
  dirty?: boolean;
}

export interface TaskCodeReviewEntry {
  check?: ReviewRequirementCheck;
  requestId: string;
  state: IndependentReviewRequestStatus['state'];
  startedAt: string;
  updatedAt: string;
  failureReason?: string;
  receiptId?: string;
  baseSha?: string;
  headSha?: string;
  freshness: 'same-revision' | 'different-revision' | 'unavailable';
  requirementsFreshness?: 'unchanged' | 'changed' | 'unavailable';
  findings: ReviewFinding[];
  omittedFindings: number;
  reviewers: { name: string; status: string }[];
}

export interface TaskCodeReviewView {
  requirements?: ReviewRequirementCheck;
  requirementsUnavailable?: string;
  version: 'station.task-code-review/v1';
  projectId: string;
  projectCreatedAt: string;
  taskCreatedAt: string;
  projectSlug: string;
  workspace: TaskCodeReviewWorkspace;
  implementerAgentSlug?: string;
  canRequest: boolean;
  requestUnavailableReason?: 'task-ended' | 'execution-not-authorized';
  reviewers: { slug: string; name: string }[];
  requests: TaskCodeReviewEntry[];
  omittedRequests: number;
  /** Partial reads do not turn missing evidence into an empty collection. */
  requestsUnavailable: boolean;
}
