/**
 * What a replay of a done Task's benchmark case would do (#6583, second
 * slice), decided before anything starts. Pure over its inputs: the files
 * the operator sent, the arms they mapped, the Task's own verified starting
 * point and the engines this Station reports now.
 *
 * The files are read with the first slice's codec. A run is narrower than
 * what the codec accepts, and everything outside it is refused with the
 * place it was found, never dropped: Station does not run a case it would
 * have to change to run.
 *
 * The prompt an arm receives is the task's `prompt`, byte for byte. Success
 * criteria, tags, the suite description and every other field stay out of
 * it. Only the preview carries the prompt. The record keeps its digest.
 */
import { hash } from 'node:crypto';
import type {
  TaskBenchmarkIssue,
  TaskBenchmarkStartingPoint,
} from '@kontourai/station-contracts/task-benchmark';
import {
  TASK_BENCHMARK_REPLAY_APPROVAL_MODES,
  TASK_BENCHMARK_REPLAY_LIMITS,
  type TaskBenchmarkReplayArmRequest,
  type TaskBenchmarkReplayDeclaredWorker,
  type TaskBenchmarkReplayEngineOption,
  type TaskBenchmarkReplayPlannedArm,
  type TaskBenchmarkReplayPlanView,
  type TaskBenchmarkReplayPlanWarning,
} from '@kontourai/station-contracts/task-benchmark-replay';
import { containsKnownCredential } from '@kontourai/station-shared/redaction';
import {
  type OpenFactoryBenchmark,
  readOpenFactoryBenchmark,
  renderOpenFactoryBenchmark,
} from './open-factory-benchmark.js';

import { taskBenchmarkPrivacyFindings } from './task-benchmark-case.js';

type Suite = OpenFactoryBenchmark['suite'];
type Configuration = NonNullable<Suite['configurations']>[number];
type RepoRef = NonNullable<
  OpenFactoryBenchmark['tasks'][number]['task']['startingRepoRefs']
>[number];

export type TaskBenchmarkReplayPlanOutcome =
  | {
      kind: 'plan';
      view: TaskBenchmarkReplayPlanView;
      /** The exact text each arm's chat receives. Never stored. */
      prompt: string;
    }
  | {
      kind: 'refused';
      code:
        | 'task_benchmark_invalid'
        | 'task_benchmark_replay_unsupported'
        | 'task_benchmark_replay_unpinned'
        | 'task_benchmark_replay_mapping';
      issues: TaskBenchmarkIssue[];
    };

const REQUEST = 'request';
const LABEL = /^[\p{L}\p{N}][\p{L}\p{N} ._()+-]*$/u;

function sha256(text: string): string {
  return hash('sha256', text, 'hex');
}

function hasExtensions(value: { extensions: Record<string, unknown> }) {
  return Object.keys(value.extensions).length > 0;
}

/** Every place an `x-` extension appears; a run cannot honour them. */
function extensionIssues(
  benchmark: OpenFactoryBenchmark,
  suiteFile: string,
  taskFile: string,
): TaskBenchmarkIssue[] {
  const issues: TaskBenchmarkIssue[] = [];
  const refuse = (file: string, path: string) =>
    issues.push({
      file,
      path,
      message: 'has extension fields, which Station cannot apply to a run',
    });
  const { suite } = benchmark;
  if (hasExtensions(suite)) refuse(suiteFile, '');
  if (suite.correctnessScorer && hasExtensions(suite.correctnessScorer))
    refuse(suiteFile, 'correctnessScorer');
  suite.configurations?.forEach((configuration, index) => {
    const path = `configurations[${index}]`;
    if (hasExtensions(configuration)) refuse(suiteFile, path);
    configuration.workers?.forEach((worker, workerIndex) => {
      const workerPath = `${path}.workers[${workerIndex}]`;
      if (hasExtensions(worker)) refuse(suiteFile, workerPath);
      if (worker.harness && hasExtensions(worker.harness))
        refuse(suiteFile, `${workerPath}.harness`);
      if (worker.harness?.auth && hasExtensions(worker.harness.auth))
        refuse(suiteFile, `${workerPath}.harness.auth`);
    });
  });
  for (const { task } of benchmark.tasks) {
    // `x-station` is Station's own export provenance, read by no run.
    if (Object.keys(task.extensions).some((key) => key !== 'x-station'))
      refuse(taskFile, '');
    task.startingRepoRefs?.forEach((ref, index) => {
      if (typeof ref !== 'string' && hasExtensions(ref))
        refuse(taskFile, `startingRepoRefs[${index}]`);
    });
  }
  return issues;
}

