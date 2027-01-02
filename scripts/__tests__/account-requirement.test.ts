import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  e2eManifest,
  getSpecsForSuite,
  PR_BROWSER_SMOKE_CONTRACT,
  prSmokeAccountErrors,
  requiresAccountErrors,
} from '../../tests/e2e-manifest.mjs';
import {
  ACCOUNT_DISABLED_HEADING,
  ACCOUNT_DISABLED_REASON,
  accountsAbsent,
  CORE_LOOP_ACCOUNT_JOURNEYS,
  coreLoopAccountAccess,
  parseE2EDisabledLines,
  partitionAccountDependentSpecs,
  REAL_TURNS_NOT_ASKED_REASON,
} from '../lib/account-requirement.mjs';
import { spawnSyncBounded } from '../lib/bounded-capture.mjs';
import { projectLatestE2EEvidence } from '../lib/e2e-latest-evidence.mjs';
import { selectAccountRunnableSpecs } from '../run-e2e-suite.mjs';
import {
  feedbackExitCode,
  renderFeedback,
  reviewScreens,
  summarizeJourneys,
} from '../usability-feedback.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const ABSENT = { STATION_CI_ACCOUNTS: 'absent' };
const PRESENT = { STATION_CI_ACCOUNTS: 'present' };
const CLI_TURN = 'tests/agents-new-cli-turn.spec.ts';
const MUSE_TURN = 'tests/agents-new-muse-echo-turn.spec.ts';
const PANE_HOST = 'tests/workspace-pane-host-actions-live.spec.ts';
// Undeclared control: a smoke-live spec that talks to a LOCAL model fixture,
// so it needs no account and must never be disabled.
const LOCAL_MODEL = 'tests/pr-smoke-live-chat-send.spec.ts';

const roots: string[] = [];
const scratch = () => {
  const root = mkdtempSync(join(tmpdir(), 'station-accounts-'));
  roots.push(root);
  return root;
};
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

/** A clean env: the host's own CI/account variables must not leak in. */
function childEnv(extra: Record<string, string>) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (
      value !== undefined &&
      ![
        'CI',
        'GITHUB_ACTIONS',
        'STATION_CI_ACCOUNTS',
        'STATION_E2E_HOST_SPEC',
      ].includes(key) &&
      !key.startsWith('GITHUB_')
    )
      env[key] = value;
  return { ...env, ...extra };
}

