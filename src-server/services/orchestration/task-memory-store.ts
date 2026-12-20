/**
 * #4003 Task memory's store: `task_summary_revisions` and
 * `task_record_versions` in the orchestration database (migration 020).
 * Authority is the caller's (`ProjectTaskRoomRuntime`); this module owns the
 * bounds, the base-revision rule, the live-record caps, supersede, answer and
 * retire, and the append-only shape.
 *
 * Every write runs in one `BEGIN IMMEDIATE` transaction: the caller's
 * `beforeCommit` re-check, the base-revision or record-state read, the cap
 * count and the insert see one state, so two concurrent writes can neither
 * both win the same base revision nor both take a cap's last slot.
 *
 * The read API at the bottom (`listStandingRecords`, `listOpenQuestions`,
 * `countOpenQuestions`) is what other server code reads Task memory through.
 * It also keeps a person's dismissals of a done Task's promotion candidates
 * (`task_learning_dismissals`, migration 021; see
 * `services/projects/task-learning.ts`).
 */
import {
  checkTaskRecordWrite,
  isLiveTaskRecord,
  TASK_MEMORY_LIMITS,
  TASK_RECORD_DEFAULT_IMPORTANCE,
  type TaskLearningDismissal,
  type TaskLearningKind,
  type TaskMemoryAuthor,
  type TaskMemoryRecord,
  type TaskMemoryRefusal,
  type TaskRecordAutomationMark,
  type TaskRecordImportance,
  type TaskRecordKind,
  type TaskRecordWrite,
  type TaskSummaryRevision,
  taskSummaryRefusal,
} from '@kontourai/station-contracts/task-memory';
import { readProjectTaskRoomSourceSeal } from './project-task-room-source-seal.js';
import type { SqliteDatabase } from './sqlite-database.js';

export interface TaskMemoryIncarnation {
  readonly taskId: string;
  /** `TaskRecord.createdAt`: a re-created Task starts with no memory. */
  readonly taskCreatedAt: string;
}

interface WriteContext extends TaskMemoryIncarnation {
  readonly projectId: string;
  readonly author: TaskMemoryAuthor;
  /** The caller's authority, re-checked inside the write transaction. */
  readonly beforeCommit?: () => boolean;
}

/**
 * The automation runtime's write of its own question (#5869). `mark` names
 * the run and the wait; `write` asks, answers or retires that question.
 */
export interface AutomationQuestionWrite extends WriteContext {
  readonly key: string;
  readonly mark: TaskRecordAutomationMark;
  readonly write:
    | { readonly text: string }
    | { readonly action: 'answer'; readonly text: string }
    | { readonly action: 'retire'; readonly reason: string };
}

/** Open questions one automation run may have on a Task at once. */
const AUTOMATION_QUESTION_SLOTS = 1;

export type TaskSummaryUpdateResult =
  | {
      readonly kind: 'updated';
      readonly summary: TaskSummaryRevision;
      /** The text equals the current revision's: nothing new was written. */
      readonly unchanged?: true;
    }
  /** `baseRevision` is not the current revision; nothing was written. */
  | {
      readonly kind: 'stale-base';
      readonly current: TaskSummaryRevision | undefined;
    }
  | { readonly kind: 'refused'; readonly refusal: TaskMemoryRefusal }
  /** Commit authority changed or the Task room closed. Nothing was written. */
  | { readonly kind: 'stale' };

export type TaskRecordWriteResult =
  | { readonly kind: 'recorded'; readonly record: TaskMemoryRecord }
  | { readonly kind: 'refused'; readonly refusal: TaskMemoryRefusal }
  | { readonly kind: 'stale' };

/** Why a Task-memory write did not reach the Task. */
export type TaskMemoryAccessRefusal =
  /** The Session has no bound Task, or is not this Task's lead or request. */
  | { readonly kind: 'no-task' }
  /** A person's request is not authorized for this Task's room. */
  | { readonly kind: 'not-found' }
  | { readonly kind: 'unavailable' };

export type TaskSummaryUpdateOutcome =
  | {
      readonly kind: 'updated';
      readonly taskId: string;
      readonly summary: TaskSummaryRevision;
      readonly unchanged?: true;
    }
  /** The base revision is not current; the current summary, to merge with. */
  | {
      readonly kind: 'stale-base';
      readonly current: TaskSummaryRevision | undefined;
    }
  | { readonly kind: 'refused'; readonly refusal: TaskMemoryRefusal }
  | TaskMemoryAccessRefusal;

export type TaskRecordWriteOutcome =
  | {
      readonly kind: 'recorded';
      readonly taskId: string;
      readonly record: TaskMemoryRecord;
    }
  | { readonly kind: 'refused'; readonly refusal: TaskMemoryRefusal }
  | TaskMemoryAccessRefusal;

/** A person's persisted dismissal of one promotion candidate version. */
export interface TaskLearningDismissalRecord extends TaskLearningDismissal {
  readonly principalId: string;
  readonly dismissedAt: string;
}

export type TaskLearningDismissResult =
  | {
      readonly kind: 'dismissed';
      readonly dismissal: TaskLearningDismissalRecord;
    }
  /** Already dismissed: the first dismissal stands and nothing is written. */
  | {
      readonly kind: 'already-dismissed';
      readonly dismissal: TaskLearningDismissalRecord;
    }
  /** The version is not the key's current active, standing version. */
  | { readonly kind: 'not-a-candidate' }
  /**
   * A promotion row already names a store for this version (round 3, F1):
   * the promotion stands, even if its knowledge write has not finished yet,
   * and nothing is written.
   */
  | { readonly kind: 'promoted' }
  | { readonly kind: 'stale' };

