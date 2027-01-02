import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ACCOUNT_AUTHENTICATION_FAILURE_HEADER } from '@kontourai/station-contracts/application-session';
import type { DevicePairingAttentionItem } from '@kontourai/station-contracts/attention';
import {
  type DevicePairingAccessRequestResponse,
  type DevicePairingRequest,
  type PeerEnrollment,
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
  type PublicStationHandshake,
} from '@kontourai/station-contracts/environment-security';
import { BUILTIN_TASKS_LAYOUT } from '@kontourai/station-contracts/layout';
import type { WorkspaceWriter } from '@kontourai/station-contracts/orchestration';
import type { TaskPullRequestWatchView } from '@kontourai/station-contracts/pull-request-watch';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import type {
  ExternalEngineReadinessProjection,
  ServiceUpdateProgress,
} from '@kontourai/station-contracts/system-status';
import type { TaskBenchmarkReplayEnginesView } from '@kontourai/station-contracts/task-benchmark-replay';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type {
  TaskPullRequestFact,
  TaskPullRequestFactsProjection,
} from '@kontourai/station-contracts/task-lane';
import {
  createWorkspaceCodingDiffPaneInstance,
  createWorkspaceCodingFileBrowserPaneInstance,
  createWorkspaceCodingTerminalPaneInstance,
  WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
} from '@kontourai/station-contracts/workspace-coding-panels';
import { createSampleWorkspaceSeed } from '@kontourai/station-shared/sample-workspace';
import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { execFileSyncBounded } from '../scripts/lib/bounded-capture.mjs';
import { NATIVE_ENGINE_INSTALLS } from '../src-server/providers/llm/native-engine-installs';
import { DIALOG_HISTORY_KEY } from '../src-ui/src/components/dialog-history';
import { OPEN_CONNECTIONS_MODAL_EVENT } from '../src-ui/src/lib/connectionModalEvents';
import { buildLongSessionTurns } from './fixtures/long-session';
import { assertGalleryScreenSourcesCover } from './gallery-screen-sources.mjs';
import {
  desktopChatDetailsTrigger,
  openChatDetailsInputs,
  phoneChatDetailsControls,
} from './helpers/chat-inventory';
import { contrastRatio } from './helpers/color-contrast';
import {
  agentConnectionFixture,
  modelConnectionFixture,
} from './helpers/connection-fixtures';
import { routeCoreUpdateCheck } from './helpers/core-update-route';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { engineCheckScreens } from './helpers/engine-check-gallery';
import { assertFirstRunEngineChoice } from './helpers/first-run-engine-choice';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  type AppErrorObservation,
  type AppErrorSurfaceCounts,
  type ControlBox,
  type ControlMovement,
  type ControlNameDiff,
  createFailedRequestLog,
  formatControlChangeTable,
  type GalleryFault,
  isChunkPath,
  READ_APP_ERROR_SURFACES,
  readGalleryFaults,
} from './helpers/gallery-app-error-state';
import {
  assertGalleryAssetScopeCapacity,
  createGalleryAssetDiagnostics,
  inventoryGalleryAssets,
  readGalleryLifecycle,
  retainGalleryAssetDiagnostics,
} from './helpers/gallery-asset-diagnostics';
import { assertGalleryBrandMarks } from './helpers/gallery-brand-marks';
import {
  createDocumentTracker,
  observeGalleryRequests,
} from './helpers/gallery-document-tracker';
import {
  createScreenCleanup,
  leaveForEmptyPage,
  runCleanups,
} from './helpers/gallery-leave-page';
import { createAuthenticatedE2ERequest } from './helpers/gallery-request';
import {
  appErrorSummary,
  captureScreens,
  failedScreenFields,
  type LostFileRecord,
  MAX_LOST_FILE_CAPTURES,
  MAX_SECOND_CAPTURES,
  readSettleWindow,
  requireEveryScreen,
  type SecondCaptureRecord,
  withLostFiles,
} from './helpers/gallery-screen-attempt';
import {
  assertScreenTheme,
  resetScreenMedia,
} from './helpers/gallery-screen-theme';
import {
  auditGalleryScreen,
  type GalleryUiAudit,
} from './helpers/gallery-ui-audit';
import { hubSetupScreens } from './helpers/hub-setup-gallery';
import {
  emulateKeyboard,
  installKeyboardEmulation,
} from './helpers/keyboard-emulation';
import { pressAndHold } from './helpers/long-press';
import { memberProjectChannelScreens } from './helpers/member-project-channel-gallery';
import { modelPicker } from './helpers/model-picker';
import { openChooserFromToggle } from './helpers/region-placement';
import {
  repairOfTaskStopped,
  repairsCannotWorkHere,
} from './helpers/repair-stops';
import {
  GALLERY_DESIGN_ROOM_ID,
  installProjectConversationsFixture,
  installProjectRoomFixture,
  installTaskRoomFixture,
  LIVE_ROOM_SCENES,
  NAVIGATION_THREAD_ROOT,
  type ProjectRoomScene,
  type TaskRoomScene,
} from './helpers/room-gallery-fixtures';
import { mockRuntimeConversation } from './helpers/runtime-conversation-fixture';
import { runScreenshotCaptureSequence } from './helpers/screenshot-capture-sequence';
import {
  measureSpacing,
  settleLayout,
  spacingDirectory,
} from './helpers/spacing-audit';
import {
  openStationDetailsDialog,
  openStationsDialog,
} from './helpers/station-chrome';

/**
 * Build gallery — an at-a-glance contact sheet of what the current build looks
 * like, regenerated on every screenshot-bucket run. Each screen is captured to
 * a stable file under `gallery/` (gitignored, overwritten each run) plus an
 * `index.html` grid, so a human (or agent) can glance at the whole UI without
 * clicking through it. Every declared surface must render; failures remain
 * visible as broken tiles in the gallery and also fail the test.
 *
 * Targeted capture (archive#4464): set `STATION_E2E_SCREENS` to a
 * comma-separated list of `SCREENS[].name` values to capture only that
 * subset. Through the runner, this ONLY works as
 * `npm run test:e2e:screenshot -- --screens=home,agents` — `run-e2e-suite.mjs`
 * deliberately clears any ambient `STATION_E2E_SCREENS` on the spawned
 * Playwright process (an explicit `undefined`, not a conditional spread) so
 * a stray env var can never silently partial an unflagged full run; see
 * `scripts/lib/e2e-runner-options.mjs`. `STATION_E2E_SCREENS` set directly in
 * the shell is honored only by a bare `npx playwright test
 * tests/screenshots.spec.ts` that bypasses the runner entirely — e.g.
 * `STATION_E2E_SCREENS=home,agents npx playwright test tests/screenshots.spec.ts` —
 * NOT by `npm run test:e2e:screenshot` (that command silently captures the
 * full gallery instead). `gallery/capture.json` records the requested subset
 * under `selection` (`null` for a full run) so a partial gallery can never be
 * mistaken for a full one downstream (e.g. by `scripts/screenshot-diff.mjs`,
 * which refuses to baseline a partial run without `--allow-partial`). An
 * unknown screen name fails the run loudly instead of silently capturing
 * nothing.
 */

// Full coverage supplies an isolated, run-scoped directory. Running this
// bucket directly intentionally retains the familiar gitignored gallery/.
const GALLERY_DIR = process.env.STATION_E2E_GALLERY_DIR
  ? resolve(process.env.STATION_E2E_GALLERY_DIR)
  : join(process.cwd(), 'gallery');
// Auxiliary screenshots live in a subdirectory: the gallery review requires
// every top-level PNG to be a capture.json screen, so extra files there fail
// the Nightly capture-coverage check (#3508).
const GALLERY_DIAGNOSTICS = 'diagnostics';

/**
 * Parses `STATION_E2E_SCREENS` into a requested-name list, or `null` when
 * unset/blank (meaning: capture everything). Blank/whitespace-only entries
 * are dropped rather than treated as a request for an empty-named screen.
 */
function parseRequestedScreens(raw: string | undefined): string[] | null {
  if (raw === undefined) return null;
  const names = raw
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  return names.length > 0 ? names : null;
}

const DESKTOP = { width: 1440, height: 900 } as const;
const MOBILE = { width: 390, height: 844 } as const;
const GALLERY_CONNECTION_ID = 'e2e-host';
const GALLERY_CONNECTION_NAME = 'Station E2E';
const GALLERY_ENVIRONMENT_ID = '00000000-0000-4000-8000-000000000531';

/**
 * station#531: seed the connection chip's complete visible derivation before
 * every navigation. The profile name is the identity rendered beside the
 * state; the environment ID makes this a real saved Station even before the
 * first probe records success. `location.origin` carries the runner's
 * isolated port, but HeaderActions never renders the URL or port.
 *
 * `addInitScript` registrations are page-lifetime global, like the routes in
 * the main test body: this one registration runs before app code on every
 * gallery navigation and resets any probe-written timestamps to the same
 * input shape without leaking a screen-scoped fixture.
 */
async function seedGalleryConnectionProfile(page: Page): Promise<void> {
  await page.addInitScript(
    ({ connectionId, connectionName, environmentId }) => {
      window.localStorage.setItem(
        'station-connect-connections',
        JSON.stringify([
          {
            profileVersion: 4,
            id: connectionId,
            name: connectionName,
            url: window.location.origin,
            environmentId,
            credentialRef: {
              credentialVersion: 1,
              kind: 'connection',
              id: connectionId,
            },
            credentialState: 'saved',
            // This fixture represents an already verified saved Station.
            // Do not race a successful probe to decide whether the mismatch
            // disclosure includes the cached-context explanation.
            lastSuccessAt: 1_700_000_000_000,
          },
        ]),
      );
      window.localStorage.setItem(
        'station-connect-connections-active',
        connectionId,
      );
    },
    {
      connectionId: GALLERY_CONNECTION_ID,
      connectionName: GALLERY_CONNECTION_NAME,
      environmentId: GALLERY_ENVIRONMENT_ID,
    },
  );
}

function fulfillGalleryStationHandshake(
  route: Route,
  boundedHistory = false,
  extraCapabilities: PublicStationHandshake['capabilities'] = {},
  environmentId = GALLERY_ENVIRONMENT_ID,
): Promise<void> {
  return route.fulfill({
    json: {
      schemaVersion: 1,
      environmentId,
      authentication: { scheme: 'bearer', protocolVersion: 1 },
      transports: { http: 1, sse: 1, websocket: 1 },
      capabilities: {
        accessRequestMatchNumberV1: true,
        ...(boundedHistory ? { sessionEventWindow: true } : {}),
        ...extraCapabilities,
      },
      compatibility: {
        serverVersion: '0.0.0-screenshot-gallery',
        protocolVersion: 1,
        minClientProtocol: 1,
        capabilities: {
          remoteAuth: 1,
          devicePairing: 1,
          environmentProof: 1,
        },
      },
    } satisfies PublicStationHandshake,
  });
}

const GALLERY_STATION_IDENTITY = {
  environmentId: GALLERY_ENVIRONMENT_ID,
  instanceId: 'screenshot-gallery-instance',
  bootId: 'screenshot-gallery-boot',
  sha: '0000000000000000000000000000000000000531',
};

function fulfillGalleryStationIdentity(route: Route): Promise<void> {
  return route.fulfill({ json: GALLERY_STATION_IDENTITY });
}

/**
 * The `externalEngines` rows of a fresh host that has neither Claude Code nor
 * Codex: the shape `buildExternalEngineReadiness` publishes after a completed
 * lookup found each program missing (`detected: false`, reason
 * `missing_prerequisites`), carrying the install recipe for the platform the
 * runner's Station reports. The Gallery renders in a Linux container, so that
 * is the product's own Linux recipe. The screenshot runner's synthetic status
 * (`STATION_E2E_SYSTEM_STATUS_READY=1`) leaves the field out, which Home reads
 * as "Station can't offer this install here" (#5862).
 */
function galleryFreshEngineRows(): ExternalEngineReadinessProjection[] {
  return NATIVE_ENGINE_INSTALLS.map(({ id, name, install }) => {
    if (!install.linux)
      throw new Error(`${name} has no Linux install recipe to photograph.`);
    return {
      engineId: id,
      name,
      detected: false,
      ready: false,
      source: null,
      reason: 'missing_prerequisites',
      install: install.linux,
    };
  });
}

/**
 * `GET /api/environments/ssh/sessions` for a Station with no SSH computers:
 * the authorized empty inventory. Home reads it for its remote-work badge, and
 * the runner's host refuses the read, which Home can answer with "Remote work
 * unavailable". A scene that photographs a refusal or an unavailable computer
 * registers its own handler after this one.
 */
function fulfillGalleryRemoteSessions(route: Route): Promise<void> {
  if (route.request().method() !== 'GET') return route.fallback();
  noteGalleryFixtureRead(route);
  return route.fulfill({
    json: {
      success: true,
      data: { environments: [], unavailable: [], authenticationRequired: [] },
    },
  });
}

/**
 * `GET /acp/registry/{claude,codex}/install-terminal` for the operator of a
 * host with nothing installed: the setup read Home's engine cards make before
 * they enable Install. `allowed` and no terminal means the operator may start
 * the installer and none has run. GET only: starting or stopping an install is
 * a journey the Gallery does not stage.
 */
function fulfillGalleryEngineInstallSetup(route: Route): Promise<void> {
  if (route.request().method() !== 'GET') return route.fallback();
  const id = new URL(route.request().url()).pathname.split('/').at(-2);
  const engine = NATIVE_ENGINE_INSTALLS.find((entry) => entry.id === id);
  const recipe = engine?.install.linux;
  if (!engine || !recipe?.command) return route.fallback();
  return route.fulfill({
    json: {
      success: true,
      data: {
        name: engine.name,
        command: recipe.command,
        ...(recipe.docsUrl ? { docsUrl: recipe.docsUrl } : {}),
        allowed: true,
        canStop: false,
        terminal: null,
      },
    },
  });
}

/** `GET /acp/installation` for the same host: nothing is being installed. */
function fulfillGalleryInstallation(route: Route): Promise<void> {
  if (route.request().method() !== 'GET') return route.fallback();
  return route.fulfill({
    json: { success: true, data: { state: 'none', number: 'gallery.1' } },
  });
}

/** Whether the page that sent this request is showing Home (the `/` route). */
function galleryRequestIsFromHome(route: Route): boolean {
  return new URL(route.request().frame().page().url()).pathname === '/';
}

async function fulfillGallerySystemStatus(route: Route): Promise<void> {
  const response = await route.fetch();
  const status = await response.json();
  if (!response.ok() || !status.devicePresentation)
    throw new Error('Gallery requires the live host presentation.');
  await route.fulfill({
    response,
    json: {
      ...status,
      // Only the page the person reads engines on (Home, at `/`, including the
      // screens that open over it) gets the fresh host's rows: the Engines and
      // Customize screens keep listing what the runner's host reports. A
      // status that reports its engines (a scene's own fixture) stays
      // authoritative.
      ...(!status.externalEngines && galleryRequestIsFromHome(route)
        ? { externalEngines: galleryFreshEngineRows() }
        : {}),
      devicePresentation: {
        ...status.devicePresentation,
        hostName: 'Gallery host',
        // The name a Station reports for itself is what the chip, the Station
        // page and the Connect dialog show, ahead of the label this browser
        // saved for the entry (`useActiveStationName`: `stationName` is the
        // operator's saved name, else `hostName`). Left alone it is the runner
        // container's own hostname, which differs on every run. Pin it to the
        // seeded connection's name so the saved label and the reported name
        // are one name, as they are for a real saved Station.
        stationName: GALLERY_CONNECTION_NAME,
      },
    },
  });
}

async function fulfillGalleryToolAccess(route: Route): Promise<void> {
  const response = await route.fetch();
  const access = await response.json();
  if (!response.ok() || !access.success || !access.data?.station?.name)
    throw new Error('Gallery requires the live tool-access projection.');
  await route.fulfill({
    response,
    json: {
      ...access,
      data: {
        ...access.data,
        station: { ...access.data.station, name: 'Gallery host' },
      },
    },
  });
}

function fulfillGalleryConnectionsFixture(route: Route): Promise<void> {
  if (route.request().method() !== 'GET') return route.fallback();
  return route.fulfill({
    json: {
      success: true,
      data: [
        {
          id: 'lancedb-builtin',
          kind: 'model',
          type: 'lancedb',
          name: 'Station built-in',
          enabled: true,
          capabilities: ['vectordb'],
          // Existing Knowledge fixtures use this obviously fictional path;
          // unlike the real temp-home path, its bytes never carry a run ID.
          config: { dataDir: '/data/lancedb' },
          status: 'ready',
          prerequisites: [],
          lastCheckedAt: null,
        },
      ],
    },
  });
}

/**
 * The gallery seeds one connected profile. Pin its visible saved name and
 * accessible status before capturing so broken connection chrome cannot
 * become a baseline.
 */
async function assertGalleryConnectionChrome(
  page: Page,
  accessibleName = `${GALLERY_CONNECTION_NAME}, Station menu`,
): Promise<void> {
  const chip = page.getByTestId('app-toolbar-connection');
  await expect(chip).toHaveClass(/app-toolbar__conn--connected/, {
    timeout: 10_000,
  });
  await expect(chip).toHaveClass(/app-toolbar__conn--compact/);
  // The accessible name contains the visible saved name (WCAG 2.5.3).
  await expect(chip).toHaveAttribute('aria-label', accessibleName);
  await expect(chip).toHaveAttribute('title', accessibleName);
  await expect(chip.locator('.app-toolbar__conn-label')).toHaveText(
    GALLERY_CONNECTION_NAME,
  );
  // A connected Station shows no state word: the dot, the name, a chevron.
  await expect(chip.locator('.app-toolbar__conn-state')).toHaveCount(0);
  // The gallery is a browser E2E instance, never a supervised desktop
  // sidecar — and a sidecar's "App only" is news, so it would have kept the
  // full chip. Pinning its absence is also the premise for the compact form.
  await expect(chip.getByTestId('desktop-sidecar-indicator')).toHaveCount(0);
}

/**
 * Locator for the New Project dialog's full-screen overlay. `App.tsx`'s
 * home-route effect (`useEffect` gated on `window.location.pathname === '/'`)
 * can, under load, transiently resolve `/` through the `project-new` view
 * before the restored-project redirect settles (see `routing.ts`'s root-path
 * fallback and `App.tsx`'s home-route effect) — stacking this overlay on top
 * of whatever else is rendered underneath, including a screen mid-capture.
 * Any screen whose path is `/` (or that drives interactions while sitting on
 * `/`) should assert this overlay is absent immediately before its shot, so a
 * transient redirect can never be captured as the wrong tile (archive#192 —
 * see that issue for the reproduction).
 */
function newProjectOverlay(page: Page) {
  return page.locator('.new-project-modal__overlay');
}

/** Assert the New Project overlay is not covering the screen, with an
 * auto-retrying wait so a transient (self-resolving) flip doesn't fail a
 * screen that's actually fine a moment later. */
async function assertNoStrayProjectModal(page: Page, timeoutMs = 10_000) {
  await expect(newProjectOverlay(page)).toHaveCount(0, { timeout: timeoutMs });
}

/**
 * The reads the Gallery's own fixtures have answered, and when. A page's
 * resource timing is a poor witness for this: the browser keeps only 250
 * entries by default and the app shell's chunk graph can fill them before a
 * late read is recorded (the first-run suite raises that buffer for the same
 * reason). The fixture that fulfils a read records it here instead.
 */
const galleryFixtureReads: { pathname: string; answeredAt: number }[] = [];

function noteGalleryFixtureRead(route: Route): void {
  galleryFixtureReads.push({
    pathname: new URL(route.request().url()).pathname,
    answeredAt: Date.now(),
  });
}

/**
 * Waits until a fixture has answered `pathname` for the page's current
 * document: an answer from an earlier screen, or from before this navigation
 * began, cannot satisfy it (`performance.timeOrigin` is the document's own
 * start, on the same clock as the fixture's record). A timeout names what was
 * answered, so a read the app never made reads differently from one it made
 * for another document.
 */
async function waitForFixtureRead(
  page: Page,
  pathname: string,
  what: string,
): Promise<void> {
  const answeredForThisDocument = async () => {
    const origin = await page.evaluate(() => performance.timeOrigin);
    return galleryFixtureReads.some(
      (read) => read.pathname === pathname && read.answeredAt >= origin,
    );
  };
  try {
    await expect.poll(answeredForThisDocument, { timeout: 15_000 }).toBe(true);
  } catch (error) {
    const origin = await page.evaluate(() => performance.timeOrigin);
    const answered = galleryFixtureReads
      .filter((read) => read.pathname === pathname)
      .map((read) => `${Math.round(read.answeredAt - origin)}ms`);
    throw new Error(
      `${what} was not answered for this document within 15s. Answers to ${pathname}, relative to the document's start: [${answered.join(', ')}].`,
      { cause: error },
    );
  }
}

/**
 * First-run Home for the gallery's Station (`first-run-05`): the shared
 * engine-choice contract (`assertFirstRunEngineChoice`), plus what a fresh
 * gallery home adds. It has no other Station to run on, and first-run Home
 * leaves the "Runs on" row out when nothing else can be chosen
 * (`hideLocation`): neither the plain text naming this Station nor a control
 * to open it.
 */
async function assertGalleryEngineChoice(page: Page): Promise<void> {
  await assertFirstRunEngineChoice(page);
  await expect(page.getByText(/^Runs on /)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Runs on / })).toHaveCount(0);
  // A healthy fresh host offers both installs to its operator: the engine rows
  // carry the recipes and the setup reads answered. A disabled button or "can't
  // offer this install" would photograph the host's refusal, not Home.
  const choice = page.getByTestId('home-engine-choice');
  for (const name of ['Install Claude Code', 'Install Codex'])
    await expect(choice.getByRole('button', { name, exact: true })).toBeEnabled(
      {
        timeout: 15_000,
      },
    );
  await expect(choice.getByText(/can.t offer this install/)).toHaveCount(0);
  // Home's remote-work read has finished and was not refused.
  await waitForFixtureRead(
    page,
    '/api/environments/ssh/sessions',
    "Home's remote-work read",
  );
  await expect(page.getByText('Remote work unavailable')).toHaveCount(0);
}

/** How long a full navigation may wait for the app shell past the splash. */
const APP_SHELL_READY_TIMEOUT_MS = 20_000;

/**
 * Navigates and waits past the "Warming up" splash for the real app shell.
 * A screen's first navigation and any later full navigation in its own
 * `afterGoto` use this, so each gets the same budget (run 43671004780 failed
 * a child-chat reopen that waited 5 s with the splash still up).
 */
async function gotoAppShell(page: Page, url: string) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      !!document.querySelector('.app') &&
      !document.body.textContent?.includes('Warming up'),
    undefined,
    { timeout: APP_SHELL_READY_TIMEOUT_MS },
  );
}

/**
 * Hides always-visible chrome/widget regions whose content is genuinely
 * environment/timing-dependent rather than a property of the page under
 * test, so re-capturing the identical build never perturbs the gallery
 * pixel-for-pixel (archive#4464):
 *
 *  - `.time-filter-wrapper` (MonitoringTimeControls.tsx, Developer →
 *    Telemetry): the whole relative/absolute time-window control —
 *    `.time-range-sublabel` alone (the absolute "Aug 26, 11:30 PM -> now"
 *    text, which literally renders `Date.now()`) turned out not to be the
 *    whole story; the visible "Last 5 min" preset label beside it also
 *    disagreed between two captures of the identical build, so the entire
 *    control is hidden rather than picking it apart further.
 *  - `.monitoring-summary` (MonitoringHeader.tsx, Developer → Telemetry):
 *    "Active sessions" / "Running turns" — both always read 0 on a fresh
 *    temp-home, but the row still measurably disagreed pixel-for-pixel
 *    between two captures (most plausibly reflowing by a sub-pixel amount
 *    alongside the time-filter control it sits beside).
 *  - `.status-badge` (MonitoringHeader.tsx, Developer → Telemetry): yet
 *    another live connected/connecting/disconnected/error dot, this one
 *    for the monitoring event stream specifically — the same class of
 *    noise as the header connection chip, just a second instance of it.
 *  - `.toast-card__time` (NotificationContainer.tsx): `formatTimestamp`'s
 *    relative "now" — the one remaining live-clock-derived label this
 *    gallery ever renders a toast for
 *    (`motion-reduced-notification`).
 *  - The Profile's completed rebuild timestamp. The unavailable-time
 *    fallback stays visible; only a live "Updated ..." timestamp is hidden.
 *  - `.chat-dock__mobile-conn` (ChatDockMobileHeader.tsx via
 *    `ChatDockMobileConnection.tsx`): the mobile chat dock's OWN
 *    connected/connecting/error/needs-credential indicator — the same
 *    class of live async race as `.app-toolbar__conn` above, just the
 *    phone-header instance of it rather than the desktop one (this suite's
 *    own coverage-expansion arc caught it live: two consecutive
 *    `mobile-onboarding-setup` captures of an identical build disagreed on
 *    ~30 pixels, localized to this dot, the moment a mobile screen was
 *    added late enough in the run for the race to actually land).
 *
 * CSS-hidden (not Playwright's screenshot `mask` option), so the gallery
 * itself stays clean for a human/design reviewer instead of getting an
 * opaque box stamped over it that a reviewer has to mentally discount on
 * every tile. Each label's text is fixed for the shot (no live state to vary
 * its width), so `visibility: hidden` preserves the row height exactly as
 * authored.
 *
 * #2059 removed the `.sidebar__footer-version` build stamp from the sidebar
 * footer, and its rule with it: the volatile text is no longer on screen, so
 * hiding it is not a thing this helper has to do.
 *
 * Must be called AFTER `page.goto` (a fresh navigation drops any
 * previously injected style tag) and as close to the shot as practical.
 */
async function hideVolatileChrome(page: Page) {
  await page
    .locator('.profile-usage-status span')
    .filter({ hasText: /^Updated / })
    .evaluateAll((elements) => {
      for (const element of elements) element.style.visibility = 'hidden';
    });
  await page.addStyleTag({
    content: `
      .time-filter-wrapper { visibility: hidden !important; }
      .monitoring-summary { visibility: hidden !important; }
      .status-badge { visibility: hidden !important; }
      .toast-card__time { visibility: hidden !important; }
      .chat-dock__mobile-conn { display: none !important; }
    `,
  });
  // `addStyleTag` resolves once the <style> element is inserted, not once
  // its rules have been applied and the resulting reflow/repaint has
  // settled — racing that gap intermittently let a shot catch a
  // just-hidden element's stale box for one more frame on one capture and
  // not the other, a residual few-dozen-pixel source of "changed" this
  // feature's own two-consecutive-runs acceptance check kept catching.
  // Two animation-frame ticks bound that gap without an arbitrary sleep.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

/**
 * The dominant source of exact-pixel capture noise turned out to be neither
 * chrome region above: it was a race between the fixed post-navigation
 * settle wait and a live, first-boot fetch against a freshly started
 * `--temp-home` server. `Settings`, every `Connections` sub-tab, `Review`,
 * and others render a loading placeholder via the shared `@kontourai/ui`
 * `.skeleton` component (see `assertReducedMotion`'s
 * `motion-reduced-schedule-loading` usage below) until their first fetch
 * resolves — which one capture can catch mid-flight and the very next
 * capture, a few seconds later against warmer server caches, does not.
 * Two runs of an IDENTICAL build then disagree pixel-for-pixel over most of
 * the page, not because anything changed, but because they captured two
 * different lifecycle states of the same screen.
 *
 * Wait for the skeleton to clear before every shot except the one screen
 * that deliberately captures it (`expectSkeleton`).
 */
async function assertNoLoadingSkeleton(page: Page, timeoutMs = 15_000) {
  await expect(page.locator('.skeleton')).toHaveCount(0, {
    timeout: timeoutMs,
  });
}

async function assertReducedMotion(
  page: Page,
  selector: string,
  pseudo?: '::before' | '::after',
) {
  const element = page.locator(selector).first();
  await expect(element).toBeVisible({ timeout: 10_000 });
  const motion = await element.evaluate((node, pseudoElement) => {
    const style = getComputedStyle(node, pseudoElement ?? null);
    return {
      animationDuration: style.animationDuration,
      animationIterationCount: style.animationIterationCount,
      transitionDuration: style.transitionDuration,
    };
  }, pseudo);
  const durations = `${motion.animationDuration},${motion.transitionDuration}`
    .split(',')
    .map((value) => Number.parseFloat(value) || 0);
  expect(
    Math.max(...durations),
    `${selector} computed duration`,
  ).toBeLessThanOrEqual(0.00001);
  expect(
    motion.animationIterationCount
      .split(',')
      .every((value) => value === '1' || value === 'unset'),
    `${selector} animation iteration count`,
  ).toBe(true);
}

/**
 * The Customize list (`views/customize/CustomizeNav.tsx`, via
 * `useConnectionSectionSignals`) renders a live count on its items, including
 * Tools (`useIntegrationsQuery`, `GET /integrations`) and Skills
 * (`useSkillsQuery`, `GET /api/system/skills`). The list no longer reads the
 * knowledge status: only the pages that draw it do (the Customize landing's
 * Knowledge card, the Providers page's search-model use, and the Knowledge
 * page itself; `useGlobalKnowledgeStatusQuery`, `GET /api/knowledge/status`),
 * so a screen waits for that response only when it is one of them. Waiting for
 * a request a screen never makes pays the whole 15s on every run. Before this list replaced the
 * Connections section rail, the same race was measured on Computers
 * (`GET /api/environments/ssh`), which the list no longer counts. None of the three is mocked (unlike
 * Models/Engines/sessions/action-operations above): each settles to a real,
 * deterministic value on a fresh temp-home (measured: Tools 2, Knowledge 1,
 * Computers 1 — matching what `connections-tools`/`connections-knowledge`
 * always captured, screens later in `SCREENS` whose shot never raced this),
 * but the FIRST navigation into the hub can still catch any of the three
 * pre-fetch "0" badge states ahead of the universal 1200ms settle wait,
 * which has no signal (no `.skeleton`) that a badge query is still in
 * flight. Two consecutive captures of an identical build then disagreed by
 * up to ~1,650 pixels on the hub screens (archive#4464 — the same
 * shape was caught again later on `connections` once more via the
 * Computers count, which this function had not yet armed) — not
 * rendering jitter, a genuine
 * pre-settle/settled content race. Arm the wait BEFORE navigation
 * (Playwright's own idiom elsewhere in this repo, e.g.
 * tests/agents-editor-roundtrip.spec.ts): arming it after `page.goto` could
 * miss a response that completes before the listener attaches.
 */
function armConnectionsHubBadgeSettle(
  page: Page,
  { knowledgeStatus }: { knowledgeStatus: boolean },
): () => Promise<void> {
  // A silent timeout here would be worse than no guard at all: it would
  // still pay the full 15s wait on every one of the five hub screens, but
  // give zero signal that the guard has stopped doing anything (e.g. after
  // an endpoint rename) — the exact re-flake this function exists to catch
  // would then return with nobody able to tell why. Name the endpoint loudly
  // instead of swallowing the timeout.
  const integrationsSettled = page
    .waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname.endsWith('/integrations'),
      { timeout: 15_000 },
    )
    .catch(() => {
      console.warn(
        '[screenshots.spec] armConnectionsHubBadgeSettle: no GET */integrations ' +
          'response observed within 15s — the badge-settle guard did not fire ' +
          '(endpoint renamed/moved?). Proceeding without it.',
      );
      return undefined;
    });
  const knowledgeStatusSettled = knowledgeStatus
    ? page
        .waitForResponse(
          (response) =>
            response.request().method() === 'GET' &&
            new URL(response.url()).pathname.endsWith('/api/knowledge/status'),
          { timeout: 15_000 },
        )
        .catch(() => {
          console.warn(
            '[screenshots.spec] armConnectionsHubBadgeSettle: no GET */api/knowledge/status ' +
              'response observed within 15s — the badge-settle guard did not fire ' +
              '(endpoint renamed/moved?). Proceeding without it.',
          );
          return undefined;
        })
    : Promise.resolve(undefined);
  // The Customize list also counts Skills, which nothing above waits for.
  const skillsSettled = page
    .waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname.endsWith('/api/system/skills'),
      { timeout: 15_000 },
    )
    .catch(() => {
      console.warn(
        '[screenshots.spec] armConnectionsHubBadgeSettle: no GET */api/system/skills ' +
          'response observed within 15s — the badge-settle guard did not fire ' +
          '(endpoint renamed/moved?). Proceeding without it.',
      );
      return undefined;
    });
  return async () => {
    await Promise.all([
      integrationsSettled,
      knowledgeStatusSettled,
      skillsSettled,
    ]);
  };
}

/**
 * Every Connections-hub screen below mounts the same shared tab bar, and
 * TanStack Query's default `staleTime: 0` (Tools, Knowledge) means each
 * fresh mount re-fetches those queries again rather than trusting an
 * earlier screen's cached result — and even the Computers query's 5s
 * `staleTime` doesn't save the very first hub navigation, whose initial
 * fetch is still in flight when the shot fires. The race
 * `armConnectionsHubBadgeSettle` guards against can land on ANY of these
 * five screens, not only the first one captured (measured live: it moved
 * from `connections`/`connections-models` in one run to
 * `connections-agent-apps` in the next after only those first two were
 * guarded, then resurfaced on `connections` again post-merge via the
 * then-unarmed Computers count). Returns a fresh `{ beforeGoto, afterGoto }`
 * pair per call so each screen gets its own independent arm/await slot.
 */
function connectionsHubBadgeSettleHooks(reads: {
  knowledgeStatus: boolean;
}): Pick<Screen, 'beforeGoto' | 'afterGoto'> {
  let settle: () => Promise<void> = async () => {};
  return {
    beforeGoto: (page) => {
      settle = armConnectionsHubBadgeSettle(page, reads);
      return Promise.resolve();
    },
    afterGoto: () => settle(),
  };
}

function fulfillScheduleSystemStatusFixture(route: Route): Promise<void> {
  return route.fulfill({
    json: {
      ready: true,
      acp: { connected: false, connections: [] },
      clis: {},
      prerequisites: [],
      providers: {
        configuredChatReady: true,
        configured: [],
        detected: { ollama: false, bedrock: false },
      },
    },
  });
}

function fulfillScheduleAgentsFixture(route: Route): Promise<void> {
  return route.fulfill({ json: { success: true, data: [] } });
}

function fulfillScheduleProvidersFixture(route: Route): Promise<void> {
  return route.fulfill({
    json: {
      success: true,
      data: [
        {
          id: 'built-in',
          displayName: 'Built-in Scheduler',
          capabilities: ['prompt'],
        },
      ],
    },
  });
}

function fulfillScheduleStatusFixture(route: Route): Promise<void> {
  return route.fulfill({
    json: {
      success: true,
      data: {
        providers: {
          'built-in': {
            id: 'built-in',
            displayName: 'Built-in Scheduler',
            running: true,
            healthy: true,
          },
        },
      },
    },
  });
}

function fulfillScheduleStatsFixture(route: Route): Promise<void> {
  return route.fulfill({
    json: {
      success: true,
      data: {
        providers: {},
        summary: { totalJobs: 0, totalRuns: 0, successRate: -1 },
      },
    },
  });
}

function fulfillScheduleJobsEmptyFixture(route: Route): Promise<void> {
  return route.fulfill({ json: { success: true, data: [] } });
}

/* Callers MUST capture the returned cleanup and run it in afterGoto's
   finally — `Screen.beforeGoto`'s void return type accepts a bare
   `seedScheduleScreenshotApi` shorthand that silently discards it,
   reinstating the cross-screen route leak this fixes (#573). */
async function seedScheduleScreenshotApi(
  page: Page,
  fulfillJobs = fulfillScheduleJobsEmptyFixture,
): Promise<() => Promise<void>> {
  const cleanups = [
    await withRoute(
      page,
      '**/api/system/status',
      fulfillScheduleSystemStatusFixture,
    ),
    await withRoute(page, '**/api/agents', fulfillScheduleAgentsFixture),
    await withRoute(
      page,
      '**/scheduler/providers',
      fulfillScheduleProvidersFixture,
    ),
    await withRoute(page, '**/scheduler/status', fulfillScheduleStatusFixture),
    await withRoute(page, '**/scheduler/stats', fulfillScheduleStatsFixture),
    await withRoute(page, '**/scheduler/jobs', fulfillJobs),
  ];
  return async () => {
    await runCleanups(cleanups.reverse());
  };
}

async function fulfillScheduleLoadingJobsFixture(route: Route): Promise<void> {
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 15_000));
  await route.fulfill({ json: { success: true, data: [] } });
}

function fulfillScheduleGalleryJobFixture(route: Route): Promise<void> {
  return route.fulfill({
    json: {
      success: true,
      data: [
        {
          name: 'gallery-demo-job',
          provider: 'built-in',
          cron: '30 14 * * *',
          prompt: 'Demo job for the screenshot gallery.',
          enabled: true,
        },
      ],
    },
  });
}

function fulfillAgentsEmptyFixture(route: Route): Promise<void> {
  return route.fulfill({
    json: {
      success: true,
      data: [
        {
          slug: 'station',
          name: 'Station Assistant',
          available: false,
          unavailableReason:
            'No enabled LLM provider connection is configured.',
        },
      ],
    },
  });
}

/**
 * `sessions-filtered-empty`'s per-screen override of
 * `**\/api/orchestration/sessions/read-model` (archive#4501 — see that
 * screen's own doc comment). Named, not inline: `page.unroute(url)` called
 * with no handler argument removes EVERY route registered for that URL
 * pattern, not just the caller's own — tearing out the
 * main test body's GLOBAL empty-array mock for the same endpoint
 * (registered once, before the loop) sends every screen captured after this
 * one to the real (offline-during-E2E) dev server, which 500s
 * on it. Passing this same function reference to both `page.route` and the
 * later `page.unroute` removes only this handler, leaving the global one
 * intact for every other screen.
 */
async function _fulfillSessionsFilteredEmptyFixture(
  route: Route,
): Promise<void> {
  // `ProviderSession`/`OrchestrationSessionSummary`'s minimal wire-valid
  // shape (contracts/orchestration.ts, provider.ts), matching the field set
  // `SessionsView.test.tsx`'s own unit fixture already proves renders
  // without crashing. `projectSlug`/`delegation` deliberately omitted —
  // that disables `SessionPullRequestConflictChip` entirely (its query is
  // `enabled: Boolean(session.projectSlug)`) rather than needing a second
  // mocked endpoint.
  const backdated = new Date(
    Date.now() - 3.5 * 24 * 60 * 60 * 1000,
  ).toISOString();
  await route.fulfill({
    json: {
      success: true,
      data: [1, 2, 3].map((n) => ({
        provider: 'claude',
        threadId: `gallery-fixture-thread-${n}`,
        status: 'idle',
        lifecycleState: 'needs_input',
        controlMode: 'station-owned',
        answerability: { answerable: true },
        isLoaded: true,
        isPersisted: true,
        eventCount: n,
        // Backdated well past any minute/hour boundary a second capture
        // run (minutes later) could cross — `relativeTime.ts` buckets in
        // whole days past 24h, so both runs land on the same "3d ago" text
        // regardless of exactly when each ran.
        createdAt: backdated,
        updatedAt: backdated,
      })),
    },
  });
}

/**
 * Stages the first-run Home for the mobile-onboarding-setup screen: a Station
 * with no projects and no engine Station found, so Home leads with the engine
 * choice (`first-run-05`) and its two plain links. The ambient answers on this suite's
 * real host would not (a real dev machine has projects and engines), so the
 * system status, the project list and the engine connections are pinned for
 * this one screen.
 *
 * Same race as `armConnectionsHubBadgeSettle` above: the universal 1200ms
 * post-navigation settle wait has no signal that the status query is still
 * in flight, so a shot can fire before `/api/system/status` has answered.
 * Returns a fresh `{ beforeGoto, waitSettled, cleanup }` triple, the same
 * arm-before-navigate shape `connectionsHubBadgeSettleHooks` uses, so the
 * wait is armed before the response it is racing can occur.
 *
 * The routes must not leak past this one screen for the rest of the
 * page-long-lived run: `cleanup` unregisters them in the screen's own
 * `afterGoto` `finally` (see `withRoute`'s doc comment).
 */
function firstRunHomeSettleHooks(): {
  beforeGoto: (page: Page) => Promise<void>;
  /** Await inside a screen's own `afterGoto`, before its own assertions. */
  waitSettled: () => Promise<void>;
  /** Call in the screen's own `afterGoto` `finally` — see `withRoute`'s doc comment. */
  cleanup: () => Promise<void>;
} {
  let settle: () => Promise<void> = async () => {};
  let unroute: () => Promise<void> = async () => {};
  const statusHandler = (route: Route) =>
    route.fulfill({
      json: {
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
        externalEngines: galleryFreshEngineRows(),
      },
    });
  const emptyList = (route: Route) =>
    route.fulfill({ json: { success: true, data: [] } });
  return {
    beforeGoto: async (page) => {
      const armed = page
        .waitForResponse(
          (response) =>
            response.request().method() === 'GET' &&
            new URL(response.url()).pathname.endsWith('/api/system/status'),
          { timeout: 15_000 },
        )
        .then(() => undefined)
        .catch(() => {
          console.warn(
            '[screenshots.spec] firstRunHomeSettleHooks: no GET ' +
              '*/api/system/status response observed within 15s — the ' +
              'settle guard did not fire. Proceeding without it.',
          );
          return undefined;
        });
      settle = () => armed;
      const unroutes = [
        await withRoute(page, '**/api/system/status', statusHandler),
        await withRoute(page, '**/api/projects', emptyList),
        await withRoute(page, '**/api/connections/agents', emptyList),
      ];
      unroute = async () => {
        await runCleanups(unroutes.reverse());
      };
    },
    waitSettled: () => settle(),
    cleanup: () => unroute(),
  };
}

/**
 * archive#4521: a deterministic NOT-RUNNABLE agent — Station's own engine,
 * no LLM provider connection at all — for the three gallery screens that
 * stage the readiness notice, its popover, and the mobile save footer. The
 * defect class this fixes (the header's "wall of yellow text", a notice
 * with no route to its remedy, an orphaned popover, a duplicate save row)
 * was invisible to the gallery before this: `agent-editor` only ever
 * captures the CREATE flow (`/agents/new`), whose `titleAccessory` is
 * `undefined` while `isCreating` — none of the readiness chip, the
 * notRunnable banner, or "More actions" render there at all.
 */
const GALLERY_NOT_RUNNABLE_AGENT_SLUG = 'gallery-not-runnable-agent';

function notRunnableGalleryAgent(): Record<string, unknown> {
  return {
    slug: GALLERY_NOT_RUNNABLE_AGENT_SLUG,
    name: 'Support Agent',
    prompt: 'You are a support agent that helps customers.',
    // archive#4521: `execution` OMITTED, not an empty-string object —
    // the real wire shape for a Station agent that was never bound to a
    // connection (enriched-agents.ts's `execution: spec.execution`, and an
    // unconfigured spec's `execution` is `undefined`).
    available: false,
    unavailableReason: 'No enabled LLM provider connection is configured.',
    unavailableFix: { kind: 'model-connection' },
  };
}

/**
 * `**\/api/agents` already carries a GLOBAL mock (main test body, `data: []`
 * — the empty default every screen gets unless it overrides) — registering
 * a SECOND handler for the identical pattern stacks it (the most-recently-
 * added handler runs first), which is what lets this one-agent list win for
 * exactly the screens that ask for it. Named, not inline, for the same
 * reason `fulfillSessionsFilteredEmptyFixture` is: `page.unroute(url)` with
 * no handler argument removes EVERY handler registered for that pattern,
 * not just the caller's own, and would tear out the global empty-list mock
 * too — passing this SAME reference to both `page.route` and the cleanup's
 * `page.unroute` removes only this one.
 */
async function fulfillNotRunnableAgentList(route: Route): Promise<void> {
  if (route.request().method() !== 'GET') {
    await route.fallback();
    return;
  }
  await route.fulfill({
    json: { success: true, data: [notRunnableGalleryAgent()] },
  });
}

async function fulfillNotRunnableAgentDetail(route: Route): Promise<void> {
  await route.fulfill({
    json: { success: true, data: notRunnableGalleryAgent() },
  });
}

/**
 * `GET /agents/:slug/tools` answers with an ARRAY of live `Tool` rows
 * (`agent-tools.ts`'s own `data: tools.map(...)`), not the agent's
 * authored `toolsConfig` shape (`{mcpServers, available, autoApprove}`) —
 * conflating the two crashed `groupAgentToolsByServer` (`agentsViewUtils.ts`:
 * `for (const tool of agentTools)`) with "TypeError: n is not iterable"
 * the first time this fixture shipped. An empty array is a materialized
 * agent with no live tools, which this fixture genuinely is.
 */
async function fulfillNotRunnableAgentTools(route: Route): Promise<void> {
  await route.fulfill({ json: { success: true, data: [] } });
}

/**
 * Registers the list/detail/tools mocks this fixture needs. `page.route`
 * handlers persist across `page.goto()` for the page's whole lifetime (see
 * `fulfillSessionsFilteredEmptyFixture`'s doc comment above) — every screen
 * using this fixture MUST unroute with `cleanupNotRunnableAgentApi` in its
 * own `afterGoto`, or the single-fixture agent list leaks into every screen
 * captured after it in the same run (breaking `agents`/`agents-empty`/the
 * real `agent-editor` create flow, all of which expect the global empty
 * default).
 */
async function seedNotRunnableAgentApi(page: Page): Promise<void> {
  await page.route('**/api/agents', fulfillNotRunnableAgentList);
  await page.route(
    `**/api/agents/${GALLERY_NOT_RUNNABLE_AGENT_SLUG}`,
    fulfillNotRunnableAgentDetail,
  );
  await page.route(
    `**/agents/${GALLERY_NOT_RUNNABLE_AGENT_SLUG}/tools`,
    fulfillNotRunnableAgentTools,
  );
}

async function cleanupNotRunnableAgentApi(page: Page): Promise<void> {
  await page.unroute('**/api/agents', fulfillNotRunnableAgentList);
  await page.unroute(
    `**/api/agents/${GALLERY_NOT_RUNNABLE_AGENT_SLUG}`,
    fulfillNotRunnableAgentDetail,
  );
  await page.unroute(
    `**/agents/${GALLERY_NOT_RUNNABLE_AGENT_SLUG}/tools`,
    fulfillNotRunnableAgentTools,
  );
}

async function editGalleryAgentName(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Rename agent', exact: true }).click();
  const name = page.getByRole('textbox', { name: 'Agent name', exact: true });
  await name.fill('Customer Support Agent');
  await name.press('Enter');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toHaveCount(1);
  await expect(save).toBeEnabled();
  return save;
}

/**
 * archive#4525: the FIRST call in every screen below that
 * touches dock-project state. `page.addInitScript` registrations ACCUMULATE
 * across every `beforeGoto` in this same, page-long-lived gallery run, and
 * localStorage/sessionStorage themselves persist across `page.goto()` on
 * one page — a later screen does not reliably start from a clean slate
 * (pre-seeding the persisted project binding directly via
 * `page.addInitScript` works in isolation but reliably races the app's own
 * project-confirmation effect immediately after a PRIOR screen's seed —
 * hence these screens drive the binding through the real picker
 * interaction instead; and a seeded chat session can bleed into the following
 * screen's Home sidebar). Clearing first, on every one of these screens, is
 * what makes each one self-contained regardless of gallery run order.
 */
function clearDockGalleryStorage(page: Page) {
  return page.addInitScript(() => {
    window.localStorage.removeItem('station-device-settings-v1');
    window.sessionStorage.removeItem('activeChats');
  });
}

/**
 * archive#4525: seeds one persisted "open chat" — the exact
 * sessionStorage shape `src-ui/src/contexts/active-chats-store.ts` reads on
 * construction (`PersistedActiveChat[]`) — so the dock has a real ACTIVE
 * SESSION to derive its facts row from. Paired with `?chat=<conversationId>`
 * on the screen's `path` (`useChatDockActiveChatSync` resolves the URL
 * pointer against exactly this shape).
 */
function seedActiveChatSession(
  page: Page,
  session: {
    /**
     * `usePruneActiveChats.ts`'s canonical-provider reconciliation path
     * only skips deleting an entry it cannot durably verify when
     * `conversationId === sessionId` AND `provider` is set (and not
     * `'bedrock'`) — otherwise it tries to durably confirm the entry via
     * `fetchAgentConversationPage(agentSlug, …)` against the REAL backend
     * (a fixture `agentSlug` matches nothing there) and PRUNES it within
     * the first render pass — the seeded chat then vanishes from
     * sessionStorage before the shot, and the mismatch state never
     * renders at all.
     */
    conversationId: string;
    agentSlug: string;
    title: string;
    projectSlug?: string;
    projectName?: string;
    urlScoped?: boolean;
  },
) {
  return page.addInitScript((entry) => {
    if (
      entry.urlScoped &&
      new URLSearchParams(location.search).get('chat') !== entry.conversationId
    )
      return;
    window.sessionStorage.setItem(
      'activeChats',
      JSON.stringify([
        {
          sessionId: entry.conversationId,
          conversationId: entry.conversationId,
          agentSlug: entry.agentSlug,
          provider: 'claude',
          createdAt: Date.now(),
          title: entry.title,
          projectSlug: entry.projectSlug,
          projectName: entry.projectName,
          queuedMessages: [],
          inputHistory: [],
        },
      ]),
    );
  }, session);
}

/**
 * Registers `handler` for `pattern` and returns the matching cleanup —
 * `page.unroute(pattern, handler)` — bound as a zero-argument function.
 * `page.route`/`page.addInitScript` registrations both ACCUMULATE across
 * every `beforeGoto` in this same, page-long-lived gallery run (see
 * `clearDockGalleryStorage`'s doc comment for the storage half of this;
 * `fulfillSessionsFilteredEmptyFixture`'s doc comment for the established
 * per-screen `page.route`-override-then-unroute idiom this generalizes).
 * Every screen below that registers a route MUST call the returned cleanup
 * in `cleanup` or `afterGoto`'s `finally`, or its fixture — a project list, a durable
 * session — leaks into every screen captured after it for the rest of the
 * run (a stray "Demo Project" can survive three screens later
 * and change Home's guidance-card content under an unrelated screen name).
 */
async function withRoute(
  page: Page,
  pattern: string | RegExp,
  handler: (route: Route) => Promise<void> | void,
): Promise<() => Promise<void>> {
  await page.route(pattern, handler);
  return () => page.unroute(pattern, handler);
}

type GallerySession = {
  threadId: string;
  cwd?: string;
  /** Where a delegated chat came from (its Details' From line). */
  inputOrigin?: { kind: 'delegation'; taskId: string };
  projectSlug?: string;
  status?: 'running';
  lifecycleState?: 'running';
  hasActiveTurn?: boolean;
  eventCount?: number;
  workspaceWriters?: WorkspaceWriter[];
};

/** Confirm the seeded chats in the durable list so reconciliation keeps them. */
function orchestrationSessionFixture(
  ...sessions: [GallerySession, ...GallerySession[]]
): (route: Route) => Promise<void> {
  return (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      json: {
        success: true,
        data: sessions.map((session) => ({
          provider: 'claude',
          status: 'idle',
          lifecycleState: 'needs_input',
          controlMode: 'station-owned',
          answerability: { answerable: true },
          isLoaded: true,
          isPersisted: true,
          eventCount: 1,
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
          ...session,
        })),
      },
    });
  };
}

/**
 * Opens the phone's Chats list from an open conversation: the arrow at the
 * start of the dock header, named "Chats" (title "Back to Chats"). The capture
 * used to look the button up as "Inbox" or "Back to chat"; neither names the
 * header's control, so the lookup is scoped to the header and says "Chats".
 */
async function openMobileChatsFromHeader(page: Page): Promise<void> {
  await page
    .getByTestId('chat-dock-mobile-header')
    .getByRole('button', { name: 'Chats', exact: true })
    .click();
}

function desktopChatsRecovery(page: Page) {
  const inbox = page.getByRole('complementary', { name: 'Chats' });
  // In the line of the first heading: how old the rows are, and Refresh.
  const refreshError = inbox.locator('.held-read-note');
  return { inbox, refreshError };
}

/** Real ChatDock wiring: failed reads recover once, with pending responses held. */
async function verifyConversationRecovery(page: Page): Promise<void> {
  const testInfo = test.info();
  const width = page.viewportSize()!.width;
  const resync = page.getByRole('button', {
    name: 'Status unavailable — resync this conversation',
    exact: true,
  });
  const recovery = page.locator('.conversation-open-recovery');
  await expect(recovery).toBeVisible();
  await expect(
    recovery.getByRole('button', { name: 'Retry', exact: true }),
  ).toHaveCount(0);
  const box = await resync.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
  if (width === 390) expect(box!.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({
    path: join(
      GALLERY_DIR,
      GALLERY_DIAGNOSTICS,
      `freshness-failed-${width}.png`,
    ),
    animations: 'disabled',
  });
  if (width > 600) {
    const row = page
      .locator('.chat-dock-inbox [data-testid="inbox-row"]')
      .filter({ hasText: 'Mismatch demo chat' });
    await expect(row.getByTestId('inbox-row-status')).toContainText(
      'Last known:',
    );
    await expect(row.locator('.inbox-row__status-glyph')).toHaveCSS(
      'animation-name',
      'none',
    );
    await expect(row.locator('.inbox-row__elapsed')).toHaveCount(0);
  } else {
    await openMobileChatsFromHeader(page);
    const picker = page.getByRole('region', { name: 'Chats', exact: true });
    await expect(picker.getByTestId('inbox-row-status')).toBeInViewport();
    await expect(picker.getByTestId('inbox-row-status')).toContainText(
      'Last known:',
    );
    await page.screenshot({
      path: join(
        GALLERY_DIR,
        GALLERY_DIAGNOSTICS,
        `freshness-failed-picker-${width}.png`,
      ),
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
  }
  await mockRuntimeConversation(page, {
    id: 'gallery-mismatch-conversation',
    agentSlug: 'demo-agent',
    title: 'Mismatch demo chat',
    provider: 'claude',
    model: 'test-model',
    projectSlug: 'project-b',
    canContinue: true,
    turns: () =>
      buildLongSessionTurns({
        threadId: 'gallery-mismatch-conversation',
        provider: 'claude',
        turnCount: 1,
        replyText: () => 'Recovered conversation transcript',
      }),
  });
  // This synthetic conversation is absent from the real server's snapshot.
  // Keep its SSE transport open during recovery; the HTTP reads below still
  // pass through the real SDK and ChatDock owners to explicit route fixtures.
  await page.evaluate(() => {
    const scope = window as Window & { __recoveryFetch?: typeof fetch };
    scope.__recoveryFetch = window.fetch;
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url, location.href).pathname !== '/api/orchestration/events')
        return original(input, init);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener('abort', () => controller.close(), {
              once: true,
            });
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    };
  });
  try {
    let historyFailed = true;
    let historyReads = 0;
    let releaseHistory!: () => void;
    const historyPending = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    const removeHistory = await withRoute(
      page,
      '**/api/orchestration/conversations/gallery-mismatch-conversation/event-window**',
      async (route) => {
        if (route.request().method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        historyReads++;
        if (historyFailed) {
          await route.fulfill({
            status: 503,
            json: {
              success: false,
              error: 'Recovery fixture history unavailable',
            },
          });
          return;
        }
        await historyPending;
        await route.fallback();
      },
    );
    let releaseOpen!: () => void;
    const openPending = new Promise<void>((resolve) => {
      releaseOpen = resolve;
    });
    let openReads = 0;
    const removeOpen = await withRoute(
      page,
      '**/api/conversations/gallery-mismatch-conversation/open',
      async (route) => {
        if (route.request().method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        openReads++;
        await openPending;
        await route.fallback();
      },
    );
    try {
      await resync.click();
      const pending = page.getByRole('button', {
        name: 'Resyncing conversation — resync this conversation',
        exact: true,
      });
      await expect(pending).toBeDisabled();
      await expect(pending).toHaveAttribute('aria-busy', 'true');
      await expect(
        page.getByRole('status').filter({ hasText: 'Resyncing conversation' }),
      ).toBeAttached();
      await expect.poll(() => openReads).toBe(1);
      for (let i = 0; i < 5; i++) await page.keyboard.press('Enter');
      expect(openReads).toBe(1);
      await page.screenshot({
        path: testInfo.outputPath(`resync-pending-${width}.png`),
      });
      releaseOpen();
      await expect(recovery).toBeHidden();
      await expect(pending).toBeHidden();
      expect(openReads).toBe(1);
      // "load" with nothing held, "refresh" over rows already on screen.
      const historyNotice = page.getByRole('alert').filter({
        hasText: /Couldn't (load|refresh) messages/,
      });
      await expect(historyNotice).toBeVisible({ timeout: 15_000 });
      await expect(
        historyNotice.getByRole('button', { name: 'Retry', exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText('Recovery fixture history unavailable', {
          exact: false,
        }),
      ).toHaveCount(0);
      const failedHistoryReads = historyReads;
      expect(failedHistoryReads).toBeGreaterThan(0);
      historyFailed = false;
      await resync.click();
      await expect(pending).toBeDisabled();
      await expect.poll(() => historyReads - failedHistoryReads).toBe(1);
      for (let i = 0; i < 5; i++) await page.keyboard.press('Enter');
      expect(historyReads - failedHistoryReads).toBe(1);
      releaseHistory();
      await expect(
        page.getByText('Recovered conversation transcript', { exact: true }),
      ).toBeVisible();
      await expect(historyNotice).toBeHidden();
      await expect(resync).toBeHidden();
      await expect(
        page.getByRole('group', { name: 'Message composer', exact: true }),
      ).toBeFocused();
      await expect(
        page.getByRole('status').filter({ hasText: 'Conversation resynced.' }),
      ).toBeAttached();
      await page.screenshot({
        path: testInfo.outputPath(`resync-recovered-${width}.png`),
      });
      // A successful history read cannot clear the independently failed inventory.
      if (width > 600) {
        const row = page
          .locator('.chat-dock-inbox [data-testid="inbox-row"]')
          .filter({ hasText: 'Mismatch demo chat' });
        await expect(row.getByTestId('inbox-row-status')).toContainText(
          'Last known:',
        );
      }
      await page.screenshot({
        path: join(
          GALLERY_DIR,
          GALLERY_DIAGNOSTICS,
          `freshness-recovered-${width}.png`,
        ),
        animations: 'disabled',
      });
      if (width === 390) {
        await openMobileChatsFromHeader(page);
        const picker = page.getByRole('region', { name: 'Chats', exact: true });
        await expect(picker.getByTestId('inbox-row-status')).toBeInViewport();
        // History recovery cannot clear the independent failed inventory.
        await expect(picker.getByTestId('inbox-row-status')).toContainText(
          'Last known:',
        );
        await page.screenshot({
          path: join(
            GALLERY_DIR,
            GALLERY_DIAGNOSTICS,
            `freshness-recovered-picker-${width}.png`,
          ),
          animations: 'disabled',
        });
        await page.keyboard.press('Escape');
        await expect(picker).toBeHidden();
      }
      expect(historyReads - failedHistoryReads).toBe(1);
      console.log('HISTORY_RECOVERY_REQUEST_COUNTS', {
        width,
        failedHistoryReads,
        replacementReads: historyReads - failedHistoryReads,
      });
    } finally {
      releaseOpen();
      releaseHistory();
      await removeOpen();
      await removeHistory();
    }
    if (width > 600) {
      let releaseInventory!: () => void;
      const inventoryPending = new Promise<void>((resolve) => {
        releaseInventory = resolve;
      });
      let inventoryReads = 0;
      const removeInventory = await withRoute(
        page,
        '**/api/conversations**',
        async (route) => {
          if (new URL(route.request().url()).pathname !== '/api/conversations')
            return route.fallback();
          if (route.request().method() !== 'GET')
            return rejectUnexpectedFixtureRequest(route);
          inventoryReads++;
          await inventoryPending;
          await route.fulfill({
            json: { success: true, data: { items: [], hasMore: false } },
          });
        },
      );
      try {
        const { inbox, refreshError } = desktopChatsRecovery(page);
        await expect(refreshError).toBeVisible();
        // The failed read's Refresh is the inbox's refresh (#5029).
        const refreshing = inbox.getByRole('button', {
          name: 'Refresh',
          exact: true,
        });
        await refreshing.click();
        await expect(refreshing).toHaveAttribute('aria-busy', 'true');
        await expect(refreshing).toBeDisabled();
        await expect.poll(() => inventoryReads).toBe(1);
        // A locator click waits for enablement. Send pointer presses to the
        // disabled control while the response is held, then count real reads.
        for (let i = 0; i < 5; i++) {
          await expect(refreshing).toBeDisabled();
          await refreshing.hover();
          await page.mouse.down();
          await page.mouse.up();
        }
        expect(inventoryReads).toBe(1);
        releaseInventory();
        await expect(refreshError).toBeHidden();
        // A healthy list offers no refresh control at all.
        await expect(
          inbox.getByRole('button', { name: /^(Retry|Refresh)/ }),
        ).toHaveCount(0);
        const row = page
          .locator('.chat-dock-inbox [data-testid="inbox-row"]')
          .filter({ hasText: 'Mismatch demo chat' });
        await expect(row.getByTestId('inbox-row-status')).not.toContainText(
          'Last known:',
        );
        await page.screenshot({
          path: join(
            GALLERY_DIR,
            GALLERY_DIAGNOSTICS,
            `freshness-recovered-${width}.png`,
          ),
          animations: 'disabled',
        });
        expect(inventoryReads).toBe(1);
        console.log('INBOX_RECOVERY_REQUEST_COUNTS', {
          inventoryReads,
          pendingActivations: 6,
          pendingRefreshDisabled: true,
        });
      } finally {
        releaseInventory();
        await removeInventory();
      }
    }
    console.log('RECOVERY_REQUEST_COUNTS', {
      width,
      openReads,
      pendingActivations: 6,
    });
  } finally {
    await page.evaluate(() => {
      const scope = window as Window & { __recoveryFetch?: typeof fetch };
      if (scope.__recoveryFetch) window.fetch = scope.__recoveryFetch;
      delete scope.__recoveryFetch;
    });
  }
}

type GalleryProjectFixture = {
  slug: string;
  name: string;
  workingDirectory?: string;
  repositoryDisplay?: string;
  derivedIcon?: string;
};

/** `GET /api/projects` fixture — the list shape `ProjectMetadata[]` (station-contracts). */
function projectsListFixture(
  projects: GalleryProjectFixture[],
): (route: Route) => Promise<void> {
  return (route) =>
    route.fulfill({
      json: {
        success: true,
        data: projects.map((project) => ({
          id: `p-${project.slug}`,
          slug: project.slug,
          name: project.name,
          workingDirectory: project.workingDirectory,
          repositoryDisplay: project.repositoryDisplay,
          derivedIcon: project.derivedIcon,
          hasWorkingDirectory: Boolean(project.workingDirectory),
          layoutCount: 0,
          hasKnowledge: false,
        })),
      },
    });
}

/** `GET /api/projects/:slug` fixture — the detail shape `ProjectConfig`. */
function projectDetailFixture(
  project: GalleryProjectFixture,
): (route: Route) => Promise<void> {
  return (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          id: `p-${project.slug}`,
          slug: project.slug,
          name: project.name,
          workingDirectory: project.workingDirectory,
          repositoryDisplay: project.repositoryDisplay,
          derivedIcon: project.derivedIcon,
          hasWorkingDirectory: Boolean(project.workingDirectory),
          layoutCount: 0,
          hasKnowledge: false,
          agents: [],
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
        },
      },
    });
}

/**
 * `GET /api/projects/:slug/layouts` fixture for a project with no stored
 * layouts (`layoutCount: 0` above counts stored ones). The route still lists
 * the built-in Tasks view for it, so an empty list is not one of its answers.
 */
function projectLayoutsFixture(
  project: GalleryProjectFixture,
): (route: Route) => Promise<void> {
  const { slug, name, type, icon, description } = BUILTIN_TASKS_LAYOUT;
  return (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      json: {
        success: true,
        data: [
          {
            id: `p-${project.slug}:${slug}`,
            projectSlug: project.slug,
            slug,
            name,
            type,
            icon,
            description,
            origin: 'builtin',
            presentation: 'tabs',
          },
        ],
      },
    });
  };
}

/**
 * Home lists its Projects once they have been read, so the row proves the
 * workspace loaded: a loading, failed or empty Home has none. A phone's
 * full-screen dock hides Home but keeps it mounted, so only a wider screen can
 * show the row.
 */
async function expectGalleryHomeResolved(
  page: Page,
  project: GalleryProjectFixture,
): Promise<void> {
  const row = page
    .locator('#station-main .home-projects__name')
    .filter({ hasText: project.name })
    .first();
  if ((page.viewportSize()?.width ?? 0) > 600) await expect(row).toBeVisible();
  else await expect(row).toBeAttached();
  // Absent from the document, not only covered by a dialog or the dock.
  await expect(page.getByText("Couldn't load your workspace")).toHaveCount(0);
}

/** Keep the selected Project fixture available through both captures. */
function overlayDockProjectMismatchHooks(
  resyncOnly = false,
): Pick<Screen, 'beforeGoto' | 'afterGoto' | 'cleanup'> {
  let cleanups: (() => Promise<void>)[] = [];
  return {
    beforeGoto: async (page) => {
      await clearDockGalleryStorage(page);
      await seedActiveChatSession(page, {
        conversationId: 'gallery-mismatch-conversation',
        agentSlug: 'demo-agent',
        title: 'Mismatch demo chat',
        projectSlug: 'project-b',
        projectName: 'Project B',
      });
      cleanups = [
        await withRoute(
          page,
          '**/api/conversations/gallery-mismatch-conversation/open',
          async (route) => {
            if (route.request().method() !== 'GET')
              return rejectUnexpectedFixtureRequest(route);
            await route.fulfill({
              status: 503,
              json: { success: false, error: 'temporarily_unavailable' },
            });
          },
        ),
        await withRoute(
          page,
          '**/api/orchestration/sessions/read-model',
          orchestrationSessionFixture({
            threadId: 'gallery-mismatch-conversation',
            cwd: '/repos/project-b',
          }),
        ),
        await withRoute(
          page,
          '**/api/projects',
          projectsListFixture([
            { slug: 'project-a', name: 'Project A' },
            {
              slug: 'project-b',
              name: 'Project B',
              workingDirectory: '/repos/project-b',
            },
          ]),
        ),
        await withRoute(
          page,
          '**/api/projects/project-a',
          projectDetailFixture({ slug: 'project-a', name: 'Project A' }),
        ),
        await withRoute(
          page,
          '**/api/projects/project-b',
          projectDetailFixture({
            slug: 'project-b',
            name: 'Project B',
            workingDirectory: '/repos/project-b',
          }),
        ),
      ];
      if (resyncOnly) {
        cleanups.push(
          // The history and scheduler readers share the host capability cache.
          // Advertise the fixture's history support before either can read it.
          await withRoute(page, '**/.well-known/station/v1', (route) =>
            fulfillGalleryStationHandshake(route, true),
          ),
          await withRoute(page, '**/api/conversations**', async (route) => {
            if (
              new URL(route.request().url()).pathname !== '/api/conversations'
            ) {
              await route.fallback();
              return;
            }
            if (route.request().method() !== 'GET')
              return rejectUnexpectedFixtureRequest(route);
            await route.fulfill({
              status: 503,
              json: { success: false, error: 'temporarily_unavailable' },
            });
          }),
        );
      }
    },
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      if (resyncOnly) {
        await expect(
          page.getByRole('button', {
            name: 'Status unavailable — resync this conversation',
            exact: true,
          }),
        ).toBeVisible();
        if ((page.viewportSize()?.width ?? 0) > 600) {
          const { inbox, refreshError } = desktopChatsRecovery(page);
          await expect(
            inbox.getByRole('button', { name: /^Filter chats/ }),
          ).toBeVisible();
          await expect(refreshError).toBeVisible({ timeout: 15_000 });
          await expect(
            inbox.getByRole('button', { name: 'Refresh', exact: true }),
          ).toBeVisible();
        }
        return;
      }
      // The dock's own inbox "ACTIVE NOW" row resolves this fixture
      // session's title asynchronously (a live query racing the seeded
      // sessionStorage title) — waiting for its settled text here, before
      // anything else, is what makes the eventual shot deterministic
      // (the row's transient intermediate text otherwise produces a
      // real, reproducible ~1939-pixel diff between two otherwise
      // byte-identical captures).
      await expect(
        page.locator('.chat-dock-inbox__item').first(),
      ).toContainText('Mismatch demo chat', { timeout: 10_000 });
      // Choosing the next chat's Project must not reassign the open chat.
      const details = page.getByRole('button', { name: /^Details(?:$| —)/ });
      const context = page.getByRole('dialog', {
        name: 'Details',
        exact: true,
      });
      const closeDetails = context.getByRole('button', {
        name: 'Close details',
      });
      await details.click();
      await expect(
        context.getByText('Project B', { exact: true }),
      ).toBeVisible();
      await closeDetails.click();
      await expect(context).toBeHidden();
      const draft = await openGalleryNewChatDraft(page);
      await chooseGalleryNewChatProject(page, draft, 'Project A');
      // The picker hands focus back into the draft a frame after it closes;
      // Escape reaches the draft only from there (the region takes no focus).
      await expect
        .poll(() => draft.evaluate((el) => el.contains(document.activeElement)))
        .toBe(true);
      await page.keyboard.press('Escape');
      await expect(draft).toBeHidden();
      await details.click();
      await expect(
        context.getByText('Project B', { exact: true }),
      ).toBeVisible();
      await expect(context.getByText('Project A', { exact: true })).toHaveCount(
        0,
      );
      await closeDetails.click();
      await expect(context).toBeHidden();
      await expect(page.locator('.chat-dock__project-badge')).toHaveCount(0);
      await expect(
        page.getByRole('button', {
          name: 'Status unavailable — resync this conversation',
          exact: true,
        }),
      ).toBeVisible({ timeout: 10_000 });
      await expect
        .poll(() =>
          page
            .getByRole('button', {
              name: 'Status unavailable — resync this conversation',
              exact: true,
            })
            .evaluate(
              (pill) =>
                pill
                  .getAnimations({ subtree: true })
                  .filter(
                    (animation) =>
                      animation.playState === 'running' &&
                      animation.effect?.getComputedTiming().iterations !==
                        Infinity,
                  ).length,
            ),
        )
        .toBe(0);
      const statusBody = page.locator(
        '[data-chat-status-pill="blocked"] .chat-status-pill__body',
      );
      await expect(statusBody).toHaveCount(1);
      const restingStyle = await statusBody.evaluate(async (element) => {
        await Promise.all(
          element
            .getAnimations()
            .filter(
              (animation) =>
                animation.effect?.getTiming().iterations !== Infinity,
            )
            .map((animation) => animation.finished),
        );
        const style = getComputedStyle(element);
        return { transform: style.transform, opacity: style.opacity };
      });
      expect(
        restingStyle,
        'The settled status body releases its transform effect',
      ).toEqual({ transform: 'none', opacity: '1' });
      expect(
        await page.evaluate(() => document.documentElement.scrollHeight),
        'settled conversation status must not extend the document',
      ).toBe(page.viewportSize()?.height);
    },
    cleanup: async () => {
      // Polling must see the scenario's fixtures until its image and recovery
      // checks finish; removing them in afterGoto races the screenshot.
      await runCleanups(cleanups);
      cleanups = [];
    },
  };
}

/** Open the real inline draft before choosing its future Project. */
async function openGalleryNewChatDraft(page: Page): Promise<Locator> {
  await page
    .locator('#chat-dock')
    .getByRole('button', { name: 'New chat', exact: true })
    .first()
    .click();
  const draft = page.getByRole('region', { name: 'New chat', exact: true });
  await expect(draft).toBeVisible();
  // The draft's setup check starts as a one-line placeholder and is replaced
  // by the taller setup guidance, which moves the composer down. A tap aimed
  // before that lands on whatever slid under it, so wait for the settled draft.
  for (const label of ['Checking chat setup', 'Loading setup options'])
    await expect(draft.getByRole('status', { name: label })).toHaveCount(0);
  return draft;
}

async function chooseGalleryNewChatProject(
  page: Page,
  draft: Locator,
  name: string,
): Promise<void> {
  await draft.getByRole('button', { name: /^Project: / }).click();
  const picker = page.getByRole('dialog', {
    name: 'Choose project',
    exact: true,
  });
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name }).click();
  await expect(picker).toBeHidden();
  await expect(
    draft.getByRole('button', {
      name: `Project: ${name}`,
      exact: true,
    }),
  ).toBeVisible();
}

async function checkPhoneComposerActions(page: Page, composer: Locator) {
  const actions = composer.getByRole('button', {
    name: 'Composer actions',
    exact: true,
  });
  await expect(actions).toBeInViewport({ ratio: 1 });
  await actions.click();
  const menu = page.getByRole('menu', {
    name: 'Composer actions',
    exact: true,
  });
  const first = menu.getByRole('menuitem').first();
  await expect(first).toHaveAccessibleName('Attach files');
  await expect(first).toBeEnabled();
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport({ ratio: 1 });
  await page
    .getByRole('button', { name: 'Close actions menu', exact: true })
    .click();
  await expect(menu).toBeHidden();
  await expect(actions).toHaveAttribute('aria-expanded', 'false');
  await expect(actions).toBeFocused();
  return actions;
}

async function typeOnHomeWithoutAgent(page: Page) {
  const form = page
    .locator('#station-main .home-view')
    .getByRole('form', { name: 'Start work' });
  const field = form.getByRole('textbox', {
    name: 'What would you like done?',
  });
  await expect(field).toBeEditable();
  await page.evaluate(() =>
    document.documentElement.style.setProperty('--st-font-scale', '1.25'),
  );
  const setup = form.getByTestId('run-setup-trigger');
  await expect(setup).toHaveAccessibleName('Choose agent');
  await expect(field).not.toBeFocused();
  await expect(page.locator('html')).toHaveCSS('--st-font-scale', '1.25');
  const heading = page
    .locator('#station-main .home-board')
    .getByRole('heading', { name: /^Needs you\b/ });
  await expect(heading).toBeVisible();
  const headingY = async () => {
    await settleLayout(page);
    return heading.evaluate((el) => el.getBoundingClientRect().y);
  };
  const positions: Record<string, number> = { rest: await headingY() };
  // The modal makes the board inaccessible to role queries while it is open.
  const motion = await heading.evaluateHandle((el) => {
    let min = el.getBoundingClientRect().y;
    let max = min;
    let loadingFrames = 0;
    let frame: number;
    const sample = () => {
      const y = el.getBoundingClientRect().y;
      min = Math.min(min, y);
      max = Math.max(max, y);
      // The delayed dialog uses a generic loading label. Ignore other panels.
      if (
        document.querySelector(
          '[aria-label="Loading actions"], .late-part-window.composer-actions-menu__panel [aria-label="Loading"]',
        )
      )
        loadingFrames++;
      frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
    return () => {
      cancelAnimationFrame(frame);
      return { min, max, loadingFrames };
    };
  });
  const prompt = 'Plan a weekend trip';
  try {
    await field.click();
    await expect(field).toBeFocused();
    positions.focused = await headingY();
    await field.fill(prompt);
    await expect(field).toHaveValue(prompt);
    positions.typed = await headingY();
    await expectTypedHomeRow(form);
    const actions = await checkPhoneComposerActions(page, form);
    positions.returned = await headingY();
    await expect(actions).toBeFocused();
    await expect(field).toHaveValue(prompt);
    await expect(page.locator('html')).toHaveCSS('--st-font-scale', '1.25');
  } finally {
    const { min, max, loadingFrames } = await motion.evaluate((stop) => stop());
    await motion.dispose();
    Object.assign(positions, { min, max });
    const receipt = JSON.stringify({
      width: page.viewportSize()?.width,
      ...positions,
      loadingFrames,
    });
    console.log('HOME_HEADING_Y', receipt);
  }
  const values = Object.values(positions);
  expect(
    Math.max(...values) - Math.min(...values),
    JSON.stringify(positions),
  ).toBeLessThanOrEqual(1);
}

async function expectTypedHomeRow(form: Locator) {
  const setup = form.getByTestId('run-setup-trigger');
  await expect(setup).toHaveAccessibleName('Choose agent');
  await expect(setup).toHaveAttribute('title', 'Choose agent');

  // When the picker shrinks to an icon, the prompt moves outside the button.
  const cue = form.locator(
    '[data-testid="run-setup-trigger"] .composer-run-control__agent:visible, .start-composer__start-reason[data-choice]:visible',
  );
  await expect(cue).toHaveCount(1);
  await expect(cue).toHaveText('Choose agent');
  await expect(cue).toBeInViewport({ ratio: 1 });
  const row = form.locator('.start-composer__actions');
  const controls = [
    'Composer actions',
    /^(Dictate message|Set up dictation|Microphone unavailable)$/,
    'Project: No project',
    'Choose agent',
    'Start',
  ];
  await expect(row.getByRole('button')).toHaveCount(controls.length);
  const boxes = await Promise.all(
    controls.map(async (name) => {
      const button = row.getByRole('button', { name, exact: true });
      await expect(button).toBeInViewport({ ratio: 1 });
      const box = (await button.boundingBox())!;
      expect(box.width, String(name)).toBeGreaterThanOrEqual(44);
      expect(box.height, String(name)).toBeGreaterThanOrEqual(44);
      return box;
    }),
  );
  const middle = boxes[0]!.y + boxes[0]!.height / 2;
  for (const [index, box] of boxes.entries()) {
    expect(Math.abs(box.y + box.height / 2 - middle)).toBeLessThanOrEqual(1);
    const previous = boxes[index - 1];
    if (previous)
      expect(box.x).toBeGreaterThanOrEqual(previous.x + previous.width - 0.5);
  }
  expect(
    await cue.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true);
  expect(
    await row
      .locator('.start-composer__project-name')
      .evaluate((el) => !el.clientWidth || el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
}

/** Keep selected Project list/detail/layouts fixtures alive until the capture finishes. */
function withGalleryProjectsList(
  projects: GalleryProjectFixture[],
  assertions: (page: Page) => Promise<void>,
  readyAgent = false,
  fullAccess = false,
  modelName = 'Gallery model',
  agentName = 'Station',
): Pick<Screen, 'beforeGoto' | 'afterGoto' | 'cleanup'> {
  let cleanups: (() => Promise<void>)[] = [];
  return {
    beforeGoto: async (page) => {
      await clearDockGalleryStorage(page);
      cleanups = [
        await withRoute(page, '**/api/projects', projectsListFixture(projects)),
      ];
      if (readyAgent) {
        const connection = modelConnectionFixture({
          id: 'gallery-model',
          name: modelName,
          config: {
            defaultModel: 'gallery-model',
            modelOptions: [
              {
                id: 'gallery-model',
                name: modelName,
                originalId: 'gallery-model',
              },
            ],
          },
        });
        cleanups.push(
          await withRoute(page, '**/api/agents', (route) =>
            route.fulfill({
              json: {
                success: true,
                data: [
                  {
                    slug: 'station',
                    name: agentName,
                    source: 'local',
                    engineId: fullAccess ? 'claude' : 'station-agent',
                    ...(fullAccess
                      ? {
                          execution: {
                            agentConnectionId: 'claude',
                            approvalMode: 'never',
                          },
                        }
                      : {}),
                    engineDefault: true,
                    available: true,
                    model: 'gallery-model',
                    toolsConfig: { mcpServers: [], autoApprove: [] },
                  },
                ],
              },
            }),
          ),
          await withRoute(page, '**/api/connections/models', (route) =>
            route.fulfill({ json: { success: true, data: [connection] } }),
          ),
          await withRoute(page, '**/config/app', (route) =>
            route.fulfill({
              json: {
                success: true,
                data: {
                  defaultLLMProvider: connection.id,
                  defaultModel: 'gallery-model',
                },
              },
            }),
          ),
        );
      }
      if (fullAccess)
        cleanups.push(
          await withRoute(page, '**/api/connections/agents', (route) =>
            route.fulfill({
              json: {
                success: true,
                data: [
                  agentConnectionFixture({
                    id: 'claude',
                    config: {
                      modelOptions: [{ id: 'gallery-model', name: modelName }],
                    },
                  }),
                ],
              },
            }),
          ),
        );
      for (const project of projects) {
        cleanups.push(
          await withRoute(
            page,
            `**/api/projects/${project.slug}`,
            projectDetailFixture(project),
          ),
          await withRoute(
            page,
            `**/api/projects/${project.slug}/layouts`,
            projectLayoutsFixture(project),
          ),
        );
      }
    },
    afterGoto: async (page) => {
      await assertions(page);
      // After the scene's own steps: this is the state being photographed.
      if (projects[0]) await expectGalleryHomeResolved(page, projects[0]);
    },
    cleanup: async () => {
      await runCleanups(cleanups);
      cleanups = [];
    },
  };
}

interface Screen {
  name: string;
  title: string;
  path: string;
  viewport: { width: number; height: number };
  /** Capture with the operating-system reduced-motion preference enabled. */
  reducedMotion?: boolean;
  /** The connection button's accessible name when a screen changes its status. */
  connectionAccessibleName?: string;
  /** Apply after interactions, which may reapply the saved appearance. */
  captureTheme?: 'dark' | 'light';
  expectedTheme?: 'dark' | 'light';
  /** Keep a dock opened by the route's redirect. */
  keepOpenDock?: boolean;
  /** Optional selector to await before shooting (beyond the splash gate). */
  waitFor?: string;
  /**
   * Optional hook run before `page.goto` (e.g. `page.route` mocks to force a
   * zero-data / empty-state render — see archive#192's converged empty-state
   * screens below).
   */
  beforeGoto?: (page: Page) => Promise<void>;
  /**
   * Optional hook run after the app shell has settled, before the shot is
   * taken (e.g. driving a modal open via keyboard shortcut, or asserting a
   * screen-specific stable marker so a transient view-selection race can't
   * be captured as the wrong tile).
   */
  afterGoto?: (page: Page) => Promise<void>;
  /**
   * Optional checks after the audit has passed its error-surface check (a
   * post-shot interaction the photo must not show).
   */
  afterAudit?: (page: Page) => Promise<void>;
  /** Release screen fixtures after capture and interaction checks, even on failure. */
  cleanup?: () => Promise<void>;
  /**
   * This screen deliberately captures a loading skeleton (@kontourai/ui's
   * `.skeleton`) itself — opt out of the universal
   * `assertNoLoadingSkeleton` wait below.
   */
  expectSkeleton?: boolean;
}

/**
 * Put a screen in its theme before its interactions, so their checks run in
 * that theme. Pair with `expectedTheme`, which fails the capture if the app
 * reapplied the saved appearance before the photo.
 */
async function applyScreenTheme(page: Page, theme: 'dark' | 'light') {
  await page.evaluate(
    (mode) => document.documentElement.setAttribute('data-theme', mode),
    theme,
  );
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

/** Home's question about usage numbers and the Privacy pages in Settings. */
const PRIVACY_SCREENS = {
  'dialog-default': '/',
  settings: '/settings?view=privacy',
  'settings-dnt': '/settings?view=usage-numbers',
} as const;

function privacyScreens(): Screen[] {
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (Object.keys(PRIVACY_SCREENS) as (keyof typeof PRIVACY_SCREENS)[]).map(
      (mode) => {
        const asking = mode === 'dialog-default';
        const dnt = mode === 'settings-dnt';
        const own = mode === 'settings';
        const routes: Array<[RegExp, (route: Route) => Promise<void>]> = [];
        let ownPage: Page;
        const device = viewport === MOBILE ? 'mobile' : 'desktop';
        return {
          name: `telemetry-${mode}-${device}`,
          title: `Privacy — ${mode} (${device})`,
          path: PRIVACY_SCREENS[mode],
          viewport,
          beforeGoto: async (page) => {
            ownPage = page;
            const apiBase = resolveE2EApiBase();
            const request = createAuthenticatedE2ERequest(page.request);
            const read = async (path: string) => {
              const response = await request.get(new URL(path, apiBase).href);
              expect(
                response.ok(),
                `Privacy gallery prerequisite ${path}`,
              ).toBe(true);
              const body = (await response.json()) as {
                success: boolean;
                data: Record<string, unknown>;
              };
              expect(body.success).toBe(true);
              expect(body.data).toBeTruthy();
              return body;
            };
            const [config, disclosure, status, delivery] = await Promise.all([
              read('/config/app'),
              read('/api/usage-telemetry/disclosure'),
              read('/api/usage-telemetry/status'),
              read('/api/usage-telemetry/delivery-status'),
            ]);
            const choices = asking
              ? {}
              : { kontour: 'lite' as const, operator: 'off' as const };
            const receiver = (id: 'kontour' | 'operator', address: boolean) => {
              const choice = asking ? undefined : choices[id];
              return {
                tier: dnt || choice === 'off' ? 'off' : 'lite',
                reason: dnt ? 'DNT' : choice ? 'user' : 'default',
                ...(choice
                  ? { userChoice: choice, confirmationTier: choice }
                  : {}),
                endpointConfigured: address,
                // Kontour's own receiver takes only the daily report, as in an
                // official build.
                fullAvailable: id === 'operator',
                source: choice ? 'config' : 'default',
              };
            };
            const publishers = {
              kontour: receiver('kontour', true),
              operator: receiver('operator', own),
            };
            const today = (hour: number, minute: number) => {
              const at = new Date();
              at.setHours(hour, minute, 0, 0);
              return at.toISOString();
            };
            const taken = {
              lastResult: 'accepted',
              attempts: 41,
              accepted: 41,
              failed: 0,
              lastAttemptAt: today(0, 1),
              lastAcceptedAt: today(0, 1),
              lastFailureAt: null,
              failingSince: null,
            };
            const answer =
              (data: unknown) =>
              async (route: Route): Promise<void> =>
                route.fulfill({ json: { success: true, data } });
            const configured = structuredClone(config.data);
            configured.telemetryTier = choices;
            delete configured.telemetryEnabled;
            delete configured.firstRun;
            if (own)
              configured.otelTelemetryEndpoint = 'https://otel.example.com';
            routes.push(
              [
                /\/config\/app(?:\?.*)?$/,
                async (route) =>
                  route.fulfill({ json: { ...config, data: configured } }),
              ],
              // The page takes its settings from the bundled first answer.
              [
                /\/api\/boot$/,
                async (route) => {
                  const response = await route.fetch();
                  const boot = await response.json();
                  boot.sections.config = {
                    data: { ...config, data: configured },
                  };
                  await route.fulfill({ response, json: boot });
                },
              ],
              [
                /\/api\/usage-telemetry\/disclosure(?:\?.*)?$/,
                answer({ ...disclosure.data, publishers }),
              ],
              [
                /\/api\/usage-telemetry\/status$/,
                answer({
                  ...status.data,
                  publishers,
                  liteNotices: {},
                }),
              ],
              [
                /\/api\/usage-telemetry\/delivery-status$/,
                answer({
                  ...delivery.data,
                  otel: {
                    ...(delivery.data.otel as object),
                    ...(own
                      ? {
                          phase: 'initialized',
                          endpointConfigured: true,
                          identity: 'ready',
                          metrics: taken,
                          traces: taken,
                        }
                      : {}),
                  },
                }),
              ],
              [
                /\/api\/usage-telemetry\/outbox\?publisher=.+$/,
                answer([
                  {
                    publisher: 'kontour',
                    tier: 'lite',
                    recordedAt: today(0, 1),
                    outcome: 'sent',
                    reason: 'acknowledged',
                    payload: { event: 'station_daily', platform: 'darwin' },
                  },
                ]),
              ],
            );
            for (const [pattern, handler] of routes)
              await page.route(pattern, handler);
            await page.addInitScript(() => {
              // Closed per browser; each screen starts with none closed.
              for (const key of Object.keys(localStorage))
                if (key.includes('station.home-cards.dismissed'))
                  localStorage.removeItem(key);
            });
          },
          afterGoto: async (page) => {
            const touch = async (control: Locator) => {
              await control.scrollIntoViewIfNeeded();
              await expect(control).toBeInViewport();
              await control.click({ trial: true });
              if (viewport === MOBILE)
                expect(
                  (await control.boundingBox())?.height,
                ).toBeGreaterThanOrEqual(44);
            };
            if (asking) {
              const card = page.getByTestId('usage-numbers-card');
              await expect(card).toBeVisible();
              // Quiet: it takes no focus and marks nothing.
              expect(
                await card.evaluate((node) =>
                  node.contains(document.activeElement),
                ),
              ).toBe(false);
              await expect(card.getByRole('radio')).toHaveCount(0);
              for (const name of [
                'Close without choosing',
                'Send nothing',
                'Send the daily report',
              ])
                await touch(card.getByRole('button', { name, exact: true }));
              await card.evaluate((node) =>
                node.scrollIntoView({ block: 'center' }),
              );
              return;
            }
            if (mode === 'settings') {
              for (const name of [
                'Usage numbers',
                'Links to your answers',
                'Your own monitoring',
              ])
                await expect(
                  page.getByRole('link', { name, exact: true }),
                ).toBeVisible();
              await expect(page.getByText('To otel.example.com')).toBeVisible();
              return;
            }
            const choicesGroup = page.getByRole('group', {
              name: 'What Kontour gets',
            });
            await expect(
              choicesGroup.getByRole('radio', { name: 'Daily report' }),
            ).toBeChecked();
            await expect(
              page.getByText('Do Not Track is on, so nothing is sent'),
            ).toBeVisible();
          },
          cleanup: async () => {
            for (const [pattern, handler] of routes)
              await ownPage.unroute(pattern, handler);
          },
        } satisfies Screen;
      },
    ),
  );
}

const INVENTORY_CONVERSATION = 'gallery-inventory-conversation';
const galleryInventory = JSON.parse(
  readFileSync(
    join(process.cwd(), 'tests/fixtures/gallery-session-inventory.json'),
    'utf8',
  ),
) as {
  inventory: { scope: unknown; groups: { id: string }[] };
  input: { input: { prompt: string } };
};

const inventoryRead = (data: unknown) => async (route: Route) => {
  if (route.request().method() !== 'GET')
    return rejectUnexpectedFixtureRequest(route);
  await route.fulfill({ json: { success: true, data } });
};

// The folded Work summary and the open inventory both read this chat's checks.
async function serveChatDetails(page: Page) {
  return [
    await withRoute(
      page,
      `**/api/orchestration/sessions/${INVENTORY_CONVERSATION}/inventory?**`,
      inventoryRead(galleryInventory.inventory),
    ),
    await withRoute(
      page,
      `**/api/conversation-pull-requests/${INVENTORY_CONVERSATION}`,
      inventoryRead({
        conversationId: INVENTORY_CONVERSATION,
        observedAt: '2026-07-19T10:05:00Z',
        links: [],
      }),
    ),
  ];
}

async function expectChatDetailsReady(details: Locator) {
  // The section toggles mount before the lazy content above them and
  // Customize below them. The popover moves when that content arrives.
  await expect(
    details.getByRole('button', { name: 'Customize', exact: true }),
  ).toBeVisible();
  await expect(
    details.locator(
      '[aria-busy="true"], .session-context-card__summary-pending',
    ),
  ).toHaveCount(0);
  await expect(details.getByText('Couldn’t read checks')).toHaveCount(0);
}

// The live host's snapshot would clear the fixture transcript. Limit the
// silent stream to this chat's URL because gallery init scripts outlive a screen.
function holdGalleryChatStream(page: Page, id: string) {
  return page.addInitScript((conversation) => {
    if (new URLSearchParams(location.search).get('chat') !== conversation)
      return;
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url, location.href).pathname !== '/api/orchestration/events')
        return original(input, init);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener('abort', () => controller.close(), {
              once: true,
            });
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    };
  }, id);
}

/**
 * Chat inventory's item drill-down (#4169) at 390 and 1440, dark and light,
 * in two states: the authored input read back from a host that advertises
 * `sessionInventoryInputRead`, and an older host whose handshake lacks it
 * ("Details aren't available here", since #4197). The inventory and input bodies are
 * the real server's responses for one authored turn
 * (`fixtures/gallery-session-inventory.json`, captured from #4169's
 * chat-inventory-drilldown-mobile journey, with only the session id
 * replaced); the chat around them is the gallery's runtime conversation
 * fixture.
 */
function inventoryDrilldownScreens(): Screen[] {
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      (['read', 'older-host'] as const).map((state): Screen => {
        let cleanups: (() => Promise<void>)[] = [];
        const device = viewport === MOBILE ? 'mobile' : 'desktop';
        return {
          name: `inventory-drilldown-${state}-${theme}-${device}`,
          title: `Chat inventory drill-down — ${state}, ${theme} (${device})`,
          path: `/?dock=open&chat=${INVENTORY_CONVERSATION}`,
          viewport,
          expectedTheme: theme,
          beforeGoto: async (page) => {
            await clearDockGalleryStorage(page);
            await page.emulateMedia({ colorScheme: theme });
            await holdGalleryChatStream(page, INVENTORY_CONVERSATION);
            await seedActiveChatSession(page, {
              conversationId: INVENTORY_CONVERSATION,
              agentSlug: 'demo-agent',
              title: 'Inventory demo chat',
            });
            await mockRuntimeConversation(page, {
              id: INVENTORY_CONVERSATION,
              agentSlug: 'demo-agent',
              title: 'Inventory demo chat',
              provider: 'claude',
              model: 'test-model',
              canContinue: true,
              turns: () =>
                buildLongSessionTurns({
                  threadId: INVENTORY_CONVERSATION,
                  provider: 'claude',
                  turnCount: 1,
                  replyText: () => 'Inventory fixture answered.',
                }),
            });
            cleanups = [
              await withRoute(
                page,
                '**/api/orchestration/sessions/read-model',
                orchestrationSessionFixture({
                  threadId: INVENTORY_CONVERSATION,
                }),
              ),
              ...(await serveChatDetails(page)),
              // Details' Usage reads the execution group page beside Work. The
              // live server does not know this fixture chat and would answer
              // 404, which the client treats as lost authority over the whole
              // inventory; serve the fixture's own group, as the server would.
              await withRoute(
                page,
                `**/api/orchestration/sessions/${INVENTORY_CONVERSATION}/inventory/groups/**`,
                async (route) => {
                  if (route.request().method() !== 'GET')
                    return rejectUnexpectedFixtureRequest(route);
                  const id = new URL(route.request().url()).pathname
                    .split('/')
                    .at(-1);
                  const group = galleryInventory.inventory.groups.find(
                    (candidate) => candidate.id === id,
                  );
                  if (!group) return rejectUnexpectedFixtureRequest(route);
                  await route.fulfill({
                    json: {
                      success: true,
                      data: {
                        version: 'station.session-inventory/v1',
                        scope: galleryInventory.inventory.scope,
                        group,
                      },
                    },
                  });
                },
              ),
              await withRoute(
                page,
                `**/api/orchestration/sessions/${INVENTORY_CONVERSATION}/inputs/**`,
                inventoryRead(galleryInventory.input),
              ),
            ];
            // Both hosts serve the bounded transcript window the fixture
            // answers; only the newer one also serves exact input reads.
            cleanups.push(
              await withRoute(page, '**/.well-known/station/v1', (route) =>
                fulfillGalleryStationHandshake(
                  route,
                  true,
                  state === 'read' ? { sessionInventoryInputRead: true } : {},
                ),
              ),
            );
          },
          afterGoto: async (page) => {
            await expect(page.locator('html')).toHaveAttribute(
              'data-theme',
              theme,
            );
            // The chat behind the reader has read its transcript from the
            // fixture window, so its status is settled and the same every run.
            await expect(
              page.getByText('Inventory fixture answered.', { exact: true }),
            ).toBeVisible({ timeout: 20_000 });
            if (viewport === MOBILE) {
              const { chatActions, detailsRow } =
                phoneChatDetailsControls(page);
              await chatActions.click();
              await detailsRow.click();
            } else {
              await desktopChatDetailsTrigger(page).click();
            }
            const reader = await openChatDetailsInputs(page);
            await expectChatDetailsReady(reader);
            const toggle = reader.getByRole('button', {
              name: /^Authored message (View|Hide) details$/,
            });
            await toggle.click();
            await expect(toggle).toHaveAttribute('aria-expanded', 'true');
            const details = reader.getByRole('region', {
              name: 'Authored message details',
            });
            if (state === 'read')
              await expect(details.locator('pre')).toHaveText(
                galleryInventory.input.input.prompt,
              );
            else
              await expect(
                details.getByText("Details aren't available here"),
              ).toBeVisible();
            // Photograph the drill-down itself: on a phone it sits below the
            // reader's summary inside the reader's own scroller.
            await details.evaluate((element) =>
              element.scrollIntoView({ block: 'end' }),
            );
            await expect(
              details.getByRole('button', {
                name: 'Open chat',
                exact: true,
              }),
            ).toBeInViewport({ ratio: 1 });
            await expect(
              state === 'read'
                ? details.locator('pre')
                : details.getByText("Details aren't available here"),
            ).toBeInViewport({ ratio: 1 });
            // The drawer must have finished opening before the shot.
            await expect
              .poll(async () => (await reader.boundingBox())?.x ?? -1)
              .toBeGreaterThanOrEqual(0);
          },
          cleanup: async () => {
            await runCleanups(cleanups.splice(0));
          },
        };
      }),
    ),
  );
}

/**
 * #6791: chat Details on its first screen for three kinds of chat: a normal
 * chat, a delegated chat (its From line says where it came from) and
 * somebody else's chat, which this person can read but not continue. At 390
 * and 1440 in both themes, opened the way a person opens it: the header's
 * Details control on a computer, Chat actions › Details on a phone.
 */
function chatDetailsCasesScreens(): Screen[] {
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      (['normal', 'delegated', 'someone-else'] as const).map((kind): Screen => {
        let cleanups: (() => Promise<void>)[] = [];
        const device = viewport === MOBILE ? 'mobile' : 'desktop';
        return {
          name: `chat-details-${kind}-${theme}-${device}`,
          title: `Chat Details — ${kind}, ${theme} (${device})`,
          path: `/?dock=open&chat=${INVENTORY_CONVERSATION}`,
          viewport,
          expectedTheme: theme,
          beforeGoto: async (page) => {
            await clearDockGalleryStorage(page);
            await page.emulateMedia({ colorScheme: theme });
            await seedActiveChatSession(page, {
              conversationId: INVENTORY_CONVERSATION,
              agentSlug: 'demo-agent',
              title: 'Details demo chat',
            });
            await mockRuntimeConversation(page, {
              id: INVENTORY_CONVERSATION,
              agentSlug: 'demo-agent',
              title: 'Details demo chat',
              provider: 'claude',
              model: 'test-model',
              // Somebody else's chat: readable here, not continued here.
              canContinue: kind !== 'someone-else',
              turns: () =>
                buildLongSessionTurns({
                  threadId: INVENTORY_CONVERSATION,
                  provider: 'claude',
                  turnCount: 1,
                  replyText: () => 'Details fixture answered.',
                }),
            });
            cleanups = [
              await withRoute(
                page,
                '**/api/orchestration/sessions/read-model',
                orchestrationSessionFixture({
                  threadId: INVENTORY_CONVERSATION,
                  ...(kind === 'delegated'
                    ? {
                        inputOrigin: {
                          kind: 'delegation',
                          taskId: INVENTORY_CONVERSATION,
                        },
                      }
                    : {}),
                }),
              ),
              ...(await serveChatDetails(page)),
              await withRoute(page, '**/.well-known/station/v1', (route) =>
                fulfillGalleryStationHandshake(route, true, {}),
              ),
            ];
          },
          afterGoto: async (page) => {
            await expect(page.locator('html')).toHaveAttribute(
              'data-theme',
              theme,
            );
            await expect(
              page.getByText('Details fixture answered.', { exact: true }),
            ).toBeVisible({ timeout: 20_000 });
            if (viewport === MOBILE) {
              const { chatActions, detailsRow } =
                phoneChatDetailsControls(page);
              await chatActions.click();
              await detailsRow.click();
            } else {
              // Keep the similarly named chat row present when opening Details.
              await expect(
                page.getByTestId('inbox-row').getByRole('button', {
                  name: /^Details demo chat\b/,
                }),
              ).toBeVisible();
              await desktopChatDetailsTrigger(page).click();
            }
            const details = page.getByRole('dialog', {
              name: 'Details',
              exact: true,
            });
            await expectChatDetailsReady(details);
            for (const name of ['Setup', 'Usage', 'Work']) {
              await expect(
                details.getByRole('button', { name, exact: true }),
              ).toHaveAttribute('aria-expanded', 'false');
            }
            if (kind === 'delegated')
              await expect(
                details.getByText('Driven from a delegated task'),
              ).toBeVisible();
            // The sheet must have finished opening before the shot.
            await expect
              .poll(async () => (await details.boundingBox())?.y ?? -1)
              .toBeGreaterThanOrEqual(0);
          },
          cleanup: async () => {
            await runCleanups(cleanups.splice(0));
          },
        };
      }),
    ),
  );
}

function folderWriterScreens(): Screen[] {
  const project = {
    slug: 'harbor',
    name: 'Harbor',
    workingDirectory: '/repos/harbor',
  };
  const other = 'Timetable reviewer';
  const receipt = 'I checked the Friday departures.';
  const anonymous = 'Somebody else is working in this folder.';
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      (['anonymous', 'shared'] as const).map((state): Screen => {
        const device = viewport === MOBILE ? 'mobile' : 'desktop';
        const id = `chat-folder-writers-${state}-${theme}-${device}`;
        const shared = state === 'shared';
        const cleanups: (() => Promise<void>)[] = [];
        const notice = (page: Page) =>
          page
            .locator('#chat-dock .chat-input')
            .getByRole('status')
            .filter({ hasText: 'in this folder.' });
        const hooks = withGalleryProjectsList(
          [project],
          async (page) => {
            const dock = page.locator('#chat-dock');
            await expect(
              dock.getByText('I found the spring tide dates.', { exact: true }),
            ).toBeVisible();
            await expect(
              dock.getByRole('textbox', { name: 'Message', exact: true }),
            ).toBeEditable();
            const status = notice(page);
            await expect(status).toBeVisible();
            await expect(status).toBeInViewport({ ratio: 1 });
            if (!shared) {
              await expect(status).toHaveText(anonymous);
              await expect(
                status.locator('a, button, [role="link"], [role="button"]'),
              ).toHaveCount(0);
              return;
            }
            await expect(status).toHaveText(
              `${other} and 2 more are working in this folder.`,
            );
            for (const name of [other, '2 more']) {
              const action = status.getByRole('button', { name, exact: true });
              await action.click({ trial: true });
              if (viewport === MOBILE) {
                await expectTouchTarget(action, name);
                // A full-sized box can still have its lower half covered by text.
                expect(
                  await action.evaluate((button) => {
                    const { x, y, width, height } =
                      button.getBoundingClientRect();
                    return [2, height / 2, height - 2].every((offset) =>
                      button.contains(
                        document.elementFromPoint(x + width / 2, y + offset),
                      ),
                    );
                  }),
                  `${name} receives taps across its height`,
                ).toBe(true);
              }
            }
          },
          true,
          true,
        );
        return {
          ...hooks,
          name: id,
          title: `Folder writers — ${state}, ${theme} (${device})`,
          path: `/?dock=open&chat=${id}`,
          viewport,
          expectedTheme: theme,
          beforeGoto: async (page) => {
            await hooks.beforeGoto?.(page);
            await page.emulateMedia({ colorScheme: theme });
            const stream = await holdGalleryChatStream(page, id);
            cleanups.push(() => stream.dispose());
            const seed = await seedActiveChatSession(page, {
              conversationId: id,
              agentSlug: 'station',
              title: 'Spring tides',
              projectSlug: project.slug,
              projectName: project.name,
              urlScoped: true,
            });
            cleanups.push(() => seed.dispose());
            const peer = `${id}-review`;
            const session = (
              threadId: string,
              workspaceWriters: WorkspaceWriter[],
            ) => ({
              threadId,
              projectSlug: project.slug,
              cwd: project.workingDirectory,
              status: 'running' as const,
              lifecycleState: 'running' as const,
              hasActiveTurn: true,
              eventCount: 3,
              workspaceWriters,
            });
            const writers: WorkspaceWriter[] = [{ kind: 'anonymous' }];
            if (shared) {
              writers.push(
                { kind: 'chat', name: other, id: peer },
                {
                  kind: 'task',
                  name: 'Editor',
                  id: 'review-tides',
                  waitingFor: 'approval',
                },
              );
            }
            const sessions: [GallerySession, ...GallerySession[]] = [
              session(id, writers),
            ];
            if (shared) {
              sessions.push(
                session(peer, [{ kind: 'chat', name: 'Tide planner', id }]),
              );
            }
            for (const { threadId } of sessions) {
              const source = threadId === id;
              const turns = buildLongSessionTurns({
                threadId,
                provider: 'claude',
                turnCount: 2,
                promptText: (index) =>
                  index ? 'Update the sailing notes.' : 'Check the timetable.',
                replyText: () =>
                  source ? 'I found the spring tide dates.' : receipt,
              });
              // Leave the second turn running in the transcript and the read model.
              turns[1].pop();
              await mockRuntimeConversation(page, {
                id: threadId,
                agentSlug: 'station',
                title: source ? 'Spring tides' : 'Friday departures',
                provider: 'claude',
                model: 'gallery-model',
                projectSlug: project.slug,
                canContinue: true,
                turns: () => turns,
                messageCount: turns.flat().length,
                cleanups,
              });
            }
            cleanups.push(
              await withRoute(
                page,
                '**/api/orchestration/sessions/read-model',
                orchestrationSessionFixture(...sessions),
              ),
            );
          },
          afterAudit: shared
            ? async (page) => {
                const status = notice(page);
                const more = status.getByRole('button', {
                  name: '2 more',
                  exact: true,
                });
                // On phones the chat itself owns the previous history entry.
                const reader = await galleryDialogMarker(page);
                await more.press('Enter');
                const dialog = page.getByRole('dialog', {
                  name: 'Working in this folder',
                  exact: true,
                });
                await expect(dialog).toBeVisible();
                const rows = dialog.locator('p');
                await expect(rows).toHaveText([
                  anonymous,
                  `${other} is also working in this folder.`,
                  'Editor is waiting for approval in this folder.',
                ]);
                await expect(
                  rows
                    .filter({ hasText: anonymous })
                    .locator('a, button, [role="link"], [role="button"]'),
                ).toHaveCount(0);
                await dialog
                  .getByRole('button', { name: 'Editor', exact: true })
                  .click({ trial: true });
                await page.keyboard.press('Escape');
                await expect(dialog).toBeHidden();
                await expect(more).toBeFocused();
                await expect.poll(() => galleryDialogMarker(page)).toBe(reader);
                await status
                  .getByRole('button', { name: other, exact: true })
                  .click();
                await expect(page).toHaveURL(
                  (url) => url.searchParams.get('chat') === `${id}-review`,
                );
                await expect(
                  page
                    .locator('#chat-dock')
                    .getByText(receipt, { exact: true }),
                ).toBeVisible();
                await expect(notice(page)).toHaveText(
                  'Tide planner is also working in this folder.',
                );
              }
            : undefined,
          cleanup: async () => {
            await runCleanups([
              ...cleanups.splice(0).reverse(),
              async () => hooks.cleanup?.(),
            ]);
          },
        };
      }),
    ),
  );
}

/**
 * The list of waiting messages: one that was not sent, with what its person can
 * do, above two that go by themselves; and only waiting ones. At 390 and 1440
 * in both themes, opened from the message box.
 */
function waitingMessagesScreens(): Screen[] {
  const at = '2026-12-27T10:00:00.000Z';
  const entry = (
    clientTurnId: string,
    message: string,
    more: Record<string, unknown>,
  ) => ({
    conversationId: INVENTORY_CONVERSATION,
    clientTurnId,
    kind: 'follow-up',
    state: 'queued',
    message,
    ownedByCaller: true,
    createdAt: at,
    updatedAt: at,
    ...more,
  });
  const waiting = [
    entry('waits-1', 'Mark the days with a spring tide.', { position: 1 }),
    entry('waits-2', 'Write a short note for the Friday crew.', {
      position: 2,
    }),
  ];
  const unsent = entry(
    'unsent',
    'If high water moves past seven, keep the first sailing as it is and move the second one back by half an hour.',
    {
      state: 'refused',
      canResend: true,
      reasonCode: 'start_retry_limit',
      reason: 'Station couldn’t start the reply.',
    },
  );
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      (['unsent', 'waiting'] as const).map((kind): Screen => {
        let cleanups: (() => Promise<void>)[] = [];
        const device = viewport === MOBILE ? 'mobile' : 'desktop';
        return {
          name: `chat-waiting-messages-${kind}-${theme}-${device}`,
          title: `Waiting messages — ${kind}, ${theme} (${device})`,
          path: `/?dock=open&chat=${INVENTORY_CONVERSATION}`,
          viewport,
          expectedTheme: theme,
          beforeGoto: async (page) => {
            await clearDockGalleryStorage(page);
            await page.emulateMedia({ colorScheme: theme });
            await seedActiveChatSession(page, {
              conversationId: INVENTORY_CONVERSATION,
              agentSlug: 'demo-agent',
              title: 'Ferry times',
            });
            await mockRuntimeConversation(page, {
              id: INVENTORY_CONVERSATION,
              agentSlug: 'demo-agent',
              title: 'Ferry times',
              provider: 'claude',
              model: 'test-model',
              canContinue: true,
              turns: () =>
                buildLongSessionTurns({
                  threadId: INVENTORY_CONVERSATION,
                  provider: 'claude',
                  turnCount: 1,
                  replyText: () => 'High water is at 18:40.',
                }),
            });
            cleanups = [
              await withRoute(
                page,
                '**/api/orchestration/sessions/read-model',
                orchestrationSessionFixture({
                  threadId: INVENTORY_CONVERSATION,
                }),
              ),
              await withRoute(
                page,
                `**/api/orchestration/conversations/${INVENTORY_CONVERSATION}/inbox`,
                (route) =>
                  route.request().method() === 'GET'
                    ? route.fulfill({
                        json: {
                          success: true,
                          data: {
                            queueControls: true,
                            entries:
                              kind === 'unsent'
                                ? [unsent, ...waiting]
                                : waiting,
                          },
                        },
                      })
                    : rejectUnexpectedFixtureRequest(route),
              ),
            ];
          },
          afterGoto: async (page) => {
            await expect(page.locator('html')).toHaveAttribute(
              'data-theme',
              theme,
            );
            await expect(
              page.getByText('High water is at 18:40.', { exact: true }),
            ).toBeVisible({ timeout: 20_000 });
            await page
              .getByRole('button', {
                name:
                  kind === 'unsent'
                    ? '3 messages · 1 not sent, 2 waiting'
                    : 'Waiting · 2',
              })
              .click();
            const list = page.getByRole('dialog', { name: 'Waiting messages' });
            await expect(
              list.getByText('Mark the days with a spring tide.'),
            ).toBeVisible();
            if (kind === 'waiting') {
              for (const name of ['Send now', 'Discard']) {
                await expect(
                  list.getByRole('button', { name, exact: true }),
                ).toHaveCount(0);
              }
              return;
            }
            const actions = list
              .getByRole('group', {
                name: 'Message actions',
                exact: true,
              })
              .filter({
                has: page.getByRole('button', {
                  name: 'Send now',
                  exact: true,
                }),
              });
            for (const name of [
              'Send now',
              'Continue in a new chat',
              'More message actions',
            ]) {
              const action = actions.getByRole('button', { name, exact: true });
              await expect(action).toBeVisible();
              if (viewport === MOBILE) await expectTouchTarget(action, name);
            }
            await actions
              .getByRole('button', {
                name: 'More message actions',
                exact: true,
              })
              .click();
            const discard = page.getByRole('menuitem', {
              name: 'Discard',
              exact: true,
            });
            await expect(discard).toBeVisible();
            if (viewport === MOBILE)
              await expectTouchTarget(discard, 'Discard');
            await discard.press('Escape');
            await expect(discard).toBeHidden();
            await expect(actions).toBeVisible();
          },
          cleanup: async () => {
            await runCleanups(cleanups.splice(0));
          },
        };
      }),
    ),
  );
}

/**
 * Browsers have no native relay profiles. Mount the real confirmation component
 * beside BrowserRelayRoutes on the Computers page, with its shipped styles.
 * The two native reads belong to this isolated bundle and never write a key.
 */
function stationKeyScreens(): Screen[] {
  const keyId = 'sha256:gallery-station-key';
  const script = '/__gallery__/station-key.js';
  let bundle: string | undefined;
  async function source() {
    if (bundle) return bundle;
    const { build } = await import('esbuild');
    const result = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
          import { createRoot } from 'react-dom/client';
          import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
          import { PageRow } from './src-ui/src/components/PageRow';
          import { nativeRelayKeyApproval } from './src-ui/src/platform/native/relayKeyApproval';
          import { RelayRouteKeyApproval } from './src-ui/src/views/connections-hub/RelayRouteKeyApproval';

          const route = {
            profileName: 'Studio', brokerOrigin: 'https://relay.example',
            stationId: 'studio', enrollmentId: 'gallery-enrollment',
          };
          nativeRelayKeyApproval.status = async () => ({
            ...route, status: 'approved', keyId: ${JSON.stringify(keyId)},
            generation: 1, trustRevision: 1,
          });
          nativeRelayKeyApproval.pending = async () => null;
          const host = document.createElement('section');
          host.className = 'relay-route-profiles native-relay-setup';
          host.setAttribute('aria-label', 'Saved broker routes');
          document.querySelector('[aria-label="Browser broker routes"]').before(host);
          createRoot(host).render(
            <QueryClientProvider client={new QueryClient()}>
              <h2 className="relay-route-profiles__heading">Your Stations</h2>
              <PageRow className="connections-computers__row" label={route.profileName}>
                <RelayRouteKeyApproval {...route} />
              </PageRow>
            </QueryClientProvider>
          );
        `,
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
      loader: { '.css': 'empty' },
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    bundle = result.outputFiles[0].text;
    return bundle;
  }
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).map((theme): Screen => {
      const device = viewport === MOBILE ? 'mobile' : 'desktop';
      return {
        name: `station-key-revoke-${theme}-${device}`,
        title: `Revoke Station key trust, disabled (${theme}, ${device})`,
        path: '/connections/computers',
        viewport,
        expectedTheme: theme,
        async afterGoto(page) {
          await applyScreenTheme(page, theme);
          await expect(
            page.getByRole('region', { name: 'Browser broker routes' }),
          ).toBeAttached();
          const body = await source();
          const release = await withRoute(page, script, (route) =>
            route.fulfill({ contentType: 'application/javascript', body }),
          );
          try {
            await page.addScriptTag({ url: script });
          } finally {
            await release();
          }
          const trust = page.getByRole('region', {
            name: 'Station signing-key trust',
          });
          await trust
            .getByText('Confirmation details', { exact: true })
            .click();
          const form = trust.getByRole('region', {
            name: 'Remove Station confirmation',
          });
          const button = form.getByRole('button', {
            name: 'Revoke Station key trust',
          });
          await expect(form.getByRole('textbox')).toHaveValue('');
          await expect(button).toBeDisabled();
          await button.scrollIntoViewIfNeeded();
          await expect(button).toBeInViewport({ ratio: 1 });
          // Detect the old white-on-white override before disabled opacity.
          expect(await contrastRatio(button)).toBeGreaterThanOrEqual(4.5);
        },
        async afterAudit(page) {
          const form = page.getByRole('region', {
            name: 'Remove Station confirmation',
          });
          await form.getByRole('textbox').fill(keyId);
          await expect(
            form.getByRole('button', { name: 'Revoke Station key trust' }),
          ).toBeEnabled();
        },
      };
    }),
  );
}

/**
 * The Station menu with a desktop's worth of saved Stations: the active one,
 * two that answer and two whose connections are refused, at 390 and 1440 in
 * both themes. Every extra Station is routed here. The menu calls a Station
 * Online only when its public handshake answers as a Station, so the two that
 * answer serve the gallery's handshake on that path; an empty 200 there reads
 * as "Needs access". (Playwright adds the CORS headers a cross-origin read
 * needs to a fulfilled response that has none.) Extra profiles join the
 * gallery's own seed only on this screen's URL, and only once, since init
 * scripts outlive the screen.
 */
function stationSwitcherScreens(): Screen[] {
  const online = 'https://online.gallery.test';
  const offline = 'https://offline.gallery.test';
  const shots = [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).map((theme) => ({ viewport, theme })),
  );
  return shots.map(({ viewport, theme }): Screen => {
    const device = viewport === MOBILE ? 'mobile' : 'desktop';
    const name = `station-switcher-${theme}-${device}`;
    let cleanups: (() => Promise<void>)[] = [];
    return {
      name,
      title: `Station menu, ${theme} (${device})`,
      path: '/?gallery=station-switcher',
      viewport,
      expectedTheme: theme,
      beforeGoto: async (page) => {
        const answer = (route: Route) =>
          new URL(route.request().url()).pathname ===
          PUBLIC_STATION_HANDSHAKE_PATH
            ? fulfillGalleryStationHandshake(route)
            : route.fulfill({ status: 200 });
        const refuse = (route: Route) => route.abort('connectionrefused');
        await page.route(`${online}/**`, answer);
        await page.route(`${offline}/**`, refuse);
        cleanups = [
          () => page.unroute(`${online}/**`, answer),
          () => page.unroute(`${offline}/**`, refuse),
        ];
        await page.addInitScript(
          ({ activeId, stations }) => {
            if (
              new URLSearchParams(location.search).get('gallery') !==
              'station-switcher'
            )
              return;
            const key = 'station-connect-connections';
            const ids = new Set(stations.map(([id]) => id));
            const saved = JSON.parse(localStorage.getItem(key) ?? '[]').filter(
              (connection: { id: string }) => !ids.has(connection.id),
            );
            const template = saved.find(
              (connection: { id: string }) => connection.id === activeId,
            );
            localStorage.setItem(
              key,
              JSON.stringify([
                ...saved,
                ...stations.map(([id, name, url]) => ({
                  ...template,
                  id,
                  name,
                  url,
                  environmentId: null,
                  credentialRef: { ...template.credentialRef, id },
                  lastSuccessAt: undefined,
                })),
              ]),
            );
            localStorage.setItem(
              'station.switcher.recent',
              JSON.stringify([activeId, 'media', 'build']),
            );
          },
          {
            activeId: GALLERY_CONNECTION_ID,
            stations: [
              ['build', 'Build box', `${online}/build`],
              ['media', 'Media server', online],
              ['laptop', 'Laptop', offline],
              ['dev', 'Old dev instance', `${offline}/dev`],
            ],
          },
        );
      },
      afterGoto: async (page) => {
        await applyScreenTheme(page, theme);
        await page.getByTestId('app-toolbar-connection').click();
        const menu = page.getByRole('menu', { name: 'Choose Station' });
        await expect(
          page.getByRole('searchbox', { name: 'Find a Station' }),
        ).toBeFocused();
        // One state word per row, no health sentence, and no Forget: that
        // moved to the Station page.
        await expect(
          menu.getByRole('menuitem', { name: 'Media server, Online' }),
        ).toBeVisible();
        await expect(
          menu.getByRole('menuitem', { name: 'Laptop, Unreachable' }),
        ).toBeVisible();
        await expect(
          menu.getByRole('menuitem', { name: /^Forget/ }),
        ).toHaveCount(0);
        await expect(
          menu.getByRole('menuitem', { name: 'Manage Station' }),
        ).toBeVisible();
        // A Station that would fail if chosen is drawn greyed out, apart from
        // a row that can be chosen.
        const rowColour = (name: RegExp) =>
          menu
            .getByRole('menuitem', { name })
            .evaluate((row) => getComputedStyle(row).color);
        expect(await rowColour(/^Laptop, Unreachable/)).not.toBe(
          await rowColour(/^Media server, Online/),
        );
      },
      cleanup: async () => {
        await runCleanups(cleanups.splice(0));
      },
    };
  });
}

/**
 * #5066: a Task's pull request watch on its Overview, and the Project's
 * Pull requests setting. The Task and Project are real. The kept pull request
 * facts and watch read represent the same three pull requests and two refusals.
 */
function pullRequestWatchScreens(): Screen[] {
  const observedAt = '2026-11-17T09:12:00.000Z';
  const identity = (ref: string) => ({
    provider: 'github',
    host: 'github.com',
    repository: { owner: 'acme', name: 'widgets' },
    ref,
  });
  const pullRequests = [
    {
      identity: identity('42'),
      url: 'https://github.com/acme/widgets/pull/42',
      watch: {
        state: 'ready',
        headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
        at: '2026-11-17T09:12:00.000Z',
      },
      fixAttempts: 1,
      maxFixAttempts: 3,
    },
    {
      identity: identity('57'),
      url: 'https://github.com/acme/widgets/pull/57',
      watch: {
        state: 'budget-spent',
        failing: ['ci / unit-tests', 'ci / lint'],
        headSha: 'b2c3d4e5f60718293a4b5c6d7e8f901234567890',
      },
      fixAttempts: 3,
      maxFixAttempts: 3,
    },
    {
      identity: identity('63'),
      url: 'https://github.com/acme/widgets/pull/63',
      watch: {
        state: 'review-needed',
        headSha: 'c3d4e5f60718293a4b5c6d7e8f90123456789012',
        detail: 'Required findings were dismissed. Choose Review again.',
      },
      fixAttempts: 1,
      maxFixAttempts: 3,
    },
  ] satisfies TaskPullRequestWatchView['pullRequests'];
  const pullRequestFacts = pullRequests.map(({ identity, url, watch }) => {
    const failing = watch.state === 'budget-spent';
    return {
      ...identity,
      url,
      observedAt,
      status: {
        state: 'current',
        pullRequestState: 'OPEN',
        mergeability: 'mergeable',
        checks: failing ? 'failing' : 'passing',
        readiness: failing ? 'checks-not-passing' : 'clean',
        headSha: watch.headSha,
      },
      ...(watch.state === 'review-needed' && {
        feedback: {
          state: 'review-needed',
          reviewEachHead: true,
          headSha: watch.headSha,
        },
      }),
    } satisfies TaskPullRequestFact;
  });

  return (['dark', 'light'] as const).flatMap((theme) =>
    [DESKTOP, MOBILE].flatMap((viewport): Screen[] => {
      const form = viewport.width === DESKTOP.width ? 'desktop' : 'mobile';
      const preview = (page: Page) => {
        const request = createAuthenticatedE2ERequest(page.request);
        let previous: boolean | undefined;
        return {
          request,
          async enable() {
            const previews = await request.get(
              `${resolveE2EApiBase()}/api/feature-previews`,
            );
            expect(previews.ok()).toBe(true);
            const entry = (await previews.json()).data.find(
              (item: { id: string }) =>
                item.id === 'pull-request-agent-feedback',
            );
            expect(entry).toBeDefined();
            previous = entry.enabled;
            const enabled = await request.put(
              `${resolveE2EApiBase()}/api/feature-previews/pull-request-agent-feedback`,
              { data: { enabled: true } },
            );
            expect(enabled.ok()).toBe(true);
          },
          async restore() {
            if (previous === undefined) return;
            const restored = await request.put(
              `${resolveE2EApiBase()}/api/feature-previews/pull-request-agent-feedback`,
              { data: { enabled: previous } },
            );
            expect(restored.ok()).toBe(true);
          },
        };
      };

      const taskSlug = `gallery-pr-watch-${theme}-${viewport.width}`;
      let taskFixture: ReturnType<typeof preview> | undefined;
      let taskProject = false;
      let restoreTaskFacts: (() => Promise<void>) | undefined;
      let restoreTaskWatch: (() => Promise<void>) | undefined;
      let restoreHandshake: (() => Promise<void>) | undefined;
      const watchRoute = (route: Route, taskId: string) => {
        if (route.request().method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        return route.fulfill({
          json: {
            success: true,
            data: {
              taskId,
              watching: true,
              source: 'project',
              mode: 'project',
              projectEnabled: true,
              maxFixAttempts: 3,
              available: true,
              pullRequests,
              refusals: [
                {
                  id: 'refusal-2',
                  at: '2026-11-17T09:05:00.000Z',
                  kind: 'force-push',
                  outcome: 'refused',
                  toolName: 'Bash',
                  detail: 'git push --force-with-lease origin topic',
                },
                {
                  id: 'refusal-1',
                  at: '2026-11-17T08:40:00.000Z',
                  kind: 'arm-auto-merge',
                  outcome: 'refused',
                  toolName: 'Bash',
                  detail: 'gh pr merge 42 --auto --squash',
                },
              ],
            } satisfies TaskPullRequestWatchView,
          },
        });
      };
      const taskScreen: Screen = {
        name: `task-pr-watch-${theme}-${form}`,
        title: `Task pull request watch — ${theme}, ${viewport.width}px`,
        path: '/',
        viewport,
        captureTheme: theme,
        async beforeGoto(page) {
          taskFixture = preview(page);
          await taskFixture.enable();
          const project = await taskFixture.request.post(
            `${resolveE2EApiBase()}/api/projects`,
            { data: { name: taskSlug, slug: taskSlug } },
          );
          expect(project.ok()).toBe(true);
          taskProject = true;
          const task = await taskFixture.request.post(
            `${resolveE2EApiBase()}/api/tasks`,
            {
              data: {
                projectId: taskSlug,
                title: 'Fix the login redirect on Safari',
                createdBy: 'user',
              },
            },
          );
          expect(task.ok()).toBe(true);
          const {
            data: created,
          }: { data: Pick<TaskRecord, 'id' | 'createdAt'> } = await task.json();
          const taskPath = `/tasks/${encodeURIComponent(created.id)}`;
          taskScreen.path = `${taskPath}?taskView=overview`;
          // The gallery's global handshake names no capability; the panel
          // shows only on a host that serves pull request feedback.
          restoreHandshake = await withRoute(
            page,
            '**/.well-known/station/v1',
            (route) =>
              fulfillGalleryStationHandshake(route, false, {
                pullRequestFeedback: true,
              }),
          );
          restoreTaskFacts = await withRoute(
            page,
            '**/api/tasks/pull-request-facts?*',
            (route) => {
              const { searchParams } = new URL(route.request().url());
              if (
                searchParams.get('projectId') !== taskSlug ||
                searchParams.get('taskId') !== created.id
              ) {
                return route.fallback();
              }
              if (route.request().method() !== 'GET')
                return rejectUnexpectedFixtureRequest(route);
              return route.fulfill({
                json: {
                  success: true,
                  data: {
                    observedAt,
                    tasks: {
                      [created.id]: {
                        taskCreatedAt: created.createdAt,
                        pullRequests: pullRequestFacts,
                      },
                    },
                  } satisfies TaskPullRequestFactsProjection,
                },
              });
            },
          );
          restoreTaskWatch = await withRoute(
            page,
            `**/api${taskPath}/pull-request-watch`,
            (route) => watchRoute(route, created.id),
          );
        },
        async afterGoto(page) {
          const panel = page.getByRole('region', {
            name: 'Pull request watch',
          });
          await expect(panel).toBeVisible();
          await expect(panel.getByText('Ready for you')).toBeVisible();
          await expect(panel.getByText('Waiting for review')).toBeVisible();
          await expect(
            panel.getByText('Still failing: ci / unit-tests, ci / lint'),
          ).toBeVisible();
          await expect(
            panel.getByRole('button', { name: 'Stop watching' }),
          ).toBeVisible();
          await panel
            .getByRole('button', { name: 'Refused actions · 2' })
            .click();
          await expect(panel.getByText('Arm auto-merge')).toBeVisible();
          await panel.scrollIntoViewIfNeeded();
        },
        async cleanup() {
          await runCleanups([
            async () => restoreTaskWatch?.(),
            async () => restoreTaskFacts?.(),
            async () => restoreHandshake?.(),
            async () => {
              if (!taskProject) return;
              const deleted = await taskFixture!.request.delete(
                `${resolveE2EApiBase()}/api/projects/${taskSlug}`,
              );
              expect(deleted.ok()).toBe(true);
            },
            async () => taskFixture?.restore(),
          ]);
        },
      };

      const projectSlug = `gallery-pr-setting-${theme}-${viewport.width}`;
      let projectFixture: ReturnType<typeof preview> | undefined;
      let projectCreated = false;
      let previousHeadReview = false;
      const projectScreen: Screen = {
        name: `project-pull-requests-${theme}-${form}`,
        title: `Project pull request setting — ${theme}, ${viewport.width}px`,
        path: `/projects/${projectSlug}/edit?section=pull-requests`,
        viewport,
        captureTheme: theme,
        async beforeGoto(page) {
          projectFixture = preview(page);
          await projectFixture.enable();
          const flags = await projectFixture.request.get(
            `${resolveE2EApiBase()}/api/feature-previews`,
          );
          previousHeadReview = (await flags.json()).data.find(
            (entry: { id: string }) => entry.id === 'pull-request-head-review',
          ).enabled;
          expect(
            (
              await projectFixture.request.put(
                `${resolveE2EApiBase()}/api/feature-previews/pull-request-head-review`,
                { data: { enabled: true } },
              )
            ).ok(),
          ).toBe(true);
          // Repository discovery requires one unambiguous forge identity.
          // A contributor's checkout can have no remote or several unrelated ones.
          const workingDirectory = test.info().outputPath(projectSlug);
          mkdirSync(workingDirectory, { recursive: true });
          const gitOptions = {
            cwd: workingDirectory,
            windowsHide: true,
            timeout: 5000,
          };
          execFileSyncBounded('git', ['init', '-q', '-b', 'main'], gitOptions);
          execFileSyncBounded(
            'git',
            [
              'config',
              '--local',
              'remote.origin.url',
              'https://github.com/acme/widgets.git',
            ],
            gitOptions,
          );
          const project = await projectFixture.request.post(
            `${resolveE2EApiBase()}/api/projects`,
            {
              data: {
                name: projectSlug,
                slug: projectSlug,
                workingDirectory,
              },
            },
          );
          expect(project.ok()).toBe(true);
          projectCreated = true;
          const set = await projectFixture.request.put(
            `${resolveE2EApiBase()}/api/projects/${projectSlug}/pull-request-watch`,
            { data: { enabled: true, maxFixAttempts: 3 } },
          );
          expect(set.ok()).toBe(true);
          const defaults = await projectFixture.request.put(
            `${resolveE2EApiBase()}/api/pull-request-feedback/projects/${projectSlug}/defaults`,
            {
              data: {
                settings: {
                  fixFailingChecks: true,
                  addressReviewComments: true,
                  reviewEachHead: true,
                },
              },
            },
          );
          expect(defaults.ok(), await defaults.text()).toBe(true);
        },
        async afterGoto(page) {
          const toggle = page.getByRole('switch', {
            name: 'Watch Task pull requests',
          });
          await expect(toggle).toBeVisible();
          await expect(toggle).toBeEnabled();
          await expect(toggle).toBeChecked();
          await expect(
            page.getByRole('combobox', { name: 'Fix attempts' }),
          ).toHaveValue('3');
          await expect(
            page.getByRole('heading', { name: 'Other Task pull requests' }),
          ).toBeVisible();
          const groupHeading = page.getByRole('heading', {
            name: 'Other Task pull requests',
          });
          const headingBox = await groupHeading.boundingBox();
          expect(headingBox).not.toBeNull();
          const rowBottom = await page
            .getByRole('combobox', { name: 'Fix attempts' })
            .evaluate(
              (element) =>
                element.closest('.page-row')!.getBoundingClientRect().bottom,
            );
          expect(headingBox!.y - rowBottom).toBeGreaterThanOrEqual(16);
          await expect(
            page.getByRole('switch', { name: 'Review each new head' }),
          ).toBeChecked();
          await expect(
            page.getByRole('link', { name: 'Agent feedback', exact: true }),
          ).toHaveCount(0);
        },
        async cleanup() {
          try {
            if (projectCreated) {
              const deleted = await projectFixture!.request.delete(
                `${resolveE2EApiBase()}/api/projects/${projectSlug}`,
              );
              expect(deleted.ok()).toBe(true);
            }
          } finally {
            expect(
              (
                await projectFixture!.request.put(
                  `${resolveE2EApiBase()}/api/feature-previews/pull-request-head-review`,
                  { data: { enabled: previousHeadReview } },
                )
              ).ok(),
            ).toBe(true);
            await projectFixture?.restore();
          }
        },
      };
      const noRepositorySlug = `gallery-pr-no-repo-${theme}-${viewport.width}`;
      let noRepositoryFixture: ReturnType<typeof preview> | undefined;
      let noRepositoryCreated = false;
      const noRepositoryScreen: Screen = {
        name: `project-pull-requests-no-repository-${theme}-${form}`,
        title: `Project pull requests setup — ${theme}, ${viewport.width}px`,
        path: `/projects/${noRepositorySlug}/edit?section=pull-requests`,
        viewport,
        captureTheme: theme,
        async beforeGoto(page) {
          noRepositoryFixture = preview(page);
          await noRepositoryFixture.enable();
          const created = await noRepositoryFixture.request.post(
            `${resolveE2EApiBase()}/api/projects`,
            { data: { name: 'Design notes', slug: noRepositorySlug } },
          );
          expect(created.ok(), await created.text()).toBe(true);
          noRepositoryCreated = true;
        },
        async afterGoto(page) {
          await expect(
            page.getByText('This folder has no Git repository', {
              exact: true,
            }),
          ).toBeVisible();
          await expect(
            page.getByRole('button', { name: 'Choose a folder' }),
          ).toBeVisible();
          await expect(
            page.getByRole('switch', { name: 'Watch Task pull requests' }),
          ).toHaveCount(0);
          await expect(
            page.getByRole('button', { name: 'Save', exact: true }),
          ).toHaveCount(0);
        },
        async cleanup() {
          try {
            if (noRepositoryCreated)
              expect(
                (
                  await noRepositoryFixture!.request.delete(
                    `${resolveE2EApiBase()}/api/projects/${noRepositorySlug}`,
                  )
                ).ok(),
              ).toBe(true);
          } finally {
            await noRepositoryFixture?.restore();
          }
        },
      };
      return [taskScreen, projectScreen, noRepositoryScreen];
    }),
  );
}

function taskBenchmarkScreens(enabled = true, replay = false): Screen[] {
  return (['dark', 'light'] as const).flatMap((theme) =>
    [DESKTOP, MOBILE].map((viewport): Screen => {
      const form = viewport.width === DESKTOP.width ? 'desktop' : 'mobile';
      const variant = replay
        ? `replay-${theme}`
        : enabled
          ? theme
          : `off-${theme}`;
      const slug = `gallery-benchmark-${variant}-${form}`;
      const api = resolveE2EApiBase();
      const previewUrl = `${api}/api/feature-previews/open-factory-benchmarks`;
      let request: ReturnType<typeof createAuthenticatedE2ERequest>;
      let previous: boolean | undefined;
      const replayUrl = `${api}/api/feature-previews/open-factory-benchmark-runs`;
      let priorReplay: boolean | undefined;
      let removeEngines: (() => Promise<void>) | undefined;
      let projectCreated = false;
      const screen: Screen = {
        name: `task-benchmark-${variant}-${form}`,
        title: `Task benchmark case — ${variant}, ${viewport.width}px`,
        path: '/',
        viewport,
        captureTheme: theme,
        async beforeGoto(page) {
          request = createAuthenticatedE2ERequest(page.request);
          const previews = await request.get(`${api}/api/feature-previews`);
          expect(previews.ok()).toBe(true);
          const all = (await previews.json()).data;
          const entry = all.find(
            (item: { id: string }) => item.id === 'open-factory-benchmarks',
          );
          expect(entry).toBeDefined();
          previous = entry.enabled;
          const runEntry = all.find(
            (item: { id: string }) => item.id === 'open-factory-benchmark-runs',
          );
          expect(runEntry).toBeDefined();
          priorReplay = runEntry.enabled;
          expect(
            (await request.put(replayUrl, { data: { enabled: replay } })).ok(),
          ).toBe(true);
          expect(
            (await request.put(previewUrl, { data: { enabled } })).ok(),
          ).toBe(true);
          const project = await request.post(`${api}/api/projects`, {
            data: { name: slug, slug },
          });
          expect(project.ok()).toBe(true);
          projectCreated = true;
          const task = await request.post(`${api}/api/tasks`, {
            data: {
              projectId: slug,
              title: 'Prevent duplicate charges',
              description:
                'Make checkout retries safe after a connection drops.',
              createdBy: 'user',
            },
          });
          expect(task.ok()).toBe(true);
          const id = encodeURIComponent((await task.json()).data.id);
          for (const status of ['in_progress', 'done']) {
            const updated = await request.patch(
              `${api}/api/tasks/${id}/status`,
              { data: { status } },
            );
            expect(updated.ok()).toBe(true);
          }
          if (replay) {
            // Only engine discovery is synthetic. Never launch a provider.
            const data: TaskBenchmarkReplayEnginesView = {
              engines: ['claude', 'codex'].map((engine) => ({
                engine,
                models: [
                  { id: `${engine}-fixture`, name: `${engine} example` },
                ],
              })),
            };
            removeEngines = await withRoute(
              page,
              `**/api/tasks/${id}/benchmark/open-factory/replay/engines?*`,
              (route) => route.fulfill({ json: { success: true, data } }),
            );
          }
          screen.path = `/tasks/${id}?taskView=plan`;
        },
        async afterGoto(page) {
          const panel = page.getByRole('region', { name: 'Benchmark case' });
          await expect(
            page.getByRole('tabpanel', { name: 'Plan' }),
          ).toBeVisible();
          if (!enabled) {
            await expect(panel).toHaveCount(0);
            return;
          }
          await panel
            .getByRole('button', { name: 'Create benchmark case' })
            .click();
          if (form === 'mobile') {
            const disclosures = panel.locator('summary');
            await expect(disclosures).toHaveCount(3);
            for (const disclosure of await disclosures.all()) {
              await expect(disclosure).toBeVisible();
              expect(
                (await disclosure.boundingBox())!.height,
              ).toBeGreaterThanOrEqual(44);
            }
          }
          const criteria = panel.getByLabel(/Success criteria/);
          await expect(criteria).toBeEmpty();
          await criteria.fill('Retrying a payment creates exactly one charge.');
          await panel.getByRole('button', { name: 'Preview files' }).click();
          const preview = panel.getByTestId('task-benchmark-preview');
          await expect(
            preview.getByText(/can’t be replayed reproducibly/),
          ).toBeVisible();
          const setup = panel.getByTestId('task-benchmark-replay');
          if (replay) {
            await setup.getByRole('button', { name: 'Set up a run' }).click();
            await expect(
              setup.getByTestId('task-benchmark-replay-arm'),
            ).toHaveCount(2);
            await expect(setup.getByLabel('Approvals').first()).toHaveValue(
              'ask',
            );
            await expect(
              setup.getByRole('button', { name: 'Review plan' }),
            ).toBeEnabled();
            await expect(
              setup.getByRole('button', { name: /Start .* runs/ }),
            ).toHaveCount(0);
            await setup.evaluate((element) =>
              element.scrollIntoView({ block: 'start' }),
            );
            expect(
              await setup.evaluate(
                (element) => element.scrollWidth <= element.clientWidth + 1,
              ),
            ).toBe(true);
            return;
          }
          await expect(setup).toHaveCount(0);
          const files = [];
          for (const name of ['suite.yaml', 'prevent-duplicate-charges.yaml']) {
            // Bound both the browser event and the write to disk. A stalled
            // download should identify this file and leave time for cleanup.
            const buffer = await test.step(
              `Download ${name}`,
              async () => {
                const [file] = await Promise.all([
                  page.waitForEvent('download', { timeout: 10_000 }),
                  preview
                    .getByRole('button', { name: `Download ${name}` })
                    .click(),
                ]);
                expect(file.suggestedFilename()).toBe(name);
                return readFileSync(await file.path());
              },
              { timeout: 15_000 },
            );
            expect(buffer.toString()).toBe(
              await preview
                .locator('figure')
                .filter({ hasText: name })
                .locator('pre')
                .textContent(),
            );
            files.push({ name, mimeType: 'application/yaml', buffer });
          }
          await panel.getByText('Check benchmark files').click();
          const upload = panel.getByLabel('Benchmark files', { exact: true });
          if (form === 'mobile') {
            await expect(upload).toBeVisible();
            expect((await upload.boundingBox())!.height).toBeGreaterThanOrEqual(
              44,
            );
          }
          await upload.setInputFiles(files);
          const result = panel.getByTestId('task-benchmark-inspection');
          await expect(result.getByText('Readable')).toBeVisible();
          await expect(
            result.getByText('Needs a Station mapping'),
          ).toBeVisible();
          await criteria.fill(
            'Retrying the same payment creates exactly one charge.',
          );
          await expect(preview).toHaveCount(0);
          await panel.getByText('Check benchmark files').click();
          await panel.getByLabel(/Suite name/).focus();
          await panel.evaluate((element) =>
            element.scrollIntoView({ block: 'start' }),
          );
          expect(
            await panel.evaluate(
              (element) => element.scrollWidth <= element.clientWidth + 1,
            ),
          ).toBe(true);
        },
        async cleanup() {
          try {
            if (projectCreated)
              expect(
                (await request.delete(`${api}/api/projects/${slug}`)).ok(),
              ).toBe(true);
          } finally {
            await removeEngines?.();
            if (priorReplay !== undefined)
              expect(
                (
                  await request.put(replayUrl, {
                    data: { enabled: priorReplay },
                  })
                ).ok(),
              ).toBe(true);
            if (previous !== undefined)
              expect(
                (
                  await request.put(previewUrl, { data: { enabled: previous } })
                ).ok(),
              ).toBe(true);
          }
        },
      };
      return screen;
    }),
  );
}

function taskCapabilityScreens(): Screen[] {
  return (['dark', 'light'] as const).flatMap((theme) =>
    [DESKTOP, MOBILE].map((viewport): Screen => {
      const slug = `gallery-task-tools-${theme}-${viewport.width}`;
      let request: ReturnType<typeof createAuthenticatedE2ERequest>;
      let previousEnabled = false;
      let previewChanged = false;
      let reviewPreviousEnabled = false;
      let reviewChanged = false;
      let releasePreview!: () => void;
      let previewRequested!: Promise<void>;
      let previewRoute: ((route: Route) => Promise<void>) | undefined;
      let pageForCleanup: Page | undefined;
      let projectCreated = false;
      const screen: Screen = {
        name: `task-capabilities-${theme}-${viewport.width === DESKTOP.width ? 'desktop' : 'mobile'}`,
        title: `Task capabilities — ${theme}, ${viewport.width}px`,
        path: '/',
        viewport,
        async beforeGoto(page) {
          pageForCleanup = page;
          request = createAuthenticatedE2ERequest(page.request);
          const previews = await request.get(
            `${resolveE2EApiBase()}/api/feature-previews`,
          );
          expect(previews.ok()).toBe(true);
          const catalog = await previews.json();
          const preview = catalog.data.find(
            (entry: { id: string }) => entry.id === 'task-capabilities',
          );
          expect(preview).toBeDefined();
          previousEnabled = preview.enabled;
          const reviewPreview = catalog.data.find(
            (entry: { id: string }) => entry.id === 'task-review',
          );
          expect(reviewPreview).toBeDefined();
          reviewPreviousEnabled = reviewPreview.enabled;
          const enabledReview = await request.put(
            `${resolveE2EApiBase()}/api/feature-previews/task-review`,
            { data: { enabled: true } },
          );
          expect(enabledReview.ok()).toBe(true);
          reviewChanged = true;
          const enabled = await request.put(
            `${resolveE2EApiBase()}/api/feature-previews/task-capabilities`,
            { data: { enabled: true } },
          );
          expect(enabled.ok()).toBe(true);
          previewChanged = true;
          const project = await request.post(
            `${resolveE2EApiBase()}/api/projects`,
            { data: { name: slug, slug } },
          );
          expect(project.ok()).toBe(true);
          projectCreated = true;
          const task = await request.post(`${resolveE2EApiBase()}/api/tasks`, {
            data: {
              projectId: slug,
              title: 'Review the documentation change',
              createdBy: 'user',
            },
          });
          expect(task.ok()).toBe(true);
          const created = await task.json();
          expect(created.data.id).toBeTruthy();
          screen.path = `/tasks/${encodeURIComponent(created.data.id)}?taskView=overview`;
          let requested!: () => void;
          previewRequested = new Promise<void>((resolveRequested) => {
            requested = resolveRequested;
          });
          const release = new Promise<void>((resolveRelease) => {
            releasePreview = resolveRelease;
          });
          previewRoute = async (route) => {
            if (route.request().method() !== 'GET') return route.continue();
            const response = await route.fetch();
            requested();
            await release;
            await route.fulfill({ response });
          };
          await page.route('**/api/feature-previews', previewRoute);
        },
        async afterGoto(page) {
          await page.evaluate(
            (selected) =>
              document.documentElement.setAttribute('data-theme', selected),
            theme,
          );
          const testInfo = test.info();
          const tabs = page.getByRole('tablist', { name: 'Task views' });
          const overview = tabs.getByRole('tab', { name: 'Overview' });
          const details = tabs.getByRole('tab', { name: 'Details' });
          const visibleWithinStrip = async () => {
            const strip = await tabs.boundingBox();
            const tab = await details.boundingBox();
            expect(strip).not.toBeNull();
            expect(tab).not.toBeNull();
            expect(tab!.x).toBeGreaterThanOrEqual(strip!.x);
            expect(tab!.x + tab!.width).toBeLessThanOrEqual(
              strip!.x + strip!.width,
            );
          };
          await overview.focus();
          const readingPosition = await page.evaluate(() => window.scrollY);
          await page.keyboard.press('End');
          await expect(details).toBeFocused();
          await expect(details).toHaveAttribute('aria-selected', 'true');
          await expect(page).toHaveURL(/taskView=details/);
          await visibleWithinStrip();
          const detailsPanel = page.getByRole('tabpanel', { name: 'Details' });
          await detailsPanel.evaluate((panel) => {
            panel.scrollTop = 100;
          });
          const readPanelScroll = () =>
            detailsPanel.evaluate((panel) => panel.scrollTop);
          expect(await readPanelScroll()).toBeGreaterThan(0);
          expect(await page.evaluate(() => window.scrollY)).toBe(
            readingPosition,
          );
          if (viewport.width === MOBILE.width) {
            // The four default tabs should fit without a horizontal swipe.
            for (const width of [320, 390, 393]) {
              await page.setViewportSize({ width, height: viewport.height });
              expect(
                await tabs.evaluate(
                  (strip) => strip.scrollWidth - strip.clientWidth,
                ),
              ).toBe(0);
              await visibleWithinStrip();
            }
            await page.setViewportSize(viewport);
          }
          await previewRequested;
          await expect(tabs.getByRole('tab', { name: 'Review' })).toHaveCount(
            0,
          );
          releasePreview();
          const review = tabs.getByRole('tab', { name: 'Review' });
          await expect(review).toBeVisible();
          await expect(details).toHaveAttribute('aria-selected', 'true');
          await visibleWithinStrip();
          if (viewport.width === MOBILE.width) {
            // The five tabs fit on a phone. Constrain the strip to exercise
            // its focus and touch behavior with real horizontal overflow.
            const overflowWidths = [320, 330];
            await tabs.evaluate((strip) => {
              strip.style.maxInlineSize = 'calc(100vw - 144px)';
            });
            for (const width of overflowWidths) {
              await page.setViewportSize({ width, height: viewport.height });
              await tabs.evaluate((strip) => {
                strip.scrollLeft = 0;
              });
              expect(
                await tabs.evaluate(
                  (strip) => strip.scrollWidth - strip.clientWidth,
                ),
              ).toBeGreaterThan(0);
              writeFileSync(
                join(
                  GALLERY_DIR,
                  GALLERY_DIAGNOSTICS,
                  `task-tabs-${theme}-${width}-clipped-injected.png`,
                ),
                await page.screenshot({
                  path: testInfo.outputPath(
                    `task-tabs-${theme}-${width}-clipped-injected.png`,
                  ),
                }),
              );
              const stripBeforeFocus = (await tabs.boundingBox())!;
              const detailsBeforeFocus = (await details.boundingBox())!;
              expect(
                detailsBeforeFocus.x + detailsBeforeFocus.width,
              ).toBeGreaterThan(stripBeforeFocus.x + stripBeforeFocus.width);
              const panelScroll = await readPanelScroll();
              expect(panelScroll).toBeGreaterThan(0);
              await page.keyboard.press('Shift+Tab');
              await page.keyboard.press('Tab');
              await expect(details).toBeFocused();
              await expect(details).toHaveAttribute('aria-selected', 'true');
              expect(await readPanelScroll()).toBe(panelScroll);
              await visibleWithinStrip();
              const outline = await details.evaluate(
                (button) => getComputedStyle(button).outlineWidth,
              );
              expect(Number.parseFloat(outline)).toBeGreaterThan(0);
              expect(await page.evaluate(() => window.scrollY)).toBe(
                readingPosition,
              );
              writeFileSync(
                join(
                  GALLERY_DIR,
                  GALLERY_DIAGNOSTICS,
                  `task-tabs-${theme}-${width}-focus-revealed.png`,
                ),
                await page.screenshot({
                  path: testInfo.outputPath(
                    `task-tabs-${theme}-${width}-focus-revealed.png`,
                  ),
                }),
              );
            }
            const cdp = await page.context().newCDPSession(page);
            let touchFailure: unknown;
            try {
              await cdp.send('Emulation.setTouchEmulationEnabled', {
                enabled: true,
              });
              for (const width of overflowWidths) {
                await page.setViewportSize({ width, height: viewport.height });
                const box = await tabs.boundingBox();
                expect(box).not.toBeNull();
                await tabs.evaluate((strip) => {
                  strip.scrollLeft = 0;
                });
                const panelScroll = await readPanelScroll();
                expect(panelScroll).toBeGreaterThan(0);
                const y = box!.y + box!.height / 2;
                await cdp.send('Input.dispatchTouchEvent', {
                  type: 'touchStart',
                  touchPoints: [{ x: box!.x + box!.width - 35, y }],
                });
                await cdp.send('Input.dispatchTouchEvent', {
                  type: 'touchMove',
                  touchPoints: [{ x: box!.x + 35, y }],
                });
                await cdp.send('Input.dispatchTouchEvent', {
                  type: 'touchEnd',
                  touchPoints: [],
                });
                await expect
                  .poll(() => tabs.evaluate((strip) => strip.scrollLeft))
                  .toBeGreaterThan(0);
                await expect(details).toHaveAttribute('aria-selected', 'true');
                expect(await readPanelScroll()).toBe(panelScroll);
              }
            } catch (error) {
              touchFailure = error;
            } finally {
              try {
                await cdp.send('Emulation.setTouchEmulationEnabled', {
                  enabled: false,
                });
              } catch (error) {
                touchFailure ??= error;
              }
              try {
                await cdp.detach();
              } catch (error) {
                touchFailure ??= error;
              }
            }
            if (touchFailure) throw touchFailure;
            await tabs.evaluate((strip) => {
              strip.style.removeProperty('max-inline-size');
            });
            await page.setViewportSize(viewport);
          }
          const chat = tabs.getByRole('tab', { name: 'Chat' });
          const plan = tabs.getByRole('tab', { name: 'Plan' });
          await chat.click();
          await expect(page).toHaveURL(/taskView=chat/);
          await page.keyboard.press('ArrowRight');
          await expect(plan).toBeFocused();
          await expect(page).toHaveURL(/taskView=plan/);
          await page.keyboard.press('ArrowRight');
          await expect(details).toBeFocused();
          await expect(page).toHaveURL(/taskView=details/);
          await page.keyboard.press('ArrowRight');
          await expect(review).toBeFocused();
          await expect(review).toHaveAttribute('aria-selected', 'true');
          await expect(page).toHaveURL(/taskView=review/);
          await page.keyboard.press('ArrowLeft');
          await expect(page).toHaveURL(/taskView=details/);
          await page.keyboard.press('ArrowRight');
          await expect(page).toHaveURL(/taskView=review/);
          await page.goto(screen.path);
          await page.goBack();
          await expect(page).toHaveURL(/taskView=review/);
          await expect(review).toHaveAttribute('aria-selected', 'true');
          await page.goForward();
          await expect(page).toHaveURL(/taskView=overview/);
          await expect(overview).toHaveAttribute('aria-selected', 'true');
          await overview.focus();
          await page.keyboard.press('Home');
          await expect(overview).toBeFocused();
          await expect(overview).toHaveAttribute('aria-selected', 'true');
          if (previewRoute) {
            await page.unroute('**/api/feature-previews', previewRoute);
            previewRoute = undefined;
          }
          const restoredReview = await request.put(
            `${resolveE2EApiBase()}/api/feature-previews/task-review`,
            { data: { enabled: reviewPreviousEnabled } },
          );
          expect(restoredReview.ok()).toBe(true);
          reviewChanged = false;
          if (!reviewPreviousEnabled) {
            await page.goto(screen.path);
            await expect(tabs.getByRole('tab', { name: 'Review' })).toHaveCount(
              0,
            );
            await expect(overview).toHaveAttribute('aria-selected', 'true');
          }
          await page.evaluate(
            (selected) =>
              document.documentElement.setAttribute('data-theme', selected),
            theme,
          );
          await details.click();
          await expect(page).toHaveURL(/taskView=details/);
          const panel = detailsPanel.getByRole('region', {
            name: 'Capabilities and evidence',
          });
          await expect(panel).toBeVisible();
          await panel
            .getByRole('button', { name: 'Inspect Project tools' })
            .click();
          const search = panel.getByRole('searchbox', {
            name: 'Find a Project tool',
          });
          await expect(search).toBeVisible();
          await search.fill('Station Docs');
          await panel
            .locator('summary')
            .filter({ hasText: 'Station Docs' })
            .click();
          await expect(
            panel.getByText('From Station', { exact: true }),
          ).toBeVisible();
          await expect(
            panel.getByText('Project permits source', { exact: true }),
          ).toBeVisible();
          const subtaskTitle = detailsPanel.getByRole('textbox', {
            name: 'Subtask title',
          });
          await subtaskTitle.click();
          await expect(subtaskTitle).toBeFocused();
          await expect(subtaskTitle).toBeInViewport();
          if (viewport.width === MOBILE.width) {
            const findApps = detailsPanel.getByRole('link', {
              name: 'Find apps',
            });
            const bounds = await findApps.boundingBox();
            expect(bounds?.height).toBeGreaterThanOrEqual(44);
          }
          const heading = panel.getByRole('heading', {
            name: 'Capabilities and evidence',
          });
          const headingBox = await heading.boundingBox();
          expect(headingBox).not.toBeNull();
          const top = await detailsPanel.evaluate(
            (element) =>
              element.getBoundingClientRect().top +
              Number.parseFloat(getComputedStyle(element).paddingBlockStart),
          );
          await page.mouse.move(
            viewport.width / 2,
            (top + viewport.height) / 2,
          );
          await page.mouse.wheel(0, headingBox!.y - top);
          await expect
            .poll(async () => (await heading.boundingBox())?.y)
            .toBeCloseTo(top, 0);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
        },
        async cleanup() {
          try {
            if (projectCreated) {
              const deleted = await request.delete(
                `${resolveE2EApiBase()}/api/projects/${slug}`,
              );
              expect(deleted.ok()).toBe(true);
            }
          } finally {
            releasePreview?.();
            if (previewRoute)
              await pageForCleanup?.unroute(
                '**/api/feature-previews',
                previewRoute,
              );
            if (reviewChanged) {
              const restored = await request.put(
                `${resolveE2EApiBase()}/api/feature-previews/task-review`,
                { data: { enabled: reviewPreviousEnabled } },
              );
              expect(restored.ok()).toBe(true);
            }
            if (previewChanged) {
              const restored = await request.put(
                `${resolveE2EApiBase()}/api/feature-previews/task-capabilities`,
                { data: { enabled: previousEnabled } },
              );
              expect(restored.ok()).toBe(true);
            }
          }
        },
      };
      return screen;
    }),
  );
}

function appsLibraryScreens(details = false): Screen[] {
  return (['dark', 'light'] as const).flatMap((theme) =>
    [DESKTOP, MOBILE].map((viewport): Screen => {
      let cleanups: (() => Promise<void>)[] = [];
      return {
        name: `apps-${details ? 'details' : 'library'}-${theme}-${viewport.width === 390 ? 'mobile' : 'desktop'}`,
        title: `Apps ${details ? 'details' : 'library'} — ${theme}, ${viewport.width}px`,
        path: '/',
        viewport,
        beforeGoto: async (page) => {
          cleanups = [
            await withRoute(page, '**/api/feature-previews', (route) => {
              if (route.request().method() !== 'GET')
                return rejectUnexpectedFixtureRequest(route);
              return route.fulfill({
                json: {
                  success: true,
                  data: [{ id: 'apps-library', enabled: true }],
                },
              });
            }),
            await withRoute(page, '**/api/me/layouts', (route) => {
              if (route.request().method() !== 'GET')
                return rejectUnexpectedFixtureRequest(route);
              return route.fulfill({
                json: {
                  success: true,
                  data: [
                    {
                      id: 'morning',
                      slug: 'morning',
                      type: 'custom',
                      name: 'Morning brief',
                      icon: '☀️',
                      description: 'Decisions, active Tasks and recent work.',
                    },
                    {
                      id: 'review',
                      slug: 'review',
                      type: 'custom',
                      name: 'Review desk',
                      icon: '🌿',
                      description:
                        'Release notes and the work that needs a closer look.',
                    },
                    {
                      id: 'tools',
                      slug: 'tools',
                      type: 'custom',
                      name: 'Tool desk',
                      plugin: 'acme-tools',
                      description:
                        'A personal workspace with installed plugin panes.',
                    },
                  ],
                },
              });
            }),
          ];
        },
        afterGoto: async (page) => {
          await page.evaluate(
            (selected) =>
              document.documentElement.setAttribute('data-theme', selected),
            theme,
          );
          if (viewport.width === 390)
            await page
              .getByRole('button', { name: 'Toggle menu', exact: true })
              .click();
          await page
            .getByRole('button', { name: 'Your apps', exact: true })
            .click();
          const library = page.getByRole('dialog', {
            name: 'Apps',
            exact: true,
          });
          await expect(
            library.getByRole('button', {
              name: 'Morning brief Personal view Decisions, active Tasks and recent work.',
              exact: true,
            }),
          ).toBeVisible();
          await expect(
            library.getByRole('region', { name: 'Plugin layouts' }),
          ).toBeVisible();
          if (details) {
            await library
              .getByRole('button', { name: 'Edit Morning brief details' })
              .click();
            await expect(
              page
                .getByRole('dialog', { name: 'Edit app details' })
                .getByRole('textbox', { name: 'Description', exact: true }),
            ).toHaveValue('Decisions, active Tasks and recent work.');
          }
        },
        cleanup: async () => {
          await runCleanups(cleanups);
          cleanups = [];
        },
      };
    }),
  );
}

function projectOverviewScreens(): Screen[] {
  return (['dark', 'light'] as const).flatMap((theme) =>
    [DESKTOP, MOBILE].flatMap((viewport) =>
      (
        [
          'setup',
          'overview-groups',
          'overview-settings',
          'row-actions',
          'pane-picker',
          'delete-confirm',
          'general-channel',
          'member',
          'no-changes',
          'created',
          'unknown',
          'unknown-settings',
          'legacy-files',
          'legacy-settings',
          'legacy-tasks',
          'legacy-review',
          'legacy-review-pending',
          'legacy-flow',
          'legacy-coding',
          'legacy-coding-dock',
          'long-name',
          ...(viewport === DESKTOP ? (['long-name-hover'] as const) : []),
          'sidebar-drawer',
        ] as const
      ).map((surface): Screen => {
        const phone = viewport === MOBILE;
        const size = phone ? 'mobile' : 'desktop';
        const project = {
          slug: 'billing-platform',
          name: surface.startsWith('long-name')
            ? 'Billing platform migration to the new ledger'
            : 'Billing platform',
          workingDirectory: '/work/billing',
        };
        const projectId = `p-${project.slug}`;
        const path = `/projects/${project.slug}`;
        const api = `**/api${path}`;
        const member = {
          version: 'station.member-project/v1',
          kind: 'member-project',
          id: projectId,
          slug: project.slug,
          name: project.name,
          actions: ['view'],
        };
        const addresses: Partial<Record<typeof surface, string>> = {
          'pane-picker': `${path}/files`,
          unknown: '/projects/unknown-fixture',
          'unknown-settings': '/projects/unknown-fixture/settings',
          'legacy-files': `${path}?section=sources`,
          'legacy-settings': `${path}/edit?section=workspace`,
          'overview-settings': `${path}/edit?section=overview`,
          'legacy-tasks': `${path}?section=tasks&tasksView=list`,
          'legacy-review-pending': `${path}/layouts/review?change=fixture-change`,
          'legacy-review': `${path}/layouts/review?receipt=fixture-review`,
          'legacy-flow': `${path}/flow-console?run=fixture-run`,
          'legacy-coding': `${path}/layouts/coding/files`,
          'legacy-coding-dock': `${path}/layouts/coding/files`,
        };
        const address = addresses[surface] ?? path;
        const name = `project-${surface}-${theme}-${size}`;
        let created = false;
        const cleanup: (() => Promise<void>)[] = [];
        return {
          name,
          title: `Project ${surface} · ${theme} · ${viewport.width}px`,
          path: `${address}${address.includes('?') ? '&' : '?'}galleryProject=${name}`,
          viewport,
          expectedTheme: theme,
          keepOpenDock: surface === 'legacy-coding-dock',
          async beforeGoto(page) {
            created = false;
            await page.emulateMedia({ colorScheme: theme });
            const storageKeys = [
              'station-device-settings-v1',
              'station-appearance-v1',
            ];
            const checkpointKey = `gallery-project-preferences:${name}`;
            await page.addInitScript(
              ({ name, theme, flow, storageKeys, checkpointKey }) => {
                const url = new URL(location.href);
                if (url.searchParams.get('galleryProject') !== name) return;
                sessionStorage.setItem(
                  checkpointKey,
                  JSON.stringify(
                    storageKeys.map((key) => [key, localStorage.getItem(key)]),
                  ),
                );
                localStorage.removeItem('station-appearance-v1');
                const key = 'station-device-settings-v1';
                const envelope = JSON.parse(
                  localStorage.getItem(key) ?? '{"version":2,"values":{}}',
                );
                envelope.values = {
                  ...envelope.values,
                  theme,
                  developerToolsEnabled: flow,
                  experimentalFlowEnabled: flow,
                };
                localStorage.setItem(key, JSON.stringify(envelope));
                url.searchParams.delete('galleryProject');
                history.replaceState(history.state, '', url);
              },
              {
                name,
                theme,
                flow: surface === 'legacy-flow',
                storageKeys,
                checkpointKey,
              },
            );
            cleanup.push(async () => {
              await page.evaluate((key) => {
                const checkpoint = sessionStorage.getItem(key);
                if (!checkpoint) return;
                for (const [storageKey, value] of JSON.parse(checkpoint)) {
                  if (value === null) localStorage.removeItem(storageKey);
                  else localStorage.setItem(storageKey, value);
                }
                sessionStorage.removeItem(key);
              }, checkpointKey);
              await page.emulateMedia({ colorScheme: null });
            });
            const respond = (data: unknown) => (route: Route) =>
              route.request().method() === 'GET'
                ? route.fulfill({ json: { success: true, data } })
                : rejectUnexpectedFixtureRequest(route);
            const missing = (route: Route) =>
              route.fulfill({
                status: 404,
                json: { success: false, error: 'Project not found' },
              });
            const fixtures: [string, (route: Route) => Promise<void>][] = [
              [
                '**/api/me/preferences',
                respond({
                  schemaVersion: 1,
                  values: {
                    theme,
                    developerToolsEnabled: surface === 'legacy-flow',
                  },
                }),
              ],
              [
                '**/api/projects',
                async (route) => {
                  const method = route.request().method();
                  if (surface === 'created' && method === 'POST') {
                    expect(route.request().postDataJSON()).toMatchObject({
                      name: project.name,
                    });
                    created = true;
                    return route.fulfill({
                      status: 201,
                      json: {
                        success: true,
                        data: { ...project, id: projectId },
                      },
                    });
                  }
                  if (method !== 'GET')
                    return rejectUnexpectedFixtureRequest(route);
                  if (surface === 'member') return respond([member])(route);
                  if (surface === 'general-channel') {
                    return respond([
                      { ...project, id: projectId, sharingEnabled: true },
                    ])(route);
                  }
                  const projects =
                    surface === 'created' && !created
                      ? [{ slug: 'docs-site', name: 'Docs Site' }]
                      : [project, { slug: 'docs-site', name: 'Docs Site' }];
                  return projectsListFixture(projects)(route);
                },
              ],
              [
                api,
                surface === 'member'
                  ? respond(member)
                  : projectDetailFixture(project),
              ],
              ['**/api/projects/unknown-fixture', missing],
              [`${api}/shared-work`, respond([])],
              [
                `${api}/channels`,
                respond({
                  channels:
                    surface === 'general-channel'
                      ? [
                          {
                            channelId: '378864c0-195c-4ada-85cc-6243318ba592',
                            name: 'general',
                            isDefault: true,
                          },
                        ]
                      : [],
                }),
              ],
              [
                '**/api/read-markers/summary',
                (route) => {
                  if (route.request().method() !== 'POST')
                    return rejectUnexpectedFixtureRequest(route);
                  const { targets } = route.request().postDataJSON() as {
                    targets: unknown[];
                  };
                  return route.fulfill({
                    json: {
                      success: true,
                      data: {
                        items: targets.map((target) => ({
                          target,
                          latestVersion: 0,
                          seenVersion: 0,
                          unread: false,
                        })),
                      },
                    },
                  });
                },
              ],
              [
                `**/api/orchestration/pane-host/${project.slug}/catalog`,
                respond({
                  support: 'supported',
                  projectSlug: project.slug,
                  complete: true,
                  contributions: [],
                }),
              ],
              [
                `${api}/deletion-preview`,
                respond({
                  removes: {
                    layouts: 2,
                    knowledgeDocuments: 3,
                    schedules: 1,
                  },
                  stops: { runningSessions: 1 },
                  keeps: { tasks: 4, sessions: 5 },
                }),
              ],
              [
                `${api}/layouts/tasks`,
                respond({ ...BUILTIN_TASKS_LAYOUT, id: 'tasks', config: {} }),
              ],
              [
                `${api}/identity`,
                respond({
                  identity: {
                    schemaVersion: 1,
                    id: 'portable-billing',
                    repos: [
                      {
                        kind: 'git',
                        id: 'github.com/example/billing',
                        canonicalRemote: 'github.com/example/billing',
                        role: 'primary',
                      },
                    ],
                    createdAt: '2026-11-05T00:00:00.000Z',
                    updatedAt: '2026-11-05T00:00:00.000Z',
                  },
                  association: {
                    portableProjectId: 'portable-billing',
                    localProjectId: projectId,
                    localProjectSlug: project.slug,
                  },
                }),
              ],
              [
                `${api}/resolution`,
                respond({
                  posture: 'backing',
                  primary: {
                    named: true,
                    resourceId: 'github.com/example/billing',
                  },
                  resources: [
                    {
                      state: 'bound',
                      resourceId: 'github.com/example/billing',
                      path: '/work/billing',
                    },
                  ],
                }),
              ],
            ];
            fixtures.push(
              [
                `${api}/layouts`,
                respond([{ ...BUILTIN_TASKS_LAYOUT, id: 'tasks' }]),
              ],
              [
                '**/api/coding/git/status?*',
                surface === 'no-changes' || surface === 'member'
                  ? (route) =>
                      route.fulfill({
                        status: 403,
                        json: {
                          success: false,
                          error:
                            'This Project is unavailable or your access has changed.',
                        },
                      })
                  : respond({
                      isRepo: true,
                      branch: 'main',
                      changes: ['invoices.ts', 'rates.ts'],
                    }),
              ],
            );
            if (
              surface === 'legacy-coding' ||
              surface === 'legacy-coding-dock'
            ) {
              fixtures.push([
                '**/api/feature-previews',
                respond([
                  {
                    id: 'chat-workspace',
                    label: 'Chat workspace',
                    enabled: surface === 'legacy-coding',
                  },
                ]),
              ]);
            }
            if (surface === 'legacy-flow')
              fixtures.push([`${api}/flow/runs`, respond([])]);
            const now = new Date().toISOString();
            if (
              surface === 'legacy-review' ||
              surface === 'legacy-review-pending'
            ) {
              const changes =
                surface === 'legacy-review-pending'
                  ? [
                      {
                        id: 'fixture-change',
                        projectId: project.slug,
                        sessionId: 'billing-session',
                        path: 'src/invoices.ts',
                        changeType: 'modify',
                        contentKind: 'text',
                        baseSnapshot: {
                          content: 'export const currency = "USD";',
                        },
                        proposedSnapshot: {
                          content: 'export const currency = "EUR";',
                        },
                        createdAt: now,
                        updatedAt: now,
                        sourceRuntime: 'Fixture runtime',
                        status: 'pending',
                        decisions: [],
                      },
                    ]
                  : [];
              fixtures.push(
                ['**/api/proposed-changes?*', respond(changes)],
                [
                  '**/api/review-evidence',
                  respond({ receipts: [], unavailableProjects: [] }),
                ],
                [
                  '**/api/survey-flow-reviews',
                  respond({ items: [], unavailableProjects: [] }),
                ],
              );
            }
            const busy = !['setup', 'created', 'member'].includes(surface);
            const task = (id: string, title: string) => ({
              id,
              projectId: project.slug,
              title,
              description: '',
              priority: 'normal',
              status: 'in_progress',
              createdBy: 'user',
              sessionId: id,
              createdAt: now,
              updatedAt: now,
            });
            const session = (
              threadId: string,
              title: string,
              lifecycleState: string,
            ) => ({
              threadId,
              displayTitle: title,
              lifecycleState,
              hasActiveTurn: lifecycleState === 'running',
              provider: 'claude',
              status: 'ready',
              projectSlug: project.slug,
              controlMode: 'station-owned',
              answerability: { answerable: true },
              isLoaded: true,
              isPersisted: true,
              eventCount: 4,
              createdAt: now,
              updatedAt: now,
            });
            fixtures.push(
              [
                '**/api/tasks?*',
                respond(
                  busy
                    ? [
                        task('review', 'Choose the invoice numbering scheme'),
                        task('working', 'Refresh the onboarding copy'),
                      ]
                    : [],
                ),
              ],
              [
                '**/api/tasks',
                respond(
                  busy
                    ? [
                        task('review', 'Choose the invoice numbering scheme'),
                        task('working', 'Refresh the onboarding copy'),
                      ]
                    : [],
                ),
              ],
              [
                '**/api/orchestration/sessions/read-model',
                respond(
                  busy
                    ? [
                        session('review', 'Invoice numbering', 'needs_input'),
                        session('working', 'Onboarding copy', 'running'),
                        session('failed', 'Check the tax sandbox', 'failed'),
                      ]
                    : [],
                ),
              ],
            );
            if (surface === 'pane-picker') {
              const descriptors = [
                WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR,
                WORKSPACE_CODING_DIFF_PANE_DESCRIPTOR,
                WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR,
              ];
              const instances = [
                createWorkspaceCodingTerminalPaneInstance(projectId),
                createWorkspaceCodingDiffPaneInstance(projectId),
                createWorkspaceCodingFileBrowserPaneInstance(projectId),
              ];
              fixtures.push([
                `${api}/panes`,
                respond({
                  version: '1.0',
                  projectId,
                  projectSlug: project.slug,
                  contributions: [],
                  descriptors,
                  instances,
                  availability: descriptors.map(({ id: descriptorId }) => ({
                    descriptorId,
                    input: {
                      installation: 'ready',
                      rollout: 'available',
                      distribution: 'enabled',
                      configuration: 'present',
                      context: {
                        project: 'present',
                        workspace: 'present',
                        gitRepository: 'present',
                      },
                    },
                  })),
                }),
              ]);
            }
            for (const [pattern, handler] of fixtures)
              cleanup.push(await withRoute(page, pattern, handler));
          },
          async afterGoto(page) {
            await expect(page.locator('html')).toHaveAttribute(
              'data-theme',
              theme,
            );
            if (surface === 'unknown' || surface === 'unknown-settings') {
              await expect(
                page.getByText('This Project can’t be opened here', {
                  exact: true,
                }),
              ).toBeVisible();
              await expect(
                page.getByText(
                  'It was deleted, or you don’t have access to it on this device.',
                ),
              ).toBeVisible();
              return;
            }
            if (surface === 'legacy-coding') {
              await expect(page.locator('#chat-workspace-pane')).toBeVisible();
              await expect(page).toHaveURL(
                /\/chats\?project=billing-platform$/,
              );
              return;
            }
            if (surface === 'legacy-coding-dock') {
              await expect(page).toHaveURL(
                /\/projects\/billing-platform\?dock=open$/,
              );
              const dock = page.locator('#chat-dock');
              await expect(dock).toBeVisible();
              await expect(dock).not.toHaveClass(/\bis-collapsed\b/);
              return;
            }
            if (surface === 'legacy-files') {
              await expect(page).toHaveURL(/\/files$/);
              await expect(
                page.getByRole('button', { name: 'Add a pane' }),
              ).toBeVisible();
              return;
            }
            if (
              surface === 'legacy-settings' ||
              surface === 'overview-settings'
            ) {
              await expect(page).toHaveURL(
                surface === 'overview-settings'
                  ? /\/settings$/
                  : /\/settings\?section=workspace$/,
              );
              // Project settings shows one section at a time. A retired
              // Overview link opens on General, or on a phone on the list of
              // sections.
              if (surface === 'overview-settings' && phone) {
                await expect(
                  page
                    .getByRole('navigation', {
                      name: 'Project settings sections',
                    })
                    .getByText('General', { exact: true }),
                ).toBeVisible();
                return;
              }
              await expect(
                page.getByRole('heading', {
                  name:
                    surface === 'overview-settings' ? 'General' : 'Workspace',
                  exact: true,
                }),
              ).toBeVisible();
              return;
            }
            if (surface === 'legacy-tasks') {
              await expect(page).toHaveURL(/\/layouts\/tasks\?view=list$/);
            }
            if (
              surface === 'legacy-review' ||
              surface === 'legacy-review-pending' ||
              surface === 'legacy-flow'
            ) {
              const back = page.getByRole('link', {
                name: surface === 'legacy-flow' ? '‹ Overview' : '‹ Tasks',
              });
              const tabs = page.getByRole('tablist', {
                name: `${project.name} views`,
              });
              await expect(tabs).toBeVisible();
              const phoneReviewDetail =
                phone && surface === 'legacy-review-pending';
              if (phoneReviewDetail) {
                await expect(
                  page.getByRole('button', { name: '← Back to list' }),
                ).toBeVisible();
                await expect(back).toBeHidden();
              } else {
                await expect(back).toBeVisible();
                const backBox = await back.boundingBox();
                expect(backBox?.x).toBeGreaterThanOrEqual(16);
                expect(backBox?.y).toBeGreaterThan(
                  (await tabs.boundingBox())?.y ?? 0,
                );
              }
              const search = page.getByPlaceholder('Search reviews…');
              if (surface === 'legacy-review') {
                await expect(
                  page.getByText('That review is no longer waiting.'),
                ).toBeVisible();
                await expect(
                  page.getByText('Nothing else to review.'),
                ).toBeVisible();
                const list = page.locator('.review-layout .split-pane__left');
                const split = page.locator('.review-layout .split-pane');
                expect((await list.boundingBox())?.width).toBe(
                  (await split.boundingBox())?.width,
                );
                expect(
                  (await list.locator('.empty__icon').boundingBox())?.x,
                ).toBeCloseTo((await search.boundingBox())!.x, 0);
              } else if (surface === 'legacy-review-pending') {
                await expect(
                  page.getByTestId('review-queue-detail'),
                ).toContainText(project.name);
                if (!phone)
                  expect(
                    (
                      await page
                        .locator('.split-pane__item-text')
                        .first()
                        .boundingBox()
                    )?.x,
                  ).toBeCloseTo((await search.boundingBox())!.x, 0);
                await expect(
                  page.getByRole('button', { name: 'Approve', exact: true }),
                ).toBeInViewport({ ratio: 0.9 });
              } else {
                await expect(page.getByText(/No Flow runs yet/)).toBeVisible();
              }
              return;
            }
            const openDrawer = () =>
              page.getByRole('button', { name: 'Toggle menu' }).click();
            if (surface === 'created') {
              if (phone) await openDrawer();
              await page.locator('[data-new-project-trigger]').click();
              const form = page.getByRole('dialog', { name: 'New Project' });
              await form
                .getByRole('textbox', { name: 'Name', exact: true })
                .fill(project.name);
              await form
                .getByRole('button', { name: 'Create project', exact: true })
                .click();
              await expect(page).toHaveURL(/\/projects\/billing-platform$/);
              await expect(
                page.getByRole('heading', {
                  name: 'Billing platform is ready',
                }),
              ).toBeVisible();
              // The Overview's ready card is the confirmation; no toast sits
              // over the aside cards' actions.
              await expect(
                page.getByText('Project created', { exact: true }),
              ).toHaveCount(0);
              expect(created).toBe(true);
              await expect(page.locator('html')).toHaveAttribute(
                'data-theme',
                theme,
              );
              return;
            }
            const tabs = page.getByRole('tablist', {
              name: `${project.name} views`,
            });
            await expect(
              tabs.getByRole('tab', { name: 'Tasks' }),
            ).toBeVisible();
            if (surface === 'legacy-tasks') return;
            if (surface === 'member') {
              await expect(tabs.getByRole('tab')).toHaveCount(2);
              await tabs.getByRole('tab', { name: 'Tasks' }).click();
              await expect(
                page.getByText('There is no shared work in this Project yet.'),
              ).toBeVisible();
              if (phone) await openDrawer();
              await expect(
                page.getByLabel('Loading project conversations'),
              ).toHaveCount(0);
              await expect(
                page
                  .getByRole('toolbar', {
                    name: `${project.name} views in sidebar`,
                  })
                  .getByRole('button', { name: 'Tasks' }),
              ).toBeVisible();
              await expect(
                page
                  .locator('.sidebar__project-btn')
                  .filter({ hasText: project.name }),
              ).toBeVisible();
              await expect(
                page.getByRole('button', {
                  name: 'Billing platform actions',
                }),
              ).toHaveCount(0);
            } else if (
              surface === 'general-channel' ||
              surface === 'sidebar-drawer'
            ) {
              if (phone) await openDrawer();
              const sidebar = page.getByRole('toolbar', {
                name: 'Billing platform views in sidebar',
              });
              await expect(
                sidebar.getByRole('button', { name: /Tasks/ }),
              ).toBeVisible();
              if (surface === 'general-channel') {
                await expect(
                  page.getByRole('button', { name: 'general', exact: true }),
                ).toBeVisible();
              }
              const label = page
                .locator('.sidebar__project-name')
                .filter({ hasText: project.name });
              await expect(label).toBeVisible();
              expect(
                await label.evaluate((el) => el.scrollWidth),
              ).toBeLessThanOrEqual(
                await label.evaluate((el) => el.clientWidth),
              );
            } else if (
              surface === 'long-name' ||
              surface === 'long-name-hover'
            ) {
              if (phone) await openDrawer();
              const views = page.getByRole('toolbar', {
                name: `${project.name} views in sidebar`,
              });
              await expect(
                views.getByRole('button', { name: 'Overview' }),
              ).toBeVisible();
              await expect(
                views.getByRole('button', { name: 'Tasks' }),
              ).toBeVisible();
              const row = page.getByTitle(`Open ${project.name}`, {
                exact: true,
              });
              await expect(row).toBeVisible();
              const actions = page.getByRole('button', {
                name: `${project.name} actions`,
              });
              if (surface === 'long-name-hover') await row.hover();
              await expect(actions).toHaveCSS(
                'opacity',
                phone || surface === 'long-name-hover' ? '1' : '0',
              );
            } else if (surface === 'no-changes') {
              const folder = page.getByRole('heading', {
                name: 'Folder',
                exact: true,
              });
              if (phone) await folder.scrollIntoViewIfNeeded();
              await expect(folder).toBeInViewport();
              await expect(
                page.getByText('Changes', { exact: true }),
              ).toHaveCount(0);
            } else if (surface === 'setup') {
              await expect(
                page.getByRole('heading', {
                  name: 'Billing platform is ready',
                }),
              ).toBeVisible();
              await expect(
                page.getByPlaceholder('What should we do in Billing platform?'),
              ).toBeVisible();
            } else if (surface === 'overview-groups') {
              await expect(
                page.getByRole('heading', { name: 'Waiting on you' }),
              ).toBeVisible();
              await expect(
                page.getByRole('heading', { name: 'In progress' }),
              ).toBeVisible();
              await expect(
                page.getByRole('button', { name: 'Why it failed' }),
              ).toBeVisible();
              await expect(page.getByText('2 files changed')).toHaveCount(1);
            } else if (
              surface === 'row-actions' ||
              surface === 'delete-confirm'
            ) {
              if (phone)
                await page.getByRole('button', { name: 'Toggle menu' }).click();
              const row = page.locator('.sidebar__project-row').filter({
                has: page.getByRole('button', {
                  name: 'Billing platform actions',
                }),
              });
              const projectLink = row.locator('.sidebar__project-btn');
              if (phone) {
                const release = await pressAndHold(page, projectLink);
                await release();
                const archive = page.getByRole('menuitem', {
                  name: 'Archive',
                  exact: true,
                });
                await expect(archive).toBeVisible();
                expect(
                  (await archive.boundingBox())?.height,
                ).toBeGreaterThanOrEqual(48);
              } else {
                await projectLink.click({ button: 'right' });
                await expect(
                  page.getByRole('menuitem', {
                    name: 'Archive',
                    exact: true,
                  }),
                ).toBeVisible();
              }
              if (surface === 'delete-confirm') {
                await page
                  .getByRole('menuitem', { name: 'Delete…', exact: true })
                  .click();
                const confirmation = page.getByRole('alertdialog', {
                  name: /^Delete “/,
                });
                for (const title of ['Gone for good', 'Stays', 'Stops']) {
                  await expect(
                    confirmation.getByText(title, { exact: true }),
                  ).toBeVisible();
                }
                if (phone) {
                  await expect
                    .poll(async () => {
                      const rect = await confirmation.boundingBox();
                      return rect && rect.y + rect.height;
                    })
                    .toBeCloseTo(viewport.height, 0);
                }
              }
            } else {
              await page
                .getByRole('button', { name: 'Add a pane', exact: true })
                .click();
              const dialog = page.getByRole('dialog', { name: 'Add a pane' });
              await expect(
                dialog.getByRole('button', { name: 'Changes Add' }),
              ).toBeVisible();
              const rows = dialog.getByRole('list', {
                name: 'Workspace panes',
              });
              await expect(rows.getByRole('listitem')).toHaveCount(3);
            }
          },
          async cleanup() {
            await runCleanups(cleanup.splice(0));
          },
        };
      }),
    ),
  );
}

function projectRepositorySourceScreens(): Screen[] {
  return (['dark', 'light'] as const).flatMap((theme) =>
    [false, true].flatMap((accessDetails) =>
      [DESKTOP, MOBILE].map((viewport): Screen => {
        const slug = `gallery-repository-${accessDetails ? 'access' : 'sources'}-${theme}-${viewport.width}`;
        let request: ReturnType<typeof createAuthenticatedE2ERequest>;
        const cleanups: (() => Promise<void>)[] = [];
        let created = false;
        let previousPreview = false;
        return {
          name: `project-repository-${accessDetails ? 'access' : 'sources'}-${theme}-${viewport.width === DESKTOP.width ? 'desktop' : 'mobile'}`,
          title: `Project repository sources — ${theme}, ${viewport.width}px`,
          path: `/projects/${slug}/files`,
          viewport,
          async beforeGoto(page) {
            request = createAuthenticatedE2ERequest(page.request);
            const previews = await request.get(
              `${resolveE2EApiBase()}/api/feature-previews`,
            );
            expect(previews.ok()).toBe(true);
            const preview = (await previews.json()).data.find(
              (item: { id: string }) => item.id === 'repository-auth-details',
            );
            expect(preview).toBeDefined();
            previousPreview = preview.enabled;
            const enabled = await request.put(
              `${resolveE2EApiBase()}/api/feature-previews/repository-auth-details`,
              { data: { enabled: true } },
            );
            expect(enabled.ok()).toBe(true);
            cleanups.push(async () => {
              const restored = await request.put(
                `${resolveE2EApiBase()}/api/feature-previews/repository-auth-details`,
                { data: { enabled: previousPreview } },
              );
              expect(restored.ok()).toBe(true);
            });
            cleanups.push(
              await withRoute(
                page,
                '**/api/integrations/status?include=github-authentication',
                (route) => {
                  if (route.request().method() !== 'GET')
                    return rejectUnexpectedFixtureRequest(route);
                  return route.fulfill({
                    json: {
                      success: true,
                      data: {
                        connections: [
                          {
                            connectionId: 'github',
                            provider: 'github',
                            actions: [
                              {
                                action: 'read',
                                computedBy: 'github.gh-auth-status',
                                state: 'unverified',
                                reason:
                                  'Repository permissions have not been checked.',
                              },
                            ],
                            authentication: {
                              state: 'signed-in',
                              observedAt: 1793836800000,
                              account: 'example-user',
                              scopes: ['repo', 'read:org'],
                            },
                          },
                        ],
                      },
                    },
                  });
                },
              ),
            );

            const response = await request.post(
              `${resolveE2EApiBase()}/api/projects`,
              { data: { name: 'Station documentation', slug } },
            );
            expect(response.ok()).toBe(true);
            created = true;
            const project = (await response.json()).data;
            const identity = {
              schemaVersion: 1 as const,
              id: `portable-${slug}`,
              repos: [
                {
                  kind: 'git' as const,
                  id: 'github.com/example/station',
                  canonicalRemote: 'github.com/example/station',
                  role: 'primary' as const,
                  label: 'Station repository',
                },
                {
                  kind: 'git' as const,
                  id: 'gitlab.com/example/docs',
                  canonicalRemote: 'gitlab.com/example/docs',
                },
              ],
              executionRoot: {
                repoId: 'gitlab.com/example/docs',
                path: 'manual',
              },
              createdAt: '2026-11-05T00:00:00.000Z',
              updatedAt: '2026-11-05T00:00:00.000Z',
            } satisfies import('@kontourai/station-contracts/project-identity').ProjectPortableIdentity;
            cleanups.push(
              await withRoute(
                page,
                `**/api/projects/${slug}/identity`,
                (route) => {
                  if (route.request().method() !== 'GET')
                    return rejectUnexpectedFixtureRequest(route);
                  return route.fulfill({
                    json: {
                      success: true,
                      data: {
                        identity,
                        association: {
                          portableProjectId: identity.id,
                          localProjectId: project.id,
                          localProjectSlug: slug,
                        },
                      },
                    },
                  });
                },
              ),
            );
            const resolution = {
              posture: 'backing',
              primary: { named: true, resourceId: identity.repos[0].id },
              resources: [
                {
                  state: 'bound',
                  resourceId: identity.repos[0].id,
                  path: '/srv/code/station',
                },
                {
                  state: 'missing',
                  resourceId: identity.repos[1].id,
                  record: 'binding',
                  declaredPath: '/srv/code/docs',
                  reason:
                    'The recorded working copy is unavailable on this Station.',
                },
              ],
            } satisfies import('@kontourai/station-contracts/project-identity').ProjectResolutionView;
            cleanups.push(
              await withRoute(
                page,
                `**/api/projects/${slug}/resolution`,
                (route) => {
                  if (route.request().method() !== 'GET')
                    return rejectUnexpectedFixtureRequest(route);
                  return route.fulfill({
                    json: { success: true, data: resolution },
                  });
                },
              ),
            );
          },
          async afterGoto(page) {
            await page.evaluate(
              (selected) =>
                document.documentElement.setAttribute('data-theme', selected),
              theme,
            );
            const sources = page.locator('[aria-label="Repository sources"]');
            await expect(
              sources.getByRole('link', {
                name: 'example/station',
                exact: true,
              }),
            ).toHaveAttribute('href', 'https://github.com/example/station');
            await expect(
              sources.getByText(
                'The saved folder was not found. Check its location.',
                { exact: true },
              ),
            ).toBeVisible();
            await expect(
              sources.getByText('Working copy verified', { exact: true }),
            ).toHaveCount(0);
            const first = sources
              .locator('.project-repositories__card')
              .first();
            if (accessDetails) {
              await first
                .getByText('Checkout and access details', { exact: true })
                .click();
              await expect(
                first.getByText('/srv/code/station', { exact: true }),
              ).toBeVisible();
              await expect(
                first.getByText('example-user', { exact: true }),
              ).toBeVisible();
              await expect(
                first.getByText('Not checked by this sign-in check', {
                  exact: true,
                }),
              ).toBeVisible();
            }
            if (viewport.width === MOBILE.width && !accessDetails) {
              const section = page.locator('#section-resources');
              for (const label of [
                'Add a repository',
                'Advanced: checkout repair',
              ]) {
                const summary = section
                  .locator('summary')
                  .and(section.getByText(label, { exact: true }));
                await summary.click();
                await expect(
                  section
                    .locator('details[open] > summary')
                    .filter({ hasText: label }),
                ).toHaveCount(1);
                // Pressing the line itself scrolls nothing, and its last pixel may
                // lie under the chat bar, which "if needed" takes for visible.
                // "Review checkout" below does scroll by itself.
                await summary.evaluate((line) =>
                  line.scrollIntoView({ block: 'center' }),
                );
                await expect(summary).toBeInViewport({ ratio: 1 });
                if (label === 'Add a repository') {
                  await expect(
                    section.getByRole('button', {
                      name: 'GitHub',
                      exact: true,
                    }),
                  ).toBeVisible();
                  await expect(
                    section.getByRole('button', {
                      name: 'URL',
                      exact: true,
                    }),
                  ).toBeVisible();
                }
                await summary.click();
              }
              await sources
                .getByRole('button', { name: 'Review checkout', exact: true })
                .click();
              const repair = section.getByText('Advanced: checkout repair', {
                exact: true,
              });
              await expect(repair).toBeInViewport({ ratio: 1 });
              await expect(
                section
                  .locator('details[open] > summary')
                  .filter({ hasText: 'Advanced: checkout repair' }),
              ).toHaveCount(1);
              await repair.click();
            }
            const target = accessDetails
              ? first.locator('.project-repositories__access')
              : sources.getByRole('heading', {
                  name: 'Repositories',
                  exact: true,
                });
            // Sources live on the Project's Files page, a flow page: the
            // shell's route outlet scrolls it, Project bar included, between
            // the toolbar and the collapsed dock.
            const header = await page.locator('.app-toolbar').boundingBox();
            const body = await page.locator('.content-view').boundingBox();
            const subject = await target.boundingBox();
            expect(header).not.toBeNull();
            expect(body).not.toBeNull();
            expect(subject).not.toBeNull();
            const top = Math.max(header!.y + header!.height, body!.y) + 16;
            await page.mouse.move(
              body!.x + body!.width / 2,
              Math.min(viewport.height - 100, top + 150),
            );
            await page.mouse.wheel(0, subject!.y - top);
            await expect
              .poll(async () =>
                Math.abs(((await target.boundingBox())?.y ?? 0) - top),
              )
              .toBeLessThan(3);
            const scroller = await page.locator('.content-view').boundingBox();
            const pinnedHeader = await page
              .locator('.app-toolbar')
              .boundingBox();
            const dock = await page
              .locator('.chat-dock.is-collapsed')
              .boundingBox();
            expect(scroller).not.toBeNull();
            expect(pinnedHeader).not.toBeNull();
            expect(dock).not.toBeNull();
            expect(
              scroller!.y,
              'Sources scroll below the header',
            ).toBeGreaterThanOrEqual(
              pinnedHeader!.y + pinnedHeader!.height - 1,
            );
            // The page runs on under the closed dock's button and keeps room
            // at its end, so its last line still comes clear of it.
            const room = await page
              .locator('.content-view')
              .evaluate((view) =>
                Number.parseFloat(getComputedStyle(view).paddingBottom),
              );
            expect(
              scroller!.y + scroller!.height - room,
              'Sources scroll clear of the closed dock',
            ).toBeLessThanOrEqual(dock!.y + 1);
            if (accessDetails) {
              await expect(
                first.getByText('example-user', { exact: true }),
              ).toBeInViewport();
              await expect(
                first.getByText('repo, read:org', { exact: true }),
              ).toBeInViewport();
              await expect(
                first.getByRole('button', {
                  name: 'Check sign-in',
                  exact: true,
                }),
              ).toBeInViewport();
            } else {
              await expect(
                sources.getByRole('button', {
                  name: 'Review checkout',
                  exact: true,
                }),
              ).toBeInViewport();
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            ).toBe(true);
          },
          async cleanup() {
            await runCleanups([
              ...cleanups.splice(0),
              async () => {
                if (!created) return;
                const removed = await request.delete(
                  `${resolveE2EApiBase()}/api/projects/${slug}`,
                );
                expect(removed.ok()).toBe(true);
              },
            ]);
          },
        };
      }),
    ),
  );
}

/**
 * Room conversation scenes (#4791): the Project room and the Task room
 * rendered by their real components over browser-projection fixtures
 * (tests/helpers/room-gallery-fixtures.ts), at 390 and 1440 in both themes.
 * Reactions, edits, deletes and channel files draw the history's projected
 * fields (#4796, #4797, #4812).
 */
const ROOM_SCENES = [
  { scene: 'empty', room: 'project' },
  { scene: 'short', room: 'project' },
  { scene: 'long', room: 'project' },
  { scene: 'new-messages', room: 'project' },
  { scene: 'failed-send', room: 'project' },
  { scene: 'mention', room: 'project' },
  { scene: 'agent-pending', room: 'project' },
  { scene: 'agent-abandon', room: 'project' },
  { scene: 'keyboard', room: 'project' },
  { scene: 'channels', room: 'project' },
  { scene: 'reactions', room: 'project' },
  { scene: 'reaction-picker', room: 'project' },
  { scene: 'edited', room: 'project' },
  { scene: 'deleted', room: 'project' },
  { scene: 'attachment', room: 'project' },
  { scene: 'live-mention', room: 'project' },
  { scene: 'agent-working', room: 'project' },
  { scene: 'agent-outcome', room: 'project' },
  { scene: 'thread', room: 'task' },
  { scene: 'working', room: 'task' },
] as const satisfies readonly (
  | { scene: ProjectRoomScene; room: 'project' }
  | { scene: TaskRoomScene; room: 'task' }
)[];

/** A phone control is at least 44px both ways (#4810 review 6). */
async function expectTouchTarget(target: Locator, name: string) {
  const box = await target.boundingBox();
  expect(box, name).not.toBeNull();
  expect(Math.round(box!.height), `${name} height`).toBeGreaterThanOrEqual(44);
  expect(Math.round(box!.width), `${name} width`).toBeGreaterThanOrEqual(44);
}

/** Boxes that intersect by more than a hairline. */
function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return (
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 &&
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1
  );
}

function galleryDialogMarker(page: Page): Promise<string | null> {
  return page.evaluate(
    (key) => window.history.state?.[key] ?? null,
    DIALOG_HISTORY_KEY,
  );
}

async function waitForRoomDialogHistory(page: Page) {
  // A dialog can disappear before its cleanup Back commits.
  await expect.poll(() => galleryDialogMarker(page)).toBeNull();
}

function roomConversationScreens(): Screen[] {
  return ROOM_SCENES.flatMap(({ scene, room }) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      [DESKTOP, MOBILE].map((viewport): Screen => {
        const width = viewport.width === DESKTOP.width ? 'desktop' : 'mobile';
        const slug = `gallery-room-${scene}-${theme}-${viewport.width}`;
        let request: ReturnType<typeof createAuthenticatedE2ERequest>;
        let created = false;
        let fixture:
          | Awaited<ReturnType<typeof installProjectRoomFixture>>
          | undefined;
        let cleanupTask: (() => Promise<void>) | undefined;
        let restoreHandshake: (() => Promise<void>) | undefined;
        let closeRoomDialogs: (() => Promise<void>) | undefined;
        const screen: Screen = {
          name: `room-${room === 'task' ? 'task-' : ''}${scene}-${theme}-${width}`,
          title: `${room === 'task' ? 'Task' : 'Project'} room, ${scene} — ${theme}, ${viewport.width}px`,
          path: `/projects/${slug}?section=room`,
          viewport,
          async beforeGoto(page) {
            request = createAuthenticatedE2ERequest(page.request);
            const response = await request.post(
              `${resolveE2EApiBase()}/api/projects`,
              { data: { name: 'Onboarding revamp', slug } },
            );
            expect(response.ok()).toBe(true);
            created = true;
            const project = (await response.json()).data;
            if (room === 'project') {
              if (
                (scene === 'keyboard' || scene === 'channels') &&
                viewport.width === MOBILE.width
              )
                await installKeyboardEmulation(page);
              // A current host serves reactions, edits, deletes and files
              // (#4796, #4797, #4812); the room offers them only on this flag.
              restoreHandshake = await withRoute(
                page,
                '**/.well-known/station/v1',
                (route) =>
                  fulfillGalleryStationHandshake(route, false, {
                    projectRoomMessageActions: true,
                    // The shared live stream, typing and members (#4798).
                    ...(LIVE_ROOM_SCENES.includes(scene)
                      ? { projectRoomLive: true }
                      : {}),
                  }),
              );
              fixture = await installProjectRoomFixture(page, {
                slug,
                projectId: project.id,
                scene,
              });
              return;
            }
            // A fixture Task: a real one cannot be deleted and would change
            // every later screen (see installTaskRoomFixture).
            const installed = await installTaskRoomFixture(page, {
              slug,
              projectUuid: project.id,
              scene,
            });
            cleanupTask = installed.cleanup;
            screen.path = `/tasks/${encodeURIComponent(installed.taskId)}?taskView=conversation`;
          },
          async afterGoto(page) {
            if (scene === 'channels') {
              await expect(page).toHaveURL(
                (url) => url.pathname === `/projects/${slug}`,
              );
              closeRoomDialogs = async () => {
                for (const name of [
                  'Close channels',
                  'Close channel options',
                ]) {
                  const close = page.getByRole('dialog').getByRole('button', {
                    name,
                    exact: true,
                  });
                  if (await close.isVisible()) {
                    await close.click({ timeout: 5000 });
                    await expect(close).toBeHidden();
                  }
                }
                await waitForRoomDialogHistory(page);
              };
            }
            await page.evaluate(
              (selected) =>
                document.documentElement.setAttribute('data-theme', selected),
              theme,
            );
            if (room === 'task') {
              await expect(
                page.getByRole('list', { name: 'Task room history' }),
              ).toBeVisible();
              if (scene === 'thread') {
                await expect(
                  page.getByRole('img', { name: 'crash-report.png' }),
                ).toBeVisible();
                if (viewport.width === MOBILE.width)
                  await expectTouchTarget(
                    page.getByRole('button', { name: '3 replies' }),
                    'Thread replies',
                  );
              }
              if (scene === 'working')
                await expect(
                  page.getByRole('button', { name: 'Watch' }),
                ).toBeVisible();
              return;
            }
            const roomRegion = page.getByRole('region', {
              name: 'Project room',
              exact: true,
            });
            await expect(roomRegion).toBeVisible();
            // Presence faces sit side by side; initials never overlap (#4810 review 8).
            const expectSeparateFaces = async () => {
              const faces = await roomRegion
                .locator('.project-room__faces > .task-room-avatar')
                .evaluateAll((nodes) =>
                  nodes.map((node) => {
                    const box = node.getBoundingClientRect();
                    return {
                      x: box.x,
                      y: box.y,
                      width: box.width,
                      height: box.height,
                    };
                  }),
                );
              expect(faces.length).toBeGreaterThan(1);
              for (let index = 1; index < faces.length; index += 1)
                expect(
                  overlaps(faces[index - 1]!, faces[index]!),
                  'presence faces overlap',
                ).toBe(false);
            };
            if (scene === 'empty') {
              await expect(
                roomRegion.getByText('Start a chat with your project team.'),
              ).toBeVisible();
              await expectSeparateFaces();
              return;
            }
            const conversation = roomRegion.getByRole('list', {
              name: 'Conversation',
            });
            await expect(
              conversation
                .getByText('Good catch', { exact: false })
                .or(
                  conversation.getByText('ship it tomorrow', { exact: false }),
                ),
            ).toBeVisible();
            const composer = roomRegion.getByRole('textbox', {
              name: /^Message/,
            });
            if (scene === 'failed-send') {
              await composer.fill('Can we move the review to 4pm?');
              await roomRegion.getByRole('button', { name: /^Send/ }).click();
              await expect(
                roomRegion.getByRole('button', { name: 'Send now' }),
              ).toBeVisible();
              if (viewport.width === MOBILE.width) {
                await expectTouchTarget(
                  roomRegion.getByRole('button', {
                    name: 'Send now',
                  }),
                  'Send now',
                );
                await expectTouchTarget(
                  roomRegion.getByRole('button', { name: 'Discard' }),
                  'Discard',
                );
              }
            }
            if (scene === 'mention') {
              await composer.click();
              await composer.pressSequentially('@');
            }
            if (scene === 'live-mention') {
              // The reader's own mention stands out; someone is typing.
              await expect(
                conversation.locator('.room-mention--self'),
              ).toHaveText('@Maya Chen');
              await expect(
                roomRegion.getByText('Jonas Berg is typing…'),
              ).toBeVisible();
              // A narrowed search, so the list leaves the room above it in view.
              await composer.click();
              await composer.pressSequentially('@Pri');
              await expect(
                roomRegion.getByRole('option', { name: /Priya Natarajan/ }),
              ).toBeVisible();
              if (viewport.width === MOBILE.width)
                await expectTouchTarget(
                  roomRegion.getByRole('option', { name: /Priya Natarajan/ }),
                  'Mention option',
                );
            }
            if (scene === 'agent-working') {
              await expect(
                conversation.getByText('Working on it…'),
              ).toBeVisible();
              await expect(
                conversation.getByText('Scout is working…'),
              ).toBeVisible();
            }
            if (scene === 'agent-outcome') {
              await expect(
                conversation.getByText('Couldn’t finish'),
              ).toBeVisible();
              await expect(
                conversation.getByText('Canceled', { exact: true }),
              ).toBeVisible();
            }
            if (scene === 'keyboard') {
              await composer.click();
              if (viewport.width === DESKTOP.width) {
                // No keyboard at 1440: a reply being typed, Send enabled.
                await composer.pressSequentially('Updating both now');
                await expect(
                  roomRegion.getByRole('button', { name: /^Send/ }),
                ).toBeEnabled();
              }
              if (viewport.width === MOBILE.width) {
                // 844 tall, 544 visible: the keyboard takes 300px (#4810
                // gallery delta 2). Send stays above it, and the room keeps
                // the composer in view as the viewport changes.
                await emulateKeyboard(page, 300);
                const send = roomRegion.getByRole('button', { name: /^Send/ });
                const overhang = async () => {
                  const box = await send.boundingBox();
                  const visible = await page.evaluate(
                    () =>
                      window.visualViewport!.offsetTop +
                      window.visualViewport!.height,
                  );
                  return box ? box.y + box.height - visible : Infinity;
                };
                await expect
                  .poll(overhang, {
                    message: 'Send ends below the visible viewport (px)',
                  })
                  .toBeLessThanOrEqual(0);
                expect((await send.boundingBox())!.y).toBeGreaterThanOrEqual(0);
                // It lands on the keyboard: measuring before the lift settles
                // scrolled too far and left a blank band above the keyboard.
                const gap = await page.evaluate(
                  () =>
                    window.visualViewport!.offsetTop +
                    window.visualViewport!.height -
                    document
                      .querySelector('.project-room .room-composer')!
                      .getBoundingClientRect().bottom,
                );
                expect(
                  gap,
                  'blank band above the keyboard (px)',
                ).toBeLessThanOrEqual(8);
                await expect(composer).toBeFocused();
              }
            }
            if (scene === 'agent-pending' || scene === 'agent-abandon') {
              const mentionScout = async () => {
                await composer.click();
                await composer.pressSequentially('@');
                await roomRegion
                  .getByRole('option', { name: /^Scout Agent @scout\b/ })
                  .click();
              };
              await mentionScout();
              await composer.fill('Check the pricing copy against the plan.');
              await roomRegion
                .getByRole('button', { name: 'Ask Scout', exact: true })
                .click();
              if (scene === 'agent-pending') {
                await expect(
                  roomRegion.getByText(
                    'Agent is working. Its answer will appear in the Room.',
                  ),
                ).toBeVisible();
                // A follow-up for the same Agent waits; Ask is disabled.
                await mentionScout();
                await composer.fill('Also check the FAQ links.');
                await expect(
                  roomRegion.getByRole('button', {
                    name: 'Waiting for Scout…',
                  }),
                ).toBeDisabled();
                await expect(
                  roomRegion
                    .locator('.room-composer__status')
                    .getByText('Waiting for Scout…'),
                ).toBeVisible();
              } else {
                await expect(
                  roomRegion.getByText(/Agent request not confirmed/),
                ).toBeVisible();
                await roomRegion
                  .getByRole('button', { name: 'Abandon this request' })
                  .click();
                const dialog = page.getByRole('dialog', {
                  name: 'Stop tracking this request?',
                });
                await expect(dialog).toBeVisible();
                await expect(
                  dialog.getByRole('button', { name: 'Cancel', exact: true }),
                ).toBeFocused();
                if (viewport.width === MOBILE.width) {
                  await expectTouchTarget(
                    dialog.getByRole('button', { name: 'Cancel', exact: true }),
                    'Cancel',
                  );
                  await expectTouchTarget(
                    dialog.getByRole('button', {
                      name: 'Stop tracking',
                      exact: true,
                    }),
                    'Stop tracking',
                  );
                }
              }
            }
            if (scene === 'channels') {
              // #4792 on the shared conversation: switch to #design, keep a
              // draft across a real reload, then show the channel list over
              // that channel's conversation.
              const phone = viewport.width === MOBILE.width;
              // On a phone the switcher is in the channel's ⋯ sheet (#4795).
              const openChannels = async () => {
                if (phone) {
                  await roomRegion
                    .getByRole('button', { name: 'Channel options' })
                    .click();
                  await page
                    .getByRole('dialog', { name: /^#/ })
                    .getByRole('button', { name: 'Switch channel' })
                    .click();
                } else
                  await roomRegion
                    .getByRole('button', { name: /switch channel$/ })
                    .click();
                return page.getByRole('dialog', { name: 'Channels' });
              };
              const expectChannel = (region: Locator, name: string) =>
                expect(
                  phone
                    ? region.getByRole('heading', { level: 2, name })
                    : region.getByRole('button', {
                        name: new RegExp(`^${name}\\b.*switch channel$`),
                      }),
                ).toBeVisible();
              const list = await openChannels();
              await list
                .getByRole('button', { name: 'design', exact: true })
                .click();
              await expectChannel(roomRegion, 'design');
              await expect(
                roomRegion.getByText('New checkout screens are up for review.'),
              ).toBeVisible();
              const draftText = 'Shorter CTA: “Pay now”';
              await composer.fill(draftText);
              await page.reload();
              const reloaded = page.getByRole('region', {
                name: 'Project room',
              });
              await expectChannel(reloaded, 'design');
              await expect(
                reloaded.getByRole('textbox', { name: /^Message/ }),
              ).toHaveValue(draftText);
              await page.evaluate(
                (selected) =>
                  document.documentElement.setAttribute('data-theme', selected),
                theme,
              );
              if (viewport.width === MOBILE.width) {
                // #4810's keyboard keep-above, inside a non-default channel:
                // the focused composer and Send stay above a 300px keyboard.
                const field = reloaded.getByRole('textbox', {
                  name: /^Message/,
                });
                await field.click();
                await emulateKeyboard(page, 300);
                const send = reloaded.getByRole('button', { name: /^Send/ });
                await expect
                  .poll(
                    async () => {
                      const box = await send.boundingBox();
                      const visible = await page.evaluate(
                        () =>
                          window.visualViewport!.offsetTop +
                          window.visualViewport!.height,
                      );
                      return box ? box.y + box.height - visible : Infinity;
                    },
                    { message: 'Send ends below the visible viewport (px)' },
                  )
                  .toBeLessThanOrEqual(0);
                await expect(field).toBeFocused();
                await expect(field).toHaveValue(draftText);
                await emulateKeyboard(page, 0);
              }
              const reopened = await openChannels();
              await expect(
                reopened.getByRole('button', { name: 'design', exact: true }),
              ).toBeFocused();
              if (viewport.width === MOBILE.width)
                await expectTouchTarget(
                  reopened.getByRole('button', {
                    name: 'launch-plan',
                    exact: true,
                  }),
                  'Channel row',
                );
            }
            if (scene === 'short' && viewport.width === MOBILE.width) {
              // A real reload mints a new activation epoch; the draft is
              // keyed by the reload partition and survives (#4810 review 1).
              const draftText = 'Draft that survives a reload';
              await composer.fill(draftText);
              await page.reload();
              await expect(
                page
                  .getByRole('region', { name: 'Project room', exact: true })
                  .getByRole('textbox', { name: /^Message/ }),
              ).toHaveValue(draftText);
              // Boot re-applies the saved theme; set the scene's after it.
              await page.evaluate(
                (selected) =>
                  document.documentElement.setAttribute('data-theme', selected),
                theme,
              );
            }
            const messageRow = (text: string) =>
              conversation
                .locator('.room-row')
                .filter({ has: page.getByText(text, { exact: true }) });
            if (scene === 'reactions') {
              const pill = conversation.getByRole('button', {
                name: '🙏 3: You, Priya Natarajan and Jonas Berg',
              });
              await expect(pill).toHaveAttribute('aria-pressed', 'true');
              await expect(
                conversation.getByRole('button', {
                  name: '👀 1: Jonas Berg',
                }),
              ).toHaveAttribute('aria-pressed', 'false');
              if (viewport.width === DESKTOP.width) {
                // Who reacted: the pill's tooltip. Keyboard focus shows it as
                // hover does, and survives the capture's resting pointer.
                await pill.focus();
                await expect(
                  conversation.getByRole('tooltip', {
                    name: 'You, Priya Natarajan and Jonas Berg',
                  }),
                ).toBeVisible();
              } else {
                await expectTouchTarget(pill, 'Reaction pill');
                // The phone's actions are a labelled menu behind ⋯ (no
                // tooltips on touch): full-width 44px rows, Delete last and
                // destructive, focus moved in.
                const own = messageRow(
                  'Good catch. Jonas, can you update both before we ship?',
                );
                const more = own.getByRole('button', { name: /^More actions/ });
                await expectTouchTarget(more, 'More actions');
                await more.click();
                const menu = page.getByRole('menu');
                await expect(menu.getByRole('menuitem')).toHaveText([
                  'React',
                  // In the channel, Reply opens the message's thread (#4795).
                  'Reply in thread',
                  'Edit',
                  'Who reacted',
                  'Delete',
                ]);
                await expect(
                  menu.getByRole('menuitem', { name: 'React', exact: true }),
                ).toBeFocused();
                const menuBox = await menu.boundingBox();
                for (const item of await menu.getByRole('menuitem').all()) {
                  const box = await item.boundingBox();
                  expect(
                    Math.round(box!.height),
                    'menu row height',
                  ).toBeGreaterThanOrEqual(44);
                  expect(box!.width, 'menu row spans the menu').toBeGreaterThan(
                    menuBox!.width - 24,
                  );
                }
                await expect(
                  menu.getByRole('menuitem', { name: 'Delete', exact: true }),
                ).toHaveClass(/action-overflow__row--danger/);
              }
            }
            if (scene === 'reaction-picker') {
              const target = messageRow(
                'Morning! The pricing page copy is ready for review.',
              );
              if (viewport.width === DESKTOP.width) {
                await target.hover();
                await target
                  .getByRole('button', { name: 'React to Jonas Berg' })
                  .click();
              } else {
                await target
                  .getByRole('button', { name: /^More actions/ })
                  .click();
                await page
                  .getByRole('menu')
                  .getByRole('menuitem', { name: 'React', exact: true })
                  .click();
              }
              const picker = page.getByRole('dialog', { name: 'Add reaction' });
              await expect(picker).toBeVisible();
              closeRoomDialogs = async () => {
                await picker
                  .getByRole('button', { name: 'Close reactions', exact: true })
                  .click({ timeout: 5000 });
                await expect(picker).toBeHidden();
                await waitForRoomDialogHistory(page);
              };
              await expect(
                picker.getByRole('heading', { name: 'Recent' }),
              ).toBeVisible();
              if (viewport.width === MOBILE.width) {
                await expectTouchTarget(
                  picker.getByRole('button', { name: '👍' }).first(),
                  'Picker emoji',
                );
                // A sheet over the conversation, not a full-screen takeover.
                const sheet = await page
                  .locator('.room-emoji-picker')
                  .boundingBox();
                expect(sheet!.y, 'picker sheet top (px)').toBeGreaterThan(
                  MOBILE.height * 0.2,
                );
              } else {
                // Search narrows the catalogue as the person types.
                await picker.getByRole('searchbox').fill('par');
                await expect(
                  picker.getByRole('button', { name: '🎉' }),
                ).toBeVisible();
                await picker.getByRole('searchbox').fill('');
              }
            }
            if (scene === 'edited') {
              await expect(
                messageRow(
                  'I kept the three tiers and moved the FAQ under the comparison table.',
                ).getByText('edited', { exact: true }),
              ).toBeVisible();
              // Up in an empty composer edits your last message (#4793).
              await composer.click();
              await composer.press('ArrowUp');
              await expect(
                roomRegion.getByText('Editing message'),
              ).toBeVisible();
              await expect(composer).toHaveValue(
                'Good catch. Jonas, can you update both numbers before we ship?',
              );
              await expect(
                roomRegion.getByRole('button', { name: 'Save edit' }),
              ).toBeDisabled();
            }
            if (scene === 'deleted') {
              // The deleted message keeps its place, takes no actions, and
              // its thread stays reachable from it (#4797 with #4795).
              const tombstone = conversation
                .locator('.room-row')
                .filter({ has: page.getByText('Message deleted') });
              await expect(tombstone).toBeVisible();
              await expect(
                tombstone.getByRole('button', { name: /^More actions/ }),
              ).toHaveCount(0);
              const summary = tombstone.getByRole('button', {
                name: /1 reply/,
              });
              await expect(summary).toBeVisible();
              if (viewport.width === MOBILE.width) {
                // The phone's thread page: the tombstone as its root, the
                // reply under it.
                await summary.click();
                const threadList = roomRegion.getByRole('list', {
                  name: 'Thread',
                });
                await expect(
                  threadList.getByText('Message deleted'),
                ).toBeVisible();
                await expect(
                  threadList.getByText(
                    'Which FAQ do you mean, the billing one?',
                  ),
                ).toBeVisible();
                await expect(
                  roomRegion.getByRole('textbox', { name: 'Reply in thread' }),
                ).toBeVisible();
              }
            }
            if (scene === 'attachment') {
              await expect(
                conversation.getByRole('img', { name: 'pricing-table.png' }),
              ).toBeVisible();
              const file = conversation.getByRole('link', {
                name: 'plan-limits.pdf',
              });
              await expect(file).toBeVisible();
              if (viewport.width === MOBILE.width) {
                await expectTouchTarget(file, 'Attached file');
                await expectTouchTarget(
                  conversation.getByRole('link', {
                    name: 'Open pricing-table.png',
                  }),
                  'Attached image',
                );
              }
              // A file staged in the shared composer, about to be sent.
              await roomRegion.locator('input[type="file"]').setInputFiles({
                name: 'checkout-flow.png',
                mimeType: 'image/png',
                buffer: readFileSync(
                  new URL(
                    '../docs/design/media/browser-device-ux-browser-390.png',
                    import.meta.url,
                  ),
                ),
              });
              // The staged image's thumbnail is its Preview button (the image
              // inside is decorative).
              await expect(
                roomRegion.getByRole('button', {
                  name: 'Preview checkout-flow.png',
                }),
              ).toBeVisible();
              await expect(
                roomRegion.getByRole('button', { name: 'Send message' }),
              ).toBeEnabled();
            }
            if (scene === 'new-messages' && fixture) {
              const box = await roomRegion
                .locator('.room-conversation__scroller')
                .boundingBox();
              expect(box).not.toBeNull();
              await page.mouse.move(
                box!.x + box!.width / 2,
                box!.y + box!.height / 2,
              );
              // Far enough to stop following, near enough to see the divider.
              await page.mouse.wheel(0, -240);
              await expect(
                roomRegion.getByRole('button', { name: /Jump to latest/ }),
              ).toBeVisible();
              fixture.deliver();
              await expect(
                conversation.getByText('Release notes are drafted.'),
              ).toHaveCount(1);
              const jump = roomRegion.getByRole('button', {
                name: `${fixture.arrivals} new messages`,
                exact: false,
              });
              await expect(jump).toBeVisible();
              // Read down to the divider without reaching the end.
              const divider = conversation.locator('.room-divider--unread');
              for (let step = 0; step < 12; step += 1) {
                if (await divider.isVisible()) {
                  const shown = await divider.evaluate((element) => {
                    const box = element.getBoundingClientRect();
                    const port = element
                      .closest('.room-conversation__scroller')!
                      .getBoundingClientRect();
                    return box.bottom <= port.bottom - 64;
                  });
                  if (shown) break;
                }
                await page.mouse.wheel(0, 60);
                await page.waitForTimeout(80);
              }
              await expect(divider).toBeInViewport();
              await expect(jump).toBeVisible();
              if (viewport.width === MOBILE.width) {
                // On a phone the jump control covers no message (#4810 review 8).
                const pill = await jump.boundingBox();
                expect(pill).not.toBeNull();
                const port = await roomRegion
                  .locator('.room-conversation__scroller')
                  .boundingBox();
                const bodies = await conversation
                  .locator('.room-row__main')
                  .evaluateAll((nodes) =>
                    nodes.map((node) => {
                      const box = node.getBoundingClientRect();
                      return {
                        x: box.x,
                        y: box.y,
                        width: box.width,
                        height: box.height,
                      };
                    }),
                  );
                // Only what the list shows can be covered: clip to its port.
                const covered = bodies
                  .map((body) => {
                    const top = Math.max(body.y, port!.y);
                    const bottom = Math.min(
                      body.y + body.height,
                      port!.y + port!.height,
                    );
                    return { ...body, y: top, height: bottom - top };
                  })
                  .filter((body) => body.height > 1 && overlaps(body, pill!));
                expect(covered, 'jump control covers message text').toEqual([]);
              }
              // A resting desktop pointer would hold a row's hover bar open.
              await page.mouse.move(0, 0);
            }
            await expectSeparateFaces();
          },
          async afterAudit() {
            const close = closeRoomDialogs;
            closeRoomDialogs = undefined;
            await close?.();
          },
          async cleanup() {
            // After a failed capture a dialog can still be open; it went with
            // the page.
            closeRoomDialogs = undefined;
            await runCleanups([
              async () => fixture?.cleanup(),
              async () => restoreHandshake?.(),
              async () => cleanupTask?.(),
              async () => {
                if (!created) return;
                const removed = await request.delete(
                  `${resolveE2EApiBase()}/api/projects/${slug}`,
                );
                expect(removed.ok()).toBe(true);
              },
            ]);
          },
        };
        return screen;
      }),
    ),
  );
}

/**
 * #5063: `#general` with its coordinator, at 1440 and 390 in both themes: a
 * routed reply with its suggested-Tasks card (one Task done, two to start,
 * so Start all shows), a settled Task's result and the coordinator bar. The
 * `project-room-coordinator` preview is turned on on the e2e Station and the
 * handshake advertises `projectRoomCoordinator`; the room and its card come
 * from the room fixture.
 */
function roomCoordinatorScreens(): Screen[] {
  return (['dark', 'light'] as const).flatMap((theme) =>
    [DESKTOP, MOBILE].map((viewport): Screen => {
      const width = viewport.width === DESKTOP.width ? 'desktop' : 'mobile';
      const slug = `gallery-coordinator-${theme}-${viewport.width}`;
      let request: ReturnType<typeof createAuthenticatedE2ERequest>;
      let created = false;
      let previousPreview: boolean | undefined;
      let fixture:
        | Awaited<ReturnType<typeof installProjectRoomFixture>>
        | undefined;
      let restoreHandshake: (() => Promise<void>) | undefined;
      return {
        name: `room-coordinator-${theme}-${width}`,
        title: `Project room coordinator — ${theme}, ${viewport.width}px`,
        path: `/projects/${slug}?section=room`,
        viewport,
        async beforeGoto(page) {
          request = createAuthenticatedE2ERequest(page.request);
          const previews = await request.get(
            `${resolveE2EApiBase()}/api/feature-previews`,
          );
          expect(previews.ok()).toBe(true);
          const preview = (await previews.json()).data.find(
            (item: { id: string }) => item.id === 'project-room-coordinator',
          );
          expect(preview).toBeDefined();
          previousPreview = preview.enabled;
          const enabled = await request.put(
            `${resolveE2EApiBase()}/api/feature-previews/project-room-coordinator`,
            { data: { enabled: true } },
          );
          expect(enabled.ok()).toBe(true);
          const response = await request.post(
            `${resolveE2EApiBase()}/api/projects`,
            { data: { name: 'Onboarding revamp', slug } },
          );
          expect(response.ok()).toBe(true);
          created = true;
          const project = (await response.json()).data;
          restoreHandshake = await withRoute(
            page,
            '**/.well-known/station/v1',
            (route) =>
              fulfillGalleryStationHandshake(route, false, {
                projectRoomMessageActions: true,
                projectRoomCoordinator: true,
              }),
          );
          fixture = await installProjectRoomFixture(page, {
            slug,
            projectId: project.id,
            scene: 'coordinator',
          });
        },
        async afterGoto(page) {
          await page.evaluate(
            (selected) =>
              document.documentElement.setAttribute('data-theme', selected),
            theme,
          );
          const roomRegion = page.getByRole('region', {
            name: 'Project room',
            exact: true,
          });
          await expect(roomRegion).toBeVisible();
          const card = roomRegion.getByRole('region', {
            name: 'Suggested Tasks, 3',
          });
          await expect(card).toBeVisible();
          await expect(card.getByText('Idle')).toBeVisible();
          await expect(
            card.getByRole('button', {
              name: 'Start Document the redirect flag',
            }),
          ).toBeVisible();
          const startAll = card.getByRole('button', { name: 'Start all 2' });
          await expect(startAll).toBeVisible();
          await expect(
            roomRegion.getByText('0 working · 0 waiting · up to 2 at once'),
          ).toBeVisible();
          const sweep = roomRegion.getByRole('button', {
            name: 'Status sweep',
          });
          await expect(sweep).toBeVisible();
          await expect(
            roomRegion.getByText('Task finished:', { exact: false }),
          ).toBeVisible();
          if (viewport.width === MOBILE.width) {
            await expectTouchTarget(startAll, 'Start all');
            await expectTouchTarget(sweep, 'Status sweep');
          }
          // The card's own row sits in view for the shot.
          await card.scrollIntoViewIfNeeded();
          await page.mouse.move(0, 0);
        },
        async cleanup() {
          await runCleanups([
            async () => fixture?.cleanup(),
            async () => restoreHandshake?.(),
            async () => {
              if (!created) return;
              const removed = await request.delete(
                `${resolveE2EApiBase()}/api/projects/${slug}`,
              );
              expect(removed.ok()).toBe(true);
            },
            async () => {
              if (previousPreview === undefined) return;
              const restored = await request.put(
                `${resolveE2EApiBase()}/api/feature-previews/project-room-coordinator`,
                { data: { enabled: previousPreview } },
              );
              expect(restored.ok()).toBe(true);
            },
          ]);
        },
      };
    }),
  );
}

/**
 * Channel navigation (#4794, #4795): an expanded Project in the sidebar or
 * phone drawer, a channel opened by its address, and a thread. Unread state
 * comes from the read-marker fixture.
 */
const CHANNEL_NAV_SCENES = [
  'list',
  'conversation',
  'thread',
  'rail',
  'attention',
] as const;
const PHONE_PAGE = { width: MOBILE.width, height: 1200 } as const;
const DESKTOP_CHANNEL_LIST_PAGE = {
  width: DESKTOP.width,
  height: 1500,
} as const;

function channelNavigationScreens(): Screen[] {
  return CHANNEL_NAV_SCENES.flatMap((scene) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      (scene === 'rail'
        ? [DESKTOP]
        : [DESKTOP, scene === 'list' ? PHONE_PAGE : MOBILE]
      ).map((viewport): Screen => {
        const width = viewport.width === DESKTOP.width ? 'desktop' : 'mobile';
        const phone = viewport.width === MOBILE.width;
        const slug = `gallery-channels-${scene}-${theme}-${viewport.width}`;
        const other = `${slug}-site`;
        let request: ReturnType<typeof createAuthenticatedE2ERequest>;
        const created: string[] = [];
        const cleanups: (() => Promise<void>)[] = [];
        const query =
          scene === 'conversation'
            ? `?section=room&channel=${GALLERY_DESIGN_ROOM_ID}`
            : scene === 'thread'
              ? `?section=room&thread=${NAVIGATION_THREAD_ROOT}`
              : '';
        const screen: Screen = {
          name: `channel-nav-${scene}-${theme}-${width}`,
          title: `Channel navigation, ${scene} — ${theme}, ${viewport.width}px`,
          path: scene === 'attention' ? '/' : `/projects/${slug}${query}`,
          viewport:
            !phone && (scene === 'list' || scene === 'rail')
              ? DESKTOP_CHANNEL_LIST_PAGE
              : viewport,
          ...(scene === 'rail' || scene === 'attention'
            ? { captureTheme: theme }
            : {}),
          async beforeGoto(page) {
            request = createAuthenticatedE2ERequest(page.request);
            const createProject = async (name: string, projectSlug: string) => {
              const response = await request.post(
                `${resolveE2EApiBase()}/api/projects`,
                { data: { name, slug: projectSlug } },
              );
              expect(response.ok()).toBe(true);
              created.push(projectSlug);
              return (await response.json()).data as { id: string };
            };
            const project = await createProject('Onboarding revamp', slug);
            // A second Project stays collapsed in the sidebar.
            await createProject('Kontour site', other);
            if (scene !== 'attention') {
              const room = await installProjectRoomFixture(page, {
                slug,
                projectId: project.id,
                scene: 'navigation',
              });
              cleanups.push(room.cleanup);
              const conversations = await installProjectConversationsFixture(
                page,
                { slug, projectId: project.id },
              );
              cleanups.push(conversations.cleanup);
            }
            if (scene === 'rail' || scene === 'attention') {
              const pattern = '**/api/attention*';
              const handler = (route: Route) =>
                route.request().method() !== 'GET'
                  ? rejectUnexpectedFixtureRequest(route)
                  : route.fulfill({
                      json: {
                        success: true,
                        data: {
                          pendingCount: 1,
                          needsYouCount: 1,
                          needsYouCountByProject: { [slug]: 1 },
                          items: [
                            {
                              id: 'approval:gallery-sidebar',
                              kind: 'approval',
                              title: 'Approve workspace check',
                              projectSlug: slug,
                              createdAt: '2026-10-20T12:00:00Z',
                              updatedAt: '2026-10-20T12:00:00Z',
                              source: {
                                notificationId: 'gallery-sidebar',
                                notificationSource: 'approval-inbox',
                              },
                              actions: [],
                            },
                          ],
                        },
                      },
                    });
              await page.route(pattern, handler);
              cleanups.push(() => page.unroute(pattern, handler));
            }
          },
          async afterGoto(page) {
            await page.evaluate(
              (selected) =>
                document.documentElement.setAttribute('data-theme', selected),
              theme,
            );
            const sidebar = page.getByRole('navigation', {
              name: phone ? 'Mobile navigation' : 'Primary navigation',
            });
            // The read-marker fixture supplies the unread state.
            const expectProjectList = async (list: Locator) => {
              await expect(
                list.getByRole('button', { name: 'general, 3 unread' }),
              ).toHaveClass(/conversation-list__row--unread/);
              await expect(
                list.getByRole('button', { name: 'design', exact: true }),
              ).toBeVisible();
              await expect(
                list.getByRole('button', { name: /, Task room\b/ }),
              ).toHaveCount(0);
            };
            const room = page.getByRole('region', {
              name: 'Project room',
              exact: true,
            });
            if (scene === 'conversation' || scene === 'thread') {
              await expect(room).toBeVisible();
              if (phone) {
                const field = room.getByRole('textbox', {
                  name:
                    scene === 'thread'
                      ? 'Reply in thread'
                      : 'Message the project',
                  exact: true,
                });
                await expect(field).toBeVisible();
                expect(
                  await field.evaluate((el) =>
                    parseFloat(getComputedStyle(el).fontSize),
                  ),
                ).toBeGreaterThanOrEqual(16);
              }
              if (scene === 'conversation') {
                await expect(
                  room.getByText('New checkout screens are up for review.'),
                ).toBeVisible();
                if (phone) {
                  await expect(
                    room.getByRole('heading', { level: 2, name: 'design' }),
                  ).toBeVisible();
                  await expectTouchTarget(
                    room.getByRole('button', {
                      name: 'Back to Onboarding revamp',
                    }),
                    'Back',
                  );
                  await expectTouchTarget(
                    room.getByRole('button', { name: 'Channel options' }),
                    'Channel options',
                  );
                } else {
                  // Opening #design marked it read: the sidebar's row is
                  // current and plain.
                  const row = sidebar.getByRole('button', {
                    name: 'design',
                    exact: true,
                  });
                  await expect(row).toHaveAttribute('aria-current', 'page');
                  await expect(row).not.toHaveClass(
                    /conversation-list__row--unread/,
                  );
                }
              } else {
                await expect(
                  room.getByText('Both fixes are in the branch now.'),
                ).toBeVisible();
                await expect(
                  room.getByRole('heading', { name: 'Thread' }),
                ).toBeVisible();
                await expect(
                  room.getByRole('textbox', { name: 'Reply in thread' }),
                ).toBeVisible();
              }
              await page.mouse.move(0, 0);
              return;
            }
            if (scene === 'rail' || scene === 'attention') {
              if (scene === 'rail') {
                const collapse = page.getByRole('button', {
                  name: 'Collapse workspace map',
                });
                const expand = page.getByRole('button', {
                  name: 'Expand workspace map',
                });
                // Open, so an earlier rail screen put its own state back.
                await expect(collapse).toBeVisible();
                await collapse.click();
                // The map's state is stored on the device, for every later
                // screen. The app is gone by cleanup, so put that value back.
                cleanups.push(() =>
                  page.evaluate(() => {
                    const key = 'station-device-settings-v1';
                    const envelope = JSON.parse(
                      localStorage.getItem(key) ?? '{}',
                    );
                    if (envelope.values)
                      delete envelope.values.projectSidebarCollapsed;
                    localStorage.setItem(key, JSON.stringify(envelope));
                  }),
                );
                await expect(expand).toBeVisible();
                const project = page.getByRole('button', {
                  name: /^Onboarding revamp views/,
                });
                await expect(project).toHaveAccessibleName(/Needs you: 1/);
                const projectRow = sidebar
                  .locator('.sidebar__project-row')
                  .filter({ has: project });
                // The narrow panel shows a dot, not the count, in the badges
                // beside the Project's button.
                await expect(
                  projectRow.locator(
                    '.sidebar__rail-project-badges .nav-row__dot',
                  ),
                ).toBeVisible();
                await project.click();
                const views = page.getByRole('dialog', {
                  name: 'Onboarding revamp views',
                });
                await expectProjectList(views);
                await expect(
                  views.locator('[data-conversation-row][tabindex="0"]'),
                ).toHaveCount(1);
              } else {
                if (phone)
                  await page
                    .getByRole('button', { name: 'Toggle menu' })
                    .click();
                const project = sidebar.getByTitle('Open Onboarding revamp', {
                  exact: true,
                });
                await expect(project).toHaveAccessibleName(
                  /Onboarding revamp.*Needs you: 1/,
                );
                await expect(
                  project.getByText('1', { exact: true }),
                ).toBeVisible();
                await expect(
                  sidebar.getByTitle('Open Kontour site', { exact: true }),
                ).not.toHaveAccessibleName(/Needs you/);
              }
              await page.mouse.move(0, 0);
              return;
            }
            if (phone) {
              await page.getByRole('button', { name: 'Toggle menu' }).click();
              await expectProjectList(sidebar);
              await expectTouchTarget(
                sidebar.getByRole('button', { name: 'design', exact: true }),
                'Channel row',
              );
            } else {
              await expectProjectList(sidebar);
              // The other Project stays collapsed: no rows of its own.
              await expect(
                sidebar.getByRole('button', {
                  name: 'Kontour site',
                  exact: true,
                }),
              ).toBeVisible();
              await expect(
                sidebar.getByRole('list', { name: 'Channels' }),
              ).toHaveCount(1);
            }
            await page.mouse.move(0, 0);
          },
          async cleanup() {
            await runCleanups([
              ...cleanups.splice(0),
              ...created.splice(0).map((projectSlug) => async () => {
                const removed = await request.delete(
                  `${resolveE2EApiBase()}/api/projects/${projectSlug}`,
                );
                expect(removed.ok()).toBe(true);
              }),
            ]);
          },
        };
        return screen;
      }),
    ),
  );
}

function withProjectGalleryIdentity(page: Page) {
  return withRoute(page, '**/api/auth/status', async (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    await route.fulfill({
      json: {
        authenticated: true,
        user: { alias: 'fixture', name: 'Gallery operator' },
      },
    });
  });
}

function projectLibraryScreens(): Screen[] {
  const states = [
    'library',
    'library-empty',
    'library-error',
    'library-recovered',
    'library-full',
    'files-top',
    'knowledge-libraries-connect',
    'knowledge-libraries-disconnect',
    'knowledge-libraries-attach',
    'knowledge-libraries-read-only',
    'knowledge-libraries-error',
  ] as const;
  return states.flatMap(projectLibraryStateScreens);
}

function projectLibraryStateScreens(state: string): Screen[] {
  const capturesKnowledgeLibraries = state.startsWith('knowledge-libraries-');
  return (['dark', 'light'] as const).flatMap((theme) =>
    [DESKTOP, MOBILE].map((device): Screen => {
      const width = device.width === DESKTOP.width ? 'desktop' : 'mobile';
      const viewport =
        device === DESKTOP ? { width: DESKTOP.width, height: 3000 } : device;
      const slug = `gallery-${state}-${theme}-${device.width}`;
      let request: ReturnType<typeof createAuthenticatedE2ERequest>;
      let createdProjectSlug: string | undefined;
      let recovered = false;
      const cleanups: (() => Promise<void>)[] = [];
      const screen: Screen = {
        name: `project-${state}-${theme}-${width}`,
        title: `Project ${state} — ${theme}, ${viewport.width}px`,
        path: `/projects/${slug}/files`,
        viewport,
        async beforeGoto(page) {
          request = createAuthenticatedE2ERequest(page.request);
          cleanups.push(await withProjectGalleryIdentity(page));
          const project = await request.post(
            `${resolveE2EApiBase()}/api/projects`,
            { data: { name: 'Quarterly research', slug } },
          );
          expect(project.ok()).toBe(true);
          createdProjectSlug = slug;
          const fixture = (await project.json()).data;
          const projectId = fixture.id as string;
          if (capturesKnowledgeLibraries) {
            cleanups.push(
              ...(await withGalleryKnowledgeLibraries(
                page,
                state,
                slug,
                projectId,
              )),
            );
          }
          cleanups.push(
            await withRoute(page, `**/api/projects/${slug}`, (route) => {
              if (route.request().method() !== 'GET')
                return rejectUnexpectedFixtureRequest(route);
              return route.fulfill({
                json: {
                  success: true,
                  data: { ...fixture, workingDirectory: '/work/research' },
                },
              });
            }),
          );
          // The Library mounts only when the host advertises it; the
          // gallery's shared handshake advertises nothing by default.
          cleanups.push(
            await withRoute(page, '**/.well-known/station/v1', (route) =>
              fulfillGalleryStationHandshake(route, false, {
                projectLibrary: true,
              }),
            ),
          );
          cleanups.push(
            await withRoute(
              page,
              `**/api/projects/${slug}/library`,
              async (route) => {
                if (route.request().method() !== 'GET')
                  return rejectUnexpectedFixtureRequest(route);
                if (
                  state === 'library-error' ||
                  (state === 'library-recovered' && !recovered)
                ) {
                  return route.fulfill({
                    status: 503,
                    json: { success: false, error: 'Library unavailable.' },
                  });
                }
                await route.fulfill({
                  json: {
                    success: true,
                    data: {
                      version: 'project-library/v1',
                      projectId,
                      partial: false,
                      truncated: false,
                      items:
                        state === 'library' || state === 'library-full'
                          ? [
                              {
                                kind: 'upload',
                                relativePath: 'sources/interview-notes.md',
                                byteLength: 18_432,
                                mediaType: 'text/markdown',
                                modifiedAt: '2026-11-14T16:20:00.000Z',
                              },
                              {
                                kind: 'task-output',
                                outputId: 'gallery-output-report',
                                taskId: 'gallery-task-report',
                                title: 'Findings report',
                                fileName: 'findings-report.md',
                                sourcePath: 'out/findings-report.md',
                                mediaType: 'text/markdown',
                                byteLength: 9_216,
                                contentAvailable: true,
                                createdAt: '2026-11-13T11:05:00.000Z',
                                task: {
                                  state: 'present',
                                  title: 'Summarize the customer interviews',
                                },
                              },
                              {
                                kind: 'task-output',
                                outputId: 'gallery-output-draft',
                                taskId: 'gallery-task-deleted',
                                title: 'Early draft',
                                fileName: 'early-draft.txt',
                                sourcePath: 'early-draft.txt',
                                mediaType: 'text/plain',
                                byteLength: 2_048,
                                contentAvailable: true,
                                createdAt: '2026-11-02T09:40:00.000Z',
                                task: { state: 'orphaned' },
                              },
                            ]
                          : [],
                    },
                  },
                });
              },
            ),
          );
          if (state === 'library-full') {
            cleanups.push(
              await withRoute(
                page,
                `**/api/projects/${slug}/library/uploads?*`,
                (route) => {
                  if (route.request().method() !== 'PUT')
                    return rejectUnexpectedFixtureRequest(route);
                  return route.fulfill({
                    status: 413,
                    json: {
                      success: false,
                      persisted: false,
                      code: 'library-full',
                      error:
                        "This project's Library is full (2 GB or 2,000 files).",
                    },
                  });
                },
              ),
            );
          }
        },
        async afterGoto(page) {
          await page.evaluate(
            (selected) =>
              document.documentElement.setAttribute('data-theme', selected),
            theme,
          );
          const files = page.getByRole('region', {
            name: 'Files',
            exact: true,
          });
          const folder = files.getByRole('heading', {
            name: 'Folder and repositories',
          });
          await expect(folder).toBeVisible();
          const gutter = await files
            .locator(':scope > [data-page-section]')
            .first()
            .boundingBox();
          expect(gutter?.x).toBeGreaterThanOrEqual(16);
          // Only a connected library the operator manages accepts imports.
          await expect(
            files.getByRole('button', {
              name: 'Import documents',
              exact: true,
            }),
          ).toHaveCount(state === 'knowledge-libraries-disconnect' ? 1 : 0);
          if (capturesKnowledgeLibraries) {
            await showGalleryKnowledgeLibraries(
              files,
              state,
              width === 'mobile',
            );
            return;
          }
          if (state === 'files-top') {
            await expect(
              files.getByText('/work/research', { exact: true }),
            ).toBeVisible();
            await expect(
              files.getByRole('button', { name: 'Browse files' }),
            ).toBeVisible();
            return;
          }
          if (state === 'library-error' || state === 'library-recovered') {
            const failure = files.getByText("Couldn't load the Library");
            await expect(failure).toBeVisible();
            await failure.scrollIntoViewIfNeeded();
            const retry = files
              .getByRole('button', { name: 'Retry', exact: true })
              .first();
            await expect(retry).toBeVisible();
            if (state === 'library-recovered') {
              recovered = true;
              await retry.click();
              await expect(
                files.getByText('This Library is empty', { exact: true }),
              ).toBeVisible();
            }
            return;
          }
          if (state === 'library-empty') {
            const empty = files.getByText('This Library is empty', {
              exact: true,
            });
            await expect(empty).toBeVisible();
            await empty.scrollIntoViewIfNeeded();
            return;
          }
          if (state === 'library-full') {
            await expect(
              files
                .getByRole('list', { name: 'Library files' })
                .getByRole('listitem'),
            ).toHaveCount(3);
            await files.getByLabel('Choose files to add').setInputFiles({
              name: 'interview-notes.md',
              mimeType: 'text/markdown',
              buffer: Buffer.from('Fixture notes'),
            });
            const refusal = files.getByText(
              'Library is full (2 GB or 2,000 files)',
              { exact: true },
            );
            await expect(refusal).toBeVisible();
            await refusal.scrollIntoViewIfNeeded();
            return;
          }
          const list = page.getByRole('list', { name: 'Library files' });
          await expect(list).toBeVisible();
          await expect(list.getByText('Orphaned')).toBeVisible();
          await expect(
            list.getByRole('button', {
              name: 'From Summarize the customer interviews',
            }),
          ).toBeVisible();
          await list.scrollIntoViewIfNeeded();
          await page.mouse.move(0, 0);
        },
        async cleanup() {
          await runCleanups([
            ...cleanups.splice(0),
            async () => {
              if (!createdProjectSlug) return;
              const removed = await request.delete(
                `${resolveE2EApiBase()}/api/projects/${createdProjectSlug}`,
              );
              expect(removed.ok()).toBe(true);
              createdProjectSlug = undefined;
            },
          ]);
        },
      };
      return screen;
    }),
  );
}

async function withGalleryKnowledgeLibraries(
  page: Page,
  state: string,
  slug: string,
  projectId: string,
) {
  const readOnly = state === 'knowledge-libraries-read-only';
  const attach = state === 'knowledge-libraries-attach';
  const displayName = attach ? 'Research archive' : 'Research notes';
  const root = {
    id: 'root:fixture-research',
    scope: { kind: 'project', projectSlug: slug },
    ...(!attach && { projectId, registrationId: 'fixture-research' }),
    adapterId: 'kit-default-store',
    displayName,
    ...(!readOnly && { storeRoot: '/work/research-notes' }),
    createdAt: '2026-11-14T16:20:00.000Z',
  };
  return [
    await withRoute(page, '**/api/knowledge/roots', (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      if (state === 'knowledge-libraries-error')
        return route.fulfill({
          status: 503,
          json: {
            success: false,
            error: 'Knowledge libraries could not be loaded.',
          },
        });
      return route.fulfill({
        json: {
          success: true,
          data: state === 'knowledge-libraries-connect' ? [] : [root],
        },
      });
    }),
    await withRoute(page, '**/api/knowledge/adapters', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: {
              success: true,
              data: [
                {
                  id: 'kit-default-store',
                  displayName: 'Station file library',
                },
              ],
            },
          })
        : rejectUnexpectedFixtureRequest(route),
    ),
    await withRoute(page, '**/api/knowledge/capabilities', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: {
              success: true,
              data: {
                canManageSources: !readOnly,
                canAttachLegacy: !readOnly,
                canCheckHostPaths: !readOnly,
              },
            },
          })
        : rejectUnexpectedFixtureRequest(route),
    ),
    await withRoute(page, '**/api/knowledge/roots/validate', (route) => {
      if (
        route.request().method() !== 'POST' ||
        state !== 'knowledge-libraries-connect'
      )
        return rejectUnexpectedFixtureRequest(route);
      expect(route.request().postDataJSON()).toEqual({
        adapterId: 'kit-default-store',
        storeRoot: '/work/research-notes',
      });
      return route.fulfill({ json: { success: true, data: { ok: true } } });
    }),
  ];
}

async function showGalleryKnowledgeLibraries(
  files: Locator,
  state: string,
  mobile: boolean,
) {
  const libraries = files.getByRole('region', { name: 'Knowledge libraries' });
  const heading = libraries.getByRole('heading', {
    name: 'Knowledge libraries',
  });
  await expect(heading).toBeVisible();
  if (state === 'knowledge-libraries-connect') {
    await libraries
      .getByText('Connect an existing library on this Station')
      .click();
    const path = libraries.getByRole('textbox', {
      name: 'Path on the Station host',
    });
    const name = libraries.getByRole('textbox', {
      name: 'Library name (optional)',
    });
    await name.fill('Research notes');
    await path.fill('/work/research-notes');
    if (mobile) {
      for (const input of [name, path]) {
        const box = await input.boundingBox();
        expect(box?.height).toBeGreaterThanOrEqual(44);
        expect(box?.width).toBeGreaterThan(270);
      }
    }
    await libraries.getByRole('button', { name: 'Check library' }).click();
    const ready = libraries
      .getByRole('status')
      .filter({ hasText: 'Ready to connect.' });
    await expect(ready).toBeVisible();
    await libraries.evaluate((section) =>
      section.scrollIntoView({ block: 'center' }),
    );
    const checkBox = await libraries
      .getByRole('button', { name: 'Check library' })
      .boundingBox();
    const connectBox = await libraries
      .getByRole('button', { name: 'Connect library' })
      .boundingBox();
    expect(
      checkBox && connectBox && connectBox.x - checkBox.x - checkBox.width,
    ).toBeGreaterThan(0);
    if (mobile) {
      const box = await ready.boundingBox();
      expect(box && box.y + box.height).toBeLessThan(MOBILE.height - 60);
    }
    return;
  }
  if (state === 'knowledge-libraries-error') {
    await expect(
      libraries.getByText("Couldn't load knowledge libraries"),
    ).toBeVisible();
    await heading.scrollIntoViewIfNeeded();
    return;
  }
  if (state === 'knowledge-libraries-read-only') {
    await expect(
      libraries.getByText(
        'You can read connected libraries. The Station operator manages them.',
      ),
    ).toBeVisible();
    await expect(
      libraries.getByRole('button', { name: 'Disconnect' }),
    ).toHaveCount(0);
    await libraries.getByText('Library details', { exact: true }).click();
    await expect(
      libraries.getByText('Format: Station file library'),
    ).toBeVisible();
    await expect(libraries.locator('code')).toHaveCount(0);
    await libraries.evaluate((section) =>
      section.scrollIntoView({ block: 'center' }),
    );
    return;
  }
  const attach = state === 'knowledge-libraries-attach';
  await libraries
    .getByRole('button', {
      name: attach ? 'Attach to this Project' : 'Disconnect',
    })
    .click();
  const dialog = files.page().getByRole('dialog', {
    name: attach ? 'Attach this library?' : 'Disconnect this library?',
  });
  await expect(dialog).toBeVisible();
  if (mobile) {
    await expect
      .poll(async () => {
        const box = await dialog.boundingBox();
        return box ? Math.abs(box.y + box.height - 844) : Infinity;
      })
      .toBeLessThan(2);
  }
}

/** Real dock composition with an engine-owned child transcript, under a controlled provider. */
function childChatScreens(): Screen[] {
  const parent = 'gallery-child-parent';
  const child = 'review-files';
  const item = {
    producer: 'engine-subagent',
    reporterThreadId: parent,
    childId: child,
    status: 'completed',
    title: 'Review files',
    transcript: { kind: 'claude-subagent', sessionId: parent, agentId: child },
  };
  const summary = {
    threadId: parent,
    conversationId: parent,
    provider: 'claude',
    status: 'idle',
    lifecycleState: 'idle',
    controlMode: 'station-owned',
    isLoaded: true,
    isPersisted: true,
    answerability: { answerable: true },
    title:
      'Plan the change across the workspace and review every navigation boundary',
    displayTitle:
      'Plan the change across the workspace and review every navigation boundary',
    createdAt: '2026-07-19T10:00:00Z',
    updatedAt: '2026-07-19T10:05:00Z',
    childWork: {
      children: {
        observability: 'reported',
        running: [],
        settled: [item],
        observedAt: '2026-07-19T10:05:00Z',
      },
    },
  };
  return [
    { width: 1440, height: 900 },
    { width: 412, height: 915 },
    { width: 390, height: 844 },
  ].flatMap((viewport) =>
    (['dark', 'light'] as const).map((theme) => {
      let cleanups: (() => Promise<void>)[] = [];
      return {
        name: `child-chat-${theme}-${viewport.width}`,
        title: `Child chat in the dock — ${theme}, ${viewport.width}px`,
        path: `/?dock=open&chat=${parent}&surface=chat&session=${parent}&child=${child}&childTitle=Review+files&galleryTheme=${theme}`,
        viewport,
        beforeGoto: async (page: Page) => {
          await clearDockGalleryStorage(page);
          await page.addInitScript(
            ({ theme, parent }) => {
              const params = new URLSearchParams(location.search);
              if (
                params.get('chat') !== parent ||
                params.get('galleryTheme') !== theme
              )
                return;
              const key = 'station-device-settings-v1';
              const envelope = JSON.parse(
                localStorage.getItem(key) ?? '{"version":2,"values":{}}',
              );
              envelope.values = { ...envelope.values, theme };
              localStorage.setItem(key, JSON.stringify(envelope));
            },
            { theme, parent },
          );
          await seedActiveChatSession(page, {
            conversationId: parent,
            agentSlug: 'demo-agent',
            title:
              'Plan the change across the workspace and review every navigation boundary',
          });
          // The real host has no execution for this controlled provider record.
          await page.addInitScript((id) => {
            if (new URLSearchParams(location.search).get('chat') !== id) return;
            const original = window.fetch.bind(window);
            window.fetch = async (input, init) => {
              const url = input instanceof Request ? input.url : String(input);
              if (
                new URL(url, location.href).pathname !==
                '/api/orchestration/events'
              )
                return original(input, init);
              return new Response(
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    init?.signal?.addEventListener(
                      'abort',
                      () => controller.close(),
                      { once: true },
                    );
                  },
                }),
                { headers: { 'Content-Type': 'text/event-stream' } },
              );
            };
          }, parent);
          await mockRuntimeConversation(page, {
            id: parent,
            agentSlug: 'demo-agent',
            title:
              'Plan the change across the workspace and review every navigation boundary',
            provider: 'claude',
            model: 'test-model',
            canContinue: true,
            turns: () =>
              buildLongSessionTurns({
                threadId: parent,
                provider: 'claude',
                turnCount: 1,
                replyText: () => 'The review is ready.',
              }),
          });
          const json = (data: unknown) => (route: Route) =>
            route.fulfill({ json: { success: true, data } });
          cleanups = [
            // The gallery's global handshake names no capability, and the SDK
            // checks it before it asks for a child's instruction history.
            await withRoute(page, '**/.well-known/station/v1', (route) =>
              fulfillGalleryStationHandshake(route, false, {
                childWorkSteering: true,
              }),
            ),
            // This parent and child exist only here, so the real host would
            // refuse the history read for them. Nobody has instructed it.
            await withRoute(
              page,
              `**/api/orchestration/sessions/${parent}/child-work/${child}/instructions**`,
              (route) => {
                if (route.request().method() !== 'GET')
                  return rejectUnexpectedFixtureRequest(route);
                noteGalleryFixtureRead(route);
                return route.fulfill({
                  json: { success: true, data: { entries: [] } },
                });
              },
            ),
            await withRoute(page, '**/api/me/preferences', (route) => {
              if (route.request().method() !== 'GET')
                return rejectUnexpectedFixtureRequest(route);
              return route.fulfill({
                json: {
                  success: true,
                  data: { schemaVersion: 1, values: { theme } },
                },
              });
            }),
            await withRoute(
              page,
              '**/api/orchestration/sessions/read-model',
              json([summary]),
            ),
            await withRoute(
              page,
              `**/api/orchestration/sessions/${parent}`,
              json({ session: summary, events: [] }),
            ),
            await withRoute(
              page,
              `**/api/orchestration/sessions/${parent}/child-work/${child}/transcript**`,
              json({
                entries: [
                  {
                    message: 0,
                    kind: 'text',
                    role: 'user',
                    text: 'Read the implementation and check the proposed change at phone width.',
                  },
                  {
                    message: 1,
                    kind: 'tool-call',
                    toolCallId: 'read-1',
                    name: 'Read',
                    input: JSON.stringify({ file_path: 'src/navigation.ts' }),
                  },
                  {
                    message: 2,
                    kind: 'tool-result',
                    toolCallId: 'read-1',
                    text: 'The implementation preserves the parent conversation.',
                  },
                  {
                    message: 3,
                    kind: 'text',
                    role: 'assistant',
                    text: 'The navigation keeps the parent draft and header controls available.',
                  },
                ],
              }),
            ),
          ];
        },
        afterGoto: async (page: Page) => {
          await expect(page.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          const dock = page.locator('#chat-dock');
          const breadcrumb = dock.getByRole('navigation', {
            name: 'Chat breadcrumb',
          });
          await expect(breadcrumb).toBeVisible({
            timeout: APP_SHELL_READY_TIMEOUT_MS,
          });
          await expect(
            dock.getByText(
              'The navigation keeps the parent draft and header controls available.',
            ),
          ).toBeVisible();
          // A trusted browser Back uses the same history layer as Android system Back.
          const reopen = new URL(page.url());
          reopen.searchParams.set('surface', 'chat');
          reopen.searchParams.set('session', parent);
          reopen.searchParams.set('child', child);
          reopen.searchParams.set('childTitle', 'Review files');
          const beforeBack = page.url();
          await page.goBack();
          await expect(page, 'child Back retains the parent URL').toHaveURL(
            beforeBack,
          );
          await expect(breadcrumb).toBeHidden();
          await expect(
            dock.getByText('The review is ready.', { exact: true }),
          ).toBeVisible();
          // Both ways back to the parent require a full app boot on reopen.
          const reopenChild = async () => {
            await gotoAppShell(page, reopen.toString());
            await expect(breadcrumb).toBeVisible({
              timeout: APP_SHELL_READY_TIMEOUT_MS,
            });
          };
          await reopenChild();
          // Real pointer actions prove the way back survives header
          // clipping: ‹ on a phone, the long ancestor crumb on a wider bar.
          for (const name of viewport.width < 600
            ? ['Back to parent chat']
            : [
                'Plan the change across the workspace and review every navigation boundary',
              ]) {
            const control = breadcrumb.getByRole('button', {
              name,
              exact: true,
            });
            await expect(control).toBeVisible();
            const box = (await control.boundingBox())!;
            expect(box.width).toBeGreaterThanOrEqual(44);
            expect(box.height).toBeGreaterThanOrEqual(44);
            expect(
              await control.evaluate((button) => {
                const box = button.getBoundingClientRect();
                return button.contains(
                  document.elementFromPoint(
                    box.x + box.width / 2,
                    box.y + box.height / 2,
                  ),
                );
              }),
              `${name} is hit-testable at its center`,
            ).toBe(true);
            await control.click();
            await expect(breadcrumb).toBeHidden();
            await expect(
              dock.getByText('The review is ready.', { exact: true }),
            ).toBeVisible();
            await reopenChild();
          }
          if (viewport.width < 600)
            await dock
              .getByRole('button', { name: 'Full screen chat', exact: true })
              .click();
          else
            await dock
              .getByRole('button', {
                name: 'Expand dock region to workspace',
                exact: true,
              })
              .click();

          await expect(dock.getByText('No result recorded')).toHaveCount(0);
          const call = dock.locator('.tool-call').first();
          await expect(call).toBeVisible();
          const toggle = call.getByRole('button').first();
          if ((await toggle.getAttribute('aria-expanded')) === 'false')
            await toggle.click();
          await expect(
            dock.getByText(
              'The implementation preserves the parent conversation.',
            ),
          ).toBeVisible();
          await expect(breadcrumb).toContainText(
            'Plan the change across the workspace and review every navigation boundary',
          );
          // The child's instruction history was read for this final document
          // and its empty page was not an error.
          await waitForFixtureRead(
            page,
            `/api/orchestration/sessions/${parent}/child-work/${child}/instructions`,
            "The child's instruction history read",
          );
          await expect(
            dock.getByText('Could not load instructions'),
          ).toHaveCount(0);
          await expect(dock.getByRole('button', { name: 'Retry' })).toHaveCount(
            0,
          );
          await expect(page.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          if (viewport.width < 600) {
            const header = dock.getByTestId('chat-dock-mobile-header');
            const back = header.getByRole('button', {
              name: 'Back to parent chat',
            });
            const extent = header.getByRole('button', {
              name: 'Restore chat size',
            });
            const actions = header.getByRole('button', {
              name: 'Chat actions',
              exact: true,
            });
            const newChat = header.getByRole('button', {
              name: 'New chat',
              exact: true,
            });
            for (const control of [back, actions, newChat, extent]) {
              await control.click({ trial: true });
              const box = (await control.boundingBox())!;
              expect(box.width).toBeGreaterThanOrEqual(44);
              expect(box.height).toBeGreaterThanOrEqual(44);
            }
            const titleBox = (await header
              .locator('[aria-current="page"]')
              .boundingBox())!;
            const backBox = (await back.boundingBox())!;
            const extentBox = (await extent.boundingBox())!;
            const actionsBox = (await actions.boundingBox())!;
            const newChatBox = (await newChat.boundingBox())!;
            expect(backBox.x + backBox.width).toBeLessThanOrEqual(
              titleBox.x + 0.5,
            );
            expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(
              actionsBox.x + 0.5,
            );
            expect(actionsBox.x + actionsBox.width).toBeLessThanOrEqual(
              newChatBox.x + 0.5,
            );
            expect(newChatBox.x + newChatBox.width).toBeLessThanOrEqual(
              extentBox.x + 0.5,
            );

            await actions.click();
            const sheet = page.getByRole('dialog', { name: 'Chat actions' });
            await expect(sheet).toBeVisible();
            await sheet
              .getByRole('button', { name: 'Close actions menu' })
              .click();
            await expect(sheet).toBeHidden();
            await expect(actions).toBeFocused();
          }
          const overflow = await dock.evaluate(
            (element) => element.scrollWidth > element.clientWidth + 1,
          );
          expect(overflow, 'the actual dock fits the viewport').toBe(false);
        },
        cleanup: async () => {
          await runCleanups(cleanups.reverse());
        },
      } satisfies Screen;
    }),
  );
}

/**
 * The chat's Agents list, opened from the composer's status pill: the Agents
 * pane beside the chat at 1440px, the same pane in the phone sheet at 390px.
 * Three running engine subagents and one finished, reported only in the
 * session read model, which the pill and the pane both read.
 */
function agentsSheetScreens(): Screen[] {
  const parent = 'gallery-agents-parent';
  const title = 'Recover epic progress from Claude sessions';
  const startedAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  const child = (
    childId: string,
    childTitle: string,
    status: 'running' | 'completed',
    startedMinutes: number,
    extra: Record<string, unknown> = {},
  ) => ({
    producer: 'engine-subagent',
    reporterThreadId: parent,
    childId,
    status,
    title: childTitle,
    workKind: 'agent',
    kindLabel: 'general-purpose',
    model: { id: 'claude-sonnet-5-5', source: 'subagent-reply' },
    backgrounded: true,
    startedAt: startedAgo(startedMinutes),
    transcript: {
      kind: 'claude-subagent',
      sessionId: parent,
      agentId: childId,
    },
    ...extra,
  });
  const running = [
    child('slice-1-7', 'Slice 1.7 Found on Home (implement)', 'running', 52, {
      progress: 'Running focused tests for HomeView',
      latestTool: 'Bash',
      controls: { stop: 'provider-task-stop' },
    }),
    child(
      'slice-1-3',
      'Slice 1.3 Customize landing (implement)',
      'running',
      23,
      {
        progress: 'Editing CustomizeLanding.tsx',
        latestTool: 'Edit',
        controls: { stop: 'provider-task-stop' },
      },
    ),
    child('design-review', 'Design review of 1.3', 'running', 4, {
      model: { id: 'claude-opus-5-5', source: 'subagent-reply' },
      latestTool: 'Read',
      controls: { stop: 'provider-task-stop' },
    }),
  ];
  const settled = [
    child('slice-1-2', 'Slice 1.2 Inbox rows (review)', 'completed', 95, {
      endedAt: startedAgo(61),
      usage: { totalTokens: 184_220, toolCalls: 63 },
    }),
  ];
  const summary = {
    threadId: parent,
    conversationId: parent,
    provider: 'claude',
    status: 'idle',
    lifecycleState: 'idle',
    controlMode: 'station-owned',
    isLoaded: true,
    isPersisted: true,
    answerability: { answerable: true },
    title,
    displayTitle: title,
    createdAt: '2026-07-19T10:00:00Z',
    updatedAt: '2026-07-19T10:05:00Z',
    childWork: {
      children: {
        observability: 'reported',
        running,
        settled,
        observedAt: '2026-07-19T10:05:00Z',
      },
    },
  };
  return [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ].flatMap((viewport) =>
    (['dark', 'light'] as const).map((theme) => {
      let cleanups: (() => Promise<void>)[] = [];
      return {
        name: `agents-sheet-${theme}-${viewport.width}`,
        title: `Agents from the status pill — ${theme}, ${viewport.width}px`,
        path: `/?dock=open&chat=${parent}&galleryTheme=${theme}`,
        viewport,
        beforeGoto: async (page: Page) => {
          await clearDockGalleryStorage(page);
          await page.addInitScript(
            ({ theme, parent }) => {
              const params = new URLSearchParams(location.search);
              if (
                params.get('chat') !== parent ||
                params.get('galleryTheme') !== theme
              )
                return;
              const key = 'station-device-settings-v1';
              const envelope = JSON.parse(
                localStorage.getItem(key) ?? '{"version":2,"values":{}}',
              );
              envelope.values = { ...envelope.values, theme };
              localStorage.setItem(key, JSON.stringify(envelope));
              // Ignore a previous release’s stored scope.
              localStorage.removeItem('station.agents-pane.scope');
              // The fixture execution exists in the HTTP reads below.
              // Hold its stream open so the live Station's empty snapshot
              // cannot clear the seeded transcript as the desktop pane opens.
              const fetchPage = window.fetch.bind(window);
              window.fetch = async (input, init) => {
                const url =
                  input instanceof Request ? input.url : String(input);
                if (
                  new URL(url, location.href).pathname !==
                  '/api/orchestration/events'
                ) {
                  return fetchPage(input, init);
                }
                return new Response(
                  new ReadableStream<Uint8Array>({
                    start(controller) {
                      init?.signal?.addEventListener(
                        'abort',
                        () => controller.close(),
                        { once: true },
                      );
                    },
                  }),
                  { headers: { 'Content-Type': 'text/event-stream' } },
                );
              };
            },
            { theme, parent },
          );
          await seedActiveChatSession(page, {
            conversationId: parent,
            agentSlug: 'demo-agent',
            title,
          });
          await mockRuntimeConversation(page, {
            id: parent,
            agentSlug: 'demo-agent',
            title,
            provider: 'claude',
            model: 'test-model',
            canContinue: true,
            turns: () =>
              buildLongSessionTurns({
                threadId: parent,
                provider: 'claude',
                turnCount: 1,
                replyText: () =>
                  'Slices 1.3 and 1.7 are running. I will review them as they finish.',
              }),
          });
          const json = (data: unknown) => (route: Route) =>
            route.request().method() === 'GET'
              ? route.fulfill({ json: { success: true, data } })
              : rejectUnexpectedFixtureRequest(route);
          cleanups = [
            await withRoute(page, '**/api/me/preferences', (route) => {
              if (route.request().method() !== 'GET')
                return rejectUnexpectedFixtureRequest(route);
              return route.fulfill({
                json: {
                  success: true,
                  data: { schemaVersion: 1, values: { theme } },
                },
              });
            }),
            await withRoute(
              page,
              '**/api/orchestration/sessions/read-model',
              json([summary]),
            ),
            await withRoute(
              page,
              `**/api/orchestration/sessions/${parent}`,
              json({ session: summary, events: [] }),
            ),
          ];
        },
        afterGoto: async (page: Page) => {
          await expect(page.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          const dock = page.locator('#chat-dock');
          if (viewport.width < 600)
            await dock
              .getByRole('button', { name: 'Full screen chat', exact: true })
              .click();
          const pill = dock.getByRole('button', {
            name: '3 agents running — open Agents',
          });
          const reply = dock
            .getByRole('log', { name: 'Conversation transcript' })
            .getByText(
              'Slices 1.3 and 1.7 are running. I will review them as they finish.',
            );
          await expect(reply).toBeVisible({ timeout: 20_000 });
          await expect(pill).toBeVisible({ timeout: 20_000 });
          await pill.click();
          // One list wherever the chat is read: the phone sheet hosts the
          // same pane the desktop dock shows beside the chat.
          const list =
            viewport.width < 600
              ? page.getByRole('dialog', { name: 'Agents' })
              : page.locator('.agents-pane');
          await expect(list).toBeVisible();
          await expect(list.getByRole('tab')).toHaveCount(0);
          await expect(
            list
              .getByRole('list', { name: 'Agents in this chat' })
              .getByRole('listitem'),
          ).toHaveCount(4);
          const stop = list.getByRole('button', {
            name: 'Stop Slice 1.7 Found on Home (implement)',
          });
          const stopBox = (await stop.boundingBox())!;
          expect(stopBox.width).toBeGreaterThanOrEqual(40);
          expect(stopBox.height).toBeGreaterThanOrEqual(40);
          // The row's name is every word it shows, led by its verb and the
          // agent's mark: "Open <agent> Slice 1.7 … Running 52m".
          const open = list.getByRole('button', {
            name: /^Open .*Slice 1\.7 Found on Home \(implement\)/,
          });
          const openBox = (await open.boundingBox())!;
          expect(openBox.height).toBeGreaterThanOrEqual(44);
          // Inside the visible viewport, with nothing scrolling sideways.
          const box = (await list.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(-0.5);
          expect(box.y).toBeGreaterThanOrEqual(-0.5);
          expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
          expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
          expect(
            await list.evaluate(
              (element) => element.scrollWidth > element.clientWidth + 1,
            ),
            'the Agents list fits its width',
          ).toBe(false);
          if (viewport.width >= 600) {
            await expect(reply).toBeVisible({ timeout: 20_000 });
          }
          await page.mouse.move(0, 0);
        },
        cleanup: async () => {
          await runCleanups(cleanups.reverse());
        },
      } satisfies Screen;
    }),
  );
}

/**
 * #4799: the reader's own mentions on the attention page, from their private
 * feed in the exact record shape `GET /api/me/notifications` serves.
 */
function personMentionScreens(): Screen[] {
  const mention = (
    id: string,
    title: string,
    body: string,
    createdAt: string,
    read: boolean,
  ) => ({
    id,
    source: 'project-room',
    category: 'room-mention',
    title,
    body,
    priority: 'normal',
    status: 'delivered',
    scheduledAt: null,
    deliveredAt: createdAt,
    metadata: {
      envelope: {
        v: 1,
        source: { kind: 'system', subsystem: 'project-room' },
        audience: {
          kind: 'principal',
          principalId: 'human:local:operator',
          projectId: 'gallery-project',
        },
        urgency: 'attention',
        target: {
          kind: 'path',
          path: `/projects/gallery-onboarding?section=room&message=${id}`,
        },
        interrupt: 'default',
        ...(read ? { readAt: createdAt, readBy: 'local:gallery' } : {}),
      },
    },
    createdAt,
    updatedAt: createdAt,
  });
  const feed = [
    mention(
      'c1000000-0000-4000-8000-000000000001',
      'Priya Natarajan mentioned you in #general',
      '@Maya Chen can you sign off on the copy today? @Jonas Berg has the numbers.',
      new Date(Date.now() - 5 * 60_000).toISOString(),
      false,
    ),
    mention(
      'c1000000-0000-4000-8000-000000000002',
      'Jonas Berg mentioned you in #design',
      'Updated both screens, @Maya Chen. Ready when you are.',
      new Date(Date.now() - 95 * 60_000).toISOString(),
      true,
    ),
  ];
  return (['dark', 'light'] as const).flatMap((theme) =>
    [DESKTOP, MOBILE].map((viewport): Screen => {
      const width = viewport.width === DESKTOP.width ? 'desktop' : 'mobile';
      let restore: (() => Promise<void>) | undefined;
      return {
        name: `notifications-for-you-${theme}-${width}`,
        title: `For you mentions — ${theme}, ${viewport.width}px`,
        path: '/notifications',
        viewport,
        captureTheme: theme,
        async beforeGoto(page) {
          restore = await withRoute(page, '**/api/me/notifications', (route) =>
            route.request().method() === 'GET'
              ? route.fulfill({ json: { success: true, data: feed } })
              : rejectUnexpectedFixtureRequest(route),
          );
        },
        async afterGoto(page) {
          const section = page.getByRole('region', { name: /^For you/ });
          await expect(section).toBeVisible();
          await expect(
            section.getByRole('button', {
              name: /^New:\s*Priya Natarajan mentioned you in #general/,
            }),
          ).toBeVisible();
          await expect(
            section.getByRole('button', {
              name: /^Jonas Berg mentioned you in #design/,
            }),
          ).toBeVisible();
          if (viewport.width === MOBILE.width)
            await expectTouchTarget(
              section.getByRole('button').first(),
              'Mention row',
            );
        },
        async cleanup() {
          await restore?.();
        },
      };
    }),
  );
}

/**
 * #5062/#5065/#5068: Project settings › Brief, Memory, Models and effort,
 * and Usage, with the `project-coordination` preview on. The Project and its
 * notes are real records on the e2e Station; usage is a fixed rollup, since
 * no engine reports usage here.
 */
/**
 * Project settings are shot as whole pages. Measured in the real page at
 * 1440×900 and 390×844: the section rail and the form are inside the page's
 * scrolling content view, and that scrollport ends at the collapsed dock, so
 * scrolling brings the last rail tabs (Schedules, Danger zone), the Brief
 * Instructions field and the Task model field fully clear of it. In a fixed
 * frame some of them always sit at the dock edge, so the frame, not the page,
 * is what the shot has to change.
 */
const PROJECT_SETTINGS_DESKTOP_PAGE = { width: 1440, height: 2500 } as const;
const PROJECT_SETTINGS_PHONE_PAGE = { width: 390, height: 1200 } as const;

function projectFactoryScreens(): Screen[] {
  return ([false, true] as const).flatMap((enabled) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      [DESKTOP, MOBILE].map((viewport): Screen => {
        const size = viewport === MOBILE ? 'mobile' : 'desktop';
        const name = `project-factory-${enabled ? '' : 'off-'}${theme}-${size}`;
        const slug = `gallery-${name}`;
        const api = resolveE2EApiBase();
        const preview = 'open-factory-inspection';
        const setting = `${api}/api/feature-previews/${preview}`;
        let request: ReturnType<typeof createAuthenticatedE2ERequest>;
        let previous: boolean | undefined;
        let created = false;
        let reads = 0;
        let stopCounting: (() => void) | undefined;
        const countRead = (req: { url(): string }) => {
          if (
            new URL(req.url()).pathname === `/api/projects/${slug}/open-factory`
          )
            reads++;
        };
        return {
          name,
          title: `Project Factory inspection ${enabled ? 'on' : 'off'} — ${theme}, ${viewport.width}px`,
          path: `/projects/${slug}/edit?section=open-factory`,
          viewport,
          captureTheme: theme,
          async beforeGoto(page) {
            reads = 0;
            page.on('request', countRead);
            stopCounting = () => page.off('request', countRead);
            request = createAuthenticatedE2ERequest(page.request);
            const previews = await request.get(`${api}/api/feature-previews`);
            expect(previews.ok()).toBe(true);
            const entry = (await previews.json()).data.find(
              (item: { id: string }) => item.id === preview,
            );
            expect(entry).toBeDefined();
            previous = entry.enabled;
            expect(
              (await request.put(setting, { data: { enabled } })).ok(),
            ).toBe(true);
            const workingDirectory = test.info().outputPath(slug);
            mkdirSync(join(workingDirectory, 'workers/foreman'), {
              recursive: true,
            });
            copyFileSync(
              new URL('../factory.yaml', import.meta.url),
              join(workingDirectory, 'factory.yaml'),
            );
            copyFileSync(
              new URL('../workers/foreman/worker.md', import.meta.url),
              join(workingDirectory, 'workers/foreman/worker.md'),
            );
            const project = await request.post(`${api}/api/projects`, {
              data: { name: 'Station review', slug, workingDirectory },
            });
            expect(project.ok()).toBe(true);
            created = true;
            if (!enabled) {
              const denied = await request.get(
                `${api}/api/projects/${slug}/open-factory`,
              );
              expect(denied.status()).toBe(404);
              expect(await denied.json()).toMatchObject({
                code: 'feature_preview_disabled',
              });
            }
          },
          async afterGoto(page) {
            const section = page.locator('#section-open-factory');
            if (!enabled) {
              await expect(
                page.getByText('Factory inspection is off', { exact: true }),
              ).toBeVisible();
              await expect(
                page.getByRole('button', {
                  name: 'Enable it in Feature previews',
                }),
              ).toBeVisible();
              await expect(section).toHaveCount(0);
              await expect(
                page.getByRole('link', { name: 'Factory', exact: true }),
              ).toHaveCount(0);
              expect(reads).toBe(0);
              return;
            }
            const inspect = section.getByRole('button', {
              name: 'Inspect factory.yaml',
            });
            await expect(inspect).toBeVisible();
            expect(reads).toBe(0);
            await inspect.click();
            await expect(
              section.getByText('Station change review', { exact: true }),
            ).toBeVisible();
            await expect(
              section.getByText('Complete', { exact: true }),
            ).toBeVisible();
            await expect(
              section
                .getByRole('list', { name: 'Stages' })
                .locator('.open-factory__stage-name'),
            ).toHaveText([
              'Scope the change',
              'Inspect the diff and evidence',
              'Report the decision',
            ]);
            await expect(
              section.getByText('maintainer_decision', { exact: true }),
            ).toBeVisible();
            await expect(
              section.getByRole('button', { name: 'Show names and commands' }),
            ).toHaveAttribute('aria-expanded', 'false');
            await expect(
              section.getByText('kontourai/station', { exact: true }),
            ).toHaveCount(0);
            expect(reads).toBe(1);
          },
          async cleanup() {
            stopCounting?.();
            try {
              if (created) {
                expect(
                  (await request.delete(`${api}/api/projects/${slug}`)).ok(),
                ).toBe(true);
                created = false;
              }
            } finally {
              if (previous !== undefined) {
                expect(
                  (
                    await request.put(setting, { data: { enabled: previous } })
                  ).ok(),
                ).toBe(true);
                previous = undefined;
              }
            }
          },
        };
      }),
    ),
  );
}

/** A repair that cannot work on this computer, and one that didn't start. */
function repairStopScreens(): Screen[] {
  return (['switch', 'task'] as const).flatMap((state) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      [DESKTOP, MOBILE].map((viewport): Screen => {
        const name = `repair-stop-${state}-${theme}-${viewport === MOBILE ? 'mobile' : 'desktop'}`;
        const slug = `gallery-${name}`;
        const api = resolveE2EApiBase();
        let request: ReturnType<typeof createAuthenticatedE2ERequest>;
        let created = false;
        let restore: (() => Promise<void>) | undefined;
        const screen: Screen = {
          name,
          title: `${state === 'switch' ? 'Repairs cannot work on this computer' : 'A repair did not start'} — ${theme}, ${viewport.width}px`,
          path: '/settings?view=feature-previews',
          viewport,
          captureTheme: theme,
          async beforeGoto(page) {
            if (state === 'switch') {
              restore = await repairsCannotWorkHere(page);
              return;
            }
            request = createAuthenticatedE2ERequest(page.request);
            const project = await request.post(`${api}/api/projects`, {
              data: { name: 'Website', slug },
            });
            expect(project.ok()).toBe(true);
            created = true;
            const task = await request.post(`${api}/api/tasks`, {
              data: {
                projectId: slug,
                title: 'Review isolated GitHub repair',
              },
            });
            expect(task.ok()).toBe(true);
            const { id } = (await task.json()).data;
            restore = await repairOfTaskStopped(page, id);
            screen.path = `/tasks/${id}`;
          },
          async afterGoto(page) {
            if (state === 'task') {
              await expect(
                page.getByRole('region', { name: "Repair didn't start" }),
              ).toBeVisible();
              return;
            }
            const control = page.getByRole('switch', {
              name: 'Enable Isolated GitHub repairs',
            });
            await control.scrollIntoViewIfNeeded();
            await expect(control).toBeDisabled();
          },
          async cleanup() {
            await restore?.();
            restore = undefined;
            if (!created) return;
            expect(
              (await request.delete(`${api}/api/projects/${slug}`)).ok(),
            ).toBe(true);
            created = false;
          },
        };
        return screen;
      }),
    ),
  );
}

function factoryRehearsalScreens(): Screen[] {
  return (['off', 'project', 'task'] as const).flatMap((mode) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      [DESKTOP, MOBILE].map((viewport): Screen => {
        const name = `factory-rehearsal-${mode}-${theme}-${viewport === MOBILE ? 'mobile' : 'desktop'}`;
        const baseSlug = `gallery-${name}`;
        let slug = baseSlug;
        const api = resolveE2EApiBase();
        const setting = `${api}/api/feature-previews/open-factory-runs`;
        let request: ReturnType<typeof createAuthenticatedE2ERequest>;
        let previous: boolean | undefined;
        let created = false;
        let run: { id: string; revision: number; grantId: string } | undefined;
        let repository: string | undefined;
        let attempt = 0;
        let answers = 0;
        let trackedPage: Page | undefined;
        const countAnswer = (req: { url(): string }) => {
          if (
            /\/open-factory-runs\/runs\/[^/]+\/responses$/.test(
              new URL(req.url()).pathname,
            )
          )
            answers++;
        };
        return {
          name,
          title: `Factory rehearsal — ${mode}, ${theme}, ${viewport.width}px`,
          get path() {
            return `/projects/${slug}/edit?section=open-factory-runs`;
          },
          viewport,
          captureTheme: theme,
          async beforeGoto(page) {
            created = false;
            run = undefined;
            previous = undefined;
            answers = 0;
            trackedPage = page;
            page.on('request', countAnswer);
            request = createAuthenticatedE2ERequest(page.request);
            const previews = await request.get(`${api}/api/feature-previews`);
            expect(previews.ok()).toBe(true);
            const entry = (await previews.json()).data.find(
              (item: { id: string }) => item.id === 'open-factory-runs',
            );
            expect(entry).toBeDefined();
            previous = entry.enabled;
            expect(
              (
                await request.put(setting, {
                  data: { enabled: mode !== 'off' },
                })
              ).ok(),
            ).toBe(true);
            // Deletion leaves the checkout and any rehearsal Task behind.
            // The Task still reserves the Project's short name.
            attempt++;
            slug = attempt === 1 ? baseSlug : `${baseSlug}-attempt-${attempt}`;
            const workingDirectory = test.info().outputPath(slug);
            mkdirSync(workingDirectory);
            repository = workingDirectory;
            mkdirSync(join(workingDirectory, 'workers/foreman'), {
              recursive: true,
            });
            copyFileSync(
              new URL('../factory.yaml', import.meta.url),
              join(workingDirectory, 'factory.yaml'),
            );
            copyFileSync(
              new URL('../workers/foreman/worker.md', import.meta.url),
              join(workingDirectory, 'workers/foreman/worker.md'),
            );
            const options = {
              cwd: workingDirectory,
              windowsHide: true,
              timeout: 10_000,
            };
            execFileSyncBounded('git', ['init', '-q', '-b', 'main'], options);
            execFileSyncBounded(
              'git',
              [
                'config',
                '--local',
                'remote.origin.url',
                'https://github.com/kontourai/station.git',
              ],
              options,
            );
            execFileSyncBounded(
              'git',
              ['add', 'factory.yaml', 'workers/foreman/worker.md'],
              options,
            );
            execFileSyncBounded(
              'git',
              [
                '-c',
                'user.name=Station fixture',
                '-c',
                'user.email=fixture@example.invalid',
                '-c',
                'commit.gpgsign=false',
                'commit',
                '-q',
                '-m',
                'Review fixture',
              ],
              options,
            );
            const project = await request.post(`${api}/api/projects`, {
              data: { name: 'Station review', slug, workingDirectory },
            });
            expect(project.ok()).toBe(true);
            created = true;
          },
          async afterGoto(page) {
            const section = page.locator('#section-open-factory-runs');
            if (mode === 'off') {
              await expect(
                page.getByText('The Factory runs preview is off', {
                  exact: true,
                }),
              ).toBeVisible();
              await expect(
                page.getByRole('button', {
                  name: 'Enable it in Feature previews',
                }),
              ).toBeVisible();
              await expect(section).toHaveCount(0);
              await expect(
                page.getByRole('link', { name: 'Factory runs', exact: true }),
              ).toHaveCount(0);
              return;
            }
            await expect(
              section.getByText('Choose how stages run'),
            ).toBeVisible();
            await section.getByRole('button', { name: 'New run' }).click();
            await section
              .getByRole('button', { name: 'Check blueprint' })
              .click();
            await expect(
              section.getByText('Can rehearse', { exact: true }),
            ).toBeVisible();
            await section
              .getByLabel('Run foreman on')
              .selectOption('station.read-only-review');
            await section
              .getByRole('button', { name: 'Use approve, revise, cancel' })
              .click();
            await section.getByRole('button', { name: /^Review/ }).click();
            await expect(
              section.getByText('Ready to grant', { exact: true }),
            ).toBeVisible();
            await section.getByRole('button', { name: 'Grant access' }).click();
            const [launch] = await Promise.all([
              page.waitForResponse(
                (response) =>
                  response.request().method() === 'POST' &&
                  new URL(response.url()).pathname ===
                    '/api/open-factory-runs/runs',
              ),
              section.getByRole('button', { name: 'Launch rehearsal' }).click(),
            ]);
            expect(launch.ok()).toBe(true);
            run = (await launch.json()).data.run;
            expect(run).toBeDefined();
            await expect(
              section.getByText('Needs your answer', { exact: true }),
            ).toBeVisible();
            await expect(
              section.getByText('Model execution disabled', { exact: true }),
            ).toHaveCount(2);
            if (mode === 'task')
              await section.getByRole('button', { name: 'Open Task' }).click();
            const panel =
              mode === 'project'
                ? section
                : page.getByRole('region', {
                    name: 'Factory run',
                    exact: true,
                  });
            const gate = panel.getByRole('heading', {
              name: /^Answer maintainer_decision.*inspect · attempt 1$/,
            });
            await expect(gate).toBeVisible();
            await panel.getByRole('radio', { name: /revise/ }).check();
            await expect(
              panel.getByRole('button', { name: 'Record answer' }),
            ).toBeDisabled();
            await expect(panel.getByLabel('Note (required)')).toBeEmpty();
            if (mode === 'project' && viewport === DESKTOP) {
              // Centering the gate alone can tuck the first tabs and All runs
              // under the sticky header. The choices fit at the top on desktop.
              const back = section.getByRole('button', { name: 'All runs' });
              await back.evaluate((element) => {
                for (
                  let node: Element | null = element;
                  node;
                  node = node.parentElement
                )
                  node.scrollTop = 0;
              });
              await back.click({ trial: true });
              await expect(
                panel.getByRole('radio', { name: /revise/ }),
              ).toBeInViewport();
            } else {
              await gate.evaluate((element) =>
                element.scrollIntoView({ block: 'center' }),
              );
            }
            expect(answers).toBe(0);
          },
          async cleanup() {
            trackedPage?.off('request', countAnswer);
            try {
              if (run) {
                const base = `${api}/api/open-factory-runs`;
                const canceled = await request.post(
                  `${base}/runs/${run.id}/cancel`,
                  {
                    data: {
                      expectedRevision: run.revision,
                      reason: 'Gallery capture finished',
                    },
                  },
                );
                expect(canceled.ok()).toBe(true);
                expect((await canceled.json()).data.run.status).toBe(
                  'canceled',
                );
                const revoked = await request.post(
                  `${base}/grants/${run.grantId}/revoke`,
                );
                expect(revoked.ok()).toBe(true);
              }
              if (created)
                expect(
                  (await request.delete(`${api}/api/projects/${slug}`)).ok(),
                ).toBe(true);
            } finally {
              try {
                if (previous !== undefined)
                  expect(
                    (
                      await request.put(setting, {
                        data: { enabled: previous },
                      })
                    ).ok(),
                  ).toBe(true);
              } finally {
                if (repository) rmSync(repository, { recursive: true });
                repository = undefined;
              }
            }
          },
        };
      }),
    ),
  );
}

function projectCoordinationScreens(): Screen[] {
  const sections = [
    'brief',
    'memory',
    'models',
    'usage',
    'workspace',
    'views',
    'views-remove',
    'settings-list',
    'add-view',
    'draft',
    'refused',
    'rules-offer',
    'unavailable',
    'pull-requests-unavailable',
    'partial-save',
  ] as const;
  return sections.flatMap((section) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      [
        PROJECT_SETTINGS_DESKTOP_PAGE,
        section === 'brief' || section === 'models' || section === 'workspace'
          ? PROJECT_SETTINGS_PHONE_PAGE
          : MOBILE,
      ].map((viewport): Screen => {
        const size = viewport.width === DESKTOP.width ? 'desktop' : 'mobile';
        const slug = `gallery-brief-${section}-${theme}-${size}`;
        const settingsSection =
          section === 'draft' ||
          section === 'refused' ||
          section === 'rules-offer'
            ? 'general'
            : section === 'unavailable'
              ? 'memory'
              : section === 'pull-requests-unavailable' ||
                  section === 'partial-save'
                ? 'pull-requests'
                : section === 'views-remove'
                  ? 'views'
                  : section;
        let request: ReturnType<typeof createAuthenticatedE2ERequest>;
        const cleanups: (() => Promise<void>)[] = [];
        let created = false;
        let previousPreview = false;
        return {
          name: `project-${section}-${theme}-${size}`,
          title: `Project settings ${section} — ${theme}, ${viewport.width}px`,
          path:
            section === 'settings-list'
              ? `/projects/${slug}/settings`
              : section === 'add-view'
                ? `/projects/${slug}`
                : `/projects/${slug}/settings?section=${settingsSection}`,
          viewport,
          async beforeGoto(page) {
            request = createAuthenticatedE2ERequest(page.request);
            cleanups.push(await withProjectGalleryIdentity(page));
            cleanups.push(
              await withRoute(page, '**/.well-known/station/v1', (route) =>
                fulfillGalleryStationHandshake(route, false, {
                  projectAgentInstructions: true,
                  projectViewPreferences: true,
                  projectLibrary: true,
                }),
              ),
            );
            const previews = await request.get(
              `${resolveE2EApiBase()}/api/feature-previews`,
            );
            expect(previews.ok()).toBe(true);
            const preview = (await previews.json()).data.find(
              (item: { id: string }) => item.id === 'project-coordination',
            );
            expect(preview).toBeDefined();
            previousPreview = preview.enabled;
            const enabled = await request.put(
              `${resolveE2EApiBase()}/api/feature-previews/project-coordination`,
              { data: { enabled: section !== 'unavailable' } },
            );
            expect(enabled.ok()).toBe(true);
            cleanups.push(async () => {
              const restored = await request.put(
                `${resolveE2EApiBase()}/api/feature-previews/project-coordination`,
                { data: { enabled: previousPreview } },
              );
              expect(restored.ok()).toBe(true);
            });
            const response = await request.post(
              `${resolveE2EApiBase()}/api/projects`,
              {
                data: {
                  name: 'Export redesign',
                  slug,
                  goal: 'Ship the new export flow by Friday',
                  instructions: [
                    'This Project rebuilds CSV and PDF export.',
                    'Work in example/export on main; name pull requests "export: …".',
                    'Run npm test and the export smoke test before saying done.',
                    'If a fixture or credential is missing, say what is missing and stop.',
                    'Ask before changing billing or deleting data.',
                  ].join('\n\n'),
                  taskProviderId: 'claude',
                  taskModel: 'claude-sonnet-5-5',
                  taskEffort: 'medium',
                },
              },
            );
            expect(response.ok()).toBe(true);
            created = true;
            let project = (await response.json()).data;
            if (settingsSection === 'views') {
              // Saved for real: the sidebar reads the Project list, not the
              // detail response staged below. Create refuses `views`.
              const saved = await request.put(
                `${resolveE2EApiBase()}/api/projects/${slug}`,
                { data: { views: { hidden: ['notes'] } } },
              );
              expect(saved.ok()).toBe(true);
              project = (await saved.json()).data;
              expect(project.views).toEqual({ hidden: ['notes'] });
            }
            if (section === 'rules-offer') {
              project = {
                ...project,
                instructionsMigratedAt: project.createdAt,
              };
              cleanups.push(
                await withRoute(
                  page,
                  `**/api/projects/${slug}/knowledge/ns/rules`,
                  (route) => {
                    if (route.request().method() !== 'GET')
                      return rejectUnexpectedFixtureRequest(route);
                    return route.fulfill({
                      json: {
                        success: true,
                        data: [
                          {
                            id: 'fixture-rules',
                            filename: 'project-rules.md',
                            namespace: 'rules',
                            chunkCount: 1,
                          },
                        ],
                      },
                    });
                  },
                ),
              );
            }
            if (section === 'partial-save') {
              const previewId = 'pull-request-agent-feedback';
              const prior = (await previews.json()).data.find(
                (item: { id: string }) => item.id === previewId,
              );
              expect(prior).toBeDefined();
              const previewUrl = `${resolveE2EApiBase()}/api/feature-previews/${previewId}`;
              expect(
                (
                  await request.put(previewUrl, { data: { enabled: true } })
                ).ok(),
              ).toBe(true);
              cleanups.push(async () => {
                expect(
                  (
                    await request.put(previewUrl, {
                      data: { enabled: prior.enabled },
                    })
                  ).ok(),
                ).toBe(true);
              });
              cleanups.push(
                await withRoute(
                  page,
                  '**/api/pull-requests/context?*',
                  (route) => {
                    if (route.request().method() !== 'GET')
                      return rejectUnexpectedFixtureRequest(route);
                    if (
                      new URL(route.request().url()).searchParams.get(
                        'project',
                      ) !== slug
                    )
                      return route.fallback();
                    return route.fulfill({
                      json: {
                        success: true,
                        data: {
                          available: true,
                          provider: 'github',
                          host: 'github.com',
                          repository: { owner: 'example', name: 'export' },
                          automation: {
                            feedback: true,
                            taskBranchDiscovery: true,
                          },
                        },
                      },
                    });
                  },
                ),
                await withRoute(
                  page,
                  `**/api/pull-request-feedback/projects/${slug}/defaults`,
                  (route) => {
                    if (route.request().method() === 'PUT')
                      return route.fulfill({
                        status: 409,
                        json: {
                          success: false,
                          persisted: false,
                          error:
                            'Reload to see the current pull request settings, then retry.',
                        },
                      });
                    if (route.request().method() !== 'GET')
                      return rejectUnexpectedFixtureRequest(route);
                    return route.fulfill({
                      json: {
                        success: true,
                        data: {
                          projectSlug: slug,
                          canChange: true,
                          settings: {
                            fixFailingChecks: false,
                            addressReviewComments: false,
                            reviewEachHead: false,
                          },
                          stillOn: 0,
                        },
                      },
                    });
                  },
                ),
              );
            }
            cleanups.push(
              await withRoute(page, `**/api/projects/${slug}`, (route) => {
                const method = route.request().method();
                if (method === 'PUT' && section === 'refused') {
                  return route.fulfill({
                    status: 400,
                    json: {
                      success: false,
                      persisted: false,
                      error: 'Choose a unique project name.',
                    },
                  });
                }
                if (method === 'PUT' && section === 'partial-save')
                  project = { ...project, ...route.request().postDataJSON() };
                else if (method !== 'GET')
                  return rejectUnexpectedFixtureRequest(route);
                return route.fulfill({
                  json: {
                    success: true,
                    data: {
                      ...project,
                      workingDirectory: '/work/export',
                    },
                  },
                });
              }),
            );
            if (settingsSection === 'views') {
              cleanups.push(
                await withRoute(
                  page,
                  `**/api/projects/${slug}/layouts`,
                  (route) => {
                    if (route.request().method() !== 'GET')
                      return rejectUnexpectedFixtureRequest(route);
                    return route.fulfill({
                      json: {
                        success: true,
                        data: [
                          {
                            id: 'notes',
                            slug: 'notes',
                            name: 'Release notes',
                            type: 'custom',
                            plugin: 'Release desk',
                          },
                        ],
                      },
                    });
                  },
                ),
              );
            }
            if (section === 'add-view') {
              cleanups.push(
                await withRoute(page, '**/api/plugins', (route) => {
                  if (route.request().method() !== 'GET')
                    return rejectUnexpectedFixtureRequest(route);
                  return route.fulfill({
                    json: {
                      success: true,
                      plugins: [
                        {
                          name: 'knowledge-docs',
                          displayName: 'Knowledge Docs',
                          version: '1.0.0',
                        },
                        {
                          name: 'daily-brief',
                          displayName: 'Daily brief',
                          version: '1.0.0',
                        },
                      ],
                    },
                  });
                }),
                await withRoute(
                  page,
                  '**/api/projects/layouts/available',
                  (route) => {
                    if (route.request().method() !== 'GET')
                      return rejectUnexpectedFixtureRequest(route);
                    return route.fulfill({
                      json: {
                        success: true,
                        data: [
                          {
                            id: 'plugin:knowledge-docs:docs',
                            source: 'plugin',
                            name: 'Knowledge Docs',
                            slug: 'docs',
                            type: 'custom',
                            plugin: 'knowledge-docs',
                            visible: true,
                            installable: true,
                            enabled: true,
                            policy: {},
                            sourceIdentity: {
                              id: 'gallery-docs',
                              kind: 'local',
                            },
                            lifecycle: {
                              itemId: 'gallery-docs',
                              state: 'installed',
                            },
                          },
                        ],
                      },
                    });
                  },
                ),
              );
            }
            if (section === 'memory') {
              for (const note of [
                {
                  title: 'The release moved to Friday',
                  body: 'Product asked on Tuesday; QA needs Thursday.',
                },
                {
                  title: 'PDF export was dropped from v1',
                  body: 'Rendering cost; revisit after the CSV launch.',
                },
                {
                  title: 'Check with Dana before touching billing',
                  body: 'Billing exports feed the finance close.',
                },
              ]) {
                const saved = await request.post(
                  `${resolveE2EApiBase()}/api/projects/${slug}/memory`,
                  { data: note },
                );
                expect(saved.ok()).toBe(true);
              }
            }
            if (section === 'usage') {
              const row = (
                key: string,
                fields: Record<string, unknown>,
                tokens: [number, number],
              ) => ({
                key,
                stationId: 'local',
                provider: 'claude',
                inputTokens: tokens[0],
                outputTokens: tokens[1],
                pricingStatus: 'unpriced',
                receiptCount: 3,
                ...fields,
              });
              cleanups.push(
                await withRoute(
                  page,
                  '**/api/analytics/usage-rollup?*',
                  (route) => {
                    const url = new URL(route.request().url());
                    if (
                      route.request().method() !== 'GET' ||
                      url.searchParams.get('projectSlug') !== slug
                    )
                      return rejectUnexpectedFixtureRequest(route);
                    const byTask = url.searchParams.get('groupBy') === 'task';
                    return route.fulfill({
                      json: {
                        success: true,
                        data: {
                          window: { from: '2026-10-19', to: '2026-11-17' },
                          coverage: [
                            {
                              stationId: 'local',
                              state: 'complete',
                              window: { from: '2026-10-19', to: '2026-11-17' },
                            },
                          ],
                          receipts: [],
                          rows: byTask
                            ? [
                                row('task:unattributed', {}, [182_000, 9_400]),
                                row(
                                  'task:3f2c9a1e',
                                  { taskId: '3f2c9a1e-csv' },
                                  [412_500, 31_200],
                                ),
                                row(
                                  'task:8b17d044',
                                  { taskId: '8b17d044-pdf' },
                                  [96_300, 7_800],
                                ),
                              ]
                            : [
                                row(
                                  'model:claude-opus-5-5',
                                  { model: 'claude-opus-5-5' },
                                  [182_000, 9_400],
                                ),
                                row(
                                  'model:claude-sonnet-5-5',
                                  { model: 'claude-sonnet-5-5' },
                                  [508_800, 39_000],
                                ),
                              ],
                        },
                      },
                    });
                  },
                ),
              );
            }
          },
          async afterGoto(page) {
            await page.evaluate(
              (selected) =>
                document.documentElement.setAttribute('data-theme', selected),
              theme,
            );
            const body = page.locator('.project-settings__content');
            if (section === 'draft' || section === 'refused') {
              const goal = body.getByRole('textbox', {
                name: 'Goal',
                exact: true,
              });
              await goal.fill('Verify every export before the release');
              await expect(
                body.getByText('Unsaved changes', { exact: true }),
              ).toBeVisible();
              const discard = body.getByRole('button', {
                name: 'Discard',
                exact: true,
              });
              const save = body.getByRole('button', {
                name: 'Save',
                exact: true,
              });
              await expect(discard).toBeVisible();
              if (size === 'mobile') {
                await goal.blur();
                await goal.evaluate((field) =>
                  field.scrollIntoView({ block: 'center' }),
                );
                await expect(save).toBeInViewport({ ratio: 1 });
                await expect
                  .poll(() =>
                    save.evaluate((button) => {
                      const { x, y, width, height } =
                        button.getBoundingClientRect();
                      return button.contains(
                        document.elementFromPoint(
                          x + width / 2,
                          y + height / 2,
                        ),
                      );
                    }),
                  )
                  .toBe(true);
              }
              if (section === 'refused') {
                await save.click();
                await expect(
                  body.getByText('Not saved', { exact: true }),
                ).toBeVisible();
                await expect(goal).toHaveValue(
                  'Verify every export before the release',
                );
                await expect(
                  body.getByRole('status').filter({ hasText: 'Not saved' }),
                ).toContainText('It said: Choose a unique project name.');
              }
            } else if (section === 'rules-offer') {
              const notice = body.getByText(
                "Agents on Station's engine still get this project's rules from Knowledge › Rules & Steering.",
                { exact: true },
              );
              await expect(notice).toBeVisible();
              await expect(
                body.getByText(
                  'Copy them into Instructions, or dismiss them so agents stop getting them. Save to apply.',
                  { exact: true },
                ),
              ).toBeVisible();
              await expect(
                body.getByRole('button', { name: 'Copy them here' }),
              ).toBeVisible();
              const dismiss = body.getByRole('button', {
                name: 'Dismiss',
                exact: true,
              });
              await expect(dismiss).toBeVisible();
              await notice.evaluate((element) =>
                element.scrollIntoView({ block: 'center' }),
              );
              if (size === 'mobile') {
                const box = await dismiss.boundingBox();
                expect(box?.height).toBeGreaterThanOrEqual(44);
                expect(box?.width).toBeGreaterThanOrEqual(44);
              }
            } else if (section === 'partial-save') {
              await body
                .getByRole('switch', { name: 'Watch Task pull requests' })
                .click();
              const feedback = body.getByRole('switch', {
                name: 'Fix failing checks automatically',
              });
              await feedback.click();
              await body
                .getByRole('button', { name: 'Save', exact: true })
                .click();
              await expect(
                body.getByText(
                  'Some settings were saved. Unsaved changes are kept here until you retry.',
                ),
              ).toBeVisible();
              await expect(feedback).toBeChecked();
            } else if (section === 'unavailable') {
              await expect(
                body.getByText('Project memory, models and usage is off', {
                  exact: true,
                }),
              ).toBeVisible();
              await expect(
                body.getByRole('button', {
                  name: 'Enable it in Feature previews',
                }),
              ).toBeVisible();
            } else if (section === 'pull-requests-unavailable') {
              await expect(
                body.getByRole('button', { name: 'Choose a folder' }),
              ).toBeVisible();
            } else if (section === 'brief') {
              await expect(
                body.getByRole('textbox', { name: 'Goal', exact: true }),
              ).toHaveValue('Ship the new export flow by Friday');
            } else if (section === 'memory') {
              await expect(
                body.getByText('The release moved to Friday', { exact: true }),
              ).toBeVisible();
            } else if (section === 'models') {
              await expect(
                body.getByRole('combobox', { name: 'Agent', exact: true }),
              ).toBeVisible();
            } else if (section === 'workspace') {
              await expect(
                body.getByRole('textbox', { name: 'Folder' }),
              ).toBeVisible();
            } else if (settingsSection === 'views') {
              await expect(
                body.getByRole('button', { name: 'Add one of your apps' }),
              ).toBeVisible();
              await expect(
                body.getByText(
                  'From your app Release desk · this project only',
                ),
              ).toBeVisible();
              const showNotes = body.getByRole('switch', {
                name: 'Show Release notes as a tab',
              });
              await expect(showNotes).toBeVisible();
              await expect(showNotes).not.toBeChecked();
              // Measures the words, so padding inside a tappable title counts.
              const rows = await body.locator('.page-row').evaluateAll((all) =>
                all.map((row) => {
                  const words = document.createRange();
                  words.selectNodeContents(
                    row.querySelector('.page-row__label')!,
                  );
                  return {
                    name: words.toString(),
                    left: Math.round(words.getBoundingClientRect().left),
                    bottom: row.getBoundingClientRect().bottom,
                    divider: getComputedStyle(row).borderBottomStyle,
                  };
                }),
              );
              expect(rows.map((row) => row.name)).toEqual([
                'Overview',
                'Release notes',
                'Files',
              ]);
              expect(new Set(rows.map((row) => row.left)).size).toBe(1);
              expect(rows.map((row) => row.divider)).toEqual(
                rows.map(() => 'solid'),
              );
              const addApp = await body
                .getByRole('button', { name: 'Add one of your apps' })
                .boundingBox();
              expect(addApp!.y - rows.at(-1)!.bottom).toBeGreaterThanOrEqual(8);
              if (size === 'desktop') {
                // This toolbar replaces its skeleton only once the layouts
                // read has settled, so Overview proves the list is resolved
                // before the absence check. A dialog would hide the sidebar.
                const sidebarViews = page
                  .getByRole('navigation', {
                    name: 'Primary navigation',
                    exact: true,
                  })
                  .getByRole('toolbar', {
                    name: 'Export redesign views in sidebar',
                    exact: true,
                  });
                await expect(
                  sidebarViews.getByRole('button', {
                    name: 'Overview',
                    exact: true,
                  }),
                ).toBeVisible();
                await expect(
                  sidebarViews.getByRole('button', {
                    name: 'Release notes',
                    exact: true,
                  }),
                ).toHaveCount(0);
              }
              if (section === 'views-remove') {
                if (size === 'mobile') {
                  await body
                    .getByRole('button', { name: 'Release notes', exact: true })
                    .click();
                  const actions = page.getByRole('dialog', {
                    name: 'Release notes',
                  });
                  await expect(actions).toBeVisible();
                  await expect
                    .poll(async () => {
                      const panel = await actions.boundingBox();
                      return panel ? Math.round(panel.y + panel.height) : 0;
                    })
                    .toBe(viewport.height);
                  await actions
                    .getByRole('button', { name: 'Remove', exact: true })
                    .click();
                } else {
                  await body
                    .getByRole('button', { name: 'Remove', exact: true })
                    .click();
                }
                await expect(
                  page.getByRole('heading', {
                    name: 'Remove Release notes from Export redesign?',
                  }),
                ).toBeVisible();
              }
            } else if (section === 'settings-list') {
              await expect(
                page.getByRole('navigation', {
                  name: 'Project settings sections',
                }),
              ).toBeVisible();
            } else if (section === 'add-view') {
              await page
                .getByRole('button', {
                  name: viewport.width === 390 ? 'Add view' : 'Add a view',
                  exact: true,
                })
                .click();
              const picker = page.getByRole('dialog', {
                name: 'Views in Export redesign',
              });
              await expect(
                picker.getByRole('link', {
                  name: 'Find apps with a project view',
                }),
              ).toBeVisible();
              await expect(picker.getByText('Not for projects')).toBeVisible();
              await expect(
                picker.getByRole('button', { name: 'Add', exact: true }),
              ).toBeEnabled();
              await picker.evaluate((element) =>
                Promise.all(
                  element
                    .getAnimations({ subtree: true })
                    .filter(
                      (animation) =>
                        animation.effect?.getTiming().iterations !== Infinity,
                    )
                    .map((animation) =>
                      animation.finished.catch(() => undefined),
                    ),
                ),
              );
            } else {
              await expect(
                body.getByRole('table', { name: 'By Task' }),
              ).toBeVisible();
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            ).toBe(true);
          },
          async cleanup() {
            await runCleanups([
              ...cleanups.splice(0),
              async () => {
                if (!created) return;
                const removed = await request.delete(
                  `${resolveE2EApiBase()}/api/projects/${slug}`,
                );
                expect(removed.ok()).toBe(true);
                created = false;
              },
            ]);
          },
        };
      }),
    ),
  );
}

function externalHistoryScreens(): Screen[] {
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).map((theme): Screen => {
      const device = viewport === MOBILE ? 'mobile' : 'desktop';
      const id = 'a'.repeat(64);
      let cleanups: Array<() => Promise<void>> = [];
      const read = (data: unknown) => async (route: Route) => {
        if (route.request().method() !== 'GET')
          return rejectUnexpectedFixtureRequest(route);
        await route.fulfill({ json: { success: true, data } });
      };
      return {
        name: `external-history-${theme}-${device}`,
        title: `Third-party history — ${theme} (${device})`,
        path: '/?dock=open',
        viewport,
        beforeGoto: async (page) => {
          await clearDockGalleryStorage(page);
          cleanups = [
            await withRoute(page, '**/.well-known/station/v1', (route) =>
              fulfillGalleryStationHandshake(route, true),
            ),
            await withRoute(
              page,
              '**/api/feature-previews',
              read([
                {
                  id: 'external-session-history',
                  label: 'Third-party history',
                  description:
                    'Now a setting in Host options, with a choice for each engine. This switch can no longer be changed.',
                  enabled: true,
                  graduated: true,
                },
              ]),
            ),
            // A host that serves the setting: the import offers only the
            // engines turned on there.
            await withRoute(
              page,
              '**/api/orchestration/external-history/settings',
              read({
                enabled: true,
                providers: {
                  claude: true,
                  codex: false,
                  opencode: false,
                  grok: false,
                  acp: false,
                },
                acpListing: false,
              }),
            ),
            await withRoute(
              page,
              '**/api/orchestration/external-history?**',
              read({
                sessions: [
                  {
                    id,
                    provider: 'claude',
                    cwd: '/work/atlas',
                    updatedAt: '2026-04-01T12:00:00.000Z',
                    hasTranscript: true,
                  },
                ],
                nextOffset: null,
                partial: false,
              }),
            ),
            await withRoute(
              page,
              `**/api/orchestration/external-history/${id}/transcript**`,
              read({
                messages: [
                  {
                    id: 'user',
                    role: 'user',
                    text: 'Check which tests cover the refresh behavior.',
                  },
                  {
                    id: 'reply',
                    role: 'assistant',
                    text: 'The project tests cover refresh after a successful save and after a connection error.',
                  },
                ],
                nextCursor: null,
                startsNearEnd: false,
              }),
            ),
          ];
        },
        afterGoto: async (page) => {
          await page.evaluate(
            (mode) => document.documentElement.setAttribute('data-theme', mode),
            theme,
          );
          const dock = page.getByRole('region', { name: 'Chat dock' });
          const inbox = dock.getByRole(
            viewport === MOBILE ? 'region' : 'complementary',
            { name: 'Chats', exact: true },
          );
          // The desktop list's filter is in the list; the phone's is in the bar.
          const filter = (viewport === MOBILE ? dock : inbox).getByRole(
            'button',
            { name: /^Filter chats/ },
          );
          await expect(dock).toBeVisible();
          const toggle = dock.getByRole('button', {
            name: /^(Show )?Chats(?: [—·].*)?$/i,
          });
          await expect
            .poll(
              async () =>
                (await filter.isVisible()) || (await toggle.isVisible()),
            )
            .toBe(true);
          if (!(await filter.isVisible())) await toggle.click();
          await filter.click();
          await page
            .getByRole(viewport === MOBILE ? 'button' : 'menuitem', {
              name: 'Import from other tools…',
              exact: true,
            })
            .click();
          const dialog = page.getByRole('dialog', {
            name: 'Import from other tools',
          });
          await dialog.getByRole('button', { name: /^Claude Code/ }).click();
          await expect(
            dialog.getByText('Check which tests cover the refresh behavior.'),
          ).toBeVisible();
          await expect(
            dialog.getByRole('button', { name: 'Import conversation' }),
          ).toBeVisible();
        },
        cleanup: async () => {
          await runCleanups(cleanups);
          cleanups = [];
        },
      };
    }),
  );
}

function pairingReviewScreens(): Screen[] {
  const requestId = 'gallery-access-request';
  const attentionPath = '**/api/attention*';
  const decisionPath = `**/api/pairing/requests/${requestId}/confirm`;
  const deviceName = 'Phone · Safari';
  const states = [
    'station-devices-pending',
    'access-request-review',
    'access-request-review-typed',
    'access-request-review-invalid',
    'access-request-review-mismatch',
    'access-request-review-passkey',
    'access-request-review-decided',
    'access-request-review-multiple',
    'access-request-review-invalid-address',
    'access-request-review-operator-required',
    'access-request-review-extras-off',
    'access-request-review-own-device',
    'access-request-link-decided',
  ] as const;
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      states.map((state): Screen => {
        const device = viewport === MOBILE ? 'mobile' : 'desktop';
        const passkey =
          state === 'access-request-review-passkey' ||
          state === 'access-request-review-invalid-address';
        const timestamp = new Date().toISOString();
        const request: DevicePairingAttentionItem = {
          id: `device-pairing:${requestId}`,
          kind: 'device-pairing',
          source: { requestId },
          deviceName,
          title: 'A device is asking to connect',
          body: `${deviceName} is waiting for approval on this Station.`,
          requestedScope:
            'orchestration:read orchestration:operate terminal:operate',
          // The Station app asks for the two elevated permissions too.
          ...(state === 'access-request-review-extras-off' ||
          state === 'access-request-review-own-device'
            ? {
                requestedScope:
                  'orchestration:read orchestration:operate terminal:operate coding:exec approval:full-access',
                unchosenScope:
                  'orchestration:read orchestration:operate terminal:operate',
                ownDeviceActsAsOwner: true as const,
                ...(state === 'access-request-review-own-device'
                  ? { deviceOwner: 'operator' as const }
                  : {
                      deviceOwner: 'person' as const,
                      requesterLogin: 'maya@example.test',
                    }),
              }
            : {}),
          viewerCanDecide: true,
          viewerCanApprove: true,
          viewerCanDeny: true,
          numberEntry: passkey ? 'passkey-page' : 'here',
          openHref: '/station/devices',
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        let cleanup: (() => Promise<void>) | undefined;
        return {
          name: `${state}-${theme}-${device}`,
          title: `${state.replaceAll('-', ' ')} (${theme}, ${device})`,
          path:
            state === 'access-request-link-decided'
              ? '/station/devices?request=gallery-ended'
              : '/station/devices',
          viewport,
          captureTheme: theme,
          beforeGoto: async (page) => {
            const items =
              state === 'access-request-link-decided'
                ? []
                : state === 'access-request-review-multiple'
                  ? [
                      request,
                      {
                        ...request,
                        id: 'device-pairing:gallery-access-other',
                        source: { requestId: 'gallery-access-other' },
                        deviceName: 'Kitchen tablet',
                        body: 'Kitchen tablet is waiting for approval on this Station.',
                      },
                    ]
                  : [request];
            const attention = (route: Route) =>
              route.fulfill({
                json: {
                  success: true,
                  data: { items, pendingCount: items.length },
                },
              });
            const decide = async (route: Route) => {
              if (state === 'access-request-review-invalid-address') {
                expect(route.request().postDataJSON()).toEqual({});
                return route.fulfill({
                  status: 202,
                  json: {
                    status: 'step_up_required',
                    transaction: {
                      id: 'gallery-consent',
                      reviewUrl:
                        'https://unrelated.gallery.test/consent/gallery-consent',
                      expiresAt: Date.now() + 300_000,
                    },
                  },
                });
              }
              expect(route.request().postDataJSON()).toEqual({
                matchNumber: '482914',
              });
              const refusals = {
                'access-request-review-decided': [409, 'request_decided'],
                'access-request-review-operator-required': [
                  403,
                  'approval_requires_operator',
                ],
              } as const;
              const [status, error] =
                state in refusals
                  ? refusals[state as keyof typeof refusals]
                  : [409, 'match_number_mismatch'];
              return route.fulfill({ status, json: { error } });
            };
            await page.route(attentionPath, attention);
            await page.route(decisionPath, decide);
            cleanup = async () => {
              await page.unroute(attentionPath, attention);
              await page.unroute(decisionPath, decide);
            };
          },
          afterGoto: async (page) => {
            if (state === 'access-request-link-decided') {
              await expect(
                page.getByText(/That request has already been decided/),
              ).toBeVisible();
              return;
            }
            const row = page
              .getByRole('list', {
                name: 'Devices asking for access',
              })
              .getByRole('listitem')
              .filter({ hasText: deviceName });
            await expect(
              row.getByText('You’ll type the number its screen shows.'),
            ).toBeVisible();
            if (state === 'station-devices-pending') return;
            await row.getByRole('button', { name: 'Review' }).click();
            const dialog = page.getByRole('dialog', {
              name: `${deviceName} is asking to connect`,
            });
            if (passkey) {
              await expect(
                dialog.getByText(/Next, type the number/),
              ).toBeVisible();
              const continueReview = dialog.getByRole('button', {
                name: 'Continue',
              });
              await expect(continueReview).toBeVisible();
              if (state === 'access-request-review-invalid-address') {
                await continueReview.click();
                await expect(dialog.getByRole('alert')).toContainText(
                  'invalid confirmation address',
                );
              }
              return;
            }
            const entry = dialog.getByRole('textbox', {
              name: 'Number shown on the device',
            });
            await expect(entry).toBeFocused();
            const extras = [/^Run commands/, /^Skip approval prompts/].map(
              (name) => dialog.getByRole('checkbox', { name }),
            );
            if (state === 'access-request-review-own-device') {
              await expect(
                dialog.getByText('everything you can do here'),
              ).toBeVisible();
              for (const extra of extras) await expect(extra).toHaveCount(0);
            }
            if (state === 'access-request-review-extras-off') {
              await dialog.getByText('Change', { exact: true }).click();
              for (const extra of extras) {
                await expect(extra).toBeVisible();
                await expect(extra).not.toBeChecked();
              }
              await extras[1].scrollIntoViewIfNeeded();
            }
            if (state === 'access-request-review-typed')
              await entry.fill('482913');
            if (state === 'access-request-review-invalid') {
              await entry.fill('4829');
              await dialog.getByRole('button', { name: 'Approve' }).click();
              await expect(entry).toBeFocused();
              await expect(dialog.getByRole('alert')).toHaveText(
                'Type all six digits.',
              );
            }
            if (state === 'access-request-review-multiple')
              await expect(
                dialog.getByText(/2 devices are asking right now/),
              ).toBeVisible();
            if (
              state === 'access-request-review-mismatch' ||
              state === 'access-request-review-decided' ||
              state === 'access-request-review-operator-required'
            ) {
              await entry.fill('482914');
              await dialog.getByRole('button', { name: 'Approve' }).click();
              if (state === 'access-request-review-decided') {
                await expect(
                  dialog.getByRole('heading', { name: /already been decided/ }),
                ).toBeFocused();
              } else if (state === 'access-request-review-mismatch') {
                await expect(dialog.getByRole('alert')).toContainText(
                  'Number didn’t match',
                );
                await expect(dialog.getByRole('alert')).toContainText(
                  'It will show a new number.',
                );
                await expect(dialog).toBeFocused();
              } else {
                await expect(dialog.getByRole('alert')).toContainText(
                  'It asks for the number the device shows.',
                );
              }
            }
          },
          cleanup: async () => cleanup?.(),
        };
      }),
    ),
  );
}

async function galleryPairingFixture(
  page: Page,
  caseId: string,
  options: {
    endpoint?: string;
    profileId?: string;
    clearActiveChats?: boolean;
  } = {},
) {
  const base = process.env.PW_BASE_URL ?? test.info().project.use.baseURL;
  const resetUrl = new URL(`/__gallery__/reset-pairing/${caseId}`, base);
  const routes: (() => Promise<void>)[] = [];
  const register = async (
    url: string,
    handler: (route: Route) => Promise<void> | void,
  ) => {
    routes.push(await withRoute(page, url, handler));
  };
  await register(resetUrl.href, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  );
  const clearStored = () =>
    page.evaluate(async ({ endpoint, profileId, clearActiveChats }) => {
      for (const target of [location.origin, ...(endpoint ? [endpoint] : [])]) {
        localStorage.removeItem(
          `station-pairing-pending-exchange:v1:${target}:direct`,
        );
        localStorage.removeItem(
          `station-pairing-exchange-journal:v1:${target}:direct`,
        );
      }
      await new Promise<void>((resolve, reject) => {
        const remove = indexedDB.deleteDatabase(
          'station-pairing-exchange-journal',
        );
        remove.onsuccess = () => resolve();
        remove.onerror = () => reject(remove.error);
      });
      if (profileId) {
        const key = 'station-connect-connections';
        const profiles: { id: string }[] = JSON.parse(
          localStorage.getItem(key) ?? '[]',
        );
        localStorage.setItem(
          key,
          JSON.stringify(profiles.filter(({ id }) => id !== profileId)),
        );
      }
      if (clearActiveChats) sessionStorage.removeItem('activeChats');
    }, options);
  const reset = async () => {
    // A live reconciler can write a journal hold while its storage is cleared.
    await page.goto(resetUrl.href);
    await clearStored();
  };
  const cleanup = async () => {
    try {
      try {
        // The app, and its reconciler, are gone by then.
        if (!page.isClosed()) await clearStored();
      } finally {
        for (const unroute of routes.reverse()) {
          if (page.isClosed()) break;
          await unroute();
        }
      }
    } catch (error) {
      if (!page.isClosed()) throw error;
    }
  };
  return { origin: resetUrl.origin, register, reset, cleanup };
}

function pairingRequesterScreens(): Screen[] {
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      (
        [
          'waiting',
          'mismatch',
          'update-required',
          'station-update-required',
          'legacy-pending',
          'chrome-mismatch',
        ] as const
      ).map((state): Screen => {
        const device = viewport === MOBILE ? 'mobile' : 'desktop';
        const chromeMismatch = state === 'chrome-mismatch';
        const mismatch = state === 'mismatch' || chromeMismatch;
        const pendingStation = {
          endpoint: 'https://waiting.gallery.test',
          id: 'gallery-waiting-station',
          label: 'Waiting Station',
          environmentId: '00000000-0000-4000-8000-000000000532',
        };
        const refusal =
          state === 'update-required' || state === 'station-update-required';
        let cleanup: (() => Promise<void>) | undefined;
        const requestId = `gallery-request-${state}-${theme}-${device}`;
        const request = {
          requestId,
          offerId: 'gallery-offer',
          proof: 'gallery-request-proof',
        };
        return {
          name: `connect-request-${state}-${theme}-${device}`,
          title: `Request access, ${state} (${theme}, ${device})`,
          path: '/',
          viewport,
          captureTheme: theme,
          connectionAccessibleName:
            state === 'waiting'
              ? `${GALLERY_CONNECTION_NAME}, Waiting for approval. Your number is 4 8 2, 9 1 3., needs a look, Station menu`
              : state === 'legacy-pending' || state === 'chrome-mismatch'
                ? `${GALLERY_CONNECTION_NAME}, needs a look, Station menu`
                : undefined,
          beforeGoto: async (page) => {
            const {
              origin,
              register,
              reset,
              cleanup: release,
            } = await galleryPairingFixture(page, requestId, {
              endpoint: pendingStation.endpoint,
              profileId: pendingStation.id,
            });
            cleanup = release;
            await reset();
            const exchangeMatch = new URL(
              PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
              chromeMismatch ? pendingStation.endpoint : origin,
            ).href;
            const handshakePath = new URL(PUBLIC_STATION_HANDSHAKE_PATH, origin)
              .href;
            const oldStation = (route: Route) =>
              fulfillGalleryStationHandshake(route, false, {
                accessRequestMatchNumberV1: false,
              });
            const requested = (route: Route) =>
              state === 'station-update-required'
                ? rejectUnexpectedFixtureRequest(route)
                : state === 'update-required'
                  ? route.fulfill({
                      status: 400,
                      json: { error: 'update_required' },
                    })
                  : route.fulfill({
                      status: 202,
                      json: {
                        ...request,
                        environmentId: GALLERY_ENVIRONMENT_ID,
                        matchNumber: '482913',
                        expiresAt: Date.now() + 300_000,
                        deviceName: 'Phone · Safari',
                      } satisfies DevicePairingAccessRequestResponse,
                    });
            const exchange = (route: Route) => {
              const headers = chromeMismatch
                ? {
                    'Access-Control-Allow-Origin': origin,
                    'Access-Control-Allow-Credentials': 'true',
                    'Access-Control-Allow-Headers':
                      'content-type, x-station-client-protocol',
                    'Access-Control-Allow-Methods': 'POST, OPTIONS',
                  }
                : undefined;
              if (chromeMismatch && route.request().method() === 'OPTIONS')
                return route.fulfill({ status: 204, headers });
              expect(route.request().method()).toBe('POST');
              expect(route.request().postDataJSON()).toMatchObject(request);
              return mismatch
                ? route.fulfill({
                    status: 403,
                    headers,
                    json: { error: 'request_denied', reason: 'match_mismatch' },
                  })
                : route.fulfill({
                    status: 409,
                    json: { error: 'request_not_confirmed' },
                  });
            };
            if (state === 'station-update-required')
              await register(handshakePath, oldStation);
            await register(
              new URL(PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH, origin).href,
              requested,
            );
            await register(exchangeMatch, exchange);
          },
          afterGoto: async (page) => {
            if (state === 'legacy-pending' || chromeMismatch) {
              const denied = chromeMismatch
                ? page.waitForResponse(
                    (response) =>
                      response.url() ===
                        `${pendingStation.endpoint}${PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH}` &&
                      response.request().method() === 'POST' &&
                      response.status() === 403,
                  )
                : null;
              const seed = page.evaluate(
                ({
                  request,
                  environmentId,
                  targetConnectionId,
                  targetConnectionLabel,
                  legacy,
                  pendingStation,
                }) => {
                  const endpoint = pendingStation?.endpoint ?? location.origin;
                  if (pendingStation) {
                    const key = 'station-connect-connections';
                    const profiles = JSON.parse(
                      localStorage.getItem(key) ?? '[]',
                    );
                    const newValue = JSON.stringify([
                      ...profiles,
                      {
                        profileVersion: 4,
                        id: pendingStation.id,
                        name: pendingStation.label,
                        url: endpoint,
                        environmentId: pendingStation.environmentId,
                        credentialState: 'required',
                      },
                    ]);
                    localStorage.setItem(key, newValue);
                    window.dispatchEvent(
                      new StorageEvent('storage', { key, newValue }),
                    );
                  }
                  const requestedAt = Date.now();
                  localStorage.setItem(
                    `station-pairing-pending-exchange:v1:${endpoint}:direct`,
                    JSON.stringify({
                      ...request,
                      endpoint,
                      expiresAt: requestedAt + 300_000,
                      requestedAt,
                      requestKind: 'direct',
                      expectedEnvironmentId: environmentId,
                      targetConnectionId,
                      targetConnectionLabel,
                      deviceName: 'Phone · Safari',
                      browserSession: true,
                      ...(legacy ? {} : { matchNumber: '482913' }),
                    }),
                  );
                  window.dispatchEvent(
                    new Event('station-connect:pending-exchange-change'),
                  );
                },
                {
                  request,
                  environmentId: chromeMismatch
                    ? pendingStation.environmentId
                    : GALLERY_ENVIRONMENT_ID,
                  targetConnectionId: chromeMismatch
                    ? pendingStation.id
                    : GALLERY_CONNECTION_ID,
                  targetConnectionLabel: chromeMismatch
                    ? pendingStation.label
                    : GALLERY_CONNECTION_NAME,
                  pendingStation: chromeMismatch ? pendingStation : undefined,
                  legacy: state === 'legacy-pending',
                },
              );
              await Promise.all([denied, seed]);
              if (chromeMismatch) {
                const status = page.getByRole('status').filter({
                  has: page.getByRole('button', { name: 'Review Station' }),
                });
                await expect(
                  status.getByText(
                    `${pendingStation.label} turned this device down because the number typed there didn’t match. Ask for access again if that was you.`,
                    { exact: true },
                  ),
                ).toBeVisible();
                return;
              }
            }
            await page.evaluate(
              (event) =>
                window.dispatchEvent(
                  new CustomEvent(event, {
                    detail: { mode: 'request-access' },
                  }),
                ),
              OPEN_CONNECTIONS_MODAL_EVENT,
            );
            const dialog = page.getByRole('dialog', {
              name: 'Request Access',
              exact: true,
            });
            if (state === 'legacy-pending') {
              await expect(
                dialog.getByText(/sent before this device could show a number/),
              ).toBeVisible();
              return;
            }
            await dialog
              .getByRole('textbox', { name: 'Name this device', exact: true })
              .fill('Phone · Safari');
            await dialog
              .getByRole('button', { name: 'Request access', exact: true })
              .click();
            if (refusal) {
              await expect(
                dialog.getByText(
                  state === 'update-required'
                    ? 'This Station now asks whoever approves to type a number your device shows. Update Station on this device, then ask again.'
                    : 'The Station needs an update before it can take this request. Update it, then try again.',
                  { exact: true },
                ),
              ).toBeVisible();
            } else if (mismatch) {
              await expect(dialog.getByRole('alert')).toContainText(
                'Number didn’t match',
              );
              await expect(dialog.getByRole('alert')).toContainText(
                'Ask again to get a new number.',
              );
              await expect(
                dialog.getByRole('button', { name: 'Ask again' }),
              ).toBeVisible();
            } else {
              await expect(
                dialog.getByText('482 913', { exact: true }),
              ).toBeVisible();
              await expect(
                dialog.getByText('Where to approve it'),
              ).toBeVisible();
            }
          },
          afterAudit:
            state !== 'waiting'
              ? undefined
              : async (page) => {
                  await page
                    .getByRole('dialog', {
                      name: 'Request Access',
                      exact: true,
                    })
                    .getByRole('button', { name: 'Stop waiting' })
                    .click();
                  await assertGalleryConnectionChrome(page);
                },
          cleanup: async () => {
            const release = cleanup;
            cleanup = undefined;
            await release?.();
          },
        };
      }),
    ),
  );
}

function pairingManagerScreens(): Screen[] {
  const targetId = 'gallery-account-review';
  const requestsPath = '**/api/pairing/requests';
  const attentionPath = '**/api/attention*';
  const decisionPath = `**/api/pairing/requests/${targetId}/confirm`;
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      (
        [
          'inline',
          'account',
          'mismatch',
          'decided',
          'old-approver',
          'authentication-required',
        ] as const
      ).map((state): Screen => {
        const device = viewport === MOBILE ? 'mobile' : 'desktop';
        const account = state === 'account';
        const name = account ? 'Selected browser' : 'Phone · Safari';
        let cleanup: (() => Promise<void>) | undefined;
        return {
          name: `connections-manager-${state}-${theme}-${device}`,
          title: `Connections manager, ${state} (${theme}, ${device})`,
          path: account
            ? `/station/devices?request=${targetId}`
            : '/station/devices',
          viewport,
          captureTheme: theme,
          beforeGoto: async (page) => {
            const row: DevicePairingRequest = {
              requestId: targetId,
              offerId: 'gallery-pairing-offer',
              deviceName: name,
              scope: 'orchestration:read',
              kind: 'device',
              source: 'same-origin',
              createdAt: Date.now(),
              expiresAt: Date.now() + 300_000,
              status: 'pending',
              ...(account
                ? {
                    requireAccountBinding: true,
                    numberEntry: 'passkey-page',
                    accountCandidate: {
                      issuer: 'https://accounts.gallery.test',
                      subject: 'sample-operator',
                      displayName: 'Sample account',
                    },
                  }
                : { numberEntry: 'here' }),
            };
            const other = {
              ...row,
              requestId: 'other-gallery-request',
              deviceName: 'Other browser',
            };
            const attentionItem = (
              entry: DevicePairingRequest,
            ): DevicePairingAttentionItem => ({
              id: `device-pairing:${entry.requestId}`,
              kind: 'device-pairing',
              source: { requestId: entry.requestId },
              title: 'A device is asking to connect',
              body: 'A browser is waiting for approval.',
              deviceName: entry.deviceName,
              requestedScope: entry.scope,
              requiresAccountBinding: true,
              numberEntry: 'passkey-page',
              viewerCanDecide: true,
              viewerCanApprove: true,
              viewerCanDeny: true,
              openHref: '/station/devices',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            });
            let decided = false;
            const requests = (route: Route) =>
              route.fulfill({
                json: {
                  requests: decided ? [] : account ? [other, row] : [row],
                },
              });
            const attention = (route: Route) =>
              route.fulfill({
                json: {
                  success: true,
                  data: {
                    items: [attentionItem(other), attentionItem(row)],
                    pendingCount: 2,
                  },
                },
              });
            const decide = (route: Route) => {
              expect(route.request().postDataJSON()).toEqual({
                matchNumber: '482914',
              });
              decided = state === 'mismatch' || state === 'decided';
              return route.fulfill({
                status:
                  state === 'old-approver'
                    ? 400
                    : state === 'authentication-required'
                      ? 401
                      : 409,
                json: {
                  error:
                    state === 'old-approver'
                      ? 'match_number_required'
                      : state === 'authentication-required'
                        ? 'authentication_required'
                        : state === 'mismatch'
                          ? 'match_number_mismatch'
                          : 'request_decided',
                },
              });
            };
            await page.route(requestsPath, requests);
            await page.route(decisionPath, decide);
            if (account) await page.route(attentionPath, attention);
            cleanup = async () => {
              await page.unroute(requestsPath, requests);
              await page.unroute(decisionPath, decide);
              if (account) await page.unroute(attentionPath, attention);
            };
          },
          afterGoto: async (page) => {
            if (!account) {
              await page.evaluate(
                (event) =>
                  window.dispatchEvent(
                    new CustomEvent(event, { detail: { mode: 'pair-host' } }),
                  ),
                OPEN_CONNECTIONS_MODAL_EVENT,
              );
            }
            const dialog = page.getByRole(
              'dialog',
              account ? { name: 'Review access request' } : {},
            );
            const requests = dialog.getByRole('region', {
              name: 'Device access requests',
            });
            await expect(
              requests.getByText(name, { exact: true }),
            ).toBeVisible();
            if (account) {
              await expect(
                requests.getByText('Other browser', { exact: true }),
              ).toHaveCount(0);
              await expect(
                requests.getByText(/Next, type the number/),
              ).toBeVisible();
              await requests
                .getByRole('radio', {
                  name: /Sample account’s device/,
                })
                .check();
              await expect(
                requests.getByRole('button', { name: 'Continue' }),
              ).toBeEnabled();
              return;
            }
            const field = requests.getByRole('textbox', {
              name: 'Number shown on the device',
            });
            await expect(field).toBeVisible();
            if (state === 'inline') return;
            await field.fill('482914');
            await requests.getByRole('button', { name: 'Approve' }).click();
            const alert = dialog.getByRole('alert').filter({
              hasText:
                state === 'mismatch'
                  ? 'Number didn’t match'
                  : state === 'decided'
                    ? 'That request has already been decided'
                    : state === 'authentication-required'
                      ? 'Reconnect it, then try again.'
                      : 'Update Station on this device, then approve again.',
            });
            await expect(alert).toBeInViewport({ ratio: 1 });
          },
          cleanup: async () => cleanup?.(),
        };
      }),
    ),
  );
}

function peerRequestScreens(): Screen[] {
  const destination = 'https://peer.gallery.test';
  const destinationId = '11111111-1111-4111-8111-111111111112';
  const enrollmentPath = '**/api/environments/peers/enrollments**';
  const handshakePath = `${destination}${PUBLIC_STATION_HANDSHAKE_PATH}`;
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).flatMap((theme) =>
      (['waiting', 'collapsed', 'mismatch'] as const).map((state): Screen => {
        const device = viewport === MOBILE ? 'mobile' : 'desktop';
        let cleanup: (() => Promise<void>) | undefined;
        const enrollments = new Map<string, PeerEnrollment>();
        const started: string[] = [];
        return {
          name: `connect-station-peer-${state}-${theme}-${device}`,
          title: `Connect a Station, peer approval ${state} (${theme}, ${device})`,
          path: '/',
          viewport,
          captureTheme: theme,
          beforeGoto: async (page) => {
            started.length = 0;
            enrollments.clear();
            const handshake = (route: Route) =>
              fulfillGalleryStationHandshake(route, false, {}, destinationId);
            const request = (route: Route) => {
              const pathname = new URL(route.request().url()).pathname;
              const method = route.request().method();
              if (method === 'POST' && pathname.endsWith('/enrollments')) {
                const { id } = route.request().postDataJSON() as {
                  id: string;
                };
                expect(route.request().postDataJSON()).toMatchObject({
                  apiBase: destination,
                  environmentId: destinationId,
                });
                started.push(id);
                const mismatch = state === 'mismatch' && started.length === 1;
                const enrollment: PeerEnrollment = {
                  id,
                  apiBase: destination,
                  environmentId: destinationId,
                  label: 'Peer Station',
                  status: mismatch ? 'mismatch' : 'pending',
                  expiresAt: Date.now() + 300_000,
                  ...(!mismatch && {
                    matchNumber: state === 'mismatch' ? '007120' : '482913',
                  }),
                };
                enrollments.set(id, enrollment);
                return route.fulfill({
                  json: { success: true, data: enrollment },
                });
              }
              if (method !== 'GET')
                return rejectUnexpectedFixtureRequest(route);
              const enrollment = enrollments.get(
                pathname.split('/').at(-1) ?? '',
              );
              return enrollment
                ? route.fulfill({ json: { success: true, data: enrollment } })
                : route.fulfill({
                    status: 404,
                    json: { error: 'not_found' },
                  });
            };
            await page.route(handshakePath, handshake);
            await page.route(enrollmentPath, request);
            cleanup = async () => {
              await page.evaluate(
                ({ destination, destinationId }) => {
                  for (const key of Object.keys(sessionStorage)) {
                    if (
                      key.startsWith('station-peer-enrollment:') &&
                      key.endsWith(`:${destination}:${destinationId}`)
                    )
                      sessionStorage.removeItem(key);
                  }
                },
                { destination, destinationId },
              );
              await page.unroute(handshakePath, handshake);
              await page.unroute(enrollmentPath, request);
            };
          },
          afterGoto: async (page) => {
            await page.evaluate(
              ({ event, destination }) =>
                window.dispatchEvent(
                  new CustomEvent(event, {
                    detail: {
                      mode: 'connect-station',
                      peerOnly: true,
                      address: destination,
                      name: 'Peer Station',
                    },
                  }),
                ),
              { event: OPEN_CONNECTIONS_MODAL_EVENT, destination },
            );
            const dialog = page.getByRole('dialog', {
              name: 'Connect a Station',
            });
            await dialog
              .getByRole('button', { name: 'Request selected access' })
              .click();
            if (state === 'mismatch') {
              const alert = dialog.getByRole('alert');
              await expect(alert).toContainText('Number didn’t match');
              await expect(alert).toContainText(
                'Ask again to get a new number.',
              );
              const peer = dialog.getByRole('region', { name: 'Peer access' });
              await expect(peer.getByText(/Approval expires/)).toHaveCount(0);
              await expect(
                peer.getByRole('group', { name: 'Peer request actions' }),
              ).toHaveCount(0);
              const askAgain = peer.getByRole('button', { name: 'Ask again' });
              await expect(askAgain).toBeVisible();
              if (device === 'desktop') {
                const retry = await askAgain.boundingBox();
                const deviceAction = await dialog
                  .getByRole('button', {
                    name: 'Request access for this device',
                  })
                  .boundingBox();
                expect(retry).not.toBeNull();
                expect(deviceAction).not.toBeNull();
                expect(retry!.width).toBeLessThan(deviceAction!.width);
                expect(retry!.x).toBeCloseTo(deviceAction!.x, 0);
              }
              return;
            }
            await expect(
              dialog.getByText('482 913', { exact: true }),
            ).toBeVisible();
            await expect(
              dialog.getByText('Where to approve it', { exact: true }),
            ).toBeVisible();
            if (state === 'collapsed') {
              await dialog
                .getByRole('button', { name: 'Done', exact: true })
                .click();
              await expect(
                page.getByText('Waiting for approval · 482 913', {
                  exact: true,
                }),
              ).toBeVisible();
            }
          },
          afterAudit:
            state === 'mismatch'
              ? async (page) => {
                  const peer = page.getByRole('region', {
                    name: 'Peer access',
                  });
                  await peer.getByRole('button', { name: 'Ask again' }).click();
                  await expect(
                    peer.getByText('007 120', { exact: true }),
                  ).toBeVisible();
                  expect(started).toHaveLength(2);
                  expect(started[1]).not.toBe(started[0]);
                }
              : undefined,
          cleanup: async () => cleanup?.(),
        };
      }),
    ),
  );
}

function shareAnswerPairingScreens(): Screen[] {
  const id = 'gallery-share-answer';
  const title = 'Review a draft answer';
  const reply = 'The draft is ready to share with the review team.';
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).map((theme): Screen => {
      const device = viewport === MOBILE ? 'mobile' : 'desktop';
      const caseId = `${theme}-${device}`;
      const sessionId = `${id}-${caseId}`;
      const request = {
        offerId: `gallery-share-offer-${caseId}`,
        requestId: `gallery-share-request-${caseId}`,
        proof: `gallery-share-proof-${caseId}`,
      };
      let cleanup: (() => Promise<void>) | undefined;
      let exchanges = 0;
      return {
        name: `share-answer-pairing-${caseId}`,
        title: `Share Answer, pairing requested (${theme}, ${device})`,
        path: `/?dock=open&chat=${sessionId}`,
        viewport,
        captureTheme: theme,
        connectionAccessibleName: `${GALLERY_CONNECTION_NAME}, Waiting for approval. Your number is 4 8 2, 9 1 3., needs a look, Station menu`,
        beforeGoto: async (page) => {
          const {
            origin,
            register,
            reset,
            cleanup: release,
          } = await galleryPairingFixture(page, sessionId, {
            clearActiveChats: true,
          });
          cleanup = release;
          exchanges = 0;
          await reset();
          await page.addInitScript((id) => {
            if (new URLSearchParams(location.search).get('chat') !== id) return;
            const fetchPage = window.fetch.bind(window);
            window.fetch = async (input, init) => {
              const url = input instanceof Request ? input.url : String(input);
              if (
                new URL(url, location.href).pathname !==
                '/api/orchestration/events'
              )
                return fetchPage(input, init);
              return new Response(
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    init?.signal?.addEventListener(
                      'abort',
                      () => controller.close(),
                      { once: true },
                    );
                  },
                }),
                { headers: { 'Content-Type': 'text/event-stream' } },
              );
            };
          }, sessionId);
          await seedActiveChatSession(page, {
            conversationId: sessionId,
            agentSlug: 'demo-agent',
            title,
            urlScoped: true,
          });
          await mockRuntimeConversation(page, {
            id: sessionId,
            agentSlug: 'demo-agent',
            title,
            provider: 'claude',
            model: 'test-model',
            canContinue: true,
            turns: () =>
              buildLongSessionTurns({
                threadId: sessionId,
                provider: 'claude',
                turnCount: 1,
                promptText: () => 'Prepare a short update for the review team.',
                replyText: () => reply,
              }),
          });
          await register(
            new URL(PUBLIC_STATION_HANDSHAKE_PATH, origin).href,
            (route) => fulfillGalleryStationHandshake(route, true),
          );
          await register(
            '**/api/orchestration/sessions/read-model',
            orchestrationSessionFixture({ threadId: sessionId }),
          );
          await register('**/api/shares', (route) => {
            if (route.request().method() !== 'POST')
              return rejectUnexpectedFixtureRequest(route);
            expect(route.request().postDataJSON()).toMatchObject({
              sessionId,
              turnId: 'turn-0',
            });
            return route.fulfill({
              status: 401,
              headers: { [ACCOUNT_AUTHENTICATION_FAILURE_HEADER]: 'account' },
              json: { error: { code: 'auth_required' } },
            });
          });
          await register(
            new URL(PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH, origin).href,
            (route) => {
              if (route.request().method() !== 'POST')
                return rejectUnexpectedFixtureRequest(route);
              expect(route.request().postDataJSON()).toMatchObject({
                deviceName: 'This browser',
                showsMatchNumber: true,
              });
              return route.fulfill({
                status: 202,
                json: {
                  ...request,
                  environmentId: GALLERY_ENVIRONMENT_ID,
                  matchNumber: '482913',
                  expiresAt: Date.now() + 300_000,
                  deviceName: 'This browser',
                } satisfies DevicePairingAccessRequestResponse,
              });
            },
          );
          await register(
            new URL(PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH, origin).href,
            (route) => {
              if (route.request().method() !== 'POST')
                return rejectUnexpectedFixtureRequest(route);
              expect(route.request().postDataJSON()).toMatchObject(request);
              exchanges += 1;
              return route.fulfill({
                status: 409,
                json: { error: 'request_not_confirmed' },
              });
            },
          );
        },
        afterGoto: async (page) => {
          await expect(page.getByText(reply, { exact: true })).toBeVisible();
          if (device === 'desktop') {
            await page
              .getByRole('button', { name: 'More answer actions' })
              .press('Enter');
            await page
              .getByRole('menuitem', { name: 'Answer details' })
              .click();
          } else {
            await page
              .getByRole('button', { name: 'Answer details and actions' })
              .click();
            await page.getByRole('button', { name: 'Provenance' }).click();
          }
          const dialog = page.getByRole('dialog', { name: 'Provenance' });
          await dialog
            .getByRole('button', { name: 'Share answer (turn turn-0)' })
            .click();
          await dialog
            .getByRole('button', { name: 'Request pairing for this browser' })
            .click();
          const status = dialog
            .getByRole('status')
            .filter({ hasText: 'Requested.' });
          await expect(status).toHaveText(
            'Requested. Approve this browser in Devices with access, then share again.',
          );
          await expect.poll(() => exchanges).toBeGreaterThan(0);
          const number = dialog.getByText('482 913', { exact: true });
          await expect(number).toBeVisible();
          await expect(
            dialog.getByText('Whoever approves types this number.'),
          ).toBeVisible();
          const devices = dialog.getByRole('button', {
            name: 'Open Devices with access',
          });
          await expect(devices).toBeVisible();
          await expect(dialog.locator('.share-answer__pairing')).toHaveCSS(
            'flex-direction',
            'column',
          );
          const statusBox = await status.boundingBox();
          const numberBox = await number.boundingBox();
          const devicesBox = await devices.boundingBox();
          expect(numberBox?.y).toBeGreaterThan(
            statusBox!.y + statusBox!.height,
          );
          expect(devicesBox?.y).toBeGreaterThan(
            numberBox!.y + numberBox!.height,
          );
          await expect(devices).toBeInViewport();
          await expect(status).toBeInViewport({ ratio: 1 });
        },
        cleanup: async () => {
          const release = cleanup;
          cleanup = undefined;
          await release?.();
        },
      };
    }),
  );
}

// Keep the launcher in its trial. Only the poll after the accepted request
// reports a restart, so the offer alone cannot satisfy either capture.
function routeUpdateJourney(page: Page) {
  const trial = {
    state: 'updating',
    phase: 'trial',
    requestId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    fromVersion: '0.8.0-preview.1',
    targetVersion: '0.8.0-preview.2',
    attempts: 1,
  } satisfies ServiceUpdateProgress;
  let accepted = false;
  return withRoute(page, /\/api\/system\/core-update(?:[/?]|$)/, (route) => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());
    const endpoint = pathname + search;
    const base = '/api/system/core-update';
    if (request.method() === 'GET') {
      if (endpoint === `${base}?staged=1`)
        return route.fulfill({
          json: {
            installKind: 'archive-service',
            applyMethod: 'service-update',
            channel: 'preview',
            currentVersion: trial.fromVersion,
            latestVersion: trial.targetVersion,
            releaseCheck: 'verified',
            updateAvailable: true,
            serverIdentity: GALLERY_STATION_IDENTITY,
            provenanceIssue: null,
            technicalDetail: null,
            selfUpdateUnavailableReason: null,
            selfUpdateUnavailableCode: null,
            serviceUpdate: { state: 'idle' },
          },
        });
      if (endpoint === `${base}/running-turns`)
        return route.fulfill({ json: { turns: [], hiddenCount: 0 } });
      if (accepted && endpoint === `${base}/service-update?staged=1`)
        return route.fulfill({ json: trial });
    }
    if (!accepted && request.method() === 'POST' && endpoint === base) {
      accepted = true;
      return route.fulfill({
        status: 202,
        json: {
          success: true,
          serviceUpdate: { requestId: trial.requestId },
        },
      });
    }
    return rejectUnexpectedFixtureRequest(route);
  });
}

function updateJourneyScreens(): Screen[] {
  return [DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).map((theme): Screen => {
      const compact = viewport === MOBILE;
      let release: (() => Promise<void>) | undefined;
      return {
        name: compact
          ? `update-journey-compact-${theme}-mobile`
          : `update-journey-restart-${theme}-desktop`,
        title: compact ? 'Updates — Restart made smaller' : 'Updates — Restart',
        path: '/station',
        viewport,
        expectedTheme: theme,
        reducedMotion: true,
        beforeGoto: async (page) => {
          release = await routeUpdateJourney(page);
        },
        afterGoto: async (page) => {
          await applyScreenTheme(page, theme);
          await page
            .getByRole('button', { name: 'Server updates', exact: true })
            .click();
          const panel = page.getByRole('dialog', {
            name: 'Updates',
            exact: true,
          });
          await panel
            .getByRole('button', { name: 'Update server', exact: true })
            .click();
          const review = page.getByRole('alertdialog');
          await expect(
            review.getByText('Nothing is running right now.'),
          ).toBeVisible();
          await review
            .getByRole('button', { name: 'Update and restart' })
            .click();
          const journey = page.getByRole('dialog', {
            name: 'Updating Station',
          });
          const smaller = journey.getByRole('button', { name: 'Make smaller' });
          const phase = journey.getByRole('status');
          await expect(phase).toHaveText('Starting the new version');
          await expect(phase).toBeVisible();
          await expect(
            journey.getByRole('img', { name: 'Station' }),
          ).toHaveAttribute('data-ready', 'true');
          await expect(smaller).toBeFocused();
          await expect(smaller).toBeInViewport({ ratio: 1 });
          if (compact) {
            await smaller.click();
            await expect(journey).toBeHidden();
            const progress = panel
              .getByRole('status')
              .filter({ hasText: 'Trying Station' });
            await expect(progress).toHaveText(
              'Trying Station 0.8.0-preview.2 (attempt 1). The server restarts during the trial.',
            );
            await expect(progress).toBeVisible();
            await expect(progress).toBeInViewport({ ratio: 1 });
          }
        },
        cleanup: async () => {
          await release?.();
          release = undefined;
        },
      };
    }),
  );
}

const SCREENS: Screen[] = [
  ...[DESKTOP, MOBILE].flatMap((viewport) =>
    (['dark', 'light'] as const).map(
      (theme): Screen => ({
        name: `station-overview-${theme}-${viewport === MOBILE ? 'mobile' : 'desktop'}`,
        title: 'Station overview',
        path: '/station',
        viewport,
        captureTheme: theme,
        afterGoto: async (page) => {
          const controls = page.getByRole('group', { name: 'Server controls' });
          await expect(
            controls.getByRole('button', { name: 'Connect a device' }),
          ).toBeVisible();
          await expect(
            controls.getByRole('button', { name: 'Server updates' }),
          ).toBeVisible();
        },
        afterAudit: async (page) => {
          await page
            .getByRole('button', { name: 'Server updates', exact: true })
            .click();
          const panel = page.getByRole('dialog', { name: 'Updates' });
          await expect(
            panel.getByRole('button', { name: 'Check for server updates' }),
          ).toBeVisible();
          await panel.getByRole('button', { name: 'Close Updates' }).click();
          await expect(panel).toBeHidden();
        },
      }),
    ),
  ),
  ...updateJourneyScreens(),
  ...pairingReviewScreens(),
  ...pairingRequesterScreens(),
  ...pairingManagerScreens(),
  ...peerRequestScreens(),
  ...shareAnswerPairingScreens(),
  ...externalHistoryScreens(),
  ...projectFactoryScreens(),
  ...projectCoordinationScreens(),
  ...roomConversationScreens(),
  ...roomCoordinatorScreens(),
  ...personMentionScreens(),
  ...channelNavigationScreens(),
  ...projectLibraryScreens(),
  ...memberProjectChannelScreens(),
  ...appsLibraryScreens(),
  ...appsLibraryScreens(true),
  ...projectRepositorySourceScreens(),
  ...projectOverviewScreens(),
  ...privacyScreens(),
  ...hubSetupScreens(),
  ...engineCheckScreens(),
  ...[320, 390].flatMap((width): Screen[] => [
    {
      name: `mobile-http-consent-${width}`,
      title: `Mobile — explicit HTTP development exception, scrolled to the consent (${width}px)`,
      path: '/settings?view=overview',
      viewport: { width, height: 844 },
      waitFor: '[data-testid="app-toolbar-connection"]',
      afterGoto: async (page) => {
        const receiverOrigin = 'http://100.64.0.20:3492';
        const receiverIdentity = '00000000-0000-4000-8000-000000003481';
        const receiverHandshake: PublicStationHandshake = {
          schemaVersion: 1,
          environmentId: receiverIdentity,
          authentication: { scheme: 'bearer', protocolVersion: 1 },
          transports: { http: 1, sse: 1, websocket: 1 },
          compatibility: {
            serverVersion: '0.0.0-screenshot-gallery',
            protocolVersion: 1,
            minClientProtocol: 1,
            capabilities: {
              remoteAuth: 1,
              devicePairing: 1,
              environmentProof: 1,
            },
          },
        };
        const cleanupAddressCheck = await withRoute(
          page,
          `${receiverOrigin}/.well-known/station/v1/pairing/address-status`,
          (route) => route.fulfill({ json: { accepts: true } }),
        );
        const cleanup = await withRoute(
          page,
          `${receiverOrigin}/.well-known/station/v1`,
          (route) => {
            if (route.request().method() !== 'GET')
              return rejectUnexpectedFixtureRequest(route);
            return route.fulfill({ json: receiverHandshake });
          },
        );
        try {
          await openStationsDialog(page);
          const dialog = page.getByRole('dialog');
          await dialog
            .getByRole('button', { name: 'Connect a Station', exact: true })
            .click();
          await dialog
            .getByRole('button', { name: 'Pairing code', exact: true })
            .click();
          await dialog
            .getByRole('textbox', {
              name: 'Station address for a short code',
              exact: true,
            })
            .fill(receiverOrigin);
          await dialog
            .getByRole('textbox', { name: 'Pairing code', exact: true })
            .fill('ABCDEF');
          await dialog
            .getByRole('button', { name: 'Continue', exact: true })
            .click();
          await expect(
            dialog.getByText(receiverIdentity, { exact: true }),
          ).toBeVisible();
          await expect(
            dialog.getByRole('checkbox', {
              name: `Use ${receiverOrigin} from this device`,
              exact: true,
            }),
          ).toBeChecked();
          await expect(
            dialog.getByRole('checkbox', {
              name: `Let ${GALLERY_CONNECTION_NAME} send work to ${receiverOrigin}`,
              exact: true,
            }),
          ).not.toBeChecked();
          await dialog
            .getByRole('button', {
              name: 'Request selected access',
              exact: true,
            })
            .click();
          const consent = dialog.getByRole('checkbox', {
            name: 'Allow an unencrypted connection',
          });
          const connect = dialog.getByRole('button', {
            name: 'Connect',
            exact: true,
          });
          // The consent and its disabled button end the dialog body, so the
          // end of the body is a position that does not move with the text
          // above it. At 320px the body is taller than the dialog, and this
          // frames its last screen: the unchecked consent, then the button.
          // (`scrollIntoViewIfNeeded` stops wherever the button first fits.)
          await dialog
            .locator('.station-dialog__body')
            .evaluate((body) => body.scrollTo({ top: body.scrollHeight }));
          await expect(consent).not.toBeChecked();
          await expect(consent).toBeInViewport({ ratio: 1 });
          await expect(connect).toBeDisabled();
          await expect(connect).toBeInViewport({ ratio: 1 });
        } finally {
          await cleanup();
          await cleanupAddressCheck();
        }
      },
    },
    {
      name: `mobile-access-request-error-${width}`,
      title: `Mobile — failed access request and retry (${width}px)`,
      path: '/settings?view=overview',
      viewport: { width, height: 844 },
      waitFor: '[data-testid="app-toolbar-connection"]',
      afterGoto: async (page) => {
        const cleanup = await withRoute(
          page,
          '**/.well-known/station/v1/pairing/access-request',
          (route) =>
            route.fulfill({
              status: 503,
              contentType: 'application/json',
              body: JSON.stringify({ error: 'temporarily_unavailable' }),
            }),
        );
        try {
          await openStationsDialog(page);
          const dialog = page.getByRole('dialog');
          await dialog
            .getByRole('button', {
              name: `More actions for ${GALLERY_CONNECTION_NAME}`,
            })
            .click();
          await dialog
            .getByRole('menuitem', { name: 'Reconnect', exact: true })
            .click();
          await dialog
            .getByRole('button', { name: 'Request access', exact: true })
            .click();
          await expect(dialog.getByRole('alert')).toHaveCount(1);
          await expect(dialog.getByRole('alert')).toContainText(
            'Connection request failed',
          );
          await expect(
            dialog.getByRole('button', { name: 'Retry', exact: true }),
          ).toBeVisible();
          expect(
            await contrastRatio(
              dialog.getByRole('button', { name: 'Retry', exact: true }),
            ),
          ).toBeGreaterThanOrEqual(4.5);
        } finally {
          await cleanup();
        }
      },
    },
  ]),
  {
    name: 'home',
    title: 'Home / Coding layout',
    path: '/',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      // The gallery's Station has no engine, so Home is the first-run choice
      // (`first-run-05`), not the composed Home an installed engine gives.
      // Both reads that decide it (the connections and the status) answer
      // after the page first paints, so give them the budget the staged
      // first-run screen has.
      await expect(
        page.getByRole('heading', { name: 'Pick what will do the work' }),
      ).toBeVisible({ timeout: 15_000 });
      await assertGalleryEngineChoice(page);
    },
  },
  { name: 'agents', title: 'Agents', path: '/agents', viewport: DESKTOP },
  {
    name: 'skills',
    title: 'Skills',
    path: '/guidance?tab=skills',
    viewport: DESKTOP,
  },
  // The plugin catalogue moved to Apps › Discover; the name is kept.
  {
    name: 'registry',
    title: 'Apps › Discover',
    path: '/apps/discover',
    viewport: DESKTOP,
  },
  {
    name: 'connections',
    title: 'Customize',
    path: '/customize',
    viewport: DESKTOP,
    ...connectionsHubBadgeSettleHooks({ knowledgeStatus: true }),
  },
  {
    name: 'connections-models',
    title: 'Customize — Providers',
    path: '/customize/providers',
    viewport: DESKTOP,
    ...connectionsHubBadgeSettleHooks({ knowledgeStatus: true }),
  },
  {
    name: 'connections-agent-apps',
    title: 'Customize — Engines',
    path: '/customize/engines',
    viewport: DESKTOP,
    ...connectionsHubBadgeSettleHooks({ knowledgeStatus: false }),
  },
  {
    name: 'connections-tools',
    title: 'Customize — Tools',
    path: '/customize/tools',
    viewport: DESKTOP,
    ...connectionsHubBadgeSettleHooks({ knowledgeStatus: false }),
  },
  {
    name: 'connections-knowledge',
    title: 'Customize — Knowledge',
    path: '/customize/knowledge',
    viewport: DESKTOP,
    ...connectionsHubBadgeSettleHooks({ knowledgeStatus: true }),
  },

  // #2065 retired the `review` capture with the global `/review-queue` page it
  // photographed. Not retargeted to `/projects/<slug>/layouts/review`: that
  // surface is Project-scoped and reads three seeded stores (proposed changes,
  // Flow reviews, review evidence) this spec does not stub, so pointing the
  // same entry at it would photograph an empty state under a name that claims
  // otherwise. A real capture is new work with its own fixtures.
  // Installed plugins moved to Apps › Library; the name is kept.
  {
    name: 'plugins',
    title: 'Apps › Library',
    path: '/apps/library',
    viewport: DESKTOP,
  },
  (() => {
    let cleanup: () => Promise<void> = async () => {};
    return {
      name: 'schedule',
      title: 'Schedule',
      path: '/automations',
      viewport: DESKTOP,
      // archive#4464: without this, ScheduleView hits the live (unmocked)
      // scheduler/system endpoints on a freshly booted temp-home server —
      // real content whose exact bytes vary run to run.
      beforeGoto: async (page) => {
        cleanup = await seedScheduleScreenshotApi(page);
      },
      afterGoto: () => cleanup(),
    } satisfies Screen;
  })(),
  (() => {
    const { schedule } = createSampleWorkspaceSeed().firstRun;
    const job = {
      name: schedule.id,
      displayName: `${schedule.title} (${schedule.sampleLabel.toLowerCase()})`,
      provider: 'built-in',
      prompt: schedule.description,
      schedule: schedule.schedule,
      enabled: schedule.enabled,
      isSample: schedule.isSample,
      sampleLabel: schedule.sampleLabel,
    } satisfies SchedulerJob &
      Pick<typeof schedule, 'isSample' | 'sampleLabel'>;
    let cleanup: () => Promise<void>;
    return {
      name: 'sample-workspace-automation',
      title: 'Sample workspace — Automation',
      path: '/automations',
      viewport: DESKTOP,
      beforeGoto: async (page) => {
        cleanup = await seedScheduleScreenshotApi(page, (route) =>
          route.fulfill({ json: { success: true, data: [job] } }),
        );
      },
      afterGoto: async (page) => {
        try {
          const row = page.getByTestId(`job-row-${job.name}`);
          await expect(
            row.getByRole('link', { name: job.displayName }),
          ).toBeVisible();
          await expect(row.getByText('Paused', { exact: true })).toBeVisible();
        } finally {
          await cleanup();
        }
      },
    } satisfies Screen;
  })(),
  {
    name: 'developer-telemetry',
    title: 'Developer telemetry',
    path: '/developer/telemetry',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      const toggles = page.locator(
        '.event-filter.active, .live-mode-toggle.active',
      );
      await expect(toggles).toHaveCount(6);
      for (const toggle of await toggles.all()) {
        expect(await contrastRatio(toggle)).toBeGreaterThanOrEqual(4.5);
      }
    },
  },
  {
    name: 'profile',
    title: 'Profile',
    path: '/profile',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      await expect(
        page.getByRole('region', { name: 'My access', exact: true }),
      ).toContainText('Operator on Gallery host');
    },
  },
  {
    name: 'settings',
    title: 'Settings',
    path: '/settings',
    viewport: DESKTOP,
  },
  {
    // #4692: Display (density and motion), Mode, Theme and Accent.
    name: 'appearance',
    title: 'Appearance',
    path: '/appearance',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      await expect(
        page.getByRole('radiogroup', { name: 'Density' }),
      ).toBeVisible();
    },
  },
  {
    name: 'settings-info-tip',
    title: 'Settings — Approval guardian explanation',
    path: '/settings?view=permissions',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      await page
        .getByRole('button', { name: 'More about Approval guardian' })
        .click();
      const tooltip = page.getByRole('tooltip');
      await expect(tooltip).toBeVisible();
      await expect
        .poll(
          () =>
            page.locator('.app__main').evaluate((element) => element.scrollTop),
          {
            message:
              'Section navigation must keep the application frame in view',
          },
        )
        .toBe(0);
      await expect
        .poll(() =>
          page
            .locator('.app-toolbar')
            .evaluate((element) => element.getBoundingClientRect().top),
        )
        .toBeGreaterThanOrEqual(0);
      await tooltip.evaluate(async (element) => {
        await Promise.all(
          element.getAnimations().map((animation) => animation.finished),
        );
      });
    },
  },
  {
    name: 'agent-editor',
    title: 'Agent editor',
    path: '/agents/new',
    viewport: DESKTOP,
  },
  {
    // archive#4521: the readiness notice + its remedy, on an EXISTING
    // (not `isCreating`) agent — the state `agent-editor` above cannot
    // reach at all (its `titleAccessory`, and the notRunnable banner, both
    // gate on `!isCreating`). Proves: a short "Not set up" chip beside the
    // title (not the all-caps sentence "wall of yellow text"), and the
    // banner's "Add provider" repair.
    name: 'agent-editor-not-runnable',
    title: 'Agent editor — not runnable',
    path: `/agents/${GALLERY_NOT_RUNNABLE_AGENT_SLUG}`,
    viewport: DESKTOP,
    beforeGoto: seedNotRunnableAgentApi,
    waitFor: '.agent-inline-editor',
    afterGoto: cleanupNotRunnableAgentApi,
  },
  {
    name: 'mobile-home',
    title: 'Mobile — Home',
    path: '/',
    viewport: MOBILE,
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      // The gallery's Station has no engine, so first-run Home is the engine
      // choice (`first-run-05`); its heading is the page's h1.
      await expect(
        page.getByRole('heading', { name: 'Pick what will do the work' }),
      ).toBeVisible({ timeout: 15_000 });
      await assertGalleryEngineChoice(page);
      // Exercise the two-line heading seen with the hosted runner's fonts.
      const style = await page.addStyleTag({
        content: '.engine-choice__heading { max-width: 250px !important; }',
      });
      try {
        const heading = page.locator('.engine-choice__heading');
        // The choice and the composer make this Home taller than a phone, and
        // a card follows the row of plain ways on ("Check again", "See every
        // engine"), so Home's last control is below the fold. Do what a person
        // does: drag the route's scroller to its end, then prove the last
        // control, and the row above it, stop above the collapsed chat dock
        // rather than under it. (`scrollIntoView({ block: 'end' })` is not
        // that: it lays an element's edge on the scrollport's edge, and
        // `scrollTop` snaps to whole pixels while this layout is fractional,
        // so the edge lands a fraction of a pixel under the dock.)
        const nextSteps = page.getByRole('navigation', { name: 'Next steps' });
        const dock = page.locator('.chat-dock.is-collapsed');
        await expect(heading).toBeVisible();
        await expect(nextSteps).toBeVisible();
        await expect(dock).toBeVisible();
        const headingBox = await heading.boundingBox();
        expect(headingBox!.height).toBeGreaterThan(35);
        const scrolled = await page.evaluate(() => {
          const scroller = document.querySelector('.content-view');
          if (!scroller) throw new Error('the route scroller is missing');
          scroller.scrollTop = scroller.scrollHeight;
          const controls = [
            ...document.querySelectorAll(
              '.home-view a[href], .home-view button:not([disabled]), .home-view input, .home-view textarea',
            ),
          ].filter((element) => element.getBoundingClientRect().height > 0);
          const last = controls.at(-1);
          if (!last) throw new Error('Home has no control');
          return {
            lastControlBottom: last.getBoundingClientRect().bottom,
            lastControl: (
              last.textContent ||
              last.getAttribute('aria-label') ||
              last.tagName
            ).trim(),
            scrollerBottom: scroller.getBoundingClientRect().bottom,
          };
        });
        const nextStepsBox = await nextSteps.boundingBox();
        const dockBox = await dock.boundingBox();
        expect(
          scrolled.lastControlBottom,
          `Home's last control (${scrolled.lastControl}) must end above the dock`,
        ).toBeLessThanOrEqual(dockBox!.y);
        expect(
          scrolled.scrollerBottom,
          'the route scroller must end at the dock, not run under it',
        ).toBeLessThanOrEqual(dockBox!.y);
        expect(nextStepsBox!.y + nextStepsBox!.height).toBeLessThanOrEqual(
          dockBox!.y,
        );
      } finally {
        await style.evaluate((element) => {
          element.parentNode?.removeChild(element);
        });
        // The capture is of the top of Home, not of where the dock check
        // scrolled to: put every scroller above the heading back at its start.
        await page.locator('.engine-choice__heading').evaluate((element) => {
          for (
            let node: Element | null = element;
            node;
            node = node.parentElement
          )
            node.scrollTop = 0;
        });
      }
    },
  },
  // A Project takes Home past the first-run engine choice. Keep the dock
  // closed so the photograph shows Home's own start box.
  ...(['dark', 'light'] as const).map(
    (theme): Screen => ({
      name: `home-start-${theme}-mobile`,
      title: `Home — start work, ${theme}, ${MOBILE.width}px`,
      path: '/',
      viewport: MOBILE,
      captureTheme: theme,
      ...withGalleryProjectsList(
        [{ slug: 'demo-project', name: 'Demo Project' }],
        async (page) => {
          const form = page
            .locator('#station-main .home-view')
            .getByRole('form', { name: 'Start work' });
          await expect(
            form.getByRole('textbox', { name: 'What would you like done?' }),
          ).toBeEditable();
          const setup = form.getByTestId('run-setup-trigger');
          await expect(setup).toHaveAccessibleName('Station · Opus 4.1');
          await expect(setup).toBeInViewport({ ratio: 1 });
          await expect(
            setup.locator('[data-brand-key="station"]'),
          ).toBeVisible();
          const start = form.getByRole('button', {
            name: 'Start',
            exact: true,
          });
          await expect(start).toBeInViewport({ ratio: 1 });
          const picker = (await setup.boundingBox())!;
          const button = (await start.boundingBox())!;
          expect(picker.x + picker.width).toBeLessThanOrEqual(button.x);
          const middle = button.y + button.height / 2;
          expect(
            Math.abs(picker.y + picker.height / 2 - middle),
          ).toBeLessThanOrEqual(1);
          // Only complete words fit beside the mark. The accessible name
          // keeps the full selection even when the model gives way.
          const labels = setup.locator(
            '.composer-run-control__label > :visible',
          );
          expect(['', 'Station', 'Station · Opus 4.1']).toContain(
            (await labels.allTextContents()).join(''),
          );
          for (const part of await labels.all()) {
            await expect(part).toBeInViewport({ ratio: 1 });
            const box = (await part.boundingBox())!;
            expect(
              Math.abs(box.y + box.height / 2 - middle),
            ).toBeLessThanOrEqual(1);
            expect(
              await part.evaluate((el) => el.scrollWidth <= el.clientWidth),
            ).toBe(true);
          }
        },
        true,
        false,
        'Opus 4.1',
      ),
    }),
  ),
  ...[320, 360, 390].map((width): Screen => {
    const hooks = withGalleryProjectsList(
      [{ slug: 'demo-project', name: 'Demo Project' }],
      typeOnHomeWithoutAgent,
    );
    const cleanups: (() => Promise<void>)[] = [];
    return {
      name: `home-start-typed-125-${width}`,
      title: `Home — typing without an Agent, 125% text, ${width}px`,
      path: '/',
      viewport: { width, height: width === 320 ? 568 : MOBILE.height },
      ...hooks,
      beforeGoto: async (page) => {
        cleanups.push(async () => hooks.cleanup?.());
        await hooks.beforeGoto?.(page);
        cleanups.push(
          await withRoute(page, '**/api/agents', (route) =>
            route.fulfill({ json: { success: true, data: [] } }),
          ),
        );
      },
      cleanup: async () => {
        await runCleanups(cleanups.splice(0).reverse());
      },
    };
  }),
  {
    name: 'mobile-agents',
    title: 'Mobile — Agents',
    path: '/agents',
    viewport: MOBILE,
  },
  {
    // S1 only shows Save after an edit. On a phone the footer owns it.
    name: 'mobile-agent-editor-save-footer',
    title: 'Mobile — Agent editor save footer',
    path: `/agents/${GALLERY_NOT_RUNNABLE_AGENT_SLUG}`,
    viewport: MOBILE,
    beforeGoto: seedNotRunnableAgentApi,
    waitFor: '.detail-header__mobile-footer',
    afterGoto: async (page) => {
      try {
        const save = await editGalleryAgentName(page);
        const footer = page.locator('.agent-page__mobile-actions');
        await expect(
          footer.getByRole('button', { name: 'Save', exact: true }),
        ).toBeVisible();
        await expect(
          footer.getByRole('button', { name: 'Discard', exact: true }),
        ).toBeVisible();
        await expect(save).toBeInViewport();
      } finally {
        await cleanupNotRunnableAgentApi(page);
      }
    },
  },
  {
    name: 'mobile-agent-editor-project-control',
    title: 'Mobile — Project control above the save footer',
    path: `/agents/${GALLERY_NOT_RUNNABLE_AGENT_SLUG}/permissions`,
    viewport: MOBILE,
    beforeGoto: seedNotRunnableAgentApi,
    waitFor: '.detail-header__mobile-footer',
    afterGoto: async (page) => {
      try {
        await editGalleryAgentName(page);
        const project = page.getByRole('combobox', {
          name: 'Belongs to project',
        });
        await expect(project).toHaveValue('');
        await project.click({ trial: true });
        await expect
          .poll(async () => {
            const control = await project.boundingBox();
            const footer = await page
              .locator('.agent-page__mobile-actions')
              .boundingBox();
            return (
              !!control &&
              !!footer &&
              control.y >= 0 &&
              control.y + control.height <= footer.y
            );
          })
          .toBe(true);
      } finally {
        await cleanupNotRunnableAgentApi(page);
      }
    },
  },
  {
    name: 'mobile-settings-overview',
    title: 'Mobile — Settings overview',
    path: '/settings?view=overview',
    viewport: MOBILE,
    // archive#4461: NOT `.settings.page` — SettingsView's root is
    // `<div className="settings">`, with no `page` class, and that root also
    // wraps the pre-config skeleton/error branch (SettingsView.tsx:538), so
    // waiting on `.settings` would accept a half-rendered page as a pass.
    // `.settings__search` (SettingsView.tsx:599) exists only once the loaded
    // branch renders, which is the state this screen exists to capture.
    waitFor: '.settings__search',
  },
  // archive#192 converged empty-state screens — both should render the shared
  // Console Kit `Empty` visual (dashed-border card), not bespoke markup.
  (() => {
    let cleanup: () => Promise<void> = async () => {};
    return {
      name: 'agents-empty',
      title: 'Agents — empty state',
      path: '/agents',
      viewport: DESKTOP,
      beforeGoto: async (page) => {
        cleanup = await withRoute(
          page,
          '**/api/agents',
          fulfillAgentsEmptyFixture,
        );
      },
      afterGoto: async (page) => {
        try {
          const authored = page.getByRole('region', { name: 'Your agents' });
          await expect(
            authored.getByText('No agents of your own yet'),
          ).toBeVisible();
          await expect(
            authored.getByRole('button', { name: 'New agent' }),
          ).toBeEnabled();
          await expect(
            page
              .getByRole('region', { name: 'Ready-made' })
              .getByRole('link', { name: /Station Assistant/ }),
          ).toBeVisible();
        } finally {
          await cleanup();
        }
      },
    } satisfies Screen;
  })(),
  {
    name: 'command-palette-empty',
    title: 'Command palette — no matches',
    path: '/',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      const openPaletteWithNoMatches = async () => {
        // The screenshot runner executes on macOS, where `cmd` means Meta,
        // not Control. Exercise the palette's public opener directly so this
        // tile captures the same surface without making an OS-specific
        // keyboard-modifier assumption.
        await page.evaluate(() => {
          window.dispatchEvent(new Event('open-command-palette'));
        });
        const input = page.locator('.command-palette__input');
        await input.waitFor({ timeout: 10_000 });
        // A typed query always ends with the "Ask Station about …" row, so
        // only the Actions filter (`>`) can reach the true empty state.
        await input.fill('>zzzznonexistentcommandzzzz');
        await page
          .getByText('No matching commands')
          .waitFor({ timeout: 10_000 });
      };

      const overlay = newProjectOverlay(page);

      // Guard against the root-route redirect race described above
      // `newProjectOverlay`: retry the palette-open interaction if the New
      // Project overlay ever wins the race and stacks on top of it, instead
      // of letting a transient flip get captured as this tile.
      for (let attempt = 0; attempt < 3; attempt++) {
        if (await overlay.count()) {
          // A redirect already landed before we started — dismiss it and let
          // the home route resettle before retrying.
          await page.keyboard.press('Escape');
          await overlay
            .waitFor({ state: 'detached', timeout: 10_000 })
            .catch(() => undefined);
          await page.waitForTimeout(300);
        }

        await openPaletteWithNoMatches();

        if ((await overlay.count()) === 0) {
          break;
        }

        // The redirect fired mid-interaction and stacked the overlay over the
        // open palette — close everything and retry rather than let it ride.
        await page.keyboard.press('Escape');
        await overlay
          .waitFor({ state: 'detached', timeout: 10_000 })
          .catch(() => undefined);
      }

      // Final stability assertion right before the shot: the palette's own
      // "no matches" Empty state must be visible AND the New Project overlay
      // must be absent. This is the site of a known race (a
      // transient /projects/new flip captured as this tile instead of the
      // command palette) — fail loudly here (recorded as a broken tile, not
      // a silently wrong capture) rather than let it slide.
      await expect(page.getByText('No matching commands')).toBeVisible();
      await expect(overlay).toHaveCount(0);
      // archive#4464: `settingsCatalogLoadState === 'loading'` renders its
      // OWN `SkeletonBlock` above the results list independently of
      // `ranked.length === 0` — "No matching commands" and a loading
      // skeleton for deferred settings commands can both be on screen at
      // once. The universal `assertNoLoadingSkeleton` wait runs before this
      // screen even opens the palette, so it can't catch this one; wait for
      // it here, right before the shot, instead.
      await assertNoLoadingSkeleton(page);
    },
  },
  {
    name: 'motion-reduced-navigation',
    title: 'Reduced motion — desktop navigation',
    path: '/agents',
    viewport: DESKTOP,
    reducedMotion: true,
    // archive#4461: NOT `.page` — that class was retired with the per-view
    // page wrapper; `.route-transition` (AppViewContent.tsx:223) is the
    // element that animates route entrances now. Honest scope: the tokens.css
    // global reduce rule collapses ALL animation/transition durations, so
    // this assertion derives "the global collapse applied to a genuinely
    // animated element", not a per-element reduce override — see archive#4467 for
    // upgrading these probes to getAnimations().
    afterGoto: (page) => assertReducedMotion(page, '.route-transition'),
  },
  (() => {
    let cleanups: (() => Promise<void>)[] = [];
    return {
      name: 'motion-reduced-schedule-loading',
      title: 'Reduced motion — Schedule loading',
      path: '/automations',
      viewport: DESKTOP,
      reducedMotion: true,
      // This screen's whole point is capturing the skeleton itself (with the
      // `/scheduler/jobs` fetch held open below) — opt out of the universal
      // assertNoLoadingSkeleton wait, which would otherwise wait out its
      // entire 15s deadline every run.
      expectSkeleton: true,
      beforeGoto: async (page) => {
        cleanups = [
          await seedScheduleScreenshotApi(page),
          await withRoute(
            page,
            '**/scheduler/jobs',
            fulfillScheduleLoadingJobsFixture,
          ),
        ];
      },
      // archive#4461: NOT `.station-spinner` — that class is gone entirely.
      // `ScheduleView` now renders its loading state via the shared
      // `SkeletonBlock` (ScheduleView.tsx:204-205), whose blocks carry
      // `@kontourai/ui`'s animated `.skeleton` class. Same honest scope as the
      // navigation screen above: this derives the global reduce collapse on an
      // animated element, not the ui package's own reduce override (archive#4467).
      afterGoto: async (page) => {
        try {
          await assertReducedMotion(page, '.skeleton');
        } finally {
          await runCleanups(cleanups.reverse());
        }
      },
    } satisfies Screen;
  })(),
  (() => {
    let cleanup: () => Promise<void> = async () => {};
    return {
      name: 'motion-reduced-schedule-modal',
      title: 'Reduced motion — Schedule modal',
      path: '/automations',
      viewport: DESKTOP,
      reducedMotion: true,
      beforeGoto: async (page) => {
        cleanup = await seedScheduleScreenshotApi(page);
      },
      afterGoto: async (page) => {
        try {
          await page
            .getByRole('button', { name: 'New automation', exact: true })
            .click();
          // archive#4461: NOT `.schedule__modal-overlay` — Add Job migrated onto
          // the shared `Dialog` chrome (components/Dialog.tsx), which renders its
          // backdrop as `.station-dialog__overlay` (Dialog.tsx:118, index.css:699).
          // `.schedule__modal` survives unchanged: it's still passed through as
          // `panelClassName` onto the dialog panel
          // (components/scheduler/JobFormModal.tsx:274). Same honest scope as the
          // other motion screens: these derive the global reduce collapse (archive#4467).
          await assertReducedMotion(page, '.station-dialog__overlay');
          await assertReducedMotion(page, '.schedule__modal');
        } finally {
          await cleanup();
        }
      },
    } satisfies Screen;
  })(),
  {
    name: 'motion-reduced-notification',
    title: 'Reduced motion — notification',
    path: '/',
    viewport: DESKTOP,
    reducedMotion: true,
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      const status = await page.evaluate(async () => {
        const response = await fetch('/notifications', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            category: 'test',
            title: 'Reduced motion is active',
            body: 'Notification state remains visible without entrance motion.',
            ttl: 15_000,
          }),
        });
        return response.status;
      });
      // #2639: a refused request (the route sets `source` itself since #2597)
      // must fail here, not as a toast that never appears.
      expect(status, 'POST /notifications for "Reduced motion is active"').toBe(
        201,
      );
      await expect(page.getByText('Reduced motion is active')).toBeVisible({
        timeout: 10_000,
      });
      await assertReducedMotion(page, '.toast-card');
    },
  },
  {
    name: 'motion-reduced-mobile-chat',
    title: 'Reduced motion — mobile chat dock',
    path: '/?dock=open',
    viewport: MOBILE,
    reducedMotion: true,
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      await assertReducedMotion(page, '.chat-dock');
    },
  },
  // archive#4469 — overlay screen family: modals, menus, banners, and
  // sheets stacked above the base page. Each is driven open via a stable,
  // deterministic trigger (never the transient home-route redirect race —
  // see `newProjectOverlay`'s doc comment) so its shot is reproducible.
  {
    // Renamed three times: `overlay-dock-picker` (#1541, the dock's own
    // occupant picker, deleted in #928 C2b) became `overlay-layout-picker`
    // (#1552 D2's per-surface placement picker), which #2143 retired for one
    // toggle per region and an empty region's offer menu
    // (`overlay-region-offer-menu`). #2155 retires that too: the toggles only
    // show and hide, and the panel they open is #2154's chooser — the same
    // rows the region's own body and its "+" carry. This shot is that panel,
    // opened the way the toolbar opens it.
    name: 'overlay-region-chooser-from-toggle',
    title: 'Overlay — region chooser, held open from its toggle',
    path: '/?dock=open',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      // A fresh home holds Chat in Bottom; Right is empty and hidden, and its
      // toggle is a toggle — so the panel is behind the HOLD, not the click.
      const trigger = page.getByRole('button', {
        name: 'Right region',
        exact: true,
      });
      await trigger.waitFor({ timeout: 10_000 });
      await expect(trigger).toHaveAttribute('aria-pressed', 'false');
      const menu = await openChooserFromToggle(page, 'Right');
      // Rows, not just the panel: an empty panel would still be "visible"
      // and would capture a shot of nothing. Chat is placed (in Bottom) and
      // lists as a MOVE; the coding rows list disabled without a project —
      // both of which the retired offer menu could not show at all.
      await expect(menu.getByRole('menuitem', { name: /^Chat/ })).toBeVisible();
      await expect(
        menu.getByRole('menuitem', { name: /^Agents/ }),
      ).toBeVisible();
      // The hold must not ALSO have toggled the region under the panel.
      await expect(trigger).toHaveAttribute('aria-pressed', 'false');
    },
  },
  {
    name: 'overlay-command-palette-results',
    title: 'Command palette — with results',
    path: '/',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      // Same New Project overlay redirect race `command-palette-empty`
      // guards against — reused here verbatim.
      const openPaletteWithResults = async () => {
        await page.evaluate(() => {
          window.dispatchEvent(new Event('open-command-palette'));
        });
        const input = page.locator('.command-palette__input');
        await input.waitFor({ timeout: 10_000 });
        // "dock" matches the static, always-present "Open chat dock" Action
        // (id `action:open-dock`, keywords include 'dock') — a result with
        // zero dependency on any mocked query data, unlike the
        // agents/projects/skills/messages groups.
        await input.fill('dock');
        await page
          .locator('.command-palette__option')
          .first()
          .waitFor({ timeout: 10_000 });
      };

      const overlay = newProjectOverlay(page);
      for (let attempt = 0; attempt < 3; attempt++) {
        if (await overlay.count()) {
          await page.keyboard.press('Escape');
          await overlay
            .waitFor({ state: 'detached', timeout: 10_000 })
            .catch(() => undefined);
          await page.waitForTimeout(300);
        }

        await openPaletteWithResults();

        if ((await overlay.count()) === 0) {
          break;
        }

        await page.keyboard.press('Escape');
        await overlay
          .waitFor({ state: 'detached', timeout: 10_000 })
          .catch(() => undefined);
      }

      await expect(
        page.locator('.command-palette__option').first(),
      ).toBeVisible();
      await expect(overlay).toHaveCount(0);
      await assertNoLoadingSkeleton(page);
    },
  },
  {
    // Capture the desktop action menu anchored to the Agent page header.
    name: 'overlay-agent-actions-menu',
    title: 'Overlay — Agent actions menu',
    path: `/agents/${GALLERY_NOT_RUNNABLE_AGENT_SLUG}`,
    viewport: DESKTOP,
    beforeGoto: seedNotRunnableAgentApi,
    waitFor: '.agent-inline-editor',
    afterGoto: async (page) => {
      try {
        const trigger = page.getByRole('button', {
          name: 'More actions',
          exact: true,
        });
        await trigger.click();
        const menu = page.getByRole('menu', {
          name: 'More actions',
          exact: true,
        });
        await expect(
          menu.getByRole('menuitem', { name: 'Duplicate', exact: true }),
        ).toBeVisible();
        await expect(
          menu.getByRole('menuitem', { name: 'Delete', exact: true }),
        ).toBeVisible();
        await expect
          .poll(async () => {
            const anchor = await trigger.boundingBox();
            const panel = await menu.boundingBox();
            return (
              !!anchor &&
              !!panel &&
              Math.abs(panel.x + panel.width - anchor.x - anchor.width) <= 2 &&
              panel.y >= anchor.y + anchor.height &&
              panel.y - anchor.y - anchor.height <= 16
            );
          })
          .toBe(true);
      } finally {
        await cleanupNotRunnableAgentApi(page);
      }
    },
  },
  (() => {
    let cleanup: () => Promise<void> = async () => {};
    return {
      name: 'overlay-connection-banner',
      title: 'Station details — Identity mismatch and recovery actions',
      // Settings avoids live Agent detection noise beneath the real dialog.
      path: '/settings?view=overview',
      viewport: MOBILE,
      waitFor: '.settings__search',
      beforeGoto: async (page) => {
        // archive#4470's identity-mismatch condition — reachable purely through
        // the public handshake `probeServerConnection` reads
        // (`serverHealth.ts`), with no dependency on any real paired
        // connection: `typeof handshake.environmentId !== 'string'` alone
        // trips the reason, regardless of what (if anything) this fixture's
        // own `expectedEnvironmentId` is. Every other field is required by
        // `probeServerConnection`/`evaluateCompatibility` to clear the
        // schema/compatibility checks that run before the identity check —
        // a host that fails any of THOSE would report a different reason.
        //
        // Answered only for the first two calls, then left to hang:
        // `ConnectionBannerSource.tsx`'s `loopbackFromElsewhere` grows a
        // "Connecting from another device?" sentence into the condition's
        // `detail` once the coordinator's `failureStreak` crosses 3 — a real
        // retry ladder running on real timers (500ms/1s/2s backoff), racing
        // however long this screen takes to reach its shot. Caught live: two
        // otherwise-identical runs disagreeing on whether that sentence (and
        // the detail box's height) had appeared yet. `main.tsx` mounts the
        // app under `React.StrictMode`, whose dev-mode double-invoke can
        // mount `ConnectionBannerSource` (and its coordinator subscription),
        // unmount it, then remount — the FIRST answered call can land on the
        // torn-down instance, leaving the surviving instance's own first
        // probe to hit whatever comes next. Answering two calls (not one)
        // absorbs a single such remount while every probe after is left to
        // hang (never `fulfill`/`continue`/`abort` — Playwright cancels the
        // in-flight request when the next screen navigates away), which caps
        // any ONE coordinator instance's failure streak at 2 — always below
        // the 3-probe threshold that would change the rendered text.
        let calls = 0;
        cleanup = await withRoute(
          page,
          '**/.well-known/station/v1',
          async (route) => {
            calls += 1;
            if (calls > 2) return;
            await route.fulfill({
              json: {
                schemaVersion: 1,
                authentication: { scheme: 'bearer', protocolVersion: 1 },
                transports: { http: 1, sse: 1, websocket: 1 },
                compatibility: {
                  serverVersion: '0.0.0-screenshot-gallery',
                  protocolVersion: 1,
                  minClientProtocol: 1,
                },
                // environmentId deliberately omitted — the exact condition
                // `probeServerConnection` reads as 'identity-mismatch'.
              },
            });
          },
        );
      },
      afterGoto: async (page) => {
        try {
          await openStationDetailsDialog(page);
          const details = page.getByRole('dialog', {
            name: 'Station details',
            exact: true,
          });
          await expect(details).toBeVisible({ timeout: 15_000 });
          await expect(
            details.getByRole('button', { name: 'Connect again' }),
          ).toBeVisible();
          await expect(
            details.getByRole('button', { name: 'Remove connection' }),
          ).toBeVisible();
        } finally {
          // `withRoute` removes only this screen's LIFO override. The healthy
          // station#531 handshake registered once in the main test body stays
          // active for every later navigation in this page-long-lived run.
          await cleanup();
        }
      },
    } satisfies Screen;
  })(),
  {
    name: 'overlay-new-project-layout-control',
    title: 'Overlay — New Project with More options open',
    path: '/',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      await page.locator('[data-new-project-trigger]').click();
      await expect(newProjectOverlay(page)).toBeVisible();
      await page.getByText('More options').click();
      await expect(page.getByLabel('Runs on')).toBeVisible();
    },
  },
  {
    name: 'overlay-new-project-modal',
    title: 'Overlay — New Project modal',
    path: '/',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      // The sidebar's "New Project" trigger navigates('/projects/new')
      // explicitly — a stable, always-rendered affordance, unlike relying
      // on the transient home-route redirect this suite otherwise guards
      // against (see `newProjectOverlay`'s doc comment).
      await page.locator('[data-new-project-trigger]').click();
      await expect(newProjectOverlay(page)).toBeVisible({ timeout: 10_000 });
      // The empty draft cannot be submitted: Start empty needs a name. The
      // primary button keeps its colour while disabled, so the photograph
      // cannot show that; the native state is what the product guarantees.
      await expect(
        newProjectOverlay(page).getByRole('button', {
          name: 'Create project',
          exact: true,
        }),
      ).toBeDisabled();
    },
  },
  (() => {
    let cleanup: () => Promise<void> = async () => {};
    return {
      name: 'overlay-add-job-modal',
      title: 'Overlay — Add Job modal',
      path: '/automations',
      viewport: DESKTOP,
      beforeGoto: async (page) => {
        cleanup = await seedScheduleScreenshotApi(page);
      },
      afterGoto: async (page) => {
        try {
          await page
            .getByRole('button', { name: 'New automation', exact: true })
            .click();
          await expect(page.locator('.station-dialog__overlay')).toBeVisible({
            timeout: 10_000,
          });
          await expect(page.locator('.schedule__modal')).toBeVisible();
          await expect(
            page.getByRole('button', {
              name: 'Create automation',
              exact: true,
            }),
          ).toBeDisabled();
        } finally {
          await cleanup();
        }
      },
    } satisfies Screen;
  })(),
  (() => {
    let cleanups: (() => Promise<void>)[] = [];
    return {
      name: 'overlay-confirm-dialog',
      title: 'Overlay — Destructive confirm (Delete automation)',
      path: '/automations',
      viewport: DESKTOP,
      beforeGoto: async (page) => {
        cleanups = [
          await seedScheduleScreenshotApi(page),
          // The fixture supplies one automation with a fixed schedule and no
          // run timestamps, so its row renders consistently across captures.
          await withRoute(
            page,
            '**/scheduler/jobs',
            fulfillScheduleGalleryJobFixture,
          ),
        ];
      },
      afterGoto: async (page) => {
        try {
          await page
            .getByRole('button', { name: 'Actions for gallery-demo-job' })
            .click();
          await page
            .getByRole('menu', { name: 'Actions for gallery-demo-job' })
            .getByRole('menuitem', { name: 'Delete', exact: true })
            .click();
          // Deliberately never confirmed: this screen captures the OPEN confirm
          // dialog, not the deletion it would perform.
          await expect(
            page.getByRole('alertdialog', {
              name: 'Delete “gallery-demo-job”?',
            }),
          ).toBeVisible({ timeout: 10_000 });
          await expect(page.locator('.station-dialog__overlay')).toBeVisible();
        } finally {
          await runCleanups(cleanups.reverse());
        }
      },
    } satisfies Screen;
  })(),
  {
    name: 'overlay-mobile-sheet',
    title: 'New chat — Mobile composer Project picker',
    path: '/?dock=open',
    viewport: MOBILE,
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      const draft = await openGalleryNewChatDraft(page);
      await draft.getByRole('button', { name: /^Project: / }).click();
      await expect(
        page.getByRole('dialog', { name: 'Choose project', exact: true }),
      ).toBeVisible();
    },
  },
  // archive#4525: no screen in the gallery otherwise stages a BOUND
  // dock project, a session/badge mismatch, or a POPULATED project-switcher
  // row (`overlay-mobile-sheet` above is deliberately empty-state), so
  // those states would be invisible in the build gallery. These
  // three make them visible.
  ...(['dark', 'light'] as const).flatMap((theme) =>
    [DESKTOP, MOBILE, { width: 412, height: 915 }].map(
      (viewport): Screen => ({
        captureTheme: theme,
        name: `new-chat-${theme}-${viewport.width === DESKTOP.width ? 'desktop' : viewport.width === 412 ? 'phone' : 'mobile'}`,
        title: `New chat — ${theme}, ${viewport.width}px`,
        path: '/?dock=open',
        viewport,
        ...withGalleryProjectsList(
          [
            {
              slug: 'demo-project',
              name: 'Demo Project',
              workingDirectory: '/work/station',
              repositoryDisplay: 'github.com/kontourai/station',
              derivedIcon:
                'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAm0lEQVR4nO3U0QmAMAwE0E7iJM7pOA7hQvVLEEmay6VaxQTyVbh7P00p5NRtrtdlsxIAz7Ss9VgJcH6/rRgFdINIoR5ACKEFegEUohXGAFwIK4gFQAgkJAIwEUMBaEAUoCL+CZCCntwEJGD8L0gAi4gA1PJXAFAECzDLUQQDgMsRhBfgLrcQHgBd3kKggHC5BrEAXYulMe/6VwA7qPD726l6fusAAAAASUVORK5CYII=',
            },
          ],
          async (page) => {
            const draft = await openGalleryNewChatDraft(page);
            await chooseGalleryNewChatProject(page, draft, 'Demo Project');
            if (theme === 'light')
              await page.evaluate(() =>
                document.documentElement.setAttribute('data-theme', 'light'),
              );
            await expect(
              draft.getByRole('heading', {
                name: /What would you like to do.*Demo Project/,
              }),
            ).toBeVisible();
            await expect(
              draft.getByRole('textbox', { name: 'What would you like done?' }),
            ).toBeVisible();
            // The actions can be visible even when the short dock clips
            // the setup card's bottom edge.
            await expect(
              draft.getByRole('region', { name: 'Set up an engine' }),
            ).toBeInViewport({ ratio: 1 });
            const setup = draft.getByTestId('run-setup-trigger');
            const markBox = (await setup
              .locator('.composer-choice__icon')
              .boundingBox())!;
            const labelBox = (await setup
              .locator('.chat-input__chip-stack')
              .boundingBox())!;
            const caretBox = (await setup
              .locator('.choice-caret')
              .boundingBox())!;
            expect(
              labelBox.x - markBox.x - markBox.width,
            ).toBeGreaterThanOrEqual(4);
            expect(
              caretBox.x - labelBox.x - labelBox.width,
            ).toBeGreaterThanOrEqual(4);
            const location = draft.locator('.start-composer__location');
            await expect(location).toBeInViewport();
            const bounds = await location.boundingBox();
            expect(bounds).not.toBeNull();
            expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(
              viewport.height,
            );
          },
        ),
      }),
    ),
  ),
  ...(['dark', 'light'] as const).flatMap((theme) =>
    [320, 360, 390, 412, 1440].flatMap((width) =>
      ['short', 'long'].map((names): Screen => {
        let fixturePage: Page;
        const id = `reply-composer-${theme}-${width}-${names}`;
        const model =
          names === 'long'
            ? 'reasoning-model-with-a-very-long-version-id-2026'
            : 'Mini';
        const agent =
          names === 'long'
            ? 'Research assistant with an unusually long name'
            : 'Station';
        const hooks = withGalleryProjectsList(
          [],
          async (page) => {
            await page.evaluate(
              (theme) =>
                document.documentElement.setAttribute('data-theme', theme),
              theme,
            );
            const composer = page
              .locator('.chat-input')
              .filter({ visible: true })
              .last();
            await expect(
              composer.getByRole('textbox', { name: 'Message', exact: true }),
            ).toBeVisible();
            await composer
              .getByRole('textbox', { name: 'Message', exact: true })
              .fill('Follow up on this');
            const trigger = composer.getByRole('button', {
              name: /^Agent & model:/,
            });
            await expect(trigger).toHaveAccessibleName(new RegExp(agent));
            await expect(
              trigger.locator('.agent-model-trigger__model'),
            ).toHaveText(
              names === 'long'
                ? /reasoning.model.with.a.very.long.version.id.2026/i
                : model,
            );
            const send = composer.locator('.chat-input__send-btn');
            const controlBox = (await trigger.boundingBox())!;
            const sendBox = (await send.boundingBox())!;
            const composerBox = (await composer.boundingBox())!;
            expect(
              Math.abs(
                controlBox.y +
                  controlBox.height / 2 -
                  sendBox.y -
                  sendBox.height / 2,
              ),
            ).toBeLessThanOrEqual(1);
            expect(controlBox.x + controlBox.width).toBeLessThanOrEqual(
              sendBox.x,
            );
            expect(sendBox.x + sendBox.width).toBeLessThanOrEqual(
              composerBox.x + composerBox.width,
            );
            expect(controlBox.width).toBeGreaterThanOrEqual(44);
            expect(controlBox.height).toBeGreaterThanOrEqual(44);
            expect(
              await composer.evaluate((el) => el.scrollWidth <= el.clientWidth),
            ).toBe(true);
            if (width === 1440 && names === 'long') {
              // Read glyph geometry through every clipping ancestor. textContent
              // alone includes the Agent and separator even when neither paints.
              const firstVisibleGlyph = await trigger
                .locator('.agent-model-trigger__model')
                .evaluate((label) => {
                  const walker = document.createTreeWalker(
                    label,
                    NodeFilter.SHOW_TEXT,
                  );
                  for (
                    let node = walker.nextNode();
                    node;
                    node = walker.nextNode()
                  ) {
                    for (let i = 0; i < (node.textContent?.length ?? 0); i++) {
                      const char = node.textContent![i]!;
                      if (!char.trim()) continue;
                      const range = document.createRange();
                      range.setStart(node, i);
                      range.setEnd(node, i + 1);
                      const rect = range.getBoundingClientRect();
                      let left = rect.left;
                      let right = rect.right;
                      for (
                        let parent = node.parentElement;
                        parent;
                        parent = parent.parentElement
                      ) {
                        if (getComputedStyle(parent).overflowX !== 'visible') {
                          const clip = parent.getBoundingClientRect();
                          left = Math.max(left, clip.left);
                          right = Math.min(right, clip.right);
                        }
                      }
                      if (rect.width > 1 && right - left >= rect.width * 0.9)
                        return char;
                    }
                  }
                  return null;
                });
              expect(firstVisibleGlyph).not.toBeNull();
              expect(firstVisibleGlyph).not.toBe('·');
            }
            if (width <= 412) {
              // The one-row phone bar shows the chip's marks, not its label.
              await expect(
                trigger.locator('.agent-model-trigger__marks'),
              ).toBeVisible();
              await expect(
                trigger.locator('.agent-model-trigger__model'),
              ).toBeHidden();
            }
            if (width === 320 && names === 'short') {
              const actions = composer.getByRole('button', {
                name: 'Composer actions',
                exact: true,
              });
              await actions.click();
              await page
                .getByRole('menuitem', { name: 'Saved drafts', exact: true })
                .click();
              const drafts = page.getByRole('dialog', {
                name: 'Saved drafts',
                exact: true,
              });
              await expect(drafts).toBeVisible();
              await drafts
                .getByRole('button', {
                  name: 'Close saved drafts',
                  exact: true,
                })
                .click();
              await expect(drafts).toBeHidden();
              await actions.click();
              await page
                .getByRole('menuitem', { name: 'Clear message', exact: true })
                .click();
              await expect(
                composer.getByRole('textbox', { name: 'Message', exact: true }),
              ).toHaveValue('');
              await composer
                .getByRole('textbox', { name: 'Message', exact: true })
                .fill('Follow up on this');
            }
            // On a phone the Chats list is hidden while composing. Check the
            // draft in the list, then return to the same reply for the photo.
            const phone = width !== 1440;
            if (phone) await openMobileChatsFromHeader(page);
            const chats = page.getByRole(phone ? 'region' : 'complementary', {
              name: 'Chats',
              exact: true,
            });
            const row = chats.getByTestId('inbox-row').filter({
              has: page.getByText('Toolbar layout', { exact: true }),
            });
            await expect(row).toHaveAttribute('data-no-place', 'true');
            await expect(row.getByTestId('inbox-row-status')).toHaveText(
              'Waiting',
            );
            await expect(
              row.getByTestId('inbox-row-draft-marker'),
            ).toBeVisible();
            const draft = row.getByRole('button', {
              name: /^Toolbar layout.*Waiting.*unsent draft$/,
            });
            await expect(draft).toBeVisible();
            if (phone) {
              await draft.press('Escape');
              await expect(chats).toBeHidden();
              await expect(
                composer.getByRole('textbox', { name: 'Message', exact: true }),
              ).toHaveValue('Follow up on this');
            }
          },
          true,
          false,
          model,
          agent,
        );
        return {
          name: id,
          title: `Reply composer — ${names} names`,
          path: `/?dock=open&chat=${id}`,
          viewport: { width, height: width === 1440 ? 900 : 915 },
          captureTheme: theme,
          ...hooks,
          beforeGoto: async (page) => {
            fixturePage = page;
            await hooks.beforeGoto?.(page);
            await page.addInitScript((conversation) => {
              if (
                new URLSearchParams(location.search).get('chat') !==
                conversation
              )
                return;
              const original = window.fetch.bind(window);
              window.fetch = async (input, init) => {
                const url =
                  input instanceof Request ? input.url : String(input);
                if (
                  new URL(url, location.href).pathname !==
                  '/api/orchestration/events'
                )
                  return original(input, init);
                return new Response(
                  new ReadableStream<Uint8Array>({
                    start(controller) {
                      init?.signal?.addEventListener(
                        'abort',
                        () => controller.close(),
                        { once: true },
                      );
                    },
                  }),
                  { headers: { 'Content-Type': 'text/event-stream' } },
                );
              };
            }, id);
            await page.route(
              '**/api/orchestration/sessions/read-model',
              orchestrationSessionFixture({ threadId: id }),
            );
            await seedActiveChatSession(page, {
              conversationId: id,
              agentSlug: 'station',
              title: 'Toolbar layout',
            });
            await mockRuntimeConversation(page, {
              id,
              agentSlug: 'station',
              title: 'Toolbar layout',
              provider: 'station-agent',
              model,
              canContinue: true,
              turns: () =>
                buildLongSessionTurns({
                  threadId: id,
                  provider: 'station-agent',
                  turnCount: 1,
                  replyText: () => 'Ready for your next message.',
                }),
            });
          },
          cleanup: async () => {
            const page = fixturePage;
            await runCleanups([
              async () => hooks.cleanup?.(),
              ...[
                '**/api/orchestration/sessions/read-model',
                `**/api/conversations/${id}/open`,
                `**/api/orchestration/conversations/${id}/inbox`,
                `**/api/orchestration/conversations/${id}/event-window**`,
                `**/api/orchestration/sessions/${id}/turns/*/basis`,
              ].map((url) => () => page.unroute(url)),
            ]);
          },
        };
      }),
    ),
  ),
  ...[390, 412].map(
    (width): Screen => ({
      name: `run-setup-full-access-${width}`,
      title: 'Composer settings — full access',
      path: '/?dock=open',
      viewport: { width, height: 915 },
      ...withGalleryProjectsList(
        [],
        async (page) => {
          const draft = await openGalleryNewChatDraft(page);
          const trigger = draft.getByTestId('run-setup-trigger');
          const warning = trigger.locator('.composer-run-control__safety svg');
          await expect(warning).toBeVisible();
          await expect(warning).toBeInViewport();
          await expect(trigger).toHaveAccessibleName(/Full access/);
          await expect(trigger).toBeInViewport();
          const model = trigger.locator('.composer-run-control__model');
          await expect(model).toHaveText(/Mini$/);
          const modelBox = await model.boundingBox();
          const triggerBox = await trigger.boundingBox();
          expect(modelBox).not.toBeNull();
          expect(triggerBox).not.toBeNull();
          expect(modelBox!.x + modelBox!.width).toBeLessThanOrEqual(
            triggerBox!.x + triggerBox!.width,
          );
          expect(
            await model.evaluate((el) => el.scrollWidth <= el.clientWidth),
          ).toBe(true);
          await checkPhoneComposerActions(page, draft);
          await expect(
            draft.getByRole('button', { name: 'Start', exact: true }),
          ).toBeInViewport();
          await expect(
            draft.getByRole('button', {
              name: /^(Dictate message|Set up dictation|Microphone unavailable)$/,
            }),
          ).toBeInViewport();
        },
        true,
        true,
        'Mini',
      ),
    }),
  ),
  ...(['dark', 'light'] as const).flatMap((theme) =>
    [DESKTOP, MOBILE, { width: 412, height: 915 }].map(
      (viewport): Screen => ({
        name: `run-setup-filled-${theme}-${viewport.width}`,
        title: `Filled run setup — ${theme}, ${viewport.width}px`,
        path: '/?dock=open',
        viewport,
        captureTheme: theme,
        ...withGalleryProjectsList(
          [],
          async (page) => {
            const draft = await openGalleryNewChatDraft(page);
            if (theme === 'light')
              await page.evaluate(() =>
                document.documentElement.setAttribute('data-theme', 'light'),
              );
            const trigger = draft.getByTestId('run-setup-trigger');
            await expect(trigger).toHaveAccessibleName(/^Station · Mini/);
            // Station and Mini fit side by side in all six scenes.
            const agent = trigger.locator('.composer-run-control__agent');
            const model = trigger.locator('.composer-run-control__model');
            await expect(agent).toHaveText('Station');
            await expect(model).toHaveText(/Mini$/);
            for (const label of [agent, model]) {
              await expect(label).toBeInViewport({ ratio: 1 });
              expect(
                await label.evaluate((el) => el.scrollWidth <= el.clientWidth),
              ).toBe(true);
            }
            const agentBox = (await agent.boundingBox())!;
            const modelBox = (await model.boundingBox())!;
            expect(Math.abs(agentBox.y - modelBox.y)).toBeLessThanOrEqual(1);
            expect(agentBox.x + agentBox.width).toBeLessThanOrEqual(
              modelBox.x + 1,
            );
            const setupBox = (await trigger.boundingBox())!;
            const startBox = (await draft
              .getByRole('button', { name: 'Start', exact: true })
              .boundingBox())!;
            expect(
              Math.abs(
                setupBox.y +
                  setupBox.height / 2 -
                  startBox.y -
                  startBox.height / 2,
              ),
            ).toBeLessThanOrEqual(1);
            expect(setupBox.x + setupBox.width).toBeLessThanOrEqual(startBox.x);
            expect(
              await draft
                .locator('.start-composer__box')
                .evaluate((el) => el.scrollWidth <= el.clientWidth),
            ).toBe(true);

            await expect(
              trigger.locator('[data-brand-key="station"]'),
            ).toBeVisible();
            await expect(trigger).toBeInViewport();
            await expect(
              page.getByRole('dialog', {
                name: 'Run settings',
                exact: true,
              }),
            ).toBeHidden();
          },
          true,
          false,
          'Mini',
        ),
      }),
    ),
  ),
  ...(['dark', 'light'] as const).flatMap((theme) =>
    [DESKTOP, MOBILE, { width: 412, height: 915 }].map(
      (viewport): Screen => ({
        captureTheme: theme,
        name: `run-setup-${theme}-${viewport.width}`,
        title: `Composer settings — ${theme}, ${viewport.width}px`,
        path: '/?dock=open',
        viewport,
        ...withGalleryProjectsList(
          [{ slug: 'demo-project', name: 'Demo Project' }],
          async (page) => {
            const draft = await openGalleryNewChatDraft(page);
            if (theme === 'light')
              await page.evaluate(() =>
                document.documentElement.setAttribute('data-theme', 'light'),
              );
            const trigger = draft.getByTestId('run-setup-trigger');
            await expect(trigger).toBeInViewport();
            const bounds = await trigger.boundingBox();
            expect(bounds!.width).toBeLessThan(viewport.width);
            await trigger.click();
            await expect(
              page.getByRole('dialog', { name: 'Run settings', exact: true }),
            ).toBeVisible();
            await expect(
              page.getByRole('button', { name: /^Agent:/ }),
            ).toBeVisible();
            await expect(
              page.getByRole('button', {
                name: 'Agent & model: Station, Gallery model',
                exact: true,
              }),
            ).toBeVisible();
          },
          true,
        ),
      }),
    ),
  ),
  ...(['dark', 'light'] as const).flatMap((theme) =>
    [{ width: 412, height: 915 }].map(
      (viewport): Screen => ({
        captureTheme: theme,
        name: `run-setup-model-stacked-${theme}-${viewport.width}`,
        title: `Stacked model picker — ${theme}, ${viewport.width}px`,
        path: '/?dock=open',
        viewport,
        ...withGalleryProjectsList(
          [{ slug: 'demo-project', name: 'Demo Project' }],
          async (page) => {
            const draft = await openGalleryNewChatDraft(page);
            if (theme === 'light')
              await page.evaluate(() =>
                document.documentElement.setAttribute('data-theme', 'light'),
              );
            const trigger = draft.getByTestId('run-setup-trigger');
            await expect(trigger).toBeInViewport();
            const bounds = await trigger.boundingBox();
            expect(bounds!.width).toBeLessThan(viewport.width);
            await trigger.click();
            await expect(
              page.getByRole('dialog', { name: 'Run settings', exact: true }),
            ).toBeVisible();
            await expect(
              page.getByRole('button', { name: /^Agent:/ }),
            ).toBeVisible();
            await expect(
              page.getByRole('button', {
                name: 'Agent & model: Station, Gallery model',
                exact: true,
              }),
            ).toBeVisible();
            await page
              .getByRole('dialog', {
                name: 'Run settings',
                exact: true,
              })
              .getByRole('button', {
                name: 'Agent & model: Station, Gallery model',
                exact: true,
              })
              .click();
            const picker = modelPicker(page);
            await expect(picker).toBeVisible();
            await picker.evaluate(async (panel) => {
              await Promise.allSettled(
                panel
                  .getAnimations({ subtree: true })
                  .map((animation) => animation.finished),
              );
            });
            const box = await picker.boundingBox();
            expect(box!.x).toBeGreaterThanOrEqual(0);
            expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
            // New chat loads the picker without the reply chip. Its named
            // agent must still sit above the models on a phone.
            const rail = picker.getByRole('navigation', { name: 'Agents' });
            const railBox = (await rail.boundingBox())!;
            const modelsBox = (await picker
              .getByRole('region', { name: 'Models', exact: true })
              .boundingBox())!;
            await expect(
              rail.getByText('Station', { exact: true }),
            ).toBeVisible();
            expect(railBox.y + railBox.height).toBeLessThanOrEqual(
              modelsBox.y + 0.5,
            );
          },
          true,
        ),
      }),
    ),
  ),
  {
    name: 'overlay-dock-project-bound',
    title: 'New chat — Project chosen before starting',
    path: '/?dock=open',
    viewport: DESKTOP,
    ...withGalleryProjectsList(
      [{ slug: 'demo-project', name: 'Demo Project' }],
      async (page) => {
        await assertNoStrayProjectModal(page);
        const draft = await openGalleryNewChatDraft(page);
        await chooseGalleryNewChatProject(page, draft, 'Demo Project');
        await expect(page.locator('.chat-dock__project-badge')).toHaveCount(0);
      },
    ),
  },
  {
    name: 'overlay-dock-project-mismatch',
    title: 'Chat — Original Project retained after choosing a new-chat Project',
    path: '/?dock=open&chat=gallery-mismatch-conversation',
    viewport: DESKTOP,
    ...overlayDockProjectMismatchHooks(),
  },
  ...(
    [
      ['desktop-conversation-resync', DESKTOP],
      ['mobile-conversation-resync', MOBILE],
    ] as const
  ).map(([name, viewport]) => ({
    name,
    title: `${name.startsWith('mobile') ? 'Mobile' : 'Desktop'} — Conversation status unavailable`,
    path: '/?dock=open&chat=gallery-mismatch-conversation',
    viewport,
    ...overlayDockProjectMismatchHooks(true),
    afterAudit: verifyConversationRecovery,
  })),
  ...[DESKTOP, { width: 412, height: 915 }].map(
    (viewport): Screen => ({
      name: `detected-project-${viewport.width === 412 ? 'phone' : 'desktop'}`,
      title: 'Project picker — detected artwork and repository identity',
      path: '/?dock=open',
      viewport,
      ...withGalleryProjectsList(
        [
          {
            slug: 'demo-project',
            name: 'Demo Project',
            workingDirectory: '/work/station',
            repositoryDisplay: 'github.com/kontourai/station',
            derivedIcon:
              'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAm0lEQVR4nO3U0QmAMAwE0E7iJM7pOA7hQvVLEEmay6VaxQTyVbh7P00p5NRtrtdlsxIAz7Ss9VgJcH6/rRgFdINIoR5ACKEFegEUohXGAFwIK4gFQAgkJAIwEUMBaEAUoCL+CZCCntwEJGD8L0gAi4gA1PJXAFAECzDLUQQDgMsRhBfgLrcQHgBd3kKggHC5BrEAXYulMe/6VwA7qPD726l6fusAAAAASUVORK5CYII=',
          },
        ],
        async (page) => {
          const draft = await openGalleryNewChatDraft(page);
          await chooseGalleryNewChatProject(page, draft, 'Demo Project');
          await draft.getByRole('button', { name: /^Project: / }).click();
          await expect(
            page.getByRole('dialog', { name: 'Choose project' }),
          ).toBeVisible();
        },
      ),
    }),
  ),
  {
    name: 'active-chat-phone',
    title: 'Active chat header — actions and Station identity',
    path: '/?dock=open&chat=gallery-mismatch-conversation',
    viewport: { width: 412, height: 915 },
    ...overlayDockProjectMismatchHooks(true),
  },
  {
    name: 'overlay-project-switcher-populated',
    title: 'New chat — Populated Project picker',
    path: '/?dock=open',
    viewport: DESKTOP,
    ...withGalleryProjectsList(
      [{ slug: 'demo-project', name: 'Demo Project' }],
      async (page) => {
        await assertNoStrayProjectModal(page);
        const draft = await openGalleryNewChatDraft(page);
        await draft.getByRole('button', { name: /^Project: / }).click();
        const picker = page.getByRole('dialog', {
          name: 'Choose project',
          exact: true,
        });
        await expect(picker).toBeVisible();
        await expect(
          picker.getByRole('button', { name: 'Demo Project' }),
        ).toBeVisible();
      },
    ),
  },
  {
    name: 'overlay-toast',
    title: 'Overlay — Toast notification',
    path: '/',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      // Same driving mechanism as `motion-reduced-notification`, without the
      // reduced-motion emulation — nothing about producing the toast itself
      // is motion-preference-specific. `hideVolatileChrome` already hides
      // `.toast-card__time`'s live relative timestamp.
      const status = await page.evaluate(async () => {
        const response = await fetch('/notifications', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            category: 'test',
            title: 'Overlay gallery toast',
            body: 'A toast captured at normal (non-reduced) motion.',
            ttl: 15_000,
          }),
        });
        return response.status;
      });
      // #2639: a refused request (the route sets `source` itself since #2597)
      // must fail here, not as a toast that never appears.
      expect(status, 'POST /notifications for "Overlay gallery toast"').toBe(
        201,
      );
      await expect(page.getByText('Overlay gallery toast')).toBeVisible({
        timeout: 10_000,
      });
      await expect(page.locator('.toast-card')).toBeVisible();
    },
  },
  {
    name: 'overlay-toast-action',
    title: 'Overlay — Toast with an action button',
    path: '/',
    viewport: DESKTOP,
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      // `NotificationContainer.tsx` renders a "View" action button whenever
      // `notification.metadata.navigateTo` is present (`handleNavigateTo`) —
      // the generic, always-available action-button path (distinct from the
      // pairing-only Allow/Deny pair, which needs a live pairing exchange
      // this gallery has no reason to fabricate). `notificationCreateSchema`
      // (src-server/routes/schemas/schema-definitions/system.ts) is
      // `.passthrough()`, so `metadata` rides through the same POST
      // `overlay-toast` already uses.
      const status = await page.evaluate(async () => {
        const response = await fetch('/notifications', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            category: 'test',
            title: 'Toast with an action',
            body: 'This toast carries a View action button.',
            ttl: 15_000,
            metadata: { navigateTo: { path: '/agents' } },
          }),
        });
        return response.status;
      });
      // #2639: a refused request (the route sets `source` itself since #2597)
      // must fail here, not as a toast that never appears.
      expect(status, 'POST /notifications for "Toast with an action"').toBe(
        201,
      );
      const toast = page.locator('.toast-card', {
        hasText: 'Toast with an action',
      });
      await expect(toast).toBeVisible({ timeout: 10_000 });
      await expect(toast).not.toHaveAttribute('role', 'button');
      await expect(toast.getByRole('button', { name: 'View' })).toBeVisible();
    },
  },
  // archive#4521 already adds `agent-editor-not-runnable` and
  // `overlay-agent-actions-menu` (above, near `agent-editor`) against a
  // more accurate fixture (a Station-native agent with no LLM provider
  // connection, matching that issue's real defect) — not duplicated
  // here; see `notRunnableGalleryAgent` above.
  // Mobile viewport family (archive#4464-class coverage gap): the
  // primary surfaces at the phone viewport the owner actually dogfoods on —
  // recent owner-reported defects lived at this viewport, and the gallery
  // was desktop-only.
  // Note: a plain "mobile — chat dock" screen (`mobile-chat-dock`,
  // `/?dock=open`, MOBILE
  // viewport, no `reducedMotion`) renders pixel-identical
  // (same decoded-RGBA sha256) to the existing `motion-reduced-mobile-chat`
  // below — the capture loop's `animations: 'disabled'` freezes every shot
  // at its end state regardless of a screen's own `reducedMotion` flag, so
  // the two had no observable visual difference left to justify a second
  // tile. Dropped in favor of `motion-reduced-mobile-chat`; kept
  // `mobile-chat-dock-header-320` below, which is a genuinely distinct
  // 320px worst-case viewport.
  {
    name: 'mobile-chat-dock-header-320',
    title: 'Mobile — Chat dock header (320px worst case)',
    path: '/?dock=open',
    // docs/guides/testing.md / responsive-action-surfaces.txt: 320px is the
    // documented worst-case width `ChatDockMobileHeader.tsx` and
    // `tests/mobile-chat-composer.spec.ts` are proven against — the
    // narrowest one-row mobile chrome this app commits to.
    viewport: { width: 320, height: 568 },
    afterGoto: async (page) => {
      await assertNoStrayProjectModal(page);
      const brand = page.locator('.app-toolbar__brand');
      await expect(brand).toBeVisible();
      const geometry = await brand.evaluate((element) => {
        const toolbar = element.closest('.app-toolbar')!;
        return {
          name: element.textContent,
          available: element.clientWidth,
          required: element.scrollWidth,
          gap: getComputedStyle(toolbar).gap,
          children: Array.from(toolbar.children).map((child) => ({
            className: child.className,
            width: child.getBoundingClientRect().width,
          })),
        };
      });
      expect(
        geometry.required <= geometry.available + 1,
        JSON.stringify(geometry),
      ).toBe(true);
      await expect(page.locator('.chat-dock')).toBeVisible({
        timeout: 10_000,
      });
    },
  },
  {
    name: 'mobile-connections',
    title: 'Mobile — Customize',
    path: '/customize',
    viewport: MOBILE,
    ...connectionsHubBadgeSettleHooks({ knowledgeStatus: true }),
  },
  {
    name: 'mobile-agent-editor',
    title: 'Mobile — Agent editor',
    path: '/agents/new',
    viewport: MOBILE,
  },
  (() => {
    const { beforeGoto, waitSettled, cleanup } = firstRunHomeSettleHooks();
    return {
      name: 'mobile-onboarding-setup',
      title: 'Mobile — First-run Home',
      path: '/',
      viewport: MOBILE,
      beforeGoto,
      afterGoto: async (page) => {
        try {
          await waitSettled();
          await assertNoStrayProjectModal(page);
          // No engine Station found: first-run Home is the engine choice
          // (`first-run-05`), with the composer waiting below it.
          await expect(
            page.getByRole('heading', { name: 'Pick what will do the work' }),
          ).toBeVisible({ timeout: 15_000 });
          await expect(page.getByTestId('home-found-engines')).toBeVisible();
          await assertGalleryEngineChoice(page);
          // The engine rows make this Home taller than a phone, so the last
          // card's "Connect a provider" starts under the collapsed chat dock.
          // Do what a person does: drag the route's scroller until the button
          // sits clear of the dock, then prove it is fully above the dock and
          // that a press reaches it (a trial click fails when the dock, not
          // the button, receives the press). The photo is taken from there.
          // `scrollIntoView` is not that: it can land the edge a fraction of
          // a pixel under the dock, so scroll the route's scroller by hand.
          const connect = page
            .getByTestId('home-engine-choice')
            .getByRole('button', { name: 'Connect a provider', exact: true });
          const dock = page.locator('.chat-dock.is-collapsed');
          await expect(connect).toBeVisible();
          await expect(dock).toBeVisible();
          await connect.evaluate((button) => {
            const scroller = document.querySelector('.content-view');
            const dockElement = document.querySelector(
              '.chat-dock.is-collapsed',
            );
            if (!scroller || !dockElement)
              throw new Error('the route scroller or the dock is missing');
            // A few pixels of air, rounded up: `scrollTop` snaps to whole
            // pixels and this layout is fractional.
            const overlap =
              button.getBoundingClientRect().bottom -
              dockElement.getBoundingClientRect().top;
            if (overlap > 0) scroller.scrollTop += Math.ceil(overlap) + 8;
          });
          const connectBox = await connect.boundingBox();
          const dockBox = await dock.boundingBox();
          expect(connectBox, 'Connect a provider has a box').not.toBeNull();
          expect(dockBox, 'the collapsed dock has a box').not.toBeNull();
          expect(
            connectBox!.y + connectBox!.height,
            'Connect a provider must scroll fully above the collapsed dock',
          ).toBeLessThanOrEqual(dockBox!.y);
          await connect.click({ trial: true });
        } finally {
          // See `withRoute`'s doc comment: the routes registered in
          // `beforeGoto` must be unregistered here or the staged Station
          // leaks into every screen captured after this one.
          await cleanup();
        }
      },
    } satisfies Screen;
  })(),
  ...inventoryDrilldownScreens(),
  ...chatDetailsCasesScreens(),
  ...folderWriterScreens(),
  ...waitingMessagesScreens(),
  ...childChatScreens(),
  ...agentsSheetScreens(),
  ...stationSwitcherScreens(),
  ...stationKeyScreens(),
  ...taskBenchmarkScreens(false),
  ...taskBenchmarkScreens(),
  ...taskBenchmarkScreens(true, true),
  ...taskCapabilityScreens(),
  ...pullRequestWatchScreens(),
  // Repair and rehearsal Tasks survive Project deletion. Keep both groups
  // after the fresh Home and single-chat captures on this Station.
  ...repairStopScreens(),
  ...factoryRehearsalScreens(),
];

async function statusRasterState(page: Page) {
  return page
    .getByRole('button', {
      name: 'Status unavailable — resync this conversation',
      exact: true,
    })
    .locator('..')
    .evaluate((host) => {
      const svg = host.querySelector('.live-status-glyph svg');
      if (!(svg instanceof SVGSVGElement))
        throw new Error('Mismatch status warning SVG is missing');
      const matrix = svg.getScreenCTM();
      if (!matrix) throw new Error('Mismatch status SVG has no screen matrix');
      const rect = svg.getBoundingClientRect();
      return {
        devicePixelRatio,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        matrix: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f],
        strokeWidth: getComputedStyle(svg).strokeWidth,
        color: getComputedStyle(svg).color,
        ancestors: [
          host,
          ...host.querySelectorAll('button, .chat-status-pill__body'),
        ]
          .slice(0, 8)
          .map((element) => {
            const style = getComputedStyle(element);
            return {
              className: element.className,
              transform: style.transform,
              opacity: style.opacity,
              willChange: style.willChange,
            };
          }),
        animations: host
          .getAnimations({ subtree: true })
          .slice(0, 16)
          .map((animation) => {
            const timing = animation.effect?.getComputedTiming();
            return {
              playState: animation.playState,
              pending: animation.pending,
              fill: timing?.fill,
              progress: timing?.progress,
              iterations:
                timing?.iterations === Infinity
                  ? 'infinite'
                  : timing?.iterations,
            };
          }),
      };
    });
}

interface Shot {
  screen: Screen;
  file: string;
  ok: boolean;
  error?: string;
  browserErrors?: string[];
  sha256?: string;
  controls?: Array<{ label: string; disabled: boolean }>;
  rasterDiagnostic?: {
    before: Awaited<ReturnType<typeof statusRasterState>>;
    after: Awaited<ReturnType<typeof statusRasterState>>;
    retiredCount: number;
    file: string;
    sha256: string;
  };
  layout?: {
    appMainScrollTop: number;
    appMainScrollHeight: number;
    appMainClientHeight: number;
    documentScrollY: number;
  };
  /**
   * Product assertions on the photographed state (hit targets, horizontal
   * overflow, blocking axe). Recorded, not judged, here: the pixels are valid
   * whatever they find, and `scripts/gallery-ui-findings.mjs` judges them
   * against the shrink-only allowlist. An audit that threw is an `error`,
   * which that judge fails rather than reading as "no findings".
   */
  uiAudit?: GalleryUiAudit | { error: string };
  /** 2 when an app error surface earned this screen its single second capture. */
  attempts?: 1 | 2;
  /** The final attempt's app error surface, when that is why the screen failed. */
  appError?: AppErrorObservation;
  /** App files the page did not get, when no error surface names them. */
  lostFiles?: string[];
  /**
   * Report only. Between the controls read just before the screenshot and
   * those read after the audit: which names changed, and how far
   * same-identity controls moved.
   */
  controlsAfterPhoto?: ControlNameDiff;
  controlMovement?: ControlMovement;
}

/** Visible controls, as the capture records them for a screen. */
async function readVisibleControls(page: Page) {
  return page
    .locator('button, [role="button"], input[type="submit"]')
    .evaluateAll((elements) =>
      elements
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            rect.top < innerHeight &&
            rect.bottom > 0 &&
            rect.left < innerWidth &&
            rect.right > 0 &&
            style.visibility !== 'hidden' &&
            style.display !== 'none'
          );
        })
        .slice(0, 100)
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            label: (
              element.getAttribute('aria-label') ||
              element.textContent ||
              element.getAttribute('value') ||
              ''
            )
              .trim()
              .slice(0, 160),
            disabled:
              element.matches(':disabled') ||
              element.getAttribute('aria-disabled') === 'true',
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
          };
        }),
    ) as Promise<ControlBox[]>;
}

function escapeHtml(value: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };
  return value.replace(
    /[&<>"']/g,
    (character) => entities[character] ?? character,
  );
}

function renderIndex(shots: Shot[], capturedAt: string): string {
  const tiles = shots
    .map((shot) => {
      const dims = `${shot.screen.viewport.width}×${shot.screen.viewport.height}`;
      const href = encodeURIComponent(shot.file);
      const title = escapeHtml(shot.screen.title);
      const path = escapeHtml(shot.screen.path);
      const body = shot.ok
        ? `<a href="${href}" target="_blank" rel="noreferrer"><img loading="lazy" src="${href}" alt="${title}" /></a>`
        : `<div class="broken">failed to capture<br/><code>${escapeHtml(shot.error ?? '')}</code></div>`;
      return `<figure class="tile${shot.ok ? '' : ' is-broken'}">
        ${body}
        <figcaption><span class="t">${title}</span><span class="m">${path} · ${escapeHtml(dims)}</span></figcaption>
      </figure>`;
    })
    .join('\n');
  const okCount = shots.filter((s) => s.ok).length;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" />
<title>Station build gallery</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: #0b0e11; color: #e6edf3; font: 14px/1.5 ui-sans-serif, system-ui, sans-serif; }
  header { padding: 20px 24px; border-bottom: 1px solid #1e2630; position: sticky; top: 0; background: #0b0e11; }
  header h1 { margin: 0 0 4px; font-size: 18px; }
  header p { margin: 0; color: #8b98a5; font-size: 12px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 16px; padding: 20px 24px; }
  .tile { margin: 0; background: #11161c; border: 1px solid #1e2630; border-radius: 8px; overflow: hidden; }
  .tile.is-broken { border-color: #5b2330; }
  .tile img { display: block; width: 100%; height: auto; background: #0b0e11; }
  .tile .broken { display: grid; place-items: center; min-height: 180px; color: #f0a0b0; text-align: center; padding: 16px; font-size: 12px; }
  figcaption { display: flex; justify-content: space-between; gap: 8px; padding: 8px 12px; border-top: 1px solid #1e2630; }
  figcaption .t { font-weight: 600; }
  figcaption .m { color: #8b98a5; font-size: 12px; }
</style>
</head>
<body>
<header>
  <h1>Station build gallery</h1>
  <p>${okCount}/${SCREENS.length} screens captured · ${escapeHtml(capturedAt)}</p>
</header>
<main class="grid">
${tiles}
</main>
</body>
</html>`;
}

function readGalleryCheckout() {
  try {
    const values = String(
      execFileSyncBounded(
        'git',
        ['rev-parse', '--show-toplevel', 'HEAD', 'HEAD^{tree}'],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5000,
          maxBuffer: 4096,
        },
      ),
    )
      .trim()
      .split(/\r?\n/);
    if (
      values.length !== 3 ||
      realpathSync(values[0]) !== realpathSync(process.cwd()) ||
      !/^[a-f0-9]{40}$/.test(values[1]) ||
      !/^[a-f0-9]{40}$/.test(values[2])
    ) {
      return {
        sha: null,
        tree: null,
        dirty: null,
        complete: false,
        error: 'INVALID_GIT_IDENTITY',
      };
    }
    const status = execFileSyncBounded(
      'git',
      ['status', '--porcelain=v1', '-z', '--untracked-files=normal'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 65536,
      },
    );
    const dirty = String(status).length !== 0;
    return {
      sha: values[1],
      tree: values[2],
      dirty,
      complete: !dirty,
      error: null,
    };
  } catch {
    return {
      sha: null,
      tree: null,
      dirty: null,
      complete: false,
      error: 'GIT_IDENTITY_READ_FAILED',
    };
  }
}

test('build gallery — capture key screens', async ({ page }) => {
  const browserErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && browserErrors.length < 10)
      browserErrors.push(message.text().slice(0, 1000));
  });
  page.on('pageerror', (error) => {
    if (browserErrors.length < 10)
      browserErrors.push((error.stack ?? error.message).slice(0, 1000));
  });
  const requestedScreens = parseRequestedScreens(
    process.env.STATION_E2E_SCREENS,
  );
  // gate:for routes UI paths to screens through these entry modules; a screen
  // without them would be invisible to that routing.
  assertGalleryScreenSourcesCover(SCREENS.map((screen) => screen.name));
  let selectedScreens = SCREENS;
  if (requestedScreens) {
    const knownNames = new Set(SCREENS.map((screen) => screen.name));
    const unknown = requestedScreens.filter((name) => !knownNames.has(name));
    if (unknown.length > 0) {
      throw new Error(
        `STATION_E2E_SCREENS requested unknown screen(s): ${unknown.join(', ')}. ` +
          `Known screens: ${[...knownNames].sort().join(', ')}.`,
      );
    }
    // A filter matching zero screens is an error, not a silent no-op capture
    // — the guard above already rejects any name that isn't a known screen,
    // so this can only trip if SCREENS itself ever loses every requested
    // name; keep it as a loud, explicit second line of defense.
    selectedScreens = SCREENS.filter((screen) =>
      requestedScreens.includes(screen.name),
    );
    if (selectedScreens.length === 0) {
      throw new Error(
        `STATION_E2E_SCREENS matched zero screens (requested: ${requestedScreens.join(', ')}).`,
      );
    }
  }

  // Keep the gallery's timeout proportional to its declared coverage instead
  // of raising the shared Playwright default used by smaller specs: 7 s a
  // screen, the run's bounded second captures, and an investigation's settle
  // window when one is set (0 by default).
  const settleWindowMs = readSettleWindow(process.env);
  test.setTimeout(
    Math.max(
      90_000,
      selectedScreens.length *
        ((spacingDirectory() ? 30_000 : 7_000) + settleWindowMs) +
        (MAX_SECOND_CAPTURES + MAX_LOST_FILE_CAPTURES) *
          (7_000 + settleWindowMs),
    ),
  );

  // Test-only; refused on GitHub Actions and on a full capture (see
  // readGalleryFaults).
  const faults = readGalleryFaults(
    process.env,
    requestedScreens,
    SCREENS.map((screen) => screen.name),
  );
  if (faults.length > 0)
    console.log(
      `Gallery fault injection is ACTIVE for this targeted capture: ${JSON.stringify(faults)}`,
    );

  // The configured default (playwright.config.ts), for screens that name none.
  const defaultTheme =
    test.info().project.use.colorScheme === 'light' ? 'light' : 'dark';
  mkdirSync(join(GALLERY_DIR, GALLERY_DIAGNOSTICS), { recursive: true });
  const checkoutStart = readGalleryCheckout();
  // Every declared screen gets its own bucket, even in a targeted capture.
  assertGalleryAssetScopeCapacity(SCREENS.length);
  const origin = new URL(
    process.env.PW_BASE_URL ?? test.info().project.use.baseURL ?? '',
  ).origin;
  const cleanUp = await createScreenCleanup(page, origin);
  const documents = createDocumentTracker();
  const assets = createGalleryAssetDiagnostics(
    origin,
    selectedScreens.map((screen) => screen.name),
    Date.now,
    documents,
  );
  const failedRequests = createFailedRequestLog(origin, documents);
  const stopObserving = observeGalleryRequests(page, {
    documents,
    failedRequests,
    assets,
  });
  const secondCaptures: SecondCaptureRecord[] = [];
  const lostFileCaptures: LostFileRecord[] = [];
  // The attempt the fault injection acts on, and the photo it may wait for.
  let faultAttempt: {
    screen: string;
    attempt: number;
    screenshotWritten: Promise<void>;
    release: () => void;
  } | null = null;
  const faultsFired: Array<{
    screen: string;
    attempt: number;
    kind: GalleryFault['kind'];
    path?: string;
  }> = [];
  const chunkFaults = faults.filter(
    (fault): fault is Extract<GalleryFault, { kind: 'chunk' }> =>
      fault.kind === 'chunk',
  );
  // Test-only: a worker-cached chunk would never reach the network, and a
  // poisoned one must not outlive its screen.
  const evictFaultedChunks = () =>
    page
      .evaluate(
        async (chunks) => {
          if (typeof caches === 'undefined') return;
          for (const name of await caches.keys()) {
            const cache = await caches.open(name);
            for (const request of await cache.keys()) {
              const { pathname } = new URL(request.url);
              if (
                chunks.some((chunk) => pathname.startsWith(`/assets/${chunk}-`))
              )
                await cache.delete(request);
            }
          }
        },
        chunkFaults.map((fault) => fault.chunk),
      )
      .catch(() => {});
  if (chunkFaults.length > 0)
    // The context, not the page: chunks are served through the app's service
    // worker, whose own fetches page.route never sees.
    await page.context().route(
      (url) =>
        chunkFaults.some((fault) => isChunkPath(url.pathname, fault.chunk)),
      async (route) => {
        const pathname = new URL(route.request().url()).pathname;
        const active = faultAttempt;
        const fault = chunkFaults.find(
          (candidate) =>
            active !== null &&
            candidate.screen === active.screen &&
            candidate.attempts.includes(active.attempt) &&
            isChunkPath(pathname, candidate.chunk),
        );
        // Every request for the chunk in the attempt: a route chunk is also
        // preloaded, and failing only the first left the import to succeed.
        if (!active || !fault) return route.fallback();
        if (fault.when === 'after-screenshot') await active.screenshotWritten;
        faultsFired.push({
          screen: active.screen,
          attempt: active.attempt,
          kind: fault.kind,
          path: pathname,
        });
        if (fault.mode === 'not-found') return route.fulfill({ status: 404 });
        if (fault.mode === 'poison')
          return route.fulfill({
            status: 200,
            contentType: 'text/javascript',
            body: 'throw new Error("Gallery fault injection: a chunk that throws when evaluated");',
          });
        await route.abort('aborted');
      },
    );
  const emittedBefore = process.env.STATION_E2E_UI_DIR
    ? inventoryGalleryAssets(process.env.STATION_E2E_UI_DIR)
    : null;
  let assetDiagnosticsRetention = 'NOT_ATTEMPTED';
  let assetDiagnosticsBudget: object | null = null;
  const capturedAt = new Date().toISOString();
  const shots: Shot[] = [];

  // station#531: HeaderActions' gallery-wide connection posture is a healthy,
  // connected Station at rest. Register the saved identity and both probe
  // responses once before any navigation: all three are page-lifetime inputs,
  // and together they pin every rendered substring to
  // "Connected · Station E2E" (the browser gallery never renders the
  // desktop-only "App only" qualifier). The screen-scoped identity-mismatch
  // banner fixture intentionally overrides only the handshake while that one
  // named screen is active, then unregisters itself via `withRoute`.
  await seedGalleryConnectionProfile(page);
  // Each navigation starts with the same device placement. Closing a lazy
  // Activity pane after mount races its restoration from the previous shot.
  // Intentional region scenarios still open their surface through the URL.
  await page.addInitScript(() => {
    const key = 'station-device-settings-v1';
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const envelope = JSON.parse(raw);
    if (envelope.values) delete envelope.values.regionArrangement;
    localStorage.setItem(key, JSON.stringify(envelope));
  });
  // Each navigation also starts with no persisted query cache. Since #2278
  // every verified authority restores its whitelisted queries (`projects`
  // among them) from IndexedDB with `refetchOnMount: false` and a 5-minute
  // `staleTime`, so a screen inherits whatever an EARLIER screen's real
  // backend returned and never issues the request its own `page.route`
  // fixture answers. That is what emptied the project switcher on
  // `overlay-dock-project-bound`, `overlay-dock-project-mismatch` and
  // `overlay-project-switcher-populated`: they passed alone and failed after
  // `home`. Which earlier writes had flushed is also timing-dependent (the
  // persister throttles), so the restored state was not even stable run to
  // run. Deleting the database here is ordered, not raced: an `open` for the
  // same name waits for a pending `deleteDatabase` to finish, so the app's
  // first read always sees an empty store. The name mirrors
  // `IDB_DATABASE_NAME` in `src-ui/src/lib/queryPersistence.ts`.
  await page.addInitScript(() => {
    if (typeof indexedDB !== 'undefined')
      indexedDB.deleteDatabase('station-query-cache');
  });
  await page.route('**/.well-known/station/v1', (route) =>
    fulfillGalleryStationHandshake(route),
  );
  await page.route('**/api/system/identity', fulfillGalleryStationIdentity);
  await page.route('**/api/system/status', fulfillGallerySystemStatus);
  await page.route('**/api/tool-library/access', fulfillGalleryToolAccess);
  // Home's remote-work read and its engine cards' setup reads (#5862), which a
  // healthy Station answers and this runner's host refuses or does not model.
  await page.route(
    '**/api/environments/ssh/sessions',
    fulfillGalleryRemoteSessions,
  );
  await page.route('**/acp/installation', fulfillGalleryInstallation);
  await page.route(
    /\/acp\/registry\/(claude|codex)\/install-terminal(\?|$)/,
    fulfillGalleryEngineInstallSetup,
  );

  // station#531: a fresh temp-home seeds this same built-in vector connection,
  // but gives it `<run-specific-home>/vectordb`. Seed the established
  // `/data/lancedb` E2E fixture once for the page lifetime so Knowledge keeps
  // the real editable product field visible with stable bytes on every run.
  await page.route('**/api/connections', fulfillGalleryConnectionsFixture);

  // archive#4464: freeze the host's live CPU/resource-posture reading.
  // The developer System tab polls `GET /api/system/resource-posture`
  // every 15s and renders a real, chrome-wide "host is busy/at capacity"
  // banner (App.tsx's lazy boundary — present on every route) whenever THIS
  // machine is genuinely under load, which two Playwright+Station runs back
  // to back reliably produce. That real host signal, not either volatile
  // chrome region above, turned out to be the DOMINANT source of
  // cross-run pixel noise measured during this feature's own development:
  // it shifts every route's layout down by however tall the banner is, at
  // whatever moment THIS run happens to sample a busy host — never the same
  // moment twice. Registered once, before any navigation: Playwright route
  // handlers persist across `page.goto()` for the page's lifetime, so this
  // single mock covers every screen captured below.
  await page.route('**/api/system/resource-posture', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          kind: 'healthy',
          busyPercent: 0,
          cpuCount: 8,
          sampledAt: null,
          sampleMs: null,
          thresholdPercent: 90,
          source: 'screenshot-gallery-fixture',
        },
      },
    }),
  );
  // archive#4464: `ProjectSidebar` (chrome-wide) calls
  // `useOrchestrationSessionsQuery` unconditionally for its own "open
  // chats" derivation, and `SessionsView`/`sidebar` both render a
  // `.skeleton` list until it resolves. On a freshly booted `--temp-home`
  // server this is a genuinely live query with variable latency — under
  // host load, `sessions-filtered-empty` measured it exceeding the
  // universal skeleton-clear wait outright. A fresh temp-home has no real
  // sessions to show regardless, so seed the deterministic (and, for a
  // brand-new install, ACCURATE) empty answer everywhere rather than only
  // on the two screens that visibly depend on it.
  await page.route('**/api/orchestration/sessions/read-model', (route) =>
    route.fulfill({ json: { success: true, data: [] } }),
  );
  // archive#4464: `ActionOperationsSection` (Activity page's right pane)
  // renders "Connecting to operation status…" while `useActionOperationsQuery`
  // is loading and only settles to "Nothing has run yet" once that live
  // poll resolves — the same live-query race as the sessions list above,
  // just a second endpoint.
  await page.route('**/api/action-operations*', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: { schemaVersion: 'station.action-operation/v1', items: [] },
      },
    }),
  );
  // archive#4464: the Connections hub's "Engines" tab badge
  // (connection-section-signals.ts) is the one count in that tab row that
  // isn't already deterministically 0/empty on a fresh temp-home — CLI/agent
  // engine detection resolves asynchronously, and the badge visibly hadn't
  // converged the same way twice, reflowing every tab to its right
  // (Tools/Knowledge/Computers) and cascading into a large diff across
  // every Connections-hub screen even though nothing on those tabs changed.
  await page.route('**/api/connections/agents', (route) =>
    route.fulfill({ json: { success: true, data: [] } }),
  );
  // archive#4464-class determinism guard:
  // `CoreUpdateLaunchCheck` (App.tsx, mounted chrome-wide via `LazyBoundary`
  // on every route) fires `useCoreUpdateStatusQuery` on first render, which
  // hits `GET /api/system/core-update` — a server route
  // (system-update-routes.ts) that runs a REAL `git fetch` against this
  // checkout's actual `origin` remote and reports how many commits behind
  // HEAD is. Left unmocked, this is genuinely live: a real network call
  // whose outcome depends on this host's git state and on whatever lands on
  // the real remote between two runs, racing the universal settle wait like
  // every other unmocked global query this suite already guards against
  // (resource-posture, sessions read-model, action-operations,
  // connections/agents above). Measured unmocked, it flips a chrome-wide
  // "Station update
  // available" banner on/off across two consecutive runs of the IDENTICAL
  // build, reflowing everything below it and disagreeing on up to ~34% of
  // pixels on 12 of 37 screens (agent-editor, agents, command-palette-empty,
  // connections-models, developer-telemetry, mobile-agents,
  // motion-reduced-mobile-chat, motion-reduced-schedule-loading, plugins,
  // profile, review, sessions) — not rendering jitter, the dominant source
  // of this suite's non-determinism. Seed a fixed, deterministic "up to
  // date" answer so the banner never appears in the gallery at all.
  await routeCoreUpdateCheck(page, (route) =>
    route.fulfill({
      json: {
        installKind: 'source-checkout',
        applyMethod: 'git-pull',
        currentHash: 'gallery0',
        remoteHash: 'gallery0',
        branch: 'main',
        behind: 0,
        ahead: 0,
        updateAvailable: false,
      },
    }),
  );

  // The screen being captured's diagnostics, set by its attempts' ports and
  // read when its result is recorded.
  let layout: Shot['layout'];
  let rasterDiagnostic: Shot['rasterDiagnostic'];
  let uiAudit: Shot['uiAudit'];
  const screenFault = (
    screen: Screen,
    kind: GalleryFault['kind'],
    attempt: number,
  ) =>
    faults.find(
      (fault) =>
        fault.screen === screen.name &&
        fault.kind === kind &&
        fault.attempts.includes(attempt),
    );
  try {
    // gallery-screen-attempt.ts owns the loop over screens, the run's
    // second-capture budget, the order of the error-surface checks and the
    // retry rule. Every attempt is a fresh navigation on the same instance;
    // `beforeGoto` and `cleanup` run for each.
    await captureScreens(page, selectedScreens, {
      failedRequests,
      screenStarted: (screen) => assets.screen(screen.name),
      screenFinished: (screen) => assets.screenFinished(screen.name),
      ports: (screen, attempt) => {
        const file = `${screen.name}.png`;
        browserErrors.length = 0;
        layout = undefined;
        rasterDiagnostic = undefined;
        uiAudit = undefined;
        let release = () => {};
        const screenshotWritten = new Promise<void>((resolve) => {
          release = resolve;
        });
        faultAttempt = {
          screen: screen.name,
          attempt,
          screenshotWritten,
          release,
        };
        const faulted = chunkFaults.some(
          (fault) => fault.screen === screen.name,
        );
        return {
          capture: async (photo) => {
            if (faulted) await evictFaultedChunks();
            await page.setViewportSize(screen.viewport);
            await resetScreenMedia(page, {
              colorScheme: defaultTheme,
              reducedMotion: screen.reducedMotion ? 'reduce' : 'no-preference',
            });
            if (screen.beforeGoto) {
              await screen.beforeGoto(page);
            }
            // Delivery is live-only. Observe this document's general-event stream
            // before navigation so the POST cannot beat its subscription.
            const notificationStream = [
              'motion-reduced-notification',
              'overlay-toast',
              'overlay-toast-action',
            ].includes(screen.name)
              ? page.waitForResponse(
                  (response) => {
                    const url = new URL(response.url());
                    return (
                      response.status() === 200 &&
                      (url.pathname === '/events' ||
                        (url.pathname === '/api/orchestration/events' &&
                          url.searchParams.get('includeGeneral') === '1'))
                    );
                  },
                  { timeout: 10_000 },
                )
              : null;
            // #1650: the ORDER of everything below lives in
            // `runScreenshotCaptureSequence` so it is a unit a test can execute —
            // a passing gallery run compares pixels and can never report a step
            // having moved to the wrong side of another one. Each step's own
            // reason stays here, next to the mechanic it performs. The web-font
            // settle is the one step that module performs itself, against the page
            // passed here, so the STEP MAP cannot wire in a settle that reads
            // nothing. That the object passed here is the real page is checked by
            // `typecheck:e2e` (the structural assignment on this line) and by
            // reading the diff, like the other six steps.
            await runScreenshotCaptureSequence(page, {
              reachScreen: async () => {
                await gotoAppShell(page, screen.path);
                // Route-only captures must not inherit a drawer opened by an
                // earlier scenario. Surface stress cases opt in through their URL.
                const requestedState = new URL(
                  screen.path,
                  'http://gallery.invalid',
                );
                if (requestedState.searchParams.get('surface') !== 'activity') {
                  const hideActivity = page.getByRole('button', {
                    name: 'Hide Activity',
                    exact: true,
                  });
                  if (await hideActivity.count()) await hideActivity.click();
                }
                if (
                  !screen.keepOpenDock &&
                  requestedState.searchParams.get('dock') !== 'open'
                ) {
                  const collapseChat = page.getByRole('button', {
                    name: 'Collapse chat',
                    exact: true,
                  });
                  if (await collapseChat.count()) await collapseChat.click();
                }
                if (screen.waitFor) {
                  await page.waitForSelector(screen.waitFor, {
                    timeout: 10_000,
                  });
                }
                // Let async panels settle so the shot reflects loaded data.
                if (spacingDirectory()) await settleLayout(page);
                else await page.waitForTimeout(1200);
              },
              assertNoLoadingSkeleton: screen.expectSkeleton
                ? null
                : () => assertNoLoadingSkeleton(page),
              // Called as a method on `screen`, not as a bare extracted function:
              // no declared hook uses `this` today, and this keeps that from being
              // a precondition of the refactor rather than a property of the file.
              afterGoto: screen.afterGoto
                ? async () => {
                    await notificationStream;
                    await screen.afterGoto?.(page);
                  }
                : null,
              // The identity-mismatch tile deliberately overrides the global
              // healthy handshake and waits for its own deterministic blocked
              // state. Every other screen must prove the gallery-wide route has
              // reached the fixed healthy posture before capture rather than
              // racing the opening probe.
              assertConnectionChrome:
                screen.name === 'overlay-connection-banner'
                  ? null
                  : () =>
                      assertGalleryConnectionChrome(
                        page,
                        screen.connectionAccessibleName,
                      ),
              hideVolatileChrome: () => hideVolatileChrome(page),
              screenshot: async () => {
                if (screenFault(screen, 'fail-step', attempt))
                  throw new Error(
                    'Gallery fault injection: an ordinary capture-step failure (fail-step).',
                  );
                await assertGalleryBrandMarks(page);
                if (screen.name === 'settings-info-tip') {
                  layout = await page.evaluate(() => {
                    const main =
                      document.querySelector<HTMLElement>('.app__main');
                    if (!main)
                      throw new Error('Gallery app main column is missing');
                    return {
                      appMainScrollTop: main.scrollTop,
                      appMainScrollHeight: main.scrollHeight,
                      appMainClientHeight: main.clientHeight,
                      documentScrollY: window.scrollY,
                    };
                  });
                }
                if (
                  screen.name !== 'settings-info-tip' &&
                  !screen.name.startsWith('project-long-name-hover-')
                ) {
                  await page.mouse.move(0, 0);
                }
                if (screen.captureTheme) {
                  await page.evaluate(
                    (theme) =>
                      document.documentElement.setAttribute(
                        'data-theme',
                        theme,
                      ),
                    screen.captureTheme,
                  );
                  await expect(page.locator('html')).toHaveAttribute(
                    'data-theme',
                    screen.captureTheme,
                  );
                }
                if (screen.expectedTheme) {
                  await expect(page.locator('html')).toHaveAttribute(
                    'data-theme',
                    screen.expectedTheme,
                  );
                }
                await assertScreenTheme(page, screen.name, defaultTheme);
                await photo();
                if (screen.name === 'overlay-dock-project-mismatch') {
                  const before = await statusRasterState(page);
                  const retiredCount = await page
                    .getByRole('button', {
                      name: 'Status unavailable — resync this conversation',
                      exact: true,
                    })
                    .locator('..')
                    .evaluate((host) => {
                      const finished = host
                        .getAnimations({ subtree: true })
                        .filter((animation) => {
                          const timing = animation.effect?.getComputedTiming();
                          return (
                            animation.playState === 'finished' &&
                            timing?.iterations !== Infinity &&
                            (timing?.fill === 'both' ||
                              timing?.fill === 'forwards')
                          );
                        });
                      for (const animation of finished) animation.cancel();
                      return finished.length;
                    });
                  await page.evaluate(
                    () =>
                      new Promise<void>((resolveFrame) =>
                        requestAnimationFrame(() =>
                          requestAnimationFrame(() => resolveFrame()),
                        ),
                      ),
                  );
                  const after = await statusRasterState(page);
                  const diagnosticFile = `${GALLERY_DIAGNOSTICS}/${screen.name}.retired-effects-diagnostic.png`;
                  await page.screenshot({
                    path: join(GALLERY_DIR, diagnosticFile),
                    fullPage: true,
                    animations: 'disabled',
                  });
                  rasterDiagnostic = {
                    before,
                    after,
                    retiredCount,
                    file: diagnosticFile,
                    sha256: createHash('sha256')
                      .update(readFileSync(join(GALLERY_DIR, diagnosticFile)))
                      .digest('hex'),
                  };
                }
              },
            });
          },
          readSurfaces: async () =>
            (await page.evaluate(
              READ_APP_ERROR_SURFACES,
            )) as AppErrorSurfaceCounts,
          screenshot: async () => {
            await page.screenshot({
              path: join(GALLERY_DIR, file),
              fullPage: true,
              // archive#4464: freeze CSS animations/transitions at their end
              // state instead of racing them — `reducedMotion` above only sets
              // the OS media-query preference, it does not itself stop an
              // in-flight transition from being mid-frame at capture time.
              animations: 'disabled',
            });
            faultAttempt?.release();
            const move = screenFault(screen, 'move-after-photo', attempt);
            if (move && move.kind === 'move-after-photo')
              await page.evaluate((delayMs) => {
                setTimeout(() => {
                  const block = document.createElement('div');
                  block.style.height = '80px';
                  document.querySelector('.app')?.before(block);
                }, delayMs);
              }, move.delayMs);
          },
          readControls: () => readVisibleControls(page),
          // Audit the photographed state, before any post-shot interaction.
          audit: async () => {
            if (spacingDirectory()) {
              await measureSpacing(page, screen.name);
              uiAudit = { error: 'not run: measuring spacing' };
              return uiAudit;
            }
            try {
              uiAudit = await auditGalleryScreen(page, screen.name);
            } catch (error) {
              uiAudit = {
                error: error instanceof Error ? error.message : String(error),
              };
            }
            return uiAudit;
          },
          // Capture whatever rendered so the broken state is still inspectable.
          fallbackScreenshot: async () => {
            await hideVolatileChrome(page);
            await page.screenshot({
              path: join(GALLERY_DIR, file),
              animations: 'disabled',
            });
          },
          leavePage: () => leaveForEmptyPage(page, origin),
          cleanup: async () => {
            faultAttempt?.release();
            faultAttempt = null;
            await cleanUp(screen.name, async () => {
              try {
                await screen.cleanup?.();
              } finally {
                if (faulted) await evictFaultedChunks();
              }
              if (screenFault(screen, 'fail-cleanup', attempt))
                throw new Error(
                  'Gallery fault injection: the screen cleanup threw (fail-cleanup).',
                );
            });
          },
          now: () => performance.now(),
          wait: (ms) => page.waitForTimeout(ms),
          settleWindowMs,
          evidence: () => {
            const { records, omitted } = failedRequests.snapshot();
            return {
              failedRequests: records,
              omitted,
              lostOwnFiles: failedRequests.lostOwnFiles(),
              consoleErrors: [...browserErrors],
            };
          },
        };
      },
      keepFirstImage: (screen) => {
        try {
          mkdirSync(join(GALLERY_DIR, 'transients'), { recursive: true });
          const kept = `transients/${screen.name}.attempt-1.png`;
          copyFileSync(
            join(GALLERY_DIR, `${screen.name}.png`),
            join(GALLERY_DIR, kept),
          );
          return kept;
        } catch {
          return null;
        }
      },
      log: (line) => process.stdout.write(`${line}\n`),
      screenCaptured: (screen, result) => {
        const file = `${screen.name}.png`;
        if (result.record) secondCaptures.push(result.record);
        if (result.lostFiles) lostFileCaptures.push(result.lostFiles);
        const { final } = result;
        const shot: Shot = final.ok
          ? {
              screen,
              file,
              ok: true,
              browserErrors: browserErrors.length
                ? [...browserErrors]
                : undefined,
              controls: final.atPhoto.map(({ label, disabled }) => ({
                label,
                disabled,
              })),
              layout,
              rasterDiagnostic,
              uiAudit: withLostFiles(final.audit, result),
              controlsAfterPhoto: final.controlsAfterPhoto,
              controlMovement: final.controlMovement,
              sha256: createHash('sha256')
                .update(readFileSync(join(GALLERY_DIR, file)))
                .digest('hex'),
            }
          : {
              screen,
              file,
              // An app error surface leads with its identity, not the layout
              // findings of its error row (#5028).
              ...failedScreenFields(result, browserErrors),
            };
        shot.attempts = result.attempts;
        shots.push(shot);
      },
    });
  } finally {
    stopObserving();
    try {
      const network = await assets.finish();
      const checkoutEnd = readGalleryCheckout();
      const lifecycle = process.env.STATION_E2E_OUTPUT_DIR
        ? readGalleryLifecycle(
            join(
              dirname(process.env.STATION_E2E_OUTPUT_DIR),
              'lifecycle.ndjson',
            ),
          )
        : { incomplete: true, events: [] };
      const result = retainGalleryAssetDiagnostics(
        join(GALLERY_DIR, GALLERY_DIAGNOSTICS),
        network,
        emittedBefore,
        process.env.STATION_E2E_UI_DIR
          ? inventoryGalleryAssets(process.env.STATION_E2E_UI_DIR)
          : null,
        {
          complete:
            checkoutStart.complete &&
            checkoutEnd.complete &&
            checkoutStart.sha === checkoutEnd.sha &&
            checkoutStart.tree === checkoutEnd.tree &&
            !lifecycle.incomplete,
          checkoutStart,
          checkoutEnd,
          workflowEventSha: /^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA ?? '')
            ? process.env.GITHUB_SHA
            : null,
          selectedScreens: selectedScreens.map((screen) => screen.name),
          nodeVersion: process.version,
          lifecycle,
          uiProcessLifecycle: 'UNKNOWN',
        },
      );
      assetDiagnosticsRetention = result.retention;
      assetDiagnosticsBudget = result;
    } catch {
      assetDiagnosticsRetention = 'INCOMPLETE';
      console.error(
        'Gallery asset diagnostics incomplete: metadata retention failed.',
      );
    }
    // Written in a finally so an abort mid-loop still (best-effort — a hard
    // worker kill can outrun it) leaves the partial gallery and capture.json
    // behind: losing every screen's evidence because one screen was slow
    // inverts what this suite is for. Both artifacts carry the expected
    // total, so a partial run reads as "12/29", never as a complete "12/12".
    writeFileSync(
      join(GALLERY_DIR, 'index.html'),
      renderIndex(shots, capturedAt),
    );
    writeFileSync(
      join(GALLERY_DIR, 'capture.json'),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          runId: process.env.STATION_E2E_RUN_ID ?? null,
          capturedAt,
          assetDiagnosticsRetention,
          assetDiagnosticsBudget,
          expected: SCREENS.length,
          // `null` marks a full run over every declared SCREENS entry; a
          // requested-name array marks a targeted run so downstream tooling
          // (scripts/screenshot-diff.mjs) can never mistake a partial
          // gallery for full coverage.
          selection: requestedScreens,
          // Every screen whose first attempt ended on an app error surface,
          // and how its single second capture went; `second: "passed"` is a
          // transient. Counted, never hidden.
          secondCaptures,
          // Every screen that came up without one of Station's own files, and
          // whether a second capture got them all. Counted, never hidden.
          lostFileCaptures,
          // Only when an investigation widened the control record's window.
          ...(settleWindowMs > 0 ? { settleWindowMs } : {}),
          faultInjection:
            faults.length > 0 ? { faults, fired: faultsFired } : null,
          screens: shots.map(
            ({
              file,
              ok,
              screen,
              error,
              browserErrors,
              sha256,
              controls,
              layout,
              rasterDiagnostic,
              uiAudit,
              attempts,
              appError,
              lostFiles,
              controlsAfterPhoto,
              controlMovement,
            }) => ({
              file,
              ok,
              name: screen.name,
              viewport: screen.viewport,
              error: error ?? null,
              browserErrors,
              sha256,
              controls,
              layout,
              rasterDiagnostic,
              uiAudit,
              attempts: attempts ?? 1,
              appError,
              lostFiles,
              controlsAfterPhoto,
              controlMovement,
            }),
          ),
        },
        null,
        2,
      )}\n`,
    );
    for (const line of formatControlChangeTable(
      shots.map(({ screen, controlsAfterPhoto, controlMovement }) => ({
        name: screen.name,
        controlsAfterPhoto,
        controlMovement,
      })),
      settleWindowMs,
    ))
      console.log(line);
    const appErrors = appErrorSummary(secondCaptures, lostFileCaptures);
    if (appErrors) console.log(appErrors);
  }

  requireEveryScreen(shots, selectedScreens.length, (line) =>
    console.log(line),
  );
  const projectHashes = new Map(
    shots
      .filter((shot) => shot.ok && shot.screen.name.startsWith('project-'))
      .map((shot) => [shot.screen.name, shot.sha256]),
  );
  const assertDistinctFrames = (first: string, second: string) => {
    const firstHash = projectHashes.get(first);
    const secondHash = projectHashes.get(second);
    if (firstHash && secondHash) {
      expect(
        firstHash,
        `${first} and ${second} show different states`,
      ).not.toBe(secondHash);
    }
  };
  for (const name of projectHashes.keys()) {
    if (/-light-(desktop|mobile)$/.test(name)) {
      assertDistinctFrames(
        name,
        name.replace(/-light-(desktop|mobile)$/, '-dark-$1'),
      );
    }
  }
  for (const theme of ['light', 'dark']) {
    assertDistinctFrames(
      `project-no-changes-${theme}-mobile`,
      `project-overview-groups-${theme}-mobile`,
    );
    for (const size of ['desktop', 'mobile']) {
      assertDistinctFrames(
        `project-legacy-coding-${theme}-${size}`,
        `project-legacy-coding-dock-${theme}-${size}`,
      );
      assertDistinctFrames(
        `project-legacy-review-${theme}-${size}`,
        `project-legacy-review-pending-${theme}-${size}`,
      );
    }
  }
  if (
    selectedScreens.some(
      (screen) => screen.name === 'overlay-dock-project-mismatch',
    )
  ) {
    const diagnostic = shots.find(
      (shot) => shot.screen.name === 'overlay-dock-project-mismatch',
    )?.rasterDiagnostic;
    expect(
      diagnostic,
      'settled status motion should be observed',
    ).toBeDefined();
    expect(
      diagnostic?.retiredCount,
      'completed status entry/morph effects must release their fill',
    ).toBe(0);
    const body = diagnostic?.before.ancestors.find(
      (ancestor) => ancestor.className === 'chat-status-pill__body',
    );
    expect(body?.transform).toBe('none');
    expect(body?.opacity).toBe('1');
  }
});

test('Factory rehearsal can start a fresh capture after stopping before navigation', async ({
  page,
}) => {
  const name = 'factory-rehearsal-off-dark-desktop';
  const screen = factoryRehearsalScreens().find((entry) => entry.name === name);
  if (!screen?.beforeGoto || !screen.cleanup)
    throw new Error(`Missing rehearsal fixture for ${name}`);
  const request = createAuthenticatedE2ERequest(page.request);
  const slugs = new Set<string>();
  const directories = new Set<string>();
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await screen.beforeGoto(page);
      const [projectPath] = screen.path.split('/edit?');
      const response = await request.get(
        `${resolveE2EApiBase()}/api${projectPath}`,
      );
      expect(response.ok()).toBe(true);
      const { slug, workingDirectory } = (await response.json()).data;
      expect(screen.path).toBe(
        `/projects/${slug}/edit?section=open-factory-runs`,
      );
      slugs.add(slug);
      expect(workingDirectory).toBeTruthy();
      directories.add(workingDirectory);
      const committed = execFileSyncBounded(
        'git',
        ['ls-tree', '-r', '--name-only', 'HEAD'],
        { cwd: workingDirectory, encoding: 'utf8', timeout: 10_000 },
      );
      expect(committed.trim().split(/\r?\n/)).toEqual([
        'factory.yaml',
        'workers/foreman/worker.md',
      ]);
    } finally {
      await screen.cleanup();
    }
  }
  expect(slugs.size).toBe(2);
  expect(directories.size).toBe(2);
  for (const directory of directories)
    expect(existsSync(directory)).toBe(false);
});
