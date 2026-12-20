/**
 * A done Task as one Open Factory benchmark case (#6583): the suggested
 * fields a person edits, the privacy checks that block export, and the exact
 * files the export answers.
 *
 * Only these Task facts feed a suggestion: its title and description. The
 * success criteria are always the person's own words. Transcripts, tool
 * output, Task memory, attachments, outputs and the Task's final commit are
 * never read here, so they cannot reach a file.
 *
 * Privacy checks never rewrite what the person sent. A suggestion has known
 * credential shapes removed and says which fields changed; an export with a
 * credential shape or a local path from this host is refused, naming the
 * field but never echoing the matched text.
 */
import {
  isTaskBenchmarkSlug,
  OPEN_FACTORY_SPEC_REVISION,
  OPEN_FACTORY_SPEC_VERSION,
  TASK_BENCHMARK_LIMITS,
  type TaskBenchmarkCaseFields,
  type TaskBenchmarkDraftView,
  type TaskBenchmarkExportRequest,
  type TaskBenchmarkExportView,
  type TaskBenchmarkFieldIssue,
  type TaskBenchmarkPrivacyFinding,
  type TaskBenchmarkStartingPoint,
  type TaskBenchmarkTextField,
  taskBenchmarkSlugFrom,
} from '@kontourai/station-contracts/task-benchmark';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  containsKnownCredential,
  redactSecrets,
} from '@kontourai/station-shared/redaction';
import {
  type OpenFactoryBenchmark,
  renderOpenFactoryBenchmark,
} from './open-factory-benchmark.js';

const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

function hasCredential(text: string): boolean {
  return containsKnownCredential(text) || PRIVATE_KEY_BLOCK.test(text);
}

/**
 * Roots worth refusing, longest first. A root needs two path segments, so a
 * filesystem root or a short top-level folder does not flag ordinary text.
 */
function usableRoots(roots: readonly string[]): string[] {
  return [
    ...new Set(
      roots
        .map((root) => root.trim().replace(/[\\/]+$/, ''))
        .filter((root) => root.split(/[\\/]/).filter(Boolean).length >= 2),
    ),
  ].sort((a, b) => b.length - a.length);
}

/**
 * Local roots are this host's own: the home directory, the Project folder
 * and the Task worktree and repository paths. A path from another machine is
 * not recognized.
 */
function hasLocalPath(text: string, roots: readonly string[]): boolean {
  return roots.some((root) => text.includes(root));
}

export function taskBenchmarkPrivacyFindings(
  fields: Partial<Record<TaskBenchmarkTextField, string | readonly string[]>>,
  localRoots: readonly string[],
): TaskBenchmarkPrivacyFinding[] {
  const roots = usableRoots(localRoots);
  const findings: TaskBenchmarkPrivacyFinding[] = [];
  for (const [field, value] of Object.entries(fields) as Array<
    [TaskBenchmarkTextField, string | readonly string[] | undefined]
  >) {
    if (value === undefined) continue;
    const text = typeof value === 'string' ? value : value.join('\n');
    if (hasCredential(text)) findings.push({ field, kind: 'credential' });
    if (hasLocalPath(text, roots)) findings.push({ field, kind: 'local-path' });
  }
  return findings;
}

function cap(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit).trimEnd();
}

/** The suggestion a person starts from; nothing here is saved. */
export function taskBenchmarkDraft(input: {
  task: Pick<TaskRecord, 'id' | 'createdAt' | 'title' | 'description'>;
  startingPoint: TaskBenchmarkStartingPoint;
  localRoots: readonly string[];
}): TaskBenchmarkDraftView {
  const { task } = input;
  const redactedFields: TaskBenchmarkTextField[] = [];
  const suggest = (
    field: TaskBenchmarkTextField,
    text: string,
    limit: number,
  ) => {
    // A partial PEM block can still contain key material. Withhold the whole suggestion.
    const redacted = PRIVATE_KEY_BLOCK.test(text) ? '' : redactSecrets(text);
    if (redacted !== text) redactedFields.push(field);
    return cap(redacted.trim(), limit);
  };
  const title = suggest('title', task.title, TASK_BENCHMARK_LIMITS.titleChars);
  const prompt = suggest(
    'prompt',
    task.description.trim() || task.title,
    TASK_BENCHMARK_LIMITS.promptChars,
  );
  const suiteName = cap(title, TASK_BENCHMARK_LIMITS.suiteNameChars);
  const taskSlug = taskBenchmarkSlugFrom(title, 'task');
  const fields: TaskBenchmarkCaseFields = {
    suiteName,
    suiteSlug: taskBenchmarkSlugFrom(suiteName, 'station-task-benchmark'),
    taskSlug: taskSlug === 'suite' ? 'task' : taskSlug,
    description: '',
    title,
    prompt,
    successCriteria: '',
    tags: [],
  };
  return {
    taskId: task.id,
    taskCreatedAt: task.createdAt,
    spec: {
      version: OPEN_FACTORY_SPEC_VERSION,
      revision: OPEN_FACTORY_SPEC_REVISION,
    },
    fields,
    redactedFields,
    findings: taskBenchmarkPrivacyFindings(
      { suiteName, title, prompt },
      input.localRoots,
    ),
    startingPoint: input.startingPoint,
  };
}

