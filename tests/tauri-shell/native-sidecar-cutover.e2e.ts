import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startTauriShellFixture } from './direct-webdriver.js';

// #6019 against the real shell and its own sidecar: a home that already took
// the local-host cutover, with the pinned local listener preview on. The
// per-boot secret and the local-grant exchanges are gone there, so the
// sidecar's startup proof must be the pinned handshake its readiness line
// names, and the channel's own saved local Station must enroll once over that
// listener, under the same saved Station, to reach Home. A sidecar restart
// then proves the new generation the same way and enrolls nothing new.
//
// The app uses the mock credential store, so this proves the app's
// behaviour, not keychain custody (S7). Named fixture seam, as in
// `native-local-service.e2e.ts`: a hidden window is reported visible.
const root = resolve(import.meta.dirname, '../..');
const out = join(root, '.kontourai', 'tauri-shell-e2e');
let stationRoot = '';
let stationHome = '';

const fixture = await startTauriShellFixture({
  seedRemoteProfile: false,
  beforeLaunch: (paths) => {
    stationRoot = paths.stationRoot;
    stationHome = paths.stationHome;
    const config = join(stationHome, 'config');
    mkdirSync(config, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(config, 'feature-previews.json'),
      `${JSON.stringify({ 'pinned-local-host': { enabled: true } })}\n`,
      { mode: 0o600 },
    );
    // The record the server writes when the cutover is taken
    // (`src-server/security/local-host-cutover.ts`). It is sticky.
    const security = join(stationHome, 'security');
    mkdirSync(security, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(security, 'local-host-cutover.json'),
      `${JSON.stringify({ schemaVersion: 1, cutoverAt: Date.now() })}\n`,
      { mode: 0o600 },
    );
  },
});
const { driver } = fixture;

type Invoked = { ok: true; value: unknown } | { ok: false; reason: string };

/** Runs in the page; the test runner serializes this function by name. */
async function invokeInPage(name: string, input: unknown): Promise<Invoked> {
  const shell = window as unknown as {
    __TAURI_INTERNALS__: {
      invoke: (name: string, args: unknown) => Promise<unknown>;
    };
  };
  try {
    return {
      ok: true,
      value: await shell.__TAURI_INTERNALS__.invoke(name, input),
    };
  } catch (error) {
    return { ok: false, reason: JSON.stringify(error) ?? String(error) };
  }
}

function invoke(
  command: string,
  args: Record<string, unknown> = {},
): Promise<Invoked> {
  return driver.execute(invokeInPage, command, args).then((settled) => settled);
}

interface SavedProfile {
  name: string;
  endpoint: string;
  setupSource: string;
  configurationState: string;
  environmentId?: string;
  clientInstanceId?: string;
  credentialRef?: { kind: string; id: string };
  localService?: { instanceId: string };
}

function savedStations(): {
  defaultProfile: string | null;
  profiles: SavedProfile[];
} {
  return JSON.parse(
    readFileSync(join(stationRoot, 'config', 'profiles.json'), 'utf8'),
  );
}

function ownedProfile(): SavedProfile | undefined {
  return savedStations().profiles.find(
    (profile) => profile.setupSource === 'local' && profile.localService,
  );
}

interface HostEnrolledDevice {
  mintKind: string;
  pin: string;
  deviceKey: string;
}

/**
 * `security/host-enrolled-devices.json` exactly as the host writes it
 * (`src-server/services/ssh/host-enrolled-devices.ts`): schema version 1 and
 * a `devices` object keyed by device id. Anything else fails the lane.
 */
function hostEnrolledDevices(): Record<string, HostEnrolledDevice> {
  const path = join(stationHome, 'security', 'host-enrolled-devices.json');
  if (!existsSync(path)) return {};
  const value = JSON.parse(readFileSync(path, 'utf8')) as {
    schemaVersion?: unknown;
    devices?: unknown;
  };
  assert.equal(value.schemaVersion, 1, 'host-enrolled devices schema');
  assert.ok(
    value.devices !== null &&
      typeof value.devices === 'object' &&
      !Array.isArray(value.devices),
    'host-enrolled devices are an object keyed by device id',
  );
  return value.devices as Record<string, HostEnrolledDevice>;
}

/** The pinned listener the home publishes now. */
function publishedListener(): { tlsPort: number; ownerPid: number } {
  const value = JSON.parse(
    readFileSync(join(stationHome, 'runtime', 'host-tls.json'), 'utf8'),
  ) as { tlsPort?: unknown; ownerPid?: unknown };
  assert.equal(typeof value.tlsPort, 'number');
  assert.equal(typeof value.ownerPid, 'number');
  return value as { tlsPort: number; ownerPid: number };
}

/**
 * The app's own handshake bridge, as its connection probe uses it. For a
 * saved Station whose credential is host-enrolled the shell reads it over
 * the pinned listener the home publishes now, or refuses; it does not fall
 * back to the plain listener. The Station must name the saved environment.
 */
async function pinnedHandshake(profile: SavedProfile): Promise<void> {
  const answer = await invoke('station_native_public_handshake', {
    url: `${profile.endpoint}/.well-known/station/v1`,
  });
  assert.equal(answer.ok, true, JSON.stringify(answer));
  const response = (answer as { ok: true; value: unknown }).value as {
    status: number;
    body: string;
  };
  assert.equal(response.status, 200);
  const body = JSON.parse(response.body) as { environmentId?: unknown };
  assert.ok(profile.environmentId, 'the saved Station records its environment');
  assert.equal(body.environmentId, profile.environmentId);
}

