/**
 * Reads a Project's Open Factory declaration on request
 * (`@kontourai/station-contracts/project-open-factory`).
 *
 * The checkout root comes from the caller, already verified by the Project
 * resolver. Station resolves its real path, checks for `factory.yaml` without
 * following a link, and hands the directory to the published Flow Agents
 * inspector, which reads only the files the spec's layout names, refuses
 * links, special files and paths outside the root, and runs, fetches and
 * writes nothing. Checkout metadata is read separately through
 * {@link readProjectRepository}, the confined read the coding routes use.
 *
 * Nothing is cached: each request reads the files again. Concurrent requests
 * for the same root share one read.
 */
import { hash } from 'node:crypto';
import { lstat, realpath, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type {
  inspectOpenFactoryProject,
  OpenFactoryAutomation,
  OpenFactoryBlueprintScope,
  OpenFactoryCapabilities,
  OpenFactoryEffective,
  OpenFactoryExecution,
  OpenFactoryHookSource,
  OpenFactoryInspection,
  OpenFactoryInventory,
  OpenFactoryMcpServer,
  OpenFactoryModelSelection,
  OpenFactoryRepositoryRef,
} from '@kontourai/flow-agents/open-factory-inspection';
import {
  PROJECT_OPEN_FACTORY_MAX_DIAGNOSTICS,
  PROJECT_OPEN_FACTORY_MAX_STAGES,
  PROJECT_OPEN_FACTORY_TEXT_MAX_CHARS,
  PROJECT_OPEN_FACTORY_VERSION,
  type ProjectOpenFactoryExecution,
  type ProjectOpenFactoryHook,
  type ProjectOpenFactoryInventory,
  type ProjectOpenFactoryMcpServer,
  type ProjectOpenFactoryModelSelection,
  type ProjectOpenFactoryRepository,
  type ProjectOpenFactoryScope,
  type ProjectOpenFactorySetting,
  type ProjectOpenFactorySource,
  type ProjectOpenFactoryView,
} from '@kontourai/station-contracts/project-open-factory';
import { execGit } from '../../utils/git-exec.js';
import { createLogger } from '../../utils/logger.js';
import {
  readProjectRepository,
  repositoryHasHeadCommit,
} from './git-read-repository.js';

const logger = createLogger({ name: 'project-open-factory' });

/** Each git call is a local read; this only bounds a wedged mount. */
const GIT_TIMEOUT_MS = 5_000;
/**
 * A whole read, file system included: a wedged mount can hold a `realpath`
 * or a read that no git timeout bounds.
 */
const READ_DEADLINE_MS = 20_000;
/** The layout paths the inspector reads, relative to the Factory root. */
const FACTORY_LAYOUT = [
  'factory.yaml',
  'workers',
  'skills',
  'automations',
  'runners',
  'webhooks',
  'scorers',
  'benchmarks',
] as const;

/** The inspector could not answer: a damaged install, or a read past its deadline. */
export class ProjectOpenFactoryUnavailableError extends Error {
  constructor(readonly reason: 'inspector-failed' | 'timed-out') {
    super(
      reason === 'timed-out'
        ? 'Reading the Factory took too long.'
        : 'Open Factory inspection is unavailable on this Station.',
    );
    this.name = 'ProjectOpenFactoryUnavailableError';
  }
}

type Inspect = typeof inspectOpenFactoryProject;
type ReadSource = (
  root: string,
  inspectedFiles: readonly string[],
) => Promise<ProjectOpenFactorySource>;

export interface ProjectOpenFactoryReader {
  /** `root`: the Project's verified checkout root, or `undefined` when it has none. */
  read(
    projectId: string,
    root: string | undefined,
  ): Promise<ProjectOpenFactoryView>;
}

export function createProjectOpenFactoryReader(
  options: {
    inspect?: Inspect;
    readSource?: ReadSource;
    now?: () => Date;
    deadlineMs?: number;
  } = {},
): ProjectOpenFactoryReader {
  const inspect: Inspect =
    options.inspect ??
    (async (root, settings) => {
      const inspector = await import(
        '@kontourai/flow-agents/open-factory-inspection'
      );
      return inspector.inspectOpenFactoryProject(root, settings);
    });
  const readSource = options.readSource ?? readFactorySource;
  const now = options.now ?? (() => new Date());
  const deadlineMs = options.deadlineMs ?? READ_DEADLINE_MS;
  const running = new Map<string, Promise<Observed>>();

  const observe = async (root: string): Promise<Observed> => {
    const checkedAt = now().toISOString();
    const realRoot = await resolveFactoryCheckoutRoot(root);
    if (!realRoot) return { state: 'absent', reason: 'no-checkout', checkedAt };
    if (!(await factoryFilePresent(realRoot)))
      return { state: 'absent', reason: 'no-factory', checkedAt };
    let inspection: OpenFactoryInspection;
    try {
      inspection = await inspect(realRoot, {
        limits: {
          maxDiagnostics: PROJECT_OPEN_FACTORY_MAX_DIAGNOSTICS,
          maxStages: PROJECT_OPEN_FACTORY_MAX_STAGES,
        },
      });
    } catch {
      // The inspector resolves for any project content; a rejection is a
      // damaged install or a caller error, never the author's doing.
      logger.error('Open Factory inspection failed');
      throw new ProjectOpenFactoryUnavailableError('inspector-failed');
    }
    const source = await readSource(realRoot, inspectedFiles(inspection));
    return { state: 'inspected', inspection, source, checkedAt };
  };

  return {
    async read(projectId, root) {
      const base = {
        version: PROJECT_OPEN_FACTORY_VERSION,
        projectId,
      } as const;
      if (!root?.trim())
        return {
          ...base,
          state: 'absent',
          reason: 'no-checkout',
          checkedAt: now().toISOString(),
        };
      let pending = running.get(root);
      if (!pending) {
        const started = observe(root);
        // Timing out cannot cancel a filesystem read. Share the deadline
        // and keep refusing retries until the underlying operation settles.
        let timer: ReturnType<typeof setTimeout> | undefined;
        pending = Promise.race([
          started,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new ProjectOpenFactoryUnavailableError('timed-out'));
            }, deadlineMs);
          }),
        ]);
        running.set(root, pending);
        const finish = () => {
          clearTimeout(timer);
          running.delete(root);
        };
        void started.then(finish, finish);
      }
      const observed = await pending;
      if (observed.state === 'absent') return { ...base, ...observed };
      return projectOpenFactoryView(
        projectId,
        observed.inspection,
        observed.source,
        observed.checkedAt,
      );
    },
  };
}

