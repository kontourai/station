import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  downloadPinnedArtifact,
  PinnedArtifactError,
} from '../pinned-artifact.js';

const makeTempDir = trackTempDirs();

function served(body: Buffer): typeof fetch {
  return (async () => new Response(body)) as unknown as typeof fetch;
}

function pinned(body: Buffer, dest: string) {
  return {
    fetch: served(body),
    url: 'https://artifacts.test/a.tar.gz',
    dest,
    bytes: body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
    sourceName: 'Fixture',
  };
}

async function failure(
  promise: Promise<unknown>,
): Promise<PinnedArtifactError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PinnedArtifactError) return error;
    throw error;
  }
  throw new Error('the download did not fail');
}

describe('downloadPinnedArtifact', () => {
  test('streams the pinned bytes to the destination', async () => {
    const body = Buffer.alloc(3 * 1024 * 1024, 7);
    const dest = join(makeTempDir('pinned-artifact-'), 'a');
    await downloadPinnedArtifact(pinned(body, dest));
    expect(readFileSync(dest).equals(body)).toBe(true);
  });

  describe('forwarding', () => {
    const body = Buffer.alloc(64, 3);
    const FILES = 'files.test';
    /** Forwards the first address to `to`; `asked` is what was requested how. */
    function forwarding(to: string) {
      const asked: [string, string | undefined][] = [];
      const fetch = (async (url: string, init?: RequestInit) => {
        asked.push([String(url), init?.redirect]);
        return asked.length === 1
          ? new Response(null, { status: 302, headers: { location: to } })
          : new Response(body);
      }) as unknown as typeof globalThis.fetch;
      return { asked, fetch };
    }

    test('to the one host the pin names, once', async () => {
      const dest = join(makeTempDir('pinned-artifact-'), 'a');
      const { asked, fetch } = forwarding(`https://${FILES}/x?sig=1`);
      await downloadPinnedArtifact({
        ...pinned(body, dest),
        fetch,
        forwardsTo: FILES,
      });
      expect(readFileSync(dest).equals(body)).toBe(true);
      expect(asked).toEqual([
        ['https://artifacts.test/a.tar.gz', 'manual'],
        // Whoever answers there may not forward it once more.
        [`https://${FILES}/x?sig=1`, 'error'],
      ]);
    });

    test.each([
      'https://elsewhere.test/x',
      `https://${FILES}.elsewhere.test/x`,
      `http://${FILES}/x`,
      `https://someone@${FILES}/x`,
      `https://${FILES}:444/x`,
    ])('to %s: refused, and never asked', async (to) => {
      const dest = join(makeTempDir('pinned-artifact-'), 'a');
      const { asked, fetch } = forwarding(to);
      const error = await failure(
        downloadPinnedArtifact({
          ...pinned(body, dest),
          fetch,
          forwardsTo: FILES,
        }),
      );
      expect(error.reason).toBe('download-failed');
      expect(asked).toHaveLength(1);
      expect(existsSync(dest)).toBe(false);
    });

    test('nowhere, when the pin names no host', async () => {
      const dest = join(makeTempDir('pinned-artifact-'), 'a');
      const { asked, fetch } = forwarding(`https://${FILES}/x`);
      await failure(downloadPinnedArtifact({ ...pinned(body, dest), fetch }));
      expect(asked).toEqual([['https://artifacts.test/a.tar.gz', 'error']]);
    });
  });

  test('ends when it is stopped, in the middle of the body too', async () => {
    const dest = join(makeTempDir('pinned-artifact-'), 'a');
    const stopped = new AbortController();
    const slow = (async () =>
      new Response(
        new ReadableStream({
          start: (stream) => stream.enqueue(new Uint8Array(8)),
        }),
      )) as unknown as typeof fetch;
    const download = failure(
      downloadPinnedArtifact({
        ...pinned(Buffer.alloc(64), dest),
        fetch: slow,
        signal: stopped.signal,
        onProgress: () => stopped.abort(),
      }),
    );
    expect((await download).reason).toBe('download-failed');
  });

  // A write failure used to be an unhandled 'error' on the write stream,
  // which crashed the process (or left the backpressure wait pending).
  test('a destination that cannot be opened rejects with download-failed', async () => {
    const dest = join(makeTempDir('pinned-artifact-'), 'missing', 'a');
    const error = await failure(
      downloadPinnedArtifact(pinned(Buffer.alloc(64, 1), dest)),
    );
    expect(error.reason).toBe('download-failed');
    expect(error.message).toMatch(/ENOENT/);
  });

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'an unwritable destination directory rejects with download-failed, a backpressured body included',
    async () => {
      const dir = join(makeTempDir('pinned-artifact-'), 'locked');
      mkdirSync(dir);
      chmodSync(dir, 0o500);
      try {
        const error = await failure(
          downloadPinnedArtifact(
            pinned(Buffer.alloc(4 * 1024 * 1024, 2), join(dir, 'a')),
          ),
        );
        expect(error.reason).toBe('download-failed');
        expect(error.message).toMatch(/EACCES|EPERM/);
      } finally {
        chmodSync(dir, 0o700);
      }
    },
  );

  // Callers remove their staging directory as soon as the download rejects.
  // A refusal on the first chunk lands while the write stream is still
  // opening; settling before it closes let the file appear after that
  // removal (ENOTEMPTY, staging left behind) about half the time.
  test('a rejected download has closed its file before it settles', async () => {
    const base = makeTempDir('pinned-artifact-');
    for (let i = 0; i < 40; i++) {
      const staging = join(base, `s${i}`);
      mkdirSync(staging);
      const body = Buffer.alloc(31, 1);
      const error = await failure(
        downloadPinnedArtifact({
          ...pinned(body, join(staging, 'a')),
          bytes: 30,
        }),
      );
      expect(error.reason).toBe('size-mismatch');
      rmSync(staging, { recursive: true, force: true });
      await new Promise((resolve) => setTimeout(resolve, 2));
      expect(existsSync(staging)).toBe(false);
    }
  });

  test('an over-length body still rejects with size-mismatch', async () => {
    const body = Buffer.alloc(128, 3);
    const dest = join(makeTempDir('pinned-artifact-'), 'a');
    const error = await failure(
      downloadPinnedArtifact({ ...pinned(body, dest), bytes: 64 }),
    );
    expect(error.reason).toBe('size-mismatch');
  });
});
