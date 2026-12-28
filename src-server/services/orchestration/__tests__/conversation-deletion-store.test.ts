import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { emptyWriteAhead } from '../../../utils/erase-rows.js';
import {
  CONVERSATION_DELETION_STEPS,
  DELETED_WITH_CONVERSATION,
  KEPT_AFTER_DELETION,
} from '../conversation-deletion-store.js';
import { EventStore } from '../event-store.js';

const makeTempDir = trackTempDirs();
const OWNER = 'human:local:operator';
const AT = '2026-12-22T10:00:00.000Z';
const ASKED = '2026-12-23T09:00:00.000Z';
const ROOT = 'claude:1788628457157';
const NEXT = `${ROOT}:session:3329a9d6-acde-4143-8421-b0b99bf6f0da`;
const SPLIT = 'claude:1788628457999';
const DIGEST = 'a'.repeat(64);
/** Found nowhere else, and in scripts the third search table splits its own way. */
const SECRETS = ['quokka-lighthouse', '青い灯台の写真', '등대지기'];

describe('deleting a chat for good', () => {
  let home: string;
  let path: string;
  let store: EventStore;

  beforeEach(() => {
    home = makeTempDir('conversation-deletion-');
    path = join(home, 'orchestration.sqlite');
    store = new EventStore(path);
  });
  afterEach(() => store.close());

  function start(threadId: string, createdAt = AT) {
    store.upsertSession({
      provider: 'claude',
      threadId,
      status: 'ready',
      createdAt,
      updatedAt: createdAt,
    } as never);
    store.appendEvent({
      eventId: `${threadId}-started-${createdAt}`,
      provider: 'claude',
      threadId,
      createdAt,
      method: 'session.started',
      sessionId: threadId,
      metadata: { userId: OWNER, agentSlug: 'claude' },
    } as never);
  }
  function prompt(threadId: string, turnId: string, text: string) {
    store.appendEvent({
      eventId: `${threadId}-${turnId}`,
      provider: 'claude',
      threadId,
      createdAt: AT,
      method: 'turn.started',
      turnId,
      prompt: text,
    } as never);
  }
  /** A chat of two Sessions, as one that was continued is. */
  function chat() {
    start(ROOT);
    prompt(ROOT, 'turn-1', `Describe the ${SECRETS[0]}`);
    store.reserveNextConversationSession({
      conversationId: ROOT,
      predecessorSessionId: ROOT,
      proposedSessionId: NEXT,
      createdAt: AT,
    });
    start(NEXT);
    prompt(NEXT, 'turn-2', `${SECRETS[1]} ${SECRETS[2]}`);
  }
  function split() {
    store.appendEvent({
      eventId: 'fork-1',
      provider: 'station',
      threadId: ROOT,
      createdAt: AT,
      method: 'conversation.forked',
      sourceConversationId: ROOT,
      targetConversationId: SPLIT,
      targetAgent: 'claude',
      forkedAt: AT,
      sourceSessionId: ROOT,
      continuation: 'replay-seed',
      contextDigest: DIGEST,
    } as never);
    start(SPLIT);
    prompt(SPLIT, 'turn-1', 'Another direction');
  }
  const notes = () => store.conversationDeletions;
  function prepare(requestedAt = ASKED) {
    notes().prepare({
      conversationId: ROOT,
      requestedAt,
      engineMayRun: false,
      sessions: [NEXT, ROOT].map((sessionId) => ({
        sessionId,
        conversationId: ROOT,
        createdAt: AT,
        provider: 'claude',
        nativeSessionId: `native-${sessionId}`,
        cwd: '/work/quiet-harbour',
      })),
    });
  }
  const removed: string[] = [];
  function remove() {
    removed.length = 0;
    store.removeConversation(notes().read(ROOT)!, (id) => removed.push(id));
  }
  const raw = <T>(work: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(path);
    try {
      return work(db);
    } finally {
      db.close();
    }
  };
  const inFiles = (word: string) =>
    readdirSync(home, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((file) => readFileSync(file).includes(word));

  test('knows the messages Station sent in a chat by their ids, also those added to a running turn', () => {
    start(ROOT);
    const event = (eventId: string, over: Record<string, unknown>) =>
      store.appendEvent({
        eventId,
        provider: 'claude',
        threadId: ROOT,
        createdAt: '2026-12-23T10:00:00.000Z',
        ...over,
      } as never);
    event('started', { method: 'turn.started', turnId: 'a', prompt: 'Go on' });
    event('added', {
      method: 'turn.started',
      turnId: 'a',
      prompt: 'And the harbour',
      inputKind: 'steer',
    });
    // Station was away for hours, and closes the turn at its next start. That
    // says nothing about who wrote in between.
    event('turn-interrupted:a', {
      method: 'turn.aborted',
      turnId: 'a',
      reason: 'interrupted',
      createdAt: '2026-12-23T18:00:00.000Z',
    });
    event('looked', {
      method: 'session.state-changed',
      sessionId: ROOT,
      to: 'ready',
    });
    expect(store.sentMessageIds(ROOT).sort()).toEqual(['a', 'added']);
  });

  test('leaves none of its words in any file', () => {
    chat();
    // The fixture holds what the delete has to remove.
    for (const word of SECRETS) expect(inFiles(word)).not.toEqual([]);
    expect(
      store.searchConversationMessages({
        query: 'quokka',
        ownerUserId: OWNER,
        limit: 5,
      }),
    ).toHaveLength(1);
    prepare();
    notes().startRemoving(ROOT);
    remove();
    raw((db) => expect(emptyWriteAhead(db)).toBe(true));
    for (const word of SECRETS) expect(inFiles(word)).toEqual([]);
    expect(removed).toEqual([NEXT, ROOT]);
    expect(store.readSessionByThread(ROOT)).toBeUndefined();
    expect(store.conversationForSession(NEXT)).toBeUndefined();
    expect(notes().read(ROOT)?.state).toBe('removed');
  });

  test('clears what the agent left for later, and what another chat was told of it', () => {
    chat();
    store.agentScheduleStore();
    raw((db) => {
      const insert = (table: string, values: Record<string, unknown>) => {
        const required = (
          db.prepare(`PRAGMA table_info("${table}")`).all() as {
            name: string;
            type: string;
            notnull: number;
            dflt_value: unknown;
          }[]
        ).filter(
          ({ name, notnull, dflt_value }) =>
            notnull && dflt_value === null && !(name in values),
        );
        const row = {
          ...Object.fromEntries(
            required.map(({ name, type }) => [
              name,
              type.toUpperCase() === 'INTEGER' ? 0 : 'x',
            ]),
          ),
          ...values,
        };
        db.prepare(
          `INSERT INTO ${table} (${Object.keys(row).join(', ')})
           VALUES (${Object.keys(row)
             .map(() => '?')
             .join(', ')})`,
        ).run(...(Object.values(row) as string[]));
      };
      insert('agent_wake_ups', {
        id: 'wake-1',
        conversation_id: ROOT,
        session_id: NEXT,
        note: SECRETS[0],
        state: 'pending',
      });
      insert('orchestration_work_claims', {
        claim_id: 'claim-1',
        session_id: NEXT,
        scope_kind: 'global',
        paths_json: '[]',
        note: SECRETS[0],
      });
    });
    const left = () =>
      raw(
        (db) =>
          Number(db.prepare('SELECT COUNT(*) n FROM agent_wake_ups').get()?.n) +
          Number(
            db.prepare('SELECT COUNT(*) n FROM orchestration_work_claims').get()
              ?.n,
          ),
      );
    expect(left()).toBe(2);
    prepare();
    notes().startRemoving(ROOT);
    remove();
    expect(left()).toBe(0);
  });

  test('a chat split from it keeps its origin and can still be opened', () => {
    chat();
    split();
    const before = store.readConversationForkProvenance(SPLIT).forkedFrom;
    expect(before?.sourceConversationId).toBe(ROOT);
    expect(store.nativeForkStoredReadDisposition(SPLIT, 'fork-1', DIGEST)).toBe(
      'replay',
    );
    prepare();
    notes().startRemoving(ROOT);
    remove();
    expect(store.readConversationForkProvenance(SPLIT).forkedFrom).toEqual(
      before,
    );
    expect(store.nativeForkStoredReadDisposition(SPLIT, 'fork-1', DIGEST)).toBe(
      'replay',
    );
    // The same id with another content is still refused.
    expect(
      store.nativeForkStoredReadDisposition(SPLIT, 'fork-1', 'b'.repeat(64)),
    ).toBe('unavailable');
    expect(
      store.searchConversationMessages({
        query: 'direction',
        ownerUserId: OWNER,
        limit: 5,
      }),
    ).toHaveLength(1);
  });

  test('removes nothing when a split’s origin cannot be kept', () => {
    chat();
    split();
    raw((db) =>
      db
        .prepare(
          "UPDATE orchestration_events SET payload = json_remove(payload, '$.targetConversationId') WHERE id = 'fork-1'",
        )
        .run(),
    );
    prepare();
    expect(() => notes().startRemoving(ROOT)).toThrow('no readable origin');
    expect(notes().read(ROOT)?.state).toBe('prepared');
    expect(store.readSessionByThread(ROOT)).toBeDefined();
    expect(store.listEvents(NEXT).length).toBeGreaterThan(0);
  });

  test('a long chat goes a few rows at a time, so that others get their turn, and nothing else goes', async () => {
    chat();
    for (let index = 0; index < 300; index++)
      prompt(ROOT, `long-${index}`, `${SECRETS[0]} ${'again '.repeat(400)}`);
    start('claude:other');
    prompt('claude:other', 'turn-1', 'Another chat');
    prepare();
    notes().startRemoving(ROOT);
    let turns = 0;
    const others = setInterval(() => {
      turns++;
      // Everybody else can still write.
      prompt('claude:other', `meanwhile-${turns}`, 'And it goes on');
    }, 1);
    try {
      await store.removeConversationInSlices(notes().read(ROOT)!);
    } finally {
      clearInterval(others);
    }
    expect(turns).toBeGreaterThan(3);
    expect(store.listEvents(ROOT)).toEqual([]);
    // The chat is not called gone before the rest is.
    expect(notes().read(ROOT)?.state).toBe('removing');
    // Again, as after a stop: nothing left to do, and no error.
    await store.removeConversationInSlices(notes().read(ROOT)!);
    remove();
    raw((db) => expect(emptyWriteAhead(db)).toBe(true));
    for (const word of SECRETS) expect(inFiles(word)).toEqual([]);
    expect(store.listEvents('claude:other')).toHaveLength(2 + turns);
    expect(
      store.searchConversationMessages({
        query: 'goes',
        ownerUserId: OWNER,
        limit: 500,
      }).length,
    ).toBeGreaterThan(0);
  });

  describe('an older chat, which is in the archive', () => {
    const OLD = '2025-01-01T00:00:00.000Z';
    const later = Date.parse('2026-12-01T00:00:00.000Z');
    const archiveFile = () => `${path}.archive.sqlite`;
    const count = (sql: string) =>
      raw((db) => Number(db.prepare(sql).get()?.n));

    /** One that ended long ago, with as many turns as asked for. */
    function old(threadId: string, turns: number) {
      start(threadId, OLD);
      for (let index = 0; index < turns; index++) {
        store.appendEvent({
          eventId: `${threadId}-turn-${index}`,
          provider: 'claude',
          threadId,
          createdAt: OLD,
          method: 'turn.started',
          turnId: `turn-${index}`,
          prompt: `${SECRETS[0]} ${'again '.repeat(400)}`,
        } as never);
        store.appendEvent({
          eventId: `${threadId}-done-${index}`,
          provider: 'claude',
          threadId,
          createdAt: OLD,
          method: 'turn.completed',
          turnId: `turn-${index}`,
          outputText: 'Done',
        } as never);
      }
    }
    function archive() {
      raw((db) =>
        db.exec(`UPDATE orchestration_events SET observed_at = '${OLD}'`),
      );
      return store
        .runConversationRetention({
          days: 30,
          now: later,
          runtimeBlocked: () => false,
        })
        .moved.map(({ conversationId }) => conversationId);
    }
    const prepareOld = () =>
      notes().prepare({
        conversationId: ROOT,
        requestedAt: ASKED,
        engineMayRun: false,
        sessions: [{ sessionId: ROOT, conversationId: ROOT, createdAt: OLD }],
      });

    test('goes a few rows at a time and is never brought back first', async () => {
      old(ROOT, 150);
      old('claude:other', 1);
      expect(archive().sort()).toEqual([ROOT, 'claude:other'].sort());
      expect(inFiles(SECRETS[0]!)).toContain(archiveFile());
      // Whatever would bring an archived chat back writes its events here.
      raw((db) =>
        db.exec(`CREATE TRIGGER nothing_returns BEFORE INSERT ON orchestration_events
          WHEN NEW.thread_id = '${ROOT}'
          BEGIN SELECT RAISE(ABORT, 'It was brought back'); END`),
      );
      prepareOld();
      notes().startRemoving(ROOT);
      expect(notes().read(ROOT)?.wasArchived).toBe(true);
      let turns = 0;
      const others = setInterval(() => turns++, 1);
      try {
        await store.removeConversationInSlices(notes().read(ROOT)!);
        store.removeConversation(notes().read(ROOT)!, () => {}, true);
        const before = turns;
        // The archive's own file is cleared in pieces too. As small as they
        // get, so that it does not depend on how fast this computer is.
        const { retention } = store as unknown as {
          retention: {
            clearCopies(threadId: string, pieceMs: number): Promise<void>;
          };
        };
        const clear = retention.clearCopies.bind(retention);
        const pieces = vi
          .spyOn(retention, 'clearCopies')
          .mockImplementation((threadId) => clear(threadId, 0));
        await store.clearArchivedCopies(notes().read(ROOT)!);
        pieces.mockRestore();
        expect(turns).toBeGreaterThan(before);
      } finally {
        clearInterval(others);
      }
      expect(store.readSessionByThread(ROOT)).toBeUndefined();
      expect(
        count(
          `SELECT COUNT(*) n FROM orchestration_archived_ids WHERE thread_id = '${ROOT}'`,
        ),
      ).toBe(0);
      for (const table of [
        'orchestration_message_search_projection',
        'orchestration_message_search_projection_v3',
      ])
        expect(
          count(
            `SELECT COUNT(*) n FROM ${table} WHERE event_id LIKE '${ROOT}%'`,
          ),
          table,
        ).toBe(0);
      // Its words are gone everywhere; the other old chat still has its own.
      const cold = new DatabaseSync(archiveFile());
      try {
        expect(
          cold
            .prepare('SELECT DISTINCT thread_id FROM orchestration_events')
            .all(),
        ).toEqual([{ thread_id: 'claude:other' }]);
      } finally {
        cold.close();
      }
      expect(store.listEvents('claude:other')).toHaveLength(3);
      // Again, as after a stop: nothing left to do, and no error.
      await store.clearArchivedCopies(notes().read(ROOT)!);
    });

    test('goes completely, also without the pieces, as at a start after a stop', async () => {
      old(ROOT, 3);
      archive();
      prepareOld();
      notes().startRemoving(ROOT);
      store.close();
      store = new EventStore(path);
      store.removeConversation(notes().read(ROOT)!, () => {});
      await store.clearArchivedCopies(notes().read(ROOT)!);
      raw((db) => expect(emptyWriteAhead(db)).toBe(true));
      expect(inFiles(SECRETS[0]!)).toEqual([]);
    });

    test('leaves its origin to a chat that was split from it', () => {
      old(ROOT, 1);
      store.appendEvent({
        eventId: 'fork-1',
        provider: 'station',
        threadId: ROOT,
        createdAt: OLD,
        method: 'conversation.forked',
        sourceConversationId: ROOT,
        targetConversationId: SPLIT,
        targetAgent: 'claude',
        forkedAt: OLD,
        sourceSessionId: ROOT,
        continuation: 'replay-seed',
        contextDigest: DIGEST,
      } as never);
      start(SPLIT);
      expect(archive()).toEqual([ROOT]);
      prepareOld();
      notes().startRemoving(ROOT);
      store.removeConversation(notes().read(ROOT)!, () => {});
      expect(
        store.readConversationForkProvenance(SPLIT).forkedFrom
          ?.sourceConversationId,
      ).toBe(ROOT);
    });

    test('in an archive that is damaged is not called gone, and holds no other chat back', async () => {
      old(ROOT, 1);
      expect(archive()).toEqual([ROOT]);
      prompt(NEXT, 'turn-1', 'Never archived');
      start(NEXT);
      const other = {
        conversationId: NEXT,
        requestedAt: ASKED,
        engineMayRun: false,
        sessions: [{ sessionId: NEXT, conversationId: NEXT, createdAt: AT }],
      };
      prepareOld();
      notes().startRemoving(ROOT);
      notes().prepare(other);
      notes().startRemoving(NEXT);
      writeFileSync(archiveFile(), 'This is no database. '.repeat(400));
      for (const id of [ROOT, NEXT])
        store.removeConversation(notes().read(id)!, () => {});
      await expect(
        store.clearArchivedCopies(notes().read(NEXT)!),
      ).resolves.toBeUndefined();
      await expect(
        store.clearArchivedCopies(notes().read(ROOT)!),
      ).rejects.toThrow();
    });
  });

  test('goes on after Station stopped between two of its parts', () => {
    chat();
    prepare();
    notes().startRemoving(ROOT);
    store.deleteThread(NEXT);
    store.close();
    store = new EventStore(path);
    expect(notes().unfinished()).toEqual([
      { conversationId: ROOT, state: 'removing' },
    ]);
    store.removeConversation(notes().read(ROOT)!, () => {});
    expect(store.readSessionByThread(ROOT)).toBeUndefined();
    expect(notes().read(ROOT)?.state).toBe('removed');
  });

  test('a note that removed nothing yet is dropped, never finished', () => {
    chat();
    prepare();
    notes().rememberPaused(ROOT, ['daily-digest']);
    store.close();
    store = new EventStore(path);
    expect(notes().unfinished()).toHaveLength(1);
    expect(notes().read(ROOT)).toMatchObject({
      state: 'prepared',
      pausedAutomationIds: ['daily-digest'],
    });
    expect(notes().isDeleted(ROOT)).toBe(false);
    for (const id of [ROOT, NEXT])
      expect(notes().isBeingDeleted(id)).toBe(true);
    expect(() => remove()).toThrow('has not started');
    notes().giveUp(ROOT);
    expect(notes().isBeingDeleted(ROOT)).toBe(false);
    expect(notes().unfinished()).toEqual([]);
  });

  test('nothing writes into a deleted chat again, not even a split being made of it', () => {
    chat();
    prepare();
    // While it is only prepared, the chat goes on as before.
    prompt(ROOT, 'turn-3', 'One more');
    notes().startRemoving(ROOT);
    remove();
    expect(() => prompt(ROOT, 'turn-4', SECRETS[0]!)).toThrow();
    expect(() => split()).toThrow();
    expect(store.listEvents(ROOT)).toEqual([]);
    // Every other chat still takes its events.
    start(SPLIT);
    prompt(SPLIT, 'turn-1', 'Another direction');
    expect(store.listEvents(SPLIT)).toHaveLength(2);
  });

  test('a chat whose subagent is being deleted by somebody else is refused as a whole', () => {
    chat();
    notes().prepare({
      conversationId: NEXT,
      requestedAt: ASKED,
      engineMayRun: false,
      sessions: [{ sessionId: NEXT, conversationId: NEXT }],
    });
    expect(() => prepare()).toThrow('already being deleted');
    expect(notes().read(ROOT)).toBeUndefined();
    expect(notes().isBeingDeleted(ROOT)).toBe(false);
  });

  // Neither table names the chat in a column of its own.
  test('the summary that was written of it goes, and so does what waits for work it handed off', () => {
    chat();
    const compaction = store.contextCompactionStore();
    for (const [conversationId, text] of [
      [ROOT, `A chat about the ${SECRETS[0]}`],
      ['claude:other', 'Another chat'],
    ] as const)
      compaction.reserve({
        mode: 'manual',
        operationId: `op-${conversationId}`,
        sourceKey: `source-${conversationId}`,
        requestDigest: DIGEST,
        actorId: OWNER,
        observation: { conversationId } as never,
        state: 'consumed',
        seed: { kind: 'summary', text } as never,
        attempts: 1,
        nextEligibleAt: 0,
      });
    store.peerDelegationAttemptStore();
    store.delegationResultStore();
    raw((db) => {
      const attempt = db.prepare(`INSERT INTO peer_delegation_attempts
        (attempt_id, user_id, parent_id, client_turn_id, environment_id,
         grant_binding, intent_digest, created_at, checked_at)
        VALUES (?, ?, ?, 'turn', 'office', 'grant', ?, 1, 1)`);
      const owner = db.prepare(`INSERT INTO delegation_result_owners
        (child_conversation_id, task_id, parent_conversation_id, owner_user_id,
         owner_attribution, armed_at, last_activity_at)
        VALUES (?, ?, ?, ?, 'verified-bound', 1, 1)`);
      const watch =
        db.prepare(`INSERT INTO delegation_result_pull_request_watches
        (watch_id, pr_key, identity_json) VALUES (?, 'pr', '{}')`);
      for (const [parent, child] of [
        [ROOT, 'handed-off'],
        ['claude:other', 'theirs'],
      ] as const) {
        attempt.run(`attempt-${child}`, OWNER, parent, DIGEST);
        owner.run(child, `task:${child}`, parent, OWNER);
        watch.run(child);
      }
    });
    prepare();
    notes().startRemoving(ROOT);
    remove();
    expect(compaction.read(`op-${ROOT}`)).toBeUndefined();
    expect(compaction.read('op-claude:other')?.seed?.text).toBe('Another chat');
    const left = (table: string, column: string) =>
      raw((db) => db.prepare(`SELECT ${column} AS id FROM ${table}`).all()).map(
        (row) => (row as { id: string }).id,
      );
    expect(left('peer_delegation_attempts', 'attempt_id')).toEqual([
      'attempt-theirs',
    ]);
    for (const [table, column] of [
      ['delegation_result_owners', 'child_conversation_id'],
      ['delegation_result_pull_request_watches', 'watch_id'],
    ] as const)
      expect(left(table, column), table).toEqual(['theirs']);
  });

  test('another chat that took the id meanwhile is left alone', async () => {
    chat();
    prepare();
    notes().startRemoving(ROOT);
    // Stopped right before the note was finished: while the chat's Sessions are
    // still listed, the store refuses another chat under one of their ids.
    store.deleteThread(NEXT);
    store.deleteThread(ROOT);
    store.deleteConversationLineageRows([NEXT, ROOT]);
    const later = '2026-12-23T09:30:00.000Z';
    start(ROOT, later);
    const claims = () =>
      raw((db) =>
        db.prepare('SELECT claim_id FROM orchestration_work_claims').all(),
      );
    raw((db) =>
      db
        .prepare(
          `INSERT INTO orchestration_work_claims (claim_id, session_id,
             conversation_id, scope_kind, paths_json, claimed_at, renewed_at, expires_at)
           VALUES ('theirs', ?, ?, 'global', '[]', ?, ?, ?)`,
        )
        .run(ROOT, ROOT, later, later, later),
    );
    await store.removeConversationInSlices(notes().read(ROOT)!);
    remove();
    expect(removed).toEqual([NEXT]);
    expect(store.readSessionByThread(ROOT)?.createdAt).toBe(later);
    expect(store.listEvents(ROOT)).toHaveLength(1);
    // Neither its other rows go, nor is it called deleted.
    expect(claims()).toHaveLength(1);
    expect(notes().isDeleted(ROOT)).toBe(false);
    expect(notes().isDeleted(NEXT)).toBe(true);
  });

  test('remembers the chat by every id it had, and says so until the end', () => {
    chat();
    prepare();
    notes().startRemoving(ROOT);
    remove();
    for (const id of [ROOT, NEXT]) {
      expect(notes().isDeleted(id)).toBe(true);
      expect(notes().conversationOf(id)).toBe(ROOT);
    }
    expect(notes().conversationOf(SPLIT)).toBeUndefined();
    expect(notes().isDeleted(SPLIT)).toBe(false);
    expect(notes().isDeletedNativeSession('claude', `native-${NEXT}`)).toBe(
      true,
    );
    expect(notes().isDeletedNativeSession('codex', `native-${NEXT}`)).toBe(
      false,
    );
    for (const step of CONVERSATION_DELETION_STEPS) {
      expect(notes().read(ROOT)?.state).toBe('removed');
      notes().finishStep(ROOT, step);
      // Repeating a step changes nothing.
      notes().finishStep(ROOT, step);
    }
    expect(notes().read(ROOT)).toMatchObject({
      state: 'complete',
      stepsLeft: [],
    });
    expect(notes().unfinished()).toEqual([]);
    expect(() => prepare()).toThrow('already deleted');
    notes().giveUp(ROOT);
    expect(notes().isDeleted(ROOT)).toBe(true);
  });

  function attach(threadId: string, text: string) {
    const bytes = Buffer.from(text);
    store.appendEvent({
      eventId: `${threadId}-${text}`,
      provider: 'claude',
      threadId,
      createdAt: AT,
      method: 'turn.started',
      turnId: `turn-${text}`,
      prompt: 'See the picture',
      attachments: [
        {
          kind: 'image',
          name: 'picture.png',
          mimeType: 'image/png',
          size: bytes.length,
          dataUrl: `data:image/png;base64,${bytes.toString('base64')}`,
        },
      ],
    } as never);
  }

  test('a file left by a stop right after the rows went is still deleted, one another chat uses is not', () => {
    chat();
    start(SPLIT);
    attach(ROOT, 'only-here');
    attach(ROOT, 'in-both');
    attach(SPLIT, 'in-both');
    const [file] = inFiles('only-here').filter((path) =>
      /[0-9a-f]{64}$/.test(path),
    );
    prepare();
    notes().startRemoving(ROOT);
    remove();
    expect(notes().read(ROOT)?.attachmentRefs).toHaveLength(2);
    // As if Station had stopped before it deleted the file.
    mkdirSync(dirname(file!), { recursive: true });
    writeFileSync(file!, 'only-here');
    const clear = () =>
      store.removeUnusedFilesOf(notes().read(ROOT)!.attachmentRefs);
    expect(clear()).toBe(true);
    expect(clear()).toBe(true);
    raw((db) => expect(emptyWriteAhead(db)).toBe(true));
    expect(inFiles('only-here')).toEqual([]);
    expect(
      inFiles('in-both').filter((path) => /[0-9a-f]{64}$/.test(path)),
    ).toHaveLength(1);
  });

  test('takes pictures of a tool and files of a waiting message, and leaves one another chat waits to send', () => {
    // A picture by its first bytes, which is what makes one count as an image.
    const picture = Buffer.concat([
      Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
      Buffer.from('from-a-tool'),
    ]);
    chat();
    start(SPLIT);
    store.appendEvent({
      eventId: 'tool-1',
      provider: 'claude',
      threadId: NEXT,
      createdAt: AT,
      method: 'tool.completed',
      turnId: 'turn-2',
      itemId: 'tool-1',
      toolCallId: 'tool-1',
      toolName: 'screenshot',
      status: 'success',
      attachments: [
        {
          kind: 'image',
          name: 'picture.png',
          mimeType: 'image/png',
          size: picture.length,
          dataUrl: `data:image/png;base64,${picture.toString('base64')}`,
        },
      ],
    } as never);
    const wait = (conversationId: string, text: string) => {
      const bytes = Buffer.from(text);
      expect(
        store.threadInboxStore().submit({
          conversationId,
          clientTurnId: `${conversationId}-${text}`,
          payload: {
            message: 'Look at this next',
            actor: { userId: OWNER },
            attachments: [
              {
                kind: 'file',
                name: 'notes.txt',
                mimeType: 'text/plain',
                size: bytes.length,
                blobRef: store.storeQueuedAttachmentBlob(bytes)!,
              },
            ],
          },
          now: 1,
        } as never).kind,
      ).toBe('accepted');
    };
    wait(ROOT, 'waits-only-here');
    attach(ROOT, 'sent-here-waits-there');
    wait(SPLIT, 'sent-here-waits-there');
    const kept = (word: string) =>
      inFiles(word).filter((path) => /[0-9a-f]{64}$/.test(path)).length;
    for (const word of [
      'from-a-tool',
      'waits-only-here',
      'sent-here-waits-there',
    ])
      expect(kept(word), word).toBe(1);
    prepare();
    notes().startRemoving(ROOT, store.waitingFilesOf(ROOT));
    expect(notes().read(ROOT)?.attachmentRefs).toHaveLength(3);
    remove();
    expect(store.removeUnusedFilesOf(notes().read(ROOT)!.attachmentRefs)).toBe(
      true,
    );
    expect(kept('from-a-tool')).toBe(0);
    expect(kept('waits-only-here')).toBe(0);
    expect(kept('sent-here-waits-there')).toBe(1);
    // The last one that needs it takes it along.
    store.deleteThread(SPLIT);
    expect(kept('sent-here-waits-there')).toBe(0);
  });

  test('keeps the folder and the files’ hashes only as long as they are needed', () => {
    chat();
    attach(ROOT, 'only-here');
    prepare();
    notes().startRemoving(ROOT);
    remove();
    const folders = () =>
      notes()
        .read(ROOT)
        ?.sessions.flatMap(({ cwd }) => cwd ?? []);
    notes().finishStep(ROOT, 'attachments');
    expect(notes().read(ROOT)?.attachmentRefs).toEqual([]);
    expect(folders()).toHaveLength(2);
    notes().finishStep(ROOT, 'engine-copy');
    expect(folders()).toEqual([]);
  });

  test('the note holds none of the chat’s words', () => {
    chat();
    store.setConversationName(ROOT, SECRETS[0]!);
    split();
    prepare();
    notes().startRemoving(ROOT);
    const kept = raw((db) =>
      [
        'conversation_deletions',
        'conversation_deletion_sessions',
        'conversation_fork_origins',
      ].map((table) =>
        JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()),
      ),
    ).join('\n');
    expect(kept).toContain(ROOT);
    for (const word of SECRETS) expect(kept).not.toContain(word);
  });
});

