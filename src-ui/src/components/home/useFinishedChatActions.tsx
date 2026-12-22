import { type ReactNode, useState } from 'react';
import { activeChatsStore } from '../../contexts/active-chats-store';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { HomeWorkLanes } from '../../views/home/useHomeWorkLanes';
import type { WorkFactsById } from '../../views/home/work-facts';
import type { InboxRowProps } from '../chat-dock/ChatDockInboxRows';
import {
  useInboxDismissActions,
  useInboxDismissals,
} from '../chat-dock/inbox-dismissals';
import {
  inboxResolutionId,
  inboxRowDone,
} from '../chat-dock/mobile-inbox-selection';
import { useConversationWorkState } from '../chat-dock/useConversationWorkState';
import { LazyBoundary } from '../LazyBoundary';

const loadChatRenameDialog = () =>
  import('../chat-dock/ChatRenameDialog').then(({ ChatRenameDialog }) => ({
    default: ChatRenameDialog,
  }));

export type FinishedChatActions = Pick<
  InboxRowProps,
  'done' | 'onSnoozeWake' | 'onRename'
>;

/**
 * The chat list's own Mark done and Snooze, and the chat header's Rename, for
 * the finished chats on Home (Just finished and Earlier). This Station's chats only; a Task and remote
 * work keep the rows they had. Home does not file by done, so a chat marked
 * done keeps its row, says so with an Undo, and then offers Reopen.
 */
export function useFinishedChatActions({
  lanes,
  workItems,
  workFacts,
  enabled,
}: {
  lanes: HomeWorkLanes;
  workItems: HomeWorkItem[];
  workFacts?: WorkFactsById;
  /** Off on touch, where the rows and their Details sheet stay as they are. */
  enabled: boolean;
}): {
  actionsFor: (item: HomeWorkItem) => FinishedChatActions | undefined;
  /** The Rename dialog, and a notice when a change could not be saved. */
  surfaces: ReactNode;
} {
  const workState = useConversationWorkState();
  const { dismissed } = useInboxDismissals(workItems, workFacts);
  const dismissals = useInboxDismissActions(workItems, workFacts);
  const [renaming, setRenaming] = useState<{
    conversationId: string;
    agentSlug: string;
    title: string;
    named: boolean;
    chatSessionId?: string;
    trigger: HTMLElement;
  } | null>(null);
  const finished = new Set(
    [...lanes.recentlyFinished, ...lanes.settled].map((item) => item.id),
  );
  const done = new Set(dismissed.map((item) => item.id));

  return {
    actionsFor: (item) => {
      const facts = workFacts?.get(item.id);
      const { conversationId, agentSlug, title, chatSessionId } = item;
      if (
        !enabled ||
        !finished.has(item.id) ||
        item.kind === 'task' ||
        item.kind === 'remote-session' ||
        item.environmentId ||
        item.delegationEnvironmentKind === 'peer' ||
        facts?.station ||
        facts?.hostDetails === false
      )
        return undefined;
      return {
        done: inboxRowDone(
          done.has(item.id),
          item,
          inboxResolutionId(item, facts, workState.supported),
          {
            settled: workState.settled,
            pending: workState.change.isPending,
            onSettle: dismissals.settle,
            onDismiss: (target) => dismissals.dismiss(target),
            onRestore: dismissals.restore,
          },
        ),
        onSnoozeWake: (target, wakeAt) => {
          if (wakeAt !== null) lanes.snooze(target.id, wakeAt);
        },
        onRename:
          facts?.rename && conversationId && agentSlug
            ? (_target, trigger) =>
                setRenaming({
                  conversationId,
                  agentSlug,
                  title,
                  named: facts.rename!.named,
                  chatSessionId,
                  trigger,
                })
            : undefined,
      };
    },
    surfaces: (
      <>
        {dismissals.notice}
        {renaming && (
          <LazyBoundary
            load={loadChatRenameDialog}
            pending={null}
            surface={{ id: 'rename-chat', label: 'Rename chat' }}
            componentProps={{
              conversationId: renaming.conversationId,
              agentSlug: renaming.agentSlug,
              title: renaming.title,
              named: renaming.named,
              returnFocusTarget: renaming.trigger,
              onRename: (title: string, byPerson: boolean) => {
                // An open chat holds its own copy, which its row shows first.
                const open = renaming.chatSessionId;
                if (open && activeChatsStore.getSnapshot()[open])
                  activeChatsStore.updateChat(open, {
                    title,
                    titleByPerson: byPerson || undefined,
                  });
              },
              onClose: () => setRenaming(null),
            }}
          />
        )}
      </>
    ),
  };
}
