import { isDeepStrictEqual } from 'node:util';
import type {
  ProjectAccessAdministrationView,
  ProjectMembershipScope,
} from '@kontourai/station-contracts/project-membership';
import {
  PROJECT_SHARED_TASK_VERSION,
  type ProjectSharedTaskPublicationExpectation,
  type ProjectSharedTaskSummary,
  type ProjectTaskShareExpectation,
  projectTaskShareReview,
} from '@kontourai/station-contracts/project-shared-task';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { ProjectMembershipRefusal } from './project-membership-store.js';
import {
  type ProjectSharedTaskAdmission,
  ProjectSharedTaskRefusal,
  type ProjectSharedTaskStore,
} from './project-shared-task-store.js';

export interface ProjectSharedTaskAuthority {
  current(): Promise<{ principalId: string }>;
  operator(): Promise<void>;
  administration?(slug: string): Promise<ProjectAccessAdministrationView>;
  requireProjectRead(scope: ProjectMembershipScope): Promise<void>;
}
export type ProjectSharedTaskReference = Pick<
  ProjectSharedTaskSummary,
  'project' | 'shareId'
> & {
  task: Pick<ProjectSharedTaskSummary['task'], 'id' | 'createdAt'>;
};
export class ProjectSharedTaskService {
  readonly #withdrawals = new Map<string, Set<() => void>>();

  // Closing the exact publication wakes idle readers without publishing any
  // content after withdrawal. The response guard still checks every delivery.
  watchWithdrawal(shareId: string, close: () => void) {
    const readers = this.#withdrawals.get(shareId) ?? new Set<() => void>();
    readers.add(close);
    this.#withdrawals.set(shareId, readers);
    return () => {
      readers.delete(close);
      if (!readers.size) this.#withdrawals.delete(shareId);
    };
  }

