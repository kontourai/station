import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  createProjectRoomAgentRuntime,
  REQUEST_TABLES,
} from './project-room-agent-module.js';
import { openProjectRoomCoordinatorStore } from './project-room-coordinator-store.js';
import { projectDeletionBlock, ROOM_TABLES } from './project-room-deletion.js';
import { ProjectRoomService } from './project-room-service.js';
import { createProjectRoomRuntime } from './project-room-store.js';
import {
  ProjectRoomAttachments,
  RoomAttachments,
} from './task-room-attachments.js';

const makeTempDir = trackTempDirs();
const scope = (localProjectId: string, stationId = 'station') => ({
  stationId,
  localProjectId,
  portableProjectId: `portable-${localProjectId}`,
  localProjectSlug: 'pricing',
});
const gone = scope('gone');
const kept = scope('kept');
const project = { stationId: 'station', localProjectId: 'gone' };
const mara = {
  id: 'human:local:operator',
  kind: 'person' as const,
  displayName: 'Mara',
};
const theo = { id: 'theo', kind: 'person' as const, displayName: 'Theo' };
const scout = { id: 'scout', kind: 'agent' as const, displayName: 'Scout' };
const current = () => {};
const SECRET = 'quokka-lighthouse';
const bytes = Buffer.from(`${SECRET} in a file`);
const upload = (name: string, content = bytes) => ({
  kind: 'file' as const,
  name,
  mimeType: 'text/plain' as const,
  size: content.length,
  dataUrl: `data:text/plain;base64,${content.toString('base64')}`,
});

/** Every file below `path` whose bytes contain `word`. */
function holding(path: string, word: string): string[] {
  return readdirSync(path, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file).includes(word));
}

