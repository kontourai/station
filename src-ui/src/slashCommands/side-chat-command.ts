/**
 * The `/side` slash command (#5865, the Side chats preview), whole: the row
 * the slash menu lists and how a typed line is read. The menu
 * (`useSlashCommands`) and the dispatcher (`dispatchSlashCommand`) both read
 * this one definition; the action it runs is the surface's own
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
   * question, which opens the side chat with nothing to send.
   */
  question(line: string): string | null {
    const match = /^\/side(?:\s+([\s\S]*))?$/iu.exec(line.trim());
    return match ? (match[1] ?? '').trim() : null;
  },
} as const;
