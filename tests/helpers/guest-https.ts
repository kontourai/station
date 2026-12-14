import { once } from 'node:events';
import { readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { createServer as tlsServer } from 'node:tls';
import { execFileSyncBounded } from '../../scripts/lib/bounded-capture.mjs';

// Give the two guest journeys a real HTTPS origin without publishing a listener
// on the LAN or depending on external DNS. Only this fixture's UI is reachable.
// CONNECT terminates here. All HTTP, streaming and upgrade traffic then goes
// through the normal Station UI ingress, with its original Host and Origin.
export async function guestHttps(live: { home: string; uiPort: number }) {
  const remote =
    process.env.STATION_COMMENTER_BROWSER_WS !== undefined ||
    process.env.STATION_VIEWER_BROWSER_WS !== undefined;
  const port = remote ? Number(process.env.STATION_GUEST_HTTPS_PROXY_PORT) : 0;
  if (remote && (!Number.isInteger(port) || port < 32768 || port > 65535))
    throw new Error(
      'Forward a dedicated guest HTTPS proxy port and set STATION_GUEST_HTTPS_PROXY_PORT (32768–65535).',
    );
  const host = 'station.test';
  const alternate = 'alternate.station.test';
  const key = join(live.home, 'guest-test-key.pem');
  const cert = join(live.home, 'guest-test-cert.pem');
  const { ingress, ca } = (() => {
    try {
      execFileSyncBounded(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          key,
          '-out',
          cert,
          '-subj',
          `/CN=${host}`,
          '-addext',
          `subjectAltName=DNS:${host},DNS:${alternate}`,
          '-days',
          '1',
        ],
        { windowsHide: true, stdio: 'pipe' },
      );
      const ca = readFileSync(cert);
      const ingress = tlsServer(
        { key: readFileSync(key), cert: ca },
        (client) => {
          const ui = connect(live.uiPort, '127.0.0.1');
          client.on('error', () => ui.destroy());
          ui.on('error', () => client.destroy());
          client.on('close', () => ui.destroy());
          ui.on('close', () => client.destroy());
          client.pipe(ui).pipe(client);
        },
      );
      return { ingress, ca };
    } finally {
      rmSync(key, { force: true });
      rmSync(cert, { force: true });
    }
  })();
  const sockets = new Set<Socket>();
  const proxy = createServer((_, res) => res.writeHead(403).end());
  proxy.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  // Host-side checks use true TLS with this private test CA and a pinned
  // DNS answer. The guest's CONNECT proxy reaches the same TLS server.
  ingress.listen(0, '127.0.0.1');
  await once(ingress, 'listening');
  const listener = ingress.address();
  if (!listener || typeof listener === 'string') {
    ingress.close();
    throw new Error('Missing guest HTTPS listener');
  }
  const alternateHost = `${alternate}:${listener.port}`;
  proxy.on('connect', (req, socket, head) => {
    if (req.url !== `${host}:443` && req.url !== alternateHost)
      return socket.destroy();
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) socket.unshift(head);
    ingress.emit('connection', socket);
  });
  proxy.listen(port, '127.0.0.1');
  try {
    await once(proxy, 'listening');
  } catch (error) {
    ingress.close();
    throw error;
  }
  const address = proxy.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing guest proxy port');
  return {
    origin: `https://${host}`,
    alternate: `https://${alternateHost}`,
    ca,
    context: {
      proxy: { server: `http://127.0.0.1:${address.port}` },
      ignoreHTTPSErrors: true,
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await Promise.all(
        [proxy, ingress].map(
          (server) =>
            new Promise<void>((resolve, reject) =>
              server.close((error) => (error ? reject(error) : resolve())),
            ),
        ),
      );
    },
  };
}
