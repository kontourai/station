import {
  TASK_BENCHMARK_LIMITS,
  TASK_BENCHMARK_PREVIEW_ID,
  type TaskBenchmarkCaseFields,
  type TaskBenchmarkDraftView,
  type TaskBenchmarkExportRequest,
  type TaskBenchmarkExportView,
  type TaskBenchmarkFieldIssue,
  type TaskBenchmarkFile,
  type TaskBenchmarkInspectView,
  type TaskBenchmarkPrivacyFinding,
  type TaskBenchmarkStartingPoint,
  type TaskBenchmarkUnpinnedReason,
} from '@kontourai/station-contracts/task-benchmark';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  type ApiRequestScope,
  authenticatedFetch,
} from '@kontourai/station-sdk/client';
import { Checkbox, Field, Input, Textarea } from '@kontourai/ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { errorText } from '../../utils/errorText';
import './TaskBenchmarkPanel.css';

class TaskBenchmarkRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly details: {
      issues?: TaskBenchmarkFieldIssue[];
      findings?: TaskBenchmarkPrivacyFinding[];
    } = {},
  ) {
    super('Benchmark request failed.');
    this.name = 'TaskBenchmarkRequestError';
  }
}

function benchmarkErrorText(error: unknown): string {
  if (!(error instanceof TaskBenchmarkRequestError)) return errorText(error);
  switch (error.code) {
    case 'feature_preview_disabled':
      return 'Turn on this preview in Settings.';
    case 'task_benchmark_not_permitted':
      return 'Only the Station operator can do this in person.';
    case 'task_benchmark_task_changed':
      return 'This Task changed. Reopen it.';
    case 'task_benchmark_not_done':
      return 'Only a done Task can become a benchmark case.';
    case 'task_benchmark_too_large':
      return 'Choose one suite and up to 50 tasks, at most 128 KiB per file and 1 MiB total.';
    case 'task_benchmark_invalid':
      return 'Check the benchmark fields and file names.';
    case 'task_benchmark_privacy':
      return 'Remove credentials and paths on this computer.';
    default:
      return error.status === 404
        ? 'This Station doesn’t support Task benchmarks. Try updating the host.'
        : errorText(error);
  }
}

