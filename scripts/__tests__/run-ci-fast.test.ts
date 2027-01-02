import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { checkChangesets } from '../check-changesets.mjs';
import {
  CI_FAST_STEP_MARKER_PATTERN,
  ciFastStepId,
  ciFastStepMarker,
} from '../lib/ci-fast-step-marker.mjs';
import { npmInvocation } from '../lib/npm-cli.mjs';
import { summarizeVerificationOutput } from '../lib/verification-reporter.mjs';
import { CHANGED_DEADLINE_ENV as SELECTOR_DEADLINE_ENV } from '../run-changed-verification.mjs';
import {
  CHANGED_DEADLINE_ENV,
  CHANGESET_STATUS_FAST_COMMAND,
  CI_FAST_INFRASTRUCTURE_EXIT_CODE,
  CI_FAST_NESTED_INFRASTRUCTURE_CAUSE,
  CI_FAST_OWNER_INFRASTRUCTURE_PREFIX,
  CiFastInfrastructureError,
  CONTENT_INTEGRITY_FAST_COMMAND,
  classifyCiFastCommandResult,
  describeCiFastCommand,
  FAST_EARLY_COMMANDS,
  FAST_FEEDBACK_TIMEOUT_MS,
  FAST_SCOPE_ENV,
  FAST_SCOPE_STATICS,
  FAST_SELECTOR_DISCOVERY_SHARE,
  FAST_STATIC_COMMANDS,
  FAST_STATIC_RESERVE_MS,
  fastBase,
  fastScope,
  formatCiFastElapsedSeconds,
  planCiFastStaticWaves,
  runCiFast,
  runCiFastAsync,
  runCiFastCli,
  runCiFastCliAsync,
  SELECTOR_DEFERRED_EXIT_CODE,
  SELECTOR_DEFERRED_MESSAGE,
  STATE_PRIMITIVES_FAST_COMMAND,
} from '../run-ci-fast.mjs';

const [, contentIntegrityArgs] = CONTENT_INTEGRITY_FAST_COMMAND;
const contentIntegrityScript = contentIntegrityArgs[1];
const contentGateRepos = new Set<string>();
const makeTempDir = trackTempDirs();

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of contentGateRepos)
    rmSync(dir, { recursive: true, force: true });
  contentGateRepos.clear();
});

/** The copied gate imports its entry guard from scripts/lib (#2682). */
function copyEntryGuard(dir: string): void {
  copyFileSync(
    join(process.cwd(), 'scripts', 'lib', 'module-entry.mjs'),
    join(dir, 'scripts', 'lib', 'module-entry.mjs'),
  );
}

function contentGateRepo(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'station-ci-fast-content-gate-'));
  contentGateRepos.add(dir);
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true });
  mkdirSync(join(dir, 'src-server'), { recursive: true });
  copyFileSync(
    join(process.cwd(), 'scripts', 'content-integrity-gate.mjs'),
    join(dir, 'scripts', 'content-integrity-gate.mjs'),
  );
  copyEntryGuard(dir);
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      type: 'module',
      scripts: {
        [contentIntegrityScript]: 'node scripts/content-integrity-gate.mjs',
      },
    }),
  );
  writeFileSync(join(dir, 'src-server', 'fixture.ts'), source);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, windowsHide: true });
  git('init', '-q');
  git('config', 'user.email', 'ci-fast@test.invalid');
  git('config', 'user.name', 'ci-fast');
  git('add', '-A');
  git('commit', '-q', '-m', 'fixture');
  return dir;
}

function runOnlyFastGate(
  cwd: string,
  gate: readonly [string, readonly string[]] = CONTENT_INTEGRITY_FAST_COMMAND,
): {
  status: number;
  output: string;
} {
  let output = '';
  const status = runCiFast({
    cwd,
    env: { STATION_CI_FAST_BASE: 'fixture-base' },
    execute(command, args, { cwd: childCwd, timeout }) {
      if (command !== gate[0] || args !== gate[1]) return 0;
      const invocation =
        command === 'npm' ? npmInvocation(args) : { command, args };
      const result = spawnSync(invocation.command, invocation.args, {
        cwd: childCwd,
        timeout,
        encoding: 'utf8',
        windowsHide: true,
      });
      output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
      return result.status ?? 1;
    },
  });
  return { status, output };
}

