/**
 * The documented subset of Open Factory 0.2.0 benchmark files Station reads
 * and writes (#6583): `benchmarks/<suite-slug>/suite.yaml` and
 * `benchmarks/<suite-slug>/tasks/<task-slug>.yaml`, as defined by
 * `benchmark-suite.schema.json` and `benchmark-task.schema.json` at the
 * pinned revision in `@kontourai/station-contracts/task-benchmark`.
 *
 * Reading is inert: it parses YAML with the core schema and no aliases,
 * validates every field the schemas define (unknown fields are refused, as
 * the schemas' `additionalProperties: false` does), checks that the suite's
 * task list and the task files match one to one, and keeps `x-` extension
 * values as data. Nothing read here is executed, saved or mapped to an engine.
 *
 * Writing is deterministic: the same benchmark always renders the same bytes,
 * fields in schema order and extension keys sorted after them, so a file
 * Station wrote reads back and renders unchanged.
 *
 * Not checked here, because it needs the rest of a repository: that a named
 * `worker` exists in `workers/`, that a `stage` names a blueprint stage, and
 * that suite names are unique across a Factory.
 */
import { createHash } from 'node:crypto';
import {
  OPEN_FACTORY_SHORTHAND_REPO_REF,
  TASK_BENCHMARK_LIMITS,
  type TaskBenchmarkFile,
  type TaskBenchmarkInspectedConfiguration,
  type TaskBenchmarkInspectedTask,
  type TaskBenchmarkInspectView,
  type TaskBenchmarkIssue,
} from '@kontourai/station-contracts/task-benchmark';
import { CORE_SCHEMA, dump, load } from 'js-yaml';

type Extensions = Record<string, unknown>;

interface OpenFactoryRepoRefObject {
  codeForge: string;
  owner: string;
  repo: string;
  ref: string;
  extensions: Extensions;
}

type OpenFactoryRepoRef = string | OpenFactoryRepoRefObject;

interface OpenFactoryHarnessAuth {
  source?: 'secret' | 'environment';
  secretName?: string;
  extensions: Extensions;
}

interface OpenFactoryWorkerOverride {
  worker: string;
  model?: string;
  harness?: {
    type: string;
    model: string;
    /** `null` explicitly clears inherited auth. */
    auth?: OpenFactoryHarnessAuth | null;
    extensions: Extensions;
  };
  extensions: Extensions;
}

interface OpenFactoryConfiguration {
  name: string;
  workers?: OpenFactoryWorkerOverride[];
  extensions: Extensions;
}

type OpenFactorySuiteTarget =
  | { worker: string }
  | { stage: string }
  | { scopeMode: 'task' };

interface OpenFactorySuite {
  name: string;
  /** Omitted and `null` mean the same; Station writes neither. */
  description?: string;
  target: OpenFactorySuiteTarget;
  correctnessScorer?: {
    runner?: string;
    model?: string;
    extensions: Extensions;
  };
  configurations?: OpenFactoryConfiguration[];
  tasks?: string[];
  extensions: Extensions;
}

interface OpenFactoryTask {
  title: string;
  prompt: string;
  successCriteria: string;
  tags?: string[];
  startingRepoRefs?: OpenFactoryRepoRef[];
  extensions: Extensions;
}

export interface OpenFactoryBenchmark {
  suiteSlug: string;
  suite: OpenFactorySuite;
  tasks: Array<{ slug: string; task: OpenFactoryTask }>;
}

