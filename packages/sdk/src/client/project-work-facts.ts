import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type {
  ProjectWorkFacts,
  ProjectWorkTask,
} from '@kontourai/station-contracts/work-follow-up';
import type { WorkReviewSelection } from '@kontourai/station-contracts/work-review';
import { type ApiRequestScope, getJson } from './http';
import { unwrapProjectResponse } from './project-response';
import { getProjectSharedTaskPublication } from './project-shared-tasks';

async function read<T>(
  scope: ApiRequestScope,
  path: string,
  signal?: AbortSignal,
) {
  const response = await getJson(scope.apiBase + path, {
    requestScope: scope,
    signal,
    maxResponseBytes: 2 * 1024 * 1024,
  });
  return unwrapProjectResponse<T>(response, 'Project work unavailable.');
}

/** Owner-only profile offer. A legacy Work map snapshot is never a policy. */
export async function getWorkReviewSelection(
  scope: ApiRequestScope,
  signal?: AbortSignal,
): Promise<WorkReviewSelection | null> {
  const data = await read<WorkReviewSelection | null>(
    scope,
    '/api/pull-request-feedback/work-map?projection=review-selection',
    signal,
  );
  if (data === null) return null;
  if (
    !data ||
    ![data.name, data.author, data.version, data.question].every(
      (value) => typeof value === 'string' && value.trim(),
    ) ||
    typeof data.packageDigest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(data.packageDigest) ||
    (data.order !== 'downstream-impact' && data.order !== 'oldest-first')
  )
    throw new Error(
      'Review selection incompatible. Check the Station version.',
    );
  return data;
}

/** One observation. Never fall back to a broader audience or the old card list. */
export async function getProjectWorkFacts(
  scope: ApiRequestScope,
  project: {
    audience: ProjectWorkFacts['audience'];
    projectId: string;
    projectSlug: string;
  },
  options: { limit?: number; cursor?: string; signal?: AbortSignal } = {},
): Promise<ProjectWorkFacts> {
  const { audience, projectId, projectSlug } = project;
  if (!projectId || !projectSlug || projectSlug === '.' || projectSlug === '..')
    throw new Error('Project identity required.');
  const query = new URLSearchParams({ projection: 'work-facts', projectId });
  if (options.limit !== undefined) query.set('limit', String(options.limit));
  if (options.cursor !== undefined) query.set('cursor', options.cursor);
  const path =
    audience === 'private'
      ? '/api/pull-request-feedback/work-map'
      : `/api/projects/${encodeURIComponent(projectSlug)}/shared-work`;
  const data = await read<ProjectWorkFacts>(
    scope,
    `${path}?${query}`,
    options.signal,
  );
  if (
    !data ||
    data.audience !== audience ||
    data.projectId !== projectId ||
    data.projectSlug !== projectSlug ||
    !data.revision ||
    !Number.isFinite(Date.parse(data.observedAt)) ||
    !['complete', 'page'].includes(data.coverage) ||
    !Array.isArray(data.tasks) ||
    data.taskDependencies !== 'unknown' ||
    (data.claims !== null && !Array.isArray(data.claims)) ||
    (data.coordinatorSlots !== null &&
      (!Number.isInteger(data.coordinatorSlots) ||
        data.coordinatorSlots < 0)) ||
    (audience === 'room' && data.claims !== null) ||
    (audience === 'room' && data.coordinatorSlots !== null) ||
    data.tasks.some(
      (task) =>
        !task.taskId ||
        !task.taskCreatedAt ||
        !task.status ||
        (audience === 'room' &&
          (!task.shareId ||
            task.supervision ||
            task.pulls ||
            task.blocker ||
            task.updatedAt ||
            task.endedAt)) ||
        (audience === 'private' && task.shareId),
    )
  )
    throw new Error(
      'Project work response incompatible. Check the Project and Station version.',
    );
  return data;
}

/** Resolve from identity under fresh access. Never follow a supplied URL. */
export async function openProjectWorkTask(
  scope: ApiRequestScope,
  facts: ProjectWorkFacts,
  ref: ProjectWorkTask,
  signal?: AbortSignal,
) {
  const { taskId, taskCreatedAt, shareId } = ref;
  if (!taskId || taskId === '.' || taskId === '..')
    throw new Error('Task identity required.');
  if (facts.audience === 'room') {
    const value = await getProjectSharedTaskPublication(
      scope.apiBase,
      facts.projectSlug,
      taskId,
      { requestScope: scope, signal },
    );
    if (
      value.kind === 'shared' &&
      value.publication.shareId === shareId &&
      value.publication.project.localProjectId === facts.projectId &&
      value.publication.project.localProjectSlug === facts.projectSlug &&
      value.publication.task.id === taskId &&
      value.publication.task.createdAt === taskCreatedAt
    )
      return value.publication;
  } else if (facts.audience === 'private') {
    const task = await read<TaskRecord>(
      scope,
      `/api/tasks/${encodeURIComponent(taskId)}`,
      signal,
    );
    if (
      task.id === taskId &&
      task.createdAt === taskCreatedAt &&
      (task.projectId === facts.projectId ||
        task.projectId === facts.projectSlug)
    )
      return task;
  }
  throw new Error('Task changed or unavailable. Refresh the Project.');
}
