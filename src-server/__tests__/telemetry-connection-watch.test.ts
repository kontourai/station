import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const FIVE_MINUTES = 5 * 60_000;
const START = '2026-12-26T08:00:00.000Z';
const at = (minutes: number) =>
  new Date(Date.parse(START) + minutes * 60_000).toISOString();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  vi.resetModules();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function collector(answer: () => Response | Promise<Response>) {
  const fetch = vi.fn(async (_url: string) => answer());
  vi.stubGlobal('fetch', fetch);
  const delivery = await import('../telemetry-delivery-state.js');
  const owner = delivery.beginOtelTelemetryDelivery('https://otel.example.com');
  owner.status.phase = 'initialized';
  const stop = delivery.watchOtelTelemetryConnection(owner);
  return { fetch, delivery, owner, stop };
}
const accepted = () =>
  new Response('{}', { headers: { 'content-type': 'application/json' } });

test('Station asks the collector only when nothing was really sent for a while', async () => {
  const { fetch, delivery, owner, stop } = await collector(accepted);
  await vi.advanceTimersByTimeAsync(FIVE_MINUTES - 1);
  delivery.beginOtelExport(owner, 'metrics')(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch, 'what was sent says it already').not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://otel.example.com/v1/traces',
    'https://otel.example.com/v1/metrics',
  ]);
  stop();
  await vi.advanceTimersByTimeAsync(4 * FIVE_MINUTES);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('a collector that stops answering is noted once, with the time it began, until it answers', async () => {
  let up = false;
  const { delivery, stop } = await collector(() => {
    if (!up) throw new TypeError('fetch failed');
    return accepted();
  });
  await vi.advanceTimersByTimeAsync(2 * FIVE_MINUTES);
  const down = delivery.getOtelTelemetryDeliveryStatus();
  expect(down.metrics.failingSince).toBe(at(5));
  expect(down.traces.failingSince).toBe(at(5));

  up = true;
  await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
  const back = delivery.getOtelTelemetryDeliveryStatus();
  expect(back.metrics.failingSince).toBeNull();
  expect(back.traces.failingSince).toBeNull();
  stop();
});

test('an accepted empty request does not hide that a real one was refused', async () => {
  const { delivery, owner, stop } = await collector(accepted);
  delivery.beginOtelExport(owner, 'traces')(false);
  await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
  const status = delivery.getOtelTelemetryDeliveryStatus();
  expect(status.probe.phase).toBe('ready');
  expect(status.traces.failingSince).toBe(at(0));
  expect(status.metrics.failingSince).toBeNull();
  delivery.beginOtelExport(owner, 'traces')(true);
  expect(
    delivery.getOtelTelemetryDeliveryStatus().traces.failingSince,
  ).toBeNull();
  stop();
});

test('the status names the host in use, never its credentials, path or query', async () => {
  const delivery = await import('../telemetry-delivery-state.js');
  expect(delivery.getOtelTelemetryDeliveryStatus()).not.toHaveProperty('host');
  delivery.beginOtelTelemetryDelivery(
    'https://someone:secret@otel.internal:4318/private?token=hidden',
  );
  const status = delivery.getOtelTelemetryDeliveryStatus();
  expect(status.host).toBe('otel.internal:4318');
  expect(JSON.stringify(status)).not.toMatch(/someone|secret|private|hidden/);
});
