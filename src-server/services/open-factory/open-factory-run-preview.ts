/** Resolve the selected Git objects and plan them before granting access or moving a run. */
import {
  OPEN_FACTORY_SPEC_PIN,
  type OpenFactoryHostCapabilities,
  type OpenFactoryPlan,
  type OpenFactoryPlanResult,
  planOpenFactoryFiles,
} from '@kontourai/flow-agents/open-factory-plan';
import {
  OPEN_FACTORY_RUN_PREVIEW_FORMAT,
  type OpenFactoryChangeView,
  type OpenFactoryDefinitionView,
  type OpenFactoryGateBinding,
  type OpenFactoryRequiredGrant,
  type OpenFactoryRunDiagnostic,
  type OpenFactoryRunPreview,
  type OpenFactoryRunPreviewRequest,
} from '@kontourai/station-contracts/open-factory-run';
import {
  currentFactorySource,
  resolveFactoryCheckoutRoot,
} from '../projects/project-open-factory.js';
import { githubRepositoryFromRemote } from '../remote-task-engines/repository.js';
import {
  LOCAL_HOST,
  type LocalAgentBinding,
  type LocalAgentResolver,
} from './open-factory-agent-host.js';
import { gatePolicyDiagnostics } from './open-factory-gate-policy.js';
import {
  type OpenFactoryChangeFacts,
  type OpenFactoryGitReader,
  type OpenFactoryGitSnapshot,
  OpenFactorySnapshotError,
} from './open-factory-git-snapshot.js';
import {
  digestOfValue,
  OPEN_FACTORY_HOST_NAME,
  OPEN_FACTORY_HOST_VERSION,
  planView,
  READ_ONLY_REVIEW_HOST,
  readOnlyHostCapabilities,
  sha256Digest,
  stageHostSubsetDiagnostics,
} from './open-factory-review-host.js';
import { refusal } from './open-factory-run-refusal.js';
import type {
  OpenFactoryRunActor,
  OpenFactoryTaskPort,
} from './open-factory-run-service.js';
import { taskBrief } from './open-factory-task-policy.js';

export interface OpenFactoryProjectPort {
  /** The Project by id with its checkout folder, read now. */
  find(
    projectId: string,
  ):
    | { id: string; slug: string; name: string; checkoutRoot?: string }
    | undefined;
}

type GateBindings = Record<string, Record<string, OpenFactoryGateBinding>>;

/** A preview request with every revision resolved to a commit id. */
export interface BoundRequest {
  local?: OpenFactoryRunPreviewRequest['local'];
  projectId: string;
  revision: string;
  change: { base: string; head: string } | null;
  mapping: { workers: Record<string, string> };
  gates: GateBindings;
}

/** Everything a preview computed, kept server-side for grant and launch. */
interface Evaluation {
  binding?: LocalAgentBinding;
  subject?: ReturnType<typeof taskBrief>;
  files?: ReadonlyMap<string, Uint8Array>;
  checkoutRoot: string;
  checkoutDigest: string;
  preview: OpenFactoryRunPreview;
  bound: BoundRequest;
  plan: OpenFactoryPlan | null;
  change: OpenFactoryChangeView | null;
}

function promptFileReferences(result: OpenFactoryPlanResult): string[] {
  const found = new Set<string>();
  type Blueprint = NonNullable<
    OpenFactoryPlanResult['inspection']['inventory']
  >['blueprint'];
  type Scope = NonNullable<NonNullable<Blueprint>['root']>;
  const visit = (scope: Scope | null) => {
    for (const stage of scope?.stages ?? []) {
      if (stage.prompt?.source === 'file') found.add(stage.prompt.file);
      visit(stage.scope as Scope | null);
    }
  };
  visit(result.inspection.inventory?.blueprint?.root ?? null);
  return [...found];
}

function changeView(facts: OpenFactoryChangeFacts): OpenFactoryChangeView {
  const body = {
    base: facts.base,
    head: facts.head,
    totalPaths: facts.totalPaths,
    truncated: facts.truncated,
    paths: facts.paths.map((path) => ({ ...path })),
  };
  return { ...body, digest: digestOfValue(body) };
}

