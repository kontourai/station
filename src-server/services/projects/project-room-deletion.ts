/**
 * Deleting a Project deletes its channels with everything in them, other
 * people's messages included. Each step may run again: files go first, because
 * only the messages say whose they are, and the messages go last.
 */
import type { DatabaseSync } from 'node:sqlite';
import { tableExists } from '../../utils/erase-rows.js';

/** One Project on one Station, never its slug: a slug can be used again. */
export interface DeletedProject {
  stationId: string;
  localProjectId: string;
}

/** What of a deleted Project is still stored, for what lies outside the room file. */
export interface ProjectRoomRemains {
  rooms: {
    roomId: string;
    portableProjectId: string;
    /** Everybody who wrote or asked here, as files name their uploader. */
    people: { kind: string; id: string }[];
  }[];
  requestIds: string[];
  /** Sessions of Agents asked here: their first prompt holds the discussion. */
  sessionIds: string[];
}

/** The Project a room row belongs to, from its key: its record may be damaged. */
function projectOf(scopeKey: unknown) {
  try {
    const [stationId, localProjectId, portableProjectId] = JSON.parse(
      String(scopeKey),
    ) as string[];
    return { stationId, localProjectId, portableProjectId };
  } catch {
    return undefined;
  }
}
const isProject = (scopeKey: unknown, project: DeletedProject) => {
  const found = projectOf(scopeKey);
  return (
    found?.stationId === project.stationId &&
    found.localProjectId === project.localProjectId
  );
};

function roomRows(db: DatabaseSync, project: DeletedProject) {
  return db
    .prepare(
      'SELECT room_id, scope_key FROM project_rooms UNION SELECT room_id, scope_key FROM project_room_channels',
    )
    .all()
    .filter((row) => isProject(row.scope_key, project))
    .map((row) => ({
      roomId: String(row.room_id),
      portableProjectId: projectOf(row.scope_key)!.portableProjectId ?? '',
    }));
}

export function projectRoomRemains(
  db: DatabaseSync,
  project: DeletedProject,
): ProjectRoomRemains {
  const authors = db.prepare(
    `SELECT author FROM project_room_messages WHERE room_id=?1
     UNION SELECT author FROM project_room_revisions WHERE room_id=?1
     UNION SELECT author FROM project_room_reactions WHERE room_id=?1
     UNION SELECT author FROM project_room_requests WHERE room_id=?1`,
  );
  const requests = db.prepare(
    `SELECT request_id, CASE WHEN json_valid(record) THEN json_extract(record,'$.sessionId') END AS session
     FROM project_room_requests WHERE room_id=?`,
  );
  const remains: ProjectRoomRemains = {
    rooms: [],
    requestIds: [],
    sessionIds: [],
  };
  for (const room of roomRows(db, project)) {
    remains.rooms.push({
      ...room,
      people: authors.all(room.roomId).flatMap(({ author }) => {
        try {
          const [kind, id] = JSON.parse(String(author)) as string[];
          return kind && id ? [{ kind, id }] : [];
        } catch {
          return [];
        }
      }),
    });
    for (const row of requests.all(room.roomId)) {
      remains.requestIds.push(String(row.request_id));
      if (typeof row.session === 'string') remains.sessionIds.push(row.session);
    }
  }
  return remains;
}

/** A copy of the Project's channels on another Station, seen from this one. */
export interface ProjectRoomCopy {
  /** The other Station, when this Station's records name it. */
  stationId?: string;
  /** What this Station holds. */
  here: 'original' | 'copy' | 'moved-here' | 'moved-away';
  /** The original is being handed over right now. */
  moving: boolean;
  /**
   * The last messages went to the copy, and it hasn't confirmed them. Until
   * then it can't take over: it would never open.
   */
  unconfirmed: boolean;
  /** The other Station takes over by itself once the original is gone. */
  takesOver: boolean;
}

/**
 * Where else the Project's channels are kept, as far as this Station set it
 * up. A copy there can't be deleted from here.
 */
