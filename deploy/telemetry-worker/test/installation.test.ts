import { createHash, randomUUID } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { INSTALLATION_PROTOCOL } from '../../../packages/contracts/src/installation-analytics.ts';
import {
  call,
  fakeReceiver,
  LITE_PATH,
  ping,
  post,
  provision,
  testEnv,
} from './helpers.ts';

const path = '/v1/installation/station';
const secret = 'c'.repeat(64);
const code = createHash('sha256').update(secret).digest('hex');
const report = (day: string) => ({
  protocol: INSTALLATION_PROTOCOL,
  day,
  code,
  eventId: randomUUID(),
  population: 'internal',
  channel: 'stable',
  platform: 'linux',
  version: '1.2.3',
  completed: 1,
  failed: 0,
  aborted: 0,
  enrollment: true,
});
afterEach(() => {
  vi.useRealTimers();
});
test('installation reports require the preview, reject content, deduplicate and erase without publishing', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-10T01:00:00Z');
  const worker = fakeReceiver();
  onTestFinished(() => worker.storage.db.close());
  const env = testEnv(worker);
  const row = report('2026-12-09');
  expect((await post(env, path, row)).status).toBe(404);
  env.INSTALLATION_ANALYTICS_ENABLED = 'true';
  for (const bad of [
    { prompt: 'content' },
    { day: '2026-12-10' },
    { day: '2026-12-02' },
    { completed: -1 },
    { code: 'invalid' },
    { version: 'custom' },
    { population: 'other' },
  ]) {
    expect((await post(env, path, { ...row, ...bad })).status).toBe(400);
  }
  expect((await post(env, path, row)).status).toBe(202);
  worker.restart();
  expect(await (await post(env, path, row)).json()).toEqual({
    accepted: row.eventId,
  });
  expect((await post(env, path, { ...row, completed: 2 })).status).toBe(409);
  expect(
    (await post(env, path, { ...row, eventId: randomUUID() })).status,
  ).toBe(409);
  expect(worker.rows('SELECT count(*) AS n FROM installation_days')).toEqual([
    { n: 1 },
  ]);
  expect(worker.rows('SELECT count(*) AS n FROM lite_pings')).toEqual([
    { n: 0 },
  ]);
  expect((await call(env, '/insights/data')).status).not.toBe(200);
  const erase = (key: string) =>
    call(env, path, { method: 'DELETE', body: JSON.stringify(key) });
  await erase('f'.repeat(64));
  expect(worker.rows('SELECT count(*) AS n FROM installation_days')).toEqual([
    { n: 1 },
  ]);
  env.INSTALLATION_ANALYTICS_ENABLED = 'false';
  expect(await (await erase(secret)).json()).toEqual({ erased: true });
  env.INSTALLATION_ANALYTICS_ENABLED = 'true';
  expect((await post(env, path, row)).status).toBe(410);
  expect(worker.rows('SELECT count(*) AS n FROM installation_days')).toEqual([
    { n: 0 },
  ]);
});
test('cohorts exclude immature days and use completed turns across distinct days', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const worker = fakeReceiver();
  onTestFinished(() => worker.storage.db.close());
  const env = testEnv(worker, { INSTALLATION_ANALYTICS_ENABLED: 'true' });
  for (const offset of [0, 1, 7, 30, 39, 40]) {
    const ms = Date.parse('2026-10-01') + offset * 86400000;
    vi.setSystemTime(ms + 86400000);
    expect(
      (
        await post(env, path, {
          ...report(new Date(ms).toISOString().slice(0, 10)),
          enrollment: offset === 0,
          completed: offset === 7 ? 0 : 2,
          failed: 1,
        })
      ).status,
    ).toBe(202);
  }
  const read = async () =>
    (await call(env, '/v1/operator/lite/insights', { operator: true })).json();
  const data = await read();
  expect(JSON.stringify(data)).not.toContain(code);
  expect(data.installations.cohorts).toContainEqual({
    population: 'internal',
    enrolled: 1,
    activated: 1,
    active: 1,
    returning: 1,
    retention: [
      { offset: 1, eligible: 1, returned: 1 },
      { offset: 7, eligible: 1, returned: 0 },
      { offset: 30, eligible: 1, returned: 1 },
    ],
  });
  expect(data.installations.weeklyRetention).toEqual(
    [1, 7, 30].map((offset) => ({
      population: 'internal',
      week: '2026-09-28',
      enrolled: 1,
      eligible: 1,
      offset,
      returned: offset === 7 ? 0 : 1,
    })),
  );
  expect(data.installations.versions).toHaveLength(6);
  expect(data.installations.versions).toContainEqual({
    day: '2026-10-08',
    population: 'internal',
    version: '1.2.3',
    reports: 1,
    active: 0,
  });
  expect(data.installations.versionsTruncated).toBe(false);
  expect(data.installations.cohorts[0]).toMatchObject({
    population: 'external',
    active: 0,
    returning: 0,
  });
  vi.setSystemTime('2027-03-01');
  await worker.object.alarm();
  expect(worker.rows('SELECT count(*) AS n FROM installation_days')).toEqual([
    { n: 0 },
  ]);
});
test('only the operator can reconcile known Lite events and only counts leave the receiver', async ({
  onTestFinished,
}) => {
  const worker = fakeReceiver();
  onTestFinished(() => worker.storage.db.close());
  const env = testEnv(worker);
  await provision(env);
  const row = ping();
  expect((await post(env, LITE_PATH, row)).status).toBe(202);
  const route = '/v1/operator/lite/reconcile';
  const ids = [row.event_id, randomUUID()];
  expect((await post(env, route, ids)).status).toBe(401);
  expect(
    (await post(env, route, [row.event_id, row.event_id], { operator: true }))
      .status,
  ).toBe(400);
  expect(
    await (await post(env, route, ids, { operator: true })).json(),
  ).toEqual({
    submitted: 2,
    days: [{ day: new Date().toISOString().slice(0, 10), matched: 1 }],
  });
});
