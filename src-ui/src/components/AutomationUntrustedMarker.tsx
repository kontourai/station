import { StatusChip } from './StatusChip';
import './AutomationUntrustedMarker.css';

/**
 * #5869: the one marker for a chat an automation rule started while its
 * conversation is marked as having read untrusted content: in the Task's
 * details, on the chat's approval prompt and on the approval's inbox row.
 * Driven by the chat's own mark (`AutomationChatHold.held`), never by the
 * item's author, and it says only what the mark means.
 */
export function AutomationUntrustedMarker({ held }: { held: boolean }) {
  if (!held) return null;
  return (
    <p
      className="automation-untrusted-marker"
      data-testid="automation-untrusted-marker"
    >
      <StatusChip tone="caution">Untrusted content</StatusChip>
      <span>
        An automation rule started this chat. It is marked as having read
        untrusted content.
      </span>
    </p>
  );
}
