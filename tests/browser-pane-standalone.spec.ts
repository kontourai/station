import type { Notification } from '@kontourai/station-contracts/notification';
import {
  type BrowserSessionView,
  parseWorkspaceBrowserPaneState,
  workspaceBrowserPaneCatalogInstance,
} from '@kontourai/station-contracts/workspace-browser-pane';
import { WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR } from '@kontourai/station-contracts/workspace-browser-preview';
import {
  parseWorkspacePaneDescriptor,
  parseWorkspacePaneInstance,
  type WorkspacePaneDescriptor,
  type WorkspacePaneInstance,
} from '@kontourai/station-contracts/workspace-pane';
import type { ProjectWorkspacePaneCatalog } from '@kontourai/station-sdk/workspace-pane';
import { expect, type Page } from '@playwright/test';
import { mockChatShell } from './helpers/chat-shell-fixture';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { checkLiveConversation } from './helpers/live-conversation';
import { installMockOrchestrationSse } from './helpers/orchestration';

const closedSession: BrowserSessionView = {
  browserSessionId: 'bs_11111111-1111-4111-8111-111111111111',
  projectId: 'default',
  projectSlug: 'default',
  principalKey: 'operator',
  reach: 'operator',
  url: 'https://example.com/',
  title: 'Example',
  viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
  generation: 1,
  state: 'closed',
  createdAt: '2026-11-29T10:00:00.000Z',
  updatedAt: '2026-11-29T10:00:00.000Z',
  history: { entries: [], total: 0 },
  activity: { agentDriven: true },
};

const catalogOccurrence = workspaceBrowserPaneCatalogInstance('default');
if (!catalogOccurrence) throw new Error('Invalid Browser catalog occurrence');
const browserInstance = catalogOccurrence;

function paneCatalog(
  descriptor: WorkspacePaneDescriptor,
  instance: WorkspacePaneInstance,
): ProjectWorkspacePaneCatalog {
  return {
    version: '1.0',
    projectId: 'default',
    projectSlug: 'default',
    contributions: [],
    descriptors: [descriptor],
    instances: [instance],
    availability: [
      {
        descriptorId: descriptor.id,
        instanceId: instance.instanceId,
        input: {
          rollout: 'available',
          distribution: 'enabled',
          context: { project: 'present' },
        },
        availability: {
          state: 'available',
          reason: { code: 'ready', source: 'resolver' },
        },
      },
    ],
  };
}

async function installShell(
  page: Page,
  catalog: ProjectWorkspacePaneCatalog,
  catalogUnavailable = false,
) {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await mockChatShell(page);
  await installMockOrchestrationSse(page);
  const reads = new Map<string, unknown>([
    ['/api/feature-previews', [{ id: 'browser-experience', enabled: true }]],
    [
      '/api/browser/projects/default/access',
      {
        projectId: 'default',
        role: 'operator',
        operator: true,
        browser: 'ready',
        experiencePreviewEnabled: true,
      },
    ],
    ['/api/browser/sessions', [closedSession]],
    [`/api/browser/sessions/${closedSession.browserSessionId}`, closedSession],
    ['/api/browser/projects/default/local-targets', []],
    [
      '/api/orchestration/pane-host/default/catalog',
      {
        projectSlug: 'default',
        support: 'supported',
        complete: true,
        contributions: [],
      },
    ],
    [
      '/api/projects/default/operating-state/availability',
      { hasBuilderRun: false },
    ],
    ['/api/me/notifications', []],
  ]);
  await page.route('**/api/**', (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') return route.fallback();
    if (pathname === '/api/projects/default/panes') {
      return route.fulfill({
        status: catalogUnavailable ? 503 : 200,
        contentType: 'application/json',
        body: JSON.stringify(
          catalogUnavailable
            ? { success: false, error: 'Catalog temporarily unavailable' }
            : { success: true, data: catalog },
        ),
      });
    }
    if (!reads.has(pathname)) return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: reads.get(pathname) }),
    });
  });
  const state = parseWorkspaceBrowserPaneState({
    version: '2.0',
    projectId: 'default',
    browserSessionId: closedSession.browserSessionId,
    browserSessionIds: [closedSession.browserSessionId],
    updatedAt: closedSession.updatedAt,
  });
  if (!state) throw new Error('Invalid stored Browser session');
  await page.addInitScript(
    ({ stateKey, state }) => {
      localStorage.setItem(
        `station:browser-preview-pane-state:v1:${encodeURIComponent(stateKey)}`,
        JSON.stringify(state),
      );
    },
    { stateKey: browserInstance.stateKey, state },
  );
  return {
    pageErrors,
    recoverCatalog: () => {
      catalogUnavailable = false;
    },
  };
}

