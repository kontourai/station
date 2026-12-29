/**
 * The packaged app's own files: Home stands, the pages that load late open,
 * and a page opened while Station does not answer comes back by itself.
 *
 * The browser specs load the interface over HTTP. The app reads it from inside
 * its bundle (`tauri://`), so only this shows that every file arrives there.
 * Everything is real: the packaged WebView, the server the app starts itself,
 * and a Project on disk. Nothing is sent to an engine.
 *
 * `STATION_TAURI_E2E_OLDER_BINARY` names the same app from an older version. It
 * then runs first, as before an update: both share what the WebView keeps,
 * because the app's identifier decides where that is.
 *
 * NOT shown here: a signed release build, and the updater. The times are a
 * hint only, since the computer they are taken on is shared.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  createStationTempDirSync,
  removeStationTempDirSync,
} from '@kontourai/station-shared/temp-dir';
import {
  type DirectWebDriver,
  startTauriShellFixture,
  type TauriShellFixture,
  webDriverFailureKind,
} from './direct-webdriver.js';
import {
  captureSidecarExit,
  packagedShell,
} from './packaged-start-diagnostic.js';
import {
  type HomeStep,
  MISSING,
  onScreen,
  waitFor,
  waitForHome,
} from './packaged-start-page.js';
import { VisibilityDeadline } from './report-visible.js';

const OUTPUT = resolve(
  import.meta.dirname,
  '../../.kontourai/tauri-shell-e2e/packaged-start',
);
const PROJECT = { slug: 'trail-notes', name: 'Trail Notes' };
const PROJECT_PATH = `/projects/${PROJECT.slug}`;
/** Longer than any part takes to load, shorter than anyone would wait. */
const CUT_MS = 8_000;

/** A page of the app, by the words only its own content brings. */
const LATE_PAGES = [
  { press: 'Automations', shows: 'New automation' },
  { press: 'Settings', shows: 'Your account' },
  // Home may name the Project too, so its address counts as well.
  { press: PROJECT.name, shows: PROJECT.name, at: PROJECT_PATH },
  { open: `${PROJECT_PATH}/files`, shows: 'elevation.ts' },
] as const;

type Role = 'older' | 'current' | 'reopen';
type StartupReport = {
  launches: Array<{
    role: Role;
    cleanupConfirmed: boolean;
    scriptTimeoutCount: number;
    scriptTimeouts: Array<{
      step: HomeStep | 'revision' | 'verified';
      afterMs: number;
      durationMs: number;
    }>;
    stage: 'launch' | 'webdriver' | 'home' | 'revision' | 'verified';
  }>;
  failure?: {
    homeStep?: HomeStep;
    errorKind: string;
    server?: Awaited<ReturnType<typeof captureSidecarExit>>;
    logDirectory?: boolean;
    serviceDirectory?: boolean;
  };
  starts: Array<{ role: Role; version: string; homeAfterMs: number }>;
};
type CurrentStartup = StartupReport & {
  outcome: 'blocked' | 'running' | 'passed' | 'failed';
  webViewDataMayPersist: true;
};
const result: StartupReport & {
  shell: 'preflight' | 'node24';
  requestedOlder: boolean;
  currentStartup?: CurrentStartup;
  pages: Array<{ version: string; page: string; afterMs: number }>;
  cut?: { seen: string[]; backAfterMs: number };
} = {
  shell: 'preflight',
  requestedOlder: Boolean(
    process.env.STATION_TAURI_E2E_OLDER_SHA ||
      process.env.STATION_TAURI_E2E_OLDER_BINARY,
  ),
  launches: [],
  starts: [],
  pages: [],
};

const usedPorts = new Set<number>();
const usedHomes = new Set<string>();

function addProject({ stationHome }: { stationHome: string }) {
  assert.ok(!usedHomes.has(stationHome), 'The Station home was reused.');
  usedHomes.add(stationHome);
  const folder = join(stationHome, '..', '..', 'trail-notes');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'elevation.ts'), 'export const metres = 160;\n');
  const home = join(stationHome, 'projects', PROJECT.slug);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const now = new Date().toISOString();
  writeFileSync(
    join(home, 'project.json'),
    `${JSON.stringify({
      id: '5d1f7c1e-6a2b-4f6e-9a57-2f3f6b1c7a10',
      ...PROJECT,
      workingDirectory: folder,
      knowledgeNamespaces: [],
      createdAt: now,
      updatedAt: now,
    })}\n`,
    { mode: 0o600 },
  );
}

async function photograph(driver: DirectWebDriver, name: string) {
  writeFileSync(join(OUTPUT, `${name}.png`), await driver.screenshot());
}

function isAt(driver: DirectWebDriver, path: string) {
  return driver.execute((wanted) => location.pathname === wanted, path);
}

