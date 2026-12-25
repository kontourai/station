/** What a person is told, and gets, when a Station already runs. */
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, join, resolve, sep } from 'node:path';
import {
  type InstanceConfig,
  readInstanceRegistry,
} from '@kontourai/station-shared/instance-registry';
import { homeInUse } from '@kontourai/station-supervisor/home-lock';
import { CWD, DEFAULT_SERVER_PORT, DEFAULT_UI_PORT } from './helpers.js';

/** For a person and for their shell alike: `~` where a shell expands it. */
function shellPath(path: string): string {
  const home = homedir();
  const inHome = path.startsWith(home + sep);
  const rest = inHome ? path.slice(home.length + 1) : path;
  if (process.platform === 'win32') return `"${path}"`;
  const quoted = /^[\w./@%+=:,-]+$/.test(rest)
    ? rest
    : `'${rest.replaceAll("'", "'\\''")}'`;
  return inHome ? `~/${quoted}` : quoted;
}

/** How this command is called here: from the PATH, or out of a checkout. */
function stationCommand(): string {
  const names =
    process.platform === 'win32'
      ? ['station.exe', 'station.cmd', 'station.ps1']
      : ['station'];
  const onPath = (process.env.PATH ?? '')
    .split(delimiter)
    .some((folder) => folder && names.some((n) => existsSync(join(folder, n))));
  if (onPath) return 'station';
  const from = process.env.STATION_INVOKED_CWD ?? process.cwd();
  return existsSync(join(from, 'station')) && resolve(from) === resolve(CWD)
    ? './station'
    : shellPath(join(CWD, 'station'));
}

function running(home: string): InstanceConfig | undefined {
  try {
    return Object.values(readInstanceRegistry(home).instances).find(
      (entry) => entry.status !== 'stopped' && typeof entry.pid === 'number',
    );
  } catch {
    // Only the address is missing then.
    return undefined;
  }
}

/** Both commands work exactly as they are written here. */
export function describeHomeInUse(
  home: string,
  isUsualHome: boolean,
  station = stationCommand(),
): string {
  const path = resolve(home);
  const at = (folder: string, command: string) =>
    process.platform === 'win32'
      ? `${command} --home=${shellPath(folder)}`
      : `STATION_HOME=${shellPath(folder)} ${command}`;
  const it = running(path);
  const address =
    it?.uiPort && it.type !== 'sidecar'
      ? `  (http://localhost:${it.uiPort})`
      : '';
  let other = '';
  for (let n = 2; !other || existsSync(other); n += 1)
    other = join(homedir(), `station-${n}`);
  return [
    homeInUse(shellPath(path)),
    `Open it:            ${
      it?.type === 'sidecar'
        ? 'the Station app'
        : isUsualHome
          ? `${station} open`
          : at(path, `${station} open`)
    }${address}`,
    `Start another one:  ${at(other, `${station} start`)}`,
  ].join('\n');
}

const isFree = (port: number) =>
  new Promise<boolean>((done) => {
    const server = createServer();
    server.once('error', () => done(false));
    server.listen(port, '127.0.0.1', () => server.close(() => done(true)));
  });

/**
 * The usual ports, or the next ones that nobody listens on. `reserved` are
 * those a running Station will still open, for voice for example.
 */
export async function freeStationPorts(
  wanted: { serverPort?: number; uiPort?: number } = {},
  reserved: readonly number[] = [],
): Promise<{ serverPort: number; uiPort: number; consentPort: number }> {
  const server = wanted.serverPort ?? DEFAULT_SERVER_PORT;
  const ui = wanted.uiPort ?? DEFAULT_UI_PORT;
  for (let step = 0; step < 50; step += 1) {
    const serverPort = server + step * 10;
    const uiPort = ui + step * 10;
    // The server's own, terminals, voice and consent, then the page.
    const all = [0, 1, 2, 3].map((n) => serverPort + n).concat(uiPort);
    if (new Set(all).size < all.length) continue;
    if (all.some((port) => reserved.includes(port))) continue;
    if ((await Promise.all(all.map(isFree))).every(Boolean))
      return { serverPort, uiPort, consentPort: serverPort + 3 };
  }
  throw new Error(
    'No free ports were found. Name them: station start --port=<port> --ui-port=<port>',
  );
}
