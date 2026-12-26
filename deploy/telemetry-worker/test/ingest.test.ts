import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  call,
  countingLimiter,
  fakeReceiver,
  LITE_PATH,
  ping,
  post,
  provision,
  testEnv,
} from './helpers.ts';

// The Worker and the real LiteReceiver object over node:sqlite, reached
// through the same namespace binding and fetch protocol as on Cloudflare.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-04T12:00:00Z'));
});
afterEach(() => vi.useRealTimers());

const LITE = LITE_PATH;

test('a daily ping is accepted once, replays answer the same, and a changed payload conflicts', async () => {
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  const sent = ping({
    surfaces_today: ['web', 'cli'],
    engines_used_today: ['codex', 'claude'],
    engine_tokens_today: [
      { engine: 'codex', bucket: '100k-1M' },
      { engine: 'claude', bucket: '1-10k' },
    ],
  });
  const first = await post(env, LITE, sent);
  expect(first.status).toBe(202);
  expect(await first.json()).toEqual({ accepted: true });

  // Object order, set order and UUID letter case are the same ping.
  const reordered = Object.fromEntries(
    Object.entries({
      ...sent,
      event_id: sent.event_id.toUpperCase(),
      surfaces_today: [...sent.surfaces_today].reverse(),
      engines_used_today: [...sent.engines_used_today].reverse(),
      // Engine entries reversed, and each entry's keys swapped.
      engine_tokens_today: [...(sent.engine_tokens_today ?? [])]
        .reverse()
        .map(({ engine, bucket }) => ({ bucket, engine })),
    }).reverse(),
  );
  const replay = await post(env, LITE, reordered);
  expect(replay.status).toBe(202);
  expect(await replay.json()).toEqual({ accepted: true });
  expect(receiver.rows('SELECT count(*) AS n FROM lite_pings')).toEqual([
    { n: 1 },
  ]);

  const changed = await post(env, LITE, { ...sent, platform: 'darwin' });
  expect(changed.status).toBe(409);
  expect(await changed.json()).toEqual({ error: 'event_conflict' });
  expect(receiver.rows('SELECT rows FROM lite_capacity')).toEqual([
    { rows: 1 },
  ]);
});

test('refusals: channel mismatch, invalid fields, unknown and revoked sources', async () => {
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);

  // A channel the source does not list.
  const unlisted = await post(env, LITE, ping({ channel: 'dev' }));
  expect(unlisted.status).toBe(400);
  expect(await unlisted.json()).toEqual({ error: 'invalid_daily_ping' });
  const extra = await post(env, LITE, { ...ping(), secret: 'x' });
  expect(await extra.json()).toEqual({ error: 'invalid_daily_ping' });
  expect((await post(env, LITE, 'not json')).status).toBe(400);

  const unknown = await post(env, '/v1/lite/kontour-unknown-v1', ping());
  expect(unknown.status).toBe(401);
  expect(await unknown.json()).toEqual({ error: 'source_unauthorized' });

  const revoke = await call(
    env,
    `/v1/operator/lite/sources/${LITE.split('/').pop()}`,
    {
      method: 'DELETE',
      operator: true,
    },
  );
  expect(await revoke.json()).toEqual({ revoked: true });
  expect((await post(env, LITE, ping())).status).toBe(401);
  expect(receiver.rows('SELECT count(*) AS n FROM lite_pings')).toEqual([
    { n: 0 },
  ]);
});

test('bodies over 16 KiB are refused before the receiver is asked', async () => {
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  const before = receiver.state.requests;
  const big = JSON.stringify({ ...ping(), pad: 'x'.repeat(16384) });
  const declared = await post(env, LITE, big);
  expect(declared.status).toBe(413);
  expect(await declared.json()).toEqual({ error: 'body_too_large' });
  // Streamed without a length: refused as soon as the bytes pass the cap.
  const bytes = new TextEncoder().encode(big);
  const streamed = await call(env, LITE, {
    method: 'POST',
    body: new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 4096)
          controller.enqueue(bytes.slice(i, i + 4096));
        controller.close();
      },
    }),
    // @ts-expect-error Node's fetch needs this for a streamed request body.
    duplex: 'half',
  });
  expect(streamed.status).toBe(413);
  expect(receiver.state.requests).toBe(before);
  // Exactly at the cap is still read and judged on its content.
  const fits = await post(env, LITE, `${' '.repeat(16384 - 2)}{}`);
  expect(fits.status).toBe(400);
});

