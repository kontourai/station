import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Page, type Route, type TestInfo } from '@playwright/test';
import { NATIVE_ENGINE_INSTALLS } from '../src-server/providers/llm/native-engine-installs';
import {
  installBootPresentationProbe,
  readBootRecording,
  summarizeBootRecording,
  waitForBootToSettle,
} from './helpers/boot-presentation-probe';
import {
  E2E_STATION_CAPABILITIES,
  E2E_STATION_COMPATIBILITY,
} from './helpers/current-station-contract';
import { assertFirstRunEngineChoice } from './helpers/first-run-engine-choice';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  fulfillStationShellRead,
  SHELL_FIXTURE_ENVIRONMENT_ID,
} from './helpers/station-shell-fixtures';

/** A Station with nothing configured: no engine, provider or project. */
const UNCONFIGURED_STATUS = {
  ready: false,
  prerequisites: [],
  acp: { connected: false, connections: [] },
  providers: {
    configuredChatReady: false,
    configured: [],
    detected: { ollama: false, bedrock: false },
  },
  recommendation: {
    code: 'unconfigured',
    type: 'connections',
    actionLabel: 'Open Customize',
    title: 'No usable AI path is configured yet',
    detail:
      'Start Ollama locally or add a provider/runtime connection to make Station ready for first-run chat.',
  },
  clis: {},
  // What a completed look on a fresh host publishes: neither program is
  // there, and each carries the host's install recipe (the Gallery's
  // `galleryFreshEngineRows`, on the same Linux recipes).
  externalEngines: NATIVE_ENGINE_INSTALLS.map(({ id, name, install }) => ({
    engineId: id,
    name,
    detected: false,
    ready: false,
    source: null,
    reason: 'missing_prerequisites',
    install: install.linux,
  })),
};

const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

const FIRST_RUN_READS: Record<string, unknown> = {
  '/api/system/status': UNCONFIGURED_STATUS,
  '/api/config/app': {
    success: true,
    data: {
      builtinAgentEngineConnectionId: null,
      firstRun: { status: 'pending' },
    },
  },
  '/config/app': {
    success: true,
    data: {
      builtinAgentEngineConnectionId: null,
      firstRun: { status: 'pending' },
    },
  },
  '/api/system/identity': {
    environmentId: SHELL_FIXTURE_ENVIRONMENT_ID,
    instanceId: 'first-run-boot',
    bootId: 'first-run-boot-fixture',
  },
  // Home asks which setup imports it can offer; this Station has no Codex
  // prompts folder, so the one source is there but unavailable.
  '/api/setup-imports/sources': {
    success: true,
    data: [{ id: 'codex-prompts', available: false }],
  },
  // Nothing installed, connected, integrated or notified yet.
  '/acp/connections': { success: true, data: [] },
  '/acp/registry': { success: true, data: [] },
  '/acp/installation': {
    success: true,
    data: { state: 'none', number: 'fixture.1' },
  },
  '/integrations': { success: true, data: [] },
  '/notifications': { success: true, data: [] },
};

/**
 * The operator's installer read for an engine card: allowed, and no installer
 * has run (the Gallery's `fulfillGalleryEngineInstallSetup`).
 */
function installTerminal(pathname: string) {
  const id = /^\/acp\/registry\/([^/]+)\/install-terminal$/.exec(pathname)?.[1];
  const engine = NATIVE_ENGINE_INSTALLS.find((entry) => entry.id === id);
  const recipe = engine?.install.linux;
  if (!engine || !recipe) return undefined;
  return {
    success: true,
    data: {
      name: engine.name,
      command: recipe.command,
      ...(recipe.docsUrl ? { docsUrl: recipe.docsUrl } : {}),
      allowed: true,
      canStop: false,
      terminal: null,
    },
  };
}

/**
 * A true first run: the browser holds only its connection to this Station
 * (the runner's storage state); no theme, setup, Home card or appearance has
 * ever been saved here. `delayMs` holds each API read, to see what arrives
 * piecemeal on a slow host.
 */
