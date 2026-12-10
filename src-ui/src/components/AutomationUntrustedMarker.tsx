import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useAutomationChatHold } from './automationNewItems';
import { StatusChip } from './StatusChip';
import './AutomationUntrustedMarker.css';

/**
 * #5869: the one marker for a chat an automation rule started while its
 * conversation is marked as having read untrusted content: in the Task's
 * details, on the chat's approval prompt and inside the phone's approval
 * sheets, and wherever an approval is answered away from its chat (its inbox
 * row, the attention card, the notification list, the request inspection).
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

/**
 * #5869: the marker for an approval answered away from its chat, read from
 * that chat's own Station through the request's connection.
 */
export function AutomationRequestMarker({
  threadId,
  authority,
}: {
  threadId: string;
  authority:
    | (ApiRequestScope & { apiBase: string; isCurrent(): boolean })
    | null
    | undefined;
}) {
  const { held } = useAutomationChatHold(
    authority?.isCurrent() ? threadId : undefined,
    authority ? { apiBase: authority.apiBase, requestScope: authority } : {},
  );
  return <AutomationUntrustedMarker held={held} />;
}
