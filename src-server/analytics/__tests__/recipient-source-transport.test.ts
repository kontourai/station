import type { RequestOptions } from 'node:https';
import { expect, test, vi } from 'vitest';
import { pinnedSourceFetch } from '../recipient-source-read.js';

/**
 * What a source read hands `node:https`: the checked address through the
 * lookup, the source's name for the certificate and the Host header, no
 * pooled connection, certificate checking on. The plugin telemetry
 * transport works the same way (`plugin-telemetry-transport.test.ts`).
 */
const wire = vi.hoisted(() => ({
  status: 200,
  calls: [] as Array<{ url: URL; options: RequestOptions }>,
}));
vi.mock('node:https', async () => {
  const { EventEmitter } = await import('node:events');
  const { Readable } = await import('node:stream');
  return {
    request(
      url: URL,
      options: RequestOptions,
      receive: (response: unknown) => void,
    ) {
      return Object.assign(new EventEmitter(), {
        end() {
          wire.calls.push({ url, options });
          receive(
            Object.assign(Readable.from([Buffer.from('{"ok":true}')]), {
              statusCode: wire.status,
              headers: { 'content-type': 'application/json' },
            }),
          );
        },
      });
    },
  };
});

test('a source read connects to the checked address by the source’s name, with certificate checking on', async () => {
  const selected = { address: '203.0.113.10', family: 4 as const };
  const signal = new AbortController().signal;
  const response = await pinnedSourceFetch(
    'https://source.example.test/.well-known/station/v1',
    { signal, headers: { accept: 'application/json' } },
    selected,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(response.url).toBe(
    'https://source.example.test/.well-known/station/v1',
  );
  const call = wire.calls[0]!;
  expect(call.url.hostname).toBe('source.example.test');
  expect(call.options.servername).toBe('source.example.test');
  expect((call.options.headers as Record<string, string>).host).toBe(
    'source.example.test',
  );
  expect(call.options.agent).toBe(false);
  expect(call.options.rejectUnauthorized).toBe(true);
  expect(call.options.signal).toBe(signal);
  const looked = await new Promise<unknown>((resolve, reject) => {
    call.options.lookup!(
      'source.example.test',
      { all: true },
      (error, address) => (error ? reject(error) : resolve(address)),
    );
  });
  expect(looked).toEqual([selected]);
});

test('a redirect is answered as it came, never followed', async () => {
  wire.status = 302;
  const before = wire.calls.length;
  const response = await pinnedSourceFetch(
    'https://source.example.test/api/analytics/source-grant-export/x',
    { method: 'HEAD' },
    { address: '203.0.113.10', family: 4 },
  );
  expect(response.status).toBe(302);
  expect(response.ok).toBe(false);
  expect(wire.calls).toHaveLength(before + 1);
});

test('anything but HTTPS is refused before a connection', async () => {
  const before = wire.calls.length;
  await expect(
    pinnedSourceFetch(
      'http://source.example.test/',
      {},
      { address: '203.0.113.10', family: 4 },
    ),
  ).rejects.toThrow('Source transport is not authenticated HTTPS');
  expect(wire.calls).toHaveLength(before);
});
