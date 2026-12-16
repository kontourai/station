import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { canonicalJson } from '@kontourai/relay';
import {
  canAppendTaskReviewEvent,
  checkTaskReviewCapacity,
  TASK_REVIEW_LIMITS as LIMITS,
  parseSharedAnswerReviewAppend,
  parseSharedAnswerReviewCreate,
  parseTaskCapture,
  parseTaskReviewAnchor,
  parseTaskReviewArtifactRef,
  parseTaskReviewCreateThreadRequest,
  parseTaskReviewEvent,
  parseTaskReviewSendRequest,
  type SharedAnswerReviewAppend,
  type SharedAnswerReviewCreate,
  type TaskCapture,
  type TaskReviewArtifactRef,
  type TaskReviewAuthor,
  type TaskReviewCreateThreadRequest,
  type TaskReviewEvent,
  type TaskReviewRefusalCode,
  type TaskReviewResponse,
  type TaskReviewThread,
} from '@kontourai/station-contracts/task-review';
import {
  isSharedAnswerAcceptance,
  isSharedResultRef,
  type SharedAnswerAcceptance,
  type SharedResultRef,
  type SharedTaskIdentity,
} from '@kontourai/station-contracts/task-room-work';
import type { SqliteDatabase } from './sqlite-database.js';

export interface TaskReviewIncarnation {
  readonly taskId: string;
  readonly taskCreatedAt: string;
}
export interface TaskReviewWriteContext extends TaskReviewIncarnation {
  readonly projectId: string;
  readonly author: TaskReviewAuthor;
  readonly beforeCommit: () => boolean;
}
type EventPayload = TaskReviewEvent extends infer E
  ? E extends TaskReviewEvent
    ? Omit<E, 'threadId' | 'ordinal' | 'operationId' | 'createdAt' | 'author'>
    : never
  : never;
export type TaskReviewEventWrite = EventPayload & {
  readonly operationId: string;
};
type CaptureInput = Omit<
  TaskCapture,
  | 'captureId'
  | 'projectId'
  | 'taskId'
  | 'taskCreatedAt'
  | 'author'
  | 'createdAt'
>;
export type TaskReviewStoredThread =
  | { readonly status: 'available'; readonly thread: TaskReviewThread }
  | {
      readonly status: 'unavailable';
      readonly artifact?: TaskReviewArtifactRef;
      readonly threadId: string;
      readonly ordinal: number;
      readonly eventCount: number;
      readonly error: unknown;
    };
export interface SharedAnswerReviewTarget {
  readonly shareId: string;
  readonly reference: SharedResultRef;
}
function targetKey({ shareId, reference }: SharedAnswerReviewTarget) {
  return canonicalJson({ shareId, reference });
}
// Clients on different accounts can independently generate the same operation ID.
function sharedOperation(author: TaskReviewAuthor, operationId: string) {
  return (
    'member:' +
    createHash('sha256')
      .update(JSON.stringify([authorId(author), operationId]))
      .digest('hex')
  );
}

type SharedReviewScope = SharedTaskIdentity & { shareId: string };
export interface TaskReviewStore {
  listAcceptedAnswers(scope: SharedReviewScope): SharedAnswerAcceptance[];
  acceptSharedAnswer(
    input: TaskReviewWriteContext &
      SharedReviewScope & {
        reference: SharedResultRef;
      },
  ): TaskReviewResponse<SharedAnswerAcceptance>;
  /** Internal lookup; writers check caller custody inside beforeCommit. */
  readThreadById(threadId: string): TaskReviewThread | undefined;
  createThread(
    input: TaskReviewWriteContext & TaskReviewCreateThreadRequest,
  ): TaskReviewResponse<TaskReviewThread>;
  appendReviewEvent(
    input: TaskReviewWriteContext & {
      threadId: string;
      event: TaskReviewEventWrite;
    },
  ): TaskReviewResponse<TaskReviewThread>;
  listThreadEntries(input: TaskReviewIncarnation): TaskReviewStoredThread[];
  readThread(
    input: TaskReviewIncarnation & { threadId: string },
  ): TaskReviewThread | undefined;
  listSharedAnswerEntries(
    target: SharedAnswerReviewTarget,
  ): TaskReviewStoredThread[];
  createSharedAnswerThread(
    target: SharedAnswerReviewTarget,
    write: TaskReviewWriteContext,
    input: SharedAnswerReviewCreate,
  ): TaskReviewResponse<TaskReviewThread>;
  appendSharedAnswerEvent(
    target: SharedAnswerReviewTarget,
    write: TaskReviewWriteContext,
    threadId: string,
    event: SharedAnswerReviewAppend,
  ): TaskReviewResponse<TaskReviewThread>;
  recordSend(
    input: TaskReviewWriteContext & {
      threadIds: readonly string[];
      deliveryKey: string;
      operationId: string;
    },
  ): TaskReviewResponse<readonly TaskReviewThread[]>;
  recordSendFailed(
    input: TaskReviewWriteContext & {
      threadIds: readonly string[];
      reason: string;
      deliveryKey: string;
      operationId: string;
    },
  ): TaskReviewResponse<readonly TaskReviewThread[]>;
  createCapture(
    input: TaskReviewWriteContext & CaptureInput,
  ): TaskReviewResponse<TaskCapture>;
  listCaptures(input: TaskReviewIncarnation): TaskCapture[];
}

