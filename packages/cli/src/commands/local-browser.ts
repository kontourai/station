import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import {
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
} from '@kontourai/station-contracts/environment-security';
import {
  entryOwnedByLiveProcess,
  readInstanceRegistry,
} from '@kontourai/station-shared/instance-registry';
import { requestPinnedBrowserSignIn } from '@kontourai/station-shared/pinned-host-client';
import { admitStationRuntimeHome } from '@kontourai/station-shared/runtime-path-resolver';
import { parseCoreArgs } from './cli-runtime-state.js';
import { PROJECT_HOME } from './helpers.js';
import { openBrowser } from './open-browser.js';
import {
  describePinnedHostFailure,
  homeHasHostIdentity,
} from './pinned-local-host.js';

/** A device name the host accepts: printable, trimmed, at most 64. */
function browserDeviceName(deviceName: string): string {
  const printable = Array.from(deviceName.replace(/\p{Cc}/gu, ' ').trim())
    .slice(0, 64)
    .join('')
    .trim();
  return printable || 'Station CLI';
}

/**
 * Shared by the launcher and explicit packaged-client browser open. Any
 * failure is `null`: the launcher then opens the browser without a link.
 */
export async function mintLocalBrowserToken(
  serverPort: number,
  home: string | undefined,
  deviceName: string,
): Promise<string | null> {
  try {
    return await mintBrowserToken(serverPort, home, deviceName);
  } catch {
    return null;
  }
}

/**
 * #6019: a home with a host identity gets its link only from the pinned
 * listener, through host enrollment's `browser` purpose, never from the
 * per-boot secret over plain HTTP. A refusal there throws with its
 * reason and is not retried another way.
 */
async function mintBrowserToken(
  serverPort: number,
  home: string | undefined,
  deviceName: string,
): Promise<string | null> {
  const root = admitStationRuntimeHome(home ?? PROJECT_HOME);
  if (homeHasHostIdentity(root)) {
    return (
      await requestPinnedBrowserSignIn({
        home: root,
        deviceName: browserDeviceName(deviceName),
      })
    ).token;
  }
  try {
    const secret = readFileSync(
      join(root, 'runtime', 'local-grant.secret'),
      'utf8',
    ).trim();
    if (secret.length < 20 || secret.length > 100) return null;
    const response = await fetch(
      `http://127.0.0.1:${serverPort}${PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH}`,
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret, deviceName }),
      },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as { token?: unknown };
    return typeof body.token === 'string' &&
      /^[A-Za-z0-9_-]{43}$/.test(body.token)
      ? body.token
      : null;
  } catch {
    return null;
  }
}

/** 0.0.0.0 and every spelling of :: (`::0`, `0:0:0:0:0:0:0:0`, ...). */
function isUnspecifiedAddress(host: string): boolean {
  const family = isIP(host);
  if (family === 4) return host === '0.0.0.0';
  if (family !== 6) return false;
  try {
    return new URL(`http://[${host}]/`).hostname === '[::]';
  } catch {
    return false;
  }
}

/**
 * The host the printed link uses. An instance bound to one address (Watch mode
 * is loopback-only, `--host=127.0.0.1`) is reached at THAT address: `localhost`
 * can resolve to a different loopback family than the listener, and it is a
 * different origin, so the sign-in it completes would not cover the address the
 * person is using. A wildcard bind, or an entry with no recorded host (older
 * entries, the Desktop sidecar), keeps `localhost`.
 */
export function browserHostFor(host: string | undefined): string {
  if (!host || isUnspecifiedAddress(host)) return 'localhost';
  return isIP(host) === 6 ? `[${host}]` : host;
}

async function readBrowserTarget(
  origin: string,
  browserOrigin?: string,
): Promise<string> {
  const response = await fetch(new URL(PUBLIC_STATION_HANDSHAKE_PATH, origin), {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: {
      Accept: 'application/json',
      ...(browserOrigin && { Origin: browserOrigin }),
    },
  });
  if (browserOrigin && response.status === 403) {
    throw new Error(
      `Station refused the dev UI origin. The target must be started with --allowed-origin=${browserOrigin}.`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `Station discovery at ${origin} returned HTTP ${response.status}.`,
    );
  }
  const body = (await response.json()) as { environmentId?: unknown } | null;
  if (typeof body?.environmentId !== 'string' || !body.environmentId) {
    throw new Error(
      `Station discovery at ${origin} did not identify a Station.`,
    );
  }
  return body.environmentId;
}