/** A real press on an entry of the navigation. */
async function press(driver: DirectWebDriver, name: string) {
  let entry: string | undefined;
  await driver.waitUntil(
    async () => {
      const marked = await driver.execute((wanted) => {
        for (const old of document.querySelectorAll('[data-packaged-start]'))
          old.removeAttribute('data-packaged-start');
        const found = Array.from(
          document.querySelectorAll<HTMLElement>('nav a, nav button'),
        ).find(
          (element) =>
            element.getBoundingClientRect().width > 0 &&
            (element.getAttribute('aria-label') === wanted ||
              element.innerText.trim() === wanted),
        );
        found?.setAttribute('data-packaged-start', '');
        return Boolean(found);
      }, name);
      if (marked) entry = await driver.findElement('[data-packaged-start]');
      return Boolean(entry);
    },
    { timeout: 30_000, timeoutMsg: `The navigation has no "${name}".` },
  );
  await driver.clickElement(entry!);
}

async function start(
  binary: string,
  role: Role,
  env: Record<string, string>,
  report: StartupReport = result,
): Promise<{
  fixture: TauriShellFixture;
  version: string;
}> {
  const launch: (typeof result.launches)[number] = {
    role,
    cleanupConfirmed: false,
    stage: 'launch',
    scriptTimeoutCount: 0,
    scriptTimeouts: [],
  };
  report.launches.push(launch);
  const chosen = process.env.STATION_TAURI_E2E_BINARY;
  process.env.STATION_TAURI_E2E_BINARY = binary;
  const began = performance.now();
  let fixture: TauriShellFixture;
  try {
    fixture = await startTauriShellFixture({
      env,
      usedPorts,
      separateStartupLogs: report !== result,
      onCleanupConfirmed: () => {
        launch.cleanupConfirmed = true;
      },
      onProcessStarted: () => {
        launch.stage = 'webdriver';
      },
      seedRemoteProfile: false,
      beforeLaunch: addProject,
    });
  } finally {
    process.env.STATION_TAURI_E2E_BINARY = chosen;
  }
  let homeStep: HomeStep | undefined;
  try {
    const { driver } = fixture;
    driver.onScriptTimeout = (started, durationMs) => {
      const step = launch.stage === 'home' ? homeStep : launch.stage;
      if (!step || step === 'launch' || step === 'webdriver') return;
      launch.scriptTimeoutCount = launch.scriptTimeouts.push({
        step,
        afterMs: Math.round(started - began),
        durationMs: Math.round(durationMs),
      });
    };
    launch.stage = 'home';
    await waitForHome(driver, (step) => {
      homeStep = step;
    });
    const homeAfterMs = Math.round(performance.now() - began);
    launch.stage = 'revision';
    const version = await driver.execute(
      () =>
        document
          .querySelector('meta[name="station-build-commit"]')
          ?.getAttribute('content') ?? '',
    );
    assert.match(version, /^[0-9a-f]{7,40}$/u, 'the page names its version');
    const expected =
      role === 'older'
        ? process.env.STATION_TAURI_E2E_OLDER_SHA
        : process.env.STATION_TAURI_E2E_SOURCE_SHA;
    if (role !== 'older' || expected)
      assert.ok(expected?.startsWith(version), 'unexpected packaged revision');
    launch.stage = 'verified';
    report.starts.push({ role, version, homeAfterMs });
    await photograph(
      driver,
      report === result ? `home-${version}` : `current-startup-${version}`,
    );
    return { fixture, version };
  } catch (error) {
    fixture.driver.onScriptTimeout = undefined;
    try {
      report.failure = {
        homeStep: launch.stage === 'home' ? homeStep : undefined,
        errorKind:
          error instanceof VisibilityDeadline
            ? 'visibility deadline'
            : webDriverFailureKind(error),
        server: await captureSidecarExit(fixture.driver),
        logDirectory: existsSync(join(fixture.stationHome, 'logs', 'server')),
        serviceDirectory: existsSync(join(fixture.stationHome, 'service')),
      };
    } finally {
      await fixture.stop();
    }
    throw error;
  }
}

async function openLatePages(driver: DirectWebDriver, version: string) {
  for (const page of LATE_PAGES) {
    const name = 'press' in page ? page.press : 'Files';
    const began = Date.now();
    if ('press' in page) await press(driver, page.press);
    else await driver.navigateApp(page.open);
    await waitFor(
      driver,
      name,
      async (words) =>
        words.includes(page.shows) &&
        (!('at' in page) || (await isAt(driver, page.at))),
    );
    result.pages.push({ version, page: name, afterMs: Date.now() - began });
    await photograph(
      driver,
      `${name.toLowerCase().replaceAll(' ', '-')}-${version}`,
    );
  }
}

