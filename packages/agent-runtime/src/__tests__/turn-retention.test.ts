import { constants, DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { auditSqliteAgentJournal } from '../index.js';
import { forgetSqliteAgentConversations } from '../internal.js';
import { turnFixture } from './turn-fixture.js';
import {
  retentionBacklog,
  seedRetentionBacklog,
} from './turn-retention-fixture.js';

it('batched retention setup writes the same agent rows as individually committed commands', async () => {
  const ordinary = await turnFixture();
  const batched = await turnFixture();
  const commits = (f: Awaited<ReturnType<typeof turnFixture>>) => {
    let count = 0;
    f.database.setAuthorizer((action, operation) => {
      if (action === constants.SQLITE_TRANSACTION && operation === 'COMMIT')
        count++;
      return constants.SQLITE_OK;
    });
    return () => count;
  };
  const ordinaryCommits = commits(ordinary);
  const batchedCommits = commits(batched);
  try {
    await seedRetentionBacklog(ordinary, 3, 2, false);
    await seedRetentionBacklog(batched, 3, 2);
    const snapshot = (f: Awaited<ReturnType<typeof turnFixture>>) => {
      const rows: Record<string, string[]> = {};
      for (const { name } of f.database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'agent_steps_*' ORDER BY name",
        )
        .all()) {
        const table = String(name);
        rows[table] = f.database
          .prepare(`SELECT * FROM ${table}`)
          .all()
          .map((row) => {
            // Affinity values are opaque generated UUIDs; their conversation identity is stable.
            const record =
              table === 'agent_steps_affinity'
                ? {
                    ...row,
                    provider_session_id: `${row.scope}:${row.conversation}`,
                  }
                : row;
            return JSON.stringify(record);
          })
          .sort();
      }
      return rows;
    };
    expect(snapshot(batched)).toEqual(snapshot(ordinary));
    expect(batchedCommits()).toBeLessThan(ordinaryCommits());
  } finally {
    await batched.close();
    await ordinary.close();
  }
});

it('retention bounds synchronous open and settle work excluding COMMIT while draining 10 terminal turns with 80 effects each', async () => {
  await retentionBacklog(10, 80);
});

it('settlement leaves small WAL writes durable without foreground checkpoints', async () => {
  const f = await turnFixture();
  try {
    f.database.exec(
      'PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint=1',
    );
    await f.lease.run(async () => {});
    expect(
      f.database.prepare('PRAGMA wal_autocheckpoint').get()?.wal_autocheckpoint,
    ).toBe(1);
    const wal = f.database.prepare('PRAGMA wal_checkpoint(NOOP)').get();
    expect(Number(wal?.log)).toBeGreaterThan(0);
    expect(wal?.checkpointed).toBe(0);
    const reader = new DatabaseSync(f.database.location()!, { readOnly: true });
    try {
      expect(
        reader.prepare('SELECT state FROM agent_steps_terminal').get()?.state,
      ).toBe('completed');
      expect(
        reader.prepare('PRAGMA integrity_check').get()?.integrity_check,
      ).toBe('ok');
    } finally {
      reader.close();
    }
    await setImmediate();
    const idle = f.database.prepare('PRAGMA wal_checkpoint(NOOP)').get();
    expect(idle?.checkpointed).toBe(0);
    expect(f.database.prepare('PRAGMA synchronous').get()?.synchronous).toBe(2);
  } finally {
    await f.close();
  }
});

it('a failed settlement commit rolls back terminal state and restores the host checkpoint policy', async () => {
  const f = await turnFixture();
  const execute = f.database.exec.bind(f.database);
  try {
    execute('PRAGMA wal_autocheckpoint=17');
    const failure = vi.spyOn(f.database, 'exec').mockImplementation((sql) => {
      if (
        sql === 'COMMIT' &&
        f.database.prepare('SELECT 1 FROM agent_steps_terminal').get()
      )
        throw new Error('injected settle commit failure');
      execute(sql);
    });
    try {
      await expect(f.lease.run(async () => {})).rejects.toThrow(
        'injected settle commit failure',
      );
    } finally {
      failure.mockRestore();
    }
    expect(f.database.isTransaction).toBe(false);
    expect(
      f.database.prepare('SELECT count(*) AS n FROM agent_steps_terminal').get()
        ?.n,
    ).toBe(0);
    expect(
      f.database.prepare('PRAGMA wal_autocheckpoint').get()?.wal_autocheckpoint,
    ).toBe(17);
    const recovered = await f.recover();
    await recovered.run(async () => {});
    expect(
      f.database.prepare('SELECT state FROM agent_steps_terminal').get()?.state,
    ).toBe('completed');
  } finally {
    await f.close();
  }
});