/** Cleared by `EventStore.deleteThread` or `deleteConversationLineageRows`. */
const CLEARED_BY_THE_EVENT_STORE = new Set([
  // In the archive's own file.
  'archive_threads',
  'coordinator_designations',
  'coordinator_picture',
  // The messages that wait, by `ThreadInboxStore.forget`.
  'monument_inbox_entries',
  'monument_meta',
  'orchestration_archived_ids',
  'orchestration_attachment_quota',
  'orchestration_attachment_refs',
  'orchestration_cancellation_fences',
  'orchestration_cascade_stop_custody',
  'orchestration_cascade_stop_intents',
  'orchestration_cascade_stop_results',
  'orchestration_child_steer_instructions',
  'orchestration_child_steer_keys',
  'orchestration_command_receipts',
  'orchestration_console_delivery_progress',
  'orchestration_context_seed_witnesses',
  'orchestration_coordinator_tools_restarts',
  'orchestration_conversation_context_boundaries',
  'orchestration_conversation_handoffs',
  'orchestration_conversation_history',
  'orchestration_conversation_history_quarantine',
  'orchestration_conversation_names',
  'orchestration_conversation_sessions',
  'orchestration_conversation_start_context',
  'orchestration_event_content',
  'orchestration_events',
  'orchestration_handoff_withdrawals',
  'orchestration_html_reply_pages',
  'orchestration_message_search',
  'orchestration_message_search_v2',
  'orchestration_message_search_v3',
  'orchestration_ownership_starts',
  'orchestration_prepared_turns',
  'orchestration_recovery_intents',
  'orchestration_request_state',
  'orchestration_retention',
  'orchestration_session_ownership',
  // By a trigger on its event's delete.
  'orchestration_session_parent_mentions',
  'orchestration_session_projection_facts',
  'orchestration_turn_boundaries',
  // By the thread's key.
  'orchestration_turn_dedup',
  'orchestration_turn_dedup_delete_permits',
  'orchestration_turn_dedup_expired',
  'orchestration_turn_provenance',
  'provider_session_state',
  'session_control_request_keys',
  'skill_experience_snapshots',
]);
const because = (reason: string, tables: readonly string[]) =>
  Object.fromEntries(tables.map((table) => [table, reason]));
