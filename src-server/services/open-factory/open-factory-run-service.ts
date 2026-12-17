/**
 * #6584: preview, grant, launch and drive one supported Open Factory run.
 *
 * Owners: the Task is TaskGraph's (created idempotently, status kept in step
 * with the run); the plan and run reducer are Flow Agents'
 * (`@kontourai/flow-agents/open-factory-plan`); the bytes are Git's, read at
 * one bound commit. This service keeps only the run record that binds them:
 * the frozen plan, the reducer state, what each stage received and produced,
 * human responses with their server-side responder, and provenance.
 *
 * Authority is never stored: every mutation takes a current operator actor
 * (in person, not an agent) and rechecks Task access, the grant and the
 * definition before the run moves. A human response is applied only to the
 * exact open gate, attempt and run revision; agent or model text has no path
 * here, and the stage host's records never answer a gate. No evidence check
 * can be satisfied by a response (the planner refuses that ordering, and this
 * host plans no evidence at all).
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  applyOpenFactoryRunEvent,
  type OpenFactoryRunState,
  startOpenFactoryRun,
} from '@kontourai/flow-agents/open-factory-plan';
import {
  type OpenFactoryRequiredGrant,
  type OpenFactoryRunCancelRequest,
  type OpenFactoryRunGrantRequest,
  type OpenFactoryRunGrantView,
  type OpenFactoryRunLaunchRequest,
  type OpenFactoryRunPreview,
  type OpenFactoryRunPreviewRequest,
  type OpenFactoryRunResponseRequest,
  type OpenFactoryRunResumeRequest,
  type OpenFactoryRunStatus,
  type OpenFactoryRunSummary,
  type OpenFactoryRunView,
} from '@kontourai/station-contracts/open-factory-run';
import {
  canTransitionTaskStatus,
  type TaskStatus,
} from '@kontourai/station-contracts/task-graph';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import type { Logger } from '../../utils/logger.js';
import { JsonFileStore } from '../infra/json-store.js';
import { type OpenFactoryGitReader } from './open-factory-git-snapshot.js';
import {
  notesRequiredFor,
  READ_ONLY_REVIEW_HOST,
  runReadOnlyStage,
} from './open-factory-review-host.js';
import {
  type BoundRequest,
  evaluateFactoryRun,
  type OpenFactoryProjectPort,
} from './open-factory-run-preview.js';
import {
  OpenFactoryRunRefusalError,
  refusal,
} from './open-factory-run-refusal.js';
import {
  factoryRunView,
  openGate,
  type RunRecord,
} from './open-factory-run-view.js';

const GRANT_LIFETIME_MS = 30 * 60 * 1000;
const TASK_NAMESPACE = 'open-factory-run';

/** The current operator, checked by the route before the call and here again before writes. */
export interface OpenFactoryRunActor {
  readonly id: string;
  assertCurrent(): Promise<void>;
  assertLaunchCurrent(): void;
  /** Current Task read + execution authority for this actor. */
  mayUseTask(task: OpenFactoryTaskRecord): boolean;
}

export interface OpenFactoryTaskRecord {
  id: string;
  createdAt: string;
  projectId: string;
  status: TaskStatus;
}

/** The TaskGraph operations this service uses. */
export interface OpenFactoryTaskPort {
  createTaskIdempotent(
    input: {
      projectId: string;
      title: string;
      description: string;
      createdBy: string;
    },
    namespace: string,
    operationId: string,
    authorize: () => boolean,
  ): Promise<OpenFactoryTaskRecord>;
  readTask(taskId: string): OpenFactoryTaskRecord | null;
  updateTaskStatus(taskId: string, status: TaskStatus): Promise<void>;
}

interface GrantRecord {
  id: string;
  projectId: string;
  request: BoundRequest;
  reviewDigest: string;
  planDigest: string;
  grantedBy: string;
  grantedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  reservation: { idempotencyKey: string; runId: string } | null;
  requiredGrants: OpenFactoryRequiredGrant[];
}

interface StoreData {
  version: 1;
  grants: GrantRecord[];
  runs: RunRecord[];
}

const EMPTY: StoreData = { version: 1, grants: [], runs: [] };