/** A file name or relative path segment Station will read or write. */
const FILE_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA = /^[0-9a-fA-F]{40}$/;
const OWNER = /^[^\s/:@]+(\/[^\s/:@]+)*$/;
const REPO = /^[^\s/:@]+$/;
const EXTENSION_KEY = /^x-/;
const ISSUE_MESSAGE_CHARS = 240;

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function benchmarkFile(path: string, content: string): TaskBenchmarkFile {
  return {
    path,
    content,
    sha256: sha256Hex(content),
    bytes: Buffer.byteLength(content, 'utf8'),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && /\S/.test(value);
}

function sortedExtensions(extensions: Extensions): Extensions {
  const out: Extensions = {};
  for (const key of Object.keys(extensions).sort()) out[key] = extensions[key];
  return out;
}

/** The unordered-key-safe form used to compare two parsed benchmarks. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item !== undefined) out[key] = canonical(item);
    }
    return out;
  }
  return value;
}

export function sameOpenFactoryBenchmark(
  a: OpenFactoryBenchmark,
  b: OpenFactoryBenchmark,
): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

// ---------------------------------------------------------------------------
// Writing

function repoRefDocument(ref: OpenFactoryRepoRef): unknown {
  if (typeof ref === 'string') return ref;
  return {
    codeForge: ref.codeForge,
    owner: ref.owner,
    repo: ref.repo,
    ref: ref.ref,
    ...sortedExtensions(ref.extensions),
  };
}

function suiteDocument(suite: OpenFactorySuite): Record<string, unknown> {
  const out: Record<string, unknown> = { name: suite.name };
  if (suite.description !== undefined) out.description = suite.description;
  if ('worker' in suite.target) out.worker = suite.target.worker;
  else if ('stage' in suite.target) out.stage = suite.target.stage;
  else out.scopeMode = suite.target.scopeMode;
  if (suite.correctnessScorer) {
    const scorer: Record<string, unknown> = {};
    if (suite.correctnessScorer.runner !== undefined)
      scorer.runner = suite.correctnessScorer.runner;
    if (suite.correctnessScorer.model !== undefined)
      scorer.model = suite.correctnessScorer.model;
    out.correctnessScorer = {
      ...scorer,
      ...sortedExtensions(suite.correctnessScorer.extensions),
    };
  }
  if (suite.configurations)
    out.configurations = suite.configurations.map((configuration) => {
      const entry: Record<string, unknown> = { name: configuration.name };
      if (configuration.workers)
        entry.workers = configuration.workers.map((override) => {
          const worker: Record<string, unknown> = { worker: override.worker };
          if (override.model !== undefined) worker.model = override.model;
          if (override.harness) {
            const harness: Record<string, unknown> = {
              type: override.harness.type,
              model: override.harness.model,
            };
            if (override.harness.auth === null) harness.auth = null;
            else if (override.harness.auth) {
              const auth: Record<string, unknown> = {};
              if (override.harness.auth.source !== undefined)
                auth.source = override.harness.auth.source;
              if (override.harness.auth.secretName !== undefined)
                auth.secretName = override.harness.auth.secretName;
              harness.auth = {
                ...auth,
                ...sortedExtensions(override.harness.auth.extensions),
              };
            }
            worker.harness = {
              ...harness,
              ...sortedExtensions(override.harness.extensions),
            };
          }
          return { ...worker, ...sortedExtensions(override.extensions) };
        });
      return { ...entry, ...sortedExtensions(configuration.extensions) };
    });
  if (suite.tasks) out.tasks = [...suite.tasks];
  return { ...out, ...sortedExtensions(suite.extensions) };
}

function taskDocument(task: OpenFactoryTask): Record<string, unknown> {
  const out: Record<string, unknown> = {
    title: task.title,
    prompt: task.prompt,
    successCriteria: task.successCriteria,
  };
  if (task.tags) out.tags = [...task.tags];
  if (task.startingRepoRefs)
    out.startingRepoRefs = task.startingRepoRefs.map(repoRefDocument);
  return { ...out, ...sortedExtensions(task.extensions) };
}

function yamlText(document: Record<string, unknown>): string {
  return dump(document, { lineWidth: -1, noRefs: true, sortKeys: false });
}

/** The suite file first, then each task file in the suite's order. */
export function renderOpenFactoryBenchmark(
  benchmark: OpenFactoryBenchmark,
): TaskBenchmarkFile[] {
  const root = `benchmarks/${benchmark.suiteSlug}`;
  return [
    benchmarkFile(
      `${root}/suite.yaml`,
      yamlText(suiteDocument(benchmark.suite)),
    ),
    ...benchmark.tasks.map(({ slug, task }) =>
      benchmarkFile(`${root}/tasks/${slug}.yaml`, yamlText(taskDocument(task))),
    ),
  ];
}

// ---------------------------------------------------------------------------
// Reading

class Reader {
  readonly issues: TaskBenchmarkIssue[] = [];
  constructor(readonly file: string) {}

  issue(path: string, message: string) {
    this.issues.push({
      file: this.file,
      path,
      message: message.slice(0, ISSUE_MESSAGE_CHARS),
    });
  }

  /** Splits `x-` extensions from known keys; refuses any other key. */
  object(
    value: unknown,
    path: string,
    known: readonly string[],
  ): { fields: Record<string, unknown>; extensions: Extensions } | undefined {
    if (!isPlainObject(value)) {
      this.issue(path, 'must be a mapping');
      return undefined;
    }
    const fields: Record<string, unknown> = {};
    const extensions: Extensions = {};
    for (const key of Object.keys(value)) {
      if (EXTENSION_KEY.test(key)) extensions[key] = value[key];
      else if (known.includes(key)) fields[key] = value[key];
      else this.issue(path ? `${path}.${key}` : key, 'is not a known field');
    }
    return { fields, extensions };
  }

  text(value: unknown, path: string, required: boolean): string | undefined {
    if (value === undefined) {
      if (required) this.issue(path, 'is required');
      return undefined;
    }
    if (!nonEmpty(value)) {
      this.issue(path, 'must be text with at least one non-space character');
      return undefined;
    }
    return value;
  }
}

function yamlFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `is not readable YAML: ${message.split('\n', 1)[0] ?? 'parse error'}`;
}