function unsupportedIssues(
  benchmark: OpenFactoryBenchmark,
  suiteFile: string,
  taskFile: string,
): TaskBenchmarkIssue[] {
  const issues: TaskBenchmarkIssue[] = [];
  const { suite } = benchmark;
  if (!('scopeMode' in suite.target))
    issues.push({
      file: suiteFile,
      path: 'worker' in suite.target ? 'worker' : 'stage',
      message:
        'targets part of a Factory; Station replays only whole-task suites (scopeMode: task)',
    });
  if (benchmark.tasks.length !== 1)
    issues.push({
      file: suiteFile,
      path: 'tasks',
      message: 'must list exactly one task for a replay',
    });
  if (suite.correctnessScorer)
    issues.push({
      file: suiteFile,
      path: 'correctnessScorer',
      message:
        'names a scorer; Station runs no graders, so it will not imply one ran',
    });
  suite.configurations?.forEach((configuration, index) => {
    const workers = configuration.workers ?? [];
    if (workers.length > 1)
      issues.push({
        file: suiteFile,
        path: `configurations[${index}].workers`,
        message: 'overrides several workers; an arm runs one agent',
      });
    workers.forEach((worker, workerIndex) => {
      if (worker.harness?.auth !== undefined)
        issues.push({
          file: suiteFile,
          path: `configurations[${index}].workers[${workerIndex}].harness.auth`,
          message:
            'names credentials; an arm uses this Station’s own engine sign-in',
        });
    });
  });
  issues.push(...extensionIssues(benchmark, suiteFile, taskFile));
  return issues;
}

function refShorthand(ref: RepoRef): string {
  return typeof ref === 'string'
    ? ref
    : `${ref.codeForge}:${ref.owner}/${ref.repo}@${ref.ref}`;
}

/** `host:owner/repo` and the lowercase commit of a shorthand reference. */
function splitRef(shorthand: string): { place: string; commit: string } {
  const at = shorthand.lastIndexOf('@');
  return {
    place: shorthand.slice(0, at),
    commit: shorthand.slice(at + 1).toLowerCase(),
  };
}

function declaredWorker(
  configuration: Configuration | undefined,
): TaskBenchmarkReplayDeclaredWorker | undefined {
  const worker = configuration?.workers?.[0];
  if (!worker) return undefined;
  return {
    worker: worker.worker,
    ...(worker.model !== undefined ? { model: worker.model } : {}),
    ...(worker.harness
      ? { harness: { type: worker.harness.type, model: worker.harness.model } }
      : {}),
  };
}

/** An arm's name: its label, else its configuration. */
function armLabel(arm: TaskBenchmarkReplayArmRequest): string {
  return arm.label?.trim() || arm.configuration || '';
}

