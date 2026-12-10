import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { expect, test } from './helpers/authenticated-request';

const pluginName = 'shell-safe-mode-test';
const homeModule = /\/assets\/HomeView-[^/]+\.js(?:\?|$)/;
const browserBundle = /\/api\/plugins\/[^/]+\/bundle\.(?:js|css)(?:\?|$)/;

test.use({ serviceWorkers: 'block' });

test('a missing required Home module opens the plugin manager before any plugin fetch', async ({
  authenticatedRequest,
  page,
}) => {
  const home = process.env.STATION_E2E_HOME;
  if (process.env.STATION_E2E_RUNNER !== '1' || !home || !isAbsolute(home))
    throw new Error('Safe mode requires a runner-owned Station home.');
  const directory = join(home, 'plugins', pluginName);
  mkdirSync(join(directory, 'dist'), { recursive: true });
  writeFileSync(
    join(directory, 'plugin.json'),
    JSON.stringify({
      name: pluginName,
      displayName: 'Broken browser plugin',
      version: '1.0.0',
    }),
  );
  writeFileSync(
    join(directory, 'dist', 'bundle.js'),
    'throw new Error("Broken plugin fixture");',
  );
  writeFileSync(join(directory, 'dist', 'bundle.css'), ':root {}');

  try {
    const observedModule = page.waitForResponse(homeModule);
    const observedPlugin = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname ===
        `/api/plugins/${pluginName}/bundle.js`,
    );
    await page.goto('/');
    expect((await observedModule).ok()).toBe(true);
    await observedPlugin;
    await expect(
      page.getByRole('region', { name: 'Home', exact: true }),
    ).toBeVisible();

    // Abort the real production module request, without stubbing the shell
    // decision, plugin inventory, or recovery API.
    let failedLoads = 0;
    await page.route(homeModule, (route) => {
      failedLoads += 1;
      return route.abort('failed');
    });
    const requests: string[] = [];
    page.on('request', (request) => {
      if (browserBundle.test(request.url())) requests.push(request.url());
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Safe mode' })).toBeVisible({
      timeout: 20_000,
    });
    expect(failedLoads).toBeGreaterThan(0);
    await expect(
      page.getByText("Home couldn't load. Plugin browser code is paused.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Installed plugins' }),
    ).toBeVisible();
    const broken = page
      .getByRole('listitem')
      .filter({ hasText: 'Broken browser plugin' });
    await broken.getByRole('button', { name: 'Disable browser code' }).click();
    await expect(broken.getByText(/Browser code disabled/)).toBeVisible();
    expect(requests).toEqual([]);

    await page.unroute(homeModule);
    await page.getByRole('button', { name: 'Leave Safe mode' }).click();
    await expect(
      page.getByRole('region', { name: 'Home', exact: true }),
    ).toBeVisible();
    expect(requests.filter((url) => url.includes(pluginName))).toEqual([]);

    // Unload Home before measuring requests from the explicit Safe mode entry.
    await page.goto('about:blank');
    requests.length = 0;
    await page.goto('/safe-mode');
    await expect(
      page.getByRole('heading', { name: 'Safe mode' }),
    ).toBeVisible();
    await expect(
      broken.getByRole('button', { name: 'Enable browser code' }),
    ).toBeVisible();
    expect(requests).toEqual([]);
  } finally {
    const clear = await authenticatedRequest.put('/api/plugins/safe-mode', {
      data: { name: pluginName, enabled: true },
    });
    rmSync(directory, { recursive: true, force: true });
    expect(clear.ok()).toBe(true);
  }
});
