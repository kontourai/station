import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isTaskRoomAttachments } from '@kontourai/station-contracts/project-task-room';
import {
  TASK_ROOM_WORK_VERSION,
  type TaskRoomContextSnapshot,
  type TaskRoomWorkRecord,
} from '@kontourai/station-contracts/task-room-work';
import {
  mutateJsonFile,
  mutateJsonFileWithGuardedRead,
} from '../../domain/file-storage-helpers.js';
import { mapWithConcurrency } from '../../utils/bounded-async.js';
import { validTaskRoomContext } from './task-room-context.js';

/**
 * Where agent requests in Tasks are kept.
 *
 * Each Task has a file of its own, so a busy one never uses up the room of the
 * others, and nothing a person can see has to make way. The Brief a request
 * took along is stored once per revision. `task-room-work.json` holds the
 * requests of guests, and until its first use here those of all Tasks: they
 * move to their own files by themselves.
 */

/** `task-room-work.json`: guests' requests of the whole Station. */
export const MAX_BYTES = 4 * 1024 * 1024;
export const MAX_REQUESTS = 256;
/** One Task. */
export const MAX_TASK_REQUESTS = 1_000;
const MAX_TASK_BYTES = 8 * 1024 * 1024;
/** Kept free for how accepted requests end, and for replies to them. */
const TASK_BYTES_FOR_LATER = 1024 * 1024;
const TASK_FILE_VERSION = 'station.task-room-work-task/v1' as const;

export class TaskRoomWorkUnavailableError extends Error {}

export function journalBytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value, null, 2));
}

export interface ReplyContext {
  textKey: string;
  throughSeq: number;
  appendix: string;
  includesPlan: boolean;
  includesHistory: boolean;
  delivered: boolean;
}

function validReplyContext(value: unknown): value is ReplyContext {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return (
    Object.keys(row).length === 6 &&
    typeof row.includesHistory === 'boolean' &&
    typeof row.includesPlan === 'boolean' &&
    typeof row.textKey === 'string' &&
    /^[0-9a-f]{64}$/.test(row.textKey) &&
    typeof row.throughSeq === 'number' &&
    Number.isSafeInteger(row.throughSeq) &&
    row.throughSeq >= 0 &&
    typeof row.appendix === 'string' &&
    row.appendix.length <= 48000 &&
    typeof row.delivered === 'boolean'
  );
}

export type StoredRecord = Omit<TaskRoomWorkRecord, 'requesterId'> & {
  ownerId: string;
  throughSeq?: number;
  replyAdmissions?: {
    operationId: string;
    requesterId: string;
    clientTurnId: string;
    extra?: ReplyContext | null;
  }[];
};
const CONTEXT_STORE_VERSION = 'station.task-room-work-store/v2' as const;
const EXECUTION_STORE_VERSION = 'station.task-room-work-store/v3' as const;
const ATTACHMENT_STORE_VERSION = 'station.task-room-work-store/v4' as const;
export const SHARED_STORE_VERSION = 'station.task-room-work-store/v5' as const;
export type Store = {
  version:
    | typeof TASK_ROOM_WORK_VERSION
    | typeof CONTEXT_STORE_VERSION
    | typeof EXECUTION_STORE_VERSION
    | typeof ATTACHMENT_STORE_VERSION
    | typeof SHARED_STORE_VERSION;
  records: StoredRecord[];
  shared?: unknown[];
};
export function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= limit
  );
}

