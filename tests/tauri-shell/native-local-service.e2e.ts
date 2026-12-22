import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { upsertInstance } from '@kontourai/station-shared/instance-registry';
import { lookupProcessBirthFingerprint } from '@kontourai/station-shared/process-identity';
import { startTauriShellFixture } from './direct-webdriver.js';

// #6020 L10 against the real shell and a real Station: a Station already
// running as a service on this computer, with the pinned local listener
// preview on, is offered by the app and connected with one click, through
// host enrollment over TLS pinned to the home's identity key.
//
// The service is the production server (`dist-server/command-station.js`)
// run in the fixture home, registered the way `station service install`
// registers one. The app uses the mock credential store, so this proves the
// app's behaviour, not keychain custody (S7).
//
// Named fixture seam: the app pauses its connection probe while its window
// is hidden, so on a locked or asleep screen the header stays on its first
// state. This lane records what the screen was and reports the window
// visible, which is the state of a person using the app; from there the
// product's own probe, route and native commands run unchanged.
const root = resolve(import.meta.dirname, '../..');
let service: ChildProcess | undefined;
let servicePort = 0;
let serviceHome = '';
let fixtureRoot = '';

const fixture = await startTauriShellFixture({
  seedRemoteProfile: false,
  beforeLaunch: async ({ stationRoot, stationHome, instance, serverPort }) => {
    serviceHome = stationHome;
    fixtureRoot = stationRoot;
    // The app starts no sidecar for a home a service owns, so the service
    // takes the port block the fixture reserved for the app's own server.
    servicePort = serverPort;
    const config = join(stationHome, 'config');
    mkdirSync(config, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(config, 'feature-previews.json'),
      `${JSON.stringify({ 'pinned-local-host': { enabled: true } })}\n`,
      { mode: 0o600 },
    );
    const log = createWriteStream(
      join(root, '.kontourai', 'tauri-shell-e2e', 'service.log'),
      { flags: 'w' },
    );
    service = spawn(
      process.execPath,
      [join(root, 'dist-server', 'command-station.js')],
      {
        cwd: root,
        env: {
          ...process.env,
          STATION_HOME: stationHome,
          STATION_ROOT: stationRoot,
          STATION_INSTANCE: instance,
          // The lifecycle's own launch sets these: the identity route, which
          // the app's connection probe reads, answers only to a process that
          // can say which instance and boot it is.
          STATION_INSTANCE_ID: instance,
          STATION_BOOT_ID: randomUUID(),
          PORT: String(servicePort),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    service.stdout?.pipe(log, { end: false });
    service.stderr?.pipe(log, { end: false });
    const endpoint = join(stationHome, 'runtime', 'host-tls.json');
    const deadline = Date.now() + 90_000;
    while (!existsSync(endpoint)) {
      if (Date.now() > deadline || service.exitCode !== null)
        throw new Error('The service never published its pinned listener.');
      await new Promise((settle) => setTimeout(settle, 250));
    }
    const pid = service.pid!;
    upsertInstance(
      `${instance}-service`,
      {
        type: 'service',
        port: servicePort,
        pid,
        birth: lookupProcessBirthFingerprint(pid) ?? undefined,
      },
      stationHome,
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
  // The page answers with a promise; adopt it whether the driver already
  // resolved it or not.
  return driver.execute(invokeInPage, command, args).then((settled) => settled);
}

function devicesInHome(): unknown[] {
  const path = join(serviceHome, 'security', 'host-enrolled-devices.json');
  if (!existsSync(path)) return [];
  const value = JSON.parse(readFileSync(path, 'utf8')) as {
    devices?: Record<string, unknown> | unknown[];
  };
  const devices = value.devices ?? value;
  return Array.isArray(devices) ? devices : Object.values(devices);
}

/**
 * What the lane records when the connection does not settle, so a failure
 * names the half that failed. Nothing here reads or writes a credential:
 * the saved Station is described by its non-secret fields, the handshake is
 * public, and the device record is counted.
 */
async function connectionDiagnostics(): Promise<string> {
  const lines: string[] = [];
  let profile:
    | {
        name?: string;
        endpoint?: string;
        configurationState?: string;
        environmentId?: string;
        credentialRef?: { id?: string };
      }
    | undefined;
  try {
    const saved = JSON.parse(
      readFileSync(join(fixtureRoot, 'config', 'profiles.json'), 'utf8'),
    ) as { profiles?: (typeof profile)[] };
    profile = saved.profiles?.find((candidate) =>
      candidate?.credentialRef?.id?.startsWith('host-enrolled:'),
    );
    lines.push(
      profile
        ? `saved station: ${profile.name} ${profile.configurationState} endpoint=${profile.endpoint} environment=${profile.environmentId ? 'recorded' : 'missing'} credential=host-enrolled`
        : 'saved station: no host-enrolled entry',
    );
  } catch (error) {
    lines.push(`saved station: unreadable (${String(error)})`);
  }
  try {
    const published = JSON.parse(
      readFileSync(join(serviceHome, 'runtime', 'host-tls.json'), 'utf8'),
    ) as { tlsPort?: number };
    const enrolledPort = profile?.endpoint
      ? new URL(profile.endpoint).port
      : 'none';
    lines.push(
      `pinned listener: published port ${published.tlsPort}, enrolled port ${enrolledPort}`,
    );
  } catch (error) {
    lines.push(`pinned listener: unpublished (${String(error)})`);
  }
  lines.push(`host-enrolled devices: ${devicesInHome().length}`);
  if (profile?.endpoint) {
    // The connection probe's first half, through the same native bridge.
    const handshake = await invoke('station_native_public_handshake', {
      url: `${profile.endpoint}/.well-known/station/v1`,
    });
    if (!handshake.ok) {
      lines.push(`public handshake: refused ${handshake.reason}`);
    } else {
      const response = handshake.value as { status?: number; body?: string };
      let environment = 'unparsed';
      try {
        const body = JSON.parse(response.body ?? '') as {
          environmentId?: unknown;
        };
        environment =
          body.environmentId === profile.environmentId ? 'matches' : 'differs';
      } catch {
        // Recorded as unparsed.
      }
      lines.push(
        `public handshake: HTTP ${response.status}, environment ${environment}`,
      );
    }
  }
  return lines.join('\n');
}

let failure: unknown;
try {
  // The named fixture seam above, applied once the page exists and before
  // the app's first screen.
  await driver.waitUntil(
    async () =>
      Boolean(await driver.execute(() => document.readyState !== 'loading')),
    { timeout: 60_000, timeoutMsg: 'The app page never loaded.' },
  );
  const screenState = await driver.execute(() => {
    const wasHidden = document.visibilityState === 'hidden';
    if (wasHidden) {
      // Assigned, not written in a literal: a literal's `get:` is a named
      // function, which the test runner wraps in a helper the page lacks.
      const state: PropertyDescriptor = { configurable: true };
      state.get = () => 'visible';
      Reflect.defineProperty(document, 'visibilityState', state);
      const hidden: PropertyDescriptor = { configurable: true };
      hidden.get = () => false;
      Reflect.defineProperty(document, 'hidden', hidden);
      document.dispatchEvent(new Event('visibilitychange'));
    }
    return wasHidden ? 'hidden' : 'visible';
  });

  // The app finds the service and offers it, before anything is sent.
  await driver.waitUntil(
    async () => {
      const offer = await invoke('station_local_service_offer');
      return (
        offer.ok && (offer.value as { state?: string }).state === 'available'
      );
    },
    {
      timeout: 60_000,
      timeoutMsg: 'The app never offered the Station running on this computer.',
    },
  );
  assert.deepEqual(devicesInHome(), []);

  // One click: the first-run dialog offers it in place of local setup.
  const button =
    'button[aria-label="Use the Station already running on this computer"]';
  await driver.waitUntil(
    async () =>
      Boolean(
        await driver.execute((selector) => {
          const element = document.querySelector<HTMLElement>(selector);
          if (!element) return false;
          // Painted, not only in the DOM.
          const box = element.getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        }, button),
      ),
    {
      timeout: 60_000,
      timeoutMsg: 'The first-run dialog never offered the running Station.',
    },
  );
  writeFileSync(
    join(root, '.kontourai', 'tauri-shell-e2e', 'local-service-offer.png'),
    await driver.screenshot(),
  );
  await driver.clickElement((await driver.findElement(button))!);

  // The app enrolled over the pinned listener and selected the Station.
  await driver.waitUntil(
    async () => {
      const offer = await invoke('station_local_service_offer');
      return (
        offer.ok && (offer.value as { state?: string }).state === 'connected'
      );
    },
    {
      timeout: 60_000,
      timeoutMsg: 'The app never connected to the running Station.',
    },
  );
  assert.equal(devicesInHome().length, 1, 'one host-enrolled device');
  await driver.waitUntil(
    async () =>
      !(await driver.findElement(button)) &&
      Boolean(await driver.findElement('main')),
    {
      timeout: 60_000,
      timeoutMsg: 'The dialog never closed onto the app.',
    },
  );
  // The app is working against the Station, not just holding a credential:
  // its own probe settles the connection, and Home shows what it read from
  // the Station (the first-run panel the Station's boot answer selects).
  let lastState = '';
  // Every distinct state the connection control showed, with when, so a
  // failure says whether it ever connected and then dropped.
  const states: string[] = [];
  const started = Date.now();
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
        if (states.at(-1)?.endsWith(lastState) !== true)
          states.push(
            `+${Math.round((Date.now() - started) / 1000)}s ${lastState}`,
          );
        return (
          lastState.includes('app-toolbar__conn--connected') &&
          lastState.endsWith('home=true')
        );
      },
      { timeout: 90_000, timeoutMsg: 'The connection never settled.' },
    );
  } finally {
    const diagnostics = await connectionDiagnostics().catch(
      (error: unknown) => `diagnostics failed: ${String(error)}`,
    );
    writeFileSync(
      join(root, '.kontourai', 'tauri-shell-e2e', 'local-service-page.txt'),
      `screen was ${screenState}\n${lastState}\n---\nstates:\n${states.join('\n')}\n---\n${diagnostics}\n---\n${String(
        await driver.execute(() => document.body.innerText.slice(0, 4000)),
      )}`,
    );
  }
  writeFileSync(
    join(root, '.kontourai', 'tauri-shell-e2e', 'local-service-connected.png'),
    await driver.screenshot(),
  );

  // A second click on a connected Station mints nothing new.
  const again = await invoke('station_local_service_connect');
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(devicesInHome().length, 1, 'connecting again reuses the device');

  // Its sockets go through the shell, never the webview: a terminal socket
  // with no ticket is refused by the host after a pinned handshake, and a
  // path outside the bridge's list is refused before anything is opened.
  const origin = `https://127.0.0.1:${
    (
      JSON.parse(
        readFileSync(join(serviceHome, 'runtime', 'host-tls.json'), 'utf8'),
      ) as {
        tlsPort: number;
      }
    ).tlsPort
  }`;
  const refusedPath = await invoke('station_native_socket_open', {
    url: `${origin.replace('https:', 'wss:')}/api/auth/status`,
    protocols: ['station.terminal.v2'],
    onEvent: { __TAURI_CHANNEL__: 0 },
  });
  assert.equal(refusedPath.ok, false);
  assert.match(
    (refusedPath as { reason: string }).reason,
    /socket_path_not_allowed|invalid args/,
  );
  console.log(
    'PASS: the app offered the running service, connected with one click over the pinned listener, and recorded one device',
  );
} catch (error) {
  failure = error;
} finally {
  try {
    await fixture.stop();
  } finally {
    service?.kill('SIGTERM');
  }
}
if (failure) throw failure;
