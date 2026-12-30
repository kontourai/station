import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AUTOMATION_EXECUTION_LIMITS,
  type AutomationActionIntent,
} from '@kontourai/station-contracts/automation';
import {
  DOCKER_REPAIRS_ON_WINDOWS,
  type IsolatedRepairProjection,
} from '@kontourai/station-contracts/isolated-repair';
import {
  exactProcessIdentity,
  probeExactProcessIdentityAsync,
} from '@kontourai/station-shared/process-identity';
import {
  MANAGED_REPAIR_RELAY_REFUSED,
  type ManagedListenerAdmission,
  managedRepairRelayHost,
} from '../../security/managed-network-exposure.js';
import { errorMessage } from '../../utils/error-message.js';
import type { Logger } from '../../utils/logger.js';
import {
  localProjectIdFor,
  type ProjectIdentityLookup,
} from '../projects/project-local-id.js';
import { automationAuthor } from '../projects/task-change-author.js';
import type { AuthoredTaskGraph } from '../projects/task-graph-service.js';
import { sourceGrantsRuleAction } from './automation-config-validation.js';
import {
  automationConfigurationFingerprint,
  automationIntentMessage,
  automationMandate,
  automationPolicyMatches,
} from './automation-intent.js';
import type {
  AutomationActionReceipt,
  AutomationLedger,
} from './automation-ledger.js';
import type {
  AutomationStore,
  CreateAutomationRuleInput,
  CreateAutomationSourceInput,
} from './automation-store.js';
import {
  projectAutomationSource,
  requestedRuleMode,
} from './automation-store.js';
import { sameGitHubRepository } from './github-workflow-run.js';
import { materializeRepairCredential } from './repair-credentials.mjs';
import {
  publishRepair,
  type RepairPublicationLease,
  type RepairPublisherDependencies,
} from './repair-publisher.js';
import {
  collectRepairResult,
  prepareRepairSource,
  repairDigest,
} from './repair-source.js';
import { repairStop } from './repair-stop.js';
import {
  type RepairExecutionProfile,
  type RepairOperator,
  type RepairRun,
  RepairStore,
  repairProjection,
} from './repair-store.js';
import {
  executeDockerRepair,
  observeRepairWorker,
  type RepairWorkerEvidence,
  type RepairWorkerInput,
} from './repair-worker.mjs';

type RepairIntent = AutomationActionIntent & {
  action: Extract<
    AutomationActionIntent['action'],
    { kind: 'isolated-repair' }
  >;
};
function repairIntent(intent: AutomationActionIntent): intent is RepairIntent {
  return intent.action.kind === 'isolated-repair';
}
/** Repairs in Docker don't work on this computer. The message is for people. */
export class RepairsUnavailableHereError extends Error {
  constructor() {
    super(DOCKER_REPAIRS_ON_WINDOWS);
    this.name = 'RepairsUnavailableHereError';
  }
}

interface RepairControllerOptions {
  home: string;
  enabled(): boolean;
  /** The system this Station runs on; read at each use. */
  platform?(): NodeJS.Platform;
  /**
   * The preview's in-process choice generation (`FeaturePreviewRegistry`).
   * A publication grant is usable only under the generation it was given
   * in, so turning the preview off and on again ends every unconsumed grant
   * even when no tick ran in between.
   */
  generation?(): number;
  policy: Pick<
    AutomationStore,
    'read' | 'createSource' | 'createRule' | 'listSources' | 'setEnabled'
  >;
  ledger(): AutomationLedger;
  tasks: Pick<AuthoredTaskGraph, 'by' | 'readTaskView'>;
  projectRoot(projectId: string): string | undefined;
  /**
   * The current Projects. A repair intent holds the Project's exact id; its
   * Task is created with that Project's slug (the identity TaskGraph reads a
   * Project by), and every other Project reference (the Task's, the
   * execution profile's) is compared by the id it resolves to.
   */
  projects: ProjectIdentityLookup;
  isAgentCurrent(agentId: string): Promise<boolean>;
  logger: Pick<Logger, 'warn'>;
  worker?: (input: RepairWorkerInput) => Promise<RepairWorkerEvidence>;
  observeWorker?: typeof observeRepairWorker;
  publisher?: Pick<RepairPublisherDependencies, 'fetch'>;
  /** #4519: the runtime's listener admission; the relay binds under it. */
  listenerAdmission?: ManagedListenerAdmission;
}

