import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PUBLIC_STATION_HANDSHAKE_PATH } from '@kontourai/station-contracts/environment-security';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createPeerCredentialRoutes } from '../../../routes/environments/peer-credential-routes.js';
import { createMachineRoutes } from '../../../routes/system/machine-routes.js';
import { PeerCredentialStore } from '../peer-credential-store.js';
import { PeerMachineFactsService } from '../peer-machine-facts-service.js';
import { PeerReadinessService } from '../peer-readiness-service.js';

const makeTempDir = trackTempDirs({ lifetime: 'file' });
const CREDENTIAL = 'opaque-peer-credential';
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

/** A real HTTP peer; a current one serves the real machine route. */
async function peer(
  options: { answersAs?: string; older?: boolean; oversized?: boolean } = {},
) {
  const authorizations: (string | undefined)[] = [];
  const droppedByReader = vi.fn();
  const machine = createMachineRoutes();
  const server = createServer(async (request, response) => {
    if (request.url === PUBLIC_STATION_HANDSHAKE_PATH) {
      response.end(
        JSON.stringify({
          schemaVersion: 1,
          environmentId: options.answersAs ?? 'env-peer',
        }),
      );
      return;
    }
    authorizations.push(request.headers.authorization);
    if (options.older || request.url !== '/api/system/machine') {
      response.writeHead(404).end('{}');
      return;
    }
    if (options.oversized) {
      // Announces far more than the reader accepts, and never finishes.
      response.on('close', droppedByReader);
      response.writeHead(200, { 'content-length': '1000000' }).write('{');
      return;
    }
    response.end(await (await machine.request('/machine')).text());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return {
    apiBase: `http://127.0.0.1:${port}`,
    authorizations,
    droppedByReader,
  };
}

async function listing(
  apiBase: string,
  scope = 'orchestration:read orchestration:operate',
) {
  const store = new PeerCredentialStore(makeTempDir('peer-machine-facts-'));
  await store.upsert({
    environmentId: 'env-peer',
    apiBase,
    scope,
    credential: CREDENTIAL,
  });
  const readiness = new PeerReadinessService();
  const facts = new PeerMachineFactsService({ peers: store, readiness });
  const app = createPeerCredentialRoutes(
    store,
    undefined,
    undefined,
    undefined,
    readiness,
    undefined,
    facts,
  );
  const read = async () => {
    const text = await (await app.request('/')).text();
    expect(text).not.toContain(CREDENTIAL);
    return (JSON.parse(text) as { data: Array<{ machine?: unknown }> })
      .data[0]!;
  };
  return { facts, read };
}

describe('machine facts on GET /api/environments/peers', () => {
  test('never waits for the peer, then lists what it reported', async () => {
    const remote = await peer();
    const { facts, read } = await listing(remote.apiBase);
    expect(await read()).not.toHaveProperty('machine');
    await facts.idle();
    expect((await read()).machine).toMatchObject({
      platform: process.platform,
      arch: process.arch,
    });
    // The second read reused the answer.
    await facts.idle();
    expect(remote.authorizations).toEqual([`Bearer ${CREDENTIAL}`]);
  });

  test('a peer too old to report them is still listed', async () => {
    const remote = await peer({ older: true });
    const { facts, read } = await listing(remote.apiBase);
    await read();
    await facts.idle();
    expect(remote.authorizations).toHaveLength(1);
    const row = await read();
    expect(row).toMatchObject({
      environmentId: 'env-peer',
      readiness: { status: 'online' },
    });
    expect(row).not.toHaveProperty('machine');
  });

  test('an oversized answer is dropped at once, not left open', async () => {
    const remote = await peer({ oversized: true });
    const { facts, read } = await listing(remote.apiBase);
    await read();
    await facts.idle();
    // Sooner than the request's own 2.5 s timeout would close it.
    await vi.waitFor(() => expect(remote.droppedByReader).toHaveBeenCalled(), {
      timeout: 1_500,
    });
    expect(await read()).not.toHaveProperty('machine');
  });

  test.each([
    ['answers as a different Station', { answersAs: 'env-other' }, undefined],
    ['granted no read scope', {}, 'orchestration:operate'],
  ])('sends no credential to a peer that %s', async (_name, options, scope) => {
    const remote = await peer(options);
    const { facts, read } = await listing(remote.apiBase, scope);
    await read();
    await facts.idle();
    expect(remote.authorizations).toEqual([]);
    expect(await read()).not.toHaveProperty('machine');
  });
});
