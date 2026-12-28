import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ProjectMembershipScope } from '@kontourai/station-contracts/project-membership';
import {
  PROJECT_ROOM_LIMITS,
  type ProjectRoomActor,
  type ProjectRoomAgentRequest,
  type ProjectRoomAgentRequestInput,
  parseProjectRoomAgentRequestInput,
} from '@kontourai/station-contracts/project-room';
import { z } from 'zod/v3';
import { eraseRows, overwriteDeletedText } from '../../utils/erase-rows.js';
import { openPrivateSqlite } from '../../utils/private-sqlite.js';
import {
  type ProjectRoomTaskContext,
  ROOM_TASK_CONTEXT_LIMITS,
  type RoomTaskSnapshot,
  roomTaskSnapshotSchema,
  sameRoomTaskScope,
} from './project-room-agent-task-context.js';
import type { ProjectRoomCoordinator } from './project-room-coordinator.js';
import { roomAnswerFacts } from './project-room-facts.js';
import { ProjectRoomRefusal, ProjectRoomStore } from './project-room-store.js';

export interface ProjectRoomAgentAuthority {
  scope: ProjectMembershipScope;
  /** The channel the request lives in; absent means the Project's default room. */
  channelId?: string;
  requester: ProjectRoomActor;
  executionRoot: string;
  taskContext?: ProjectRoomTaskContext;
  /** Must reject changed incarnation, membership execute, compute grant, or root. Synchronous at SQLite commit. */
  assertCurrent(): void;
  /** Refresh request/account authority after asynchronous provider work. */
  refresh?(): Promise<void>;
}
export interface ProjectRoomAgentCapture {
  scope: ProjectMembershipScope;
  requester: ProjectRoomActor;
  executionRoot: string;
  sessionId: string;
  correlationId: string;
  agentId: string;
  agentLabel: string;
  checkpoint: { roomId: string; lastSeq: number };
  context: string;
  /** Missing on legacy captures means unavailable, never an empty inventory. */
  taskSnapshot?: RoomTaskSnapshot;
  digest: string;
}
export interface ProjectRoomAgentExecution {
  prepare(
    agentId: string,
    authority: ProjectRoomAgentAuthority,
  ): Promise<{ label: string }>;
  launch(
    capture: ProjectRoomAgentCapture,
    recheck: () => void,
    refresh?: () => Promise<void>,
  ): Promise<void>;
  answer(
    capture: ProjectRoomAgentCapture,
  ): Promise<{ turnId: string; text: string } | { failed: true } | null>;
  cancel(capture: ProjectRoomAgentCapture): Promise<void>;
}
export type ProjectRoomAgentFailure =
  | 'agent_unavailable'
  | 'launch_uncertain'
  | 'execution_failed'
  | 'publication_failed';
