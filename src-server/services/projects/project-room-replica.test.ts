import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  assertContinuityFiles,
  prepareContinuityDirectory,
} from '../../security/continuity-storage.js';
import { openPrivateSqlite } from '../../utils/private-sqlite.js';
import { createWitnessJournal } from './project-room-mirror-journal.js';
import { createProjectRoomRuntime } from './project-room-store.js';

const temp = trackTempDirs();
const from = {
  stationId: 'source',
  localProjectId: 'source-project',
  portableProjectId: 'portable',
  localProjectSlug: 'one',
};
const to = {
  ...from,
  stationId: 'target',
  localProjectId: 'target-project',
  localProjectSlug: 'two',
};
const transfer = {
  operationId: randomUUID(),
  sourceStationId: from.stationId,
  targetStationId: to.stationId,
  sourceLocalProjectId: from.localProjectId,
  targetLocalProjectId: to.localProjectId,
  portableProjectId: from.portableProjectId,
};
const actor = { id: 'ada', kind: 'person' as const, displayName: 'Ada' };
const current = () => {};
const revoked = () => {
  throw new Error('revoked');
};
const post = () => ({ intentId: randomUUID(), text: 'hello' });
const dbPath = (home: string) => join(home, 'security', 'project-rooms.sqlite');
describe('Project room replication across independent Station homes', () => {
  let sourceHome: string, targetHome: string;
  let a: ReturnType<typeof createProjectRoomRuntime>, b: typeof a;
  beforeEach(() => {
    sourceHome = temp('replica-source-');
    targetHome = temp('replica-target-');
    a = createProjectRoomRuntime(sourceHome);
    b = createProjectRoomRuntime(targetHome);
    a.store.ensureRoom(from, current);
  });
  afterEach(() => {
    a.close();
    b.close();
  });
  const send = () => a.store.append(from, actor, post(), current);
  const snapshot = () => a.store.exportReplica(from, transfer, current);
  const stage = () => {
    const packet = snapshot();
    b.store.stageReplica(to, transfer, packet, current);
    return packet;
  };
  const protect = () => {
    const packet = stage();
    a.store.protectReplica(from, transfer, packet.digest, current);
    return packet;
  };
  it('moves all channels, ordered history, actor receipts, edits, reactions, tombstones, and note references under a fresh epoch', () => {
    const input = post();
    const message = a.store.append(from, actor, input, current);
    const edit = { intentId: randomUUID(), text: 'updated' };
    a.store.edit(from, actor, message.messageId, edit, current);
    a.store.react(
      from,
      actor,
      message.messageId,
      { emoji: '👍', reacted: true },
      current,
    );
    const reply = a.store.append(
      from,
      actor,
      { ...post(), replyTo: message.messageId },
      current,
    );
    a.store.deleteMessage(
      from,
      actor,
      reply.messageId,
      { intentId: randomUUID() },
      current,
    );
    const note = a.store.updateNote(
      from,
      actor,
      {
        markdown: 'test',
        expectedRevision: 0,
        sourceMessageIds: [message.messageId],
      },
      current,
    );
    const { channelId } = a.store.createChannel(
      from,
      { name: 'team' },
      current,
    );
    const other = a.store.append(from, actor, post(), current, channelId);
    a.store.updateChannel(from, channelId, { archived: true }, current);
    const before = a.store.checkpoint(message.roomId);
    const messages = a.store.history(from).messages;
    const packet = stage();
    expect(b.store.readReplicaStage(to, transfer, current)).toBe(packet.digest);
    expect(b.store.lookupRoom(to)).toBeNull();
    expect(() => b.store.ensureRoom(to, current)).toThrow('writer_unavailable');
    expect(a.store.readReplicaSeal(from, transfer, current)).toBeUndefined();
    a.store.sealReplica(from, transfer, packet.digest, current);
    a.close();
    a = createProjectRoomRuntime(sourceHome);
    expect(a.store.readReplicaSeal(from, transfer, current)).toBe(
      packet.digest,
    );
    a.store.sealReplica(from, transfer, packet.digest, current);
    expect(() =>
      a.store.sealReplica(from, transfer, packet.digest, revoked),
    ).toThrow('revoked');
    expect(send).toThrow('writer_unavailable');
    expect(() => a.store.writableRoomId(from)).toThrow('writer_unavailable');
    expect(() =>
      a.store.updateChannel(from, channelId, { archived: false }, current),
    ).toThrow('writer_unavailable');
    expect(() =>
      a.store.createChannel(from, { name: 'another' }, current),
    ).toThrow('writer_unavailable');
    expect(a.store.history(from).messages).toEqual(messages);
    expect(a.store.checkpoint(message.roomId)).toEqual(before);
    b.close();
    b = createProjectRoomRuntime(targetHome);
    expect(() =>
      b.store.activateReplica(to, transfer, packet.digest, revoked),
    ).toThrow('revoked');
    expect(b.store.lookupRoom(to)).toBeNull();
    expect(
      b.store.readReplicaActivation(to, transfer, current),
    ).toBeUndefined();
    b.store.activateReplica(to, transfer, packet.digest, current);
    expect(b.store.readReplicaStage(to, transfer, current)).toBeUndefined();
    expect(b.store.readReplicaActivation(to, transfer, current)).toBe(
      packet.digest,
    );
    expect(b.store.history(to)).toMatchObject({ scope: to, messages });
    expect(b.store.getNote(to)).toEqual(note);
    expect(b.store.listChannels(to)).toEqual(a.store.listChannels(from));
    expect(b.store.history(to, 0, 10, channelId).messages).toEqual([other]);
    expect(b.store.append(to, actor, input, current)).toEqual(messages[0]);
    expect(b.store.edit(to, actor, message.messageId, edit, current)).toEqual(
      messages[0],
    );
    expect(b.store.checkpoint(message.roomId)).toEqual({
      ...before,
      epoch: before.epoch + 1,
      revision: before.revision + 1,
    });
    expect(b.store.append(to, actor, post(), current).seq).toBe(3);
    b.store.activateReplica(to, transfer, packet.digest, current);
    expect(() => b.store.stageReplica(to, transfer, packet, current)).toThrow(
      'conflict',
    );
    expect(b.store.history(to).messages).toHaveLength(3);
  });

  it('rejects stale or substituted bytes, conflicting transfers, incarnations and non-empty targets', () => {
    const packet = stage();
    const other = { ...transfer, operationId: randomUUID() };
    expect(() => b.store.stageReplica(to, other, packet, current)).toThrow(
      'conflict',
    );
    expect(() =>
      b.store.activateReplica(to, other, packet.digest, current),
    ).toThrow('conflict');
    expect(() =>
      b.store.stageReplica(
        { ...to, localProjectId: 'wrong' },
        transfer,
        packet,
        current,
      ),
    ).toThrow('invalid');
    expect(() =>
      b.store.stageReplica(
        to,
        transfer,
        { ...packet, data: `${packet.data} ` },
        current,
      ),
    ).toThrow('invalid');
    send();
    expect(() =>
      a.store.sealReplica(from, transfer, packet.digest, current),
    ).toThrow('conflict');
    const fresh = stage();
    expect(() =>
      b.store.activateReplica(to, transfer, packet.digest, current),
    ).toThrow('conflict');
    const invalid = JSON.parse(fresh.data);
    invalid.channels[0].content.messages[0].seq = 23;
    const data = JSON.stringify(invalid);
    const digest = createHash('sha256').update(data).digest('hex');
    expect(() =>
      b.store.stageReplica(to, transfer, { data, digest }, current),
    ).toThrow('invalid');
    expect(() =>
      a.store.sealReplica(from, transfer, fresh.digest, revoked),
    ).toThrow('revoked');
    expect(a.store.readReplicaSeal(from, transfer, current)).toBeUndefined();
    const otherTarget = { ...to, localProjectId: 'new' };
    const alt = { ...transfer, targetLocalProjectId: 'new' };
    b.store.ensureRoom(otherTarget, current);
    expect(() =>
      b.store.stageReplica(
        otherTarget,
        alt,
        a.store.exportReplica(from, alt, current),
        current,
      ),
    ).toThrow('conflict');
    a.store.sealReplica(from, transfer, fresh.digest, current);
    b.store.activateReplica(to, transfer, fresh.digest, current);
    expect(b.store.history(to).messages).toHaveLength(1);
  });

  it('rechecks staged bytes before promotion and fails closed when the database is copied', () => {
    send();
    const packet = stage();
    a.store.sealReplica(from, transfer, packet.digest, current);
    const db = openPrivateSqlite(dbPath(targetHome), 'Project rooms');
    try {
      db.exec("UPDATE project_room_replicas SET data='{}'");
    } finally {
      db.close();
    }
    expect(() =>
      b.store.activateReplica(to, transfer, packet.digest, current),
    ).toThrow('invalid');
    expect(b.store.lookupRoom(to)).toBeNull();
    expect(() => b.store.readReplicaStage(to, transfer, current)).toThrow(
      'writer_unavailable',
    );
    b.store.stageReplica(to, transfer, packet, current);
    b.store.activateReplica(to, transfer, packet.digest, current);
    b.close();
    const copied = temp('replica-copy-');
    mkdirSync(join(copied, 'security'), { mode: 0o700 });
    copyFileSync(dbPath(targetHome), dbPath(copied));
    b = createProjectRoomRuntime(copied);
    expect(() => b.store.readReplicaActivation(to, transfer, current)).toThrow(
      'writer_unavailable',
    );
    expect(() => b.store.append(to, actor, post(), current)).toThrow(
      'writer_unavailable',
    );
    expect(b.store.history(to).messages).toHaveLength(1);
  });

  it('keeps terminal Agent receipts without provider context and refuses live work or files', () => {
    const input = { ...post(), agentId: 'worker' };
    const request = a.store.reserveRequest(from, actor, input, current);
    expect(snapshot).toThrow('conflict');
    a.store.markStarted(from, request.requestId, current);
    a.store.bindSession(from, request.requestId, 'private-session', current);
    a.store.markUncertain(from, request.requestId, current);
    expect(snapshot).toThrow('conflict');
    a.store.cancelRequest(from, request.requestId, current);
    const packet = stage();
    expect(packet.data).not.toContain(request.executionCorrelationId);
    expect(packet.data).not.toContain('private-session');
    a.store.sealReplica(from, transfer, packet.digest, current);
    b.store.activateReplica(to, transfer, packet.digest, current);
    const receipt = b.store.reserveRequest(to, actor, input, current);
    expect(receipt).toMatchObject({
      requestId: request.requestId,
      state: 'cancelled',
    });
    expect(receipt.sessionId).toBeUndefined();
    const local = { ...from, localProjectId: 'files' };
    a.store.ensureRoom(local, current);
    a.store.append(
      local,
      actor,
      {
        ...post(),
        attachments: [
          {
            kind: 'image',
            id: randomUUID(),
            mimeType: 'image/png',
            size: 10,
            name: 'image.png',
          },
        ],
      },
      current,
    );
    expect(() =>
      a.store.exportReplica(
        local,
        { ...transfer, sourceLocalProjectId: 'files' },
        current,
      ),
    ).toThrow('files_unavailable');
  });

  it('rejects unguarded writes across open connections and guards exactly one synchronous operation through commit', () => {
    const old = createProjectRoomRuntime(sourceHome);
    try {
      const packet = protect();
      expect(old.store.readReplicaProtection(from, current)).toEqual(transfer);
      expect(() => old.store.append(from, actor, post(), current)).toThrow(
        'writer_unavailable',
      );
      expect(() =>
        a.store.sealReplica(from, transfer, packet.digest, current),
      ).toThrow('conflict');
      expect(() =>
        a.store.withReplicaWrite(from, transfer, send, revoked),
      ).toThrow('revoked');
      expect(() =>
        a.store.withReplicaWrite(
          from,
          transfer,
          () => {
            send();
            send();
          },
          current,
        ),
      ).toThrow('writer_unavailable');
      expect(() =>
        a.store.withReplicaWrite(
          from,
          transfer,
          () => {
            send();
            return Promise.resolve();
          },
          current,
        ),
      ).toThrow('invalid');
      expect(() =>
        a.store.withReplicaWrite(
          from,
          transfer,
          () =>
            a.store.reserveRequest(
              from,
              actor,
              { ...post(), agentId: 'helper' },
              current,
            ),
          current,
        ),
      ).toThrow('conflict');
      expect(snapshot()).toEqual(packet);
      const message = a.store.withReplicaWrite(from, transfer, send, current);
      const fresh = stage();
      expect(fresh.digest).not.toEqual(packet.digest);
      a.close();
      a = createProjectRoomRuntime(sourceHome);
      expect(a.store.readReplicaProtection(from, current)).toEqual(transfer);
      expect(send).toThrow('writer_unavailable');
      expect(a.store.history(from).messages).toEqual([message]);
      expect(() =>
        b.store.activateReplica(to, transfer, packet.digest, current),
      ).toThrow('conflict');
      b.store.activateReplica(to, transfer, fresh.digest, current);
      expect(b.store.history(to).messages).toEqual([message]);
    } finally {
      old.close();
    }
  });

  it('rolls back the guarded write that would exceed the replica budget', () => {
    const input = { text: 'x'.repeat(16 * 1024), intentId: randomUUID() };
    for (let i = 0; i < 31; i++)
      a.store.append(
        from,
        actor,
        { ...input, intentId: randomUUID() },
        current,
      );
    const packet = protect();
    expect(() =>
      a.store.withReplicaWrite(
        from,
        transfer,
        () => a.store.append(from, actor, input, current),
        current,
      ),
    ).toThrow('capacity');
    expect(snapshot()).toEqual(packet);
  });
});

it('keeps the witness key private and refuses cloned or repurposed witness files', () => {
  const directory = join(temp('witness-room-'), 'private');
  prepareContinuityDirectory(directory);
  const path = join(directory, 'config.json');
  writeFileSync(path, '{}', { mode: 0o600 });
  const db = `${path}.sqlite`;
  const { journal } = createWitnessJournal(path, 'enrollment');
  journal.close();
  assertContinuityFiles([db, `${path}.key`]);
  expect(() => createWitnessJournal(path, 'different')).toThrow();
  const original = `${path}.original`;
  renameSync(db, original);
  copyFileSync(original, db);
  expect(() => createWitnessJournal(path, 'enrollment')).toThrow();
});
