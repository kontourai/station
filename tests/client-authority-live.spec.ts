import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type BrowserContext, expect, type Page } from '@playwright/test';
import { readE2EOperatorCredential } from './helpers/e2e-operator-credential';
import { test } from './helpers/fixture-audit';
import {
  allocateLiveStation,
  type LiveStation,
  pairBrowserDevice,
  startStation,
  stationRootForLiveHome,
  stopStation,
} from './helpers/live-station-task';
import { openStationsDialog } from './helpers/station-chrome';
import {
  pairBrowser,
  settlePageReason,
} from './live/helpers/station-instance.mjs';

/**
 * Live browser qualification of the #481 client-authority provider through
 * the REAL application stack: an isolated Station process started from this
 * checkout, the normal single-use ui-bootstrap pairing ceremony
 * (`pairBrowser` — mint with the per-boot local grant, then the browser
 * itself exchanges the fragment, exactly the journey `station start` prints),
 * and the production `main.tsx` → `PlatformSessionGate` → `ApiBaseProvider`
 * → `AuthorityQueryProvider` tree. Nothing here mounts a helper provider or
 * seeds an authenticated store: every protected read must pass through the
 * real credential-bound `GET /api/auth/authority` observation.
 *
 * One serial scenario over isolated homes:
 *   1. Ordinary boot reaches usable Home/Project data through the real
 *      authority endpoint with no observation loop (bounded observation
 *      reads after a single pairing navigation).
 *   2. Reload restores the SAME validated identity's Project data from the
 *      durable per-authority shelf while STILL re-observing authority live.
 *      EVERY fresh Project-producing path (`/api/projects` AND the SDK boot
 *      seed `GET /api/boot`, whose `sections.projects` writes the
 *      `['projects']` cache entry — `packages/sdk/src/boot.ts
 *      BOOT_SEED_KEYS`) is held behind a gate until after the fresh 200
 *      authority observation plus the rendered row, so a rendered row can
 *      only come from the shelf; the persisted blob under the exact
 *      authority key must itself contain the Project entry. Gates are
 *      released and unrouted even on assertion failure.
 *   3. A revoked device credential does not leave the prior protected view
 *      active: reload lands on the repair surface with no Project rows, and
 *      the supported request-access → owner-approval → exchange flow repairs
 *      the browser back to the same home's data.
 *   4. Two real Stations with colliding Project slugs, distinct Project names
 *      and distinct REPORTED Station names (the name each Station reports
 *      for itself, which the toolbar chip shows once its status loads).
 *      The shipped entries are driven, not simulated: on desktop, Station
 *      menu → Manage Station → Stations you can open → Open another Station;
 *      for the Connect a Station dialog, the phone's More actions →
 *      Connections → Connect a Station. Bravo allows this page's origin, so
 *      the dialog identifies it (Continue → Request selected access) and the
 *      device step then declines to send an access request across addresses
 *      and links to Bravo's own address. The observer for such a request is
 *      attached before the opener and stays on through Request selected
 *      access. Switching goes through the Station menu's rows.
 *   5. A destination that disallows this page's origin (a third Station
 *      started with only its own UI allowed): the browser cannot identify it,
 *      so the dialog shows Browser connection help instead of access choices,
 *      and still sends no access request.
 *   6. A launcher sign-in requests a task connection through the separate
 *      consent listener. Bravo receives a delegation request only after
 *      that review. Receiver approval uses Bravo's operator API.
 *
 * Scope of (4)'s isolation claim: the saved Bravo row is the ONE seeded
 * record (a browser page cannot save a Station it cannot identify, and this
 * spec does not earn the row through approved code pairing), and the Stations
 * dialog for credential entry is opened by the app event, which is a seam
 * for what the dialog does once open, not proof of how a person reaches it.
 * The row's credential is obtained through the SUPPORTED device handshake
 * (`pairBrowserDevice`: access-request → owner confirm → exchange) and
 * entered through the saved row's own manual-credential editor — a real
 * DEVICE credential, never an operator credential. That path qualifies
 * two-home isolation only; it does not claim that connecting saves a Station.
 * The chip sampler, the settled gates and the reload checks name each
 * Station by the name it reports, never by this browser's saved label.
 *
 * Wrong-home evidence: a Node-retained recorder (context binding + init
 * script) samples each document's connection chip label, verifying state,
 * and which Project names are rendered; samples survive navigations and are
 * reduced ONLY from the actual activation boundary (first post-click sample
 * naming the newly active home), so old-home observations before a switch
 * are never false positives. The reduction is self-proven in-test against a
 * known wrong-home injection and refuses vacuous windows (no boundary, no
 * positive states). Screenshots are taken only after a positive settled
 * check (no loading treatment, current connection named by the toolbar
 * chip); a surface that cannot settle stays red.
 */

const PROJECT_SLUG = 'authority-collision';
const PROJECT_NAME_A = 'Alpha home authority collision';
const PROJECT_NAME_B = 'Bravo home authority collision';
const CHIP_TEST_ID = 'app-toolbar-connection';
/**
 * The names the two Stations report for themselves (`stationName` in app
 * config, read by every device through the Station's status). The toolbar chip
 * names the ACTIVE Station by the name it reports once its status loads, so
 * every chip assertion and the wrong-home sampler use these, never the label
 * this browser saved for the row.
 */
const ALPHA_REPORTED_NAME = 'Alpha Station Lantern';
const BRAVO_REPORTED_NAME = 'Bravo Station Compass';
/**
 * The label this browser gives the saved Bravo row. The Station menu and the
 * Stations dialog list the row by it; the chip does not once Bravo is active.
 */
const BRAVO_SAVED_LABEL = 'Bravo home';

/** One retained observation, serializable across the exposure binding. */
interface ConnectionSample {
  /** ms epoch of the sample. */
  time: number;
  /** performance.timeOrigin of the document that produced the sample. */
  documentId: number;
  /** Visible connection chip text (state + identity). */
  chip: string;
  /** Whether a verifying skeleton / authority pending treatment is shown. */
  verifying: boolean;
  /** Whether PROJECT_NAME_A is rendered anywhere in the document. */
  alphaProject: boolean;
  /** Whether PROJECT_NAME_B is rendered anywhere in the document. */
  bravoProject: boolean;
}

/**
 * Whether a sample renders a row for `name` (body flags) or names it on the
 * connection chip.
 */
function sampleNamesProject(sample: ConnectionSample, name: string): boolean {
  if (sample.chip.includes(name)) return true;
  if (name === PROJECT_NAME_A) return sample.alphaProject;
  if (name === PROJECT_NAME_B) return sample.bravoProject;
  return false;
}

/**
 * Index of the first sample at/after `afterTime` satisfying `boundaryOf` —
 * the ACTIVATION boundary (first observation of the newly active
 * connection), so pre-switch observations of the old home can never enter
 * the window.
 */
function activationBoundaryIndex(
  samples: ConnectionSample[],
  boundaryOf: (sample: ConnectionSample) => boolean,
  afterTime: number,
): number {
  return samples.findIndex(
    (sample) => sample.time >= afterTime && boundaryOf(sample),
  );
}

