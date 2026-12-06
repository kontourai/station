/**
 * The `/side` slash command (#5865, the Side chats preview), whole: the row
 * the slash menu lists and how a typed line is read. The menu
 * (`useSlashCommands`) and the submit-time handler (`useSlashCommandHandler`)
 * both read this one definition; the action it runs is the surface's own
 * (`autocomplete.sideChat`), passed the way `/new` gets its action.
 *
 * `/side` takes no question. Sent alone it opens a side chat, an ordinary fork
 * of this chat that carries a marker; the question is asked in the side chat.
 */
export const SIDE_CHAT_COMMAND = {
  cmd: '/side',
  description: 'Open a side chat · re-reads this chat',
  /**
   * What follows `/side` on a line, trimmed, or `null` for any other line.
   * `/side` alone gives the empty string.
   */
  rest(line: string): string | null {
    const match = /^\/side(?:\s+([\s\S]*))?$/iu.exec(line.trim());
    return match ? (match[1] ?? '').trim() : null;
  },
} as const;

/** Said when `/side` is followed by text: it takes no question. */
const SIDE_CHAT_NO_QUESTION = 'Send /side alone, then ask in the side chat';

/** Whether a submitted line is `/side`, alone or followed by text. */
export function isSideChatLine(line: string): boolean {
  return SIDE_CHAT_COMMAND.rest(line) !== null;
}

/**
 * What the host knows about making a side chat from the chat a line came
 * from: `unavailable` is why it cannot (absent when it can).
 */
export interface SideChatCommandHost {
  unavailable?: string;
}

/**
 * What submitting a line did. `not-side`: the line is not `/side`, or the
 * preview is off (no host), so the line is read as it always was. `started`:
 * the host took it and the line is spent. `refused`: nothing was created, the
 * line stays as typed, and `reason` says why in a few words.
 */
export type SideChatLineResult =
  | { kind: 'not-side' }
  | { kind: 'started' }
  | { kind: 'refused'; reason: string };

/**
 * Runs a submitted `/side` line, in the turn it was submitted and before any
 * module is loaded or any engine's own handling of the line. With the preview
 * on (a host is passed) the line is the host's whether or not a side chat can
 * be made here, so it never reaches an engine.
 */
export function runSideChatLine(
  line: string,
  host: (SideChatCommandHost & { start: () => string | undefined }) | undefined,
): SideChatLineResult {
  const rest = host ? SIDE_CHAT_COMMAND.rest(line) : null;
  if (rest === null || !host) return { kind: 'not-side' };
  if (host.unavailable) return { kind: 'refused', reason: host.unavailable };
  if (rest) return { kind: 'refused', reason: SIDE_CHAT_NO_QUESTION };
  const reason = host.start();
  return reason ? { kind: 'refused', reason } : { kind: 'started' };
}
