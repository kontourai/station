import { type NetConnectOpts, Socket } from 'node:net';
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

const GUARDED = Symbol.for('station.test.no-running-station');

/**
 * No test may reach a Station that really runs on this computer: it would read
 * somebody's own data, could change it, and passes or fails with what happens
 * to run there. So its address is taken out of the environment, and its usual
 * ports refuse as they do on a computer without one. A test that wants a
 * server starts its own, on a port of its own.
 *
 * This covers the test's own process. A process it starts inherits the
 * environment without the address, and has to be given one.
 */
export function refuseRunningStation(): void {
  for (const name of STATION_ADDRESS_VARIABLES) delete process.env[name];
  const prototype = Socket.prototype as Socket & { [GUARDED]?: true };
  if (prototype[GUARDED]) return;
  const connect = prototype.connect as (...args: unknown[]) => Socket;
  prototype[GUARDED] = true;
  prototype.connect = function guarded(this: Socket, ...args: unknown[]) {
    const target = targetOf(args);
    if (!target) return connect.apply(this, args);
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
