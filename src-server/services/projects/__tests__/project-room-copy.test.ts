import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { type CopyCommand, createRoomCopy } from '../project-room-copy.js';
import { createMirrorJournal } from '../project-room-mirror-journal.js';
import { createProjectRoomRuntime } from '../project-room-store.js';

const temp = trackTempDirs();
const close: Array<() => void> = [];
afterEach(() => {
  for (const dispose of close.splice(0)) dispose();
});
const current = () => {};
const actor = { kind: 'person' as const, id: 'ada', displayName: 'Ada' };

function pair() {
  const transfer = {
    operationId: randomUUID(),
    sourceStationId: 'source',
    targetStationId: 'target',
    portableProjectId: 'portable',
    sourceLocalProjectId: 'here',
    targetLocalProjectId: 'there',
  };
  let now = 100;
  const commands: CopyCommand[] = [];
  let before: ((command: CopyCommand) => void) | undefined;
  let after: ((command: CopyCommand) => void) | undefined;
  function station(source: boolean) {
    const home = temp('room-copy-');
    const scope = {
      stationId: source ? transfer.sourceStationId : transfer.targetStationId,
      localProjectId: source
        ? transfer.sourceLocalProjectId
        : transfer.targetLocalProjectId,
      localProjectSlug: 'project',
      portableProjectId: transfer.portableProjectId,
    };
    function open() {
      const runtime = createProjectRoomRuntime(home);
      const journal = createMirrorJournal(
        home,
        scope.localProjectId,
        transfer.operationId,
      );
      return {
        rooms: runtime.store,
        journal,
        close() {
          journal.close();
          runtime.close();
        },
      };
    }
    let db = open();
    close.push(() => db.close());
    return {
      scope,
      get db() {
        return db;
      },
      restart() {
        db.close();
        db = open();
      },
      post(text: string) {
        return db.rooms.append(
          scope,
          actor,
          { intentId: randomUUID(), text },
          current,
        );
      },
      state: () => db.journal.read(),
    };
  }
  const a = station(true),
    b = station(false);
  a.db.rooms.ensureRoom(a.scope, current);
  const receiver = () => createRoomCopy({ ...b.db, transfer, now: () => now });
  const receive = (command: CopyCommand) =>
    receiver().receive(b.scope, command, current);
  const source = () =>
    createRoomCopy({
      ...a.db,
      transfer,
      now: () => now,
      async send(command, check) {
        check();
        commands.push(command);
        before?.(command);
        await receive(command);
        after?.(command);
      },
    });
  return {
    a,
    b,
    transfer,
    commands,
    receive,
    before(callback?: typeof before) {
      before = callback;
    },
    after(callback?: typeof after) {
      after = callback;
    },
    tick: () => source().tick(a.scope, current),
    standby: () => receiver().tick(b.scope, current),
    behind: () => source().behind(a.scope, current),
    move: () => source().move(a.scope, current),
    advance() {
      now += 1_000_000;
    },
  };
}