const failureSchema = z.enum([
  'agent_unavailable',
  'launch_uncertain',
  'execution_failed',
  'publication_failed',
]);
export type ProjectRoomAgentHandle = {
  failure?: ProjectRoomAgentFailure;
} & Omit<ProjectRoomAgentRequest, 'sessionId' | 'executionCorrelationId'>;
const publicHandle = ({
  sessionId: _session,
  executionCorrelationId: _correlation,
  ...handle
}: ProjectRoomAgentRequest): ProjectRoomAgentHandle => handle;
const stableIntent = (requestId: string, turnId: string) => {
  const hex = createHash('sha256')
    .update(JSON.stringify([requestId, turnId]))
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
const captureSchema = z
  .object({
    scope: z
      .object({
        stationId: z.string().min(1),
        localProjectId: z.string().min(1),
        localProjectSlug: z.string().min(1),
        portableProjectId: z.string().min(1),
      })
      .strict(),
    requester: z
      .object({
        kind: z.literal('person'),
        id: z.string().min(1),
        displayName: z.string().min(1),
      })
      .strict(),
    executionRoot: z.string().min(1),
    sessionId: z.string().uuid(),
    correlationId: z.string().uuid(),
    agentId: z.string().min(1),
    agentLabel: z.string().min(1),
    checkpoint: z
      .object({
        roomId: z.string().uuid(),
        lastSeq: z.number().int().nonnegative(),
      })
      .strict(),
    context: z
      .string()
      .refine(
        (value) => Buffer.byteLength(value) <= PROJECT_ROOM_LIMITS.textBytes,
      ),
    taskSnapshot: roomTaskSnapshotSchema.optional(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const captureDigest = ({ digest: _, ...payload }: ProjectRoomAgentCapture) =>
  createHash('sha256').update(JSON.stringify(payload)).digest('hex');
/** The coordinator frame of a captured request, when it had one (#5063). */
function capturedFrame(capture: ProjectRoomAgentCapture): {
  request?: string;
  coordinator?: unknown;
} {
  try {
    const frame = JSON.parse(capture.context.split('\n')[0]!);
    return frame && typeof frame === 'object' ? frame : {};
  } catch {
    return {};
  }
}
/**
 * Every table of this file, all keyed by request. `forget` clears them when a
 * Project is deleted; a test fails when a table isn't here.
 */
export const REQUEST_TABLES: readonly string[] = [
  'project_room_agent_captures',
  'project_room_agent_failures',
];

/** A capture's session, or nothing for a row that isn't valid JSON. */
const CAPTURE_SESSION =
  "CASE WHEN json_valid(record) THEN json_extract(record,'$.sessionId') END";

export class ProjectRoomAgentModule {
  constructor(
    private readonly db: DatabaseSync,
    private readonly store: ProjectRoomStore,
    private readonly execution: ProjectRoomAgentExecution,
    /** #5063: routes `#general` answers while its preview is on. */
    private readonly coordinator?: Pick<
      ProjectRoomCoordinator,
      'enabled' | 'frame' | 'prepare'
    >,
    /** Whose Agents run here: this Station's owner, when it has one. */
    private readonly owner?: () => { id: string },
  ) {
    // Edited and deleted text is overwritten, so that deleting is final.
    overwriteDeletedText(db);
    db.exec(
      'CREATE TABLE IF NOT EXISTS project_room_agent_captures (request_id TEXT PRIMARY KEY, record TEXT NOT NULL) STRICT',
    );
    // A damaged row must not stop the start: only valid JSON is read, in the
    // index and in the lookup alike, with the same expression.
    db.exec(
      `CREATE INDEX IF NOT EXISTS project_room_agent_captures_session ON project_room_agent_captures(${CAPTURE_SESSION})`,
    );
    db.exec(
      'CREATE TABLE IF NOT EXISTS project_room_agent_failures (request_id TEXT PRIMARY KEY, code TEXT NOT NULL) STRICT',
    );
  }
  /** The Project in whose channel this session was asked, if it was. */
  projectOfRun(sessionId: string): string | undefined {
    const row = this.db
      .prepare(
        `SELECT json_extract(record,'$.scope.localProjectSlug') AS slug FROM project_room_agent_captures WHERE ${CAPTURE_SESSION}=?`,
      )
      .get(sessionId);
    return row ? String(row.slug) : undefined;
  }
  /** Forgets what these requests sent to an Agent: it holds the discussion. */
  forget(requestIds: readonly string[]): boolean {
    return eraseRows(this.db, () => {
      for (const table of REQUEST_TABLES) {
        const remove = this.db.prepare(
          `DELETE FROM ${table} WHERE request_id=?`,
        );
        for (const id of requestIds) remove.run(id);
      }
    });
  }
  /** Use only the public answer and its request. A status post has no such pair. */
  publishedAnswer(
    authority: ProjectRoomAgentAuthority,
    requestId: string,
    messageId: string,
  ) {
    this.check(authority);
    if (authority.channelId !== undefined)
      throw new ProjectRoomRefusal('not_found');
    const request = this.store.getRequest(authority.scope, requestId);
    if (
      request.actor.id !== authority.requester.id ||
      request.state !== 'published' ||
      request.publishedMessageId !== messageId
    )
      throw new ProjectRoomRefusal('not_found');
    const [answer] = this.store.projectedMessages(request.roomId, [messageId]);
    if (
      !answer ||
      answer.deletedAt ||
      answer.actor.kind !== 'agent' ||
      answer.actor.id !== request.agentId
    )
      throw new ProjectRoomRefusal('not_found');
    return answer;
  }

  private failure(id: string, code: ProjectRoomAgentFailure): void {
    this.db
      .prepare(
        'INSERT INTO project_room_agent_failures VALUES (?, ?) ON CONFLICT(request_id) DO UPDATE SET code=excluded.code',
      )
      .run(id, code);
    // A failure is lifecycle the room shows (#4800): wake its readers.
    this.store.announceRequest(id);
  }

  private capture(
    authority: ProjectRoomAgentAuthority,
    id: string,
  ): ProjectRoomAgentCapture | null {
    this.check(authority);
    const row = this.db
      .prepare(
        'SELECT record FROM project_room_agent_captures WHERE request_id=?',
      )
      .get(id);
    if (!row) return null;
    const capture = captureSchema.parse(JSON.parse(String(row.record)));
    const request = this.store.getRequest(
      authority.scope,
      id,
      authority.channelId,
    );
    if (
      JSON.stringify(capture) !== row.record ||
      capture.digest !== captureDigest(capture) ||
      capture.sessionId !== request.sessionId ||
      capture.correlationId !== request.executionCorrelationId ||
      capture.agentId !== request.agentId ||
      capture.requester.kind !== request.actor.kind ||
      capture.requester.id !== request.actor.id ||
      capture.requester.displayName !== request.actor.displayName ||
      capture.checkpoint.roomId !== request.roomId
    )
      throw new Error('Project room agent capture unavailable');
    const frame = JSON.parse(capture.context.split('\n')[0]!);
    if (
      capture.taskSnapshot
        ? !sameRoomTaskScope(capture.scope, capture.taskSnapshot.project) ||
          JSON.stringify(frame.tasks) !== JSON.stringify(capture.taskSnapshot)
        : frame.tasks !== undefined
    )
      throw new Error('Project room agent capture unavailable');
    this.check(authority, capture);
    return capture;
  }

  private check(
    authority: ProjectRoomAgentAuthority,
    capture?: ProjectRoomAgentCapture,
  ) {
    const result: unknown = authority.assertCurrent();
    if (result !== undefined)
      throw new Error('Project room agent authority unavailable');
    if (
      authority.requester.kind !== 'person' ||
      (capture &&
        (Object.entries(capture.scope).some(
          ([key, value]) =>
            authority.scope[key as keyof ProjectMembershipScope] !== value,
        ) ||
          capture.requester.id !== authority.requester.id ||
          capture.executionRoot !== authority.executionRoot))
    )
      throw new Error('Project room agent authority unavailable');
  }
  private evidence(
    authority: ProjectRoomAgentAuthority,
    capture: ProjectRoomAgentCapture,
  ) {
    if (!capture.taskSnapshot) return;
    if (!authority.taskContext) {
      if (capture.taskSnapshot.items.length)
        throw new Error('Project room Task evidence unavailable');
      return;
    }
    const result: unknown = authority.taskContext.assertCurrent(
      capture.taskSnapshot,
    );
    if (result !== undefined)
      throw new Error('Project room Task authority unavailable');
  }
  private async refreshEvidence(
    authority: ProjectRoomAgentAuthority,
    capture: ProjectRoomAgentCapture,
  ) {
    await authority.refresh?.();
    if (capture.taskSnapshot)
      await authority.taskContext?.refresh(capture.taskSnapshot);
    this.check(authority, capture);
    this.evidence(authority, capture);
  }
  private async withEvidence<T>(
    authority: ProjectRoomAgentAuthority,
    capture: ProjectRoomAgentCapture,
    operation: () => T,
  ): Promise<T> {
    const publish = () => {
      this.check(authority, capture);
      this.evidence(authority, capture);
      return operation();
    };
    return capture.taskSnapshot && authority.taskContext
      ? authority.taskContext.withCurrent(capture.taskSnapshot, publish)
      : publish();
  }
  inspect(
    authority: ProjectRoomAgentAuthority,
    id: string,
  ): ProjectRoomAgentHandle {
    this.check(authority);
    const request = this.store.getRequest(
      authority.scope,
      id,
      authority.channelId,
    );
    // Handles are shared; private Session coordinates never cross this seam.
    const storedFailure = this.db
      .prepare(
        'SELECT code FROM project_room_agent_failures WHERE request_id=?',
      )
      .get(id)?.code;
    const failure =
      storedFailure === undefined
        ? undefined
        : failureSchema.safeParse(storedFailure);
    if (failure && !failure.success)
      throw new Error('Project room failure unavailable');
    return {
      ...publicHandle(request),
      ...(failure &&
      request.state !== 'published' &&
      request.state !== 'cancelled'
        ? { failure: failure.data }
        : {}),
    };
  }
  /**
   * Recorded failure codes of these requests (#4800), for a reader the room
   * already admitted. Codes only: never a Session or its output.
   */
  failures(requestIds: readonly string[]) {
    const result = new Map<string, ProjectRoomAgentFailure>();
    if (!requestIds.length) return result;
    // One read for the whole batch: a live frame asks about a room's
    // unsettled requests at once (at most LIMITS.requestsPerRoom).
    const rows = this.db
      .prepare(
        'SELECT request_id, code FROM project_room_agent_failures WHERE request_id IN (SELECT value FROM json_each(?))',
      )
      .all(JSON.stringify(requestIds));
    for (const row of rows) {
      const parsed = failureSchema.safeParse(row.code);
      if (parsed.success) result.set(String(row.request_id), parsed.data);
    }
    return result;
  }
  /** Validated private coordinate for the completion observer; never expose in handles. */
  publicationSession(
    authority: ProjectRoomAgentAuthority,
    id: string,
  ): string | null {
    this.check(authority);
    const capture = this.capture(authority, id);
    const handle = this.inspect(authority, id);
    return capture &&
      ['started', 'uncertain'].includes(handle.state) &&
      (!handle.failure || handle.failure === 'launch_uncertain')
      ? capture.sessionId
      : null;
  }
  async request(
    authority: ProjectRoomAgentAuthority,
    input: ProjectRoomAgentRequestInput,
  ): Promise<ProjectRoomAgentHandle> {
    this.check(authority);
    // Serialize the mandatory request/frame before reserving or preparing an effect.
    // The wire budget is independent of the raw-text admission limit (JSON may expand).
    const value = parseProjectRoomAgentRequestInput(input);
    const first = this.store.history(
      authority.scope,
      0,
      100,
      authority.channelId,
    );
    const note = this.store.getNote(authority.scope, authority.channelId);
    const messages = [...first.messages];
    let after = first.nextAfter;
    while (after !== null && after < first.checkpoint.lastSeq) {
      const page = this.store.history(
        authority.scope,
        after,
        100,
        authority.channelId,
      );
      messages.push(
        ...page.messages.filter((m) => m.seq <= first.checkpoint.lastSeq),
      );
      after = page.nextAfter;
      if (page.messages.length === 0) break;
    }
    const throughCheckpoint = new Set(
      messages.map((message) => message.messageId),
    );
    const reviewedNote = note?.sourceMessageIds.every((id) =>
      throughCheckpoint.has(id),
    )
      ? note
      : null;
    const frame: {
      request: string;
      note: null | {
        markdown: string;
        revision: number;
        sourceMessageIds: string[];
      };
      checkpoint: ProjectRoomAgentCapture['checkpoint'];
      coverage: { note: string; history: string };
      tasks: RoomTaskSnapshot;
      coordinator?: ReturnType<ProjectRoomCoordinator['frame']>;
    } = {
      request: value.text,
      tasks: {
        version: 1,
        observedAt: new Date().toISOString(),
        project: structuredClone(authority.scope),
        coverage: 'omitted_budget',
        items: [],
      },
      note: null,
      checkpoint: first.checkpoint,
      coverage: {
        note: reviewedNote
          ? 'omitted_budget'
          : note
            ? 'omitted_unreviewed'
            : 'absent',
        history: 'bounded_recent_suffix',
      },
    };
    // #5063: in `#general` (the default channel) the asked Agent is the
    // Project's coordinator while its preview is on. Its brief and memory
    // arrive with its Session start (#5132); the frame adds its routing
    // instructions and a report per coordinator Task.
    if (authority.channelId === undefined && this.coordinator?.enabled())
      frame.coordinator = this.coordinator.frame(
        authority.scope,
        first.checkpoint.roomId,
      );
    const serialize = (selected: unknown[]) =>
      `${JSON.stringify(frame)}\n${JSON.stringify(selected)}`;
    if (Buffer.byteLength(serialize([])) > PROJECT_ROOM_LIMITS.textBytes)
      throw new Error('Project room agent context exceeds limit');
    if (reviewedNote) {
      frame.note = {
        markdown: reviewedNote.markdown,
        revision: reviewedNote.revision,
        sourceMessageIds: reviewedNote.sourceMessageIds,
      };
      frame.coverage.note = 'included';
      if (Buffer.byteLength(serialize([])) > PROJECT_ROOM_LIMITS.textBytes) {
        frame.note = null;
        frame.coverage.note = 'omitted_budget';
      }
    }
    const request = this.store.reserveRequest(
      authority.scope,
      authority.requester,
      value,
      () => this.check(authority),
      authority.channelId,
    );
    if (request.state !== 'reserved')
      return this.inspect(authority, request.requestId);
    let agent: { label: string };
    try {
      agent = await this.execution.prepare(request.agentId, authority);
    } catch {
      this.failure(request.requestId, 'agent_unavailable');
      return this.inspect(authority, request.requestId);
    }
    await authority.refresh?.();
    this.check(authority);

    const summaries = await authority.taskContext?.capture();
    frame.tasks.observedAt = new Date().toISOString();
    frame.tasks.coverage = summaries ? 'shared_subset' : 'unavailable';
    if (summaries) {
      for (const summary of summaries) {
        if (!sameRoomTaskScope(summary.project, authority.scope))
          throw new Error('Project room Task scope unavailable');
        const item = {
          shareId: summary.shareId,
          taskId: summary.task.id,
          taskCreatedAt: summary.task.createdAt,
          title: summary.task.title,
          status: summary.task.status,
        };
        // Budget using the longer coverage spelling before admitting a row.
        const candidate: RoomTaskSnapshot = {
          ...frame.tasks,
          coverage: 'bounded_subset',
          items: [...frame.tasks.items, item],
        };
        const previous = frame.tasks;
        frame.tasks = candidate;
        if (
          frame.tasks.items.length > ROOM_TASK_CONTEXT_LIMITS.items ||
          Buffer.byteLength(JSON.stringify(candidate)) >
            ROOM_TASK_CONTEXT_LIMITS.bytes ||
          Buffer.byteLength(serialize([])) > PROJECT_ROOM_LIMITS.textBytes
        ) {
          frame.tasks = {
            ...previous,
            coverage: previous.items.length
              ? 'bounded_subset'
              : 'omitted_budget',
          };
          break;
        }
        frame.tasks.coverage = 'shared_subset';
      }
    }
    frame.tasks = roomTaskSnapshotSchema.parse(frame.tasks);
    const selected: unknown[] = [];
    for (const message of messages.reverse()) {
      const candidate = {
        actor: message.actor,
        text: message.text,
        messageId: message.messageId,
        seq: message.seq,
      };
      if (
        Buffer.byteLength(serialize([candidate, ...selected])) >
        PROJECT_ROOM_LIMITS.textBytes
      )
        break;
      selected.unshift(candidate);
    }
    const context = serialize(selected);
    const capture: ProjectRoomAgentCapture = {
      scope: captureSchema.shape.scope.parse(authority.scope),
      requester: captureSchema.shape.requester.parse(authority.requester),
      executionRoot: authority.executionRoot,
      sessionId: randomUUID(),
      correlationId: request.executionCorrelationId,
      agentId: request.agentId,
      agentLabel: agent.label,
      checkpoint: first.checkpoint,
      context,
      taskSnapshot: frame.tasks,
      digest: '',
    };
    capture.digest = captureDigest(capture);
    captureSchema.parse(capture);
    // The unique capture is a durable launch fence. A crash before markStarted
    // leaves a reserved handle requiring operator reconciliation, never automatic replay.
    const recheck = () => {
      this.check(authority, capture);
      this.evidence(authority, capture);
      const current = this.store.getRequest(
        authority.scope,
        request.requestId,
        authority.channelId,
      );
      if (current.state !== 'started' && current.state !== 'uncertain')
        throw new Error('Project room agent request unavailable');
    };
    const inserted = await this.withEvidence(authority, capture, () => {
      const inserted = this.db
        .prepare(
          'INSERT OR IGNORE INTO project_room_agent_captures VALUES (?, ?)',
        )
        .run(request.requestId, JSON.stringify(capture));
      if (!inserted.changes) return false;
      this.store.markStarted(
        authority.scope,
        request.requestId,
        () => this.check(authority, capture),
        authority.channelId,
      );
      this.store.bindSession(
        authority.scope,
        request.requestId,
        capture.sessionId,
        recheck,
        authority.channelId,
      );
      return true;
    });
    if (!inserted) return this.inspect(authority, request.requestId);
    try {
      await this.refreshEvidence(authority, capture);
      recheck();
      await this.execution.launch(capture, recheck, () =>
        this.refreshEvidence(authority, capture),
      );
    } catch {
      this.failure(request.requestId, 'launch_uncertain');
      const current = this.store.getRequest(
        authority.scope,
        request.requestId,
        authority.channelId,
      );
      if (current.state === 'started')
        this.store.markUncertain(
          authority.scope,
          request.requestId,
          () => {},
          authority.channelId,
        );
    }
    return this.inspect(authority, request.requestId);
  }
  async reconcile(
    authority: ProjectRoomAgentAuthority,
    id: string,
  ): Promise<ProjectRoomAgentHandle> {
    this.check(authority);
    const request = this.store.getRequest(
      authority.scope,
      id,
      authority.channelId,
    );
    const capture = this.capture(authority, id);
    this.check(authority, capture ?? undefined);
    const handle = this.inspect(authority, id);
    if (
      !capture ||
      !['started', 'uncertain'].includes(request.state) ||
      handle.failure === 'publication_failed'
    )
      return handle;
    let answer: Awaited<ReturnType<ProjectRoomAgentExecution['answer']>>;
    try {
      answer = await this.execution.answer(capture);
    } catch {
      throw new Error('Project room answer unavailable');
    }
    const current = () => {
      this.capture(authority, id);
      this.check(authority, capture);
      this.evidence(authority, capture);
      if (
        !['started', 'uncertain'].includes(
          this.store.getRequest(authority.scope, id, authority.channelId).state,
        )
      )
        throw new Error('Project room agent request unavailable');
    };
    await this.refreshEvidence(authority, capture);
    current();
    if (answer)
      this.store.admitAgentResult(
        authority.scope,
        id,
        current,
        authority.channelId,
      );
    if (answer && 'failed' in answer) {
      this.failure(id, 'execution_failed');
      if (request.state === 'started')
        this.store.markUncertain(
          authority.scope,
          id,
          current,
          authority.channelId,
        );
      return this.inspect(authority, id);
    }
    if (answer) {
      // #5063: a coordinator answer in `#general` is routed first: its
      // routing block becomes a line saying where the message went, and any
      // card or forwarded message is keyed by this request.
      const frame = capturedFrame(capture);
      const routed =
        this.coordinator &&
        authority.channelId === undefined &&
        frame.coordinator !== undefined
          ? await this.coordinator.prepare({
              scope: authority.scope,
              roomId: capture.checkpoint.roomId,
              requestId: id,
              requester: {
                id: capture.requester.id,
                displayName: capture.requester.displayName,
              },
              askedAgentId: capture.agentId,
              askedAgentLabel: capture.agentLabel,
              requestText:
                typeof frame.request === 'string' ? frame.request : '',
              answerText: answer.text,
            })
          : undefined;
      if (routed) current();
      const text = routed?.text ?? answer.text;
      // Publish only a representable selected answer, never a private transcript
      // excerpt or provider diagnostic. This durable refusal fences future retries.
      if (
        !text.trim() ||
        Buffer.byteLength(text) > PROJECT_ROOM_LIMITS.textBytes
      ) {
        this.failure(id, 'publication_failed');
        if (request.state === 'started')
          this.store.markUncertain(
            authority.scope,
            id,
            current,
            authority.channelId,
          );
        return this.inspect(authority, id);
      }
      await this.withEvidence(authority, capture, () => {
        const message = this.store.appendAnswer(
          authority.scope,
          {
            kind: 'agent',
            id: capture.agentId,
            displayName: capture.agentLabel,
          },
          {
            intentId: stableIntent(id, answer.turnId),
            text,
            ...(request.replyTo ? { replyTo: request.replyTo } : {}),
          },
          roomAnswerFacts(
            {
              scope: authority.scope,
              requester: request.actor,
              requestId: request.requestId,
            },
            this.owner?.(),
          ),
          current,
          authority.channelId,
        );
        routed?.published(message.messageId);
        this.store.finishPublished(
          authority.scope,
          id,
          message.messageId,
          current,
          authority.channelId,
        );
      });
      // Start what the reply started (a Project that starts without
      // asking). The pump owns its own failures; the answer stands.
      await routed?.after().catch(() => undefined);
    }
    return this.inspect(authority, id);
  }
  async cancel(
    authority: ProjectRoomAgentAuthority,
    id: string,
  ): Promise<ProjectRoomAgentHandle> {
    this.check(authority);
    const capture = this.capture(authority, id);
    this.check(authority, capture ?? undefined);
    const request = this.store.getRequest(
      authority.scope,
      id,
      authority.channelId,
    );
    if (request.actor.id !== authority.requester.id)
      throw new Error('Project room agent authority unavailable');
    if (request.state === 'cancelled' || request.state === 'published')
      return publicHandle(request);
    const cancelled = this.store.cancelRequest(
      authority.scope,
      id,
      () => this.check(authority, capture ?? undefined),
      authority.channelId,
    );
    if (capture) {
      try {
        await this.execution.cancel(capture);
      } catch {
        /* Durable cancellation fences publication even if interruption is unavailable. */
      }
    }
    return publicHandle(cancelled);
  }
}
export function createProjectRoomAgentRuntime(
  home: string,
  store: ProjectRoomStore,
  execution: ProjectRoomAgentExecution,
  coordinator?: ConstructorParameters<typeof ProjectRoomAgentModule>[3],
  owner?: ConstructorParameters<typeof ProjectRoomAgentModule>[4],
) {
  const db = openPrivateSqlite(
    join(home, 'security', 'project-room-agent.sqlite'),
    'Project room agent requests',
  );
  try {
    return {
      module: new ProjectRoomAgentModule(
        db,
        store,
        execution,
        coordinator,
        owner,
      ),
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