test('every feedback counts, and a wrong publisher is refused', async () => {
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  const feedback = {
    publisher: 'kontour',
    action: 'tier-lowered',
    reason: 'privacy',
  };
  for (const reason of ['privacy', 'other']) {
    const answer = await post(env, LITE, { ...feedback, reason });
    expect(answer.status).toBe(202);
    expect(await answer.json()).toEqual({ accepted: true });
  }
  expect(
    receiver.rows('SELECT reason FROM lite_feedback ORDER BY rowid'),
  ).toEqual([{ reason: 'privacy' }, { reason: 'other' }]);
  const wrongPublisher = await post(env, LITE, {
    ...feedback,
    publisher: 'operator',
  });
  expect(wrongPublisher.status).toBe(400);
});

test('the per-network edge limit refuses before the shared budget or the receiver', async () => {
  const receiver = fakeReceiver();
  const perIp = countingLimiter(1);
  const global = countingLimiter();
  const env = testEnv(receiver, {
    LITE_PER_IP_LIMITER: perIp,
    LITE_GLOBAL_LIMITER: global,
  });
  await provision(env);
  const before = receiver.state.requests;
  expect(
    (await post(env, LITE, ping(), { ip: '2001:db8:1:2:aaaa::1' })).status,
  ).toBe(202);
  const refused = await post(env, LITE, ping(), { ip: '2001:db8:1:2:bbbb::2' });
  expect(refused.status).toBe(429);
  expect(refused.headers.get('retry-after')).toBe('60');
  expect(await refused.json()).toEqual({ error: 'receiver_rate_limit' });
  // One /64 is one key; the refused request spent neither the global
  // budget nor a receiver request.
  expect(perIp.keys).toEqual(['2001:db8:1:2::/64', '2001:db8:1:2::/64']);
  expect(global.keys).toHaveLength(1);
  expect(receiver.state.requests).toBe(before + 1);
});

test('the global edge limit refuses too', async () => {
  const receiver = fakeReceiver();
  const env = testEnv(receiver, { LITE_GLOBAL_LIMITER: countingLimiter(0) });
  await provision(env);
  expect((await post(env, LITE, ping())).status).toBe(429);
  expect(receiver.rows('SELECT count(*) AS n FROM lite_pings')).toEqual([
    { n: 0 },
  ]);
});

test('the receiver is never told where a request came from', async () => {
  const receiver = fakeReceiver();
  const bodies: string[] = [];
  const fetch = receiver.object.fetch.bind(receiver.object);
  receiver.object.fetch = async (request: Request) => {
    bodies.push(
      JSON.stringify([...request.headers]) + (await request.clone().text()),
    );
    return fetch(request);
  };
  const env = testEnv(receiver);
  await provision(env);
  for (const body of [
    ping(),
    { publisher: 'kontour', action: 'tier-lowered', reason: 'privacy' },
  ])
    expect((await post(env, LITE, body, { ip: '192.0.2.44' })).status).toBe(
      202,
    );
  expect(bodies.length).toBeGreaterThanOrEqual(2);
  expect(bodies.join()).not.toContain('192.0.2');
  expect(bodies.join()).not.toContain('address"');
});

test('reports have one limit a day for everybody, and replays do not use it up', async () => {
  const receiver = fakeReceiver({ LITE_MAX_REPORTS_PER_DAY: '2' });
  const env = testEnv(receiver);
  await provision(env);
  const first = ping();
  for (const body of [first, first, ping()])
    expect((await post(env, LITE, body)).status).toBe(202);
  const refused = await post(env, LITE, ping(), { ip: '198.51.100.7' });
  expect(refused.status).toBe(429);
  expect(await refused.json()).toEqual({ error: 'lite_rate_limit' });
  // It is noon: the day has twelve hours left.
  expect(refused.headers.get('retry-after')).toBe('43200');
  expect((await post(env, LITE, first)).status).toBe(202);
  vi.setSystemTime(new Date('2026-11-05T00:00:01Z'));
  expect((await post(env, LITE, ping())).status).toBe(202);
});

