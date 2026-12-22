import { randomUUID } from 'node:crypto';
import type {
  FlowFleetAssignment,
  FlowFleetRequest,
} from '@kontourai/station-contracts/work-item-provider';
import type { SqliteDatabase } from './sqlite-database.js';

export interface FlowAssignmentRecord {
  item: FlowFleetAssignment;
  attemptId: string;
  workspaceKey: string;
  grantBinding?: string;
  intentDigest?: string;
}

/**
 * Sender correlation only. Flow owns the exclusive claim. The receiver
 * owns acceptance and settlement. Neither owner can be inferred from age.
 * Keep past request IDs as tombstones, refusing overflow rather than replaying.
 */
export class FlowAssignmentStore {
  constructor(private readonly db: SqliteDatabase) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS flow_peer_assignments (
        request_id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
        subject_id TEXT NOT NULL, record TEXT NOT NULL CHECK(json_valid(record)),
        CHECK(request_id = json_extract(record, '$.item.requestId')),
        CHECK(subject_id = json_extract(record, '$.item.workItemRef')),
        CHECK(project_id = json_extract(record, '$.item.localProjectId'))
      ) STRICT;
      -- These are all board-confirmed canonical GitHub issues. The same
      -- issue may appear in multiple Projects with independent Flow folders.
      CREATE UNIQUE INDEX IF NOT EXISTS flow_peer_active_subject ON flow_peer_assignments(subject_id)
        WHERE json_extract(record,'$.item.state') != 'closed';`);
  }

  activeProject(subjectId: string): string | undefined {
    const row = this.db
      .prepare(
        `SELECT project_id FROM flow_peer_assignments
         WHERE subject_id=? AND json_extract(record,'$.item.state')!='closed'`,
      )
      .get(subjectId) as { project_id: string } | undefined;
    return row?.project_id;
  }

  list(projectId: string): FlowFleetAssignment[] {
    const rows = this.db
      .prepare(`SELECT json_extract(record,'$.item') AS item FROM flow_peer_assignments
      WHERE project_id=? ORDER BY (json_extract(record,'$.item.state')='closed'),
        json_extract(record,'$.item.updatedAt') DESC, rowid DESC LIMIT 64`)
      .all(projectId) as { item: string }[];
    return rows.map(({ item }) => JSON.parse(item));
  }

  read(requestId: string, projectId: string): FlowAssignmentRecord | undefined {
    const row = this.db
      .prepare(
        'SELECT record FROM flow_peer_assignments WHERE request_id=? AND project_id=?',
      )
      .get(requestId, projectId) as { record: string } | undefined;
    return row ? JSON.parse(row.record) : undefined;
  }

  enqueue(
    input: FlowFleetRequest,
    workspaceKey: string,
  ): FlowAssignmentRecord | undefined {
    const now = Date.now();
    const record: FlowAssignmentRecord = {
      attemptId: randomUUID(),
      workspaceKey,
      item: { ...input, state: 'queued', createdAt: now, updatedAt: now },
    };
    const inserted = this.db
      .prepare(`INSERT INTO flow_peer_assignments(request_id, project_id, subject_id,record)
      SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM flow_peer_assignments)<16384
        AND (SELECT COUNT(*) FROM flow_peer_assignments WHERE project_id=? AND json_extract(record,'$.item.state')!='closed')<64
      ON CONFLICT DO NOTHING RETURNING request_id`)
      .get(
        input.requestId,
        input.localProjectId,
        input.workItemRef,
        JSON.stringify(record),
        input.localProjectId,
      );
    return inserted ? record : undefined;
  }

  advance(
    record: FlowAssignmentRecord,
    change: Pick<
      FlowFleetAssignment,
      'state' | 'outcome' | 'taskId' | 'turnId'
    >,
    binding?: { grantBinding: string; intentDigest: string },
  ): FlowAssignmentRecord {
    const next = {
      ...record,
      ...binding,
      item: { ...record.item, ...change, updatedAt: Date.now() },
    };
    const changed = this.db
      .prepare(
        'UPDATE flow_peer_assignments SET record=? WHERE request_id=? AND record=? RETURNING request_id',
      )
      .get(JSON.stringify(next), record.item.requestId, JSON.stringify(record));
    if (!changed)
      throw new Error('The assignment changed. Refresh its status.');
    return next;
  }
}