function mappingIssues(
  arms: readonly TaskBenchmarkReplayArmRequest[],
  configurations: readonly Configuration[],
  engines: readonly TaskBenchmarkReplayEngineOption[],
): TaskBenchmarkIssue[] {
  const L = TASK_BENCHMARK_REPLAY_LIMITS;
  const issues: TaskBenchmarkIssue[] = [];
  const issue = (path: string, message: string) =>
    issues.push({ file: REQUEST, path, message });
  if (arms.length < L.minArms || arms.length > L.maxArms)
    issue('arms', `must hold ${L.minArms} to ${L.maxArms} arms`);
  const names = new Set<string>();
  const mappedWithOverrides = new Set<string>();
  arms.forEach((arm, index) => {
    const path = `arms[${index}]`;
    const label = arm.label?.trim();
    if (label !== undefined && label !== '') {
      if (label.length > L.labelChars || !LABEL.test(label))
        issue(
          `${path}.label`,
          `must be up to ${L.labelChars} letters, digits, spaces and . _ ( ) + -`,
        );
      else if (containsKnownCredential(label))
        issue(`${path}.label`, 'looks like a credential');
    }
    if (configurations.length > 0) {
      const configuration = configurations.find(
        (entry) => entry.name === arm.configuration,
      );
      if (arm.configuration === undefined)
        issue(`${path}.configuration`, 'must name a suite configuration');
      else if (!configuration)
        issue(`${path}.configuration`, 'is not a configuration in the suite');
      else if (configuration.workers?.length) {
        // A configuration that names its own worker model maps once; one
        // without overrides is the suite as written, on any chosen model.
        if (mappedWithOverrides.has(configuration.name))
          issue(
            `${path}.configuration`,
            'names its own worker model, so it maps to one engine and model',
          );
        mappedWithOverrides.add(configuration.name);
      }
    } else {
      if (arm.configuration !== undefined)
        issue(`${path}.configuration`, 'the suite declares no configurations');
      if (!label) issue(`${path}.label`, 'is required');
    }
    const name = armLabel(arm);
    if (name) {
      if (names.has(name))
        issue(`${path}.label`, 'must differ from every other arm’s name');
      names.add(name);
    }
    const engine = engines.find((entry) => entry.engine === arm.engine);
    if (!engine) issue(`${path}.engine`, 'is not an engine on this Station');
    else if (engine.unavailable)
      issue(`${path}.engine`, `cannot run an arm (${engine.unavailable})`);
    else if (!engine.models.some((model) => model.id === arm.model))
      issue(`${path}.model`, 'is not a model this engine offers now');
    if (!TASK_BENCHMARK_REPLAY_APPROVAL_MODES.includes(arm.approvalMode))
      issue(`${path}.approvalMode`, 'must be ask or auto');
  });
  return issues;
}

