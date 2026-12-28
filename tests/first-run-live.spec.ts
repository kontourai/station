import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import type { Server } from 'node:http';
import { loadavg } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/authenticated-request';
import { monitorBrowserHealth } from './helpers/browser-health';
import { assertFirstRunEngineChoice } from './helpers/first-run-engine-choice';
import { LAZY_CHUNK_ALLOWANCE_MS } from './helpers/lazy-chunk-allowance';
import { waitForLazySurface } from './helpers/lazy-surface-readiness';
import { waitForLocalUiAccessReadiness } from './helpers/local-ui-access-readiness';
import {
  closeFixtureServer,
  startOllamaFixture,
} from './helpers/ollama-fixture';
import {
  FULL_SCREEN_ERROR_SELECTOR,
  fullScreenLoaderLabel,
  LAZY_BOUNDARY_ERROR_SELECTOR,
  PROJECT_LAYOUT_READINESS_TIMEOUT_MS,
  ROUTE_PENDING_STATUS_NAME,
  SETTLED_ERROR_STATE_SELECTOR,
  waitForRouteViewTarget,
} from './helpers/route-view-readiness';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRevision = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: REPO_ROOT,
  encoding: 'utf8',
  windowsHide: true,
}).trim();
const trackedFilesDirty = !!execFileSync(
  'git',
  ['status', '--porcelain', '-uno'],
  {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
  },
).trim();

const MODEL = 'station-dogfood:latest';
const REPLY = 'First live Station chat works on mobile.';

// Preserve the existing ceilings until repeated measurements cover the slow hosts.
const FIRST_HOME_TIMEOUT_MS = 20_000;
const UNCONFIGURED_COMPOSER_TIMEOUT_MS = 20_000;
const STATION_AGENT_PICKER_TIMEOUT_MS = 20_000;

async function readBrowserTiming<T>(
  page: Page,
  stage: 'start' | 'end',
  read: () => Promise<T>,
) {
  try {
    return { state: 'observed' as const, value: await read() };
  } catch (error) {
    return {
      state: 'unavailable' as const,
      stage,
      failure: page.isClosed()
        ? 'page-closed'
        : error instanceof Error && error.name === 'TimeoutError'
          ? 'timeout'
          : 'evaluation-error',
    };
  }
}

async function recordSurfaceTiming(
  page: Page,
  name: string,
  observe: () => Promise<void>,
): Promise<void> {
  const start = await readBrowserTiming(page, 'start', () =>
    page.evaluate(() => ({
      timeOrigin: performance.timeOrigin,
      at: performance.now(),
    })),
  );
  const wallStart = performance.now();
  const startLoad = loadavg()[0];
  let settled = false;
  try {
    await observe();
    settled = true;
  } finally {
    const elapsedMs = performance.now() - wallStart;
    const browser =
      start.state === 'observed'
        ? await readBrowserTiming(page, 'end', () =>
            page.evaluate((start) => {
              const sameDocument = performance.timeOrigin === start.timeOrigin;
              const at = sameDocument ? start.at : 0;
              const resources = (
                performance.getEntriesByType(
                  'resource',
                ) as PerformanceResourceTiming[]
              ).flatMap((entry) => {
                const url = new URL(entry.name);
                return url.origin === location.origin &&
                  url.pathname.endsWith('.js')
                  ? [
                      {
                        asset: url.pathname,
                        startMs: entry.startTime - at,
                        durationMs: entry.duration,
                        responseEndMs: entry.responseEnd - at,
                        transferBytes: entry.transferSize,
                      },
                    ]
                  : [];
              });
              return {
                documentChanged: !sameDocument,
                elapsedMs: performance.now() - at,
                resources,
              };
            }, start.value),
          )
        : start;
    const timing = {
      surface: name,
      sourceRevision,
      trackedFilesDirty,
      settled,
      elapsedMs,
      hostLoadOneMinuteStart: startLoad,
      hostLoadOneMinuteEnd: loadavg()[0],
      browser,
    };
    // The suite runner removes successful Playwright reports. Keep a compact
    // sample in its log, with the full observation attached when retained.
    const observed = browser.state === 'observed' ? browser.value : undefined;
    console.log(
      '[first-run-surface-timing]',
      JSON.stringify({
        ...timing,
        browser: observed
          ? {
              state: 'observed',
              ...observed,
              freshScriptCount: observed.resources.filter(
                (resource) => resource.startMs >= 0,
              ).length,
              resources: observed.resources.filter((resource) =>
                /CustomizeSectionFrame|ProviderSettings|ChatDockMobileOverflowSheet|MobileTaskSwitcher|ChatDockInbox|AgentPicker/.test(
                  resource.asset,
                ),
              ),
            }
          : browser,
      }),
    );
    await test
      .info()
      .attach(`first-run-${name}-timing`, {
        body: JSON.stringify(timing),
        contentType: 'application/json',
      })
      .catch(() => {
        // The log retains the receipt even when the reporter cannot attach it.
        // An attachment error must not replace the interaction's assertion.
        console.log('[first-run-surface-timing-attachment-unavailable]', name);
      });
  }
}