function readYaml(reader: Reader, content: string): unknown {
  try {
    return load(content, {
      schema: CORE_SCHEMA,
      maxAliases: 0,
      maxDepth: 32,
    });
  } catch (error) {
    reader.issue('', yamlFailure(error));
    return undefined;
  }
}

function readSuite(
  reader: Reader,
  value: unknown,
): OpenFactorySuite | undefined {
  const parsed = reader.object(value, '', [
    'name',
    'description',
    'worker',
    'stage',
    'scopeMode',
    'correctnessScorer',
    'configurations',
    'tasks',
  ]);
  if (!parsed) return undefined;
  const { fields, extensions } = parsed;
  const start = reader.issues.length;
  const name = reader.text(fields.name, 'name', true);
  let description: string | undefined;
  if (fields.description !== undefined && fields.description !== null) {
    if (typeof fields.description !== 'string')
      reader.issue('description', 'must be text or null');
    else description = fields.description;
  }
  const targets = (['worker', 'stage', 'scopeMode'] as const).filter(
    (key) => fields[key] !== undefined,
  );
  let target: OpenFactorySuiteTarget | undefined;
  if (targets.length !== 1)
    reader.issue('', 'must name exactly one of worker, stage or scopeMode');
  else if (targets[0] === 'scopeMode') {
    if (fields.scopeMode !== 'task') reader.issue('scopeMode', 'must be task');
    else target = { scopeMode: 'task' };
  } else if (targets[0] === 'worker') {
    const worker = reader.text(fields.worker, 'worker', true);
    if (worker) target = { worker };
  } else {
    const stage = reader.text(fields.stage, 'stage', true);
    if (stage) target = { stage };
  }
  let correctnessScorer: OpenFactorySuite['correctnessScorer'];
  if (fields.correctnessScorer !== undefined) {
    const scorer = reader.object(
      fields.correctnessScorer,
      'correctnessScorer',
      ['runner', 'model'],
    );
    if (scorer) {
      const runner = reader.text(
        scorer.fields.runner,
        'correctnessScorer.runner',
        false,
      );
      const model = reader.text(
        scorer.fields.model,
        'correctnessScorer.model',
        false,
      );
      correctnessScorer = {
        ...(runner !== undefined ? { runner } : {}),
        ...(model !== undefined ? { model } : {}),
        extensions: scorer.extensions,
      };
    }
  }
  let configurations: OpenFactoryConfiguration[] | undefined;
  if (fields.configurations !== undefined) {
    if (
      !Array.isArray(fields.configurations) ||
      fields.configurations.length === 0
    )
      reader.issue('configurations', 'must be a list with at least one entry');
    else {
      configurations = [];
      const names = new Set<string>();
      fields.configurations.forEach((entry, index) => {
        const configuration = readConfiguration(
          reader,
          entry,
          `configurations[${index}]`,
        );
        if (!configuration) return;
        if (names.has(configuration.name))
          reader.issue(
            `configurations[${index}].name`,
            'must be unique within the suite',
          );
        names.add(configuration.name);
        configurations?.push(configuration);
      });
    }
  }
  let tasks: string[] | undefined;
  if (fields.tasks !== undefined) {
    if (!Array.isArray(fields.tasks)) reader.issue('tasks', 'must be a list');
    else {
      tasks = [];
      const seen = new Set<string>();
      fields.tasks.forEach((slug, index) => {
        const value = reader.text(slug, `tasks[${index}]`, true);
        if (value === undefined) return;
        if (seen.has(value))
          reader.issue(`tasks[${index}]`, 'is listed more than once');
        else if (!FILE_SLUG.test(value) || value.includes('..'))
          reader.issue(
            `tasks[${index}]`,
            'must be a file name of letters, digits, dots, hyphens or underscores',
          );
        seen.add(value);
        tasks?.push(value);
      });
    }
  }
  if (reader.issues.length > start || !name || !target) return undefined;
  return {
    name,
    ...(description !== undefined ? { description } : {}),
    target,
    ...(correctnessScorer ? { correctnessScorer } : {}),
    ...(configurations ? { configurations } : {}),
    ...(tasks ? { tasks } : {}),
    extensions,
  };
}

