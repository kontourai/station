/**
 * #6584: Station's read-only review host for Open Factory stages, and the
 * capability declaration the planner checks a Factory against.
 *
 * The declaration is derived from what this implementation does, never from
 * what a provider says about itself:
 * - It runs no model and follows no prompt. A stage attempt produces a
 *   deterministic record of what the stage received (bound definition,
 *   prompt and worker digests, declared inputs, earlier outputs, human
 *   responses) and the change facts Station read before the run started.
 * - It makes no network call and starts no process: stage work only reads
 *   data the run already holds. The only Git reads happen before launch and
 *   on rechecks, through the hardened plumbing in open-factory-git-snapshot.
 * - It grants no tools, secrets, skills, hooks, runners or repositories.
 *
 * So `network.denyAll` is true because nothing here can reach a network,
 * not because a sandbox claims to block it. Provider Agents are not
 * declared: Station cannot enforce `networkPolicy`, read-only access or
 * "no tools" on them, and an undeclared capability fails planning.
 */
import { hash } from 'node:crypto';
import {
  canonicalJson,
  OPEN_FACTORY_HOST_CAPABILITIES_FORMAT,
  type OpenFactoryHostCapabilities,
  type OpenFactoryPlan,
  type OpenFactoryPlannedStage,
  type OpenFactoryPlannedWorker,
  type OpenFactoryRunState,
} from '@kontourai/flow-agents/open-factory-plan';
import {
  OPEN_FACTORY_READ_ONLY_REVIEW_ENGINE,
  OPEN_FACTORY_STAGE_OUTPUT_FORMAT,
  type OpenFactoryGateBinding,
  type OpenFactoryPlanView,
  type OpenFactoryRunDiagnostic,
  type OpenFactoryStageHostView,
  type OpenFactoryStageOutput,
} from '@kontourai/station-contracts/open-factory-run';

export const OPEN_FACTORY_HOST_NAME = 'station';
/**
 * The version of this capability declaration and stage host. Bump it when
 * what the host does changes; every bound plan then needs a new review.
 */
export const OPEN_FACTORY_HOST_VERSION = 'open-factory-host/1';
export const READ_ONLY_REVIEW_HOST_VERSION = '1';

export const READ_ONLY_REVIEW_HOST: OpenFactoryStageHostView = Object.freeze({
  id: OPEN_FACTORY_READ_ONLY_REVIEW_ENGINE,
  version: READ_ONLY_REVIEW_HOST_VERSION,
  label: 'Station read-only review host',
  runsModel: false as const,
  guarantees: Object.freeze({
    network: 'none' as const,
    filesystem: 'git-objects-read-only' as const,
    executesRepositoryCode: false as const,
    tools: 'none' as const,
  }),
  limitations: Object.freeze([
    'Runs no model and does not follow stage prompts; it records inputs and Git change facts.',
    'Reads Git objects at bound commits only; never the working tree, a script or a network.',
    'Supports one worker, inline stages, unconditional routes and closed-vocabulary human gates.',
  ]),
});

/** Models the read-only host accepts: `auto` lets the host choose, and it chooses no model. */
const ACCEPTED_MODELS = Object.freeze(['auto']);

export function sha256Digest(value: string | Uint8Array): string {
  return `sha256:${hash('sha256', value)}`;
}

export function digestOfValue(value: unknown): string {
  return sha256Digest(canonicalJson(value));
}

/** What this Station declares it can enforce for a Project's checkout. */
export function readOnlyHostCapabilities(input: {
  repositories: ReadonlyArray<{ owner: string; name: string }>;
}): OpenFactoryHostCapabilities {
  return {
    format: OPEN_FACTORY_HOST_CAPABILITIES_FORMAT,
    host: { name: OPEN_FACTORY_HOST_NAME, version: OPEN_FACTORY_HOST_VERSION },
    execution: { inline: true, childRun: false },
    humanPause: true,
    agents: [
      {
        harness: null,
        models: [...ACCEPTED_MODELS],
        reasoningLevels: [],
        auth: [],
      },
    ],
    runners: [],
    // Only the Project's own checkout, identified by its origin, is "prepared":
    // the host reads its objects and nothing else.
    repositories: input.repositories.map((repository) => ({
      codeForge: 'github',
      owner: repository.owner,
      name: repository.name,
    })),
    secrets: [],
    scopedSkills: false,
    network: { denyAll: true, allowHosts: false, denyHosts: false },
    hooks: [],
  };
}

