import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createSchedulerLedger } from '../scheduler-ledger.js';

const makeTempDir = trackTempDirs();

test('a new ledger reads interruptions in sequence order through the partial index', () => {
  const directory = makeTempDir('scheduler-interruptions-');
  const ledger = createSchedulerLedger({ directory });
  const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
  let query: string | undefined;
  try {
    expect(ledger.interruptedRuns()).toEqual({ kind: 'available', value: [] });
    query = prepare.mock.calls.find(([sql]) =>
      sql.includes('FROM scheduler_logs'),
    )?.[0];
  } finally {
    prepare.mockRestore();
    ledger.close();
  }
  if (!query) throw new Error('Missing interruption read');
  const db = new DatabaseSync(join(directory, 'scheduler.sqlite'), {
    readOnly: true,
  });
  try {
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${query}`).all(100);
    expect(plan.map((row) => row.detail)).toEqual([
      expect.stringContaining(
        'USING INDEX scheduler_logs_interrupted_sequence',
      ),
    ]);
  } finally {
    db.close();
  }
});

test('upgrading indexes old interruptions and follows resolution and deletion across connections', () => {
  const directory = makeTempDir('scheduler-upgrade-');
  const db = new DatabaseSync(join(directory, 'scheduler.sqlite'));
  try {
    db.exec(`CREATE TABLE scheduler_logs (
      id TEXT NOT NULL UNIQUE, job_name TEXT NOT NULL, job_id TEXT, data TEXT NOT NULL,
      sequence INTEGER PRIMARY KEY AUTOINCREMENT)`);
    const insert = db.prepare(
      "INSERT INTO scheduler_logs(id, job_name, job_id, data) VALUES (?, 'daily', 'job', ?)",
    );
    const run = (id: string) =>
      JSON.stringify({
        id,
        job: 'daily',
        startedAt: '2026-01-01T00:00:00.000Z',
        state: 'indeterminate',
        success: false,
        interrupted: 'working',
        runTarget: { kind: 'conversation', conversationId: 'chat' },
      });
    insert.run('old-1', run('old-1'));
    insert.run('damaged', '{');
    const ledger = createSchedulerLedger({ directory });
    try {
      const ids = () => {
        const runs = ledger.interruptedRuns();
        if (runs.kind !== 'available') throw new Error(runs.reason);
        return runs.value.map((row) => row.id);
      };
      expect(ids()).toEqual(['old-1']);
      insert.run('new-1', run('new-1'));
      insert.run('damaged-again', '{');
      expect(ids()).toEqual(['new-1', 'old-1']);
      expect(
        ledger.resolveInterruptedRun('new-1', {
          kind: 'completed',
          at: '2026-01-01T00:01:00.000Z',
          output: 'done',
        }),
      ).toMatchObject({ kind: 'available', value: { state: 'completed' } });
      expect(ids()).toEqual(['old-1']);
      db.exec("DELETE FROM scheduler_logs WHERE id = 'old-1'");
      expect(ids()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({
        integrity_check: 'ok',
      });
    } finally {
      ledger.close();
    }
  } finally {
    db.close();
  }
});
