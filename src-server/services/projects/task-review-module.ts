import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isWellFormedUnicode } from '@kontourai/station-contracts/task-graph';
import {
  checkAnchorForArtifact,
  countThreads,
  deriveThreadState,
  deriveThreadView,
  matchesTaskReviewFilter,
  normalizeTaskReviewText,
  parseSharedAnswerReviewAppend,
  parseSharedAnswerReviewCreate,
  parseTaskReviewQuote,
  prepareTaskReviewDocument,
  type SharedAnswerReviewAnchor,
  type SharedAnswerReviewAppend,
  type SharedAnswerReviewCreate,
  type SharedAnswerReviewEvent,
  type SharedAnswerReviewThread,
  summarizeThreadView,
  TASK_REVIEW_LIMITS,
  TASK_REVIEW_VERSION,
  type TaskReviewArtifactRef,
  type TaskReviewAuthor,
  type TaskReviewAuthorIdentity,
  type TaskReviewCreateThreadRequest,
  type TaskReviewCurrentArtifact,
  type TaskReviewDocument,
  type TaskReviewFailure,
  type TaskReviewFilter,
  type TaskReviewItem,
  type TaskReviewLead,
  type TaskReviewLeadTurn,
  type TaskReviewRefusalCode,
  type TaskReviewThread,
  type TaskReviewThreadSummary,
  type TaskReviewThreadView,
  type TaskReviewView,
} from '@kontourai/station-contracts/task-review';
import {
  isSharedResultRef,
  type SharedResultRef,
  type SharedReviewSelectionItem,
} from '@kontourai/station-contracts/task-room-work';
import { z } from 'zod/v3';
import type { TaskReviewAccess } from '../orchestration/project-task-room-runtime.js';
import type { TaskMemoryStore } from '../orchestration/task-memory-store.js';
import type {
  SharedAnswerReviewTarget,
  TaskReviewEventWrite,
  TaskReviewStore,
  TaskReviewStoredThread,
} from '../orchestration/task-review-store.js';
import type { TaskOutputModule } from './task-output-module.js';

/** UTF-8 bytes as well as the contract's UTF-16 bound; oversize content is refused. */
export const TASK_REVIEW_ITEM_MAX_BYTES = TASK_REVIEW_LIMITS.documentChars;
export class TaskReviewError extends Error {
  readonly response: TaskReviewFailure;
  constructor(
    readonly code: TaskReviewRefusalCode,
    message: string,
  ) {
    super(message);
    this.response = { success: false, code, error: message };
  }
}
/** The shared Task owner rechecks account, Device, membership, publication
 * and preview synchronously inside the SQLite transaction. */
export interface SharedAnswerReviewAccess extends SharedAnswerReviewTarget {
  readonly actorId: string;
  current(): boolean;
  read(): Promise<{ reference: SharedResultRef; markdown: string } | undefined>;
}

function unavailableAnswer(): never {
  throw new TaskReviewError('not-found', 'Shared answer unavailable.');
}

function checkReviewQuote(
  body: string | undefined,
  anchor: Extract<SharedAnswerReviewAnchor, { kind: 'text-quote' }>,
) {
  if (
    body === undefined ||
    body.slice(anchor.start, anchor.end) !== anchor.exact ||
    body.slice(
      Math.max(0, anchor.start - anchor.prefix.length),
      anchor.start,
    ) !== anchor.prefix ||
    body.slice(anchor.end, anchor.end + anchor.suffix.length) !== anchor.suffix
  )
    throw new TaskReviewError(
      'anchor-mismatch',
      'The quote does not occur at that position in this revision.',
    );
}