/**
 * How long the streamed reply may take to appear.
 *
 * AN UNDEFENDED SAMPLE, and named so that the next reader knows it. It has been
 * 30 s since this spec was written and no record says why; deriving it properly
 * means bounding a real provider round trip through the runtime, which is its own
 * piece of work rather than a side effect of #1642. It is carried forward
 * unchanged here, labelled, instead of being quietly reused as if it were
 * evidence. #1697 says what would derive it — a label with no route to evidence
 * eventually reads as settled rather than unexamined, which is why it has one.
 *
 * Note that it now governs a PAIR: the poll below is derived as a relation to it,
 * so their combined worst case is twice this number.
 */
const STREAMED_REPLY_TIMEOUT_MS = 30_000;

/**
 * How long the Ollama fixture may take to record the outbound chat request.
 *
 * DERIVED AS A RELATION, which is the only honest derivation available: this
 * observes a Node-side array in the fixture, not the page, and nothing in the
 * interface derives "the outbound provider request has been received" — so there
 * is no state to wait on and no measurement to cite. What IS certain is the
 * ordering: the streamed reply cannot render before the request that produces it
 * has been received, so this wait can be given exactly the budget of the step it
 * precedes. It was running on the runner's implicit 5 s expect default, inside a
 * journey whose very next assertion is allowed 30 s — so a provider that answered
 * at 6 s failed here and was reported as "expected 1, received 0", which reads
 * like the request was never made.
 *
 * It DOES cost wall-clock, and an earlier version of this comment wrongly claimed
 * otherwise. The ordering means this wait resolves before the reply's own budget
 * starts, but the pair's worst case moves from 5 + 30 to 30 + 30 — a slow request
 * followed by a slow render is now 60 s rather than 35 s. `test.setTimeout` covers
 * that with room, and the alternative was failing correct runs, but "extends the
 * journey's reach by not a millisecond" was false and is the kind of claim this
 * branch exists to stop making.
 *
 * It hides nothing: a duplicate request is not this wait's to catch — it stops at
 * one — and `expect(chatRequests).toHaveLength(1)` after the reply is what holds
 * that line.
 */
const CHAT_REQUEST_RECORDED_TIMEOUT_MS = STREAMED_REPLY_TIMEOUT_MS;

test.use({ actionTimeout: 15_000 });

test.beforeEach(async ({ page }) => {
  // The startup resource graph can fill Chromium's default buffer before
  // these interactions run. Keep the entries on both sides of each wait.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(1500));
});