const ok = <T>(data: T): TaskReviewResponse<T> => ({ success: true, data });
const reviewRefusal = (
  code: TaskReviewRefusalCode,
  error: string,
): TaskReviewResponse<never> => ({ success: false, code, error });
const invalid = () =>
  reviewRefusal(
    'invalid-request',
    'Invalid Task review write. Nothing was written.',
  );
const conflict = () =>
  reviewRefusal(
    'operation-conflict',
    'That operation id already names a different write.',
  );
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const authorId = (author: TaskReviewAuthor) =>
  author.kind === 'person' ? author.principalId : author.sessionId;
const authorOf = (
  kind: TaskReviewAuthor['kind'],
  id: string,
): TaskReviewAuthor =>
  kind === 'person' ? { kind, principalId: id } : { kind, sessionId: id };
const validContext = (input: TaskReviewWriteContext) =>
  text(input.taskId, 256) &&
  text(input.taskCreatedAt, 256) &&
  text(input.projectId, 256) &&
  ['person', 'session'].includes(input.author.kind) &&
  text(authorId(input.author), LIMITS.authorIdChars);

interface ThreadRow {
  thread_id: string;
  project_id: string;
  task_id: string;
  task_created_at: string;
  ordinal: number;
  artifact_kind: TaskReviewThread['artifact']['kind'];
  artifact_id: string;
  artifact_session_id: string | null;
  artifact_revision: string;
  artifact_digest: TaskReviewThread['artifact']['digest'];
  anchor_kind: TaskReviewThread['anchor']['kind'];
  anchor_json: string;
  quote: string | null;
  author_kind: TaskReviewAuthor['kind'];
  author_id: string;
  operation_id: string;
  created_at: string;
}
interface EventRow {
  thread_id: string;
  ordinal: number;
  kind: TaskReviewEvent['kind'];
  author_kind: TaskReviewAuthor['kind'];
  author_id: string;
  body: string | null;
  reason: string | null;
  evidence_json: string | null;
  delivery_key: string | null;
  operation_id: string;
  created_at: string;
}
interface CaptureRow {
  capture_id: string;
  project_id: string;
  task_id: string;
  task_created_at: string;
  source_kind: TaskCapture['sourceKind'];
  source_session_id: string;
  page_url: string | null;
  commit_sha: string;
  media_type: TaskCapture['mediaType'];
  byte_length: number;
  digest: TaskCapture['digest'];
  width: number | null;
  height: number | null;
  label: string | null;
  author_kind: TaskReviewAuthor['kind'];
  author_id: string;
  operation_id: string;
  created_at: string;
}
function artifactFromRow(row: ThreadRow) {
  const artifact = parseTaskReviewArtifactRef({
    kind: row.artifact_kind,
    ...(row.artifact_kind === 'answer'
      ? { sessionId: row.artifact_session_id, turnId: row.artifact_id }
      : { id: row.artifact_id }),
    revision:
      row.artifact_kind === 'summary'
        ? Number(row.artifact_revision)
        : row.artifact_revision,
    digest: row.artifact_digest,
  });
  if (!artifact) throw new Error('Invalid stored Task review artifact');
  return artifact;
}
function eventFromRow(row: EventRow): TaskReviewEvent {
  const event = parseTaskReviewEvent(
    {
      threadId: row.thread_id,
      ordinal: row.ordinal,
      operationId: row.operation_id,
      createdAt: row.created_at,
      kind: row.kind,
      author: authorOf(row.author_kind, row.author_id),
      ...(row.body !== null ? { body: row.body } : {}),
      ...(row.reason !== null ? { reason: row.reason } : {}),
      ...(row.delivery_key !== null ? { deliveryKey: row.delivery_key } : {}),
      ...(row.evidence_json !== null
        ? { evidence: JSON.parse(row.evidence_json) }
        : {}),
    },
    row.ordinal,
  );
  if (!event) throw new Error('Invalid stored Task review event');
  return event;
}

