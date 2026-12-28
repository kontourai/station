import { once } from 'node:events';
import { createServer, get } from 'node:http';
import { type AddressInfo, connect, Server, type Socket } from 'node:net';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type TestContext,
  vi,
} from 'vitest';
import {
  freeTestPort,
  isStationPort,
  refuseRunningStation,
} from '../no-running-station.js';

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
  // Usual ports of a Station, least likely in use first.
  const USUAL = [39143, 18144, 40140, 39140];
  let server = createServer();
  beforeEach(() => {
    server = createServer((_, response) => response.end('mine'));
  });
  const close = () => new Promise((closed) => server.close(closed));
  afterEach(close);

  /** Listens as `listen` says; the system is made to choose `port`. */
  const chosen = async (port: number, listen: () => unknown) => {
    const inside = server as unknown as {
      _listen2: (...args: unknown[]) => void;
    };
    const setUp = inside._listen2;
    inside._listen2 = (address, asked, ...rest) =>
      setUp.call(server, address, asked === 0 ? port : asked, ...rest);
    const listening = once(server, 'listening');
    listen();
    await listening;
  };
  /**
   * Runs with a usual port nobody has here. Asked on each address by itself:
   * a server on `::` would get one that a Station holds on `127.0.0.1`.
   */
  const onUsualPort = async (
    context: TestContext,
    run: (port: number) => Promise<void>,
  ) => {
    const free = async (port: number, host: string) => {
      const probe = createServer().listen(port, host);
      try {
        await once(probe, 'listening');
      } catch (error) {
        // A computer without IPv6 has nobody there either.
        return (error as { code?: string }).code !== 'EADDRINUSE';
      }
      await new Promise((closed) => probe.close(closed));
      return true;
    };
    for (const port of USUAL)
      if ((await free(port, '127.0.0.1')) && (await free(port, '::1')))
        return run(port);
    context.skip('every usual port of a Station is taken on this computer');
  };
  const read = async (port: number, host = '127.0.0.1') =>
    (await fetch(`http://${host}:${port}/`)).text();
  const refused = async (port: number, host?: string) =>
    expect(await read(port, host).catch((error) => error.cause)).toMatchObject({
      code: 'ECONNREFUSED',
      message: expect.stringMatching(NEVER),
    });

  it('answers as always', async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    expect(await read(port)).toBe('mine');
  });

  it.for<[string, () => unknown]>([
    ['listen(0)', () => server.listen(0)],
    ['listen(0, host)', () => server.listen(0, '127.0.0.1')],
    [
      'listen({ port: 0 })',
      () => server.listen({ port: 0, host: '127.0.0.1' }),
    ],
    ['listen()', () => server.listen()],
  ])(
    'answers on a usual port the system gave it, until it closes: %s',
    async ([, listen], context) => {
      await onUsualPort(context, async (port) => {
        await chosen(port, listen);
        expect((server.address() as AddressInfo).port).toBe(port);
        expect(await read(port)).toBe('mine');
        await close();
        await refused(port);
      });
    },
  );

  it('on ::1 alone opens the port there, and not where localhost may lead', async (context) => {
    await onUsualPort(context, async (port) => {
      try {
        await chosen(port, () => server.listen(0, '::1'));
      } catch (error) {
        if ((error as { code?: string }).code !== 'EADDRNOTAVAIL') throw error;
        context.skip('this computer has no IPv6');
      }
      expect(await read(port, '[::1]')).toBe('mine');
      for (const host of ['localhost', '127.0.0.1', '0.0.0.0'])
        await refused(port, host);
    });
  });

  it('gets a port for later use that no Station usually has', async (context) => {
    await onUsualPort(context, async (port) => {
      const listen = vi.spyOn(Server.prototype, 'listen');
      const asked: unknown[] = [];
      listen.mockImplementation(function (this: Server, ...args: unknown[]) {
        // The system chooses the usual port first, another one after that.
        asked.push(args[0]);
        listen.mockRestore();
        return (this.listen as (...args: unknown[]) => Server)(
          port,
          ...args.slice(1),
        );
      });
      const chosen = await freeTestPort();
      expect(asked).toEqual([0]);
      expect(chosen).not.toBe(port);
      expect(isStationPort(port)).toBe(true);
      expect(isStationPort(chosen)).toBe(false);
    });
  });

  it('isn’t reached on a usual port it asked for by number', async (context) => {
    await onUsualPort(context, async (port) => {
      server.listen(port, '127.0.0.1');
      await once(server, 'listening');
      await refused(port);
    });
  });
});
