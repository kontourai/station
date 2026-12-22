import { type ReactNode, useState } from 'react';
import { activeChatsStore } from '../../contexts/active-chats-store';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { HomeWorkLanes } from '../../views/home/useHomeWorkLanes';
import type { WorkFactsById } from '../../views/home/work-facts';
import { resolveWorkItemOpenAction } from '../../views/home/work-item-open-policy';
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

/** A chat this Station may write to; an outside chat is only read here. */
function canRename(item: HomeWorkItem) {
  const open = resolveWorkItemOpenAction(item).kind;
  return Boolean(
    item.conversationId &&
      item.agentSlug &&
      item.controlMode !== 'read-only-attached' &&
      (open === 'focus' || open === 'rehydrate'),
  );
}

/**
 * Mark done, Rename and Snooze for the finished chats on Home (Just finished
 * and Earlier): the chat list's own Mark done and Snooze, and the chat
 * header's Rename. This Station's chats only; a Task and remote work keep the
 * rows they had. Home does not file by done, so a chat marked done keeps its
 * row, says so with an Undo, and then offers Reopen.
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
  /** The Rename dialog and a failed change's notice. */
  surfaces: ReactNode;
} {
  const workState = useConversationWorkState();
  const { dismissed } = useInboxDismissals(workItems, workFacts);
  const dismissals = useInboxDismissActions(workItems, workFacts);
  const [renaming, setRenaming] = useState<{
    item: HomeWorkItem;
    trigger: HTMLElement;
  } | null>(null);
  const finished = new Set(
    [...lanes.recentlyFinished, ...lanes.settled].map((item) => item.id),
  );
  const done = new Set(dismissed.map((item) => item.id));

  return {
    actionsFor: (item) => {
      const facts = workFacts?.get(item.id);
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
        onRename: canRename(item)
          ? (target, trigger) => setRenaming({ item: target, trigger })
          : undefined,
      };
    },
    surfaces: (
      <>
        {dismissals.notice}
        {renaming?.item.conversationId && renaming.item.agentSlug && (
          <LazyBoundary
            load={loadChatRenameDialog}
            pending={null}
            surface={{ id: 'rename-chat', label: 'Rename chat' }}
            componentProps={{
              conversationId: renaming.item.conversationId,
              agentSlug: renaming.item.agentSlug,
              title: renaming.item.title,
              returnFocusTarget: renaming.trigger,
              onRename: (title: string) => {
                // An open chat shows its own copy of the title.
                const open = renaming.item.chatSessionId;
                if (open && activeChatsStore.getSnapshot()[open])
                  activeChatsStore.updateChat(open, { title });
              },
              onClose: () => setRenaming(null),
            }}
          />
        )}
      </>
    ),
  };
}