type Observed =
  | { state: 'absent'; reason: 'no-checkout' | 'no-factory'; checkedAt: string }
  | {
      state: 'inspected';
      inspection: OpenFactoryInspection;
      source: ProjectOpenFactorySource;
      checkedAt: string;
    };

const missing = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/** The root's real path when it is a directory; `undefined` when it is not there. */
export async function resolveFactoryCheckoutRoot(
  root: string,
): Promise<string | undefined> {
  try {
    const real = await realpath(root);
    return (await stat(real)).isDirectory() ? real : undefined;
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

/**
 * Whether anything is named `factory.yaml` at the root, without following a
 * link. A link or a special file there is still inspected, so the inspector
 * reports it as refused rather than Station calling it absent.
 */
async function factoryFilePresent(root: string): Promise<boolean> {
  try {
    await lstat(join(root, 'factory.yaml'));
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

/** Layout paths plus the stage prompt files the blueprint referenced. */
function inspectedFiles(inspection: OpenFactoryInspection): string[] {
  const files = new Set<string>(FACTORY_LAYOUT);
  const visit = (scope: OpenFactoryBlueprintScope | null) => {
    for (const stage of scope?.stages ?? []) {
      if (stage.prompt?.source === 'file') files.add(stage.prompt.file);
      visit(stage.scope);
    }
  };
  visit(inspection.inventory?.blueprint?.root ?? null);
  return [...files];
}

/**
 * HEAD of the checkout, and whether the inspected files differ from it, from
 * a snapshot of the repository (`readProjectRepository`). Local refs only.
 */
export async function currentFactorySource(
  root: string,
  inspection: OpenFactoryInspection,
) {
  return readFactorySource(root, inspectedFiles(inspection));
}

async function readFactorySource(
  root: string,
  files: readonly string[],
): Promise<ProjectOpenFactorySource> {
  try {
    const outcome = await readProjectRepository(
      root,
      root,
      { timeoutMs: GIT_TIMEOUT_MS },
      async (repository) => {
        const options = { cwd: repository.top, timeout: GIT_TIMEOUT_MS };
        const commit = (await repositoryHasHeadCommit(
          repository,
          GIT_TIMEOUT_MS,
        ))
          ? (
              await execGit(
                [
                  ...repository.repoArgs,
                  'rev-parse',
                  '--verify',
                  'HEAD^{commit}',
                ],
                options,
              )
            ).stdout.trim()
          : null;
        const prefix = relative(repository.top, root).split(sep).join('/');
        const status = await execGit(
          [
            ...repository.repoArgs,
            'status',
            '--porcelain=v1',
            '-z',
            '--untracked-files=all',
            '--ignore-submodules=all',
            '--no-renames',
            '--',
            ...files.map(
              (file) => `:(literal)${prefix ? `${prefix}/${file}` : file}`,
            ),
          ],
          { ...options, maxBuffer: 1024 * 1024 },
        );
        return { commit, changed: status.stdout.length > 0 };
      },
    );
    if (outcome.ok) return { kind: 'git', ...outcome.value };
    return outcome.state === 'not-a-repository'
      ? { kind: 'not-a-repository' }
      : { kind: 'unknown' };
  } catch {
    logger.warn('Could not read the commit of a Project Factory');
    return { kind: 'unknown' };
  }
}

/** Verbatim text, cut to the contract's bound. */
function clip(text: string): string;
function clip(text: string | null): string | null;
function clip(text: string | null): string | null {
  if (text === null) return null;
  const chars = Array.from(text);
  return chars.length > PROJECT_OPEN_FACTORY_TEXT_MAX_CHARS
    ? `${chars.slice(0, PROJECT_OPEN_FACTORY_TEXT_MAX_CHARS - 1).join('')}…`
    : text;
}

function setting<T, U>(
  effective: OpenFactoryEffective<T>,
  map: (value: T) => U,
): ProjectOpenFactorySetting<U> {
  return effective.resolved
    ? { resolved: true, value: map(effective.value) }
    : { resolved: false, reason: clip(effective.reason) };
}

const repository = (
  value: OpenFactoryRepositoryRef,
): ProjectOpenFactoryRepository => ({
  owner: value.owner,
  name: value.name,
  codeForge: value.codeForge,
});

const mcpServer = (
  value: OpenFactoryMcpServer,
): ProjectOpenFactoryMcpServer => ({
  name: value.name,
  transport: value.transport,
  command: clip(value.command),
  args: value.args.map((arg) => clip(arg)),
  url: value.url,
  envNames: [...value.envNames],
  headerNames: [...value.headerNames],
});

const hook = (
  value: Omit<OpenFactoryHookSource, 'origin'>,
  origin: ProjectOpenFactoryHook['origin'],
): ProjectOpenFactoryHook => ({
  format: value.format,
  path: value.path,
  repository: value.repository ? repository(value.repository) : null,
  origin,
});

function selection(
  value: OpenFactoryModelSelection,
): ProjectOpenFactoryModelSelection {
  return value.kind === 'model'
    ? { kind: 'model', model: value.model }
    : {
        kind: 'harness',
        type: value.type,
        model: value.model,
        reasoningLevel: value.reasoningLevel,
        authSecret: value.auth?.secretName ?? null,
        mixesHarnessTypes: value.mixesHarnessTypes,
      };
}

function execution(value: OpenFactoryExecution): ProjectOpenFactoryExecution {
  return {
    selection: setting(value.selection, selection),
    runner: setting(value.runner, (runner) => runner),
    secrets: setting(value.secrets, (secrets) => [...secrets]),
    mcpServers: setting(value.mcpServers, (servers) => servers.map(mcpServer)),
    requiredRepos: setting(value.requiredRepos, (repos) =>
      repos.map(repository),
    ),
    networkPolicy: setting(value.networkPolicy, (policy) => ({
      mode: policy.mode,
      allowedHosts: [...policy.allowedHosts],
      deniedHosts: [...policy.deniedHosts],
    })),
    hooks: value.hooks.map((entry) => hook(entry, entry.origin)),
  };
}

function scope(value: OpenFactoryBlueprintScope): ProjectOpenFactoryScope {
  const reachable = new Set(value.reachable);
  return {
    path: [...value.path],
    worker: value.worker,
    entry: value.entry.map((edge) => ({
      target: edge.target,
      when: clip(edge.when),
    })),
    stages: value.stages.map((stage) => ({
      name: stage.name,
      displayName: stage.displayName,
      description: clip(stage.description),
      kind: stage.kind,
      worker: stage.worker,
      execution: stage.execution,
      inputs: clip(stage.inputs),
      outputs: clip(stage.outputs),
      prompt:
        stage.prompt === null
          ? null
          : stage.prompt.source === 'inline'
            ? { source: 'inline', text: clip(stage.prompt.text) }
            : { source: 'file', file: stage.prompt.file },
      gates: stage.gates.map((gate) => ({
        name: gate.name,
        when: clip(gate.when),
        prompt: clip(gate.prompt),
        outputs: clip(gate.outputs),
      })),
      edges: stage.edges.map((edge) => ({
        target: edge.target,
        when: clip(edge.when),
      })),
      reachable: reachable.has(stage.name),
      scope: stage.scope ? scope(stage.scope) : null,
      importReference: stage.import?.reference ?? null,
    })),
    endReachable: value.endReachable,
  };
}

function automationTarget(
  target: OpenFactoryAutomation['target'],
): ProjectOpenFactoryInventory['automations'][number]['target'] {
  return target.kind === 'worker'
    ? { kind: 'worker', worker: target.worker, defaulted: target.defaulted }
    : { kind: 'stage', stage: target.stage };
}

function capabilities(
  value: OpenFactoryCapabilities,
): ProjectOpenFactoryInventory['capabilities'] {
  return {
    repositories: value.repositories.map((entry) => ({
      ...repository(entry),
      deferred: entry.deferred,
      requiredBy: [...entry.requiredBy],
    })),
    secrets: value.secrets.map((entry) => ({
      name: entry.name,
      requestedBy: [...entry.requestedBy],
    })),
    mcpServers: value.mcpServers.map((entry) => ({
      ...mcpServer(entry),
      declaredBy: entry.declaredBy,
    })),
    hooks: value.hooks.map((entry) => ({
      ...hook(entry, null),
      declaredBy: entry.declaredBy,
    })),
    networkPolicies: value.networkPolicies.map((entry) => ({
      mode: entry.mode,
      allowedHosts: [...entry.allowedHosts],
      deniedHosts: [...entry.deniedHosts],
      declaredBy: entry.declaredBy,
    })),
    cloudProviders: {
      gcp: value.cloudProviders.gcp ? { ...value.cloudProviders.gcp } : null,
      aws: value.cloudProviders.aws ? { ...value.cloudProviders.aws } : null,
    },
    integrations: [...value.integrations],
    computerUseRunners: [...value.computerUseRunners],
    inboundWebhooks: [...value.inboundWebhooks],
  };
}

function inventory(value: OpenFactoryInventory): ProjectOpenFactoryInventory {
  return {
    factory: {
      name: value.factory.name,
      description: clip(value.factory.description),
      codeForges: [...value.factory.codeForges],
    },
    workers: value.workers.map((worker) => ({
      name: worker.name,
      file: worker.file,
      description: clip(worker.description),
      extends: worker.extends,
      role: setting(worker.role, (role) => role),
      spawnableBy: setting(worker.spawnableBy, (spawnable) => ({
        mode: spawnable.mode,
        workers: [...spawnable.workers],
      })),
      execution: execution(worker.execution),
      skills: worker.skills.map((skill) => ({
        name: skill.name,
        file: skill.file,
        scope: skill.scope,
        worker: skill.worker,
        description: clip(skill.description),
        shadows: skill.shadows,
      })),
      prompt: {
        sha256: worker.body.sha256,
        bytes: worker.body.bytes,
        role: worker.body.role,
      },
    })),
    skills: value.skills.map((skill) => ({
      name: skill.name,
      file: skill.file,
      scope: skill.scope,
      worker: skill.worker,
      description: clip(skill.description),
    })),
    blueprint: value.blueprint
      ? {
          source: value.blueprint.source,
          importReference: value.blueprint.import?.reference ?? null,
          root: value.blueprint.root ? scope(value.blueprint.root) : null,
          handoffs: value.blueprint.handoffs.map((handoff) => ({
            stage: handoff.stage,
            scopePath: [...handoff.scopePath],
            from: handoff.from,
            to: handoff.to,
            inputs: clip(handoff.inputs),
            outputs: clip(handoff.outputs),
          })),
          hasUnresolvedImports: value.blueprint.hasUnresolvedImports,
        }
      : null,
    automations: value.automations.map((automation) => ({
      name: automation.name,
      file: automation.file,
      displayName: automation.displayName,
      enabled: automation.enabled,
      target: automationTarget(automation.target),
      triggers: automation.triggers.map((trigger) => ({
        provider: trigger.provider,
        event: trigger.event,
        filter:
          trigger.filter === null ? null : clip(JSON.stringify(trigger.filter)),
        schedule: trigger.schedule
          ? { name: trigger.schedule.name, cron: trigger.schedule.cron }
          : null,
      })),
      execution: automation.execution ? execution(automation.execution) : null,
    })),
    runners: value.runners.map((runner) => ({
      name: runner.name,
      file: runner.file,
      description: clip(runner.description),
      os: runner.os,
      arch: runner.arch,
      dockerImage: runner.dockerImage,
      registryCredentialSecretName: runner.registryCredentialSecretName,
      macVersion: runner.macVersion,
      instanceShape: runner.instanceShape ? { ...runner.instanceShape } : null,
      computerUse: runner.computerUse,
      setupCommands: runner.setupCommands.flatMap((command) =>
        command === null ? [] : [clip(command)],
      ),
    })),
    webhooks: value.webhooks.map((webhook) => ({
      name: webhook.name,
      file: webhook.file,
      authMode: webhook.authMode,
      secretName: webhook.secretName,
      enabled: webhook.enabled,
    })),
    scorers: value.scorers.map((scorer) => ({
      name: scorer.name,
      file: scorer.file,
      description: clip(scorer.description),
      target:
        scorer.target.kind === 'workers'
          ? { kind: 'workers', workers: [...scorer.target.workers] }
          : scorer.target.kind === 'stages'
            ? { kind: 'stages', stages: [...scorer.target.stages] }
            : { kind: 'task' },
      labels: scorer.labels.map((label) => ({
        value: label.value,
        passing: label.passing,
      })),
      passingScore: scorer.passingScore,
      samplingRate: scorer.samplingRate,
      model: setting(scorer.model, (model) => model),
    })),
    benchmarks: value.benchmarks.map((suite) => ({
      name: suite.name,
      file: suite.file,
      description: clip(suite.description),
      target:
        suite.target.kind === 'worker'
          ? { kind: 'worker', worker: suite.target.worker }
          : suite.target.kind === 'stage'
            ? { kind: 'stage', stage: suite.target.stage }
            : { kind: 'task' },
      configurations: suite.configurations.map(
        (configuration) => configuration.name,
      ),
      tasks: suite.tasks.length,
    })),
    capabilities: capabilities(value.capabilities),
    rejectedFiles: value.rejectedFiles.map((entry) => ({
      file: entry.file,
      kind: entry.kind,
    })),
  };
}

/** Station's view of one inspection. */
function projectOpenFactoryView(
  projectId: string,
  inspection: OpenFactoryInspection,
  source: ProjectOpenFactorySource,
  checkedAt: string,
): ProjectOpenFactoryView {
  return {
    version: PROJECT_OPEN_FACTORY_VERSION,
    projectId,
    checkedAt,
    state: 'inspected',
    status: inspection.status,
    executionApproval: 'not-granted',
    spec: {
      declaredVersion: inspection.spec.declaredVersion,
      supportedVersion: inspection.spec.supportedVersion,
      revision: inspection.spec.pin.revision,
      specUrl: inspection.spec.pin.specUrl,
    },
    source,
    digest: hash('sha256', JSON.stringify(inspection)),
    summary: {
      errors: inspection.summary.errors,
      warnings: inspection.summary.warnings,
      byCategory: { ...inspection.summary.byCategory },
      droppedDiagnostics: inspection.summary.droppedDiagnostics,
      filesRead: inspection.summary.filesRead,
      bytesRead: inspection.summary.bytesRead,
    },
    diagnostics: inspection.diagnostics.map((diagnostic) => ({
      severity: diagnostic.severity,
      category: diagnostic.category,
      code: diagnostic.code,
      message: clip(diagnostic.message),
      hint: clip(diagnostic.hint),
      file: diagnostic.file ?? null,
      pointer: diagnostic.pointer ?? null,
      line: diagnostic.line ?? null,
      column: diagnostic.column ?? null,
      rule: diagnostic.rule ?? null,
    })),
    inventory: inspection.inventory ? inventory(inspection.inventory) : null,
  };
}
