/**
 * #6583: requests to the Task benchmark routes, shared by the Benchmark case
 * and Run on models. A refusal uses local wording for the host code and
 * per-field details.
 */
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  TASK_BENCHMARK_LIMITS,
  type TaskBenchmarkFieldIssue,
  type TaskBenchmarkPrivacyFinding,
} from '@kontourai/station-contracts/task-benchmark';
import {
  type ApiRequestScope,
  authenticatedFetch,
} from '@kontourai/station-sdk/client';
import { errorText } from '../../utils/errorText';

export class TaskBenchmarkRequestError extends Error {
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

export function benchmarkErrorText(error: unknown): string {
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
      return `Remove credentials and paths ${currentDeviceNoun().onStationComputer}.`;
    case 'task_benchmark_replay_unsupported':
      return 'Station can’t run this case as written.';
    case 'task_benchmark_replay_unpinned':
      return 'Choose a case pinned to this Task’s recorded starting commit.';
    case 'task_benchmark_replay_mapping':
      return 'Check the engine, model and approvals for each arm.';
    case 'task_benchmark_replay_inputs_changed':
      return 'Something changed since you reviewed the plan. Review it again.';
    case 'task_benchmark_replay_unconfirmed':
      return 'Confirm the scope, shared history and possible cost.';
    case 'task_benchmark_replay_busy':
      return 'A run is already under way. Wait for it or stop it.';
    case 'task_benchmark_replay_not_found':
      return 'That run isn’t on this Task.';
    default:
      return error.status === 404
        ? 'This Station doesn’t support Task benchmarks. Try updating the host.'
        : errorText(error);
  }
}

export async function benchmarkRequest<T>(
  scope: ApiRequestScope,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  options: { mutates?: boolean } = {},
): Promise<T> {
  const response = await authenticatedFetch(
    `${scope.apiBase}/api/tasks/${path}`,
    {
      method: body === undefined ? 'GET' : 'POST',
      requestScope: scope,
      // Planning is read-only. Start, cancel and verdict change state.
      readOnly: !options.mutates,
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

export async function readFiles(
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
