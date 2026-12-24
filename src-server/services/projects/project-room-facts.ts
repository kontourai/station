/**
 * What a Room records beside its messages and channels, because it cannot be
 * worked out later: who asked for an Agent's answer, who wrote the question
 * and whose Agent it is; and who a channel is for.
 *
 * These live in tables of their own. Every reader of a stored message or
 * channel refuses a field it does not know, so a new field would make an older
 * Station refuse the whole channel; it ignores a table it does not know. For
 * the same reason the tables are created outside the Room file's versioned
 * migration.
 */
import type { DatabaseSync } from 'node:sqlite';
import {
  isProjectRoomUuid,
  type ProjectRoomAgentRequest,
} from '@kontourai/station-contracts/project-room';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../identity/principal-resolver.js';
import { corrupt, type Row, storedChannel } from './project-room-schema.js';

export const PROJECT_ROOM_FACTS = `CREATE TABLE IF NOT EXISTS project_room_answer_facts (seq INTEGER PRIMARY KEY AUTOINCREMENT, answer_id TEXT NOT NULL UNIQUE, room_id TEXT NOT NULL, record TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS project_room_answer_facts_room ON project_room_answer_facts(room_id);
CREATE TABLE IF NOT EXISTS project_room_audiences (room_id TEXT PRIMARY KEY, audience TEXT NOT NULL) STRICT;`;

/** Everybody in the Project. The only audience there is so far. */
const PROJECT_AUDIENCE = 'project';

/**
 * A person, with the Station that issued the id, and as they were named at
 * that moment. The name is absent when it wasn't known, and always for a
 * Station's owner: it is looked up when shown, so a later change of name
 * applies everywhere.
 */
export interface RoomFactPerson {
  id: string;
  displayName?: string;
  stationId: string;
}

export interface RoomAnswerFacts {
  /** The Agent request it answers, when there was one. */
  requestId?: string;
  /**
   * How the answer came about. `askedBy` and `writtenBy` are always people.
   * Another way of asking, such as one Agent asking another, needs a kind of
   * its own: a version that doesn't know it leaves the record out, and never
   * says that a person asked.
   */
  origin:
    | {
        kind: 'asked';
        askedBy: RoomFactPerson;
        /** Who wrote the question; somebody else may have asked it for them. */
        writtenBy: RoomFactPerson;
        /** The question, when it is itself a message in the channel. */
        messageId?: string;
        /** The standing permission it was asked under, and who gave it. */
        permission?: { id: string; givenBy: RoomFactPerson };
      }
    /**
     * Nobody asked: Station's coordinator began by itself. `switchedOnBy` is
     * the person whose Start it goes back to.
     */
    | { kind: 'self_started'; switchedOnBy: RoomFactPerson };
  /** The owner of the Station the Agent ran on. Absent when not recorded. */
  agentOwner?: RoomFactPerson;
}

/**
 * An answer to somebody's request. Who asked is what the caller already
 * resolved; it is copied, never worked out again. Whoever asks writes the
 * question too: it goes to the Agent as a request, not as somebody's message.
 */
export function roomAnswerFacts(
  asked: {
    scope: { stationId: string };
    requester: { id: string; displayName: string };
    requestId?: string;
  },
  owner: Omit<RoomFactPerson, 'stationId'> | undefined,
): RoomAnswerFacts {
  const { stationId } = asked.scope;
  const asker = {
    id: asked.requester.id,
    displayName: asked.requester.displayName,
    stationId,
  };
  return {
    ...(asked.requestId ? { requestId: asked.requestId } : {}),
    origin: { kind: 'asked', askedBy: asker, writtenBy: asker },
    ...(owner ? { agentOwner: { ...owner, stationId } } : {}),
  };
}

const VERSION = 1;
type Json = Record<string, unknown>;

function object(value: unknown, keys: readonly string[]): Json {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((name) => !keys.includes(name))
  )
    corrupt();
  return value as Json;
}
function text(value: unknown, bytes: number): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    Buffer.byteLength(value) > bytes
  )
    corrupt();
  return value;
}
function person(value: unknown): RoomFactPerson {
  const v = object(value, ['id', 'displayName', 'stationId']);
  const id = text(v.id, 256);
  return {
    id,
    // Dropped here, where every record passes, whoever it came from.
    ...(v.displayName === undefined || id === LOCAL_OPERATOR_PRINCIPAL_ID
      ? {}
      : { displayName: text(v.displayName, 256) }),
    stationId: text(v.stationId, 512),
  };
}
function uuid(value: unknown): string {
  if (!isProjectRoomUuid(value)) corrupt();
  return value;
}