test('feedback has one limit an hour for everybody and a short length, and outlasts a restart', async () => {
  const receiver = fakeReceiver({ LITE_MAX_FEEDBACK_PER_HOUR: '2' });
  const env = testEnv(receiver);
  await provision(env);
  const feedback = {
    publisher: 'kontour',
    action: 'tier-lowered',
    reason: 'privacy',
  };
  const long = await post(env, LITE, { ...feedback, note: 'x'.repeat(600) });
  expect(long.status).toBe(413);
  expect((await post(env, LITE, feedback)).status).toBe(202);
  expect((await post(env, LITE, feedback)).status).toBe(202);
  receiver.restart();
  const refused = await post(env, LITE, feedback, { ip: '198.51.100.7' });
  expect(refused.status).toBe(429);
  expect(refused.headers.get('retry-after')).toBe('3600');
  // Reports do not wait for it, and the next hour is open again.
  expect((await post(env, LITE, ping())).status).toBe(202);
  vi.setSystemTime(new Date('2026-11-04T13:00:00Z'));
  expect((await post(env, LITE, feedback)).status).toBe(202);
});

test('storage ceilings refuse with 507', async () => {
  const receiver = fakeReceiver({ LITE_MAX_ROWS: '1' });
  const env = testEnv(receiver);
  await provision(env);
  expect((await post(env, LITE, ping())).status).toBe(202);
  const full = await post(env, LITE, ping());
  expect(full.status).toBe(507);
  expect(await full.json()).toEqual({ error: 'storage_limit' });
});

test('only the documented routes answer', async () => {
  const env = testEnv(fakeReceiver());
  expect((await call(env, '/health/live')).status).toBe(200);
  for (const [method, path] of [
    ['GET', LITE],
    ['POST', '/v1/product/events'],
    ['GET', '/v1/publishers/kontour/aggregates'],
    ['GET', '/'],
    ['POST', '/v1/public/aggregates'],
  ])
    expect((await call(env, path, { method })).status).toBe(404);
  const page = await call(env, '/public/');
  expect(page.headers.get('content-security-policy')).toContain(
    "script-src 'self'",
  );
});

test('one source admits every channel it lists and refuses the rest', async () => {
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  const source = {
    id: 'station',
    publisher: 'kontour',
    channels: ['nightly', 'preview', 'stable'],
    registryIds: ['public.plugin'],
    releaseVersions: [],
    versionPolicy: 'semver',
  };
  const created = await post(env, '/v1/operator/lite/sources', source, {
    operator: true,
  });
  expect(created.status).toBe(201);
  for (const channel of ['nightly', 'preview', 'stable'])
    expect(
      (await post(env, '/v1/lite/station', ping({ channel }))).status,
    ).toBe(202);
  const dev = await post(env, '/v1/lite/station', ping({ channel: 'dev' }));
  expect(dev.status).toBe(400);
  expect(await dev.json()).toEqual({ error: 'invalid_daily_ping' });
  // The publisher still comes only from the source mapping.
  const feedback = await post(env, '/v1/lite/station', {
    publisher: 'operator',
    action: 'tier-lowered',
    reason: 'privacy',
  });
  expect(feedback.status).toBe(400);
  for (const channels of [
    [],
    ['stable', 'stable'],
    ['stable', 'beta'],
    'stable',
  ])
    expect(
      (
        await post(
          env,
          '/v1/operator/lite/sources',
          { ...source, id: 'other', channels },
          { operator: true },
        )
      ).status,
    ).toBe(400);
  // The single-channel field is replaced, not an alias.
  const { channels: _channels, ...legacy } = source;
  expect(
    (
      await post(
        env,
        '/v1/operator/lite/sources',
        { ...legacy, id: 'legacy', channel: 'stable' },
        { operator: true },
      )
    ).status,
  ).toBe(400);
  expect(receiver.rows('SELECT count(*) AS n FROM lite_pings')).toEqual([
    { n: 3 },
  ]);
});

test('an IPv6 header with a zone ID is not a client address', async () => {
  const receiver = fakeReceiver();
  const env = testEnv(receiver);
  await provision(env);
  expect((await post(env, LITE, ping(), { ip: 'fe80::1%eth0' })).status).toBe(
    202,
  );
  const diagnostics = await call(env, '/v1/operator/diagnostics', {
    operator: true,
  });
  expect(await diagnostics.json()).toEqual({ invalidClientIpHeaders: 1 });
});