function stationDiagnostic(
  code: string,
  message: string,
  hint: string,
  subject?: string,
): OpenFactoryRunDiagnostic {
  return {
    source: 'station',
    category: 'unsupported',
    code,
    message,
    hint,
    ...(subject ? { subject } : {}),
  };
}

/**
 * The narrower subset this host executes, checked after the planner accepted
 * the plan. Anything else is refused by name, never quietly reduced.
 */
export function readOnlyHostSubsetDiagnostics(
  plan: OpenFactoryPlan,
  mapping: Readonly<Record<string, string>>,
  gates: Readonly<
    Record<string, Readonly<Record<string, OpenFactoryGateBinding>>>
  >,
): OpenFactoryRunDiagnostic[] {
  const problems: OpenFactoryRunDiagnostic[] = [];
  const planned = new Set(plan.workers.map((worker) => worker.name));
  for (const worker of plan.workers) {
    const host = mapping[worker.name];
    if (host === undefined)
      problems.push(
        stationDiagnostic(
          'mapping.unmapped-worker',
          `Worker ${worker.name} is not mapped to a local stage host.`,
          `Map ${worker.name} to ${OPEN_FACTORY_READ_ONLY_REVIEW_ENGINE} explicitly.`,
          `worker:${worker.name}`,
        ),
      );
    else if (host !== OPEN_FACTORY_READ_ONLY_REVIEW_ENGINE)
      problems.push(
        stationDiagnostic(
          'mapping.unsupported-host',
          `Station cannot enforce this Factory's restrictions on ${host}.`,
          `Only ${OPEN_FACTORY_READ_ONLY_REVIEW_ENGINE} is available. Provider Agents cannot be mapped until Station can enforce network, tool and write restrictions on them.`,
          `worker:${worker.name}`,
        ),
      );
  }
  for (const name of Object.keys(mapping))
    if (!planned.has(name))
      problems.push(
        stationDiagnostic(
          'mapping.unknown-worker',
          `The mapping names ${name}, which no planned stage uses.`,
          'Remove the mapping, so a typo cannot pass silently.',
          `worker:${name}`,
        ),
      );
  if (plan.workers.length !== 1)
    problems.push(
      stationDiagnostic(
        'subset.single-worker',
        'This host runs Blueprints staffed by their foreman alone.',
        'Staff every stage with the root worker, or wait for child-run support.',
      ),
    );
  for (const stage of plan.stages) {
    if (stage.execution !== 'inline' || stage.worker !== plan.rootWorker)
      problems.push(
        stationDiagnostic(
          'subset.inline-only',
          `Stage ${stage.name} is not an inline stage of the foreman.`,
          'Child runs are not supported by this host.',
          `stage:${stage.name}`,
        ),
      );
    if (stage.route.kind !== 'always')
      problems.push(
        stationDiagnostic(
          'subset.linear-only',
          `Stage ${stage.name} branches on a decision.`,
          'This host runs unconditional routes only.',
          `stage:${stage.name}`,
        ),
      );
    if (stage.evidence.length > 0)
      problems.push(
        stationDiagnostic(
          'subset.no-evidence-verifier',
          `Stage ${stage.name} requires evidence this host cannot verify.`,
          'Flow evidence verification is not wired to this host yet.',
          `stage:${stage.name}`,
        ),
      );
    for (const pause of stage.pauses)
      if (!pause.answers || !gates[stage.name]?.[pause.gate])
        problems.push(
          stationDiagnostic(
            'gate.open-vocabulary',
            `Gate ${pause.gate} on ${stage.name} has no closed answer vocabulary.`,
            'Bind its answers in gates; free-form answers are not accepted.',
            `stage:${stage.name}`,
          ),
        );
  }
  if (plan.uninterpretedExtensions.length > 0)
    problems.push(
      stationDiagnostic(
        'subset.uninterpreted-extension',
        `The Factory declares extensions Station does not interpret: ${plan.uninterpretedExtensions.join(', ')}.`,
        'An extension could state a restriction Station cannot honor; remove it to run here.',
      ),
    );
  if (plan.secrets.length > 0)
    problems.push(
      stationDiagnostic(
        'subset.no-secrets',
        'The run needs secrets.',
        'This host supplies no secrets.',
      ),
    );
  return problems;
}

export function notesRequiredFor(
  gates: Readonly<
    Record<string, Readonly<Record<string, OpenFactoryGateBinding>>>
  >,
  stage: string,
  gate: string,
): string[] {
  return [...(gates[stage]?.[gate]?.notesRequired ?? [])];
}