/**
 * Await the reduction's OWN precondition in the recorded samples. The
 * sampler runs on a 100ms cadence while the gates above read live DOM, so
 * a synchronous reduction can run on pre-flip samples even after the live
 * surface has settled (observed: live chip read Default while every
 * recorded post-click sample still named the old home; and a first
 * boundary sample arriving before the new home's rows rendered, leaving
 * the window with no positive). Polling the pure sync reduction on the
 * same 30s budget as the chip gates — not a widening — removes the
 * tick-phase race while keeping first-boundary window semantics: the
 * returned window still starts at the first recorded boundary sample, and
 * any leak inside it still fails at the caller's expect. Vacuous states
 * (no boundary / no positives) are retried, never passed; anything still
 * unproven at the budget throws instead of passing.
 */
async function awaitProvenActivationWindow(
  samples: ConnectionSample[],
  boundaryOf: (sample: ConnectionSample) => boolean,
  activeProjectSeen: (sample: ConnectionSample) => boolean,
  wrongName: string,
  afterTime: number,
  what: string,
): Promise<ReturnType<typeof reduceActivationWindow>> {
  const started = Date.now();
  let lastError: unknown = null;
  while (Date.now() - started <= 30_000) {
    try {
      return reduceActivationWindow(
        samples,
        boundaryOf,
        activeProjectSeen,
        wrongName,
        afterTime,
      );
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(
    `the recorder never proved the activation window (${what}) within 30s — the window is not proven (no vacuous pass)`,
    { cause: lastError },
  );
}

/**
 * Wrong-home reduction over the ACTIVATION window. Refuses to pass
 * vacuously: the boundary must exist, the window must contain positive
 * observations of the newly active home's Project, and any sample in the
 * window naming `wrongName` is a leak. Pre-boundary samples (the old
 * home's own rows) are excluded by the boundary, never by text filtering.
 */
function reduceActivationWindow(
  samples: ConnectionSample[],
  boundaryOf: (sample: ConnectionSample) => boolean,
  activeProjectSeen: (sample: ConnectionSample) => boolean,
  wrongName: string,
  afterTime: number,
): { boundary: number; window: ConnectionSample[]; leaks: ConnectionSample[] } {
  const boundary = activationBoundaryIndex(samples, boundaryOf, afterTime);
  if (boundary < 0)
    throw new Error(
      'no recorded sample crosses the activation boundary after the switch click',
    );
  const window = samples.slice(boundary);
  const positives = window.filter((sample) => activeProjectSeen(sample));
  if (positives.length === 0)
    throw new Error(
      "the recorder never observed the activated home's Project after activation — the window is not proven (no vacuous pass)",
    );
  const leaks = window.filter((sample) =>
    sampleNamesProject(sample, wrongName),
  );
  return { boundary, window, leaks };
}

/** Live stations owned for the whole serial scenario. */
const stations: Record<'alpha' | 'bravo' | 'charlie', LiveStation | null> = {
  alpha: null,
  bravo: null,
  // Started by case 5 only: a destination that disallows the page's
  // origin.
  charlie: null,
};
/** Browser contexts kept open across serial tests (cookies + IndexedDB). */
const openContexts: BrowserContext[] = [];
/**
 * Suite-level failure latch: set by afterEach on any test red and by
 * beforeAll on a startup red. afterAll preserves diagnostic homes from this
 * latch — never from the afterAll hook's own testInfo, which is not bound to
 * any single test's outcome.
 */
let suiteFailed = false;
/**
 * Test 4's own Page, registered when the page is created so an afterEach
 * failure capture is provably associated with the tested Page/context (the
 * runner's generic test-failed-N.png files cover every still-open page and
 * cannot be attributed to one context).
 */
let continuityPage: Page | null = null;

/**
 * Inherited environment for the launched Station processes: user/session
 * Station state and temp overrides are stripped so the isolated homes are
 * the only state the processes can see. `startStation` re-adds the
 * instance's own STATION_ROOT/STATION_HOME on top of this.
 */
function sanitizedLaunchEnvironment(): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (
      key.startsWith('STATION_') ||
      key === 'TMPDIR' ||
      key === 'TMP' ||
      key === 'TEMP'
    )
      continue;
    clean[key] = value;
  }
  return {
    ...clean,
    STATION_LOG_LEVEL: 'error',
    OTEL_SDK_DISABLED: 'true',
    AWS_EC2_METADATA_DISABLED: 'true',
  };
}

