import {
  CHAT_OWNER_UNREADABLE_CODE,
  CHAT_OWNER_UNREADABLE_MESSAGE,
} from '@kontourai/station-contracts/orchestration';
import type { ChatsOfNumber } from '../../domain/conversation-memory-storage.js';
import { isOperatorOwner, ownerIsAsked, sameOwner } from './operator-owner.js';
import { principalKind } from './principal-kinds.js';

/**
 * Whether a person may go on with, or begin, the chat of this number.
 * For the Station's owner alone: `asked` waits for their answer whose sign-in
 * it is, and `unclear` names the files that would say whose chat it is. Anybody
 * else is told no more than that there is no such chat.
 */
export type ChatOfNumberAnswer =
  | 'yes'
  | 'no'
  | 'asked'
  | { readonly unclear: readonly string[] };

/** What the owner is told, and in words any client shows as they are. */
export const chatOwnerUnreadable = (files: readonly string[]) => ({
  code: CHAT_OWNER_UNREADABLE_CODE,
  error: `Not sent. ${CHAT_OWNER_UNREADABLE_MESSAGE}${
    files.length > 0 ? ` The file: ${files.join(', ')}` : ''
  }`,
});

/** A start under a number that isn't theirs (`mayGoByNumber`). */
export class ChatOfNumberRefusedError extends Error {
  readonly code?: string;
  constructor(answer: Exclude<ChatOfNumberAnswer, 'yes'>) {
    const unreadable =
      typeof answer === 'string'
        ? undefined
        : chatOwnerUnreadable(answer.unclear);
    super(unreadable?.error ?? 'The requested conversation is unavailable.');
    this.name = 'ChatOfNumberRefusedError';
    if (unreadable) this.code = unreadable.code;
  }
}

/**
 * The owner's are also those from before there were people. Only a record may
 * carry such a bare name: whoever asks under one is not taken for the owner.
 */
const isTheirs = (ownerId: string, personId: string) =>
  sameOwner(ownerId, personId) ||
  (isOperatorOwner(personId) &&
    (!ownerId.includes(':') || principalKind(ownerId) === 'agent'));

/** Station's own work that is nobody's: its numbers are its own. */
export const STATION_ITSELF_ID = 'service:station';

/** Who a number Station made itself was made for (`createChatConversationId`). */
const namedByNumber = (conversationId: string) =>
  /^(.+):\d{13}:[0-9a-z]+$/.exec(conversationId)?.[1];

/**
 * The one rule for a chat's number, wherever somebody names one: a whole chat
 * is its person's. What is left of a damaged one is its person's too, if
 * anything still says who that is, and otherwise the Station owner's.
 *
 * A person can write any name into a number they choose, so nobody begins a
 * chat under one that names somebody else, and the name of a whole chat's
 * number says nothing. A chat's files are named by its number: going on in
 * somebody else's under a number of one's own is not possible.
 *
 * A folder nobody can look into holds up only people who aren't the owner: no
 * word gets out of it either way, and the owner has to be able to start a chat.
 */
export function mayGoOnFrom(
  { owners, damaged, files, unopened, closed }: ChatsOfNumber,
  conversationId: string,
  personId: string,
): ChatOfNumberAnswer {
  const isOwner = isOperatorOwner(personId);
  const whole = !damaged && owners.length > 0;
  const named = whole ? undefined : namedByNumber(conversationId);
  const all = named === undefined ? owners : [...owners, named];
  const others = all.filter((ownerId) => !isTheirs(ownerId, personId));
  if (others.length > 0) {
    if (!isOwner) return 'no';
    if (others.some(ownerIsAsked)) return 'asked';
    return damaged ? { unclear: files } : 'no';
  }
  if (unopened) return isOwner ? { unclear: unopened } : 'no';
  if (whole || isOwner) return 'yes';
  if (closed && personId !== STATION_ITSELF_ID) return 'no';
  return !damaged || all.length > 0 ? 'yes' : 'no';
}

export async function mayGoByNumber(
  store: { chatsOfNumber(conversationId: string): Promise<ChatsOfNumber> },
  conversationId: string,
  personId: string,
): Promise<ChatOfNumberAnswer> {
  return mayGoOnFrom(
    await store.chatsOfNumber(conversationId),
    conversationId,
    personId,
  );
}
