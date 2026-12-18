import { afterEach, expect, test, vi } from 'vitest';
import { getProjectCheckoutFreshness } from '../client/projects';

afterEach(() => vi.unstubAllGlobals());

// An answer from a Station that predates `upstreamCommit`.
const olderStale = {
  version: 'station.project-checkout-freshness/v1',
  status: 'stale',
  staleBecause: ['commits'],
  thresholds: { commits: 50, days: 14 },
  branch: 'main',
  upstream: 'origin/main',
  behind: 51,
  ahead: 0,
  updateCommand: 'git -C /work/alpha pull --ff-only',
  checkedAt: '2026-12-17T12:00:00.000Z',
};

function respond(status: number, body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json(body, { status }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

test('reads the comparison from its route, including an older Station’s answer without upstreamCommit', async () => {
  const fetch = respond(200, { success: true, data: olderStale });
  await expect(
    getProjectCheckoutFreshness('https://station.example', 'al pha'),
  ).resolves.toEqual(olderStale);
  expect(String(fetch.mock.calls[0][0])).toBe(
    'https://station.example/api/projects/al%20pha/checkout-freshness',
  );
});

test.each([
  [
    404,
    'the preview is off',
    {
      success: false,
      error: 'Enable Stale checkout warning.',
      code: 'feature_preview_disabled',
      previewId: 'stale-project-checkout',
    },
  ],
  [404, 'a shared member', { success: false, error: 'Project not found' }],
  [404, 'an older Station without the route', { error: 'Not Found' }],
  [501, 'a Station without a reader', { success: false, error: 'unavailable' }],
])('a %i (%s) is no warning, not a failure', async (status, _why, body) => {
  respond(status, body);
  await expect(
    getProjectCheckoutFreshness('https://station.example', 'alpha'),
  ).resolves.toBeNull();
});

test('any other failure, or a version it does not know, throws', async () => {
  respond(500, { success: false, error: 'storage unavailable' });
  await expect(
    getProjectCheckoutFreshness('https://station.example', 'alpha'),
  ).rejects.toThrow();
  respond(200, { success: true, data: { ...olderStale, version: 'v2' } });
  await expect(
    getProjectCheckoutFreshness('https://station.example', 'alpha'),
  ).rejects.toThrow('Invalid Project checkout freshness.');
});
