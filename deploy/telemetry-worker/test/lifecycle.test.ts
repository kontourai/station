import { STATION_DAILY_FIELDS } from '@kontourai/station-contracts/product-telemetry';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { nextMaintenance } from '../src/receiver.ts';
import {
  call,
  fakeReceiver,
  LITE_PATH,
  ping,
  post,
  provision,
  testEnv,
} from './helpers.ts';

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

const LITE = LITE_PATH;
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const operator = async (env: ReturnType<typeof testEnv>, path: string) => {
  const response = await call(env, path, { operator: true });
  expect(response.status).toBe(200);
  return response.json();
};

/** Every row of every table. */
const everythingStored = (receiver: ReturnType<typeof fakeReceiver>) =>
  Object.fromEntries(
    receiver
      .rows("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .map(({ name }) => String(name))
      .map((name) => [
        name,
        receiver.rows(`SELECT * FROM "${name}"`).map((row) => ({ ...row })),
      ]),
  );

test('what a report leaves behind is the same whatever address it came from', async () => {
  const reports = [ping(), ping(), ping()];
  const feedback = {
    publisher: 'kontour',
    action: 'tier-lowered',
    reason: 'privacy',
  };
  const stored = async (addresses: readonly string[]) => {
    at('2026-11-04T08:00:00Z');
    const receiver = fakeReceiver();
    const env = testEnv(receiver);
    await provision(env);
    // The one random value a receiver starts with; the same for both here.
    receiver.storage.db.exec(
      `UPDATE lite_noise_key SET secret = '${'0'.repeat(64)}'`,
    );
    for (const [index, ip] of addresses.entries()) {
      const answer = await post(env, LITE, reports[index], { ip });
      expect(answer.status).toBe(202);
      expect((await post(env, LITE, feedback, { ip })).status).toBe(202);
    }
    const open = everythingStored(receiver);
    at('2026-11-05T00:30:00Z');
    await receiver.object.alarm();
    return { open, closed: everythingStored(receiver) };
  };
  const oneNetwork = await stored(['192.0.2.1', '192.0.2.1', '192.0.2.1']);
  const three = await stored(['198.51.100.7', '2001:db8:5:1::1', 'not an ip']);
  expect(oneNetwork.open.lite_pings).toHaveLength(3);
  expect(oneNetwork.open.lite_feedback).toHaveLength(3);
  expect(oneNetwork.closed.lite_marginals.length).toBeGreaterThan(0);
  expect(three).toEqual(oneNetwork);
});

test('a first start erases the coded addresses and the day key an earlier version stored', async () => {
  at('2026-11-04T08:00:00Z');
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  await post(env, LITE, ping());
  await post(env, LITE, {
    publisher: 'kontour',
    action: 'tier-lowered',
    reason: 'privacy',
  });
  const { db } = receiver.storage;
  db.exec(`UPDATE lite_pings SET client_hash = '${'a'.repeat(64)}'`);
  db.exec(`UPDATE lite_feedback SET client_hash = '${'b'.repeat(64)}'`);
  db.exec('CREATE TABLE lite_salts (day TEXT PRIMARY KEY, salt TEXT NOT NULL)');
  db.exec(`INSERT INTO lite_salts VALUES ('2026-11-04', '${'c'.repeat(64)}')`);
  db.exec('DELETE FROM lite_open_days');
  const before = JSON.stringify(everythingStored(receiver));
  for (const old of ['a', 'b', 'c']) expect(before).toContain(old.repeat(64));

  receiver.restart();
  // The day stays open and its report is still counted when it closes.
  expect((await post(env, LITE, ping())).status).toBe(202);
  const stored = JSON.stringify(everythingStored(receiver));
  for (const old of ['a', 'b', 'c'])
    expect(stored).not.toContain(old.repeat(64));
  expect(receiver.rows('SELECT day FROM lite_open_days')).toEqual([
    { day: '2026-11-04' },
  ]);
  at('2026-11-05T00:30:00Z');
  await receiver.object.alarm();
  const daily = await operator(env, '/v1/operator/lite/daily');
  expect(daily.contributorUnit).toBe('reports');
  expect(
    daily.marginals.find(
      (row: Record<string, string>) =>
        row.dimension === 'platform' && row.value === 'linux',
    ),
  ).toEqual({
    period: '2026-11-04',
    publisher: 'kontour',
    dimension: 'platform',
    value: 'linux',
    pings: '2',
    contributors: '2',
  });
});

test('closing a day erases what its counts were made from', async () => {
  at('2026-11-04T23:59:00Z');
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  await post(env, LITE, ping());
  expect(receiver.rows('SELECT day FROM lite_open_days')).toEqual([
    { day: '2026-11-04' },
  ]);

  // The next day's first arrival closes the day before any alarm runs.
  at('2026-11-05T00:00:02Z');
  await post(env, LITE, ping(), { ip: '192.0.2.1' });
  expect(receiver.rows('SELECT day FROM lite_open_days')).toEqual([
    { day: '2026-11-05' },
  ]);

  await receiver.object.alarm();
  expect(
    receiver.rows(
      'SELECT day, contributions IS NULL AS erased FROM lite_pings ORDER BY day',
    ),
  ).toEqual([
    { day: '2026-11-04', erased: 1 },
    { day: '2026-11-05', erased: 0 },
  ]);
  expect(receiver.storage.alarmAt()).toBe(nextMaintenance(Date.now()));
});

// The Worker trusts the platform clock. These guards only make a clock
// fault harmless to the data: one opening and one finalization per day.
// Refused pings are the accepted cost. Publication depends only on the clock
// and configuration, never on traffic.

test('a closed week with no arrivals is still published, so publication does not depend on traffic', async () => {
  at('2026-10-26T09:00:00Z');
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  at('2026-11-02T00:10:00Z');
  await receiver.object.alarm();
  expect(
    receiver.rows('SELECT week FROM lite_publications ORDER BY week'),
  ).toEqual([
    { week: '2026-10-05' },
    { week: '2026-10-12' },
    { week: '2026-10-19' },
    { week: '2026-10-26' },
  ]);
  // The same full fixed domain as a week with traffic, all noise.
  expect(
    receiver.rows(
      "SELECT count(*) AS n FROM lite_published WHERE week = '2026-10-26' AND dimension = 'channel'",
    ),
  ).toEqual([{ n: 3 }]);
});

test('a backward step into a day with no traffic is refused and keeps the real day open', async () => {
  at('2026-11-04T10:00:00Z');
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  expect((await post(env, LITE, ping(), { ip: '192.0.2.1' })).status).toBe(202);
  at('2026-11-02T10:00:00Z');
  const refused = await post(env, LITE, ping(), { ip: '192.0.2.2' });
  expect(refused.status).toBe(422);
  expect(await refused.json()).toEqual({ error: 'day_closed' });
  at('2026-11-04T11:00:00Z');
  expect((await post(env, LITE, ping(), { ip: '192.0.2.3' })).status).toBe(202);
  expect(receiver.rows('SELECT day FROM lite_open_days')).toEqual([
    { day: '2026-11-04' },
  ]);
});

test('a forward jump refuses the skipped days and keeps the jumped day open; its skipped weeks publish and stay frozen', async () => {
  at('2026-11-04T10:00:00Z');
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  expect((await post(env, LITE, ping(), { ip: '192.0.2.1' })).status).toBe(202);
  at('2027-01-04T10:00:00Z');
  expect((await post(env, LITE, ping(), { ip: '192.0.2.2' })).status).toBe(202);
  at('2027-01-04T11:00:05Z');
  await receiver.object.alarm();
  // Accepted under the trusted-clock assumption: the four closed weeks
  // before the jumped day are published from no data and stay frozen.
  expect(
    receiver.rows('SELECT week FROM lite_publications ORDER BY week'),
  ).toEqual([
    { week: '2026-12-07' },
    { week: '2026-12-14' },
    { week: '2026-12-21' },
    { week: '2026-12-28' },
  ]);
  // Corrected: every day up to the jumped one is refused until real time
  // reaches it; then the jumped day takes arrivals again.
  at('2026-11-05T10:00:00Z');
  const refused = await post(env, LITE, ping(), { ip: '192.0.2.3' });
  expect(refused.status).toBe(422);
  expect(await refused.json()).toEqual({ error: 'day_closed' });
  at('2027-01-04T12:00:00Z');
  expect((await post(env, LITE, ping(), { ip: '192.0.2.4' })).status).toBe(202);
  expect(receiver.rows('SELECT day FROM lite_open_days')).toEqual([
    { day: '2027-01-04' },
  ]);
});

test('an old finalized day stays closed after a jump past raw retention', async () => {
  at('2026-08-01T10:00:00Z');
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  expect((await post(env, LITE, ping())).status).toBe(202);
  at('2026-08-02T00:30:00Z');
  await receiver.object.alarm();
  const finalized = receiver.rows(
    "SELECT dimension, value, pings FROM lite_marginals WHERE day = '2026-08-01' ORDER BY dimension, value",
  );
  at('2026-12-01T00:30:00Z');
  await receiver.object.alarm();
  at('2026-08-01T12:00:00Z');
  expect((await post(env, LITE, ping())).status).toBe(422);
  expect(
    receiver.rows("SELECT day FROM lite_finalized WHERE day = '2026-08-01'"),
  ).toEqual([{ day: '2026-08-01' }]);
  expect(
    receiver.rows(
      "SELECT dimension, value, pings FROM lite_marginals WHERE day = '2026-08-01' ORDER BY dimension, value",
    ),
  ).toEqual(finalized);
});

test('a clock that steps back cannot reopen or refinalize a closed day', async () => {
  at('2026-11-04T10:00:00Z');
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  for (const ip of ['192.0.2.1', '192.0.2.2', '192.0.2.3'])
    expect((await post(env, LITE, ping(), { ip })).status).toBe(202);
  at('2026-11-05T00:30:00Z');
  await receiver.object.alarm();
  const marginals = () =>
    receiver.rows(
      "SELECT dimension, value, pings, clients FROM lite_marginals WHERE day = '2026-11-04' ORDER BY dimension, value",
    );
  const finalized = marginals();
  expect(finalized.find((row) => row.dimension === 'platform')).toEqual({
    dimension: 'platform',
    value: 'linux',
    pings: 3,
    clients: 3,
  });

  // The clock steps back into the closed day: refused with a content-free,
  // non-transient answer, and the day is not opened again.
  at('2026-11-04T23:00:00Z');
  const refused = await post(env, LITE, ping(), { ip: '192.0.2.1' });
  expect(refused.status).toBe(422);
  expect(await refused.json()).toEqual({ error: 'day_closed' });
  expect(
    receiver.rows(
      "SELECT count(*) AS n FROM lite_open_days WHERE day = '2026-11-04'",
    ),
  ).toEqual([{ n: 0 }]);
  at('2026-11-05T02:00:00Z');
  await receiver.object.alarm();
  expect(marginals()).toEqual(finalized);

  // Finalization is one-time: a pending row for a finalized day (from any
  // path) is erased but never replaces the day's marginals.
  const source = receiver.rows(
    'SELECT source_id, ping FROM lite_pings LIMIT 1',
  )[0];
  receiver.storage.db
    .prepare('INSERT INTO lite_pings VALUES (?, ?, ?, ?, ?, ?)')
    .run(
      String(source.source_id),
      crypto.randomUUID(),
      '2026-11-04',
      String(source.ping),
      null,
      '{"platform":["darwin"]}',
    );
  await receiver.object.alarm();
  expect(marginals()).toEqual(finalized);
  expect(
    receiver.rows(
      'SELECT count(*) AS n FROM lite_pings WHERE contributions IS NOT NULL',
    ),
  ).toEqual([{ n: 0 }]);
  const daily = await operator(env, '/v1/operator/lite/daily');
  expect(daily.finalizationDiagnostics.failures).toEqual([
    {
      period: '2026-11-04',
      publisher: 'kontour',
      stage: 'daily',
      code: 'day_already_finalized',
    },
  ]);
});

test('the alarm closes and counts a past day even when no request follows', async () => {
  at('2026-11-04T18:00:00Z');
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  await post(env, LITE, ping());
  at('2026-11-05T01:00:05Z');
  await receiver.object.alarm();
  expect(receiver.rows('SELECT count(*) AS n FROM lite_open_days')).toEqual([
    { n: 0 },
  ]);
  expect(
    receiver.rows(
      'SELECT count(*) AS n FROM lite_pings WHERE contributions IS NOT NULL',
    ),
  ).toEqual([{ n: 0 }]);
});

test('the alarm applies 90-day retention and keeps its own schedule', async () => {
  at('2026-08-01T10:00:00Z');
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  await post(env, LITE, ping());
  await post(env, LITE, {
    publisher: 'kontour',
    action: 'plugin-uninstalled',
    reason: 'other',
  });
  expect(receiver.storage.alarmAt()).toBe(Date.parse('2026-08-01T11:00:05Z'));

  // 2026-10-29 is the 90th UTC day counting 2026-08-01: still kept.
  at('2026-10-29T03:00:00Z');
  await post(env, LITE, ping());
  await receiver.object.alarm();
  expect(receiver.rows('SELECT count(*) AS n FROM lite_pings')).toEqual([
    { n: 2 },
  ]);

  at('2026-10-30T03:00:00Z');
  await receiver.object.alarm();
  expect(receiver.rows('SELECT day FROM lite_pings')).toEqual([
    { day: '2026-10-29' },
  ]);
  expect(receiver.rows('SELECT count(*) AS n FROM lite_feedback')).toEqual([
    { n: 0 },
  ]);
  expect(receiver.rows('SELECT rows FROM lite_capacity')).toEqual([
    { rows: 1 },
  ]);
  // Finalized history outlives raw retention, and so do the finalization
  // journal and closed-day records: they are what keeps an old day closed.
  expect(
    receiver.rows(
      "SELECT count(*) AS n FROM lite_marginals WHERE day = '2026-08-01'",
    )[0].n,
  ).toBeGreaterThan(0);
  expect(receiver.rows('SELECT day FROM lite_finalized ORDER BY day')).toEqual([
    { day: '2026-08-01' },
    { day: '2026-10-29' },
  ]);
  expect(receiver.storage.alarmAt()).toBe(Date.parse('2026-10-30T04:00:05Z'));
});

test('a closed week is published once over the fixed domain, and cursors are authenticated', async () => {
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  // A ping on the Monday of each of the four weeks before 2026-11-02.
  at('2026-10-05T09:00:00Z');
  await provision(env);
  for (const day of ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26']) {
    at(`${day}T09:00:00Z`);
    expect((await post(env, LITE, ping())).status).toBe(202);
  }
  at('2026-11-02T00:10:00Z');
  await receiver.object.alarm();
  const first = await call(env, '/v1/public/aggregates');
  expect(first.status).toBe(200);
  expect(first.headers.get('cache-control')).toMatch(/^public, max-age=\d+$/);
  const page = await first.json();
  expect(page.scope).toBe('weekly-fixed-domain-marginals');
  expect(page.cells).toHaveLength(200);
  const cells = [...page.cells];
  let cursor = page.nextCursor;
  while (cursor) {
    const next = await (
      await call(env, `/v1/public/aggregates?cursor=${cursor}`)
    ).json();
    cells.push(...next.cells);
    cursor = next.nextCursor;
  }
  // The last four closed weeks, each over every value of the fixed domain,
  // rare and zero values included.
  expect(new Set(cells.map((c) => c.week))).toEqual(
    new Set(['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26']),
  );
  const week = cells.filter((c) => c.week === '2026-10-26');
  expect(week.length * 4).toBe(cells.length);
  expect(
    week.some((c) => c.dimension === 'platform' && c.value === 'haiku'),
  ).toBe(true);
  expect(
    week.some((c) => c.dimension === 'version' && c.value === '1.2.3'),
  ).toBe(true);
  // Channel cells come from the source's provisioned channels: structural
  // zeros such as `unknown` or `dev` are not published.
  expect(
    week.filter((c) => c.dimension === 'channel').map((c) => c.value),
  ).toEqual(['nightly', 'preview', 'stable']);
  const published = receiver.rows(
    'SELECT * FROM lite_published ORDER BY dimension, value',
  );

  // A second pass never republishes, even when every input the published
  // week depends on changes: its exact counts and its publisher's catalog.
  receiver.storage.db
    .prepare(
      "UPDATE lite_marginals SET clients = clients + 1000, pings = pings + 1000 WHERE day >= '2026-10-26' AND day < '2026-11-02'",
    )
    .run();
  expect(
    (
      await post(
        env,
        '/v1/operator/lite/sources',
        {
          id: 'kontour-extra-v1',
          publisher: 'kontour',
          channels: ['stable'],
          registryIds: ['extra.plugin'],
          releaseVersions: ['9.9.9'],
        },
        { operator: true },
      )
    ).status,
  ).toBe(201);
  at('2026-11-02T05:00:00Z');
  await receiver.object.alarm();
  expect(
    receiver.rows('SELECT * FROM lite_published ORDER BY dimension, value'),
  ).toEqual(published);

  const forged = `${page.nextCursor.split('.')[0]}.${'A'.repeat(43)}`;
  const refused = await call(env, `/v1/public/aggregates?cursor=${forged}`);
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({ error: 'invalid_cursor' });
  expect(
    (await call(env, '/v1/public/aggregates?week=2026-10-26')).status,
  ).toBe(400);
});

test('operator routes refuse without the exact operator key', async () => {
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  for (const path of [
    '/v1/operator/lite/daily',
    '/v1/operator/lite/insights',
    '/v1/operator/storage',
  ]) {
    expect((await call(env, path)).status).toBe(401);
    expect(
      (await call(env, path, { operator: `sto_${'x'.repeat(43)}` })).status,
    ).toBe(401);
    expect(
      (await call(env, path, { operator: `stq_${'o'.repeat(43)}` })).status,
    ).toBe(401);
  }
  const refused = await post(
    env,
    '/v1/operator/lite/sources',
    {},
    { operator: 'wrong' },
  );
  expect(await refused.json()).toEqual({ error: 'operator_unauthorized' });
  expect(receiver.state.requests).toBe(0);
  // Without the secret, operator routes stay dark; ingestion still works.
  const dark = testEnv(receiver, { OPERATOR_KEY: undefined });
  expect(
    (await call(dark, '/v1/operator/lite/daily', { operator: true })).status,
  ).toBe(503);
  expect(
    (
      await call(env, '/v1/operator/lite/daily?publisher=kontour', {
        operator: true,
      })
    ).status,
  ).toBe(400);
  expect(
    (await call(env, '/v1/operator/storage', { operator: true })).status,
  ).toBe(200);
});

test('the insights JSON counts real pings per day, including the open day', async () => {
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  at('2026-10-30T10:00:00Z');
  await provision(env);
  await post(
    env,
    LITE,
    ping({ install_age_bucket: '0d', engines_used_today: ['claude', 'codex'] }),
  );
  await post(env, LITE, ping({ platform: 'darwin' }), { ip: '192.0.2.4' });
  at('2026-10-31T10:00:00Z');
  await receiver.object.alarm(); // finalizes 2026-10-30
  await post(env, LITE, ping({ first_active_this_week: false }));
  // 2026-10-31 is closed but not finalized when the dashboard reads it.
  at('2026-11-01T09:00:00Z');
  await post(env, LITE, ping({ install_age_bucket: '0d' }));
  await post(env, LITE, ping(), { ip: '192.0.2.5' });
  await post(env, LITE, ping(), { ip: '192.0.2.6' });

  const insights = await operator(env, '/v1/operator/lite/insights');
  expect(insights.today).toBe('2026-11-01');
  expect(insights.days[0]).toBe('2026-08-01');
  expect(insights.days.at(-1)).toBe('2026-11-01');
  expect(insights.provisionalDays).toEqual(['2026-10-31', '2026-11-01']);
  expect(insights.totals.slice(-3)).toEqual([2, 1, 3]);
  const last3 = (dimension: string, value: string) =>
    insights.dimensions[dimension][value].slice(-3);
  expect(last3('install_age_bucket', '0d')).toEqual([1, 0, 1]);
  expect(last3('platform', 'darwin')).toEqual([1, 0, 0]);
  expect(last3('engines_used_today', 'claude')).toEqual([1, 0, 0]);
  expect(last3('first_active_this_week', 'false')).toEqual([0, 1, 0]);
  expect(last3('engine_connect_failures', 'codex:2-3')).toEqual([2, 1, 3]);
  // Every non-envelope contract field is a dimension, so a field added to
  // STATION_DAILY_FIELDS appears here without receiver changes.
  const sent = Object.keys(ping()).filter(
    (field) => field !== 'event' && field !== 'event_id',
  );
  expect(Object.keys(insights.dimensions).sort()).toEqual(
    sent.filter((field) => field in STATION_DAILY_FIELDS).sort(),
  );
  expect((await call(env, '/v1/operator/lite/insights')).status).toBe(401);
});
