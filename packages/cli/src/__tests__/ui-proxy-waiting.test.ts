import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UI_MIME_TYPES, uiRequestHandler } from '../commands/lifecycle.js';

// A second here stands for a hundred: 30 s of silence is 300 ms, and work that
// takes 40 s takes 400 ms.
const LIMITS = { idleMs: 300, probeEveryMs: 50, silenceMs: 300, totalMs: 1500 };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const listen = async (server: http.Server) => {
  const sockets = new Set<import('node:net').Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  const kill = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  cleanups.push(kill);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as { port: number }).port, kill };
};

/** A stand-in Station, and the web server that stands before it. */
async function setUp(
  work: (res: http.ServerResponse, req: http.IncomingMessage) => void,
  { answersIdentity = true } = {},
) {
  let sent = 0;
  let probes = 0;
  const station = await listen(
    http.createServer((req, res) => {
      if (req.url === '/api/system/identity') {
        probes += 1;
        if (answersIdentity) res.end('{}');
        return;
      }
      sent += 1;
      work(res, req);
    }),
  );
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'station-ui-wait-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'index.html'), '<head></head>');
  const page = await listen(
    http.createServer(
      uiRequestHandler({
        http,
        crypto,
        fs,
        path,
        dir,
        mime: UI_MIME_TYPES,
        inject: '',
        upstreamPort: station.port,
        backendPrefixes: ['/api'],
        internalApiToken: 'test-only-internal-api-token',
        waitLimits: LIMITS,
      }),
    ),
  );
  const started = Date.now();
  return {
    station,
    sent: () => sent,
    probes: () => probes,
    elapsed: () => Date.now() - started,
    port: page.port,
    install: (signal?: AbortSignal) =>
      fetch(`http://127.0.0.1:${page.port}/api/plugins/install`, {
        method: 'POST',
        body: '{}',
        ...(signal && { signal }),
      }),
  };
}

describe('work that takes longer than the web server used to wait', () => {
  it('waits for a Station that is still answering, and asks for the work once', async () => {
    const { install, sent, probes } = await setUp((res) => {
      setTimeout(() => res.end('{"success":true}'), 700);
    });
    const response = await install();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true });
    expect(sent()).toBe(1);
    expect(probes()).toBeGreaterThan(0);
  });

  it('notices at once when Station stops in the middle', async () => {
    const { install, sent, elapsed, station } = await setUp(() => {
      setTimeout(() => station.kill(), 450);
    });
    const response = await install();
    expect(response.status).toBe(503);
    expect(elapsed()).toBeLessThan(450 + LIMITS.silenceMs);
    expect(sent()).toBe(1);
  });

  it('gives up on a Station that answers nobody', async () => {
    const { install, sent, elapsed } = await setUp(() => {}, {
      answersIdentity: false,
    });
    const response = await install();
    expect(response.status).toBe(504);
    await expect(response.json()).resolves.toEqual({
      ready: false,
      status: 'unavailable',
      // It has not answered once since this web server began.
      starting: true,
    });
    expect(elapsed()).toBeLessThan(LIMITS.totalMs);
    expect(sent()).toBe(1);
  });

  it('ends the wait even when Station answers and the work never finishes', async () => {
    const { install, sent, elapsed } = await setUp(() => {});
    const response = await install();
    expect(response.status).toBe(504);
    expect(elapsed()).toBeGreaterThanOrEqual(LIMITS.totalMs);
    expect(sent()).toBe(1);
  });

  it('stops waiting and asking when the browser goes away', async () => {
    const released = vi.fn();
    const { install, probes } = await setUp((res) =>
      res.once('close', released),
    );
    const leave = new AbortController();
    const response = install(leave.signal);
    await vi.waitFor(() => expect(probes()).toBeGreaterThan(1));
    leave.abort();
    await expect(response).rejects.toThrow();
    await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
    const asked = probes();
    await new Promise((resolve) =>
      setTimeout(resolve, LIMITS.probeEveryMs * 4),
    );
    expect(probes()).toBe(asked);
  });

  it('keeps the plain limit for a download that stops halfway', async () => {
    const { install, elapsed } = await setUp((res) => {
      setTimeout(() => res.write('half'), 450);
    });
    const response = await install();
    expect(response.status).toBe(200);
    await expect(response.text()).rejects.toThrow();
    expect(elapsed()).toBeGreaterThanOrEqual(450 + LIMITS.idleMs - 50);
  });

  it('does not end a download because the browser is slow to take it', async () => {
    // Far more than what lies ready between the three of them.
    const size = 64 * 1024 * 1024;
    const { port } = await setUp((res) => {
      setTimeout(() => res.end(Buffer.alloc(size)), 450);
    });
    const received = await new Promise<number>((resolve, reject) => {
      http
        .request(
          { host: '127.0.0.1', port, path: '/api/export', method: 'POST' },
          (response) => {
            let bytes = 0;
            response.on('data', (part: Buffer) => {
              bytes += part.length;
            });
            response.on('end', () => resolve(bytes));
            response.on('error', reject);
            // Nothing is taken for longer than the limit.
            response.pause();
            setTimeout(() => response.resume(), LIMITS.idleMs * 3);
          },
        )
        .on('error', reject)
        .end('{}');
    });
    expect(received).toBe(size);
  });

  it('lets a slow download go on for as long as something arrives', async () => {
    const { install } = await setUp((res) => {
      let parts = 0;
      const send = () => {
        res.write('.');
        parts += 1;
        if (parts < 6) setTimeout(send, 200);
        else res.end();
      };
      setTimeout(send, 450);
    });
    const response = await install();
    expect(response.status).toBe(200);
    // Together far longer than the limit, and never silent for as long.
    await expect(response.text()).resolves.toBe('......');
  });
});