/** Tables without a row about one chat, or without its words, each with why. */
const SAYS_NOTHING_OF_A_CHAT: Readonly<Record<string, string>> = {
  ...because('no words, and nothing that names a chat by itself', [
    'agent_job_proposal_claims',
    'agent_job_proposal_results',
    'automation_rule_session_starts_since',
    'coordinator_retries',
    'native_invocation_runs',
    'orchestration_conversation_history_upgrade',
    'orchestration_cursor_keys',
    'orchestration_event_store_backfill_progress',
    'orchestration_event_store_backfills',
    'orchestration_message_search_acp_backfill',
    'orchestration_message_search_backfill',
    'orchestration_message_search_backfill_v3',
    'orchestration_message_search_reply_backfill',
    'orchestration_runner_policy',
    'orchestration_stream_epoch',
    'orchestration_stream_identity',
    'orchestration_usage_export_state',
    'orchestration_usage_projection_checkpoint',
    'shared_compute_generations',
    'station_schema_upgrades',
    'station_session_inventory',
    'usage_limit_resume_choices',
  ]),
  ...because('a cursor over all chats', [
    'orchestration_conversation_project_progress',
    'orchestration_thread_content_migration',
  ]),
  ...because('a split nobody can make', [
    'orchestration_conversation_native_fork_effect',
  ]),
  ...because('a count only; its items name the chats', [
    'copied_chat_deletions',
  ]),
  ...because('event ids only', [
    'orchestration_declared_output_handle_uses',
    'orchestration_message_search_projection',
    'orchestration_message_search_projection_v3',
  ]),
  ...because('the engine’s sign-in', [
    'credential_profile_applications',
    'credential_profile_connection_locks',
  ]),
  ...because('Station’s own events, plugins and packages', [
    'operational_event_consumer_gaps',
    'operational_event_consumer_scopes',
    'operational_event_consumer_types',
    'operational_event_consumers',
    'operational_event_deliveries',
    'operational_event_delivery_receipts',
    'operational_event_identities',
    'operational_event_scopes',
    'operational_events',
    'package_mcp_admission_journal',
    'package_mcp_generation_history',
    'package_mcp_settled_effects',
    'package_plugin_activation_plans',
    'package_plugin_trust_migration',
    'registry_trust_policy_decisions',
  ]),
  ...because('the Task’s record, which stays', [
    'flow_peer_assignments',
    'project_supervision_intents',
    'project_supervision_wakes',
    'project_task_room_activations',
    'project_task_room_agent_lifecycle_outbox',
    'project_task_room_live_recovery',
    'project_task_room_replica_files',
    'project_task_room_replica_receipts',
    'project_task_room_revision_evidence_heads',
    'project_task_room_revision_publication_outbox',
    'project_task_room_save_revisions_pending',
    'project_task_room_seal_state',
    'project_task_room_source_seals',
    'project_task_room_working_batches',
    'project_task_room_working_revisions',
    'project_task_room_working_states',
    'recorded_change_names',
    'recorded_histories_going',
    'recorded_people',
    'recorded_plans_given',
    'revision_evidence_receipts',
    'task_brief_answers',
    'task_learning_dismissals',
    'task_learning_promotions',
    'task_question_wake_acknowledgements',
    'task_question_wake_retries',
    'task_record_automation_marks',
    'task_record_versions',
    'task_summary_revisions',
    'task_write_back_attempts',
    'task_write_back_outcomes',
  ]),
  ...because('a Project’s move to another Station', [
    'home_transfer_room_bindings',
    'planned_home_admissions',
    'planned_home_control_sessions',
    'planned_home_owners',
    'planned_home_transfers',
  ]),
};

