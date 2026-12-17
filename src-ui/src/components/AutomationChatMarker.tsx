import { AUTOMATION_CHAT_HELD_REASON } from '@kontourai/station-contracts/automation';
import { StatusChip } from './StatusChip';
import './AutomationChatMarker.css';

/**
 * #5869: the one note for a chat an automation rule started: in the Task's
 * details, on the chat's approval prompt and inside the phone's approval
 * sheets, and wherever an approval is answered away from its chat (its inbox
 * row, the attention card, the notification list, the request inspection).
 * Driven by the server's hold read (`AutomationChatHold.held`). It is an
 * ordinary state, not a warning.
 */
export function AutomationChatMarker({ held }: { held: boolean }) {
  if (!held) return null;
  return (
    <p className="automation-chat-marker" data-testid="automation-chat-marker">
      <StatusChip tone="neutral">Automation chat</StatusChip>
      <span>{AUTOMATION_CHAT_HELD_REASON}</span>
    </p>
  );
}

/**
 * #5869: the same state in a chat's own header, beside its other state,
 * where the actions it withholds are listed. The reason is its hover text
 * and is read out with the chip.
 */
export function AutomationChatChip() {
  return (
    <span
      className="automation-chat-held"
      data-testid="automation-chat-chip"
      title={AUTOMATION_CHAT_HELD_REASON}
    >
      <StatusChip tone="neutral">Automation chat</StatusChip>
      <span className="sr-only">{AUTOMATION_CHAT_HELD_REASON}</span>
    </span>
  );
}