  constructor(
    private readonly deps: {
      store: ProjectSharedTaskStore;
      withTaskReadFence?<T>(operation: () => T): Promise<T>;
      readTask(taskId: string): TaskRecord | null;
      listSources?(): {
        tasks: readonly TaskRecord[];
        projects: readonly { id: string; slug: string }[];
      };
      projectCandidates(
        identity: string,
      ): readonly { id: string; slug: string }[];
    },
  ) {}
  async share(
    scope: ProjectMembershipScope,
    taskId: string,
    authority: ProjectSharedTaskAuthority,
    expected?: ProjectTaskShareExpectation,
  ) {
    if (
      expected &&
      (!sameScope(expected.project, scope) || expected.task.id !== taskId)
    )
      throw new ProjectSharedTaskRefusal('conflict');
    const initial = await authority.current();
    await authority.operator();
    await authority.requireProjectRead(scope);
    const task = this.task(scope, taskId);
    if (expected && expected.task.createdAt !== task.createdAt)
      throw new ProjectSharedTaskRefusal('conflict');
    await authority.operator();
    const current = await authority.current();
    if (current.principalId !== initial.principalId)
      throw new ProjectSharedTaskRefusal('conflict');
    await authority.requireProjectRead(scope);
    // Resolve the audience on the host after the last permission check. The
    // reviewed list is a precondition, never a grant or a permanent allowlist.
    if (expected?.review) {
      const access = await authority.administration?.(scope.localProjectSlug);
      if (
        !access ||
        !sameScope(access.scope, scope) ||
        access.actingPrincipal.id !== current.principalId ||
        !isDeepStrictEqual(
          projectTaskShareReview(task.title, access),
          expected.review,
        )
      )
        throw new ProjectSharedTaskRefusal('conflict');
    }
    const final = this.task(scope, taskId);
    if (expected?.review && final.title !== expected.review.title)
      throw new ProjectSharedTaskRefusal('conflict');
    if (final.createdAt !== task.createdAt)
      throw new ProjectSharedTaskRefusal('conflict');
    return this.deps.store.share({
      scope,
      taskId: task.id,
      taskCreatedAt: task.createdAt,
      sharedBy: current.principalId,
    });
  }
  async unshare(
    scope: ProjectMembershipScope,
    taskId: string,
    shareId: string,
    authority: ProjectSharedTaskAuthority,
    expected?: ProjectSharedTaskPublicationExpectation,
  ) {
    if (
      expected &&
      (!sameScope(expected.project, scope) || expected.task.id !== taskId)
    )
      throw new ProjectSharedTaskRefusal('conflict');
    const initial = await authority.current();
    await authority.operator();
    await authority.requireProjectRead(scope);
    const admission = this.admission(scope, taskId);
    if (
      admission.shareId !== shareId ||
      (expected && admission.taskCreatedAt !== expected.task.createdAt)
    )
      throw new ProjectSharedTaskRefusal('conflict');
    await authority.operator();
    const current = await authority.current();
    if (current.principalId !== initial.principalId)
      throw new ProjectSharedTaskRefusal('conflict');
    await authority.requireProjectRead(scope);
    const stored = this.admission(scope, taskId);
    if (stored.shareId !== shareId)
      throw new ProjectSharedTaskRefusal('conflict');
    this.deps.store.unshare(taskId, shareId);
    const readers = this.#withdrawals.get(shareId);
    this.#withdrawals.delete(shareId);
    readers?.forEach((close) => close());
    return { unshared: true as const };
  }
  async list(
    scope: ProjectMembershipScope,
    authority: ProjectSharedTaskAuthority,
  ): Promise<ProjectSharedTaskSummary[]> {
    await authority.requireProjectRead(scope);
    const admitted = this.deps.store.list(scope);
    await authority.requireProjectRead(scope);
    // Resolve Task and Project identities after the last async authority
    // check. The runtime supplies one graph read for the entire list.
    let byId: Map<string, TaskRecord> | undefined;
    let projects: readonly { id: string; slug: string }[] | undefined;
    if (this.deps.listSources && admitted.length) {
      try {
        const sources = this.deps.listSources();
        byId = new Map(sources.tasks.map((t) => [t.id, t]));
        projects = sources.projects;
      } catch {
        throw new ProjectSharedTaskRefusal('unavailable');
      }
    }
    const visible: ProjectSharedTaskSummary[] = [];
    for (const admission of admitted) {
      const current = this.deps.store.admission(admission.taskId);
      if (
        !current ||
        current.shareId !== admission.shareId ||
        !sameScope(current.scope, scope)
      )
        continue;
      try {
        const task =
          byId && projects
            ? this.checkTask(scope, byId.get(admission.taskId), (id) =>
                projects.filter((p) => p.id === id || p.slug === id),
              )
            : this.task(scope, admission.taskId);
        if (task.createdAt === admission.taskCreatedAt)
          visible.push(this.summary(admission, task));
      } catch (error) {
        if (
          error instanceof ProjectSharedTaskRefusal &&
          error.code === 'not-found'
        )
          continue;
        throw error;
      }
    }
    return visible;
  }
  /**
   * Publication state of one Task in `scope`.
   *
   * An operator reviews either state, including `unshared`, which is what
   * the share control needs. A member who may read the Project sees only a
   * Task currently shared into exactly this scope, and only the summary the
   * shared-work list already gives them. Every other case is the same
   * `not-found` refusal, so a member cannot tell an unshared Task from a
   * missing one. The role is fixed by the first `operator()` answer and both
   * roles take the same principal, membership and incarnation re-checks.
   */
  async publication(
    scope: ProjectMembershipScope,
    taskId: string,
    authority: ProjectSharedTaskAuthority,
  ) {
    const initial = await authority.current();
    const operator = await isOperator(authority);
    await authority.requireProjectRead(scope);
    const task = this.task(scope, taskId);
    const admission = this.deps.store.admission(taskId);
    if (admission && !sameScope(admission.scope, scope))
      throw new ProjectSharedTaskRefusal('not-found');
    if (!admission && !operator)
      throw new ProjectSharedTaskRefusal('not-found');
    if (operator) await authority.operator();
    const current = await authority.current();
    if (current.principalId !== initial.principalId)
      throw new ProjectSharedTaskRefusal('conflict');
    await authority.requireProjectRead(scope);
    const final = this.task(scope, taskId);
    if (final.createdAt !== task.createdAt)
      throw new ProjectSharedTaskRefusal('conflict');
    if (!admission)
      return {
        kind: 'unshared' as const,
        project: structuredClone(scope),
        task: { id: task.id, createdAt: task.createdAt },
      };
    const stored = this.deps.store.admission(taskId);
    if (
      !stored ||
      stored.shareId !== admission.shareId ||
      stored.taskCreatedAt !== task.createdAt ||
      !sameScope(stored.scope, scope)
    )
      throw new ProjectSharedTaskRefusal('conflict');
    return { kind: 'shared' as const, publication: this.summary(stored) };
  }
  async admitRead(
    scope: ProjectMembershipScope,
    taskId: string,
    authority: ProjectSharedTaskAuthority,
  ) {
    await authority.requireProjectRead(scope);
    const admission = this.admission(scope, taskId);
    this.assertCurrent(admission);
    await authority.requireProjectRead(scope);
    this.assertCurrent(admission);
    return structuredClone(admission);
  }
  async revalidate(
    admission: ProjectSharedTaskAdmission,
    authority: ProjectSharedTaskAuthority,
  ) {
    await authority.requireProjectRead(admission.scope);
    const current = this.deps.store.admission(admission.taskId);
    if (
      !current ||
      current.shareId !== admission.shareId ||
      !sameScope(current.scope, admission.scope)
    )
      throw new ProjectSharedTaskRefusal('not-found');
    this.assertCurrent(current);
  }
  async revalidateSummary(
    summary: ProjectSharedTaskSummary,
    authority: ProjectSharedTaskAuthority,
  ) {
    await authority.requireProjectRead(summary.project);
    this.assertSummaryCurrent(summary);
  }
  assertSummaryCurrent(summary: ProjectSharedTaskReference): void {
    const current = this.deps.store.admission(summary.task.id);
    if (
      !current ||
      current.shareId !== summary.shareId ||
      !sameScope(current.scope, summary.project) ||
      current.taskCreatedAt !== summary.task.createdAt
    )
      throw new ProjectSharedTaskRefusal('not-found');
    this.assertCurrent(current);
  }
  /** All async authority preparation precedes the owner locks. */
  async withCurrentSummaries<T>(
    summaries: readonly ProjectSharedTaskReference[],
    operation: () => T,
  ): Promise<T> {
    if (!summaries.length)
      return this.deps.store.withPublicationFence(operation);
    if (!this.deps.withTaskReadFence)
      throw new ProjectSharedTaskRefusal('unavailable');
    return this.deps.withTaskReadFence(() =>
      this.deps.store.withPublicationFence(() => {
        for (const summary of summaries) this.assertSummaryCurrent(summary);
        return operation();
      }),
    );
  }
  private admission(scope: ProjectMembershipScope, taskId: string) {
    const admission = this.deps.store.admission(taskId);
    if (!admission || !sameScope(admission.scope, scope))
      throw new ProjectSharedTaskRefusal('not-found');
    return admission;
  }
  private summary(
    admission: ProjectSharedTaskAdmission,
    task = this.assertCurrent(admission),
  ): ProjectSharedTaskSummary {
    return {
      version: PROJECT_SHARED_TASK_VERSION,
      project: structuredClone(admission.scope),
      task: {
        id: task.id,
        title: task.title,
        status: task.status,
        createdAt: task.createdAt,
      },
      shareId: admission.shareId,
      sharedAt: admission.sharedAt,
    };
  }
  private assertCurrent(admission: ProjectSharedTaskAdmission) {
    const task = this.task(admission.scope, admission.taskId);
    if (task.createdAt !== admission.taskCreatedAt)
      throw new ProjectSharedTaskRefusal('not-found');
    return task;
  }
  private task(scope: ProjectMembershipScope, taskId: string) {
    let task: TaskRecord | null;
    try {
      task = this.deps.readTask(taskId);
    } catch {
      throw new ProjectSharedTaskRefusal('unavailable');
    }
    return this.checkTask(scope, task, (id) => this.deps.projectCandidates(id));
  }
  private checkTask(
    scope: ProjectMembershipScope,
    task: TaskRecord | null | undefined,
    candidatesFor: (id: string) => readonly { id: string; slug: string }[],
  ) {
    if (!task) throw new ProjectSharedTaskRefusal('not-found');
    const candidates = candidatesFor(task.projectId);
    if (
      candidates.length !== 1 ||
      candidates[0]!.id !== scope.localProjectId ||
      candidates[0]!.slug !== scope.localProjectSlug
    )
      throw new ProjectSharedTaskRefusal('not-found');
    return task;
  }
}
/**
 * Whether the caller currently holds Station operator authority. Only a
 * forbidden membership refusal means "not an operator"; any other failure propagates
 * so an unavailable authority never downgrades into a member read.
 */
async function isOperator(authority: ProjectSharedTaskAuthority) {
  try {
    await authority.operator();
    return true;
  } catch (error) {
    if (error instanceof ProjectMembershipRefusal && error.code === 'forbidden')
      return false;
    throw error;
  }
}
function sameScope(
  left: ProjectMembershipScope,
  right: ProjectMembershipScope,
) {
  return (
    left.stationId === right.stationId &&
    left.localProjectId === right.localProjectId &&
    left.localProjectSlug === right.localProjectSlug &&
    left.portableProjectId === right.portableProjectId
  );
}
