/**
 * A fake Station for About you tests, at the fetch boundary: `/config/app`
 * sanitizes and persists through the real config loader, every request goes
 * through the real SDK transport with its captured-authority checks, and each
 * PUT or GET can be held or refused on demand. Several Stations can exist at
 * once, and "which Station and session is in view" is `world.active`.
 */
import { sanitizeAppConfigUpdate } from '@kontourai/station-contracts/settings-registry';
import { setClientCredentialResolver } from '@kontourai/station-sdk';
import { vi } from 'vitest';

const serverModule = (path: string) => `../../../../../src-server/${path}`;
const { trackTempDirs } = await import(
  serverModule('__test-utils__/temp-dirs.js')
);
const { ConfigLoader } = await import(serverModule('domain/config-loader.js'));

const makeTempDir = trackTempDirs();

export type Body = Record<string, unknown>;
export interface Held {
  body: Body;
  release: () => void;
  fail: () => void;
}
export interface HeldRead {
  release: () => void;
}
export interface FakeStation {
  origin: string;
  loader: InstanceType<typeof ConfigLoader>;
  /** PUTs held while `hold` was set. */
  puts: Held[];
  hold: boolean;
  refuse: boolean;
  /** GETs held while `holdReads` was set; each answers with what disk held when it was issued. */
  reads: HeldRead[];
  holdReads: boolean;
  /** Answer reads with a refusal. */
  refuseReads: boolean;
  /** Every PUT body the Station accepted and wrote, in order. */
  finished: Body[];
  /** Every request that reached this Station. */
  requests: Array<{ method: string; body?: Body }>;
  persisted: () => Promise<unknown>;
}

/** The authority a screen is for: the shape `useHostRequestAuthorityScope` returns. */
export interface FakeAuthority {
  apiBase: string;
  authorityKey: string;
  isCurrent: () => boolean;
}

/** Which Station and session is in view; `undefined` is signed out. */
export const world: { active: FakeAuthority | undefined } = {
  active: undefined,
};

const stations = new Map<string, FakeStation>();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export async function newStation(origin: string): Promise<FakeStation> {
  const loader = new ConfigLoader({
    projectHomeDir: makeTempDir('station-about-you-'),
    watchFiles: false,
  });
  await loader.loadAppConfig();
  const station: FakeStation = {
    origin,
    loader,
    puts: [],
    hold: false,
    refuse: false,
    reads: [],
    holdReads: false,
    refuseReads: false,
    finished: [],
    requests: [],
    persisted: async () => (await loader.loadAppConfig()).userProfile,
  };
  stations.set(origin, station);
  return station;
}

/** A session on a Station. Replacing it (a new key) retires the old one. */
export function authorityFor(
  station: FakeStation,
  authorityKey = 'session-1',
): FakeAuthority {
  const authority: FakeAuthority = {
    apiBase: station.origin,
    authorityKey,
    isCurrent: () => world.active === authority,
  };
  return authority;
}

async function handle(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(String(input));
  const station = stations.get(url.origin);
  if (!station || url.pathname !== '/config/app') return json({}, 404);
  const method = init?.method ?? 'GET';
  if (method !== 'PUT') {
    station.requests.push({ method });
    if (station.refuseReads)
      return json({ success: false, error: 'unavailable' }, 503);
    // What disk holds when the read is issued is what it will answer with,
    // however long it is held.
    const data = await station.loader.loadAppConfig();
    if (station.holdReads)
      await new Promise<void>((resolve) =>
        station.reads.push({ release: resolve }),
      );
    return json({ success: true, data });
  }
  const body = JSON.parse(String(init?.body)) as Body;
  station.requests.push({ method, body });
  let failed = station.refuse;
  if (station.hold) {
    await new Promise<void>((resolve) => {
      station.puts.push({
        body,
        release: resolve,
        fail: () => {
          failed = true;
          resolve();
        },
      });
    });
  }
  if (failed) return json({ success: false, error: 'unavailable' }, 503);
  const { accepted } = sanitizeAppConfigUpdate(body);
  const data = await station.loader.updateAppConfig(accepted);
  station.finished.push(body);
  return json({ success: true, data });
}

export function installFakeStations() {
  vi.stubGlobal('fetch', vi.fn(handle));
  // The SDK checks a scoped request against the authority this resolver
  // reports as active, so a request for a retired Station or session is refused.
  setClientCredentialResolver(() =>
    world.active
      ? {
          origin: world.active.apiBase,
          credential: 'fixture',
          requestAuthority: world.active,
        }
      : undefined,
  );
}

export function removeFakeStations() {
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
  stations.clear();
  world.active = undefined;
}
