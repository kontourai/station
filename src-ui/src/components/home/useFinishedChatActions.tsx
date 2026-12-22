import type { ReactNode } from 'react';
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

export type FinishedChatActions = Pick<InboxRowProps, 'done' | 'onSnoozeWake'>;

/**
 * The chat list's own Mark done and Snooze for the finished chats on Home
 * (Just finished and Earlier). This Station's chats only; a Task and remote
 * work keep the rows they had. Home does not file by done, so a chat marked
 * done keeps its row, says so with an Undo, and then offers Reopen. There is no
 * Rename: the Station refuses a new title for a chat an engine runs, which is
 * every chat that finishes here.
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
  /** Says when a change could not be saved. */
  notice: ReactNode;
} {
  const workState = useConversationWorkState();
  const { dismissed } = useInboxDismissals(workItems, workFacts);
  const dismissals = useInboxDismissActions(workItems, workFacts);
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
      };
    },
    notice: dismissals.notice,
  };
}
