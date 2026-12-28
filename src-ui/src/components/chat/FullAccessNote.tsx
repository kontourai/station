import type { FullAccessRefusal } from '@kontourai/station-contracts/runtime-events';
import type { ChatMessage } from '../../types';

const BECAUSE: Record<FullAccessRefusal, string> = {
  device: 'full access isn’t allowed from the device that sent it',
  outside: 'it was started from outside',
  choice: 'whoever chose full access here may no longer use it',
};

/**
 * Said at a turn that ran without the full access its chat has: a fact, not a
 * failure. The chat keeps its setting, so the next message may run with it.
 */
export function FullAccessNote({
  refusal,
  besideAgent = false,
}: {
  refusal: FullAccessRefusal;
  /** The message stands on the agents' side, and so does its note. */
  besideAgent?: boolean;
}) {
  return (
    <p
      className={`message__full-access-note${besideAgent ? ' message__full-access-note--agent' : ''}`}
      role="note"
    >
      This ran with the normal approvals, because {BECAUSE[refusal]}.
    </p>
  );
}

/** The places of messages whose turn before them already said the same. */
export function repeatedFullAccessRefusals(
  messages: readonly Pick<
    ChatMessage,
    'role' | 'steer' | 'fullAccessRefused'
  >[],
): ReadonlySet<number> {
  const repeated = new Set<number>();
  let before: FullAccessRefusal | undefined;
  messages.forEach((message, index) => {
    // A steer joins the turn before it and runs as that one does.
    if (message.role !== 'user' || message.steer) return;
    if (message.fullAccessRefused && message.fullAccessRefused === before)
      repeated.add(index);
    before = message.fullAccessRefused;
  });
  return repeated;
}
