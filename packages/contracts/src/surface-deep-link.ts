/** Legacy URL spelling only; no Activity surface is registered. */
export const ACTIVITY_SURFACE_ID = 'activity' as const;

export const SURFACE_DEEP_LINK_QUERY_KEYS = {
  surface: 'surface',
  session: 'session',
  focus: 'focus',
  messageSession: 'messageSession',
  messageDirection: 'messageDirection',
  messageRequest: 'messageRequest',
} as const;

export interface SessionMessageAnchor {
  direction: 'sent' | 'received';
  requestKey: string;
}

/** Presentation-only exact join key; it grants no conversation access. */
export function isSessionMessageAnchor(
  value: unknown,
): value is SessionMessageAnchor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const anchor = value as Record<string, unknown>;
  return (
    (anchor.direction === 'sent' || anchor.direction === 'received') &&
    typeof anchor.requestKey === 'string' &&
    anchor.requestKey.length > 0 &&
    anchor.requestKey.length <= 128
  );
}

export type ActivityFocusHint = 'evidence';

export interface ActivityDeepLinkIntent {
  sessionId?: string;
  focus?: ActivityFocusHint;
  messageAnchor?: SessionMessageAnchor;
  childId?: string;
  childSessionId?: string;
  childTitle?: string;
}

export interface SurfaceDeepLinkIntent {
  surfaceId: string;
  sessionId?: string;
  focus?: ActivityFocusHint;
  messageAnchor?: SessionMessageAnchor;
  childId?: string;
  childSessionId?: string;
  childTitle?: string;
}

export interface SurfaceDeepLinkInput {
  surfaceId: string;
  sessionId?: string;
  focus?: ActivityFocusHint;
  messageAnchor?: SessionMessageAnchor;
  childId?: string;
  childSessionId?: string;
  childTitle?: string;
}

/**
 * `/?surface=<enc>[&session=<enc>][&focus=evidence]` with optional
 * `messageSession`, `messageDirection`, and `messageRequest` for an exact record.
 * An anchor requires a Session of 1–512 characters, a sent/received direction,
 * and a request key of 1–128 characters. An invalid or sessionless anchor is
 * omitted; Session navigation remains available. All values are URL-encoded.
 */
export function surfaceDeepLink(input: SurfaceDeepLinkInput): string {
  const surface = encodeURIComponent(input.surfaceId);
  if (!input.sessionId) return `/?surface=${surface}`;

  const session = encodeURIComponent(input.sessionId);
  const focus = input.focus === 'evidence' ? '&focus=evidence' : '';
  const message =
    input.sessionId.length <= 512 && isSessionMessageAnchor(input.messageAnchor)
      ? `&${new URLSearchParams({ messageSession: input.sessionId, messageDirection: input.messageAnchor.direction, messageRequest: input.messageAnchor.requestKey })}`
      : '';
  const child = input.childSessionId
    ? `&${new URLSearchParams({ childSession: input.childSessionId, childTitle: input.childTitle ?? 'Delegate' })}`
    : input.childId
      ? `&${new URLSearchParams({ child: input.childId, childTitle: input.childTitle ?? 'Subagent' })}`
      : '';
  return `/?surface=${surface}&session=${session}${focus}${message}${child}`;
}

/** Compatibility name for stored Activity producers; sessions now open in Chat. */
export function activityDeepLink(intent?: ActivityDeepLinkIntent): string {
  return intent?.sessionId
    ? surfaceDeepLink({ surfaceId: 'chat', ...intent })
    : '/notifications';
}

/**
 * The URL a message carries for a conversation a person referenced
 * (`[label](<url>)`, written by the chat composer): the Chat deep link,
 * `/?surface=chat&session=<encodeURIComponent(id)>`. The server's
 * `read_conversation` reference rule recognises exactly the links
 * {@link parseConversationReferenceIds} reads, so the composer and that rule
 * share this one spelling.
 */
export function conversationReferenceUrl(conversationId: string): string {
  return `/?surface=chat&session=${encodeURIComponent(conversationId)}`;
}

/** Before chats moved to the Chat surface, references were written as `/activity?session=<id>`. */
const LEGACY_CONVERSATION_REFERENCE_URL_PREFIX = '/activity?session=';

/**
 * The Markdown link targets (`](<url>)`) that reference `conversationId`:
 * the current form first, then the legacy `/activity` form messages sent
 * before the move still carry. A substring prefilter for stored prompts;
 * {@link parseConversationReferenceIds} is the exact match.
 */
export function conversationReferenceLinkTargets(
  conversationId: string,
): string[] {
  return [
    `](${conversationReferenceUrl(conversationId)})`,
    `](${LEGACY_CONVERSATION_REFERENCE_URL_PREFIX}${encodeURIComponent(conversationId)})`,
  ];
}

const CONVERSATION_REFERENCE_LINK =
  /\]\((?:\/\?surface=chat&session=|\/activity\?session=)([^)\s]+)\)/gu;

/**
 * The conversation ids a message references, decoded, in the current
 * ({@link conversationReferenceUrl}) or legacy `/activity?session=` form. An
 * undecodable target is skipped; a bare URL or a longer id sharing a prefix
 * is not a reference.
 */
export function parseConversationReferenceIds(text: string): string[] {
  const ids: string[] = [];
  for (const match of text.matchAll(CONVERSATION_REFERENCE_LINK)) {
    try {
      ids.push(decodeURIComponent(match[1] ?? ''));
    } catch {
      // Not a link the composer wrote.
    }
  }
  return ids.filter((id) => id.length > 0);
}
