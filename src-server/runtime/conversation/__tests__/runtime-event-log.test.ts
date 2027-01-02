import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Off by default so every other test in this file sees the real filesystem.
const readdirOrder = vi.hoisted(() => ({ reverse: false }));
// When set, each FileHandle.write writes at most this many bytes and yields,
// as a partial write on a full or remote filesystem would.
const shortWrites = vi.hoisted(() => ({ maxBytes: 0 }));

vi.mock('node:fs/promises', async () => {
  const actual =
    await vi.importActual<typeof import('node:fs/promises')>(
      'node:fs/promises',
    );
  return {
    ...actual,
    default: actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      if (!shortWrites.maxBytes) return handle;
      return new Proxy(handle, {
        get(target, property) {
          if (property === 'write')
            return async (buffer: Buffer, offset = 0, length?: number) => {
              await new Promise((resolve) => setImmediate(resolve));
              const remaining = (length ?? buffer.length - offset) as number;
              return target.write(
                buffer,
                offset,
                Math.min(remaining, shortWrites.maxBytes),
              );
            };
          const value = Reflect.get(target, property);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    },
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      const entries = await actual.readdir(...args);
      return readdirOrder.reverse
        ? ([...entries].reverse() as typeof entries)
        : entries;
    },
  };
});

const reads = vi.hoisted(() => [] as string[]);
vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  return {
    ...actual,
    createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
      reads.push(String(args[0]));
      return actual.createReadStream(...args);
    },
  };
});

import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { RuntimeEventLog } from '../runtime-event-log.js';

const roots: string[] = [];
const makeTempDir = trackTempDirs();

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