export async function runOpenCommand(
  args: string[],
  dependencies: {
    /** Before anything in the data folder is used. */
    askAbout?: (home: string) => void;
    readRegistry?: typeof readInstanceRegistry;
    isLive?: typeof entryOwnedByLiveProcess;
    mintToken?: typeof mintLocalBrowserToken;
    open?: typeof openBrowser;
    stdout?: (line: string) => void;
  } = {},
): Promise<void> {
  const parsed = parseCoreArgs(args);
  const {
    print,
    manage,
    'dev-ui-port': devUiPort,
    ...pathFlags
  } = parsed.flags;
  if (
    parsed.positionals.length ||
    (print !== undefined && print !== true) ||
    (manage !== undefined && manage !== true) ||
    (devUiPort !== undefined &&
      (typeof devUiPort !== 'string' ||
        !/^\d{1,5}$/.test(devUiPort) ||
        Number(devUiPort) < 1024 ||
        Number(devUiPort) > 65535)) ||
    Object.keys(pathFlags).some((key) => !['home', 'instance'].includes(key)) ||
    Object.values(pathFlags).some((value) => typeof value !== 'string')
  ) {
    throw new Error(
      'Usage: station open [--home=<directory>] [--instance=<name>] [--dev-ui-port=<port>] [--manage] [--print]',
    );
  }
  const home = admitStationRuntimeHome(
    typeof parsed.flags.home === 'string' ? parsed.flags.home : PROJECT_HOME,
  );
  dependencies.askAbout?.(home);
  const registry = (dependencies.readRegistry ?? readInstanceRegistry)(home);
  const matches = Object.entries(registry.instances).filter(
    ([id, entry]) =>
      (!parsed.flags.instance || id === parsed.flags.instance) &&
      entry.status !== 'stopped' &&
      (dependencies.isLive ?? entryOwnedByLiveProcess)(entry),
  );
  if (matches.length !== 1)
    throw new Error(
      matches.length
        ? 'More than one Station is running. Choose --instance=<name>.'
        : 'No running Station was found in this home. Open the installed Station app or specify --home.',
    );
  const [id, target] = matches[0];
  if (!target.uiPort)
    throw new Error(
      'This Station has no recorded browser address. Open it through its owning app.',
    );
  let visibleUrl = `http://${browserHostFor(target.host)}:${target.uiPort}/`;
  if (typeof devUiPort === 'string') {
    const port = Number(devUiPort);
    if (port === target.port || port === target.uiPort) {
      throw new Error('Choose a separate loopback port for the dev UI.');
    }
    const origin = `http://127.0.0.1:${port}`;
    const targetId = await readBrowserTarget(`http://127.0.0.1:${target.port}`);
    let proxiedId: string;
    try {
      proxiedId = await readBrowserTarget(origin, origin);
    } catch (error) {
      throw new Error(
        `Dev UI preflight failed at ${origin}. Check that Vite is running with STATION_DEV_API_PORT=${target.uiPort}. ${error instanceof Error ? error.message : ''}`,
        { cause: error },
      );
    }
    if (proxiedId !== targetId) {
      throw new Error('The dev UI proxy reached a different Station.');
    }
    visibleUrl = `${origin}/`;
  }
  if (manage) visibleUrl += 'station?stationTarget=local';
  let token: string | null;
  try {
    token = await (dependencies.mintToken ?? mintBrowserToken)(
      target.port,
      home,
      `Station CLI (${hostname()})`,
    );
  } catch (error) {
    throw new Error(
      `This Station could not authorize the browser over its private connection: ${describePinnedHostFailure(error)}`,
      { cause: error },
    );
  }
  if (!token)
    throw new Error(
      'This Station could not authorize the browser. Verify that the selected home belongs to the running instance.',
    );
  const link = `${visibleUrl}#station-ui-bootstrap=${token}`;
  const stdout = dependencies.stdout ?? console.log;
  // #2612: for a browser this command cannot launch (a simulator, another
  // profile). Minting replaced any unspent link, so say that too.
  if (print === true) {
    stdout(
      `One-time sign-in link for Station ${id} (single use; it replaces any earlier unspent link):`,
    );
    stdout(link);
    return;
  }
  if (!(await (dependencies.open ?? openBrowser)(link))) {
    throw new Error(
      'Could not launch the browser. Run the same command with --print (station open --print) to get a fresh sign-in link.',
    );
  }
  stdout(`Opened Station ${id} at ${visibleUrl}`);
}
