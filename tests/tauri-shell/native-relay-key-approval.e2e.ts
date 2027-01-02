/**
 * Packaged macOS shell proof for the first native relay onboarding step.
 * This exercises the real WebView -> Tauri command -> OS keyring path. It does
 * not establish a broker route, account session, Device grant, or Project work.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { findFreePortOutside } from '../../scripts/lib/free-ports.mjs';
import {
  startTauriShellFixture,
  type TauriShellFixtureOptions,
} from './direct-webdriver.js';
import { reportVisible } from './report-visible.js';

const APP_IDENTIFIER = 'io.kontourai.station.webdriver';
const KEYRING_SERVICE = 'io.kontourai.station.relay-proof';

function proofAccount(clientInstanceId: string) {
  const appHash = createHash('sha256')
    .update(APP_IDENTIFIER)
    .digest('base64url');
  return `native-proof:v1:dev:${appHash}:${clientInstanceId}`;
}

function keyringStatus(account: string) {
  const result = spawnSync(
    'security',
    ['find-generic-password', '-s', KEYRING_SERVICE, '-a', account],
    { encoding: 'utf8', windowsHide: true },
  );
  if (result.error || ![0, 44].includes(result.status ?? -1))
    throw new Error('Keychain lookup failed; fixture ownership is unresolved.');
  return result.status;
}

function removeOwnedProofKey(account: string) {
  if (keyringStatus(account) === 44) return;
  const deleted = spawnSync(
    'security',
    ['delete-generic-password', '-s', KEYRING_SERVICE, '-a', account],
    { encoding: 'utf8', windowsHide: true },
  );
  assert.equal(
    deleted.status,
    0,
    'could not remove the exact fixture proof key',
  );
  assert.equal(
    keyringStatus(account),
    44,
    'fixture proof key remained after cleanup',
  );
}

async function readProof(
  route: NonNullable<TauriShellFixtureOptions['seedRelayRoute']>,
) {
  const { clientInstanceId } = route;
  const fixture = await startTauriShellFixture({
    seedRemoteProfile: false,
    seedRelayRoute: route,
    realCredentialStore: true,
    onProcessStarted: () => console.log('[relay-proof] process started'),
  });
  try {
    const driver = fixture.driver;
    console.log('[relay-proof] driver connected');
    // Apply the visibility fixture to Station, never the initial blank page.
    await driver.waitUntil(
      () => driver.execute(() => location.protocol === 'tauri:'),
      {
        timeout: 60_000,
        timeoutMsg: 'The packaged WebView did not open Station.',
      },
    );
    const visibility = await reportVisible(driver);
    console.log(`[relay-proof] WebView ${visibility}`);
    console.log('[relay-proof] waiting for Home');
    try {
      await driver.waitUntil(
        async () => {
          const state = await driver.execute(() => {
            if (document.hidden) return 'hidden';
            return location.protocol === 'tauri:' &&
              document.querySelector('main .start-composer textarea')
              ? 'home'
              : 'waiting';
          });
          // A runner can lock after WebKit first reported a visible page.
          if (state === 'hidden') {
            await reportVisible(driver);
            console.log('[relay-proof] WebView hidden');
          }
          return state === 'home' && driver.ownsSidecar(fixture.serverPort);
        },
        {
          timeout: 60_000,
          timeoutMsg: 'Packaged local Station did not reach Home.',
        },
      );
    } catch (error) {
      // Keep the original failure. Neither the response nor page text belongs
      // in the public log, even on a fresh fixture.
      const response = await fetch(
        `http://127.0.0.1:${fixture.serverPort}/api/system/status`,
        { signal: AbortSignal.timeout(3000), redirect: 'manual' },
      ).catch(() => undefined);
      console.log(
        response
          ? '[relay-proof] local server answered'
          : '[relay-proof] local server unreachable',
      );
      await response?.body?.cancel().catch(() => {});
      const sidecar = await driver
        .sidecarState(fixture.serverPort)
        .catch(() => 'unavailable');
      console.log(`[relay-proof] sidecar ${sidecar}`);
      const stage = await driver
        .execute(() => {
          if (document.querySelector('[data-access-checking]'))
            return 'checking access';
          if (document.querySelector('.desktop-setup__choices'))
            return 'desktop setup';
          if (document.querySelector('.station-preparing')) return 'preparing';
          if (document.querySelector('.station-startup')) return 'startup';
          if (document.querySelector('main .start-composer textarea'))
            return 'home';
          if (document.querySelector('main')) return 'main without composer';
          return 'no main';
        })
        .catch(() => 'unavailable');
      console.log(`[relay-proof] page ${stage}`);
      throw error;
    }
    console.log('[relay-proof] opening saved routes');
    await driver.navigateApp('/connections/computers');
    // The local Station stays active. Preparing a key must not select the route.
    async function assertRouteNeedsSetup() {
      const routes = await driver.execute(() =>
        Array.from(
          document.querySelectorAll(
            'section[aria-label="Saved broker routes"] .connections-computers__row',
          ),
          (row) => ({
            name: row.querySelector('.page-row__label')?.textContent?.trim(),
            status: row
              .querySelector('.connections-computers__state')
              ?.textContent?.trim(),
          }),
        ),
      );
      assert.deepEqual(routes, [{ name: route.name, status: 'Setup needed' }]);
    }
    let prepare: string | undefined;
    await driver.waitUntil(
      async () => {
        prepare = await driver.findElement(
          '.relay-route-key-approval__prepare button',
        );
        return Boolean(prepare);
      },
      {
        timeout: 60_000,
        timeoutMsg: 'Saved relay route did not expose native key preparation.',
      },
    );
    assert.ok(prepare);
    await assertRouteNeedsSetup();
    console.log('[relay-proof] requesting metadata');
    await driver.clickElement(prepare);
    await driver.waitUntil(
      async () =>
        Boolean(
          await driver.findElement(
            'section[aria-label="Public install proof metadata"]',
          ),
        ),
      {
        timeout: 30_000,
        timeoutMsg: 'Native keyring preparation did not reach the WebView.',
      },
    );
    const summary = await driver.findElement(
      'section[aria-label="Public install proof metadata"] details:first-of-type summary',
    );
    assert.ok(summary);
    await driver.clickElement(summary);
    const metadata = await driver.execute(() => {
      const section = document.querySelector(
        'section[aria-label="Public install proof metadata"]',
      );
      if (!section) return null;
      return Object.fromEntries(
        Array.from(section.querySelectorAll('details[open] dl > div')).map(
          (entry) => [
            entry.querySelector('dt')?.textContent?.trim() ?? '',
            entry.querySelector('dd')?.textContent?.trim() ?? '',
          ],
        ),
      );
    });
    console.log('[relay-proof] verifying metadata and storage');
    assert.ok(metadata);
    assert.equal(metadata.App, APP_IDENTIFIER);
    assert.equal(metadata.Channel, 'dev');
    assert.equal(metadata['Client instance'], clientInstanceId);
    assert.match(metadata['Key thumbprint'] ?? '', /^[A-Za-z0-9_-]{43}$/u);
    const publicKey = JSON.parse(metadata['Public key'] ?? 'null');
    assert.equal(publicKey.kty, 'EC');
    assert.equal(publicKey.crv, 'P-256');
    assert.equal(
      keyringStatus(proofAccount(clientInstanceId)),
      0,
      'proof key not in OS keyring',
    );
    const trustStatus = await driver.execute(
      () =>
        document.querySelector('.relay-route-key-approval')?.textContent ?? '',
    );
    assert.match(trustStatus, /Station needs confirmation/u);
    await assertRouteNeedsSetup();
    return { publicKey, thumbprint: metadata['Key thumbprint'] };
  } finally {
    await fixture.stop();
  }
}

async function main() {
  if (process.platform !== 'darwin')
    throw new Error('native relay keyring shell proof requires macOS');
  console.log('[relay-proof] checking fixture ownership');
  const clientInstanceId = randomUUID();
  const account = proofAccount(clientInstanceId);
  const brokerPort = await findFreePortOutside(20_000, 8);
  const route = {
    name: `relay-proof-${clientInstanceId.slice(0, 8)}`,
    endpoint: 'https://station.example',
    brokerOrigin: `http://127.0.0.1:${brokerPort}`,
    stationId: randomUUID(),
    enrollmentId: randomUUID(),
    clientInstanceId,
  };
  assert.equal(
    keyringStatus(account),
    44,
    'fixture proof account already exists',
  );
  try {
    console.log('[relay-proof] preparing key');
    const prepared = await readProof(route);
    // A fresh WebView and home must recover the same install key from macOS.
    console.log('[relay-proof] recovering key');
    assert.deepEqual(await readProof(route), prepared);
    console.log('[relay-proof] checking cleanup');
  } finally {
    removeOwnedProofKey(account);
  }
  console.log(
    'Native relay proof survived restart and the fixture key was removed.',
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