function captureFromRow(row: CaptureRow): TaskCapture {
  return {
    captureId: row.capture_id,
    projectId: row.project_id,
    taskId: row.task_id,
    taskCreatedAt: row.task_created_at,
    sourceKind: row.source_kind,
    sourceSessionId: row.source_session_id,
    commit: row.commit_sha,
    mediaType: row.media_type,
    byteLength: row.byte_length,
    digest: row.digest,
    author: authorOf(row.author_kind, row.author_id),
    operationId: row.operation_id,
    createdAt: row.created_at,
    ...(row.page_url !== null ? { pageUrl: row.page_url } : {}),
    ...(row.width !== null ? { width: row.width } : {}),
    ...(row.height !== null ? { height: row.height } : {}),
    ...(row.label !== null ? { label: row.label } : {}),
  };
}
export function createSqliteTaskReviewStore(
  db: SqliteDatabase,
): TaskReviewStore {
  const transact = <T>(
    input: TaskReviewWriteContext,
    write: () => TaskReviewResponse<T>,
  ): TaskReviewResponse<T> => {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!input.beforeCommit()) {
        db.exec('ROLLBACK');
        return reviewRefusal(
          'not-found',
          'The Task or its authority changed. Nothing was written.',
        );
      }
      const result = validContext(input) ? write() : invalid();
      // The caller is synchronous, so this also catches a revocation observed during validation.
      if (result.success && !input.beforeCommit()) {
        db.exec('ROLLBACK');
        return reviewRefusal(
          'not-found',
          'The Task or its authority changed. Nothing was written.',
        );
      }
      db.exec(result.success ? 'COMMIT' : 'ROLLBACK');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const fromRow = (
    row: ThreadRow,
    events?: readonly TaskReviewEvent[],
  ): TaskReviewThread => {
    const anchor = parseTaskReviewAnchor(JSON.parse(row.anchor_json));
    if (
      !anchor ||
      anchor.kind !== row.anchor_kind ||
      ((anchor.kind === 'whole' || anchor.kind === 'region') &&
        row.quote !== null) ||
      (anchor.kind === 'block' && row.quote === null)
    )
      throw new Error('Invalid stored Task review anchor');
    return {
      threadId: row.thread_id,
      projectId: row.project_id,
      taskId: row.task_id,
      taskCreatedAt: row.task_created_at,
      ordinal: row.ordinal,
      artifact: artifactFromRow(row),
      anchor,
      ...(row.quote !== null ? { quote: row.quote } : {}),
      author: authorOf(row.author_kind, row.author_id),
      operationId: row.operation_id,
      createdAt: row.created_at,
      events:
        events ??
        (
          db
            .prepare(
              'SELECT * FROM task_review_events WHERE thread_id = ? ORDER BY ordinal',
            )
            .all(row.thread_id) as EventRow[]
        ).map(eventFromRow),
    };
  };
  // NULL selects only private rows. Scope before hydrating any history, including failures.
  const scopeSql = `FROM task_review_threads t
    LEFT JOIN task_review_shared_answers a ON a.thread_id = t.thread_id
    WHERE t.task_id = ? AND t.task_created_at = ? AND a.target IS ?`;
  const readThread = (
    input: TaskReviewIncarnation & { threadId: string },
    target: string | null,
  ) => {
    const row = db
      .prepare(`SELECT t.* ${scopeSql} AND t.thread_id = ?`)
      .get(input.taskId, input.taskCreatedAt, target, input.threadId) as
      | ThreadRow
      | undefined;
    return row ? fromRow(row) : undefined;
  };
  const listThreadEntries = (
    input: TaskReviewIncarnation,
    target: string | null,
  ) => {
    const rows = db
      .prepare(`SELECT t.* ${scopeSql} ORDER BY t.ordinal`)
      .all(input.taskId, input.taskCreatedAt, target) as ThreadRow[];
    const events = db
      .prepare(`SELECT e.* FROM task_review_events e
        JOIN (SELECT t.thread_id ${scopeSql}) visible ON visible.thread_id = e.thread_id
        ORDER BY e.thread_id, e.ordinal`)
      .all(input.taskId, input.taskCreatedAt, target) as EventRow[];
    const grouped = new Map<string, EventRow[]>();
    for (const row of events) {
      const group = grouped.get(row.thread_id) ?? [];
      group.push(row);
      grouped.set(row.thread_id, group);
    }
    return rows.map((row): TaskReviewStoredThread => {
      const history = grouped.get(row.thread_id) ?? [];
      let artifact: TaskReviewArtifactRef | undefined;
      try {
        artifact = artifactFromRow(row);
        return {
          status: 'available',
          thread: fromRow(row, history.map(eventFromRow)),
        };
      } catch (error) {
        return {
          status: 'unavailable',
          threadId: row.thread_id,
          ordinal: row.ordinal,
          eventCount: history.length,
          ...(artifact ? { artifact } : {}),
          error,
        };
      }
    });
  };
  const listCaptures: TaskReviewStore['listCaptures'] = (input) =>
    (
      db
        .prepare(
          'SELECT * FROM task_review_captures WHERE task_id = ? AND task_created_at = ? ORDER BY created_at, capture_id',
        )
        .all(input.taskId, input.taskCreatedAt) as CaptureRow[]
    ).map(captureFromRow);
  const insertEvent = (
    threadId: string,
    ordinal: number,
    author: TaskReviewAuthor,
    event: TaskReviewEventWrite,
  ) => {
    db.prepare(`INSERT INTO task_review_events (thread_id, ordinal, kind, author_kind, author_id, body, reason, evidence_json, delivery_key, operation_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      threadId,
      ordinal,
      event.kind,
      author.kind,
      authorId(author),
      'body' in event ? event.body : null,
      'reason' in event ? (event.reason ?? null) : null,
      'evidence' in event && event.evidence
        ? JSON.stringify(event.evidence)
        : null,
      'deliveryKey' in event ? event.deliveryKey : null,
      event.operationId,
      new Date().toISOString(),
    );
  };
  const append = (
    input: TaskReviewWriteContext,
    threadId: string,
    event: TaskReviewEventWrite,
    target: string | null = null,
  ): TaskReviewResponse<TaskReviewThread> => {
    const thread = readThread({ ...input, threadId }, target);
    if (!thread || thread.projectId !== input.projectId)
      return reviewRefusal('not-found', 'Review thread not found.');
    const prior = thread.events.find(
      (e) => e.operationId === event.operationId,
    );
    const candidate = {
      ...event,
      threadId,
      ordinal: prior?.ordinal ?? thread.events.length + 1,
      createdAt: prior?.createdAt ?? new Date().toISOString(),
      author: input.author,
    };
    const parsed = parseTaskReviewEvent(candidate, candidate.ordinal);
    if (candidate.ordinal <= LIMITS.eventsPerThread && !parsed)
      return invalid();
    const normalized = parsed ?? candidate;
    if (prior) {
      const {
        threadId: _thread,
        ordinal: _ordinal,
        createdAt: _at,
        ...payload
      } = prior;
      const {
        threadId: _candidateThread,
        ordinal: _candidateOrdinal,
        createdAt: _candidateAt,
        ...expected
      } = normalized;
      return isDeepStrictEqual(payload, expected) ? ok(thread) : conflict();
    }
    const admission = canAppendTaskReviewEvent(thread.events, normalized);
    if (!admission.allowed)
      return reviewRefusal(
        admission.code,
        'This event cannot be appended to the review thread.',
      );
    insertEvent(threadId, thread.events.length + 1, input.author, normalized);
    return ok(readThread({ ...input, threadId }, target)!);
  };
  const batch = (
    input: TaskReviewWriteContext & { threadIds: readonly string[] },
    event: TaskReviewEventWrite,
  ): TaskReviewResponse<readonly TaskReviewThread[]> =>
    transact(input, () => {
      if (
        !parseTaskReviewSendRequest({
          threadIds: input.threadIds,
          operationId: event.operationId,
        })
      )
        return invalid();
      const threads: TaskReviewThread[] = [];
      for (const threadId of input.threadIds) {
        const result = append(input, threadId, event);
        if (!result.success) return result;
        threads.push(result.data);
      }
      return ok(threads);
    });
  const appendReviewEvent: TaskReviewStore['appendReviewEvent'] = (input) =>
    transact(input, () => append(input, input.threadId, input.event));
  const createThread = (
    input: TaskReviewWriteContext & TaskReviewCreateThreadRequest,
    target: string | null,
  ) =>
    transact(input, () => {
      const parsed = parseTaskReviewCreateThreadRequest({
        artifact: input.artifact,
        anchor: input.anchor,
        body: input.body,
        operationId: input.operationId,
        ...(input.quote !== undefined ? { quote: input.quote } : {}),
      });
      if (!parsed || input.author.kind !== 'person') return invalid();
      const { anchor } = parsed;
      const prior = listThreadEntries(input, target)
        .flatMap((entry) =>
          entry.status === 'available' ? [entry.thread] : [],
        )
        .find((thread) => thread.operationId === input.operationId);
      if (
        !prior &&
        db
          .prepare(
            'SELECT 1 FROM task_review_threads WHERE task_id = ? AND task_created_at = ? AND operation_id = ?',
          )
          .get(input.taskId, input.taskCreatedAt, input.operationId)
      )
        return reviewRefusal(
          'unavailable',
          'The review thread for that operation is unavailable. Nothing was written.',
        );
      if (prior)
        return isDeepStrictEqual(
          {
            artifact: prior.artifact,
            anchor: prior.anchor,
            body:
              prior.events[0]?.kind === 'comment'
                ? prior.events[0].body
                : undefined,
            author: prior.author,
            quote: prior.quote,
          },
          {
            artifact: input.artifact,
            anchor,
            body: input.body,
            author: input.author,
            quote:
              anchor.kind === 'text-quote'
                ? anchor.exact
                : anchor.kind === 'block'
                  ? input.quote
                  : undefined,
          },
        )
          ? ok(prior)
          : conflict();
      const count = Number(
        (
          db
            .prepare(
              'SELECT COUNT(*) AS n FROM task_review_threads WHERE task_id = ? AND task_created_at = ?',
            )
            .get(input.taskId, input.taskCreatedAt) as { n: number }
        ).n,
      );
      if (
        checkTaskReviewCapacity({
          threads: count + 1,
          events: 1,
          captures: 0,
          captureHomeBytes: 0,
        })
      )
        return reviewRefusal(
          'thread-limit',
          'This Task has reached its thread limit.',
        );
      const threadId = randomUUID();
      db.prepare(`INSERT INTO task_review_threads (thread_id, project_id, task_id, task_created_at, ordinal, artifact_kind, artifact_id, artifact_session_id, artifact_revision, artifact_digest, anchor_kind, anchor_json, quote, author_kind, author_id, operation_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        threadId,
        input.projectId,
        input.taskId,
        input.taskCreatedAt,
        count + 1,
        input.artifact.kind,
        input.artifact.kind === 'answer'
          ? input.artifact.turnId
          : input.artifact.id,
        input.artifact.kind === 'answer' ? input.artifact.sessionId : null,
        String(input.artifact.revision),
        input.artifact.digest,
        anchor.kind,
        JSON.stringify(anchor),
        anchor.kind === 'text-quote'
          ? anchor.exact
          : anchor.kind === 'block'
            ? (input.quote ?? null)
            : null,
        input.author.kind,
        authorId(input.author),
        input.operationId,
        new Date().toISOString(),
      );
      if (target !== null)
        db.prepare(
          'INSERT INTO task_review_shared_answers (thread_id, target) VALUES (?, ?)',
        ).run(threadId, target);
      insertEvent(threadId, 1, input.author, {
        kind: 'comment',
        body: input.body,
        operationId: input.operationId,
      });
      return ok(readThread({ ...input, threadId }, target)!);
    });
  const memberWrite = (
    target: SharedAnswerReviewTarget,
    write: TaskReviewWriteContext,
  ) =>
    write.author.kind === 'person' &&
    text(target.shareId, 160) &&
    isSharedResultRef(target.reference) &&
    target.reference.taskId === write.taskId &&
    target.reference.projectId === write.projectId &&
    target.reference.taskCreatedAt === write.taskCreatedAt;
  const listAcceptedAnswers = (scope: SharedReviewScope) => {
    const rows = db
      .prepare(`SELECT conversation_id, reference_json, approver_id, accepted_at
      FROM task_review_shared_acceptances
      WHERE project_id = ? AND task_id = ? AND task_created_at = ? AND share_id = ?`)
      .all(
        scope.projectId,
        scope.taskId,
        scope.taskCreatedAt,
        scope.shareId,
      ) as {
      conversation_id: string;
      reference_json: string;
      approver_id: string;
      accepted_at: string;
    }[];
    return rows.map((row) => {
      const value = {
        reference: JSON.parse(row.reference_json),
        approverId: row.approver_id,
        acceptedAt: row.accepted_at,
      };
      if (
        !isSharedAnswerAcceptance(value) ||
        value.reference.conversationId !== row.conversation_id ||
        value.reference.projectId !== scope.projectId ||
        value.reference.taskId !== scope.taskId ||
        value.reference.taskCreatedAt !== scope.taskCreatedAt
      )
        throw new Error('Invalid shared answer decision');
      return value;
    });
  };
  return {
    listAcceptedAnswers,
    acceptSharedAnswer: (input) =>
      transact(input, () => {
        const { reference, author, projectId, taskId, taskCreatedAt, shareId } =
          input;
        if (author.kind !== 'person' || !text(shareId, 160)) return invalid();
        const decision = {
          reference,
          approverId: author.principalId,
          acceptedAt: new Date().toISOString(),
        };
        if (
          !isSharedAnswerAcceptance(decision) ||
          reference.projectId !== projectId ||
          reference.taskId !== taskId ||
          reference.taskCreatedAt !== taskCreatedAt
        )
          return invalid();
        const prior = listAcceptedAnswers(input).find(
          (item) => item.reference.conversationId === reference.conversationId,
        );
        if (prior)
          return prior.approverId === author.principalId &&
            isDeepStrictEqual(prior.reference, reference)
            ? ok(prior)
            : conflict();
        db.prepare(`INSERT INTO task_review_shared_acceptances
        (project_id, task_id, task_created_at, share_id, conversation_id, reference_json, approver_id, accepted_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
          projectId,
          taskId,
          taskCreatedAt,
          shareId,
          reference.conversationId,
          JSON.stringify(reference),
          author.principalId,
          decision.acceptedAt,
        );
        return ok(decision);
      }),
    readThreadById: (threadId) => {
      const row = db
        .prepare(`SELECT t.* FROM task_review_threads t
          LEFT JOIN task_review_shared_answers a ON a.thread_id = t.thread_id
          WHERE t.thread_id = ? AND a.target IS NULL`)
        .get(threadId) as ThreadRow | undefined;
      return row ? fromRow(row) : undefined;
    },
    readThread: (input) => readThread(input, null),
    listThreadEntries: (input) => listThreadEntries(input, null),
    listSharedAnswerEntries: (target) =>
      listThreadEntries(target.reference, targetKey(target)),
    createSharedAnswerThread: (target, write, input) => {
      const parsed = parseSharedAnswerReviewCreate(input);
      if (!parsed || !memberWrite(target, write)) return invalid();
      const { sessionId, turnId, contentDigest } = target.reference;
      return createThread(
        {
          ...write,
          ...parsed,
          artifact: {
            kind: 'answer',
            sessionId,
            turnId,
            revision: turnId,
            digest: `sha256:${contentDigest}`,
          },
          operationId: sharedOperation(write.author, parsed.operationId),
        },
        targetKey(target),
      );
    },
    appendSharedAnswerEvent: (target, write, threadId, event) => {
      const parsed = parseSharedAnswerReviewAppend(event);
      if (!parsed || !memberWrite(target, write)) return invalid();
      const key = targetKey(target);
      return transact(write, () =>
        append(
          write,
          threadId,
          {
            ...parsed,
            operationId: sharedOperation(write.author, parsed.operationId),
          },
          key,
        ),
      );
    },
    listCaptures,
    createThread: (input) => createThread(input, null),
    appendReviewEvent,
    recordSend: (input) =>
      batch(input, {
        kind: 'sent',
        deliveryKey: input.deliveryKey,
        operationId: input.operationId,
      }),
    recordSendFailed: (input) =>
      input.author.kind !== 'person'
        ? invalid()
        : batch(input, {
            kind: 'send-failed',
            deliveryKey: input.deliveryKey,
            reason: input.reason,
            operationId: input.operationId,
          }),
    createCapture: (input) =>
      transact(input, () => {
        const metadata = parseTaskCapture({
          captureId: 'pending',
          projectId: input.projectId,
          taskId: input.taskId,
          taskCreatedAt: input.taskCreatedAt,
          sourceKind: input.sourceKind,
          sourceSessionId: input.sourceSessionId,
          commit: input.commit,
          mediaType: input.mediaType,
          byteLength: input.byteLength,
          digest: input.digest,
          author: input.author,
          operationId: input.operationId,
          createdAt: new Date().toISOString(),
          ...(input.pageUrl !== undefined ? { pageUrl: input.pageUrl } : {}),
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.width !== undefined ? { width: input.width } : {}),
          ...(input.height !== undefined ? { height: input.height } : {}),
        });
        if (!metadata) return invalid();
        const captures = listCaptures(input);
        const prior = captures.find((c) => c.operationId === input.operationId);
        const candidate = {
          sourceKind: input.sourceKind,
          sourceSessionId: input.sourceSessionId,
          commit: input.commit,
          mediaType: input.mediaType,
          byteLength: input.byteLength,
          digest: input.digest,
          author: input.author,
          operationId: input.operationId,
          ...(input.pageUrl !== undefined ? { pageUrl: input.pageUrl } : {}),
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.width !== undefined ? { width: input.width } : {}),
          ...(input.height !== undefined ? { height: input.height } : {}),
        };
        if (prior) {
          const {
            captureId: _id,
            createdAt: _at,
            taskId: _task,
            taskCreatedAt: _inc,
            projectId: _project,
            ...payload
          } = prior;
          return isDeepStrictEqual(payload, candidate) ? ok(prior) : conflict();
        }
        if (captures.length >= LIMITS.capturesPerTask)
          return reviewRefusal(
            'capture-limit',
            'This Task has reached its capture limit.',
          );
        const home = db
          .prepare(
            'SELECT COALESCE(SUM(bytes), 0) AS n FROM (SELECT MAX(byte_length) AS bytes FROM task_review_captures GROUP BY digest)',
          )
          .get() as { n: number };
        const existing = db
          .prepare(
            'SELECT byte_length FROM task_review_captures WHERE digest = ? LIMIT 1',
          )
          .get(input.digest) as { byte_length: number } | undefined;
        if (existing && existing.byte_length !== input.byteLength)
          return invalid();
        if (
          Number(home.n) + (existing ? 0 : input.byteLength) >
          LIMITS.captureHomeBytes
        )
          return reviewRefusal(
            'capture-home-limit',
            'Capture metadata has reached the home byte limit.',
          );
        const captureId = randomUUID();
        db.prepare(`INSERT INTO task_review_captures (capture_id, project_id, task_id, task_created_at, source_kind, source_session_id, page_url, commit_sha, media_type, byte_length, digest, width, height, label, author_kind, author_id, operation_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          captureId,
          input.projectId,
          input.taskId,
          input.taskCreatedAt,
          input.sourceKind,
          input.sourceSessionId,
          input.pageUrl ?? null,
          input.commit,
          input.mediaType,
          input.byteLength,
          input.digest,
          input.width ?? null,
          input.height ?? null,
          input.label ?? null,
          input.author.kind,
          authorId(input.author),
          input.operationId,
          new Date().toISOString(),
        );
        return ok(listCaptures(input).find((c) => c.captureId === captureId)!);
      }),
  };
}