function validRecord(
  value: unknown,
  validContext: typeof validTaskRoomContext = validTaskRoomContext,
): value is StoredRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (
    Object.keys(r).length ===
      11 +
        Number(r.throughSeq !== undefined) +
        Number(r.attachments !== undefined) +
        Number(r.context !== undefined) +
        Number(r.replyAdmissions !== undefined) +
        Number(r.executionAgentId !== undefined) +
        Number(r.modelId !== undefined) +
        Number(r.modelOptionsDigest !== undefined) +
        Number(r.expectedDefinitionFingerprint !== undefined) &&
    (r.executionAgentId === undefined || validText(r.executionAgentId, 64)) &&
    (r.expectedDefinitionFingerprint === undefined ||
      (r.executionAgentId !== undefined &&
        typeof r.expectedDefinitionFingerprint === 'string' &&
        /^sha256:[0-9a-f]{64}$/.test(r.expectedDefinitionFingerprint))) &&
    (r.modelId === undefined || validText(r.modelId, 512)) &&
    (r.modelOptionsDigest === undefined ||
      (typeof r.modelOptionsDigest === 'string' &&
        /^[0-9a-f]{64}$/.test(r.modelOptionsDigest))) &&
    (r.throughSeq === undefined ||
      (typeof r.throughSeq === 'number' &&
        Number.isSafeInteger(r.throughSeq) &&
        r.throughSeq >= 0)) &&
    (r.replyAdmissions === undefined ||
      (Array.isArray(r.replyAdmissions) &&
        r.replyAdmissions.length <= MAX_TASK_REQUESTS &&
        r.replyAdmissions.every((reply: unknown) => {
          if (!reply || typeof reply !== 'object') return false;
          const value = reply as Record<string, unknown>;
          return (
            Object.keys(value).length ===
              3 + Number(value.extra !== undefined) &&
            (value.extra === undefined ||
              value.extra === null ||
              validReplyContext(value.extra)) &&
            validText(value.operationId, 160) &&
            validText(value.requesterId, 512) &&
            typeof value.clientTurnId === 'string' &&
            /^room-reply:[0-9a-f-]{36}$/.test(value.clientTurnId)
          );
        }))) &&
    validText(r.taskId, 160) &&
    validText(r.projectId, 160) &&
    validText(r.taskCreatedAt, 40) &&
    (r.context === undefined ||
      validContext(r.context, {
        taskId: r.taskId,
        projectId: r.projectId,
        taskCreatedAt: r.taskCreatedAt,
      })) &&
    r.version === TASK_ROOM_WORK_VERSION &&
    ['operationId', 'ownerId', 'agentId'].every((key) =>
      validText(r[key], 160),
    ) &&
    (r.attachments === undefined || isTaskRoomAttachments(r.attachments)) &&
    validText(r.prompt, 12_000) &&
    typeof r.sessionId === 'string' &&
    /^task:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      r.sessionId,
    ) &&
    typeof r.createdAt === 'string' &&
    !Number.isNaN(Date.parse(r.createdAt)) &&
    typeof r.state === 'string' &&
    ['starting', 'dispatched', 'indeterminate', 'refused'].includes(r.state)
  );
}

export function checkedStore(value: unknown): Store {
  if (!value || typeof value !== 'object')
    throw new TaskRoomWorkUnavailableError(
      'Agent request history is unavailable.',
    );
  const store = value as Store;
  // Personal mutations preserve shared reservations without interpreting private witnesses.
  const shared = store.version === SHARED_STORE_VERSION;
  if (
    Object.keys(store).length !== (shared ? 3 : 2) ||
    (shared && !Array.isArray(store.shared)) ||
    (!shared &&
      store.version !== TASK_ROOM_WORK_VERSION &&
      store.version !== CONTEXT_STORE_VERSION &&
      store.version !== EXECUTION_STORE_VERSION &&
      store.version !== ATTACHMENT_STORE_VERSION) ||
    !Array.isArray(store.records) ||
    store.records.length + (store.shared?.length ?? 0) > MAX_REQUESTS ||
    !store.records.every((record) => validRecord(record)) ||
    (!shared &&
      store.version !== ATTACHMENT_STORE_VERSION &&
      store.records.some((record) => record.attachments !== undefined)) ||
    (!shared &&
      store.version !== ATTACHMENT_STORE_VERSION &&
      store.version !== EXECUTION_STORE_VERSION &&
      store.records.some(
        (record) =>
          record.executionAgentId !== undefined ||
          record.expectedDefinitionFingerprint !== undefined ||
          record.modelId !== undefined ||
          record.modelOptionsDigest !== undefined,
      )) ||
    (store.version === TASK_ROOM_WORK_VERSION &&
      store.records.some((record) => record.context !== undefined))
  )
    throw new TaskRoomWorkUnavailableError('Agent request history is corrupt.');
  checkedRecords(store.records);
  return store;
}

