import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type {
  TaskBenchmarkInspectView,
  TaskBenchmarkIssue,
} from '@kontourai/station-contracts/task-benchmark';
import {
  TASK_BENCHMARK_REPLAY_LIMITS,
  type TaskBenchmarkReplayApprovalMode,
  type TaskBenchmarkReplayArmRecord,
  type TaskBenchmarkReplayArmRequest,
  type TaskBenchmarkReplayEngineOption,
  type TaskBenchmarkReplayEnginesView,
  type TaskBenchmarkReplayPlanView,
  type TaskBenchmarkReplayPlanWarning,
  type TaskBenchmarkReplayRunsView,
  type TaskBenchmarkReplayRunView,
  type TaskBenchmarkReplayRunWarning,
  type TaskBenchmarkReplayStartRequest,
} from '@kontourai/station-contracts/task-benchmark-replay';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  formatMeasuredTokens,
  UNREPORTED_MEASUREMENT_TEXT as NOT_REPORTED,
} from '@kontourai/station-shared/usage-measurement';
import { Checkbox, Field, Input, Select } from '@kontourai/ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { openChatsStore } from '../../contexts/open-chats-store';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import {
  conversationCostSource,
  formatMeasuredCostUsd,
  useShowEstimatedCosts,
} from '../../lib/cost-formatting';
import { modelOptionLabel } from '../../utils/modelCapabilities';
import {
  benchmarkErrorText,
  benchmarkRequest,
  readFiles,
  TaskBenchmarkRequestError,
} from './taskBenchmarkRequest';
import './TaskBenchmarkReplay.css';

type CaseFile = { name: string; content: string };

const APPROVAL_WORDS: Record<TaskBenchmarkReplayApprovalMode, string> = {
  ask: 'Ask me first',
  auto: 'Approve routine actions in its worktree',
};

const UNAVAILABLE_WORDS: Record<
  NonNullable<TaskBenchmarkReplayEngineOption['unavailable']>,
  string
> = {
  prerequisites: 'needs setup',
  'unsupported-engine': 'not supported',
  'approval-mode-unsupported': 'can’t apply approvals',
  'no-models': 'no models',
};

const PLAN_WARNING_WORDS: Record<TaskBenchmarkReplayPlanWarning, string> = {
  get 'engine-user-settings'() {
    return `Engines may read their own settings and instructions ${currentDeviceNoun().onStationComputer}.`;
  },
  'task-history-visible':
    'Arms share this repository’s Git history, which holds later commits such as this Task’s work.',
  'starting-ref-not-seen-on-remote':
    'Station hasn’t verified this commit on the remote.',
};

const RUN_WARNING_WORDS: Record<TaskBenchmarkReplayRunWarning, string> = {
  'task-changed': 'Task reopened since',
  'starting-commit-changed': 'Starting commit changed since',
  'reported-model-differs': 'An engine reported another model',
  incomplete: 'Not every arm finished',
};

const STATE_WORDS: Record<TaskBenchmarkReplayArmRecord['state'], string> = {
  queued: 'Waiting',
  preparing: 'Preparing',
  running: 'Running',
  completed: 'Finished',
  failed: 'Failed',
  'timed-out': 'Timed out',
  canceled: 'Stopped',
  'not-started': 'Not started',
  interrupted: 'Interrupted',
};

const FAILURE_WORDS: Record<
  NonNullable<TaskBenchmarkReplayArmRecord['failure']>['code'],
  string
> = {
  'workspace-refused': 'Station couldn’t create its worktree.',
  'unsafe-checkout': 'The repository’s settings would run a program.',
  'isolation-mismatch': 'Its worktree didn’t match the starting commit.',
  'engine-start-failed': 'The engine didn’t start.',
  'turn-failed': 'The turn didn’t finish normally.',
  'stop-unconfirmed':
    'Station couldn’t confirm the stop. Check the chat for ongoing work.',
  'runtime-error': 'The engine reported an error.',
  'authority-withdrawn': 'Access or the Task changed during the run.',
  'stopped-after-earlier-failure': 'Skipped after an earlier arm failed.',
  'station-restarted': 'Station stopped during the run.',
};

