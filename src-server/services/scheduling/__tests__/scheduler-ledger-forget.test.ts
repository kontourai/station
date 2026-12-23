import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createSchedulerLedger } from '../scheduler-ledger.js';

const temp = trackTempDirs();
const WORD = 'zimtlaterne';
const at = (seconds: number) =>
  new Date(Date.parse('2026-12-01T09:00:00.000Z') + seconds * 1000);

function open(directory = temp('scheduler-forget-')) {
  const ledger = createSchedulerLedger({ directory });
  const files = (word = WORD) =>
    readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter(
        (entry) =>
          entry.isFile() &&
          readFileSync(join(entry.parentPath, entry.name)).includes(word),
      )
      .map((entry) => entry.name);
  const create = (name: string, prompt: string) => {
    expect(
      ledger.create({
        name,
        prompt,
        enabled: true,
        createdAt: at(0).toISOString(),
      }).kind,
    ).toBe('created');
    const jobs = ledger.listViews();
    if (jobs.kind !== 'available') throw new Error('jobs are unavailable');
    return jobs.value.find((job) => job.name === name)!.unattendedPrincipal!
      .jobId;
  };
  const start = (name: string) => {
    const claimed = ledger.claimManual(name, at(10).getTime());
    if (claimed.kind !== 'claimed') throw new Error(claimed.kind);
    claimed.receipt.beginInvocation();
    const output = claimed.receipt.outputPath();
    writeFileSync(output, `${WORD} answered`);
    return {
      output,
      end: () =>
        claimed.receipt.settle({
          success: true,
          state: 'completed',
          completedAt: at(15).toISOString(),
          durationSecs: 5,
          output,
          terminal: true,
        }),
    };
  };
  return { directory, ledger, files, create, start };
}

test('a removed job leaves none of its instructions in the files', () => {
  const f = open();
  f.create('digest', `Write about the ${WORD}. ${'x'.repeat(5000)}`);
  f.create('other', 'Something else');
  expect(f.files()).not.toEqual([]);
  expect(f.ledger.remove('digest')).toEqual({ kind: 'removed' });
  expect(f.files()).toEqual([]);
  expect(f.files('Something else')).not.toEqual([]);
  f.ledger.close();
});

test('the copy a run keeps of a removed job goes when the run ends', () => {
  const f = open();
  const id = f.create('digest', `Write about the ${WORD}.`);
  const run = f.start('digest');
  expect(f.ledger.remove('digest')).toEqual({ kind: 'removed' });
  // Running work finishes, with the instructions it started with.
  expect(f.ledger.forget(id)).toBe(false);
  expect(existsSync(run.output)).toBe(true);
  expect(run.end()).toEqual({ kind: 'applied' });
  expect(f.files().filter((name) => name.startsWith('scheduler.'))).toEqual([]);
  // What the run gave back stays until the job is forgotten.
  expect(existsSync(run.output)).toBe(true);
  expect(f.ledger.forget(id)).toBe(true);
  expect(f.files()).toEqual([]);
  f.ledger.close();
});

test('forgetting one job keeps every other job and its history', () => {
  const f = open();
  const id = f.create('digest', WORD);
  f.create('other', 'Something else');
  f.start('digest').end();
  const kept = f.start('other');
  kept.end();
  expect(f.ledger.forget(id)).toBe(false);
  f.ledger.remove('digest');
  expect(f.ledger.forget(id)).toBe(true);
  expect(f.ledger.logs('other', 5)).toMatchObject({
    kind: 'available',
    value: [{ job: 'other', success: true }],
  });
  expect(f.ledger.logs('digest', 5)).toMatchObject({
    kind: 'available',
    value: [],
  });
  expect(existsSync(kept.output)).toBe(true);
  // Safe to repeat.
  expect(f.ledger.forget(id)).toBe(true);
  f.ledger.close();
});

test('text that an earlier Station left behind goes at the next opening, once', () => {
  const f = open();
  f.create('other', 'Something else');
  f.ledger.close();
  // As an earlier Station deleted: the row goes, the text stays.
  const db = new DatabaseSync(join(f.directory, 'scheduler.sqlite'));
  db.exec('PRAGMA secure_delete = OFF');
  db.exec('CREATE TABLE left_behind (data TEXT)');
  db.prepare('INSERT INTO left_behind VALUES (?)').run(WORD.repeat(900));
  db.exec('DELETE FROM left_behind; DROP TABLE left_behind');
  db.exec(
    "DELETE FROM scheduler_ledger_meta WHERE key = 'earlier-leftovers-erased'",
  );
  db.close();
  expect(f.files()).not.toEqual([]);
  const again = open(f.directory);
  expect(again.files()).toEqual([]);
  expect(again.files('Something else')).not.toEqual([]);
  again.ledger.close();
});