describe('RuntimeEventLog startup discovery', () => {
  it('reports bounded file metadata without parsing persisted event lines', async () => {
    const root = await mkdtemp(join(tmpdir(), 'station-runtime-events-'));
    roots.push(root);
    const events = join(root, 'monitoring');
    await mkdir(events);
    const invalidLine = '{this is intentionally not json}\n';
    await writeFile(join(events, 'events-2026-07-11.ndjson'), invalidLine);
    await writeFile(
      join(events, 'events-2026-07-12.ndjson'),
      invalidLine.repeat(10_000),
    );
    await writeFile(
      join(events, 'events-2026-07-13.ndjson'),
      invalidLine.repeat(20_000),
    );
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    // Pin the clock like every other test in this file. The fixture day names
    // are fixed, so reading the real clock made this assertion a function of
    // the calendar rather than of the retention contract: on 2026-08-10 UTC the
    // 2026-07-11 file turned exactly 30 days old, tripped the 30-day retention
    // boundary, and this test began failing on pristine main for everyone.
    await new RuntimeEventLog(events, logger, {
      now: () => new Date('2026-07-13T22:00:00.000Z'),
    }).loadRecentEvents();

    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      'Discovered persisted event logs',
      {
        fileCount: 3,
        recentFileCount: 2,
        recentBytes: invalidLine.length * 10_000 + invalidLine.length * 20_000,
        retainedBytes: invalidLine.length * 30_001,
        removedFileCount: 0,
        removedBytes: 0,
        retentionDays: 30,
        retentionMaxBytes: 256 * 1024 * 1024,
      },
    );
  });

  it('removes expired files while protecting the active UTC day', async () => {
    const root = await mkdtemp(join(tmpdir(), 'station-runtime-events-'));
    roots.push(root);
    const events = join(root, 'monitoring');
    await mkdir(events);
    await writeFile(join(events, 'events-2026-05-01.ndjson'), 'expired\n');
    await writeFile(join(events, 'events-2026-06-14.ndjson'), 'boundary\n');
    await writeFile(join(events, 'events-2026-07-13.ndjson'), 'active\n');
    await writeFile(join(events, 'audit-export.ndjson'), 'unmanaged\n');
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    await new RuntimeEventLog(events, logger, {
      now: () => new Date('2026-07-13T22:00:00.000Z'),
    }).loadRecentEvents();

    expect((await readdir(events)).sort()).toEqual([
      'audit-export.ndjson',
      'events-2026-06-14.ndjson',
      'events-2026-07-13.ndjson',
    ]);
    expect(logger.info).toHaveBeenCalledWith(
      'Discovered persisted event logs',
      expect.objectContaining({ removedFileCount: 1, removedBytes: 8 }),
    );
  });

  it('removes oldest closed-day files to enforce the byte ceiling', async () => {
    const root = await mkdtemp(join(tmpdir(), 'station-runtime-events-'));
    roots.push(root);
    const events = join(root, 'monitoring');
    await mkdir(events);
    await writeFile(join(events, 'events-2026-07-11.ndjson'), '1'.repeat(10));
    await writeFile(join(events, 'events-2026-07-12.ndjson'), '2'.repeat(10));
    await writeFile(join(events, 'events-2026-07-13.ndjson'), '3'.repeat(10));
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    await new RuntimeEventLog(events, logger, {
      retention: { maxAgeDays: 30, maxBytes: 20 },
      now: () => new Date('2026-07-13T22:00:00.000Z'),
    }).loadRecentEvents();

    expect(await readdir(events)).toEqual([
      'events-2026-07-12.ndjson',
      'events-2026-07-13.ndjson',
    ]);
  });

  it('queries retained event history after pruning', async () => {
    const root = await mkdtemp(join(tmpdir(), 'station-runtime-events-'));
    roots.push(root);
    const events = join(root, 'monitoring');
    await mkdir(events);
    await writeFile(
      join(events, 'events-2026-07-12.ndjson'),
      `${JSON.stringify({
        timestamp: '2026-07-12T12:00:00.000Z',
        userId: 'user-1',
      })}\n`,
    );
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const log = new RuntimeEventLog(events, logger, {
      now: () => new Date('2026-07-13T22:00:00.000Z'),
    });

    await log.loadRecentEvents();
    await expect(
      log.queryEvents(
        Date.parse('2026-07-12T00:00:00.000Z'),
        Date.parse('2026-07-13T00:00:00.000Z'),
        'user-1',
      ),
    ).resolves.toEqual([
      { timestamp: '2026-07-12T12:00:00.000Z', userId: 'user-1' },
    ]);
  });

  it('returns rows chronologically even when readdir does not', async () => {
    // `readdir` guarantees no ordering. APFS returns these sorted, so on this
    // machine the bug is invisible; ext4/overlayfs — what the shipped
    // container runs on — hash-orders them. Since a bounded query tail-slices
    // this array, enumeration order decides WHICH rows survive.
    //
    // So force the unsorted case. An earlier version of this test wrote the
    // files in reverse creation order and asserted the result was lexical,
    // which cannot fail on a filesystem that sorts anyway — it read as
    // coverage while proving nothing. The reason given for not mocking
    // (`vi.spyOn` cannot redefine an ESM namespace export) was true and
    // beside the point: the sibling receipt-chain-read-order test mocks the
    // whole module for exactly this, which is what this now does.
    const root = await mkdtemp(join(tmpdir(), 'station-runtime-events-'));
    roots.push(root);
    const events = join(root, 'monitoring');
    await mkdir(events);
    const days = ['2026-07-10', '2026-07-11', '2026-07-12'];
    for (const day of days) {
      await writeFile(
        join(events, `events-${day}.ndjson`),
        `${JSON.stringify({
          timestamp: `${day}T12:00:00.000Z`,
          userId: 'user-1',
        })}\n`,
      );
    }

    readdirOrder.reverse = true;
    try {
      const log = new RuntimeEventLog(events, {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      });
      const rows = await log.queryEvents(
        Date.parse('2026-07-01T00:00:00.000Z'),
        Date.parse('2026-07-31T00:00:00.000Z'),
        'user-1',
      );
      expect(rows.map((row) => row.timestamp)).toEqual(
        days.map((day) => `${day}T12:00:00.000Z`),
      );
    } finally {
      readdirOrder.reverse = false;
    }
  });

  it('reapplies retention after the UTC day rolls over without a restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'station-runtime-events-'));
    roots.push(root);
    const events = join(root, 'monitoring');
    await mkdir(events);
    let now = new Date('2026-07-12T23:59:00.000Z');
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const log = new RuntimeEventLog(events, logger, {
      retention: { maxAgeDays: 1, maxBytes: 1024 },
      now: () => now,
    });

    await log.persist({ timestamp: now.toISOString() });
    now = new Date('2026-07-13T00:01:00.000Z');
    await log.persist({ timestamp: now.toISOString() });

    expect(await readdir(events)).toEqual(['events-2026-07-13.ndjson']);
  });

  it('persists the current event when best-effort retention fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'station-runtime-events-'));
    roots.push(root);
    const events = join(root, 'monitoring');
    await mkdir(events);
    await mkdir(join(events, 'events-2026-05-01.ndjson'));
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const log = new RuntimeEventLog(events, logger, {
      now: () => new Date('2026-07-13T12:00:00.000Z'),
    });

    await log.persist({ timestamp: '2026-07-13T12:00:00.000Z' });

    expect(await readdir(events)).toContain('events-2026-07-13.ndjson');
    expect(logger.warn).toHaveBeenCalledWith(
      'Failed to apply monitoring event retention',
      expect.objectContaining({ error: expect.any(Error) }),
    );
  });

  it('allows concurrent runtimes to prune the same expired file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'station-runtime-events-'));
    roots.push(root);
    const events = join(root, 'monitoring');
    await mkdir(events);
    await writeFile(join(events, 'events-2026-05-01.ndjson'), 'expired\n');
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const options = {
      now: () => new Date('2026-07-13T12:00:00.000Z'),
    };

    await Promise.all([
      new RuntimeEventLog(events, logger, options).loadRecentEvents(),
      new RuntimeEventLog(events, logger, options).loadRecentEvents(),
    ]);

    expect(await readdir(events)).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe('RuntimeEventLog query cost and freshness', () => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  const row = (timestamp: string, userId = 'one') =>
    `${JSON.stringify({ timestamp, userId })}\n`;
  const start = Date.parse('2026-09-06T00:00:00Z');
  const end = Date.parse('2026-09-07T00:00:00Z');

  it.each(['count', 'result-bytes', 'line-bytes', 'scan-bytes'])(
    'refuses an over-budget %s query and permits a later bounded query',
    async (kind) => {
      const root = makeTempDir('station-event-budget-');
      const file = join(root, 'events-2026-09-06.ndjson');
      const small = row('2026-09-06T12:00:00Z');
      const large =
        JSON.stringify({
          timestamp: '2026-09-06T12:00:00Z',
          userId: 'one',
          text: 'x'.repeat(900_000),
        }) + '\n';
      const content =
        kind === 'count'
          ? small.repeat(10_001)
          : kind === 'result-bytes'
            ? large.repeat(10)
            : kind === 'line-bytes'
              ? 'x'.repeat(1024 * 1024 + 1)
              : row('2026-09-06T12:00:00Z', 'other').repeat(700_000);
      await writeFile(file, content);
      const log = new RuntimeEventLog(root, logger);
      await expect(log.queryEvents(start, end, 'one')).rejects.toMatchObject({
        code: 'event_history_limit_exceeded',
      });
      await writeFile(file, small);
      expect(await log.queryEvents(start, end, 'one')).toHaveLength(1);
    },
  );

  it('skips unchanged disjoint files, but re-reads appended backfill and replaced files for each principal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'station-log-index-'));
    roots.push(root);
    const old = join(root, 'events-2026-09-01.ndjson');
    const recent = join(root, 'events-2026-09-06.ndjson');
    await writeFile(old, row('2026-09-01T12:00:00Z').repeat(20000));
    await writeFile(recent, row('2026-09-06T12:00:00Z'));
    const log = new RuntimeEventLog(root, logger);
    expect(await log.queryEvents(start, end, 'one')).toHaveLength(1);
    reads.length = 0;
    expect(await log.queryEvents(start, end, 'one')).toHaveLength(1);
    expect(reads).toEqual([recent]);
    // A filename cannot establish timestamp bounds. Even old files can grow
    // an in-window event, and the same index must not cache principal results.
    await appendFile(old, row('2026-09-06T13:00:00Z', 'two'));
    expect(await log.queryEvents(start, end, 'two')).toEqual([
      { timestamp: '2026-09-06T13:00:00Z', userId: 'two' },
    ]);
    expect(await log.queryEvents(start, end, 'one')).toHaveLength(1);
    const replacement = join(root, 'replacement');
    await writeFile(replacement, row('2026-09-06T14:00:00Z'));
    await rename(replacement, old);
    expect(await log.queryEvents(start, end, 'one')).toHaveLength(2);
    await rm(old);
    expect(await log.queryEvents(start, end, 'one')).toHaveLength(1);
  });

  it('finds backdated events in a newer file, including on repeated reads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'station-log-backfill-'));
    roots.push(root);
    await writeFile(
      join(root, 'events-2026-09-09.ndjson'),
      row('2026-09-06T12:00:00Z'),
    );
    const log = new RuntimeEventLog(root, logger);
    expect(await log.queryEvents(start, end, 'one')).toHaveLength(1);
    expect(await log.queryEvents(start, end, 'one')).toHaveLength(1);
  });

  it('distinguishes missing history from an unreadable log directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'station-log-error-'));
    roots.push(root);
    const path = join(root, 'history');
    const log = new RuntimeEventLog(path, logger);
    expect(await log.queryEvents(start, end, 'one')).toEqual([]);
    await writeFile(path, 'not a directory');
    await expect(log.queryEvents(start, end, 'one')).rejects.toMatchObject({
      code: 'ENOTDIR',
    });
  });
});