type TaskBenchmarkExportOutcome =
  | { kind: 'ok'; view: TaskBenchmarkExportView }
  | { kind: 'invalid'; issues: TaskBenchmarkFieldIssue[] }
  | { kind: 'privacy'; findings: TaskBenchmarkPrivacyFinding[] };

function fieldIssues(
  request: TaskBenchmarkCaseFields,
): TaskBenchmarkFieldIssue[] {
  const issues: TaskBenchmarkFieldIssue[] = [];
  const text = (
    field: TaskBenchmarkFieldIssue['field'],
    value: string,
    limit: number,
    required: boolean,
  ) => {
    if (required && !/\S/.test(value))
      issues.push({ field, message: 'Required.' });
    else if (value.length > limit)
      issues.push({ field, message: `Use at most ${limit} characters.` });
  };
  text(
    'suiteName',
    request.suiteName,
    TASK_BENCHMARK_LIMITS.suiteNameChars,
    true,
  );
  text(
    'description',
    request.description,
    TASK_BENCHMARK_LIMITS.descriptionChars,
    false,
  );
  text('title', request.title, TASK_BENCHMARK_LIMITS.titleChars, true);
  text('prompt', request.prompt, TASK_BENCHMARK_LIMITS.promptChars, true);
  text(
    'successCriteria',
    request.successCriteria,
    TASK_BENCHMARK_LIMITS.successCriteriaChars,
    true,
  );
  for (const field of ['suiteSlug', 'taskSlug'] as const)
    if (!isTaskBenchmarkSlug(request[field]))
      issues.push({
        field,
        message:
          'Use lowercase letters, digits and hyphens, starting and ending with a letter or digit.',
      });
  if (request.taskSlug === 'suite')
    issues.push({
      field: 'taskSlug',
      message:
        'Choose a name other than suite to keep the two downloads distinct.',
    });
  const normalize = (value: string) =>
    value.trim().replace(/\s+/g, ' ').toLowerCase();
  const criteria = normalize(request.successCriteria);
  if (criteria && normalize(request.prompt).includes(criteria))
    issues.push({
      field: 'successCriteria',
      message: 'Keep the success criteria out of the agent prompt.',
    });
  if (request.tags.length > TASK_BENCHMARK_LIMITS.tags)
    issues.push({
      field: 'tags',
      message: `Use at most ${TASK_BENCHMARK_LIMITS.tags} tags.`,
    });
  else if (
    request.tags.some(
      (tag) => !/\S/.test(tag) || tag.length > TASK_BENCHMARK_LIMITS.tagChars,
    )
  )
    issues.push({
      field: 'tags',
      message: `Each tag needs text and at most ${TASK_BENCHMARK_LIMITS.tagChars} characters.`,
    });
  else if (
    new Set(request.tags.map((tag) => tag.trim())).size !== request.tags.length
  )
    issues.push({ field: 'tags', message: 'Remove repeated tags.' });
  return issues;
}

/**
 * The exact files for a reviewed case. `startingPoint` is the server's own
 * reading of the Task worktree record; the request can only leave it out.
 */
export function taskBenchmarkExport(input: {
  request: TaskBenchmarkExportRequest;
  startingPoint: TaskBenchmarkStartingPoint;
  localRoots: readonly string[];
  now: Date;
}): TaskBenchmarkExportOutcome {
  const { request } = input;
  const issues = fieldIssues(request);
  if (issues.length) return { kind: 'invalid', issues };
  const findings = taskBenchmarkPrivacyFindings(
    {
      suiteName: request.suiteName,
      description: request.description,
      title: request.title,
      prompt: request.prompt,
      successCriteria: request.successCriteria,
      tags: request.tags,
    },
    input.localRoots,
  );
  if (findings.length) return { kind: 'privacy', findings };
  const startingPoint: TaskBenchmarkStartingPoint =
    request.includeStartingRef || input.startingPoint.state === 'unpinned'
      ? input.startingPoint
      : { state: 'unpinned', reason: 'excluded-by-person' };
  const provenance: Record<string, unknown> = {
    generator: 'Station',
    openFactorySpec: OPEN_FACTORY_SPEC_VERSION,
    openFactorySpecRevision: OPEN_FACTORY_SPEC_REVISION,
    exportedAt: input.now.toISOString(),
    ...(startingPoint.state === 'pinned'
      ? {
          startingRefSource: startingPoint.ref.source,
          startingRefSeenOnRemote: startingPoint.ref.seenOnRemote,
        }
      : { unpinnedReason: startingPoint.reason }),
  };
  const description = request.description.trim();
  const benchmark: OpenFactoryBenchmark = {
    suiteSlug: request.suiteSlug,
    suite: {
      name: request.suiteName.trim(),
      ...(description ? { description } : {}),
      target: { scopeMode: 'task' },
      configurations: [{ name: 'baseline', extensions: {} }],
      tasks: [request.taskSlug],
      extensions: {},
    },
    tasks: [
      {
        slug: request.taskSlug,
        task: {
          title: request.title.trim(),
          prompt: request.prompt,
          successCriteria: request.successCriteria,
          ...(request.tags.length
            ? { tags: request.tags.map((tag) => tag.trim()) }
            : {}),
          ...(startingPoint.state === 'pinned'
            ? { startingRepoRefs: [startingPoint.ref.ref] }
            : {}),
          extensions: { 'x-station': provenance },
        },
      },
    ],
  };
  return {
    kind: 'ok',
    view: { files: renderOpenFactoryBenchmark(benchmark), startingPoint },
  };
}