async function benchmarkRequest<T>(
  scope: ApiRequestScope,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await authenticatedFetch(
    `${scope.apiBase}/api/tasks/${path}`,
    {
      method: body === undefined ? 'GET' : 'POST',
      requestScope: scope,
      // Neither POST changes state: one renders files, the other reads them.
      readOnly: true,
      ...(body !== undefined
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
      ...(signal ? { signal } : {}),
    },
  );
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  const envelope = (
    typeof payload === 'object' && payload !== null ? payload : {}
  ) as {
    success?: unknown;
    data?: unknown;
    code?: unknown;
    issues?: TaskBenchmarkFieldIssue[];
    findings?: TaskBenchmarkPrivacyFinding[];
  };
  if (!response.ok || envelope.success !== true)
    throw new TaskBenchmarkRequestError(
      response.status,
      typeof envelope.code === 'string' ? envelope.code : undefined,
      {
        ...(Array.isArray(envelope.issues) ? { issues: envelope.issues } : {}),
        ...(Array.isArray(envelope.findings)
          ? { findings: envelope.findings }
          : {}),
      },
    );
  return envelope.data as T;
}

const UNPINNED_WORDS: Record<TaskBenchmarkUnpinnedReason, string> = {
  'no-task-worktree':
    'This Task ran without its own worktree, so Station has no recorded starting commit.',
  'worktree-record-unreadable':
    'Station couldn’t read this Task’s worktree record.',
  'base-commit-not-recorded':
    'This Task’s worktree record has no starting commit. Older records don’t.',
  'commit-not-found':
    'The recorded starting commit is no longer in the repository.',
  'remote-not-recognized':
    'No remote of the repository names a hosted repository.',
  'excluded-by-person': 'You left the starting commit out.',
};

const SEEN_WORDS = {
  yes: 'Seen on the remote at its last fetch.',
  no: 'Not seen on the remote at its last fetch. A replay may not be able to fetch it.',
  unknown: 'Station couldn’t tell whether the remote has it.',
} as const;

const FIELD_LABELS: Record<string, string> = {
  suiteName: 'Suite name',
  suiteSlug: 'Suite folder',
  taskSlug: 'Task file name',
  description: 'Suite description',
  title: 'Task title',
  prompt: 'Prompt',
  successCriteria: 'Success criteria',
  tags: 'Tags',
};

const FINDING_WORDS = {
  credential: 'Remove the credential-like value.',
  'local-path': 'Remove the path on this computer.',
} as const;

/** Field hint or error text with an id the control can name. */
function described(controlId: string, hint?: string, error?: string) {
  if (error)
    return {
      error: <span id={`${controlId}-error`}>{error}</span>,
      describedBy: `${controlId}-error`,
    };
  if (hint)
    return {
      hint: <span id={`${controlId}-hint`}>{hint}</span>,
      describedBy: `${controlId}-hint`,
    };
  return {};
}

function exportRequest(
  task: TaskRecord,
  fields: TaskBenchmarkCaseFields,
  includeStartingRef: boolean,
): TaskBenchmarkExportRequest {
  return { taskCreatedAt: task.createdAt, ...fields, includeStartingRef };
}

function tagsFrom(text: string): string[] {
  return text
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function downloadFile(file: TaskBenchmarkFile) {
  const url = URL.createObjectURL(
    new Blob([file.content], { type: 'application/yaml;charset=utf-8' }),
  );
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.path.split('/').pop() ?? 'benchmark.yaml';
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // The browser may still be opening the blob after the click task ends.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * #6583: a done Task's **Benchmark case**, for the Station operator in
 * person. Shown only with the `open-factory-benchmarks` preview on; the host
 * refuses everyone else. Nothing is saved: the person downloads exactly the
 * files they previewed.
 */
export function TaskBenchmarkPanel({ task }: { task: TaskRecord }) {
  const flags = useSurfaceVisibilityFlags();
  const scope = useHostRequestAuthorityScope();
  if (!flags.has(TASK_BENCHMARK_PREVIEW_ID) || !scope || task.status !== 'done')
    return null;
  return (
    <TaskBenchmarkForScope
      key={`${scope.apiBase}:${scope.authorityKey}:${task.id}:${task.createdAt}`}
      scope={scope}
      task={task}
    />
  );
}

function TaskBenchmarkForScope({
  scope,
  task,
}: {
  scope: ApiRequestScope;
  task: TaskRecord;
}) {
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const draft = useQuery({
    queryKey: [
      'task-benchmark-draft',
      scope.apiBase,
      scope.authorityKey,
      task.id,
      task.createdAt,
    ],
    enabled: open,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) =>
      benchmarkRequest<TaskBenchmarkDraftView>(
        scope,
        `${encodeURIComponent(task.id)}/benchmark/open-factory?taskCreatedAt=${encodeURIComponent(task.createdAt)}`,
        undefined,
        signal,
      ),
  });
  return (
    <section
      className="task-workspace__section task-benchmark"
      aria-labelledby={titleId}
      data-testid="task-benchmark-panel"
    >
      <div className="task-workspace__section-heading">
        <div>
          <h3 id={titleId} className="task-workspace__section-title">
            Benchmark case
          </h3>
          <p>Download a case to compare agents on this work.</p>
        </div>
      </div>
      {!open ? (
        <ActionRow
          overflowLabel="More benchmark actions"
          primary={
            <Button size="sm" onClick={() => setOpen(true)}>
              Create benchmark case
            </Button>
          }
        />
      ) : draft.isLoading ? (
        <SkeletonBlock label="Reading the Task for a benchmark case" />
      ) : draft.error || !draft.data ? (
        <ErrorState
          variant="compact"
          title="Couldn’t start a benchmark case"
          description={benchmarkErrorText(draft.error)}
          action={
            <Button
              size="sm"
              pending={draft.isFetching}
              onClick={() => void draft.refetch()}
            >
              Retry
            </Button>
          }
        />
      ) : (
        <BenchmarkCaseForm
          scope={scope}
          task={task}
          draft={draft.data}
          onClose={() => setOpen(false)}
        />
      )}
      {open ? <BenchmarkFileCheck scope={scope} task={task} /> : null}
    </section>
  );
}

function StartingPointSummary({
  startingPoint,
}: {
  startingPoint: TaskBenchmarkStartingPoint;
}) {
  if (startingPoint.state === 'unpinned')
    return (
      <div
        className="task-benchmark__starting"
        data-testid="task-benchmark-start"
      >
        <StatusChip tone="caution">Not pinned</StatusChip>
        <p>
          {UNPINNED_WORDS[startingPoint.reason]} You can inspect this case, but
          it can’t be replayed reproducibly.
        </p>
      </div>
    );
  return (
    <div
      className="task-benchmark__starting"
      data-testid="task-benchmark-start"
    >
      <StatusChip tone="positive">Pinned</StatusChip>
      <code className="task-benchmark__ref">{startingPoint.ref.ref}</code>
      <p>
        Recorded when Station created this Task’s worktree.{' '}
        {SEEN_WORDS[startingPoint.ref.seenOnRemote]}
      </p>
    </div>
  );
}

function BenchmarkCaseForm({
  scope,
  task,
  draft,
  onClose,
}: {
  scope: ApiRequestScope;
  task: TaskRecord;
  draft: TaskBenchmarkDraftView;
  onClose: () => void;
}) {
  const id = useId();
  const [fields, setFields] = useState<TaskBenchmarkCaseFields>(draft.fields);
  const [tagText, setTagText] = useState(draft.fields.tags.join(', '));
  const pinned = draft.startingPoint.state === 'pinned';
  const [includeStartingRef, setIncludeStartingRef] = useState(pinned);
  const current = exportRequest(
    task,
    { ...fields, tags: tagsFrom(tagText) },
    includeStartingRef,
  );
  const currentKey = JSON.stringify(current);
  const render = useMutation({
    mutationFn: (request: TaskBenchmarkExportRequest) =>
      benchmarkRequest<TaskBenchmarkExportView>(
        scope,
        `${encodeURIComponent(task.id)}/benchmark/open-factory/export`,
        request,
      ),
  });
  const [renderedKey, setRenderedKey] = useState<string>();
  const preview =
    render.data && renderedKey === currentKey ? render.data : undefined;
  const stale = Boolean(render.data) && renderedKey !== currentKey;
  const dirty =
    JSON.stringify({ ...fields, tags: tagsFrom(tagText) }) !==
      JSON.stringify(draft.fields) || Boolean(render.data);
  const { guard, DiscardModal } = useUnsavedGuard(dirty);
  const refusal =
    render.error instanceof TaskBenchmarkRequestError
      ? render.error
      : undefined;
  const failedForCurrent = renderedKey === currentKey;
  const fieldError = (
    field: keyof TaskBenchmarkCaseFields,
  ): string | undefined => {
    if (!failedForCurrent || !refusal) {
      const suggested = draft.findings.find(
        (finding) =>
          finding.field === field && fields[field] === draft.fields[field],
      );
      return suggested ? FINDING_WORDS[suggested.kind] : undefined;
    }
    const issue = refusal.details.issues?.find(
      (entry) => entry.field === field,
    );
    if (issue) return issue.message;
    const finding = refusal.details.findings?.find(
      (entry) => entry.field === field,
    );
    return finding ? FINDING_WORDS[finding.kind] : undefined;
  };
  const set =
    (field: keyof Omit<TaskBenchmarkCaseFields, 'tags'>) =>
    (event: { target: { value: string } }) =>
      setFields((previous) => ({ ...previous, [field]: event.target.value }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setRenderedKey(currentKey);
    render.mutate(current);
  };
  const text = (
    field: keyof Omit<TaskBenchmarkCaseFields, 'tags'>,
    limit: number,
    options: { required?: boolean; hint?: string; multiline?: boolean } = {},
  ) => {
    const error = fieldError(field);
    const controlId = `${id}-${field}`;
    const note = described(controlId, options.hint, error);
    const control = {
      id: controlId,
      value: fields[field],
      maxLength: limit,
      required: options.required,
      invalid: Boolean(error),
      'aria-describedby': note.describedBy,
      onChange: set(field),
    };
    return (
      <Field
        label={FIELD_LABELS[field] ?? field}
        htmlFor={controlId}
        required={options.required}
        hint={note.hint}
        error={note.error}
      >
        {options.multiline ? (
          <Textarea {...control} rows={field === 'prompt' ? 6 : 4} />
        ) : (
          <Input {...control} />
        )}
      </Field>
    );
  };
  const L = TASK_BENCHMARK_LIMITS;
  const tagsError = fieldError('tags');
  const tagsNote = described(
    `${id}-tags`,
    'Separate tags with commas.',
    tagsError,
  );
  return (
    <form className="task-benchmark__form content-stack" onSubmit={submit}>
      {draft.redactedFields.length ? (
        <p className="task-benchmark__note" role="status">
          {`Station removed credential-like values from the suggested ${draft.redactedFields
            .map((field) => FIELD_LABELS[field]?.toLowerCase() ?? field)
            .join(' and ')}.`}
        </p>
      ) : null}
      {text('suiteName', L.suiteNameChars, { required: true })}
      {text('title', L.titleChars, { required: true })}
      {text('prompt', L.promptChars, {
        required: true,
        multiline: true,
        hint: 'What the agent is asked to do. Suggested from this Task’s description.',
      })}
      {text('successCriteria', L.successCriteriaChars, {
        required: true,
        multiline: true,
        hint: 'How to judge a run, kept separate from the prompt. Station never fills this from the Task’s result.',
      })}
      <Field
        label="Tags"
        htmlFor={`${id}-tags`}
        hint={tagsNote.hint}
        error={tagsNote.error}
      >
        <Input
          id={`${id}-tags`}
          value={tagText}
          invalid={Boolean(tagsError)}
          aria-describedby={tagsNote.describedBy}
          onChange={(event) => setTagText(event.target.value)}
        />
      </Field>
      <details
        className="task-benchmark__more"
        open={
          Boolean(
            fieldError('suiteSlug') ||
              fieldError('taskSlug') ||
              fieldError('description'),
          ) || undefined
        }
      >
        <summary>Suite description and file names</summary>
        <div className="content-stack">
          {text('description', L.descriptionChars, { multiline: true })}
          {text('suiteSlug', L.slugChars, {
            required: true,
            hint: 'Folder under benchmarks/. Lowercase letters, digits and hyphens.',
          })}
          {text('taskSlug', L.slugChars, {
            required: true,
            hint: 'File name under tasks/, without .yaml.',
          })}
        </div>
      </details>
      <fieldset className="task-benchmark__fieldset">
        <legend>Starting repository</legend>
        <StartingPointSummary startingPoint={draft.startingPoint} />
        {pinned ? (
          <Checkbox
            label="Include starting commit"
            checked={includeStartingRef}
            onChange={(event) => setIncludeStartingRef(event.target.checked)}
          />
        ) : null}
      </fieldset>
      <details className="task-benchmark__more">
        <summary>Never included</summary>
        <p>
          Chats, tool output, Task memory, attachments, results and the final
          commit stay out of the files.
        </p>
      </details>
      {render.error &&
      failedForCurrent &&
      !refusal?.details.issues &&
      !refusal?.details.findings ? (
        <ErrorState
          variant="compact"
          title="Couldn’t prepare the files"
          description={benchmarkErrorText(render.error)}
        />
      ) : null}
      <ActionRow
        overflowLabel="More benchmark case actions"
        primary={
          <Button
            type="submit"
            variant="primary"
            size="sm"
            pending={render.isPending}
          >
            Preview files
          </Button>
        }
        secondary={
          <Button size="sm" onClick={() => guard(onClose)}>
            Close
          </Button>
        }
      />
      {stale ? (
        <p className="task-benchmark__note" role="status">
          Fields changed. Preview again to download.
        </p>
      ) : null}
      {preview ? <PreviewFiles view={preview} /> : null}
      <DiscardModal />
    </form>
  );
}

function PreviewFiles({ view }: { view: TaskBenchmarkExportView }) {
  return (
    <div
      className="task-benchmark__files content-stack"
      data-testid="task-benchmark-preview"
    >
      <p role="status">
        {view.startingPoint.state === 'pinned'
          ? 'These are the exact files. The task is pinned to its starting commit.'
          : 'These are the exact files. The task is not pinned, so it can’t be replayed reproducibly.'}
      </p>
      {view.files.map((file) => (
        <figure className="task-benchmark__file" key={file.path}>
          <figcaption>
            <code>{file.path}</code>
            <span className="task-benchmark__meta">
              {`${file.bytes} bytes · SHA-256 ${file.sha256.slice(0, 12)}`}
            </span>
          </figcaption>
          <pre className="task-benchmark__content">{file.content}</pre>
          <ActionRow
            overflowLabel={`More actions for ${file.path}`}
            primary={
              <Button size="sm" onClick={() => downloadFile(file)}>
                {`Download ${file.path.split('/').pop()}`}
              </Button>
            }
          />
        </figure>
      ))}
    </div>
  );
}

async function readFiles(
  list: FileList,
): Promise<{ name: string; content: string }[]> {
  const files = Array.from(list);
  const limits = TASK_BENCHMARK_LIMITS;
  if (
    files.length > limits.inspectFiles ||
    files.some((file) => file.size > limits.inspectFileBytes) ||
    files.reduce((bytes, file) => bytes + file.size, 0) >
      limits.inspectRequestBytes
  ) {
    throw new TaskBenchmarkRequestError(413, 'task_benchmark_too_large');
  }
  return Promise.all(
    files.map(async (file) => ({
      name: file.webkitRelativePath || file.name,
      content: await file.text(),
    })),
  );
}

function BenchmarkFileCheck({
  scope,
  task,
}: {
  scope: ApiRequestScope;
  task: TaskRecord;
}) {
  const id = useId();
  const inspect = useMutation({
    mutationFn: async (list: FileList) =>
      benchmarkRequest<TaskBenchmarkInspectView>(
        scope,
        `${encodeURIComponent(task.id)}/benchmark/open-factory/inspect`,
        { taskCreatedAt: task.createdAt, files: await readFiles(list) },
      ),
  });
  const view = inspect.data;
  return (
    <details className="task-benchmark__more task-benchmark__check">
      <summary>Check benchmark files</summary>
      <div className="content-stack">
        <p>
          Choose suite.yaml and its task files. Station checks them without
          saving or running them.
        </p>
        <Field label="Benchmark files" htmlFor={`${id}-files`}>
          <input
            id={`${id}-files`}
            type="file"
            accept=".yaml"
            multiple
            disabled={inspect.isPending}
            onChange={(event) => {
              const list = event.currentTarget.files;
              if (list?.length) inspect.mutate(list);
            }}
          />
        </Field>
        {inspect.isPending ? (
          <SkeletonBlock label="Checking benchmark files" />
        ) : null}
        {inspect.error ? (
          <ErrorState
            variant="compact"
            title="Couldn’t check the files"
            description={benchmarkErrorText(inspect.error)}
          />
        ) : null}
        {view ? <InspectionResult view={view} /> : null}
      </div>
    </details>
  );
}

function InspectionResult({ view }: { view: TaskBenchmarkInspectView }) {
  return (
    <div
      className="content-stack"
      data-testid="task-benchmark-inspection"
      aria-live="polite"
    >
      <p>
        <StatusChip tone={view.valid ? 'positive' : 'negative'}>
          {view.valid
            ? 'Readable'
            : `${view.issues.length} ${view.issues.length === 1 ? 'problem' : 'problems'}`}
        </StatusChip>{' '}
        {view.suite ? `Suite “${view.suite.name}”` : 'No readable suite'}
        {view.suite?.target.kind === 'task'
          ? ' · whole task'
          : view.suite?.target.kind === 'worker'
            ? ` · worker ${view.suite.target.worker}`
            : view.suite?.target.kind === 'stage'
              ? ` · stage ${view.suite.target.stage}`
              : ''}
      </p>
      {view.issues.length ? (
        <ul className="task-benchmark__issues">
          {view.issues.map((issue, index) => (
            <li key={`${issue.file}:${issue.path}:${index}`}>
              <code>{issue.file}</code>
              {issue.path ? (
                <>
                  {' '}
                  <code>{issue.path}</code>
                </>
              ) : null}{' '}
              {issue.message}
            </li>
          ))}
        </ul>
      ) : null}
      {view.tasks.length ? (
        <ul className="task-benchmark__tasks">
          {view.tasks.map((item) => (
            <li key={item.slug}>
              <strong>{item.title}</strong> <code>{item.slug}</code>{' '}
              <StatusChip tone={item.pinned ? 'positive' : 'caution'}>
                {item.pinned ? 'Pinned' : 'Not pinned'}
              </StatusChip>
              {item.matchesThisTask ? (
                <span> · starts at this Task’s commit</span>
              ) : null}
              {!item.pinned ? (
                <span> · inspectable, not reproducible</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {view.configurations.length ? (
        <ul className="task-benchmark__configurations">
          {view.configurations.map((configuration) => (
            <li key={configuration.name}>
              <strong>{configuration.name}</strong>{' '}
              {configuration.workers
                .map(
                  (worker) =>
                    `${worker.worker}: ${worker.model ?? `${worker.harness?.type} ${worker.harness?.model}`}`,
                )
                .join(', ')}{' '}
              <StatusChip tone="caution">Needs a Station mapping</StatusChip>
            </li>
          ))}
        </ul>
      ) : null}
      {view.roundTrip ? (
        <p>
          {view.roundTrip.stable
            ? 'Station’s rewrite of these files reads back the same.'
            : 'Station’s rewrite of these files does not read back the same.'}{' '}
          {view.roundTrip.canonicalFiles.length === view.roundTrip.files.length
            ? 'The files already match Station’s formatting.'
            : view.roundTrip.stable
              ? 'Some files are laid out differently from Station’s rewrite.'
              : null}
        </p>
      ) : null}
      <p className="task-benchmark__meta">
        Running benchmarks and mapping configurations aren’t available yet.
      </p>
    </div>
  );
}