it('a pinned WAL reader refuses more growth until checkpointing can resume', async () => {
  const f = await turnFixture();
  let reader: DatabaseSync | undefined;
  try {
    f.database.exec(
      'PRAGMA wal_autocheckpoint=0; CREATE TABLE checkpoint_padding(bytes BLOB); INSERT INTO checkpoint_padding VALUES(1)',
    );
    reader = new DatabaseSync(f.database.location()!);
    reader.exec('BEGIN');
    reader.prepare('SELECT * FROM checkpoint_padding').all();
    f.database
      .prepare('INSERT INTO checkpoint_padding VALUES(?)')
      .run(Buffer.alloc(5 * 1024 * 1024));
    await expect(f.lease.assertCurrent()).rejects.toThrow(
      'DURABLE_AGENT_CHECKPOINT_BUSY',
    );
    expect(
      f.database.prepare('SELECT count(*) AS n FROM agent_steps_turns').get()
        ?.n,
    ).toBe(1);
    reader.exec('ROLLBACK');
    await f.lease.assertCurrent();
    expect(
      f.database.prepare('PRAGMA wal_autocheckpoint').get()?.wal_autocheckpoint,
    ).toBe(0);
  } finally {
    reader?.close();
    await f.close();
  }
});

it('drops all that one conversation said at once, whatever its age, and nothing of the others', async () => {
  const f = await turnFixture();
  try {
    await seedRetentionBacklog(f, 4, 3);
    const said = (conversation: string) => {
      const { id, record } = f.database
        .prepare('SELECT id,record FROM agent_steps_turns WHERE conversation=?')
        .get(conversation) as { id: string; record: string };
      return {
        input: JSON.parse(record).spec.input as string,
        effects: Number(
          f.database
            .prepare(
              'SELECT count(*) AS n FROM agent_steps_effects WHERE turn_id=?',
            )
            .get(id)?.n,
        ),
      };
    };
    const bodies = () =>
      Number(
        f.database.prepare('SELECT count(*) AS n FROM agent_steps_bodies').get()
          ?.n,
      );
    const before = bodies();
    const kept = said('backlog-2');
    expect(said('backlog-1')).toEqual({ input: 'turn-1', effects: 3 });
    // The moment they settled: age alone would keep every one for a week.
    const now = Number(
      f.database
        .prepare('SELECT max(settled_at) AS at FROM agent_steps_terminal')
        .get()?.at,
    );
    const forget = () =>
      forgetSqliteAgentConversations({
        database: f.database,
        conversations: ['backlog-1', 'never-was'],
        now,
      });
    let slices = 0;
    let answer = forget();
    while (answer === 'more' && slices++ < 500) answer = forget();
    expect(answer).toBe('done');
    expect(said('backlog-1')).toEqual({ input: '[expired]', effects: 0 });
    expect(said('backlog-2')).toEqual(kept);
    expect(bodies()).toBeLessThan(before);
    expect(forget()).toBe('done');
    // The journal still proves itself.
    expect(auditSqliteAgentJournal({ database: f.database }).turns).toBe(5);
  } finally {
    await f.close();
  }
});

it('changes nothing while a turn is running', async () => {
  const f = await turnFixture();
  try {
    expect(
      forgetSqliteAgentConversations({
        database: f.database,
        conversations: [f.key.conversationId],
      }),
    ).toBe('busy');
    await f.lease.run(async () => {});
  } finally {
    await f.close();
  }
});