function checkedRecords(records: StoredRecord[]): StoredRecord[] {
  const identities = new Set(
    records.map((r) => JSON.stringify([r.taskId, r.ownerId, r.operationId])),
  );
  if (identities.size !== records.length)
    throw new TaskRoomWorkUnavailableError(
      'Agent request identities conflict.',
    );
  if (
    new Set(records.map((record) => record.sessionId)).size !== records.length
  )
    throw new TaskRoomWorkUnavailableError(
      'Agent execution identities conflict.',
    );
  return records;
}

interface TaskFile {
  version: typeof TASK_FILE_VERSION;
  /** Each Brief once, by its digest. */
  contexts: Record<string, TaskRoomContextSnapshot>;
  records: (Omit<StoredRecord, 'context'> & { contextDigest?: string })[];
}

const emptyTaskFile = (): TaskFile => ({
  version: TASK_FILE_VERSION,
  contexts: {},
  records: [],
});

function openTaskFile(value: unknown): StoredRecord[] {
  const file = value as TaskFile | null;
  if (
    !file ||
    file.version !== TASK_FILE_VERSION ||
    Object.keys(file).length !== 3 ||
    !file.contexts ||
    typeof file.contexts !== 'object' ||
    !Array.isArray(file.records) ||
    file.records.length > MAX_TASK_REQUESTS
  )
    throw new TaskRoomWorkUnavailableError('Agent request history is corrupt.');
  const records = file.records.map((stored) => {
    const { contextDigest, ...record } = stored ?? {};
    if (contextDigest === undefined) return record;
    const context = Object.hasOwn(file.contexts, contextDigest)
      ? file.contexts[contextDigest]
      : undefined;
    if (context?.digest !== contextDigest)
      throw new TaskRoomWorkUnavailableError(
        'Agent request history is corrupt.',
      );
    return { ...record, context };
  });
  // Checking a Brief hashes all of it. Many requests share one, so each is
  // checked once for its Task, however often it is used.
  const checked = new Set<string>();
  const validContext: typeof validTaskRoomContext = (
    context,
    scope,
  ): context is TaskRoomContextSnapshot => {
    const key = JSON.stringify([
      (context as TaskRoomContextSnapshot | null)?.digest,
      scope.taskId,
      scope.projectId,
      scope.taskCreatedAt,
    ]);
    if (checked.has(key)) return true;
    if (!validTaskRoomContext(context, scope)) return false;
    checked.add(key);
    return true;
  };
  if (!records.every((record) => validRecord(record, validContext)))
    throw new TaskRoomWorkUnavailableError('Agent request history is corrupt.');
  return checkedRecords(records);
}

function closeTaskFile(records: readonly StoredRecord[]): TaskFile {
  const file = emptyTaskFile();
  for (const { context, ...record } of records) {
    if (context) file.contexts[context.digest] = context;
    file.records.push({
      ...record,
      ...(context ? { contextDigest: context.digest } : {}),
    });
  }
  return file;
}

/** Whether a Task can take a new request in, with room for what follows. */
export const fitsOneTask = (records: readonly StoredRecord[]) =>
  records.length <= MAX_TASK_REQUESTS &&
  journalBytes(closeTaskFile(records)) <= MAX_TASK_BYTES - TASK_BYTES_FOR_LATER;

export class TaskRequestFiles {
  private readonly folder: string;
  private moved?: Promise<void>;

  /** `journal`: the Station-wide file, `task-room-work.json`. */
  constructor(private readonly journal: string) {
    this.folder = journal.replace(/\.json$/, '');
  }

