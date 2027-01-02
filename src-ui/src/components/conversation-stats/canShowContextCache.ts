import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { StationConnection } from '../../connections/station-connection';
import type { ChatSession } from '../../types';

// providerId identifies a model connection. Only the execution provider
// tells us whether Station assembled this conversation's prompt. The cache
// numbers are for developers: shown only with Developer tools on (owner
// decision, 2026-12-23).
export function canShowContextCache(
  chat: Pick<ChatSession, 'orchestrationProvider' | 'replay'>,
  session: Pick<OrchestrationSessionSummary, 'provider'> | null | undefined,
  station: Pick<StationConnection, 'routeKind'> | null | undefined,
  developerTools: boolean,
) {
  return (
    developerTools &&
    (session?.provider ?? chat.orchestrationProvider) === 'station-agent' &&
    !chat.replay &&
    (!station || station.routeKind === 'host')
  );
}
