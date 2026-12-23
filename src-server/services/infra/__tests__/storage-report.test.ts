import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StorageReport } from '@kontourai/station-contracts/system-status';
import { orchestrationStorePath } from '@kontourai/station-shared/sqlite-store-integrity';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createDiagnosticsRoutes } from '../../../routes/system/diagnostics.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { createLogger } from '../../../utils/logger.js';
import { DiagnosticsService } from '../diagnostics-service.js';
import { createServerLogReader } from '../server-log-reader.js';
import { createStorageReport } from '../storage-report.js';

describe('database storage report', () => {
  // Created first, so its after-hook removes the home after connections close.
  const tempDir = trackTempDirs();
  let home: string;
  const connections: DatabaseSync[] = [];

  beforeEach(() => {
    home = tempDir('station-storage-test-');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const db of connections.splice(0)) db.close();
  });

  function open(path: string, wal = true) {
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path, { timeout: 0 });
    connections.push(db);
    if (wal) db.exec('PRAGMA journal_mode = WAL');
    return db;
  }

  test('the Diagnostics report discovers a new store and reports its real file and page sizes', async () => {
    const storePath = 'new-owner/nested/added.db';
    const path = join(home, storePath);
    const db = open(path);
    db.exec(`
      CREATE TABLE "new data" (value BLOB);
      INSERT INTO "new data" VALUES (zeroblob(10000)), (zeroblob(5000));
      PRAGMA wal_checkpoint(TRUNCATE);
      INSERT INTO "new data" VALUES (zeroblob(100));
    `);

    const logger = createLogger({ name: 'storage-report-test' });
    const app = new Hono();
    app.use('*', async (c, next) => {
      if (c.req.header('Authorization') === 'Bearer fixture-operator') {
        setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
          source: 'bearer',
          credential: 'fixture-operator',
          authority: 'operator-credential',
        });
      }
      await next();
    });
    app.route(
      '/api/diagnostics',
      createDiagnosticsRoutes(
        new DiagnosticsService(home),
        logger,
        createServerLogReader({ directory: join(home, 'logs') }),
        { storage: { report: createStorageReport(home).report } },
      ),
    );
    const read = () =>
      app.request('/api/diagnostics/storage', {
        headers: { Authorization: 'Bearer fixture-operator' },
      });

    expect((await app.request('/api/diagnostics/storage')).status).toBe(403);
    const response = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const { data } = (await response.json()) as { data: StorageReport };
    expect(data.inventoryComplete).toBe(true);
    const store = data.stores.find(
      (entry: { path: string }) => entry.path === storePath,
    );
    expect(store).toMatchObject({
      fileBytes: statSync(path).size,
      walBytes: statSync(`${path}-wal`).size,
      pages: {
        count: db.prepare('PRAGMA page_count').get()?.page_count,
        size: db.prepare('PRAGMA page_size').get()?.page_size,
        freelistCount: db.prepare('PRAGMA freelist_count').get()
          ?.freelist_count,
      },
      largestTables: [{ name: 'new data', rows: 3 }],
    });
    if (!store?.pages) throw new Error('The added store was not inspected');
    expect(store.pages.count * store.pages.size).toBe(statSync(path).size);
    expect(store.walBytes).toBeGreaterThan(0);
  });

  test('only the operator in person starts an archive run, and only where the Station can archive', async () => {
    const logger = createLogger({ name: 'storage-archive-route-test' });
    const archive = vi.fn();
    const routes = (archiveConversations?: () => void) => {
      const app = new Hono();
      app.use('*', async (c, next) => {
        if (c.req.header('Authorization') === 'Bearer fixture-operator')
          setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
            source: 'bearer',
            credential: 'fixture-operator',
            authority: 'operator-credential',
          });
        await next();
      });
      app.route(
        '/api/diagnostics',
        createDiagnosticsRoutes(
          new DiagnosticsService(home),
          logger,
          createServerLogReader({ directory: join(home, 'logs') }),
          {
            storage: {
              report: createStorageReport(home).report,
              ...(archiveConversations ? { archiveConversations } : {}),
            },
          },
        ),
      );
      return app;
    };
    const start = (app: Hono, operator: boolean) =>
      app.request('/api/diagnostics/storage/archive-conversations', {
        method: 'POST',
        ...(operator
          ? { headers: { Authorization: 'Bearer fixture-operator' } }
          : {}),
      });

    const app = routes(archive);
    expect((await start(app, false)).status).toBe(403);
    expect(archive).not.toHaveBeenCalled();
    const started = await start(app, true);
    expect(started.status).toBe(200);
    expect(await started.json()).toEqual({
      success: true,
      data: { running: true },
    });
    expect(archive).toHaveBeenCalledOnce();
    // Not mounted where the Station cannot archive.
    expect((await start(routes(), true)).status).toBe(404);
  });

  test('reads committed WAL metrics while the live writer holds a write transaction', async () => {
    const db = open(orchestrationStorePath(home));
    db.exec(`
      CREATE TABLE orchestration_events (thread_id TEXT, payload TEXT);
      CREATE TABLE orchestration_event_content (thread_id TEXT, bytes INTEGER);
      INSERT INTO orchestration_events VALUES ('one', 'é'), ('two', 'longer');
      INSERT INTO orchestration_event_content VALUES ('one', 10);
      BEGIN IMMEDIATE;
      INSERT INTO orchestration_events VALUES ('pending', 'uncommitted');
    `);

    const report = await createStorageReport(home).report();
    expect(report.largestSessions).toEqual([
      { sessionId: 'one', estimatedBytes: 12 },
      { sessionId: 'two', estimatedBytes: 6 },
    ]);
    expect(report.stores[0]?.largestTables).toContainEqual({
      name: 'orchestration_events',
      bytes: 4096,
      rows: 2,
    });
    db.exec("INSERT INTO orchestration_events VALUES ('next', 'more'); COMMIT");
    expect(
      db.prepare('SELECT count(*) AS rows FROM orchestration_events').get()
        ?.rows,
    ).toBe(4);

    let commits = 0;
    const writeFailures: unknown[] = [];
    const writes = setInterval(() => {
      try {
        db.exec(
          "BEGIN IMMEDIATE; INSERT INTO orchestration_events VALUES ('live', 'data'); COMMIT",
        );
        commits += 1;
      } catch (error) {
        writeFailures.push(error);
      }
    }, 5);
    try {
      const concurrent = await createStorageReport(home).report();
      expect(concurrent.stores[0]?.pages).not.toBeNull();
      expect(commits).toBeGreaterThan(0);
      expect(writeFailures).toEqual([]);
    } finally {
      clearInterval(writes);
    }
  });

  test('retains one scan per UTC day and reports signed growth from real prior samples', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 10, 1));
    const path = join(home, 'rollback.sqlite');
    const db = open(path, false);
    db.exec('CREATE TABLE items (value BLOB)');
    const storage = createStorageReport(home);
    const before = (await storage.report()).stores[0]!;
    expect(before.pages).toBeNull();
    expect(before.growth1DayBytes).toBeNull();
    await storage.sample();
    db.exec('INSERT INTO items VALUES (zeroblob(10000))');
    await storage.sample();
    clock.mockReturnValue(Date.UTC(2026, 10, 7));
    await storage.sample();
    clock.mockReturnValue(Date.UTC(2026, 10, 8));
    db.exec('DELETE FROM items; VACUUM');
    const after = (await createStorageReport(home).report()).stores[0]!;
    expect(after.growth7DaysBytes).toBe(after.fileBytes - before.fileBytes);
    expect(after.growth1DayBytes).toBeLessThan(0);
  });
  test('a month of daily samples on a realistic home keeps one small file of at most eight days', async () => {
    // Twelve stores in nested owner directories beside 2,000 ordinary files,
    // as a used home holds them.
    const stores = Array.from({ length: 12 }, (_, n) =>
      join(home, `owner-${n % 4}`, `nested-${n}`, `store-${n}.sqlite`),
    );
    for (const path of stores) {
      const db = open(path);
      db.exec(
        'CREATE TABLE items (value BLOB); INSERT INTO items VALUES (zeroblob(65536))',
      );
    }
    for (let n = 0; n < 2_000; n += 1) {
      const dir = join(home, 'files', `d${n % 40}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `f${n}.json`), '{}');
    }
    const clock = vi.spyOn(Date, 'now');
    const storage = createStorageReport(home);
    const first = Math.floor(Date.UTC(2026, 10, 1) / 86_400_000);
    for (let day = first; day < first + 30; day += 1) {
      clock.mockReturnValue(day * 86_400_000 + 3_600_000);
      await storage.sample();
    }
    const sampleDir = join(home, 'data', 'storage-report');
    expect(readdirSync(sampleDir)).toEqual(['daily-sizes.json']);
    const history = JSON.parse(
      readFileSync(join(sampleDir, 'daily-sizes.json'), 'utf8'),
    );
    expect(Object.keys(history).map(Number)).toEqual(
      Array.from({ length: 8 }, (_, n) => first + 22 + n),
    );
    expect(Object.keys(history[first + 29]).sort()).toHaveLength(12);
    const sample = statSync(join(sampleDir, 'daily-sizes.json'));
    expect(sample.size).toBeLessThan(8 * 1024);
    if (process.platform !== 'win32') {
      expect(sample.mode & 0o777).toBe(0o600);
      expect(statSync(sampleDir).mode & 0o777).toBe(0o700);
    }
  }, 60_000);
});
