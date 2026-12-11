import { describe, expect, it } from 'vitest';
import {
  firstPaintApprovalSource,
  firstPaintLabelApproved,
} from '../lib/ui-first-paint-approval.mjs';
import {
  compareFirstPaint,
  type FirstPaintRequest,
  type FirstPaintSample,
  summarizeFirstPaintRequests,
} from '../lib/ui-first-paint-measurement.mjs';

const origin = 'http://127.0.0.1:43123';
const beforePaint = (
  pathname: string,
  type: string,
  overrides: Partial<FirstPaintRequest> = {},
): FirstPaintRequest => ({
  url: origin + pathname,
  type,
  startedMs: 90,
  response: {
    status: 200,
    mimeType: 'text/javascript',
    headers: { 'Content-Length': '145', 'content-encoding': 'br' },
  },
  ...overrides,
});

describe('cold Home request accounting', () => {
  it('charges full encoded bodies for preloads, prefetches, and duplicate network requests before the marker', () => {
    const result = summarizeFirstPaintRequests(
      [
        beforePaint('/entry.js', 'Script'),
        beforePaint('/favicon.png', 'Image', {
          response: undefined,
          failure: 'net::ERR_ABORTED',
        }),
        beforePaint('/preload.mjs?rev=2', 'Script'),
        beforePaint('/prefetch.js', 'Prefetch'),
        beforePaint('/prefetch.js', 'Other', { failure: 'net::ERR_ABORTED' }),
        beforePaint('/extensionless', 'Other'),
        beforePaint('/at-paint.js', 'Script', { startedMs: 100 }),
        beforePaint('/later.js', 'Script', {
          startedMs: 101,
          response: undefined,
        }),
        beforePaint('/theme.css', 'Stylesheet', {
          response: {
            status: 200,
            mimeType: 'text/css',
            headers: { 'content-length': 27 },
          },
        }),
      ],
      origin,
      100,
      30,
    );
    expect(result.requests).toBe(5);
    expect(result.encodedBytes).toBe(725);
    expect(result.assets.map(({ path }) => path)).toEqual([
      '/entry.js',
      '/preload.mjs?rev=2',
      '/prefetch.js',
      '/prefetch.js',
      '/extensionless',
    ]);
  });

  it.each([
    { response: undefined },
    {
      response: {
        status: 200,
        mimeType: 'text/javascript',
        headers: { 'content-length': '14.5' },
      },
    },
    {
      response: {
        status: 304,
        mimeType: 'text/javascript',
        headers: { 'content-length': '145' },
      },
    },
    { response: undefined, failure: 'net::ERR_ABORTED' },
  ])('refuses an unmeasurable early JavaScript response (%j)', (overrides) => {
    expect(() =>
      summarizeFirstPaintRequests(
        [
          beforePaint('/entry.js', 'Script'),
          beforePaint('/prefetch.js', 'Prefetch', overrides),
        ],
        origin,
        100,
        30,
      ),
    ).toThrow(/Incomplete pre-paint JavaScript response: \/prefetch\.js/);
  });

  it('refuses an external pre-paint script outside the fixture', () => {
    expect(() =>
      summarizeFirstPaintRequests(
        [
          beforePaint('/entry.js', 'Script', {
            url: 'https://example.test/entry.js',
          }),
        ],
        origin,
        100,
        30,
      ),
    ).toThrow(/External request before Home paint/);
  });
});

