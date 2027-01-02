import type { RoomNotice } from './RoomComposer';

/** `unposted`: the agent has the reply, only the room does not show it. */
type Sent = 'reply' | 'unposted';

const TRYING: Record<Sent, string> = {
  reply: 'Sends when Station is ready',
  unposted: 'The agent has your reply. It’s posted when Station is ready',
};
const GAVE_UP: Record<Sent, string> = {
  reply: 'Not confirmed. Sending it again can’t start it twice.',
  unposted: 'The agent has your reply. Sending it again only posts it.',
};

/** On a message box, while nobody knows whether Station has what was sent. */
export function sendDoubt({
  sent,
  trying,
  waiting,
  online,
  onDiscard,
}: {
  sent: Sent;
  /** Still being sent again; false once that has ended without an answer. */
  trying: boolean;
  /** Something written later waits behind it. */
  waiting: boolean;
  /** Whether this device has a network. */
  online: boolean;
  onDiscard(): void;
}): RoomNotice {
  return {
    lasting: true,
    tone: trying ? 'info' : 'warning',
    text: !trying
      ? GAVE_UP[sent]
      : online || sent === 'unposted'
        ? `${TRYING[sent]}${waiting ? ', then the later ones' : ''}.`
        : 'You’re offline. Sends when you’re back online.',
    action: { label: 'Discard', onClick: onDiscard },
  };
}