// Launch the actual suite in a private checkout facade. The only executable
// there is a Station stand-in that invokes a fixture engine and refuses boot.
function launchChild(root: string, specs: string[], container = false) {
  for (const dir of ['tests', 'src-ui', 'src-server', 'packages', 'scripts'])
    symlinkSync(join(ROOT, dir), join(root, dir), 'dir');
  for (const name of ['chromium-1', 'chromium_headless_shell-1']) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, 'INSTALLATION_COMPLETE'), '');
  }
  const home = join(realpathSync(root), 'host');
  mkdirSync(home);
  writeFileSync(join(home, 'codex'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  writeFileSync(
    join(root, 'station'),
    `#!/bin/sh
if [ "$1" = stop ]; then exit 0; fi
if [ "$GITHUB_ACTIONS" = true ]; then
  # Exercise Git's real container ownership check even on a single-user host.
  export GIT_TEST_ASSUME_DIFFERENT_OWNER=1 LC_ALL=C
  git rev-parse --verify HEAD > suite-head 2>> checkout-error || exit 71
  git -C other rev-parse --show-toplevel 2> other-error && exit 72
fi
exec node fixture-engine.cjs
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(root, 'fixture-engine.cjs'),
    `
    const fs = require('node:fs');
    const path = require('node:path');
    const env = process.env;
    const host = path.resolve('host');
    fs.writeFileSync('observed.json', JSON.stringify({
      home: !!env.HOME && fs.existsSync(env.HOME) && env.HOME !== host,
      identity: env.USER === 'station-e2e' && env.LOGNAME === 'station-e2e',
      lookup: env.STATION_DISABLE_LOGIN_PATH_RESOLVE,
      reports: [env.STATION_UI_JOURNEY_RESULTS, env.BROWSER_SPECS_RESULTS, env.STATION_CRITICAL_BROWSER_REPORT],
      executable: env.PATH.split(path.delimiter).some(dir => fs.existsSync(path.join(dir, 'codex'))),
      inherited: Object.keys(env).filter(k => env[k] === host || env[k] === 'fake-sign-in' || k === 'STATION_E2E_HOST_SPEC'),
    }));
    process.exitCode = 42;
  `,
  );
  const run = spawnSyncBounded(
    process.execPath,
    container
      ? ['scripts/ui-journeys.mjs', '--browser=chromium']
      : ['scripts/run-e2e-suite.mjs', '--suite=smoke-live', ...specs],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 30000,
      env: {
        PATH: [home, dirname(process.execPath), '/bin', '/usr/bin'].join(
          delimiter,
        ),
        ...(container
          ? { GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: realpathSync(root) }
          : {}),
        PLAYWRIGHT_BROWSERS_PATH: root,
        STATION_UI_JOURNEY_RESULTS: 'journeys.json',
        BROWSER_SPECS_RESULTS: 'specs.json',
        STATION_CRITICAL_BROWSER_REPORT: 'critical.json',
        STATION_CI_ACCOUNTS: 'present',
        STATION_E2E_HOST_SPEC: LOCAL_MODEL,
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: home,
        XDG_DATA_HOME: home,
        CLAUDE_CONFIG_DIR: home,
        CLAUDE_SECURESTORAGE_CONFIG_DIR: home,
        CODEX_HOME: home,
        GROK_HOME: home,
        OPENCODE_CONFIG_DIR: home,
        STATION_HOME: home,
        USER: 'fake-sign-in',
        LOGNAME: 'fake-sign-in',
        ANTHROPIC_API_KEY: 'fake-sign-in',
        OPENAI_API_KEY: 'fake-sign-in',
        CLAUDE_CODE_OAUTH_TOKEN: 'fake-sign-in',
        GITHUB_TOKEN: 'fake-sign-in',
        GOOGLE_APPLICATION_CREDENTIALS: home,
      },
    },
  );
  if (run.error) throw run.error;
  if (container)
    expect(readFileSync(join(root, 'checkout-error'), 'utf8')).toBe('');
  if (run.status !== 1 || !existsSync(join(root, 'observed.json')))
    throw new Error(`Stand-in engine did not refuse boot: ${run.stderr}`);
  return JSON.parse(readFileSync(join(root, 'observed.json'), 'utf8'));
}

describe('account absence', () => {
  test('explicit switch wins, CI implies absent, local defaults to present', () => {
    expect(accountsAbsent(ABSENT)).toBe(true);
    expect(accountsAbsent({ ...PRESENT, CI: 'true' })).toBe(false);
    expect(accountsAbsent({ CI: 'true' })).toBe(true);
    expect(accountsAbsent({ GITHUB_ACTIONS: 'true' })).toBe(true);
    expect(accountsAbsent({})).toBe(false);
    expect(accountsAbsent({ STATION_CI_ACCOUNTS: '' })).toBe(false);
  });

  test('a mistyped switch is refused, not guessed', () => {
    expect(() => accountsAbsent({ STATION_CI_ACCOUNTS: 'none' })).toThrow(
      "STATION_CI_ACCOUNTS must be 'absent' or 'present'",
    );
  });
});

describe('E2E declarations', () => {
  test.skipIf(process.platform === 'win32').each([
    { label: 'full', args: [] },
    { label: 'local model', args: [`--spec=${LOCAL_MODEL}`] },
  ])(
    'isolates the $label smoke-live child even with accounts present',
    ({ args }) => {
      expect(launchChild(scratch(), args)).toEqual({
        home: true,
        identity: true,
        lookup: '1',
        reports: ['journeys.json', 'specs.json', 'critical.json'],
        executable: false,
        inherited: [],
      });
    },
  );
  test.skipIf(process.platform === 'win32')(
    'the daily UI launcher starts isolated suites with Git trust only for the container checkout',
    () => {
      const root = scratch();
      const git = (...args: string[]) => {
        const result = spawnSyncBounded('git', args, {
          cwd: root,
          encoding: 'utf8',
          timeout: 5000,
          env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' },
        });
        expect(result.status, result.stderr).toBe(0);
        return result.stdout.trim();
      };
      git('init', '--quiet', '--template=');
      git('init', '--quiet', '--template=', 'other');
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '--allow-empty',
        '--quiet',
        '-m',
        'fixture',
      );
      const head = git('rev-parse', '--verify', 'HEAD');
      const child = launchChild(root, [], true);
      expect(child.home).toBe(true);
      expect(child.inherited).toEqual([]);
      expect(readFileSync(join(root, 'suite-head'), 'utf8').trim()).toBe(head);
      expect(readFileSync(join(root, 'other-error'), 'utf8')).toContain(
        'dubious ownership',
      );
      expect(existsSync(join(root, 'host', '.gitconfig'))).toBe(false);
    },
  );
  test('the declared set is exactly the known account-dependent specs', () => {
    // Pinned independently: a declaration silently dropped (or added) must
    // move this list, not merely shrink a loop.
    expect(
      e2eManifest
        .filter((entry) => 'requiresAccount' in entry)
        .map((entry) => entry.path)
        .sort(),
    ).toEqual([CLI_TURN, MUSE_TURN, PANE_HOST]);
  });

  test('a declaration must name the account it needs', () => {
    expect(
      requiresAccountErrors({ path: 'tests/x.spec.ts', requiresAccount: ' ' }),
    ).toEqual([
      'tests/x.spec.ts declares requiresAccount without naming the account it needs.',
    ]);
    expect(
      requiresAccountErrors({ path: 'tests/x.spec.ts', requiresAccount: 1 }),
    ).toHaveLength(1);
    expect(requiresAccountErrors({ path: 'tests/x.spec.ts' })).toEqual([]);
  });

  test('declared specs are disabled when accounts are absent and run when present', () => {
    const specs = getSpecsForSuite('smoke-live');
    const absent = partitionAccountDependentSpecs(specs, e2eManifest, ABSENT);
    expect(absent.disabled.map((entry) => entry.path).sort()).toEqual([
      CLI_TURN,
      MUSE_TURN,
      PANE_HOST,
    ]);
    expect(absent.disabled[0].reason).toBe(ACCOUNT_DISABLED_REASON);
    expect(absent.runnable).toContain(LOCAL_MODEL);
    expect(absent.runnable).toHaveLength(specs.length - 3);

    const present = partitionAccountDependentSpecs(specs, e2eManifest, PRESENT);
    expect(present.disabled).toEqual([]);
    expect(present.runnable).toEqual(specs);
  });

  test('a spec that sends real turns waits to be asked, even on a signed-in machine', () => {
    expect(
      e2eManifest
        .filter((entry) => 'sendsRealTurns' in entry)
        .map((entry) => entry.path),
    ).toEqual([CLI_TURN]);
    const specs = [CLI_TURN, MUSE_TURN, LOCAL_MODEL];
    expect(partitionAccountDependentSpecs(specs, e2eManifest, {})).toEqual({
      runnable: [MUSE_TURN, LOCAL_MODEL],
      disabled: [
        {
          path: CLI_TURN,
          requires: 'a signed-in Claude Code or Codex CLI',
          reason: REAL_TURNS_NOT_ASKED_REASON,
        },
      ],
    });
    expect(
      partitionAccountDependentSpecs(specs, e2eManifest, PRESENT).runnable,
    ).toEqual(specs);
  });

  test('named on its own without being asked for, it fails before booting', () => {
    const run = spawnSync(
      process.execPath,
      ['scripts/run-e2e-suite.mjs', '--suite=smoke-live', `--spec=${CLI_TURN}`],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: childEnv({}),
        timeout: 120_000,
        windowsHide: true,
      },
    );
    expect(run.status).toBe(1);
    expect(run.stderr.trim().split('\n')).toHaveLength(1);
    expect(run.stderr).toContain('STATION_E2E_HOST_SPEC');
    expect(run.stdout).not.toContain('started on');
  });

  test('the PR lane can never start one by itself', () => {
    expect(prSmokeAccountErrors()).toEqual([]);
    const spec = {
      path: 'tests/agents-new-cli-turn.spec.ts',
      journey: 'A real turn',
    };
    const refused = [
      `${spec.path} needs a signed-in account, so the PR browser smoke cannot start it.`,
    ];
    const contract = PR_BROWSER_SMOKE_CONTRACT;
    expect(
      prSmokeAccountErrors({
        ...contract,
        journeys: [...contract.journeys, spec],
      }),
    ).toEqual(refused);
    // Its own file, or the page it covers, changed.
    expect(
      prSmokeAccountErrors({
        ...contract,
        whenChanged: [
          ...contract.whenChanged,
          { ...spec, inputs: [spec.path] },
        ],
      }),
    ).toEqual(refused);
  });

  test('an undeclared spec is never disabled, even with accounts absent', () => {
    for (const suite of ['product', 'extended', 'smoke-live', 'pr-smoke']) {
      const specs = getSpecsForSuite(suite);
      const { disabled } = partitionAccountDependentSpecs(
        specs,
        e2eManifest,
        ABSENT,
      );
      for (const entry of disabled)
        expect(
          e2eManifest.find((candidate) => candidate.path === entry.path)
            ?.requiresAccount,
        ).toBeTypeOf('string');
    }
  });

  test('the runner lists disabled specs in the step summary and a line the coordinator parses', () => {
    const summary = join(scratch(), 'summary.md');
    const log = vi.fn();
    const { runnable } = selectAccountRunnableSpecs(
      'smoke-live',
      [CLI_TURN, LOCAL_MODEL],
      { env: { ...ABSENT, GITHUB_STEP_SUMMARY: summary }, log },
    );
    expect(runnable).toEqual([LOCAL_MODEL]);
    const text = readFileSync(summary, 'utf8');
    expect(text).toContain(`### ${ACCOUNT_DISABLED_HEADING}`);
    expect(text).toContain(`| smoke-live: ${CLI_TURN} |`);
    expect(text).not.toContain(LOCAL_MODEL);
    const printed = log.mock.calls.map(([line]) => line).join('\n');
    expect(parseE2EDisabledLines(printed)).toEqual([
      { path: CLI_TURN, requires: 'a signed-in Claude Code or Codex CLI' },
    ]);
  });

  test('nothing is listed for one explicitly authorized account spec', () => {
    const summary = join(scratch(), 'summary.md');
    const log = vi.fn();
    const { runnable } = selectAccountRunnableSpecs('smoke-live', [CLI_TURN], {
      explicit: true,
      env: {
        ...PRESENT,
        STATION_E2E_HOST_SPEC: CLI_TURN,
        GITHUB_STEP_SUMMARY: summary,
      },
      log,
    });
    expect(runnable).toEqual([CLI_TURN]);
    expect(existsSync(summary)).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  test('neither an inherited opt-in nor a mixed selection can expose other specs', () => {
    const env = { ...PRESENT, STATION_E2E_HOST_SPEC: MUSE_TURN };
    const select = (specs: string[], explicit: boolean) =>
      selectAccountRunnableSpecs('smoke-live', specs, {
        env,
        explicit,
        log: vi.fn(),
      });
    expect(select([MUSE_TURN, LOCAL_MODEL], false)).toMatchObject({
      runnable: [LOCAL_MODEL],
      useHostEngines: false,
    });
    expect(select([MUSE_TURN], false).useHostEngines).toBe(false);
    expect(select([LOCAL_MODEL], true).useHostEngines).toBe(false);
    expect(select([MUSE_TURN], true).useHostEngines).toBe(true);
    expect(() => select([MUSE_TURN, LOCAL_MODEL], true)).toThrow(/alone/);
    expect(() => select([CLI_TURN], true)).toThrow(/STATION_E2E_HOST_SPEC/);
    expect(() =>
      selectAccountRunnableSpecs('smoke-live', [CLI_TURN], {
        explicit: true,
        env: { STATION_E2E_HOST_SPEC: CLI_TURN },
      }),
    ).toThrow(/STATION_CI_ACCOUNTS=present/);
  });

  test('explicit account requests fail before boot even on an absent CI host', () => {
    const summary = join(scratch(), 'summary.md');
    const run = spawnSync(
      process.execPath,
      ['scripts/run-e2e-suite.mjs', '--suite=smoke-live', `--spec=${CLI_TURN}`],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: childEnv({ ...ABSENT, GITHUB_STEP_SUMMARY: summary }),
        timeout: 120_000,
        windowsHide: true,
      },
    );
    expect(run.status).toBe(1);
    expect(run.stderr.trim().split('\n')).toHaveLength(1);
    expect(run.stderr).toContain('STATION_E2E_HOST_SPEC');
    expect(run.stdout).not.toContain('started on');
    expect(existsSync(summary)).toBe(false);
  });

  test('the coordinator report records disabled specs without counting them', () => {
    const output = [
      'Running 26 tests',
      `[e2e-disabled] ${JSON.stringify({ suite: 'smoke-live', path: CLI_TURN, requires: 'x' })}`,
      '[e2e-disabled] {not json',
      `  [e2e-disabled] ${JSON.stringify({ path: 'indented.spec.ts', requires: 'y' })}`,
      '  26 passed (3m)',
    ].join('\r\n');
    expect(parseE2EDisabledLines(output)).toEqual([
      { path: CLI_TURN, requires: 'x' },
    ]);

    const root = scratch();
    mkdirSync(join(root, 'evidence'));
    const manifest = projectLatestE2EEvidence({
      sourceDir: join(root, 'evidence'),
      destinationDir: join(root, '.kontourai', 'e2e-latest'),
      workspaceRoot: root,
      runId: 'run-accounts',
      buckets: [
        {
          name: 'smoke-live',
          verdict: 'PASS',
          counts: { passed: 26 },
          seconds: 1,
          specs: [],
          disabled: parseE2EDisabledLines(output),
          output,
        },
      ],
    });
    expect(manifest.buckets[0].disabled).toEqual([
      { path: CLI_TURN, requires: 'x' },
    ]);
    const index = readFileSync(
      join(root, '.kontourai', 'e2e-latest', 'index.html'),
      'utf8',
    );
    expect(index).toContain(ACCOUNT_DISABLED_HEADING);
    expect(index).toContain(CLI_TURN);
  });
});

