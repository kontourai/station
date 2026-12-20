import {
  composerDisplayValue,
  parseComposerTokens,
} from '../components/chat/composer-mentions';

/**
 * Finds the composer trigger the caret is in: `/` for commands, `@` for
 * mentions and `#` for pull request references. The trigger is the word that
 * ends at the caret, so a menu follows the caret anywhere in a message rather
 * than only when the whole draft is one word.
 *
 * Pure and bounded: it reads at most `MAX_TRIGGER_TOKEN_LENGTH` characters back
 * from the caret, so a huge pasted block costs the same as a short word.
 * Callers decide which kinds open a menu and where (commands stay
 * start-of-message only, because a command runs as the whole message).
 */

export type ComposerTriggerKind = 'slash' | 'mention' | 'pr';

export interface ComposerTrigger {
  kind: ComposerTriggerKind;
  /** The text typed after the trigger character, up to the caret. */
  query: string;
  /** From the trigger character up to the caret; replace it to insert a choice. */
  range: { start: number; end: number };
  /** The trigger character is the message's first character. */
  atMessageStart: boolean;
}

/** A word longer than this is pasted text, not a query anyone is typing. */
export const MAX_TRIGGER_TOKEN_LENGTH = 256;

const TRIGGER_KINDS: Readonly<Record<string, ComposerTriggerKind>> = {
  '/': 'slash',
  '@': 'mention',
  '#': 'pr',
};

/**
 * Opening punctuation a mention or reference may follow, as in `(@file)` or
 * `"#123"`. A command must begin its word.
 */
const OPENERS = new Set(['(', '[', '{', '"', "'", '“', '‘', '«', '<']);

function isWhitespace(character: string): boolean {
  return /\s/u.test(character);
}

export function detectComposerTrigger(
  text: string,
  cursor: number,
  selectionEnd: number = cursor,
): ComposerTrigger | null {
  // A selection is a replacement in progress, not a query.
  if (selectionEnd !== cursor) return null;
  if (!Number.isInteger(cursor) || cursor < 1 || cursor > text.length)
    return null;

  let wordStart = cursor;
  while (wordStart > 0 && !isWhitespace(text[wordStart - 1])) {
    if (cursor - wordStart >= MAX_TRIGGER_TOKEN_LENGTH) return null;
    wordStart--;
  }

  let triggerIndex = wordStart;
  while (triggerIndex < cursor && OPENERS.has(text[triggerIndex]))
    triggerIndex++;
  if (triggerIndex >= cursor) return null;

  const character = text[triggerIndex];
  const kind = TRIGGER_KINDS[character];
  if (!kind) return null;
  if (kind === 'slash' && triggerIndex !== wordStart) return null;

  const query = text.slice(triggerIndex + 1, cursor);
  // `a@b@c`, `/usr/bin` and `##` are text, not a trigger and its query.
  if (query.includes(character)) return null;

  return {
    kind,
    query,
    range: { start: triggerIndex, end: cursor },
    atMessageStart: triggerIndex === 0,
  };
}

/**
 * The `@` mention being typed at `cursor` in a composer value, read on its
 * display text (chips count as one character). Kept here rather than in
 * `composer-mentions`, which Home loads at first paint, so the detector loads
 * only with the composer that uses it.
 */
export function mentionQueryAt(
  value: string,
  cursor: number,
): { start: number; query: string } | null {
  const trigger = detectComposerTrigger(
    composerDisplayValue(value, parseComposerTokens(value)),
    cursor,
  );
  return trigger?.kind === 'mention'
    ? { start: trigger.range.start, query: trigger.query }
    : null;
}

/**
 * The command query the caret is in, or null. A command runs as the whole
 * message, so only a `/` that begins the message opens the command menu; a
 * `/` later in the draft is text. `cursor` is the caret in the displayed
 * draft; omitted, the draft's end.
 */
export function commandQueryAt(value: string, cursor?: number): string | null {
  const display = composerDisplayValue(value);
  const trigger = detectComposerTrigger(display, cursor ?? display.length);
  return trigger?.kind === 'slash' && trigger.atMessageStart
    ? trigger.query
    : null;
}

/**
 * The `#` query the caret is in, in display offsets. A `#123` that is already
 * a chosen pull request is not a query.
 */
export function pullRequestQueryAt(
  value: string,
  cursor: number,
): { start: number; query: string } | null {
  const tokens = parseComposerTokens(value);
  const trigger = detectComposerTrigger(
    composerDisplayValue(value, tokens),
    cursor,
  );
  if (trigger?.kind !== 'pr') return null;
  const { start } = trigger.range;
  if (
    tokens.some(
      (token) => start >= token.displayStart && start < token.displayEnd,
    )
  )
    return null;
  return { start, query: trigger.query };
}
