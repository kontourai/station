import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import type { StationConnection } from '../../connections/station-connection';
import type { AgentData } from '../../contexts/AgentsContext';
import type { ChatSession } from '../../types';
import { displayProvider } from '../../utils/sessionDisplay';
import { subscriptionName } from '../../views/providers/provider-rows';
import type { ChatUsageAccountBinding } from './ChatUsageAccount';

import { canShowContextCache } from './canShowContextCache';

export function chatUsageSource({
  chat,
  session,
  execution,
  engine,
  station,
  scope,
  apiBase,
  modelLabel,
  poll,
  developerTools,
}: {
  chat: ChatSession | null | undefined;
  session?: OrchestrationSessionSummary | null;
  execution?: AgentData['execution'];
  engine?: { name: string; config: Record<string, unknown> };
  station?: StationConnection | null;
  scope?: ApiRequestScope;
  apiBase: string;
  modelLabel?: { id: string; name: string };
  poll: boolean;
  /** Developer tools on this device: the cache numbers show only then. */
  developerTools: boolean;
}) {
  if (!chat?.conversationId) return;
  const provider = session?.provider ?? chat.orchestrationProvider;
  const plan = session?.modelLaunchPlan;
  const modelConnection =
    session?.modelRoute?.connectionId ??
    (plan?.kind === 'station-resolved' ? plan.modelConnectionId : undefined);
  const engineId = chat.agentConnectionId;
  // The execution profile belongs to this Station. Connection IDs can repeat on peers.
  const local = !station || station.routeKind === 'host';
  let account: ChatUsageAccountBinding | undefined;
  if (local && modelConnection)
    account = { kind: 'model', id: modelConnection };
  else if (
    local &&
    engine &&
    engineId &&
    (provider === 'claude' || provider === 'codex') &&
    chat.currentSessionId &&
    chat.agentConnectionObservedFor === chat.currentSessionId &&
    engine.config.proxyConnectionId === undefined
  ) {
    account = {
      kind: 'subscription',
      id: engineId,
      name: subscriptionName(provider),
      profileRef:
        execution?.agentConnectionId === engineId
          ? execution.credentialProfileRef
          : undefined,
    };
  }
  return {
    agentSlug: chat.agentSlug,
    conversationId: chat.conversationId,
    apiBase: station?.targetApiBase ?? apiBase,
    messageCount: chat.messages.length,
    liveUsage: chat.liveUsage,
    scope,
    account,
    threadId: session?.threadId ?? chat.currentSessionId,
    provider: provider ?? chat.provider,
    engineName:
      engine?.name ?? (session ? displayProvider(session) : undefined),
    modelLabel,
    poll,
    showContextCache: canShowContextCache(
      chat,
      session,
      station,
      developerTools,
    ),
  };
}
