import { ExternalSessionHistory } from '../chat/ExternalSessionHistory';
import { StationHistoryChooser } from '../chat/StationHistoryChooser';
import { Dialog } from '../Dialog';

/** What `useChatListSources` offers, each in its own dialog. */
export default function ChatListSourceDialogs({
  kind,
  sourceIsCurrent,
  onOpenSession,
  onClose,
}: {
  kind: 'import' | 'stations';
  sourceIsCurrent: () => boolean;
  onOpenSession: (threadId: string) => void;
  onClose: () => void;
}) {
  if (kind === 'import')
    return (
      <ExternalSessionHistory
        onClose={onClose}
        onOpenSaved={(threadId) => {
          onClose();
          onOpenSession(threadId);
        }}
      />
    );
  return (
    <Dialog
      size="sm"
      title="Chats on another Station"
      closeLabel="Close chats on another Station"
      onClose={onClose}
    >
      <StationHistoryChooser
        sourceIsCurrent={sourceIsCurrent}
        onOpened={onClose}
      />
    </Dialog>
  );
}