export async function evaluateFactoryRun(
  deps: {
    projects: OpenFactoryProjectPort;
    git: OpenFactoryGitReader;
    resolveAgent?: LocalAgentResolver;
    tasks: OpenFactoryTaskPort;
  },
  request: OpenFactoryRunPreviewRequest,
  actor?: Pick<OpenFactoryRunActor, 'mayUseTask'>,
): Promise<Evaluation> {
  const project = deps.projects.find(request.projectId);
  if (!project)
    refusal('open_factory_project_not_found', 'Project not found.', 404);
  const configuredRoot = project.checkoutRoot;
  // The hardened status reader requires a physical Project root. Bind that
  // same directory to every local Git read and the grant, including on macOS
  // where /var and /tmp are aliases. Rehearsals keep their original binding.
  const root =
    configuredRoot && request.local
      ? await resolveFactoryCheckoutRoot(configuredRoot)
      : configuredRoot;
  if (!root || !configuredRoot)
    refusal(
      'open_factory_checkout_unavailable',
      'The Project has no local checkout folder.',
      409,
    );
  const git = deps.git;
  const diagnostics: OpenFactoryRunDiagnostic[] = [];
  let commit: string;
  let change: OpenFactoryChangeView | null = null;
  let bound: BoundRequest;
  try {
    commit = await git.resolveCommit(root, request.revision ?? 'HEAD');
    const resolvedChange = request.change
      ? {
          base: await git.resolveCommit(root, request.change.base),
          head: await git.resolveCommit(root, request.change.head),
        }
      : null;
    bound = {
      projectId: project.id,
      ...(request.local ? { local: structuredClone(request.local) } : {}),
      revision: commit,
      change: resolvedChange,
      mapping: { workers: { ...request.mapping.workers } },
      gates: structuredClone(request.gates),
    };
    if (resolvedChange)
      change = changeView(
        await git.readChangeFacts(
          root,
          resolvedChange.base,
          resolvedChange.head,
        ),
      );
  } catch (error) {
    if (error instanceof OpenFactorySnapshotError)
      error.code === 'revision-unresolved'
        ? refusal('open_factory_invalid_request', error.message, 400)
        : refusal('open_factory_checkout_unavailable', error.message, 409);
    throw error;
  }
  let snapshot: OpenFactoryGitSnapshot | null = null;
  try {
    snapshot = await git.readSnapshot(root, commit);
  } catch (error) {
    if (!(error instanceof OpenFactorySnapshotError)) throw error;
    if (error.code === 'checkout-unavailable')
      refusal('open_factory_checkout_unavailable', error.message, 409);
    diagnostics.push({
      source: 'station',
      category: 'refused',
      code: `snapshot.${error.code}`,
      message: error.message,
      hint: 'Station reads only regular UTF-8 files from Git objects at the bound commit.',
      ...(error.path ? { file: error.path } : {}),
    });
  }
  const origin = githubRepositoryFromRemote(
    (await git.readOriginUrl(root)) ?? '',
  );
  const capabilities = readOnlyHostCapabilities({
    repositories: origin ? [origin] : [],
  });
  let result: OpenFactoryPlanResult | null = null;
  if (snapshot) {
    result = await planFactory(snapshot, capabilities, bound);
    const promptFiles = promptFileReferences(result).filter(
      (path) => !snapshot?.files.has(path),
    );
    if (promptFiles.length > 0) {
      try {
        snapshot = await git.readExtraFiles(root, snapshot, promptFiles);
        result = await planFactory(snapshot, capabilities, bound);
      } catch (error) {
        if (!(error instanceof OpenFactorySnapshotError)) throw error;
        diagnostics.push({
          source: 'station',
          category: 'refused',
          code: `snapshot.${error.code}`,
          message: error.message,
          hint: 'Stage prompt files must be regular UTF-8 files inside the Factory root.',
          ...(error.path ? { file: error.path } : {}),
        });
      }
    }
  }
  const plan = result?.status === 'planned' ? result.plan : null;
  if (result) {
    for (const diagnostic of result.diagnostics)
      diagnostics.push({
        source: 'planner',
        category: diagnostic.category,
        code: diagnostic.code,
        message: diagnostic.message,
        hint: diagnostic.hint,
        ...(diagnostic.subject ? { subject: diagnostic.subject } : {}),
        ...(diagnostic.file ? { file: diagnostic.file } : {}),
        ...(diagnostic.pointer ? { pointer: diagnostic.pointer } : {}),
      });
    if (result.inspection.status !== 'complete')
      for (const diagnostic of result.inspection.diagnostics)
        if (diagnostic.severity === 'error')
          diagnostics.push({
            source: 'inspection',
            category: diagnostic.category,
            code: diagnostic.code,
            message: diagnostic.message,
            hint: diagnostic.hint,
            ...(diagnostic.file ? { file: diagnostic.file } : {}),
            ...(diagnostic.pointer ? { pointer: diagnostic.pointer } : {}),
          });
  }
  const host = bound.local ? LOCAL_HOST : READ_ONLY_REVIEW_HOST;
  let binding: LocalAgentBinding | undefined;
  let subject: ReturnType<typeof taskBrief> | undefined;
  if (plan && bound.local) {
    const problem = (code: string, message: string, hint: string) =>
      diagnostics.push({
        source: 'station',
        category: 'refused',
        code,
        message,
        hint,
      });
    const source =
      result && (await currentFactorySource(root, result.inspection));
    if (source?.kind !== 'git')
      problem(
        'local.source-unavailable',
        'Station could not safely verify this checkout.',
        'Check the local Git configuration and access to the checkout.',
      );
    else if (source.commit !== commit || source.changed)
      problem(
        'local.head',
        'Local execution requires the current commit and clean Factory files.',
        'Commit the definition and review HEAD again.',
      );
    const target = bound.local.subject;
    if (target) {
      const task = deps.tasks.readTask(target.taskId);
      if (!task || task.projectId !== project.slug || !actor?.mayUseTask(task))
        refusal(
          'open_factory_task_not_permitted',
          'Task access required.',
          403,
        );
      subject = taskBrief(task);
      const pauses = plan.stages.flatMap((stage) => stage.pauses);
      if (
        !pauses.length ||
        !pauses.every((pause) =>
          pause.answers?.includes(target.requiredAnswer),
        ) ||
        plan.unreachableStages.length
      )
        problem(
          'local.gate',
          'Every reachable gate needs the selected approval answer.',
          'Use a connected blueprint with at least one gate and the same approval answer at each gate.',
        );
    }
    binding = await deps.resolveAgent?.(project.slug, bound.local);
    if (!binding?.current())
      problem(
        'local.unavailable',
        'The Project agent or local model is unavailable.',
        'Choose a Project agent with an enabled default local Ollama connection and an installed model tag.',
      );
    if (
      plan.stages.length > 24 ||
      plan.workers.some(
        (worker) =>
          worker.selection.kind !== 'model' ||
          worker.selection.model !== 'auto' ||
          worker.requiredRepos.repositories.length > 0,
      )
    )
      problem(
        'local.unsupported',
        'Unsupported model, repository requirement or workflow size.',
        'Use up to 24 inline stages, model auto and no worker checkout requirement.',
      );
  }
  const local = binding
    ? {
        ...binding.receipt,
        ...(subject
          ? { taskDigest: digestOfValue(subject), taskTitle: subject.title }
          : {}),
      }
    : undefined;
  if (plan)
    diagnostics.push(
      ...gatePolicyDiagnostics(
        snapshot?.files.get('factory.yaml'),
        plan,
        bound.gates,
      ),
      ...stageHostSubsetDiagnostics(
        plan,
        bound.mapping.workers,
        bound.gates,
        host.id,
      ),
    );
  const ready =
    plan !== null && result?.status === 'planned' && diagnostics.length === 0;
  const files = snapshot
    ? [...snapshot.files.entries()]
        .map(([path, bytes]) => ({
          path,
          bytes: bytes.length,
          sha256: sha256Digest(bytes).slice('sha256:'.length),
        }))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    : [];
  const definition: OpenFactoryDefinitionView = {
    commit,
    root: snapshot?.root ?? '',
    factoryDigest: result?.factoryDigest ?? null,
    files,
    specVersion: OPEN_FACTORY_SPEC_PIN.specVersion,
    specRevision: OPEN_FACTORY_SPEC_PIN.revision,
    inspectionStatus: result?.inspection.status ?? 'refused',
  };
  const requiredGrants = plan ? grantsFor(project, plan, bound) : [];
  if (local)
    requiredGrants.push({
      kind: 'map-worker',
      subject: `agent:${local.agentId}`,
      text: `Use ${local.agentId} on ${local.modelId} from ${local.connectionId} (${local.modelDigest}). Send the worker, stage text, previous answers and change facts${subject ? ` and the title and description of Task ${subject.id} (${subject.title})` : ''} to this computer’s Ollama server. Software on this computer must be trusted.`,
    });
  const reviewDigest = ready
    ? digestOfValue({
        projectId: project.id,
        // Identical Git objects can be present in two local checkouts.
        // Bind the selected folder without exposing it in the public view.
        checkoutRoot: root,
        definition: {
          commit,
          root: definition.root,
          factoryDigest: definition.factoryDigest,
        },
        planDigest: result?.planDigest,
        change: change
          ? { base: change.base, head: change.head, digest: change.digest }
          : null,
        mapping: bound.mapping,
        ...(local ? { local } : {}),
        gates: bound.gates,
        stageHost: {
          id: host.id,
          version: host.version,
        },
        // Kinds and subjects, not display text: renaming the Project does
        // not change what was granted.
        requiredGrants: requiredGrants.map(({ kind, subject }) => ({
          kind,
          subject,
        })),
      })
    : null;
  const automations = result?.inspection.inventory?.automations ?? [];
  return {
    bound,
    checkoutRoot: configuredRoot,
    checkoutDigest: digestOfValue(root),
    binding,
    subject,
    files: snapshot?.files,
    plan,
    change,
    preview: {
      format: OPEN_FACTORY_RUN_PREVIEW_FORMAT,
      ...(local ? { local } : {}),
      approval: 'not-granted',
      status: ready ? 'ready' : 'blocked',
      project: { id: project.id, slug: project.slug, name: project.name },
      definition,
      change,
      host: {
        name: OPEN_FACTORY_HOST_NAME,
        version: OPEN_FACTORY_HOST_VERSION,
        stageHosts: [host],
        capabilities,
      },
      plan: plan ? planView(plan, bound.mapping.workers, bound.gates) : null,
      diagnostics,
      automationDrafts: automations.map((automation) => ({
        name: automation.name,
        file: automation.file,
        authoredEnabled: automation.enabled,
        triggers: automation.triggers.length,
        state: 'draft-not-created' as const,
      })),
      requiredGrants,
      planDigest: plan ? (result?.planDigest ?? null) : null,
      reviewDigest,
    },
  };
}

