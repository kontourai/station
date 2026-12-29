import {
  DEPLOYMENT_AUTHENTICATION_BASE_PATH,
  DEPLOYMENT_AUTHENTICATION_VERSION,
  type DeploymentAuthenticationDescriptor,
} from '@kontourai/station-contracts/deployment-authentication';
import { expect, type Page } from '@playwright/test';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { installMockOrchestrationSse } from './helpers/orchestration';
import { json, mockTaskFirstHome } from './helpers/task-first-home';

// The files Station cannot start without (`scripts/vite-start-packs.ts`).
test.use({ serviceWorkers: 'block' });
test.setTimeout(90_000);

const SCRIPT = /\/assets\/main-[^/]*\.js$/;
const STYLES = /\/assets\/index-[^/]*\.css$/;

/** Home on fixtures, and what Station's address says about its build. */
async function station(page: Page) {
  await mockTaskFirstHome(page, { historyCount: 2 });
  await installMockOrchestrationSse(page);
  const state = { updated: false, visits: 0 };
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      state.visits += 1;
  });
  await page.route(
    (url) => url.pathname === '/' && url.search === '?current',
    async (route) => {
      const response = await route.fetch();
      const entry = await response.text();
      await route.fulfill({
        response,
        body: state.updated
          ? entry.replace(/(\/assets\/index-)[\w-]{8}\.js/, '$1ZZZZZZZZ.js')
          : entry,
      });
    },
  );
  return state;
}
const home = (page: Page) => page.locator('.home-view__start');
const signIn = (page: Page) =>
  page.getByRole('button', { name: 'Sign in', exact: true });

async function signedOutAccount(page: Page) {
  const path = DEPLOYMENT_AUTHENTICATION_BASE_PATH;
  const provider: DeploymentAuthenticationDescriptor = {
    version: DEPLOYMENT_AUTHENTICATION_VERSION,
    issuer: 'station:test',
    displayName: 'Example Station',
    sessionCookies: ['account_session'],
    login: { kind: 'email-password', signInPath: '/sign-in/email' },
    endpoints: [
      { path: '/sign-in/email', methods: ['POST'], operation: 'begin-login' },
    ],
  };
  await page.route(`**${path}`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: provider })
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route(`**${path}/session`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 401, json: { error: 'Not signed in' } })
      : rejectUnexpectedFixtureRequest(route),
  );
}

// A deep link as well: Station answers it only to somebody who asks for a page.
for (const [address, opened] of [
  ['/', home],
  ['/account', signIn],
] as const)
  test(`a page whose own styles an update took loads itself anew at ${address}`, async ({
    page,
  }) => {
    const state = await station(page);
    if (address === '/account') await signedOutAccount(page);
    state.updated = true;
    let asked = 0;
    await page.route(STYLES, (route) => {
      asked += 1;
      return state.visits > 1
        ? route.continue()
        : route.fulfill({ status: 404, body: '' });
    });
    // The page that comes with the reload is the new build, and says so.
    page.on('load', () => {
      if (state.visits > 1) state.updated = false;
    });
    await page.goto(address);
    await expect.poll(() => state.visits, { timeout: 40_000 }).toBe(2);
    await expect(opened(page)).toBeVisible({ timeout: 40_000 });
    expect(asked).toBeGreaterThan(1);
    expect(state.visits).toBe(2);
  });

test('while its own styles are missing, a page shows the still start picture', async ({
  page,
}, testInfo) => {
  await station(page);
  const file = { asked: 0, here: false };
  await page.route(STYLES, (route) => {
    file.asked += 1;
    return file.here ? route.continue() : route.abort('connectionreset');
  });
  await page.goto('/');
  const sentence = page.getByText(
    'Waiting for the connection. Station opens by itself.',
  );
  await expect(sentence).toBeVisible({ timeout: 40_000 });
  expect(file.asked).toBeGreaterThan(1);
  await page.screenshot({ path: testInfo.outputPath('without-styles.png') });
  const { width, height } = page.viewportSize()!;
  const logo = (await page.locator('.station-startup__logo').boundingBox())!;
  expect(logo.x + logo.width / 2).toBeCloseTo(width / 2, 0);
  expect(logo.y + logo.height / 2).toBeCloseTo(height / 2, 0);
  const line = (await sentence.boundingBox())!;
  expect(line.y).toBeGreaterThan(logo.y + logo.height);
  await expect(page.locator('.station-startup')).toHaveCSS('position', 'fixed');

  file.here = true;
  await expect(home(page)).toBeVisible({ timeout: 40_000 });
});

test('somebody else answers for the app: a way out, and Station goes on by itself', async ({
  page,
}) => {
  const state = await station(page);
  const file = { asked: 0, here: false };
  await page.route(SCRIPT, (route) => {
    file.asked += 1;
    return file.here
      ? route.continue()
      : route.fulfill({
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
          },
          body: '<!doctype html><title>Sign in</title>',
        });
  });
  await page.goto('/');
  const wayOut = page.getByRole('alert', { name: 'Station could not start' });
  await expect(wayOut).toBeVisible({ timeout: 40_000 });
  await expect(
    wayOut.getByRole('button', { name: 'Reload Station' }),
  ).toBeVisible();
  expect(file.asked).toBeGreaterThan(0);

  file.here = true;
  await expect(home(page)).toBeVisible({ timeout: 40_000 });
  await expect(wayOut).toHaveCount(0);
  expect(state.visits).toBe(1);
});

// It shares a few modules with the start, which come in these two packs.
const SHARED = /\/assets\/start-(guard|entry)-/;

test('the sign-in page loads nothing of the workspace', async ({ page }) => {
  await signedOutAccount(page);
  const files: string[] = [];
  page.on('request', (request) => {
    files.push(new URL(request.url()).pathname);
  });
  await page.goto('/account');
  await expect(signIn(page)).toBeVisible({ timeout: 40_000 });
  await page.waitForLoadState('networkidle');
  expect(files.some((file) => SCRIPT.test(file))).toBe(true);
  expect(
    files.filter(
      (file) => file.includes('/assets/start-') && !SHARED.test(file),
    ),
  ).toEqual([]);
});

// The boundary starts the page too. Holding its file distinguishes a direct
// opening from one that waits for the boundary to download and mount.
test('a Project link asks for its page while the startup check is still downloading', async ({
  page,
}) => {
  const state = await station(page);
  // An empty Project offers a first message as soon as startup releases focus.
  await page.route('**/api/orchestration/sessions/read-model**', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill(json([]))
      : rejectUnexpectedFixtureRequest(route),
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = false;
  await page.route(/\/assets\/start-guard-[^/]+\.js$/, async (route) => {
    waiting = true;
    await held;
    await route.continue();
  });
  const composer = page.locator('.project-overview__start textarea');
  try {
    await Promise.all([
      page.waitForRequest(/\/assets\/ProjectPage-[^/]+\.js$/, {
        timeout: 40_000,
      }),
      page.goto('/projects/station', { waitUntil: 'commit' }),
    ]);
    await expect.poll(() => waiting).toBe(true);
    await expect(composer).toHaveCount(0);
  } finally {
    release();
  }
  await expect(composer).toBeVisible({ timeout: 40_000 });
  await expect(composer).toBeEditable();
  await expect(composer).toBeFocused();
  await page.keyboard.type('My first draft');
  await expect(composer).toHaveValue('My first draft');
  await expect(page).toHaveURL(/\/projects\/station$/);
  expect(state.visits).toBe(1);
});
