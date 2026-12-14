import { join } from 'node:path';
import { z } from 'zod/v3';
import { openPrivateSqlite } from '../../utils/private-sqlite.js';
import { ProjectRoomRefusal } from './project-room-store.js';

const count = z.number().int().nonnegative().safe();
export const roomDigest = z.string().regex(/^[a-f0-9]{64}$/);
const record = z
  .object({
    phase: z.enum([
      'arming',
      'ready',
      'granted',
      'settling',
      'promoting',
      'active',
    ]),
    version: count,
    heartbeat: count,
    digest: roomDigest,
    ticket: z.string().uuid().nullable(),
    updated: count,
  })
  .strict();

export type MirrorState = z.infer<typeof record>;

export function unavailable(): never {
  throw new ProjectRoomRefusal('writer_unavailable');
}

// The same durable file as the room fence. A second connection lets the
// room transaction check a ticket without nesting a write transaction.
// A ticket has no timeout. Only publication of its matching snapshot retires it.
export function createMirrorJournal(
  home: string,
  localProjectId: string,
  binding: string,
) {
  const db = openPrivateSqlite(
    join(home, 'security', 'project-rooms.sqlite'),
    'Project rooms',
  );
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS project_room_mirrors (
      project TEXT PRIMARY KEY, binding TEXT NOT NULL, state TEXT NOT NULL
    ) STRICT`);
    const read = () => {
      const row = db
        .prepare(
          'SELECT binding,state FROM project_room_mirrors WHERE project=?',
        )
        .get(localProjectId);
      if (!row) return;
      if (row.binding !== binding || typeof row.state !== 'string')
        unavailable();
      return record.parse(JSON.parse(row.state));
    };
    function requireState(expected: MirrorState | undefined) {
      if (JSON.stringify(read()) !== JSON.stringify(expected)) unavailable();
    }
    function change(expected: MirrorState | undefined, next: MirrorState) {
      const parsed = record.parse(next);
      db.exec('BEGIN IMMEDIATE');
      try {
        requireState(expected);
        db.prepare(`INSERT INTO project_room_mirrors(project,binding,state) VALUES(?,?,?)
          ON CONFLICT(project) DO UPDATE SET state=excluded.state`).run(
          localProjectId,
          binding,
          JSON.stringify(parsed),
        );
        db.exec('COMMIT');
        return parsed;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    return { read, requireState, change, close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
export type MirrorJournal = ReturnType<typeof createMirrorJournal>;