describe('bounded ci:fast runner', () => {
  it.skipIf(process.platform !== 'win32')(
    'reports an unavailable npm launcher as infrastructure through the real CLI owner',
    () => {
      const root = makeTempDir('station-ci-fast-missing-npm-');
      mkdirSync(join(root, 'scripts'));
      for (const script of [
        'state-primitives-ratchet.mjs',
        'node-runtime-contract.mjs',
      ])
        writeFileSync(join(root, 'scripts', script), 'process.exit(0);');
      vi.stubEnv('npm_execpath', join(root, 'absent npm', 'npm-cli.js'));
      let errorOutput = '';

      const status = runCiFastCli({
        run: () =>
          runCiFast({
            cwd: root,
            env: { [FAST_SCOPE_ENV]: 'statics' },
            report: () => {},
          }),
        error: (message) => {
          errorOutput += message;
        },
      });

      expect(status).toBe(CI_FAST_INFRASTRUCTURE_EXIT_CODE);
      expect(errorOutput).toContain(CI_FAST_OWNER_INFRASTRUCTURE_PREFIX);
      expect(errorOutput).toContain('cannot resolve npm CLI as a local file');
    },
  );

  it.skipIf(process.platform !== 'win32')(
    'runs a required npm invariant through the selected CLI and propagates its failure',
    () => {
      const root = makeTempDir('station-ci-fast-npm-');
      const cliDir = join(root, 'selected npm & cli');
      const marker = join(root, 'npm-argv.json');
      mkdirSync(join(root, 'scripts'));
      mkdirSync(cliDir);
      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({ type: 'module' }),
      );
      for (const script of [
        'state-primitives-ratchet.mjs',
        'node-runtime-contract.mjs',
      ])
        writeFileSync(join(root, 'scripts', script), 'process.exit(0);');
      const cli = join(cliDir, 'npm-cli.js');
      writeFileSync(
        cli,
        `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2))); process.exit(23);`,
      );
      vi.stubEnv('npm_execpath', cli);

      const status = runCiFast({
        cwd: root,
        env: { [FAST_SCOPE_ENV]: 'statics' },
        report: () => {},
      });

      expect(status).toBe(23);
      expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual([
        'run',
        'dependencies:verify',
      ]);
    },
  );

  it('runs the early ratchet, then the affected selector, then the fixed static invariant set', () => {
    const calls: Array<{ command: string; args: string[]; timeout: number }> =
      [];
    const status = runCiFast({
      cwd: '/fixture',
      env: { STATION_CI_FAST_BASE: 'base-sha' },
      now: () => 1_000,
      execute(command, args, { timeout }) {
        calls.push({ command, args, timeout });
        return 0;
      },
    });
    expect(status).toBe(0);
    expect(calls).toEqual([
      {
        command: process.execPath,
        args: ['scripts/state-primitives-ratchet.mjs'],
        timeout: FAST_FEEDBACK_TIMEOUT_MS,
      },
      {
        command: process.execPath,
        args: ['scripts/run-changed-verification.mjs', '--base=base-sha'],
        timeout: FAST_FEEDBACK_TIMEOUT_MS - FAST_STATIC_RESERVE_MS,
      },
      ...FAST_STATIC_COMMANDS.map(([command, args]) => ({
        command,
        args,
        timeout: FAST_FEEDBACK_TIMEOUT_MS,
      })),
    ]);
  });

  it('hands only the selector the end of its allowance (#2855)', () => {
    const calls: Array<{ args: string[]; env?: Record<string, string> }> = [];
    runCiFast({
      cwd: '/fixture',
      env: { STATION_CI_FAST_BASE: 'base-sha' },
      now: () => 1_000,
      execute(_command, args, { env }) {
        calls.push({ args, env });
        return 0;
      },
    });
    // 900s lane - 220s static reserve = the selector's 680s allowance, of
    // which related discovery may use a pinned quarter: 170s.
    const selectorAt = calls.findIndex(
      ({ args }) => args[0] === 'scripts/run-changed-verification.mjs',
    );
    expect(selectorAt).toBe(FAST_EARLY_COMMANDS.length);
    expect(calls[selectorAt].env).toEqual({
      STATION_CI_FAST_BASE: 'base-sha',
      [CHANGED_DEADLINE_ENV]: String(1_000 + 170_000),
    });
    expect(FAST_FEEDBACK_TIMEOUT_MS - FAST_STATIC_RESERVE_MS).toBe(680_000);
    expect(FAST_SELECTOR_DISCOVERY_SHARE).toBe(0.25);
    for (const call of calls.filter((_, index) => index !== selectorAt))
      expect(call.env).toBeUndefined();
    // The runner restates the name it cannot import; pin the two equal.
    expect(CHANGED_DEADLINE_ENV).toBe(SELECTOR_DEADLINE_ENV);
  });

  it('drops only the selector when scoped to statics (#2709), and refuses any other scope', () => {
    const calls: Array<{ command: string; args: string[]; timeout: number }> =
      [];
    const status = runCiFast({
      cwd: '/fixture',
      env: { STATION_CI_FAST_BASE: 'base-sha', [FAST_SCOPE_ENV]: 'statics' },
      now: () => 1_000,
      execute(command, args, { timeout }) {
        calls.push({ command, args, timeout });
        return 0;
      },
    });
    expect(status).toBe(0);
    // The early ratchet and every static invariant, in order, each with the
    // whole budget: the selector's reserve applies only to the selector.
    expect(calls).toEqual(
      [...FAST_EARLY_COMMANDS, ...FAST_STATIC_COMMANDS].map(
        ([command, args]) => ({
          command,
          args,
          timeout: FAST_FEEDBACK_TIMEOUT_MS,
        }),
      ),
    );
    expect(fastScope({})).toBe('all');
    expect(fastScope({ [FAST_SCOPE_ENV]: '' })).toBe('all');
    for (const scope of ['static', 'STATICS', 'selection', 'all'])
      expect(() => fastScope({ [FAST_SCOPE_ENV]: scope }), scope).toThrow(
        `${FAST_SCOPE_ENV} must be unset or 'statics'`,
      );
    expect(
      runCiFastCli({
        run: () =>
          runCiFast({
            env: { [FAST_SCOPE_ENV]: 'selection' },
            execute: () => 0,
          }),
        error: () => {},
      }),
    ).toBe(2);
  });

  it('pins a small static invariant allowlist with no broad static or full Vitest lane', () => {
    // #3372: the pre-push state-primitives ratchet, ahead of the selector.
    expect(FAST_EARLY_COMMANDS).toEqual([
      [process.execPath, ['scripts/state-primitives-ratchet.mjs']],
    ]);
    expect(FAST_STATIC_COMMANDS).toEqual([
      [process.execPath, ['scripts/node-runtime-contract.mjs']],
      ['npm', ['run', 'dependencies:verify']],
      ['npm', ['run', 'lockfile-sync:gate']],
      [process.execPath, ['scripts/check-changesets.mjs']],
      [process.execPath, ['scripts/code-health-gate.mjs']],
      [process.execPath, ['scripts/test-realtime-wait-gate.mjs']],
      // The merge-queue diff job's `git diff --check`, on the PR's own lines.
      [process.execPath, ['scripts/diff-whitespace-gate.mjs']],
      ['npm', ['run', 'channel-ports:check']],
      ['npm', ['run', 'gate:workflows']],
      // #2922: verify:static gates that otherwise first fail in the queue.
      ['npm', ['run', 'gate:evidence-check-execution']],
      ['npm', ['run', 'install-script:check']],
      ['npm', ['run', 'mobile:permissions:gate']],
      // #3149: a renderer-wide scan no path edge can select.
      ['npm', ['run', 'native-platform:ratchet']],
      // #3565: the Tier 1 package's Station-import boundary.
      ['npm', ['run', 'monument-import-boundary:gate']],
      ['npm', ['run', 'agent-plugin:validators:gate']],
      ['npm', ['run', 'settings:registry:gate']],
      ['npm', ['run', 'content:integrity']],
      ['npm', ['run', 'content:excluded-names']],
      // CLI help ↔ docs/reference/cli.md parity: a help topic without a
      // reference heading must red the PR lane, not the nightly (the `open`
      // verb shipped green and failed Nightly a day later).
      ['npm', ['run', 'docs:cli-parity:check']],
      // Every Station Control tool and CLI action is classified, and the
      // missing set only shrinks.
      ['npm', ['run', 'cli-mcp:parity:check']],
      ['npm', ['run', 'docs:feature-previews:check']],
      ['npm', ['run', 'docs:reference:gate']],
      ['npm', ['run', 'docs:links:check']],
      // Docs-only edits these reject must red fast-checks, not the queue.
      ['npm', ['run', 'docs:public:hygiene']],
      ['npm', ['run', 'docs:issue-lifecycle:check']],
      ['npm', ['run', 'docs:public:contract-examples']],
      // The Corpus decision registry and the numbered-ADR freeze.
      ['npm', ['run', 'check:decisions']],
      // The git-ignored Basis MCP app bundles are generated, not checked:
      // nothing is tracked, so the only freshness question is "does the
      // generator succeed on this tree", and the typecheck aggregate below
      // resolves its output.
      [process.execPath, ['scripts/generate-basis-mcp-apps.mjs']],
      ['npm', ['run', 'verification:policy:gate']],
      ['npm', ['run', 'proof:repo-governance']],
      ['npm', ['run', 'veritas:readiness', '--', '--format', 'json']],
      // station#4273: the typecheck invariant, and `build:connect` as its
      // stated precondition (typecheck:ui resolves @kontourai/station-connect
      // through packages/connect/dist). The aggregate is invoked DIRECTLY
      // rather than via `npm run typecheck`, which chains dist:freshness
      // ahead of the lanes and would fail on an unbuilt packages/cli/dist
      // before any lane ran.
      ['npm', ['run', 'build:connect']],
      [process.execPath, ['scripts/typecheck-aggregate.mjs']],
      [process.execPath, ['scripts/agent-runtime-import-boundary-gate.mjs']],
      // verify:static members that otherwise ran only in full qualification.
      ['npm', ['run', 'conduit:conformance:check']],
      ['npm', ['run', 'examples:conformance']],
      ['npm', ['run', 'product-version:check']],
      ['npm', ['run', 'knowledge-kit-import:gate']],
      ['npm', ['run', 'builder-delivery-viewer-import:gate']],
      ['npm', ['run', 'gate:test-import-existence']],
    ]);
    expect(
      JSON.stringify([...FAST_EARLY_COMMANDS, ...FAST_STATIC_COMMANDS]),
    ).not.toMatch(/verify:static|test:full|vitest-corpus/);
  });

  describe('the early state-primitives ratchet (#3372)', () => {
    const selector = 'scripts/run-changed-verification.mjs';
    const typecheck = 'scripts/typecheck-aggregate.mjs';

    it.each([
      ['the whole lane', {}],
      ['the statics scope', { [FAST_SCOPE_ENV]: FAST_SCOPE_STATICS }],
    ])(
      'a failing ratchet stops %s before the selector or typecheck launch',
      (_name, scope) => {
        const launched: string[] = [];
        const status = runCiFast({
          env: { STATION_CI_FAST_BASE: 'base-sha', ...scope },
          execute(_command, args) {
            launched.push(args[0]);
            return args === STATE_PRIMITIVES_FAST_COMMAND[1] ? 1 : 0;
          },
          report: () => {},
        });
        expect(status).toBe(1);
        expect(launched).toEqual(['scripts/state-primitives-ratchet.mjs']);
        expect(launched).not.toContain(selector);
        expect(launched).not.toContain(typecheck);
      },
    );

    it('a passing ratchet hands on to the selector and the typecheck aggregate', () => {
      const launched: string[] = [];
      expect(
        runCiFast({
          env: { STATION_CI_FAST_BASE: 'base-sha' },
          execute(_command, args) {
            launched.push(args[0]);
            return 0;
          },
          report: () => {},
        }),
      ).toBe(0);
      expect(launched.indexOf('scripts/state-primitives-ratchet.mjs')).toBe(0);
      expect(launched.indexOf(selector)).toBe(1);
      expect(launched.indexOf(typecheck)).toBeGreaterThan(1);
      expect(
        launched.filter(
          (arg) => arg === 'scripts/state-primitives-ratchet.mjs',
        ),
      ).toHaveLength(1);
    });

    it('through the real launcher, a refusing ratchet stops the lane and an absent one is an infrastructure refusal', () => {
      const root = makeTempDir('station-ci-fast-early-ratchet-');
      mkdirSync(join(root, 'scripts'));
      const run = () => {
        const reports: string[] = [];
        let stderr = '';
        const status = runCiFastCli({
          run: () =>
            runCiFast({
              cwd: root,
              env: { STATION_CI_FAST_BASE: 'base-sha' },
              report: (message) => reports.push(message),
            }),
          error: (message) => {
            stderr += message;
          },
        });
        return {
          status,
          stderr,
          steps: reports.filter((line) =>
            CI_FAST_STEP_MARKER_PATTERN.test(line.trimEnd()),
          ),
        };
      };

      writeFileSync(
        join(root, 'scripts', 'state-primitives-ratchet.mjs'),
        'console.error("FAIL: ad-hoc No X count exceeds its ceiling"); process.exit(1);',
      );
      expect(run()).toEqual({
        status: 1,
        stderr: '',
        steps: [ciFastStepMarker(...STATE_PRIMITIVES_FAST_COMMAND)],
      });

      // A missing prerequisite is neither a pass nor an ordinary check
      // failure: the owner refuses it as infrastructure, and nothing after
      // the early step is launched.
      rmSync(join(root, 'scripts', 'state-primitives-ratchet.mjs'));
      expect(run()).toEqual({
        status: CI_FAST_INFRASTRUCTURE_EXIT_CODE,
        stderr: `\n${CI_FAST_OWNER_INFRASTRUCTURE_PREFIX}ci:fast prerequisite is missing: scripts/state-primitives-ratchet.mjs\n`,
        steps: [ciFastStepMarker(...STATE_PRIMITIVES_FAST_COMMAND)],
      });
    });

    it('the real ratchet passes this tree through the fast lane', () => {
      const result = runOnlyFastGate(
        process.cwd(),
        STATE_PRIMITIVES_FAST_COMMAND,
      );
      expect(result.status, result.output).toBe(0);
      expect(result.output).toContain('State-primitives ratchet');
    }, 60_000);
  });

  it('fails the fixed static lane for a tracked source hidden by a literal NUL', () => {
    const nul = String.fromCharCode(0);
    const repo = contentGateRepo(`export const key = "left${nul}right";\n`);

    const result = runOnlyFastGate(repo);

    expect(result.status).toBe(1);
    expect(result.output).toContain(
      'tracked file(s) contain control characters',
    );
    expect(result.output).toContain('src-server/fixture.ts');
  });

  it('accepts a conformant tracked source through the same fixed static lane', () => {
    const repo = contentGateRepo('export const key = "left\\0right";\n');

    const result = runOnlyFastGate(repo);

    expect(result.status).toBe(0);
    expect(result.output).toContain('OK: no control characters');
  });

  describe("the merge queue's whitespace check on the PR's own lines", () => {
    const gateArgs = ['scripts/diff-whitespace-gate.mjs'];
    /**
     * A repository whose base already carries trailing whitespace, whose
     * main then advances past the branch point with more of it, and whose
     * `pr` branch adds `added` to a file. Returns the base the PR event
     * would pass (the advanced main tip, not an ancestor of the PR head).
     */
    const whitespaceRepo = (added: string) => {
      const dir = makeTempDir('station-ci-fast-diff-check-');
      mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true });
      copyFileSync(
        join(process.cwd(), ...gateArgs[0].split('/')),
        join(dir, ...gateArgs[0].split('/')),
      );
      copyEntryGuard(dir);
      const git = (...args: string[]) =>
        execFileSync('git', args, {
          cwd: dir,
          windowsHide: true,
          encoding: 'utf8',
        });
      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'ci-fast@test.invalid');
      git('config', 'user.name', 'ci-fast');
      writeFileSync(join(dir, 'notes.md'), 'inherited trailing space \n');
      git('add', '-A');
      git('commit', '-qm', 'base');
      git('checkout', '-qb', 'pr');
      writeFileSync(join(dir, 'change.md'), added);
      git('add', '-A');
      git('commit', '-qm', 'pr');
      git('checkout', '-q', 'main');
      writeFileSync(join(dir, 'later.md'), 'main added this later \n');
      git('add', '-A');
      git('commit', '-qm', 'main moved');
      const base = git('rev-parse', 'HEAD').trim();
      git('checkout', '-q', 'pr');
      return { dir, base };
    };
    const runGate = (cwd: string, base: string) => {
      let output = '';
      let ran = 0;
      const status = runCiFast({
        cwd,
        env: { STATION_CI_FAST_BASE: base, [FAST_SCOPE_ENV]: 'statics' },
        execute(command, args, { cwd: childCwd, timeout }) {
          if (command !== process.execPath || args[0] !== gateArgs[0]) return 0;
          ran += 1;
          // run-ci-fast hands statics the inherited environment, where CI
          // sets STATION_CI_FAST_BASE.
          const result = spawnSync(command, [...args], {
            cwd: childCwd,
            timeout,
            encoding: 'utf8',
            windowsHide: true,
            env: { ...process.env, STATION_CI_FAST_BASE: base },
          });
          output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
          return result.status ?? 1;
        },
      });
      expect(ran).toBe(1);
      return { status, output };
    };

    it('fails the fast lane when the PR adds trailing whitespace', () => {
      const { dir, base } = whitespaceRepo('clean line\nnew trailing space \n');
      const result = runGate(dir, base);
      expect(result.status).toBe(1);
      expect(result.output).toContain('change.md:2: trailing whitespace.');
      expect(result.output).toContain('[diff-whitespace] FAIL');
      expect(result.output).not.toContain('notes.md');
      expect(result.output).not.toContain('later.md');
    });

    it('passes a clean PR despite whitespace already on, or later added to, its base', () => {
      const { dir, base } = whitespaceRepo('clean line\n');
      const result = runGate(dir, base);
      expect(result.status).toBe(0);
      expect(result.output).toContain('[diff-whitespace] OK');
    });

    // Base-only whitespace that main ADDS after the branch point shows as a
    // removal in any range from the main tip, so the test above cannot tell
    // `<base>...HEAD` from `<base> HEAD`. Whitespace that main REMOVES after
    // the branch point can: a two-point diff from the main tip reads the
    // PR's untouched, inherited copy of the line as an addition.
    it('passes a PR that leaves alone inherited whitespace main has since fixed', () => {
      const { dir, base } = whitespaceRepo('clean line\n');
      const git = (...args: string[]) =>
        execFileSync('git', args, {
          cwd: dir,
          windowsHide: true,
          encoding: 'utf8',
        });
      git('checkout', '-q', 'main');
      writeFileSync(join(dir, 'notes.md'), 'inherited trailing space\n');
      git('commit', '-qam', 'main fixes the inherited whitespace');
      const fixedBase = git('rev-parse', 'HEAD').trim();
      git('checkout', '-q', 'pr');
      expect(base).not.toBe(fixedBase);
      expect(
        spawnSync('git', ['diff', '--check', fixedBase, 'HEAD'], {
          cwd: dir,
          windowsHide: true,
        }).status,
        'the two-point diff must flag the inherited line for this to discriminate',
      ).toBe(2);
      const result = runGate(dir, fixedBase);
      expect(result.status).toBe(0);
      expect(result.output).toContain('[diff-whitespace] OK');
    });

    // The header's contract: the committed head is judged, as CI checks it
    // out, not uncommitted edits in a local working tree.
    it('does not judge an uncommitted working-tree edit', () => {
      const { dir, base } = whitespaceRepo('clean line\n');
      writeFileSync(join(dir, 'change.md'), 'clean line\nuncommitted \n');
      const result = runGate(dir, base);
      expect(result.status).toBe(0);
      expect(result.output).toContain('[diff-whitespace] OK');
      expect(result.output).not.toContain('change.md');
    });

    it('fails closed when the base is not a fetched commit', () => {
      const { dir } = whitespaceRepo('clean line\n');
      const result = runGate(dir, 'f'.repeat(40));
      expect(result.status).toBe(1);
      expect(result.output).toContain('the base must be a fetched commit');
    });
  });

  it('continues after an explicit selector deferral without treating it as completion', () => {
    const calls: string[] = [];
    const reports: string[] = [];
    let clock = 1_000;
    expect(
      runCiFast({
        env: { STATION_CI_FAST_BASE: 'base-sha' },
        now: () => clock,
        execute(command) {
          calls.push(command);
          clock += 1_500;
          return calls.length === FAST_EARLY_COMMANDS.length + 1
            ? SELECTOR_DEFERRED_EXIT_CODE
            : 0;
        },
        report(message) {
          reports.push(message);
        },
      }),
    ).toBe(0);
    expect(calls).toEqual([
      ...FAST_EARLY_COMMANDS.map(([command]) => command),
      process.execPath,
      ...FAST_STATIC_COMMANDS.map(([command]) => command),
    ]);
    // Each command is announced by its step marker and followed by one
    // timing line, in order; the deferral notice follows the selector's own
    // timing line.
    const [selectorCommand, selectorArgs] = [
      process.execPath,
      ['scripts/run-changed-verification.mjs', '--base=base-sha'],
    ];
    expect(reports).toEqual([
      ...FAST_EARLY_COMMANDS.flatMap(([command, args]) => [
        ciFastStepMarker(command, [...args]),
        `[ci:fast] ${describeCiFastCommand(command, args)} 1.5s\n`,
      ]),
      ciFastStepMarker(selectorCommand, selectorArgs),
      `[ci:fast] ${describeCiFastCommand(selectorCommand, selectorArgs)} 1.5s\n`,
      SELECTOR_DEFERRED_MESSAGE,
      ...FAST_STATIC_COMMANDS.flatMap(([command, args]) => [
        ciFastStepMarker(command, [...args]),
        `[ci:fast] ${describeCiFastCommand(command, args)} 1.5s\n`,
      ]),
    ]);
  });

  it('prints one per-step timing line naming the command and its elapsed seconds', () => {
    const reports: string[] = [];
    let clock = 0;
    runCiFast({
      env: { STATION_CI_FAST_BASE: 'base-sha' },
      now: () => clock,
      execute() {
        clock += 2_340;
        return 0;
      },
      report(message) {
        reports.push(message);
      },
    });
    const timings = reports.filter(
      (line) => !CI_FAST_STEP_MARKER_PATTERN.test(line.trimEnd()),
    );
    expect(timings[FAST_EARLY_COMMANDS.length]).toBe(
      `[ci:fast] ${describeCiFastCommand(process.execPath, [
        'scripts/run-changed-verification.mjs',
        '--base=base-sha',
      ])} 2.3s\n`,
    );
    expect(timings).toHaveLength(
      FAST_EARLY_COMMANDS.length + 1 + FAST_STATIC_COMMANDS.length,
    );
    for (const line of timings)
      expect(line).toMatch(/^\[ci:fast\] .+ \d+\.\ds\n$/);
  });

  it('announces each step before running it, so a failing direct node step is attributable', () => {
    const events: string[] = [];
    const failing = FAST_STATIC_COMMANDS.findIndex(([, args]) =>
      args.includes('scripts/code-health-gate.mjs'),
    );
    expect(failing).toBeGreaterThan(0);
    const status = runCiFast({
      env: { STATION_CI_FAST_BASE: 'base-sha' },
      execute(command, args) {
        events.push(`run ${describeCiFastCommand(command, args)}`);
        return events.filter((event) => event.startsWith('run ')).length ===
          FAST_EARLY_COMMANDS.length + failing + 2
          ? 1
          : 0;
      },
      report(message) {
        if (CI_FAST_STEP_MARKER_PATTERN.test(message.trimEnd()))
          events.push(message.trimEnd());
      },
    });
    expect(status).toBe(1);
    // The last announcement before the failing run names that step.
    const lastRun = events.findLastIndex((event) => event.startsWith('run '));
    expect(events[lastRun - 1]).toBe(
      '[ci:fast] step scripts/code-health-gate.mjs',
    );
    expect(events[lastRun]).toContain('scripts/code-health-gate.mjs');
  });

  it('formats a command label and elapsed seconds', () => {
    expect(describeCiFastCommand('npm', ['run', 'veritas:readiness'])).toBe(
      'npm run veritas:readiness',
    );
    expect(formatCiFastElapsedSeconds(82_950)).toBe('83.0');
    expect(formatCiFastElapsedSeconds(0)).toBe('0.0');
  });

  it('preserves the product-law infrastructure exit for the coordinator to classify', () => {
    expect(
      runCiFast({
        env: { STATION_CI_FAST_BASE: 'base-sha' },
        execute(_command, args) {
          return args[1] === 'verification:policy:gate'
            ? CI_FAST_INFRASTRUCTURE_EXIT_CODE
            : 0;
        },
      }),
    ).toBe(CI_FAST_INFRASTRUCTURE_EXIT_CODE);
  });

  it.each([
    'selector command timed out',
    'ci:fast command could not start: spawn EACCES',
  ])('renders %s as a classified infrastructure exit', (cause) => {
    const output: string[] = [];
    expect(
      runCiFastCli({
        run: () => {
          throw new CiFastInfrastructureError(cause);
        },
        error: (message) => output.push(message),
      }),
    ).toBe(CI_FAST_INFRASTRUCTURE_EXIT_CODE);
    expect(output).toEqual([
      `\n${CI_FAST_OWNER_INFRASTRUCTURE_PREFIX}${cause}\n`,
    ]);
  });

  it('separates the owner verdict from nested stderr without a trailing newline', () => {
    let stderr = 'nested stack without a newline';
    const cause = 'ci:fast exceeded its feedback budget';
    expect(
      runCiFastCli({
        run: () => {
          throw new CiFastInfrastructureError(cause);
        },
        error: (message) => {
          stderr += message;
        },
      }),
    ).toBe(CI_FAST_INFRASTRUCTURE_EXIT_CODE);
    expect(stderr.split('\n')).toContain(
      `${CI_FAST_OWNER_INFRASTRUCTURE_PREFIX}${cause}`,
    );
  });

  it('classifies a signal-terminated nested command as infrastructure', () => {
    expect(() =>
      classifyCiFastCommandResult({ status: null, signal: 'SIGTERM' }),
    ).toThrow('ci:fast command terminated by signal SIGTERM');
  });

  it('emits a final owner marker when a nested command returns exit 80', () => {
    const output: string[] = [];
    expect(
      runCiFastCli({
        run: () => CI_FAST_INFRASTRUCTURE_EXIT_CODE,
        error: (message) => output.push(message),
      }),
    ).toBe(CI_FAST_INFRASTRUCTURE_EXIT_CODE);
    expect(output).toEqual([
      `\n${CI_FAST_OWNER_INFRASTRUCTURE_PREFIX}${CI_FAST_NESTED_INFRASTRUCTURE_CAUSE}\n`,
    ]);
  });

  it('keeps exit 2 for policy errors', () => {
    const output: string[] = [];
    expect(
      runCiFastCli({
        run: () => {
          throw new Error('invalid ci-fast policy');
        },
        error: (message) => output.push(message),
      }),
    ).toBe(2);
    expect(output).toEqual(['invalid ci-fast policy\n']);
  });

  it('fails closed for an option-like base and a non-deferred child failure', () => {
    expect(() => fastBase({ STATION_CI_FAST_BASE: '--bad' })).toThrow(
      'must be a Git ref',
    );
    let calls = 0;
    expect(
      runCiFast({
        env: { STATION_CI_FAST_BASE: 'base-sha' },
        execute() {
          calls += 1;
          return 1;
        },
      }),
    ).toBe(1);
    expect(calls).toBe(1);
  });

  it('reserves time for static invariants and passes the remaining budget to each command', () => {
    let clock = 1_000;
    const calls: number[] = [];
    expect(
      runCiFast({
        env: { STATION_CI_FAST_BASE: 'base-sha' },
        now: () => clock,
        execute(_command, _args, { timeout }) {
          calls.push(timeout);
          clock += 12_345;
          return 0;
        },
      }),
    ).toBe(0);
    // The early ratchet runs with the whole budget; the selector's own
    // allowance then leaves the static reserve.
    const early = FAST_EARLY_COMMANDS.length;
    expect(calls).toEqual([
      ...FAST_EARLY_COMMANDS.map(
        (_, index) => FAST_FEEDBACK_TIMEOUT_MS - 12_345 * index,
      ),
      FAST_FEEDBACK_TIMEOUT_MS - 12_345 * early - FAST_STATIC_RESERVE_MS,
      ...FAST_STATIC_COMMANDS.map(
        (_, index) => FAST_FEEDBACK_TIMEOUT_MS - 12_345 * (early + index + 1),
      ),
    ]);
  });

  it('reports budget exhaustion without blaming the unlaunched next check', () => {
    let clock = 1_000;
    const launched: string[] = [];
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = runCiFastCli({
      run: () =>
        runCiFast({
          env: { STATION_CI_FAST_BASE: 'base-sha' },
          now: () => clock,
          execute(_command, args) {
            launched.push(args[0]);
            if (args[0] === 'scripts/run-changed-verification.mjs')
              clock += FAST_FEEDBACK_TIMEOUT_MS;
            return 0;
          },
          report: (line) => stdout.push(line),
        }),
      error: (line) => stderr.push(line),
    });
    expect(exitCode).toBe(CI_FAST_INFRASTRUCTURE_EXIT_CODE);
    expect(launched).toEqual([
      'scripts/state-primitives-ratchet.mjs',
      'scripts/run-changed-verification.mjs',
    ]);
    const infrastructureCause = stderr
      .join('')
      .trim()
      .slice(CI_FAST_OWNER_INFRASTRUCTURE_PREFIX.length);
    const summary = summarizeVerificationOutput({
      stdout: stdout.join(''),
      stderr: stderr.join(''),
      infrastructureCause,
      terminal: { status: 'infrastructure_error', exitCode },
      counts: { executed: 0, passed: 0, failed: 0, infrastructureErrors: 1 },
      cleanup: { status: 'not_required', survivingOwnedChildren: 0 },
      maxBytes: 4096,
    });
    expect(summary.failingStep).toBeUndefined();
    expect(summary.infrastructureCause).toBe(
      'ci:fast exceeded its 15-minute feedback budget before launching scripts/node-runtime-contract.mjs',
    );
    expect(stdout.join('')).not.toContain(
      '[ci:fast] step scripts/node-runtime-contract.mjs',
    );
  });
});