function planFactory(
  snapshot: OpenFactoryGitSnapshot,
  host: OpenFactoryHostCapabilities,
  bound: BoundRequest,
) {
  const gates: Record<string, Record<string, { answers: string[] }>> = {};
  for (const [stage, byGate] of Object.entries(bound.gates)) {
    gates[stage] = {};
    for (const [gate, binding] of Object.entries(byGate))
      (gates[stage] as Record<string, { answers: string[] }>)[gate] = {
        answers: [...binding.answers],
      };
  }
  return planOpenFactoryFiles(snapshot.files, {
    host,
    bindings: { gates },
    hostRevision: snapshot.commit,
  });
}

function grantsFor(
  project: { id: string; name: string },
  plan: OpenFactoryPlan,
  bound: BoundRequest,
): OpenFactoryRequiredGrant[] {
  return [
    {
      kind: 'read-checkout-objects',
      subject: `project:${project.id}@${bound.revision}`,
      text: `Read Git objects of ${project.name} at ${bound.revision}${bound.change ? ` and the change ${bound.change.base}..${bound.change.head}` : ''}. Only Git objects are read for this step.`,
    },
    ...plan.workers.map((worker) => ({
      kind: 'map-worker' as const,
      subject: `worker:${worker.name}`,
      text: bound.local
        ? `Run worker ${worker.name} with text-only local inference. No tools or credentials.`
        : `Run worker ${worker.name} on ${bound.mapping.workers[worker.name] ?? 'nothing'}: no model, no tools, no secrets, no network.`,
    })),
    ...plan.stages.flatMap((stage) =>
      stage.pauses.map((pause) => ({
        kind: 'human-gate' as const,
        subject: `stage:${stage.name}/gate:${pause.gate}`,
        text: `Stop at ${pause.gate} until the Station operator answers in person (${(pause.answers ?? []).join(', ')}).`,
      })),
    ),
    {
      kind: 'create-task',
      subject: `project:${project.id}`,
      text: `Create one Task in ${project.name} that records this run and follows its status.`,
    },
    {
      kind: 'network',
      subject: 'network',
      text: bound.local
        ? 'Only local Ollama inference. No model tools or external endpoints.'
        : 'No outbound network. The read-only host has no network code path.',
    },
  ];
}
