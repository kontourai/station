import { STANDING_AGENT_PREVIEW } from '@kontourai/station-contracts/standing-agents';
import type { ChatMessage } from '../types';

/**
 * Put in Orbit: what a chat hands to Orbit setup. Only the person's own
 * messages travel. Answers, files and approvals stay in the chat, and the
 * handoff lives in memory so chat text never reaches device storage.
 */
export type OrbitChatHandoff = {
  apiBase: string;
  authorityKey: string;
  chatTitle: string;
  agentSlug: string;
  agentName?: string;
  /** The person's messages, oldest first. */
  requests: string[];
  /** Where Back returns when the chat was a page rather than the dock. */
  returnPath?: string;
  offeredAt: number;
};

const MAX_REQUESTS = 12;
const MAX_REQUEST_LENGTH = 12_000;
const OFFER_LIFETIME_MS = 60_000;

let pending: OrbitChatHandoff | undefined;
const listeners = new Set<() => void>();

function publish(next: OrbitChatHandoff | undefined) {
  pending = next;
  for (const listener of listeners) listener();
}

export function canPutInOrbit(chat: {
  flags: ReadonlySet<string>;
  /** The chat belongs to the Station this browser is signed in to. */
  hostConversation: boolean;
  canMutate: boolean;
  replay?: boolean;
  imported?: boolean;
  conversationId?: string;
}): boolean {
  return (
    chat.flags.has(STANDING_AGENT_PREVIEW) &&
    chat.hostConversation &&
    chat.canMutate &&
    !chat.replay &&
    !chat.imported &&
    // An Orbit home chat is already in Orbit.
    !chat.conversationId?.startsWith('standing-agent:')
  );
}

/** The first message and the most recent ones, bounded for one setup form. */
export function orbitChatRequests(messages: readonly ChatMessage[]): string[] {
  const requests = messages
    .filter(
      (message) =>
        message.role === 'user' &&
        !message.ephemeral &&
        !message.rewound &&
        !message.sender &&
        !message.stationOrigin &&
        !message.stationCheckBack &&
        !message.stationMemoryContinuation &&
        !message.stationRestartContinuation,
    )
    .map((message) => {
      const text = message.contentParts?.length
        ? message.contentParts
            .filter((part) => part.type === 'text')
            .map((part) => part.content ?? '')
            .join('\n')
        : message.content;
      return text.trim().slice(0, MAX_REQUEST_LENGTH);
    })
    .filter((text) => text && !text.startsWith('[SYSTEM_EVENT]'));
  return requests.length > MAX_REQUESTS
    ? [requests[0]!, ...requests.slice(1 - MAX_REQUESTS)]
    : requests;
}

export function offerOrbitChat(handoff: Omit<OrbitChatHandoff, 'offeredAt'>) {
  publish({ ...handoff, offeredAt: Date.now() });
}

export function readOrbitChatOffer(): OrbitChatHandoff | undefined {
  return pending;
}

/** An offer a cancelled navigation left behind does not open setup later. */
export function orbitChatOfferCurrent(
  handoff: OrbitChatHandoff,
  scope: { apiBase: string; authorityKey: string },
  now = Date.now(),
): boolean {
  return (
    handoff.apiBase === scope.apiBase &&
    handoff.authorityKey === scope.authorityKey &&
    now - handoff.offeredAt <= OFFER_LIFETIME_MS
  );
}

export function clearOrbitChatOffer() {
  if (pending) publish(undefined);
}

export function subscribeOrbitChatOffer(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