const secretPath = () => join(stationHome, 'runtime', 'local-grant.secret');
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** The app's own connection probe settled and Home shows what it read. */
async function waitForHome(label: string): Promise<void> {
  let lastState = '';
  try {
    await driver.waitUntil(
      async () => {
        lastState = String(
          await driver.execute(() => {
            const control = document.querySelector<HTMLElement>(
              '[data-testid="app-toolbar-connection"]',
            );
            const main = document.querySelector('main');
            return control
              ? `${control.className} | ${control.getAttribute('title')} | home=${/Start your first conversation|coding engines/u.test(main?.innerText ?? '')}`
              : 'no connection control';
          }),
        );
        return (
          lastState.includes('app-toolbar__conn--connected') &&
          lastState.endsWith('home=true')
        );
      },
      { timeout: 120_000, timeoutMsg: `${label}: the app never reached Home.` },
    );
  } finally {
    writeFileSync(
      join(out, `sidecar-cutover-${label}.txt`),
      `${lastState}\n---\n${String(
        await driver.execute(() => document.body.innerText.slice(0, 4000)),
      )}`,
    );
  }
}

async function generation(): Promise<number | undefined> {
  const status = await invoke('bundled_server_status');
  if (!status.ok) return undefined;
  const value = status.value as { phase?: string; generation?: number };
  return value.phase === 'running' ? value.generation : undefined;
}

let failure: unknown;
try {
  await driver.waitUntil(
    async () =>
      Boolean(await driver.execute(() => document.readyState !== 'loading')),
    { timeout: 60_000, timeoutMsg: 'The app page never loaded.' },
  );
  await driver.execute(() => {
    if (document.visibilityState !== 'hidden') return;
    const state: PropertyDescriptor = { configurable: true };
    state.get = () => 'visible';
    Reflect.defineProperty(document, 'visibilityState', state);
    const hidden: PropertyDescriptor = { configurable: true };
    hidden.get = () => false;
    Reflect.defineProperty(document, 'hidden', hidden);
    document.dispatchEvent(new Event('visibilitychange'));
  });

  // The pinned startup proof revealed the app and its own boot enrolled the
  // owned local Station over the pinned listener.
  await waitForHome('first-boot');
  const migrated = ownedProfile();
  assert.ok(migrated, 'the channel keeps one owned local Station');
  assert.match(
    migrated.credentialRef?.id ?? '',
    /^host-enrolled:/u,
    'the owned local Station now holds a host-enrolled credential',
  );
  assert.equal(migrated.configurationState, 'configured');
  assert.match(migrated.endpoint, /^http:\/\/127\.0\.0\.1:\d+$/u);
  assert.match(
    migrated.clientInstanceId ?? '',
    UUID,
    'the migrated Station records its client id',
  );
  const stations = savedStations();
  assert.equal(
    stations.profiles.filter((profile) => profile.setupSource === 'local')
      .length,
    1,
    'no second saved entry for the sidecar',
  );
  // The fixture starts with no saved default and the app selects its own
  // Station per process; the migration leaves the saved default as it was.
  assert.equal(stations.defaultProfile, null);
  const enrolled = hostEnrolledDevices();
  const deviceIds = Object.keys(enrolled);
  assert.equal(deviceIds.length, 1, 'one host-enrolled device');
  const [deviceId] = deviceIds;
  assert.equal(
    enrolled[deviceId].mintKind,
    'desktop-host',
    'the device is the Station app on this computer',
  );
  assert.ok(enrolled[deviceId].pin, 'the device is bound to the home key');
  assert.equal(
    existsSync(secretPath()),
    false,
    'a home that took the cutover has no per-boot secret',
  );
  await pinnedHandshake(migrated);
  const listenerBefore = publishedListener();
  writeFileSync(
    join(out, 'sidecar-cutover-first-boot.png'),
    await driver.screenshot(),
  );

  // Restart the sidecar: the new generation proves itself the same way and
  // the saved Station keeps its credential and identity.
  const before = await generation();
  assert.ok(before, 'the sidecar is running');
  const restarted = await invoke('restart_bundled_server');
  assert.equal(restarted.ok, true, JSON.stringify(restarted));
  await driver.waitUntil(
    async () => {
      const next = await generation();
      return next !== undefined && next > before;
    },
    { timeout: 120_000, timeoutMsg: 'The sidecar never came back.' },
  );
  // A new child published its own pinned listener.
  await driver.waitUntil(
    async () => {
      try {
        return publishedListener().ownerPid !== listenerBefore.ownerPid;
      } catch {
        return false;
      }
    },
    {
      timeout: 120_000,
      timeoutMsg: 'The restarted sidecar never published its pinned listener.',
    },
  );
  const after = ownedProfile();
  assert.ok(after, 'the owned local Station is still saved');
  assert.equal(after.name, migrated.name);
  assert.equal(after.credentialRef?.id, migrated.credentialRef?.id);
  assert.equal(after.clientInstanceId, migrated.clientInstanceId);
  assert.equal(savedStations().defaultProfile, null);
  // Fresh evidence from the new listener, not the page left from before.
  await pinnedHandshake(after);
  await waitForHome('after-restart');
  assert.deepEqual(
    Object.keys(hostEnrolledDevices()),
    [deviceId],
    'the restart enrolled nothing new',
  );
  assert.equal(
    existsSync(secretPath()),
    false,
    'the restarted sidecar wrote no per-boot secret',
  );
  writeFileSync(
    join(out, 'sidecar-cutover-after-restart.png'),
    await driver.screenshot(),
  );
  console.log(
    'PASS: a cut-over home started over the pinned proof, migrated its own saved Station once, reached Home, and kept it across a sidecar restart',
  );
} catch (error) {
  failure = error;
} finally {
  await fixture.stop();
}
if (failure) throw failure;
