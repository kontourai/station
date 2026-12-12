import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useState } from 'react';
import type { ChatSession } from '../../types';
import type { DockMoreAction } from './ChatDockHeaderMoreMenu';

export type ChatMemoryAuthority = ApiRequestScope & { isCurrent(): boolean };

/** A draft's local tab id is never evidence of a recorded chat. */
export function useChatMemoryAction({
  authority,
  session,
  recordedThreadId,
}: {
  authority: ChatMemoryAuthority | null | undefined;
  session:
    | Pick<ChatSession, 'conversationId' | 'currentSessionId' | 'replay'>
    | null
    | undefined;
  recordedThreadId?: string;
}) {
  const id =
    session && !session.replay
      ? (session.conversationId ?? session.currentSessionId ?? recordedThreadId)
      : undefined;
  const key =
    id && authority?.isCurrent()
      ? JSON.stringify([authority.apiBase, authority.authorityKey, id])
      : undefined;
  const [open, setOpen] = useState<{ key: string; trigger: HTMLElement }>();
  // Session/Station switches retire the dialog, including a load still in flight.
  if (open && open.key !== key) setOpen(undefined);
  const actions: DockMoreAction[] = [];
  if (key && id && authority) {
    actions.push({
      key: 'private-memory',
      label: 'Private memory',
      haspopup: 'dialog',
      expanded: open?.key === key,
      onSelect: (trigger) => setOpen({ key, trigger }),
    });
    if (open?.key === key)
      return {
        actions,
        dialog: {
          conversationId: id,
          authority,
          returnFocusTarget: open.trigger,
          onClose: () => setOpen(undefined),
        },
      };
  }
  return { actions };
}
