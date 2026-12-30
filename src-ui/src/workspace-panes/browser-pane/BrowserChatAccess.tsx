import type { BrowserSessionView } from '@kontourai/station-contracts/workspace-browser-pane';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { WarningGlyph } from '../../components/icons/Glyph';
import type { BrowserPaneApi } from './browserPaneApi';
import { browserPaneKeys } from './browserPaneApi';
import { NamedWords } from './NamedWords';
import { useActiveProjectChat, useChatTitle } from './useActiveProjectChat';

/**
 * Which chat's agents may use this Browser, and the one press that changes
 * it. Until a person presses it, a Browser they opened is no agent's.
 */
export function BrowserChatAccess({
  api,
  apiBase,
  projectSlug,
  session,
  narrow = false,
}: {
  api: BrowserPaneApi;
  apiBase: string;
  projectSlug: string;
  session: BrowserSessionView;
  /** A phone: fewer words, so that something of the chat's name is left. */
  narrow?: boolean;
}) {
  const queryClient = useQueryClient();
  const chat = useActiveProjectChat(projectSlug);
  const { browserSessionId, threadId } = session;
  const change = useMutation({
    mutationFn: (conversationId: string | null) =>
      api.setChat(browserSessionId, conversationId),
    onSuccess: (next) => {
      queryClient.setQueryData(
        browserPaneKeys.session(apiBase, browserSessionId),
        (shown: BrowserSessionView | undefined) =>
          shown
            ? {
                ...shown,
                threadId: next.threadId,
                chatUnsaved: next.chatUnsaved,
              }
            : shown,
      );
      void queryClient.invalidateQueries({
        queryKey: browserPaneKeys.sessions(apiBase, projectSlug),
      });
    },
  });
  // "This chat" is said only of one whose messages are in view; any other is
  // named, so a press never means a chat the person isn't looking at.
  const owner = useChatTitle(threadId);
  const candidate = useChatTitle(chat?.conversationId);
  const here = chat?.open === true;
  const offer = threadId === undefined;
  const unsaved = session.chatUnsaved === true;
  // Once the line has said that, it stays: the page below must not move when
  // the save goes through.
  const [stays, setStays] = useState(false);
  if (unsaved && !stays) setStays(true);
  // With no chat of this Project selected there is none to offer it to.
  if (offer && !chat && !unsaved && !stays) return null;
  const mine = threadId !== undefined && here && chat.ids.includes(threadId);
  const says = change.isError ? (
    'That didn’t work. Try again.'
  ) : unsaved ? (
    offer ? (
      'Taken back, but not saved yet. Station keeps trying.'
    ) : (
      'Shared, but not saved yet. Station keeps trying.'
    )
  ) : offer ? (
    here && !chat?.conversationId ? (
      'Send a message in this chat to let it use this Browser.'
    ) : (
      'Only you can use this Browser'
    )
  ) : mine ? (
    'This chat can use this Browser'
  ) : owner ? (
    <NamedWords
      before={narrow ? '' : 'The chat '}
      name={owner}
      after={narrow ? ' can use it' : ' can use this Browser'}
    />
  ) : (
    'Another chat can use this Browser'
  );
  const to = offer ? (chat?.conversationId ?? null) : null;
  return (
    <div className="browser-pane__access">
      <span
        role="status"
        className={
          unsaved || change.isError ? 'browser-pane__access-notice' : undefined
        }
        title={owner && !mine ? owner : undefined}
      >
        {(unsaved || change.isError) && <WarningGlyph />}
        {says}
      </span>
      {(!offer || here || (to && candidate)) && (
        <Button
          size="sm"
          variant="secondary"
          title={offer && !here ? candidate : undefined}
          disabled={offer && !to}
          pending={change.isPending}
          onClick={() => change.mutate(to)}
        >
          {!offer ? (
            'Take it back'
          ) : here ? (
            'Let this chat use it'
          ) : (
            <NamedWords before="Let " name={candidate ?? ''} after=" use it" />
          )}
        </Button>
      )}
    </div>
  );
}
