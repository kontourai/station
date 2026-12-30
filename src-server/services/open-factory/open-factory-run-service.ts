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
import {
  executeFactoryStage,
  type LocalAgentResolver,
} from './open-factory-agent-host.js';
import { type OpenFactoryGitReader } from './open-factory-git-snapshot.js';
import {
  digestOfValue,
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
import {
  approvedTaskRun,
  type FactoryPolicy,
  policyApproval,
  taskBrief,
} from './open-factory-task-policy.js';

const GRANT_LIFETIME_MS = 30 * 60 * 1000;
const TASK_NAMESPACE = 'open-factory-run';

/** The current operator, checked by the route before the call and here again before writes. */
export interface OpenFactoryRunActor {
  readonly id: string;
  assertCurrent(): Promise<void>;
  assertLaunchCurrent(): void;
  signal?: AbortSignal;
  /** Current Task read + execution authority for this actor. */
  mayUseTask(task: OpenFactoryTaskRecord): boolean;
}

export interface OpenFactoryTaskRecord {
  id: string;
  createdAt: string;
  projectId: string;
  status: TaskStatus;
  title: string;
  description: string;
  agentId?: string;
  skillName?: string;
  workItemRef?: string;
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
    /** The person who launched the run. */
    startedBy: string,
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
  policies?: FactoryPolicy[];
}

const EMPTY: StoreData = { version: 1, grants: [], runs: [] };

function decodeStore(text: string): StoreData {
  const value = JSON.parse(text) as Partial<StoreData>;
  if (
    value?.version !== 1 ||
    !Array.isArray(value.grants) ||
    !Array.isArray(value.runs) ||
    (value.policies !== undefined &&
      (!Array.isArray(value.policies) ||
        value.policies.some(
          (p) => !p?.projectId || !p.slug || !p.runId || !p.at,
        )))
  )
    throw new Error('Unrecognized Open Factory run store');
  return value as StoreData;
}

const factoryRunsPath = (home: string) =>
  join(home, 'open-factory', 'runs.json');
const factoryRunStore = (home: string) =>
  new JsonFileStore<StoreData>(factoryRunsPath(home), EMPTY, {
    durableAtomicWrite: true,
    onCorruption: 'throw',
  });

export function hasProjectFactoryRuns(
  home: string,
  projectId: string,
): boolean {
  const store = factoryRunStore(home);
  return (
    store.holds(JSON.stringify(projectId)) &&
    store.read(decodeStore).runs.some((run) => run.projectId === projectId)
  );
}

/**
 * The Project is gone, and with it the only way to its runs: what they were
 * asked, what each stage answered, and who approved it. Their Tasks stay.
 */
export async function forgetProjectFactoryRuns(
  home: string,
  projectId: string,
): Promise<void> {
  const store = factoryRunStore(home);
  if (!store.holds(JSON.stringify(projectId))) return;
  const release = await acquireFileMutationLockAsync(
    `${factoryRunsPath(home)}.mutation`,
  );
  try {
    const { grants, runs, policies, ...rest } = store.read(decodeStore);
    const other = (record: { projectId: string }) =>
      record.projectId !== projectId;
    store.writeForGood({
      ...rest,
      grants: grants.filter(other),
      runs: runs.filter(other),
      ...(policies ? { policies: policies.filter(other) } : {}),
    });
  } finally {
    await release();
  }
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
      resolveAgent?: LocalAgentResolver;
      projects: OpenFactoryProjectPort;
      tasks: OpenFactoryTaskPort;
      logger: Pick<Logger, 'warn'>;
      now?: () => Date;
      newId?: () => string;
    },
  ) {
    this.store = factoryRunStore(deps.homeDir);
    this.lockPath = `${factoryRunsPath(deps.homeDir)}.mutation`;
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
    const evaluation = await evaluateFactoryRun(this.deps, request, actor);
    await actor.assertCurrent();
    return evaluation.preview;
  }

  // -------------------------------------------------------------- grants

  async grant(
    request: OpenFactoryRunGrantRequest,
    actor: OpenFactoryRunActor,
  ): Promise<OpenFactoryRunGrantView> {
    const evaluation = await evaluateFactoryRun(this.deps, request, actor);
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
      if (grant.reservation)
        this.pendingTurns.get(grant.reservation.runId)?.abort();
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
      if (!this.taskAllowed(reserved.existing, actor))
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
    const evaluation = await evaluateFactoryRun(
      this.deps,
      grant.request,
      actor,
    );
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
        title:
          `${evaluation.binding ? 'Open Factory run' : 'Open Factory rehearsal'}: ${plan.factory.name}`.slice(
            0,
            200,
          ),
        description: [
          `${evaluation.binding ? 'Open Factory run' : 'Open Factory rehearsal'} of "${plan.factory.name}" at ${grant.request.revision}.`,
          `Factory digest ${plan.binding.factoryDigest}; plan ${evaluation.preview.planDigest}.`,
          evaluation.binding
            ? `Local Ollama agent: ${evaluation.binding.receipt.agentId}. Human decisions are separate.`
            : `Stage host: ${READ_ONLY_REVIEW_HOST.label}. No model runs or stage prompts are executed.`,
        ].join('\n'),
      },
      TASK_NAMESPACE,
      `${grant.id}:${request.idempotencyKey}`,
      actor.id,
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
    // 4. Commit the run before the first local inference claim.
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
        local: evaluation.preview.local,
        checkoutDigest: evaluation.checkoutDigest,
        subjectCreatedAt: evaluation.subject?.createdAt,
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
    return {
      run: this.view(await this.syncTask(await this.drive(run, actor))),
      replayed: false,
    };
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
      run: this.view(await this.syncTask(await this.drive(run.current, actor))),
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
    if (
      !grant ||
      grant.revokedAt ||
      (run.local && !(Date.parse(grant.expiresAt) > this.now().getTime()))
    )
      refusal(
        'open_factory_grant_unusable',
        'The grant was revoked or expired. Cancel this run.',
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
    let evaluation: Awaited<ReturnType<typeof evaluateFactoryRun>> | undefined;
    try {
      evaluation = await evaluateFactoryRun(this.deps, run.request, actor);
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
    if (!reason) return evaluation;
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
    if (before.claim)
      refusal('open_factory_blocked', 'Turn already claimed.', 409);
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
    return this.view(await this.syncTask(await this.drive(run, actor)));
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
      this.pendingTurns.get(runId)?.abort();
      delete current.claim;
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

  projectPolicy(projectId: string) {
    return (
      this.read().policies?.find((p) => p.projectId === projectId)?.runId ??
      null
    );
  }

  async setProjectPolicy(
    input: {
      projectId: string;
      runId: string | null;
      expectedRunId: string | null;
    },
    actor: OpenFactoryRunActor,
  ) {
    const project = this.deps.projects.find(input.projectId);
    if (!project)
      refusal('open_factory_project_not_found', 'Unknown Project.', 404);
    if (input.runId) {
      actor.assertLaunchCurrent();
      const data = this.read();
      const run = this.authorizedRun(data, input.runId, actor);
      if (run.projectId !== input.projectId || !approvedTaskRun(run))
        refusal(
          'open_factory_blocked',
          'A completed Task approval is required.',
          409,
        );
      this.assertGrantUsable(run, data);
      const checked = await evaluateFactoryRun(this.deps, run.request, actor);
      if (checked.preview.reviewDigest !== run.reviewDigest)
        refusal(
          'open_factory_definition_changed',
          'Review the current definition.',
          409,
        );
    }
    return this.mutate(actor, (data) => {
      const previous = data.policies?.find((p) => p.projectId === project.id);
      if ((previous?.runId ?? null) !== input.expectedRunId)
        refusal('open_factory_stale', 'Project policy changed.', 409);
      data.policies = (data.policies ?? []).filter(
        (p) => p.projectId !== project.id,
      );
      if (input.runId) {
        actor.assertLaunchCurrent();
        const run = this.authorizedRun(data, input.runId, actor);
        this.assertGrantUsable(run, data);
        const rule = {
          projectId: project.id,
          slug: project.slug,
          runId: input.runId,
          by: actor.id,
          at: this.now().toISOString(),
        };
        const target = this.deps.tasks.readTask(
          run.local?.subject?.taskId ?? '',
        );
        if (
          !target ||
          !actor.mayUseTask(target) ||
          policyApproval(data, rule, target)?.id !== run.id
        )
          refusal('open_factory_stale', 'Task review changed.', 409);
        data.policies.push(rule);
      }
      return { runId: input.runId };
    });
  }

  /** Capture expensive Git and compute checks outside the TaskGraph lock.
   * Recheck the exact Task, current policy and latest approval at the write. */
  async prepareTaskAdmission(
    task: OpenFactoryTaskRecord,
    enabled: () => boolean,
  ) {
    const ruleFor = (data: StoreData, record: OpenFactoryTaskRecord) =>
      data.policies?.find(
        (p) =>
          p.slug === record.projectId ||
          p.projectId === record.projectId ||
          this.deps.projects.find(p.projectId)?.slug === record.projectId,
      );
    const snapshot = this.read();
    const policy = ruleFor(snapshot, task);
    if (!policy)
      return (current: OpenFactoryTaskRecord) => !ruleFor(this.read(), current);
    const approved = policyApproval(snapshot, policy, task);
    if (!approved || !enabled()) return () => false;
    // This path may check the existing record, never start a run or read a
    // different Task on behalf of the dispatcher.
    const checked = await evaluateFactoryRun(this.deps, approved.request, {
      mayUseTask: (target) =>
        target.id === task.id && target.createdAt === task.createdAt,
    });
    return (current: OpenFactoryTaskRecord) => {
      const data = this.read();
      const rule = ruleFor(data, current);
      return (
        enabled() &&
        checked.binding?.current() === true &&
        checked.preview.reviewDigest === approved.reviewDigest &&
        rule?.runId === policy.runId &&
        rule.at === policy.at &&
        policyApproval(data, rule, current)?.id === approved.id
      );
    };
  }

  private readonly pendingTurns = new Map<string, AbortController>();

  /** Never hold a file lock across inference. A committed claim precedes
   * the only possible send. A lost process cannot replay a claimed turn. */
  private async drive(
    initial: RunRecord,
    actor: OpenFactoryRunActor,
  ): Promise<RunRecord> {
    let run = initial;
    while (
      run.request.local &&
      run.state.status === 'active' &&
      run.state.cursor?.phase === 'work'
    ) {
      const { id, revision } = run;
      if (run.claim) return run;
      if (run.taskStatus.status !== 'in_progress') await this.syncTask(run);
      const evaluation = await this.recheck(run, actor);
      if (!evaluation?.binding || !evaluation.files)
        refusal(
          'open_factory_definition_changed',
          'Local agent unavailable.',
          409,
        );
      const { binding, files, subject } = evaluation;
      const cursor = run.state.cursor;
      const stage = run.plan.stages.find((x) => x.name === cursor.stage);
      const worker = run.plan.workers.find((x) => x.name === stage?.worker);
      if (!worker || !stage)
        refusal('open_factory_blocked', 'No bound worker.', 409);
      const claim = this.newId();
      const claimed = await this.mutate(actor, (data) => {
        const current = this.authorizedRun(data, id, actor);
        if (
          current.revision !== revision ||
          current.claim ||
          current.state.status !== 'active'
        )
          return false;
        this.assertGrantUsable(current, data);
        current.claim = claim;
        current.attention = {
          code: 'local-turn-claimed',
          message:
            'A local turn was submitted. Refresh to see the result. If interrupted, cancel and review a new run. Station will never resend this turn.',
          at: this.now().toISOString(),
        };
        this.touch(current);
        return true;
      });
      if (!claimed) return this.authorizedRun(this.read(), id, actor);
      const controller = new AbortController();
      this.pendingTurns.set(id, controller);
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(120000),
        ...(actor.signal ? [actor.signal] : []),
      ]);
      const live = () => {
        try {
          actor.assertLaunchCurrent();
          const data = this.read();
          const current = this.authorizedRun(data, id, actor);
          this.assertGrantUsable(current, data);
          const target = subject && this.deps.tasks.readTask(subject.id);
          return (
            current.claim === claim &&
            current.state.status === 'active' &&
            !signal.aborted &&
            binding.current() &&
            (!subject ||
              (!!target &&
                actor.mayUseTask(target) &&
                digestOfValue(taskBrief(target)) === run.local?.taskDigest))
          );
        } catch {
          return false;
        }
      };
      let output: RunRecord['outputs'][string] | undefined;
      try {
        const change = run.change;
        const facts = runReadOnlyStage({
          plan: run.plan,
          state: run.state,
          stage,
          worker,
          attempt: cursor.attempt,
          change: change ? { ...change, pathCount: change.totalPaths } : null,
        }).output;
        const result = await executeFactoryStage(
          run,
          binding,
          files,
          facts,
          subject && { title: subject.title, description: subject.description },
          signal,
          live,
        );
        const checked = await evaluateFactoryRun(this.deps, run.request, actor);
        await actor.assertCurrent();
        if (checked.preview.reviewDigest === run.reviewDigest && live())
          output = result;
      } catch {
        // Provider errors can include credentials or untrusted prompt text.
      } finally {
        this.pendingTurns.delete(id);
      }
      run = await this.mutate(null, (data) => {
        const current = data.runs.find((x) => x.id === id);
        if (!current)
          refusal('open_factory_run_not_found', 'Run missing.', 404);
        if (current.claim !== claim || current.state.status !== 'active')
          return current;
        const base = { stage: stage.name, attempt: cursor.attempt };
        const completed = output && live() ? output : undefined;
        const reason =
          'The local turn failed or authorization changed. Review and launch a new run.';
        const event = completed
          ? {
              ...base,
              type: 'stage-completed' as const,
              output: digestOfValue(completed),
            }
          : { ...base, type: 'stage-failed' as const, reason };
        const applied = applyOpenFactoryRunEvent(
          current.plan,
          current.state,
          event,
        );
        if (!applied.accepted) throw new Error('Stage transition refused.');
        delete current.claim;
        current.attention = completed
          ? null
          : {
              code: 'local-turn-failed',
              message: reason,
              at: this.now().toISOString(),
            };
        if (completed)
          current.outputs[`${stage.name}#${cursor.attempt}`] = completed;
        current.state = applied.state;
        this.advance(current);
        this.touch(current);
        return current;
      });
      // Revocation or a preview change can also invalidate this HTTP request.
      // Persist the terminal Task state even when we must withhold the reply.
      if (run.state.status === 'failed') await this.syncTask(run);
      await actor.assertCurrent();
      if (!this.taskAllowed(run, actor))
        refusal(
          'open_factory_task_not_permitted',
          'Task access required.',
          403,
        );
    }
    return run;
  }

  // ------------------------------------------------------------- helpers

  private taskAllowed(run: RunRecord, actor: OpenFactoryRunActor): boolean {
    const task = this.deps.tasks.readTask(run.task.id);
    const subject = run.local?.subject;
    if (subject) {
      const target = this.deps.tasks.readTask(subject.taskId);
      if (
        !target ||
        !actor.mayUseTask(target) ||
        target.projectId !== task?.projectId ||
        target.createdAt !== run.subjectCreatedAt
      )
        return false;
    }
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

  /** Applies pure transitions until the next external turn or human gate. */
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
        if (run.request.local) break;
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
    const policyRunId = this.projectPolicy(run.projectId);
    return {
      ...factoryRunView(run, grant?.revokedAt ?? null),
      ...(policyRunId ? { policyRunId } : {}),
    };
  }
}
