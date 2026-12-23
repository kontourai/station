import type { GitHubNewItemResource } from '@kontourai/station-contracts/automation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import {
  answerAutomationStep,
  enableAutomationSource,
  listAutomationDeliveries,
  listAutomationEpisodes,
  listAutomationRules,
  listAutomationSources,
  resetAutomationPollStream,
  retryAutomationEpisode,
} from '../client/automations';
import { useApiQuery } from '../query-core';

/**
 * React Query hooks for the Automation operator surface (#4513). Each list is
 * its own query, so one failed read leaves the others usable (a partial
 * view), and a view's count is always the length of the list it shows.
 */
const AUTOMATIONS_KEY = ['automations'] as const;

export function useAutomationSources() {
  return useApiQuery(
    [...AUTOMATIONS_KEY, 'sources'],
    async () => listAutomationSources(await _getApiBase()),
    { staleTime: 30_000, retry: false },
  );
}

export function useAutomationRules() {
  return useApiQuery(
    [...AUTOMATIONS_KEY, 'rules'],
    async () => listAutomationRules(await _getApiBase()),
    { staleTime: 30_000, retry: false },
  );
}

export function useAutomationEpisodes() {
  return useApiQuery(
    [...AUTOMATIONS_KEY, 'episodes'],
    async () => listAutomationEpisodes(await _getApiBase()),
    { staleTime: 30_000, retry: false },
  );
}

export function useAutomationDeliveries(limit = 50) {
  return useApiQuery(
    [...AUTOMATIONS_KEY, 'deliveries', limit],
    async () => listAutomationDeliveries(await _getApiBase(), { limit }),
    { staleTime: 30_000, retry: false },
  );
}

/**
 * `PUT /automations/sources/:id/enable` at the list's configuration
 * fingerprint (Turn on for a paused source). Refreshes every Automation list
 * when it settles.
 */
export function useEnableAutomationSource() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (source: { id: string; expectedFingerprint: string }) =>
      enableAutomationSource(
        await _getApiBase(),
        source.id,
        source.expectedFingerprint,
      ),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: AUTOMATIONS_KEY }),
  });
}

/** `retry-episode`; refreshes every Automation list when it settles. */
export function useRetryAutomationEpisode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (episode: { ruleId: string; episodeId: string }) =>
      retryAutomationEpisode(await _getApiBase(), episode),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: AUTOMATIONS_KEY }),
  });
}

/**
 * `stream-reset` (#5869): start a stopped new item stream again from now.
 * Refreshes every Automation list when it settles.
 */
export function useResetAutomationPollStream() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (stream: {
      sourceId: string;
      stream: GitHubNewItemResource;
    }) => resetAutomationPollStream(await _getApiBase(), stream),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: AUTOMATIONS_KEY }),
  });
}

/**
 * `answer-step` (#5869): a person's choice at a stepped run's question.
 * Refreshes the Automation lists and every Task read when it settles, so
 * the Task shows the run moving on.
 */
export function useAnswerAutomationStep() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (answer: {
      runId: string;
      waitId: string;
      choiceId: string;
    }) => answerAutomationStep(await _getApiBase(), answer),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: AUTOMATIONS_KEY }),
        queryClient.invalidateQueries({ queryKey: ['tasks'] }),
        queryClient.invalidateQueries({ queryKey: ['task-graph'] }),
      ]),
  });
}
