import { expect, test } from 'vitest';
import {
  noticesNaming,
  pinnedVersion,
  readNotices,
} from '../github-tool-advisory.mjs';

const notice = (range: string, patched: string | null, more = {}) => ({
  severity: 'low',
  summary: range,
  html_url: 'https://github.com/cli/cli/security/advisories/x',
  vulnerabilities: [
    { vulnerable_version_range: range, patched_versions: patched },
  ],
  ...more,
});

test.each([
  ['>= v2.97.0, <= v2.105.0', 'v2.106.0', '2.105.0', true],
  ['>= v2.97.0, <= v2.105.0', 'v2.106.0', '2.106.0', false],
  ['>= v2.97.0, <= v2.105.0', 'v2.106.0', '2.96.9', false],
  // Open at its end: the version that mends it decides.
  ['>= v2.10.0', 'v2.106.0', '2.108.0', false],
  ['>= v2.10.0', 'v2.106.0', '2.99.0', true],
  ['>= v2.10.0', null, '2.108.0', true],
  ['< 2.108.1', null, '2.108.0', true],
  ['2.108.0', null, '2.108.0', true],
])('%s, mended in %s: %s is named: %s', (range, patched, version, named) => {
  expect(noticesNaming(version, [notice(range, patched)])).toHaveLength(
    named ? 1 : 0,
  );
});

test('a withdrawn notice names nothing', () => {
  expect(
    noticesNaming('2.0.0', [
      notice('<= v3.0.0', null, { withdrawn_at: '2026-12-01T00:00:00Z' }),
    ]),
  ).toEqual([]);
});

test.each([
  ['no list', { message: 'rate limited' }],
  ['a range nobody can read', [notice('all of them', null)]],
  ['no versions', [{ ...notice('', null), vulnerabilities: [] }]],
])('%s is an error, not a clean answer', (_what, notices) => {
  expect(() => noticesNaming('2.0.0', notices as never)).toThrow();
});

test('every page is read, and the token stays at GitHub’s API', async () => {
  const asked: string[] = [];
  const pages = (next: string) => async (url: string | URL | Request) => {
    asked.push(String(url));
    return new Response(JSON.stringify([notice('<= v1.0.0', null)]), {
      headers: asked.length === 1 ? { link: `<${next}>; rel="next"` } : {},
    });
  };
  const second = 'https://api.github.com/second';
  expect(await readNotices(pages(second), 'token')).toHaveLength(2);
  expect(asked.at(-1)).toBe(second);
  asked.length = 0;
  await expect(
    readNotices(pages('https://elsewhere.test/'), 'token'),
  ).rejects.toThrow('another address');
  expect(asked).toHaveLength(1);
});

test('GitHub doesn’t answer: that is an error too', async () => {
  await expect(
    readNotices(async () => new Response('', { status: 403 }), ''),
  ).rejects.toThrow('HTTP 403');
});

test('the version is read from the pin itself', () => {
  expect(pinnedVersion()).toMatch(/^\d+\.\d+\.\d+$/);
  expect(() => pinnedVersion('const VERSION = next;')).toThrow();
});
