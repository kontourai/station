// @vitest-environment node
/**
 * #6019: a terminal ticket opens a socket only on the listener that issued
 * it. The production ticket route and terminal gateway are served by the
 * real API server provider, with the pinned TLS listener beside the plain
 * one; tickets are minted over HTTP and redeemed by real WebSocket upgrades.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  TERMINAL_SOCKET_PATH,
  TERMINAL_SOCKET_PROTOCOL_V2,
  TERMINAL_TICKET_PATH,
  TERMINAL_TICKET_PROTOCOL_PREFIX,
} from '@kontourai/station-contracts/terminal-transport';
import {
  enrollWithPinnedHost,
  type PinnedHost,
  pinnedHostRequest,
  resolvePinnedHost,
} from '@kontourai/station-shared/pinned-host-client';
import { afterEach, describe, expect, test } from 'vitest';
import { WebSocket } from 'ws';
import {
  type PinnedHostStation,
  startPinnedHostStation,
} from '../../__test-utils__/pinned-host-station.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';

const makeTempDir = trackTempDirs();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startStation(): Promise<PinnedHostStation> {
  const station = await startPinnedHostStation({
    homeDir: makeTempDir('station-pinned-tickets-'),
  });
  cleanups.push(() => station.stop());
  return station;
}

function operatorCredential(station: PinnedHostStation): string {
  return JSON.parse(
    readFileSync(join(station.homeDir, 'security', 'environment.json'), 'utf8'),
  ).credential;
}

async function pinnedTicket(host: PinnedHost, credential: string) {
  const response = await pinnedHostRequest(host, {
    method: 'POST',
    path: TERMINAL_TICKET_PATH,
    headers: { authorization: `Bearer ${credential}` },
  });
  expect(response.status).toBe(200);
  return JSON.parse(response.body.toString()).data.ticket as string;
}

async function plainTicket(station: PinnedHostStation, credential: string) {
  const response = await fetch(`${station.plain}${TERMINAL_TICKET_PATH}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${credential}` },
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: { ticket: string } }).data.ticket;
}

/** The upgrade's outcome: `open`, or the HTTP status that refused it. */
function upgrade(
  url: string,
  ticket: string,
  host?: PinnedHost,
): Promise<'open' | number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      url,
      [
        TERMINAL_SOCKET_PROTOCOL_V2,
        `${TERMINAL_TICKET_PROTOCOL_PREFIX}${ticket}`,
      ],
      host
        ? {
            ca: [host.certificatePem],
            rejectUnauthorized: true,
            minVersion: 'TLSv1.3',
          }
        : {},
    );
    ws.once('open', () => {
      ws.close();
      resolve('open');
    });
    ws.once('unexpected-response', (_request, response) => {
      resolve(response.statusCode ?? 0);
      response.resume();
      ws.terminate();
    });
    ws.once('error', (error) => {
      if (!(error as { message?: string }).message?.includes('Unexpected'))
        reject(error);
    });
  });
}

const pinnedSocket = (host: PinnedHost) =>
  `wss://127.0.0.1:${host.tlsPort}${TERMINAL_SOCKET_PATH}`;
const plainSocket = (station: PinnedHostStation) =>
  `${station.plain.replace('http:', 'ws:')}${TERMINAL_SOCKET_PATH}`;

describe('#6019 terminal tickets and the listener that issued them', () => {
  test('a ticket fetched over the pinned connection opens a socket there and nowhere else', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const { credential } = await enrollWithPinnedHost({
      home: station.homeDir,
      purpose: 'desktop',
      clientId: randomUUID(),
      deviceName: 'Station app',
    });

    // Control: the same route and gateway admit it on the issuing listener.
    expect(
      await upgrade(
        pinnedSocket(host),
        await pinnedTicket(host, credential),
        host,
      ),
    ).toBe('open');
    // Refused on the plain listener, where nothing proves the host.
    expect(
      await upgrade(plainSocket(station), await pinnedTicket(host, credential)),
    ).toBe(401);
  });

  test('a ticket fetched on the plain listener does not open a socket on the pinned one', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const operator = operatorCredential(station);

    // Control: the plain listener admits its own ticket.
    expect(
      await upgrade(plainSocket(station), await plainTicket(station, operator)),
    ).toBe('open');
    expect(
      await upgrade(
        pinnedSocket(host),
        await plainTicket(station, operator),
        host,
      ),
    ).toBe(401);
  });

  test('a ticket does not survive a restart of the pinned listener under the same key', async () => {
    const station = await startStation();
    const before = resolvePinnedHost(station.homeDir);
    const { credential } = await enrollWithPinnedHost({
      home: station.homeDir,
      purpose: 'desktop',
      clientId: randomUUID(),
      deviceName: 'Station app',
    });
    const ticket = await pinnedTicket(before, credential);

    await station.setPrivateConnection(false);
    await station.setPrivateConnection(true);
    const after = resolvePinnedHost(station.homeDir);
    expect(after.pin).toBe(before.pin);

    expect(await upgrade(pinnedSocket(after), ticket, after)).toBe(401);
    // The restarted listener admits a ticket it issued itself.
    expect(
      await upgrade(
        pinnedSocket(after),
        await pinnedTicket(after, credential),
        after,
      ),
    ).toBe('open');
  });
});