describe('Changesets workspace validation through ci:fast', () => {
  it.each(['@fixture/published', '@fixture/root', 'empty'])(
    'checks native release planning for %s',
    async (target) => {
      const dir = mkdtempSync(join(tmpdir(), 'station-changeset-gate-'));
      contentGateRepos.add(dir);
      mkdirSync(join(dir, 'packages', 'published'), { recursive: true });
      mkdirSync(join(dir, '.changeset'));
      mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true });
      copyFileSync(
        join(process.cwd(), 'scripts', 'check-changesets.mjs'),
        join(dir, 'scripts', 'check-changesets.mjs'),
      );
      copyEntryGuard(dir);
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({
          name: '@fixture/root',
          private: true,
          version: '1.0.0',
          scripts: { changeset: 'changeset' },
        }),
      );
      writeFileSync(
        join(dir, 'pnpm-workspace.yaml'),
        'packages:\n  - packages/*\n',
      );
      writeFileSync(
        join(dir, 'packages', 'published', 'package.json'),
        JSON.stringify({ name: '@fixture/published', version: '1.0.0' }),
      );
      writeFileSync(
        join(dir, '.changeset', 'config.json'),
        JSON.stringify({
          changelog: false,
          fixed: [],
          linked: [],
          access: 'public',
          baseBranch: 'main',
          updateInternalDependencies: 'patch',
          ignore: [],
          privatePackages: true,
        }),
      );
      writeFileSync(
        join(dir, '.changeset', 'fixture.md'),
        target === 'empty'
          ? '---\n---\n\nRoot-only acknowledgement.\n'
          : `---\n"${target}": patch\n---\n\nFixture release note.\n`,
      );
      symlinkSync(
        join(process.cwd(), 'node_modules'),
        join(dir, 'node_modules'),
        'junction',
      );
      const result = runOnlyFastGate(
        dir,
        CHANGESET_STATUS_FAST_COMMAND as readonly [string, readonly string[]],
      );
      if (target !== '@fixture/root') {
        const plan = await checkChangesets(dir);
        expect(plan.packages).toEqual(
          target === 'empty' ? [] : ['@fixture/published'],
        );
        expect(result.status, result.output).toBe(0);
        expect(result.output).toContain(
          target === 'empty' ? '(none)' : '@fixture/published',
        );
      } else {
        await expect(checkChangesets(dir)).rejects.toThrow(
          'package @fixture/root which is not in the workspace',
        );
        expect(result.status).not.toBe(0);
        expect(result.output).toContain(
          'package @fixture/root which is not in the workspace',
        );
      }
    },
  );
});