const SEARCH_PARTS = /_(config|content|data|docsize|idx)$/;

// A table may name a chat under any column, or inside a record, so none is
// judged by its columns: each is decided by hand, once.
test('every table of the chat database is decided: cleared, kept or not about a chat', () => {
  const path = join(
    makeTempDir('conversation-tables-'),
    'orchestration.sqlite',
  );
  const store = new EventStore(path);
  // These create their tables when they are first asked for.
  store.agentScheduleStore();
  store.automationProposalStore();
  store.contextCompactionStore();
  store.coordinatorStore();
  store.delegationResultStore();
  store.htmlReplyPages();
  store.peerDelegationAttemptStore();
  store.projectSupervisionStore();
  store.sessionControlRequestKeys();
  store.taskMemoryStore();
  store.taskReviewStore();
  store.taskWriteBackStore();
  store.threadInboxStore();
  store.usageLimitResumeChoices();
  store.worktreeOutputSettlementStore();
  store.close();
  const db = new DatabaseSync(path, { readOnly: true });
  let tables: Set<string>;
  try {
    tables = new Set(
      db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .all()
        .map(({ name }) => String(name)),
    );
  } finally {
    db.close();
  }
  expect(tables.size).toBeGreaterThan(100);
  // And any that a store of this folder would create and is not named above.
  const folder = join(import.meta.dirname, '..');
  for (const file of readdirSync(folder).filter((name) => name.endsWith('.ts')))
    for (const [, name] of readFileSync(join(folder, file), 'utf8').matchAll(
      /CREATE TABLE IF NOT EXISTS ([a-z_]+)\s*\(/g,
    ))
      if (name) tables.add(name);
  const decided = new Set([
    ...CLEARED_BY_THE_EVENT_STORE,
    ...DELETED_WITH_CONVERSATION.map(({ table }) => table),
    ...Object.keys(KEPT_AFTER_DELETION),
    ...Object.keys(SAYS_NOTHING_OF_A_CHAT),
  ]);
  const undecided = [...tables].filter(
    (table) =>
      !decided.has(table) && !decided.has(table.replace(SEARCH_PARTS, '')),
  );
  expect(undecided.sort()).toEqual([]);
});
