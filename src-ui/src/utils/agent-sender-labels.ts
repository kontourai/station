import type { EngineId } from '@kontourai/station-contracts/agent-identity';
import type { ClientOriginSender } from '@kontourai/station-contracts/client-origin';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';

/**
 * The one place a recorded message sender becomes words. The chat header,
 * the phone cause disclosure and the inbox row chip all name a sender, and
 * each used to carry its own copy of the `sender.kind` switch.
 */

/** Which Station flow sent a row nobody typed (`stationTurnOrigin`). */
export type IncomingStationOrigin = 'delegation' | 'automation';

export const PULL_REQUEST_FEEDBACK_LABEL = 'Pull request feedback from Station';
export const PROVIDER_TURN_LABEL = 'The engine replied on its own';
export const COORDINATOR_LABEL = 'Update from Station';

/** What to call a sender's Session when it has no title. */
export function senderSessionLabel(sender: ClientOriginSender): string {
  return sender.title ?? `Session ${sender.sessionId.slice(0, 8)}`;
}

/** The sender's Agent: its own name, else its engine's. */
export function senderAgentLabel(
  sender: ClientOriginSender,
): string | undefined {
  return (
    sender.agent ??
    (sender.engine
      ? (engineDisplayLabel(sender.engine as EngineId) ?? sender.engine)
      : undefined)
  );
}

/**
 * An unattributed row a known Station flow sent says which flow: a delegated
 * Task's brief is the delegating agent's instructions, not "sender unknown".
 */
export function unattributedLabel(
  origin: IncomingStationOrigin | undefined,
): string {
  if (origin === 'delegation') return 'Task brief from the delegating agent';
  if (origin === 'automation') return 'Automation run started by Station';
  return 'Automated message · sender unknown';
}

/**
 * The one-line cause of an incoming message: "From <Session> · <agent>",
 * "Task result from …", or the Station flow that sent it.
 */
export function incomingSenderSummary(
  sender: ClientOriginSender,
  origin?: IncomingStationOrigin,
): string {
  if (sender.kind === 'unattributed') return unattributedLabel(origin);
  if (sender.kind === 'provider') return PROVIDER_TURN_LABEL;
  if (sender.kind === 'coordinator') return COORDINATOR_LABEL;
  if (sender.kind === 'pull-request-feedback')
    return PULL_REQUEST_FEEDBACK_LABEL;
  const agent = senderAgentLabel(sender);
  if (sender.kind === 'delegation-result')
    return `Task result from ${sender.title ?? agent ?? senderSessionLabel(sender)}`;
  return `From ${senderSessionLabel(sender)}${agent ? ` · ${agent}` : ''}`;
}

/**
 * The short sender name an inbox row can afford: the Agent before the
 * Session title, because a row already shows its own title and a second one
 * would wrap on a phone. The full summary stays in the chat and its hover
 * card.
 */
export function incomingSenderChipLabel(sender: ClientOriginSender): string {
  if (sender.kind === 'unattributed') return 'Automated message';
  if (sender.kind === 'provider') return 'Engine turn';
  if (sender.kind === 'coordinator') return 'From Station';
  if (sender.kind === 'pull-request-feedback') return 'PR feedback';
  const source =
    senderAgentLabel(sender) ?? sender.title ?? senderSessionLabel(sender);
  if (sender.kind === 'delegation-result') return `Result from ${source}`;
  return `From ${source}`;
}
