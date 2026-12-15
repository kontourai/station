import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  lookupProcessBirthFingerprintCached,
  probeExactProcessIdentity,
} from '@kontourai/station-shared/process-identity';

/** All connections in this Station process write under the same incarnation. */
const incarnation = randomUUID();
let birth: string | null | undefined;

export const PROJECT_ROOM_WRITERS = `CREATE TABLE IF NOT EXISTS project_room_writers (
  room_id TEXT PRIMARY KEY REFERENCES project_room_channels(room_id),
  epoch INTEGER NOT NULL CHECK(epoch >= 0),
  revision INTEGER NOT NULL CHECK(revision >= 0),
  owner TEXT, pid INTEGER, birth TEXT,
  CHECK ((epoch = 0 AND revision = 0 AND owner IS NULL AND pid IS NULL AND birth IS NULL)
    OR (epoch > 0 AND revision >= epoch AND owner IS NOT NULL AND pid IS NOT NULL AND pid > 0))
) STRICT;`;

/**
 * The room file is the single commit authority on this host. A PID or a timer
 * alone cannot evict its writer. BEGIN IMMEDIATE excludes another claimant
 * until the owner change, revision and content commit (or roll back) together.
 */
export function recordRoomCommit(db: DatabaseSync, roomId: string): boolean {
  const row = db
    .prepare('SELECT * FROM project_room_writers WHERE room_id=?')
    .get(roomId);
  if (
    !row ||
    !Number.isSafeInteger(row.epoch) ||
    !Number.isSafeInteger(row.revision) ||
    row.revision === Number.MAX_SAFE_INTEGER
  )
    return false;

  if (row.owner === incarnation && row.pid === process.pid) {
    return (
      db
        .prepare(
          'UPDATE project_room_writers SET revision=revision+1 WHERE room_id=? AND epoch=? AND owner=?',
        )
        .run(roomId, row.epoch, incarnation).changes === 1
    );
  }
  if (row.epoch !== 0) {
    const pid = row.pid;
    if (
      typeof pid !== 'number' ||
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      pid > 0x7fffffff
    )
      return false;
    const previous = probeExactProcessIdentity(pid);
    if (
      previous.state !== 'dead' &&
      !(
        previous.state === 'exact' &&
        typeof row.birth === 'string' &&
        row.birth.length > 0 &&
        previous.identity.start !== row.birth
      )
    )
      return false;
  }
  if (birth === undefined)
    birth = lookupProcessBirthFingerprintCached(process.pid);
  return (
    db
      .prepare(
        `UPDATE project_room_writers SET epoch=epoch+1, revision=revision+1, owner=?, pid=?, birth=?
      WHERE room_id=? AND epoch=? AND owner IS ?`,
      )
      .run(incarnation, process.pid, birth, roomId, row.epoch, row.owner)
      .changes === 1
  );
}

/** A replica takes a fresh local epoch. Never import a remote PID or lease. */
export function adoptReplicaWriter(
  db: DatabaseSync,
  roomId: string,
  epoch: number,
  revision: number,
) {
  if (birth === undefined)
    birth = lookupProcessBirthFingerprintCached(process.pid);
  db.prepare('INSERT INTO project_room_writers VALUES (?, ?, ?, ?, ?, ?)').run(
    roomId,
    epoch + 1,
    revision + 1,
    incarnation,
    process.pid,
    birth,
  );
}
