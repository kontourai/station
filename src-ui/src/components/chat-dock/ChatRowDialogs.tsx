import { fetchConversationMessages } from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { Empty, ErrorState, SkeletonList } from '../state';
import { ChatDeleteConfirm, type ChatToDelete } from './ChatDeleteConfirm';
import { ChatRenameDialog } from './ChatRenameDialog';

/** What a row's menu, or a press on a saved file chat, asked for. */
export type ChatRowDialog = { trigger: HTMLElement } & (
  | { kind: 'delete'; chat: ChatToDelete }
  | {
      kind: 'read' | 'rename';
      agentSlug: string;
      conversationId: string;
      title: string;
      /** A person gave this chat its name (see `ChatRenameDialog`). */
      named?: boolean;
    }
);

export default function ChatRowDialogs({
  dialog,
  onClose,
}: {
  dialog: ChatRowDialog;
  onClose: () => void;
}) {
  if (dialog.kind === 'rename')
    return (
      <ChatRenameDialog
        conversationId={dialog.conversationId}
        agentSlug={dialog.agentSlug}
        title={dialog.title}
        named={Boolean(dialog.named)}
        returnFocusTarget={dialog.trigger}
        onRename={() => {}}
        onClose={onClose}
      />
    );
  if (dialog.kind === 'delete')
    return (
      <ChatDeleteConfirm
        chats={[dialog.chat]}
        returnFocusTarget={dialog.trigger}
        onClose={onClose}
        onDeleted={onClose}
      />
    );
  return <FileChatReader dialog={dialog} onClose={onClose} />;
}

/** A chat kept as a file: it can be read, and has no Session to go on in. */
function FileChatReader({
  dialog: { agentSlug, conversationId, title, trigger },
  onClose,
}: {
  dialog: Exclude<ChatRowDialog, { kind: 'delete' }>;
  onClose: () => void;
}) {
  const messages = useQuery({
    queryKey: ['messages', agentSlug, conversationId],
    queryFn: () => fetchConversationMessages(agentSlug, conversationId),
    retry: false,
  });
  return (
    <Dialog
      title={title}
      closeLabel="Close chat"
      returnFocusTarget={trigger}
      onClose={onClose}
    >
      <div className="content-stack">
        <p>
          You can read this older chat, but not continue it. Start a new chat to
          go on.
        </p>
        {messages.isPending ? (
          <SkeletonList label="Reading chat" />
        ) : messages.isError ? (
          <ErrorState
            title="Couldn't read this chat"
            description={describeStationFailure(messages.error).body}
            action={
              <Button onClick={() => void messages.refetch()}>Retry</Button>
            }
          />
        ) : messages.data.length === 0 ? (
          <Empty label="This chat has no messages" />
        ) : (
          messages.data.map((message, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: saved text, never reordered
            <article key={index}>
              <strong>{message.role === 'user' ? 'You' : 'Agent'}</strong>
              <p className="chat-list-reader__text">{message.content}</p>
            </article>
          ))
        )}
      </div>
    </Dialog>
  );
}
