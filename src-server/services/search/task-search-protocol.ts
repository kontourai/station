/** Private, data-only protocol for the fixed first-party Task read operation. */
import { types } from 'node:util';
import type {
  UnifiedSearchOpenResolution,
  UnifiedSearchProvider,
  UnifiedSearchProviderRequest,
} from '@kontourai/station-contracts/unified-search';
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import { UNIFIED_SEARCH_LIMITS } from './unified-search-service.js';

export const MAX_TASK_PROJECT_REFS = 512;
const MAX_PROJECT_REF_LENGTH = 256;
/** Far above what one Station shares (512 Tasks), so it never limits a search. */
const MAX_TASK_REFS = 8192;
const MAX_TASK_REF_LENGTH = 128;

export type TaskSearchProviderRequest = Omit<
  UnifiedSearchProviderRequest,
  'filters'
> & {
  filters?: UnifiedSearchProviderRequest['filters'] & {
    projectRefs?: readonly string[];
    /** Only these Tasks: what is shared with whoever isn't the owner. */
    taskRefs?: readonly string[];
  };
};

export interface TaskSearchProvider extends UnifiedSearchProvider {
  search(
    request: TaskSearchProviderRequest,
    signal: AbortSignal,
  ): ReturnType<UnifiedSearchProvider['search']>;
}

export const TASK_SEARCH_LIMITS = Object.freeze({
  fileBytes: 8 * 1024 * 1024,
  // JSON can escape each byte of a Project or Task reference.
  requestBytes:
    2048 +
    MAX_TASK_PROJECT_REFS * (MAX_PROJECT_REF_LENGTH * 2 + 3) +
    MAX_TASK_REFS * (MAX_TASK_REF_LENGTH * 2 + 3),
  responseBytes: 20 * 1024,
  deadlineMs: UNIFIED_SEARCH_LIMITS.providerTimeoutMs,
  closeWaitMs: 100,
  workerMemoryMb: 128,
});

interface TaskSearchRequest {
  type: 'task-search';
  id: number;
  query: string;
  limit: number;
  includeTasks: boolean;
  projectId?: string;
  projectRefs?: readonly string[];
  taskRefs?: readonly string[];
  taskId?: string;
}

export interface TaskOpenRequest {
  type: 'task-open';
  id: number;
  projectId: string;
  taskId: string;
}
type TaskReadRequest = TaskSearchRequest | TaskOpenRequest;

function data(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || types.isProxy(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const result: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !keys.includes(key)) return null;
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (!('value' in descriptor)) return null;
    result[key] = descriptor.value;
  }
  return result;
}

export function boundedTaskText(
  value: unknown,
  maximum: number,
): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maximum &&
    value.trim().length > 0 &&
    Buffer.byteLength(value) <= maximum &&
    [...value].every(
      (character) =>
        character.codePointAt(0)! >= 32 && character.codePointAt(0) !== 127,
    )
  );
}

export function taskReadRequest(
  request: TaskSearchProviderRequest,
  id: number,
): TaskSearchRequest | null {
  const record = data(request, [
    'version',
    'query',
    'limit',
    'filters',
    'continuation',
  ]);
  if (
    !record ||
    record.version !== UNIFIED_SEARCH_V1 ||
    record.continuation !== undefined
  )
    return null;
  const filters =
    record.filters === undefined
      ? {}
      : data(record.filters, [
          'kinds',
          'projectId',
          'projectRefs',
          'taskRefs',
          'taskId',
        ]);
  if (!filters) return null;
  let includeTasks = true;
  if (filters.kinds !== undefined) {
    const kinds = filters.kinds;
    if (!Array.isArray(kinds) || types.isProxy(kinds) || kinds.length > 10)
      return null;
    const descriptors = Object.getOwnPropertyDescriptors(kinds);
    if (Reflect.ownKeys(descriptors).length !== kinds.length + 1) return null;
    const values: string[] = [];
    for (let index = 0; index < kinds.length; index++) {
      const descriptor = descriptors[String(index)];
      if (
        !descriptor ||
        !('value' in descriptor) ||
        typeof descriptor.value !== 'string' ||
        ![
          'project',
          'task',
          'session',
          'message',
          'file',
          'output',
          'run',
          'evidence',
          'receipt',
          'contribution',
        ].includes(descriptor.value)
      )
        return null;
      values.push(descriptor.value);
    }
    includeTasks = values.includes('task');
  }
  const parsed = parseTaskReadRequest({
    type: 'task-search',
    id,
    query: record.query,
    limit: record.limit,
    includeTasks,
    ...(filters.projectId === undefined
      ? {}
      : { projectId: filters.projectId }),
    ...(filters.projectRefs === undefined
      ? {}
      : { projectRefs: filters.projectRefs }),
    ...(filters.taskRefs === undefined ? {} : { taskRefs: filters.taskRefs }),
    ...(filters.taskId === undefined ? {} : { taskId: filters.taskId }),
  });
  return parsed?.type === 'task-search' ? parsed : null;
}