describe('bounded history pages', () => {
  it.each(['count', 'result-bytes', 'line-bytes', 'scan-bytes'])(
    'discloses %s truncation and remains bounded on a later read',
    async (kind) => {
      const root = makeTempDir('station-event-page-');
      const file = join(root, 'events-2026-09-06.ndjson');
      const row = (index: number, bytes = 0, userId = 'one') =>
        JSON.stringify({
          timestamp: new Date(1788696000000 + index).toISOString(),
          userId,
          index,
          text: 'x'.repeat(bytes),
        }) + '\n';
      const content =
        kind === 'count'
          ? Array.from({ length: 10_001 }, (_, n) => row(n))
              .reverse()
              .join('')
          : kind === 'result-bytes'
            ? Array.from({ length: 10 }, (_, n) => row(n, 900_000)).join('')
            : kind === 'line-bytes'
              ? row(0) + 'x'.repeat(1024 * 1024 + 1)
              : row(0) + row(1, 900_000, 'other').repeat(40);
      await writeFile(file, content);
      const log = new RuntimeEventLog(root, {
        debug() {},
        info() {},
        warn() {},
        error() {},
      });
      const page = await log.queryEvents(0, Date.now() + 1e12, 'one', {
        limit: kind === 'count' ? 500 : undefined,
      });
      expect(page.truncated).toBe(true);
      expect(page.events.length).toBeLessThanOrEqual(
        kind === 'count' ? 500 : 10_000,
      );
      expect(
        Buffer.byteLength(
          page.events.map((event) => JSON.stringify(event)).join('\n'),
        ),
      ).toBeLessThanOrEqual(8 * 1024 * 1024);
      if (kind === 'count') {
        expect(page.events[0]?.index).toBe(9501);
        expect(page.events.at(-1)?.index).toBe(10_000);
      }
      await writeFile(file, row(42));
      expect(
        await log.queryEvents(0, Date.now() + 1e12, 'one', {}),
      ).toMatchObject({ truncated: false, events: [{ index: 42 }] });
    },
  );

  it('applies visibility and dimensions before selecting the latest timestamps across files and backfill', async () => {
    const root = makeTempDir('station-event-tail-');
    const row = (index: number, visible: boolean) =>
      JSON.stringify({
        timestamp: new Date(1788696000000 + index).toISOString(),
        userId: 'one',
        index,
        visible,
      }) + '\n';
    await writeFile(
      join(root, 'events-2026-09-05.ndjson'),
      row(100, true) + row(1, true),
    );
    await writeFile(
      join(root, 'events-2026-09-06.ndjson'),
      row(90, true) + row(200, false) + row(2, true),
    );
    const log = new RuntimeEventLog(root, {
      debug() {},
      info() {},
      warn() {},
      error() {},
    });
    const page = await log.queryEvents(0, Date.now() + 1e12, 'one', {
      limit: 2,
      matches: (event) => event.visible,
    });
    expect(page.events.map((event) => event.index)).toEqual([90, 100]);
    expect(page.truncated).toBe(true);
  });
});