describe('usability feedback', () => {
  const walk = {
    routes: ['/'],
    failures: [],
    blockingFindings: [],
    expectedFailures: [],
  };

  test('only a journey the runner disabled becomes DISABLED', () => {
    const checks = summarizeJourneys(walk, {
      results: [
        {
          id: '1-multi-turn-continuity',
          status: 'disabled',
          requires: 'a signed-in claude-code engine CLI',
          notes: [`DISABLED: ${ACCOUNT_DISABLED_REASON}`],
        },
        { id: '2-x', status: 'not-exercised', notes: ['no engine'] },
        { id: '3-x', status: 'skipped', notes: [] },
        { id: '4-x', status: 'passed', notes: [] },
      ],
    });
    expect(checks.map((check) => [check.name, check.status])).toEqual([
      ['Fresh-home walkthrough', 'PASS'],
      ['1-multi-turn-continuity', 'DISABLED'],
      ['2-x', 'NOT_VERIFIED'],
      ['3-x', 'NOT_VERIFIED'],
      ['4-x', 'PASS'],
    ]);
  });

  test('the image review is disabled before any request when accounts are absent', async () => {
    const fetchImpl = vi.fn();
    const visual = await reviewScreens(
      [{ id: 'a', bytes: Buffer.from('png') }],
      { apiKey: 'sk-present', model: 'm', fetchImpl, accountsAbsent: true },
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(visual.status).toBe('DISABLED');
    expect(visual.detail).toContain(ACCOUNT_DISABLED_REASON);
  });

  test('DISABLED never moves the exit code; other NOT_VERIFIED and FAIL still do', () => {
    const disabled = { name: 'd', status: 'DISABLED', detail: '' };
    const pass = { name: 'p', status: 'PASS', detail: '' };
    expect(feedbackExitCode([pass, disabled], disabled)).toBe(0);
    expect(
      feedbackExitCode(
        [disabled, { name: 'n', status: 'NOT_VERIFIED', detail: '' }],
        disabled,
      ),
    ).toBe(2);
    expect(
      feedbackExitCode([disabled], { status: 'NOT_VERIFIED', detail: '' }),
    ).toBe(2);
    expect(
      feedbackExitCode([disabled, { name: 'f', status: 'FAIL', detail: '' }], {
        status: 'DISABLED',
      }),
    ).toBe(1);
  });

  test('the report lists every disabled check under its own heading', () => {
    const markdown = renderFeedback({
      revision: 'a'.repeat(40),
      checks: [
        {
          name: '1-multi-turn-continuity',
          status: 'DISABLED',
          requires: 'a signed-in claude-code engine CLI',
          detail: 'x',
        },
        { name: 'Other', status: 'PASS', detail: 'y' },
      ],
      visual: {
        status: 'DISABLED',
        requires: 'a funded image-review API credential',
        findings: [],
        detail: 'z',
      },
    });
    const section = markdown.slice(
      markdown.indexOf(`## ${ACCOUNT_DISABLED_HEADING}`),
      markdown.indexOf('## Candidate findings'),
    );
    expect(section).toContain(
      '| 1-multi-turn-continuity | a signed-in claude-code engine CLI |',
    );
    expect(section).toContain(
      '| Semantic image review | a funded image-review API credential |',
    );
    expect(section).not.toContain('| Other |');
  });

  function feedbackRun(journeys: unknown, extraEnv: Record<string, string>) {
    const input = scratch();
    const output = join(input, 'report');
    mkdirSync(join(input, 'fresh-home-walkthrough'), { recursive: true });
    mkdirSync(join(input, 'core-loop-journeys'), { recursive: true });
    writeFileSync(
      join(input, 'fresh-home-walkthrough', 'summary.json'),
      JSON.stringify(walk),
    );
    writeFileSync(
      join(input, 'core-loop-journeys', 'summary.json'),
      JSON.stringify(journeys),
    );
    writeFileSync(
      join(input, 'main-full-runs.json'),
      JSON.stringify({
        workflow_runs: [
          {
            conclusion: 'success',
            updated_at: new Date().toISOString(),
            head_sha: 'c'.repeat(40),
            html_url: 'https://example.test/run',
          },
        ],
      }),
    );
    const run = spawnSync(
      process.execPath,
      ['scripts/usability-feedback.mjs', input, output],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: childEnv({
          UI_AUDIT_REVISION: 'b'.repeat(40),
          // A key that would be sent if the review were attempted: the
          // DISABLED decision must win before any request.
          OPENAI_API_KEY: 'sk-must-not-be-used',
          OPENAI_BASE_URL: 'http://127.0.0.1:9/unreachable',
          ...extraEnv,
        }),
        timeout: 60_000,
        windowsHide: true,
      },
    );
    return {
      run,
      report: existsSync(join(output, 'report.md'))
        ? readFileSync(join(output, 'report.md'), 'utf8')
        : '',
    };
  }

  const disabledJourneys = {
    results: [
      {
        id: '1-multi-turn-continuity',
        status: 'disabled',
        requires: 'a signed-in claude-code engine CLI',
        notes: ['DISABLED'],
      },
      { id: '4-pairing-delegation-loop', status: 'passed', notes: [] },
    ],
  };

  test('in CI, disabled journeys and the disabled review exit 0 and are listed', () => {
    const { run, report } = feedbackRun(disabledJourneys, ABSENT);
    expect(run.status).toBe(0);
    expect(report).toContain(`## ${ACCOUNT_DISABLED_HEADING}`);
    expect(report).toContain('| Semantic image review | DISABLED |');
    expect(report).toContain('| 1-multi-turn-continuity | DISABLED |');
  });

  test('known-bad control: a not-exercised journey in CI still exits 2', () => {
    const { run, report } = feedbackRun(
      {
        results: [
          ...disabledJourneys.results,
          { id: '3-x', status: 'not-exercised', notes: ['no engine'] },
        ],
      },
      ABSENT,
    );
    expect(run.status).toBe(2);
    expect(report).toContain('| 3-x | NOT_VERIFIED |');
  });

  test('known-bad control: with accounts present the review is attempted and its failure is NOT_VERIFIED', () => {
    const { run, report } = feedbackRun(disabledJourneys, PRESENT);
    expect(run.status).toBe(2);
    expect(report).toContain('| Semantic image review | NOT_VERIFIED |');
  });
});