test('a reader in another process never makes a removal fail', () => {
  const f = open();
  f.create('digest', WORD);
  f.create('other', 'Something else');
  const reader = new DatabaseSync(join(f.directory, 'scheduler.sqlite'));
  reader.exec('BEGIN');
  reader.prepare('SELECT COUNT(*) FROM scheduler_jobs').get();
  const started = Date.now();
  expect(f.ledger.remove('digest')).toEqual({ kind: 'removed' });
  expect(Date.now() - started).toBeLessThan(2000);
  reader.exec('COMMIT');
  reader.close();
  // The next change finishes it.
  f.create('later', 'Something later');
  expect(f.files()).toEqual([]);
  f.ledger.close();
});

test('the files from before the database go once they are imported', () => {
  const directory = temp('scheduler-forget-');
  mkdirSync(join(directory, 'logs'));
  writeFileSync(
    join(directory, 'jobs.json'),
    JSON.stringify([
      {
        name: 'digest',
        prompt: WORD,
        enabled: true,
        createdAt: at(0).toISOString(),
      },
    ]),
  );
  writeFileSync(join(directory, 'logs', 'digest.json'), '[]');
  const f = open(directory);
  expect(readdirSync(directory).filter((n) => n.startsWith('jobs'))).toEqual(
    [],
  );
  expect(readdirSync(join(directory, 'logs'))).toEqual([]);
  expect(f.ledger.remove('digest')).toEqual({ kind: 'removed' });
  expect(f.files()).toEqual([]);
  f.ledger.close();
  // An earlier Station would not bring the deleted job back.
  const again = open(directory);
  expect(again.ledger.list()).toMatchObject({ kind: 'available', value: [] });
  again.ledger.close();
});

test('what a stopped process left in the write-ahead file goes at the next opening', () => {
  const f = open();
  f.create('digest', WORD);
  f.create('other', 'Something else');
  const path = join(f.directory, 'scheduler.sqlite');
  // Keeps the write-ahead file: only the last connection to close empties it.
  const reader = new DatabaseSync(path);
  reader.exec('BEGIN');
  reader.prepare('SELECT COUNT(*) FROM scheduler_jobs').get();
  f.ledger.remove('digest');
  f.ledger.close();
  expect(f.files()).not.toEqual([]);
  // Not while somebody reads, and not marked as done either.
  const early = open(f.directory);
  early.ledger.close();
  reader.exec('COMMIT');
  const later = open(f.directory);
  expect(later.files()).toEqual([]);
  later.ledger.close();
  reader.close();
});

test('automations that an earlier Station wrote after the import are left alone', () => {
  const f = open();
  f.ledger.close();
  const jobs = join(f.directory, 'jobs.json');
  writeFileSync(jobs, JSON.stringify([{ name: 'new-there', prompt: WORD }]));
  const later = new Date(Date.now() + 60_000);
  utimesSync(jobs, later, later);
  open(f.directory).ledger.close();
  expect(existsSync(jobs)).toBe(true);
});

test('a late approval cannot create a forgotten job again', () => {
  const f = open();
  const request = {
    scope: 'person',
    key: 'approval-key',
    fingerprint: 'digest',
    proposal: { id: 'proposal' },
  };
  const job = {
    name: WORD,
    prompt: 'Something else',
    enabled: true,
    createdAt: at(0).toISOString(),
  };
  expect(f.ledger.create(job, request as never).kind).toBe('created');
  const receipt = f.ledger.readProposalReceipt(
    'proposal',
    'person',
    'approval-key',
  );
  if (receipt.kind !== 'available') throw new Error(receipt.kind);
  f.ledger.remove(WORD);
  expect(f.ledger.forget(receipt.value!.jobId)).toBe(true);
  expect(f.ledger.create(job, request as never)).toMatchObject({
    kind: 'replayed',
    name: `deleted-automation-${receipt.value!.jobId}`,
    jobId: receipt.value!.jobId,
  });
  expect(f.ledger.list()).toMatchObject({ kind: 'available', value: [] });
  expect(f.files()).toEqual([]);
  f.ledger.close();
});
