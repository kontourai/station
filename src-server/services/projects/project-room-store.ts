import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ProjectMembershipScope } from '@kontourai/station-contracts/project-membership';
import {
  isProjectRoomUuid,
  PROJECT_ROOM_LIMITS as LIMITS,
  PROJECT_ROOM_DEFAULT_CHANNEL_NAME,
  type ProjectRoomActor,
  type ProjectRoomAgentRequest,
  type ProjectRoomAgentRequestInput,
  type ProjectRoomAppendInput,
  type ProjectRoomChannel,
  type ProjectRoomChannelCreateInput,
  type ProjectRoomChannelUpdateInput,
  type ProjectRoomDeleteInput,
  type ProjectRoomEditInput,
  type ProjectRoomHistory,
  type ProjectRoomIdentity,
  type ProjectRoomMessage,
  type ProjectRoomNote,
  type ProjectRoomNoteInput,
  type ProjectRoomReaction,
  type ProjectRoomReactionInput,
  parseProjectRoomAgentRequestInput,
  parseProjectRoomAppendInput,
  parseProjectRoomChannelCreateInput,
  parseProjectRoomChannelUpdateInput,
  parseProjectRoomDeleteInput,
  parseProjectRoomEditInput,
  parseProjectRoomNoteInput,
  parseProjectRoomReactionInput,
} from '@kontourai/station-contracts/project-room';
import { parseProjectRoomNote } from '@kontourai/station-contracts/project-room-browser';
import { eraseRows, overwriteDeletedText } from '../../utils/erase-rows.js';
import { openPrivateSqlite } from '../../utils/private-sqlite.js';
import type { ChannelHead } from './project-member-joins.js';
import {
  factsRecorded,
  insertAnswerFacts,
  insertAudience,
  isForProject,
  PROJECT_ROOM_FACTS,
  type RoomAnswerFacts,
  readAnswerFacts,
  recordMissingFacts,
} from './project-room-facts.js';
import {
  countProjectRoomMessages,
  type DeletedProject,
  deleteProjectRoomRows,
  type ProjectRoomRemains,
  projectRoomCopies,
  projectRoomRemains,
} from './project-room-deletion.js';
import {
  PROJECT_ROOM_REPLICAS,
  ProjectRoomReplicas,
} from './project-room-replica.js';
import {
  assertActor,
  assertSynchronousCurrent,
  author,
  corrupt,
  decode,
  key,
  type ProjectRoomAssertCurrent,
  ProjectRoomRefusal,
  type Row,
  type StoredChannel,
  type StoredReaction,
  type StoredRevision,
  scopeValue,
  storedChannel,
  storedMessage,
  storedReaction,
  storedRequest,
  storedRevision,
  storedRoom,
} from './project-room-schema.js';
import {
  PROJECT_ROOM_WRITERS,
  recordRoomCommit,
} from './project-room-writer.js';

export type { RoomAnswerFacts } from './project-room-facts.js';
export type { ProjectRoomReplicaTransfer } from './project-room-replica.js';
export {
  type ProjectRoomAssertCurrent,
  ProjectRoomRefusal,
} from './project-room-schema.js';

/**
 * Schema versions: 0 is the single-room shape (`project_rooms` keyed by
 * scope). 1 adds `project_room_channels`; each Project's existing room becomes
 * its `#general` channel and keeps its room id, so its messages, note and
 * Agent requests stay where they are. 2 adds message activity (#4796, #4797,
 * #4812): reactions, superseding edit and delete records, the attachment
 * links of messages, and a per-room activity counter. 3 fences writers and
 * counts all commits without changing existing message sequences or receipts.
 * 4 fences staged, protected and sealed Project scopes across all channels.
 */
const SCHEMA_VERSION = 4;
/** Version 2's tables. Each is new, so the step has no data to transform. */
const MESSAGE_ACTIVITY_TABLES = `CREATE TABLE IF NOT EXISTS project_room_revisions (room_id TEXT NOT NULL, message_id TEXT NOT NULL, revision INTEGER NOT NULL, author TEXT NOT NULL, intent_id TEXT NOT NULL, payload TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(message_id, revision), UNIQUE(room_id, author, intent_id)) STRICT;
      CREATE TABLE IF NOT EXISTS project_room_reactions (room_id TEXT NOT NULL, message_id TEXT NOT NULL, emoji TEXT NOT NULL, author TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(message_id, emoji, author)) STRICT;
      CREATE TABLE IF NOT EXISTS project_room_attachments (attachment_id TEXT PRIMARY KEY, room_id TEXT NOT NULL, message_id TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS project_room_activity (room_id TEXT PRIMARY KEY, revision INTEGER NOT NULL) STRICT;`;