function stationChild(root: string) {
  const temp = join(root, 'tmp');
  mkdirSync(temp);
  const engine = `
    const env = process.env;
    console.log(JSON.stringify({
      home: env.HOME !== process.cwd() && Boolean(env.HOME),
      user: env.USER, login: env.LOGNAME,
      inherited: Object.keys(env).filter(k => env[k] === 'fake-sign-in'),
      lookup: env.STATION_DISABLE_LOGIN_PATH_RESOLVE,
    }));
  `;
  if (process.platform === 'win32') {
    const cli = join(root, 'node_modules/tsx/dist');
    mkdirSync(cli, { recursive: true });
    writeFileSync(join(cli, 'cli.mjs'), engine);
  } else {
    writeFileSync(join(root, 'station'), '#!/usr/bin/env node\n' + engine, {
      mode: 0o755,
    });
  }
  const result = spawnSyncBounded(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `import {runStation} from './tests/live/helpers/station-instance.mjs';
    const result=await runStation(process.argv[1], ['start'], {timeoutMs: 10000});
    if (result.code !== 0) throw Error(result.output);
    console.log(result.output);`,
      root,
    ],
    {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20000,
      env: {
        PATH: dirname(process.execPath),
        SystemRoot: process.env.SystemRoot,
        TEMP: temp,
        TMP: temp,
        TMPDIR: temp,
        HOME: realpathSync(root),
        USER: 'fake-sign-in',
        LOGNAME: 'fake-sign-in',
        OPENAI_API_KEY: 'fake-sign-in',
        CLAUDE_CONFIG_DIR: 'fake-sign-in',
        CODEX_HOME: 'fake-sign-in',
        STATION_E2E_HOST_SPEC: 'fake-sign-in',
      },
    },
  );
  if (result.status !== 0) throw result.error ?? new Error(result.stderr);
  return JSON.parse(result.stdout);
}