async function mockFirstRunStation(
  page: Page,
  delayMs: number,
  { mayInstall = true }: { mayInstall?: boolean } = {},
) {
  const hold = () =>
    delayMs > 0
      ? new Promise((resolve) => setTimeout(resolve, delayMs))
      : Promise.resolve();
  const answer = async (route: Route) => {
    const url = new URL(route.request().url());
    await hold();
    // As the host answers a device that isn't the operator's own.
    if (
      !mayInstall &&
      (url.pathname === '/acp/installation' || installTerminal(url.pathname))
    ) {
      await route.fulfill({
        ...json({ success: false, code: 'operator_only', error: 'refused' }),
        status: 403,
      });
      return;
    }
    if (!mayInstall && url.pathname === '/api/system/status') {
      // Such a device is a phone or another computer, never this one.
      await route.fulfill(
        json({
          ...UNCONFIGURED_STATUS,
          devicePresentation: {
            deviceClass: 'paired',
            hostName: 'the Station computer',
          },
        }),
      );
      return;
    }
    if (route.request().method() === 'GET') {
      const read =
        FIRST_RUN_READS[url.pathname] ?? installTerminal(url.pathname);
      if (read !== undefined) {
        await route.fulfill(json(read));
        return;
      }
    }
    if (await fulfillStationShellRead(route)) return;
    await rejectUnexpectedFixtureRequest(route);
  };
  await page.route('**/api/**', answer);
  await page.route('**/config/app', answer);
  await page.route('**/acp/**', answer);
  await page.route('**/integrations', answer);
  await page.route('**/notifications', answer);
  await page.route('**/events', (route) => route.abort());
  await page.route('**/.well-known/station/v1', (route) =>
    route.fulfill(
      json({
        schemaVersion: 1,
        environmentId: SHELL_FIXTURE_ENVIRONMENT_ID,
        authentication: { scheme: 'bearer', protocolVersion: 1 },
        transports: { http: 1, sse: 1, websocket: 1 },
        compatibility: E2E_STATION_COMPATIBILITY,
        capabilities: E2E_STATION_CAPABILITIES,
      }),
    ),
  );
}

/**
 * A true first launch should look calm: the launch splash hands over to the
 * app once, the first Home is the engine choice from its first frame, and
 * nothing re-lays it out once it shows.
 *
 * Under the splash, Station still loads its Home and Chat code and checks
 * recovery; a Home that cannot yet tell whether this is a first run shows one
 * placeholder rather than the ordinary Home it would swap for the engine
 * choice. Slow reads stretch every one of those waits, so one case holds each
 * read for 400ms.
 */
const CASES = [
  { width: 1440, height: 900, scheme: 'dark', delayMs: 0 },
  { width: 390, height: 844, scheme: 'light', delayMs: 400 },
] as const;

const picture = async (page: Page, testInfo: TestInfo, moment: string) => {
  const name = `first-home-${moment}.png`;
  await page.screenshot({ path: testInfo.outputPath(name), fullPage: true });
  const directory = process.env.STATION_GUIDED_SETUP_CAPTURE_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await copyFile(testInfo.outputPath(name), join(directory, name));
};