/** Which Project store a record version was promoted into (migration 022). */
export interface TaskLearningPromotionRecord extends TaskLearningDismissal {
  /** The store's root id when the promotion was recorded; it can be reused. */
  readonly rootId: string;
  /** The store's identity: its adapter and the directory it keeps records in. */
  readonly adapterId: string;
  readonly storeRoot: string;
  readonly principalId: string;
  readonly promotedAt: string;
}

export type TaskLearningPromotionClaim =
  /** This promotion is the version's first: the row now names its store. */
  | {
      readonly kind: 'claimed';
      readonly promotion: TaskLearningPromotionRecord;
    }
  /**
   * The version was dismissed; nothing is recorded. Each side checks the
   * other inside its own transaction (this one before inserting the row,
   * `dismissLearningCandidate` before inserting a dismissal), so a
   * dismissal and a promotion of one version can never both stand: the
   * first to commit wins (review rounds 2 and 3).
   */
  | { readonly kind: 'dismissed' }
  /** An earlier promotion's row stands; write or read back only there. */
  | {
      readonly kind: 'existing';
      readonly promotion: TaskLearningPromotionRecord;
    }
  | { readonly kind: 'stale' };

export interface TaskOpenQuestion {
  readonly record: TaskMemoryRecord;
  /** The Session that asked it; absent when a person asked. */
  readonly askedBySessionId?: string;
}

export interface TaskMemoryStore {
  recordQuestionWakeRoute(
    input: TaskMemoryIncarnation & {
      clientTurnId: string;
      key: string;
      version: number;
      action: string;
      ownerUserId: string;
      conversationId: string;
    },
  ): boolean;
  questionWakeRoute(
    clientTurnId: string,
  ):
    | (TaskMemoryIncarnation & { ownerUserId: string; conversationId: string })
    | undefined;
  /** Committed question versions are the durable wake outbox, including the commit-to-submit gap. */
  pendingQuestionWakes(
    limit?: number,
  ): { incarnation: TaskMemoryIncarnation; record: TaskMemoryRecord }[];
  acknowledgeQuestionWake(
    input: TaskMemoryIncarnation & {
      key: string;
      version: number;
      action: string;
    },
  ): void;
  deferQuestionWake(
    input: TaskMemoryIncarnation & {
      key: string;
      version: number;
      action: string;
    },
  ): void;
  updateSummary(
    input: WriteContext & {
      readonly text: string;
      /** The revision the writer read; 0 when there was no summary. */
      readonly baseRevision: number;
    },
  ): TaskSummaryUpdateResult;
  readSummary(input: TaskMemoryIncarnation): TaskSummaryRevision | undefined;
  /** Newest first, at most `limit`, with the incarnation's total. */
  listSummaryRevisions(
    input: TaskMemoryIncarnation & { readonly limit: number },
  ): { revisions: TaskSummaryRevision[]; total: number };
  writeRecord(
    input: WriteContext & { readonly write: TaskRecordWrite },
  ): TaskRecordWriteResult;
  /**
   * #5869: an automation run's own question, written and marked as the
   * run's ({@link TaskRecordAutomationMark}). This is the only write that
   * sets the mark and the only one a marked question accepts; no route,
   * tool or import calls it, only the automation runtime. It never touches
   * a record it did not write. The question has its own slot (one open per
   * run): it is neither blocked by nor counted against the ordinary cap on
   * open questions, so a Task full of open questions still shows it.
   */
  writeAutomationQuestion(
    input: AutomationQuestionWrite,
  ): TaskRecordWriteResult;
  /**
   * #5869: open questions that automation runs wrote, across Tasks, oldest
   * first, at most `limit`. The automation runtime reads it to close a
   * question whose run has settled or moved on, separately from settling
   * the run.
   */
  listOpenAutomationQuestions(limit?: number): {
    projectId: string;
    incarnation: TaskMemoryIncarnation;
    record: TaskMemoryRecord;
  }[];
  /** The newest version of every key, in the order keys were first set. */
  listRecords(input: TaskMemoryIncarnation): TaskMemoryRecord[];
  /** Every version of one record, oldest first. */
  listRecordVersions(
    input: TaskMemoryIncarnation & {
      readonly kind: TaskRecordKind;
      readonly key: string;
    },
  ): TaskMemoryRecord[];
  /**
   * Active, standing decisions and dead ends: what holds for the whole Task.
   * Oldest first, by when each record's current version was written.
   */
  listStandingRecords(input: TaskMemoryIncarnation): {
    decisions: TaskMemoryRecord[];
    deadEnds: TaskMemoryRecord[];
  };
  /**
   * #4003 layer 4: persist a person's dismissal of one standing decision or
   * dead end version, so a done Task stops offering it for promotion. Only
   * the key's current active, standing version can be dismissed.
   */
  dismissLearningCandidate(
    input: TaskMemoryIncarnation &
      TaskLearningDismissal & {
        readonly projectId: string;
        readonly principalId: string;
        readonly beforeCommit?: () => boolean;
      },
  ): TaskLearningDismissResult;
  /**
   * #4003 review F9: record, before the knowledge write, which store this
   * record version is promoted into. The first promotion of a version
   * inserts the row; a later or concurrent one gets that row back.
   */
  claimLearningPromotion(
    input: TaskMemoryIncarnation &
      TaskLearningDismissal & {
        readonly projectId: string;
        readonly rootId: string;
        readonly adapterId: string;
        readonly storeRoot: string;
        readonly principalId: string;
        readonly beforeCommit?: () => boolean;
      },
  ): TaskLearningPromotionClaim;
  /** Every promotion row of the incarnation (migration 022), oldest first. */
  listLearningPromotions(
    input: TaskMemoryIncarnation,
  ): TaskLearningPromotionRecord[];
  /** Every dismissal of the incarnation, oldest first. */
  listLearningDismissals(
    input: TaskMemoryIncarnation,
  ): TaskLearningDismissalRecord[];
  /** Open questions, oldest first, with the Session that asked each. */
  listOpenQuestions(input: TaskMemoryIncarnation): TaskOpenQuestion[];
  /** Open-question counts per Task incarnation; Tasks with none are absent. */
  countOpenQuestions(
    incarnations: readonly TaskMemoryIncarnation[],
    includeAutomation?: (
      taskId: string,
      mark: TaskRecordAutomationMark,
    ) => boolean,
  ): Map<string, number>;
  /**
   * #5064: each Task incarnation's current summary text and when it was
   * written, in one read per chunk; Tasks with no summary are absent.
   */
  currentSummaries(
    incarnations: readonly TaskMemoryIncarnation[],
  ): Map<string, { text: string; createdAt: string }>;
}