  async read(taskId: string): Promise<StoredRecord[]> {
    await this.ready();
    return this.readFile(this.pathOf(taskId));
  }

  /** Reads only Tasks that have requests. */
  async readMany(taskIds: readonly string[]): Promise<StoredRecord[]> {
    await this.ready();
    const present = new Set(await readdir(this.folder).catch(missing([])));
    const wanted = [...new Set(taskIds)].filter((id) =>
      present.has(fileNameOf(id)),
    );
    const read = await mapWithConcurrency(wanted, 8, (id) =>
      this.readFile(this.pathOf(id)),
    );
    return read.flat();
  }

  /** `prepare` sees the records before `change`, inside the same lock. */
  async mutate(
    taskId: string,
    change: (records: StoredRecord[]) => StoredRecord[],
    prepare?: (records: readonly StoredRecord[]) => Promise<void>,
  ): Promise<void> {
    await this.ready();
    await this.change(taskId, change, prepare);
  }

  private async change(
    taskId: string,
    change: (records: StoredRecord[]) => StoredRecord[],
    prepare?: (records: readonly StoredRecord[]) => Promise<void>,
  ): Promise<void> {
    const path = this.pathOf(taskId);
    let records: StoredRecord[] = [];
    await mutateJsonFileWithGuardedRead<TaskFile>(
      path,
      emptyTaskFile(),
      async () => {
        records = await this.readFile(path);
        await prepare?.(records);
        return emptyTaskFile();
      },
      () => closeTaskFile(change(records)),
      { maxBytes: MAX_TASK_BYTES, label: 'Task room agent requests' },
    );
  }

  private pathOf(taskId: string): string {
    return join(this.folder, fileNameOf(taskId));
  }

  private async readFile(path: string): Promise<StoredRecord[]> {
    const bytes = await readFile(path).catch(missing(undefined));
    if (!bytes) return [];
    if (bytes.length > MAX_TASK_BYTES)
      throw new TaskRoomWorkUnavailableError(
        'Agent request history exceeds its limit.',
      );
    return openTaskFile(JSON.parse(bytes.toString('utf8')));
  }

  /** Resolves once the Station-wide file holds no Task's own requests. */
  ready(): Promise<void> {
    this.moved ??= this.move().catch((error) => {
      this.moved = undefined;
      throw error;
    });
    return this.moved;
  }

  /**
   * Each Task's file is written before the old list lets go of its requests,
   * and takes only those it lacks. So a move that is cut off can be repeated.
   */
  private async move(): Promise<void> {
    const bytes = await readFile(this.journal).catch(missing(undefined));
    if (!bytes) return;
    if (bytes.length > MAX_BYTES)
      throw new TaskRoomWorkUnavailableError(
        'Agent request history exceeds its limit.',
      );
    const { records } = checkedStore(JSON.parse(bytes.toString('utf8')));
    if (records.length === 0) return;
    for (const taskId of new Set(records.map((record) => record.taskId)))
      await this.change(taskId, (present) => {
        const known = new Set(present.map((record) => record.sessionId));
        return [
          ...records.filter(
            (record) =>
              record.taskId === taskId && !known.has(record.sessionId),
          ),
          ...present,
        ];
      });
    const gone = new Set(records.map((record) => record.sessionId));
    await mutateJsonFile<Store>(
      this.journal,
      { version: TASK_ROOM_WORK_VERSION, records: [] },
      (raw) => {
        const store = checkedStore(raw);
        return {
          ...store,
          records: store.records.filter((r) => !gone.has(r.sessionId)),
        };
      },
      { maxBytes: MAX_BYTES, label: 'Task room agent requests' },
    );
  }
}

const fileNameOf = (taskId: string) =>
  `${createHash('sha256').update(taskId).digest('hex')}.json`;

const missing =
  <T>(value: T) =>
  (error: unknown): T => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return value;
    throw error;
  };
