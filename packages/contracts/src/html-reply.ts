import type { BoardReference } from './board.js';

/** Versioned page bytes, separate from the deliberately data-only UIBlock. */
export interface HtmlReplyPage {
  version: 1;
  html: string;
  height: number;
}

export interface HtmlReplyChoice {
  id: string;
  label: string;
  summary?: string;
}

export interface HtmlReplyPublishInput {
  html: string;
  height: number;
  choices?: readonly HtmlReplyChoice[];
}

export interface PreparedHtmlReply extends HtmlReplyPage {
  choices?: readonly HtmlReplyChoice[];
}

/** A reference is display data, never permission to read the retained page. */
export interface HtmlReplyReference {
  version: 1;
  pageId: string;
  sessionId: string;
}

export function isHtmlReplyReference(
  value: unknown,
): value is HtmlReplyReference {
  return (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    value.version === 1 &&
    'pageId' in value &&
    typeof value.pageId === 'string' &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.pageId) &&
    'sessionId' in value &&
    typeof value.sessionId === 'string' &&
    value.sessionId.length > 0 &&
    value.sessionId.length <= 512
  );
}

export interface PublishedHtmlReply extends PreparedHtmlReply {
  reference: HtmlReplyReference;
  conversationId: string;
  createdAt: string;
}

export interface HtmlReplyActionTargets {
  board?: BoardReference;
  taskId?: string;
}

/** Host-owned transcript publication uses the page ID as its event ID. */
export const HTML_REPLY_PUBLICATION_ID_PREFIX = 'html-reply:';

export function isHtmlReplyPublication(event: {
  eventId: string;
  toolCallId: string;
}): boolean {
  return (
    event.toolCallId === `${HTML_REPLY_PUBLICATION_ID_PREFIX}${event.eventId}`
  );
}

export const HTML_REPLY_LIMITS = {
  sourceBytes: 256 * 1024,
  imageBytes: 2 * 1024 * 1024,
  pageBytes: 8 * 1024 * 1024,
  images: 32,
  minHeight: 100,
  maxHeight: 2000,
  choices: 8,
  choiceIdBytes: 48,
  choiceLabelBytes: 120,
  choiceSummaryBytes: 320,
  choicesBytes: 2048,
} as const;

/**
 * The retired Visual reply actions preview (graduated 2026-12-21). Its
 * catalog entry now always reads on; a client checks it on the reply's own
 * Station, so an older Station that still has the switch answers for itself.
 */
export const HTML_REPLY_CHOICES_PREVIEW_ID = 'html-reply-choices';

function isChoiceText(value: unknown, maxBytes: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maxBytes &&
    value.trim().length > 0 &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) &&
    new TextEncoder().encode(value).length <= maxBytes
  );
}

export function isHtmlReplyChoices(
  value: unknown,
): value is readonly HtmlReplyChoice[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > HTML_REPLY_LIMITS.choices
  )
    return false;
  const ids = new Set<string>();
  for (const choice of value) {
    if (
      !choice ||
      typeof choice !== 'object' ||
      Object.keys(choice).some(
        (key) => !['id', 'label', 'summary'].includes(key),
      ) ||
      typeof choice.id !== 'string' ||
      choice.id.length > HTML_REPLY_LIMITS.choiceIdBytes ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(choice.id) ||
      ids.has(choice.id) ||
      !isChoiceText(choice.label, HTML_REPLY_LIMITS.choiceLabelBytes) ||
      (choice.summary !== undefined &&
        !isChoiceText(choice.summary, HTML_REPLY_LIMITS.choiceSummaryBytes))
    )
      return false;
    ids.add(choice.id);
  }
  return (
    new TextEncoder().encode(JSON.stringify(value)).length <=
    HTML_REPLY_LIMITS.choicesBytes
  );
}

export const HTML_REPLY_THEME_KEYS = [
  'background',
  'foreground',
  'muted',
  'border',
  'accent',
  'destructive',
  'success',
  'warning',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
  'radius',
  'font-sans',
  'font-mono',
] as const;

export type HtmlReplyTheme = Partial<
  Record<(typeof HTML_REPLY_THEME_KEYS)[number], string>
>;
