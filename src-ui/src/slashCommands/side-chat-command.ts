/**
 * The `/side` slash command (#5865, the Side chats preview), whole: the row
 * the slash menu lists and how a typed line is read. The menu
 * (`useSlashCommands`) and the submit-time handler (`useSlashCommandHandler`)
 * both read this one definition; the action it runs is the surface's own
 * (`autocomplete.startSideChat`), passed the way `/new` gets its action.
 */
export const SIDE_CHAT_COMMAND = {
  cmd: '/side',
  /** What it does, then what it costs: the side chat re-reads this chat. */
  description: 'Ask in a side chat · re-reads this chat',
  /**
   * The question on a `/side` line, exactly as typed, or `null` for any other
   * line. A question is prose: it is not split into shell words, so an
   * apostrophe in it is not an unclosed quote. `/side` alone is the empty
   * question, which is refused: a side chat always starts with one.
   */
  question(line: string): string | null {
    const match = /^\/side(?:\s+([\s\S]*))?$/iu.exec(line.trim());
    return match ? (match[1] ?? '').trim() : null;
  },
  /**
   * What the composer holds after the menu row: a `/side` line stays as it is,
   * and anything else becomes the question after `/side `.
   */
  prefill(typed: string): string {
    return SIDE_CHAT_COMMAND.question(typed) === null
      ? `/side ${typed}`
      : typed;
  },
} as const;

/** Said by `/side` alone: a side chat always starts with a question. */
const SIDE_CHAT_NEEDS_QUESTION = 'Add a question after /side';
/** A question that starts with `/` would be read as a command, so it is refused. */
const SIDE_CHAT_NO_SLASH = 'A question can’t start with /';

/** Why `question` cannot start a side chat, in a few words; none if it can. */
export function sideChatQuestionRefusal(question: string): string | undefined {
  const text = question.trim();
  if (!text) return SIDE_CHAT_NEEDS_QUESTION;
  if (text.startsWith('/')) return SIDE_CHAT_NO_SLASH;
  return undefined;
}

/** Why the menu row cannot turn what is typed into a question, if it cannot. */
export function sideChatLineRefusal(typed: string): string | undefined {
  const text = typed.trim();
  return text.startsWith('/') && SIDE_CHAT_COMMAND.question(text) === null
    ? SIDE_CHAT_NO_SLASH
    : undefined;
}

/**
 * What submitting a line did. `not-side`: the line is not `/side`, or this
 * surface cannot start a side chat (the preview is off), so the line is read
 * as it always was. `started`: the surface took the question; the composer is
 * not touched here, because the line leaves it only once the side chat exists
 * and holds the question. `refused`: it could not start, and `reason` says why
 * in a few words.
 */
export type SideChatLineResult =
  | { kind: 'not-side' }
  | { kind: 'started' }
  | { kind: 'refused'; reason: string };

/**
 * Runs a submitted `/side` line, in the turn it was submitted and before any
 * module is loaded, so the action it calls is the one bound to the chat the
 * line came from. It takes precedence over every engine's own handling of the
 * line, but only where the surface passed the action.
 */
export function runSideChatLine(
  line: string,
  startSideChat: ((question: string) => string | undefined) | undefined,
): SideChatLineResult {
  const question = startSideChat ? SIDE_CHAT_COMMAND.question(line) : null;
  if (question === null || !startSideChat) return { kind: 'not-side' };
  const unaskable = sideChatQuestionRefusal(question);
  if (unaskable) return { kind: 'refused', reason: unaskable };
  const reason = startSideChat(question);
  return reason ? { kind: 'refused', reason } : { kind: 'started' };
}