export function parseRoomAnswerFacts(value: unknown): RoomAnswerFacts {
  const v = object(value, ['requestId', 'origin', 'agentOwner']);
  const shared = {
    ...(v.requestId === undefined ? {} : { requestId: uuid(v.requestId) }),
    ...(v.agentOwner === undefined ? {} : { agentOwner: person(v.agentOwner) }),
  };
  const kind = (v.origin as Json | null | undefined)?.kind;
  if (kind === 'self_started') {
    const origin = object(v.origin, ['kind', 'switchedOnBy']);
    return {
      ...shared,
      origin: { kind, switchedOnBy: person(origin.switchedOnBy) },
    };
  }
  if (kind !== 'asked') corrupt();
  const origin = object(v.origin, [
    'kind',
    'askedBy',
    'writtenBy',
    'messageId',
    'permission',
  ]);
  const permission =
    origin.permission === undefined
      ? undefined
      : object(origin.permission, ['id', 'givenBy']);
  return {
    ...shared,
    origin: {
      kind,
      askedBy: person(origin.askedBy),
      writtenBy: person(origin.writtenBy),
      ...(origin.messageId === undefined
        ? {}
        : { messageId: uuid(origin.messageId) }),
      ...(permission
        ? {
            permission: {
              id: uuid(permission.id),
              givenBy: person(permission.givenBy),
            },
          }
        : {}),
    },
  };
}

/** Writes an answer's facts once; they are never changed afterwards. */
export function insertAnswerFacts(
  db: DatabaseSync,
  roomId: string,
  answerId: string,
  facts: RoomAnswerFacts,
) {
  db.prepare(
    'INSERT INTO project_room_answer_facts(answer_id,room_id,record) VALUES (?, ?, ?)',
  ).run(
    uuid(answerId),
    roomId,
    JSON.stringify({ version: VERSION, facts: parseRoomAnswerFacts(facts) }),
  );
}

/**
 * The facts of `answerIds`, for those that have any. Facts this version can't
 * read (written by a newer one, or damaged) are left out: a message is never
 * withheld because something beside it is unknown.
 */
export function readAnswerFacts(
  db: DatabaseSync,
  roomId: string,
  answerIds: readonly string[],
): Map<string, RoomAnswerFacts> {
  const query = db.prepare(
    'SELECT record FROM project_room_answer_facts WHERE answer_id=? AND room_id=?',
  );
  const found = new Map<string, RoomAnswerFacts>();
  for (const id of answerIds) {
    const row = query.get(id, roomId);
    if (!row) continue;
    try {
      const { version, facts } = JSON.parse(String(row.record)) as Json;
      if (version === VERSION) found.set(id, parseRoomAnswerFacts(facts));
    } catch {
      // Left out, as said above.
    }
  }
  return found;
}

/**
 * Answers an older Station published here without facts. Its request holds who
 * asked; whose Agent it was is not recorded anywhere, so that stays out.
 *
 * A request that came with a copy from another Station carries its own id as
 * its launch id (`project-room-replica.ts`). Who asked there is not known
 * here, so it is left without facts.
 */
const UNRECORDED = `FROM project_room_requests r
  JOIN project_room_messages m ON m.room_id=r.room_id
    AND m.message_id=CASE WHEN json_valid(r.record) THEN json_extract(r.record,'$.publishedMessageId') END
  JOIN project_room_channels c ON c.room_id=r.room_id
  WHERE CASE WHEN json_valid(r.record) THEN json_extract(r.record,'$.executionCorrelationId') END <> r.request_id
    AND NOT EXISTS (SELECT 1 FROM project_room_answer_facts f WHERE f.answer_id=m.message_id)`;
const NO_AUDIENCE =
  'FROM project_room_channels c WHERE NOT EXISTS (SELECT 1 FROM project_room_audiences a WHERE a.room_id=c.room_id)';

/** Whether every channel and answer here has what this version records. */
export function factsRecorded(db: DatabaseSync): boolean {
  return (
    !db.prepare(`SELECT 1 ${NO_AUDIENCE} LIMIT 1`).get() &&
    !db.prepare(`SELECT 1 ${UNRECORDED} LIMIT 1`).get()
  );
}

/** Fills in what an older Station left out. Runs under the writer lock. */
export function recordMissingFacts(
  db: DatabaseSync,
  storedRequest: (row: Row) => ProjectRoomAgentRequest,
) {
  db.exec(
    `INSERT INTO project_room_audiences SELECT c.room_id,'${PROJECT_AUDIENCE}' ${NO_AUDIENCE}`,
  );
  const channel = db.prepare(
    'SELECT * FROM project_room_channels WHERE room_id=?',
  );
  for (const row of db.prepare(`SELECT r.* ${UNRECORDED}`).all()) {
    try {
      const request = storedRequest(row);
      const { stationId } = storedChannel(channel.get(request.roomId)!).scope;
      const { id, displayName } = request.actor;
      const asker = { id, displayName, stationId };
      insertAnswerFacts(db, request.roomId, request.publishedMessageId!, {
        requestId: request.requestId,
        origin: { kind: 'asked', askedBy: asker, writtenBy: asker },
      });
    } catch {
      // A damaged request keeps being refused where it is read; the other
      // answers still get theirs.
    }
  }
}

/** A channel for anybody else than the whole Project is not shown at all. */
export function isForProject(db: DatabaseSync, roomId: string): boolean {
  const row = db
    .prepare('SELECT audience FROM project_room_audiences WHERE room_id=?')
    .get(roomId);
  // None yet: an older Station has just made it, for the whole Project.
  return !row || row.audience === PROJECT_AUDIENCE;
}
export function insertAudience(db: DatabaseSync, roomId: string) {
  db.prepare('INSERT INTO project_room_audiences VALUES (?, ?)').run(
    roomId,
    PROJECT_AUDIENCE,
  );
}
