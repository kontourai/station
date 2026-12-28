import { EXTERNAL_SESSION_HISTORY_PREVIEW } from '@kontourai/station-contracts/orchestration';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { type ReactNode, useState } from 'react';
import { canBrowseHistory } from '../../connections/history-profile';
import { useStationConnectionsOptional } from '../../connections/StationConnectionsContext';
import { STATION_FLEET_PREVIEW } from '../../views/station/station-sections';
import { LazyBoundary } from '../LazyBoundary';

const loadDialogs = () => import('./ChatListSourceDialogs');

/**
 * Chats that are not in the list but can be fetched into it, each offered
 * only where it is switched on: another tool's history (the owner's setting)
 * and another saved Station (Station Fleet).
 */
export function useChatListSources({
  open,
  onOpenSession,
}: {
  open: boolean;
  onOpenSession: (threadId: string) => void;
}): {
  actions: { key: string; label: string; onSelect: () => void }[];
  dialog: ReactNode;
} {
  const stations = useStationConnectionsOptional();
  const scope = stations?.scope;
  const previews = useFeaturePreviewsQuery(
    scope?.apiBase,
    { enabled: open && !!scope },
    scope,
  );
  const [asked, ask] = useState<{
    kind: 'import' | 'stations';
    authorityKey: string;
  }>();
  if (!scope) return { actions: [], dialog: null };
  const on = (id: string) =>
    previews.data?.some((preview) => preview.id === id && preview.enabled);
  const { authorityKey } = scope;
  const sources = [
    ...(on(EXTERNAL_SESSION_HISTORY_PREVIEW)
      ? [{ key: 'import' as const, label: 'Import from other tools…' }]
      : []),
    ...(on(STATION_FLEET_PREVIEW) &&
    stations?.otherStations().some(canBrowseHistory)
      ? [{ key: 'stations' as const, label: 'Chats on another Station…' }]
      : []),
  ];
  const close = () => ask(undefined);
  return {
    actions: sources.map(({ key, label }) => ({
      key,
      label,
      onSelect: () => ask({ kind: key, authorityKey }),
    })),
    // Asked under another identity, the question is gone with it.
    dialog: asked?.authorityKey === authorityKey && (
      <LazyBoundary
        load={loadDialogs}
        surface={{ id: 'chat-list-source', label: 'the other chats' }}
        pending={null}
        componentProps={{
          kind: asked.kind,
          sourceIsCurrent: scope.isCurrent,
          onOpenSession,
          onClose: close,
        }}
      />
    ),
  };
}