test.describe('First launch of an unconfigured Station', () => {
  for (const { width, height, scheme, delayMs } of CASES) {
    test(`hands the splash to the engine choice once at ${width}px, ${scheme}, ${delayMs}ms reads`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await installBootPresentationProbe(page);
      await mockFirstRunStation(page, delayMs);

      await page.goto('/');
      await assertFirstRunEngineChoice(page, { timeout: 20_000 });
      await waitForBootToSettle(page);

      const summary = summarizeBootRecording(await readBootRecording(page));
      await testInfo.attach('boot-summary.json', {
        body: JSON.stringify(summary, null, 2),
        contentType: 'application/json',
      });
      expect(summary.revealMs, 'the app never showed').not.toBeNull();
      expect(
        summary.startupSurfaces,
        'another startup surface replaced the splash',
      ).toBe(1);
      expect(summary.splashFades, 'the splash came back after fading').toBe(1);
      expect(
        summary.homeSequence
          .map(({ home }) => home)
          .filter((home) => home !== 'none' && home !== 'placeholder'),
        'Home showed another layout before the engine choice',
      ).toEqual(['engine-choice']);
      // No theme is saved, so the device's scheme is the only colour shown.
      expect(summary.colorSequence, 'the page changed colour').toHaveLength(1);
      expect(
        summary.shiftAfterReveal,
        `layout shifted after reveal: ${JSON.stringify(summary.shiftSources)}`,
      ).toBeLessThan(0.05);
    });
  }

  for (const { width, height, scheme } of CASES) {
    test(`a device that may not install is told what to run instead: ${width} ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await mockFirstRunStation(page, 0, { mayInstall: false });
      await page.goto('/');
      await assertFirstRunEngineChoice(page, { timeout: 20_000 });
      const choice = page.getByTestId('home-engine-choice');
      for (const { id, install } of NATIVE_ENGINE_INSTALLS.slice(0, 2)) {
        const card = choice.locator(`[data-engine="${id}"]`);
        await expect(card).toContainText('the Station computer');
        await expect(
          card.getByText(install.linux?.command ?? '', { exact: true }),
        ).toBeVisible();
        await expect(
          card.getByRole('button', { name: 'Copy command' }),
        ).toBeEnabled();
        await expect(
          card.getByRole('button', { name: /^Install / }),
        ).toHaveCount(0);
      }
      await picture(page, testInfo, `may-not-install-${width}-${scheme}`);
    });
  }
});

test.describe('First launch with the installer still loading', () => {
  // A service worker can serve the script without reaching the held page route.
  test.use({ serviceWorkers: 'block' });

  for (const { width, height, scheme } of CASES) {
    test(`keeps every engine card in place while what knows the installer loads: ${width} ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let requestedPath: string | undefined;
      await page.route('**/assets/InstallerCard-*.js', async (route) => {
        requestedPath = new URL(route.request().url()).pathname;
        testInfo.annotations.push({
          type: 'held asset',
          description: requestedPath,
        });
        await held;
        await route.continue();
      });
      await mockFirstRunStation(page, 0);
      // Advance through startup a frame at a time. Once the choice appears,
      // keep its first labels on screen while Playwright measures the cards.
      const start = Date.now();
      await page.clock.install({ time: start - 60_000 });
      await page.clock.pauseAt(start);
      await page.goto('/', { waitUntil: 'commit' });
      const choice = page.getByTestId('home-engine-choice');
      const installers = [
        { id: 'claude', label: 'Install Claude Code' },
        { id: 'codex', label: 'Install Codex' },
      ].map(({ id, label }) => ({
        label,
        button: choice.locator(`[data-engine="${id}"]`).getByRole('button'),
      }));
      await expect
        .poll(
          async () => {
            await page.clock.runFor(16);
            return choice.getByRole('heading', { level: 1 }).isVisible();
          },
          { timeout: 20_000, intervals: [50] },
        )
        .toBe(true);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const places = async () =>
        Promise.all(
          (await choice.locator('.engine-choice__card').all()).map((card) =>
            card.boundingBox(),
          ),
        );
      const capture = (moment: string) =>
        picture(page, testInfo, `${moment}-${width}-${scheme}`);
      const before = await places();
      expect(before).toHaveLength(3);
      for (const { button, label } of installers) {
        await expect(button).toHaveAccessibleName(label);
        await expect(button).toBeDisabled();
      }
      await capture('at-once');
      await page.clock.resume();
      await expect
        .poll(() => requestedPath)
        .toMatch(/^\/assets\/InstallerCard-[^/]+\.js$/);
      await assertFirstRunEngineChoice(page, { timeout: 20_000 });
      for (const { button } of installers) {
        await expect(button).toHaveAccessibleName('Checking…');
        await expect(button).toBeDisabled();
      }
      expect(await places()).toEqual(before);
      await capture('checking');
      release();
      for (const { button, label } of installers) {
        await expect(button).toHaveAccessibleName(label);
        await expect(button).toBeEnabled();
      }
      await expect(choice.getByText('Checking…')).toHaveCount(0);
      expect(await places()).toEqual(before);
      await capture('ready');
    });
  }
});
