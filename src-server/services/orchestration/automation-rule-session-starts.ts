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
    get(...values: (string | null)[]): unknown;
    run(...values: (string | null)[]): unknown;
  };
}

export const AUTOMATION_RULE_SESSION_STARTS_SCHEMA = `CREATE TABLE IF NOT EXISTS automation_rule_session_starts (
  session_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  intent_id TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  event_type TEXT,
  human_promoted_at TEXT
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
  eventType?: string;
  humanPromoted?: boolean;
}

function ensureRuleSessionStartColumns(db: StartsDatabase): void {
  try {
    db.exec(
      'ALTER TABLE automation_rule_session_starts ADD COLUMN event_type TEXT',
    );
  } catch {
    // Column already exists.
  }
  try {
    db.exec(
      'ALTER TABLE automation_rule_session_starts ADD COLUMN human_promoted_at TEXT',
    );
  } catch {
    // Column already exists.
  }
}

/**
 * Records that the rule started `sessionId`. A Session id the rule reserved
 * once before, for a start that never ran, is taken over by this one.
 */
export function recordAutomationRuleSessionStart(
  db: StartsDatabase,
  start: AutomationRuleSessionStart,
): void {
  ensureRuleSessionStartColumns(db);
  db.prepare(
    `INSERT INTO automation_rule_session_starts(session_id, task_id, rule_id, intent_id, recorded_at, event_type, human_promoted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET task_id = excluded.task_id,
       rule_id = excluded.rule_id, intent_id = excluded.intent_id,
       recorded_at = excluded.recorded_at,
       event_type = COALESCE(excluded.event_type, automation_rule_session_starts.event_type)`,
  ).run(
    start.sessionId,
    start.taskId,
    start.ruleId,
    start.intentId,
    new Date().toISOString(),
    start.eventType ?? null,
    start.humanPromoted ? new Date().toISOString() : null,
  );
}

/**
 * Marks that an authenticated human promoted/replied in `sessionId`.
 * Only lifts the chat hold when the rule's trigger event is a sanitized
 * closed-schema telemetry event; external-author triggers stay held.
 */
export function promoteAutomationRuleSession(
  db: StartsDatabase,
  sessionId: string,
): void {
  ensureRuleSessionStartColumns(db);
  db.prepare(
    `UPDATE automation_rule_session_starts
        SET human_promoted_at = COALESCE(human_promoted_at, ?)
      WHERE session_id = ?`,
  ).run(new Date().toISOString(), sessionId);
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
  ensureRuleSessionStartColumns(db);
  const row = db
    .prepare(
      'SELECT session_id, task_id, rule_id, intent_id, event_type, human_promoted_at FROM automation_rule_session_starts WHERE session_id = ?',
    )
    .get(sessionId) as
    | {
        session_id: string;
        task_id: string;
        rule_id: string;
        intent_id: string;
        event_type: string | null;
        human_promoted_at: string | null;
      }
    | undefined;
  return row
    ? {
        sessionId: row.session_id,
        taskId: row.task_id,
        ruleId: row.rule_id,
        intentId: row.intent_id,
        ...(row.event_type ? { eventType: row.event_type } : {}),
        ...(row.human_promoted_at ? { humanPromoted: true } : {}),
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