interface SummaryRow {
  task_id: string;
  revision: number;
  text: string;
  author_kind: 'session' | 'person';
  author_id: string;
  created_at: string;
}

interface RecordRow {
  task_id: string;
  kind: TaskRecordKind;
  record_key: string;
  version: number;
  action: TaskMemoryRecord['action'];
  state: TaskMemoryRecord['state'];
  importance: TaskRecordImportance;
  text: string;
  answer: string | null;
  keep_in_brief: number;
  reason: string | null;
  author_kind: 'session' | 'person';
  author_id: string;
  created_at: string;
  automation_run_id: string | null;
  automation_wait_id: string | null;
}

interface DismissalRow {
  kind: TaskLearningKind;
  record_key: string;
  version: number;
  principal_id: string;
  dismissed_at: string;
}

const DISMISSAL_COLUMNS =
  'kind, record_key, version, principal_id, dismissed_at';

interface PromotionRow {
  kind: TaskLearningKind;
  record_key: string;
  version: number;
  root_id: string;
  adapter_id: string;
  store_root: string;
  principal_id: string;
  promoted_at: string;
}

const PROMOTION_COLUMNS =
  'kind, record_key, version, root_id, adapter_id, store_root, principal_id, promoted_at';

function promotionFromRow(row: PromotionRow): TaskLearningPromotionRecord {
  return {
    kind: row.kind,
    key: row.record_key,
    version: row.version,
    rootId: row.root_id,
    adapterId: row.adapter_id,
    storeRoot: row.store_root,
    principalId: row.principal_id,
    promotedAt: row.promoted_at,
  };
}

function dismissalFromRow(row: DismissalRow): TaskLearningDismissalRecord {
  return {
    kind: row.kind,
    key: row.record_key,
    version: row.version,
    principalId: row.principal_id,
    dismissedAt: row.dismissed_at,
  };
}

function authorOf(kind: 'session' | 'person', id: string): TaskMemoryAuthor {
  return kind === 'session'
    ? { kind: 'session', sessionId: id }
    : { kind: 'person', principalId: id };
}

function authorId(author: TaskMemoryAuthor): string {
  return author.kind === 'session' ? author.sessionId : author.principalId;
}

function summaryFromRow(row: SummaryRow): TaskSummaryRevision {
  return {
    taskId: row.task_id,
    revision: row.revision,
    text: row.text,
    author: authorOf(row.author_kind, row.author_id),
    createdAt: row.created_at,
  };
}

function recordFromRow(row: RecordRow): TaskMemoryRecord {
  return {
    taskId: row.task_id,
    kind: row.kind,
    key: row.record_key,
    version: row.version,
    action: row.action,
    state: row.state,
    importance: row.importance,
    text: row.text,
    ...(row.keep_in_brief ? { keepInBrief: true as const } : {}),
    ...(row.answer !== null ? { answer: row.answer } : {}),
    ...(row.reason !== null ? { reason: row.reason } : {}),
    author: authorOf(row.author_kind, row.author_id),
    createdAt: row.created_at,
    ...(row.automation_run_id !== null && row.automation_wait_id !== null
      ? {
          automation: {
            runId: row.automation_run_id,
            waitId: row.automation_wait_id,
          },
        }
      : {}),
  };
}

const SUMMARY_COLUMNS =
  'task_id, revision, text, author_kind, author_id, created_at';
/** Whether `v` is a question an automation run wrote (see `markOf`). */
const AUTOMATION_MARK_OF_V = `FROM task_record_automation_marks m
   WHERE v.kind = 'question' AND m.task_id = v.task_id
     AND m.task_created_at = v.task_created_at AND m.record_key = v.record_key`;
const RECORD_COLUMNS = `v.task_id, v.kind, v.record_key, v.version, v.action,
  v.state, v.importance, v.text, v.answer, v.reason, v.author_kind,
  v.author_id, v.created_at, EXISTS (SELECT 1 FROM task_brief_answers a
    WHERE a.task_id = v.task_id AND a.task_created_at = v.task_created_at
      AND a.ordinal = v.ordinal) AS keep_in_brief,
  (SELECT m.run_id ${AUTOMATION_MARK_OF_V}) AS automation_run_id,
  (SELECT m.wait_id ${AUTOMATION_MARK_OF_V}) AS automation_wait_id`;
/** The newest version of each key: the record itself. */
const IS_CURRENT_VERSION = `v.version = (SELECT MAX(w.version)
    FROM task_record_versions w
   WHERE w.task_id = v.task_id AND w.task_created_at = v.task_created_at
     AND w.kind = v.kind AND w.record_key = v.record_key)`;
/** SQLite's default bound on host parameters is 999; leave room for one more. */
const COUNT_CHUNK = 400;