describe('parallel static waves in runCiFastAsync', () => {
  it('partitions every FAST_STATIC_COMMANDS member once, isolates heavy checks, and defaults unknown commands to serial', () => {
    const waves = planCiFastStaticWaves(FAST_STATIC_COMMANDS);
    const flatIds = waves.flatMap((wave) =>
      wave.steps.map((step) => ciFastStepId(step.command, step.args)),
    );
    const expectedIds = FAST_STATIC_COMMANDS.map(([command, args]) =>
      ciFastStepId(command, args),
    );
    expect(flatIds).toHaveLength(expectedIds.length);
    expect(new Set(flatIds)).toEqual(new Set(expectedIds));

    // Preconditions run serially before the parallel read-only wave.
    expect(waves[0]).toMatchObject({
      kind: 'serial',
      name: 'scripts/node-runtime-contract.mjs',
    });
    expect(waves[1]).toMatchObject({
      kind: 'serial',
      name: 'dependencies:verify',
    });
    expect(waves[2]).toMatchObject({
      kind: 'parallel',
      name: 'read-only-static-gates',
    });

    // Heavy memory/CPU stages never share a parallel wave (#5884, #7124).
    for (const heavy of [
      'scripts/code-health-gate.mjs',
      'verification:policy:gate',
      'veritas:readiness',
      'scripts/typecheck-aggregate.mjs',
    ]) {
      const ownerWave = waves.find((wave) =>
        wave.steps.some((step) => step.id === heavy),
      );
      expect(ownerWave?.kind, heavy).toBe('serial');
      expect(ownerWave?.steps, heavy).toHaveLength(1);
    }

    // Build preconditions run immediately before typecheck-aggregate.mjs.
    const buildIndex = waves.findIndex(
      (wave) => wave.name === 'typecheck-preconditions',
    );
    const typecheckIndex = waves.findIndex(
      (wave) => wave.name === 'scripts/typecheck-aggregate.mjs',
    );
    expect(buildIndex).toBeGreaterThan(2);
    expect(typecheckIndex).toBe(buildIndex + 1);

    // Any unrecognized future command fails safe into its own serial wave.
    const withUnknown = planCiFastStaticWaves([
      ...FAST_STATIC_COMMANDS,
      ['npm', ['run', 'future:stateful:gate']],
    ]);
    const unknownWave = withUnknown.find((wave) =>
      wave.steps.some((step) => step.id === 'future:stateful:gate'),
    );
    expect(unknownWave).toMatchObject({ kind: 'serial' });
    expect(unknownWave?.steps).toHaveLength(1);
  });

  it('bounds parallelism, flushes passing steps before failing steps in catalog order, and preserves the first failing exit code', async () => {
    let active = 0;
    let peak = 0;
    const reports: string[] = [];
    const executedIds: string[] = [];
    const deferred: Array<() => void> = [];

    const run = runCiFastAsync({
      env: {
        STATION_CI_FAST_BASE: 'base-sha',
        [FAST_SCOPE_ENV]: FAST_SCOPE_STATICS,
        STATION_GATE_CONCURRENCY: '3',
      },
      now: () => 1_000,
      execute(command, args, { capture, env: childEnv }) {
        const id = ciFastStepId(command, args);
        executedIds.push(id);
        if (!capture) return 0;
        // Parallel wave children must cap nested concurrency to 1.
        expect(childEnv?.STATION_GATE_CONCURRENCY).toBe('1');
        active += 1;
        peak = Math.max(peak, active);
        return new Promise((resolvePromise) => {
          const finish = () => {
            active -= 1;
            if (id === 'lockfile-sync:gate') {
              resolvePromise({
                status: 7,
                stdout: 'lockfile failure detail\n',
                stderr: '',
              });
            } else if (id === 'gate:test-import-existence') {
              resolvePromise({
                status: 1,
                stdout: 'test-import failure detail\n',
                stderr: '',
              });
            } else {
              resolvePromise({ status: 0, stdout: '', stderr: '' });
            }
          };
          if (id === 'lockfile-sync:gate') {
            // Settle later than the other failing step to prove catalog-order exit selection.
            deferred.push(finish);
          } else {
            queueMicrotask(finish);
          }
        });
      },
      report: (message) => {
        reports.push(message);
      },
      reportError: () => {},
    });

    await vi.waitFor(() => expect(deferred).toHaveLength(1));
    deferred[0]();
    const status = await run;

    expect(status).toBe(7);
    expect(peak).toBe(3);
    // Heavy waves never launched after the read-only wave failed.
    expect(executedIds).not.toContain('scripts/code-health-gate.mjs');
    expect(executedIds).not.toContain('scripts/typecheck-aggregate.mjs');
    const stepMarkers = reports
      .map((line) => CI_FAST_STEP_MARKER_PATTERN.exec(line.trimEnd())?.[1])
      .filter((id): id is string => Boolean(id));
    // Both failing steps appear at the end in catalog order so the verification
    // reporter always attributes a genuine failing step.
    expect(stepMarkers.slice(-2)).toEqual([
      'lockfile-sync:gate',
      'gate:test-import-existence',
    ]);
    const summary = summarizeVerificationOutput({
      stdout: reports.join(''),
      stderr: '',
      terminal: { status: 'failed', exitCode: status },
      counts: { executed: 0, failed: 0, passed: 0 },
      cleanup: { status: 'not_required', survivingOwnedChildren: 0 },
      maxBytes: 4096,
    });
    expect(['lockfile-sync:gate', 'gate:test-import-existence']).toContain(
      summary.failingStep,
    );
  });

  it('refuses invalid STATION_GATE_CONCURRENCY with policy exit 2 via runCiFastCliAsync', async () => {
    const errors: string[] = [];
    const status = await runCiFastCliAsync({
      run: () =>
        runCiFastAsync({
          env: {
            STATION_CI_FAST_BASE: 'base-sha',
            [FAST_SCOPE_ENV]: FAST_SCOPE_STATICS,
            STATION_GATE_CONCURRENCY: '0',
          },
          execute: () => 0,
        }),
      error: (message) => {
        errors.push(message);
      },
    });
    expect(status).toBe(2);
    expect(errors.join('')).toContain('STATION_GATE_CONCURRENCY');
  });

  it('fails closed on a real failing gate executed through runCiFastAsync', async () => {
    const root = makeTempDir('station-ci-fast-async-fail-');
    mkdirSync(join(root, 'scripts'));
    writeFileSync(
      join(root, 'scripts', 'state-primitives-ratchet.mjs'),
      'process.exit(0);\n',
    );
    writeFileSync(
      join(root, 'scripts', 'node-runtime-contract.mjs'),
      'process.exit(0);\n',
    );
    writeFileSync(
      join(root, 'scripts', 'check-changesets.mjs'),
      'console.error("deliberate failing gate"); process.exit(17);\n',
    );
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ type: 'module' }),
    );
    const reports: string[] = [];
    const stderr: string[] = [];
    const status = await runCiFastAsync({
      cwd: root,
      env: {
        STATION_CI_FAST_BASE: 'base-sha',
        [FAST_SCOPE_ENV]: FAST_SCOPE_STATICS,
        STATION_GATE_CONCURRENCY: '2',
      },
      execute(command, args, options) {
        const id = ciFastStepId(command, args);
        if (id !== 'scripts/check-changesets.mjs') return 0;
        const result = spawnSync(command, [...args], {
          cwd: options.cwd,
          encoding: 'utf8',
          windowsHide: true,
        });
        return {
          status: result.status ?? 1,
          stdout: result.stdout ?? '',
          stderr: result.stderr ?? '',
        };
      },
      report: (message) => {
        reports.push(message);
      },
      reportError: (message) => {
        stderr.push(message);
      },
    });
    expect(status).toBe(17);
    expect(stderr.join('')).toContain('deliberate failing gate');
    expect(reports.join('')).toContain(
      '[ci:fast] step scripts/check-changesets.mjs',
    );
  });
});