export function planView(
  plan: OpenFactoryPlan,
  mapping: Readonly<Record<string, string>>,
  gates: Readonly<
    Record<string, Readonly<Record<string, OpenFactoryGateBinding>>>
  >,
): OpenFactoryPlanView {
  return {
    factory: { ...plan.factory },
    rootWorker: plan.rootWorker,
    entry: plan.entry,
    workers: plan.workers.map((worker) => ({
      name: worker.name,
      file: worker.file,
      bodySha256: worker.body.sha256,
      selection:
        worker.selection.kind === 'model'
          ? {
              kind: 'model',
              model: worker.selection.model,
              source: worker.selection.source,
            }
          : {
              kind: 'harness',
              model: worker.selection.model,
              source: worker.selection.sources.model,
            },
      networkPolicy: {
        mode: worker.networkPolicy.mode,
        source: worker.networkPolicy.source,
      },
      mappedHost: mapping[worker.name] ?? null,
    })),
    stages: plan.stages.map((stage) => ({
      name: stage.name,
      displayName: stage.displayName,
      description: stage.description,
      worker: stage.worker,
      execution: stage.execution,
      inputs: stage.inputs,
      outputs: stage.outputs,
      prompt:
        stage.prompt.source === 'inline'
          ? { source: 'inline', text: stage.prompt.text }
          : {
              source: 'file',
              file: stage.prompt.file,
              sha256: stage.prompt.sha256,
              bytes: stage.prompt.bytes,
            },
      pauses: stage.pauses.map((pause) => ({
        gate: pause.gate,
        order: pause.order,
        prompt: pause.prompt,
        outputs: pause.outputs,
        answers: pause.answers ? [...pause.answers] : null,
        notesRequired: notesRequiredFor(gates, stage.name, pause.gate),
      })),
      route:
        stage.route.kind === 'always'
          ? { kind: 'always', target: stage.route.target }
          : { kind: 'decision' },
    })),
    unreachableStages: [...plan.unreachableStages],
    bounds: { ...plan.bounds },
  };
}

function promptDigest(stage: OpenFactoryPlannedStage) {
  if (stage.prompt.source === 'file')
    return { sha256: stage.prompt.sha256, bytes: stage.prompt.bytes };
  const bytes = Buffer.from(stage.prompt.text, 'utf8');
  return {
    sha256: hash('sha256', bytes),
    bytes: bytes.length,
  };
}

/**
 * One stage attempt on the read-only host. Pure: the same plan, state and
 * change produce the same record, so a replay after a restart agrees.
 */
export function runReadOnlyStage(input: {
  plan: OpenFactoryPlan;
  state: OpenFactoryRunState;
  stage: OpenFactoryPlannedStage;
  worker: OpenFactoryPlannedWorker;
  attempt: number;
  change: {
    base: string;
    head: string;
    digest: string;
    pathCount: number;
  } | null;
}): { output: OpenFactoryStageOutput; digest: string } {
  const { plan, state, stage, worker, attempt, change } = input;
  const priorOutputs: OpenFactoryStageOutput['received']['priorOutputs'] = [];
  const humanResponses: OpenFactoryStageOutput['received']['humanResponses'] =
    [];
  for (const record of state.history) {
    if (record.type === 'stage-completed' && record.output)
      priorOutputs.push({
        stage: record.stage,
        attempt: record.attempt,
        digest: record.output,
      });
    if (record.type === 'human-responded')
      humanResponses.push({
        stage: record.stage,
        attempt: record.attempt,
        gate: record.gate,
        answer: record.answer,
        responder: record.responder,
        note: record.note,
      });
  }
  const output: OpenFactoryStageOutput = {
    format: OPEN_FACTORY_STAGE_OUTPUT_FORMAT,
    host: {
      id: READ_ONLY_REVIEW_HOST.id,
      version: READ_ONLY_REVIEW_HOST.version,
    },
    runsModel: false,
    promptFollowed: false,
    stage: stage.name,
    attempt,
    worker: worker.name,
    received: {
      definition: {
        commit: plan.binding.hostRevision ?? '',
        factoryDigest: plan.binding.factoryDigest,
      },
      prompt: promptDigest(stage),
      workerBodySha256: worker.body.sha256,
      declaredInputs: stage.inputs,
      change: change
        ? { base: change.base, head: change.head, digest: change.digest }
        : null,
      priorOutputs,
      humanResponses,
    },
    produced: change
      ? {
          kind: 'change-facts',
          changeDigest: change.digest,
          pathCount: change.pathCount,
        }
      : { kind: 'no-change-range', changeDigest: null, pathCount: 0 },
  };
  return { output, digest: digestOfValue(output) };
}