describe.skipIf(process.platform === 'win32')(
  'Project room background copies',
  () => {
    test('changes made after a lost reply get a new version and stale deliveries cannot undo them', async () => {
      const f = pair();
      await f.tick();
      f.a.post('second');
      expect(f.behind()).toBe(true);
      f.advance();
      f.after(() => {
        throw new Error('lost reply');
      });
      await expect(f.tick()).rejects.toThrow('lost reply');
      expect(f.a.state()).toMatchObject({
        phase: 'copying',
        version: 2,
        standbyVersion: 1,
        updated: 100,
      });
      expect(f.b.state()).toMatchObject({ phase: 'ready', version: 2 });
      f.a.restart();
      f.b.restart();
      f.a.post('third');
      f.after();
      await f.tick();
      const first = f.commands[0],
        second = f.commands[1],
        latest = f.commands[2];
      if (
        first.kind !== 'copy' ||
        second.kind !== 'copy' ||
        latest.kind !== 'copy'
      )
        throw new Error('Expected snapshot deliveries');
      expect(latest.version).toBe(3);
      expect(f.a.state()).toMatchObject({
        phase: 'ready',
        version: 3,
        updated: 1000100,
      });
      expect(f.behind()).toBe(false);
      await expect(f.receive(second)).rejects.toThrow();
      await expect(
        f.receive({ ...first, version: latest.version }),
      ).rejects.toThrow();
      await expect(
        f.receive({
          kind: 'activate',
          version: 2,
          digest: second.snapshot.digest,
        }),
      ).rejects.toThrow();
      await expect(
        f.receive({
          kind: 'activate',
          version: 3,
          digest: second.snapshot.digest,
        }),
      ).rejects.toThrow();
      f.advance();
      await f.standby();
      expect(f.b.db.rooms.lookupRoom(f.b.scope)).toBeNull();
      expect(
        f.b.db.rooms.readReplicaStage(f.b.scope, f.transfer, current),
      ).toBe(latest.snapshot.digest);
      expect(() => f.b.post('early')).toThrow();
    });

    test('an old acknowledgement cannot clear a more recent pending copy', async () => {
      const f = pair();
      const first = f.tick();
      // The target already staged version 1. Start a second attempt before
      // its receipt reaches the source, as a second local process could.
      expect(f.b.state()).toMatchObject({ phase: 'ready', version: 1 });
      f.a.post('later');
      f.before(() => {
        throw new Error('offline');
      });
      const second = f.tick();
      await expect(first).rejects.toMatchObject({ code: 'writer_unavailable' });
      await expect(second).rejects.toThrow('offline');
      expect(f.a.state()).toMatchObject({
        phase: 'copying',
        version: 2,
        standbyVersion: 0,
        updated: 0,
      });
      f.before();
      await f.tick();
      expect(f.a.state()).toMatchObject({ phase: 'ready', version: 2 });
      expect(f.commands[1]).toEqual(f.commands[2]);
    });

    test('a move confirms reachability and compares the final acknowledged bytes under the writer lock', async () => {
      const f = pair();
      await f.tick();
      f.before(() => {
        throw new Error('offline');
      });
      await expect(f.move()).rejects.toThrow('offline');
      expect(
        f.a.db.rooms.readReplicaSeal(f.a.scope, f.transfer, current),
      ).toBeUndefined();
      f.a.post('still here');
      f.before(() => {
        f.a.post('racing');
      });
      await expect(f.move()).rejects.toMatchObject({ code: 'conflict' });
      expect(f.behind()).toBe(true);
      expect(
        f.a.db.rooms.readReplicaSeal(f.a.scope, f.transfer, current),
      ).toBeUndefined();
      expect(f.b.db.rooms.lookupRoom(f.b.scope)).toBeNull();
      f.before();
      await f.tick();
      expect(f.b.db.rooms.lookupRoom(f.b.scope)).toBeNull();
      await f.move();
      expect(
        f.b.db.rooms.history(f.b.scope).messages.map((m) => m.text),
      ).toEqual(['still here', 'racing']);
      expect(() => f.a.post('closed')).toThrow();
    });

    test('restarts at a permanent source seal and retries only the exact activation after new target writes', async () => {
      const f = pair();
      f.a.post('original');
      await f.tick();
      const ready = f.a.state();
      if (!ready) throw new Error('Expected a confirmed copy');
      // The process stopped between the seal and the moving journal commit.
      f.a.db.rooms.sealReplica(f.a.scope, f.transfer, ready.digest, current);
      f.a.restart();
      f.after(() => {
        throw new Error('lost activation');
      });
      await expect(f.tick()).rejects.toThrow('lost activation');
      expect(f.a.state()?.phase).toBe('moving');
      expect(f.b.state()?.phase).toBe('active');
      f.b.post('after takeover');
      f.a.restart();
      f.b.restart();
      f.after();
      await f.tick();
      expect(f.commands.map((c) => c.kind)).toEqual([
        'copy',
        'activate',
        'activate',
      ]);
      expect(f.commands[1]).toEqual(f.commands[2]);
      expect(f.a.state()?.phase).toBe('moved');
      await expect(f.receive(f.commands[0])).rejects.toThrow();
      expect(
        f.b.db.rooms.history(f.b.scope).messages.map((m) => m.text),
      ).toEqual(['original', 'after takeover']);
    });

    test('unsupported files keep the source writable and prevent moving a stale copy', async () => {
      const f = pair();
      await f.tick();
      f.a.db.rooms.append(
        f.a.scope,
        actor,
        {
          intentId: randomUUID(),
          text: 'file',
          attachments: [
            {
              id: randomUUID(),
              kind: 'image',
              mimeType: 'image/png',
              size: 8,
              name: 'chart.png',
            },
          ],
        },
        current,
      );
      expect(f.behind).toThrow('files_unavailable');
      await expect(f.move()).rejects.toMatchObject({
        code: 'files_unavailable',
      });
      expect(f.a.post('local').seq).toBe(2);
      expect(f.commands).toHaveLength(1);
    });
  },
);
