#!/usr/bin/env node
/**
 * Starts the server of a finished macOS app alone, with the Node the app
 * brings, and asks it for its public handshake. Exits 1, with what the server
 * said, when it does not answer.
 *
 *   node scripts/packaged-server-start.mjs <app.tar.gz | folder with the .app>
 *
 * It gets an empty home of its own, ports the system chooses and none of the
 * caller's environment, so it neither finds a person's Station nor a job's
 * tokens.
 */
// TODO(2027-01-08): the Nightly only reports this for now, so that a fault of
// the check itself holds nobody back. Once its job "The Mac app's server
// starts" has been green for a week, stop offering a desktop app whose server
// does not start as an update. Everything else of that Nightly still goes out,
// and the run's summary says why the app did not. The same goes for the
// installed Windows app (`desktop-app-start`), a week after its own first run.
import { spawn } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const STARTS_WITHIN_MS = 60_000;
const ANSWERS_WITHIN_MS = 10_000;
const ENDS_WITHIN_MS = 10_000;

function onlyApp(folder) {
  const apps = readdirSync(folder).filter((name) => name.endsWith('.app'));
  if (apps.length !== 1)
    throw new Error(`expected one app, found ${apps.length}`);
  return join(folder, apps[0]);
}

/** Its last lines; a line of a bundled file can be megabytes long. */
const lastWords = (text) =>
  text
    .split('\n')
    .map((line) => line.trim().slice(0, 300))
    .filter(Boolean)
    .slice(-20)
    .join('\n');

async function answer(port) {
  const response = await fetch(
    `http://127.0.0.1:${port}/.well-known/station/v1`,
    { redirect: 'error', signal: AbortSignal.timeout(ANSWERS_WITHIN_MS) },
  );
  const handshake = await response.json();
  if (response.status !== 200 || typeof handshake?.environmentId !== 'string')
    throw new Error(`HTTP ${response.status} without a Station's handshake`);
}

/** Resolves with the milliseconds until the answer, or throws the reason. */
export async function startPackagedServer(
  app,
  { startsWithin = STARTS_WITHIN_MS } = {},
) {
  // Laid out as `desktop_node_executable` and `build_sidecar_command` expect.
  const node = join(app, 'Contents', 'MacOS', 'station-node');
  const resources = join(app, 'Contents', 'Resources');
  accessSync(node, constants.X_OK);
  const root = mkdtempSync(join(tmpdir(), 'station-packaged-server-'));
  const home = join(root, 'person');
  const stationHome = join(root, 'station', 'instances', 'alone');
  for (const folder of [home, stationHome])
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  // A file, not a pipe: Node prints the source line of a fatal error first, and
  // one of a bundled server fills a pipe before the error itself is written.
  const errors = join(root, 'errors.log');
  const errorsFile = openSync(errors, 'w');
  const began = Date.now();
  const server = spawn(
    node,
    [join(resources, 'dist-server', 'command-station.js')],
    {
      cwd: resources,
      env: {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: home,
        USER: 'station-check',
        LOGNAME: 'station-check',
        TMPDIR: tmpdir(),
        STATION_HOME: stationHome,
        STATION_ROOT: join(root, 'station'),
        STATION_HOST: '127.0.0.1',
        STATION_INSTANCE_ID: 'alone',
        STATION_STDOUT_HANDSHAKE: '1',
        STATION_STDOUT_LOGS: '0',
        STATION_DISABLE_LOGIN_PATH_RESOLVE: '1',
        PORT: '0',
        STATION_PORT_MODE: 'auto',
      },
      stdio: ['ignore', 'pipe', errorsFile],
      windowsHide: true,
    },
  );
  closeSync(errorsFile);
  let said = '';
  let over;
  server.stdout.on('data', (data) => {
    said = (said + data).slice(-100_000);
  });
  const ended = new Promise((done) => {
    server.on('error', (error) => done((over = String(error))));
    server.on('close', (code, signal) =>
      done((over ??= `it ended with ${signal ?? `code ${code}`}`)),
    );
  });
  try {
    let port;
    while (!port) {
      port = /"port":\s*(\d+)/.exec(said)?.[1];
      if (over) throw new Error(over);
      if (!port && Date.now() - began > startsWithin)
        throw new Error(`it named no port within ${startsWithin / 1000} s`);
      if (!port) await sleep(50);
    }
    await answer(port).catch((error) => {
      throw new Error(`port ${port} gave no answer: ${error.message}`);
    });
    return Date.now() - began;
  } catch (error) {
    // What it still says while it ends belongs to the reason.
    await Promise.race([ended, sleep(200)]);
    throw new Error(
      `The app's server did not start: ${error.message}\n${lastWords(readFileSync(errors, 'utf8'))}`,
    );
  } finally {
    // Only the process started here, by its own handle.
    if (!over) server.kill();
    if ((await Promise.race([ended, sleep(ENDS_WITHIN_MS)])) === undefined) {
      server.kill('SIGKILL');
      await ended;
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function main(given) {
  if (!given) throw new Error('Name the app archive or the folder it is in.');
  const path = resolve(given);
  if (!path.endsWith('.tar.gz')) return startPackagedServer(onlyApp(path));
  const folder = mkdtempSync(join(tmpdir(), 'station-packaged-app-'));
  try {
    execFileSyncBounded('tar', ['-xzf', path, '-C', folder]);
    return await startPackagedServer(onlyApp(folder));
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (invokedDirectly(import.meta.url))
  main(process.argv[2]).then(
    (ms) =>
      console.log(
        `The app's server started alone and answered after ${(ms / 1000).toFixed(1)} s.`,
      ),
    (error) => {
      console.error(error.message);
      process.exitCode = 1;
    },
  );