export function createSqliteTaskMemoryStore(
  db: SqliteDatabase,
  options: { now?: () => Date } = {},
): TaskMemoryStore {
  const now = options.now ?? (() => new Date());
  const caps = TASK_MEMORY_LIMITS.liveRecords;
  db.exec(`CREATE TABLE IF NOT EXISTS task_question_wake_acknowledgements (
    task_id TEXT NOT NULL, task_created_at TEXT NOT NULL, record_key TEXT NOT NULL,
    version INTEGER NOT NULL, action TEXT NOT NULL,
    PRIMARY KEY(task_id,task_created_at,record_key,version,action));
    CREATE INDEX IF NOT EXISTS idx_task_question_wake_versions ON task_record_versions(kind,action,task_id,task_created_at,ordinal);`);
  db.exec(
    `CREATE TABLE IF NOT EXISTS task_question_wake_retries(task_id TEXT NOT NULL,task_created_at TEXT NOT NULL,record_key TEXT NOT NULL,version INTEGER NOT NULL,action TEXT NOT NULL,next_at INTEGER NOT NULL,PRIMARY KEY(task_id,task_created_at,record_key,version,action));`,
  );
  db.exec(
    `CREATE TABLE IF NOT EXISTS task_question_wake_routes(client_turn_id TEXT PRIMARY KEY,task_id TEXT NOT NULL,task_created_at TEXT NOT NULL,record_key TEXT NOT NULL,version INTEGER NOT NULL,action TEXT NOT NULL,owner_user_id TEXT NOT NULL,conversation_id TEXT NOT NULL);`,
  );
  // #5869: which question records an automation run wrote. A row here, not
  // the shape of a key, is what makes a question the run's own. Written only
  // by `writeAutomationQuestion`, with the record's first version; a record
  // without a row is an ordinary one, whatever its key.
  db.exec(
    `CREATE TABLE IF NOT EXISTS task_record_automation_marks(task_id TEXT NOT NULL,task_created_at TEXT NOT NULL,record_key TEXT NOT NULL,run_id TEXT NOT NULL CHECK(length(run_id)=64),wait_id TEXT NOT NULL CHECK(length(wait_id)=32),PRIMARY KEY(task_id,task_created_at,record_key));`,
  );

  /** Runs `body` in one IMMEDIATE transaction after the authority re-check. */
  const transact = <T>(
    input: Pick<WriteContext, 'projectId' | 'taskId' | 'beforeCommit'>,
    body: () => { commit: boolean; value: T },
  ): T | { kind: 'stale' } => {
    db.exec('BEGIN IMMEDIATE');
    try {
      // A seal can arrive from a different connection after request admission.
      // A closed room keeps its existing memory readable in place.
      if (
        (input.beforeCommit && !input.beforeCommit()) ||
        readProjectTaskRoomSourceSeal(db, input)
      ) {
        db.exec('ROLLBACK');
        return { kind: 'stale' };
      }
      const { commit, value } = body();
      db.exec(commit ? 'COMMIT' : 'ROLLBACK');
      return value;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The failed statement may already have ended the transaction.
      }
      throw error;
    }
  };

  const readSummary = (input: TaskMemoryIncarnation) => {
    const row = db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS} FROM task_summary_revisions
          WHERE task_id = ? AND task_created_at = ?
          ORDER BY revision DESC LIMIT 1`,
      )
      .get(input.taskId, input.taskCreatedAt) as SummaryRow | undefined;
    return row ? summaryFromRow(row) : undefined;
  };

  const currentRecord = (
    input: TaskMemoryIncarnation,
    kind: TaskRecordKind,
    key: string,
  ) => {
    const row = db
      .prepare(
        `SELECT ${RECORD_COLUMNS} FROM task_record_versions v
          WHERE v.task_id = ? AND v.task_created_at = ? AND v.kind = ?
            AND v.record_key = ?
          ORDER BY v.version DESC LIMIT 1`,
      )
      .get(input.taskId, input.taskCreatedAt, kind, key) as
      | RecordRow
      | undefined;
    return row ? recordFromRow(row) : undefined;
  };

  /** Live records of a kind that count against its cap: the ordinary ones. */
  const liveCount = (input: TaskMemoryIncarnation, kind: TaskRecordKind) =>
    Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM task_record_versions v
              WHERE v.task_id = ? AND v.task_created_at = ? AND v.kind = ?
                AND v.state IN ('active', 'open') AND ${IS_CURRENT_VERSION}
                AND NOT EXISTS (SELECT 1 ${AUTOMATION_MARK_OF_V})`,
          )
          .get(input.taskId, input.taskCreatedAt, kind) as { count: number }
      ).count,
    );

  /** The mark on a question record, when an automation run wrote it. */
  const markOf = (
    input: TaskMemoryIncarnation,
    key: string,
  ): TaskRecordAutomationMark | undefined => {
    const row = db
      .prepare(
        `SELECT run_id, wait_id FROM task_record_automation_marks
          WHERE task_id = ? AND task_created_at = ? AND record_key = ?`,
      )
      .get(input.taskId, input.taskCreatedAt, key) as
      | { run_id: string; wait_id: string }
      | undefined;
    return row ? { runId: row.run_id, waitId: row.wait_id } : undefined;
  };

  /** Open questions `runId` has on the Task under any key but `key`. */
  const runOpenQuestions = (
    input: TaskMemoryIncarnation,
    runId: string,
    key: string,
  ) =>
    Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM task_record_versions v
               JOIN task_record_automation_marks m ON m.task_id = v.task_id
                AND m.task_created_at = v.task_created_at
                AND m.record_key = v.record_key
              WHERE v.task_id = ? AND v.task_created_at = ?
                AND v.kind = 'question' AND v.state = 'open'
                AND ${IS_CURRENT_VERSION} AND m.run_id = ? AND v.record_key <> ?`,
          )
          .get(input.taskId, input.taskCreatedAt, runId, key) as {
          count: number;
        }
      ).count,
    );

  const listRecords = (input: TaskMemoryIncarnation) =>
    (
      db
        .prepare(
          `SELECT ${RECORD_COLUMNS} FROM task_record_versions v
            WHERE v.task_id = ? AND v.task_created_at = ? AND ${IS_CURRENT_VERSION}
            ORDER BY (SELECT MIN(f.ordinal) FROM task_record_versions f
                       WHERE f.task_id = v.task_id
                         AND f.task_created_at = v.task_created_at
                         AND f.kind = v.kind AND f.record_key = v.record_key)`,
        )
        .all(input.taskId, input.taskCreatedAt) as RecordRow[]
    ).map(recordFromRow);

  /**
   * Appends one version of a record. `mark` is set only by
   * `writeAutomationQuestion`: with it the write is the automation
   * runtime's own question, without it an ordinary record write.
   */
  const appendVersion = (
    input: WriteContext,
    write: TaskRecordWrite & { action: TaskMemoryRecord['action'] },
    mark: TaskRecordAutomationMark | undefined,
  ) =>
    transact<TaskRecordWriteResult>(input, () => {
      const refuse = (refusal: TaskMemoryRefusal) => ({
        commit: false,
        value: { kind: 'refused' as const, refusal },
      });
      const previous = currentRecord(input, write.kind, write.key);
      // #5869: a question an automation run wrote takes only that run's own
      // writes for the same wait, and the run's write never takes over a
      // record it did not write. The mark decides, never the key.
      const marked =
        write.kind === 'question' ? markOf(input, write.key) : undefined;
      if (
        mark
          ? previous
            ? marked?.runId !== mark.runId || marked.waitId !== mark.waitId
            : marked !== undefined
          : marked !== undefined
      )
        return refuse({ kind: 'automation-question' });
      let next: Omit<TaskMemoryRecord, 'taskId' | 'author' | 'createdAt'>;
      if (write.action === 'set') {
        // A key that is not live takes a slot; superseding a live key does not.
        if (!previous || !isLiveTaskRecord(previous)) {
          // The run's question has its own slot, outside the ordinary cap.
          const limit = mark ? AUTOMATION_QUESTION_SLOTS : caps[write.kind];
          const used = mark
            ? runOpenQuestions(input, mark.runId, write.key)
            : liveCount(input, write.kind);
          if (used >= limit)
            return refuse({
              kind: 'live-cap',
              recordKind: write.kind,
              limit,
            });
        }
        next = {
          kind: write.kind,
          key: write.key,
          version: (previous?.version ?? 0) + 1,
          action: 'set',
          state: write.kind === 'question' ? 'open' : 'active',
          importance:
            write.importance ??
            previous?.importance ??
            TASK_RECORD_DEFAULT_IMPORTANCE[write.kind],
          text: write.text!,
        };
      } else if (!previous) {
        return refuse({ kind: 'record-missing' });
      } else if (write.action === 'answer') {
        if (previous.state !== 'open')
          return refuse({ kind: 'question-not-open', state: previous.state });
        if (
          write.expectedVersion !== undefined &&
          previous.version !== write.expectedVersion
        )
          return refuse({ kind: 'question-version-changed' });
        next = {
          kind: write.kind,
          key: write.key,
          version: previous.version + 1,
          action: 'answer',
          state: 'answered',
          importance: previous.importance,
          text: previous.text,
          answer: write.text!,
          ...(write.keepInBrief ? { keepInBrief: true as const } : {}),
        };
      } else {
        if (previous.state === 'retired')
          return refuse({ kind: 'record-retired' });
        next = {
          kind: write.kind,
          key: write.key,
          version: previous.version + 1,
          action: 'retire',
          state: 'retired',
          importance: previous.importance,
          text: previous.text,
          reason: write.reason!,
        };
      }
      const record: TaskMemoryRecord = {
        taskId: input.taskId,
        ...next,
        author: input.author,
        createdAt: now().toISOString(),
        ...(mark ? { automation: mark } : {}),
      };
      const ordinal =
        Number(
          (
            db
              .prepare(
                `SELECT COALESCE(MAX(ordinal), 0) AS last
                   FROM task_record_versions
                  WHERE task_id = ? AND task_created_at = ?`,
              )
              .get(input.taskId, input.taskCreatedAt) as { last: number }
          ).last,
        ) + 1;
      db.prepare(
        `INSERT INTO task_record_versions (project_id, task_id,
           task_created_at, ordinal, kind, record_key, version, action, state,
           importance, text, answer, reason, author_kind, author_id,
           created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.projectId,
        input.taskId,
        input.taskCreatedAt,
        ordinal,
        record.kind,
        record.key,
        record.version,
        record.action,
        record.state,
        record.importance,
        record.text,
        record.answer ?? null,
        record.reason ?? null,
        input.author.kind,
        authorId(input.author),
        record.createdAt,
      );
      if (record.keepInBrief)
        db.prepare(
          'INSERT INTO task_brief_answers(task_id, task_created_at, ordinal) VALUES (?, ?, ?)',
        ).run(input.taskId, input.taskCreatedAt, ordinal);
      if (mark && !previous)
        db.prepare(
          `INSERT INTO task_record_automation_marks (task_id, task_created_at,
             record_key, run_id, wait_id) VALUES (?, ?, ?, ?, ?)`,
        ).run(
          input.taskId,
          input.taskCreatedAt,
          write.key,
          mark.runId,
          mark.waitId,
        );
      return { commit: true, value: { kind: 'recorded', record } };
    });

  /** Live records ordered by when their current version was written. */
  const liveByRecency = (input: TaskMemoryIncarnation) =>
    (
      db
        .prepare(
          `SELECT ${RECORD_COLUMNS} FROM task_record_versions v
            WHERE v.task_id = ? AND v.task_created_at = ?
              AND v.state IN ('active', 'open') AND ${IS_CURRENT_VERSION}
            ORDER BY v.ordinal`,
        )
        .all(input.taskId, input.taskCreatedAt) as RecordRow[]
    ).map(recordFromRow);

  const readPromotion = (
    input: TaskMemoryIncarnation & TaskLearningDismissal,
  ) =>
    db
      .prepare(
        `SELECT ${PROMOTION_COLUMNS} FROM task_learning_promotions
          WHERE task_id = ? AND task_created_at = ? AND kind = ?
            AND record_key = ? AND version = ?`,
      )
      .get(
        input.taskId,
        input.taskCreatedAt,
        input.kind,
        input.key,
        input.version,
      ) as PromotionRow | undefined;

  const readDismissal = (
    input: TaskMemoryIncarnation & TaskLearningDismissal,
  ) => {
    const row = db
      .prepare(
        `SELECT ${DISMISSAL_COLUMNS} FROM task_learning_dismissals
          WHERE task_id = ? AND task_created_at = ? AND kind = ?
            AND record_key = ? AND version = ?`,
      )
      .get(
        input.taskId,
        input.taskCreatedAt,
        input.kind,
        input.key,
        input.version,
      ) as DismissalRow | undefined;
    return row ? dismissalFromRow(row) : undefined;
  };

  return {
    updateSummary(input) {
      if (!Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0)
        return {
          kind: 'refused',
          refusal: { kind: 'base-revision-invalid' },
        };
      const refusal = taskSummaryRefusal(input.text);
      if (refusal) return { kind: 'refused', refusal };
      return transact<TaskSummaryUpdateResult>(input, () => {
        const current = readSummary(input);
        if ((current?.revision ?? 0) !== input.baseRevision)
          return { commit: false, value: { kind: 'stale-base', current } };
        if (current && current.text === input.text)
          return {
            commit: false,
            value: { kind: 'updated', summary: current, unchanged: true },
          };
        const summary: TaskSummaryRevision = {
          taskId: input.taskId,
          revision: input.baseRevision + 1,
          text: input.text,
          author: input.author,
          createdAt: now().toISOString(),
        };
        db.prepare(
          `INSERT INTO task_summary_revisions (project_id, task_id,
             task_created_at, revision, text, author_kind, author_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.projectId,
          input.taskId,
          input.taskCreatedAt,
          summary.revision,
          summary.text,
          input.author.kind,
          authorId(input.author),
          summary.createdAt,
        );
        return { commit: true, value: { kind: 'updated', summary } };
      });
    },

    readSummary,

    listSummaryRevisions(input) {
      const limit = Math.max(1, Math.min(100, Math.trunc(input.limit)));
      const rows = db
        .prepare(
          `SELECT ${SUMMARY_COLUMNS} FROM task_summary_revisions
            WHERE task_id = ? AND task_created_at = ?
            ORDER BY revision DESC LIMIT ?`,
        )
        .all(input.taskId, input.taskCreatedAt, limit) as SummaryRow[];
      const total = Number(
        (
          db
            .prepare(
              `SELECT COUNT(*) AS count FROM task_summary_revisions
                WHERE task_id = ? AND task_created_at = ?`,
            )
            .get(input.taskId, input.taskCreatedAt) as { count: number }
        ).count,
      );
      return { revisions: rows.map(summaryFromRow), total };
    },

    recordQuestionWakeRoute(input) {
      db.prepare(
        'INSERT OR IGNORE INTO task_question_wake_routes(client_turn_id,task_id,task_created_at,record_key,version,action,owner_user_id,conversation_id) VALUES(?,?,?,?,?,?,?,?)',
      ).run(
        input.clientTurnId,
        input.taskId,
        input.taskCreatedAt,
        input.key,
        input.version,
        input.action,
        input.ownerUserId,
        input.conversationId,
      );
      const row = db
        .prepare(
          'SELECT task_id,task_created_at,owner_user_id,conversation_id FROM task_question_wake_routes WHERE client_turn_id=?',
        )
        .get(input.clientTurnId) as {
        task_id: string;
        task_created_at: string;
        owner_user_id: string;
        conversation_id: string;
      };
      return (
        row.task_id === input.taskId &&
        row.task_created_at === input.taskCreatedAt &&
        row.owner_user_id === input.ownerUserId &&
        row.conversation_id === input.conversationId
      );
    },
    questionWakeRoute(clientTurnId) {
      const row = db
        .prepare(
          'SELECT task_id,task_created_at,owner_user_id,conversation_id FROM task_question_wake_routes WHERE client_turn_id=?',
        )
        .get(clientTurnId) as
        | {
            task_id: string;
            task_created_at: string;
            owner_user_id: string;
            conversation_id: string;
          }
        | undefined;
      return row
        ? {
            taskId: row.task_id,
            taskCreatedAt: row.task_created_at,
            ownerUserId: row.owner_user_id,
            conversationId: row.conversation_id,
          }
        : undefined;
    },
    pendingQuestionWakes(limit = 64) {
      const bound = Math.min(128, Math.max(1, Math.trunc(limit)));
      return (
        db
          .prepare(`SELECT ${RECORD_COLUMNS}, v.task_created_at FROM task_record_versions v
        LEFT JOIN task_question_wake_acknowledgements a ON a.task_id=v.task_id AND a.task_created_at=v.task_created_at
          AND a.record_key=v.record_key AND a.version=v.version AND a.action=v.action
        LEFT JOIN task_question_wake_retries r ON r.task_id=v.task_id AND r.task_created_at=v.task_created_at AND r.record_key=v.record_key AND r.version=v.version AND r.action=v.action
        WHERE v.kind='question' AND (v.action='answer' OR (v.action='set' AND v.author_kind='session')) AND a.task_id IS NULL
        AND NOT EXISTS (SELECT 1 ${AUTOMATION_MARK_OF_V})
        AND (r.next_at IS NULL OR r.next_at<=?) ORDER BY v.created_at,v.task_id,v.ordinal LIMIT ?`)
          .all(now().getTime(), bound) as (RecordRow & {
          task_created_at: string;
        })[]
      ).map((row) => ({
        incarnation: {
          taskId: row.task_id,
          taskCreatedAt: row.task_created_at,
        },
        record: recordFromRow(row),
      }));
    },
    acknowledgeQuestionWake(input) {
      db.prepare(`INSERT OR IGNORE INTO task_question_wake_acknowledgements(task_id,task_created_at,record_key,version,action)
        SELECT task_id,task_created_at,record_key,version,action FROM task_record_versions
        WHERE task_id=? AND task_created_at=? AND kind='question' AND record_key=? AND version=? AND action=?`).run(
        input.taskId,
        input.taskCreatedAt,
        input.key,
        input.version,
        input.action,
      );
    },
    deferQuestionWake(input) {
      db.prepare(
        `INSERT INTO task_question_wake_retries(task_id,task_created_at,record_key,version,action,next_at) VALUES(?,?,?,?,?,?) ON CONFLICT(task_id,task_created_at,record_key,version,action) DO UPDATE SET next_at=excluded.next_at`,
      ).run(
        input.taskId,
        input.taskCreatedAt,
        input.key,
        input.version,
        input.action,
        now().getTime() + 60_000,
      );
    },
    writeRecord(input) {
      const checked = checkTaskRecordWrite(input.write);
      if (!checked.ok) return { kind: 'refused', refusal: checked.refusal };
      // Only the fields named here are read: nothing sent beside or inside
      // the write can mark the record as an automation run's.
      return appendVersion(
        {
          projectId: input.projectId,
          taskId: input.taskId,
          taskCreatedAt: input.taskCreatedAt,
          author: input.author,
          ...(input.beforeCommit ? { beforeCommit: input.beforeCommit } : {}),
        },
        checked.write,
        undefined,
      );
    },

    writeAutomationQuestion(input) {
      if (
        !/^[0-9a-f]{64}$/.test(input.mark.runId) ||
        !/^[0-9a-f]{32}$/.test(input.mark.waitId)
      )
        throw new Error('An automation question names its run and wait.');
      const checked = checkTaskRecordWrite({
        kind: 'question',
        key: input.key,
        ...input.write,
      });
      if (!checked.ok) return { kind: 'refused', refusal: checked.refusal };
      return appendVersion(input, checked.write, {
        runId: input.mark.runId,
        waitId: input.mark.waitId,
      });
    },

    listOpenAutomationQuestions(limit = 256) {
      const bound = Math.min(256, Math.max(1, Math.trunc(limit)));
      return (
        db
          .prepare(
            `SELECT ${RECORD_COLUMNS}, v.task_created_at, v.project_id
               FROM task_record_versions v
              WHERE v.kind = 'question' AND v.state = 'open'
                AND ${IS_CURRENT_VERSION}
                AND EXISTS (SELECT 1 ${AUTOMATION_MARK_OF_V})
              ORDER BY v.created_at, v.task_id, v.ordinal LIMIT ?`,
          )
          .all(bound) as (RecordRow & {
          task_created_at: string;
          project_id: string;
        })[]
      ).map((row) => ({
        projectId: row.project_id,
        incarnation: {
          taskId: row.task_id,
          taskCreatedAt: row.task_created_at,
        },
        record: recordFromRow(row),
      }));
    },

    listRecords,
    listRecordVersions(input) {
      return (
        db
          .prepare(
            `SELECT ${RECORD_COLUMNS} FROM task_record_versions v
              WHERE v.task_id = ? AND v.task_created_at = ? AND v.kind = ?
                AND v.record_key = ?
              ORDER BY v.version`,
          )
          .all(
            input.taskId,
            input.taskCreatedAt,
            input.kind,
            input.key,
          ) as RecordRow[]
      ).map(recordFromRow);
    },

    listStandingRecords(input) {
      const live = liveByRecency(input).filter(
        (record) => record.importance === 'standing',
      );
      return {
        decisions: live.filter((record) => record.kind === 'decision'),
        deadEnds: live.filter((record) => record.kind === 'dead_end'),
      };
    },

    dismissLearningCandidate(input) {
      return transact<TaskLearningDismissResult>(input, () => {
        const existing = readDismissal(input);
        if (existing)
          return {
            commit: false,
            value: { kind: 'already-dismissed', dismissal: existing },
          };
        // Any promotion row stops a dismissal (round 3 F1, kept in round
        // 5): a version whose store left the Project is a closed review,
        // not an open candidate, so nothing needs to dismiss it.
        if (readPromotion(input))
          return { commit: false, value: { kind: 'promoted' } };
        const current = currentRecord(input, input.kind, input.key);
        if (
          !current ||
          current.version !== input.version ||
          current.state !== 'active' ||
          current.importance !== 'standing'
        )
          return { commit: false, value: { kind: 'not-a-candidate' } };
        const dismissal: TaskLearningDismissalRecord = {
          kind: input.kind,
          key: input.key,
          version: input.version,
          principalId: input.principalId,
          dismissedAt: now().toISOString(),
        };
        db.prepare(
          `INSERT INTO task_learning_dismissals (project_id, task_id,
               task_created_at, kind, record_key, version, principal_id,
               dismissed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.projectId,
          input.taskId,
          input.taskCreatedAt,
          dismissal.kind,
          dismissal.key,
          dismissal.version,
          dismissal.principalId,
          dismissal.dismissedAt,
        );
        return { commit: true, value: { kind: 'dismissed', dismissal } };
      });
    },

    claimLearningPromotion(input) {
      return transact<TaskLearningPromotionClaim>(input, () => {
        if (readDismissal(input))
          return { commit: false, value: { kind: 'dismissed' } };
        const row = readPromotion(input);
        if (row)
          return {
            commit: false,
            value: { kind: 'existing', promotion: promotionFromRow(row) },
          };
        const promotion: TaskLearningPromotionRecord = {
          kind: input.kind,
          key: input.key,
          version: input.version,
          rootId: input.rootId,
          adapterId: input.adapterId,
          storeRoot: input.storeRoot,
          principalId: input.principalId,
          promotedAt: now().toISOString(),
        };
        db.prepare(
          `INSERT INTO task_learning_promotions (project_id, task_id,
             task_created_at, kind, record_key, version, root_id,
             adapter_id, store_root, principal_id, promoted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.projectId,
          input.taskId,
          input.taskCreatedAt,
          promotion.kind,
          promotion.key,
          promotion.version,
          promotion.rootId,
          promotion.adapterId,
          promotion.storeRoot,
          promotion.principalId,
          promotion.promotedAt,
        );
        return { commit: true, value: { kind: 'claimed', promotion } };
      });
    },

    listLearningPromotions(input) {
      return (
        db
          .prepare(
            `SELECT ${PROMOTION_COLUMNS} FROM task_learning_promotions
              WHERE task_id = ? AND task_created_at = ?
              ORDER BY promoted_at, kind, record_key, version`,
          )
          .all(input.taskId, input.taskCreatedAt) as PromotionRow[]
      ).map(promotionFromRow);
    },

    listLearningDismissals(input) {
      return (
        db
          .prepare(
            `SELECT ${DISMISSAL_COLUMNS} FROM task_learning_dismissals
              WHERE task_id = ? AND task_created_at = ?
              ORDER BY dismissed_at, kind, record_key, version`,
          )
          .all(input.taskId, input.taskCreatedAt) as DismissalRow[]
      ).map(dismissalFromRow);
    },

    listOpenQuestions(input) {
      return liveByRecency(input)
        .filter((record) => record.state === 'open')
        .map((record) => ({
          record,
          ...(record.author.kind === 'session'
            ? { askedBySessionId: record.author.sessionId }
            : {}),
        }));
    },

    currentSummaries(incarnations) {
      const summaries = new Map<string, { text: string; createdAt: string }>();
      const wanted = new Map(
        incarnations.map((entry) => [entry.taskId, entry.taskCreatedAt]),
      );
      const ids = [...wanted.keys()];
      for (let start = 0; start < ids.length; start += COUNT_CHUNK) {
        const chunk = ids.slice(start, start + COUNT_CHUNK);
        const rows = db
          .prepare(
            `SELECT s.task_id, s.task_created_at, s.text, s.created_at
               FROM task_summary_revisions s
              WHERE s.task_id IN (${chunk.map(() => '?').join(', ')})
                AND s.revision = (
                  SELECT MAX(r.revision) FROM task_summary_revisions r
                   WHERE r.task_id = s.task_id
                     AND r.task_created_at = s.task_created_at)`,
          )
          .all(...chunk) as Array<{
          task_id: string;
          task_created_at: string;
          text: string;
          created_at: string;
        }>;
        // Only the incarnation asked about, as for open questions.
        for (const row of rows)
          if (wanted.get(row.task_id) === row.task_created_at)
            summaries.set(row.task_id, {
              text: row.text,
              createdAt: row.created_at,
            });
      }
      return summaries;
    },

    countOpenQuestions(incarnations, includeAutomation) {
      const counts = new Map<string, number>();
      const wanted = new Map(
        incarnations.map((entry) => [entry.taskId, entry.taskCreatedAt]),
      );
      const ids = [...wanted.keys()];
      for (let start = 0; start < ids.length; start += COUNT_CHUNK) {
        const chunk = ids.slice(start, start + COUNT_CHUNK);
        const rows = db
          .prepare(
            `SELECT v.task_id, v.task_created_at, m.run_id, m.wait_id, COUNT(*) AS count
               FROM task_record_versions v
               LEFT JOIN task_record_automation_marks m ON m.task_id = v.task_id
                 AND m.task_created_at = v.task_created_at AND m.record_key = v.record_key
              WHERE v.task_id IN (${chunk.map(() => '?').join(', ')})
                AND v.kind = 'question' AND v.state = 'open'
                AND ${IS_CURRENT_VERSION}
              GROUP BY v.task_id, v.task_created_at, m.run_id, m.wait_id`,
          )
          .all(...chunk) as Array<{
          task_id: string;
          task_created_at: string;
          run_id: string | null;
          wait_id: string | null;
          count: number;
        }>;
        // Only the incarnation asked about: an earlier one's questions
        // belong to a Task that no longer exists.
        for (const row of rows) {
          if (wanted.get(row.task_id) !== row.task_created_at) continue;
          if (
            row.run_id !== null &&
            row.wait_id !== null &&
            includeAutomation &&
            !includeAutomation(row.task_id, {
              runId: row.run_id,
              waitId: row.wait_id,
            })
          )
            continue;
          counts.set(
            row.task_id,
            (counts.get(row.task_id) ?? 0) + Number(row.count),
          );
        }
      }
      return counts;
    },
  };
}