function readConfiguration(
  reader: Reader,
  value: unknown,
  path: string,
): OpenFactoryConfiguration | undefined {
  const parsed = reader.object(value, path, ['name', 'workers']);
  if (!parsed) return undefined;
  const start = reader.issues.length;
  const name = reader.text(parsed.fields.name, `${path}.name`, true);
  let workers: OpenFactoryWorkerOverride[] | undefined;
  if (parsed.fields.workers !== undefined) {
    if (!Array.isArray(parsed.fields.workers))
      reader.issue(`${path}.workers`, 'must be a list');
    else
      workers = parsed.fields.workers.flatMap((entry, index) => {
        const override = readWorkerOverride(
          reader,
          entry,
          `${path}.workers[${index}]`,
        );
        return override ? [override] : [];
      });
  }
  if (reader.issues.length > start || !name) return undefined;
  return {
    name,
    ...(workers ? { workers } : {}),
    extensions: parsed.extensions,
  };
}

function readWorkerOverride(
  reader: Reader,
  value: unknown,
  path: string,
): OpenFactoryWorkerOverride | undefined {
  const parsed = reader.object(value, path, ['worker', 'model', 'harness']);
  if (!parsed) return undefined;
  const start = reader.issues.length;
  const worker = reader.text(parsed.fields.worker, `${path}.worker`, true);
  const model = reader.text(parsed.fields.model, `${path}.model`, false);
  let harness: OpenFactoryWorkerOverride['harness'];
  if (parsed.fields.harness !== undefined) {
    const harnessValue = reader.object(
      parsed.fields.harness,
      `${path}.harness`,
      ['type', 'model', 'auth'],
    );
    if (harnessValue) {
      const type = reader.text(
        harnessValue.fields.type,
        `${path}.harness.type`,
        true,
      );
      const harnessModel = reader.text(
        harnessValue.fields.model,
        `${path}.harness.model`,
        true,
      );
      let auth: OpenFactoryHarnessAuth | null | undefined;
      if (harnessValue.fields.auth === null) auth = null;
      else if (harnessValue.fields.auth !== undefined) {
        const authValue = reader.object(
          harnessValue.fields.auth,
          `${path}.harness.auth`,
          ['source', 'secretName'],
        );
        if (authValue) {
          const { source, secretName } = authValue.fields;
          if (source !== 'secret' && source !== 'environment')
            reader.issue(
              `${path}.harness.auth.source`,
              'must be secret or environment',
            );
          else if (source === 'secret' && !nonEmpty(secretName))
            reader.issue(
              `${path}.harness.auth.secretName`,
              'is required when source is secret',
            );
          else if (source === 'environment' && secretName !== undefined)
            reader.issue(
              `${path}.harness.auth.secretName`,
              'is not allowed when source is environment',
            );
          else
            auth = {
              source,
              ...(typeof secretName === 'string' ? { secretName } : {}),
              extensions: authValue.extensions,
            };
        }
      }
      if (type && harnessModel)
        harness = {
          type,
          model: harnessModel,
          ...(auth !== undefined ? { auth } : {}),
          extensions: harnessValue.extensions,
        };
    }
  }
  if ((model === undefined) === (parsed.fields.harness === undefined))
    reader.issue(path, 'must declare exactly one of model or harness');
  if (reader.issues.length > start || !worker) return undefined;
  return {
    worker,
    ...(model !== undefined ? { model } : {}),
    ...(harness ? { harness } : {}),
    extensions: parsed.extensions,
  };
}

