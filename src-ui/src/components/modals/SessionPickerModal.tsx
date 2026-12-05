import {
  type ConversationListItem,
  useConversationInventoryQuery,
} from '@kontourai/station-sdk';
import { useMemo } from 'react';
import { relativeTimeFromIso } from '../../utils/relativeTime';
import { withoutListedSideChats } from '../../utils/side-chats';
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
  /**
   * The Side chats preview is on: a side chat whose parent is listed is left
   * out, and opened from that parent instead.
   */
  sideChats?: boolean;
}

export function SessionPickerModal({
  isOpen,
  onClose,
  onSelect,
  agents,
  projects,
  activeConversationIds = [],
  sideChats = false,
}: SessionPickerModalProps) {
  const inventoryQuery = useConversationInventoryQuery({ enabled: isOpen });
  const conversations = useMemo(() => {
    const listed = (inventoryQuery.data ?? [])
      // File-store history is still listed elsewhere, but lacks the
      // principal-aware point-read contract this picker requires. Never
      // offer a row that authoritative open must deny.
      .filter((conversation) => conversation.source === 'runtime');
    return (sideChats ? withoutListedSideChats(listed) : listed).sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
  }, [inventoryQuery.data, sideChats]);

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
      loading={inventoryQuery.isLoading}
      // archive#771: `AutoSelectModal` (published by the SDK) has no error
      // affordance of its own — only `loading`/`emptyMessage`, both plain
      // strings, so there is no button slot to wire a real retry into. A
      // settled read failure used to fall straight through to the SAME "No
      // conversations found" an actually-empty inventory shows; the smallest
      // defensible fix within that constraint is honest copy naming the
      // affordance that actually exists. This modal is conditionally mounted
      // by its parent (`ChatDockModalStack`: `{showSessionPicker && (...)}`),
      // so closing and reopening it unmounts/remounts the whole tree —
      // `useConversationInventoryQuery({ enabled: isOpen })` genuinely
      // refetches on that remount, not a fabricated "try again."
      emptyMessage={
        inventoryQuery.isError
          ? 'Could not load conversations. Close and reopen to try again.'
          : 'No conversations found'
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

        return (
          <div
            style={{
              fontSize: '12px',
              color: 'var(--text-muted)',
              display: 'flex',
              gap: '12px',
              marginTop: '4px',
            }}
          >
            <span>{messageCount} messages</span>
          </div>
        );
      }}
    />
  );
}
