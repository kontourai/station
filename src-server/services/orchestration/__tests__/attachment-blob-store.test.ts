import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  AttachmentBlobStore,
  AttachmentRefusedError,
  isAttachmentBlobRef,
} from '../attachment-blob-store.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function base64Of(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

function blobFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((shard) =>
      readdirSync(join(root, shard.name)).map((name) =>
        join(root, shard.name, name),
      ),
    );
}

describe('AttachmentBlobStore', () => {
  let dir: string;
  let root: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'attachment-blobs-'));
    root = join(dir, 'attachments');
    vi.stubEnv('STATION_ATTACHMENT_RETENTION_DAYS', undefined);
    vi.stubEnv('STATION_ATTACHMENT_MAX_BYTES', undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  test('round-trips bytes through a digest-derived reference', () => {
    const store = new AttachmentBlobStore({ rootDir: root });
    const base64 = base64Of('a pasted screenshot');

    const ref = store.write(base64);

    expect(ref).toBe(
      `sha256-${createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex')}`,
    );
    expect(store.read(ref!)).toBe(base64);
  });

  test('stores identical bytes once, however many turns carry them', () => {
    const store = new AttachmentBlobStore({ rootDir: root });
    const base64 = base64Of('the same screenshot, pasted twice');

    const first = store.write(base64);
    const second = store.write(base64);

    expect(second).toBe(first);
    expect(blobFiles(root)).toHaveLength(1);
  });

  test('refuses a reference that is not a digest, without touching the filesystem', () => {
    const store = new AttachmentBlobStore({ rootDir: root });
    mkdirSync(join(root, '..'), { recursive: true });
    writeFileSync(join(dir, 'secret'), 'not an attachment');

    expect(store.read('../secret')).toBeUndefined();
    expect(store.read('sha256-../../secret')).toBeUndefined();
    expect(store.read('sha256-NOTHEX')).toBeUndefined();
    expect(isAttachmentBlobRef('sha256-../../secret')).toBe(false);
    expect(isAttachmentBlobRef(`sha256-${'a'.repeat(64)}`)).toBe(true);
  });

  test('refuses bytes whose digest does not match the reference they were fetched by', () => {
    const store = new AttachmentBlobStore({ rootDir: root });
    const ref = store.write(base64Of('original bytes'))!;
    const [path] = blobFiles(root);

    writeFileSync(path, Buffer.from('substituted bytes', 'utf8'));

    expect(store.read(ref)).toBeUndefined();
  });

  test('reports a missing blob rather than inventing bytes for it', () => {
    const store = new AttachmentBlobStore({ rootDir: root });
    const ref = store.write(base64Of('will be reclaimed'))!;

    rmSync(blobFiles(root)[0]);

    expect(store.read(ref)).toBeUndefined();
  });

  /** `days` since the blob was last stored or read. */
  const lastUsed = (ref: string, days: number, now: number) => {
    const digest = ref.slice('sha256-'.length);
    const when = new Date(now - days * DAY_MS);
    utimesSync(join(root, digest.slice(0, 2), digest), when, when);
  };
  /** Takes no room on disk, but counts with its full size. */
  const bigBlob = (bytes: number) => {
    const digest = 'ab'.repeat(32);
    mkdirSync(join(root, 'ab'), { recursive: true });
    writeFileSync(join(root, 'ab', digest), '');
    truncateSync(join(root, 'ab', digest), bytes);
    return `sha256-${digest}`;
  };

  test.each([
    ['unset', undefined],
    ['not a number', 'ninety'],
    ['zero', '0'],
  ])('without a limit (%s) nothing is removed by age or size', (_, limit) => {
    vi.stubEnv('STATION_ATTACHMENT_RETENTION_DAYS', limit);
    vi.stubEnv('STATION_ATTACHMENT_MAX_BYTES', limit);
    const now = Date.parse('2026-12-24T00:00:00.000Z');
    const store = new AttachmentBlobStore({ rootDir: root, now: () => now });
    const old = store.write(base64Of('a picture nobody opened since June'))!;
    lastUsed(old, 200, now);
    lastUsed(bigBlob(600 * 1024 * 1024), 200, now);

    // The next day's first write is where a limit would be applied.
    const later = new AttachmentBlobStore({
      rootDir: root,
      now: () => now + DAY_MS,
    });
    later.write(base64Of('a new picture'));
    later.applyRetention({ force: true });

    expect(blobFiles(root)).toHaveLength(3);
    expect(later.read(old)).toBe(
      base64Of('a picture nobody opened since June'),
    );
  });

  test('a number of days somebody set still removes older files, whatever their size', () => {
    vi.stubEnv('STATION_ATTACHMENT_RETENTION_DAYS', '30');
    const now = Date.parse('2026-12-24T00:00:00.000Z');
    const store = new AttachmentBlobStore({ rootDir: root, now: () => now });
    const old = store.write(base64Of('old'))!;
    lastUsed(old, 31, now);
    lastUsed(bigBlob(600 * 1024 * 1024), 29, now);
    store.applyRetention({ force: true });
    expect(store.read(old)).toBeUndefined();
    expect(blobFiles(root)).toHaveLength(1);
  });

  test('at a size somebody set new files are refused by its name, and none is removed', () => {
    vi.stubEnv('STATION_ATTACHMENT_MAX_BYTES', '500000000');
    const store = new AttachmentBlobStore({
      rootDir: root,
      disk: () => plenty,
    });
    expect(store.refusal(400_000_000)).toBeUndefined();
    bigBlob(400_000_000);
    expect(store.refusal(100_000_000)).toBeUndefined();
    const refusal = store.refusal(100_000_001);
    expect(refusal).toBeInstanceOf(AttachmentRefusedError);
    expect(refusal).toMatchObject({
      code: 'attachment_limit_reached',
      message: expect.stringMatching(
        /at most 500 MB of files, set with STATION_ATTACHMENT_MAX_BYTES\./,
      ),
    });
    store.applyRetention({ force: true });
    expect(blobFiles(root)).toHaveLength(1);
  });

  const GB = 1000 ** 3;
  const plenty = { totalBytes: 500 * GB, freeBytes: 100 * GB };
  test.each([
    ['plenty of room', plenty, false],
    [
      '2 GB left after it',
      { totalBytes: 500 * GB, freeBytes: 2 * GB + 10 },
      false,
    ],
    [
      'less than 2 GB left',
      { totalBytes: 500 * GB, freeBytes: 2 * GB + 9 },
      true,
    ],
    // 5% of 20 GB is 1 GB.
    [
      'more than 5% of a small disk',
      { totalBytes: 20 * GB, freeBytes: 1.2 * GB },
      false,
    ],
    [
      'less than 5% of a small disk',
      { totalBytes: 20 * GB, freeBytes: 0.9 * GB },
      true,
    ],
    ['a disk that can’t be read', undefined, false],
  ])('with %s a new file is refused: %s', (_, disk, refused) => {
    const store = new AttachmentBlobStore({ rootDir: root, disk: () => disk });
    // However much is stored already: there is no fixed total.
    bigBlob(600 * 1024 * 1024);
    expect(store.refusal(10)?.code).toBe(
      refused ? 'attachment_disk_low' : undefined,
    );
  });

  test('the disk is read where the files are, also before the first one', () => {
    const store = new AttachmentBlobStore({
      rootDir: join(root, 'not', 'there', 'yet'),
    });
    // More than any disk holds: refused only because its size was read.
    expect(store.refusal(Number.MAX_SAFE_INTEGER)?.code).toBe(
      'attachment_disk_low',
    );
  });

  test('unused blobs go after a week; one in use stays at any age', () => {
    const now = Date.parse('2026-12-24T00:00:00.000Z');
    const store = new AttachmentBlobStore({ rootDir: root, now: () => now });
    const [used, leftBehind, justStored] = ['used', 'left', 'new'].map(
      (text) => store.write(base64Of(text))!,
    ) as [string, string, string];
    lastUsed(used, 200, now);
    lastUsed(leftBehind, 8, now);
    lastUsed(justStored, 6, now);

    expect(store.removeUnused((ref) => ref === used)).toBe(1);

    expect(store.read(leftBehind)).toBeUndefined();
    expect(store.read(used)).toBeDefined();
    expect(store.read(justStored)).toBeDefined();
  });

  test('retention reclaims blobs older than the age ceiling and keeps the rest', () => {
    const now = Date.parse('2026-08-19T00:00:00.000Z');
    const store = new AttachmentBlobStore({
      rootDir: root,
      retention: { maxAgeDays: 30, maxBytes: 1024 * 1024 },
      now: () => now,
    });
    const oldRef = store.write(base64Of('an old attachment'))!;
    const freshRef = store.write(base64Of('a fresh attachment'))!;
    const oldPath = blobFiles(root).find((path) =>
      oldRef.endsWith(path.split('/').pop()!),
    )!;
    const aged = new Date(now - 45 * DAY_MS);
    utimesSync(oldPath, aged, aged);

    store.applyRetention({ force: true });

    expect(store.read(oldRef)).toBeUndefined();
    expect(store.read(freshRef)).toBeDefined();
  });

  test('a dedup hit re-dates the blob, so re-attaching an old image keeps it (#3374 fix round)', () => {
    let clock = Date.parse('2026-08-19T00:00:00.000Z');
    const store = new AttachmentBlobStore({
      rootDir: root,
      retention: { maxAgeDays: 30, maxBytes: 1024 * 1024 },
      now: () => clock,
    });
    const base64 = base64Of('an image attached long ago, and again today');
    const ref = store.write(base64)!;
    const [path] = blobFiles(root);
    const longAgo = new Date(clock - 45 * DAY_MS);
    utimesSync(path, longAgo, longAgo);

    // Re-attaching the same image is a dedup hit — nothing is written, so
    // only a deliberate re-dating can save it from the 30-day sweep.
    expect(store.write(base64)).toBe(ref);
    clock += 1;
    store.applyRetention({ force: true });

    expect(store.read(ref)).toBe(base64);
  });

  test('serving a blob re-dates it, so an open transcript keeps its images', () => {
    let clock = Date.parse('2026-08-19T00:00:00.000Z');
    const store = new AttachmentBlobStore({
      rootDir: root,
      retention: { maxAgeDays: 30, maxBytes: 1024 * 1024 },
      now: () => clock,
    });
    const ref = store.write(base64Of('an image someone is looking at'))!;
    const [path] = blobFiles(root);
    const longAgo = new Date(clock - 45 * DAY_MS);
    utimesSync(path, longAgo, longAgo);

    expect(store.read(ref)).toBeDefined();
    clock += 1;
    store.applyRetention({ force: true });

    expect(store.read(ref)).toBeDefined();
  });

  test('a write that cannot reach the disk reports failure instead of losing the bytes silently', () => {
    // A file where the shard directory must go: mkdir fails, so the store
    // must say so rather than return a reference to nothing.
    const store = new AttachmentBlobStore({ rootDir: root });
    const base64 = base64Of('unwritable');
    const digest = createHash('sha256')
      .update(Buffer.from(base64, 'base64'))
      .digest('hex');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, digest.slice(0, 2)), 'occupied');

    expect(store.write(base64)).toBeUndefined();
    expect(statSync(join(root, digest.slice(0, 2))).isFile()).toBe(true);
  });
});
