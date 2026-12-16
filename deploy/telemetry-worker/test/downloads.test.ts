import { afterEach, expect, test, vi } from 'vitest';
import { call, fakeReceiver, testEnv } from './helpers.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
test('daily public snapshots keep immutable asset IDs, skip partial sources and never include telemetry', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-01T12:00Z');
  const settings = { DISTRIBUTION_HISTORY_ENABLED: 'true' };
  const receiver = fakeReceiver(settings);
  onTestFinished(() => receiver.storage.db.close());
  const env = testEnv(receiver, settings);
  let id = 1;
  let complete = false;
  const fetch = vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.hostname === 'api.npmjs.org') {
      const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      return Response.json({
        package: '@kontourai/station-cli',
        start: day,
        end: day,
        downloads: 9,
      });
    }
    if (url.pathname.endsWith('/nightly-desktop'))
      return Response.json({
        id: 11,
        draft: false,
        tag_name: 'nightly-desktop',
      });
    const assets = [
      { id, name: 'station-nightly-macos-aarch64.dmg', download_count: 4 },
      { id: 8, name: 'checksum.txt', download_count: 800 },
    ];
    if (complete)
      assets.push({
        id: 10,
        name: 'station-nightly-windows-x86_64-setup.exe',
        download_count: 5,
      });
    return Response.json(assets);
  });
  vi.stubGlobal('fetch', fetch);
  const read = async () => (await call(env, '/v1/public/downloads')).json();
  await receiver.object.alarm();
  expect(await read()).toEqual({ snapshots: [] });
  complete = true;
  await receiver.object.alarm();
  receiver.restart();
  await receiver.object.alarm();
  expect(fetch).toHaveBeenCalledTimes(6);
  id = 2;
  vi.setSystemTime('2026-12-02T12:00Z');
  await receiver.object.alarm();
  const data = await read();
  expect(data.snapshots).toHaveLength(2);
  expect(data.snapshots[0]).toEqual({
    day: '2026-12-01',
    cliDay: '2026-11-30',
    cli: 9,
    assets: [
      { platform: 'macOS', id: 1, downloads: 4 },
      { platform: 'Windows', id: 10, downloads: 5 },
    ],
  });
  expect(data.snapshots[1].assets[0].id).toBe(2);
});
