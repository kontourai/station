import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type RefObject, useEffect } from 'react';
import { PLUGIN_NAME, pluginUrl, type RunSummary, requestJson } from './api';
import { hostTheme } from './theme';

interface RunContext {
  apiBase: string;
  projectSlug: string;
}

export function useRuns(
  context: RunContext,
  selectedRunId: string | null,
  selectRun: (runId: string | null) => void,
) {
  const query = useQuery({
    queryKey: [PLUGIN_NAME, context.apiBase, context.projectSlug, 'runs'],
    queryFn: async () => {
      const body = await requestJson<{ runs: RunSummary[] }>(
        pluginUrl(context.apiBase, context.projectSlug, '/runs'),
      );
      return body.runs;
    },
  });
  useEffect(() => {
    if (!selectedRunId && query.data?.[0]) selectRun(query.data[0].id);
  }, [query.data, selectRun, selectedRunId]);
  return query;
}

function useInvalidateRuns(context: RunContext) {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      queryKey: [PLUGIN_NAME, context.apiBase, context.projectSlug, 'runs'],
    });
}

export function useLaunchRun(
  context: RunContext,
  taskPath: string,
  sourcePath: string,
  onSuccess: (run: RunSummary) => void,
) {
  const invalidateRuns = useInvalidateRuns(context);
  return useMutation({
    mutationFn: () =>
      requestJson<{ run: RunSummary }>(
        pluginUrl(context.apiBase, context.projectSlug, '/runs'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskPath,
            sourcePath: sourcePath || undefined,
          }),
        },
      ),
    onSuccess: async ({ run }) => {
      onSuccess(run);
      await invalidateRuns();
    },
  });
}

export function useOpenReview(
  context: RunContext,
  onSuccess: (runId: string, reviewUrl: string) => void,
) {
  const invalidateRuns = useInvalidateRuns(context);
  return useMutation({
    mutationFn: (runId: string) =>
      requestJson<{ review: { url: string } }>(
        pluginUrl(
          context.apiBase,
          context.projectSlug,
          `/runs/${encodeURIComponent(runId)}/open`,
        ),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ theme: hostTheme() }),
        },
      ),
    onSuccess: ({ review }, runId) => {
      onSuccess(runId, review.url);
      // The review is open. A slow run list must not keep it "Opening…".
      void invalidateRuns();
    },
  });
}

export function useCloseReview(
  context: RunContext,
  onSuccess: (runId: string) => void,
) {
  const invalidateRuns = useInvalidateRuns(context);
  return useMutation({
    mutationFn: (runId: string) =>
      requestJson<unknown>(
        pluginUrl(
          context.apiBase,
          context.projectSlug,
          `/runs/${encodeURIComponent(runId)}/close`,
        ),
        { method: 'POST' },
      ),
    onSuccess: async (_, runId) => {
      onSuccess(runId);
      await invalidateRuns();
    },
  });
}

export function reviewedOutputKey(
  context: RunContext,
  selectedRunId: string | null,
) {
  return [
    PLUGIN_NAME,
    context.apiBase,
    context.projectSlug,
    selectedRunId,
    'reviewed-output',
  ];
}

export function useReviewedOutput(
  context: RunContext,
  selectedRunId: string | null,
) {
  return useQuery({
    queryKey: reviewedOutputKey(context, selectedRunId),
    enabled: false,
    retry: false,
    queryFn: ({ signal }) =>
      requestJson<{ available: boolean }>(
        pluginUrl(
          context.apiBase,
          context.projectSlug,
          `/runs/${encodeURIComponent(selectedRunId!)}/reviewed-output`,
        ),
        { signal },
      ),
  });
}

/**
 * Closes a review the reader leaves without pressing Close. `closedRunId` holds
 * one that Close already ended: a second, late request could close a reopened one.
 */
export function useOpenedRunCleanup(
  context: RunContext,
  openedRunId: string | null,
  closedRunId: RefObject<string | null>,
) {
  useEffect(() => {
    if (!openedRunId) return;
    closedRunId.current = null;
    const closeUrl = pluginUrl(
      context.apiBase,
      context.projectSlug,
      `/runs/${encodeURIComponent(openedRunId)}/close`,
    );
    return () => {
      if (closedRunId.current === openedRunId) return;
      void fetch(closeUrl, { method: 'POST', keepalive: true });
    };
  }, [closedRunId, context.apiBase, context.projectSlug, openedRunId]);
}
