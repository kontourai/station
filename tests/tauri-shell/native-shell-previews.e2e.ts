import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startTauriShellFixture } from './direct-webdriver.js';

// Exercise the native host independently of the menu's permission checks.
// No public site needs to load for this window and store lifecycle proof.
const fixture = await startTauriShellFixture({ seedRemoteProfile: false });
const { driver } = fixture;
const site = {
  station: randomUUID(),
  projectId: 'first',
  principalKey: 'owner',
  origin: 'https://station-site.invalid',
};
type Result = { ok: true; value: unknown } | { ok: false; reason: string };
function dispatch(action: string, target = site) {
  return driver.execute(
    async (request) => {
      const shell = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (name: string, args: unknown) => Promise<unknown>;
        };
      };
      try {
        const value = await shell.__TAURI_INTERNALS__.invoke(
          'station_project_browser',
          { request },
        );
        return { ok: true, value } as const;
      } catch (error) {
        return { ok: false, reason: String(error) } as const;
      }
    },
    { ...target, action },
  );
}
function succeeded(result: Result) {
  assert.deepEqual(result, { ok: true, value: null });
}
try {
  await driver.waitUntil(
    async () => await driver.execute(() => '__TAURI_INTERNALS__' in window),
    { timeout: 30_000, timeoutMsg: 'Main native WebView did not start.' },
  );
  for (const origin of [
    'https://127.0.0.1',
    'https://tauri.localhost',
    `${site.origin}/private`,
  ]) {
    const result = await dispatch('open', { ...site, origin });
    assert.equal(result.ok, false, origin);
    assert.match(result.reason, /Expected a domain|Invalid Project site/);
  }
  succeeded(await dispatch('open'));
  succeeded(await dispatch('open'));
  const other = { ...site, projectId: 'second' };
  succeeded(await dispatch('open', other));
  for (const target of [site, other]) {
    assert.deepEqual(await dispatch('forget', target), {
      ok: false,
      reason: 'Close the site before clearing its data',
    });
    succeeded(await dispatch('close', target));
    if (process.platform !== 'linux')
      succeeded(await dispatch('forget', target));
  }
  console.log(
    'PASS: two independent Project windows, origin refusal and native site cleanup',
  );
} finally {
  await fixture.stop();
}