function readRepoRef(
  reader: Reader,
  value: unknown,
  path: string,
): OpenFactoryRepoRef | undefined {
  if (typeof value === 'string') {
    if (!OPEN_FACTORY_SHORTHAND_REPO_REF.test(value)) {
      reader.issue(
        path,
        'must be <host>:<owner>/<repo>@<full 40-character commit>',
      );
      return undefined;
    }
    return value;
  }
  const parsed = reader.object(value, path, [
    'codeForge',
    'owner',
    'repo',
    'ref',
  ]);
  if (!parsed) return undefined;
  const start = reader.issues.length;
  const codeForge = reader.text(
    parsed.fields.codeForge,
    `${path}.codeForge`,
    true,
  );
  const { owner, repo, ref } = parsed.fields;
  if (typeof owner !== 'string' || !OWNER.test(owner))
    reader.issue(`${path}.owner`, 'must be an owner or nested namespace');
  if (typeof repo !== 'string' || !REPO.test(repo))
    reader.issue(`${path}.repo`, 'must be one repository name');
  if (typeof ref !== 'string' || !SHA.test(ref))
    reader.issue(`${path}.ref`, 'must be a full 40-character commit');
  if (reader.issues.length > start || !codeForge) return undefined;
  return {
    codeForge,
    owner: owner as string,
    repo: repo as string,
    ref: ref as string,
    extensions: parsed.extensions,
  };
}

function readTask(reader: Reader, value: unknown): OpenFactoryTask | undefined {
  const parsed = reader.object(value, '', [
    'title',
    'prompt',
    'successCriteria',
    'tags',
    'startingRepoRefs',
  ]);
  if (!parsed) return undefined;
  const { fields, extensions } = parsed;
  const start = reader.issues.length;
  const title = reader.text(fields.title, 'title', true);
  const prompt = reader.text(fields.prompt, 'prompt', true);
  const successCriteria = reader.text(
    fields.successCriteria,
    'successCriteria',
    true,
  );
  let tags: string[] | undefined;
  if (fields.tags !== undefined) {
    if (
      !Array.isArray(fields.tags) ||
      !fields.tags.every((tag) => typeof tag === 'string')
    )
      reader.issue('tags', 'must be a list of text');
    else tags = [...fields.tags];
  }
  let startingRepoRefs: OpenFactoryRepoRef[] | undefined;
  if (fields.startingRepoRefs !== undefined) {
    if (!Array.isArray(fields.startingRepoRefs))
      reader.issue('startingRepoRefs', 'must be a list');
    else
      startingRepoRefs = fields.startingRepoRefs.flatMap((entry, index) => {
        const ref = readRepoRef(reader, entry, `startingRepoRefs[${index}]`);
        return ref ? [ref] : [];
      });
  }
  if (reader.issues.length > start || !title || !prompt || !successCriteria)
    return undefined;
  return {
    title,
    prompt,
    successCriteria,
    ...(tags ? { tags } : {}),
    ...(startingRepoRefs ? { startingRepoRefs } : {}),
    extensions,
  };
}

/** `benchmarks/<slug>/suite.yaml` → `<slug>`; any other name → undefined. */
function suiteSlugFromPath(name: string): string | undefined {
  const parts = name.split('/');
  if (parts.length < 2) return undefined;
  const slug = parts[parts.length - 2];
  return slug && FILE_SLUG.test(slug) && !slug.includes('..')
    ? slug
    : undefined;
}