test.describe
  .serial('client authority live qualification (#481)', () => {
    test.setTimeout(300_000);

    async function closeStations(keepHomes: boolean) {
      // Two phases: stop EVERY owned Station first, then decide removal.
      // A home is removed only when its own Station stopped cleanly AND the
      // suite passed; a failed stop retains ownership (stations[key] stays
      // set for a retry) and its home is never removed.
      const stopFailures: Array<{
        key: 'alpha' | 'bravo' | 'charlie';
        error: unknown;
      }> = [];
      for (const key of ['alpha', 'bravo', 'charlie'] as const) {
        const live = stations[key];
        if (!live) continue;
        try {
          await stopStation(live);
        } catch (error) {
          stopFailures.push({ key, error });
          continue;
        }
        stations[key] = null;
        if (!keepHomes) {
          rmSync(stationRootForLiveHome(live.home), {
            recursive: true,
            force: true,
          });
        }
      }
      if (stopFailures.length > 0)
        throw new Error(
          `Failed to stop isolated client-authority Stations (${stopFailures.map((failure) => failure.key).join(', ')}); diagnostic homes preserved`,
          { cause: stopFailures.map((failure) => failure.error) },
        );
    }

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.beforeAll(async ({}, testInfo) => {
      testInfo.setTimeout(420_000);
      const alpha = await allocateLiveStation(
        'station-client-authority-',
        'client-authority-alpha',
      );
      stations.alpha = alpha;
      const bravo = await allocateLiveStation(
        'station-client-authority-',
        'client-authority-bravo',
      );
      stations.bravo = bravo;
      // Cleanup is owned by afterAll (and this catch) before the slow
      // startup awaits are attempted; a bravo failure must not orphan an
      // alpha process.
      try {
        await startStation(alpha, true, {
          logFile: testInfo.outputPath(`${alpha.instance}.log`),
          environment: {
            ...sanitizedLaunchEnvironment(),
            ALLOWED_ORIGINS: `${alpha.ui},${bravo.ui}`,
          },
        });
        await startStation(bravo, true, {
          logFile: testInfo.outputPath(`${bravo.instance}.log`),
          environment: {
            ...sanitizedLaunchEnvironment(),
            ALLOWED_ORIGINS: `${alpha.ui},${bravo.ui}`,
          },
        });
      } catch (error) {
        suiteFailed = true;
        try {
          await closeStations(true);
        } catch (cleanupError) {
          // Keep the initial startup failure AND the cleanup diagnostics:
          // neither is swallowed.
          throw new Error(
            'Live Station startup failed; teardown also failed (diagnostic homes preserved)',
            { cause: { startup: error, teardown: cleanupError } },
          );
        }
        throw error;
      }
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterEach(async ({}, testInfo) => {
      if (testInfo.status !== testInfo.expectedStatus) {
        suiteFailed = true;
        // Evidence bound to test 4's OWN Page/context — the runner's
        // generic test-failed-N.png files cover every still-open page.
        if (continuityPage && !continuityPage.isClosed()) {
          await continuityPage
            .screenshot({
              path: testInfo.outputPath(
                'client-authority-test4-own-page-failed.png',
              ),
              fullPage: true,
            })
            .catch(() => {});
        }
      }
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test.afterAll(async ({}, testInfo) => {
      testInfo.setTimeout(180_000);
      for (const context of openContexts.splice(0)) {
        await context.close().catch(() => {});
      }
      // Suite outcome comes from the failure latch, never from this hook's
      // own testInfo: a red anywhere preserves failed diagnostic homes.
      await closeStations(suiteFailed);
    });

    const operatorHeadersFor = (live: LiveStation) => ({
      Authorization: `Bearer ${readE2EOperatorCredential(live.home)}`,
      'Content-Type': 'application/json',
      Origin: live.ui,
    });

    async function createHomeProject(live: LiveStation, name: string) {
      const response = await fetch(`${live.api}/api/projects`, {
        method: 'POST',
        headers: operatorHeadersFor(live),
        body: JSON.stringify({
          name,
          slug: PROJECT_SLUG,
          workingDirectory: live.home,
        }),
      });
      const body = (await response.json()) as { success?: boolean };
      expect(
        response.status,
        `Project creation on ${live.instance} failed`,
      ).toBe(201);
      expect(body.success).toBe(true);
    }

    /**
     * Gives the Station the name it reports for itself, the way its operator
     * does (`stationName` in app config). The two fixture Stations run on one
     * computer, so without this both would report the same host name and the
     * chip could not tell them apart.
     */
    async function nameStation(live: LiveStation, name: string) {
      // The operator's own rename needs an operator session this harness does
      // not hold (the API answers 403 insufficient_scope to the fixture
      // credential), and the Station reads its config file live, so the saved
      // name is written where the operator's rename lands.
      const file = join(live.home, 'config', 'app.json');
      const config = JSON.parse(readFileSync(file, 'utf8')) as Record<
        string,
        unknown
      >;
      writeFileSync(
        file,
        JSON.stringify({ ...config, stationName: name }, null, 2),
      );
      await expect
        .poll(
          async () => {
            const status = await fetch(`${live.api}/api/system/status`, {
              headers: operatorHeadersFor(live),
            });
            const body = (await status.json()) as {
              devicePresentation?: { stationName?: string };
            };
            return body.devicePresentation?.stationName;
          },
          { message: `${live.instance} must report its name`, timeout: 30_000 },
        )
        .toBe(name);
    }

    /**
     * The shipped way into the Stations dialog's Connect a Station flow on a
     * phone: More actions → Connections → Connect a Station. No menu item
     * opens that dialog at desktop width, where the entry is the Station
     * page's own Open another Station form.
     */
    async function openConnectStationFromMobileMenu(page: Page) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page
        .getByRole('button', { name: 'More actions', exact: true })
        .click();
      await page
        .getByRole('button', { name: 'Connections', exact: true })
        .click();
      await page
        .getByRole('dialog', { name: 'Stations', exact: true })
        .getByRole('button', { name: 'Connect a Station', exact: true })
        .click();
      const dialog = page.getByRole('dialog', {
        name: 'Connect a Station',
        exact: true,
      });
      await expect(dialog).toBeVisible();
      return dialog;
    }

    /** Every /api/auth/authority request the page issues from now on. */
    function observeAuthorityReads(page: Page): string[] {
      const reads: string[] = [];
      page.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/auth/authority')
          reads.push(request.url());
      });
      return reads;
    }

    async function expectProjectRowVisible(page: Page, name: string) {
      await expect(
        page.getByRole('main').getByText(name).first(),
        `${name} must be visible through the verified authority tree`,
      ).toBeVisible({ timeout: 45_000 });
    }

    async function connectionChipLabel(page: Page): Promise<string> {
      return (
        (await page.getByTestId(CHIP_TEST_ID).getAttribute('aria-label')) ?? ''
      );
    }

    async function pollChipLabel(
      page: Page,
      assertion: 'contains' | 'notContains',
      label: string,
    ) {
      const poll = expect.poll(() => connectionChipLabel(page), {
        timeout: 30_000,
      });
      if (assertion === 'contains') await poll.toContain(label);
      else await poll.not.toContain(label);
    }

    /**
     * Positive settled-capture gate: no loading treatment anywhere (the
     * canonical settle helper), AND the toolbar chip positively names the
     * expected current connection. A surface that cannot settle stays red
     * BEFORE any capture is taken.
     */
    async function expectSettledActiveSurface(
      page: Page,
      activeLabel: string | null,
    ) {
      const reason = await settlePageReason(page, 45_000);
      expect(
        reason,
        `the surface must settle (no overlay/skeleton) before capture: ${reason ?? 'ok'}`,
      ).toBeNull();
      if (activeLabel !== null)
        await pollChipLabel(page, 'contains', activeLabel);
    }

    /**
     * Node-retained wrong-home recorder: samples are pushed to the TEST
     * process through a context binding, so navigation and reload can never
     * erase them (the per-document init script only (re)starts the
     * interval; the buffer lives in Node). The recorder is armed once per
     * context, before the first page exists.
     */
    async function installSampleRecorder(
      context: BrowserContext,
    ): Promise<ConnectionSample[]> {
      const samples: ConnectionSample[] = [];
      await context.exposeBinding(
        '__clientAuthoritySample',
        async (_source, sample: ConnectionSample) => {
          samples.push(sample);
        },
      );
      await context.addInitScript(() => {
        const globalWindow = window as Window & {
          __clientAuthoritySample?: (sample: unknown) => Promise<void>;
          __clientAuthorityRecorderTimer?: number;
        };
        if (globalWindow.__clientAuthorityRecorderTimer !== undefined) return;
        const documentId = performance.timeOrigin;
        const record = () => {
          void globalWindow.__clientAuthoritySample?.({
            time: Date.now(),
            documentId,
            chip:
              document.querySelector('[data-testid="app-toolbar-connection"]')
                ?.textContent ?? '',
            verifying:
              document.querySelector('[role="status"][aria-busy="true"]') !==
                null ||
              document.querySelector('.skeleton') !== null ||
              document.querySelector('.fs-screen') !== null,
            alphaProject: document.body.innerText.includes(
              'Alpha home authority collision',
            ),
            bravoProject: document.body.innerText.includes(
              'Bravo home authority collision',
            ),
          });
        };
        globalWindow.__clientAuthorityRecorderTimer = window.setInterval(
          record,
          100,
        );
        window.addEventListener('pagehide', () => {
          window.clearInterval(globalWindow.__clientAuthorityRecorderTimer);
          globalWindow.__clientAuthorityRecorderTimer = undefined;
          record();
        });
      });
      return samples;
    }

    /** A settled verified boot: real main content, no loading treatments. */
    async function expectSettledVerifiedHome(page: Page) {
      const reason = await settlePageReason(page, 45_000);
      expect(reason, 'the paired boot must settle to real content').toBeNull();
    }

    /**
     * Reads the persisted shelf blob stored under the exact per-authority
     * key in IndexedDB (`station-query-cache`/`cache`). Returns the raw
     * stored string, or null when the key is absent.
     */
    async function readPersistedShelf(
      page: Page,
    ): Promise<{ key: string; value: string | null }> {
      return page.evaluate(async () => {
        if (typeof indexedDB === 'undefined') return { key: '', value: null };
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('station-query-cache');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => resolve(request.result);
        });
        try {
          const store = database
            .transaction('cache', 'readonly')
            .objectStore('cache');
          const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
            const request = store.getAllKeys();
            request.onerror = () => reject(request.error);
            request.onsuccess = () => resolve(request.result);
          });
          const namespaced = keys
            .map(String)
            .filter((name) => name.startsWith('station-query-cache-v1::'));
          if (namespaced.length === 0) return { key: '', value: null };
          const key = namespaced[namespaced.length - 1]!;
          const value = await new Promise<string | undefined>(
            (resolve, reject) => {
              const request = store.get(key);
              request.onerror = () => reject(request.error);
              request.onsuccess = () =>
                resolve(request.result as string | undefined);
            },
          );
          return { key, value: value ?? null };
        } finally {
          database.close();
        }
      });
    }

    test('boot reaches Home/Project data through the real authority endpoint with no loop', async ({
      browser,
    }, testInfo) => {
      const alpha = stations.alpha!;
      const context = await browser.newContext({ colorScheme: 'dark' });
      openContexts.push(context);
      const page = await context.newPage();
      const authorityReads = observeAuthorityReads(page);

      // The home's Project data exists before the browser ever pairs.
      await createHomeProject(alpha, PROJECT_NAME_A);

      await pairBrowser(page, {
        root: process.cwd(),
        instance: alpha.instance,
        serverPort: alpha.serverPort,
        uiOrigin: alpha.ui,
      });
      await expectSettledVerifiedHome(page);

      // The protected tree only mounts after a live observation succeeded:
      // at least one real /api/auth/authority read must have happened before
      // Project data renders, and only a bounded number of them — an
      // observation deadlock/loop would keep issuing reads or never settle.
      expect(
        authorityReads.length,
        'boot must observe authority through the real endpoint',
      ).toBeGreaterThanOrEqual(1);
      expect(
        authorityReads.length,
        'boot must not loop authority observations',
      ).toBeLessThanOrEqual(4);

      await page.goto(`${alpha.ui}/projects/${PROJECT_SLUG}`);
      await expectProjectRowVisible(page, PROJECT_NAME_A);
      await expectSettledActiveSurface(page, null);

      // Evidence: the verified dark wide boot.
      await page.screenshot({
        path: testInfo.outputPath('client-authority-alpha-boot-dark.png'),
        fullPage: true,
      });
    });

    test('reload restores the same validated identity data and re-observes authority', async () => {
      const page = openContexts[0]!.pages()[0]!;
      const authorityReads = observeAuthorityReads(page);

      // Controlled delayed reads: EVERY fresh Project-producing path is
      // held behind gates across the reload — the /api/projects list AND
      // the SDK boot seed (GET /api/boot, whose sections.projects writes
      // the ['projects'] cache entry; see packages/sdk/src/boot.ts
      // BOOT_SEED_KEYS). Everything the page renders before both gates
      // open therefore comes from the durable shelf, not from any fresh
      // network read. The gates hold the REAL responses (route.continue) —
      // no fixture answer, no offline bypass — and the authority endpoint
      // stays live. Release and unroute happen even on assertion failure.
      let releaseGates: () => void = () => {};
      const gates = new Promise<void>((resolve) => {
        releaseGates = resolve;
      });
      await page.route(
        (url) => url.pathname === '/api/projects',
        async (route) => {
          await gates;
          await route.continue();
        },
      );
      await page.route(
        (url) => url.pathname === '/api/boot',
        async (route) => {
          await gates;
          await route.continue();
        },
      );
      try {
        const authorityObserved = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/auth/authority' &&
            response.status() === 200,
          { timeout: 60_000 },
        );
        await page.reload();
        await authorityObserved;

        // The SAME validated identity's Project row must render from the
        // restored shelf while BOTH fresh Project-producing paths are still
        // held, AFTER the fresh successful authority observation.
        await expect(
          page.getByRole('navigation').getByText(PROJECT_NAME_A).first(),
          'the restored shelf must render the same identity Project data behind held fresh reads',
        ).toBeVisible({ timeout: 45_000 });

        // Discriminator on the persisted state itself: a REAL Project entry
        // must exist under the exact per-authority key. With persistence
        // disabled or the shelf removed, this assertion (and the held-read
        // rendering above) goes red — the pass is not reachable from a
        // boot-seed or fresh-fetch path alone.
        const shelf = await readPersistedShelf(page);
        expect(
          shelf.key,
          'a per-authority persistence key must exist (station-query-cache-v1::<namespace>)',
        ).not.toBe('');
        expect(
          shelf.value,
          `the shelf under ${shelf.key} must contain stored data`,
        ).not.toBeNull();
        expect(
          shelf.value,
          'the persisted shelf under the exact authority key must contain the Project entry',
        ).toContain(PROJECT_NAME_A);

        await expect(
          page.getByRole('navigation').getByText(PROJECT_NAME_A).first(),
        ).toBeVisible({ timeout: 15_000 });
      } finally {
        releaseGates();
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }

      // Reload MUST re-observe (staleTime 0 / refetchOnMount always), not
      // silently trust the restored shelf.
      expect(
        authorityReads.length,
        'reload must issue a fresh /api/auth/authority observation',
      ).toBeGreaterThanOrEqual(1);
    });

    test('revoked credential quarantines the protected view and retains a repair path', async ({
      browser,
    }, testInfo) => {
      const alpha = stations.alpha!;
      const page = openContexts[0]!.pages()[0]!;

      // The browser's own active device, read from the server's record —
      // the bootstrap pairing admitted exactly one interactive device.
      const devicesResponse = await fetch(`${alpha.api}/api/pairing/devices`, {
        headers: operatorHeadersFor(alpha),
      });
      expect(devicesResponse.status).toBe(200);
      const { devices } = (await devicesResponse.json()) as {
        devices: Array<{ id: string; name: string; revokedAt: number | null }>;
      };
      const active = devices.filter((device) => device.revokedAt === null);
      expect(
        active.length,
        `expected exactly one active device, saw ${JSON.stringify(devices.map((device) => device.name))}`,
      ).toBe(1);
      const deviceId = active[0]!.id;
      const revoke = await fetch(
        `${alpha.api}/api/pairing/devices/${encodeURIComponent(deviceId)}`,
        { method: 'DELETE', headers: operatorHeadersFor(alpha) },
      );
      expect(revoke.status, 'the owner must be able to revoke').toBe(200);
      await revoke.text();

      // The revoked credential must NOT keep the prior protected view: a
      // reload re-observes, the observation is refused, and the tree runs
      // ephemeral on the repair surface with no remembered Project rows.
      await page.reload();
      await expect(
        page
          .getByRole('region', { name: 'Station access required' })
          .getByRole('heading', {
            name: 'Connect to your Station',
            exact: true,
          }),
        'the revoked browser must land on the access/repair surface',
      ).toBeVisible({ timeout: 45_000 });
      await expect(
        page.getByRole('main').getByText(PROJECT_NAME_A),
      ).toHaveCount(0);

      // Repair path: the supported request → owner approval → exchange
      // flow, entirely through real user-facing controls. The connect
      // screen's same-address row offers asking for access.
      await page
        .getByRole('region', { name: 'Station access required' })
        .getByRole('button', { name: /No code\? Ask for access/ })
        .click();
      // The request-access dialog confirms with its own Request access
      // button (device name prefilled from the browser).
      const submitted = page.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith('/pairing/access-request'),
      );
      const requester = page.getByRole('dialog');
      await requester
        .getByRole('button', { name: 'Request access', exact: true })
        .click();
      const { requestId } = (await (await submitted).json()) as {
        requestId: string;
      };
      const display = requester.locator('.match-number__value');
      await expect(display).toHaveText(/^[0-9]{3}\s[0-9]{3}$/);
      const matchNumber = ((await display.textContent()) ?? '').replace(
        /\s/g,
        '',
      );

      const approverContext = await browser.newContext({
        storageState: { cookies: [], origins: [] },
      });
      openContexts.push(approverContext);
      const approver = await approverContext.newPage();
      await pairBrowser(approver, {
        root: process.cwd(),
        instance: alpha.instance,
        serverPort: alpha.serverPort,
        uiOrigin: alpha.ui,
      });
      await approver.goto(
        `${alpha.ui}/station/devices?request=${encodeURIComponent(requestId)}`,
      );
      const review = approver.getByRole('dialog', {
        name: /is asking to connect$/,
      });
      const entry = review.getByRole('textbox', { name: /Number shown on/ });
      // A fresh approver loads Devices and fetches the pending request
      // before the review opens. Only this initial navigation gets more time.
      await expect(entry).toBeVisible({ timeout: 15_000 });
      await expect(
        approver.getByRole('dialog', { name: 'Starting Station' }),
      ).toBeHidden();
      await entry.fill(matchNumber);
      await expect(entry).toHaveValue(matchNumber);
      await review.getByRole('button', { name: 'Approve' }).click();

      // The pending-exchange poll completes the pairing, and the device says
      // what it connected to; the app opens into the same home's protected
      // data only when the person opens it.
      await expect(
        page.getByRole('heading', { name: /^Connected to / }),
      ).toBeVisible({ timeout: 45_000 });
      await page.getByRole('button', { name: 'Open Station' }).click();
      await expectProjectRowVisible(page, PROJECT_NAME_A);
      await expectSettledActiveSurface(page, null);
      await page.screenshot({
        path: testInfo.outputPath('client-authority-repaired-after-revoke.png'),
        fullPage: true,
      });
    });

    test('two homes with colliding Project slugs: the shipped entries, own-address fallback after discovery, credential-entry isolation of a seeded saved row', async ({
      browser,
    }, testInfo) => {
      const alpha = stations.alpha!;
      const bravo = stations.bravo!;
      // Alpha's colliding Project already exists from test 1; only bravo's
      // row is new here.
      await createHomeProject(bravo, PROJECT_NAME_B);
      // Both Stations run on one computer; each reports its own name, which
      // is what the chip shows once its status loads.
      await nameStation(alpha, ALPHA_REPORTED_NAME);
      await nameStation(bravo, BRAVO_REPORTED_NAME);

      const context = await browser.newContext({ colorScheme: 'dark' });
      openContexts.push(context);
      // The recorder is bound to the CONTEXT before the page exists, so its
      // Node-side buffer survives every navigation and reload below.
      const samples = await installSampleRecorder(context);
      const page = await context.newPage();
      // Register this test's OWN page so a failure capture is provably
      // bound to the tested Page/context.
      continuityPage = page;
      await pairBrowser(page, {
        root: process.cwd(),
        instance: alpha.instance,
        serverPort: alpha.serverPort,
        uiOrigin: alpha.ui,
      });
      await expectSettledVerifiedHome(page);
      await page.goto(`${alpha.ui}/projects/${PROJECT_SLUG}`);
      await expectProjectRowVisible(page, PROJECT_NAME_A);
      await pollChipLabel(page, 'contains', ALPHA_REPORTED_NAME);

      // The shipped desktop entry: the toolbar chip opens the Station menu,
      // Manage Station opens the Station page, and its Stations you can open
      // group holds the Open another Station form.
      await page.getByTestId(CHIP_TEST_ID).click();
      await page
        .getByRole('menuitem', { name: 'Manage Station', exact: true })
        .click();
      await expect(page).toHaveURL(/\/station(?:\/|$)/);
      await page
        .getByRole('link', { name: /Stations you can open/ })
        .first()
        .click();
      await expect(
        page.getByRole('region', { name: 'Open another Station' }),
        'Stations you can open holds the Open another Station form',
      ).toBeVisible();
      await page.goto(`${alpha.ui}/projects/${PROJECT_SLUG}`);
      await expectProjectRowVisible(page, PROJECT_NAME_A);

      // Watching starts before the action that could wrongly send an access
      // request, and stays on through Request selected access.
      const accessRequestPosts: string[] = [];
      page.on('request', (request) => {
        if (
          request.method() === 'POST' &&
          new URL(request.url()).pathname.endsWith('/pairing/access-request')
        )
          accessRequestPosts.push(request.url());
      });
      // The dialog's own entry on a phone: More actions → Connections →
      // Connect a Station.
      const dialog = await openConnectStationFromMobileMenu(page);
      await dialog
        .getByRole('textbox', { name: 'Station address', exact: true })
        .fill(bravo.api);
      await dialog
        .getByRole('button', { name: 'Continue', exact: true })
        .click();

      // bravo's ALLOWED_ORIGINS names this page, so the browser can identify
      // it: the dialog moves to the destination step and offers the request.
      await expect(
        dialog.getByRole('button', {
          name: 'Request selected access',
          exact: true,
        }),
        'a Station that allows this page is identified',
      ).toBeVisible({ timeout: 30_000 });
      await expect(
        dialog.getByRole('region', { name: 'Browser connection help' }),
        'identification succeeded, so no connection help is shown',
      ).toHaveCount(0);
      await dialog
        .getByRole('button', { name: 'Request selected access', exact: true })
        .click();

      // The device step: this page may not send an access request to another
      // address, so it knows before it asks and links to the Station's own
      // address instead.
      const deviceStep = dialog.getByRole('region', { name: 'Device access' });
      await expect(
        deviceStep.getByText('No code? Ask from the Station’s own address'),
        'a browser page must be pointed at the Station’s own address',
      ).toBeVisible({ timeout: 30_000 });
      await expect(
        deviceStep.getByRole('link', { name: /^Open / }),
        'the fallback link targets the Station that was named',
      ).toHaveAttribute('href', bravo.api);
      await expect(
        deviceStep.getByText(
          'It opens in a new tab and is saved there, not in Stations you can open here. Use a code to add it here.',
        ),
      ).toBeVisible();
      await expect(
        dialog.getByRole('button', { name: 'Request access', exact: true }),
        'a browser page must not offer Request access to another address',
      ).toHaveCount(0);
      expect(
        accessRequestPosts,
        'no access request is emitted from this page',
      ).toEqual([]);
      await page.screenshot({
        path: testInfo.outputPath('client-authority-own-address-fallback.png'),
        fullPage: true,
      });
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await page.setViewportSize({ width: 1280, height: 800 });

      // Named diagnostic transport (NOT browser pairing): this page could not
      // save the Station by itself, so the saved Station a person would hold
      // from an earlier approval is written the way the saved-Station recovery
      // specs write it, then the page restarts. Its credential comes from the
      // SUPPORTED device handshake (pairBrowserDevice: access-request → owner
      // confirm → exchange, the handshake the device-pairing specs prove) and
      // is entered through the row's own manual-credential editor — a real
      // DEVICE credential, never an operator credential.
      await page.evaluate(
        ({ endpoint, label }) => {
          const profiles = JSON.parse(
            localStorage.getItem('station-connect-connections') ?? '[]',
          ) as Array<Record<string, unknown>>;
          profiles.push({
            id: 'e2e-bravo-home',
            name: label,
            url: endpoint,
            credentialState: 'required',
          });
          localStorage.setItem(
            'station-connect-connections',
            JSON.stringify(profiles),
          );
        },
        { endpoint: bravo.api, label: BRAVO_SAVED_LABEL },
      );
      const bravoDevice = await pairBrowserDevice(
        bravo,
        readE2EOperatorCredential(bravo.home),
        'Client authority live browser',
      );
      await page.reload();
      await openStationsDialog(page);
      const stationsDialog = page.getByRole('dialog', {
        name: 'Stations',
        exact: true,
      });
      await stationsDialog
        .getByRole('button', { name: `More actions for ${BRAVO_SAVED_LABEL}` })
        .click();
      await stationsDialog
        .getByRole('menu', { name: `Actions for ${BRAVO_SAVED_LABEL}` })
        .getByRole('menuitem', { name: 'Edit Station' })
        .click();
      await stationsDialog
        .getByLabel('Station access credential')
        .fill(bravoDevice.credential);
      await stationsDialog
        .getByRole('button', { name: 'Save', exact: true })
        .click();
      await page.keyboard.press('Escape');
      await expect(stationsDialog).toHaveCount(0);
      await expectProjectRowVisible(page, PROJECT_NAME_A);

      // Canonical activation: the Station menu's own row for it.
      const switchClickTime = Date.now();
      await page.getByTestId(CHIP_TEST_ID).click();
      await page
        .getByRole('menuitem', { name: new RegExp(`^${BRAVO_SAVED_LABEL}, `) })
        .click();
      await expect(
        page.getByRole('main').getByText(PROJECT_NAME_B).first(),
        'bravo must become the active authority after switching to it',
      ).toBeVisible({ timeout: 45_000 });
      await pollChipLabel(page, 'contains', BRAVO_REPORTED_NAME);
      await expect(
        page.getByRole('main').getByText(PROJECT_NAME_A),
      ).toHaveCount(0);

      // Wrong-home reduction over the ACTIVATION window only: samples are
      // retained in Node across the whole journey; the window starts at the
      // first post-click sample naming bravo, so alpha's own pre-switch
      // rows can never be false positives. The window is awaited proven in
      // the recorded samples (not just live DOM) before the leak assertion.
      const bravoWindow = await awaitProvenActivationWindow(
        samples,
        (sample) => sample.chip.includes(BRAVO_REPORTED_NAME),
        (sample) => sample.bravoProject,
        'Alpha home authority collision',
        switchClickTime,
        'bravo activation after Select',
      );
      expect(
        bravoWindow.leaks,
        `alpha rows must never render while bravo is active (window of ${bravoWindow.window.length} samples)`,
      ).toEqual([]);

      // Evidence: bravo verified, dark, wide — captured only after the
      // positive settled/active gate.
      await expectSettledActiveSurface(page, BRAVO_REPORTED_NAME);
      await page.screenshot({
        path: testInfo.outputPath('client-authority-bravo-switch-dark.png'),
        fullPage: true,
      });

      // Narrow light variant of the same verified bravo surface: the app
      // theme is the persisted device-settings preference. The capture is
      // gated the same way; a washed-out overlay/skeleton surface stays
      // red instead of being captured.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => {
        localStorage.setItem(
          'station-device-settings-v1',
          JSON.stringify({ version: 2, values: { theme: 'light' } }),
        );
      });
      const narrowReloadTime = Date.now();
      await page.reload();
      await expectProjectRowVisible(page, PROJECT_NAME_B);
      // Positive activation gate BEFORE the reduction: the boundary signal
      // is the chip naming bravo, and the reduction refuses vacuous windows
      // — so the signal itself must be awaited first. This mirrors the
      // Select sequence above (row → chip → reduction); without it the
      // synchronous reduction can run on pre-flip samples while the chip is
      // still settling, even though the reloaded state is correct.
      await pollChipLabel(page, 'contains', BRAVO_REPORTED_NAME);
      const narrowWindow = await awaitProvenActivationWindow(
        samples,
        (sample) => sample.chip.includes(BRAVO_REPORTED_NAME),
        (sample) => sample.bravoProject,
        'Alpha home authority collision',
        narrowReloadTime,
        'bravo activation after narrow reload',
      );
      expect(
        narrowWindow.leaks,
        `reload on bravo must never show alpha rows (window of ${narrowWindow.window.length} samples)`,
      ).toEqual([]);
      await expectSettledActiveSurface(page, BRAVO_REPORTED_NAME);
      await page.screenshot({
        path: testInfo.outputPath('client-authority-bravo-narrow-light.png'),
        fullPage: true,
      });

      // Switch back to alpha through the same real controls: open the
      // manager (a fresh canonical user action, not a workaround), select
      // the alpha row, and reduce the activation window for alpha.
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.getByTestId(CHIP_TEST_ID).click();
      const alphaSelect = page
        .locator('[data-station-row]')
        .filter({ hasNotText: BRAVO_SAVED_LABEL })
        .first();
      await expect(alphaSelect).toBeVisible({ timeout: 30_000 });
      const switchBackTime = Date.now();
      await alphaSelect.click();
      await expect(
        page.getByRole('main').getByText(PROJECT_NAME_A).first(),
        'alpha must become the active authority after switching back',
      ).toBeVisible({ timeout: 45_000 });
      await pollChipLabel(page, 'contains', ALPHA_REPORTED_NAME);
      await pollChipLabel(page, 'notContains', BRAVO_REPORTED_NAME);
      const alphaWindow = await awaitProvenActivationWindow(
        samples,
        (sample) => sample.chip.includes(ALPHA_REPORTED_NAME),
        (sample) => sample.alphaProject,
        'Bravo home authority collision',
        switchBackTime,
        'alpha activation after switching back',
      );
      expect(
        alphaWindow.leaks,
        `bravo rows must never render while alpha is active (window of ${alphaWindow.window.length} samples)`,
      ).toEqual([]);
      await expect(
        page.getByRole('main').getByText(PROJECT_NAME_B),
      ).toHaveCount(0);

      // Oracle power proof (Node-side, no browser): the reduction must
      // flag a KNOWN wrong-home injection inside the window, must NOT flag
      // the same observation BEFORE the boundary (old home is not a leak),
      // and must refuse vacuous windows (no boundary / no positive states).
      const synthetic: ConnectionSample[] = [
        {
          time: switchClickTime - 1000,
          documentId: 1,
          chip: 'Connected · Default',
          verifying: false,
          alphaProject: true,
          bravoProject: false,
        },
        {
          time: switchClickTime + 1000,
          documentId: 1,
          chip: `Connected · ${BRAVO_REPORTED_NAME}`,
          verifying: false,
          alphaProject: true,
          bravoProject: true,
        },
        {
          time: switchClickTime + 2000,
          documentId: 1,
          chip: `Connected · ${BRAVO_REPORTED_NAME}`,
          verifying: false,
          alphaProject: false,
          bravoProject: true,
        },
      ];
      expect(
        reduceActivationWindow(
          synthetic,
          (sample) => sample.chip.includes(BRAVO_REPORTED_NAME),
          (sample) => sample.bravoProject,
          'Alpha home authority collision',
          switchClickTime,
        ).leaks,
        'the oracle must flag a known wrong-home row inside the activation window',
      ).toHaveLength(1);
      expect(
        () =>
          reduceActivationWindow(
            synthetic.slice(0, 1),
            (sample) => sample.chip.includes(BRAVO_REPORTED_NAME),
            (sample) => sample.bravoProject,
            'Alpha home authority collision',
            switchClickTime,
          ),
        'the oracle must refuse a window with no activation boundary',
      ).toThrow();
      expect(
        () =>
          reduceActivationWindow(
            [
              {
                time: switchClickTime + 1000,
                documentId: 1,
                chip: `Connected · ${BRAVO_REPORTED_NAME}`,
                verifying: true,
                alphaProject: false,
                bravoProject: false,
              },
            ],
            (sample) => sample.chip.includes(BRAVO_REPORTED_NAME),
            (sample) => sample.bravoProject,
            'Alpha home authority collision',
            switchClickTime,
          ),
        'the oracle must refuse a window with no positive observation of the active home',
      ).toThrow();

      // Evidence retention for the caller (optional, mirroring the guest
      // acceptance suite's pattern).
      const evidenceDir = process.env.STATION_CLIENT_AUTHORITY_EVIDENCE_DIR;
      if (evidenceDir) {
        mkdirSync(evidenceDir, { recursive: true });
        for (const name of [
          'client-authority-own-address-fallback.png',
          'client-authority-bravo-switch-dark.png',
          'client-authority-bravo-narrow-light.png',
        ]) {
          cpSync(testInfo.outputPath(name), join(evidenceDir, name));
        }
      }
    });

    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires fixture destructuring before testInfo
    test('a destination that disallows this page’s origin: browser connection help, no access request', async ({}, testInfo) => {
      // Starts a third Station, so it gets the startup budget beforeAll has.
      testInfo.setTimeout(420_000);
      const alpha = stations.alpha!;
      const page = continuityPage!;
      expect(
        page.isClosed(),
        'the previous case’s page must still be open',
      ).toBe(false);
      // charlie allows only its own UI, so this page's origin is not one it
      // answers to. It is recorded before the start so afterAll owns it.
      const charlie = await allocateLiveStation(
        'station-client-authority-',
        'client-authority-charlie',
      );
      stations.charlie = charlie;
      try {
        await startStation(charlie, true, {
          logFile: testInfo.outputPath(`${charlie.instance}.log`),
          environment: {
            ...sanitizedLaunchEnvironment(),
            ALLOWED_ORIGINS: charlie.ui,
          },
        });
      } catch (error) {
        suiteFailed = true;
        throw error;
      }

      // Back on the Station this page was served from, as a phone.
      await page.goto(`${alpha.ui}/projects/${PROJECT_SLUG}`);
      await expectProjectRowVisible(page, PROJECT_NAME_A);
      const accessRequestPosts: string[] = [];
      const failedIdentityReads: string[] = [];
      page.on('request', (request) => {
        if (
          request.method() === 'POST' &&
          new URL(request.url()).pathname.endsWith('/pairing/access-request')
        )
          accessRequestPosts.push(request.url());
      });
      page.on('requestfailed', (request) => {
        if (new URL(request.url()).origin === charlie.api)
          failedIdentityReads.push(request.url());
      });
      const dialog = await openConnectStationFromMobileMenu(page);
      await dialog
        .getByRole('textbox', { name: 'Station address', exact: true })
        .fill(charlie.api);
      await dialog
        .getByRole('button', { name: 'Continue', exact: true })
        .click();

      // The browser cannot read charlie's refusal, so the dialog says what
      // the page can do: ask the operator to allow it, or open the Station
      // directly.
      const help = dialog.getByRole('region', {
        name: 'Browser connection help',
      });
      await expect(
        help,
        'a destination that refuses this page is explained, not offered an access request',
      ).toBeVisible({ timeout: 30_000 });
      await expect(
        help.getByText(`--allowed-origin=${alpha.ui}`),
        'the help names the origin the operator must allow',
      ).toBeVisible();
      await expect(
        help.getByText('Station didn’t send an access request.'),
      ).toBeVisible();
      await expect(
        help.getByRole('link', {
          name: 'open the destination Station directly',
        }),
        'the help link targets the Station that was named',
      ).toHaveAttribute('href', charlie.api);
      await expect(
        dialog.getByRole('button', {
          name: 'Request selected access',
          exact: true,
        }),
        'an unidentified destination offers no access choices',
      ).toHaveCount(0);
      await expect(
        dialog.getByRole('button', { name: 'Request access', exact: true }),
      ).toHaveCount(0);
      expect(
        failedIdentityReads.length,
        'the browser’s identity read of charlie must really have been refused',
      ).toBeGreaterThan(0);
      expect(
        accessRequestPosts,
        'no access request is emitted from this page',
      ).toEqual([]);
      await page.screenshot({
        path: testInfo.outputPath(
          'client-authority-browser-connection-help.png',
        ),
        fullPage: true,
      });
    });

    test('local browser reviews a task connection before the receiving Station approves', async ({
      browser,
    }, testInfo) => {
      const sender = stations.alpha!;
      const receiver = stations.bravo!;
      const context = await browser.newContext({
        storageState: { cookies: [], origins: [] },
      });
      openContexts.push(context);
      const page = await context.newPage();
      const preview = await fetch(
        `${sender.api}/api/feature-previews/owner-task-connections`,
        {
          method: 'PUT',
          headers: operatorHeadersFor(sender),
          body: JSON.stringify({ enabled: true }),
        },
      );
      expect(preview.status).toBe(200);
      const pending = async () => {
        const response = await fetch(`${receiver.api}/api/pairing/requests`, {
          headers: operatorHeadersFor(receiver),
        });
        expect(response.status).toBe(200);
        const { requests } = (await response.json()) as {
          requests: Array<{ kind: string; status: string; requestId: string }>;
        };
        return requests.filter(
          (request) =>
            request.status === 'pending' && request.kind === 'delegation',
        );
      };
      await pairBrowser(page, {
        root: process.cwd(),
        instance: sender.instance,
        serverPort: sender.serverPort,
        uiOrigin: sender.ui,
      });
      await page.goto(`${sender.ui}/station/other-stations`);
      const setup = page.getByRole('button', { name: 'Connect for tasks' });
      await expect(setup).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('Set up from a terminal')).toHaveCount(0);
      const dialog = page.getByRole('dialog', { name: 'Connect a Station' });
      const identifyReceiver = async () => {
        await setup.click();
        await dialog
          .getByRole('textbox', { name: 'Station address', exact: true })
          .fill(receiver.api);
        await dialog
          .getByRole('button', { name: 'Continue', exact: true })
          .click();
      };
      await identifyReceiver();
      await expect(
        dialog.getByRole('checkbox', { name: /Let .* send work to/ }),
      ).toBeChecked();
      await expect(
        dialog.getByRole('checkbox', { name: /from this device/ }),
      ).not.toBeChecked();
      await dialog
        .getByRole('textbox', { name: /Fleet name/ })
        .fill('Bravo runner');
      await dialog
        .getByRole('button', { name: 'Request selected access' })
        .click();
      const newTab = context.waitForEvent('page');
      await dialog.getByRole('button', { name: 'Review in a new tab' }).click();
      const review = await newTab;
      const approveSender = review.getByRole('button', {
        name: 'Request task access',
      });
      await expect(approveSender).toBeVisible();
      expect(new URL(review.url()).origin).not.toBe(sender.ui);
      await expect(
        review.getByText(receiver.api, { exact: true }),
      ).toBeVisible();
      expect(await pending()).toHaveLength(0);
      await review.screenshot({
        path: testInfo.outputPath('task-connection-sender-review.png'),
      });
      await approveSender.click();
      const number = dialog.locator('.match-number__value');
      await expect(number).toHaveText(/^\d{3}\s\d{3}$/, { timeout: 30_000 });
      await review.close();
      const requests = await pending();
      expect(requests).toHaveLength(1);
      const matchNumber = ((await number.textContent()) ?? '').replace(
        /\s/g,
        '',
      );
      // The sender has approved but the receiver has not. Reloading must
      // recover the exact request without another review or a second grant.
      await page.reload();
      await expect(setup).toBeVisible({ timeout: 30_000 });
      await identifyReceiver();
      await expect(number).toHaveText(
        `${matchNumber.slice(0, 3)} ${matchNumber.slice(3)}`,
        { timeout: 30_000 },
      );
      expect(await pending()).toEqual(requests);
      const confirm = await fetch(
        `${receiver.api}/api/pairing/requests/${requests[0].requestId}/confirm`,
        {
          method: 'POST',
          headers: operatorHeadersFor(receiver),
          body: JSON.stringify({ matchNumber }),
        },
      );
      expect(confirm.status).toBe(200);
      await dialog.getByRole('button', { name: 'Check approval' }).click();
      await expect(dialog.getByText('Task connection saved.')).toBeVisible({
        timeout: 30_000,
      });
      await dialog.getByRole('button', { name: 'Done' }).click();
      await expect(page).toHaveURL(`${sender.ui}/station/other-stations`);
      const row = page
        .getByRole('main')
        .locator('.station-peer-row')
        .filter({ hasText: 'Bravo runner' });
      await expect(row).toBeVisible({ timeout: 15_000 });
      await expect(row).toContainText(receiver.api);
      await expect(row).toContainText('Task access saved');
      await expect(
        page.getByRole('button', { name: 'Review Station connection' }),
      ).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath('task-connection-granted.png'),
      });
      await expect(
        row.getByRole('button', { name: /Remove task connection/ }),
      ).toHaveCount(0);
      const listPeers = async () => {
        const list = await fetch(`${sender.api}/api/environments/peers`, {
          headers: operatorHeadersFor(sender),
        });
        expect(list.status).toBe(200);
        const { data } = (await list.json()) as {
          data: Array<{
            label: string;
            environmentId: string;
            removalRevision: string;
          }>;
        };
        return data.filter((peer) => peer.label === 'Bravo runner');
      };
      const peers = await listPeers();
      expect(peers).toHaveLength(1);
      const peer = peers[0]!;
      expect(peer).not.toHaveProperty('credential');
      expect(peer.removalRevision).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const remove = await fetch(
        `${sender.api}/api/environments/peers/${encodeURIComponent(peer.environmentId)}/revisions/${peer.removalRevision}`,
        { method: 'DELETE', headers: operatorHeadersFor(sender) },
      );
      expect(remove.status).toBe(200);
      expect(await listPeers()).toHaveLength(0);
      await page.reload();
      await expect(
        page.getByText(/connected a Station for tasks yet/),
      ).toBeVisible({ timeout: 30_000 });

      // Forgetting the connection never revokes the receiver's grant.
      const devices = await fetch(`${receiver.api}/api/pairing/devices`, {
        headers: operatorHeadersFor(receiver),
      });
      expect(devices.status).toBe(200);
      const inventory = (await devices.json()) as {
        devices: Array<{
          id: string;
          kind: string;
          revokedAt: number | null;
          viewerCanRevoke?: boolean;
        }>;
      };
      const grants = inventory.devices.filter(
        (device) => device.kind === 'delegation' && device.revokedAt === null,
      );
      expect(grants).toHaveLength(1);
      const grant = grants[0]!;
      expect(grant.viewerCanRevoke).toBe(true);
      const revoke = await fetch(
        `${receiver.api}/api/pairing/devices/${encodeURIComponent(grant.id)}`,
        { method: 'DELETE', headers: operatorHeadersFor(receiver) },
      );
      expect(revoke.status).toBe(200);
      expect(await revoke.json()).toMatchObject({
        id: grant.id,
        revokedAt: expect.any(Number),
      });
    });
  });
