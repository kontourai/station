import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startTauriShellFixture } from './direct-webdriver.js';

// Exercise the native host independently of the menu's permission checks.
// The window lifecycle checks run offline. Storage verification needs a test site.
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
// A successful removal callback alone does not prove that the next WebView
// cannot read the old cookies. Use only an explicitly supplied test origin.
async function verifyStorage(origin: string) {
  const first = { ...site, origin };
  const second = { ...first, principalKey: 'other' };
  const key = `station${randomUUID().replaceAll('-', '')}`;

  async function visit(
    target: typeof site,
    expected: string | null,
    write?: string,
  ) {
    const before = await driver.windowHandles();
    succeeded(await dispatch('open', target));
    try {
      const added = (await driver.windowHandles()).filter(
        (h) => !before.includes(h),
      );
      assert.equal(added.length, 1);
      await driver.switchWindow(added[0]);
      await driver.waitUntil(
        () =>
          driver.execute(
            (url) =>
              location.origin === url && document.readyState === 'complete',
            origin,
          ),
        {
          timeout: 30_000,
          timeoutMsg: 'Test site did not load at the expected origin',
        },
      );
      const read = () =>
        driver.execute(
          (name) => [
            document.cookie
              .split('; ')
              .find((c) => c.startsWith(`${name}=`))
              ?.split('=')[1] ?? null,
            localStorage.getItem(name),
          ],
          key,
        );
      assert.deepEqual(await read(), [expected, expected]);
      if (write) {
        await driver.execute(
          (name, value) => {
            // biome-ignore lint/suspicious/noDocumentCookie: exercise the WebView cookie store directly, including WebKit without Cookie Store API.
            document.cookie = `${name}=${value}; Secure; SameSite=Strict; Max-Age=600; Path=/`;
            localStorage.setItem(name, value);
          },
          key,
          write,
        );
        assert.deepEqual(await read(), [write, write]);
      }
    } finally {
      await driver.switchWindow('main');
      succeeded(await dispatch('close', target));
    }
  }

  await visit(first, null, 'first');
  await visit(second, null, 'second');
  if (process.platform !== 'linux') {
    await visit(first, 'first');
    succeeded(await dispatch('forget', first));
    await visit(second, 'second');
    succeeded(await dispatch('forget', second));
  }
  await visit(first, null);
  await visit(second, null);
  console.log('PASS: cookie and local storage isolation and cleanup');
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
    'PASS: two independent Project windows, origin refusal and close handling',
  );
  const origin = process.env.STATION_TAURI_E2E_SITE_ORIGIN;
  if (origin) await verifyStorage(origin);
  else
    console.log(
      'NOT RUN: cookie and storage checks require STATION_TAURI_E2E_SITE_ORIGIN',
    );
} finally {
  await fixture.stop();
}