function baseName(name: string): string {
  return name.split(/[\\/]/).pop() ?? name;
}

interface OpenFactoryReadResult {
  benchmark?: OpenFactoryBenchmark;
  /** Parts that validated, even when others did not. */
  suite?: OpenFactorySuite;
  suiteSlug?: string;
  tasks: Array<{ slug: string; task: OpenFactoryTask }>;
  issues: TaskBenchmarkIssue[];
}

/**
 * Reads one suite file and its task files. `fallbackSuiteSlug` names the
 * suite directory when the suite file was not sent with its path.
 */
export function readOpenFactoryBenchmark(
  files: ReadonlyArray<{ name: string; content: string }>,
  fallbackSuiteSlug: string,
): OpenFactoryReadResult {
  const issues: TaskBenchmarkIssue[] = [];
  const request = new Reader('request');
  const suiteFiles = files.filter(
    (file) => baseName(file.name) === 'suite.yaml',
  );
  if (suiteFiles.length !== 1)
    request.issue(
      'files',
      suiteFiles.length === 0
        ? 'must include one suite.yaml'
        : 'must include only one suite.yaml',
    );
  let suite: OpenFactorySuite | undefined;
  let suiteSlug: string | undefined;
  const suiteFile = suiteFiles.length === 1 ? suiteFiles[0] : undefined;
  if (suiteFile) {
    const reader = new Reader(suiteFile.name);
    const value = readYaml(reader, suiteFile.content);
    if (reader.issues.length === 0) suite = readSuite(reader, value);
    issues.push(...reader.issues);
    suiteSlug = suiteSlugFromPath(suiteFile.name) ?? fallbackSuiteSlug;
  }
  const tasks: Array<{ slug: string; task: OpenFactoryTask }> = [];
  const taskFiles = new Map<string, string>();
  for (const file of files) {
    const name = baseName(file.name);
    if (name === 'suite.yaml') continue;
    const reader = new Reader(file.name);
    const match = /^(.+)\.yaml$/.exec(name);
    const slug = match?.[1];
    if (!slug || !FILE_SLUG.test(slug) || slug.includes('..')) {
      reader.issue(
        '',
        'must be named <task-slug>.yaml with letters, digits, dots, hyphens or underscores',
      );
      issues.push(...reader.issues);
      continue;
    }
    if (taskFiles.has(slug)) {
      reader.issue('', `repeats the task file for ${slug}`);
      issues.push(...reader.issues);
      continue;
    }
    taskFiles.set(slug, file.name);
    const value = readYaml(reader, file.content);
    const task =
      reader.issues.length === 0 ? readTask(reader, value) : undefined;
    issues.push(...reader.issues);
    if (task) tasks.push({ slug, task });
  }
  if (suite) {
    const listed = suite.tasks ?? [];
    for (const slug of listed)
      if (!taskFiles.has(slug))
        request.issue('files', `has no task file for ${slug}`);
    for (const [slug, name] of taskFiles)
      if (!listed.includes(slug))
        issues.push({
          file: name,
          path: '',
          message: 'is not listed in the suite tasks',
        });
  }
  issues.unshift(...request.issues);
  const ordered = suite?.tasks
    ? suite.tasks.flatMap((slug) => {
        const entry = tasks.find((task) => task.slug === slug);
        return entry ? [entry] : [];
      })
    : tasks;
  return {
    ...(suite && suiteSlug && issues.length === 0
      ? { benchmark: { suiteSlug, suite, tasks: ordered } }
      : {}),
    ...(suite ? { suite } : {}),
    ...(suiteSlug ? { suiteSlug } : {}),
    tasks: ordered,
    issues,
  };
}

// ---------------------------------------------------------------------------
// Inspection view

/** The shorthand form of any starting reference, for display and comparison. */
function repoRefShorthand(ref: OpenFactoryRepoRef): string {
  return typeof ref === 'string'
    ? ref
    : `${ref.codeForge}:${ref.owner}/${ref.repo}@${ref.ref}`;
}

function repoRefCommit(ref: OpenFactoryRepoRef): string {
  return (
    typeof ref === 'string' ? (ref.split('@').pop() ?? '') : ref.ref
  ).toLowerCase();
}

