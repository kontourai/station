import { statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createSchedulerLedger } from '../scheduler-ledger.js';

const makeTempDir = trackTempDirs();

function interruptedLog(id: string) {
  return JSON.stringify({
    id,
    job: 'daily',
    startedAt: '2026-01-01T00:00:00.000Z',
    state: 'indeterminate',
    success: false,
    interrupted: 'working',
    runTarget: { kind: 'conversation', conversationId: 'chat' },
  });
}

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
      id TEXT NOT NULL UNIQUE, job_name TEXT NOT NULL, data TEXT NOT NULL,
      sequence INTEGER PRIMARY KEY AUTOINCREMENT)`);
    const insert = db.prepare(
      "INSERT INTO scheduler_logs(id, job_name, data) VALUES (?, 'daily', ?)",
    );
    insert.run('old-1', interruptedLog('old-1'));
    insert.run('damaged', '{');
    const ledger = createSchedulerLedger({ directory });
    try {
      const ids = () => {
        const runs = ledger.interruptedRuns();
        if (runs.kind !== 'available') throw new Error(runs.reason);
        return runs.value.map((row) => row.id);
      };
      expect(ids()).toEqual(['old-1']);
      insert.run('new-1', interruptedLog('new-1'));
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
      const update = db.prepare(
        "UPDATE scheduler_logs SET data = ? WHERE id = 'damaged'",
      );
      update.run(interruptedLog('damaged'));
      expect(ids()).toEqual(['damaged', 'old-1']);
      update.run('{');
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

test('a busy index build leaves interruptions readable and retries on reopen', () => {
  const directory = makeTempDir('scheduler-busy-index-');
  createSchedulerLedger({ directory }).close();
  const db = new DatabaseSync(join(directory, 'scheduler.sqlite'));
  try {
    db.exec('DROP INDEX scheduler_logs_interrupted_sequence');
    db.prepare(
      "INSERT INTO scheduler_logs(id, job_name, data) VALUES ('cut-1', 'daily', ?)",
    ).run(interruptedLog('cut-1'));
    const indexed = () =>
      db
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE name = 'scheduler_logs_interrupted_sequence'",
        )
        .get();
    // Take a real write lock only after the required schema work succeeds.
    const exec = DatabaseSync.prototype.exec;
    let writer: DatabaseSync | undefined;
    const spy = vi
      .spyOn(DatabaseSync.prototype, 'exec')
      .mockImplementation(function (this: DatabaseSync, sql) {
        if (
          sql === 'BEGIN IMMEDIATE' &&
          this.prepare('PRAGMA busy_timeout').get()?.timeout === 0
        ) {
          writer = this;
          exec.call(db, 'BEGIN IMMEDIATE');
        }
        return exec.call(this, sql);
      });
    try {
      const ledger = createSchedulerLedger({ directory, busyTimeoutMs: 250 });
      try {
        expect(db.isTransaction).toBe(true);
        expect(writer?.prepare('PRAGMA busy_timeout').get()?.timeout).toBe(250);
        expect(indexed()).toBeUndefined();
        expect(ledger.interruptedRuns()).toMatchObject({
          kind: 'available',
          value: [{ id: 'cut-1' }],
        });
      } finally {
        ledger.close();
      }
    } finally {
      spy.mockRestore();
      if (db.isTransaction) db.exec('ROLLBACK');
    }
    const reopened = createSchedulerLedger({ directory });
    try {
      expect(indexed()).toBeDefined();
      expect(reopened.interruptedRuns()).toMatchObject({
        kind: 'available',
        value: [{ id: 'cut-1' }],
      });
    } finally {
      reopened.close();
    }
  } finally {
    db.close();
  }
});

test('opening a large unindexed ledger skips the build and still reads interruptions', () => {
  const directory = makeTempDir('scheduler-large-index-');
  createSchedulerLedger({ directory }).close();
  const path = join(directory, 'scheduler.sqlite');
  const db = new DatabaseSync(path);
  const reader = new DatabaseSync(path, { readOnly: true });
  const budget = 24 * 1024 * 1024;
  try {
    // Pin a reader so the opening checkpoint cannot move the large allocation
    // from the WAL to the main file before the size check.
    db.exec('DROP INDEX scheduler_logs_interrupted_sequence');
    reader.exec('BEGIN; SELECT 1 FROM scheduler_logs');
    db.prepare(
      "INSERT INTO scheduler_ledger_meta(key, value) VALUES ('padding', zeroblob(?))",
    ).run(budget);
    db.prepare(
      "INSERT INTO scheduler_logs(id, job_name, data) VALUES ('cut-1', 'daily', ?)",
    ).run(interruptedLog('cut-1'));
    const ledger = createSchedulerLedger({ directory });
    try {
      expect(statSync(path).size).toBeLessThan(budget);
      expect(
        db
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE name = 'scheduler_logs_interrupted_sequence'",
          )
          .get(),
      ).toBeUndefined();
      expect(ledger.interruptedRuns()).toMatchObject({
        kind: 'available',
        value: [{ id: 'cut-1' }],
      });
    } finally {
      ledger.close();
    }
  } finally {
    reader.close();
    db.close();
  }
});
