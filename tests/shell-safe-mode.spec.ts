import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { REQUIRED_SLOT_DEFAULTS } from '@kontourai/station-contracts/required-slots';
import {
  createWorkspaceHomeRoleGrant,
  WORKSPACE_HOME_PROJECTION_FIELDS,
} from '@kontourai/station-contracts/workspace-home-role';
import { DistributionProfileService } from '../src-server/services/plugins/distribution-profile-service';
import {
  computeWorkspaceHomeRoleInstallDigest,
  workspaceHomeRolePath,
} from '../src-server/services/plugins/workspace-home-role-service';
import { expect, test } from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';
import {
  buildExamplePlugin,
  installPluginWithConsent,
} from './helpers/install-plugin';

const pluginName = 'shell-safe-mode-test';
// The files that hold Home and Chat (`scripts/vite-start-packs.ts`). Every
// interception below proves that it was asked for.
const homeFile = /\/assets\/start-shell-[^/]+\.js(?:\?|$)/;
const chatFile = /\/assets\/start-chat-[^/]+\.js(?:\?|$)/;
const browserBundle =
  /\/(?:api\/plugins\/[^/]+|plugin-draft\/generations\/[^/]+\/[^/]+)\/bundle\.(?:js|css)(?:\?|$)/;

test.use({ serviceWorkers: 'block' });

function runnerHome() {
  const home = process.env.STATION_E2E_HOME;
  if (process.env.STATION_E2E_RUNNER !== '1' || !home || !isAbsolute(home))
    throw new Error('Safe mode requires a runner-owned Station home.');
  return home;
}

function writeBrokenBundle(name: string) {
  const directory = join(runnerHome(), 'plugins', name);
  mkdirSync(join(directory, 'dist'), { recursive: true });
  writeFileSync(
    join(directory, 'plugin.json'),
    JSON.stringify({
      name,
      displayName: 'Broken browser plugin',
      version: '1.0.0',
    }),
  );
  writeFileSync(
    join(directory, 'dist', 'bundle.js'),
    `window.__stationSafeModePluginLoaded = true;
    document.documentElement.dataset.safeModePluginLoaded = 'true';
    throw new Error('Broken plugin fixture');`,
  );
  writeFileSync(join(directory, 'dist', 'bundle.css'), ':root {}');
  return () => rmSync(directory, { recursive: true, force: true });
}

