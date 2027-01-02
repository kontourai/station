import { EXTERNAL_SESSION_HISTORY_PREVIEW } from '@kontourai/station-contracts/orchestration';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { type ReactNode, useEffect, useState } from 'react';
import { canBrowseHistory } from '../../connections/history-profile';
import { useStationConnectionsOptional } from '../../connections/StationConnectionsContext';
import { useUiLabels } from '../../i18n/UiMessages';
import { LazyBoundary } from '../LazyBoundary';
import { useConversationWorkState } from './useConversationWorkState';

const loadDialogs = () => import('./ChatListSourceDialogs');

/**
 * Importing from other tools requires the owner's history setting.
 * For another Station, offer only saved profiles eligible for history.
 * The chooser checks the selected sign-in's current access before reading.
 */
export function useChatListSources({
  open,
  onOpenSession,
  activeChatSessionId,
}: {
  activeChatSessionId?: string | null;
  open: boolean;
  onOpenSession: (threadId: string) => void;
}): {
  actions: { key: string; label: string; onSelect: () => void }[];
  dialog: ReactNode;
} {
  const text = useUiLabels();
  const work = useConversationWorkState();
  const stations = useStationConnectionsOptional();
  const scope = stations?.scope;
  const previews = useFeaturePreviewsQuery(
    scope?.apiBase,
    { enabled: open && !!scope },
    scope,
  );
  const [asked, ask] = useState<{
    kind: 'import' | 'stations' | 'review';
    authorityKey: string;
  }>();
  useEffect(() => {
    if (!open || asked?.authorityKey !== scope?.authorityKey) ask(undefined);
  }, [open, asked?.authorityKey, scope?.authorityKey]);
  if (!stations || !scope) return { actions: [], dialog: null };
  const importEnabled = previews.data?.some(
    (preview) =>
      preview.id === EXTERNAL_SESSION_HISTORY_PREVIEW && preview.enabled,
  );
  const { authorityKey } = scope;
  const canReview =
    work.canReview &&
    work.scopeKey === JSON.stringify([scope.apiBase, authorityKey]);
  const sources = [
    ...(canReview
      ? [{ key: 'review' as const, label: text('Review chats') }]
      : []),
    ...(importEnabled
      ? [{ key: 'import' as const, label: text('Import from other tools…') }]
      : []),
    ...(stations.otherStations().some(canBrowseHistory)
      ? [{ key: 'stations' as const, label: text('Chats on another Station…') }]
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
    dialog: asked?.authorityKey === authorityKey &&
      (asked.kind !== 'review' || (canReview && open)) && (
        <LazyBoundary
          load={loadDialogs}
          surface={{ id: 'chat-list-source', label: 'the other chats' }}
          pending={null}
          componentProps={{
            kind: asked.kind,
            activeChatSessionId,
            sourceIsCurrent: scope.isCurrent,
            onOpenSession,
            onClose: close,
          }}
        />
      ),
  };
}
