/**
 * Measures padding and alignment on the Gallery's screens.
 *
 *   node scripts/spacing-measure.mjs --instance=<name> --out=<dir>
 *     [--sizes=desktop,phone] [--screens=a,b] [--pages=4] [--resume]
 *
 * It runs tests/screenshots.spec.ts, so each screen has the Gallery's own data
 * and interactions, with `STATION_E2E_SPACING_DIR` set: that makes the capture
 * measure each screen (tests/helpers/spacing-audit.ts). A desktop screen loads
 * once and is measured at 1440, 834 and 2200 px; a phone screen at 390 px. One
 * theme per screen: colours don't move boxes.
 *
 * `--instance` names a disposable test Station that is already running from
 * this checkout; docs/guides/testing.md#padding-and-alignment has the command.
 * This never starts or stops one.
 *
 * The Gallery's own setup takes most of the time (it creates projects and
 * rooms); `--resume` skips the screens already in --out.
 *
 * At most four pages run at once, and it refuses to start while the one-minute
 * load average is above 100.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  extractE2EUiBootstrapToken,
  issueE2EBrowserSession,
  seedE2EEngineChoice,
  seedE2EFirstRunDecision,
  seedE2EUsageTelemetryDisclosure,
} from './run-e2e-suite.mjs';

const MAX_PAGES = 4;
const MAX_LOAD = 100;

/** `phone` (390 px), `desktop`, or null for the Gallery's in-between phones. */
function sizeOf(name) {
  if (/-(320|360|412)(-|$)/.test(name)) return null;
  return /(^|-)(mobile|phone|390)(-|$)/.test(name) ? 'phone' : 'desktop';
}

/** One entry per distinct screen of a size, dark where both themes exist. */
export function selectScreens(names, size) {
  const known = new Set(names);
  return names.filter((name) => {
    if (/(^|-)light(-|$)/.test(name)) {
      const dark = name.replace(/(^|-)light(-|$)/, '$1dark$2');
      if (known.has(dark)) return false;
    }
    return sizeOf(name) === size;
  });
}

/** Neighbouring screens share fixtures, so they stay in one shard. */
export function shard(names, count) {
  const shards = Array.from({ length: count }, () => []);
  const block = Math.max(1, Math.ceil(names.length / (count * 6)));
  names.forEach((name, index) => {
    shards[Math.floor(index / block) % count].push(name);
  });
  return shards.filter((entry) => entry.length > 0);
}

const measuredScreens = (out) =>
  new Set(
    readdirSync(out)
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.split('@')[0]),
  );

/** The running test Station's ports, home and credentials, with setup settled. */
async function signIn(instance) {
  if (!/^e2e-[a-z0-9-]+$/.test(instance))
    throw new Error('Name a disposable test Station: e2e-<name>.');
  const registry = JSON.parse(
    readFileSync(`.station/instances/${instance}.json`, 'utf8'),
  );
  const { baseDir: home, serverPort: server, uiPort: ui } = registry;
  const { credential } = JSON.parse(
    readFileSync(join(home, 'security/environment.json'), 'utf8'),
  );
  const link = execFileSyncBounded(
    './station',
    ['open', '--print', `--home=${home}`, `--instance=${instance}`],
    { encoding: 'utf8' },
  );
  const session = await issueE2EBrowserSession({
    uiPort: ui,
    token: extractE2EUiBootstrapToken(link),
  });
  const api = `http://localhost:${server}`;
  await seedE2EEngineChoice(api, credential);
  // The decision can be recorded once; an earlier run may have done it.
  const config = await fetch(`${api}/config/app`, {
    headers: { Authorization: `Bearer ${credential}` },
  });
  if (!config.ok)
    throw new Error(`Could not read ${instance}: HTTP ${config.status}`);
  const { data } = await config.json();
  if (data?.firstRun?.status !== 'completed')
    await seedE2EFirstRunDecision(api, credential);
  await seedE2EUsageTelemetryDisclosure(api, credential);
  return { server, ui, home, cred: credential, session };
}