function stateTone(state: TaskBenchmarkReplayArmRecord['state']) {
  if (state === 'completed') return 'positive' as const;
  if (state === 'queued' || state === 'preparing' || state === 'running')
    return 'active' as const;
  if (state === 'canceled' || state === 'not-started')
    return 'neutral' as const;
  return 'negative' as const;
}

function duration(ms: number | undefined): string {
  if (ms === undefined) return NOT_REPORTED;
  const seconds = Math.round(ms / 1000);
  return seconds < 60
    ? `${seconds} s`
    : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function defaultArms(
  engines: TaskBenchmarkReplayEngineOption[],
  configurations: string[],
): TaskBenchmarkReplayArmRequest[] {
  const usable = engines.filter((engine) => !engine.unavailable);
  const picks = usable.flatMap((engine) =>
    engine.models.map((model) => ({ engine: engine.engine, model: model.id })),
  );
  const spread = usable.map((engine) => ({
    engine: engine.engine,
    model: engine.models[0]?.id ?? '',
  }));
  const chosen = (spread.length >= 2 ? spread : picks).slice(0, 2);
  return chosen.map((pick, index) => ({
    ...(configurations.length
      ? { configuration: configurations[index] ?? configurations[0] }
      : {}),
    // The host accepts letters, digits, spaces and . _ ( ) + - in a name.
    label: `${pick.engine} ${pick.model}`
      .replace(/[^\p{L}\p{N} ._()+-]/gu, '-')
      .slice(0, TASK_BENCHMARK_REPLAY_LIMITS.labelChars),
    engine: pick.engine,
    model: pick.model,
    approvalMode: 'ask',
  }));
}

function IssueList({ issues }: { issues: TaskBenchmarkIssue[] }) {
  return (
    <ul className="task-benchmark__issues">
      {issues.map((issue, index) => (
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
  );
}

function refusalIssues(error: unknown): TaskBenchmarkIssue[] | undefined {
  if (!(error instanceof TaskBenchmarkRequestError)) return undefined;
  const issues = error.details.issues as unknown;
  return Array.isArray(issues) ? (issues as TaskBenchmarkIssue[]) : undefined;
}

function replayErrorText(error: unknown): string {
  if (
    error instanceof TaskBenchmarkRequestError &&
    error.status === 404 &&
    error.code !== 'feature_preview_disabled' &&
    error.code !== 'task_benchmark_replay_not_found'
  )
    return 'This Station can’t run benchmarks. Try updating the host.';
  return benchmarkErrorText(error);
}

/**
 * #6583: **Run on models** in a done Task's Benchmark case, for the Station
 * operator in person, with `open-factory-benchmark-runs` on. The host refuses
 * everyone else and checks every choice again before anything starts.
 */
export function TaskBenchmarkReplay({
  scope,
  task,
  previewedFiles,
}: {
  scope: ApiRequestScope;
  task: TaskRecord;
  previewedFiles?: CaseFile[];
}) {
  const titleId = useId();
  const [setup, setSetup] = useState(false);
  return (
    <section
      className="task-benchmark__replay content-stack"
      aria-labelledby={titleId}
      data-testid="task-benchmark-replay"
    >
      <div>
        <h4 id={titleId} className="task-benchmark__subtitle">
          Run on models
        </h4>
        <p className="task-benchmark__meta">
          Each model gets a new worktree at the starting commit. The models
          share Git history and can see each other’s commits.
        </p>
      </div>
      {setup ? (
        <ReplaySetup
          scope={scope}
          task={task}
          previewedFiles={previewedFiles}
          onClose={() => setSetup(false)}
        />
      ) : (
        <ActionRow
          overflowLabel="More run actions"
          primary={
            <Button size="sm" onClick={() => setSetup(true)}>
              Set up a run
            </Button>
          }
        />
      )}
      <ReplayRuns scope={scope} task={task} />
    </section>
  );
}

function ReplaySetup({
  scope,
  task,
  previewedFiles,
  onClose,
}: {
  scope: ApiRequestScope;
  task: TaskRecord;
  previewedFiles?: CaseFile[];
  onClose: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const base = `${encodeURIComponent(task.id)}/benchmark/open-factory`;
  const [chosen, setChosen] = useState<CaseFile[]>();
  const [fileFailure, setFileFailure] = useState<unknown>();
  const fileRead = useRef(0);
  const files = chosen ?? previewedFiles;
  const [arms, setArms] = useState<TaskBenchmarkReplayArmRequest[]>();
  const [confirm, setConfirm] = useState({
    scope: false,
    isolation: false,
    cost: false,
    visibleHistory: false,
  });
  const engines = useQuery({
    queryKey: [
      'task-benchmark-replay-engines',
      scope.apiBase,
      scope.authorityKey,
      task.id,
      task.createdAt,
    ],
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) =>
      benchmarkRequest<TaskBenchmarkReplayEnginesView>(
        scope,
        `${base}/replay/engines?taskCreatedAt=${encodeURIComponent(task.createdAt)}`,
        undefined,
        signal,
      ),
  });
  const inspect = useQuery({
    queryKey: [
      'task-benchmark-replay-case',
      scope.apiBase,
      scope.authorityKey,
      task.id,
      task.createdAt,
      JSON.stringify(files ?? null),
    ],
    enabled: Boolean(files?.length),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: () =>
      benchmarkRequest<TaskBenchmarkInspectView>(scope, `${base}/inspect`, {
        taskCreatedAt: task.createdAt,
        files,
      }),
  });
  const configurations =
    inspect.data?.configurations.map((entry) => entry.name) ?? [];
  const engineList = engines.data?.engines ?? [];
  const currentArms =
    arms ??
    (engines.data && inspect.data
      ? defaultArms(engineList, configurations)
      : []);
  const request = {
    taskCreatedAt: task.createdAt,
    files: files ?? [],
    arms: currentArms,
  };
  const requestKey = JSON.stringify(request);
  const plan = useMutation({
    mutationFn: (body: typeof request) =>
      benchmarkRequest<TaskBenchmarkReplayPlanView>(
        scope,
        `${base}/replay/plan`,
        body,
      ),
  });
  const [plannedKey, setPlannedKey] = useState<string>();
  const planned =
    plan.data && plannedKey === requestKey ? plan.data : undefined;
  const start = useMutation({
    mutationFn: (body: TaskBenchmarkReplayStartRequest) =>
      benchmarkRequest<TaskBenchmarkReplayRunView>(
        scope,
        `${base}/replay/runs`,
        body,
        undefined,
        { mutates: true },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['task-benchmark-replay-runs', scope.apiBase],
      });
      onClose();
    },
  });
  const dirty = Boolean(arms || chosen || plan.data);
  const { guard, DiscardModal } = useUnsavedGuard(dirty && !start.isSuccess);
  const needsHistory = planned?.warnings.includes('task-history-visible');
  const confirmed =
    confirm.scope &&
    confirm.isolation &&
    confirm.cost &&
    (!needsHistory || confirm.visibleHistory);
  const setArm = (
    index: number,
    change: Partial<TaskBenchmarkReplayArmRequest>,
  ) =>
    setArms(
      currentArms.map((arm, at) =>
        at === index ? { ...arm, ...change } : arm,
      ),
    );
  const fileError = fileFailure ?? inspect.error ?? engines.error;
  const issues = refusalIssues(plan.error);
  return (
    <div className="content-stack">
      <Field
        label="Case files"
        htmlFor={`${id}-files`}
        hint={
          previewedFiles && !chosen
            ? 'Using the files you previewed. Choose others to replace them.'
            : 'Choose suite.yaml and its task file.'
        }
      >
        <input
          id={`${id}-files`}
          type="file"
          accept=".yaml"
          multiple
          onChange={(event) => {
            const list = event.currentTarget.files;
            if (!list?.length) return;
            const revision = ++fileRead.current;
            setChosen([]);
            setFileFailure(undefined);
            setPlannedKey(undefined);
            setArms(undefined);
            void readFiles(list).then(
              (next) => {
                if (revision === fileRead.current) setChosen(next);
              },
              (error: unknown) => {
                if (revision === fileRead.current) setFileFailure(error);
              },
            );
          }}
        />
      </Field>
      {engines.isLoading || inspect.isLoading ? (
        <SkeletonBlock label="Reading engines and the case" />
      ) : null}
      {fileError ? (
        <ErrorState
          variant="compact"
          title="Couldn’t read the case or engines"
          description={replayErrorText(fileError)}
        />
      ) : null}
      {inspect.data && !inspect.data.valid ? (
        <IssueList issues={inspect.data.issues} />
      ) : null}
      {currentArms.map((arm, index) => {
        const engine = engineList.find((entry) => entry.engine === arm.engine);
        const prefix = `${id}-arm-${index}`;
        return (
          <fieldset
            className="task-benchmark__fieldset"
            key={prefix}
            data-testid="task-benchmark-replay-arm"
          >
            <legend>{`Arm ${index + 1}`}</legend>
            {configurations.length ? (
              <Field label="Configuration" htmlFor={`${prefix}-configuration`}>
                <Select
                  id={`${prefix}-configuration`}
                  value={arm.configuration ?? ''}
                  onChange={(event) =>
                    setArm(index, { configuration: event.target.value })
                  }
                >
                  {configurations.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            <Field label="Name" htmlFor={`${prefix}-label`}>
              <Input
                id={`${prefix}-label`}
                value={arm.label ?? ''}
                maxLength={TASK_BENCHMARK_REPLAY_LIMITS.labelChars}
                onChange={(event) =>
                  setArm(index, { label: event.target.value })
                }
              />
            </Field>
            <Field label="Engine" htmlFor={`${prefix}-engine`}>
              <Select
                id={`${prefix}-engine`}
                value={arm.engine}
                onChange={(event) => {
                  const next = engineList.find(
                    (entry) => entry.engine === event.target.value,
                  );
                  setArm(index, {
                    engine: event.target.value,
                    model: next?.models[0]?.id ?? '',
                  });
                }}
              >
                {engineList.map((entry) => (
                  <option
                    key={entry.engine}
                    value={entry.engine}
                    disabled={Boolean(entry.unavailable)}
                  >
                    {entry.unavailable
                      ? `${entry.engine} (${UNAVAILABLE_WORDS[entry.unavailable]})`
                      : entry.engine}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Model" htmlFor={`${prefix}-model`}>
              <Select
                id={`${prefix}-model`}
                value={arm.model}
                onChange={(event) =>
                  setArm(index, { model: event.target.value })
                }
              >
                {(engine?.models ?? []).map((model) => (
                  <option key={model.id} value={model.id}>
                    {modelOptionLabel(model)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Approvals" htmlFor={`${prefix}-approval`}>
              <Select
                id={`${prefix}-approval`}
                value={arm.approvalMode}
                onChange={(event) =>
                  setArm(index, {
                    approvalMode: event.target
                      .value as TaskBenchmarkReplayApprovalMode,
                  })
                }
              >
                {(['ask', 'auto'] as const).map((mode) => (
                  <option key={mode} value={mode}>
                    {APPROVAL_WORDS[mode]}
                  </option>
                ))}
              </Select>
            </Field>
            {currentArms.length > TASK_BENCHMARK_REPLAY_LIMITS.minArms ? (
              <ActionRow
                overflowLabel={`More actions for arm ${index + 1}`}
                primary={
                  <Button
                    size="sm"
                    onClick={() =>
                      setArms(currentArms.filter((_, at) => at !== index))
                    }
                  >
                    Remove arm
                  </Button>
                }
              />
            ) : null}
          </fieldset>
        );
      })}
      {plan.error && plannedKey === requestKey ? (
        issues ? (
          <IssueList issues={issues} />
        ) : (
          <ErrorState
            variant="compact"
            title="Couldn’t plan the run"
            description={replayErrorText(plan.error)}
          />
        )
      ) : null}
      <ActionRow
        overflowLabel="More run setup actions"
        primary={
          <Button
            size="sm"
            variant={planned ? undefined : 'primary'}
            pending={plan.isPending}
            disabled={!files?.length || currentArms.length === 0}
            onClick={() => {
              setPlannedKey(requestKey);
              setConfirm({
                scope: false,
                isolation: false,
                cost: false,
                visibleHistory: false,
              });
              plan.mutate(request);
            }}
          >
            Review plan
          </Button>
        }
        secondary={
          <>
            {currentArms.length < TASK_BENCHMARK_REPLAY_LIMITS.maxArms &&
            currentArms.length > 0 ? (
              <Button
                size="sm"
                onClick={() =>
                  setArms([
                    ...currentArms,
                    {
                      ...currentArms[currentArms.length - 1]!,
                      label: `Arm ${currentArms.length + 1}`,
                    },
                  ])
                }
              >
                Add arm
              </Button>
            ) : null}
            <Button size="sm" onClick={() => guard(onClose)}>
              Close
            </Button>
          </>
        }
      />
      {plan.data && !planned ? (
        <p className="task-benchmark__note" role="status">
          Choices changed. Review the plan again to start.
        </p>
      ) : null}
      {planned ? (
        <div
          className="task-benchmark__plan content-stack"
          data-testid="task-benchmark-replay-plan"
        >
          <p>
            <strong>{planned.case.title}</strong>{' '}
            <code className="task-benchmark__ref">
              {planned.case.startingRef}
            </code>
          </p>
          <p className="task-benchmark__meta">
            {`Each arm gets the ${planned.case.promptChars}-character prompt only, never the success criteria or Project memory.`}
          </p>
          <p>Instructions sent to each model</p>
          <pre className="task-benchmark__prompt">{planned.case.prompt}</pre>
          <ul className="task-benchmark__issues">
            {planned.arms.map((arm) => (
              <li key={arm.index}>
                <strong>{arm.label}</strong>{' '}
                {`${arm.engine} · ${arm.model} · ${APPROVAL_WORDS[arm.approvalMode]}`}
                {arm.warnings.includes('declared-model-differs') ? (
                  <>
                    {' '}
                    <StatusChip tone="caution">
                      {`File names ${arm.declared?.model ?? arm.declared?.harness?.model}`}
                    </StatusChip>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
          <ul className="task-benchmark__issues">
            {planned.warnings.map((warning) => (
              <li key={warning}>{PLAN_WARNING_WORDS[warning]}</li>
            ))}
          </ul>
          <Checkbox
            label={`Start ${planned.arms.length} chats on this case`}
            checked={confirm.scope}
            onChange={(event) =>
              setConfirm((c) => ({ ...c, scope: event.target.checked }))
            }
          />
          <Checkbox
            label="Each gets a new worktree with shared Git history. Station won’t fetch or grant full access."
            checked={confirm.isolation}
            onChange={(event) =>
              setConfirm((c) => ({ ...c, isolation: event.target.checked }))
            }
          />
          <Checkbox
            label="Each chat may use provider credits; there’s no estimate"
            checked={confirm.cost}
            onChange={(event) =>
              setConfirm((c) => ({ ...c, cost: event.target.checked }))
            }
          />
          {needsHistory ? (
            <Checkbox
              label="Run anyway with later commits in Git history"
              checked={confirm.visibleHistory}
              onChange={(event) =>
                setConfirm((c) => ({
                  ...c,
                  visibleHistory: event.target.checked,
                }))
              }
            />
          ) : null}
          {start.error ? (
            <ErrorState
              variant="compact"
              title="Couldn’t start the run"
              description={replayErrorText(start.error)}
            />
          ) : null}
          <ActionRow
            overflowLabel="More plan actions"
            primary={
              <Button
                size="sm"
                variant="primary"
                disabled={!confirmed}
                pending={start.isPending}
                onClick={() =>
                  start.mutate({
                    ...request,
                    planDigest: planned.planDigest,
                    confirm: {
                      scope: true,
                      isolation: true,
                      cost: true,
                      ...(needsHistory ? { visibleHistory: true } : {}),
                    },
                  })
                }
              >
                {`Start ${planned.arms.length} runs`}
              </Button>
            }
          />
        </div>
      ) : null}
      <DiscardModal />
    </div>
  );
}

function ReplayRuns({
  scope,
  task,
}: {
  scope: ApiRequestScope;
  task: TaskRecord;
}) {
  const base = `${encodeURIComponent(task.id)}/benchmark/open-factory/replay`;
  const queryClient = useQueryClient();
  const queryKey = [
    'task-benchmark-replay-runs',
    scope.apiBase,
    scope.authorityKey,
    task.id,
    task.createdAt,
  ];
  const runs = useQuery<TaskBenchmarkReplayRunsView>({
    queryKey,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (query) =>
      query.state.data?.runs.some((run) => run.state === 'running')
        ? 2_000
        : false,
    queryFn: ({ signal }) =>
      benchmarkRequest<TaskBenchmarkReplayRunsView>(
        scope,
        `${base}/runs?taskCreatedAt=${encodeURIComponent(task.createdAt)}`,
        undefined,
        signal,
      ),
  });
  const act = useMutation({
    mutationFn: (input: { path: string; body: unknown }) =>
      benchmarkRequest<TaskBenchmarkReplayRunView>(
        scope,
        `${base}/runs/${input.path}`,
        input.body,
        undefined,
        { mutates: true },
      ),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });
  if (runs.isLoading) return <SkeletonBlock label="Reading runs" />;
  if (runs.error)
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t read runs"
        description={replayErrorText(runs.error)}
        action={
          <Button
            size="sm"
            pending={runs.isFetching}
            onClick={() => void runs.refetch()}
          >
            Retry
          </Button>
        }
      />
    );
  if (runs.data?.unreadable)
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t read saved runs"
        description="Station couldn’t read its run record. Nothing was removed."
      />
    );
  if (!runs.data?.runs.length) return null;
  return (
    <div className="content-stack">
      {act.error ? (
        <ErrorState
          variant="compact"
          title="Couldn’t update the run"
          description={replayErrorText(act.error)}
        />
      ) : null}
      {runs.data.runs.map((run) => (
        <RunComparison
          key={run.runId}
          run={run}
          pending={act.isPending}
          onCancel={() =>
            act.mutate({
              path: `${encodeURIComponent(run.runId)}/cancel`,
              body: { taskCreatedAt: task.createdAt },
            })
          }
          onVerdict={(index, verdict) =>
            act.mutate({
              path: `${encodeURIComponent(run.runId)}/arms/${index}/verdict`,
              body: { taskCreatedAt: task.createdAt, verdict },
            })
          }
        />
      ))}
    </div>
  );
}

function replayCost(arm: TaskBenchmarkReplayArmRecord, showEstimates: boolean) {
  const cost = arm.observed?.costUsd;
  if (cost === undefined) return NOT_REPORTED;
  const source = conversationCostSource({
    source: 'engine-events',
    provider: arm.engine,
  });
  if (source === 'estimated' && !showEstimates) return 'Estimate hidden';
  if (cost > 0 && cost < 0.0001)
    return `<${formatMeasuredCostUsd(0.0001, source, showEstimates)}`;
  return formatMeasuredCostUsd(cost, source, showEstimates);
}

function RunComparison({
  run,
  pending,
  onCancel,
  onVerdict,
}: {
  run: TaskBenchmarkReplayRunView;
  pending: boolean;
  onCancel: () => void;
  onVerdict: (index: number, verdict: 'meets' | 'does-not-meet' | null) => void;
}) {
  const showEstimates = useShowEstimatedCosts();
  const rows: Array<{
    label: string;
    cell: (arm: TaskBenchmarkReplayArmRecord) => ReactNode;
  }> = [
    {
      label: 'Status',
      cell: (arm) => (
        <>
          <StatusChip tone={stateTone(arm.state)}>
            {STATE_WORDS[arm.state]}
          </StatusChip>
          {arm.failure ? (
            <span className="task-benchmark__meta">
              {` ${FAILURE_WORDS[arm.failure.code]}`}
            </span>
          ) : null}
        </>
      ),
    },
    { label: 'Engine', cell: (arm) => `${arm.engine} · ${arm.model}` },
    {
      label: 'Model reported',
      cell: (arm) => arm.observed?.reportedModel ?? NOT_REPORTED,
    },
    { label: 'Wall time', cell: (arm) => duration(arm.durationMs) },
    { label: 'Cost', cell: (arm) => replayCost(arm, showEstimates) },
    {
      label: 'Tokens in',
      cell: (arm) => formatMeasuredTokens(arm.observed?.inputTokens),
    },
    {
      label: 'Tokens out',
      cell: (arm) => formatMeasuredTokens(arm.observed?.outputTokens),
    },
    ...(run.arms.some((arm) => arm.observed?.totalTokens !== undefined)
      ? [
          {
            label: 'Total tokens',
            cell: (arm: TaskBenchmarkReplayArmRecord) =>
              formatMeasuredTokens(arm.observed?.totalTokens),
          },
        ]
      : []),
    {
      label: 'Changes',
      cell: (arm) =>
        arm.observed?.worktree
          ? [
              arm.observed.worktree.committed ? 'Committed' : undefined,
              arm.observed.worktree.uncommitted ? 'Uncommitted' : undefined,
            ]
              .filter(Boolean)
              .join(' · ') || 'None'
          : NOT_REPORTED,
    },
    { label: 'Checks', cell: () => 'Not run' },
    { label: 'Model score', cell: () => 'No grader ran' },
    {
      label: 'Your verdict',
      cell: (arm) =>
        arm.state === 'queued' ||
        arm.state === 'preparing' ||
        arm.state === 'running' ||
        !arm.sessionId ? (
          '–'
        ) : (
          <ActionRow
            className="task-benchmark__verdict"
            label={`Your verdict for ${arm.label}`}
            overflowLabel={`More verdict actions for ${arm.label}`}
            status={
              arm.humanVerdict ? (
                <StatusChip
                  tone={
                    arm.humanVerdict.verdict === 'meets'
                      ? 'positive'
                      : 'negative'
                  }
                >
                  {arm.humanVerdict.verdict === 'meets'
                    ? 'Meets'
                    : 'Doesn’t meet'}
                </StatusChip>
              ) : null
            }
            primary={
              <Button
                size="sm"
                disabled={pending}
                onClick={() => onVerdict(arm.index, 'meets')}
              >
                Meets
              </Button>
            }
            secondary={
              <Button
                size="sm"
                disabled={pending}
                onClick={() => onVerdict(arm.index, 'does-not-meet')}
              >
                Doesn’t meet
              </Button>
            }
            overflow={
              arm.humanVerdict
                ? [
                    {
                      key: 'clear',
                      label: 'Clear verdict',
                      disabled: pending,
                      onSelect: () => onVerdict(arm.index, null),
                    },
                  ]
                : []
            }
          />
        ),
    },
    {
      label: 'Chat',
      cell: (arm) =>
        arm.sessionId ? (
          <Button
            size="sm"
            onClick={() => void openChatsStore.openConversation(arm.sessionId!)}
          >
            Open chat
          </Button>
        ) : (
          '–'
        ),
    },
  ];
  return (
    <figure
      className="task-benchmark__run"
      data-testid="task-benchmark-replay-run"
    >
      <figcaption className="task-benchmark__run-head">
        <StatusChip
          tone={run.state === 'running' ? 'active' : 'neutral'}
          running={run.state === 'running'}
        >
          {run.arms.some((arm) => arm.failure?.code === 'stop-unconfirmed')
            ? 'Stop unconfirmed'
            : run.state === 'running'
              ? 'Running'
              : run.state === 'canceled'
                ? 'Stopped'
                : 'Finished'}
        </StatusChip>
        <span className="task-benchmark__meta">
          {`${new Date(run.createdAt).toLocaleString()} · ${run.commit.slice(0, 12)}`}
        </span>
        {run.warnings.map((warning) => (
          <StatusChip key={warning} tone="caution">
            {RUN_WARNING_WORDS[warning]}
          </StatusChip>
        ))}
        <StatusChip tone="caution">Models share repository history</StatusChip>
        {run.planWarnings.includes('task-history-visible') ? (
          <StatusChip tone="caution">
            Later commits were in Git history
          </StatusChip>
        ) : null}
        {run.state === 'running' ? (
          <Button size="sm" pending={pending} onClick={onCancel}>
            Stop run
          </Button>
        ) : null}
      </figcaption>
      <section
        className="task-benchmark__table-scroll"
        aria-label="Benchmark results"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users scroll across model columns.
        tabIndex={0}
      >
        <table
          className="task-benchmark__table"
          aria-label="Model comparison"
          style={{
            minWidth: `calc(var(--measure-width) + ${run.arms.length} * var(--model-width))`,
          }}
        >
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Measure</span>
              </th>
              {run.arms.map((arm) => (
                <th scope="col" key={arm.index}>
                  {arm.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                {run.arms.map((arm) => (
                  <td key={arm.index}>{row.cell(arm)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </figure>
  );
}