export function projectRoomCopies(
  db: DatabaseSync,
  project: DeletedProject,
): ProjectRoomCopy[] {
  let state: { phase?: unknown; version?: unknown; standbyVersion?: unknown } =
    {};
  if (tableExists(db, 'project_room_mirrors'))
    try {
      state =
        JSON.parse(
          String(
            db
              .prepare('SELECT state FROM project_room_mirrors WHERE project=?')
              .get(project.localProjectId)?.state ?? 'null',
          ),
        ) ?? {};
    } catch {
      state = {};
    }
  const { phase, version, standbyVersion } = state;
  const moving = phase === 'moving' || phase === 'promoting';
  // With a witness, `ready` only means that the witness knows the last message.
  // The copy gets it with the next beat, which `standbyVersion` then says.
  const confirmed =
    phase === 'ready' &&
    (standbyVersion === undefined || standbyVersion === version);
  const waiting =
    phase === 'arming' || phase === 'granted' || phase === 'settling';
  const copies = db
    .prepare('SELECT scope_key, role, transfer FROM project_room_replicas')
    .all()
    .filter((row) => isProject(row.scope_key, project))
    .map((row): ProjectRoomCopy => {
      const original = row.role === 'protected' || row.role === 'sealed';
      let stationId: string | undefined;
      try {
        const transfer = JSON.parse(String(row.transfer));
        stationId = original
          ? transfer.targetStationId
          : transfer.sourceStationId;
      } catch {
        // Damaged: the copy is still reported, without a name.
      }
      return {
        ...(stationId ? { stationId } : {}),
        here:
          row.role === 'protected'
            ? 'original'
            : row.role === 'sealed'
              ? 'moved-away'
              : row.role === 'active'
                ? 'moved-here'
                : 'copy',
        moving,
        // Also while the state is missing or damaged.
        unconfirmed: row.role === 'protected' && !confirmed,
        takesOver: row.role === 'protected' && confirmed,
      };
    });
  // The original of a manual copy has only its journal.
  if (!copies.length && phase !== undefined)
    copies.push({
      here: 'original',
      moving,
      unconfirmed: waiting,
      takesOver: false,
    });
  return copies;
}

/**
 * Why the Project can't be deleted now:
 * - `standby`: this Station holds the safety copy, and its original can never
 *   write again without it;
 * - `moving`: a move ends first, so that one usable set of channels remains;
 * - `unconfirmed`: the copy confirms the last messages first, for the same
 *   reason.
 *
 * An original whose copy takes over (`takesOver`) may go: its channels go on
 * at the other Station, which the person is told, and never come back here.
 * `manual` is a copy made by hand, which its original doesn't wait for.
 */
export function projectDeletionBlock(
  copies: readonly ProjectRoomCopy[],
  manual: boolean,
): 'moving' | 'standby' | 'unconfirmed' | undefined {
  if (copies.some((copy) => copy.moving)) return 'moving';
  if (copies.some((copy) => copy.unconfirmed)) return 'unconfirmed';
  if (!manual && copies.some((copy) => copy.here === 'copy')) return 'standby';
  return undefined;
}

/** How many messages the Project's channels hold, and how many others wrote. */
export function countProjectRoomMessages(
  db: DatabaseSync,
  project: DeletedProject,
  ownerId: string,
): { messages: number; byOtherPeople: number } {
  const count = db.prepare(
    `SELECT COUNT(*) AS messages,
       COALESCE(SUM(json_extract(m.author,'$[0]')='person' AND json_extract(m.author,'$[1]')<>?1),0) AS others
     FROM project_room_messages m WHERE m.room_id=?2 AND json_valid(m.author)
       AND NOT EXISTS (SELECT 1 FROM project_room_revisions r WHERE r.message_id=m.message_id
         AND json_valid(r.record) AND json_extract(r.record,'$.kind')='delete')`,
  );
  const total = { messages: 0, byOtherPeople: 0 };
  for (const { roomId } of roomRows(db, project)) {
    const row = count.get(ownerId, roomId);
    total.messages += Number(row?.messages ?? 0);
    total.byOtherPeople += Number(row?.others ?? 0);
  }
  return total;
}

/**
 * Tables keyed by room. One this version doesn't have yet is passed over. A
 * test fails when the file gets a table with a `room_id` that isn't here.
 */
export const ROOM_TABLES: readonly string[] = [
  'project_room_answer_facts',
  'project_room_audiences',
  'project_room_activity',
  'project_room_attachments',
  'project_room_reactions',
  'project_room_revisions',
  'project_room_notes',
  'project_room_requests',
  'project_room_messages',
  // Refers to the channel, so it goes before it.
  'project_room_writers',
  'project_room_channels',
  'project_rooms',
];

/** Removes the Project's rows; the last step, see the top of this file. */
export function deleteProjectRoomRows(
  db: DatabaseSync,
  project: DeletedProject,
) {
  const rooms = roomRows(db, project);
  for (const table of ROOM_TABLES) {
    if (!tableExists(db, table)) continue;
    const remove = db.prepare(`DELETE FROM ${table} WHERE room_id=?`);
    for (const { roomId } of rooms) remove.run(roomId);
  }
  // A copy waiting to be used holds every message. Its row stays: it proves
  // where the Project's channels went, and the file refuses to delete it.
  for (const row of db
    .prepare("SELECT scope_key FROM project_room_replicas WHERE role='staged'")
    .all())
    if (isProject(row.scope_key, project))
      db.prepare(
        "UPDATE project_room_replicas SET data='' WHERE scope_key=?",
      ).run(row.scope_key as string);
}