async function main() {
  const { values } = parseArgs({
    options: {
      instance: { type: 'string' },
      out: { type: 'string' },
      sizes: { type: 'string', default: 'desktop,phone' },
      screens: { type: 'string' },
      pages: { type: 'string', default: String(MAX_PAGES) },
      resume: { type: 'boolean', default: false },
    },
  });
  if (!values.instance || !values.out)
    throw new Error('--instance and --out are required.');
  const [load] = loadavg();
  if (load > MAX_LOAD)
    throw new Error(
      `The load average is ${load.toFixed(0)}, above ${MAX_LOAD}. Try later.`,
    );
  const station = await signIn(values.instance);
  const pages = Math.min(MAX_PAGES, Number(values.pages) || MAX_PAGES);
  const map = JSON.parse(
    readFileSync(
      new URL('../tests/gallery-screen-sources.json', import.meta.url),
      'utf8',
    ),
  );
  const wanted = values.screens?.split(',');
  let failed = 0;
  for (const size of values.sizes.split(',')) {
    const out = resolve(values.out, size);
    mkdirSync(out, { recursive: true });
    const done = values.resume ? measuredScreens(out) : new Set();
    const all = Object.keys(map.screens);
    // Screens asked for by name are measured in the theme asked for.
    const names = (
      wanted
        ? wanted.filter((name) => all.includes(name) && sizeOf(name) === size)
        : selectScreens(all, size)
    ).filter((name) => !done.has(name));
    const started = performance.now();
    const codes = await Promise.all(
      shard(names, pages).map((screens, index) => {
        const work = join(out, `shard-${index + 1}`);
        mkdirSync(work, { recursive: true });
        const log = openSync(join(work, 'run.log'), 'w');
        const child = spawn(
          process.execPath,
          [
            'node_modules/@playwright/test/cli.js',
            'test',
            'tests/screenshots.spec.ts',
            '--project=screenshot',
            '--grep=build gallery',
            '--workers=1',
            '--retries=0',
            '--reporter=line',
            '--trace=off',
          ],
          {
            windowsHide: true,
            stdio: ['ignore', log, log],
            env: {
              ...process.env,
              PW_BASE_URL: `http://localhost:${station.ui}`,
              PW_API_BASE_URL: `http://localhost:${station.server}`,
              STATION_PORT: String(station.server),
              STATION_E2E_RUNNER: '1',
              STATION_E2E_HOST_CREDENTIAL: station.cred,
              STATION_E2E_BROWSER_SESSION_CREDENTIAL: station.session,
              STATION_E2E_HOME: station.home,
              STATION_E2E_ESTABLISHED_USER: '1',
              STATION_E2E_SYSTEM_STATUS_READY: '1',
              STATION_E2E_SCREENS: screens.join(','),
              STATION_E2E_GALLERY_DIR: join(work, 'gallery'),
              STATION_E2E_OUTPUT_DIR: join(work, 'results'),
              STATION_E2E_SPACING_DIR: out,
              STATION_E2E_SPACING_WIDTHS:
                size === 'desktop' ? '834,1440,2200' : '',
            },
          },
        );
        return new Promise((settle, fail) => {
          child.once('error', fail);
          child.once('close', (code) => settle(code));
        });
      }),
    );
    const measured = measuredScreens(out);
    const missing = names.filter((name) => !measured.has(name));
    failed += missing.length;
    console.log(
      `${size}: ${names.length - missing.length} of ${names.length} screens in ${((performance.now() - started) / 1000).toFixed(0)} s (exit ${codes.join(',')})`,
    );
    if (missing.length) console.log(`  not measured: ${missing.join(', ')}`);
  }
  if (failed) process.exitCode = 1;
}

if (invokedDirectly(import.meta.url)) await main();
