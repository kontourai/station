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
 * It is a debug build, which takes Node from the login shell. So the packaged
 * server is started on its own first, then the app with an empty home, then the
 * scene: the first that fails names the cause (`packaged-server.ts`). After a
 * failure the folder of the pictures also has the app's and the server's logs,
 * each state the server went through, and the processes and ports.
 *
 * NOT shown here: a signed release build, and the updater. The times are a
 * hint only, since the computer they are taken on is shared.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type DirectWebDriver,
  startTauriShellFixture,
  type TauriShellFixture,
} from './direct-webdriver.js';
import {
  forPublic,
  loginShellNode,
  processesAndPorts,
  type ServerStart,
  shellThatFindsNode,
  startServerAlone,
} from './packaged-server.js';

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

/** What the app says when a part or a page did not arrive. */
const MISSING =
  /Couldn.t (?:load|open)|Trying again|Station was updated since you opened it|Reload Station/u;

/** The states the app's own server went through, as the app reports them. */
interface ServerState {
  phase?: string;
  attempt?: number;
  generation?: number;
  port?: number;
  lastExitCode?: number;
  message?: string;
  detail?: string;
  desktopLogPath?: string;
  error?: string;
}

const result: {
  servers: ServerStart[];
  /** What the app did with the login shell as it is, when that has no Node. */
  asIs?: string;
  states: Record<string, ServerState[]>;
  starts: Array<{ version: string; homeAfterMs: number }>;
  pages: Array<{ version: string; page: string; afterMs: number }>;
  cut?: { seen: string[]; backAfterMs: number };
} = { servers: [], states: {}, starts: [], pages: [] };

type ShellEnv = Record<string, string>;