function inspectedTask(
  slug: string,
  task: OpenFactoryTask,
  thisTaskCommit: string | undefined,
): TaskBenchmarkInspectedTask {
  const refs = task.startingRepoRefs ?? [];
  return {
    slug,
    title: task.title,
    prompt: task.prompt,
    successCriteria: task.successCriteria,
    tags: task.tags ?? [],
    startingRepoRefs: refs.map(repoRefShorthand),
    pinned: refs.length > 0,
    matchesThisTask:
      thisTaskCommit !== undefined &&
      refs.some((ref) => repoRefCommit(ref) === thisTaskCommit),
  };
}

function inspectedConfiguration(
  configuration: OpenFactoryConfiguration,
): TaskBenchmarkInspectedConfiguration {
  return {
    name: configuration.name,
    workers: (configuration.workers ?? []).map((override) => ({
      worker: override.worker,
      ...(override.model !== undefined ? { model: override.model } : {}),
      ...(override.harness
        ? {
            harness: {
              type: override.harness.type,
              model: override.harness.model,
            },
          }
        : {}),
    })),
    mapping: 'required',
  };
}

/**
 * What the inspection answers. `thisTaskCommit` is the Task's recorded
 * starting commit, when it has one, so a matching file can say so.
 */
export function inspectOpenFactoryBenchmark(
  files: ReadonlyArray<{ name: string; content: string }>,
  options: { fallbackSuiteSlug: string; thisTaskCommit?: string },
): TaskBenchmarkInspectView {
  const issues: TaskBenchmarkIssue[] = [];
  if (files.length > TASK_BENCHMARK_LIMITS.inspectFiles)
    issues.push({
      file: 'request',
      path: 'files',
      message: `must hold at most ${TASK_BENCHMARK_LIMITS.inspectFiles} files`,
    });
  const read =
    issues.length === 0
      ? readOpenFactoryBenchmark(files, options.fallbackSuiteSlug)
      : { tasks: [], issues: [] as TaskBenchmarkIssue[] };
  issues.push(...read.issues);
  const thisTaskCommit = options.thisTaskCommit?.toLowerCase();
  const view: TaskBenchmarkInspectView = {
    valid: issues.length === 0 && read.benchmark !== undefined,
    ...(read.suite && read.suiteSlug
      ? {
          suite: {
            slug: read.suiteSlug,
            name: read.suite.name,
            ...(read.suite.description !== undefined
              ? { description: read.suite.description }
              : {}),
            target:
              'worker' in read.suite.target
                ? { kind: 'worker' as const, worker: read.suite.target.worker }
                : 'stage' in read.suite.target
                  ? { kind: 'stage' as const, stage: read.suite.target.stage }
                  : { kind: 'task' as const },
            taskSlugs: read.suite.tasks ?? [],
            ...(read.suite.correctnessScorer
              ? {
                  correctnessScorer: {
                    ...(read.suite.correctnessScorer.runner !== undefined
                      ? { runner: read.suite.correctnessScorer.runner }
                      : {}),
                    ...(read.suite.correctnessScorer.model !== undefined
                      ? { model: read.suite.correctnessScorer.model }
                      : {}),
                  },
                }
              : {}),
          },
        }
      : {}),
    tasks: read.tasks.map(({ slug, task }) =>
      inspectedTask(slug, task, thisTaskCommit),
    ),
    configurations: (read.suite?.configurations ?? []).map(
      inspectedConfiguration,
    ),
    issues,
  };
  if (view.valid && read.benchmark) {
    const rendered = renderOpenFactoryBenchmark(read.benchmark);
    const reread = readOpenFactoryBenchmark(
      rendered.map((file) => ({ name: file.path, content: file.content })),
      read.benchmark.suiteSlug,
    );
    const byBaseName = new Map(
      rendered.map((file) => [baseName(file.path), file.content]),
    );
    view.roundTrip = {
      stable:
        reread.benchmark !== undefined &&
        sameOpenFactoryBenchmark(read.benchmark, reread.benchmark),
      canonicalFiles: files
        .filter((file) => byBaseName.get(baseName(file.name)) === file.content)
        .map((file) => file.name),
      files: rendered,
    };
  }
  return view;
}