test('a broken required Home module opens the plugin manager before any plugin fetch', async ({
  authenticatedRequest,
  page,
}) => {
  const remove = writeBrokenBundle(pluginName);
  try {
    const observedModule = page.waitForResponse(homeFile);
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

    // The real production module arrives and fails, without stubbing the shell
    // decision, plugin inventory, or recovery API. One that does not arrive is
    // the connection's doing, and is waited for.
    let failedLoads = 0;
    await page.route(homeFile, (route) => {
      failedLoads += 1;
      return route.fulfill({
        contentType: 'text/javascript',
        body: "throw new Error('Broken Home fixture');",
      });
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

    await page.unroute(homeFile);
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
    remove();
    expect(clear.ok()).toBe(true);
  }
});

test('Safe mode opens on its own when the code of Home and Chat is broken', async ({
  page,
}) => {
  const broken = new Set<string>();
  const breakFile = (file: RegExp) =>
    page.route(file, (route) => {
      broken.add(new URL(route.request().url()).pathname);
      return route.fulfill({
        contentType: 'text/javascript',
        body: "throw new Error('Broken file');",
      });
    });
  const safeMode = page.getByRole('heading', { name: 'Safe mode' });

  await breakFile(chatFile);
  await page.goto('/');
  await expect(safeMode).toBeVisible();
  await expect(page.getByText(/^Inbox\/Chat couldn't load/)).toBeVisible();
  expect([...broken]).toEqual([expect.stringMatching(chatFile)]);

  // Opened by its address as well. Parts outside the shell still ask for both
  // files here, so this page stands beside two that are broken.
  await breakFile(homeFile);
  broken.clear();
  await page.goto('/safe-mode');
  await expect(safeMode).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Leave Safe mode' }),
  ).toBeVisible();

  await expect.poll(() => broken.size).toBe(2);
  await expect(safeMode).toBeVisible();

  await page.goto('/');
  await expect(
    page.getByText(/^(Home|Inbox\/Chat) couldn't load/),
  ).toBeVisible();
  await expect(safeMode).toBeVisible();
  expect([...broken].some((file) => homeFile.test(file))).toBe(true);
});

test('live legacy Home override falls back after a render crash, disable and uninstall', async ({
  authenticatedRequest,
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const home = runnerHome();
  const name = 'safe-mode-home-override';
  const source = testInfo.outputPath('legacy-home-plugin');
  mkdirSync(source, { recursive: true });
  writeFileSync(
    join(source, 'plugin.json'),
    JSON.stringify({
      name,
      version: '1.0.0',
      entrypoint: './index.ts',
      workspacePanes: [
        {
          version: '1.0',
          id: 'safe-mode-home-override-pane',
          name: 'Legacy Home override',
          rendererId: 'renderer:plugin:safe-mode-home-override:home',
          renderer: { kind: 'plugin-component', name: 'legacy-home' },
          requiredRendererCapabilities: ['trusted-plugin-react'],
          placement: { supportedRegions: ['standalone'] },
          modes: [{ id: 'default' }],
          provenance: { origin: 'plugin', pluginId: name },
          lifecycle: { stage: 'stable' },
        },
      ],
    }),
  );
  writeFileSync(
    join(source, 'index.ts'),
    `import { createElement } from 'react';
    export const components = {
      'legacy-home': () => {
        if (sessionStorage.getItem('break-legacy-home'))
          throw new Error('Legacy Home renderer failed');
        return createElement('p', null, 'Installed Home override');
      },
    };`,
  );
  buildExamplePlugin(source);

  const grantPath = workspaceHomeRolePath(home);
  const builtin = page.locator('.home-view__start');
  const override = page.getByText('Installed Home override', { exact: true });
  const plugin = `/api/plugins/${name}`;
  const setBrowserEnabled = (enabled: boolean) =>
    authenticatedRequest.put('/api/plugins/safe-mode', {
      data: { name, enabled },
    });
  const expectHomeSource = async (state: string, source: string) => {
    const result = await authenticatedRequest.get('/api/plugins/home-role');
    expect(result.ok()).toBe(true);
    expect(await result.json()).toMatchObject({
      status: { state },
      slots: { home: { source } },
    });
  };

  await page.goto('/');
  await expect(builtin).toBeVisible();
  try {
    const installed = await installPluginWithConsent(
      resolveE2EApiBase(),
      source,
    );
    expect(installed.success).toBe(true);
    const entry = new DistributionProfileService(home)
      .listPluginWorkspacePaneContributions()
      .find((item) => item.pluginName === name);
    if (!entry) throw new Error('Installed Home contribution is missing');
    const grant = createWorkspaceHomeRoleGrant({
      descriptor: entry.descriptor,
      contribution: entry.contribution,
      grantedAt: '2026-10-20T00:00:00Z',
      projectionFields: WORKSPACE_HOME_PROJECTION_FIELDS,
    });
    if (!grant) throw new Error('Installed pane cannot hold legacy Home');
    // Seed the prior grant shape. Installation and all reads use real routes.
    const priorGrant = JSON.stringify({
      'home-role': {
        grant,
        installDigest: computeWorkspaceHomeRoleInstallDigest(
          join(home, 'plugins'),
          name,
        ),
      },
    });
    writeFileSync(grantPath, priorGrant, { flag: 'wx', mode: 0o600 });
    await expectHomeSource('granted', 'override');
    await page.reload();
    await expect(override).toBeVisible();
    await expect(builtin).toHaveCount(0);

    await page.evaluate(() => sessionStorage.setItem('break-legacy-home', '1'));
    await page.reload();
    await expect(
      page.getByText(/It failed while rendering.*Legacy Home renderer failed/),
    ).toBeVisible();
    await expect(builtin).toBeVisible();
    await expectHomeSource('granted', 'override');

    expect((await setBrowserEnabled(false)).ok()).toBe(true);
    await page.evaluate(() => sessionStorage.removeItem('break-legacy-home'));
    await page.reload();
    await expect(builtin).toBeVisible();
    await expect(
      page.getByText(/Station is showing the built-in Home/),
    ).toBeVisible();
    await expect(override).toHaveCount(0);

    expect((await setBrowserEnabled(true)).ok()).toBe(true);
    await page.reload();
    await expect(override).toBeVisible();
    expect((await authenticatedRequest.delete(plugin)).ok()).toBe(true);
    await page.reload();
    await expect(builtin).toBeVisible();
    await expectHomeSource('lapsed', 'default');
    expect(readFileSync(grantPath, 'utf8')).toBe(priorGrant);

    for (const id of Object.values(REQUIRED_SLOT_DEFAULTS)) {
      const path = `/api/plugins/${encodeURIComponent(id)}`;
      const removed = await authenticatedRequest.delete(path);
      expect(removed.status()).toBe(400);
      expect(await removed.json()).toMatchObject({
        error: expect.stringMatching(/Cannot uninstall required-slot default/),
      });
      const disabled = await authenticatedRequest.put(`${path}/overrides`, {
        data: { disabled: ['workspacePanes'] },
      });
      expect(disabled.status()).toBe(400);
      expect(await disabled.json()).toMatchObject({
        error: expect.stringMatching(/Cannot disable required-slot default/),
      });
    }
  } finally {
    const cleanup = await authenticatedRequest.delete(plugin);
    expect([200, 404]).toContain(cleanup.status());
    rmSync(grantPath, { force: true });
  }
});

test('only two failed trusted retries without a healthy render open a clean Safe mode document', async ({
  authenticatedRequest,
  page,
}) => {
  const name = 'shell-safe-mode-retry-test';
  const remove = writeBrokenBundle(name);
  const unavailable = page.getByRole('region', { name: 'Home unavailable' });
  const retry = unavailable.getByRole('button', { name: 'Retry' });
  const closeHome = unavailable.getByRole('button', { name: 'Close Home' });
  const builtin = page.locator('.home-view__start');
  const pluginMarker = page.locator('html[data-safe-mode-plugin-loaded]');
  const pluginGlobal = () =>
    page.evaluate(() => Reflect.has(window, '__stationSafeModePluginLoaded'));
  const failHomeAfterCommit = () =>
    page.evaluate(() => {
      sessionStorage.setItem('break-required-home', '1');
      const update = Reflect.get(window, '__stationTestHomeUpdate');
      if (typeof update !== 'function')
        throw new Error('Home render fixture did not mount');
      update('engaged');
    });
  try {
    // Without a Project to continue, Close Home goes to Settings. The
    // runner's shared Station can contain Projects created by other specs.
    await page.route(
      (url) => url.pathname === '/api/projects',
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({ json: { success: true, data: [] } })
          : route.fallback(),
    );
    await page.addInitScript(() => {
      if (sessionStorage.getItem('break-required-home') === null)
        sessionStorage.setItem('break-required-home', '1');
    });
    await page.route(homeFile, async (route) => {
      const response = await route.fetch();
      const original = await response.text();
      // Inject a fault into the built-in render, after successful module load.
      // Capture its existing state setter so the test can induce a later
      // render in the same occurrence after it has recovered.
      const state = /\b\w+\.useState\("pending"\)/;
      const field = 'className:`home-view__start';
      expect(original).toMatch(state);
      expect(original).toContain(field);
      const body = original
        .replace(
          state,
          (call) =>
            `((pair) => { window.__stationTestHomeUpdate = pair[1]; return pair; })(${call})`,
        )
        .replace(
          field,
          `className: (() => {
            const attempt = Number(sessionStorage.getItem('home-render-attempt') ?? 0);
            sessionStorage.setItem('home-render-attempt', String(attempt + 1));
            if (sessionStorage.getItem('break-required-home') === '1')
              throw new Error('Required Home renderer failed');
            return null;
          })() ?? \`home-view__start`,
        );
      await route.fulfill({ response, body });
    });
    const admittedPlugin = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === `/api/plugins/${name}/bundle.js`,
    );
    await page.goto('/');
    await admittedPlugin;
    await expect(pluginMarker).toHaveCount(1);
    expect(await pluginGlobal()).toBe(true);
    await expect(unavailable).toBeVisible();
    await expect(closeHome).toBeVisible();

    const observedRenders = () =>
      page.evaluate(() =>
        Number(sessionStorage.getItem('home-render-attempt')),
      );
    const beforeForgery = await observedRenders();
    await retry.evaluate((button: HTMLButtonElement) => {
      for (let index = 0; index < 3; index += 1) {
        window.dispatchEvent(
          new CustomEvent('station:required-slot-safe-mode', {
            detail: { slot: 'home', reason: 'repeated-render-failure' },
          }),
        );
        const forgedClick = new PointerEvent('click', { bubbles: true });
        button.dispatchEvent(forgedClick);
        button.onclick?.(forgedClick);
      }
      // A listener added by an admitted page script blocks every downstream
      // click handler. Recovery still receives genuine Retry activation.
      window.addEventListener(
        'click',
        (event) => event.stopImmediatePropagation(),
        true,
      );
    });
    await expect(unavailable).toBeVisible();
    expect(await observedRenders()).toBe(beforeForgery);

    const failedRetry = async () => {
      const prior = await observedRenders();
      await retry.click();
      await expect.poll(observedRenders).toBeGreaterThan(prior);
      await expect(unavailable).toBeVisible();
      await expect(page).not.toHaveURL(/\/safe-mode$/);
    };

    await failedRetry();
    await page.evaluate(() =>
      sessionStorage.setItem('break-required-home', '0'),
    );
    await retry.press('Enter');
    await expect(builtin).toBeVisible();

    await failHomeAfterCommit();
    await expect(unavailable).toBeVisible();
    await failedRetry();
    await page.evaluate(() => {
      // Neither a forged success observation nor a suppressed event bus can
      // reset the live kernel sequence.
      window.dispatchEvent(
        new CustomEvent('station:required-slot-safe-mode', {
          detail: { slot: 'home', reason: 'recovered' },
        }),
      );
      window.dispatchEvent = () => false;
    });
    await closeHome.evaluate((button: HTMLButtonElement) => {
      const forgedClose = new PointerEvent('click', { bubbles: true });
      button.dispatchEvent(forgedClose);
      button.onclick?.(forgedClose);
    });

    const recoveryRequests: string[] = [];
    let recoveryDocument = false;
    page.on('request', (request) => {
      if (
        request.isNavigationRequest() &&
        new URL(request.url()).pathname === '/safe-mode'
      )
        recoveryDocument = true;
      if (recoveryDocument && browserBundle.test(request.url()))
        recoveryRequests.push(request.url());
    });
    await retry.click();
    await expect(page).toHaveURL(/\/safe-mode$/);
    await expect(
      page.getByRole('heading', { name: 'Safe mode' }),
    ).toBeVisible();
    const broken = page
      .getByRole('listitem')
      .filter({ hasText: 'Broken browser plugin' });
    await broken.getByRole('button', { name: 'Disable browser code' }).click();
    await expect(broken.getByText(/Browser code disabled/)).toBeVisible();
    expect(recoveryDocument).toBe(true);
    expect(recoveryRequests).toEqual([]);
    await expect(pluginMarker).toHaveCount(0);
    expect(await pluginGlobal()).toBe(false);

    await page.evaluate(() =>
      sessionStorage.setItem('break-required-home', '0'),
    );
    await page.getByRole('button', { name: 'Leave Safe mode' }).click();
    await expect(builtin).toBeVisible();
    await failHomeAfterCommit();
    await closeHome.click();
    await expect(page).toHaveURL((url) => url.pathname === '/settings');
    await expect(unavailable).toHaveCount(0);
  } finally {
    const clear = await authenticatedRequest.put('/api/plugins/safe-mode', {
      data: { name, enabled: true },
    });
    remove();
    expect(clear.ok()).toBe(true);
  }
});

test('trusted Close and Minimize recover the built-in Chat dock', async ({
  page,
}) => {
  await page.route(chatFile, async (route) => {
    const response = await route.fetch();
    const original = await response.text();
    // The compiler can insert a translation hook before the pane reads its
    // props. Inject at the unique props binding wherever it falls in render.
    const paneProps =
      /\{placement:[\w$]+,projectSlug:[\w$]+,layoutSlug:[\w$]+,onRequestAuth:[\w$]+\}=[\w$]+;/g;
    expect(original.match(paneProps) ?? []).toHaveLength(1);
    const body = original.replace(
      paneProps,
      (binding) => `${binding}
        if (new URLSearchParams(location.search).get('chat') === 'failed-chat')
          throw new Error('Required Chat renderer failed');`,
    );
    await route.fulfill({ response, body });
  });

  const link = '/?dock=open&chat=failed-chat';
  const unavailable = page.getByRole('region', { name: 'Chat unavailable' });
  const openFailure = async () => {
    await page.goto(link);
    await expect(unavailable).toBeVisible();
    await expect(unavailable).toContainText('Required Chat renderer failed');
    // Both controls must work when ordinary click handlers are blocked.
    await page.evaluate(() =>
      window.addEventListener(
        'click',
        (event) => event.stopImmediatePropagation(),
        true,
      ),
    );
  };

  await openFailure();
  await unavailable.getByRole('button', { name: 'Close this chat' }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/' &&
      !url.searchParams.has('chat') &&
      url.searchParams.get('dock') === 'open',
  );
  await expect(page.getByRole('region', { name: 'Chat dock' })).toBeVisible();
  await expect(unavailable).toHaveCount(0);

  await openFailure();
  await unavailable.getByRole('button', { name: 'Minimize' }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/' &&
      url.searchParams.get('chat') === 'failed-chat' &&
      !url.searchParams.has('dock'),
  );
  await expect(unavailable).toBeHidden();
});
