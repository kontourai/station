import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { StationConnection } from '../../connections/station-connection';
import type { ChatSession } from '../../types';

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