function panePath(instance: WorkspacePaneInstance) {
  return `/projects/default/panes/${encodeURIComponent(instance.descriptorId)}/${encodeURIComponent(instance.instanceId)}`;
}

async function settleEntrance(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter(
              (animation) =>
                animation.playState === 'running' &&
                animation.effect?.getComputedTiming().iterations !== Infinity,
            ).length,
      ),
    )
    .toBe(0);
}

async function checkPhoneToolbar(page: Page, url: string, actions: string[]) {
  const toolbar = page.getByRole('form', { name: 'Browser toolbar' });
  await toolbar.hover();
  const host = toolbar.locator('.browser-pane__omni-host');
  await expect(host).toHaveText(new URL(url).host);
  expect(
    await host.evaluate((el) => {
      const text = document.createRange();
      text.selectNodeContents(el);
      return (
        text.getBoundingClientRect().width - el.getBoundingClientRect().width
      );
    }),
  ).toBeLessThanOrEqual(0);
  const address = toolbar.getByRole('textbox', { name: 'Address' });
  await address.click();
  await expect(address).toHaveValue(url);
  expect(
    await address.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
  ).toBeGreaterThanOrEqual(16);
  await address.press('Escape');
  const more = toolbar.getByRole('button', {
    name: /More browser actions/,
  });
  await more.click();
  await expect(
    page.getByRole('menuitem', { name: 'Forward', exact: true }),
  ).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Back', exact: true }).click();
  await expect.poll(() => actions).toEqual(['back']);
  await more.click();
  await page.getByRole('menuitem', { name: 'Forward', exact: true }).click();
  await expect.poll(() => actions).toEqual(['back', 'forward']);
}

test.use({ serviceWorkers: 'block' });

test.describe('Live view conversation', () => {
  for (const width of [390, 1440])
    for (const theme of ['dark', 'light'] as const) {
      test(`Browser at ${width} in ${theme}`, async ({ page }) => {
        await installShell(
          page,
          paneCatalog(
            WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR,
            browserInstance,
          ),
        );
        const record: BrowserSessionView & { surfaceId: string } = {
          ...closedSession,
          state: 'live',
          url: 'https://example.com/trips/weekend/routes/forest-trail',
          surfaceId: 'surface-1',
        };
        const base = `/api/browser/sessions/${record.browserSessionId}`;
        const actions: string[] = [];
        await page.route('**/api/browser/sessions**', (route) => {
          const request = route.request();
          const path = new URL(request.url()).pathname;
          if (request.method() === 'PUT' && path === `${base}/pane`) {
            const body = request.postDataJSON();
            // The restored session starts under human control. Keep the
            // reported size on later reads, including after history changes.
            expect(body).toEqual({
              pane:
                record.followedPane ??
                expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/),
              viewport: {
                width: expect.any(Number),
                height: expect.any(Number),
                deviceScaleFactor: expect.any(Number),
                ...(body.viewport?.mobile === true ? { mobile: true } : {}),
              },
              ...(body.intent === 'using' ? { intent: 'using' } : {}),
            });
            for (const side of [body.viewport.width, body.viewport.height]) {
              expect(Number.isInteger(side)).toBe(true);
              expect(side).toBeGreaterThanOrEqual(100);
              expect(side).toBeLessThanOrEqual(4096);
            }
            expect(body.viewport.deviceScaleFactor).toBeGreaterThanOrEqual(0.5);
            expect(body.viewport.deviceScaleFactor).toBeLessThanOrEqual(4);
            record.viewport = body.viewport;
            record.followedPane = body.pane;
            return route.fulfill({ json: { success: true, data: record } });
          }
          if (request.method() === 'POST' && path === `${base}/history`) {
            actions.push(request.postDataJSON().action);
            return route.fulfill({ json: { success: true, data: record } });
          }
          if (request.method() !== 'GET')
            return rejectUnexpectedFixtureRequest(route);
          if (
            path === '/api/browser/sessions' ||
            path.endsWith(record.browserSessionId)
          )
            return route.fulfill({
              json: {
                success: true,
                data: path.endsWith('/sessions') ? [record] : record,
              },
            });
          if (path === `${base}/navigation`)
            return route.fulfill({
              json: {
                success: true,
                data: {
                  generation: 1,
                  title: record.title,
                  canGoBack: actions.length === 0,
                  canGoForward: actions.length === 1,
                },
              },
            });
          if (path === `${base}/console`)
            return route.fulfill({
              json: {
                success: true,
                data: {
                  entries: [],
                  capturing: true,
                  dropped: 0,
                  latestSeq: 0,
                },
              },
            });
          return route.fallback();
        });
        await checkLiveConversation(
          page,
          record.surfaceId,
          async () => {
            await page.goto(panePath(browserInstance));
            const stage = page.locator('.browser-pane__stage');
            await expect(stage).toBeVisible();
            await settleEntrance(page);
            const expected = await stage.evaluate((element) => {
              const box = element.getBoundingClientRect();
              const phone =
                Math.min(screen.width, screen.height) < 600 &&
                matchMedia('(pointer: coarse)').matches;
              return {
                width: Math.round(box.width),
                height: Math.round(box.height),
                deviceScaleFactor: phone && devicePixelRatio >= 2 ? 2 : 1,
                ...(phone ? { mobile: true } : {}),
              };
            });
            await expect
              .poll(() => record.followedPane && record.viewport)
              .toEqual(expected);
            if (width === 390)
              await checkPhoneToolbar(page, record.url, actions);
          },
          theme,
          width,
        );
      });
    }
});

