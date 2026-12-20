import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import type { StationConnection } from '../../connections/station-connection';
import type { AgentData } from '../../contexts/AgentsContext';
import type { ChatSession } from '../../types';
import { displayProvider } from '../../utils/sessionDisplay';
import { subscriptionName } from '../../views/providers/provider-rows';
import type { ChatUsageAccountBinding } from './ChatUsageAccount';

// providerId identifies a model connection. Only the execution provider
// tells us whether Station assembled this conversation's prompt.
export function canShowContextCache(
  enabled: boolean,
  chat: Pick<ChatSession, 'orchestrationProvider' | 'replay'>,
  session?: Pick<OrchestrationSessionSummary, 'provider'> | null,
  station?: Pick<StationConnection, 'routeKind'> | null,
) {
  return (
    enabled &&
    (session?.provider ?? chat.orchestrationProvider) === 'station-agent' &&
    !chat.replay &&
    (!station || station.routeKind === 'host')
  );
}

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
  cachePreview,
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
  cachePreview: boolean;
}) {
  if (!chat?.conversationId) return;
  const provider = session?.provider ?? chat.orchestrationProvider;
  const plan = session?.modelLaunchPlan;
  const modelConnection =
    session?.modelRoute?.connectionId ??
    (plan?.kind === 'station-resolved' ? plan.modelConnectionId : undefined);
  const engineId = chat.agentConnectionId;
  let account: ChatUsageAccountBinding | undefined;
  if (modelConnection) account = { kind: 'model', id: modelConnection };
  else if (
    engineId &&
    (provider === 'claude' || provider === 'codex') &&
    chat.currentSessionId &&
    chat.agentConnectionObservedFor === chat.currentSessionId &&
    engine?.config.proxyConnectionId === undefined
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
    engineName:
      engine?.name ?? (session ? displayProvider(session) : undefined),
    modelLabel,
    poll,
    showContextCache: canShowContextCache(cachePreview, chat, session, station),
  };
}
