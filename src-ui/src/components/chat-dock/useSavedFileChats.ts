import {
  type ConversationListItem,
  useConversationInventoryQuery,
} from '@kontourai/station-sdk';
import { useMemo, useRef } from 'react';
import { useProjectNames } from '../../hooks/useProjectNames';
import { useIsStationMember } from '../../hooks/useStationPolicyReadOnly';
import type { SessionIconAgent } from '../../utils/sessionDisplay';
import {
  type HomeWorkItem,
  withProjectNames,
} from '../../views/home/home-view-model';
import { savedFileChatId } from './savedFileChats';

function savedFileChatItem(
  chat: ConversationListItem,
  agents: readonly SessionIconAgent[] | undefined,
): HomeWorkItem {
  return {
    id: savedFileChatId(chat),
    kind: 'orchestration',
    kindLabel: 'Conversation',
    title: chat.title.trim() || 'Untitled chat',
    projectLabel: chat.projectSlug ?? 'No project',
    ...(chat.projectSlug ? { projectSlug: chat.projectSlug } : {}),
    agentLabel:
      agents?.find((agent) => agent.slug === chat.agentSlug)?.name ??
      chat.agentSlug,
    agentSlug: chat.agentSlug,
    modelLabel: '',
    updatedAt: Date.parse(chat.updatedAt) || 0,
    lifecycleLabel: 'Completed',
  };
}

/**
 * A tab that never learned its chat's name reads "New chat" or "<Agent> Chat"
 * until the chat is loaded. The host's own list knows the name, and a search
 * for it has to find the row.
 */
function named(
  items: HomeWorkItem[],
  known: readonly ConversationListItem[],
): HomeWorkItem[] {
  if (!known.length) return items;
  const titles = new Map(known.map(({ id, title }) => [id, title.trim()]));
  let changed = false;
  const result = items.map((item) => {
    const title =
      (item.title === 'New chat' || item.title === `${item.agentLabel} Chat`) &&
      titles.get(item.conversationId ?? '');
    if (!title) return item;
    changed = true;
    return { ...item, title };
  });
  return changed ? result : items;
}

/**
 * The list's rows with the saved file chats added. Read only while a list is
 * open and after its own rows are there, so the list never waits for files.
 */
export function useSavedFileChats(
  loadedItems: HomeWorkItem[],
  open: boolean,
  agents: readonly SessionIconAgent[] | undefined,
  /** What the host's list of all chats says, as far as it is loaded. */
  inventory?: readonly ConversationListItem[],
) {
  // RD-7: the host's conversations are the owner's; a guest's app never asks.
  const member = useIsStationMember();
  const saved = useConversationInventoryQuery({
    source: 'store',
    enabled: open && !member,
    retry: false,
  });
  const chats = saved.data;
  const projectNames = useProjectNames();
  const items = useMemo(
    () => named(loadedItems, [...(inventory ?? []), ...(chats ?? [])]),
    [loadedItems, inventory, chats],
  );
  const merged = useMemo(() => {
    if (!chats?.length) return items;
    // A chat that also has a Session is that Session's row already.
    const listed = new Set(
      items.flatMap((item) => [
        item.id,
        item.conversationId,
        ...(item.orchestrationThreadIds ?? []),
      ]),
    );
    const added = chats.filter((chat) => !listed.has(chat.id));
    return added.length
      ? [
          ...items,
          ...withProjectNames(
            added.map((chat) => savedFileChatItem(chat, agents)),
            projectNames,
          ),
        ]
      : items;
  }, [items, chats, agents, projectNames]);
  const loadMore = useRef(() => {});
  // Asked twice for one page, the query would drop its read and start over.
  loadMore.current = () => {
    if (!saved.loadingMore) void saved.loadMore();
  };
  const loaded = chats?.length ?? 0;
  const { hasMore } = saved;
  /** The next page, while there is one; new for each page already read. */
  const more = useMemo(
    () => (hasMore ? { loaded, load: () => loadMore.current() } : undefined),
    [hasMore, loaded],
  );
  return { items: merged, more };
}
