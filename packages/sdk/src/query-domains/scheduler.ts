import type {
  RunOutputRef,
  RunSummary,
} from '@kontourai/station-contracts/runs';
import type {
  AddJobOpts,
  UpdateJobOpts,
} from '@kontourai/station-contracts/scheduler';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import { hasCapability } from '../capability';
import type { ApiRequestScope } from '../client/http';
import { readPublicStationCapabilities } from '../client/publicStationCapabilities';
import { getRun, listRuns } from '../client/runs';
import {
  createJob,
  deleteJob,
  disableJob,
  enableJob,
  getJobLogs,
  getSchedulerStats,
  getSchedulerStatus,
  listJobs,
  listSchedulerProviders,
  previewSchedule,
  resolveIndeterminateJobMonitor,
  restartJobMonitor,
  runJob,
  takeOverJob,
  updateJob,
} from '../client/scheduler';
import { type QueryConfig, useApiQuery } from '../query-core';

export const runsQueries = {
  list: () => ({
    queryKey: ['runs'] as const,
    queryFn: async () => {
      const apiBase = await _getApiBase();
      return listRuns<RunSummary[]>(apiBase);
    },
    staleTime: 30_000,
  }),
  detail: (runId: string) => ({
    queryKey: ['runs', runId] as const,
    queryFn: async () => {
      const apiBase = await _getApiBase();
      return getRun<RunSummary>(apiBase, runId);
    },
    staleTime: 30_000,
  }),
};

export function useSchedulerJobs(
  weekStart?: string,
  displayZone?: string,
  scope?: { apiBase: string; requestScope?: ApiRequestScope },
) {
  const key =
    weekStart === undefined
      ? ['scheduler', 'jobs']
      : ['scheduler', 'jobs', weekStart, displayZone ?? 'UTC'];
  return useApiQuery(
    scope
      ? [...key, scope.apiBase, scope.requestScope?.authorityKey ?? null]
      : key,
    async (signal) => {
      const apiBase = scope?.apiBase ?? (await _getApiBase());
      return listJobs(
        apiBase,
        { requestScope: scope?.requestScope, signal },
        weekStart,
        displayZone,
      );
    },
    { staleTime: 30_000, enabled: !scope || !!scope.requestScope },
  );
}

/**
 * Whether the host runs automations in a conversation, on any engine
 * (`scheduledConversationTarget`). `null`: its public handshake could not be
 * read, so support is undetermined. A host without it runs only
 * Station-engine jobs, so a client offers other engines only on `true`.
 */
async function fetchScheduledConversationTargetCapability(
  apiBase: string,
): Promise<boolean | null> {
  const handshake = await readPublicStationCapabilities(apiBase);
  return handshake
    ? hasCapability(handshake, 'scheduledConversationTarget')
    : null;
}

export function useScheduledConversationTargetCapability() {
  return useApiQuery(
    ['scheduler', 'conversation-target-capability'],
    async () => fetchScheduledConversationTargetCapability(await _getApiBase()),
    { staleTime: 10_000, refetchInterval: 10_000, retry: false },
  );
}

/**
 * #5070: whether the host runs a job as a Task in a Project
 * (`projectSchedules`). An older host would strip `projectId` and create a
 * plain job, so a client offers Project schedules only on `true`.
 */
export function useProjectSchedulesCapability() {
  return useApiQuery(
    ['scheduler', 'project-schedules-capability'],
    async () => {
      const handshake = await readPublicStationCapabilities(
        await _getApiBase(),
      );
      return handshake ? hasCapability(handshake, 'projectSchedules') : null;
    },
    { staleTime: 10_000, retry: false },
  );
}

/**
 * Whether the host stores and renames a job's display name
 * (`schedulerJobDisplayName`). An older host drops `displayName` and still
 * answers success, so a client offers renaming only on `true`. `null`: the
 * handshake could not be read.
 */
export function useSchedulerJobDisplayNameCapability() {
  return useApiQuery(
    ['scheduler', 'job-display-name-capability'],
    async () => {
      const handshake = await readPublicStationCapabilities(
        await _getApiBase(),
      );
      return handshake
        ? hasCapability(handshake, 'schedulerJobDisplayName')
        : null;
    },
    { staleTime: 10_000, retry: false },
  );
}

export function useSchedulerProviders() {
  return useApiQuery(
    ['scheduler', 'providers'],
    async () => listSchedulerProviders(await _getApiBase()),
    { staleTime: 60_000 },
  );
}

export function useSchedulerStats() {
  return useApiQuery(
    ['scheduler', 'stats'],
    async () => getSchedulerStats(await _getApiBase()),
    { staleTime: 30_000 },
  );
}

export function useSchedulerStatus() {
  return useApiQuery(
    ['scheduler', 'status'],
    async () => getSchedulerStatus(await _getApiBase()),
    { staleTime: 30_000 },
  );
}

export function useJobLogs(target: string | null, providerId?: string) {
  return useApiQuery(
    ['scheduler', 'logs', target ?? '', providerId ?? ''],
    async () => getJobLogs(await _getApiBase(), target!, { providerId }),
    { staleTime: 30_000, enabled: !!target },
  );
}

