import { createServer, type NetConnectOpts, Server, Socket } from 'node:net';
import {
  DEFAULT_SERVER_PORT,
  DEFAULT_UI_PORT,
  STATION_CHANNEL_PORTS,
} from '@kontourai/station-shared/ports';

/** Where a Station of any channel listens unless somebody says otherwise. */
const STATION_PORTS: ReadonlySet<number> = new Set([
  DEFAULT_SERVER_PORT,
  DEFAULT_UI_PORT,
  ...Object.values(STATION_CHANNEL_PORTS).flatMap((ports) =>
    Object.values(ports).filter((port) => typeof port === 'number'),
  ),
]);

/** What names a running Station to whatever a test starts or imports. */
const STATION_ADDRESS_VARIABLES = [
  'STATION_API_BASE',
  'STATION_PORT',
  'STATION_SERVER_PORT',
  'PORT',
];

/** Whether a Station of any channel usually listens there. */
export const isStationPort = (port: number): boolean => STATION_PORTS.has(port);

const GUARDED = Symbol.for('station.test.no-running-station');

/**
 * No test may reach a Station that really runs on this computer: it would read
 * somebody's own data, could change it, and passes or fails with what happens
 * to run there. So its address is taken out of the environment, and its usual
 * ports refuse as they do on a computer without one. A test that wants a
 * server starts its own and lets the system choose the port (`listen(0)`).
 *
 * The system may choose one of those ports, on Linux above all. Then nothing
 * else holds it, and the test reaches its server. A port asked for by number
 * says nothing of the kind: a server on `::` can get one that a Station holds
 * on `127.0.0.1`, and a connection there would reach the Station.
 *
 * This covers the test's own process. A process it starts inherits the
 * environment without the address, and has to be given one. A server in such
 * a process that is given one of these ports stays out of reach: nothing here
 * tells it from a Station. A test that picks a port for one, or for later, asks
 * {@link freeTestPort}, which never picks these.
 */
export function refuseRunningStation(): void {
  for (const name of STATION_ADDRESS_VARIABLES) delete process.env[name];
  const prototype = Socket.prototype as Socket & { [GUARDED]?: true };
  if (prototype[GUARDED]) return;
  const connect = prototype.connect as (...args: unknown[]) => Socket;
  prototype[GUARDED] = true;
  const listen = Server.prototype.listen as (...args: unknown[]) => Server;
  Server.prototype.listen = function remembered(
    this: Server,
    ...args: unknown[]
  ) {
    if (systemChooses(args)) {
      ownServers.add(this);
      this.once('close', () => ownServers.delete(this));
    } else ownServers.delete(this);
    return listen.apply(this, args);
  } as typeof Server.prototype.listen;
  prototype.connect = function guarded(this: Socket, ...args: unknown[]) {
    const target = targetOf(args);
    if (!target || isOwn(target)) return connect.apply(this, args);
    process.nextTick(() =>
      this.destroy(
        Object.assign(
          new Error(
            `connect ECONNREFUSED ${target.host}:${target.port} (a test never reaches a Station that runs on this computer)`,
          ),
          { code: 'ECONNREFUSED', syscall: 'connect', ...target },
        ),
      ),
    );
    return this;
  } as typeof prototype.connect;
}

/** The test's own servers whose port the system chose. */
const ownServers = new Set<Server>();

/** Whether a `listen` names no port: `listen()`, `listen(0)`, `{ port: 0 }`. */
function systemChooses([first]: unknown[]): boolean {
  if (typeof first === 'function') return true;
  if (typeof first !== 'object' || first === null)
    return Number(first ?? 0) === 0;
  return 'port' in first && Number(first.port ?? 0) === 0;
}

/**
 * Whether such a server listens there now. One on `::1` alone says nothing
 * about the same port on `127.0.0.1`, which is where `localhost` and
 * `0.0.0.0` may lead. The other way round is let through: with the test's own
 * server on `127.0.0.1` and something else on `::1`, `localhost` may lead to
 * either. Refusing it would fail tests at random, whenever the system happens
 * to choose one of these ports, and a Station listens on `127.0.0.1`.
 */
function isOwn({ host, port }: { host: string; port: number }): boolean {
  const name = host.replace(/^\[|\]$/g, '').toLowerCase();
  const reached =
    name === 'localhost' || name === '0.0.0.0'
      ? ['127.0.0.1', '0.0.0.0', '::']
      : [name, '0.0.0.0', '::'];
  return [...ownServers].some((server) => {
    const at = server.address();
    return (
      at !== null &&
      typeof at !== 'string' &&
      at.port === port &&
      reached.includes(at.address)
    );
  });
}

/** The running Station a connection would reach, if it is one's address. */
function targetOf(args: unknown[]): { host: string; port: number } | undefined {
  // `net.connect` passes its arguments on as one array.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  const options = (
    typeof first === 'object' && first !== null
      ? first
      : { port: first, host: typeof second === 'string' ? second : undefined }
  ) as Partial<Extract<NetConnectOpts, { port: number }>>;
  const port = Number(options.port);
  const host = options.host || 'localhost';
  return STATION_PORTS.has(port) &&
    /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[?::1?\]?)$/i.test(host)
    ? { host, port }
    : undefined;
}

/**
 * A loopback port nothing listens on at the moment it is returned, for a test
 * that uses it by number or hands it to a process. Never one of a Station's
 * usual ports, which stay out of a test's reach. For a whole block, ask
 * {@link isStationPort} about each.
 */
export async function freeTestPort(): Promise<number> {
  for (;;) {
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as { port: number };
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (!isStationPort(port)) return port;
  }
}