for (const width of [390, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`standalone Browser uses the available width at ${width}px in ${colorScheme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme });
      const shell = await installShell(
        page,
        paneCatalog(WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR, browserInstance),
      );
      await page.goto(panePath(browserInstance));
      await expect(
        page.getByText('This session was closed', { exact: true }),
      ).toBeVisible();
      const reopen = page.getByRole('button', { name: 'Reopen example.com' });
      await expect(reopen).toBeEnabled();
      await settleEntrance(page);
      const geometry = await page.locator('.content-view').evaluate((node) => ({
        reservedWidth: node.getBoundingClientRect().width - node.clientWidth,
        overflow: node.scrollHeight - node.clientHeight,
      }));
      await page.screenshot({
        path: testInfo.outputPath('standalone-browser.png'),
      });
      expect(geometry.reservedWidth).toBeLessThanOrEqual(1);
      expect(geometry.overflow).toBeLessThanOrEqual(1);
      await expect(page.locator('.browser-pane__stage')).toBeInViewport({
        ratio: 1,
      });
      const target = await reopen.boundingBox();
      expect(target).not.toBeNull();
      expect(target!.height).toBeGreaterThanOrEqual(44);
      expect(shell.pageErrors).toEqual([]);
    });
  }

  test(`standalone pane catalog recovery remains reachable at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 420 });
    const shell = await installShell(
      page,
      paneCatalog(WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR, browserInstance),
      true,
    );
    await page.goto(panePath(browserInstance));
    await expect(
      page.getByText("Couldn't load this pane", { exact: true }),
    ).toBeVisible();
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeInViewport({ ratio: 1 });
    shell.recoverCatalog();
    await retry.click();
    await expect(
      page.getByText('This session was closed', { exact: true }),
    ).toBeVisible();
    expect(shell.pageErrors).toEqual([]);
  });
}

test.describe('Wheel scrolling', () => {
  test.use({ isMobile: false, hasTouch: false });
  for (const width of [390, 1440]) checkScrollports(width);
});