async function openSharedAnswer(access: SharedAnswerReviewAccess) {
  const { actorId, shareId } = access;
  if (
    !z.string().uuid().safeParse(shareId).success ||
    typeof actorId !== 'string' ||
    !actorId.trim() ||
    actorId.length > TASK_REVIEW_LIMITS.authorIdChars ||
    !isSharedResultRef(access.reference)
  )
    unavailableAnswer();
  const reference = structuredClone(access.reference);
  const stillGranted = access.current.bind(access);
  const current = () =>
    stillGranted() === true &&
    access.actorId === actorId &&
    access.shareId === shareId &&
    isDeepStrictEqual(access.reference, reference);
  if (!current()) unavailableAnswer();
  const answer = await access.read();
  if (
    !current() ||
    !answer ||
    !isDeepStrictEqual(answer.reference, reference) ||
    typeof answer.markdown !== 'string' ||
    answer.markdown.length > TASK_REVIEW_LIMITS.documentChars ||
    !isWellFormedUnicode(answer.markdown) ||
    hash(answer.markdown) !== `sha256:${reference.contentDigest}`
  )
    unavailableAnswer();
  const text = boundedText(answer.markdown);
  const { projectId, taskId, taskCreatedAt } = reference;
  const write = {
    projectId,
    taskId,
    taskCreatedAt,
    author: { kind: 'person', principalId: actorId } as const,
    beforeCommit: current,
  };
  const project = (thread: TaskReviewThread): SharedAnswerReviewThread => {
    const { artifact, anchor } = thread;
    if (
      thread.projectId !== projectId ||
      thread.taskId !== taskId ||
      thread.taskCreatedAt !== taskCreatedAt ||
      artifact.kind !== 'answer' ||
      artifact.sessionId !== reference.sessionId ||
      artifact.turnId !== reference.turnId ||
      artifact.revision !== reference.turnId ||
      artifact.digest !== `sha256:${reference.contentDigest}` ||
      (anchor.kind !== 'whole' && anchor.kind !== 'text-quote') ||
      !thread.events.length
    )
      unavailableAnswer();
    if (anchor.kind === 'text-quote') checkReviewQuote(text, anchor);
    const state = deriveThreadState(thread.events);
    if (state !== 'open' && state !== 'resolved') unavailableAnswer();
    const events = thread.events.map((event): SharedAnswerReviewEvent => {
      if (event.author.kind !== 'person' || event.threadId !== thread.threadId)
        unavailableAnswer();
      const author = {
        actorId: event.author.principalId,
        createdAt: event.createdAt,
      };
      switch (event.kind) {
        case 'comment':
        case 'reply':
          return { ...author, kind: event.kind, body: event.body };
        case 'resolved':
          return { ...author, kind: event.kind, reason: event.reason };
        case 'reopened':
          return {
            ...author,
            kind: event.kind,
            ...(event.reason ? { reason: event.reason } : {}),
          };
        default:
          return unavailableAnswer();
      }
    });
    return { threadId: thread.threadId, anchor, state, events };
  };
  return { target: { shareId, reference }, write, text, project, current };
}

interface Dependencies {
  logger: { warn(message: string, meta?: Record<string, unknown>): void };
  store: TaskReviewStore;
  readAuthors?(
    authors: readonly TaskReviewAuthor[],
    request: Request,
  ): readonly TaskReviewAuthorIdentity[];
  /** Read current inbox standing on every projection, including cache hits. */
  deliveryStatusFor?(
    threadId: string,
    deliveryKey: string,
  ): 'confirmed' | 'unconfirmed';
  /** The Task's live lead; undefined for a reader who may not open its chat. */
  readLead?(
    taskId: string,
    request: Request,
  ): Promise<TaskReviewLead | undefined>;
  /** The turn a delivery reached, under the same rule as {@link readLead}. */
  readLeadTurn?(
    threadId: string,
    deliveryKey: string,
    request: Request,
  ): TaskReviewLeadTurn | undefined;
  memory: Pick<TaskMemoryStore, 'readSummary'>;
  outputs: Pick<TaskOutputModule, 'list' | 'read' | 'readContent'>;
  readPlan(
    taskId: string,
    request: Request,
  ): Promise<
    | {
        kind: 'available';
        documentId: string;
        revision: string;
        text: string;
      }
    | { kind: 'unavailable' }
  >;
  readPlanOrdinals?(
    taskId: string,
    request: Request,
    revision: string,
    revisions: readonly string[],
  ): Promise<Readonly<Record<string, number>> | undefined>;
  freezePlan(input: {
    taskId: string;
    documentId: string;
    workingRevision: string;
    beforeCommit: () => boolean;
  }): Promise<boolean>;
  /** Optional selector confines mutation/item reads to one structured answer identity. */
  readAnswers(
    taskId: string,
    request: Request,
    itemId?: string,
  ): Promise<readonly { sessionId: string; turnId: string; text: string }[]>;
}
type Artifact = { item: TaskReviewItem; current: TaskReviewCurrentArtifact };
const emptyCounts = () => ({ open: 0, outdated: 0, resolved: 0 });
const hash = (text: string): `sha256:${string}` =>
  `sha256:${createHash('sha256').update(text).digest('hex')}`;
const artifactId = (ref: TaskReviewArtifactRef) =>
  ref.kind === 'answer' ? JSON.stringify([ref.sessionId, ref.turnId]) : ref.id;