/** One durable controller; neither Task completion nor review comments confer publication authority. */
export class IsolatedRepairController {
  readonly store: RepairStore;
  private readonly ownerId = randomUUID();
  private readonly active = new Map<
    string,
    {
      controller: AbortController;
      promise: Promise<void>;
      stoppedByPerson?: true;
    }
  >();
  private readonly publishing = new Map<
    string,
    { id: string; done: Promise<void> }
  >();
  private busy = false;
  private closed = false;
  /**
   * The generation each grant given by this process was given in. A grant
   * retained from before this process started counts as given at 0, the
   * generation every process starts with, before any choice change.
   */
  private readonly grantGenerations = new Map<string, number>();
  constructor(private readonly options: RepairControllerOptions) {
    this.store = new RepairStore(options.home);
  }
  private generation(): number {
    return this.options.generation?.() ?? 0;
  }
  private worksHere(): boolean {
    return (this.options.platform?.() ?? process.platform) !== 'win32';
  }
  /** Refuses to switch on what could only fail on this computer. */
  assertWorksHere(): void {
    if (!this.worksHere()) throw new RepairsUnavailableHereError();
  }
  async setProfileEnabled(
    id: string,
    expectedRevision: number,
    enabled: boolean,
    operator: RepairOperator,
  ) {
    // A publisher profile only sends a finished repair to GitHub.
    if (enabled && this.store.execution(id)) this.assertWorksHere();
    await this.store.setEnabled(id, expectedRevision, enabled, operator);
  }
  /**
   * Whether a grant was given while the preview is on in its current
   * choice: turning the preview off ends every unconsumed grant, and turning
   * it back on never revives one.
   */
  private grantCurrent(grantId: string): boolean {
    return (
      this.options.enabled() &&
      (this.grantGenerations.get(grantId) ?? 0) === this.generation()
    );
  }
  /**
   * Revokes, durably, each unconsumed grant the preview's current choice
   * no longer covers, so the run returns to review and shows no grant to
   * publish with. Runs on every tick, with the preview on or off.
   */
  private async revokeStaleGrants(): Promise<void> {
    for (const run of this.store.list()) {
      const grant = run.grant;
      if (
        run.phase !== 'granted' ||
        !grant ||
        grant.consumedAt ||
        grant.revokedAt ||
        this.grantCurrent(grant.id)
      )
        continue;
      try {
        // The store refuses the change if the run moved on since listing.
        await this.store.change(run.runId, run.revision, (r) => ({
          ...r,
          phase: 'reviewed',
          grant: { ...grant, revokedAt: Date.now() },
        }));
        this.grantGenerations.delete(grant.id);
      } catch {
        this.options.logger.warn(
          'An isolated repair publication grant could not be revoked',
        );
      }
    }
  }

  automationConfiguration() {
    const configuration = this.options.policy.read();
    return {
      sources: configuration.sources.map(projectAutomationSource),
      rules: configuration.rules,
      fingerprint: automationConfigurationFingerprint(configuration),
    };
  }
  private async assertSetup(operator: RepairOperator) {
    await operator.assertCurrent();
    if (!this.enabled()) throw new Error('repair-authority-unavailable');
  }
  async createSource(
    input: CreateAutomationSourceInput,
    operator: RepairOperator,
  ) {
    await this.assertSetup(operator);
    return this.options.policy.createSource(input, () =>
      this.assertSetup(operator),
    );
  }
  async createRule(input: CreateAutomationRuleInput, operator: RepairOperator) {
    await this.assertSetup(operator);
    return this.options.policy.createRule(input, () =>
      this.assertSetup(operator),
    );
  }
  async enableAutomation(
    input: Parameters<AutomationStore['setEnabled']>[0],
    operator: RepairOperator,
  ) {
    // Anything but switching off is a setup change: `observe` widens what
    // intake records, `live` what it may start.
    const switchingOn =
      input.kind === 'rule'
        ? requestedRuleMode(input) !== 'off'
        : 'enabled' in input && input.enabled;
    const assertCurrent = () =>
      switchingOn ? this.assertSetup(operator) : operator.assertCurrent();
    await assertCurrent();
    if (
      input.kind === 'rule' &&
      requestedRuleMode(input) === 'live' &&
      this.options.policy.read().rules.find((rule) => rule.id === input.id)
        ?.action.kind === 'isolated-repair'
    )
      this.assertWorksHere();
    await this.options.policy.setEnabled(input, assertCurrent);
  }

  enabled(): boolean {
    return !this.closed && this.options.enabled();
  }

