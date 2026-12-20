/**
 * #5869: which Sessions an automation rule started, written by the rule's
 * own runtime when it reserves the Session and before the Agent starts. A
 * chat that holds one of these Sessions is held. Server-only: no route or
 * metadata writes it, and a person's start of the same Task writes nothing.
 *
 * `since` is when this Station began recording. A conversation that began
 * before then may be a rule's chat with no row, so the hold looks further
 * for it; one that began after has its answer here.
 */
interface StartsDatabase {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...values: string[]): unknown;
    run(...values: string[]): unknown;
  };
}

export const AUTOMATION_RULE_SESSION_STARTS_SCHEMA = `CREATE TABLE IF NOT EXISTS automation_rule_session_starts (
  session_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  intent_id TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS automation_rule_session_starts_since (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  since TEXT NOT NULL
);
INSERT OR IGNORE INTO automation_rule_session_starts_since(id, since)
  VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export interface AutomationRuleSessionStart {
  sessionId: string;
  taskId: string;
  ruleId: string;
  intentId: string;
}

/**
 * Records that the rule started `sessionId`. A Session id the rule reserved
 * once before, for a start that never ran, is taken over by this one.
 */
export function recordAutomationRuleSessionStart(
  db: StartsDatabase,
  start: AutomationRuleSessionStart,
): void {
  db.prepare(
    `INSERT INTO automation_rule_session_starts(session_id, task_id, rule_id, intent_id, recorded_at)
       VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET task_id = excluded.task_id,
       rule_id = excluded.rule_id, intent_id = excluded.intent_id,
       recorded_at = excluded.recorded_at`,
  ).run(
    start.sessionId,
    start.taskId,
    start.ruleId,
    start.intentId,
    new Date().toISOString(),
  );
}

/**
 * Removes the record of a start that never reached the Agent, so a person
 * who later starts the Task in the same Session id starts an ordinary chat.
 */
export function clearAutomationRuleSessionStart(
  db: StartsDatabase,
  sessionId: string,
  intentId: string,
): void {
  db.prepare(
    'DELETE FROM automation_rule_session_starts WHERE session_id = ? AND intent_id = ?',
  ).run(sessionId, intentId);
}

/** The rule start recorded for this Session, if any. */
export function readAutomationRuleSessionStart(
  db: StartsDatabase,
  sessionId: string,
): AutomationRuleSessionStart | undefined {
  const row = db
    .prepare(
      'SELECT session_id, task_id, rule_id, intent_id FROM automation_rule_session_starts WHERE session_id = ?',
    )
    .get(sessionId) as
    | {
        session_id: string;
        task_id: string;
        rule_id: string;
        intent_id: string;
      }
    | undefined;
  return row
    ? {
        sessionId: row.session_id,
        taskId: row.task_id,
        ruleId: row.rule_id,
        intentId: row.intent_id,
      }
    : undefined;
}

/** When this Station began recording rule starts. */
export function readAutomationRuleSessionStartsSince(
  db: StartsDatabase,
): string | undefined {
  const row = db
    .prepare(
      'SELECT since FROM automation_rule_session_starts_since WHERE id = 1',
    )
    .get() as { since: string } | undefined;
  return row?.since;
}
