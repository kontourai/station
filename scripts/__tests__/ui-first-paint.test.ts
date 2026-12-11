import { describe, expect, it } from 'vitest';
import {
  compareFirstPaint,
  type FirstPaintRequest,
  type FirstPaintSample,
  summarizeFirstPaintRequests,
} from '../lib/ui-first-paint-measurement.mts';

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
  function sample(requests: number, encodedBytes: number): FirstPaintSample {
    return { requests, encodedBytes, assets: [], composerPaintMs: 10 };
  }

  it('uses the medians and accepts an unchanged profile despite an outlier', () => {
    const baseline = sample(4, 1400);
    const result = compareFirstPaint([
      { base: baseline, candidate: baseline },
      { base: baseline, candidate: sample(10, 3000) },
      { base: baseline, candidate: baseline },
    ]);
    expect(result.ok).toBe(true);
    expect(result.delta).toEqual({ requests: 0, encodedBytes: 0 });
  });

  it.each([
    [5, 1399, { requests: 1, encodedBytes: -1 }],
    [3, 1401, { requests: -1, encodedBytes: 1 }],
  ] as const)(
    'fails when either median regresses (%s requests and %s bytes)',
    (requests, bytes, delta) => {
      const result = compareFirstPaint([
        { base: sample(4, 1400), candidate: sample(requests, bytes) },
      ]);
      expect(result.ok).toBe(false);
      expect(result.delta).toEqual(delta);
    },
  );

  it('requires an odd number of complete pairs', () => {
    expect(() => compareFirstPaint([])).toThrow('complete pairs');
  });
});