describe('cold Home comparison', () => {
  const sample = (...assets: [string, number][]): FirstPaintSample => ({
    requests: assets.length,
    encodedBytes: assets.reduce((sum, [, bytes]) => sum + bytes, 0),
    assets: assets.map(([path, encodedBytes]) => ({
      path,
      encodedBytes,
      encoding: 'br',
    })),
    composerPaintMs: 10,
  });
  const sizeOf = ({
    path,
    encodedBytes,
  }: FirstPaintSample['assets'][number]) => ({
    identity: path.replace(/-[a-f0-9]{8}\.js$/, '.js'),
    normalizedBytes: encodedBytes,
  });
  const summarize = (base: FirstPaintSample[], candidate: FirstPaintSample[]) =>
    compareFirstPaint(
      base.map((item, index) => ({ base: item, candidate: candidate[index] })),
      sizeOf,
      sizeOf,
    );

  it('charges an identity at four starts and ignores a three-start boundary asset', () => {
    const base = sample(['/entry-12345678.js', 100]);
    const candidate = sample(['/entry-abcdefab.js', 100]);
    const boundary = ['/boundary.js', 20] as const;
    const result = summarize(
      Array(7).fill(base),
      Array.from({ length: 7 }, (_, i) =>
        i < 3 ? sample(['/entry-abcdefab.js', 100], [...boundary]) : candidate,
      ),
    );
    expect(result.ok).toBe(true);
    expect(result.delta).toEqual({ requests: 0, encodedBytes: 0 });
    expect(
      result.candidate.assets.find(
        ({ identity }) => identity === '/boundary.js',
      )?.starts,
    ).toBe(3);

    const regressed = summarize(
      Array(7).fill(base),
      Array.from({ length: 7 }, (_, i) =>
        i < 4 ? sample(['/entry-abcdefab.js', 100], [...boundary]) : candidate,
      ),
    );
    expect(regressed.ok).toBe(false);
    expect(regressed.delta).toEqual({ requests: 1, encodedBytes: 20 });
    expect(regressed.assets).toEqual([
      {
        identity: '/boundary.js',
        occurrence: 1,
        baseStarts: 0,
        candidateStarts: 4,
        baseBytes: 0,
        candidateBytes: 20,
      },
    ]);
  });

  it('charges a repeated early request only if the repeat also reaches the threshold', () => {
    const base = sample(['/entry.js', 100]);
    const repeated = sample(['/entry.js', 100], ['/entry.js', 100]);
    const result = summarize(Array(7).fill(base), [
      base,
      repeated,
      repeated,
      repeated,
      base,
      repeated,
      base,
    ]);
    expect(result.ok).toBe(false);
    expect(result.delta).toEqual({ requests: 1, encodedBytes: 100 });
  });

  it('fails on bytes alone when the same number of requests starts', () => {
    const result = summarize(
      Array(7).fill(sample(['/entry.js', 100])),
      Array(7).fill(sample(['/entry.js', 101])),
    );
    expect(result.ok).toBe(false);
    expect(result.delta).toEqual({ requests: 0, encodedBytes: 1 });
  });

  it('requires at least one pair', () => {
    expect(() => compareFirstPaint([], sizeOf, sizeOf)).toThrow(
      'complete pairs',
    );
  });
});

describe('cold Home approval', () => {
  it('accepts queue attribution only for the exact head and a single queued PR', () => {
    const base = 'a'.repeat(40);
    const head = 'b'.repeat(40);
    const event = {
      action: 'checks_requested',
      merge_group: {
        head_ref: `refs/heads/gh-readonly-queue/main/pr-6244-${base}`,
        base_ref: 'refs/heads/main',
        base_sha: base,
        head_sha: head,
      },
    };
    expect(firstPaintApprovalSource(event, head, () => 1)).toBe(6244);
    expect(firstPaintApprovalSource(event, head, () => 2)).toBeNull();
    expect(firstPaintApprovalSource(event, base, () => 1)).toBeNull();
    expect(
      firstPaintApprovalSource({ action: 'checks_requested' }, head, () => 1),
    ).toBeNull();
  });

  it('requires the current approval label to have come from an approved maintainer', () => {
    const maintainers = new Set(['maintainer']);
    const labeled = {
      event: 'labeled',
      label: { name: 'first-paint-approved' },
      actor: { login: 'Maintainer' },
    };
    const unlabeled = { ...labeled, event: 'unlabeled' };
    const reapplied = { ...labeled, actor: { login: 'triager' } };
    expect(firstPaintLabelApproved([labeled], maintainers)).toBe(true);
    expect(firstPaintLabelApproved([labeled, unlabeled], maintainers)).toBe(
      false,
    );
    expect(
      firstPaintLabelApproved([labeled, unlabeled, reapplied], maintainers),
    ).toBe(false);
  });
});
