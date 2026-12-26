/**
 * The name a person gave a conversation an engine runs. It sits beside the
 * automatic title in `orchestration_conversation_history`, which keeps being
 * derived and generated underneath: every title read prefers the name, no
 * title writer can touch it, and removing the row is how a cleared name goes
 * back to the automatic title.
 *
 * Keyed by conversation, not by Session, so a continuation or a handoff to
 * another engine keeps it.
 */
export const CONVERSATION_NAMES_MIGRATION = `
CREATE TABLE IF NOT EXISTS orchestration_conversation_names (
  conversation_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  named_at TEXT NOT NULL
);
`;