function addProject({ stationHome }: { stationHome: string }) {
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

/** The page's own words, or the names of what it shows while it loads. */
function onScreen(driver: DirectWebDriver) {
  return driver.execute(() => {
    const main = document.querySelector<HTMLElement>('main');
    if (!main) return '';
    const waiting = Array.from(
      main.querySelectorAll('[role="status"], [aria-busy="true"]'),
      (element) => element.getAttribute('aria-label') ?? '',
    );
    return [main.innerText, ...waiting].join(' ').replace(/\s+/gu, ' ').trim();
  });
}

async function photograph(driver: DirectWebDriver, name: string) {
  writeFileSync(join(OUTPUT, `${name}.png`), await driver.screenshot());
}

async function waitFor(
  driver: DirectWebDriver,
  what: string,
  isThere: (words: string) => boolean | Promise<boolean>,
) {
  let last = '';
  try {
    await driver.waitUntil(
      async () => {
        last = await onScreen(driver);
        return !MISSING.test(last) && (await isThere(last));
      },
      { timeout: 60_000, timeoutMsg: `${what} did not open.` },
    );
  } catch (error) {
    await photograph(driver, 'failed').catch(() => {});
    throw new Error(`${String(error)} It showed: ${last.slice(0, 600)}`);
  }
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

function serverState(driver: DirectWebDriver): Promise<ServerState> {
  return driver.executeAsync((done: (state: ServerState) => void) => {
    const { __TAURI_INTERNALS__: app } = window as unknown as {
      __TAURI_INTERNALS__: { invoke(name: string): Promise<ServerState> };
    };
    app
      .invoke('bundled_server_status')
      .then(done, (error) => done({ error: String(error) }));
  });
}

/** Notes each new state until the server runs or the app has given up. */
async function watchServer(driver: DirectWebDriver, scene: string) {
  const states: ServerState[] = [];
  result.states[scene] = states;
  const until = Date.now() + 90_000;
  while (Date.now() < until) {
    // A busy page may miss one question; the next one asks again.
    const answer = await serverState(driver).catch(
      (error): ServerState => ({ error: forPublic(String(error)) }),
    );
    const { desktopLogPath: _path, ...state } = answer;
    const known = JSON.stringify(state);
    if (known !== JSON.stringify(states.at(-1))) states.push(state);
    if (/running|failed/iu.test(state.phase ?? '')) return;
    await driver.pause(250);
  }
}

/** What a failure leaves behind, before the fixture's home is removed. */
async function keepEvidence(fixture: TauriShellFixture, scene: string) {
  const keep = (name: string, text: string) =>
    writeFileSync(
      join(OUTPUT, `${scene}-${name}`),
      forPublic(text.slice(-400_000)),
    );
  keep('processes-and-ports.txt', processesAndPorts());
  const { desktopLogPath } = await serverState(fixture.driver).catch(
    (): ServerState => ({}),
  );
  if (desktopLogPath && existsSync(desktopLogPath))
    keep('desktop.log', readFileSync(desktopLogPath, 'utf8'));
  const logs = join(fixture.stationHome, 'logs');
  if (existsSync(logs))
    for (const name of readdirSync(logs))
      if (/\.(?:log|jsonl)$/u.test(name))
        keep(`server-${name}`, readFileSync(join(logs, name), 'utf8'));
  const app = join(OUTPUT, '..', 'app.log');
  if (existsSync(app)) keep('app.log', readFileSync(app, 'utf8'));
}

async function start(
  binary: string,
  scene: string,
  { project = true, env = {} }: { project?: boolean; env?: ShellEnv } = {},
): Promise<{
  fixture: TauriShellFixture;
  version: string;
}> {
  const chosen = process.env.STATION_TAURI_E2E_BINARY;
  process.env.STATION_TAURI_E2E_BINARY = binary;
  const began = Date.now();
  let fixture: TauriShellFixture;
  try {
    fixture = await startTauriShellFixture({
      seedRemoteProfile: false,
      env,
      beforeLaunch: project ? addProject : undefined,
    });
  } finally {
    process.env.STATION_TAURI_E2E_BINARY = chosen;
  }
  try {
    const { driver } = fixture;
    await driver.reportVisible();
    await watchServer(driver, scene);
    await waitFor(driver, 'Home', async () =>
      Boolean(await driver.findElement('main .start-composer textarea')),
    );
    const homeAfterMs = Date.now() - began;
    const version = await driver.execute(
      () =>
        document
          .querySelector('meta[name="station-build-commit"]')
          ?.getAttribute('content') ?? '',
    );
    assert.match(version, /^[0-9a-f]{7,40}$/u, 'the page names its version');
    result.starts.push({ version, homeAfterMs });
    await photograph(driver, `${scene}-${version}`);
    return { fixture, version };
  } catch (error) {
    await keepEvidence(fixture, scene).catch((lost) => console.error(lost));
    await fixture.stop();
    throw error;
  }
}

/**
 * Starts the server and the app from the least to the most of what the scene
 * adds. Returns the environment in which the app finds a fitting Node.
 */
async function findCause(binary: string): Promise<ShellEnv> {
  for (const [how, node] of [
    ["the login shell's Node, as a debug app takes it", loginShellNode()],
    ["this check's own Node", process.execPath],
  ] as const) {
    result.servers.push(await startServerAlone(binary, node, how));
    console.log(JSON.stringify(result.servers.at(-1)));
  }
  const [asTheApp, asItShould] = result.servers;
  if (!asItShould!.started)
    throw new Error('The packaged server does not start on its own either.');
  let env: ShellEnv = {};
  try {
    const { fixture } = await start(binary, 'empty-home', { project: false });
    await fixture.stop();
  } catch (error) {
    // Only a Node that does not fit explains this away.
    if (asTheApp!.started) throw error;
    result.asIs = forPublic(String(error));
    env = shellThatFindsNode();
    const { fixture } = await start(binary, 'empty-home-fitting-node', {
      project: false,
      env,
    });
    await fixture.stop();
  }
  return env;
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
  const { port } = await serverState(driver);
  assert.ok(port, 'the app names no port of its server');
  const pids = serverProcesses(port);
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
      seen.add(words.slice(0, 200));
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

async function main() {
  if (process.platform !== 'darwin')
    throw new Error('The packaged start is checked on macOS.');
  rmSync(OUTPUT, { recursive: true, force: true });
  mkdirSync(OUTPUT, { recursive: true });
  const binary = process.env.STATION_TAURI_E2E_BINARY;
  assert.ok(binary, 'STATION_TAURI_E2E_BINARY is required.');
  try {
    const env = await findCause(binary);
    let before: string | undefined;
    const older = process.env.STATION_TAURI_E2E_OLDER_BINARY;
    if (older) {
      const { fixture, version } = await start(older, 'older', { env });
      before = version;
      try {
        await openLatePages(fixture.driver, version);
      } finally {
        await fixture.stop();
      }
    }

    const first = await start(binary, 'home', { env });
    try {
      assert.ok(
        process.env.STATION_TAURI_E2E_SOURCE_SHA?.startsWith(first.version),
        `the app shows version ${first.version}, not the one just built`,
      );
      assert.notEqual(first.version, before, 'the older page is still shown');
      await openLatePages(first.fixture.driver, first.version);
    } finally {
      await first.fixture.stop();
    }

    const second = await start(binary, 'again', { env });
    try {
      await openWhileCut(second.fixture);
    } finally {
      await second.fixture.stop();
    }
  } finally {
    writeFileSync(
      join(OUTPUT, 'result.json'),
      `${forPublic(JSON.stringify(result, null, 2))}\n`,
    );
    console.log(forPublic(JSON.stringify(result)));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