function decodeStore(text: string): StoreData {
  const value = JSON.parse(text) as Partial<StoreData>;
  if (
    value?.version !== 1 ||
    !Array.isArray(value.grants) ||
    !Array.isArray(value.runs)
  )
    throw new Error('Unrecognized Open Factory run store');
  return value as StoreData;
}

function desiredTaskStatus(state: OpenFactoryRunState): TaskStatus {
  switch (state.status) {
    case 'completed':
      return 'done';
    case 'canceled':
      return 'canceled';
    case 'failed':
    case 'blocked':
      return 'blocked';
    default:
      return state.cursor?.phase === 'work' ? 'in_progress' : 'blocked';
  }
}

export class OpenFactoryRunService {
  private readonly store: JsonFileStore<StoreData>;
  private readonly lockPath: string;
  private readonly now: () => Date;

  constructor(
    private readonly deps: {
      homeDir: string;
      git: OpenFactoryGitReader;
      projects: OpenFactoryProjectPort;
      tasks: OpenFactoryTaskPort;
      logger: Pick<Logger, 'warn'>;
      now?: () => Date;
      newId?: () => string;
    },
  ) {
    const path = join(deps.homeDir, 'open-factory', 'runs.json');
    this.store = new JsonFileStore<StoreData>(path, EMPTY, {
      durableAtomicWrite: true,
      onCorruption: 'throw',
    });
    this.lockPath = `${path}.mutation`;
    this.now = deps.now ?? (() => new Date());
  }

  // ------------------------------------------------------------ storage

  private read(): StoreData {
    try {
      return this.store.read(decodeStore);
    } catch (error) {
      this.deps.logger.warn('Open Factory run store is unreadable', { error });
      refusal(
        'open_factory_unavailable',
        'Open Factory runs are unavailable: the run store could not be read.',
        503,
      );
    }
  }

  private async mutate<T>(
    actor: OpenFactoryRunActor | null,
    transition: (data: StoreData) => T,
  ): Promise<T> {
    mkdirSync(dirname(this.lockPath), { recursive: true });
    const release = await acquireFileMutationLockAsync(this.lockPath);
    try {
      await actor?.assertCurrent();
      const data = structuredClone(this.read());
      const result = transition(data);
      this.store.write(data);
      return result;
    } finally {
      await release();
    }
  }

  private newId(): string {
    return (this.deps.newId ?? randomUUID)().replaceAll('-', '');
  }

  // ------------------------------------------------------------ preview

  async preview(
    request: OpenFactoryRunPreviewRequest,
    actor: OpenFactoryRunActor,
  ): Promise<OpenFactoryRunPreview> {
    const evaluation = await evaluateFactoryRun(this.deps, request);
    await actor.assertCurrent();
    return evaluation.preview;
  }

  // -------------------------------------------------------------- grants