export class ProjectRoomStore extends ProjectRoomReplicas {
  private listeners = new Map<
    string,
    Set<(changed: readonly string[]) => void>
  >();
  /**
   * Wakes `callback` after each commit to `roomId`, with the messages whose
   * reactions, edit or delete it wrote (#4798). Only this process's commits
   * wake it; another writer's change is seen through `checkpoint`.
   */
  subscribe(roomId: string, callback: (changed: readonly string[]) => void) {
    let listeners = this.listeners.get(roomId);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(roomId, listeners);
    }
    listeners.add(callback);
    return () => {
      listeners.delete(callback);
      if (!listeners.size) this.listeners.delete(roomId);
    };
  }
  /**
   * What the live stream watches. `activity` counts reactions, edits and
   * deletes so they wake readers, while `lastSeq` (the room's content version
   * for read state) moves only with new messages.
   */
  checkpoint(roomId: string) {
    const row = this.db
      .prepare(`SELECT
      (SELECT COALESCE(MAX(seq),0) FROM project_room_messages WHERE room_id=?) AS seq,
      (SELECT record FROM project_room_notes WHERE room_id=?) AS note,
      (SELECT revision FROM project_room_activity WHERE room_id=?) AS activity,
      epoch, revision FROM project_room_writers WHERE room_id=?`)
      .get(roomId, roomId, roomId, roomId);
    if (
      !row ||
      !Number.isSafeInteger(row.epoch) ||
      !Number.isSafeInteger(row.revision)
    )
      throw new ProjectRoomRefusal('writer_unavailable');
    return {
      roomId,
      lastSeq: Number(row.seq),
      noteRevision: row.note
        ? parseProjectRoomNote(JSON.parse(String(row.note))).revision
        : 0,
      activity: Number(row.activity ?? 0),
      epoch: Number(row.epoch),
      revision: Number(row.revision),
    };
  }
  private pendingRoom: string | undefined;
  constructor(db: DatabaseSync) {
    super(db);
    // Edited and deleted text is overwritten, so that deleting is final.
    overwriteDeletedText(db);
    this.migrate();
  }
  private schemaVersion() {
    const version = Number(
      this.db.prepare('PRAGMA user_version').get()?.user_version ?? 0,
    );
    if (
      !Number.isSafeInteger(version) ||
      version < 0 ||
      version > SCHEMA_VERSION
    )
      throw new Error('Project rooms database version is not supported');
    return version;
  }
  /**
   * Refuses a newer schema before touching it, then creates tables and
   * adopts channel-less rooms under the writer lock, re-reading the version
   * there: another Station may have upgraded the file since the first read.
   */
  private migrate() {
    // Before any DDL: a newer Station's file is refused, not modified.
    if (this.schemaVersion() === SCHEMA_VERSION && this.current()) return;
    this.transaction(() => {
      // Re-read under the lock: a newer Station may have upgraded the file
      // since the first read, and writing our version would downgrade it.
      const previousVersion = this.schemaVersion();
      this.db.exec(`CREATE TABLE IF NOT EXISTS project_rooms (scope_key TEXT PRIMARY KEY, room_id TEXT NOT NULL UNIQUE, record TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS project_room_messages (room_id TEXT NOT NULL, seq INTEGER NOT NULL, message_id TEXT NOT NULL UNIQUE, author TEXT NOT NULL, intent_id TEXT NOT NULL, payload TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(room_id, seq), UNIQUE(room_id, author, intent_id)) STRICT;
      CREATE TABLE IF NOT EXISTS project_room_notes (room_id TEXT PRIMARY KEY, record TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS project_room_requests (room_id TEXT NOT NULL, request_id TEXT NOT NULL UNIQUE, author TEXT NOT NULL, intent_id TEXT NOT NULL, payload TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(room_id, author, intent_id)) STRICT;
      CREATE INDEX IF NOT EXISTS project_room_request_session ON project_room_requests(json_extract(record, '$.sessionId'));
      CREATE TABLE IF NOT EXISTS project_room_channels (room_id TEXT PRIMARY KEY, scope_key TEXT NOT NULL, name TEXT NOT NULL, record TEXT NOT NULL, UNIQUE(scope_key, name)) STRICT;`);
      // Version 2.
      this.db.exec(MESSAGE_ACTIVITY_TABLES);
      if (previousVersion < 3) {
        this.db.exec(PROJECT_ROOM_WRITERS);
        this.db.exec(`INSERT INTO project_room_writers(room_id,epoch,revision)
          SELECT room_id,0,0 FROM project_room_channels`);
      }
      if (previousVersion < 4) this.db.exec(PROJECT_ROOM_REPLICAS);
      // Beside the versions: an older Station opens the file as before.
      this.db.exec(PROJECT_ROOM_FACTS);
      // Every open, not only from version 0: a room an older Station created
      // after a downgrade is adopted on the next upgrade.
      for (const row of this.pending()) {
        let room: ProjectRoomIdentity;
        try {
          room = storedRoom(row);
        } catch {
          // A corrupt room stays unadopted and keeps being refused for its
          // Project; other Projects still open.
          continue;
        }
        if (
          this.db
            .prepare(
              'SELECT 1 FROM project_room_channels WHERE scope_key=? AND name=?',
            )
            .get(key(room.scope), PROJECT_ROOM_DEFAULT_CHANNEL_NAME)
        )
          continue;
        this.insertChannel({
          channelId: room.roomId,
          scope: room.scope,
          name: PROJECT_ROOM_DEFAULT_CHANNEL_NAME,
        });
      }
      recordMissingFacts(this.db, storedRequest);
      this.db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
    });
  }
  /** Rooms without a channel row. */
  private pending(): Row[] {
    return this.db
      .prepare(
        'SELECT * FROM project_rooms WHERE room_id NOT IN (SELECT room_id FROM project_room_channels)',
      )
      .all();
  }
  /** At the current version with nothing to adopt, opening only reads. */
  private current() {
    try {
      return (
        !!this.db
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE type='index' AND name='project_room_request_session'",
          )
          .get() &&
        this.pending().length === 0 &&
        factsRecorded(this.db)
      );
    } catch {
      return false; // A missing table is repaired under the writer lock.
    }
  }
  private insertChannel(channel: StoredChannel) {
    this.db
      .prepare('INSERT INTO project_room_channels VALUES (?, ?, ?, ?)')
      .run(
        channel.channelId,
        key(channel.scope),
        channel.name,
        JSON.stringify(channel),
      );
    this.db
      .prepare(
        'INSERT INTO project_room_writers(room_id,epoch,revision) VALUES (?,0,0)',
      )
      .run(channel.channelId);
    insertAudience(this.db, channel.channelId);
  }
  protected transaction<T>(run: () => T, readOnly = false): T {
    if (this.inReplicaOperation()) return this.runReplicaMutation(run);
    this.db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
    let result: T;
    try {
      result = run();
      if (this.pendingRoom && !recordRoomCommit(this.db, this.pendingRoom))
        throw new ProjectRoomRefusal('writer_unavailable');
      this.verifyReplicaCommit(this.pendingRoom);
      this.db.exec('COMMIT');
    } catch (error) {
      this.pendingRoom = undefined;
      this.pendingChanges.clear();
      this.db.exec('ROLLBACK');
      if (error instanceof Error && error.message === 'Project room fenced')
        throw new ProjectRoomRefusal('writer_unavailable');
      throw error;
    }
    const roomId = this.pendingRoom;
    this.pendingRoom = undefined;
    const changed = [...this.pendingChanges];
    this.pendingChanges.clear();
    if (roomId)
      for (const callback of this.listeners.get(roomId) ?? [])
        callback(changed);
    return result;
  }

  /** What lies outside this file and must go before its messages do. */
  remainsOf(project: DeletedProject): ProjectRoomRemains {
    return projectRoomRemains(this.db, project);
  }
  countOf(project: DeletedProject, ownerId: string) {
    return countProjectRoomMessages(this.db, project, ownerId);
  }
  copiesOf(project: DeletedProject) {
    return projectRoomCopies(this.db, project);
  }
  /** Deletes the Project's channels with everything in them (`eraseRows`). */
  deleteProject(project: DeletedProject): boolean {
    if (this.inReplicaOperation())
      throw new ProjectRoomRefusal('writer_unavailable');
    return eraseRows(this.db, () => deleteProjectRoomRows(this.db, project));
  }
  /** The default room without `channelId`; otherwise that channel's room. */
  lookupRoom(
    scope: ProjectMembershipScope,
    channelId?: string,
  ): ProjectRoomIdentity | null {
    scopeValue(scope);
    if (channelId !== undefined) {
      // A channel belongs to the Project's room: a corrupt room record
      // refuses every channel with it, and no room means no channels.
      if (!this.lookupRoom(scope)) return null;
      const channel = this.lookupChannel(scope, channelId);
      return channel
        ? { roomId: channel.channelId, scope: { ...scope } }
        : null;
    }
    const row = this.db
      .prepare('SELECT * FROM project_rooms WHERE scope_key=?')
      .get(key(scope));
    if (!row) return null;
    const room = storedRoom(row);
    if (key(room.scope) !== key(scope) || !isForProject(this.db, room.roomId))
      corrupt();
    return { roomId: room.roomId, scope: { ...scope } };
  }
  private room(
    scope: ProjectMembershipScope,
    channelId?: string,
  ): ProjectRoomIdentity {
    const room = this.lookupRoom(scope, channelId);
    if (!room) throw new ProjectRoomRefusal('not_found');
    return room;
  }
  /** A room that accepts new content: an archived channel serves history only. */
  private writableRoom(
    scope: ProjectMembershipScope,
    channelId?: string,
  ): ProjectRoomIdentity {
    const room = this.room(scope, channelId);
    if (this.lookupChannel(scope, room.roomId)?.archivedAt)
      throw new ProjectRoomRefusal('archived');
    return room;
  }
  /** The room id new content goes to; refuses an archived channel. */
  writableRoomId(scope: ProjectMembershipScope, channelId?: string): string {
    this.assertFileWriteAllowed(scope);
    return this.writableRoom(scope, channelId).roomId;
  }
  /** A named channel's name, for text that names where something happened. */
  channelName(scope: ProjectMembershipScope, roomId: string) {
    return this.lookupChannel(scope, roomId)?.name;
  }
  private lookupChannel(
    scope: ProjectMembershipScope,
    channelId: string,
  ): StoredChannel | null {
    if (!isProjectRoomUuid(channelId)) return null;
    const row = this.db
      .prepare(
        'SELECT * FROM project_room_channels WHERE room_id=? AND scope_key=?',
      )
      .get(channelId, key(scope));
    return row && isForProject(this.db, channelId) ? storedChannel(row) : null;
  }
  private publicChannel(
    channel: StoredChannel,
    defaultRoomId: string | undefined,
  ): ProjectRoomChannel {
    const { scope: _, ...value } = channel;
    return { ...value, isDefault: value.channelId === defaultRoomId };
  }
  /** Every channel of the Project, whoever it is for, with its last message. */
  channelHeads(scope: ProjectMembershipScope): ChannelHead[] {
    scopeValue(scope);
    return this.transaction(
      () =>
        this.db
          .prepare(
            `SELECT c.room_id, (SELECT COALESCE(MAX(m.seq),0) FROM project_room_messages m WHERE m.room_id=c.room_id) AS seq
             FROM project_room_channels c WHERE c.scope_key=? ORDER BY c.room_id`,
          )
          .all(key(scope))
          .map((row) => ({
            roomId: String(row.room_id),
            lastSeq: Number(row.seq),
          })),
      true,
    );
  }
  /** The Project's channels, default first, then by name; empty before the room opens. */
  listChannels(scope: ProjectMembershipScope): ProjectRoomChannel[] {
    scopeValue(scope);
    return this.transaction(() => {
      const defaultRoomId = this.lookupRoom(scope)?.roomId;
      if (!defaultRoomId) return [];
      const rows = this.db
        .prepare(
          'SELECT * FROM project_room_channels WHERE scope_key=? ORDER BY name LIMIT ?',
        )
        .all(key(scope), LIMITS.channelsPerProject + 1);
      if (rows.length > LIMITS.channelsPerProject) corrupt();
      const channels = rows
        .map(storedChannel)
        .filter((channel) => isForProject(this.db, channel.channelId))
        .map((channel) => this.publicChannel(channel, defaultRoomId));
      if (!channels.some((channel) => channel.isDefault)) corrupt();
      return [
        ...channels.filter((channel) => channel.isDefault),
        ...channels.filter((channel) => !channel.isDefault),
      ];
    }, true);
  }
  private assertNameFree(
    scope: ProjectMembershipScope,
    name: string,
    except?: string,
  ) {
    const row = this.db
      .prepare(
        'SELECT room_id FROM project_room_channels WHERE scope_key=? AND name=?',
      )
      .get(key(scope), name);
    if (row && row.room_id !== except)
      throw new ProjectRoomRefusal('duplicate');
  }
  createChannel(
    scope: ProjectMembershipScope,
    input: ProjectRoomChannelCreateInput,
    assertCurrent: ProjectRoomAssertCurrent,
  ): ProjectRoomChannel {
    scopeValue(scope);
    const value = parseProjectRoomChannelCreateInput(input);
    return this.transaction(() => {
      // Channels hang off the Project's opened room.
      const defaultRoomId = this.room(scope).roomId;
      const count = Number(
        this.db
          .prepare(
            'SELECT COUNT(*) AS count FROM project_room_channels WHERE scope_key=?',
          )
          .get(key(scope))?.count,
      );
      if (count >= LIMITS.channelsPerProject)
        throw new ProjectRoomRefusal('capacity');
      this.assertNameFree(scope, value.name);
      const channel: StoredChannel = {
        channelId: randomUUID(),
        scope: { ...scope },
        ...value,
      };
      assertSynchronousCurrent(assertCurrent);
      this.insertChannel(channel);
      this.pendingRoom = channel.channelId;
      return this.publicChannel(channel, defaultRoomId);
    });
  }
  updateChannel(
    scope: ProjectMembershipScope,
    channelId: string,
    input: ProjectRoomChannelUpdateInput,
    assertCurrent: ProjectRoomAssertCurrent,
  ): ProjectRoomChannel {
    scopeValue(scope);
    const value = parseProjectRoomChannelUpdateInput(input);
    return this.transaction(() => {
      const defaultRoomId = this.room(scope).roomId;
      const current = this.lookupChannel(scope, channelId);
      if (!current) throw new ProjectRoomRefusal('not_found');
      if (value.archived && current.channelId === defaultRoomId)
        throw new ProjectRoomRefusal('invalid');
      if (value.name !== undefined)
        this.assertNameFree(scope, value.name, current.channelId);
      const { topic, archivedAt, ...rest } = current;
      const nextTopic = value.topic === undefined ? topic : value.topic;
      const nextArchivedAt =
        value.archived === undefined
          ? archivedAt
          : value.archived
            ? (archivedAt ?? new Date().toISOString())
            : undefined;
      const next: StoredChannel = {
        ...rest,
        ...(value.name === undefined ? {} : { name: value.name }),
        ...(nextTopic == null ? {} : { topic: nextTopic }),
        ...(nextArchivedAt === undefined ? {} : { archivedAt: nextArchivedAt }),
      };
      assertSynchronousCurrent(assertCurrent);
      this.db
        .prepare(
          'UPDATE project_room_channels SET name=?, record=? WHERE room_id=? AND scope_key=?',
        )
        .run(next.name, JSON.stringify(next), next.channelId, key(scope));
      this.pendingRoom = next.channelId;
      return this.publicChannel(next, defaultRoomId);
    });
  }
  ensureRoom(
    scope: ProjectMembershipScope,
    assertCurrent: ProjectRoomAssertCurrent,
  ): ProjectRoomIdentity {
    scopeValue(scope);
    return this.transaction(() => {
      const existing = this.lookupRoom(scope);
      if (existing) {
        assertSynchronousCurrent(assertCurrent);
        return existing;
      }
      const room = { scope: { ...scope }, roomId: randomUUID() };
      assertSynchronousCurrent(assertCurrent);
      this.db
        .prepare('INSERT INTO project_rooms VALUES (?, ?, ?)')
        .run(key(scope), room.roomId, JSON.stringify(room));
      this.insertChannel({
        channelId: room.roomId,
        scope: { ...scope },
        name: PROJECT_ROOM_DEFAULT_CHANNEL_NAME,
      });
      this.pendingRoom = room.roomId;
      return room;
    });
  }
  private messageRow(roomId: string, messageId: string): Row {
    const row = this.db
      .prepare(
        'SELECT * FROM project_room_messages WHERE room_id=? AND message_id=?',
      )
      .get(roomId, messageId);
    if (!row) throw new ProjectRoomRefusal('not_found');
    return row;
  }
  private message(roomId: string, messageId: string): ProjectRoomMessage {
    return storedMessage(this.messageRow(roomId, messageId));
  }
  /** The message's newest edit or delete, if any. */
  private latestRevision(
    roomId: string,
    messageId: string,
  ): StoredRevision | undefined {
    const row = this.db
      .prepare(
        'SELECT * FROM project_room_revisions WHERE room_id=? AND message_id=? ORDER BY revision DESC LIMIT 1',
      )
      .get(roomId, messageId);
    return row ? storedRevision(row) : undefined;
  }
  /** Reaction rows in the order they were added, read one past the bound. */
  private reactionRows(roomId: string, messageId: string): Row[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM project_room_reactions WHERE room_id=? AND message_id=? ORDER BY rowid LIMIT ?',
      )
      .all(roomId, messageId, LIMITS.reactionsPerMessage + 1);
    if (rows.length > LIMITS.reactionsPerMessage) corrupt();
    return rows;
  }
  private reactions(roomId: string, messageId: string): ProjectRoomReaction[] {
    const byEmoji = new Map<string, ProjectRoomActor[]>();
    for (const row of this.reactionRows(roomId, messageId)) {
      const reaction = storedReaction(row);
      const actors = byEmoji.get(reaction.emoji) ?? [];
      actors.push({ ...reaction.actor });
      byEmoji.set(reaction.emoji, actors);
    }
    if (byEmoji.size > LIMITS.reactionEmojiPerMessage) corrupt();
    return [...byEmoji].map(([emoji, actors]) => ({ emoji, actors }));
  }
  /**
   * A message as history serves it: the stored row with its latest edit or
   * tombstone and its reactions. A tombstone keeps who and when, and the reply
   * it was, so replies to it still read; its text and files are withheld.
   */
  private project(row: Row): ProjectRoomMessage {
    const message = storedMessage(row);
    const latest = this.latestRevision(message.roomId, message.messageId);
    if (latest?.kind === 'delete') {
      const { attachments: _, text: __, mentions: ___, ...rest } = message;
      return { ...rest, text: '', deletedAt: latest.createdAt };
    }
    const reactions = this.reactions(message.roomId, message.messageId);
    // An edit replaces the text and with it the mentions it names.
    const { mentions: original, ...unmentioned } = message;
    const mentions = latest ? latest.mentions : original;
    return {
      ...unmentioned,
      ...(latest ? { text: latest.text!, editedAt: latest.createdAt } : {}),
      ...(mentions ? { mentions } : {}),
      ...(reactions.length ? { reactions } : {}),
    };
  }
  /** Counts a reaction, edit or delete for the stream; `seq` stays put. */
  private touch(roomId: string, messageId: string) {
    this.db
      .prepare(
        'INSERT INTO project_room_activity VALUES (?, 1) ON CONFLICT(room_id) DO UPDATE SET revision=revision+1',
      )
      .run(roomId);
    this.pendingRoom = roomId;
    this.pendingChanges.add(messageId);
  }
  /** Messages whose reactions, edit or delete the open transaction wrote. */
  private pendingChanges = new Set<string>();
  /** People edit and delete only their own messages; nobody edits an Agent's. */
  private assertOwnMessage(actor: ProjectRoomActor, row: Row) {
    const message = storedMessage(row);
    if (message.actor.kind === 'agent' || actor.kind !== 'person')
      throw new ProjectRoomRefusal('forbidden');
    if (row.author !== author(actor)) throw new ProjectRoomRefusal('forbidden');
    return message;
  }

  /**
   * The committed message an exact send retry names: the same author, room
   * and intent with the same payload, as it stands now (its tombstone once
   * deleted, its latest text once edited), so a retry after a lost
   * acknowledgement settles without needing the message's files again.
   * Undefined when the intent is new; a changed payload conflicts.
   */
  sendReceipt(
    scope: ProjectMembershipScope,
    actor: ProjectRoomActor,
    input: ProjectRoomAppendInput,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ): ProjectRoomMessage | undefined {
    assertActor(actor);
    const value = parseProjectRoomAppendInput(input);
    return this.transaction(() => {
      const { roomId } = this.writableRoom(scope, channelId);
      return this.replayed(roomId, actor, value, assertCurrent);
    }, true);
  }
  private replayed(
    roomId: string,
    actor: ProjectRoomActor,
    value: ReturnType<typeof parseProjectRoomAppendInput>,
    assertCurrent: ProjectRoomAssertCurrent,
  ): ProjectRoomMessage | undefined {
    const existing = this.db
      .prepare(
        'SELECT * FROM project_room_messages WHERE room_id=? AND author=? AND intent_id=?',
      )
      .get(roomId, author(actor), value.intentId);
    if (!existing) return undefined;
    if (existing.payload !== JSON.stringify(value))
      throw new ProjectRoomRefusal('conflict');
    assertSynchronousCurrent(assertCurrent);
    return this.project(existing);
  }

  append(
    scope: ProjectMembershipScope,
    actor: ProjectRoomActor,
    input: ProjectRoomAppendInput,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ): ProjectRoomMessage {
    return this.insertMessage(scope, actor, input, assertCurrent, channelId);
  }
  /**
   * An Agent's answer with who asked, who wrote the question and whose Agent
   * it is. Both are saved, or neither.
   */
  appendAnswer(
    scope: ProjectMembershipScope,
    actor: ProjectRoomActor,
    input: ProjectRoomAppendInput,
    facts: RoomAnswerFacts,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ): ProjectRoomMessage {
    if (actor.kind !== 'agent') throw new ProjectRoomRefusal('invalid');
    return this.insertMessage(
      scope,
      actor,
      input,
      assertCurrent,
      channelId,
      facts,
    );
  }
  /** What is recorded about these answers, for those that have a record. */
  answerFacts(
    scope: ProjectMembershipScope,
    answerIds: readonly string[],
    channelId?: string,
  ): Map<string, RoomAnswerFacts> {
    return this.transaction(
      () =>
        readAnswerFacts(this.db, this.room(scope, channelId).roomId, answerIds),
      true,
    );
  }
  private insertMessage(
    scope: ProjectMembershipScope,
    actor: ProjectRoomActor,
    input: ProjectRoomAppendInput,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
    facts?: RoomAnswerFacts,
  ): ProjectRoomMessage {
    assertActor(actor);
    const value = parseProjectRoomAppendInput(input);
    return this.transaction(() => {
      const { roomId } = this.writableRoom(scope, channelId);
      const payload = JSON.stringify(value);
      const replay = this.replayed(roomId, actor, value, assertCurrent);
      if (replay) return replay;
      if (value.replyTo) this.message(roomId, value.replyTo);
      // Each uploaded file belongs to one message.
      for (const attachment of value.attachments ?? [])
        if (
          this.db
            .prepare(
              'SELECT 1 FROM project_room_attachments WHERE attachment_id=?',
            )
            .get(attachment.id)
        )
          throw new ProjectRoomRefusal('conflict');
      const last = Number(
        this.db
          .prepare(
            'SELECT COALESCE(MAX(seq),0) AS seq FROM project_room_messages WHERE room_id=?',
          )
          .get(roomId)?.seq,
      );
      if (last >= LIMITS.messagesPerRoom)
        throw new ProjectRoomRefusal('capacity');
      const result: ProjectRoomMessage = {
        ...value,
        roomId,
        messageId: randomUUID(),
        seq: last + 1,
        actor: { ...actor },
        createdAt: new Date().toISOString(),
      };
      assertSynchronousCurrent(assertCurrent);
      this.db
        .prepare(
          'INSERT INTO project_room_messages VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          roomId,
          result.seq,
          result.messageId,
          author(actor),
          value.intentId,
          payload,
          JSON.stringify(result),
        );
      for (const attachment of value.attachments ?? [])
        this.db
          .prepare('INSERT INTO project_room_attachments VALUES (?, ?, ?)')
          .run(attachment.id, roomId, result.messageId);
      if (facts) insertAnswerFacts(this.db, roomId, result.messageId, facts);
      this.pendingRoom = roomId;
      return result;
    });
  }
  /** Adds or removes the caller's reaction; repeating either changes nothing. */
  react(
    scope: ProjectMembershipScope,
    actor: ProjectRoomActor,
    messageId: string,
    input: ProjectRoomReactionInput,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ): ProjectRoomMessage {
    assertActor(actor);
    const value = parseProjectRoomReactionInput(input);
    return this.transaction(() => {
      const { roomId } = this.writableRoom(scope, channelId);
      const row = this.messageRow(roomId, messageId);
      storedMessage(row);
      if (this.latestRevision(roomId, messageId)?.kind === 'delete')
        throw new ProjectRoomRefusal('conflict');
      const rows = this.reactionRows(roomId, messageId);
      const mine = rows.some(
        (r) => r.emoji === value.emoji && r.author === author(actor),
      );
      if (mine === value.reacted) {
        assertSynchronousCurrent(assertCurrent);
        return this.project(row);
      }
      if (value.reacted) {
        // Read one past each bound above, refuse at it here.
        const emoji = new Set(rows.map((r) => r.emoji));
        if (
          rows.length >= LIMITS.reactionsPerMessage ||
          (!emoji.has(value.emoji) &&
            emoji.size >= LIMITS.reactionEmojiPerMessage)
        )
          throw new ProjectRoomRefusal('capacity');
        const reaction: StoredReaction = {
          roomId,
          messageId,
          emoji: value.emoji,
          actor: { ...actor },
          createdAt: new Date().toISOString(),
        };
        assertSynchronousCurrent(assertCurrent);
        this.db
          .prepare('INSERT INTO project_room_reactions VALUES (?, ?, ?, ?, ?)')
          .run(
            roomId,
            messageId,
            value.emoji,
            author(actor),
            JSON.stringify(reaction),
          );
      } else {
        assertSynchronousCurrent(assertCurrent);
        this.db
          .prepare(
            'DELETE FROM project_room_reactions WHERE room_id=? AND message_id=? AND emoji=? AND author=?',
          )
          .run(roomId, messageId, value.emoji, author(actor));
      }
      this.touch(roomId, messageId);
      return this.project(row);
    });
  }
  /** Records an edit or a delete as a new revision of the caller's message. */
  private revise(
    scope: ProjectMembershipScope,
    actor: ProjectRoomActor,
    messageId: string,
    input:
      | ({ kind: 'edit' } & ProjectRoomEditInput)
      | ({ kind: 'delete' } & ProjectRoomDeleteInput),
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ): ProjectRoomMessage {
    return this.transaction(() => {
      const { roomId } = this.writableRoom(scope, channelId);
      const { kind, ...value } = input;
      const payload = JSON.stringify({ kind, messageId, ...value });
      const existing = this.db
        .prepare(
          'SELECT * FROM project_room_revisions WHERE room_id=? AND author=? AND intent_id=?',
        )
        .get(roomId, author(actor), value.intentId);
      if (existing) {
        if (existing.payload !== payload)
          throw new ProjectRoomRefusal('conflict');
        storedRevision(existing);
        assertSynchronousCurrent(assertCurrent);
        return this.project(this.messageRow(roomId, messageId));
      }
      const row = this.messageRow(roomId, messageId);
      const message = this.assertOwnMessage(actor, row);
      const count = this.db
        .prepare(
          'SELECT revision FROM project_room_revisions WHERE room_id=? AND message_id=? LIMIT ?',
        )
        .all(roomId, messageId, LIMITS.revisionsPerMessage + 1).length;
      if (count > LIMITS.revisionsPerMessage) corrupt();
      const latest = this.latestRevision(roomId, messageId);
      if (latest?.kind === 'delete') {
        // Deleting twice is the same delete; editing a tombstone is refused.
        if (kind === 'delete') {
          assertSynchronousCurrent(assertCurrent);
          return this.project(row);
        }
        throw new ProjectRoomRefusal('conflict');
      }
      if (count >= LIMITS.revisionsPerMessage)
        throw new ProjectRoomRefusal('capacity');
      if (kind === 'edit' && !input.text && !message.attachments?.length)
        throw new ProjectRoomRefusal('invalid');
      const revision: StoredRevision = {
        roomId,
        messageId,
        revision: (latest?.revision ?? 0) + 1,
        kind,
        ...(kind === 'edit' ? { text: input.text } : {}),
        ...(kind === 'edit' && input.mentions
          ? { mentions: input.mentions }
          : {}),
        actor: { ...actor },
        intentId: value.intentId,
        createdAt: new Date().toISOString(),
      };
      assertSynchronousCurrent(assertCurrent);
      this.db
        .prepare(
          'INSERT INTO project_room_revisions VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          roomId,
          messageId,
          revision.revision,
          author(actor),
          value.intentId,
          payload,
          JSON.stringify(revision),
        );
      if (kind === 'delete')
        this.db
          .prepare(
            'DELETE FROM project_room_reactions WHERE room_id=? AND message_id=?',
          )
          .run(roomId, messageId);
      this.touch(roomId, messageId);
      return this.project(row);
    });
  }
  edit(
    scope: ProjectMembershipScope,
    actor: ProjectRoomActor,
    messageId: string,
    input: ProjectRoomEditInput,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ): ProjectRoomMessage {
    assertActor(actor);
    const value = parseProjectRoomEditInput(input);
    return this.revise(
      scope,
      actor,
      messageId,
      { kind: 'edit', ...value },
      assertCurrent,
      channelId,
    );
  }
  deleteMessage(
    scope: ProjectMembershipScope,
    actor: ProjectRoomActor,
    messageId: string,
    input: ProjectRoomDeleteInput,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ): ProjectRoomMessage {
    assertActor(actor);
    const value = parseProjectRoomDeleteInput(input);
    return this.revise(
      scope,
      actor,
      messageId,
      { kind: 'delete', ...value },
      assertCurrent,
      channelId,
    );
  }
  /**
   * The files a stored message names, with its room and author, read from
   * its original row: a deleted message's projection withholds them, but
   * its files still have to be released (#4812).
   */
  messageFiles(
    scope: ProjectMembershipScope,
    messageId: string,
    channelId?: string,
  ): { roomId: string; author: ProjectRoomActor; ids: string[] } {
    const { roomId } = this.room(scope, channelId);
    const message = this.message(roomId, messageId);
    return {
      roomId,
      author: { ...message.actor },
      ids: (message.attachments ?? []).map((attachment) => attachment.id),
    };
  }
  /**
   * Of `ids` in `roomId`: those linked to any message, and those whose
   * message still stands (not deleted).
   */
  attachmentLinks(
    roomId: string,
    ids: readonly string[],
  ): { linked: Set<string>; standing: Set<string> } {
    const linked = new Set<string>();
    const standing = new Set<string>();
    const query = this.db.prepare(
      'SELECT message_id FROM project_room_attachments WHERE attachment_id=? AND room_id=?',
    );
    for (const id of ids) {
      const row = query.get(id, roomId);
      if (!row) continue;
      linked.add(id);
      if (
        this.latestRevision(roomId, String(row.message_id))?.kind !== 'delete'
      )
        standing.add(id);
    }
    return { linked, standing };
  }
  /**
   * The room and author of the message that carries `attachmentId`, when that
   * message is readable: a deleted message's files are withheld with its text.
   */
  attachmentRoom(
    scope: ProjectMembershipScope,
    attachmentId: string,
    channelId?: string,
  ): { roomId: string; author: ProjectRoomActor } | null {
    const { roomId } = this.room(scope, channelId);
    const row = this.db
      .prepare(
        'SELECT message_id FROM project_room_attachments WHERE attachment_id=? AND room_id=?',
      )
      .get(attachmentId, roomId);
    if (!row) return null;
    const message = this.message(roomId, String(row.message_id));
    if (!message.attachments?.some((a) => a.id === attachmentId)) corrupt();
    return this.latestRevision(roomId, message.messageId)?.kind === 'delete'
      ? null
      : { roomId, author: { ...message.actor } };
  }
  /**
   * Wakes the readers of the room holding this request: something about it
   * that lives outside this store changed (a recorded failure, #4800).
   */
  announceRequest(requestId: string) {
    const roomId = this.db
      .prepare('SELECT room_id FROM project_room_requests WHERE request_id=?')
      .get(requestId)?.room_id;
    if (typeof roomId !== 'string') return;
    for (const callback of this.listeners.get(roomId) ?? []) callback([]);
  }
  /**
   * Messages of `roomId` as history serves them, for live deltas (#4798).
   * The caller has admitted the reader to this room; an id that is not one of
   * its messages is skipped.
   */
  projectedMessages(roomId: string, messageIds: readonly string[]) {
    return this.transaction(() => {
      const query = this.db.prepare(
        'SELECT * FROM project_room_messages WHERE room_id=? AND message_id=?',
      );
      return messageIds.flatMap((id) => {
        const row = query.get(roomId, id);
        return row ? [this.project(row)] : [];
      });
    }, true);
  }
  /**
   * The room's newest `limit` Agent requests and its newest `working`
   * requests still working, newest first (#4800). Still working means
   * unsettled (reserved or started) and not among the ids `failed` reports:
   * a failed request never takes the place of one that is running, and newer
   * settled requests never push one out. What a room reader sees of each is
   * its lifecycle, never its Session.
   */
  recentRequests(
    roomId: string,
    limit: number,
    working: number,
    failed: (requestIds: readonly string[]) => { has(id: string): boolean },
  ): ProjectRoomAgentRequest[] {
    return this.transaction(() => {
      // Every unsettled request, newest first, asked about in one batch (a
      // room holds at most LIMITS.requestsPerRoom requests).
      const unsettled = this.db
        .prepare(
          `SELECT rowid AS position, request_id FROM project_room_requests WHERE room_id=? AND json_extract(record, '$.state') IN ('reserved', 'started') ORDER BY rowid DESC LIMIT ?`,
        )
        .all(roomId, LIMITS.requestsPerRoom + 1) as Array<{
        position: number;
        request_id: string;
      }>;
      // More than a room may ever hold: the store is not what it wrote.
      if (unsettled.length > LIMITS.requestsPerRoom) corrupt();
      const refused = unsettled.length
        ? failed(unsettled.map((row) => row.request_id))
        : new Set<string>();
      const running = unsettled
        .filter((row) => !refused.has(row.request_id))
        .slice(0, working)
        .map((row) => row.position);
      return this.db
        .prepare(
          `SELECT * FROM project_room_requests WHERE room_id=? AND (
            rowid IN (SELECT rowid FROM project_room_requests WHERE room_id=? ORDER BY rowid DESC LIMIT ?)
            OR rowid IN (SELECT value FROM json_each(?))
          ) ORDER BY rowid DESC`,
        )
        .all(roomId, roomId, limit, JSON.stringify(running))
        .map((row) => storedRequest(row));
    }, true);
  }
  /**
   * Whether a standing message after `after` names `actorId` in its
   * structured mentions (#4799), looking at most `limit` messages ahead.
   */
  mentionedAfter(
    roomId: string,
    after: number,
    actorId: string,
    limit: number,
  ): boolean {
    return this.transaction(() => {
      const rows = this.db
        .prepare(
          'SELECT * FROM project_room_messages WHERE room_id=? AND seq>? ORDER BY seq LIMIT ?',
        )
        .all(roomId, after, limit);
      return rows.some((row) => {
        const message = this.project(row);
        return (
          message.actor.id !== actorId &&
          !!message.mentions?.some((mention) => mention.actorId === actorId)
        );
      });
    }, true);
  }
  history(
    scope: ProjectMembershipScope,
    after = 0,
    limit: number = LIMITS.defaultPageSize,
    channelId?: string,
  ): ProjectRoomHistory {
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > LIMITS.maxPageSize
    )
      throw new ProjectRoomRefusal('invalid');
    // One read transaction keeps the page and its checkpoint on the same snapshot.
    return this.transaction(() => {
      const identity = this.room(scope, channelId);
      const { roomId } = identity;
      const lastSeq = Number(
        this.db
          .prepare(
            'SELECT COALESCE(MAX(seq),0) AS seq FROM project_room_messages WHERE room_id=?',
          )
          .get(roomId)?.seq,
      );
      const rows = this.db
        .prepare(
          'SELECT * FROM project_room_messages WHERE room_id=? AND seq>? ORDER BY seq LIMIT ?',
        )
        .all(roomId, after, limit);
      if (
        !Number.isSafeInteger(lastSeq) ||
        lastSeq < 0 ||
        lastSeq > LIMITS.messagesPerRoom
      )
        corrupt();
      const messages: ProjectRoomMessage[] = [];
      let bytes = 0;
      for (const row of rows) {
        const message = this.project(row);
        const size = Buffer.byteLength(JSON.stringify(message));
        if (size > LIMITS.pageBytes) corrupt();
        if (bytes + size + 2 + messages.length > LIMITS.pageBytes) break;
        messages.push(message);
        bytes += size;
      }
      const end = messages.at(-1)?.seq ?? after;
      if (end < lastSeq && messages.length === 0) corrupt();
      return {
        ...identity,
        messages,
        checkpoint: { roomId, lastSeq },
        nextAfter: end < lastSeq ? end : null,
      };
    }, true);
  }
  getNote(
    scope: ProjectMembershipScope,
    channelId?: string,
  ): ProjectRoomNote | null {
    const roomId = this.room(scope, channelId).roomId;
    const row = this.db
      .prepare('SELECT * FROM project_room_notes WHERE room_id=?')
      .get(roomId);
    if (!row) return null;
    const note = decode(row, parseProjectRoomNote);
    assertActor(note.actor);
    if (note.roomId !== roomId) corrupt();
    for (const id of note.sourceMessageIds) this.message(roomId, id);
    return note;
  }

  updateNote(
    scope: ProjectMembershipScope,
    actor: ProjectRoomActor,
    input: ProjectRoomNoteInput,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ): ProjectRoomNote {
    assertActor(actor);
    const value = parseProjectRoomNoteInput(input);
    return this.transaction(() => {
      const { roomId } = this.writableRoom(scope, channelId);
      const current = this.getNote(scope, channelId);
      if ((current?.revision ?? 0) !== value.expectedRevision)
        throw new ProjectRoomRefusal('conflict');
      for (const id of value.sourceMessageIds) this.message(roomId, id);
      const note: ProjectRoomNote = {
        roomId,
        revision: value.expectedRevision + 1,
        markdown: value.markdown,
        sourceMessageIds: value.sourceMessageIds,
        actor: { ...actor },
        updatedAt: new Date().toISOString(),
      };
      assertSynchronousCurrent(assertCurrent);
      this.db
        .prepare(
          'INSERT INTO project_room_notes VALUES (?, ?) ON CONFLICT(room_id) DO UPDATE SET record=excluded.record',
        )
        .run(roomId, JSON.stringify(note));
      this.pendingRoom = roomId;
      return note;
    });
  }
  reserveRequest(
    scope: ProjectMembershipScope,
    actor: ProjectRoomActor,
    input: ProjectRoomAgentRequestInput,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ): ProjectRoomAgentRequest {
    assertActor(actor);
    const value = parseProjectRoomAgentRequestInput(input);
    return this.transaction(() => {
      const { roomId } = this.writableRoom(scope, channelId);
      const payload = JSON.stringify(value);
      const existing = this.db
        .prepare(
          'SELECT * FROM project_room_requests WHERE room_id=? AND author=? AND intent_id=?',
        )
        .get(roomId, author(actor), value.intentId);
      if (existing) {
        if (existing.payload !== payload)
          throw new ProjectRoomRefusal('conflict');
        assertSynchronousCurrent(assertCurrent);
        const request = storedRequest(existing);
        // An incomplete reservation can still lead to a preparation, private
        // capture and launch. Only the writer may resume those effects.
        if (request.state === 'reserved') this.pendingRoom = roomId;
        return request;
      }
      if (value.replyTo) this.message(roomId, value.replyTo);
      if (
        Number(
          this.db
            .prepare(
              'SELECT COUNT(*) AS count FROM project_room_requests WHERE room_id=?',
            )
            .get(roomId)?.count,
        ) >= LIMITS.requestsPerRoom
      )
        throw new ProjectRoomRefusal('capacity');
      const now = new Date().toISOString();
      const request: ProjectRoomAgentRequest = {
        ...value,
        roomId,
        requestId: randomUUID(),
        executionCorrelationId: randomUUID(),
        actor: { ...actor },
        state: 'reserved',
        createdAt: now,
        updatedAt: now,
      };
      assertSynchronousCurrent(assertCurrent);
      this.db
        .prepare('INSERT INTO project_room_requests VALUES (?, ?, ?, ?, ?, ?)')
        .run(
          roomId,
          request.requestId,
          author(actor),
          value.intentId,
          payload,
          JSON.stringify(request),
        );
      this.pendingRoom = roomId;
      return request;
    });
  }
  getRequest(
    scope: ProjectMembershipScope,
    requestId: string,
    channelId?: string,
  ): ProjectRoomAgentRequest {
    const row = this.db
      .prepare(
        'SELECT * FROM project_room_requests WHERE room_id=? AND request_id=?',
      )
      .get(this.room(scope, channelId).roomId, requestId);
    if (!row) throw new ProjectRoomRefusal('not_found');
    return storedRequest(row);
  }
  /** Claim the room before writing a failure or routing an Agent answer
   * outside this database. Only process death can displace this writer. */
  admitAgentResult(
    scope: ProjectMembershipScope,
    id: string,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ) {
    this.transaction(() => {
      const request = this.getRequest(scope, id, channelId);
      assertSynchronousCurrent(assertCurrent);
      this.pendingRoom = request.roomId;
    });
  }
  private transition(
    scope: ProjectMembershipScope,
    id: string,
    allowed: ProjectRoomAgentRequest['state'][],
    update: Partial<ProjectRoomAgentRequest>,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ): ProjectRoomAgentRequest {
    return this.transaction(() => {
      const current = this.getRequest(scope, id, channelId);
      if (
        !allowed.includes(current.state) ||
        (update.sessionId &&
          current.sessionId &&
          update.sessionId !== current.sessionId)
      )
        throw new ProjectRoomRefusal('conflict');
      if (update.publishedMessageId) {
        const message = this.message(current.roomId, update.publishedMessageId);
        if (
          message.actor.kind !== 'agent' ||
          message.actor.id !== current.agentId
        )
          throw new ProjectRoomRefusal('conflict');
      }
      const next = {
        ...current,
        ...update,
        updatedAt: new Date().toISOString(),
      };
      assertSynchronousCurrent(assertCurrent);
      this.db
        .prepare(
          'UPDATE project_room_requests SET record=? WHERE request_id=? AND room_id=?',
        )
        .run(JSON.stringify(next), id, current.roomId);
      // A request's lifecycle is room activity readers show (#4800).
      this.pendingRoom = current.roomId;
      return next;
    });
  }
  markStarted(
    scope: ProjectMembershipScope,
    id: string,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ) {
    return this.transition(
      scope,
      id,
      ['reserved'],
      { state: 'started' },
      assertCurrent,
      channelId,
    );
  }
  /** The audience survives completion and channel archival. This can only
   * narrow a Session's access, never grant Project membership. */
  projectForSession(sessionId: string): string | undefined {
    const matches = this.db
      .prepare(
        `SELECT * FROM project_room_requests WHERE json_extract(record, '$.sessionId')=? LIMIT 2`,
      )
      .all(sessionId);
    if (!matches.length) return;
    if (matches.length !== 1) return corrupt();
    const request = storedRequest(matches[0]!);
    const channel = this.db
      .prepare('SELECT * FROM project_room_channels WHERE room_id=?')
      .get(request.roomId);
    if (
      !channel ||
      request.sessionId !== sessionId ||
      !isForProject(this.db, request.roomId)
    )
      return corrupt();
    return storedChannel(channel).scope.localProjectId;
  }

  bindSession(
    scope: ProjectMembershipScope,
    id: string,
    sessionId: string,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ) {
    if (!sessionId.trim() || Buffer.byteLength(sessionId) > 256)
      throw new ProjectRoomRefusal('invalid');
    const current = this.getRequest(scope, id, channelId);
    if (current.sessionId && current.sessionId !== sessionId)
      throw new ProjectRoomRefusal('conflict');
    return this.transition(
      scope,
      id,
      ['started'],
      { sessionId },
      assertCurrent,
      channelId,
    );
  }
  finishPublished(
    scope: ProjectMembershipScope,
    id: string,
    messageId: string,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ) {
    this.message(this.room(scope, channelId).roomId, messageId);
    return this.transition(
      scope,
      id,
      ['started', 'uncertain'],
      { state: 'published', publishedMessageId: messageId },
      assertCurrent,
      channelId,
    );
  }
  markUncertain(
    scope: ProjectMembershipScope,
    id: string,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ) {
    return this.transition(
      scope,
      id,
      ['started'],
      { state: 'uncertain' },
      assertCurrent,
      channelId,
    );
  }
  cancelRequest(
    scope: ProjectMembershipScope,
    id: string,
    assertCurrent: ProjectRoomAssertCurrent,
    channelId?: string,
  ) {
    return this.transition(
      scope,
      id,
      ['reserved', 'started', 'uncertain'],
      { state: 'cancelled' },
      assertCurrent,
      channelId,
    );
  }
}
export function createProjectRoomRuntime(home: string) {
  const db = openPrivateSqlite(
    join(home, 'security', 'project-rooms.sqlite'),
    'Project rooms',
  );
  try {
    const store = new ProjectRoomStore(db);
    let closed = false;
    return {
      store,
      close() {
        if (!closed) {
          closed = true;
          db.close();
        }
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