it('starts a scan-bounded history page at the recent end of a busy day', async () => {
  const root = makeTempDir('station-event-recent-tail-');
  const file = join(root, 'events-2026-09-06.ndjson');
  const large =
    JSON.stringify({
      timestamp: '2026-09-06T12:00:00Z',
      userId: 'other',
      text: 'x'.repeat(900_000),
    }) + '\n';
  await writeFile(
    file,
    large.repeat(40) +
      JSON.stringify({
        timestamp: '2026-09-06T23:00:00Z',
        userId: 'one',
        recent: true,
      }) +
      '\n',
  );
  const log = new RuntimeEventLog(root, {
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  expect(
    await log.queryEvents(0, Date.now() + 1e12, 'one', { limit: 1 }),
  ).toMatchObject({ truncated: true, events: [{ recent: true }] });
});

describe('RuntimeEventLog line integrity', () => {
  const quietLogger = () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  });
  const now = () => new Date('2026-11-12T12:00:00.000Z');
  const file = (root: string) => join(root, 'events-2026-11-12.ndjson');

  it('keeps every line valid when a large event is persisted concurrently with small ones', async () => {
    const root = makeTempDir('station-event-concurrent-');
    const log = new RuntimeEventLog(root, quietLogger(), { now });
    // Larger than Node's 512 KiB writeFile chunk, so an unserialized
    // appendFile is split across several writes that others can land between.
    const large = {
      timestamp: '2026-11-12T11:00:00.000Z',
      userId: 'u1',
      text: 'x'.repeat(3 * 1024 * 1024),
    };
    await Promise.all([
      log.persist(large),
      ...Array.from({ length: 50 }, (_, index) =>
        log.persist({
          timestamp: '2026-11-12T11:00:01.000Z',
          userId: 'u1',
          index,
        }),
      ),
    ]);
    const lines = (await readFile(file(root), 'utf8'))
      .split('\n')
      .filter(Boolean);
    const invalid = lines.filter((line) => {
      try {
        JSON.parse(line);
        return false;
      } catch {
        return true;
      }
    });
    expect(invalid).toHaveLength(0);
    expect(lines).toHaveLength(51);
  });

  it('keeps lines whole when the filesystem accepts only part of each write', async () => {
    const root = makeTempDir('station-event-short-writes-');
    const log = new RuntimeEventLog(root, quietLogger(), { now });
    shortWrites.maxBytes = 16;
    try {
      await Promise.all(
        Array.from({ length: 5 }, (_, index) =>
          log.persist({
            timestamp: '2026-11-12T11:00:00.000Z',
            userId: 'u1',
            index,
          }),
        ),
      );
    } finally {
      shortWrites.maxBytes = 0;
    }
    const lines = (await readFile(file(root), 'utf8'))
      .split('\n')
      .filter(Boolean);
    expect(lines.map((line) => JSON.parse(line).index)).toEqual([
      0, 1, 2, 3, 4,
    ]);
  });

  it('starts a new line after a torn tail left by a writer that died mid-line', async () => {
    const root = makeTempDir('station-event-torn-tail-');
    const torn = JSON.stringify({
      timestamp: '2026-11-12T10:00:00.000Z',
      userId: 'u1',
      'gen_ai.tool.call.arguments': { command: 'ls -la' },
    }).slice(0, 60);
    await writeFile(file(root), torn);
    const logger = quietLogger();
    const log = new RuntimeEventLog(root, logger, { now });
    await log.persist({
      timestamp: '2026-11-12T11:00:00.000Z',
      userId: 'u1',
      after: true,
    });

    await expect(
      log.queryEvents(0, Date.parse('2026-11-13T00:00:00.000Z'), 'u1'),
    ).resolves.toEqual([
      { timestamp: '2026-11-12T11:00:00.000Z', userId: 'u1', after: true },
    ]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('skips malformed lines with one warning per file per query', async () => {
    const root = makeTempDir('station-event-malformed-');
    const good = (index: number) =>
      JSON.stringify({
        timestamp: '2026-11-12T11:00:00.000Z',
        userId: 'u1',
        index,
      });
    await writeFile(
      file(root),
      [good(0), '{"a":"b{"c":1}', good(1), '{"a":1 "b":2}', '{"x', good(2)]
        .map((line) => `${line}\n`)
        .join(''),
    );
    await writeFile(
      join(root, 'events-2026-11-11.ndjson'),
      `{"broken\n${JSON.stringify({ timestamp: '2026-11-11T11:00:00.000Z', userId: 'u1', index: 3 })}\n`,
    );
    const logger = quietLogger();
    const log = new RuntimeEventLog(root, logger, { now });
    const end = Date.parse('2026-11-13T00:00:00.000Z');

    const page = await log.queryEvents(0, end, 'u1', { limit: 100 });
    expect(page.events.map((event) => event.index).sort()).toEqual([
      0, 1, 2, 3,
    ]);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      'Skipped malformed event lines',
      expect.objectContaining({ file: 'events-2026-11-12.ndjson', count: 3 }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'Skipped malformed event lines',
      expect.objectContaining({ file: 'events-2026-11-11.ndjson', count: 1 }),
    );

    await expect(log.queryEvents(0, end, 'u1')).resolves.toHaveLength(4);
    expect(logger.warn).toHaveBeenCalledTimes(4);
  });

  it('takes the words of a deleted chat out of every day, keeps its numbers, and touches no other chat', async () => {
    const directory = makeTempDir('event-log-forget-');
    const gone = { 'gen_ai.conversation.id': 'chat-1', 'trace.id': 'chat-1' };
    const other = {
      'gen_ai.conversation.id': 'chat-2',
      'gen_ai.tool.call.result':
        'about chat-1, by another chat: "gen_ai.conversation.id":"chat-1"',
    };
    const byTrace = {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.call.result': 'quokka, "quoted"',
      'trace.id': 'chat-1',
    };
    const old = join(directory, 'events-2026-12-01.ndjson');
    const lines = [
      { ...gone, 'gen_ai.operation.name': 'execute_tool', a: 'quokka' },
      {
        ...gone,
        'gen_ai.operation.name': 'chat',
        'station.reasoning.text': 'quokka',
        'gen_ai.usage.output_tokens': 7,
      },
      other,
      byTrace,
    ].map((line) => JSON.stringify(line));
    await writeFile(old, `${lines.join('\n')}\n{"trace.id":"chat-1","quok`);
    const log = new RuntimeEventLog(
      directory,
      {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
      // Pin the clock within 30 days of `events-2026-12-01.ndjson` (and on a
      // distinct day) so wall-clock retention does not prune the fixture file.
      { now: () => new Date('2026-12-15T12:00:00.000Z') },
    );
    const late = log.persist({ ...gone, 'station.artifacts': ['quokka'] });
    await log.forget(['chat-1']);
    await late;
    const names = await readdir(directory);
    expect(names).toHaveLength(2);
    const text = await Promise.all(
      names.map((name) => readFile(join(directory, name), 'utf8')),
    );
    expect(text.join('')).not.toContain('quok');
    const left = (await readFile(old, 'utf8')).trim().split('\n');
    expect(left.map((line) => JSON.parse(line))).toEqual([
      {
        ...gone,
        'gen_ai.operation.name': 'chat',
        'gen_ai.usage.output_tokens': 7,
      },
      other,
    ]);
    // Again, and with nothing to do, it leaves the files as they are.
    await log.forget(['chat-1', 'never-was']);
    expect((await readFile(old, 'utf8')).trim().split('\n')).toEqual(left);
    expect(await readdir(directory)).toEqual(names);
  });
});
