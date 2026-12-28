import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  browserObservations,
  evaluateCriticalBrowserEvidence,
  sourceIdentity,
} from './critical-browser-reporter.mjs';
import { isPrivateSpec } from './e2e-public-failures.mjs';
import { spawnSyncBounded } from './lib/bounded-capture.mjs';
import { isolatedRunnerEnv } from './lib/e2e-host-engines.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const browsers = ['chromium', 'webkit'];
const cases = {
  product: {
    'tests/workspace-search-exact-message.spec.ts': [
      'workspace search and Global find restore the selected historical message',
    ],
    'tests/settings.spec.ts': [
      'phone text size choices stay separate and persist after reload',
      'desktop sign-in opens Settings destinations and changes text size by keyboard',
    ],
    'tests/mobile-surface-sweep.spec.ts': [
      'the swept route list is exactly what the surface registry declares',
      'phone search accepts text without zooming on focus',
      'combined previews keep routes, Skills, search and text size usable',
      'the Station page pushes to a section and Back returns to its overview',
      'the Project views stack in the drawer and keep the 44px floor',
      'Agents and tool servers open a detail page and return to the same list',
      'Skills opens the shared detail sheet from the row edge and comes back',
    ],
    'tests/device-pairing-mobile.spec.ts': [
      'keeps direct pairing methods usable at 390px without an advanced detour',
      'pairs once, survives a phone browser restart, and revokes independently',
      'a browser offers no sample workspace, and the code form stays one tap away',
      'without a camera the manager types the code instead of scanning it',
      ...[320, 1280].map(
        (width) =>
          `production app entry has an honest setup fallback at ${width}px`,
      ),
    ],
  },
  extended: {
    'tests/voice-providers.spec.ts': [
      'dictation retries a denied microphone and appends once without sending',
    ],
  },
  'smoke-live': {
    'tests/paired-device-chat.spec.ts': [
      'a paired device sends a real message and receives a real streamed reply, with the principal resolved',
      'two clients receive matching SSE text and tools and reconnect without losing the answer',
    ],
  },
};

export function journeyContract(suite) {
  const journeys = Object.keys(cases[suite]).map((path) => ({ path }));
  const requiredObservations = journeys.flatMap(({ path }) =>
    cases[suite][path].map((title) => ({ path, title })),
  );
  return { journeys, requiredObservations };
}

export default class JourneyReporter {
  onBegin(_config, suite) {
    this.suite = suite;
  }

  onEnd(result) {
    writeFileSync(
      process.env.STATION_UI_JOURNEY_RESULTS,
      JSON.stringify({
        status: result.status,
        observations: browserObservations(this.suite),
      }),
      { flag: 'wx' },
    );
  }
}

export function evaluateJourney(suite, browser, report, identity) {
  const wrongBrowser = report.observations.filter(
    (test) => test.browser !== browser,
  );
  const verdict = evaluateCriticalBrowserEvidence(
    report.observations,
    report.status,
    journeyContract(suite),
    identity,
  );
  return {
    ...verdict,
    wrongBrowser,
    status: wrongBrowser.length ? 'NOT_VERIFIED' : verdict.status,
  };
}

/** The kept report is public: it does not say which private test is red. */
export function publicReport(report) {
  const shown = (test) =>
    isPrivateSpec(test.file ?? test.path) &&
    !test.results?.every((status) => status === 'passed')
      ? { ...test, title: 'details with the owner' }
      : test;
  return Object.fromEntries(
    Object.entries(report).map(([key, value]) => [
      key,
      ['incomplete', 'observations', 'wrongBrowser'].includes(key)
        ? value.map(shown)
        : value,
    ]),
  );
}

function run(suite, browser, dir, before) {
  const { journeys, requiredObservations } = journeyContract(suite);
  const path = join(dir, `${suite}.json`);
  const result = spawnSyncBounded(
    process.execPath,
    [
      'scripts/run-e2e-suite.mjs',
      `--suite=${suite}`,
      ...journeys.map((entry) => `--spec=${entry.path}`),
      `--grep=(?:${requiredObservations.map((test) => RegExp.escape(test.title)).join('|')})$`,
    ],
    {
      stdio: 'inherit',
      windowsHide: true,
      env: {
        ...isolatedRunnerEnv([
          'PLAYWRIGHT_BROWSERS_PATH',
          'STATION_E2E_STARTUP_DEADLINE_MS',
        ]),
        STATION_UI_JOURNEY_BROWSER: browser,
        STATION_UI_JOURNEY_RESULTS: path,
        PW_REPORTER: 'list,./scripts/ui-journeys.mjs',
      },
    },
  );
  if (result.error) throw result.error;
  const report = existsSync(path)
    ? JSON.parse(readFileSync(path, 'utf8'))
    : { status: 'failed', observations: [] };
  if (result.status !== 0) report.status = 'failed';
  const identity = {
    before,
    after: sourceIdentity(),
    expected:
      process.env.GITHUB_SHA || (process.env.CI ? undefined : before.head),
    requireClean: Boolean(process.env.CI),
  };
  const verdict = evaluateJourney(suite, browser, report, identity);
  writeFileSync(
    path,
    `${JSON.stringify(
      publicReport({
        browser,
        suite,
        identity,
        ...verdict,
        observations: report.observations,
      }),
      null,
      2,
    )}\n`,
  );
  console.log(
    `${browser} ${suite}: ${verdict.status} (${report.observations.length} cases) ${path}`,
  );
  if (verdict.status !== 'PASS') {
    console.error(verdict);
    process.exitCode = 1;
  }
}

if (invokedDirectly(import.meta.url)) {
  const {
    values: { browser },
  } = parseArgs({ options: { browser: { type: 'string' } } });
  if (browser !== undefined && !browsers.includes(browser))
    throw new Error('Expected --browser=chromium or --browser=webkit');
  const before = sourceIdentity();
  const root = '.kontourai/browser-evidence/ui-journeys';
  mkdirSync(root, { recursive: true });
  for (const engine of browser === undefined ? browsers : [browser]) {
    const dir = mkdtempSync(join(root, `${engine}-`));
    for (const suite of Object.keys(cases)) {
      run(suite, engine, dir, before);
    }
  }
}