describe('deleting a Project deletes its channels', () => {
  let home: string;
  let rooms: ReturnType<typeof createProjectRoomRuntime>;
  let agents: ReturnType<typeof createProjectRoomAgentRuntime>;
  let coordinator: ReturnType<typeof openProjectRoomCoordinatorStore>;
  let files: ProjectRoomAttachments;
  let service: ProjectRoomService;
  const open = () => {
    rooms = createProjectRoomRuntime(home);
    agents = createProjectRoomAgentRuntime(home, rooms.store, {} as never);
    coordinator = openProjectRoomCoordinatorStore(home);
    files = new ProjectRoomAttachments(join(home, 'project-room-attachments'));
    service = new ProjectRoomService(rooms.store, {} as never, files);
  };
  const close = () => {
    service.close();
    coordinator.close();
    agents.close();
    rooms.close();
  };
  beforeEach(() => {
    home = makeTempDir('project-room-deletion-');
    open();
  });
  afterEach(close);
  const deleteProject = () =>
    service.deleteProject(project, {
      forgetRequests: (ids) => agents.module.forget(ids),
      forgetCoordinator: (id) => coordinator.store.deleteProject(id),
      members: [{ kind: 'person', id: 'lena' }],
    });
  const attach = (
    target: typeof gone,
    roomId: string,
    person: string,
    name: string,
  ) =>
    files.locked(() =>
      files.store(
        [
          target.stationId,
          target.localProjectId,
          target.portableProjectId,
          roomId,
          'person',
          person,
        ],
        [upload(name)],
      ),
    );

  async function fill(target: typeof gone, word: string) {
    const { roomId } = rooms.store.ensureRoom(target, current);
    const { channelId } = rooms.store.createChannel(
      target,
      { name: 'design', topic: word },
      current,
    );
    const say = (actor: typeof mara | typeof scout, text: string) =>
      rooms.store.append(
        target,
        actor,
        { intentId: randomUUID(), text },
        current,
        channelId,
      );
    const mine = say(mara, `${word} by the owner`);
    const theirs = say(theo as never, `${word} by Theo`);
    rooms.store.edit(
      target,
      mara,
      mine.messageId,
      { intentId: randomUUID(), text: `${word} edited` },
      current,
      channelId,
    );
    const request = rooms.store.reserveRequest(
      target,
      mara,
      { intentId: randomUUID(), text: `${word}?`, agentId: 'scout' },
      current,
      channelId,
    );
    const sessionId = randomUUID();
    rooms.store.markStarted(target, request.requestId, current, channelId);
    rooms.store.bindSession(
      target,
      request.requestId,
      sessionId,
      current,
      channelId,
    );
    const answer = say(scout, `${word} answered`);
    rooms.store.finishPublished(
      target,
      request.requestId,
      answer.messageId,
      current,
      channelId,
    );
    rooms.store.updateNote(
      target,
      mara,
      {
        markdown: word,
        expectedRevision: 0,
        sourceMessageIds: [theirs.messageId],
      },
      current,
      channelId,
    );
    const [file] = await attach(target, channelId, 'theo', 'plan.txt');
    rooms.store.append(
      target,
      theo,
      { intentId: randomUUID(), text: word, attachments: [file!] },
      current,
      channelId,
    );
    return { roomId, channelId, sessionId, requestId: request.requestId };
  }

  it('leaves none of its words, files or requests, and the other Project as it was', async () => {
    const mine = await fill(gone, SECRET);
    // Added and never sent, by somebody who wrote nothing and is no member:
    // the Station's owner on a phone, for example.
    await attach(gone, mine.roomId, 'a-phone-nobody-lists', 'unsent.txt');
    // The same by a member, from before a file said whose it is.
    await attach(gone, mine.roomId, 'lena', 'unsent-older.txt');
    for (const path of holding(home, 'unsent-older.txt'))
      writeFileSync(
        path,
        readFileSync(path, 'utf8').replace(/,"binding":\[[^\]]*\]/, ''),
      );
    const other = await fill(kept, 'wombat-harbour');
    // The same bytes in both Projects: the other one still needs them.
    const history = rooms.store.history(kept, 0, 50, other.channelId);
    expect(rooms.store.countOf(project, mara.id)).toEqual({
      messages: 4,
      byOtherPeople: 2,
    });
    // What was sent to the Agent, as its module stores it.
    close();
    const db = new DatabaseSync(
      join(home, 'security', 'project-room-agent.sqlite'),
    );
    // The module only ever writes a capture as JSON.
    db.prepare('INSERT INTO project_room_agent_captures VALUES (?,?)').run(
      mine.requestId,
      JSON.stringify({ sessionId: 'run-of-the-deleted-project', text: SECRET }),
    );
    db.prepare('INSERT INTO project_room_agent_captures VALUES (?,?)').run(
      other.requestId,
      JSON.stringify({
        sessionId: 'run-of-the-other-project',
        text: 'wombat-harbour',
      }),
    );
    db.close();
    open();
    expect(holding(home, SECRET).length).toBeGreaterThan(2);

    const result = await deleteProject();
    expect(result.complete).toBe(true);
    expect(result.roomIds.sort()).toEqual([mine.roomId, mine.channelId].sort());
    expect(result.sessionIds).toEqual([mine.sessionId]);
    // The shared bytes stay for the other Project's own file, and only there.
    const left = holding(home, SECRET);
    expect(left.every((path) => path.includes('/blobs/'))).toBe(true);
    expect(left).toHaveLength(1);
    expect(holding(home, 'unsent')).toEqual([]);
    expect(rooms.store.lookupRoom(gone)).toBeNull();

    expect(rooms.store.history(kept, 0, 50, other.channelId)).toEqual(history);
    expect(holding(home, 'wombat-harbour').length).toBeGreaterThan(1);
    rooms.store.append(
      kept,
      mara,
      { intentId: randomUUID(), text: 'still here' },
      current,
      other.channelId,
    );
    // A second run, for example after a restart, finds nothing and is fine.
    expect(await deleteProject()).toEqual({
      complete: true,
      roomIds: [],
      sessionIds: [],
    });
  });

  it('knows every table that belongs to a channel or a request', async () => {
    await fill(gone, SECRET);
    const tables = (file: string, where = '1') => {
      const db = new DatabaseSync(join(home, 'security', file), {
        readOnly: true,
      });
      try {
        return db
          .prepare(
            `SELECT name FROM sqlite_master m WHERE type='table' AND ${where}`,
          )
          .all()
          .map(({ name }) => String(name))
          .sort();
      } finally {
        db.close();
      }
    };
    const byRoom = tables(
      'project-rooms.sqlite',
      "EXISTS (SELECT 1 FROM pragma_table_info(m.name) WHERE name='room_id')",
    );
    expect(byRoom.length).toBeGreaterThan(5);
    expect(byRoom.filter((name) => !ROOM_TABLES.includes(name))).toEqual([]);
    expect(tables('project-room-agent.sqlite')).toEqual(
      [...REQUEST_TABLES].sort(),
    );
  });

  it('overwrites the messages at once, before the file is rebuilt', async () => {
    const { roomId } = rooms.store.ensureRoom(gone, current);
    rooms.store.append(
      gone,
      theo,
      { intentId: randomUUID(), text: SECRET },
      current,
    );
    expect(holding(home, SECRET).length).toBeGreaterThan(0);
    expect((await deleteProject()).roomIds).toEqual([roomId]);
    expect(holding(home, SECRET)).toEqual([]);
  });

  it('keeps the messages while their files cannot be deleted, and finishes later', async () => {
    const { channelId } = await fill(gone, SECRET);
    const release = files.clearUnder.bind(files);
    files.clearUnder = () => 'blocked';
    expect((await deleteProject()).complete).toBe(false);
    expect(
      rooms.store.history(gone, 0, 50, channelId).messages.length,
    ).toBeGreaterThan(0);
    files.clearUnder = release;
    expect((await deleteProject()).complete).toBe(true);
    expect(holding(home, SECRET)).toEqual([]);
  });

  it('reads each file record once, however many people and channels there are', async () => {
    const { roomId } = rooms.store.ensureRoom(gone, current);
    for (const person of ['a', 'b', 'c', 'd'])
      await attach(gone, roomId, person, `${person}.txt`);
    const scan = vi.spyOn(RoomAttachments.prototype, 'scanReferences');
    expect((await deleteProject()).complete).toBe(true);
    // Once to release them. The rest is proving that nothing else needs them.
    expect(scan).toHaveBeenCalledOnce();
    scan.mockRestore();
    expect(holding(join(home, 'project-room-attachments'), '.txt')).toEqual([]);
  });

  it('empties a waiting copy, names its original, and deletes after it', () => {
    const source = scope('gone', 'other-station');
    const transfer = {
      operationId: randomUUID(),
      sourceStationId: 'other-station',
      targetStationId: 'station',
      sourceLocalProjectId: 'gone',
      targetLocalProjectId: 'gone',
      portableProjectId: gone.portableProjectId,
    };
    const original = makeTempDir('original-');
    const elsewhere = createProjectRoomRuntime(original);
    try {
      elsewhere.store.ensureRoom(source, current);
      elsewhere.store.append(
        source,
        theo,
        { intentId: randomUUID(), text: SECRET },
        current,
      );
      const packet = elsewhere.store.exportReplica(source, transfer, current);
      rooms.store.stageReplica(gone, transfer, packet, current);
      elsewhere.store.protectReplica(source, transfer, packet.digest, current);
      const db = new DatabaseSync(
        join(original, 'security', 'project-rooms.sqlite'),
      );
      db.exec(
        'CREATE TABLE IF NOT EXISTS project_room_mirrors (project TEXT PRIMARY KEY, binding TEXT, state TEXT)',
      );
      // A stop before the first entry, a damaged one, and one that says that
      // the copy has everything.
      for (const [state, confirmed] of [
        [undefined, false],
        ['{"phase":"rea', false],
        ['{"phase":"ready"}', true],
      ] as const) {
        if (state)
          db.prepare(
            "INSERT OR REPLACE INTO project_room_mirrors VALUES ('gone', '', ?)",
          ).run(state);
        const copies = elsewhere.store.copiesOf({
          stationId: 'other-station',
          localProjectId: 'gone',
        });
        expect(copies).toEqual([
          {
            stationId: 'station',
            here: 'original',
            moving: false,
            unconfirmed: !confirmed,
            takesOver: confirmed,
          },
        ]);
        expect(projectDeletionBlock(copies, false)).toBe(
          confirmed ? undefined : 'unconfirmed',
        );
      }
      db.close();
    } finally {
      elsewhere.close();
    }
    const copies = rooms.store.copiesOf(project);
    expect(copies).toEqual([
      {
        stationId: 'other-station',
        here: 'copy',
        moving: false,
        unconfirmed: false,
        takesOver: false,
      },
    ]);
    // An automatic standby waits for its original; a copy made by hand doesn't.
    expect(projectDeletionBlock(copies, false)).toBe('standby');
    expect(projectDeletionBlock(copies, true)).toBeUndefined();
    expect(holding(home, SECRET).length).toBeGreaterThan(0);
    rooms.store.deleteProject(project);
    expect(holding(home, SECRET)).toEqual([]);
    // What proves where the channels went stays, and can never be activated.
    expect(() => rooms.store.readReplicaStage(gone, transfer, current)).toThrow(
      'writer_unavailable',
    );
  });
});
