import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  parseRoomAnswerFacts,
  type RoomAnswerFacts,
} from './project-room-facts.js';
import { createProjectRoomRuntime } from './project-room-store.js';

const makeTempDir = trackTempDirs();
const scope = {
  stationId: 'station-a',
  localProjectId: 'incarnation',
  portableProjectId: 'portable',
  localProjectSlug: 'project',
};
const owner = {
  id: 'human:local:operator',
  kind: 'person' as const,
  displayName: 'Mara',
};
const agent = { id: 'scout', kind: 'agent' as const, displayName: 'Scout' };
const stationId = 'station-a';
const theo = { id: 'account-theo', displayName: 'Theo', stationId };
/** The owner as a caller may name them, and as they are recorded. */
const namedOwner = { id: owner.id, displayName: owner.displayName, stationId };
const recordedOwner = { id: owner.id, stationId };
const current = () => {};
const input = (text = 'The plan.') => ({ intentId: randomUUID(), text });

describe('what a Room records about answers and channels', () => {
  let home: string;
  let room: ReturnType<typeof createProjectRoomRuntime>;
  beforeEach(() => {
    home = makeTempDir('project-room-facts-');
    room = createProjectRoomRuntime(home);
    room.store.ensureRoom(scope, current);
  });
  afterEach(() => room.close());

  const reopen = () => {
    room.close();
    room = createProjectRoomRuntime(home);
  };
  /** The file while no Station has it open. */
  const file = (change: (db: DatabaseSync) => void) => {
    room.close();
    const db = new DatabaseSync(join(home, 'security', 'project-rooms.sqlite'));
    try {
      change(db);
    } finally {
      db.close();
      room = createProjectRoomRuntime(home);
    }
  };
  /** An answer as every Station before these records published it. */
  const answered = (channelId?: string) => {
    const request = room.store.reserveRequest(
      scope,
      owner,
      { intentId: randomUUID(), text: 'Which limit?', agentId: agent.id },
      current,
      channelId,
    );
    room.store.markStarted(scope, request.requestId, current, channelId);
    const { messageId } = room.store.append(
      scope,
      agent,
      input(),
      current,
      channelId,
    );
    room.store.finishPublished(
      scope,
      request.requestId,
      messageId,
      current,
      channelId,
    );
    return { requestId: request.requestId, messageId };
  };
  const factsOf = (id: string, channelId?: string) =>
    room.store.answerFacts(scope, [id], channelId).get(id);

  it('saves an answer with its facts, and an exact retry changes neither', () => {
    const question = room.store.append(scope, owner, input('Which?'), current);
    const facts: RoomAnswerFacts = {
      requestId: randomUUID(),
      origin: {
        kind: 'asked',
        askedBy: recordedOwner,
        writtenBy: theo,
        messageId: question.messageId,
        permission: { id: randomUUID(), givenBy: recordedOwner },
      },
      agentOwner: recordedOwner,
    };
    const value = input();
    const answer = room.store.appendAnswer(scope, agent, value, facts, current);
    expect(factsOf(answer.messageId)).toEqual(facts);
    const again = room.store.appendAnswer(
      scope,
      agent,
      value,
      { origin: { kind: 'self_started', switchedOnBy: theo } },
      current,
    );
    expect(again).toEqual(answer);
    expect(factsOf(answer.messageId)).toEqual(facts);
    // The message itself is what older apps and Stations already read.
    expect(Object.keys(answer).sort()).toEqual(
      Object.keys(
        room.store.append(scope, agent, input('Plain'), current),
      ).sort(),
    );
    expect(factsOf(question.messageId)).toBeUndefined();
  });

  it('never says a person asked when the coordinator began by itself', () => {
    const answer = room.store.appendAnswer(
      scope,
      agent,
      input(),
      {
        origin: { kind: 'self_started', switchedOnBy: recordedOwner },
        agentOwner: recordedOwner,
      },
      current,
    );
    const facts = factsOf(answer.messageId)!;
    expect(facts.origin).toEqual({
      kind: 'self_started',
      switchedOnBy: recordedOwner,
    });
    expect(JSON.stringify(facts)).not.toContain('askedBy');
    expect(() =>
      parseRoomAnswerFacts({
        origin: {
          kind: 'self_started',
          switchedOnBy: recordedOwner,
          askedBy: recordedOwner,
        },
      }),
    ).toThrow();
  });

  it('stores the owner’s name in no field, and other people’s in each', () => {
    const permission = { id: randomUUID(), givenBy: namedOwner };
    // An answer with every field there is, and a post nobody asked for.
    const asked = room.store.appendAnswer(
      scope,
      agent,
      input(),
      {
        origin: {
          kind: 'asked',
          askedBy: namedOwner,
          writtenBy: namedOwner,
          permission,
        },
        agentOwner: namedOwner,
      },
      current,
    );
    const started = room.store.appendAnswer(
      scope,
      agent,
      input(),
      {
        origin: { kind: 'self_started', switchedOnBy: namedOwner },
        agentOwner: namedOwner,
      },
      current,
    );
    const others = room.store.appendAnswer(
      scope,
      agent,
      input(),
      {
        origin: {
          kind: 'asked',
          askedBy: theo,
          writtenBy: theo,
          permission: { ...permission, givenBy: theo },
        },
        agentOwner: theo,
      },
      current,
    );
    // An answer from before these records, filled in at the next start.
    const old = answered();
    reopen();
    expect(factsOf(old.messageId)).toMatchObject({
      origin: { askedBy: recordedOwner, writtenBy: recordedOwner },
    });
    file((db) => {
      const stored = db
        .prepare('SELECT answer_id,record FROM project_room_answer_facts')
        .all()
        .map((row) => [String(row.answer_id), String(row.record)] as const);
      expect(stored.map(([id]) => id).sort()).toEqual(
        [asked, started, others]
          .map(({ messageId }) => messageId)
          .concat(old.messageId)
          .sort(),
      );
      for (const [, record] of stored)
        expect(record).not.toContain(owner.displayName);
      expect(
        stored.find(([id]) => id === others.messageId)![1].split('"Theo"'),
      ).toHaveLength(5);
    });
  });

  it('refuses a person without the Station that issued the id', () => {
    const { stationId: _, ...nobody } = theo;
    expect(() =>
      room.store.appendAnswer(
        scope,
        agent,
        input(),
        {
          origin: { kind: 'asked', askedBy: nobody as never, writtenBy: theo },
        },
        current,
      ),
    ).toThrow();
    expect(room.store.history(scope).messages).toEqual([]);
  });

  it('leaves neither the answer nor its facts when saving stops halfway', () => {
    file((db) =>
      db.exec(
        `CREATE TRIGGER halfway BEFORE INSERT ON project_room_answer_facts BEGIN SELECT RAISE(ABORT,'stopped'); END`,
      ),
    );
    expect(() =>
      room.store.appendAnswer(
        scope,
        agent,
        input(),
        { origin: { kind: 'asked', askedBy: theo, writtenBy: theo } },
        current,
      ),
    ).toThrow('stopped');
    expect(room.store.history(scope).messages).toEqual([]);
  });

  it('fills in old answers and channels once, and again after an older Station wrote more', () => {
    const channel = room.store.createChannel(
      scope,
      { name: 'design' },
      current,
    );
    const first = answered();
    const second = answered(channel.channelId);
    const before = room.store.history(scope);
    // The file as an older Station left it.
    file((db) =>
      db.exec(
        'DROP TABLE project_room_answer_facts; DROP TABLE project_room_audiences',
      ),
    );
    const asker = recordedOwner;
    const filled = (requestId: string) => ({
      requestId,
      origin: { kind: 'asked', askedBy: asker, writtenBy: asker },
    });
    expect(factsOf(first.messageId)).toEqual(filled(first.requestId));
    expect(factsOf(second.messageId, channel.channelId)).toEqual(
      filled(second.requestId),
    );
    expect(room.store.history(scope)).toEqual(before);
    expect(room.store.listChannels(scope)).toHaveLength(2);

    // Going back a version: that Station ignores both tables and goes on.
    const third = answered();
    let later = '';
    file((db) => {
      const row = db
        .prepare('SELECT * FROM project_room_channels WHERE name=?')
        .get('design')!;
      later = randomUUID();
      const record = {
        ...JSON.parse(String(row.record)),
        channelId: later,
        name: 'later',
      };
      db.prepare('INSERT INTO project_room_channels VALUES (?,?,?,?)').run(
        later,
        row.scope_key,
        'later',
        JSON.stringify(record),
      );
      db.prepare(
        'INSERT INTO project_room_writers(room_id,epoch,revision) VALUES (?,0,0)',
      ).run(later);
    });
    expect(factsOf(third.messageId)).toEqual(filled(third.requestId));
    expect(
      room.store.append(scope, owner, input('Hello'), current, later).seq,
    ).toBe(1);
    file((db) => {
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(4);
      expect(
        db
          .prepare(
            "SELECT COUNT(*) n FROM project_room_audiences WHERE audience='project'",
          )
          .get()?.n,
      ).toBe(3);
    });
  });

  it('only reads when there is nothing to fill in', () => {
    answered();
    reopen();
    const other = new DatabaseSync(
      join(home, 'security', 'project-rooms.sqlite'),
    );
    try {
      // Another process holds the write lock: opening must not wait for it.
      other.exec('BEGIN IMMEDIATE');
      const started = Date.now();
      createProjectRoomRuntime(home).close();
      expect(Date.now() - started).toBeLessThan(1_000);
      other.exec('ROLLBACK');
    } finally {
      other.close();
    }
  });

  it('leaves out what it cannot read, and never withholds the message for it', () => {
    const newer = answered();
    const damaged = answered();
    const byAgent = answered();
    // Filled in at the next start, like every answer without a record.
    reopen();
    file((db) => {
      const set = db.prepare(
        'UPDATE project_room_answer_facts SET record=? WHERE answer_id=?',
      );
      set.run(
        JSON.stringify({ version: 2, facts: { of: 'later' } }),
        newer.messageId,
      );
      set.run('{', damaged.messageId);
      // Another way of asking, such as one Agent asking another for a person.
      set.run(
        JSON.stringify({
          version: 1,
          facts: { origin: { kind: 'asked_by_agent', onBehalfOf: owner } },
        }),
        byAgent.messageId,
      );
    });
    expect(factsOf(newer.messageId)).toBeUndefined();
    expect(factsOf(damaged.messageId)).toBeUndefined();
    expect(factsOf(byAgent.messageId)).toBeUndefined();
    expect(room.store.history(scope).messages).toHaveLength(3);
    // The newer record is kept as it is.
    reopen();
    file((db) =>
      expect(
        db
          .prepare(
            'SELECT record FROM project_room_answer_facts WHERE answer_id=?',
          )
          .get(newer.messageId)?.record,
      ).toContain('"version":2'),
    );
  });

  it('does not show or write a channel that is not for the whole Project', () => {
    const channel = room.store.createChannel(
      scope,
      { name: 'private' },
      current,
    );
    room.store.append(scope, owner, input('Hi'), current, channel.channelId);
    file((db) =>
      db
        .prepare('UPDATE project_room_audiences SET audience=? WHERE room_id=?')
        .run('members', channel.channelId),
    );
    expect(room.store.listChannels(scope).map(({ name }) => name)).toEqual([
      'general',
    ]);
    expect(room.store.lookupRoom(scope, channel.channelId)).toBeNull();
    expect(() =>
      room.store.append(scope, owner, input(), current, channel.channelId),
    ).toThrow('not_found');
    expect(() => room.store.history(scope, 0, 10, channel.channelId)).toThrow(
      'not_found',
    );
  });
});
