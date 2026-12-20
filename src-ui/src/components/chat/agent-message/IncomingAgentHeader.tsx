import type { ClientOriginSender } from '@kontourai/station-contracts/client-origin';
import type { ReactNode } from 'react';
import { useChatWorkspacePreview } from '../../../app-shell/chat-workspace-preview';
import {
  COORDINATOR_LABEL,
  type IncomingStationOrigin,
  incomingSenderSummary,
  PROVIDER_TURN_LABEL,
  PULL_REQUEST_FEEDBACK_LABEL,
  senderAgentLabel,
  senderSessionLabel,
  unattributedLabel,
} from '../../../utils/agent-sender-labels';
import { ArrowDownGlyph, DocumentGlyph, InboxGlyph } from '../../icons/Glyph';
import { AgentSessionLink } from './AgentSessionLink';
import './agent-message.css';

/** The accessible name of the whole incoming message. */
export function incomingMessageLabel(
  sender: ClientOriginSender,
  origin?: IncomingStationOrigin,
): string {
  if (sender.kind === 'unattributed')
    return origin
      ? `${unattributedLabel(origin)}, not from you`
      : 'Automated message: sender unknown';
  if (sender.kind === 'provider') return PROVIDER_TURN_LABEL;
  if (sender.kind === 'coordinator') return COORDINATOR_LABEL;
  if (sender.kind === 'pull-request-feedback')
    return `${PULL_REQUEST_FEEDBACK_LABEL}, not from you`;
  const agent = senderAgentLabel(sender);
  // A result names the chat it came from when that was recorded; a turn from
  // before that has only its Agent or Session.
  const source = sender.title ?? agent ?? senderSessionLabel(sender);
  if (sender.kind === 'delegation-result') return `Task result from ${source}`;
  return `Message from another agent: ${senderSessionLabel(sender)}${agent ? `, ${agent}` : ''}`;
}

/**
 * The header of a message another agent sent: an inbox icon, "From <Session>
 * · <agent>", and a link to the Session that sent it. The words and the icon
 * say who sent it; the accent colour only repeats it.
 */
export function IncomingAgentHeader({
  sender,
  origin,
}: {
  sender: ClientOriginSender;
  origin?: IncomingStationOrigin;
}) {
  if (sender.kind === 'unattributed')
    return (
      <p
        className="agent-cause"
        {...(origin ? { 'data-station-origin': origin } : {})}
      >
        <InboxGlyph />
        {unattributedLabel(origin)}
      </p>
    );
  if (sender.kind === 'provider')
    return (
      <p className="agent-cause">
        <InboxGlyph />
        {PROVIDER_TURN_LABEL}
      </p>
    );
  if (sender.kind === 'coordinator')
    return (
      <p className="agent-cause">
        <InboxGlyph />
        {COORDINATOR_LABEL}
      </p>
    );
  // Station composed it from the pull request's checks and reviews: not a
  // link, since no Session sent it.
  if (sender.kind === 'pull-request-feedback')
    return (
      <p className="agent-cause">
        <InboxGlyph />
        {PULL_REQUEST_FEEDBACK_LABEL}
      </p>
    );
  const session = senderSessionLabel(sender);
  const agent = senderAgentLabel(sender);
  const requestKey =
    sender.kind === 'delegation-result' &&
    !sender.requestKey?.startsWith('delegation-result:')
      ? undefined
      : sender.requestKey;
  return (
    <div className="agent-incoming__header">
      <span className="agent-incoming__icon" aria-hidden="true">
        {sender.kind === 'delegation-result' && !requestKey ? (
          <DocumentGlyph />
        ) : (
          <InboxGlyph />
        )}
      </span>
      <AgentSessionLink
        sessionId={sender.sessionId}
        requestKey={requestKey}
        direction="sent"
        className="agent-incoming__link"
        label={`Open ${session}, the Session that sent this message`}
      >
        <span className="agent-incoming__from">
          {sender.kind === 'delegation-result' ? 'Task result from' : 'From'}
        </span>{' '}
        <span className="agent-incoming__session">{session}</span>
        {agent ? (
          <>
            {' '}
            <span aria-hidden="true">·</span>{' '}
            <span className="agent-incoming__agent">{agent}</span>
          </>
        ) : null}
      </AgentSessionLink>
      <span className="sr-only">
        This is a message from another agent, not from you.
      </span>
    </div>
  );
}

/** The phone cause stays one row until the reader asks for its details. */
export function IncomingAgentCause({
  sender,
  origin,
  children,
}: {
  sender: ClientOriginSender;
  origin?: IncomingStationOrigin;
  children?: ReactNode;
}) {
  const label = incomingSenderSummary(sender, origin);
  const chatWorkspace = useChatWorkspacePreview().enabled;
  return (
    <details
      className="agent-cause-disclosure"
      data-agent-accent={chatWorkspace ? '' : undefined}
      open={sender.kind === 'delegation-result' || undefined}
    >
      <summary className="agent-cause">
        <InboxGlyph />
        <span>{label}</span>
        <ArrowDownGlyph className="agent-cause__caret" />
      </summary>
      <div className="agent-cause-disclosure__details agent-incoming">
        <IncomingAgentHeader sender={sender} origin={origin} />
        {sender.kind === 'provider' && (
          <p>
            {senderAgentLabel(sender) ?? 'The engine'} started this turn without
            a person or Session sending a request.
          </p>
        )}
        {children}
      </div>
    </details>
  );
}