function validRefs(
  value: unknown,
  maximum: number,
  maximumLength: number,
): boolean {
  if (!Array.isArray(value) || types.isProxy(value) || value.length > maximum)
    return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = descriptors[String(index)];
    if (
      !descriptor ||
      !('value' in descriptor) ||
      !boundedTaskText(descriptor.value, maximumLength)
    )
      return false;
  }
  return true;
}

export function parseTaskReadRequest(value: unknown): TaskReadRequest | null {
  const record = data(value, [
    'type',
    'id',
    'query',
    'limit',
    'includeTasks',
    'projectId',
    'projectRefs',
    'taskRefs',
    'taskId',
  ]);
  if (record?.type === 'task-open') {
    return Object.keys(record).length === 4 &&
      Number.isSafeInteger(record.id) &&
      (record.id as number) >= 1 &&
      boundedTaskText(record.projectId, UNIFIED_SEARCH_LIMITS.idBytes) &&
      boundedTaskText(record.taskId, UNIFIED_SEARCH_LIMITS.idBytes)
      ? (record as unknown as TaskOpenRequest)
      : null;
  }
  if (
    record?.type !== 'task-search' ||
    !Number.isSafeInteger(record.id) ||
    (record.id as number) < 1 ||
    !boundedTaskText(record.query, UNIFIED_SEARCH_LIMITS.queryBytes) ||
    !Number.isInteger(record.limit) ||
    (record.limit as number) < 1 ||
    (record.limit as number) > UNIFIED_SEARCH_LIMITS.resultsPerProvider ||
    typeof record.includeTasks !== 'boolean' ||
    (record.projectId !== undefined &&
      !boundedTaskText(record.projectId, UNIFIED_SEARCH_LIMITS.idBytes)) ||
    (record.projectRefs !== undefined &&
      !validRefs(
        record.projectRefs,
        MAX_TASK_PROJECT_REFS,
        MAX_PROJECT_REF_LENGTH,
      )) ||
    (record.taskRefs !== undefined &&
      !validRefs(record.taskRefs, MAX_TASK_REFS, MAX_TASK_REF_LENGTH)) ||
    (record.taskId !== undefined &&
      !boundedTaskText(record.taskId, UNIFIED_SEARCH_LIMITS.idBytes))
  )
    return null;
  return record as unknown as TaskReadRequest;
}

export function parseTaskOpenResolution(
  value: unknown,
  request: TaskOpenRequest,
): UnifiedSearchOpenResolution | null {
  const result = data(value, ['state', 'target']);
  if (!result) return null;
  if (result.state === 'not-found' || result.state === 'unavailable')
    return Object.keys(result).length === 1 ? { state: result.state } : null;
  if (result.state !== 'resolved' || Object.keys(result).length !== 2)
    return null;
  const target = data(result.target, ['kind', 'projectId', 'taskId']);
  return target &&
    Object.keys(target).length === 3 &&
    target.kind === 'task' &&
    target.projectId === request.projectId &&
    target.taskId === request.taskId
    ? {
        state: 'resolved',
        target: {
          kind: 'task',
          projectId: request.projectId,
          taskId: request.taskId,
        },
      }
    : null;
}