function checkScrollports(width: number) {
  test(`standalone non-Browser pane retains its own scrollport at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 420 });
    const contribution = {
      id: 'plugin:example:issues',
      version: '1.0.0',
      sourceIdentity: {
        id: 'example',
        kind: 'local',
        source: 'plugins/example',
      },
      provenance: { origin: 'plugin', pluginId: 'example' },
    };
    const descriptor = parseWorkspacePaneDescriptor({
      version: '1.0',
      id: 'pane:plugin:example:issues',
      name: 'Read-only issues',
      rendererId: 'renderer:example:issues',
      renderer: {
        kind: 'standard-data',
        view: {
          id: 'issues',
          projection: 'Issues',
          schemaRef: 'example://issues',
          readOnly: true,
          contribution,
          incarnation: 1,
        },
      },
      placement: { supportedRegions: ['standalone'] },
      modes: [{ id: 'project', contextRequirement: { project: true } }],
      provenance: contribution.provenance,
      lifecycle: { stage: 'stable' },
    });
    const instance = parseWorkspacePaneInstance({
      version: '1.0',
      descriptorId: descriptor?.id,
      instanceId: 'example-issues',
      stateKey: 'example-issues',
      boundContext: { projectId: 'default', contribution },
    });
    if (!descriptor || !instance)
      throw new Error('Invalid standard-data pane fixture');
    const shell = await installShell(page, paneCatalog(descriptor, instance));
    await page.goto(panePath(instance));
    const view = page.getByRole('region', {
      name: 'Read-only standard data view',
    });
    await expect(view).toBeVisible();
    await view.getByText('Details', { exact: true }).click();
    await settleEntrance(page);
    const scrollport = page.locator('[data-workspace-pane-route]');
    const outer = page.locator('.content-view');
    const outerBefore = await outer.evaluate((node) => ({
      scrollTop: node.scrollTop,
      overflow: node.scrollHeight - node.clientHeight,
    }));
    expect(outerBefore.overflow).toBeLessThanOrEqual(1);
    expect(
      await scrollport.evaluate(
        (node) => node.scrollHeight - node.clientHeight,
      ),
    ).toBeGreaterThan(100);
    await scrollport.hover();
    await page.mouse.wheel(0, 10_000);
    await expect
      .poll(() => scrollport.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(100);
    const details = view.locator('pre');
    await expect
      .poll(async () => {
        const content = await details.boundingBox();
        const viewport = await scrollport.boundingBox();
        if (!content || !viewport) throw new Error('Pane content disappeared');
        expect(content.y + content.height).toBeGreaterThan(viewport.y);
        return content.y + content.height - viewport.y - viewport.height;
      })
      .toBeLessThanOrEqual(1);
    expect(await outer.evaluate((node) => node.scrollTop)).toBe(
      outerBefore.scrollTop,
    );
    await page.mouse.wheel(0, -10_000);
    await view.getByText('Details', { exact: true }).click();
    await expect(details).toBeHidden();
    expect(shell.pageErrors).toEqual([]);
  });

  test(`ordinary flow pages retain outer scrolling at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 600 });
    const shell = await installShell(
      page,
      paneCatalog(WORKSPACE_BROWSER_PREVIEW_PANE_DESCRIPTOR, browserInstance),
    );
    const notifications: Notification[] = Array.from(
      { length: 40 },
      (_, index) => ({
        id: `notification-${index}`,
        source: 'system',
        category: 'info',
        title: `Layout control notification ${index + 1}`,
        priority: 'normal',
        status: 'delivered',
        createdAt: '2026-11-29T10:00:00.000Z',
        updatedAt: '2026-11-29T10:00:00.000Z',
      }),
    );
    await page.route(
      (url) => url.pathname === '/notifications',
      (route) => {
        if (route.request().isNavigationRequest()) return route.fallback();
        if (route.request().method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: notifications }),
        });
      },
    );
    await page.goto('/inbox');
    await expect(
      page.getByRole('heading', { name: 'Updates · 40', exact: true }),
    ).toBeVisible();
    await settleEntrance(page);
    const scrollport = page.locator('.content-view');
    expect(
      await scrollport.evaluate(
        (node) => node.scrollHeight - node.clientHeight,
      ),
    ).toBeGreaterThan(500);
    await scrollport.hover();
    await page.mouse.wheel(0, 20_000);
    await expect
      .poll(() => scrollport.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(500);
    await expect(
      page.getByText('Layout control notification 40', { exact: true }),
    ).toBeInViewport({ ratio: 1 });
    expect(shell.pageErrors).toEqual([]);
  });
}
