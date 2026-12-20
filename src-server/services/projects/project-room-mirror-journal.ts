import { randomBytes } from 'node:crypto';
import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod/v3';
import {
  assertContinuityDirectory,
  assertContinuityFiles,
} from '../../security/continuity-storage.js';
import { openPrivateSqlite } from '../../utils/private-sqlite.js';
import { roomDatabaseBinding } from './project-room-replica.js';
import { ProjectRoomRefusal } from './project-room-store.js';

const count = z.number().int().nonnegative().safe();
export const roomDigest = z.string().regex(/^[a-f0-9]{64}$/);
const record = z
  .object({
    phase: z.enum([
      'copying',
      'moving',
      'moved',
      'arming',
      'ready',
      'granted',
      'settling',
      'promoting',
      'active',
    ]),
    version: count,
    heartbeat: count,
    standbyVersion: count.optional(),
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
  return openJournal(db, localProjectId, binding);
}

// A new or copied witness database must never authorize an existing pair.
// Its signing key is minted here, bound to this file and enrollment, and
// delivered to the operator outside Station homes exactly once.
export function createWitnessJournal(path: string, enrollment: string) {
  const base = realpathSync.native(path);
  const database = `${base}.sqlite`;
  const checkStorage = () => {
    assertContinuityDirectory(dirname(base));
    assertContinuityFiles(
      [
        database,
        ...['-wal', '-shm', '-journal'].map((suffix) => database + suffix),
        `${base}.key`,
      ].filter((file) => lstatSync(file, { throwIfNoEntry: false })),
    );
  };
  checkStorage();
  const db = openPrivateSqlite(database, 'Project room witness');
  let secret: string;
  let binding: string;
  try {
    checkStorage();
    binding = roomDatabaseBinding(db);
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS witness (
        id INTEGER PRIMARY KEY CHECK(id=1), binding TEXT NOT NULL,
        enrollment TEXT NOT NULL, secret TEXT NOT NULL
      ) STRICT`);
    const row = db.prepare('SELECT * FROM witness').get();
    if (row) {
      if (row.binding !== binding || row.enrollment !== enrollment)
        unavailable();
      secret = roomDigest.parse(row.secret);
    } else {
      secret = randomBytes(32).toString('hex');
      db.prepare('INSERT INTO witness VALUES(1,?,?,?)').run(
        binding,
        enrollment,
        secret,
      );
      writeFileSync(`${base}.key`, secret, {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
    }
    checkStorage();
    db.exec('COMMIT');
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    secret,
    journal: openJournal(db, 'witness', binding, () => {
      if (roomDatabaseBinding(db) !== binding) unavailable();
    }),
  };
}

function openJournal(
  db: DatabaseSync,
  localProjectId: string,
  binding: string,
  check?: () => void,
) {
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS project_room_mirrors (
      project TEXT PRIMARY KEY, binding TEXT NOT NULL, state TEXT NOT NULL
    ) STRICT`);
    const read = () => {
      check?.();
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
