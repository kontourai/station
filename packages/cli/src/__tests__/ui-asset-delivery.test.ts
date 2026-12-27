import { EventEmitter, once } from 'node:events';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import {
  brotliCompressSync,
  brotliDecompressSync,
  gunzipSync,
  gzipSync,
} from 'node:zlib';
import { uiDocumentContentSecurityPolicy } from '@kontourai/station-shared/ui-document-policy';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs';
import { buildUiServerScript } from '../commands/lifecycle';

// Execute the serialized production listener, including its standalone imports.
describe('built UI asset delivery', () => {
  const makeTempDir = trackTempDirs();
  const processEvents: EventEmitter[] = [];
  function fixtureProcess() {
    const events = new EventEmitter();
    processEvents.push(events);
    return {
      ...process,
      env: { ...process.env, STATION_INTERNAL_API_TOKEN: 'fixture-only' },
      once: events.once.bind(events),
    };
  }
  let dir: string;
  let server: http.Server;
  let port: number;
  const content = Buffer.from(
    'export const station = "asset delivery";\n'.repeat(100),
  );
  const asset = '/assets/main-AbCd1234.js';
  beforeEach(async () => {
    dir = makeTempDir('station-ui-delivery-');
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<head></head><body>Station</body>');
    writeFileSync(join(dir, asset), content);
    writeFileSync(join(dir, `${asset}.br`), brotliCompressSync(content));
    writeFileSync(join(dir, `${asset}.gz`), gzipSync(content));
    writeFileSync(join(dir, 'startup-theme.js'), content);
    const nodeRequire = createRequire(import.meta.url);
    runInNewContext(
      buildUiServerScript({
        uiDir: dir,
        uiPort: 0,
        upstreamPort: 1,
        host: '127.0.0.1',
        apiBaseOverride: 'http://127.0.0.1:52783',
      }),
      {
        process: fixtureProcess(),
        setTimeout,
        clearTimeout,
        require(name: string) {
          if (name !== 'http') return nodeRequire(name);
          return {
            ...http,
            createServer: (...args: Parameters<typeof http.createServer>) => {
              server = http.createServer(...args);
              return server;
            },
          };
        },
      },
    );
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing UI listener');
    port = address.port;
  });
  afterEach(async () => {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
    for (const events of processEvents.splice(0)) {
      expect(events.listenerCount('exit')).toBe(1);
      events.emit('exit');
      expect(events.listenerCount('exit')).toBe(0);
    }
  });
  const request = (
    url: string,
    headers: Record<string, string> = {},
    method = 'GET',
  ) =>
    new Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
      body: Buffer;
    }>((resolve, reject) => {
      const client = http.request(
        { host: '127.0.0.1', port, path: url, headers, method },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () =>
            resolve({
              status: response.statusCode!,
              headers: response.headers,
              body: Buffer.concat(chunks),
            }),
          );
        },
      );
      client.on('error', reject);
      client.end();
    });

  it('serialized UI listener keeps an idle connection across a poll interval', async () => {
    // Node's default closes after 5 s, so a phone polling every 10 s paid a
    // new connection per poll.
    expect(server.keepAliveTimeout).toBe(65_000);
    const response = await request(asset, { Connection: 'keep-alive' });
    expect(response.headers['keep-alive']).toBe('timeout=65');
  });
  it('serialized UI listener retains keep-alive when an early proxy error races body end', async () => {
    server.keepAliveTimeout = 100;
    server.keepAliveTimeoutBuffer = 0;
    const closed = await new Promise<boolean>((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      const guard = setTimeout(() => {
        resolve(false);
        socket.destroy();
      }, 700);
      socket.once('data', () => setTimeout(() => socket.write('B'), 20));
      socket.once('close', () => {
        clearTimeout(guard);
        resolve(true);
      });
      socket.once('error', reject);
      socket.write(
        'POST /api/ordinary HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\nA',
      );
    });
    expect(closed).toBe(true);
  });
  it('serialized UI listener keeps bodyless socket inactivity unchanged', async () => {
    expect(server.requestTimeout).toBeGreaterThan(0);
    expect(server.headersTimeout).toBeLessThanOrEqual(60_000);
    let timeout: number | undefined;
    server.once('request', (req) => {
      timeout = req.socket.timeout;
    });
    expect((await request(asset)).status).toBe(200);
    expect(timeout ?? 0).toBe(0);
  });
  it('media response deadlines survive the UI proxy while ordinary wedged requests stay bounded', async () => {
    // Slow, but there. From `wedged` on it answers nobody, not even whether
    // it is still there, so waiting for it any longer helps nobody.
    let wedged = false;
    const upstream = http.createServer((req, res) => {
      req.resume();
      if (wedged) return;
      req.once('end', () => {
        const timer = setTimeout(
          () => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{"success":true}');
          },
          req.url?.includes('/walkthroughs/import') ? 900 : 600,
        );
        res.once('close', () => clearTimeout(timer));
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    const upstreamPort = (upstream.address() as import('node:net').AddressInfo)
      .port;
    const original = http.request.bind(http);
    const patchedHttp = {
      ...http,
      request(
        options: http.RequestOptions,
        callback: (res: http.IncomingMessage) => void,
      ) {
        const client = original(
          { ...options, timeout: Number(options.timeout) / 100 },
          callback,
        );
        const set = client.setTimeout.bind(client);
        client.setTimeout = (ms: number, cb?: () => void) => set(ms / 100, cb);
        return client;
      },
    };
    // The silence it allows and the pause between two questions, 100 times as
    // short, like the idle time above, on a clock that runs as much faster.
    const shortened = (ms: number) => {
      if (ms >= 299_000 && ms <= 300_000) return 120;
      return ms === 30_000 || ms === 10_000 ? ms / 100 : ms;
    };
    const began = Date.now();
    class FastDate extends Date {
      static override now() {
        return began + (Date.now() - began) * 100;
      }
    }
    let proxy!: http.Server;
    runInNewContext(
      buildUiServerScript({
        uiDir: dir,
        uiPort: 0,
        upstreamPort,
        host: '127.0.0.1',
      }),
      {
        process: fixtureProcess(),
        setTimeout: (
          fn: (...args: unknown[]) => void,
          ms: number,
          ...args: unknown[]
        ) => setTimeout(fn, shortened(ms), ...args),
        clearTimeout,
        Date: FastDate,
        require(name: string) {
          if (name !== 'http') return createRequire(import.meta.url)(name);
          return {
            ...patchedHttp,
            createServer: (...args: Parameters<typeof http.createServer>) =>
              (proxy = http.createServer(...args)),
          };
        },
      },
    );
    await once(proxy, 'listening');
    const port = (proxy.address() as import('node:net').AddressInfo).port;
    try {
      expect(
        (
          await fetch(`http://127.0.0.1:${port}/api/transcription?format=wav`, {
            method: 'POST',
            body: 'audio',
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await fetch(
            `http://127.0.0.1:${port}/api/mobile-devices/projects/alpha/device-artifacts/upload?platform=android`,
            {
              method: 'POST',
              body: 'apk',
            },
          )
        ).status,
      ).toBe(200);
      let tail: ReturnType<typeof setTimeout> | undefined;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1]));
          tail = setTimeout(() => {
            controller.enqueue(new Uint8Array([2]));
            controller.close();
          }, 450);
        },
        cancel() {
          clearTimeout(tail);
        },
      });
      expect(
        (
          await fetch(
            `http://127.0.0.1:${port}/api/projects/alpha/walkthroughs/import?filename=review.mp4`,
            { method: 'POST', body, duplex: 'half' } as RequestInit,
          )
        ).status,
      ).toBe(200);
      wedged = true;
      const asked = performance.now();
      const ordinary = await fetch(`http://127.0.0.1:${port}/api/ordinary`, {
        method: 'POST',
        body: 'json',
      });
      expect(ordinary.status).toBe(504);
      // Station's own words, not some proxy's; it answered before, so it isn't
      // called "starting".
      expect(await ordinary.json()).toEqual({
        ready: false,
        status: 'unavailable',
      });
      // Long before the longest wait for a Station that does answer.
      expect(performance.now() - asked).toBeLessThan(2_500);
      const ordinaryTotal = await new Promise<string>((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1');
        let reply = '';
        const guard = setTimeout(() => {
          socket.destroy();
          reject(new Error('no proxy total timeout'));
        }, 1500);
        socket.on('data', (b) => {
          reply += b.toString();
          if (reply.includes('\r\n\r\n')) {
            clearTimeout(guard);
            resolve(reply);
            socket.destroy();
          }
        });
        socket.once('error', reject);
        socket.write(
          'POST /api/ordinary HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\nA',
        );
      });
      expect(ordinaryTotal).toContain('HTTP/1.1 408');
    } finally {
      proxy.closeAllConnections();
      upstream.closeAllConnections();
      await Promise.all([
        new Promise<void>((r) => proxy.close(() => r())),
        new Promise<void>((r) => upstream.close(() => r())),
      ]);
    }
  });
  it('caches hashed assets immutably and revalidates a repeat load without transferring a body', async () => {
    const first = await request(asset);
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(first.body).toEqual(content);
    expect(first.headers.etag).toBeTruthy();
    const repeat = await request(asset, {
      'If-None-Match': first.headers.etag!,
    });
    expect(repeat.status).toBe(304);
    expect(repeat.body.length).toBe(0);
    const mutable = await request('/startup-theme.js');
    expect(mutable.headers['cache-control']).toBe('no-cache');
  });

  it.each([
    ['br, gzip', 'br'],
    ['gzip', 'gzip'],
    ['br;q=0.5, identity;q=1', undefined],
    ['br;q=0, gzip;q=0.8', 'gzip'],
    ['br;q=0.2, gzip;q=0.8', 'gzip'],
    ['*;q=0.5, br;q=0', 'gzip'],
    ['br;q=0, gzip;q=0', undefined],
    ['', undefined],
  ])(
    'negotiates %s and delivers decodable bytes (%s)',
    async (accept, encoding) => {
      const response = await request(asset, { 'Accept-Encoding': accept });
      expect(response.status).toBe(200);
      expect(response.headers['content-encoding']).toBe(encoding);
      expect(response.headers.vary).toBe('Accept-Encoding');
      expect(response.headers['content-type']).toBe('application/javascript');
      expect(Number(response.headers['content-length'])).toBe(
        response.body.length,
      );
      const decoded =
        encoding === 'br'
          ? brotliDecompressSync(response.body)
          : encoding === 'gzip'
            ? gunzipSync(response.body)
            : response.body;
      expect(decoded).toEqual(content);
      const repeat = await request(asset, {
        'Accept-Encoding': accept,
        'If-None-Match': response.headers.etag!,
      });
      expect(repeat.status).toBe(304);
      expect(repeat.body.length).toBe(0);
      const head = await request(asset, { 'Accept-Encoding': accept }, 'HEAD');
      expect(head.headers['content-length']).toBe(
        response.headers['content-length'],
      );
      expect(head.body.length).toBe(0);
    },
  );

  it('keeps HTML nonce-bound on conditional requests and never serves its compressed sidecar', async () => {
    writeFileSync(join(dir, 'index.html.br'), brotliCompressSync('STALE HTML'));
    const first = await request('/', { 'Accept-Encoding': 'br' });
    const second = await request('/', {
      'Accept-Encoding': 'br',
      'If-None-Match': '*',
    });
    expect(second.status).toBe(200);
    expect(second.headers['cache-control']).toBe('no-cache');
    expect(second.headers.etag).toBeUndefined();
    expect(second.headers['content-encoding']).toBeUndefined();
    expect(second.headers['content-security-policy']).not.toBe(
      first.headers['content-security-policy'],
    );
    expect(second.body.toString()).toContain('<script nonce=');
    expect(second.body.toString()).not.toContain('STALE HTML');
  });

  it('applies the shared document policy and asset rule through the serialized listener', async () => {
    const page = await request('/');
    const nonce = page.body.toString().match(/<script nonce="([^"]+)"/)?.[1];
    expect(nonce).toBeTruthy();
    expect(page.headers['content-security-policy']).toBe(
      uiDocumentContentSecurityPolicy(nonce),
    );
    // A hashed asset of any type is immutable, as the service worker assumes;
    // an unhashed one under /assets is not.
    writeFileSync(join(dir, 'assets', 'openjpeg-tw7Aizcv.wasm'), content);
    writeFileSync(join(dir, 'assets', 'decoder.wasm'), content);
    const hashed = await request('/assets/openjpeg-tw7Aizcv.wasm');
    expect(hashed.headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );
    const unhashed = await request('/assets/decoder.wasm');
    expect(unhashed.headers['cache-control']).toBe('no-cache');
  });

  it('falls back safely when a sidecar is missing or escapes the UI root, and refuses unacceptable representations', async () => {
    rmSync(join(dir, `${asset}.br`));
    const outside = `${dir}-outside.br`;
    writeFileSync(outside, 'OUTSIDE SENTINEL');
    try {
      symlinkSync(outside, join(dir, `${asset}.br`));
      const fallback = await request(asset, { 'Accept-Encoding': 'br, gzip' });
      expect(fallback.headers['content-encoding']).toBe('gzip');
      expect(gunzipSync(fallback.body)).toEqual(content);
      const refused = await request(asset, {
        'Accept-Encoding': 'br, identity;q=0',
      });
      expect(refused.status).toBe(406);
      expect(refused.body.length).toBe(0);
    } finally {
      rmSync(outside, { force: true });
    }
  });
});