  private current(
    run: RepairRun,
    allowReviewed = false,
  ): RepairExecutionProfile {
    if (this.closed || !this.options.enabled() || !repairIntent(run.intent))
      throw new Error('repair-authority-unavailable');
    const intent = run.intent;
    const currentIntent = this.options.ledger().readIntent(intent.intentId);
    if (
      !currentIntent ||
      currentIntent.policyFingerprint !== intent.policyFingerprint ||
      currentIntent.taskId !== run.taskId ||
      currentIntent.taskCreatedAt !== run.taskIncarnation ||
      ['refused', 'failed'].includes(currentIntent.state)
    )
      throw new Error('repair-intent-changed');
    const config = this.options.policy.read();
    const source = config.sources.find((s) => s.id === intent.sourceId);
    const rule = config.rules.find((r) => r.id === intent.ruleId);
    const task = this.options.tasks.readTaskView(run.taskId);
    const profile = this.store.execution(run.profileId);
    const occurredAt = Date.parse(intent.event.occurredAt);
    const fields = intent.event.fields;
    if (
      !source ||
      rule?.mode !== 'live' ||
      rule.action.kind !== 'isolated-repair' ||
      !rule.episode ||
      !sourceGrantsRuleAction(source, rule) ||
      !automationPolicyMatches(intent.policyFingerprint, source, rule) ||
      !automationPolicyMatches(intent.policyFingerprint, source, {
        ...rule,
        action: intent.action,
      }) ||
      !sameGitHubRepository(fields.repository, source.repository) ||
      fields['run.head_repository'] !== fields.repository ||
      !['push', 'schedule', 'workflow_dispatch'].includes(
        fields['run.event'],
      ) ||
      fields['run.head_branch'] !== 'main' ||
      !['failure', 'timed_out'].includes(fields['run.conclusion']) ||
      !Number.isFinite(occurredAt) ||
      occurredAt > Date.now() ||
      occurredAt < Date.now() - AUTOMATION_EXECUTION_LIMITS.maxEventAgeMs ||
      this.options.ledger().episode(intent.episodeKey)?.episodeId !==
        intent.episodeId ||
      !task ||
      task.createdAt !== run.taskIncarnation ||
      !this.sameProject(task.projectId, intent.action.projectId) ||
      task.status === 'canceled' ||
      (task.status === 'done' && !allowReviewed) ||
      !this.options.projectRoot(intent.action.projectId) ||
      !profile?.enabled ||
      !this.sameProject(profile.projectId, intent.action.projectId) ||
      profile.agentId !== intent.action.agentId ||
      profile.repository !== source.repository ||
      repairDigest(profile) !== run.profileDigest
    )
      throw new Error('repair-authority-changed');
    return profile;
  }
  /** Whether `reference` (an id or slug) names the current Project `id`. */
  private sameProject(reference: string, id: string): boolean {
    return localProjectIdFor(this.options.projects, reference) === id;
  }
  private async assertCurrent(run: RepairRun, allowReviewed = false) {
    const profile = this.current(run, allowReviewed);
    if (!(await this.options.isAgentCurrent(profile.agentId)))
      throw new Error('repair-agent-unavailable');
    this.current(run, allowReviewed);
  }
  private identity(run: RepairRun) {
    return {
      containerName: run.containerName,
      runId: run.runId,
      ownerId: run.ownerId,
    };
  }
  private temporary(run: RepairRun) {
    return join(realpathSync(tmpdir()), `station-isolated-repair-${run.runId}`);
  }
  private async cleanup(run: RepairRun) {
    const path = this.temporary(run);
    try {
      if (!lstatSync(path).isDirectory() || lstatSync(path).isSymbolicLink())
        throw new Error('unsafe');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new Error('repair-cleanup-unverified');
    }
    const marker = JSON.parse(await readFile(join(path, 'owner.json'), 'utf8'));
    if (marker.ownerId !== run.ownerId || marker.runId !== run.runId)
      throw new Error('repair-cleanup-unverified');
    await rm(path, { recursive: true });
  }
  private get(runId: string): RepairRun {
    const run = this.store.read(runId);
    if (!run) throw new Error('repair-not-found');
    return run;
  }
  list(): IsolatedRepairProjection[] {
    return this.store.list().map((r) => repairProjection(r));
  }
  async artifact(runId: string, operator: RepairOperator) {
    await operator.assertCurrent();
    const run = this.get(runId);
    const task = this.options.tasks.readTaskView(run.taskId);
    if (
      !task ||
      task.createdAt !== run.taskIncarnation ||
      !this.sameProject(task.projectId, run.intent.action.projectId)
    )
      throw new Error('repair-task-changed');
    await operator.assertCurrent();
    const evidence = this.store.evidence(runId);
    if (
      run.workerReceiptDigest &&
      (evidence === undefined ||
        repairDigest(evidence) !== run.workerReceiptDigest)
    )
      throw new Error('repair-evidence-integrity');
    return {
      ...repairProjection(run),
      workerEvidence: evidence,
      followup: run.followup,
      priorGrants: run.priorGrants,
      admissionReleasedAt: run.admissionReleasedAt,
      source: run.source,
      result: run.result,
      workerReceiptDigest: run.workerReceiptDigest,
      review: run.review,
      grant: run.grant,
      checkpoints: run.checkpoints,
      publication: run.publication,
    };
  }