const key = (kind: string, id: string) => JSON.stringify([kind, id]);
const assertCurrent = (access: TaskReviewAccess) => {
  if (!access.write.beforeCommit())
    throw new TaskReviewError('not-found', 'Task not found.');
};
function boundedText(text: string): string {
  if (
    text.length > TASK_REVIEW_LIMITS.documentChars ||
    Buffer.byteLength(text, 'utf8') > TASK_REVIEW_ITEM_MAX_BYTES
  )
    throw new TaskReviewError(
      'artifact-unavailable',
      `Review text exceeds the ${TASK_REVIEW_ITEM_MAX_BYTES}-byte limit.`,
    );
  return normalizeTaskReviewText(text);
}

/** Bounded retained payload estimates include UTF-16 strings and numeric line offsets. */
class ReviewCache<T> {
  private readonly entries = new Map<string, { value: T; bytes: number }>();
  private bytes = 0;
  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
  ) {}
  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }
  set(key: string, value: T, payloadBytes: number): void {
    const prior = this.entries.get(key);
    if (prior) {
      this.bytes -= prior.bytes;
      this.entries.delete(key);
    }
    const bytes = payloadBytes + key.length * 2 + 256;
    if (bytes > this.maxBytes) return;
    while (
      this.entries.size >= this.maxEntries ||
      this.bytes + bytes > this.maxBytes
    ) {
      const oldest = this.entries.keys().next().value!;
      this.bytes -= this.entries.get(oldest)!.bytes;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { value, bytes });
    this.bytes += bytes;
  }
}

/** Read-time artifact resolution. Review writes reach only its SQLite store. */
export class TaskReviewModule {
  private readonly artifactDigests = new ReviewCache<`sha256:${string}`>(
    2000,
    1024 * 1024,
  );
  private readonly textRevisions = new ReviewCache<{
    digest: `sha256:${string}`;
    text: string;
    prepared: TaskReviewDocument | null;
  }>(16, 8 * 1024 * 1024);
  private readonly threadViews = new ReviewCache<{
    key: string;
    view: Omit<TaskReviewThreadView, 'events' | 'deliveryStatus'>;
  }>(2000, 8 * 1024 * 1024);
  private readonly planOrdinals = new ReviewCache<{
    values: Readonly<Record<string, number>>;
    requested: readonly string[];
  }>(16, 1024 * 1024);
  private readonly unavailableWarnings = new ReviewCache<true>(
    2000,
    1024 * 1024,
  );
  constructor(private readonly deps: Dependencies) {}

  private revisionText(
    access: TaskReviewAccess,
    kind: string,
    id: string,
    revision: string | number,
    raw: string,
  ) {
    const cacheKey = JSON.stringify([
      access.write.taskId,
      access.write.taskCreatedAt,
      kind,
      id,
      revision,
    ]);
    const cached = this.textRevisions.get(cacheKey);
    if (cached) return cached;
    const prepared = prepareTaskReviewDocument(raw);
    const text = prepared?.text ?? normalizeTaskReviewText(raw);
    const result = { digest: hash(text), text, prepared };
    if (prepared)
      this.textRevisions.set(
        cacheKey,
        result,
        text.length * 2 +
          prepared.lineStarts.length * 8 +
          result.digest.length * 2,
      );

    return result;
  }

  private answerDigest(
    access: TaskReviewAccess,
    id: string,
    turnId: string,
    text: string,
  ): `sha256:${string}` {
    const cacheKey = JSON.stringify([
      access.write.taskId,
      access.write.taskCreatedAt,
      id,
      turnId,
    ]);
    const cached = this.artifactDigests.get(cacheKey);
    if (cached) return cached;
    const digest = hash(normalizeTaskReviewText(text));
    this.artifactDigests.set(cacheKey, digest, digest.length * 2);
    return digest;
  }

