import { hash } from 'node:crypto';
import type {
  RelationGraphLink,
  TaskRecord,
} from '@kontourai/station-contracts/task-graph';
import type {
  TaskRelationshipReceipt,
  TaskWorkChatRecord,
} from './task-relationship-state.js';

export interface TaskTransferFence {
  taskId: string;
  taskCreatedAt: string;
  operation: string;
  taskDigest: string;
  phase: 'source' | 'target' | 'active';
}

interface Graph {
  tasks: (TaskRecord & { dispatchReservation?: unknown })[];
  workChats: TaskWorkChatRecord[];
  relationshipReceipts: TaskRelationshipReceipt[];
  links: RelationGraphLink[];
  dispatches: { taskId: string }[];
  answerNarrativePins: { taskId: string }[];
  declaredPullRequestKeeps: { taskId: string }[];
  declaredPullRequestKeepTombstones: { taskId: string }[];
  transferFences?: TaskTransferFence[];
}

// Only an in-process, positively acknowledged refusal can release a fresh
// fence. A denial on delivery has the same public shape but no such proof.
export const deniedBeforeTaskCommit = Object.freeze({
  kind: 'denied',
} as const);

export interface TaskTransferRequest {
  taskId: string;
  operation: string;
  action: 'check' | 'inspect' | 'reserve' | 'export' | 'import' | 'activate';
  current(): boolean;
}

function isolatedTask(data: Graph, id: string) {
  const task = data.tasks.find((t) => t.id === id);
  if (
    !task ||
    task.dispatchReservation ||
    task.sessionId ||
    task.dispatchedAt ||
    task.agentId ||
    task.skillName ||
    task.workItemRef ||
    task.sourceProvider ||
    task.parent ||
    task.relationshipRevision ||
    task.resumes ||
    task.closeOnMerge ||
    task.pullRequestWatch ||
    task.pullRequestWatchHold ||
    task.repairStop ||
    !['todo', 'ready'].includes(task.status) ||
    data.tasks.some((t) => t.parent?.taskId === id) ||
    data.workChats.some((c) => c.task.taskId === id) ||
    data.relationshipReceipts.some(({ result: r }) =>
      'child' in r
        ? [r.child, r.parent, r.previousParent].some(
            (ref) => ref?.taskId === id,
          )
        : r.task.taskId === id,
    ) ||
    data.links.some(
      (l) =>
        (l.sourceType === 'task' && l.sourceId === id) ||
        (l.targetType === 'task' && l.targetId === id),
    ) ||
    [
      data.dispatches,
      data.answerNarrativePins,
      data.declaredPullRequestKeeps,
      data.declaredPullRequestKeepTombstones,
    ].some((rows) => rows.some((r) => r.taskId === id))
  )
    return;
  return task;
}

// A local checkout and the operator who staged the target stay local. The
// portable Task fields must agree before either side accepts the archive.
function digest(task: TaskRecord) {
  return hash(
    'sha256',
    JSON.stringify([
      task.projectId,
      task.id,
      task.title,
      task.description,
      task.priority,
      task.status,
    ]),
  );
}

export function validTransferFences(data: Graph): boolean {
  if (data.transferFences === undefined) return true;
  const seen = new Set<string>();
  return (
    Array.isArray(data.transferFences) &&
    data.transferFences.every((f) => {
      if (
        !f ||
        Object.keys(f).length !== 5 ||
        typeof f.taskId !== 'string' ||
        seen.has(f.taskId) ||
        typeof f.operation !== 'string' ||
        !/^[a-f0-9]{64}$/.test(f.operation) ||
        typeof f.taskDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(f.taskDigest) ||
        !['source', 'target', 'active'].includes(f.phase)
      )
        return false;
      seen.add(f.taskId);
      const task =
        f.phase === 'active'
          ? data.tasks.find((t) => t.id === f.taskId)
          : isolatedTask(data, f.taskId);
      return (
        !!task &&
        task.createdAt === f.taskCreatedAt &&
        (f.phase === 'active' || digest(task) === f.taskDigest)
      );
    })
  );
}

export function assertTransferFences(before: Graph, after: Graph) {
  if (!before.transferFences) return;
  if (
    JSON.stringify(before.transferFences) !==
      JSON.stringify(after.transferFences) ||
    !validTransferFences(after) ||
    before.transferFences.some(
      (f) =>
        f.phase !== 'active' &&
        JSON.stringify(before.tasks.find((t) => t.id === f.taskId)) !==
          JSON.stringify(after.tasks.find((t) => t.id === f.taskId)),
    )
  )
    throw new Error('This Task is locked for transfer');
}

/** The caller holds the same cross-process lock used for all graph writes.
 * Freeze first, then commit SQLite. A crash between them leaves the graph
 * closed until the exact same transfer completes. */
export async function transferTaskGraph<T extends { kind: string }>(
  data: Graph,
  input: TaskTransferRequest,
  persist: () => void,
  run: (identity: { taskCreatedAt: string; taskDigest: string }) => Promise<T>,
): Promise<T | { kind: 'conflict' | 'denied' }> {
  const prior = data.transferFences?.find((f) => f.taskId === input.taskId);
  const phase =
    input.action === 'export' || input.action === 'inspect'
      ? 'source'
      : 'target';
  const freeze = input.action === 'reserve' || input.action === 'export';
  if (!input.current()) return { kind: 'denied' };
  if (
    prior &&
    (prior.operation !== input.operation ||
      (prior.phase === 'active'
        ? input.action !== 'activate'
        : prior.phase !== phase))
  )
    return { kind: 'conflict' };
  if ((input.action === 'activate' || input.action === 'import') && !prior)
    return { kind: 'conflict' };
  let fence = prior;
  if (!fence) {
    const task = isolatedTask(data, input.taskId);
    if (!task) return { kind: 'conflict' };
    fence = {
      taskId: task.id,
      taskCreatedAt: task.createdAt,
      operation: input.operation,
      taskDigest: digest(task),
      phase,
    };
    if (freeze) {
      data.transferFences ??= [];
      data.transferFences.push(fence);
      persist();
    }
  }
  const result = await run({
    taskCreatedAt: fence.taskCreatedAt,
    taskDigest: fence.taskDigest,
  });
  if (
    input.action === 'activate' &&
    result.kind === 'activated' &&
    fence.phase === 'target'
  ) {
    fence.phase = 'active';
    persist();
  } else if (
    !prior &&
    freeze &&
    (Object.is(result, deniedBeforeTaskCommit) ||
      ['publication-pending', 'execution-pending', 'conflict'].includes(
        result.kind,
      ))
  ) {
    // The write never started or rolled back. An unavailable or lost reply cannot
    // release the fence, since the room may already have committed.
    data.transferFences!.pop();
    if (!data.transferFences!.length) delete data.transferFences;
    persist();
  }
  return result;
}