  async grant(
    request: OpenFactoryRunGrantRequest,
    actor: OpenFactoryRunActor,
  ): Promise<OpenFactoryRunGrantView> {
    const evaluation = await evaluateFactoryRun(this.deps, request);
    const { preview } = evaluation;
    if (
      preview.status !== 'ready' ||
      !preview.reviewDigest ||
      !preview.planDigest
    )
      refusal('open_factory_blocked', 'This Factory cannot run here.', 409, {
        diagnostics: preview.diagnostics,
      });
    if (preview.reviewDigest !== request.reviewDigest)
      refusal(
        'open_factory_review_stale',
        'What would run differs from what was reviewed. Preview again.',
        409,
      );
    await actor.assertCurrent();
    const now = this.now();
    const record: GrantRecord = {
      id: this.newId(),
      projectId: evaluation.bound.projectId,
      request: evaluation.bound,
      reviewDigest: preview.reviewDigest,
      planDigest: preview.planDigest,
      grantedBy: actor.id,
      grantedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + GRANT_LIFETIME_MS).toISOString(),
      revokedAt: null,
      reservation: null,
      requiredGrants: preview.requiredGrants,
    };
    await this.mutate(actor, (data) => {
      data.grants.push(record);
    });
    return this.grantView(record);
  }

  async revokeGrant(
    grantId: string,
    actor: OpenFactoryRunActor,
  ): Promise<OpenFactoryRunGrantView> {
    await actor.assertCurrent();
    return this.mutate(actor, (data) => {
      const grant = data.grants.find((entry) => entry.id === grantId);
      if (!grant)
        refusal('open_factory_grant_not_found', 'Grant not found.', 404);
      grant.revokedAt ??= this.now().toISOString();
      return this.grantView(grant);
    });
  }

  private grantView(grant: GrantRecord): OpenFactoryRunGrantView {
    return {
      id: grant.id,
      projectId: grant.projectId,
      reviewDigest: grant.reviewDigest,
      planDigest: grant.planDigest,
      commit: grant.request.revision,
      change: grant.request.change,
      grantedBy: grant.grantedBy,
      grantedAt: grant.grantedAt,
      expiresAt: grant.expiresAt,
      revokedAt: grant.revokedAt,
      runId: grant.reservation?.runId ?? null,
      requiredGrants: grant.requiredGrants,
    };
  }

  // -------------------------------------------------------------- launch

  private assertLaunchGrant(
    grant: GrantRecord | undefined,
    actor: OpenFactoryRunActor,
  ) {
    if (!grant || grant.revokedAt || grant.grantedBy !== actor.id)
      refusal(
        'open_factory_grant_unusable',
        'This grant is no longer available to this operator.',
        409,
      );
    if (!(Date.parse(grant.expiresAt) > this.now().getTime()))
      refusal('open_factory_grant_unusable', 'The grant expired.', 409);
  }

  async launch(
    request: OpenFactoryRunLaunchRequest,
    actor: OpenFactoryRunActor,
  ): Promise<{ run: OpenFactoryRunView; replayed: boolean }> {
    // 1. Reserve the grant for this idempotency key, or replay.
    const reserved = await this.mutate(actor, (data) => {
      const grant = data.grants.find((entry) => entry.id === request.grantId);
      if (!grant)
        refusal('open_factory_grant_not_found', 'Grant not found.', 404);
      if (grant.reviewDigest !== request.reviewDigest)
        refusal(
          'open_factory_review_stale',
          'The grant covers a different review.',
          409,
        );
      if (grant.reservation) {
        if (grant.reservation.idempotencyKey !== request.idempotencyKey)
          refusal(
            'open_factory_idempotency_conflict',
            'This grant was already used for another launch.',
            409,
          );
        const existing = data.runs.find(
          (run) => run.id === grant.reservation?.runId,
        );
        if (existing) return { grant: structuredClone(grant), existing };
        // Reserved but never started (an interrupted launch): continue only
        // under the same conditions as a first launch.
      }
      this.assertLaunchGrant(grant, actor);
      grant.reservation ??= {
        idempotencyKey: request.idempotencyKey,
        runId: this.newId(),
      };
      return { grant: structuredClone(grant), existing: null };
    });
    if (reserved.existing) {
      const task = this.deps.tasks.readTask(reserved.existing.task.id);
      if (
        !task ||
        task.createdAt !== reserved.existing.task.createdAt ||
        !actor.mayUseTask(task)
      )
        refusal(
          'open_factory_task_not_permitted',
          'Task access required.',
          403,
        );
      return { run: this.view(reserved.existing), replayed: true };
    }
    const grant = reserved.grant;
    const runId = grant.reservation?.runId;
    if (!runId)
      refusal('open_factory_unavailable', 'Missing launch reservation.', 503);
    // 2. Recheck the definition, mapping and plan against the grant.
    const evaluation = await evaluateFactoryRun(this.deps, grant.request);
    if (
      evaluation.preview.status !== 'ready' ||
      evaluation.preview.reviewDigest !== grant.reviewDigest ||
      !evaluation.plan ||
      !evaluation.preview.planDigest
    )
      refusal(
        'open_factory_definition_changed',
        'The definition, checkout or host changed since the grant. Preview and grant again.',
        409,
        { diagnostics: evaluation.preview.diagnostics },
      );
    await actor.assertCurrent();
    const plan = evaluation.plan;
    const planDigest = evaluation.preview.planDigest;
    // The Task graph resolves its projectId as a slug. Keep the stable id for
    // grants and run discovery, and check the binding again at the Task write.
    const slug = evaluation.preview.project.slug;
    const assertProjectCurrent = () => {
      const current = this.deps.projects.find(grant.projectId);
      if (
        current?.slug !== slug ||
        current.checkoutRoot !== evaluation.checkoutRoot
      )
        refusal(
          'open_factory_definition_changed',
          'The Project changed during launch. Preview and grant again.',
          409,
        );
    };
    assertProjectCurrent();
    // 3. The Task, idempotent on the grant and key.
    const task = await this.deps.tasks.createTaskIdempotent(
      {
        projectId: slug,
        createdBy: 'open-factory',
        title: `Open Factory rehearsal: ${plan.factory.name}`.slice(0, 200),
        description: [
          `Open Factory rehearsal of "${plan.factory.name}" at ${grant.request.revision}.`,
          `Factory digest ${plan.binding.factoryDigest}; plan ${evaluation.preview.planDigest}.`,
          `Stage host: ${READ_ONLY_REVIEW_HOST.label}. No model runs or stage prompts are executed.`,
        ].join('\n'),
      },
      TASK_NAMESPACE,
      `${grant.id}:${request.idempotencyKey}`,
      () => {
        // TaskGraph resolves the workspace asynchronously. Authorization
        // at the start of that lookup cannot authorize the later write.
        actor.assertLaunchCurrent();
        assertProjectCurrent();
        this.assertLaunchGrant(
          this.read().grants.find((entry) => entry.id === grant.id),
          actor,
        );
        return true;
      },
    );
    if (!actor.mayUseTask(task))
      refusal('open_factory_task_not_permitted', 'Task access required.', 403);
    // 4. The run, started and advanced to its first pause.
    const run = await this.mutate(actor, (data) => {
      const existing = data.runs.find((entry) => entry.id === runId);
      if (existing) return existing;
      // A revocation that landed while the definition was rechecked wins;
      // the idempotent Task stays unstarted and a retry is refused the same way.
      const current = data.grants.find((entry) => entry.id === grant.id);
      this.assertLaunchGrant(current, actor);
      assertProjectCurrent();
      if (task.projectId !== slug || !actor.mayUseTask(task))
        refusal(
          'open_factory_task_not_permitted',
          'Task access required.',
          403,
        );
      const now = this.now().toISOString();
      const record: RunRecord = {
        id: runId,
        revision: 1,
        projectId: grant.projectId,
        task: { id: task.id, createdAt: task.createdAt },
        grantId: grant.id,
        idempotencyKey: request.idempotencyKey,
        launchedBy: actor.id,
        launchedAt: now,
        updatedAt: now,
        request: grant.request,
        reviewDigest: grant.reviewDigest,
        definition: evaluation.preview.definition,
        change: evaluation.change,
        plan,
        planDigest,
        state: startOpenFactoryRun(plan),
        outputs: {},
        responses: [],
        cancellation: null,
        attention: null,
        taskStatus: { state: 'synced', status: task.status },
      };
      this.advance(record);
      data.runs.push(record);
      return record;
    });
    return { run: this.view(await this.syncTask(run)), replayed: false };
  }

  // ---------------------------------------------------------------- reads

  list(
    projectId: string | undefined,
    actor: OpenFactoryRunActor,
  ): OpenFactoryRunSummary[] {
    return this.read()
      .runs.filter((run) => !projectId || run.projectId === projectId)
      .filter((run) => this.taskAllowed(run, actor))
      .map((run) => ({
        id: run.id,
        revision: run.revision,
        status: run.state.status as OpenFactoryRunStatus,
        projectId: run.projectId,
        taskId: run.task.id,
        taskCreatedAt: run.task.createdAt,
        factoryName: run.plan.factory.name,
        commit: run.request.revision,
        waitingOn:
          run.state.cursor?.phase === 'pause'
            ? `${run.state.cursor.stage}/${openGate(run)?.pause.gate ?? ''}`
            : null,
        launchedAt: run.launchedAt,
        updatedAt: run.updatedAt,
      }));
  }

  readRun(runId: string, actor: OpenFactoryRunActor): OpenFactoryRunView {
    return this.view(this.authorizedRun(this.read(), runId, actor));
  }

  // ------------------------------------------------------ human response

  async respond(
    runId: string,
    request: OpenFactoryRunResponseRequest,
    actor: OpenFactoryRunActor,
  ): Promise<{ run: OpenFactoryRunView; replayed: boolean }> {
    const snapshot = this.read();
    const before = this.authorizedRun(snapshot, runId, actor);
    const replay = this.replayedResponse(before, request, actor.id);
    if (replay) return { run: this.view(before), replayed: true };
    this.assertRespondable(before, request, snapshot);
    await this.recheck(before, actor);
    const run = await this.mutate(actor, (data) => {
      const current = this.authorizedRun(data, runId, actor);
      if (this.replayedResponse(current, request, actor.id))
        return { current, replayed: true };
      this.assertRespondable(current, request, data);
      const applied = applyOpenFactoryRunEvent(current.plan, current.state, {
        type: 'human-responded',
        stage: request.stage,
        attempt: request.attempt,
        gate: request.gate,
        answer: request.answer,
        responder: actor.id,
        note: request.note ?? null,
      });
      if (!applied.accepted)
        refusal('open_factory_answer_refused', applied.message, 400);
      current.state = applied.state;
      current.responses.push({
        requestId: request.requestId,
        expectedRevision: request.expectedRevision,
        stage: request.stage,
        attempt: request.attempt,
        gate: request.gate,
        answer: request.answer,
        note: request.note ?? null,
        responder: actor.id,
        at: this.now().toISOString(),
      });
      current.attention = null;
      this.advance(current);
      this.touch(current);
      return { current, replayed: false };
    });
    if (run.replayed) return { run: this.view(run.current), replayed: true };
    return {
      run: this.view(await this.syncTask(run.current)),
      replayed: false,
    };
  }

  private replayedResponse(
    run: RunRecord,
    request: OpenFactoryRunResponseRequest,
    responder: string,
  ): boolean {
    const previous = run.responses.find(
      (response) => response.requestId === request.requestId,
    );
    if (!previous) return false;
    if (
      previous.responder !== responder ||
      previous.expectedRevision !== request.expectedRevision ||
      previous.stage !== request.stage ||
      previous.attempt !== request.attempt ||
      previous.gate !== request.gate ||
      previous.answer !== request.answer ||
      previous.note !== (request.note ?? null)
    )
      refusal(
        'open_factory_idempotency_conflict',
        'This request id was already used for a different response.',
        409,
      );
    return true;
  }

  private assertRespondable(
    run: RunRecord,
    request: OpenFactoryRunResponseRequest,
    data: StoreData,
  ) {
    this.assertActive(run);
    if (request.expectedRevision !== run.revision)
      refusal('open_factory_stale', 'The run moved since it was read.', 409, {
        revision: run.revision,
      });
    const open = openGate(run);
    if (
      !open ||
      open.stage.name !== request.stage ||
      open.cursor.attempt !== request.attempt ||
      open.pause.gate !== request.gate
    )
      refusal(
        'open_factory_stale',
        'That gate is not open on this attempt.',
        409,
        { revision: run.revision },
      );
    if (!open.pause.answers?.includes(request.answer))
      refusal(
        'open_factory_answer_refused',
        `Gate ${open.pause.gate} accepts only ${(open.pause.answers ?? []).join(', ')}.`,
        400,
      );
    if (
      notesRequiredFor(run.request.gates, request.stage, request.gate).includes(
        request.answer,
      ) &&
      !(request.note ?? '').trim()
    )
      refusal(
        'open_factory_note_required',
        `The answer ${request.answer} needs a note.`,
        400,
      );
    this.assertGrantUsable(run, data);
  }

  private assertActive(run: RunRecord) {
    if (run.state.status !== 'active')
      refusal('open_factory_terminal', `The run is ${run.state.status}.`, 409, {
        revision: run.revision,
      });
  }

  private assertGrantUsable(run: RunRecord, data: StoreData) {
    const grant = data.grants.find((entry) => entry.id === run.grantId);
    if (!grant || grant.revokedAt)
      refusal(
        'open_factory_grant_unusable',
        'The grant for this run was revoked; it can only be canceled.',
        409,
      );
  }

  /**
   * Re-reads the definition at the bound commit and re-plans it with the
   * current host declaration. A difference leaves the run where it is and
   * records why; it never continues on a definition nobody reviewed.
   */
  private async recheck(run: RunRecord, actor: OpenFactoryRunActor) {
    let reason: string | null = null;
    try {
      const evaluation = await evaluateFactoryRun(this.deps, run.request);
      if (
        evaluation.preview.status !== 'ready' ||
        evaluation.preview.reviewDigest !== run.reviewDigest ||
        evaluation.preview.planDigest !== run.planDigest
      )
        reason =
          'The definition, checkout or host declaration no longer matches what was granted.';
    } catch (error) {
      if (!(error instanceof OpenFactoryRunRefusalError)) throw error;
      reason = `The bound definition could not be read again: ${error.message}`;
    }
    await actor.assertCurrent();
    if (!reason) return;
    await this.mutate(actor, (data) => {
      const current = this.authorizedRun(data, run.id, actor);
      this.assertActive(current);
      if (current.revision !== run.revision)
        refusal('open_factory_stale', 'The run moved since it was read.', 409, {
          revision: current.revision,
        });
      this.assertGrantUsable(current, data);
      current.attention = {
        code: 'open_factory_definition_changed',
        message: reason,
        at: this.now().toISOString(),
      };
      this.touch(current);
    });
    refusal('open_factory_definition_changed', reason, 409);
  }

  // ------------------------------------------------------ resume, cancel

  async resume(
    runId: string,
    request: OpenFactoryRunResumeRequest,
    actor: OpenFactoryRunActor,
  ): Promise<OpenFactoryRunView> {
    const snapshot = this.read();
    const before = this.authorizedRun(snapshot, runId, actor);
    this.assertActive(before);
    if (request.expectedRevision !== before.revision)
      refusal('open_factory_stale', 'The run moved since it was read.', 409, {
        revision: before.revision,
      });
    this.assertGrantUsable(before, snapshot);
    await this.recheck(before, actor);
    const run = await this.mutate(actor, (data) => {
      const current = this.authorizedRun(data, runId, actor);
      this.assertActive(current);
      if (current.revision !== request.expectedRevision)
        refusal('open_factory_stale', 'The run moved since it was read.', 409, {
          revision: current.revision,
        });
      this.assertGrantUsable(current, data);
      current.attention = null;
      this.advance(current);
      this.touch(current);
      return current;
    });
    return this.view(await this.syncTask(run));
  }

  async cancel(
    runId: string,
    request: OpenFactoryRunCancelRequest,
    actor: OpenFactoryRunActor,
  ): Promise<{ run: OpenFactoryRunView; replayed: boolean }> {
    await actor.assertCurrent();
    const result = await this.mutate(actor, (data) => {
      const current = this.authorizedRun(data, runId, actor);
      if (current.state.status === 'canceled')
        return { current, replayed: true };
      this.assertActive(current);
      if (current.revision !== request.expectedRevision)
        refusal('open_factory_stale', 'The run moved since it was read.', 409, {
          revision: current.revision,
        });
      const applied = applyOpenFactoryRunEvent(current.plan, current.state, {
        type: 'cancel',
        by: actor.id,
        reason: request.reason,
      });
      if (!applied.accepted)
        refusal('open_factory_terminal', applied.message, 409);
      current.state = applied.state;
      current.cancellation = {
        by: actor.id,
        reason: request.reason,
        at: this.now().toISOString(),
      };
      this.touch(current);
      return { current, replayed: false };
    });
    if (result.replayed)
      return { run: this.view(result.current), replayed: true };
    return {
      run: this.view(await this.syncTask(result.current)),
      replayed: false,
    };
  }

  // ------------------------------------------------------------- helpers

  private taskAllowed(run: RunRecord, actor: OpenFactoryRunActor): boolean {
    const task = this.deps.tasks.readTask(run.task.id);
    return (
      task !== null &&
      task.createdAt === run.task.createdAt &&
      task.projectId === this.deps.projects.find(run.projectId)?.slug &&
      actor.mayUseTask(task)
    );
  }

  private authorizedRun(
    data: StoreData,
    runId: string,
    actor: OpenFactoryRunActor,
  ): RunRecord {
    const run = data.runs.find((entry) => entry.id === runId);
    if (!run) refusal('open_factory_run_not_found', 'Run not found.', 404);
    if (!this.taskAllowed(run, actor))
      refusal(
        'open_factory_task_not_permitted',
        "Access to this run's Task is required.",
        403,
      );
    return run;
  }

  private touch(run: RunRecord) {
    run.revision += 1;
    run.updatedAt = this.now().toISOString();
  }

  /** Runs read-only stage work until the run ends or waits on a person. */
  private advance(run: RunRecord) {
    const plan = run.plan;
    let state = run.state;
    const limit = plan.bounds.maxTransitions * 4 + 4;
    for (let step = 0; step < limit; step++) {
      const cursor = state.cursor;
      if (state.status !== 'active' || !cursor) break;
      const stage = plan.stages.find((entry) => entry.name === cursor.stage);
      const worker = plan.workers.find((entry) => entry.name === stage?.worker);
      if (!stage || !worker)
        throw new Error('Run state does not match its plan');
      let event: Parameters<typeof applyOpenFactoryRunEvent>[2];
      if (cursor.phase === 'work') {
        const { output, digest } = runReadOnlyStage({
          plan,
          state,
          stage,
          worker,
          attempt: cursor.attempt,
          change: run.change
            ? {
                base: run.change.base,
                head: run.change.head,
                digest: run.change.digest,
                pathCount: run.change.totalPaths,
              }
            : null,
        });
        run.outputs[`${stage.name}#${cursor.attempt}`] = output;
        event = {
          type: 'stage-completed',
          stage: stage.name,
          attempt: cursor.attempt,
          output: digest,
        };
      } else if (state.waiting) {
        break;
      } else {
        // A pause waits for an authorized person; evidence (never planned
        // here) would wait for a verifier this host does not have.
        event = { type: 'wait', stage: stage.name, attempt: cursor.attempt };
      }
      const applied = applyOpenFactoryRunEvent(plan, state, event);
      if (!applied.accepted)
        throw new Error(
          `Open Factory run refused its own event: ${applied.code}`,
        );
      state = applied.state;
      if (event.type === 'wait') break;
    }
    run.state = state;
  }

  private async syncTask(run: RunRecord): Promise<RunRecord> {
    const desired = desiredTaskStatus(run.state);
    let message: string | undefined;
    try {
      let task = this.deps.tasks.readTask(run.task.id);
      if (!task || task.createdAt !== run.task.createdAt)
        throw new Error('The Task no longer exists.');
      if (task.status !== desired) {
        if (
          !canTransitionTaskStatus(task.status, desired) &&
          canTransitionTaskStatus(task.status, 'in_progress')
        ) {
          await this.deps.tasks.updateTaskStatus(task.id, 'in_progress');
          task = { ...task, status: 'in_progress' };
        }
        if (task.status !== desired)
          await this.deps.tasks.updateTaskStatus(task.id, desired);
      }
    } catch (error) {
      message = 'Station could not synchronize the Task status.';
      this.deps.logger.warn('Open Factory run could not update its Task', {
        runId: run.id,
        taskId: run.task.id,
        error,
      });
    }
    return this.mutate(null, (data) => {
      const current = data.runs.find((entry) => entry.id === run.id) ?? run;
      // A newer response or cancellation owns its own Task status update.
      if (current.revision !== run.revision) return structuredClone(current);
      current.taskStatus = message
        ? { state: 'failed', status: desired, message }
        : { state: 'synced', status: desired };
      return structuredClone(current);
    });
  }

  private view(run: RunRecord): OpenFactoryRunView {
    const grant = this.read().grants.find((entry) => entry.id === run.grantId);
    return factoryRunView(run, grant?.revokedAt ?? null);
  }
}
