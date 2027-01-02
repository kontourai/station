import {
  type useAgentsQuery,
  type useEngineConnectionsQuery,
  useModelPickerCatalogQuery,
} from '@kontourai/station-sdk';
import { useReducer } from 'react';
import { agentRunnability } from '../../components/agent-runnability';
import { useDegradedQueryState } from '../../hooks/useDegradedQueryState';
import { useReconcilingCatalogRefresh } from '../../hooks/useNewChatSelectionModel';
import { canAgentStartChat } from '../../utils/execution';

/** The detail owns edits. Only the live catalog can enable Chat. */
export function useAgentChatReadiness(
  slug: string | undefined,
  hasDetail: boolean,
  catalog: ReturnType<typeof useAgentsQuery>,
  engines: ReturnType<typeof useEngineConnectionsQuery>,
) {
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  // Create opens this page while the list may still be rebuilding.
  useReconcilingCatalogRefresh(
    catalog.catalogState,
    catalog.dataUpdatedAt,
    catalog.refetch,
  );
  const agent =
    slug &&
    catalog.isSuccess &&
    !catalog.isFetching &&
    catalog.fetchStatus !== 'paused' &&
    catalog.catalogState !== 'reconciling'
      ? catalog.data?.find((row) => row.slug === slug)
      : undefined;
  // An explicit refusal includes the server's own repair, and a check that is
  // still running is the server's, too. Only check an external connection for a
  // row the server says can run.
  const binding =
    agent && !agent.readiness && agentRunnability(agent).runnable
      ? agent.execution?.agentConnectionId
      : undefined;
  // Runs on uses the full inventory. New Chat reads a separate projection.
  // A successful refresh of only one can still leave the wrong draft selected.
  const picker = useModelPickerCatalogQuery({ enabled: !!binding });
  const inventories = [engines, picker];
  const pending = inventories.some(
    (read) => read.isFetching || read.fetchStatus === 'paused',
  );
  const settled = !pending && inventories.every((read) => read.isSuccess);
  const selectable =
    agent &&
    settled &&
    canAgentStartChat(agent, engines.data ?? []) &&
    canAgentStartChat(agent, picker.data?.agentConnections ?? []);
  const readinessAgent = binding && !selectable ? undefined : agent;
  const state = useDegradedQueryState({
    isPending: hasDetail && !readinessAgent,
    resetKey: `${slug}:${attempt}`,
  });

  function failure() {
    if (!slug || readinessAgent) return;
    if (binding && settled) {
      return engines.data?.some((row) => row.id === binding)
        ? "This engine isn't ready for Chat."
        : "This agent's engine isn't listed.";
    }
    if (binding && !pending && inventories.some((read) => read.isError))
      return "Couldn't check the engine connection.";
    if ((catalog.isError && !catalog.isFetching) || state === 'degraded')
      return "Couldn't check if this agent can start";
  }

  function refresh() {
    retry();
    if (binding) {
      void engines.refetch();
      void picker.refetch();
    }
    void catalog.refetch();
  }

  const title = failure();
  return {
    readinessAgent,
    readinessIssue: title ? { title, retry: refresh } : undefined,
  };
}