// archive#1628: a short, dedicated desktop check that a fresh temp-home server
// boots to Home's zero-project empty state with no dead end. This suite's
// server discovers no engine and has no provider (`STATION_E2E_FIRST_RUN`), so
// that state is Phase 2's engine choice (`first-run-05`): the cards come first
// and the composer waits below them, with Start off and its reason beside it — deliberately
// not a full chat round-trip (no ollama fixture) so the 'first-run' bucket's
// weight budget is not meaningfully increased. Declared BEFORE the mobile
// test below: both tests share one real temp-home server for the whole
// file/bucket (see run-e2e-suite.mjs), and the mobile test durably
// configures a real Ollama provider partway through its own journey — this
// test must observe the still-pristine zero-provider/zero-project boot
// state, which only holds before that mutation happens.
test('desktop first run boots to a coherent zero-project Home view', async ({
  baseURL,
  page,
  authenticatedRequest,
}) => {
  const browserHealth = await monitorBrowserHealth(page);
  const unexpectedRejections: string[] = [];
  page.on('response', (response) => {
    const status = response.status();
    if (status < 400 || status >= 500) return;
    const method = response.request().method();
    const { pathname } = new URL(response.url());
    // The paired browser lacks orchestration:operate on cross-host SSH inventory.
    if (
      status === 403 &&
      method === 'GET' &&
      pathname === '/api/environments/ssh/sessions'
    )
      return;
    unexpectedRejections.push(`${method} ${pathname}: ${status}`);
  });

  if (!baseURL) throw new Error('First-run suite requires a UI base URL');

  await recordSurfaceTiming(page, 'desktop-first-home', async () => {
    await page.goto(baseURL);
    await assertFirstRunEngineChoice(page, { timeout: FIRST_HOME_TIMEOUT_MS });
  });
  const initialProjects = (await (
    await authenticatedRequest.get('/api/projects')
  ).json()) as { success: boolean; data: unknown[] };
  expect(initialProjects.data).toEqual([]);

  // Home is the whole first run: no wizard, launcher, setup card, tour or
  // dialog, and nothing on it writes the home's first-run record.
  const expectPlainFirstHome = async () => {
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('setup-launcher')).toHaveCount(0);
    await expect(page.getByTestId('first-run-home-card')).toHaveCount(0);
    await expect(page.getByTestId('first-run-coachmark')).toHaveCount(0);
    await expect(page.getByTestId('home-found-engines')).toBeVisible();
    await expect(page.getByText('Choose your AI')).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe('/');
  };
  await expectPlainFirstHome();
  const firstRun = async () =>
    (
      (await (await authenticatedRequest.get('/config/app')).json()) as {
        data?: { firstRun?: { status?: string } };
      }
    ).data?.firstRun?.status;
  const recorded = await firstRun();

  await page.reload();
  await assertFirstRunEngineChoice(page, { timeout: FIRST_HOME_TIMEOUT_MS });
  await expectPlainFirstHome();
  expect(await firstRun()).toBe(recorded);
  // Deferring nothing keeps both telemetry disclosure surfaces as they were.
  await expect(
    page.getByTestId('usage-telemetry-disclosure-modal'),
  ).toHaveCount(0);

  // No engine yet does not lock the page: a goal can still be typed, Start
  // stays off with its reason beside it, and the way out is one click away.
  const goal = page.getByRole('textbox', { name: 'What would you like done?' });
  await expect(goal).toBeVisible();
  await expect(goal).toBeEditable();
  const startAgent = page
    .getByRole('form', { name: 'Start work' })
    .getByRole('button', { name: 'Start', exact: true });
  await expect(startAgent).toBeDisabled();
  await goal.fill('Help me get started');
  await expect(goal).toHaveValue('Help me get started');
  await expect(startAgent).toBeDisabled();
  await expect(
    page
      .getByRole('form', { name: 'Start work' })
      .getByText('Choose an engine above to start'),
  ).toBeVisible();
  await expect(
    page
      .getByTestId('home-engine-choice')
      .getByRole('button', { name: 'Connect a provider', exact: true }),
  ).toBeEnabled();

  await expect(page.getByText(/^Error:/)).toHaveCount(0);
  browserHealth.assertHealthy();
  expect(unexpectedRejections).toEqual([]);
});

