import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** One booted simulator, in the shape Station reads from its device hub. */
export const LOOPBACK_DEVICE = {
  id: '6C1D0F52-3B7E-4B0E-9C55-2F1A7D9E4A10',
  name: 'iPhone 18 Pro',
  version: 'iOS 27.2',
};

/**
 * The hub routes a Task capture uses, answered on loopback. It stands in for
 * the simulator only: Station's own session, access, capture and storage run.
 * It serves no video, so it cannot prove the Device pane's live stream.
 */
export async function startLoopbackDeviceHub(screenshot: () => Buffer) {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const route = `${request.method} ${url.pathname}`;
    requests.push(route);
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    request.resume();
    if (route === 'GET /api/devices')
      return json(200, {
        simulators: [
          {
            ...LOOPBACK_DEVICE,
            platform: 'ios',
            booted: true,
            physical: false,
          },
        ],
        emulators: [],
      });
    if (route === 'POST /vendor/serve-sim/grid/api/start')
      return json(200, { ok: true });
    if (
      route === 'POST /vendor/serve-sim/api/screenshot' &&
      url.searchParams.get('device') === LOOPBACK_DEVICE.id
    ) {
      response.writeHead(200, { 'Content-Type': 'image/png' });
      return response.end(screenshot());
    }
    return json(404, { ok: false, error: 'Not served by this fixture' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
