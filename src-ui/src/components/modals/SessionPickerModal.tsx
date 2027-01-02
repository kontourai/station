import {
  type ConversationListItem,
  useConversationInventoryQuery,
} from '@kontourai/station-sdk';
import { useMemo } from 'react';
import { relativeTimeFromIso } from '../../utils/relativeTime';
import { Button } from '../Button';
import { StatusChip } from '../StatusChip';
import { HeldReadNote, ReadFailure, useRetainedReadFailure } from '../state';
import { type AutoSelectItem, AutoSelectModal } from './AutoSelectModal';

interface SessionPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The selected row is the input to server-authoritative open resolution. */
  onSelect: (
    conversation: ConversationListItem,
  ) => undefined | boolean | Promise<undefined | boolean>;
  agents: Array<{ slug: string; name: string }>;
  projects: Array<{ slug: string; name: string }>;
  activeConversationIds?: string[];
}

export function SessionPickerModal({
  isOpen,
  onClose,
  onSelect,
  agents,
  projects,
  activeConversationIds = [],
}: SessionPickerModalProps) {
  const inventoryQuery = useConversationInventoryQuery({
    source: 'runtime',
    enabled: isOpen,
    retry: false,
  });
  const failure = useRetainedReadFailure(inventoryQuery, { held: true });
  const refresh = () => void inventoryQuery.refetch();
  const conversations = useMemo(
    () =>
      [...(inventoryQuery.data ?? [])]
        // File-store history is still listed elsewhere, but lacks the
        // principal-aware point-read contract this picker requires. Never
        // offer a row that authoritative open must deny.
        .filter((conversation) => conversation.source === 'runtime')
        .sort(
          (a, b) =>
            new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        ),
    [inventoryQuery.data],
  );

  const items: AutoSelectItem<ConversationListItem>[] = conversations.map(
    (conv) => {
      const agent = agents.find((a) => a.slug === conv.agentSlug);
      const project = projects.find((p) => p.slug === conv.projectSlug);
      const isActive = activeConversationIds.includes(conv.id);

      return {
        id: conv.id,
        title: conv.title,
        subtitle: [agent?.name || conv.agentSlug, project?.name]
          .filter(Boolean)
          .join(' · '),
        timestamp: relativeTimeFromIso(conv.updatedAt),
        isActive,
        metadata: conv,
      };
    },
  );

  return (
    <AutoSelectModal
      isOpen={isOpen}
      title="Open chat"
      placeholder="Search chats…"
      items={items}
      loading={inventoryQuery.isLoading && !failure}
      emptyMessage={
        inventoryQuery.partial || inventoryQuery.hasMore
          ? 'No chats on this page'
          : 'No conversations found'
      }
      footer={
        inventoryQuery.hasMore ? (
          <Button
            variant="secondary"
            disabled={inventoryQuery.isFetching}
            onClick={() => void inventoryQuery.loadMore()}
          >
            {inventoryQuery.loadingMore ? 'Loading…' : 'Older chats'}
          </Button>
        ) : inventoryQuery.partial ? (
          <StatusChip role="status" tone="caution">
            Partial chat history
          </StatusChip>
        ) : undefined
      }
      error={
        failure &&
        (conversations.length ? (
          <HeldReadNote
            alone
            since={inventoryQuery.dataUpdatedAt}
            failed
            retrying={failure.retrying}
            onRefresh={failure.retryable ? refresh : undefined}
          />
        ) : (
          <ReadFailure thing="chats" failure={failure} onRetry={refresh} />
        ))
      }
      onSelect={async (item) => {
        const conversation = item.metadata!;
        const opened = await onSelect(conversation);
        // An authoritative recovery/error result keeps the picker visible;
        // closing it would turn a denied or unavailable resolution into a
        // silent no-op.
        if (opened !== false) onClose();
      }}
      onClose={onClose}
      renderMetadata={(item) => {
        const messageCount = item.metadata?.messageCount;
        if (!messageCount) return null;

        return `${messageCount} ${messageCount === 1 ? 'message' : 'messages'}`;
      }}
    />
  );
}