export function planTaskBenchmarkReplay(input: {
  task: { id: string; createdAt: string };
  files: ReadonlyArray<{ name: string; content: string }>;
  arms: readonly TaskBenchmarkReplayArmRequest[];
  startingPoint: TaskBenchmarkStartingPoint;
  engines: readonly TaskBenchmarkReplayEngineOption[];
  /** Commits after the starting commit are reachable in the repository. */
  historyVisible: boolean;
  localRoots?: readonly string[];
}): TaskBenchmarkReplayPlanOutcome {
  const read = readOpenFactoryBenchmark(input.files, 'benchmark');
  if (read.issues.length > 0 || !read.benchmark)
    return {
      kind: 'refused',
      code: 'task_benchmark_invalid',
      issues: read.issues.length
        ? read.issues
        : [{ file: REQUEST, path: 'files', message: 'must hold a suite' }],
    };
  const benchmark = read.benchmark;
  const suiteFile =
    input.files.find((file) => /(^|\/)suite\.yaml$/.test(file.name))?.name ??
    'suite.yaml';
  const entry = benchmark.tasks[0];
  const taskFile =
    input.files.find((file) =>
      entry ? file.name.endsWith(`${entry.slug}.yaml`) : false,
    )?.name ?? 'task';
  const unsupported = unsupportedIssues(benchmark, suiteFile, taskFile);
  if (unsupported.length > 0 || !entry)
    return {
      kind: 'refused',
      code: 'task_benchmark_replay_unsupported',
      issues: unsupported,
    };
  const { title, prompt, successCriteria, tags } = entry.task;
  const findings = taskBenchmarkPrivacyFindings(
    {
      title,
      prompt,
      successCriteria,
      ...(tags ? { tags } : {}),
      suiteName: benchmark.suite.name,
      ...(benchmark.suite.description
        ? { description: benchmark.suite.description }
        : {}),
    },
    input.localRoots ?? [],
  );
  const issues = findings.map(({ field, kind }) => ({
    file:
      field === 'suiteName' || field === 'description' ? suiteFile : taskFile,
    path: field === 'suiteName' ? 'name' : field,
    message:
      kind === 'credential'
        ? 'looks like it holds a credential'
        : 'includes a path on this computer',
  }));
  if (successCriteria.trim() && prompt.includes(successCriteria.trim()))
    issues.push({
      file: taskFile,
      path: 'prompt' as const,
      message: 'contains the success criteria',
    });
  if (issues.length)
    return { kind: 'refused', code: 'task_benchmark_invalid', issues };
  const refs = entry.task.startingRepoRefs ?? [];
  if (input.startingPoint.state !== 'pinned')
    return {
      kind: 'refused',
      code: 'task_benchmark_replay_unpinned',
      issues: [
        {
          file: REQUEST,
          path: 'task',
          message: `this Task has no verified starting commit (${input.startingPoint.reason})`,
        },
      ],
    };
  const pinned = input.startingPoint.ref;
  if (refs.length !== 1)
    return {
      kind: 'refused',
      code: 'task_benchmark_replay_unpinned',
      issues: [
        {
          file: taskFile,
          path: 'startingRepoRefs',
          message: 'must hold exactly one starting reference for a replay',
        },
      ],
    };
  const named = splitRef(refShorthand(refs[0] as RepoRef));
  const own = splitRef(pinned.ref);
  if (named.place !== own.place || named.commit !== pinned.commit)
    return {
      kind: 'refused',
      code: 'task_benchmark_replay_unpinned',
      issues: [
        {
          file: taskFile,
          path: 'startingRepoRefs[0]',
          message:
            'is not this Task’s recorded starting commit; Station replays only that one',
        },
      ],
    };
  const configurations = benchmark.suite.configurations ?? [];
  const mapping = mappingIssues(input.arms, configurations, input.engines);
  if (mapping.length > 0)
    return {
      kind: 'refused',
      code: 'task_benchmark_replay_mapping',
      issues: mapping,
    };
  const arms: TaskBenchmarkReplayPlannedArm[] = input.arms.map((arm, index) => {
    const configuration = configurations.find(
      (entry) => entry.name === arm.configuration,
    );
    const declared = declaredWorker(configuration);
    const declaredModel = declared?.model ?? declared?.harness?.model;
    return {
      index,
      label: armLabel(arm),
      ...(arm.configuration !== undefined
        ? { configuration: arm.configuration }
        : {}),
      ...(declared ? { declared } : {}),
      engine: arm.engine,
      model: arm.model,
      approvalMode: arm.approvalMode,
      warnings:
        declaredModel !== undefined && declaredModel !== arm.model
          ? ['declared-model-differs']
          : [],
    };
  });
  const warnings: TaskBenchmarkReplayPlanWarning[] = ['engine-user-settings'];
  if (input.historyVisible) warnings.push('task-history-visible');
  if (pinned.seenOnRemote !== 'yes')
    warnings.push('starting-ref-not-seen-on-remote');
  const rendered = renderOpenFactoryBenchmark(benchmark);
  const inputDigest = sha256(
    rendered.map((file) => `${file.path}\n${file.sha256}`).join('\n'),
  );
  const promptSha256 = sha256(prompt);
  const planDigest = sha256(
    JSON.stringify({
      version: 1,
      taskId: input.task.id,
      taskCreatedAt: input.task.createdAt,
      startingRef: pinned.ref,
      commit: pinned.commit,
      inputDigest,
      promptSha256,
      arms: arms.map((arm) => [
        arm.label,
        arm.configuration ?? null,
        arm.engine,
        arm.model,
        arm.approvalMode,
      ]),
      warnings,
    }),
  );
  return {
    kind: 'plan',
    prompt,
    view: {
      planDigest,
      case: {
        suiteSlug: benchmark.suiteSlug,
        suiteName: benchmark.suite.name,
        taskSlug: entry.slug,
        title: entry.task.title,
        startingRef: pinned.ref,
        commit: pinned.commit,
        inputDigest,
        promptSha256,
        prompt,
        promptChars: prompt.length,
      },
      arms,
      isolation: {
        workspace: 'fresh-worktree-per-arm',
        fetch: 'never',
        hostAccess: 'never',
      },
      cost: { estimate: 'unavailable', chats: arms.length },
      warnings,
    },
  };
}