test('phone first run recovers from no provider to a real streamed reply', async ({
  baseURL,
  page,
  authenticatedRequest,
}, testInfo) => {
  // Measured, not guessed (#1617). On a host under sibling load this journey
  // spent 62.3 s reaching its last step — the streamed reply — with that step's
  // own 30 s budget still ahead, so 90 s could not cover a slow reply even
  // before the two waits below were widened to this file's 20 s (readiness
  // +10 s, the chat dock +15 s). 62 + 30 + 25 ≈ 117 s, rounded up.
  //
  // That arithmetic was derived when the readiness wait's own budget was 20 s, so
  // every later move of that budget is a term added to it. Carried forward as
  // arithmetic rather than as a new number, because the next person to move a step
  // budget has to recompute this and cannot do that from a total:
  //
  //   117 s  measured path (62.3) + last step's own budget (30) + the widening of
  //          this file's two waits to 20 s (readiness +10, chat dock +15)
  //   +13.4  readiness 20 -> 33.4 s (#1639: the gate got a bounded retry, so its
  //          worst case became a full ladder, the reload, and one more answer)
  //   +19.6  readiness 33.4 -> 53.0 s (#1661: each identity read now has the
  //          gate's own deadline instead of the proxy's 30 s, and the budget
  //          derives from those deadlines rather than scaling one 6.6 s sample)
  //   = 150 s of estimate, under a 170 s ceiling: 20 s of margin.
  //
  // ALL of the growth is the readiness step; no other step's budget has moved
  // since the 117 s figure was measured. The ceiling rose from 150 s for the last
  // term alone, and what that restores is the ABSOLUTE margin, not the fraction:
  // 19.6 s (13.1%) before, 20.0 s (11.8%) after. It buys back the seconds that
  // change consumes; it does not buy headroom.
  //
  // TWO INDEPENDENT INPUTS DECIDE THIS NUMBER, and recomputing from either one
  // alone lands somewhere else — worth saying because they arrived in the same
  // week from opposite directions and were resolved together here. #1642 settled
  // the SHAPE (the two paragraphs below): this is sized against the measured path,
  // not against the sum of declared budgets. #1661 moved one TERM: the readiness
  // step's own budget, the +19.6 above. Take the shape without the term and 150 s
  // still looks sufficient; take the term without the shape and a 330 s budget sum
  // reads as an argument for something far larger than 170 s. The ladder above is
  // what the two produce together, and neither half is redundant.
  //
  // This covers the measured path plus its last step. It is NOT a bound on the
  // sum of the steps: their declared budgets now total over 330 s (#1642 gave
  // four sites derived budgets and added waits on the layout gate this journey
  // passes through twice), so a run where several of them each spend theirs still
  // ends here. What it buys is that the ordinary slow-host failure arrives as the
  // failing assertion's own sentence rather than as a test timeout, which names
  // nothing. No individual budget is relaxed by this.
  //
  // Why the growing sum does not argue for a bigger number: those budgets are
  // spent only by a host that is genuinely still working, and after #1642 every
  // way the surfaces behind them FAIL is reported the moment it renders rather
  // than at the end of an allowance. A run that spends several of them in full is
  // a host in trouble, and the measured path — 62.3 s to the last step — is what
  // this timeout is sized against.
  //
  // Raising it to 170 s costs the same 20 s on a genuinely hung journey and
  // nothing else — and it cannot delay a real failure report, because the
  // readiness wait throws ITS own sentence when its own 53 s budget expires. That
  // wait is NOT the first step (server setup and navigation precede it), so the
  // slack between its sentence and this ceiling is whatever the journey has
  // already spent by then, not the difference between the two numbers.
  test.setTimeout(170_000);

  let ollamaServer: Server | null = null;
  const chatRequests: unknown[] = [];

  try {
    if (!baseURL) throw new Error('First-run suite requires a UI base URL');

    const ollama = await startOllamaFixture(
      MODEL,
      (body) => chatRequests.push(body),
      REPLY,
    );
    ollamaServer = ollama.server;

    await page.setViewportSize({ width: 390, height: 844 });
    const journeyStart = performance.now();
    await recordSurfaceTiming(page, 'phone-first-home', async () => {
      await page.goto(baseURL);
      await assertFirstRunEngineChoice(page, {
        timeout: FIRST_HOME_TIMEOUT_MS,
      });
    });
    const initialStatus = (await (
      await authenticatedRequest.get('/api/system/status')
    ).json()) as { providers?: { configuredChatReady?: boolean } };
    expect(initialStatus.providers?.configuredChatReady).toBe(false);
    // archive#1628: a fresh temp-home server must not have seeded a phantom
    // `Default` project — the direct proof that runStartupMigrations did
    // not create anything, at the E2E layer rather than just the unit layer.
    const initialProjects = (await (
      await authenticatedRequest.get('/api/projects')
    ).json()) as { success: boolean; data: unknown[] };
    expect(initialProjects.data).toEqual([]);
    // First-run Home offers no "Add a project" while the engine choice is open
    // (the helper above asserts it is absent), so this journey opens New
    // Project at its own route, as the sidebar's New Project does.
    await page.goto(`${baseURL}/projects/new`);
    await waitForLocalUiAccessReadiness(page);
    await expect(
      page.getByRole('heading', { name: 'New Project' }),
    ).toBeVisible();
    await page.getByRole('radio', { name: /^A folder/ }).check();
    const projectFolder = testInfo.outputPath('project-workspace');
    mkdirSync(projectFolder, { recursive: true, mode: 0o700 });
    execFileSync('git', ['init', '--initial-branch=main', projectFolder], {
      stdio: 'ignore',
      windowsHide: true,
    });
    await page
      .locator('input[placeholder="~/code/my-project"]')
      .fill(projectFolder);
    await page.locator('#new-project-name').fill('Mobile Dogfood');
    await page
      .getByRole('button', { name: 'Create project', exact: true })
      .click();
    // New Project makes the project and opens its Overview; it chooses no
    // layout. This journey works in the Coding layout, so it adds that the
    // way Add layout does.
    await expect(page).toHaveURL(/\/projects\/mobile-dogfood$/);
    const applied = await page.evaluate(async () => {
      const response = await fetch(
        '/api/projects/mobile-dogfood/layouts/apply',
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ layoutId: 'builtin:coding' }),
        },
      );
      return response.status;
    });
    expect(applied).toBeLessThan(300);

    await page.evaluate(() => {
      sessionStorage.setItem(
        'activeChats',
        JSON.stringify([
          {
            sessionId: 'first-run-empty',
            agentSlug: 'station',
            projectSlug: 'mobile-dogfood',
            projectName: 'Mobile Dogfood',
          },
        ]),
      );
    });
    await page.goto(
      `${baseURL}/projects/mobile-dogfood/layouts/coding?dock=open&chat=first-run-empty`,
    );
    await waitForLocalUiAccessReadiness(page);

    // Chat remains the independent dock beside the Workspace Pane host. The
    // route opens the named session directly; no workspace tab owns it.
    const chatDock = page.getByRole('region', { name: 'Chat dock' });
    // #1642: wait on the LAYOUT, which is what decides whether this region
    // exists at all — `showAmbientChatDock` gates `RegionShells` on the layout
    // query, and `LayoutView` renders its own loader over the same fact. #1644
    // gave this site 20 s because that was the number the rest of the file used;
    // the captured failure it was fixing showed the layout loader still up
    // ("Compiling the good vibes…", `FullScreenLoader label="layout"`), so the
    // budget was right about the symptom and silent about the cause. Watching
    // the view's settled screens means a layout that 404s, errors, or resolves
    // to something unrenderable is reported by its own words at once, and the
    // budget below bounds only a layout read still in flight.
    await waitForRouteViewTarget(
      {
        viewName: 'The Coding layout view',
        target: chatDock,
        failures: [
          // "Couldn't load layout", with its own Retry.
          page.locator(FULL_SCREEN_ERROR_SELECTOR),
          // "Layout not found", and the settled-but-unrenderable state beside it.
          page.locator(SETTLED_ERROR_STATE_SELECTOR),
        ],
        pending: [fullScreenLoaderLabel(page, 'layout')],
      },
      PROJECT_LAYOUT_READINESS_TIMEOUT_MS,
    );
    const emptyState = chatDock.getByTestId('chat-empty-state-unconfigured');
    await recordSurfaceTiming(page, 'unconfigured-composer', async () => {
      await expect(emptyState).toBeVisible({
        timeout: UNCONFIGURED_COMPOSER_TIMEOUT_MS,
      });
    });
    await expect(page.getByText(/^Error:/)).toHaveCount(0);
    // Recovery stays where it is relevant, and nothing covers the workspace.
    await expect(page.getByTestId('setup-launcher')).toHaveCount(0);
    // archive#3733 gave every Connections section ONE add action, named for what it
    // adds; the picker it opens is a route now, not a dialog (archive#3877 —
    // same structural staleness, a different shipped change).
    //
    // #1642: this is the site with real evidence, and the evidence says it was
    // never a missing control. Three independently retained failure captures show
    // the same page — `heading "Connections"` beside `status "Loading view"` — for
    // the whole 15 s action timeout, twice with the shell header reading "Can't
    // connect". The view had not mounted. The route needs TWO lazy chunks under
    // one Suspense boundary (`CustomizeSectionFrame` and `ProviderSettingsView`,
    // both in `AppViewContent`), so a slow second chunk withholds the first one's
    // action too — and the URL and the "Connections" heading both settle OUTSIDE
    // that boundary, which is why every signal this step had was already green.
    //
    // The phone moves this page action out of the desktop header's slot.
    // The exact button name identifies the real action in either placement.
    const addModelConnection = page.getByRole('button', {
      name: 'Add provider',
      exact: true,
    });
    await recordSurfaceTiming(page, 'connections-models', async () => {
      await emptyState.getByRole('button', { name: 'Open Providers' }).click();
      await expect(page).toHaveURL(/\/customize\/providers(?:\?|$)/);

      await waitForRouteViewTarget(
        {
          viewName: 'The Connections → Models view',
          target: addModelConnection,
          failures: [
            // `RouteViewBoundary`'s three settled failures — a rejected chunk, a
            // refused read, a broken view — all render `ErrorState`.
            page.locator(SETTLED_ERROR_STATE_SELECTOR),
            // A code-split surface failing INSIDE the mounted view is a different
            // finding from the route failing, and says so.
            page.locator(LAZY_BOUNDARY_ERROR_SELECTOR),
          ],
          pending: [
            page.getByRole('status', { name: ROUTE_PENDING_STATUS_NAME }),
          ],
        },
        LAZY_CHUNK_ALLOWANCE_MS,
      );
    });
    await addModelConnection.click();
    await expect(page).toHaveURL(/\/customize\/providers\/new(?:\?|$)/);
    // The catalogue's Ollama row opens at its address; the check reaches the
    // fixture Ollama before anything is saved, then the saved provider answers
    // its own check.
    await page
      .getByRole('region', { name: 'Run your own' })
      .getByRole('button', { name: 'Ollama', exact: true })
      .click();
    await page
      .getByRole('textbox', { name: 'Address', exact: true })
      .fill(ollama.origin);
    await page.getByRole('button', { name: 'Advanced' }).click();
    await page.getByLabel('Name').fill('First Run Ollama');
    await page.getByRole('button', { name: 'Check and add' }).click();
    await expect(page.getByText(/Connected\. First Run Ollama/)).toBeVisible();
    await page.getByRole('button', { name: 'Open provider page' }).click();
    await expect(page).toHaveURL(/\/customize\/providers\/[^/?]+(?:\?|$)/);
    await page.getByRole('button', { name: 'Retry check' }).click();
    await expect(
      page.getByText('Ready', { exact: true }).first(),
    ).toBeVisible();

    await expect
      .poll(async () => {
        const response = await authenticatedRequest.get('/api/system/status');
        const status = (await response.json()) as {
          providers?: { configuredChatReady?: boolean };
        };
        return status.providers?.configuredChatReady;
      })
      .toBe(true);

    await page.goto(
      `${baseURL}/projects/mobile-dogfood/layouts/coding?dock=open`,
    );
    // #1642: this goto re-mounts the dock, so it passes through the same layout
    // gate as the first one and gets the same wait. Waiting for the region before
    // the header control inside it also puts the two in the order they can
    // actually arrive — a control cannot appear before the region hosting it.
    //
    // This is the ONE bound this change lowers, and deliberately: the trigger
    // below carried 20 s, which was really covering the layout resolution that
    // now has its own wait above. Once the region is up the mobile header renders
    // with it — `isMobile` is a synchronous `matchMedia` read, and no query sits
    // between them — so what is left for the trigger is a render, which the
    // runner's default covers. A budget kept here would be funding the same wait
    // twice and would hide which of the two actually ran long.
    await waitForRouteViewTarget(
      {
        viewName: 'The Coding layout view, reopened',
        target: chatDock,
        failures: [
          page.locator(FULL_SCREEN_ERROR_SELECTOR),
          page.locator(SETTLED_ERROR_STATE_SELECTOR),
        ],
        pending: [fullScreenLoaderLabel(page, 'layout')],
      },
      PROJECT_LAYOUT_READINESS_TIMEOUT_MS,
    );
    // The mobile dock opens on Inbox without an active conversation.
    // Selecting the seeded chat reveals that conversation's actions.
    const taskDialog = page.getByRole('region', { name: 'Chats', exact: true });
    await waitForLazySurface(
      page,
      {
        surfaceName: 'The Inbox on the reopened Coding layout',
        surface: taskDialog,
        surfaceId: 'mobile-inbox',
      },
      LAZY_CHUNK_ALLOWANCE_MS,
    );
    await taskDialog
      .getByRole('button', {
        name: 'Station Assistant Chat Mobile Dogfood Station Assistant Idle',
        exact: true,
      })
      .click();
    await expect(taskDialog).toBeHidden();
    const chatActions = page.getByRole('button', {
      name: 'Chat actions',
      exact: true,
    });
    await expect(chatActions).toBeVisible();
    const chatActionsMenu = page.getByRole('menu', { name: 'Chat actions' });
    await recordSurfaceTiming(page, 'chat-actions', async () => {
      await chatActions.click();
      await waitForLazySurface(
        page,
        {
          surfaceName: 'The Chat actions sheet',
          surface: chatActionsMenu,
          openIndicator: page.locator(
            'button[aria-label="Chat actions"][aria-expanded="true"]',
          ),
          surfaceId: 'chat-actions',
        },
        LAZY_CHUNK_ALLOWANCE_MS,
      );
    });
    const draft = page
      .getByRole('region', { name: 'New chat', exact: true })
      .getByRole('form', { name: 'Start work' });
    // New chat is on the bar beside the sheet's trigger, not a row of it.
    await page.keyboard.press('Escape');
    await expect(chatActionsMenu).toHaveCount(0);
    await recordSurfaceTiming(page, 'new-chat-draft', async () => {
      await page
        .getByTestId('chat-dock-mobile-header')
        .getByRole('button', { name: 'New chat', exact: true })
        .click();
      await expect(draft).toBeVisible();
    });
    // The single runnable engine is selected by the real draft composer.
    await expect(
      draft.getByRole('button', {
        name: `Station Assistant · ${MODEL}`,
        exact: true,
      }),
    ).toBeVisible();
    const stationAgent = page
      .getByRole('dialog', { name: 'Choose agent' })
      .getByRole('button', { name: /^Station Assistant(?: |$)/ })
      .first();
    await recordSurfaceTiming(page, 'station-agent-picker', async () => {
      await (
        await runSetupControl(draft, (panel) =>
          panel.getByRole('button', { name: /^Agent:/ }),
        )
      ).click();
      await expect(stationAgent).toBeVisible({
        timeout: STATION_AGENT_PICKER_TIMEOUT_MS,
      });
    });
    await stationAgent.click();
    await closeRunSetup(draft);
    const goal = draft.getByRole('textbox', {
      name: 'What would you like done?',
    });
    await goal.fill('Confirm the live first-run path');
    await expect(goal).toHaveValue('Confirm the live first-run path');
    await draft.getByRole('button', { name: 'Start', exact: true }).click();
    await expect
      .poll(() => chatRequests.length, {
        timeout: CHAT_REQUEST_RECORDED_TIMEOUT_MS,
      })
      .toBe(1);
    await expect(page.getByText(REPLY, { exact: true })).toBeVisible({
      timeout: STREAMED_REPLY_TIMEOUT_MS,
    });
    const firstReplyMs = performance.now() - journeyStart;
    expect(chatRequests).toHaveLength(1);
    expect(chatRequests[0]).toMatchObject({
      model: MODEL,
      messages: expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: expect.stringContaining('Confirm the live first-run path'),
        }),
      ]),
    });

    const currentChat = new URL(page.url()).searchParams.get('chat');
    expect(currentChat).toBeTruthy();
    console.log(
      '[first-run-journey]',
      JSON.stringify({
        sourceRevision,
        trackedFilesDirty,
        surface: 'phone-home-to-fixture-reply',
        firstReplyMs,
      }),
    );
    const taskSwitcher = page.getByRole('button', {
      name: 'Chats',
      exact: true,
    });
    // Await the inbox's lazy boundary before acting on its rows.
    const openTaskSwitcher = async (occasion: string) => {
      await recordSurfaceTiming(page, `inbox-${occasion}`, async () => {
        await taskSwitcher.click();
        await waitForLazySurface(
          page,
          {
            surfaceName: `The Inbox (${occasion})`,
            surface: taskDialog,
            surfaceId: 'mobile-inbox',
          },
          LAZY_CHUNK_ALLOWANCE_MS,
        );
      });
    };
    await openTaskSwitcher('first open');
    const taskRows = taskDialog.locator('.chat-dock-inbox__item');
    // NOT given a budget, on purpose, and #1690 is why: the sheet renders
    // `Empty label="No chats yet."` whenever it has no rows, with no pending
    // branch beside it, while the three reads behind `taskItems` all default to
    // an empty array in flight. "Still asking" and "there are none" are the same
    // pixels, so no number can be right here — too small and the query has not
    // answered, too large and it waits out a genuine empty result. The wait has
    // nothing to wait on until the product derives the distinction. Leaving the
    // runner default in place keeps that visible instead of dressing it up.
    await expect(taskRows).toHaveCount(2);
    const selectedRow = taskDialog.locator(
      '.chat-dock-inbox__item[aria-current="true"]',
    );
    await expect(selectedRow).toHaveCount(1);
    // Activation can reorder the collection. Track the row's identity.
    const currentRowKey = await selectedRow.evaluate((button) =>
      button.closest('[data-row-key]')?.getAttribute('data-row-key'),
    );
    expect(currentRowKey).toBeTruthy();
    const originalChat = taskDialog
      .locator(`[data-row-key=${JSON.stringify(currentRowKey)}]`)
      .locator('.chat-dock-inbox__item');
    await taskDialog
      .locator('.chat-dock-inbox__item:not([aria-current="true"])')
      .click();
    await expect(taskDialog).toBeHidden();
    await expect
      .poll(() => new URL(page.url()).searchParams.get('chat'))
      .not.toBe(currentChat);
    await openTaskSwitcher('reopened to return to the first task');
    await originalChat.click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get('chat'))
      .toBe(currentChat);
    await expect(taskDialog).toBeHidden();
    await openTaskSwitcher('reopened to read back the restored selection');
    await expect(originalChat).toHaveAttribute('aria-current', 'true');
    await chatDock
      .getByRole('button', { name: 'Actions for Chats', exact: true })
      .click();
    await page
      .getByRole('menuitem', { name: 'Back to chat', exact: true })
      .click();

    await expect(chatDock.getByText(REPLY, { exact: true })).toBeVisible();
    expect(chatRequests).toHaveLength(1);

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  } finally {
    await closeFixtureServer(ollamaServer);
  }
});
