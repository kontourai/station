import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { inventoryRevision } from '../../services/orchestration/session-inventory.js';
import {
  ORCHESTRATION_EVENT_STORE_MIGRATION,
  runOrchestrationEventMigration,
} from '../migrations/003-orchestration-events.js';
import { ORCHESTRATION_UPGRADES } from '../migrations/orchestration-upgrades.js';
import { upgradeSqlite } from '../migrations/sqlite-upgrades.js';

const temp = trackTempDirs();
const first = {
  version: 1,
  name: 'original',
  statements: [
    'CREATE TABLE entries (id INTEGER PRIMARY KEY)',
    'INSERT INTO entries VALUES (1)',
  ],
};
const second = {
  version: 2,
  name: 'expand',
  statements: [
    'ALTER TABLE entries ADD COLUMN label TEXT',
    "UPDATE entries SET label = 'preserved'",
  ],
};
function emptyBootstrap() {}

describe('SQLite upgrades', () => {
  test('rolls back the entire pending suffix and retries after reopening without replaying committed work', () => {
    const path = join(temp('upgrade-retry-'), 'store.sqlite');
    const db = new DatabaseSync(path);
    try {
      upgradeSqlite(db, [first], emptyBootstrap);
      expect(() =>
        upgradeSqlite(
          db,
          [
            first,
            second,
            {
              version: 3,
              name: 'bad',
              statements: ['INSERT INTO entries(id) VALUES(1)'],
            },
          ],
          emptyBootstrap,
        ),
      ).toThrow('upgrade 3 (bad)');
      expect(db.isTransaction).toBe(false);
      expect(db.prepare('SELECT * FROM entries').all()).toEqual([{ id: 1 }]);
      expect(
        db.prepare('SELECT version FROM station_schema_upgrades').all(),
      ).toEqual([{ version: 1 }]);
    } finally {
      db.close();
    }
    const reopened = new DatabaseSync(path);
    try {
      upgradeSqlite(reopened, [first, second], emptyBootstrap);
      upgradeSqlite(reopened, [first, second], emptyBootstrap);
      expect(reopened.prepare('SELECT * FROM entries').all()).toEqual([
        { id: 1, label: 'preserved' },
      ]);
    } finally {
      reopened.close();
    }
  });

  test('rejects reordered, edited, missing and future versions before bootstrap', () => {
    const db = new DatabaseSync(':memory:');
    try {
      upgradeSqlite(db, [first, second], emptyBootstrap);
      const bootstrap = () => db.exec('DROP TABLE entries');
      for (const plan of [
        [second, first],
        [first, first],
        [first, { ...second, name: first.name }],
      ])
        expect(() => upgradeSqlite(db, plan, bootstrap)).toThrow(
          'Invalid SQLite upgrade',
        );
      for (const plan of [
        [first],
        [{ ...first, statements: ['DROP TABLE entries'] }, second],
        [first, { ...second, name: 'other' }],
      ])
        expect(() => upgradeSqlite(db, plan, bootstrap)).toThrow(
          'Incompatible SQLite',
        );
      db.exec('DELETE FROM station_schema_upgrades WHERE version=1');
      expect(() => upgradeSqlite(db, [first, second], bootstrap)).toThrow(
        'Incompatible SQLite',
      );
      expect(db.prepare('SELECT * FROM entries').all()).toEqual([
        { id: 1, label: 'preserved' },
      ]);
    } finally {
      db.close();
    }
  });

  test('keeps transaction ownership and rejects trailing statements', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('BEGIN');
      expect(() => upgradeSqlite(db, [first], emptyBootstrap)).toThrow(
        'dedicated writer',
      );
      expect(db.isTransaction).toBe(true);
      db.exec('ROLLBACK');
      for (const sql of [
        'COMMIT',
        'CREATE TABLE partial(x); COMMIT',
        'CREATE TABLE partial(x)\0; COMMIT',
      ]) {
        expect(() =>
          upgradeSqlite(db, [{ ...first, statements: [sql] }], emptyBootstrap),
        ).toThrow(/SQLite upgrade/);
        expect(
          db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all(),
        ).toEqual([]);
      }
    } finally {
      db.close();
    }
  });

  test('serializes two openers and applies a non-idempotent change once', () => {
    const path = join(temp('upgrade-peer-'), 'store.sqlite');
    const firstWriter = new DatabaseSync(path);
    const other = new DatabaseSync(path, { timeout: 0 });
    try {
      firstWriter.exec('PRAGMA journal_mode=WAL');
      let attempted = false;
      upgradeSqlite(firstWriter, [first], () => {
        attempted = true;
        expect(() => upgradeSqlite(other, [first], emptyBootstrap)).toThrow(
          /locked/,
        );
      });
      expect(attempted).toBe(true);
      upgradeSqlite(other, [first], emptyBootstrap);
      expect(other.prepare('SELECT * FROM entries').all()).toEqual([{ id: 1 }]);
    } finally {
      firstWriter.close();
      other.close();
    }
  });

  test.each([
    'DROP TRIGGER station_inventory_update',
    'DROP TRIGGER station_inventory_orchestration_conversation_history_update',
    'DROP TRIGGER station_inventory_orchestration_conversation_sessions_delete',
    'DROP TRIGGER station_inventory_owner_update',
    'DROP TRIGGER station_inventory_delete; CREATE TRIGGER station_inventory_delete AFTER DELETE ON provider_session_state BEGIN SELECT 1; END',
    'DELETE FROM station_session_inventory',
  ])('refuses a damaged inventory clock on reopen (%s)', (damage) => {
    const home = temp('upgrade-damage-');
    runOrchestrationEventMigration(home);
    const path = join(home, 'data', 'orchestration.sqlite');
    const db = new DatabaseSync(path);
    try {
      db.exec(damage);
      expect(() => runOrchestrationEventMigration(home)).toThrow(
        'Invalid session inventory',
      );
      expect(() => new EventStore(path)).toThrow('Invalid session inventory');
      expect(
        db
          .prepare(
            'SELECT version FROM station_schema_upgrades ORDER BY version',
          )
          .all(),
      ).toEqual([
        { version: 1 },
        { version: 2 },
        { version: 3 },
        { version: 4 },
      ]);
    } finally {
      db.close();
    }
  });

  test('upgrades v3 with existing history and invalidates membership changes but not new messages', () => {
    const home = temp('upgrade-history-');
    mkdirSync(join(home, 'data'));
    const path = join(home, 'data', 'orchestration.sqlite');
    const db = new DatabaseSync(path);
    try {
      upgradeSqlite(db, ORCHESTRATION_UPGRADES.slice(0, 3), () =>
        db.exec(ORCHESTRATION_EVENT_STORE_MIGRATION),
      );
      db.exec(
        "INSERT INTO orchestration_conversation_history(thread_id,owner_user_id,title,created_at,updated_at) VALUES ('existing','me','Saved','2026-01-01','2026-01-01')",
      );
      runOrchestrationEventMigration(home);
      const before = inventoryRevision(db);
      db.exec(
        "UPDATE orchestration_conversation_history SET message_count = 2, owner_user_id = 'me'",
      );
      expect(inventoryRevision(db)).toBe(before);
      db.exec(
        "INSERT INTO orchestration_conversation_sessions(session_id,conversation_id,ordinal,created_at) VALUES ('existing','existing',0,'2026-01-01')",
      );
      const linked = inventoryRevision(db);
      expect(linked).not.toBe(before);
      db.exec(
        "UPDATE orchestration_conversation_history SET owner_user_id = 'other'",
      );
      expect(inventoryRevision(db)).not.toBe(linked);
      const store = new EventStore(path);
      try {
        expect(
          store.listConversationHistoryPage({ ownerUserId: 'other', limit: 1 })
            .records,
        ).toMatchObject([
          { threadId: 'existing', title: 'Saved', messageCount: 2 },
        ]);
      } finally {
        store.close();
      }
    } finally {
      db.close();
    }
  });

  test.each(['runtime', 'startup'])(
    'upgrades an existing home through %s first, preserves rows and refuses incompatible history at both openers',
    (opener) => {
      const home = temp('upgrade-home-');
      mkdirSync(join(home, 'data'));
      const path = join(home, 'data', 'orchestration.sqlite');
      const db = new DatabaseSync(path);
      try {
        db.exec(ORCHESTRATION_EVENT_STORE_MIGRATION);
        db.exec(
          "INSERT INTO provider_session_state(thread_id,provider,status,created_at,updated_at) VALUES ('kept','codex','idle','2026-01-01','2026-01-01')",
        );
        if (opener === 'startup') runOrchestrationEventMigration(home);
        const store = new EventStore(path);
        try {
          expect(store.readSessions().map((row) => row.threadId)).toEqual([
            'kept',
          ]);
        } finally {
          store.close();
        }
        runOrchestrationEventMigration(home);
        expect(
          db
            .prepare(
              'SELECT version,name FROM station_schema_upgrades WHERE version=1',
            )
            .get(),
        ).toEqual({ version: 1, name: 'session-inventory-order' });
        expect(
          db
            .prepare(
              'EXPLAIN QUERY PLAN SELECT * FROM provider_session_state ORDER BY created_at ASC',
            )
            .all(),
        ).toContainEqual(
          expect.objectContaining({
            detail: expect.stringContaining('idx_provider_session_created_v1'),
          }),
        );
        db.exec(
          "UPDATE station_schema_upgrades SET digest='changed' WHERE version=1; DROP TABLE orchestration_stream_epoch",
        );
        expect(() => runOrchestrationEventMigration(home)).toThrow(
          'Incompatible SQLite',
        );
        expect(() => new EventStore(path)).toThrow('Incompatible SQLite');
        expect(
          db
            .prepare(
              "SELECT name FROM sqlite_schema WHERE name='orchestration_stream_epoch'",
            )
            .get(),
        ).toBeUndefined();
      } finally {
        db.close();
      }
    },
  );
});
