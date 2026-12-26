import { once } from 'node:events';
import { createServer, get } from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { refuseRunningStation } from '../no-running-station.js';

/**
 * The shared setup has already called `refuseRunningStation`. Each refusal is
 * told from an ordinary one by its words: nothing may listen here, and on a
 * computer with a Station something does.
 */
const NEVER = /a test never reaches a Station that runs on this computer/;
const failureOf = async (socket: Socket) => (await once(socket, 'error'))[0];

describe('a Station that runs on this computer', () => {
  it.each([
    ['fetch', () => fetch('http://127.0.0.1:3141/').catch((e) => e.cause)],
    [
      'fetch by name',
      () => fetch('http://localhost:38141/').catch((e) => e.cause),
    ],
    [
      'http',
      () => once(get('http://127.0.0.1:18141/'), 'error').then(([e]) => e),
    ],
    ['a port and a host', () => failureOf(connect(3000, '127.0.0.1'))],
    ['a port alone', () => failureOf(connect(38000))],
    ['options', () => failureOf(connect({ port: 39140, host: '::1' }))],
  ])('is not there for a test: %s', async (_, reach) => {
    expect(await reach()).toMatchObject({
      code: 'ECONNREFUSED',
      message: expect.stringMatching(NEVER),
    });
  });

  it('leaves its address nowhere in the environment', () => {
    process.env.STATION_API_BASE = 'http://127.0.0.1:4000';
    process.env.STATION_PORT = '4000';
    process.env.PORT = '4000';
    refuseRunningStation();
    expect(process.env).not.toHaveProperty('STATION_API_BASE');
    expect(process.env).not.toHaveProperty('STATION_PORT');
    expect(process.env).not.toHaveProperty('PORT');
  });
});

describe('a server of the test’s own', () => {
  const server = createServer((_, response) => response.end('mine'));
  afterEach(() => new Promise((closed) => server.close(closed)));

  it('answers as always', async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe(
      'mine',
    );
  });
});
