import { LazyBoundary } from '../LazyBoundary';
import type { useInboxPanelController } from './useInboxPanelController';

const loadChatRowDialogs = () => import('./ChatRowDialogs');

/** The dialog a chat list's row asked for, in either list. */
export function ChatRowDialogHost({
  controller: { dialog, closeDialog },
}: {
  controller: Pick<
    ReturnType<typeof useInboxPanelController>,
    'dialog' | 'closeDialog'
  >;
}) {
  if (!dialog) return null;
  return (
    <LazyBoundary
      load={loadChatRowDialogs}
      surface={{ id: 'chat-row-dialog', label: 'what you asked for' }}
      pending={null}
      componentProps={{ dialog, onClose: closeDialog }}
    />
  );
}
