/**
 * From when each member may have read along: when they joined, and the last
 * message of every channel at that moment. It can't be worked out later, since
 * a member's own record only says when it last changed. Nothing reads it yet
 * and no route returns it; who sees what is decided as before.
 *
 * One row for each time somebody joins, so being invited again keeps the
 * earlier row. Leaving stores the same two facts, or what was said while
 * somebody was away couldn't be told from what they had read. The table sits beside the versioned ones: an older Station
 * ignores it and still opens the file.
 */
import type { DatabaseSync } from 'node:sqlite';

export const PROJECT_MEMBER_JOINS = `CREATE TABLE IF NOT EXISTS project_member_joins (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES shared_projects(local_id) ON DELETE CASCADE, principal_id TEXT NOT NULL, record TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS project_member_joins_person ON project_member_joins(project_id, principal_id, seq);`;

/** A channel and the number of its last message; 0 while it has none. */
export interface ChannelHead {
  roomId: string;
  lastSeq: number;
}

export type MemberJoined =
  /** Whoever shared the Project was there before anybody joined. */
  | { kind: 'beginning' }
  /** `channels` is absent when the channels couldn't be read just then. */
  | { kind: 'known'; at: string; channels?: readonly ChannelHead[] }
  /** A member from before this was recorded. Never a guess. */
  | { kind: 'unknown' };

interface MemberJoinRecord {
  version: 1;
  joined: MemberJoined;
  left?: { at: string; channels?: readonly ChannelHead[] };
}

const OPEN = "json_extract(record,'$.left') IS NULL";

export function recordJoined(
  db: DatabaseSync,
  projectId: string,
  principalId: string,
  joined: MemberJoined,
) {
  const record: MemberJoinRecord = { version: 1, joined };
  db.prepare(
    'INSERT INTO project_member_joins(project_id,principal_id,record) VALUES (?, ?, ?)',
  ).run(projectId, principalId, JSON.stringify(record));
}

export function recordLeft(
  db: DatabaseSync,
  projectId: string,
  principalId: string,
  left: NonNullable<MemberJoinRecord['left']>,
) {
  db.prepare(
    `UPDATE project_member_joins SET record=json_set(record,'$.left',json(?)) WHERE project_id=? AND principal_id=? AND ${OPEN}`,
  ).run(JSON.stringify(left), projectId, principalId);
}

/** Members an older Station admitted, or who joined before this was recorded. */
export function recordUnknownJoins(db: DatabaseSync) {
  const unknown: MemberJoinRecord = {
    version: 1,
    joined: { kind: 'unknown' },
  };
  db.prepare(
    `INSERT INTO project_member_joins(project_id,principal_id,record)
     SELECT m.project_id, m.principal_id, ? FROM project_members m
     WHERE json_valid(m.record) AND json_extract(m.record,'$.status')='active'
       AND NOT EXISTS (SELECT 1 FROM project_member_joins j WHERE j.project_id=m.project_id AND j.principal_id=m.principal_id AND json_extract(j.record,'$.left') IS NULL)`,
  ).run(JSON.stringify(unknown));
}