/** The app's own server, found by the port only it listens on. */
function serverProcesses(port: number) {
  const pids = execFileSync(
    'lsof',
    ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'],
    { encoding: 'utf8', windowsHide: true },
  )
    .split('\n')
    .filter(Boolean)
    .map(Number);
  assert.ok(pids.length > 0, 'the app started no server');
  return pids;
}

/**
 * Station stops answering while a page nobody has opened yet is pressed. The
 * server is paused, not ended, so requests hang as on a lost connection. The
 * page must show something all along and be complete afterwards, unasked.
 */
async function openWhileCut(fixture: TauriShellFixture) {
  const { driver } = fixture;
  const pids = serverProcesses(fixture.serverPort);
  const seen = new Set<string>();
  let blank = 0;
  for (const pid of pids) process.kill(pid, 'SIGSTOP');
  try {
    await press(driver, PROJECT.name);
    const until = Date.now() + CUT_MS;
    while (Date.now() < until) {
      const words = await onScreen(driver);
      // One look may fall between two pages; an empty page stays empty.
      blank = words ? 0 : blank + 1;
      assert.ok(blank < 4, 'the page stayed empty while Station was away');
      seen.add(!words ? 'blank' : MISSING.test(words) ? 'missing' : 'visible');
      await driver.pause(500);
    }
    await photograph(driver, 'cut');
  } finally {
    for (const pid of pids) process.kill(pid, 'SIGCONT');
  }
  const back = Date.now();
  await waitFor(
    driver,
    'The Project after the cut',
    async (words) =>
      words.includes(PROJECT.name) && (await isAt(driver, PROJECT_PATH)),
  );
  result.cut = { seen: [...seen], backAfterMs: Date.now() - back };
  await photograph(driver, 'after-the-cut');
}

function saveResult() {
  writeFileSync(
    join(OUTPUT, 'result.json'),
    `${JSON.stringify(result, null, 2)}\n`,
  );
}

// The Station home is new. WebKit can retain data under the shared bundle
// identifier. This answers only whether the current build reaches Home.
async function observeCurrentStartup(
  binary: string,
  env: Record<string, string>,
) {
  const report: CurrentStartup = {
    launches: [],
    starts: [],
    webViewDataMayPersist: true,
    outcome: result.launches[0]?.cleanupConfirmed ? 'running' : 'blocked',
  };
  result.currentStartup = report;
  saveResult();
  if (report.outcome === 'blocked') return;
  try {
    const { fixture } = await start(binary, 'current', env, report);
    await fixture.stop();
    assert.ok(report.launches[0]?.cleanupConfirmed, 'Cleanup not confirmed.');
    report.outcome = 'passed';
  } catch (error) {
    report.failure ??= { errorKind: webDriverFailureKind(error) };
    report.outcome = 'failed';
  }
}

async function main() {
  if (process.platform !== 'darwin')
    throw new Error('The packaged start is checked on macOS.');
  rmSync(OUTPUT, { recursive: true, force: true });
  mkdirSync(OUTPUT, { recursive: true });
  const binary = process.env.STATION_TAURI_E2E_BINARY;
  assert.ok(binary, 'STATION_TAURI_E2E_BINARY is required.');
  const shell = createStationTempDirSync('packaged-shell');
  try {
    const env = packagedShell(shell);
    result.shell = 'node24';
    let before: string | undefined;
    const older = process.env.STATION_TAURI_E2E_OLDER_BINARY;
    if (result.requestedOlder) {
      assert.ok(older, 'Missing requested older binary.');
      try {
        const { fixture, version } = await start(older, 'older', env);
        before = version;
        try {
          await openLatePages(fixture.driver, version);
        } catch (error) {
          result.failure = { errorKind: webDriverFailureKind(error) };
          throw error;
        } finally {
          await fixture.stop();
        }
      } catch (error) {
        result.failure ??= { errorKind: webDriverFailureKind(error) };
        await observeCurrentStartup(binary, env);
        throw error;
      }
    }

    const first = await start(binary, 'current', env);
    try {
      assert.notEqual(first.version, before, 'the older page is still shown');
      await openLatePages(first.fixture.driver, first.version);
    } finally {
      await first.fixture.stop();
    }

    const second = await start(binary, 'reopen', env);
    try {
      await openWhileCut(second.fixture);
    } finally {
      await second.fixture.stop();
    }
  } finally {
    removeStationTempDirSync(shell);
    saveResult();
    console.log(JSON.stringify(result));
  }
}

main().catch(() => {
  console.error(
    'Packaged start failed. See the last recorded stage in result.json.',
  );
  process.exitCode = 1;
});