export function usePreviewSchedule(
  cron: string | null,
  /** The zone the expression is written in; part of the key, not a detail. */
  timezone?: string,
) {
  return useApiQuery(
    ['scheduler', 'preview', cron ?? '', timezone ?? ''],
    async () =>
      previewSchedule(await _getApiBase(), cron!, undefined, {
        ...(timezone ? { timezone } : {}),
      }),
    { staleTime: 60_000, enabled: !!cron && cron.trim().length > 0 },
  );
}

export function useRunsQuery(config?: QueryConfig<RunSummary[]>) {
  return useQuery({
    ...runsQueries.list(),
    ...config,
  });
}

export function useRunQuery(
  runId: string | null | undefined,
  config?: QueryConfig<RunSummary>,
) {
  return useQuery({
    ...runsQueries.detail(runId ?? ''),
    ...config,
    enabled: !!runId && (config?.enabled ?? true),
  });
}

export function useRunJob() {
  const queryClient = useQueryClient();
  return useMutation({
    // A job's name, or its name with the key this press carries and the id of
    // the job it was made for.
    mutationFn: async (
      input:
        | string
        | {
            target: string;
            requestKey: string;
            jobId?: string;
            requestScope?: ApiRequestScope;
          },
    ) => {
      if (typeof input === 'string') return runJob(await _getApiBase(), input);
      const { target, requestKey, jobId, requestScope } = input;
      return runJob(
        requestScope?.apiBase ?? (await _getApiBase()),
        target,
        requestScope ? { requestScope } : undefined,
        requestKey,
        jobId,
      );
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['scheduler'] });
      queryClient.invalidateQueries({ queryKey: runsQueries.list().queryKey });
    },
  });
}

export function useRestartJobMonitor() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: string | { target: string; jobId?: string }) =>
      typeof input === 'string'
        ? restartJobMonitor(await _getApiBase(), input)
        : restartJobMonitor(
            await _getApiBase(),
            input.target,
            undefined,
            input.jobId,
          ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['scheduler'] }),
  });
}

export function useResolveIndeterminateJobMonitor() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      target,
      triggerId,
    }: {
      target: string;
      triggerId: string;
    }) =>
      resolveIndeterminateJobMonitor(await _getApiBase(), target, {
        triggerId,
        action: 'resolve',
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['scheduler'] }),
  });
}

/** A changed job can also settle what the Inbox asks about it. */
function settleScheduledJob(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: ['attention'] });
  return queryClient.invalidateQueries({ queryKey: ['scheduler'] });
}

export function useToggleJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      target,
      enabled,
      jobId,
      requestScope,
    }: {
      target: string;
      enabled: boolean;
      jobId?: string;
      requestScope?: ApiRequestScope;
    }) => {
      const apiBase = requestScope?.apiBase ?? (await _getApiBase());
      const action = enabled ? enableJob : disableJob;
      return action(
        apiBase,
        target,
        requestScope ? { requestScope } : undefined,
        jobId,
      );
    },
    onSuccess: () => settleScheduledJob(queryClient),
  });
}

export function useTakeOverJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ target, jobId }: { target: string; jobId: string }) =>
      takeOverJob(await _getApiBase(), target, jobId),
    // Also when it failed: somebody may have changed it meanwhile.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['scheduler'] }),
  });
}

export function useDeleteJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: string | { target: string; jobId: string }) =>
      typeof input === 'string'
        ? deleteJob(await _getApiBase(), input)
        : deleteJob(await _getApiBase(), input.target, undefined, input.jobId),
    onSuccess: () => settleScheduledJob(queryClient),
  });
}

export function useEditJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      target,
      jobId,
      requestScope,
      changes,
      ...options
    }: {
      /** The automation's name. */
      target: string;
      jobId?: string;
      requestScope?: ApiRequestScope;
      /**
       * What to change. The place it runs in is a `target` too, so it can only
       * be changed here, never beside the name.
       */
      changes?: UpdateJobOpts;
      [key: string]: unknown;
    }) =>
      updateJob(
        requestScope?.apiBase ?? (await _getApiBase()),
        target,
        { ...options, ...changes },
        requestScope ? { requestScope } : undefined,
        jobId,
      ),
    onSuccess: () => settleScheduledJob(queryClient),
  });
}

export function useAddJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (options: AddJobOpts) => {
      const apiBase = await _getApiBase();
      return createJob(apiBase, options);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['scheduler'] }),
  });
}

export function useFetchRunOutputRef() {
  return useMutation({
    mutationFn: async (outputRef: RunOutputRef) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(`${apiBase}/api/runs/output`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(outputRef),
      });
      if (!response.ok) {
        throw new Error(`Runs API error: ${response.status}`);
      }
      const result = await response.json();
      if (!result.success) {
        throw new Error(apiErrorMessage(result, 'Unknown runs error'));
      }
      return result.data;
    },
  });
}

import { apiErrorMessage } from '../api-core';
import { authenticatedFetch } from '../client/http';
