/**
 * #5865 (the Side chats preview): what a saved fork is to its source, as
 * columns of its row rather than fields read out of its snapshot. A fork's
 * snapshot is one document that holds the whole copied transcript and can be
 * damaged on its own; the cap on side chats, the marker, and a side chat's
 * listing must neither depend on it nor load it.
 *
 * - `relation` is `'side-chat'` for a side chat and NULL for an ordinary fork.
 * - `branch_point_turn_id` is the turn a side chat branched from, which a list
 *   row shows ("from turn …"); NULL for an ordinary fork, whose turn is on its
 *   `conversation.forked` event.
 *
 * No CHECK constraint: SQLite cannot widen one without a table rebuild, and
 * only the event store writes the columns. A development home that saved a side
 * chat before these columns existed is not migrated (nothing has shipped): that
 * row reads as an ordinary fork.
 */
const ADDED_COLUMNS = ['relation', 'branch_point_turn_id'] as const;

export function ensureConversationForkContextRelationColumn(db: {
  prepare(sql: string): { all(): unknown[] };
  exec(sql: string): void;
}): void {
  const hasColumn = (name: string) =>
    (
      db
        .prepare('PRAGMA table_info(orchestration_conversation_fork_context)')
        .all() as Array<{ name?: unknown }>
    ).some((column) => column?.name === name);
  for (const name of ADDED_COLUMNS) {
    if (hasColumn(name)) continue;
    try {
      db.exec(
        `ALTER TABLE orchestration_conversation_fork_context ADD COLUMN ${name} TEXT`,
      );
    } catch (error) {
      // Two EventStore instances can race the additive upgrade; only the
      // already-landed column makes that benign.
      if (!hasColumn(name)) throw error;
    }
  }
  // A side chat is listed under its source by reading these rows, not by an
  // event on the source's stream, so the source id is looked up directly.
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_fork_context_source
       ON orchestration_conversation_fork_context(source_conversation_id)`,
  );
}