  private derive(
    thread: TaskReviewThread,
    current: TaskReviewCurrentArtifact,
  ): TaskReviewThreadView {
    const cacheKey = JSON.stringify([
      thread.events.length,
      current.status,
      current.status === 'available' ? current.kind : undefined,
      current.status === 'available' ? current.revision : undefined,
      current.status === 'available' && current.kind === 'output'
        ? current.newerOutputWithSamePath
        : undefined,
    ]);
    const cached = this.threadViews.get(thread.threadId);
    let view: TaskReviewThreadView;
    if (cached?.key === cacheKey) {
      view = { ...cached.view, events: thread.events };
    } else {
      view = deriveThreadView(thread, current);
      const {
        events: _events,
        deliveryStatus: _deliveryStatus,
        ...cachedView
      } = view;
      const entry = { key: cacheKey, view: cachedView };
      this.threadViews.set(
        thread.threadId,
        entry,
        JSON.stringify(entry).length * 2,
      );
    }
    // Inbox standing can change without a new review event or artifact revision.
    if (view.baseState !== 'sent' || view.deliveryKey === undefined)
      return view;
    let deliveryStatus: 'confirmed' | 'unconfirmed' = 'unconfirmed';
    try {
      deliveryStatus =
        this.deps.deliveryStatusFor?.(thread.threadId, view.deliveryKey) ??
        'unconfirmed';
    } catch (error) {
      this.deps.logger.warn('task review delivery status unavailable', {
        threadId: thread.threadId,
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
    return { ...view, deliveryStatus };
  }

  private unavailable(
    entry: {
      threadId: string;
      ordinal: number;
      eventCount: number;
      artifact?: TaskReviewArtifactRef;
    },
    error: unknown,
  ): TaskReviewThreadSummary {
    const warningKey = JSON.stringify([entry.threadId, entry.eventCount]);
    if (!this.unavailableWarnings.get(warningKey)) {
      this.unavailableWarnings.set(warningKey, true, 0);
      this.deps.logger.warn('task review thread unavailable', {
        threadId: entry.threadId,
        eventCount: entry.eventCount,
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
    return {
      status: 'unavailable',
      state: 'unavailable',
      threadId: entry.threadId,
      ordinal: entry.ordinal,
      eventCount: entry.eventCount,
      ...(entry.artifact ? { artifact: entry.artifact } : {}),
    };
  }

  private summaries(
    access: TaskReviewAccess,
    artifacts: Map<string, Artifact>,
    target?: { kind: string; id: string },
    entries = this.deps.store.listThreadEntries(access.write),
  ): TaskReviewThreadSummary[] {
    return entries
      .filter(
        (entry) =>
          !target ||
          (entry.status === 'available' &&
            entry.thread.artifact.kind === target.kind &&
            artifactId(entry.thread.artifact) === target.id),
      )
      .map((entry: TaskReviewStoredThread) => {
        if (entry.status === 'unavailable')
          return this.unavailable(entry, entry.error);
        const { thread } = entry;
        try {
          const current = artifacts.get(
            key(thread.artifact.kind, artifactId(thread.artifact)),
          )?.current ?? { status: 'unavailable' as const };
          return summarizeThreadView(this.derive(thread, current));
        } catch (error) {
          return this.unavailable(
            { ...thread, eventCount: thread.events.length },
            error,
          );
        }
      });
  }

  private async artifacts(
    access: TaskReviewAccess,
    request: Request,
    target?: { kind: string; id: string },
    content = false,
  ): Promise<Map<string, Artifact>> {
    const { taskId } = access.write;
    const artifacts = new Map<string, Artifact>();
    const wants = (kind: string) => !target || target.kind === kind;
    const add = (item: TaskReviewItem, current: TaskReviewCurrentArtifact) => {
      if (!target || (target.kind === item.kind && target.id === item.id))
        artifacts.set(key(item.kind, item.id), { item, current });
    };
    const unavailable = (
      kind: TaskReviewItem['kind'],
      id: string,
      label: string,
    ) =>
      add(
        { kind, id, label, status: 'unavailable', counts: emptyCounts() },
        { status: 'unavailable' },
      );
    if (wants('plan')) {
      const plan = await this.deps
        .readPlan(taskId, request)
        .catch(() => ({ kind: 'unavailable' as const }));
      if (plan.kind === 'available') {
        const cached = this.revisionText(
          access,
          'plan',
          plan.documentId,
          plan.revision,
          plan.text,
        );
        add(
          {
            kind: 'plan',
            id: plan.documentId,
            label: 'Plan',
            status: 'available',
            counts: emptyCounts(),
            ...(content ? { text: boundedText(plan.text) } : {}),
            artifact: {
              kind: 'plan',
              id: plan.documentId,
              revision: plan.revision,
              digest: cached.digest,
            },
          },
          {
            status: 'available',
            kind: 'plan',
            revision: plan.revision,
            text: cached.text,
            preparedDocument: cached.prepared,
          },
        );
      } else unavailable('plan', target?.id ?? 'plan', 'Plan');
    }
    if (wants('summary')) {
      const summary = this.deps.memory.readSummary(access.write);
      if (summary) {
        const cached = this.revisionText(
          access,
          'summary',
          'summary',
          summary.revision,
          summary.text,
        );
        add(
          {
            kind: 'summary',
            id: 'summary',
            label: 'Summary',
            status: 'available',
            counts: emptyCounts(),
            ...(content ? { text: boundedText(summary.text) } : {}),
            artifact: {
              kind: 'summary',
              id: 'summary',
              revision: summary.revision,
              digest: cached.digest,
            },
          },
          {
            status: 'available',
            kind: 'summary',
            revision: summary.revision,
            text: cached.text,
            preparedDocument: cached.prepared,
          },
        );
      } else unavailable('summary', 'summary', 'Summary');
    }
    if (wants('output')) {
      // One owner listing supplies all immutable metadata and same-path provenance.
      const outputs = await this.deps.outputs.list(taskId).catch(() => []);
      for (const [index, output] of outputs.entries()) {
        if (target && target.id !== output.id) continue;
        const revision = output.materialization.digest;
        let text: string | undefined;
        if (content) {
          if (output.materialization.byteLength > TASK_REVIEW_ITEM_MAX_BYTES)
            throw new TaskReviewError(
              'artifact-unavailable',
              `Review text exceeds the ${TASK_REVIEW_ITEM_MAX_BYTES}-byte limit.`,
            );
          if (
            !/^(text\/|application\/(json|xml))/.test(
              output.materialization.mediaType,
            )
          )
            throw new TaskReviewError(
              'artifact-unavailable',
              'This output has no review text; use a whole-artifact comment.',
            );
          text = boundedText(
            (
              await this.deps.outputs.readContent(taskId, output.id)
            ).bytes.toString('utf8'),
          );
        }
        add(
          {
            kind: 'output',
            id: output.id,
            label: output.title,
            status: 'available',
            counts: emptyCounts(),
            ...(text !== undefined ? { text } : {}),
            artifact: {
              kind: 'output',
              id: output.id,
              revision,
              digest: revision,
            },
          },
          {
            status: 'available',
            kind: 'output',
            revision,
            newerOutputWithSamePath: outputs.some(
              (other, otherIndex) =>
                other.id !== output.id &&
                other.source.kind === 'workspace-file' &&
                output.source.kind === 'workspace-file' &&
                other.source.relativePath === output.source.relativePath &&
                (other.createdAt > output.createdAt ||
                  (other.createdAt === output.createdAt && otherIndex > index)),
            ),
          },
        );
      }
    }
    if (wants('answer')) {
      for (const answer of await this.deps
        .readAnswers(taskId, request, target?.id)
        .catch(() => [])) {
        const id = JSON.stringify([answer.sessionId, answer.turnId]);
        const digest = this.answerDigest(
          access,
          id,
          answer.turnId,
          answer.text,
        );
        add(
          {
            kind: 'answer',
            id,
            label: 'Answer',
            status: 'available',
            counts: emptyCounts(),
            ...(content ? { text: boundedText(answer.text) } : {}),
            artifact: {
              kind: 'answer',
              sessionId: answer.sessionId,
              turnId: answer.turnId,
              revision: answer.turnId,
              digest,
            },
          },
          { status: 'available', kind: 'answer', revision: answer.turnId },
        );
      }
    }
    if (wants('capture'))
      for (const capture of this.deps.store.listCaptures(access.write))
        add(
          {
            kind: 'capture',
            id: capture.captureId,
            label: capture.label ?? 'Screen',
            status: 'available',
            counts: emptyCounts(),
            capture,
            artifact: {
              kind: 'capture',
              id: capture.captureId,
              revision: capture.commit,
              digest: capture.digest,
            },
          },
          { status: 'available', kind: 'capture', revision: capture.commit },
        );
    assertCurrent(access);
    return artifacts;
  }

  private async withPlanOrdinals(
    access: TaskReviewAccess,
    request: Request,
    item: TaskReviewItem,
    threads: readonly TaskReviewThreadSummary[],
  ): Promise<TaskReviewItem> {
    if (
      item.kind !== 'plan' ||
      item.status !== 'available' ||
      !this.deps.readPlanOrdinals
    )
      return item;
    const latest = String(item.artifact.revision);
    const revisions = [
      ...new Set([
        latest,
        ...threads.flatMap((thread) => {
          const ref = thread.artifact;
          return ref?.kind === 'plan' && ref.id === item.id
            ? [String(ref.revision)]
            : [];
        }),
      ]),
    ];
    const cacheKey = JSON.stringify([
      access.write.projectId,
      access.write.taskId,
      access.write.taskCreatedAt,
      item.id,
      latest,
    ]);
    const prior = this.planOrdinals.get(cacheKey);
    const missing = revisions.filter(
      (revision) => !prior?.requested.includes(revision),
    );
    let values = prior?.values;
    if (missing.length) {
      const found = await this.deps
        .readPlanOrdinals(access.write.taskId, request, latest, missing)
        .catch(() => undefined);
      if (found) {
        const entry = {
          values: { ...prior?.values, ...found },
          requested: [...(prior?.requested ?? []), ...missing],
        };
        this.planOrdinals.set(
          cacheKey,
          entry,
          JSON.stringify(entry).length * 2,
        );
        values = entry.values;
      }
    }
    assertCurrent(access);
    const known = values;
    return {
      ...item,
      revisionOrdinals: known
        ? Object.fromEntries(
            revisions.flatMap((revision) =>
              known[revision] === undefined
                ? []
                : [[revision, known[revision]]],
            ),
          )
        : undefined,
    };
  }

  /** Synchronous check inside the single-use provider dispatch guard. */
  sharedCommentsStillOpen(
    target: SharedAnswerReviewTarget,
    selected: readonly SharedReviewSelectionItem[],
  ): boolean {
    const entries = this.deps.store.listSharedAnswerEntries(target);
    return selected.every(({ threadId, ordinal, body }) => {
      const row = entries.find(
        (entry) =>
          entry.status === 'available' && entry.thread.threadId === threadId,
      );
      if (
        row?.status !== 'available' ||
        deriveThreadState(row.thread.events) !== 'open'
      )
        return false;
      const event = row.thread.events[ordinal - 1];
      return (
        event?.ordinal === ordinal &&
        (event.kind === 'comment' || event.kind === 'reply') &&
        event.body === body
      );
    });
  }

  async readSharedAnswer(
    access: SharedAnswerReviewAccess,
  ): Promise<readonly SharedAnswerReviewThread[]> {
    const { target, project, current } = await openSharedAnswer(access);
    const threads = this.deps.store
      .listSharedAnswerEntries(target)
      .map((entry) =>
        entry.status === 'available'
          ? project(entry.thread)
          : unavailableAnswer(),
      );
    if (!current()) unavailableAnswer();
    return threads;
  }

  async createSharedAnswer(
    access: SharedAnswerReviewAccess,
    input: SharedAnswerReviewCreate,
  ): Promise<SharedAnswerReviewThread> {
    const parsed = parseSharedAnswerReviewCreate(input);
    if (!parsed)
      throw new TaskReviewError('invalid-request', 'Invalid answer comment.');
    const { target, write, project, text, current } =
      await openSharedAnswer(access);
    if (parsed.anchor.kind === 'text-quote')
      checkReviewQuote(text, parsed.anchor);
    const result = this.deps.store.createSharedAnswerThread(
      target,
      write,
      parsed,
    );
    if (!current()) unavailableAnswer();
    if (!result.success) throw new TaskReviewError(result.code, result.error);
    return project(result.data);
  }

  async appendSharedAnswer(
    access: SharedAnswerReviewAccess,
    threadId: string,
    event: SharedAnswerReviewAppend,
  ): Promise<SharedAnswerReviewThread> {
    const parsed = parseSharedAnswerReviewAppend(event);
    if (!parsed)
      throw new TaskReviewError(
        'invalid-request',
        'Invalid answer review event.',
      );
    const { target, write, project, current } = await openSharedAnswer(access);
    const result = this.deps.store.appendSharedAnswerEvent(
      target,
      write,
      threadId,
      parsed,
    );
    if (!current()) unavailableAnswer();
    if (!result.success) throw new TaskReviewError(result.code, result.error);
    return project(result.data);
  }

  async readItem(
    access: TaskReviewAccess,
    request: Request,
    kind: string,
    id: string,
  ): Promise<TaskReviewItem> {
    const entries = this.deps.store.listThreadEntries(access.write);
    const artifact = (
      await this.artifacts(access, request, { kind, id }, true)
    ).get(key(kind, id));
    if (artifact?.item.status !== 'available')
      throw new TaskReviewError('not-found', 'Review item not found.');
    const threads = this.summaries(
      access,
      new Map([[key(kind, id), artifact]]),
      { kind, id },
      entries,
    ).filter((thread) => thread.status === 'available');
    return this.withPlanOrdinals(
      access,
      request,
      { ...artifact.item, counts: countThreads(threads) },
      threads,
    );
  }

  async read(
    access: TaskReviewAccess,
    request: Request,
    state?: TaskReviewFilter,
  ): Promise<TaskReviewView> {
    const entries = this.deps.store.listThreadEntries(access.write);
    const artifacts = await this.artifacts(access, request);
    const summaries = this.summaries(access, artifacts, undefined, entries).map(
      (thread) => this.withLeadTurn(thread, request),
    );
    const threads = summaries.filter((thread) => thread.status === 'available');
    for (const thread of threads) {
      const id = artifactId(thread.artifact);
      const itemKey = key(thread.artifact.kind, id);
      if (!artifacts.has(itemKey)) {
        if (thread.artifact.kind === 'plan')
          artifacts.delete(key('plan', 'plan'));
        artifacts.set(itemKey, {
          item: {
            kind: thread.artifact.kind,
            id,
            label:
              thread.artifact.kind === 'plan' ? 'Plan' : thread.artifact.kind,
            status: 'unavailable',
            counts: emptyCounts(),
          },
          current: { status: 'unavailable' },
        });
      }
    }
    const byItem = new Map<
      string,
      Extract<TaskReviewThreadSummary, { status: 'available' }>[]
    >();
    for (const thread of threads) {
      const itemKey = key(thread.artifact.kind, artifactId(thread.artifact));
      const group = byItem.get(itemKey) ?? [];
      group.push(thread);
      byItem.set(itemKey, group);
    }
    const authorRefs = new Map<string, TaskReviewAuthor>();
    for (const thread of threads)
      for (const event of [
        thread.openingEvent,
        thread.lastDeliveryEvent,
        thread.lastEvent,
      ])
        if (event) authorRefs.set(JSON.stringify(event.author), event.author);
    const authors = this.deps.readAuthors?.([...authorRefs.values()], request);
    const lead = await this.readLead(access, request);
    assertCurrent(access);
    const responseThreads = state
      ? summaries.filter(
          (thread) =>
            thread.status === 'unavailable' ||
            matchesTaskReviewFilter(thread, state),
        )
      : summaries;
    const items = await Promise.all(
      [...artifacts.entries()].map(([itemKey, value]) =>
        this.withPlanOrdinals(
          access,
          request,
          { ...value.item, counts: countThreads(byItem.get(itemKey) ?? []) },
          responseThreads,
        ),
      ),
    );
    assertCurrent(access);
    return {
      version: TASK_REVIEW_VERSION,
      taskId: access.write.taskId,
      taskCreatedAt: access.write.taskCreatedAt,
      items,
      threads: responseThreads,
      counts: countThreads(threads),
      limits: TASK_REVIEW_LIMITS,
      ...(authors ? { authors } : {}),
      ...(lead ? { lead } : {}),
    };
  }

  private async readLead(access: TaskReviewAccess, request: Request) {
    try {
      return await this.deps.readLead?.(access.write.taskId, request);
    } catch (error) {
      this.deps.logger.warn('task review lead unavailable', {
        taskId: access.write.taskId,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return undefined;
    }
  }

  /** Read on every list, like delivery standing: a turn ends with no review event. */
  private withLeadTurn(
    thread: TaskReviewThreadSummary,
    request: Request,
  ): TaskReviewThreadSummary {
    if (
      thread.status !== 'available' ||
      thread.baseState !== 'sent' ||
      thread.deliveryKey === undefined
    )
      return thread;
    try {
      const leadTurn = this.deps.readLeadTurn?.(
        thread.threadId,
        thread.deliveryKey,
        request,
      );
      return leadTurn ? { ...thread, leadTurn } : thread;
    } catch (error) {
      this.deps.logger.warn('task review lead turn unavailable', {
        threadId: thread.threadId,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return thread;
    }
  }

  async readAgentThreads(
    access: TaskReviewAccess,
    request: Request,
    state?: TaskReviewFilter,
  ) {
    const artifacts = await this.artifacts(access, request);
    const entries = this.deps.store.listThreadEntries(access.write);
    const unavailableThreadCount = entries.filter(
      (entry) => entry.status === 'unavailable',
    ).length;
    const threads = entries.flatMap((entry) => {
      if (
        entry.status !== 'available' ||
        entry.thread.projectId !== access.write.projectId
      )
        return [];
      const current = artifacts.get(
        key(entry.thread.artifact.kind, artifactId(entry.thread.artifact)),
      )?.current ?? { status: 'unavailable' as const };
      return [this.derive(entry.thread, current)];
    });
    assertCurrent(access);
    return {
      threads: state
        ? threads.filter((thread) => matchesTaskReviewFilter(thread, state))
        : threads,
      counts: countThreads(threads),
      unavailableThreadCount,
    };
  }

  async readThread(
    access: TaskReviewAccess,
    request: Request,
    threadId: string,
  ): Promise<TaskReviewThreadView> {
    let thread: TaskReviewThread | undefined;
    try {
      thread = this.deps.store.readThread({ ...access.write, threadId });
      if (thread && thread.projectId === access.write.projectId)
        return await this.project(access, request, thread);
    } catch (error) {
      if (error instanceof TaskReviewError) throw error;
      try {
        const entry = this.deps.store
          .listThreadEntries(access.write)
          .find((entry) =>
            entry.status === 'available'
              ? entry.thread.threadId === threadId
              : entry.threadId === threadId,
          );
        if (entry)
          this.unavailable(
            entry.status === 'unavailable'
              ? entry
              : { ...entry.thread, eventCount: entry.thread.events.length },
            error,
          );
      } catch (lookupError) {
        this.deps.logger.warn('task review thread lookup failed', {
          threadId,
          errorName:
            lookupError instanceof Error
              ? lookupError.name
              : typeof lookupError,
        });
      }
      throw new TaskReviewError('unavailable', 'Review thread is unavailable.');
    }
    throw new TaskReviewError('not-found', 'Review thread not found.');
  }

  private async project(
    access: TaskReviewAccess,
    request: Request,
    thread: TaskReviewThread,
  ): Promise<TaskReviewThreadView> {
    const artifacts = await this.artifacts(access, request, {
      kind: thread.artifact.kind,
      id: artifactId(thread.artifact),
    });
    return this.derive(
      thread,
      artifacts.get(key(thread.artifact.kind, artifactId(thread.artifact)))
        ?.current ?? { status: 'unavailable' },
    );
  }

  async create(
    access: TaskReviewAccess,
    request: Request,
    input: TaskReviewCreateThreadRequest,
  ): Promise<TaskReviewThreadView> {
    const prior = this.deps.store
      .listThreadEntries(access.write)
      .flatMap((entry) => (entry.status === 'available' ? [entry.thread] : []))
      .find((t) => t.operationId === input.operationId);
    let quote = prior?.quote;
    let current: TaskReviewCurrentArtifact | undefined;
    if (!prior) {
      const id = artifactId(input.artifact);
      const selected = (
        await this.artifacts(
          access,
          request,
          { kind: input.artifact.kind, id },
          input.anchor.kind !== 'whole' && input.anchor.kind !== 'region',
        )
      ).get(key(input.artifact.kind, id));
      const item = selected?.item;
      if (item?.status !== 'available')
        throw new TaskReviewError(
          'artifact-unavailable',
          'The current artifact is unavailable.',
        );
      current = selected?.current;
      if (
        item.artifact.revision !== input.artifact.revision ||
        item.artifact.digest !== input.artifact.digest
      )
        throw new TaskReviewError(
          'anchor-mismatch',
          'Reload the current artifact before commenting.',
        );
      if (!checkAnchorForArtifact(item.kind, input.anchor))
        throw new TaskReviewError(
          'anchor-mismatch',
          'The anchor does not match this artifact.',
        );
      const body = item.text;
      const anchor = input.anchor;
      if (anchor.kind === 'text-quote') {
        checkReviewQuote(body, anchor);
        quote = anchor.exact;
      } else if (anchor.kind === 'block') {
        const lines = body?.split('\n');
        if (!lines || anchor.endLine > lines.length)
          throw new TaskReviewError(
            'anchor-mismatch',
            'The block is outside this artifact.',
          );
        quote = lines.slice(anchor.startLine - 1, anchor.endLine).join('\n');
        if (parseTaskReviewQuote(quote) === null)
          throw new TaskReviewError(
            'anchor-mismatch',
            'The block must contain 1–2000 characters; select a nonempty, smaller block.',
          );
      }
    }
    if (
      input.anchor.kind === 'block' &&
      input.quote !== undefined &&
      input.quote !== quote
    )
      throw new TaskReviewError(
        'anchor-mismatch',
        'The retained quote does not match the selected block.',
      );
    assertCurrent(access);
    if (
      !prior &&
      input.artifact.kind === 'plan' &&
      !(await this.deps.freezePlan({
        taskId: access.write.taskId,
        documentId: input.artifact.id,
        workingRevision: input.artifact.revision,
        beforeCommit: access.write.beforeCommit,
      }))
    )
      throw new TaskReviewError(
        'artifact-unavailable',
        'This plan revision could not be saved to revision history, which may be full or unavailable.',
      );
    assertCurrent(access);
    const result = this.deps.store.createThread({
      ...access.write,
      ...input,
      ...(input.anchor.kind === 'block' && quote !== undefined
        ? { quote }
        : {}),
    });
    if (!result.success) throw new TaskReviewError(result.code, result.error);
    return current
      ? this.derive(result.data, current)
      : this.project(access, request, result.data);
  }

  async append(
    access: TaskReviewAccess,
    request: Request,
    threadId: string,
    event: TaskReviewEventWrite,
  ): Promise<TaskReviewThreadView> {
    const result = this.deps.store.appendReviewEvent({
      ...access.write,
      threadId,
      event,
    });
    if (!result.success) throw new TaskReviewError(result.code, result.error);
    return this.project(access, request, result.data);
  }
}