describe('live Station launcher', () => {
  test('starts a stand-in without host engine logins or config', () => {
    expect(stationChild(scratch())).toEqual({
      home: true,
      user: 'station-e2e',
      login: 'station-e2e',
      inherited: [],
      lookup: '1',
    });
  });
});

describe('core-loop journey declarations', () => {
  test('exactly the engine journeys declare the account requirement', () => {
    // Structural: the journey runner boots a real Station, so this pins the
    // declarations; the runtime DISABLED path is exercised by the workflow.
    const source = readFileSync(
      join(ROOT, 'tests/live/core-loop-journeys.mjs'),
      'utf8',
    );
    const calls = [...source.matchAll(/await runJourney\(\s*'([^']+)'/g)].map(
      (match) => match[1],
    );
    expect(calls).toEqual([
      '1-multi-turn-continuity',
      '3-project-deep-link-reload',
      '4-pairing-delegation-loop',
    ]);
    expect(CORE_LOOP_ACCOUNT_JOURNEYS).toEqual([
      '1-multi-turn-continuity',
      '3-project-deep-link-reload',
    ]);
  });

  test('only the authorized journey can start with a sign-in', () => {
    const [first, other] = CORE_LOOP_ACCOUNT_JOURNEYS;
    const pairing = '4-pairing-delegation-loop';
    const env = { ...PRESENT, STATION_E2E_HOST_SPEC: first };
    expect(coreLoopAccountAccess([], env)).toBe(false);
    expect(
      coreLoopAccountAccess([pairing], {
        ...env,
        STATION_E2E_HOST_SPEC: pairing,
      }),
    ).toBe(false);
    expect(coreLoopAccountAccess([first], env)).toBe(true);
    expect(() => coreLoopAccountAccess([other], env)).toThrow(
      /STATION_E2E_HOST_SPEC/,
    );
    expect(() => coreLoopAccountAccess([first, pairing], env)).toThrow(/alone/);
    expect(() => coreLoopAccountAccess([first], { ...env, ...ABSENT })).toThrow(
      /STATION_CI_ACCOUNTS/,
    );
  });
});