  async tick(): Promise<void> {
    if (this.busy || this.closed) return;
    this.busy = true;
    try {
      for (const run of this.store.list()) {
        if (
          ['planned', 'executing', 'publishing'].includes(run.phase) &&
          !this.active.has(run.runId) &&
          !this.publishing.has(run.runId)
        )
          await this.recover(run);
      }
      await this.revokeStaleGrants();
      if (!this.options.enabled()) return;
      const ledger = this.options.ledger();
      for (const intent of ledger.listActionIntents({
        actionKind: 'isolated-repair',
      })) {
        if (
          !repairIntent(intent) ||
          intent.state !== 'pending' ||
          this.active.size >= 2 ||
          this.store
            .list()
            .some((run) => run.intent.intentId === intent.intentId)
        )
          continue;
        const config = this.options.policy.read();
        const rule = config.rules.find((r) => r.id === intent.ruleId);
        // #4575: a rule that was deleted, moved to another action kind, or is
        // not `live` may not act. Its retained intent is refused now, as the
        // native Task runtime does, so it can never dispatch a stale repair
        // if the identical rule is restored (or switched back to `live`)
        // within the event window.
        if (
          !rule ||
          rule.action.kind !== 'isolated-repair' ||
          rule.mode !== 'live'
        ) {
          ledger.updateIntent(
            intent.intentId,
            { state: 'refused', reason: 'policy_changed' },
            Date.now(),
          );
          continue;
        }
        // Before a Task exists and before the provider's key is read.
        if (!this.worksHere()) {
          this.endWithoutEffect(intent, {
            state: 'refused',
            reason: 'docker_repairs_on_windows',
          });
          continue;
        }
        // #4513: a held claim records why; only a claim starts work.
        const receipt = ledger.claimIntent(intent, {
          now: Date.now(),
          maxStartsPerHour: rule.rateLimit.maxStartsPerHour,
        });
        if (!receipt) continue;
        try {
          await this.start(intent, receipt, rule.name);
        } catch {
          receipt.release();
          if (ledger.readIntent(intent.intentId)?.state === 'pending')
            this.endWithoutEffect(intent, {
              state: 'refused',
              reason: 'isolated_repair_admission_refused',
            });
        }
      }
    } catch {
      this.options.logger.warn('Isolated repairs are unavailable');
    } finally {
      this.busy = false;
    }
  }
  /**
   * Ends an intent that is known to have changed nothing, and closes its
   * episode, so the next event for the same fault starts afresh.
   */
  private endWithoutEffect(
    intent: AutomationActionIntent,
    end: { state: 'refused' | 'failed'; reason: string },
  ): void {
    const ledger = this.options.ledger();
    ledger.updateIntent(intent.intentId, end, Date.now());
    if (ledger.episode(intent.episodeKey)?.episodeId === intent.episodeId)
      ledger.closeEpisode({ episodeKey: intent.episodeKey, now: Date.now() });
  }
  /** Blocks the repair's Task and keeps why, where a person sees it. */
  private async blockTask(
    run: RepairRun,
    stop: Parameters<typeof repairStop>[0],
  ): Promise<void> {
    await this.options.tasks
      .by(automationAuthor(run.intent))
      .blockTaskForRepairStop({
        taskId: run.taskId,
        createdAt: run.taskIncarnation,
        stop: repairStop(stop),
      });
  }
  private async start(
    intent: RepairIntent,
    claim: AutomationActionReceipt,
    ruleName: string,
  ) {
    const profile = this.store.execution(intent.action.profileId);
    const owner = exactProcessIdentity(process.pid);
    if (!profile || !owner)
      throw new Error('repair-profile-or-owner-unavailable');
    const project = this.options.projects
      .listProjects()
      .find(({ id }) => id === intent.action.projectId);
    if (!project) throw new Error('repair-project-unavailable');
    const task = await this.options.tasks
      .by(automationAuthor(intent))
      .createTaskIdempotent(
        {
          projectId: project.slug,
          agentId: intent.action.agentId,
          title: 'Review isolated GitHub repair',
          description: automationIntentMessage(intent),
          createdBy: 'automation-rule',
        },
        'automation-rule',
        intent.intentId,
      );
    this.options.ledger().updateIntent(
      intent.intentId,
      {
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        ...(intent.mandate
          ? {}
          : { mandate: automationMandate(intent, ruleName) }),
      },
      Date.now(),
    );
    const runId = randomUUID();
    let run = await this.store.create({
      version: 1,
      runId,
      revision: 1,
      phase: 'planned',
      intent,
      taskId: task.id,
      taskIncarnation: task.createdAt,
      profileId: profile.id,
      profileDigest: repairDigest(profile),
      owner,
      ownerId: this.ownerId,
      containerName: `kontour-worker-${runId}`,
      createdAt: new Date().toISOString(),
      checkpoints: [],
      priorGrants: [],
    });
    if (run.ownerId !== this.ownerId || run.phase !== 'planned')
      throw new Error('repair-existing-attempt');
    let invoked = false;
    try {
      await this.assertCurrent(run);
      // Persist invocation custody before source preparation, credentials, or Docker effects.
      if (claim.beginInvocation(Date.now()) !== 'applied')
        throw new Error('repair-claim-stale');
      invoked = true;
      run = await this.store.change(runId, run.revision, (r) => ({
        ...r,
        phase: 'executing',
      }));
    } catch (error) {
      const current = this.get(runId);
      await this.store.change(runId, current.revision, (r) => ({
        ...r,
        phase: 'canceled',
        reasonCode: 'repair-admission-refused',
      }));
      await this.blockTask(run, { ran: false, error });
      if (invoked) {
        // Nothing was executed yet: `execute` below never began.
        claim.settle({ state: 'failed', now: Date.now(), taskId: run.taskId });
        this.endWithoutEffect(intent, {
          state: 'failed',
          reason: 'isolated_repair_not_started',
        });
      }
      throw new Error('repair-admission-refused');
    }
    const controller = new AbortController();
    const promise = this.execute(run, profile, controller, claim).finally(
      () => {
        this.active.delete(runId);
      },
    );
    this.active.set(runId, { controller, promise });
  }
  private async execute(
    run: RepairRun,
    profile: RepairExecutionProfile,
    controller: AbortController,
    claim: AutomationActionReceipt,
  ): Promise<void> {
    if (!repairIntent(run.intent)) throw new Error('repair-action');
    const action = run.intent.action;
    const deadline = Date.now() + action.budget.maxWallRuntimeMs;
    const assertCurrent = async () => {
      if (controller.signal.aborted || Date.now() >= deadline)
        throw new Error('repair-execution-stopped');
      await this.assertCurrent(run);
      if (controller.signal.aborted || Date.now() >= deadline)
        throw new Error('repair-execution-stopped');
    };
    let checking = false;
    let modelAsked = false;
    const timer = setInterval(() => {
      if (Date.now() >= deadline) controller.abort();
      if (checking) return;
      checking = true;
      void assertCurrent()
        .catch(() => controller.abort())
        .finally(() => {
          checking = false;
        });
    }, 1000);
    try {
      await this.options.tasks
        .by(automationAuthor(run.intent))
        .updateTaskStatus(run.taskId, 'in_progress');
      await assertCurrent();
      const directory = this.temporary(run);
      await mkdir(directory, { mode: 0o700 });
      await writeFile(
        join(directory, 'owner.json'),
        JSON.stringify({ runId: run.runId, ownerId: run.ownerId }),
        { flag: 'wx', mode: 0o400 },
      );
      const projectRoot = this.options.projectRoot(action.projectId);
      if (!projectRoot) throw new Error('repair-project-unavailable');
      const sourceRoot = join(directory, 'source');
      const workspace = join(directory, 'workspace');
      const source = await prepareRepairSource({
        projectRoot,
        repository: profile.repository,
        sourceRoot,
        workspace,
        assertCurrent: () => {
          this.current(run);
          if (controller.signal.aborted || Date.now() >= deadline)
            throw new Error('repair-execution-stopped');
        },
      });
      const bindingDigest = repairDigest({
        executionId: run.runId,
        taskId: run.taskId,
        taskIncarnation: run.taskIncarnation,
        intentId: run.intent.intentId,
        policyFingerprint: run.intent.policyFingerprint,
        episodeKey: run.intent.episodeKey,
        episodeId: run.intent.episodeId,
        workflowRun: run.intent.event.fields['run.id'],
        workflowAttempt: run.intent.event.fields['run.run_attempt'],
        failedSha: run.intent.event.fields['run.head_sha'],
        repository: profile.repository,
        repositoryId: profile.repositoryId,
        profileDigest: run.profileDigest,
        sourceDigest: source.digest,
        baseSha: source.baseSha,
        baseTreeSha: source.baseTreeSha,
      });
      run = await this.store.change(run.runId, run.revision, (r) => ({
        ...r,
        source,
        bindingDigest,
      }));
      await assertCurrent();
      // #4519: under the managed limit the relay binds loopback (or the
      // repair is refused on Linux) and passes listener admission.
      const admission = this.options.listenerAdmission;
      const relay = {
        host: managedRepairRelayHost(admission),
        admit: async (port: number) => {
          try {
            await admission?.admit({
              name: 'repair relay',
              host: relay.host,
              port,
            });
          } catch (error) {
            this.options.logger.warn(
              'Repair relay refused by the managed policy',
              {
                error: errorMessage(error),
              },
            );
            throw new Error(MANAGED_REPAIR_RELAY_REFUSED);
          }
        },
      };
      const evidence = await (this.options.worker ?? executeDockerRepair)({
        relay,
        ...this.identity(run),
        home: this.options.home,
        profile,
        directory,
        workspace,
        sourceRoot,
        bindingDigest,
        instructions: action.instructions,
        observation: run.intent.event.fields,
        budget: {
          ...action.budget,
          maxWallRuntimeMs: Math.max(1, deadline - Date.now()),
        },
        signal: controller.signal,
        assertCurrent,
        onModelRequest: () => {
          modelAsked = true;
        },
      });
      await (this.options.observeWorker ?? observeRepairWorker)(
        this.identity(run),
      );
      await assertCurrent();
      const receipt = evidence.receipt;
      if (
        !receipt.container_removed ||
        receipt.storage_violation ||
        receipt.terminal.status !== 0 ||
        receipt.terminal.timeout ||
        receipt.terminal.overflow ||
        !receipt.provider_thread_id ||
        receipt.observed.execution_owner !== run.ownerId ||
        receipt.observed.invocation_id !== run.runId ||
        receipt.observed.image !== profile.image ||
        receipt.observed.argv_model !== profile.model ||
        receipt.observed.host_setup?.station_repair_binding !== bindingDigest ||
        evidence.provider.counters.total_forwarded >
          action.budget.maxProviderRequests
      )
        throw new Error('repair-execution-unqualified');
      const result = await collectRepairResult(source, sourceRoot, workspace);
      await assertCurrent();
      const retained = this.store.directory(run.runId);
      await mkdir(retained, { mode: 0o700 });
      await writeFile(
        join(retained, 'worker-evidence.json'),
        JSON.stringify(evidence),
        { flag: 'wx', mode: 0o600 },
      );
      run = await this.store.change(run.runId, run.revision, (r) => ({
        ...r,
        phase: 'proposed',
        result,
        workerReceiptDigest: repairDigest(evidence),
        completedAt: new Date().toISOString(),
      }));
      this.options
        .ledger()
        .updateIntent(run.intent.intentId, { state: 'completed' }, Date.now());
      claim.settle({ state: 'completed', now: Date.now(), taskId: run.taskId });
      await this.options.tasks
        .by(automationAuthor(run.intent))
        .updateTaskStatus(run.taskId, 'review');
      try {
        await this.cleanup(run);
      } catch {
        const current = this.get(run.runId);
        await this.store.change(current.runId, current.revision, (r) => ({
          ...r,
          reasonCode: 'repair-cleanup-pending',
        }));
      }
    } catch (error) {
      controller.abort();
      const reasonCode =
        error instanceof Error && /^repair-[a-z-]+$/.test(error.message)
          ? error.message
          : 'repair-execution-unconfirmed';
      let stopped = false;
      let dockerUnavailable = false;
      try {
        await (this.options.observeWorker ?? observeRepairWorker)(
          this.identity(run),
        );
        stopped = true;
      } catch (observed) {
        /* Preserve unknown workers and their workspace for owned recovery. */
        dockerUnavailable = !/^repair-worker-/.test(errorMessage(observed));
      }
      const endedBy = this.active.get(run.runId)?.stoppedByPerson
        ? 'person'
        : this.closed
          ? 'station-ended'
          : Date.now() >= deadline
            ? 'time-limit'
            : undefined;
      try {
        await this.blockTask(run, {
          ran: modelAsked,
          error,
          endedBy,
          dockerUnavailable,
        });
      } catch {
        // The run and the ledger below still record that it stopped.
        this.options.logger.warn("A stopped repair's Task was not blocked");
      }
      try {
        const current = this.get(run.runId);
        if (current.phase === 'executing')
          await this.store.change(current.runId, current.revision, (r) => ({
            ...r,
            phase: stopped && !modelAsked ? 'canceled' : 'indeterminate',
            reasonCode: stopped ? reasonCode : 'repair-worker-stop-unverified',
          }));
        // Settled first: settling clears the delivery's reason, which the
        // intent's end then writes.
        claim.settle({
          state: modelAsked ? 'indeterminate' : 'failed',
          now: Date.now(),
          taskId: run.taskId,
        });
        if (modelAsked)
          this.options
            .ledger()
            .updateIntent(
              run.intent.intentId,
              { state: 'indeterminate', reason: 'isolated_repair_unconfirmed' },
              Date.now(),
            );
        else
          this.endWithoutEffect(run.intent, {
            state: 'failed',
            reason: 'isolated_repair_not_started',
          });
        if (stopped) await this.cleanup(run);
      } catch {
        this.options.logger.warn(
          'Isolated repair recovery requires operator attention',
        );
      }
    } finally {
      clearInterval(timer);
    }
  }
  private async recover(run: RepairRun) {
    const expectedOwner =
      run.phase === 'publishing' ? run.publicationAttempt?.owner : run.owner;
    if (!expectedOwner) throw new Error('repair-publication-owner-unavailable');
    const owner = await probeExactProcessIdentityAsync(expectedOwner.pid);
    if (
      owner.state === 'unavailable' ||
      (owner.state === 'exact' && owner.identity.start === expectedOwner.start)
    )
      return;
    await (this.options.observeWorker ?? observeRepairWorker)(
      this.identity(run),
      { remove: true },
    );
    await this.store.change(run.runId, run.revision, (r) => ({
      ...r,
      phase: 'indeterminate',
      reasonCode:
        r.phase === 'publishing'
          ? 'publication-reconciliation-required'
          : 'repair-owner-ended',
    }));
    this.options
      .ledger()
      .updateIntent(
        run.intent.intentId,
        { state: 'indeterminate', reason: 'isolated_repair_owner_ended' },
        Date.now(),
      );
    // Whether it asked a model died with the Station that ran it.
    if (run.phase !== 'publishing')
      await this.blockTask(run, {
        ran: true,
        error: new Error('repair-owner-ended'),
        endedBy: 'station-ended',
      });
    await this.cleanup(run);
  }
  async review(
    runId: string,
    input: {
      bindingDigest: string;
      resultDigest: string;
      verdict: 'approve' | 'reject';
      rationale: string;
    },
    operator: RepairOperator,
  ) {
    const run = this.get(runId);
    await operator.assertCurrent();
    await this.assertCurrent(run, true);
    if (
      run.phase !== 'proposed' ||
      !run.result ||
      run.bindingDigest !== input.bindingDigest ||
      run.result.digest !== input.resultDigest ||
      !input.rationale.trim() ||
      input.rationale.length > 4096
    )
      throw new Error('repair-review-conflict');
    await (this.options.observeWorker ?? observeRepairWorker)(
      this.identity(run),
    );
    const next = await this.store.change(
      runId,
      run.revision,
      async (current) => {
        await operator.assertCurrent();
        await this.assertCurrent(current, true);
        return {
          ...current,
          phase: input.verdict === 'approve' ? 'reviewed' : 'rejected',
          review: {
            id: randomUUID(),
            ...input,
            operatorId: operator.id,
            at: new Date().toISOString(),
          },
        };
      },
    );
    await this.options.tasks
      .by({ kind: 'person', person: { id: operator.id } })
      .updateTaskStatus(
        run.taskId,
        input.verdict === 'approve' ? 'done' : 'blocked',
      );
    return repairProjection(next);
  }
  private publicationAuthority(run: RepairRun) {
    const execution = this.current(run, true);
    if (
      !run.result ||
      !run.source ||
      !run.bindingDigest ||
      run.review?.verdict !== 'approve' ||
      run.review.bindingDigest !== run.bindingDigest ||
      run.review.resultDigest !== run.result.digest ||
      this.options.tasks.readTaskView(run.taskId)?.status !== 'done'
    )
      throw new Error('repair-review-required');
    const source = this.options.policy
      .read()
      .sources.find((s) => s.id === run.intent.sourceId);
    if (
      !source?.grants?.some(
        (grant) =>
          this.sameProject(execution.projectId, grant.projectId) &&
          grant.agentId === execution.agentId &&
          grant.actions.includes('publish-branch'),
      )
    )
      throw new Error('repair-publication-source-grant-required');
    const { digest: resultDigest, ...result } = run.result;
    const { digest: sourceDigest, ...sourceSnapshot } = run.source;
    if (
      repairDigest(result) !== resultDigest ||
      repairDigest(sourceSnapshot) !== sourceDigest
    )
      throw new Error('repair-artifact-integrity');
    return execution;
  }
  async grant(
    runId: string,
    input: {
      bindingDigest: string;
      resultDigest: string;
      reviewId: string;
      publisherId: string;
    },
    operator: RepairOperator,
  ) {
    const run = this.get(runId);
    // Read before any check, so a choice change during the grant leaves it
    // unusable rather than recorded under the newer choice.
    const generation = this.generation();
    await operator.assertCurrent();
    const execution = this.publicationAuthority(run);
    const publisher = this.store.publisher(input.publisherId);
    if (
      run.phase !== 'reviewed' ||
      input.bindingDigest !== run.bindingDigest ||
      input.resultDigest !== run.result!.digest ||
      input.reviewId !== run.review!.id ||
      !publisher?.enabled ||
      publisher.repository !== execution.repository ||
      publisher.repositoryId !== execution.repositoryId
    )
      throw new Error('repair-publication-grant-conflict');
    await (this.options.observeWorker ?? observeRepairWorker)(
      this.identity(run),
    );
    const next = await this.store.change(
      runId,
      run.revision,
      async (current) => {
        await operator.assertCurrent();
        this.publicationAuthority(current);
        return {
          ...current,
          phase: 'granted',
          priorGrants: current.grant
            ? [...current.priorGrants, current.grant]
            : current.priorGrants,
          grant: {
            id: randomUUID(),
            reviewId: current.review!.id,
            resultDigest: current.result!.digest,
            bindingDigest: current.bindingDigest!,
            publisherId: publisher.id,
            publisherDigest: repairDigest(publisher),
            operatorId: operator.id,
            expiresAt: Date.now() + 15 * 60_000,
          },
        };
      },
    );
    this.grantGenerations.set(next.grant!.id, generation);
    return next.grant!;
  }
  async revoke(runId: string, operator: RepairOperator) {
    const run = this.get(runId);
    await operator.assertCurrent();
    await this.store.change(runId, run.revision, async (r) => {
      await operator.assertCurrent();
      return {
        ...r,
        phase:
          r.phase === 'granted' && !r.grant?.consumedAt ? 'reviewed' : r.phase,
        grant: r.grant ? { ...r.grant, revokedAt: Date.now() } : undefined,
      };
    });
  }
  async publish(runId: string, grantId: string, operator: RepairOperator) {
    let run = this.get(runId);
    await operator.assertCurrent();
    const execution = this.publicationAuthority(run);
    const grant = run.grant;
    const publisher = grant
      ? this.store.publisher(grant.publisherId)
      : undefined;
    if (
      run.phase !== 'granted' ||
      !grant ||
      grant.id !== grantId ||
      grant.consumedAt ||
      grant.revokedAt ||
      grant.expiresAt <= Date.now() ||
      !this.grantCurrent(grant.id) ||
      !publisher?.enabled ||
      repairDigest(publisher) !== grant.publisherDigest
    )
      throw new Error('repair-publication-grant-unavailable');
    const operationId = randomUUID();
    const publicationOwner = exactProcessIdentity(process.pid);
    if (!publicationOwner)
      throw new Error('repair-publication-owner-unavailable');
    let ownsOperation = false;
    let operationActive = true;
    let beginAttempted = false;
    let resolveDone: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const assertCurrent = async () => {
      if (!operationActive) throw new Error('repair-publication-ended');
      await operator.assertCurrent();
      if (!operationActive) throw new Error('repair-publication-ended');
      const current = this.get(runId);
      this.publicationAuthority(current);
      const currentPublisher = this.store.publisher(publisher.id);
      if (
        !['granted', 'publishing'].includes(current.phase) ||
        current.grant?.id !== grantId ||
        current.grant.revokedAt ||
        current.grant.expiresAt <= Date.now() ||
        !this.grantCurrent(grantId) ||
        current.review?.id !== grant.reviewId ||
        current.bindingDigest !== grant.bindingDigest ||
        current.result?.digest !== grant.resultDigest ||
        !currentPublisher?.enabled ||
        repairDigest(currentPublisher) !== grant.publisherDigest
      )
        throw new Error('repair-publication-authority-changed');
      if (
        current.phase === 'publishing' &&
        (!ownsOperation || current.publicationAttempt?.id !== operationId)
      )
        throw new Error('repair-publication-operation-changed');
      await (this.options.observeWorker ?? observeRepairWorker)(
        this.identity(run),
      );
      await operator.assertCurrent();
      if (!operationActive) throw new Error('repair-publication-ended');
    };
    const lease: RepairPublicationLease = {
      assertCurrent,
      begin: async () => {
        await assertCurrent();
        beginAttempted = true;
        try {
          run = await this.store.change(runId, run.revision, async (r) => {
            await operator.assertCurrent();
            this.publicationAuthority(r);
            if (!operationActive) throw new Error('repair-publication-ended');
            if (
              r.phase !== 'granted' ||
              r.grant?.id !== grantId ||
              r.grant.consumedAt ||
              r.grant.revokedAt ||
              r.grant.expiresAt <= Date.now()
            )
              throw new Error('repair-publication-consumed');
            return {
              ...r,
              phase: 'publishing',
              publicationAttempt: {
                id: operationId,
                owner: publicationOwner,
                ownerId: this.ownerId,
              },
              grant: { ...r.grant, consumedAt: Date.now() },
            };
          });
          if (!operationActive) return false;
          ownsOperation = true;
          this.publishing.set(runId, { id: operationId, done });
          return true;
        } catch (error) {
          const current = this.get(runId);
          if (current.publicationAttempt?.id !== operationId) return false;
          throw error;
        }
      },
      checkpoint: async (checkpoint) => {
        const current = this.get(runId);
        run = await this.store.change(runId, current.revision, async (r) => {
          await operator.assertCurrent();
          if (
            !operationActive ||
            r.phase !== 'publishing' ||
            r.publicationAttempt?.id !== operationId ||
            r.grant?.id !== grantId ||
            r.grant.revokedAt
          )
            throw new Error('repair-publication-revoked');
          return { ...r, checkpoints: [...r.checkpoints, checkpoint] };
        });
      },
      finish: async (receipt) => {
        await assertCurrent();
        const current = this.get(runId);
        run = await this.store.change(runId, current.revision, (r) => {
          if (
            !operationActive ||
            r.phase !== 'publishing' ||
            r.publicationAttempt?.id !== operationId ||
            r.grant?.revokedAt
          )
            throw new Error('repair-publication-operation-changed');
          return { ...r, phase: 'published', publication: receipt };
        });
      },
      indeterminate: async (reasonCode) => {
        const current = this.get(runId);
        if (
          (current.phase === 'publishing' &&
            current.publicationAttempt?.id === operationId) ||
          (beginAttempted &&
            current.phase === 'granted' &&
            current.grant?.id === grantId &&
            !current.grant.consumedAt)
        ) {
          run = await this.store.change(runId, current.revision, (r) => {
            if (
              r.phase === 'publishing' &&
              r.publicationAttempt?.id !== operationId
            )
              throw new Error('repair-publication-operation-changed');
            return {
              ...r,
              phase: 'indeterminate',
              reasonCode,
              publicationAttempt: r.publicationAttempt ?? {
                id: operationId,
                owner: publicationOwner,
                ownerId: this.ownerId,
              },
              grant: r.grant
                ? { ...r.grant, consumedAt: r.grant.consumedAt ?? Date.now() }
                : undefined,
            };
          });
        }
      },
    };
    const completedAt = new Date(
      Math.floor(Date.parse(run.completedAt!) / 1000) * 1000,
    ).toISOString();
    try {
      return await publishRepair(
        {
          runId,
          bindingDigest: run.bindingDigest!,
          resultDigest: run.result!.digest,
          taskIncarnation: run.taskIncarnation,
          repository: execution.repository,
          repositoryId: execution.repositoryId,
          failedRun: Number(run.intent.event.fields['run.id']),
          failedSha: run.intent.event.fields['run.head_sha'],
          episode: Number(run.intent.event.fields['run.id']),
          attempt: `${run.intent.event.fields['run.id']}-${run.intent.event.fields['run.run_attempt']}`,
          baseSha: run.source!.baseSha,
          baseTreeSha: run.source!.baseTreeSha,
          expectedTreeSha: run.result!.expectedTreeSha,
          files: run.result!.files,
          completedAt,
          appId: publisher.appId,
          installationId: publisher.installationId,
          reviewId: run.review!.id,
          grantId,
        },
        lease,
        {
          ...this.options.publisher,
          resolveAppPrivateKey: async () => {
            await assertCurrent();
            const privateKey = await materializeRepairCredential(
              publisher.privateKeyAuth,
              { assertCurrent },
            );
            await assertCurrent();
            return { privateKey, assertCurrent };
          },
        },
      );
    } finally {
      operationActive = false;
      if (this.publishing.get(runId)?.id === operationId)
        this.publishing.delete(runId);
      resolveDone();
    }
  }
  async followup(runId: string, rationale: string, operator: RepairOperator) {
    await operator.assertCurrent();
    const run = this.get(runId);
    if (
      run.phase !== 'indeterminate' ||
      !rationale.trim() ||
      rationale.length > 4096
    )
      throw new Error('repair-followup-conflict');
    await this.store.change(runId, run.revision, async (r) => {
      await operator.assertCurrent();
      return {
        ...r,
        followup: {
          rationale,
          operatorId: operator.id,
          at: new Date().toISOString(),
        },
      };
    });
    return {
      outcome: 'followup-recorded',
      publicationEffects: 'unverified',
      replay: 'refused',
    };
  }
  async cancel(runId: string, operator: RepairOperator) {
    await operator.assertCurrent();
    const run = this.get(runId);
    if (run.phase === 'publishing' || run.phase === 'indeterminate') {
      await this.store.change(runId, run.revision, async (r) => {
        await operator.assertCurrent();
        return {
          ...r,
          grant: r.grant ? { ...r.grant, revokedAt: Date.now() } : undefined,
          reasonCode: r.reasonCode ?? 'publication-cancellation-requested',
        };
      });
      await this.publishing.get(runId)?.done;
      return repairProjection(this.get(runId));
    }
    const active = this.active.get(runId);
    if (active) {
      active.stoppedByPerson = true;
      active.controller.abort();
      await active.promise;
    } else if (['planned', 'executing', 'publishing'].includes(run.phase))
      await this.recover(run);
    else if (!['published', 'rejected', 'canceled'].includes(run.phase))
      await this.store.change(runId, run.revision, async (r) => {
        await operator.assertCurrent();
        return {
          ...r,
          phase: 'canceled',
          grant: r.grant ? { ...r.grant, revokedAt: Date.now() } : undefined,
        };
      });
  }
  async resolve(runId: string, rationale: string, operator: RepairOperator) {
    await operator.assertCurrent();
    const run = this.get(runId);
    if (
      run.phase !== 'indeterminate' ||
      this.active.has(runId) ||
      this.publishing.has(runId) ||
      !rationale.trim() ||
      rationale.length > 4096
    )
      throw new Error('repair-resolution-conflict');
    const owner = run.publicationAttempt ?? {
      owner: run.owner,
      ownerId: run.ownerId,
    };
    if (owner.ownerId !== this.ownerId) {
      const observed = await probeExactProcessIdentityAsync(owner.owner.pid);
      if (
        observed.state === 'unavailable' ||
        (observed.state === 'exact' &&
          observed.identity.start === owner.owner.start)
      )
        throw new Error('repair-owner-not-settled');
    }
    await (this.options.observeWorker ?? observeRepairWorker)(
      this.identity(run),
    );
    await this.store.change(runId, run.revision, async (r) => {
      await operator.assertCurrent();
      return {
        ...r,
        followup: {
          rationale,
          operatorId: operator.id,
          at: new Date().toISOString(),
        },
        grant: r.grant ? { ...r.grant, revokedAt: Date.now() } : undefined,
      };
    });
    await operator.assertCurrent();
    this.options
      .ledger()
      .updateIntent(
        run.intent.intentId,
        { state: 'failed', reason: 'isolated_repair_operator_resolved' },
        Date.now(),
      );
    const released = this.get(runId);
    await this.store.change(runId, released.revision, async (r) => {
      await operator.assertCurrent();
      return { ...r, admissionReleasedAt: new Date().toISOString() };
    });
    return {
      outcome: 'admission-released',
      publicationEffects: 'unverified',
      replay: 'refused',
    };
  }
  async archive(runId: string, operator: RepairOperator) {
    const run = this.get(runId);
    if (
      run.phase === 'indeterminate' &&
      this.options.ledger().readIntent(run.intent.intentId)?.state !== 'failed'
    )
      throw new Error('repair-admission-still-held');
    await operator.assertCurrent();
    await (this.options.observeWorker ?? observeRepairWorker)(
      this.identity(run),
    );
    await this.store.archive(runId, operator);
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const { controller } of this.active.values()) controller.abort();
    await Promise.allSettled([
      ...[...this.active.values()].map((entry) => entry.promise),
      ...[...this.publishing.values()].map((entry) => entry.done),
    ]);
  }
}
