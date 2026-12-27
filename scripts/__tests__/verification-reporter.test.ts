import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  chmodSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { ciFastStepMarker } from '../lib/ci-fast-step-marker.mjs';
import { summarizeLaneResults } from '../lib/npm-lane-aggregate.mjs';
import { captureOwnedProcessOutput } from '../lib/owned-process.mjs';
import { executionEquivalenceKey } from '../lib/verification-coordinator.mjs';
import {
  createVerificationReceipt,
  createVerificationRequest,
} from '../lib/verification-receipt.mjs';
import { redactVerificationOutput } from '../lib/verification-redaction.mjs';
import {
  captureBoundedOutput,
  gcVerificationArtifacts,
  isContainedPathSuffix,
  MAX_REDACTED_ATTACHMENT_BYTES,
  normalizeDeclaredCause,
  persistPlaywrightAttachments,
  persistVerificationOutput,
  projectVerificationArtifacts,
  readVerifiedVerificationArtifact,
  summarizeVerificationOutput,
  sweepVerificationArtifactOrphans,
  verifyVerificationArtifacts,
} from '../lib/verification-reporter.mjs';
import {
  CI_FAST_BUDGET_EXCEEDED_CAUSE,
  describeCiFastCommand,
  FAST_STATIC_COMMANDS,
} from '../run-ci-fast.mjs';
import { FIXTURE_TOOLCHAIN_IDENTITY } from './fixtures/verification-toolchain.mjs';

function privateKeyMarker(position: 'BEGIN' | 'END', kind: string): string {
  return ['-----', position, ' ', kind, ' PRIVATE', ' KEY', '-----'].join('');
}

/** The terminal escape byte, spelled rather than embedded in source. */
const ESC = String.fromCharCode(27);

const roots: string[] = [];
const requestKey = 'a'.repeat(64);
const otherRequestKey = 'b'.repeat(64);
const thirdRequestKey = 'c'.repeat(64);
const measured = {
  counts: { executed: 3, passed: 2, failed: 1, infrastructureErrors: 0 },
  cleanup: { status: 'passed', survivingOwnedChildren: 0 },
};
function root() {
  const value = mkdtempSync(join(tmpdir(), 'station-reporter-'));
  roots.push(value);
  return value;
}
function outputDirectory(workspace: string, key: string) {
  const path = join(workspace, '.kontourai/verification-output', key);
  mkdirSync(path, { recursive: true });
  utimesSync(path, new Date(1), new Date(1));
  return path;
}
function claimedInactive() {
  return {
    activityResolver: () => 'inactive' as const,
    withMutationClaim: (_key: string, callback: () => void) => callback(),
  };
}

const gcProvenance = {
  repositoryId: 'f'.repeat(64),
  worktree: '/fixture',
  headSha: 'e'.repeat(40),
  workspaceDigest: 'd'.repeat(64),
  environmentDigest: 'c'.repeat(64),
  dependencyDigest: 'b'.repeat(64),
  nodeVersion: 'v24.18.0',
  toolchain: 'npm@fixture',
  toolchainIdentity: FIXTURE_TOOLCHAIN_IDENTITY,
  platform: 'darwin',
  arch: 'arm64',
};

function writeOldGcDirectory(
  workspace: string,
  directory: string,
  key: string,
) {
  const path = join(workspace, directory, key);
  mkdirSync(path, { recursive: true });
  utimesSync(path, new Date(1), new Date(1));
  return path;
}

function writeCommittedReceipt(workspace: string) {
  const request = createVerificationRequest('ci-fast', gcProvenance);
  const key = request.key;
  const receipt = createVerificationReceipt({
    request,
    status: 'completed',
    exitCode: 0,
    counts: { executed: 1, passed: 1, failed: 0, infrastructureErrors: 0 },
    cleanup: { status: 'passed', survivingOwnedChildren: 0 },
    before: gcProvenance,
    after: gcProvenance,
  });
  const path = join(
    workspace,
    '.kontourai/verification-receipts',
    `${key}.canonical.json`,
  );
  mkdirSync(join(path, '..'), { recursive: true });
  const contents = `${JSON.stringify(receipt, null, 2)}\n`;
  writeFileSync(path, contents);
  writeFileSync(
    `${path}.commit.json`,
    JSON.stringify({
      requestKey: key,
      receiptDigest: createHash('sha256').update(contents).digest('hex'),
      committed: true,
    }),
  );
  return key;
}
afterEach(() => {
  for (const value of roots.splice(0))
    rmSync(value, { recursive: true, force: true });
});

describe('verification reporter', () => {
  test('rejects Windows parent traversal and absolute path suffixes', () => {
    const windowsPathShape = { isAbsolute: win32.isAbsolute, sep: win32.sep };
    expect(isContainedPathSuffix('child\\artifact.txt', windowsPathShape)).toBe(
      true,
    );
    expect(isContainedPathSuffix('..\\outside.txt', windowsPathShape)).toBe(
      false,
    );
    expect(isContainedPathSuffix('C:\\outside.txt', windowsPathShape)).toBe(
      false,
    );
  });

  test.each([
    ['success', 'Tests 3 passed'],
    ['assertion', 'AssertionError'],
    ['type-error', 'TypeError'],
    ['timeout', 'timed out'],
    ['empty-suite', 'No test files'],
    ['sigterm', 'SIGTERM'],
    ['parser-error', '{not-valid-json'],
    ['cleanup-failure', 'cleanup failed'],
  ])(
    'summarizes the %s fixture with its causal semantic retained when it fits',
    (name, semantic) => {
      const fixture = readFileSync(
        fileURLToPath(
          new URL(
            `./fixtures/verification-output/${name}.txt`,
            import.meta.url,
          ),
        ),
        'utf8',
      );
      const summary = summarizeVerificationOutput({
        stdout: fixture,
        terminal: { status: name },
        ...measured,
        maxBytes: 512,
      });
      expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(
        512,
      );
      expect(summary).toMatchObject({ terminal: name, ...measured });
      expect(JSON.stringify(summary)).toContain(semantic);
    },
  );

  test('prefers the vitest FAIL line naming the file over ambient stderr noise (station#2591)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '2026-08-13T22:08:25.218Z app:api Failed to fetch historical events: SyntaxError: Unexpected end of JSON input',
        ' FAIL  src-ui/src/__tests__/SomeSuite.test.tsx > renders',
        'AssertionError: expected truth',
        'Tests 1 failed | 3 passed',
      ].join('\n'),
      terminal: { status: 'failed' },
      counts: { executed: 4, passed: 3, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 1024,
    });
    expect(summary.firstCausalExcerpt).toContain(
      'FAIL  src-ui/src/__tests__/SomeSuite.test.tsx',
    );
    expect(summary.firstCausalExcerpt).not.toContain('historical events');
  });

  // The stdout below is a verbatim capture of `npx biome check` on a file with
  // one unused suppression (a warning, line 1) and one redeclaration (an error,
  // line 4). Biome puts severity on the marker line AFTER the header, so the
  // header alone is unrankable -- which is why this fixture keeps both lines
  // rather than asserting against a header shape invented here.
  test('ranks an error above a warning that appears above it (station#1871)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> station@0.1.0 lint:check',
        '> biome check src-ui/',
        'src-ui/src/probe.ts:1:1 suppressions/unused \u2501\u2501\u2501\u2501\u2501',
        '  ! Suppression comment has no effect. Remove the suppression or make sure you are suppressing the correct rule.',
        'src-ui/src/probe.ts:4:17 lint/suspicious/noRedeclare \u2501\u2501\u2501\u2501\u2501',
        "  \u00d7 'probeDupe' is redeclared in the same scope.",
        'Found 1 error.',
        'Found 1 warning.',
      ].join('\n'),
      terminal: { status: 'failed' },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.firstCausalExcerpt).toContain('noRedeclare');
    expect(summary.firstCausalExcerpt).not.toContain('suppressions/unused');
  });

  test('matches only the echoed error when Veritas repeats stderr in JSON', () => {
    const warning = 'old.ts:1:1 lint/style/foo ━━━';
    const error =
      'src\\new.ts:2:8 lint/correctness/noUnusedImports FIXABLE ━━━';
    const stderr = [warning, '  ! warning', error, '  × unused'].join('\r\n');
    const stdout = JSON.stringify({ stderr }, null, 2);
    const summarize = (output: string) =>
      summarizeVerificationOutput({
        stdout,
        stderr: output,
        terminal: { status: 'failed', exitCode: 1 },
        ...measured,
      });
    expect(summarize(`other.ts:1:1 error unrelated\n${stderr}`)).toMatchObject({
      firstCausalExcerpt: error,
      causalExcerpts: [error],
      causeStream: 'stderr',
    });
    expect(summarize('')).toMatchObject({
      firstCausalExcerpt: expect.stringContaining('"stderr"'),
    });
  });

  test('keeps a passing-step warning as context when the failing step is silent', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> station@0.1.0 lint:check',
        'src-ui/src/probe.ts:1:1 suppressions/unused \u2501\u2501\u2501\u2501\u2501',
        '  ! Suppression comment has no effect.',
        'Found 1 warning.',
        '> station@0.1.0 gate:workflows',
      ].join('\n'),
      terminal: { status: 'failed' },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.failingStep).toBe('gate:workflows');
    expect(summary.firstCausalExcerpt).toBeUndefined();
    expect(summary.causalExcerpts).toBeUndefined();
    expect(summary.diagnosticExcerpts).toEqual([
      expect.stringContaining('suppressions/unused'),
    ]);
  });

  // A truncated capture is a PREFIX: the child kept running and its later
  // output was dropped, so the last header present belongs to a step that
  // finished fine. Naming it accuses a passing step (review of station#1871).
  test('omits failingStep when the capture was truncated (station#1871)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> station@0.1.0 build:connect',
        'built.',
        '> station@0.1.0 proof:sdk-builds',
      ].join('\n'),
      stderr: '',
      terminal: { status: 'infrastructure_error', truncated: true },
      counts: { executed: 1, passed: 0, failed: 0, infrastructureErrors: 1 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    // Absent, not null: the field is omitted entirely rather than carrying a
    // placeholder, so a reader never sees a key named for a failure.
    expect(summary.failingStep).toBeUndefined();
  });

  // `completed` with a non-zero exit is a real non-pass. Testing the status
  // alone stayed silent on exactly the run the field exists for.
  test('reports failingStep for a completed status carrying a non-zero exit (station#1871)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> station@0.1.0 lint:check',
        'ok',
        '> station@0.1.0 typecheck:scripts',
        'tsc failed',
      ].join('\n'),
      stderr: '',
      terminal: { status: 'completed', exitCode: 2 },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.failingStep).toBe('typecheck:scripts');
  });

  // #2922 review: a direct `node` step prints no npm header, so a failing
  // code-health gate was blamed on the npm step before it.
  test('names a failing direct-node ci:fast step, not the npm step before it', () => {
    const steps = FAST_STATIC_COMMANDS.slice(
      0,
      FAST_STATIC_COMMANDS.findIndex(([, args]) =>
        args.includes('scripts/code-health-gate.mjs'),
      ) + 1,
    );
    // The npm step the old attribution named sits before the failing one.
    expect(steps.some(([command]) => command === 'npm')).toBe(true);
    const stdout = steps.flatMap(([command, args], index) => {
      const last = index === steps.length - 1;
      return [
        ciFastStepMarker(command, args).trimEnd(),
        ...(command === 'npm'
          ? [
              `> @kontourai/station-core@0.1.11 ${args[1]}`,
              `> node scripts/${args[1]}.mjs`,
            ]
          : []),
        last ? 'code-health: 2 introduced unused exports' : 'ok',
        `[ci:fast] ${describeCiFastCommand(command, [...args])} 0.4s`,
      ];
    });
    const summary = summarizeVerificationOutput({
      stdout: stdout.join('\n'),
      stderr: '',
      terminal: { status: 'failed', exitCode: 1 },
      counts: { executed: 0, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.failingStep).toBe('scripts/code-health-gate.mjs');
  });

  test('an npm step keeps its own script name under the ci:fast marker', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        ciFastStepMarker('npm', ['run', 'lockfile-sync:gate']).trimEnd(),
        '> @kontourai/station-core@0.1.11 lockfile-sync:gate',
        'lockfile drift',
      ].join('\n'),
      stderr: '',
      terminal: { status: 'failed', exitCode: 1 },
      counts: { executed: 0, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.failingStep).toBe('lockfile-sync:gate');
  });

  test('a failed coverage aggregate does not accuse its passing Android bucket', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> station@0.1.0 test:android',
        '20 passed (1.0m)',
        '════ Playwright coverage summary ════',
        '  FAIL  smoke-live 3629s  3 failed, 26 passed',
        '  PASS  android 103s  20 passed',
      ].join('\n'),
      terminal: { status: 'failed', exitCode: 1 },
      counts: { executed: 49, passed: 46, failed: 3, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
    });
    expect(summary.failingStep).toBeUndefined();
    expect(summary.firstCausalExcerpt).toContain('FAIL  smoke-live');
  });

  test('a lane aggregate keeps its declared failure instead of blaming nested asset copying', () => {
    const aggregate = summarizeLaneResults(
      [
        {
          id: 'typecheck:scripts',
          ok: false,
          exitCode: 2,
          seconds: 1,
          stderr: 'scripts/probe.ts(1,1): error TS2322: wrong type',
        },
        {
          id: 'typecheck:ui',
          ok: true,
          exitCode: 0,
          seconds: 2,
          stdout: '> station@0.1.0 copy-assets\nCopied assets',
        },
      ],
      { label: 'typecheck' },
    );
    const summary = summarizeVerificationOutput({
      stdout: aggregate.text,
      terminal: { status: 'failed', exitCode: 1 },
      counts: { executed: 2, passed: 1, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
    });
    expect(summary.failingStep).toBeUndefined();
    expect(summary.firstCausalExcerpt).toContain('typecheck:scripts');
  });

  test('cleanup failure after a passing aggregate does not blame its final test bucket', () => {
    const summary = summarizeVerificationOutput({
      stdout:
        '> station@0.1.0 test:android\n20 passed\n════ Playwright coverage summary ════\n  PASS android 103s 20 passed',
      stderr: 'Error: owned cleanup failed',
      terminal: { status: 'failed', exitCode: 1 },
      counts: { executed: 20, passed: 20, failed: 0, infrastructureErrors: 0 },
      cleanup: { status: 'failed', survivingOwnedChildren: 1 },
    });
    expect(summary.failingStep).toBeUndefined();
    expect(summary.firstCausalExcerpt).toContain('owned cleanup failed');
  });

  test('a later independent failing step remains attributable after an aggregate passed', () => {
    const summary = summarizeVerificationOutput({
      stdout:
        'OK: typecheck -- all 13 lane(s) passed.\n> station@0.1.0 lint:check\nError: invalid syntax',
      terminal: { status: 'failed', exitCode: 1 },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
    });
    expect(summary.failingStep).toBe('lint:check');
  });

  // The release lane reported `failingStep: test:full:ordinary:raw` and a
  // `[vitest-corpus] ordinary: FAIL` tally for eight consecutive tagged
  // releases whose real terminal status was `timed_out`. Nothing had failed;
  // a 45-minute phase deadline had expired, which is why no failing test name
  // appeared anywhere in the receipt. These two statuses had no coverage at
  // all, which is how the misattribution survived.
  test.each(['timed_out', 'canceled'])(
    'names the in-flight step without calling it failing when the status is %s',
    (status) => {
      const summary = summarizeVerificationOutput({
        stdout: [
          '> station@0.1.0 verify:static:raw',
          'ok',
          '> station@0.1.0 test:full:ordinary:raw',
          'partial transcript',
        ].join('\n'),
        stderr: '',
        terminal: { status, exitCode: null },
        counts: { executed: 1, passed: 0, failed: 0, infrastructureErrors: 0 },
        cleanup: { status: 'passed', survivingOwnedChildren: 0 },
        maxBytes: 2048,
      });
      expect(summary.inFlightStep).toBe('test:full:ordinary:raw');
      expect(summary.failingStep).toBeUndefined();
      expect(summary.terminal).toBe(status);
    },
  );

  test('keeps the in-flight step out of a truncated capture, as failingStep already does', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> station@0.1.0 verify:static:raw',
        'ok',
        '> station@0.1.0 test:full:ordinary:raw',
      ].join('\n'),
      stderr: '',
      terminal: { status: 'timed_out', exitCode: null, truncated: true },
      counts: { executed: 1, passed: 0, failed: 0, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.inFlightStep).toBeUndefined();
    expect(summary.failingStep).toBeUndefined();
  });

  test('a completed status with a non-zero exit stays a failure, not an in-flight step', () => {
    const summary = summarizeVerificationOutput({
      stdout: ['> station@0.1.0 typecheck:scripts', 'tsc failed'].join('\n'),
      stderr: '',
      terminal: { status: 'completed', exitCode: 2 },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.failingStep).toBe('typecheck:scripts');
    expect(summary.inFlightStep).toBeUndefined();
  });

  // Found by this batch's own gate. Biome's format diagnostics have no
  // line:col -- the header is `<path> format ━━━` -- so the matcher did not
  // recognise them, and a run whose only ERROR was a formatting error reported
  // a noUselessFragments WARNING from an untouched file as the cause.
  test('ranks a biome format error above a preceding warning (station#1871)', () => {
    const summary = summarizeVerificationOutput({
      stdout: '> station@0.1.0 lint:check',
      stderr: [
        'src-ui/src/__tests__/homeVariantRoster.test.tsx:60:5 suppressions/unused \u2501\u2501\u2501',
        '  ! Suppression comment has no effect.',
        'scripts/lib/verification-reporter.mjs format \u2501\u2501\u2501',
        '  \u00d7 Formatter would have printed the following content:',
        'Found 1 error.',
      ].join('\n'),
      terminal: { status: 'failed', exitCode: 1 },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.firstCausalExcerpt).toContain('format');
    expect(summary.firstCausalExcerpt).not.toContain('suppressions/unused');
  });

  // The half of station#1871 that survived two earlier fixes. npm writes its
  // step headers to STDOUT only (verified against npm 11.17 with the streams
  // captured to separate files), so concatenating stdout and stderr and then
  // scoping by an npm header scoped nothing: every step's stderr stayed
  // eligible. Here an ambient TypeError logged by a PASSING step outranked the
  // real failure from a later step, while failingStep correctly named the
  // later step -- two fields contradicting each other.
  test("does not report a passing step's stderr noise as the cause (station#1871)", () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> station@0.1.0 test:full:raw',
        'Tests 4210 passed',
        '> station@0.1.0 proof:app-builds',
      ].join('\n'),
      stderr: [
        'TypeError: Cannot read properties of undefined (reading "socket")',
        'Error: ui bundle entry exceeded its ceiling: 257104 > 256983',
      ].join('\n'),
      terminal: { status: 'failed', exitCode: 1 },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.failingStep).toBe('proof:app-builds');
    expect(summary.firstCausalExcerpt).toContain('ui bundle entry exceeded');
    expect(summary.firstCausalExcerpt).not.toContain('TypeError');
    // stderr carries no step markers, so this excerpt was RANKED, not
    // attributed. Saying so is the honest half of the fix.
    expect(summary.causeStream).toBe('stderr');
  });

  // Absence of causeStream is itself a claim -- the stronger one. It must only
  // be absent when the excerpt really was scoped to the failing step.
  test('omits causeStream when the cause came from the scoped stdout (station#1871)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> station@0.1.0 lint:check',
        'ok',
        '> station@0.1.0 test:full:raw',
        ' FAIL  src-ui/src/__tests__/Some.test.tsx > renders',
      ].join('\n'),
      stderr: 'Error: noise from an earlier step',
      terminal: { status: 'failed', exitCode: 1 },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.firstCausalExcerpt).toContain('Some.test.tsx');
    expect(summary.causeStream).toBeUndefined();
  });

  // station#1827: the runner's own final word wins over the scan, for the one
  // terminal it explains and no other. Both cases below feed the SAME capture
  // and the SAME cause, so only the terminal discriminates them -- and the
  // capture carries an `Error:`-shaped line the scan does choose, which is
  // what gives the first assertion any power at all.
  test('a runner-declared cause outranks the scan only for the terminal it explains (station#1827)', () => {
    const capture = {
      stdout: '          Error: observer failed',
      stderr: '[station-ci-fast-owner-final] ci:fast exceeded its budget',
      counts: { executed: 1, passed: 0, failed: 0, infrastructureErrors: 1 },
      cleanup: { status: 'not_required', survivingOwnedChildren: 0 },
      infrastructureCause: 'ci:fast exceeded its budget',
      maxBytes: 2048,
    };
    const stopped = summarizeVerificationOutput({
      ...capture,
      terminal: { status: 'infrastructure_error', exitCode: null },
    });
    expect(stopped.firstCausalExcerpt).toBe('ci:fast exceeded its budget');
    // Ranked below, never deleted: the scan stays a second line.
    expect(stopped.causalExcerpts).toEqual([
      'ci:fast exceeded its budget',
      '          Error: observer failed',
    ]);
    // The `causeStream` caveat says the excerpt "was picked by severity and
    // position". Nothing picked this one, so the caveat would be false.
    expect(stopped.causeStream).toBeUndefined();

    // Same cause, same capture, a status the cause does not explain. Nothing
    // about a `failed` lane's reporting changes.
    const red = summarizeVerificationOutput({
      ...capture,
      terminal: { status: 'failed', exitCode: 1 },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
    });
    expect(red.firstCausalExcerpt).toBe('          Error: observer failed');
    expect(red.causalExcerpts).toEqual(['          Error: observer failed']);

    // station#1827 fix round 2: this function uses the cause it is GIVEN and
    // does not re-derive it, so the admission test here is shape-only. A
    // caller that hands it nothing gets no cause and the scan wins. Rejecting
    // a blank or unredacted declaration belongs to `normalizeDeclaredCause`
    // and to `reportExecution`, which are where it is asserted -- putting a
    // trim or a redaction pass here would be the second derivation that made
    // the summary and the receipt disagree in the first place.
    const absent = summarizeVerificationOutput({
      ...capture,
      terminal: { status: 'infrastructure_error', exitCode: null },
      infrastructureCause: '',
    });
    expect(absent.firstCausalExcerpt).toBe('          Error: observer failed');

    // station#1827 review item 7: the marker that says which of the two the
    // head excerpt is. Withholding `causeStream` for a declared cause left the
    // summary unable to say anything at all, so a declaration and a scan
    // guess rendered identically.
    expect(stopped.infrastructureCause).toBe('ci:fast exceeded its budget');
    expect(stopped.causeStream).toBeUndefined();
    expect(red.infrastructureCause).toBeUndefined();
    expect(absent.infrastructureCause).toBeUndefined();

    // station#1827 fix round 2: the parameter is used VERBATIM. This is the
    // assertion that pins "no second derivation" directly, rather than
    // through a consequence of it.
    //
    // Pinning it through non-idempotence does not work, and round 4 corrected
    // why. The recorded reason was that a reorder had made the function
    // idempotent over ~300k randomised inputs; that was false OF ROUND 4 --
    // a structured sweep found inputs where it was not. (Round 5's exit
    // condition made every accepted value a fixed point -- which round 6 then
    // stopped being true by adding an arm that exits when the value is NOT
    // one, and round 7 removed the last consumer that depended on it.) The
    // round-4 randomised corpus simply never built
    // one, because it contained no growth-producing redaction upstream of a
    // token, which is the whole discriminating shape (the same blind spot the
    // no-token-at-the-end sweep below had).
    //
    // The real reason the injection passed is narrower and duller: the
    // FIXTURE value was one the normalizer returns unchanged, so re-deriving
    // it was a no-op on that input whatever the function's general behaviour.
    // A value the normalizer WOULD change is therefore the discriminator.
    // A value the normalizer WOULD change is therefore the only discriminator
    // left -- and it is the truer statement anyway, because the contract is
    // "uses what it is given", not "happens to agree with a second pass".
    //
    // It reads as "the summarizer does not sanitize", and that is exactly
    // right: sanitizing is `normalizeDeclaredCause`'s job, `reportExecution`
    // is the only production caller, and a safety net here would be the
    // second derivation wearing a disguise.
    const unnormalized = '  padded declaration  ';
    expect(normalizeDeclaredCause(unnormalized)).not.toBe(unnormalized);
    const verbatim = summarizeVerificationOutput({
      ...capture,
      terminal: { status: 'infrastructure_error', exitCode: null },
      infrastructureCause: unnormalized,
    });
    expect(verbatim.firstCausalExcerpt).toBe(unnormalized);
    expect(verbatim.infrastructureCause).toBe(unnormalized);

    // The marker is additive and LOWEST priority: a cap tight enough to cut
    // the excerpt drops the marker rather than the excerpt. That direction is
    // the point -- a reader who loses the marker assumes the excerpt was
    // scanned, which understates confidence, where losing the excerpt would
    // lose the diagnostic itself.
    //
    // It also bounds what this file can claim about the marker's VALUE. The
    // implementation seeds it from the already-truncated `firstCausalExcerpt`
    // so the two can never describe one declaration differently, but sweeping
    // every cap from 180 to 3000 bytes finds no cap where the marker survives
    // a truncated excerpt, so that choice is unobservable here: the equality
    // below holds under either implementation. It is a guarantee by
    // construction, asserted as far as it can be and no further.
    const long = `ci:fast exceeded its budget ${'x'.repeat(300)}`;
    let markersSeen = 0;
    let truncationsSeen = 0;
    for (const maxBytes of [200, 260, 340, 512, 2048]) {
      const capped = summarizeVerificationOutput({
        ...capture,
        terminal: { status: 'infrastructure_error', exitCode: null },
        infrastructureCause: long,
        maxBytes,
      });
      // The excerpt is the declaration at every cap -- the byte budget cuts
      // it, it never falls back to the decoy.
      expect(long.startsWith(capped.firstCausalExcerpt as string)).toBe(true);
      if ((capped.firstCausalExcerpt as string) === long) {
        markersSeen += 1;
        expect(capped.infrastructureCause).toBe(capped.firstCausalExcerpt);
      } else {
        truncationsSeen += 1;
        expect(capped.infrastructureCause).toBeUndefined();
      }
    }
    // Neither half of the sweep is vacuous: caps that really truncate, and at
    // least one that really carries the marker.
    expect(truncationsSeen).toBeGreaterThan(0);
    expect(markersSeen).toBeGreaterThan(0);
  });

  // station#1827 review item 2: one normalization, shared by every writer that
  // records a declared cause, so the summary and the receipt agree by
  // structure rather than by two writers being written carefully.
  // station#1827 fix round 2. This function is called ONCE per run and its
  // result threaded to every consumer, so what has to hold is not that a
  // second pass agrees -- it does not, and the delta review proved it -- but
  // that the single value it returns is safe to persist and to render.
  test('bounds and redacts a declared cause on its real end, and refuses a non-declaration (station#1827)', () => {
    const esc = String.fromCharCode(27);
    // Escapes come off BEFORE redaction, and this is the shape that proves the
    // order rather than merely exercising it: a token whose CHARACTER CLASS
    // the escape breaks. `ghp_[A-Za-z0-9]{36,}` sees only 20 alphanumerics
    // before the escape and does not match, so redacting first leaves the
    // token intact and the later strip reassembles it into the excerpt.
    //
    // A `Bearer <token>` fixture does NOT discriminate here -- that pattern's
    // `[^\s"'`,;]+` matches the escape bytes too, so it redacts either way.
    // (Found by injecting the reversed order and watching this test pass.)
    const split = normalizeDeclaredCause(
      `stopped after ghp_${'A'.repeat(20)}${esc}[0m${'B'.repeat(20)}`,
    );
    expect(split).toContain('[REDACTED]');
    expect(split).not.toContain('ghp_');
    expect(split).not.toContain('B'.repeat(20));
    expect(split).not.toContain(esc);

    // Not declarations.
    expect(normalizeDeclaredCause('   ')).toBeNull();
    expect(normalizeDeclaredCause('')).toBeNull();
    expect(normalizeDeclaredCause(undefined)).toBeNull();
    expect(normalizeDeclaredCause(`${esc}[0m`)).toBeNull();

    // The case the delta review found, swept rather than sampled. A cause long
    // enough to be cut lands the cut somewhere inside a token for SOME offset,
    // and `verification-redaction.mjs` carries `$`-anchored rules for exactly
    // that -- rules that can only fire on the string's real end. Bounding
    // after redacting (the first round's order) left the fragment in the value
    // AND made a second pass return something different.
    //
    // Three properties, on every offset: within the byte bound, no unredacted
    // token fragment at the end, and never a partial `[REDACTED]` (a cut
    // inside the replacement reads as content, not as a redaction).
    // Every proper prefix of `[REDACTED]`, INCLUDING the nine-character
    // `[REDACTED`. Round 4 wrote this regex stopping at `[REDACTE`, so it
    // could not see the one shape round 6's fragment-strip fix is about, and
    // the injection that defeats that fix passed against it. An assertion is
    // only as wide as its pattern.
    const partialMarker = /\[R(?:E(?:D(?:A(?:C(?:T(?:E(?:D)?)?)?)?)?)?)?$/;
    // The canonical classes `verification-redaction.mjs` carries that CAN be
    // left partial at an end. Round 7 added `Bearer`/`Basic` here, and both
    // discriminate -- deleting either rule from the redactor gives 16 and 19
    // hits.
    //
    // It also added a URL-credential clause, which round 8 removes: that form
    // is rewritten mid-string, before any bound, so an end-anchored pattern
    // can never see it, and the clause gave zero hits while 191 outputs
    // carried the raw secret. A rule that cannot fire is not coverage. The
    // assertion that does cover it is below, on the values themselves.
    const tokenTail =
      /(?:gh[pousr]_[A-Za-z0-9]*|github_pat_[A-Za-z0-9_]*|\bsk-[A-Za-z0-9_-]*|(?:AKIA|ASIA)[0-9A-Z]*|\b(?:Bearer|Basic)\s+(?!\[REDACTED\]$)\S*)$/i;
    //
    // Round-4 review, M2: this corpus was padding plus ONE token, which never
    // makes redaction grow the value, so the growth branch -- cut back, strip
    // the marker fragment, trim -- was never entered and the assertion was
    // correct and powerless. 92 inputs violated the very property it states.
    // A growth-producing redaction UPSTREAM of the trailing token is the
    // entire discriminating case, so the sweep now carries one, and trailing
    // words after the token so a cut can land just past `<token> `.
    let cutInsideToken = 0;
    let grewPastBound = 0;
    for (let pad = 200; pad <= 520; pad += 4) {
      for (const token of [
        'ghp_ABCDEFG',
        'github_pat_ABCDEFGHIJ',
        'sk-ABCDEFGHIJ',
        'AKIAABCDEFG',
        'ghp_ABCDEFGHIJKLMNOPQRSTUV',
        // The three classes the detector above used to omit, so the corpus
        // and the detector are no longer drawn from one list.
        'Bearer abcdefghijklmnop',
        'Basic Zm9vOmJhcjpiYXo=',
        'https://user:hunter2hunter2@example.test/path',
      ]) {
        for (const growth of [0, 1, 4, 16]) {
          const prefix = 'Bearer s '.repeat(growth);
          const raw = `${prefix}${'a'.repeat(pad)} ${token} and more trailing words here`;
          const value = normalizeDeclaredCause(raw) as string;
          expect(value).not.toBeNull();
          expect(Buffer.byteLength(value)).toBeLessThanOrEqual(512);
          expect(value).not.toMatch(tokenTail);
          // The end-anchored pattern above cannot speak for a class that is
          // rewritten mid-string, so the three fixtures added in round 7 are
          // checked on their contents instead. They are fully redacted at
          // baseline, unlike the four short tokens beside them, which survive
          // by design -- the redactor's full-token rules need 36, 20 and 16
          // characters and these are shorter.
          for (const secret of [
            'abcdefghijklmnop',
            'Zm9vOmJhcjpiYXo=',
            'hunter2hunter2',
          ])
            if (token.includes(secret)) expect(value).not.toContain(secret);
          if (!value.endsWith('[REDACTED]'))
            expect(value).not.toMatch(partialMarker);
          // Not vacuous, in both directions: offsets that cut inside the
          // token, and offsets where redaction grows the value past the bound
          // and the growth branch runs.
          if (Buffer.byteLength(raw) > 512 && value.endsWith('[REDACTED]'))
            cutInsideToken += 1;
          // Round-7 review: this used to test `value.includes('[REDACTED]')`,
          // which the `Bearer s` prefix guarantees whenever `growth > 0` --
          // so it counted every growth iteration rather than the condition it
          // names. It now counts inputs whose redaction lands over the bound,
          // which is a real condition and does discriminate; most of what it
          // counts, though, is inputs that were already over the bound before
          // redaction rather than pushed past it BY redaction, so read it as
          // "the growth branch ran" and not as "redaction caused the cut".
          if (
            growth > 0 &&
            Buffer.byteLength(redactVerificationOutput(raw)) > 512
          )
            grewPastBound += 1;
        }
      }
    }
    expect(cutInsideToken).toBeGreaterThan(0);
    expect(grewPastBound).toBeGreaterThan(0);

    // Round-4 review, H2: this function is the redaction BOUNDARY for the
    // declared cause -- neither channel is redacted upstream and the value
    // lands in a receipt CI uploads as an artifact. Round 3 bounded before
    // redacting, which halves an encoded JSON layer; nothing then matches the
    // escaped form, because the key matchers stop at the backslash. The whole
    // secret survived, not a fragment. Swept because it depends on where the
    // cut lands.
    const encodedSecret = 'hunter2hunter2hunter2';
    let encodedCarried = 0;
    for (let pad = 350; pad <= 560; pad += 1) {
      for (const layers of [1, 2]) {
        let payload = JSON.stringify({ apiKey: encodedSecret });
        for (let depth = 0; depth < layers; depth += 1)
          payload = JSON.stringify({ data: payload });
        const value = normalizeDeclaredCause(
          `${'a'.repeat(pad)} ${payload}`,
        ) as string;
        expect(value).not.toContain(encodedSecret);
        if (value?.includes('apiKey')) encodedCarried += 1;
      }
    }
    // Not vacuous: the layer really does reach the bounded value at these
    // offsets, redacted rather than absent.
    expect(encodedCarried).toBeGreaterThan(0);

    // The three null exits, which are not the same exit (round-5 addendum).
    // Only the third loses something a runner said.
    expect(normalizeDeclaredCause(undefined)).toBeNull();
    expect(normalizeDeclaredCause(`${esc}[0m${esc}[31m  `)).toBeNull();
    //
    // The refusal. No corpus swept reaches the production cap, so driving the
    // cap down to one on an input that genuinely needs two exercises the real
    // branch with a real value. A value still being rewritten is not one to
    // persist, so the function records nothing rather than its best effort.
    const needsTwoPasses = `${'Bearer s '.repeat(16)}${'b'.repeat(200)} ghp_ABCDEFGHIJKLMNOPQRSTUV and more trailing words here`;
    expect(normalizeDeclaredCause(needsTwoPasses)).not.toBeNull();
    expect(normalizeDeclaredCause(needsTwoPasses, { maxPasses: 1 })).toBeNull();

    // Round-5 review, H1: round 4 exited on "the redactor changes nothing",
    // which a value ending `{"apiKey":[REDACTED]]` never satisfies -- the
    // JSON-key rule's value class stops at the first `]`, so redaction appends
    // one byte, the bound removes it, and the next pass is byte-identical.
    // Eleven of 621 offsets PER CAP, at every cap including the production
    // one, refused a cause whose secret had already been removed; and a
    // refusal is silent, so the receipt went back to naming a scanned excerpt.
    //
    // The exit condition is now the fixed point of the whole step -- redact
    // AND re-bound -- so an instability confined to a marker's spelling
    // resolves instead of spinning. Swept, because a single offset proves
    // nothing about a boundary condition.
    let cycleShapesResolved = 0;
    for (const cap of [40, 64, 128, 256, 512]) {
      for (let pad = 0; pad <= 40; pad += 1) {
        const cycling = `${'x'.repeat(pad)} {"apiKey":"SECRETVALUE0123456789","b":"c"}`;
        const resolved = normalizeDeclaredCause(cycling, { maxBytes: cap });
        // Never refused, and never carrying what it was asked to remove.
        expect(resolved).not.toBeNull();
        expect(resolved).not.toContain('SECRETVALUE0123456789');
        expect(Buffer.byteLength(resolved as string)).toBeLessThanOrEqual(cap);
        // Round-6 review, L2: this used to count values merely CONTAINING a
        // marker, which most of the corpus does -- it could not notice the
        // fixture drifting out of the class it exists to hold it in. The
        // discriminating count is the oscillating one: values the redactor
        // would still rewrite, which are exactly the ones round 4 refused.
        if (redactVerificationOutput(resolved as string) !== resolved)
          cycleShapesResolved += 1;
      }
    }
    // Not vacuous: the sweep really does contain the oscillating class.
    expect(cycleShapesResolved).toBeGreaterThan(0);

    // A numeric credential in valid JSON remains parseable and masked. This
    // previously exercised an unquoted-marker cycle that refused the cause.
    const numericCredential = normalizeDeclaredCause('{"apiKey":123}');
    expect(numericCredential).not.toBeNull();
    expect(JSON.parse(numericCredential as string)).toEqual({
      apiKey: '[REDACTED]',
    });
    // And the same class at a bound, where the far end loses a byte per pass
    // as well. Round 7 corrected what this comment used to claim about it: the
    // collapsed forms are EQUAL here, not a prefix, so this is a second
    // arm-two shape rather than the arm-one shape it implied, and deleting
    // arm one still resolves it.
    //
    // Arm one is load-bearing -- deleting it refuses 180 of 48,240 inputs in
    // a JSON-shaped sweep across five caps -- but what pins it is the cycle
    // sweep below, not this line.
    expect(
      normalizeDeclaredCause('yyyyy {"password":[1,2],"b":"c"}', {
        maxBytes: 40,
      }),
    ).not.toBeNull();

    // Round-6 review, M3: one strip can uncover another, and so can the trim
    // between them. A cut inside `... [REDACTED [REDACTED]` used to leave
    // `... [REDACTED` -- a partial marker, persisted into the receipt as text
    // that reads like a redaction and is not one -- on 30 of 483 straddling
    // inputs.
    for (let pad = 480; pad <= 500; pad += 1) {
      const straddling = normalizeDeclaredCause(
        `${'f'.repeat(pad)} [REDACTED ghp_${'A'.repeat(40)}`,
      ) as string;
      expect(straddling).not.toBeNull();
      if (!straddling.endsWith('[REDACTED]'))
        expect(straddling).not.toMatch(partialMarker);
    }

    // Round-5 review, L3: the partial-marker strip runs only when the bound
    // actually cut. Applied unconditionally it edited a declaration the runner
    // made -- an open bracket is a proper prefix of `[REDACTED]`.
    expect(normalizeDeclaredCause('ci:fast stopped at step [')).toBe(
      'ci:fast stopped at step [',
    );

    // The canonical matcher keeps already-redacted values stable, including
    // the scalar forms that previously grew a closing bracket on each pass.
    for (const seed of [
      `${'x'.repeat(18)} {"apiKey":"SECRETVALUE0123456789","b":"c"}`,
      needsTwoPasses,
      CI_FAST_BUDGET_EXCEEDED_CAUSE,
      '{"apiKey":123}',
      'ci:fast stopped: {"apiKey":123}',
    ]) {
      const once = normalizeDeclaredCause(seed) as string;
      expect(once).not.toBeNull();
      expect(normalizeDeclaredCause(once)).toBe(once);
    }

    // Bounded in BYTES, codepoint-aligned, and never above the schema's own
    // code-point wall. A surrogate pair is never cut in half.
    for (const value of [
      'a'.repeat(600),
      // Space-separated so a byte cut lands immediately after a space. The
      // trim that follows the bound has to precede redaction: a value ending
      // in a space has no token at its end for the `$` rules to see.
      'x '.repeat(400),
      `e${'\u{1F600}'.repeat(400)}`,
    ]) {
      const once = normalizeDeclaredCause(value) as string;
      expect(once).not.toBeNull();
      expect(Buffer.byteLength(once)).toBeLessThanOrEqual(512);
      // Round-4 review, L2: the line that used to sit here compared the value
      // against a minimum of itself and 512, which is true for every string.
      expect([...once].length).toBeLessThanOrEqual(512);
      expect(once).toBe(once.trim());
    }
  });

  // causeStream is an enum. Truncated to 's' it is a value outside its own
  // vocabulary, and it was being truncated exactly that way while it sat among
  // the prose-truncating semantic classes.
  test('never emits a partial causeStream under a tight byte cap (station#1871)', () => {
    for (const maxBytes of [160, 200, 280, 400]) {
      const summary = summarizeVerificationOutput({
        stdout: '> station@0.1.0 lint:check',
        stderr: `Error: ${'x'.repeat(300)}`,
        terminal: { status: 'failed', exitCode: 1 },
        counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
        cleanup: { status: 'passed', survivingOwnedChildren: 0 },
        maxBytes,
      });
      if (summary.causeStream !== undefined)
        expect(summary.causeStream).toBe('stderr');
    }
  });

  test('keeps mandatory truth and a UTF-8-safe first cause at a small cap', () => {
    const summary = summarizeVerificationOutput({
      stdout: 'AssertionError: café 😀 fixture cause\nTests 1 failed',
      terminal: { status: 'failed' },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 256,
    });
    expect(summary).toMatchObject({
      terminal: 'failed',
      firstCausalExcerpt: expect.stringContaining('AssertionError'),
    });
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(256);
  });

  test('keeps the longest causal prefix that fits the complete cap-149 summary', () => {
    const summary = summarizeVerificationOutput({
      stdout: `AssertionError: ${'cause '.repeat(100)}`,
      terminal: { status: 'failed' },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed' },
      maxBytes: 149,
    });
    expect(summary.firstCausalExcerpt).toBeTruthy();
    expect(summary.firstCausalExcerpt).not.toBe('AssertionError: cause ');
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(149);
  });

  test('reserves tally and slow context before allocating a huge cap-149 cause', () => {
    const summary = summarizeVerificationOutput({
      stdout: `AssertionError: ${'x'.repeat(500)}\nTests 1 failed\nslow item 9.8s`,
      terminal: { status: 'failed' },
      counts: {},
      cleanup: {},
      maxBytes: 149,
    });
    expect(summary.firstCausalExcerpt).toContain('AssertionError:');
    expect(summary.finalTally).toBe('Tests 1 failed');
    expect(summary.slowItems?.[0]).toBe('slow item 9.8s');
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(149);
  });

  test('adds slow items in duration priority after cause and tally', () => {
    const summary = summarizeVerificationOutput({
      stdout:
        'AssertionError: first cause\nTests 1 failed\nslow quick 1.2s\nslow slowest 9.8s',
      terminal: { status: 'failed' },
      ...measured,
      maxBytes: 512,
    });
    expect(summary).toMatchObject({
      firstCausalExcerpt: 'AssertionError: first cause',
      finalTally: 'Tests 1 failed',
    });
    expect(summary.slowItems?.[0]).toContain('slowest 9.8s');
  });

  test('does not mistake a passing failure-path test title for the causal error', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '[25/257] [chromium] › tests/agents.spec.ts:757:3 › Agents › lifecycle covers failed save',
        'Error: expect(locator).toBeVisible() failed',
        'Tests 1 failed',
      ].join('\n'),
      terminal: { status: 'failed' },
      ...measured,
      maxBytes: 512,
    });

    expect(summary.firstCausalExcerpt).toBe(
      'Error: expect(locator).toBeVisible() failed',
    );
  });

  test('prefers the measured failure section over an expected earlier error log', () => {
    const summary = summarizeVerificationOutput({
      stderr: [
        'stderr | expected rollback path',
        'Error: write failed',
        'Failed Tests 1',
        'FAIL src/example.test.ts > times out under contention',
        'Error: Test timed out in 5000ms.',
      ].join('\n'),
      terminal: { status: 'failed' },
      counts: { failed: 1 },
      cleanup: { status: 'not_required', survivingOwnedChildren: 0 },
    });
    expect(summary.firstCausalExcerpt).toBe(
      'FAIL src/example.test.ts > times out under contention',
    );
  });

  test('does not mistake Error text in a Playwright title for the cause', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '[1/1] [chromium] › tests/example.spec.ts:1:1 › Error: boundary renders',
        'example.ts(4,7): error TS2322: Type string is not assignable',
        'Tests 1 failed',
      ].join('\n'),
      terminal: { status: 'failed' },
      ...measured,
      maxBytes: 512,
    });

    expect(summary.firstCausalExcerpt).toBe(
      'example.ts(4,7): error TS2322: Type string is not assignable',
    );
  });

  test('retains a Biome rule header as the causal diagnostic', () => {
    const diagnostic =
      'src-ui/src/example.tsx:64:9 lint/a11y/useSemanticElements ━━━━━━━━━━';
    const summary = summarizeVerificationOutput({
      stdout: `${diagnostic}\nChecked 1 file. Found 1 error.`,
      terminal: { status: 'failed' },
      ...measured,
      maxBytes: 512,
    });

    expect(summary.firstCausalExcerpt).toBe(diagnostic);
  });

  // station#3189: a real full:regression run's `verify-static` phase is one
  // captured process running the whole `npm run a && npm run b && ...` chain
  // (verify:static:raw, then typecheck's own sub-chain). lint:check passed
  // but printed a warning-shaped Biome line; several steps later
  // typecheck:scripts actually failed. The old unscoped scan reported the
  // passing step's warning as the "cause" and cost a real diagnosis session
  // about an hour on the wrong file.
  const CHAINED_GATE_FIXTURE = [
    '> @kontourai/station-core@0.0.0 verify:static:raw',
    '> npm run verify:static:bootstrap && npm run lint:check && npm run typecheck',
    '',
    '> @kontourai/station-core@0.0.0 lint:check',
    '> biome check src-server/ src-ui/ packages/ scripts/ tests/ examples/ src-shared/',
    '',
    'src-ui/src/__tests__/homeVariantRegistry.test.tsx:41:9 suppressions/unused ━━━━━━━━━━',
    'Checked 1913 files. Found 374 warnings.',
    '',
    '> @kontourai/station-core@0.0.0 typecheck',
    '> npm run dist:freshness && npm run typecheck:server && npm run typecheck:server-tests && npm run typecheck:scripts',
    '',
    '> @kontourai/station-core@0.0.0 dist:freshness',
    '> node scripts/check-dist-freshness.mjs',
    '',
    '> @kontourai/station-core@0.0.0 typecheck:server',
    '> tsc --noEmit',
    '',
    '> @kontourai/station-core@0.0.0 typecheck:server-tests',
    '> tsc -p tsconfig.tests.json --noEmit',
    '',
    '> @kontourai/station-core@0.0.0 typecheck:scripts',
    '> node scripts/scripts-typecheck-coverage.mjs',
    '',
    "scripts/__tests__/backlog-priority-policy.test.ts(92,9): error TS2322: Type '{ maxActionableP1: number; }' is not assignable to type 'Readonly<{ maxActionableP1: null; }>'.",
  ].join('\n');

  test('reports the excerpt from the step that actually failed, not an earlier passing step (station#3189)', () => {
    const summary = summarizeVerificationOutput({
      stdout: CHAINED_GATE_FIXTURE,
      terminal: { status: 'failed' },
      ...measured,
      maxBytes: 2048,
    });
    expect(summary.firstCausalExcerpt).toBe(
      "scripts/__tests__/backlog-priority-policy.test.ts(92,9): error TS2322: Type '{ maxActionableP1: number; }' is not assignable to type 'Readonly<{ maxActionableP1: null; }>'.",
    );
    expect(summary.firstCausalExcerpt).not.toContain('suppressions/unused');
    expect(summary.failingStep).toBe('typecheck:scripts');
  });

  test('omits the excerpt when the failing step has no parseable diagnostic, rather than reporting an earlier passing step (station#3189)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> @kontourai/station-core@0.0.0 lint:check',
        '> biome check src-server/',
        '',
        'src-ui/src/__tests__/homeVariantRegistry.test.tsx:41:9 suppressions/unused ━━━━━━━━━━',
        'Checked 1913 files. Found 374 warnings.',
        '',
        '> @kontourai/station-core@0.0.0 proof:app-builds',
        '> node scripts/proof-app-builds.mjs',
        '',
        'the build step ended without producing an artifact',
        'see the build log for detail',
      ].join('\n'),
      terminal: { status: 'infrastructure_error' },
      ...measured,
      maxBytes: 2048,
    });
    expect(summary.firstCausalExcerpt).toBeUndefined();
    expect(JSON.stringify(summary)).not.toContain('suppressions/unused');
    expect(summary.failingStep).toBe('proof:app-builds');
  });

  // #1459. The capture below is the shape a GREEN hosted full-regression run
  // actually produces. This repo's `lint:check` tolerates warnings (it exits 0
  // with three of them today), and Biome writes its diagnostics to STDERR,
  // which carries no npm step headers and so is never scoped to a failing
  // step. The warnings-only fallback -- which exists so a FAILED warnings-only
  // capture still names a cause -- therefore reached them on runs that had no
  // cause at all: run 33886817593 passed and reported
  // `literal-swap-gate.mjs:58:11 lint/suspicious/noAssignInExpressions` as its
  // `firstCausalExcerpt`.
  test('reports no causal excerpt for a run that PASSED with tolerated lint warnings (#1459)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> @kontourai/station-core@0.0.0 full:regression',
        '> npm run proof:repo-governance && npm run test:full:raw',
        '',
        '> @kontourai/station-core@0.0.0 lint:check',
        '> biome check .',
        '',
        '> @kontourai/station-core@0.0.0 test:full:raw',
        '> node scripts/run-vitest-corpus.mjs',
        '',
        'Tests 4213 passed | 12 skipped',
      ].join('\n'),
      stderr: [
        'scripts/literal-swap-gate.mjs:58:11 lint/suspicious/noAssignInExpressions ━━━━━━━━━━',
        '  ! The assignment should not be in an expression.',
        'Checked 5565 files. Found 3 warnings.',
      ].join('\n'),
      terminal: { status: 'completed', exitCode: 0, truncated: false },
      counts: {
        executed: 4225,
        passed: 4213,
        failed: 0,
        infrastructureErrors: 0,
      },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 4096,
    });
    expect(summary.firstCausalExcerpt).toBeUndefined();
    expect(summary.causalExcerpts).toBeUndefined();
    expect(JSON.stringify(summary)).not.toContain('noAssignInExpressions');
    // The rest of the summary is untouched: this withdraws the cause, not the
    // measured record around it.
    expect(summary.finalTally).toContain('Tests 4213 passed');
  });

  // The withdrawal above is scoped to the WARNING tier and to a pass. An
  // error-tier diagnostic on a run that claims success is a contradiction a
  // reader needs to see, not noise to suppress.
  test('still reports an error-tier diagnostic present on a run that claims success (#1459)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> @kontourai/station-core@0.0.0 typecheck:scripts',
        '> tsc -p tsconfig.scripts.json --noEmit',
        '',
        "scripts/probe.ts(9,3): error TS2322: Type 'string' is not assignable to type 'number'.",
      ].join('\n'),
      terminal: { status: 'completed', exitCode: 0, truncated: false },
      ...measured,
      maxBytes: 2048,
    });
    expect(summary.firstCausalExcerpt).toContain('error TS2322');
  });

  // station#1471. Once FAIL matching stopped being defeated by colour, the
  // FAIL tiers became reachable on a GREEN run -- and a coloured FAIL line is
  // the ORDINARY CI form, so a passing test that prints one would have become
  // the run's reported cause and rendered a "Causal excerpts" block for it.
  // Same withdrawal as #1459's, one tier over.
  test('reports no cause for a PASSING run whose stderr holds a coloured FAIL line (#1471)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> @kontourai/station-core@0.0.0 test:full:raw',
        '> node scripts/run-vitest-corpus.mjs',
        '',
        'Tests 4213 passed | 12 skipped',
      ].join('\n'),
      // Byte-for-byte the shape vitest writes on a runner: SGR before FAIL.
      stderr: `${ESC}[41m${ESC}[1m FAIL ${ESC}[22m${ESC}[49m src-ui/src/__tests__/PrintsABanner.test.tsx${ESC}[2m > ${ESC}[22mprints the banner`,
      terminal: { status: 'completed', exitCode: 0, truncated: false },
      counts: {
        executed: 4225,
        passed: 4213,
        failed: 0,
        infrastructureErrors: 0,
      },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.firstCausalExcerpt).toBeUndefined();
    expect(summary.causalExcerpts).toBeUndefined();
    expect(JSON.stringify(summary)).not.toContain('PrintsABanner');
    // The same capture on a FAILED run still names it: the withdrawal is
    // scoped to the pass, not to the shape.
    const failed = summarizeVerificationOutput({
      stdout: [
        '> @kontourai/station-core@0.0.0 test:full:raw',
        '> node scripts/run-vitest-corpus.mjs',
      ].join('\n'),
      stderr: `${ESC}[41m${ESC}[1m FAIL ${ESC}[22m${ESC}[49m src-ui/src/__tests__/PrintsABanner.test.tsx${ESC}[2m > ${ESC}[22mprints the banner`,
      terminal: { status: 'failed', exitCode: 1, truncated: false },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(failed.firstCausalExcerpt).toContain('PrintsABanner.test.tsx');
  });

  // station#1471 review, item 4. Stripping escapes once, where the lines are
  // built, is what lets EVERY `^`-anchored matcher see plain text -- not just
  // the FAIL probe. Biome colours its severity markers, and
  // `diagnosticSeverity` reads the `×`/`!` on the line AFTER the header: with
  // the escapes still in place that check never matches, every diagnostic
  // grades as `unknown`, and first-match hands the run the WARNING sitting
  // above the real error.
  // Deliberately on STDOUT, with the warning ABOVE the error. Stdout is
  // scanned forward, so reaching the error requires grading the warning as a
  // warning and walking past it -- which is only possible if the `!` marker on
  // the line below its header is legible. On stderr this proves nothing:
  // `preferLast` scans from the end and would reach the error either way.
  test('ranks a coloured biome error above the coloured warning before it (#1471)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> @kontourai/station-core@0.0.0 lint:check',
        '> biome check .',
        '',
        `${ESC}[33msrc-ui/src/Warned.tsx:1:1 lint/suspicious/noExplicitAny ━━━━━━━━━━${ESC}[39m`,
        `  ${ESC}[33m!${ESC}[39m The warning above the error.`,
        `${ESC}[31msrc-ui/src/Errored.tsx:9:3 lint/style/noVar ━━━━━━━━━━${ESC}[39m`,
        `  ${ESC}[31m×${ESC}[39m The error a reader actually needs.`,
      ].join('\n'),
      terminal: { status: 'failed', exitCode: 1, truncated: false },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.firstCausalExcerpt).toContain('Errored.tsx');
    expect(summary.firstCausalExcerpt).not.toContain('Warned.tsx');
  });

  // station#1471 review. `withoutAnsi` runs BEFORE the redaction boundary, and
  // the ordering is the whole point: a token split by an escape sequence is
  // not a token the redactor can recognise, so stripping afterwards would
  // reassemble a real secret into an excerpt that is published in the run
  // summary and the annotations rail.
  test('redacts a secret that an escape sequence had split in two (#1471)', () => {
    const split = `ghp_${'A'.repeat(20)}${ESC}[0m${'B'.repeat(20)}`;
    const summary = summarizeVerificationOutput({
      stdout: '> @kontourai/station-core@0.0.0 test:full:raw',
      stderr: `Error: request rejected for ${split}`,
      terminal: { status: 'failed', exitCode: 1, truncated: false },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    // The line is still reported -- this withholds the secret, not the cause.
    expect(summary.firstCausalExcerpt).toContain('request rejected for');
    expect(summary.firstCausalExcerpt).toContain('[REDACTED]');
    expect(JSON.stringify(summary)).not.toContain('ghp_');
    expect(JSON.stringify(summary)).not.toContain('A'.repeat(20));
  });

  test('preserves stderr warnings as diagnostic context on a failed run', () => {
    const failed = summarizeVerificationOutput({
      stdout: [
        '> @kontourai/station-core@0.0.0 lint:check',
        '> biome check .',
      ].join('\n'),
      stderr: [
        'scripts/literal-swap-gate.mjs:58:11 lint/suspicious/noAssignInExpressions ━━━━━━━━━━',
        '  ! The assignment should not be in an expression.',
        'Checked 5565 files. Found 3 warnings.',
      ].join('\n'),
      terminal: { status: 'failed', exitCode: 1, truncated: false },
      counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(failed.firstCausalExcerpt).toBeUndefined();
    expect(failed.causalExcerpts).toBeUndefined();
    expect(failed.diagnosticExcerpts).toEqual([
      expect.stringContaining('noAssignInExpressions'),
    ]);
  });

  // #1459 review: the withdrawal above is keyed on a CONSERVATIVE reading of
  // the run, not on `terminal.status` alone. `classifyTerminal` also requires
  // clean counts, clean cleanup and no surviving owned child before it calls a
  // run passed, so a capture that says `completed` with a failed cleanup is a
  // non-passing run that must retain its captured diagnostic context.
  test('keeps the warnings-only fallback when cleanup failed despite a completed status (#1459)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> @kontourai/station-core@0.0.0 lint:check',
        '> biome check .',
      ].join('\n'),
      stderr: [
        'scripts/literal-swap-gate.mjs:58:11 lint/suspicious/noAssignInExpressions ━━━━━━━━━━',
        '  ! The assignment should not be in an expression.',
        'Checked 5565 files. Found 3 warnings.',
      ].join('\n'),
      terminal: { status: 'completed', exitCode: 0, truncated: false },
      counts: {
        executed: 4225,
        passed: 4213,
        failed: 0,
        infrastructureErrors: 0,
      },
      cleanup: { status: 'failed', survivingOwnedChildren: 2 },
      maxBytes: 2048,
    });
    expect(summary.firstCausalExcerpt).toBeUndefined();
    expect(summary.diagnosticExcerpts).toEqual([
      expect.stringContaining('noAssignInExpressions'),
    ]);
  });

  // The counts half of the same predicate: a failed test with a zero exit code
  // is a contradiction, and it is the failure — not the zero — that decides
  // whether this run had a cause to report.
  test('keeps the warnings-only fallback when the counts report a failure despite exit 0 (#1459)', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> @kontourai/station-core@0.0.0 lint:check',
        '> biome check .',
      ].join('\n'),
      stderr: [
        'scripts/literal-swap-gate.mjs:58:11 lint/suspicious/noAssignInExpressions ━━━━━━━━━━',
        '  ! The assignment should not be in an expression.',
        'Checked 5565 files. Found 3 warnings.',
      ].join('\n'),
      terminal: { status: 'completed', exitCode: 0, truncated: false },
      counts: {
        executed: 4225,
        passed: 4212,
        failed: 1,
        infrastructureErrors: 0,
      },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      maxBytes: 2048,
    });
    expect(summary.firstCausalExcerpt).toBeUndefined();
    expect(summary.diagnosticExcerpts).toEqual([
      expect.stringContaining('noAssignInExpressions'),
    ]);
  });

  // station#4249: `causalExcerpts` is the plural companion that lets a run
  // report every distinct failure it actually observed, not only the first.
  describe('causalExcerpts (station#4249)', () => {
    test('reports every distinct failing vitest FILE, not only the first', () => {
      const summary = summarizeVerificationOutput({
        stdout: [
          '> station@0.1.0 test:full:raw',
          ' FAIL  src-ui/src/__tests__/One.test.tsx > renders',
          'AssertionError: one',
          ' FAIL  src-ui/src/__tests__/Two.test.tsx > loads',
          'AssertionError: two',
          ' FAIL  src-ui/src/__tests__/Three.test.tsx > saves',
          'AssertionError: three',
          'Tests 3 failed | 10 passed',
        ].join('\n'),
        terminal: { status: 'failed', exitCode: 1 },
        ...measured,
        maxBytes: 2048,
      });
      expect(summary.causalExcerpts).toEqual([
        ' FAIL  src-ui/src/__tests__/One.test.tsx > renders',
        ' FAIL  src-ui/src/__tests__/Two.test.tsx > loads',
        ' FAIL  src-ui/src/__tests__/Three.test.tsx > saves',
      ]);
      // The head element is byte-identical to firstCausalExcerpt -- the same
      // excerpt described two ways, never two different values.
      expect(summary.causalExcerpts?.[0]).toBe(summary.firstCausalExcerpt);
    });

    test('a single failure keeps firstCausalExcerpt byte-identical to today and causalExcerpts as its singleton', () => {
      const stdout = [
        '2026-08-13T22:08:25.218Z app:api Failed to fetch historical events: SyntaxError: Unexpected end of JSON input',
        ' FAIL  src-ui/src/__tests__/SomeSuite.test.tsx > renders',
        'AssertionError: expected truth',
        'Tests 1 failed | 3 passed',
      ].join('\n');
      const summary = summarizeVerificationOutput({
        stdout,
        terminal: { status: 'failed' },
        counts: { executed: 4, passed: 3, failed: 1, infrastructureErrors: 0 },
        cleanup: { status: 'passed', survivingOwnedChildren: 0 },
        maxBytes: 1024,
      });
      // Exactly today's existing, already-tested behaviour -- unchanged.
      expect(summary.firstCausalExcerpt).toContain(
        'FAIL  src-ui/src/__tests__/SomeSuite.test.tsx',
      );
      expect(summary.firstCausalExcerpt).not.toContain('historical events');
      // The additive part: a single observed failure is a singleton list.
      expect(summary.causalExcerpts).toEqual([summary.firstCausalExcerpt]);
    });

    test('reports every ERROR-tier biome diagnostic, excluding warnings, when at least one error exists', () => {
      const summary = summarizeVerificationOutput({
        stdout: [
          '> station@0.1.0 lint:check',
          '> biome check src-ui/',
          'src-ui/src/probe.ts:1:1 suppressions/unused ━━━━━',
          '  ! Suppression comment has no effect.',
          'src-ui/src/probe.ts:4:17 lint/suspicious/noRedeclare ━━━━━',
          "  × 'probeDupe' is redeclared in the same scope.",
          'src-ui/src/other.ts:9:3 lint/suspicious/noDoubleEquals ━━━━━',
          '  × Use === instead of ==.',
          'Found 2 errors.',
          'Found 1 warning.',
        ].join('\n'),
        terminal: { status: 'failed' },
        counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
        cleanup: { status: 'passed', survivingOwnedChildren: 0 },
        maxBytes: 4096,
      });
      expect(summary.causalExcerpts).toEqual([
        'src-ui/src/probe.ts:4:17 lint/suspicious/noRedeclare ━━━━━',
        'src-ui/src/other.ts:9:3 lint/suspicious/noDoubleEquals ━━━━━',
      ]);
      expect(JSON.stringify(summary.causalExcerpts)).not.toContain(
        'suppressions/unused',
      );
    });

    test('reports each warning as diagnostic context when the capture has no failure excerpt', () => {
      const summary = summarizeVerificationOutput({
        stdout: [
          '> station@0.1.0 lint:check',
          'src-ui/src/probe.ts:1:1 suppressions/unused ━━━━━',
          '  ! Suppression comment has no effect.',
          'src-ui/src/other.ts:2:1 suppressions/unused ━━━━━',
          '  ! Another suppression with no effect.',
          'Found 2 warnings.',
        ].join('\n'),
        terminal: { status: 'failed' },
        counts: { executed: 1, passed: 0, failed: 1, infrastructureErrors: 0 },
        cleanup: { status: 'passed', survivingOwnedChildren: 0 },
        maxBytes: 4096,
      });
      expect(summary.firstCausalExcerpt).toBeUndefined();
      expect(summary.causalExcerpts).toBeUndefined();
      expect(summary.diagnosticExcerpts).toEqual([
        'src-ui/src/probe.ts:1:1 suppressions/unused ━━━━━',
        'src-ui/src/other.ts:2:1 suppressions/unused ━━━━━',
      ]);
    });

    // Honesty requirement: a check behind a short-circuited step never ran, so
    // it must never appear as a "failure" here. The fixture below is a
    // fail-fast `&&` chain that died in typecheck:server-tests -- everything
    // after it (typecheck:scripts, :cli, ...) genuinely never executed, and
    // this asserts causalExcerpts contains ONLY the excerpt from the step that
    // actually ran and failed, never a fabricated entry for a later step.
    test('never fabricates an excerpt for a check that never executed because an earlier step short-circuited', () => {
      const summary = summarizeVerificationOutput({
        stdout: [
          '> @kontourai/station-core@0.0.0 typecheck',
          '> npm run typecheck:server && npm run typecheck:server-tests && npm run typecheck:scripts',
          '',
          '> @kontourai/station-core@0.0.0 typecheck:server',
          '> tsc --noEmit',
          '',
          '> @kontourai/station-core@0.0.0 typecheck:server-tests',
          '> tsc -p tsconfig.tests.json --noEmit',
          '',
          "scripts/probe.test.ts(9,3): error TS2322: Type 'string' is not assignable to type 'number'.",
        ].join('\n'),
        terminal: { status: 'failed', exitCode: 2 },
        ...measured,
        maxBytes: 2048,
      });
      expect(summary.failingStep).toBe('typecheck:server-tests');
      expect(summary.causalExcerpts).toEqual([
        "scripts/probe.test.ts(9,3): error TS2322: Type 'string' is not assignable to type 'number'.",
      ]);
      // typecheck:scripts never ran; nothing in the output could name it as a
      // failure, and nothing does.
      expect(JSON.stringify(summary.causalExcerpts)).not.toContain(
        'typecheck:scripts',
      );
    });

    // The shape a completion-mode aggregate runner (station#4249 slice 2)
    // produces: one `FAIL <lane>` marker per failing sub-lane, all present in
    // the SAME captured output because every lane ran to completion. This is
    // the scenario the whole field exists for -- a single execution whose
    // output genuinely names multiple independent failing checks.
    test('reports one excerpt per failing lane from a completion-mode aggregate runner', () => {
      const summary = summarizeVerificationOutput({
        stdout: [
          '> station@0.1.0 typecheck',
          '> node scripts/typecheck-aggregate.mjs',
          '=== typecheck:server ===',
          'OK',
          '=== typecheck:server-tests ===',
          'OK',
          '=== typecheck:ui ===',
          "src-ui/src/App.tsx(12,3): error TS2322: Type 'string' is not assignable to type 'number'.",
          '=== typecheck:scripts ===',
          'OK',
          '=== typecheck:cli ===',
          "packages/cli/src/index.ts(4,7): error TS2345: Argument of type 'number' is not assignable.",
          'FAIL typecheck:ui: src-ui/src/App.tsx(12,3): error TS2322',
          'FAIL typecheck:cli: packages/cli/src/index.ts(4,7): error TS2345',
          '2 of 12 lanes failed.',
        ].join('\n'),
        terminal: { status: 'failed', exitCode: 1 },
        ...measured,
        maxBytes: 4096,
      });
      expect(summary.causalExcerpts).toEqual([
        'FAIL typecheck:ui: src-ui/src/App.tsx(12,3): error TS2322',
        'FAIL typecheck:cli: packages/cli/src/index.ts(4,7): error TS2345',
      ]);
      expect(summary.firstCausalExcerpt).toBe(summary.causalExcerpts?.[0]);
    });

    test('deduplicates an identical excerpt observed twice', () => {
      const summary = summarizeVerificationOutput({
        stdout: [
          '> station@0.1.0 test:full:raw',
          ' FAIL  src-ui/src/__tests__/Flaky.test.tsx > renders',
          'AssertionError: one',
          ' FAIL  src-ui/src/__tests__/Flaky.test.tsx > renders',
          'AssertionError: one',
        ].join('\n'),
        terminal: { status: 'failed', exitCode: 1 },
        ...measured,
        maxBytes: 2048,
      });
      expect(summary.causalExcerpts).toEqual([
        ' FAIL  src-ui/src/__tests__/Flaky.test.tsx > renders',
      ]);
    });

    test('never emits causalExcerpts without firstCausalExcerpt, and never crosses the byte cap', () => {
      const stdout = [
        '> station@0.1.0 test:full:raw',
        ...Array.from(
          { length: 20 },
          (_, i) => ` FAIL  src/file-${i}.test.ts > case`,
        ),
      ].join('\n');
      for (const maxBytes of [160, 200, 400, 4096]) {
        const summary = summarizeVerificationOutput({
          stdout,
          terminal: { status: 'failed', exitCode: 1 },
          ...measured,
          maxBytes,
        });
        expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(
          maxBytes,
        );
        if (summary.causalExcerpts) {
          expect(summary.firstCausalExcerpt).toBeTruthy();
          expect(summary.causalExcerpts[0]).toBe(summary.firstCausalExcerpt);
        }
      }
    });

    test('omits causalExcerpts entirely when there is no causal excerpt at all (a clean pass)', () => {
      const summary = summarizeVerificationOutput({
        stdout: 'Tests 3 passed',
        terminal: { status: 'completed', exitCode: 0 },
        counts: { executed: 3, passed: 3, failed: 0, infrastructureErrors: 0 },
        cleanup: { status: 'passed', survivingOwnedChildren: 0 },
        maxBytes: 512,
      });
      expect(summary.firstCausalExcerpt).toBeUndefined();
      expect(summary.causalExcerpts).toBeUndefined();
    });
  });

  test('never reports failingStep on a passing (completed) terminal status, even when a step boundary is present', () => {
    const summary = summarizeVerificationOutput({
      stdout: [
        '> @kontourai/station-core@0.0.0 typecheck',
        '> tsc --noEmit',
        '',
        'Tests 3 passed',
      ].join('\n'),
      terminal: { status: 'completed' },
      ...measured,
      maxBytes: 2048,
    });
    expect(summary.failingStep).toBeUndefined();
  });

  test('leaves failingStep absent for a single, unchained command (no npm step boundary)', () => {
    const summary = summarizeVerificationOutput({
      stdout: 'AssertionError: expected truth\nTests 1 failed',
      terminal: { status: 'failed' },
      ...measured,
      maxBytes: 512,
    });
    expect(summary.failingStep).toBeUndefined();
  });

  test('fails only when the mandatory terminal truth cannot fit', () => {
    expect(() =>
      summarizeVerificationOutput({
        terminal: { status: 'x'.repeat(512) },
        ...measured,
        maxBytes: 64,
      }),
    ).toThrow('terminal truth');
    expect(() =>
      summarizeVerificationOutput({ terminal: { status: 'completed' } }),
    ).toThrow('measured counts');
  });

  test('persists redacted digest-addressed stdout and stderr privately', () => {
    const workspace = root();
    const nested = JSON.stringify(
      JSON.stringify({ password: 'persisted-secret', safe: 'keep' }),
    );
    const result = persistVerificationOutput({
      root: workspace,
      requestKey,
      stdout: `ok token=secret-value ${nested}`,
      stderr: `TypeError: boom ${nested}`,
    });
    expect(result.artifacts).toHaveLength(2);
    for (const artifact of result.artifacts) {
      const contents = readFileSync(join(workspace, artifact.path), 'utf8');
      expect(contents).not.toContain('secret-value');
      expect(contents).not.toContain('persisted-secret');
      expect(contents).toContain('keep');
      expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
      if (process.platform !== 'win32')
        expect(lstatSync(join(workspace, artifact.path)).mode & 0o777).toBe(
          0o600,
        );
    }
  });

  test('persists both streams without nested or boundary-hidden credentials', () => {
    const workspace = root();
    const payload = `body={"context":{"inner":{"password":"receipt-secret","safe":"keep"}}} xxx=\napiKey: "boundary-secret"`;
    const result = persistVerificationOutput({
      root: workspace,
      requestKey,
      stdout: payload,
      stderr: payload,
    });
    expect(result.artifacts).toHaveLength(2);
    for (const artifact of result.artifacts) {
      const contents = readFileSync(join(workspace, artifact.path), 'utf8');
      expect(contents).not.toContain('receipt-secret');
      expect(contents).not.toContain('boundary-secret');
      expect(contents).toContain('keep');
      expect(contents).toContain('xxx=');
    }
  });

  test('verifies local artifacts and projects exact bytes under a joiner key', () => {
    const source = root();
    const joiner = root();
    const persisted = persistVerificationOutput({
      root: source,
      requestKey,
      stdout: 'safe output',
      stderr: 'safe error',
    });
    expect(
      verifyVerificationArtifacts({
        root: source,
        artifacts: persisted.artifacts,
      }),
    ).toBe(true);
    const projected = projectVerificationArtifacts({
      sourceRoot: source,
      targetRoot: joiner,
      requestKey: otherRequestKey,
      artifacts: persisted.artifacts,
    });
    expect(projected).toHaveLength(2);
    expect(
      projected.every((artifact) => artifact.path.includes(otherRequestKey)),
    ).toBe(true);
    expect(
      verifyVerificationArtifacts({ root: joiner, artifacts: projected }),
    ).toBe(true);

    const original = join(source, persisted.artifacts[0].path);
    if (process.platform !== 'win32') {
      chmodSync(original, 0o644);
      expect(() =>
        verifyVerificationArtifacts({
          root: source,
          artifacts: persisted.artifacts,
        }),
      ).toThrow('not private');
      chmodSync(original, 0o600);
    }
    writeFileSync(original, 'tampered');
    expect(() =>
      verifyVerificationArtifacts({
        root: source,
        artifacts: persisted.artifacts,
      }),
    ).toThrow('digest');
  });

  test('descriptor-binds artifact reads and rejects identity changes', () => {
    const workspace = root();
    const persisted = persistVerificationOutput({
      root: workspace,
      requestKey,
      stdout: 'descriptor-bound output',
    });
    let statCalls = 0;
    expect(() =>
      readVerifiedVerificationArtifact({
        root: workspace,
        artifact: persisted.artifacts[0],
        statFile: (descriptor: number) => {
          const stat = fstatSync(descriptor);
          statCalls += 1;
          return statCalls === 2
            ? { ...stat, ctimeMs: stat.ctimeMs + 1 }
            : stat;
        },
      }),
    ).toThrow('changed while reading');
  });

  test('retains the bounded prefix with explicit truncation metadata instead of a marker', () => {
    const capture = captureBoundedOutput(['safe '.repeat(100)], {
      maxBytes: 128,
    });
    expect(capture.truncated).toBe(true);
    expect(capture.sourceBytes).toBe(500);
    expect(capture.text).not.toContain('[output omitted');
    expect(capture.text).toContain('safe');
    expect(Buffer.byteLength(capture.text)).toBeLessThanOrEqual(128);
    expect(capture.persistedBytes).toBe(Buffer.byteLength(capture.text));
    expect(capture.persistedBytes).toBeLessThanOrEqual(128);
  });

  test('persists the redacted bounded prefix with a matching digest and metadata', () => {
    const workspace = root();
    const stdout = `password="first private-tail" safe=keep ${'x'.repeat(200)}`;
    const result = persistVerificationOutput({
      root: workspace,
      requestKey,
      stdout,
      stderr: 'clean TypeError: boom',
      maxBytes: 128,
    });
    expect(result.truncated).toBe(true);
    const stdoutArtifact = result.artifacts.find((entry) =>
      entry.path.includes('stdout'),
    );
    expect(stdoutArtifact).toBeTruthy();
    const contents = readFileSync(
      join(workspace, stdoutArtifact!.path),
      'utf8',
    );
    // The artifact digest describes exactly the bytes on disk.
    expect(stdoutArtifact!.sha256).toBe(
      createHash('sha256').update(contents).digest('hex'),
    );
    expect(contents).not.toMatch(/first|private-tail/);
    expect(contents).toContain('[REDACTED]');
    expect(contents).toContain('safe=keep');
    // The retained prefix is real content, never an omission marker.
    expect(contents).toContain('x');
    expect(contents).not.toContain('[output omitted');
    expect(Buffer.byteLength(contents)).toBeLessThanOrEqual(128);
    const stdoutStream = result.streams.stdout;
    expect(stdoutStream.sourceBytes).toBe(Buffer.byteLength(stdout));
    expect(stdoutStream.truncated).toBe(true);
    expect(stdoutStream.persistedBytes).toBe(Buffer.byteLength(contents));
  });

  test('copies redacted attachments and rejects a lexical symlink escape', () => {
    const workspace = root();
    const attachments = join(workspace, 'attachments');
    mkdirSync(attachments);
    const source = join(attachments, 'report.txt');
    writeFileSync(
      source,
      `Authorization: Bearer attachment-secret ${JSON.stringify(
        JSON.stringify({ password: 'attachment-password', safe: 'keep' }),
      )}`,
    );
    const artifacts = persistPlaywrightAttachments({
      root: workspace,
      requestKey,
      attachmentRoot: attachments,
      attachments: [{ path: source }],
    });
    const persisted = readFileSync(join(workspace, artifacts[0].path), 'utf8');
    expect(persisted).not.toContain('attachment-secret');
    expect(persisted).not.toContain('attachment-password');
    expect(persisted).toContain('keep');
    const outside = join(workspace, 'outside.txt');
    writeFileSync(outside, 'outside');
    const link = join(attachments, 'link.txt');
    symlinkSync(outside, link);
    expect(() =>
      persistPlaywrightAttachments({
        root: workspace,
        requestKey,
        attachmentRoot: attachments,
        attachments: [{ path: link }],
      }),
    ).toThrow(/unsafe attachment|path escapes root|symbolic link/);
  });

  test('does not read binary or oversized attachments before rejecting them', () => {
    const workspace = root();
    const attachments = join(workspace, 'attachments');
    mkdirSync(attachments);
    const binary = join(attachments, 'trace.zip');
    const oversized = join(attachments, 'large.txt');
    writeFileSync(binary, 'binary');
    writeFileSync(oversized, 'x'.repeat(513 * 1024));
    const neverRead = () => {
      throw new Error('attachment was read');
    };
    expect(() =>
      persistPlaywrightAttachments({
        root: workspace,
        requestKey,
        attachmentRoot: attachments,
        attachments: [{ path: binary }],
        readFile: neverRead,
      }),
    ).toThrow('unsupported binary');
    expect(() =>
      persistPlaywrightAttachments({
        root: workspace,
        requestKey,
        attachmentRoot: attachments,
        attachments: [{ path: oversized }],
        readFile: neverRead,
      }),
    ).toThrow('attachment byte cap');
  });

  test('rejects invalid UTF-8 text attachments before persistence', () => {
    const workspace = root();
    const attachments = join(workspace, 'attachments');
    mkdirSync(attachments);
    const source = join(attachments, 'invalid.txt');
    writeFileSync(source, Buffer.from([0xc3, 0x28]));
    expect(() =>
      persistPlaywrightAttachments({
        root: workspace,
        requestKey,
        attachmentRoot: attachments,
        attachments: [{ path: source }],
      }),
    ).toThrow('not valid UTF-8');
    expect(() =>
      lstatSync(join(workspace, '.kontourai/verification-output', requestKey)),
    ).toThrow();
  });

  test('rejects redaction expansion beyond the retained attachment cap', () => {
    const workspace = root();
    const attachments = join(workspace, 'attachments');
    mkdirSync(attachments);
    const source = join(attachments, 'report.txt');
    writeFileSync(source, 'small input');
    expect(() =>
      persistPlaywrightAttachments({
        root: workspace,
        requestKey,
        attachmentRoot: attachments,
        attachments: [{ path: source }],
        redact: () => 'x'.repeat(MAX_REDACTED_ATTACHMENT_BYTES + 1),
      }),
    ).toThrow('redaction exceeds byte cap');
  });

  test('does not GC artifacts owned by active or unknown leases', () => {
    const workspace = root();
    const active = outputDirectory(workspace, requestKey);
    const unknown = outputDirectory(workspace, otherRequestKey);
    expect(
      gcVerificationArtifacts({
        root: workspace,
        activityResolver: (key) => (key === requestKey ? 'active' : 'unknown'),
        withMutationClaim: (_key, callback) => callback(),
        now: Date.now(),
        maxAgeMs: 1,
      }),
    ).toBe(0);
    expect(() => lstatSync(active)).not.toThrow();
    expect(() => lstatSync(unknown)).not.toThrow();
  });

  test('rechecks activity under a mutation claim before deleting', () => {
    const workspace = root();
    const retained = outputDirectory(workspace, requestKey);
    let calls = 0;
    expect(
      gcVerificationArtifacts({
        root: workspace,
        activityResolver: () => (calls++ === 0 ? 'inactive' : 'active'),
        withMutationClaim: (_key, callback) => callback(),
        now: Date.now(),
        maxAgeMs: 1,
      }),
    ).toBe(0);
    expect(() => lstatSync(retained)).not.toThrow();
  });

  test('removes only an inactive request after its claim and honors GC bounds', () => {
    const workspace = root();
    const first = outputDirectory(workspace, requestKey);
    const second = outputDirectory(workspace, otherRequestKey);
    const third = outputDirectory(workspace, thirdRequestKey);
    const claims: string[] = [];
    expect(
      gcVerificationArtifacts({
        root: workspace,
        ...claimedInactive(),
        withMutationClaim: (key, callback) => {
          claims.push(key);
          callback();
        },
        now: Date.now(),
        maxAgeMs: 1,
        maxScanned: 2,
        maxRemovals: 1,
      }),
    ).toBe(1);
    expect(claims).toHaveLength(1);
    const candidates = [
      [requestKey, first],
      [otherRequestKey, second],
      [thirdRequestKey, third],
    ] as const;
    const deleted = candidates.filter(([, path]) => !existsSync(path));
    expect(deleted).toHaveLength(1);
    expect(deleted[0][0]).toBe(claims[0]);
  });

  test('incrementally stops the directory iterator at the exact scan bound', () => {
    const workspace = root();
    mkdirSync(join(workspace, '.kontourai/verification-output'), {
      recursive: true,
    });
    let reads = 0;
    let closes = 0;
    const entries = [
      { name: 'junk-a' },
      { name: 'junk-b' },
      { name: requestKey },
    ];
    expect(
      gcVerificationArtifacts({
        root: workspace,
        ...claimedInactive(),
        now: Date.now(),
        maxAgeMs: 1,
        maxScanned: 2,
        openDirectory: () => ({
          readSync: () => {
            reads += 1;
            return entries.shift() ?? null;
          },
          closeSync: () => {
            closes += 1;
          },
        }),
      }),
    ).toBe(0);
    expect(reads).toBe(2);
    expect(closes).toBe(1);
  });

  test('retains external symlinked .kontourai and symlink candidates', () => {
    const workspace = root();
    const external = root();
    const externalOutput = outputDirectory(external, requestKey);
    symlinkSync(join(external, '.kontourai'), join(workspace, '.kontourai'));
    expect(() =>
      gcVerificationArtifacts({
        root: workspace,
        ...claimedInactive(),
        now: Date.now(),
        maxAgeMs: 1,
      }),
    ).toThrow('symbolic link');
    expect(() => lstatSync(externalOutput)).not.toThrow();

    const safeWorkspace = root();
    const outside = outputDirectory(root(), otherRequestKey);
    const output = join(safeWorkspace, '.kontourai/verification-output');
    mkdirSync(output, { recursive: true });
    symlinkSync(outside, join(output, requestKey));
    expect(
      gcVerificationArtifacts({
        root: safeWorkspace,
        ...claimedInactive(),
        now: Date.now(),
        maxAgeMs: 1,
      }),
    ).toBe(0);
    expect(() => lstatSync(outside)).not.toThrow();
  });

  test('rejects unsafe request keys and GC without both proofs', () => {
    const workspace = root();
    expect(() =>
      persistVerificationOutput({ root: workspace, requestKey: '../unsafe' }),
    ).toThrow('requestKey');
    expect(() => gcVerificationArtifacts({ root: workspace })).toThrow(
      'lease-derived',
    );
    expect(() =>
      gcVerificationArtifacts({
        root: workspace,
        activityResolver: () => 'inactive',
      }),
    ).toThrow('mutation claim');
  });

  describe('explicit orphan artifact GC', () => {
    test('preserves a valid committed canonical receipt and its output/phase closure', () => {
      const workspace = root();
      const key = writeCommittedReceipt(workspace);
      const output = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-output',
        key,
      );
      const phase = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-phase-records',
        key,
      );

      expect(
        sweepVerificationArtifactOrphans({
          root: workspace,
          coordinatorRoot: join(workspace, 'host'),
          now: 2 * 24 * 60 * 60_000,
        }),
      ).toMatchObject({ removed: 0, retained: 2, truncated: false });
      expect(existsSync(output)).toBe(true);
      expect(existsSync(phase)).toBe(true);
      expect(
        existsSync(
          join(
            workspace,
            '.kontourai/verification-receipts',
            `${key}.canonical.json`,
          ),
        ),
      ).toBe(true);
    });

    test('preserves active handoffs and host request leases without probing processes', () => {
      const workspace = root();
      const host = join(workspace, 'host');
      const handoffKey = requestKey;
      const leaseRequest = createVerificationRequest('ci-fast', gcProvenance);
      const leaseKey = leaseRequest.key;
      const handoffOutput = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-output',
        handoffKey,
      );
      const leaseOutput = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-output',
        leaseKey,
      );
      mkdirSync(join(host, 'submissions', handoffKey), { recursive: true });
      writeFileSync(
        join(host, 'submissions', handoffKey, 'handoff.json'),
        JSON.stringify({ request: { key: handoffKey }, state: 'coordinating' }),
      );
      mkdirSync(join(host, 'requests', executionEquivalenceKey(leaseRequest)), {
        recursive: true,
      });
      writeFileSync(
        join(
          host,
          'requests',
          executionEquivalenceKey(leaseRequest),
          'lease.json',
        ),
        JSON.stringify({
          owner: { nonce: 'live' },
          request: leaseRequest,
          state: 'running',
        }),
      );

      expect(
        sweepVerificationArtifactOrphans({
          root: workspace,
          coordinatorRoot: host,
          now: 2 * 24 * 60 * 60_000,
        }),
      ).toMatchObject({ removed: 0, retained: 2 });
      expect(existsSync(handoffOutput)).toBe(true);
      expect(existsSync(leaseOutput)).toBe(true);
    });

    test.each(['launching', 'awaiting_readiness', 'coordinating', 'unknown'])(
      'preserves every nonterminal submission handoff state: %s',
      (state) => {
        const workspace = root();
        const host = join(workspace, 'host');
        const output = writeOldGcDirectory(
          workspace,
          '.kontourai/verification-output',
          requestKey,
        );
        mkdirSync(join(host, 'submissions', requestKey), { recursive: true });
        writeFileSync(
          join(host, 'submissions', requestKey, 'handoff.json'),
          JSON.stringify({ request: { key: requestKey }, state }),
        );

        expect(
          sweepVerificationArtifactOrphans({
            root: workspace,
            coordinatorRoot: host,
            now: 2 * 24 * 60 * 60_000,
          }),
        ).toMatchObject({ removed: 0, retained: 1 });
        expect(existsSync(output)).toBe(true);
      },
    );

    test('removes only old orphan output, phase, pending, and quarantine records', () => {
      const workspace = root();
      const host = join(workspace, 'host');
      const key = requestKey;
      const output = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-output',
        key,
      );
      const phase = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-phase-records',
        key,
      );
      const receipts = join(workspace, '.kontourai/verification-receipts');
      mkdirSync(receipts, { recursive: true });
      const pending = join(receipts, `${key}.pending-owner-1.json`);
      const quarantine = join(receipts, `${key}.canonical.json.failed-owner`);
      writeFileSync(pending, '{}');
      writeFileSync(quarantine, '{}');
      utimesSync(pending, new Date(1), new Date(1));
      utimesSync(quarantine, new Date(1), new Date(1));

      expect(
        sweepVerificationArtifactOrphans({
          root: workspace,
          coordinatorRoot: host,
          now: 2 * 24 * 60 * 60_000,
        }),
      ).toMatchObject({ removed: 4, retained: 0, truncated: false });
      for (const path of [output, phase, pending, quarantine])
        expect(existsSync(path)).toBe(false);
    });

    test('deletes only an exact quarantine when a successor appears during the TOCTOU window', () => {
      const workspace = root();
      const key = requestKey;
      const output = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-output',
        key,
      );
      expect(
        sweepVerificationArtifactOrphans({
          root: workspace,
          coordinatorRoot: join(workspace, 'host'),
          now: 2 * 24 * 60 * 60_000,
          gcHooks: {
            afterQuarantine: () => {
              mkdirSync(output, { recursive: true });
              writeFileSync(join(output, 'successor.txt'), 'new');
            },
          },
        }),
      ).toMatchObject({ removed: 1 });
      expect(readFileSync(join(output, 'successor.txt'), 'utf8')).toBe('new');
      expect(
        readdirSync(join(workspace, '.kontourai/verification-output')).filter(
          (entry) => entry.includes('.gc-'),
        ),
      ).toEqual([]);
    });

    test('retains corrupt state and safely processes only a bounded scan prefix', () => {
      const workspace = root();
      const key = requestKey;
      const output = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-output',
        key,
      );
      mkdirSync(join(workspace, 'host', 'outputs', 'corrupt'), {
        recursive: true,
      });
      writeFileSync(
        join(workspace, 'host', 'outputs', 'corrupt', 'lease.json'),
        '{',
      );

      expect(
        sweepVerificationArtifactOrphans({
          root: workspace,
          coordinatorRoot: join(workspace, 'host'),
          now: 2 * 24 * 60 * 60_000,
        }),
      ).toMatchObject({ removed: 0, retained: 1 });
      expect(existsSync(output)).toBe(true);

      const second = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-output',
        otherRequestKey,
      );
      const bounded = sweepVerificationArtifactOrphans({
        root: workspace,
        coordinatorRoot: join(workspace, 'different-host'),
        now: 2 * 24 * 60 * 60_000,
        maxScanned: 1,
      });
      expect(bounded).toMatchObject({ removed: 1, truncated: true });
      expect(Number(existsSync(output)) + Number(existsSync(second))).toBe(1);
    });

    test('honors the removal cap without treating retained records as deleted', () => {
      const workspace = root();
      const first = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-output',
        requestKey,
      );
      const second = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-output',
        otherRequestKey,
      );

      expect(
        sweepVerificationArtifactOrphans({
          root: workspace,
          coordinatorRoot: join(workspace, 'host'),
          now: 2 * 24 * 60 * 60_000,
          maxRemovals: 1,
        }),
      ).toMatchObject({ removed: 1, retained: 1, truncated: true });
      expect(Number(existsSync(first)) + Number(existsSync(second))).toBe(1);
    });

    test('dry-run explains exact eligible candidates without mutating them', () => {
      const workspace = root();
      const output = writeOldGcDirectory(
        workspace,
        '.kontourai/verification-output',
        requestKey,
      );

      expect(
        sweepVerificationArtifactOrphans({
          root: workspace,
          coordinatorRoot: join(workspace, 'host'),
          now: 2 * 24 * 60 * 60_000,
          dryRun: true,
        }),
      ).toMatchObject({
        mode: 'dry-run',
        removed: 0,
        wouldRemove: 1,
        retained: 1,
        candidates: [
          {
            path: `.kontourai/verification-output/${requestKey}`,
            reason:
              'expired orphan with no committed receipt or live lease/handoff',
          },
        ],
      });
      expect(existsSync(output)).toBe(true);
    });
  });
});

test('redacts a secret that crosses the persisted byte boundary', () => {
  const workspace = root();
  const result = persistVerificationOutput({
    root: workspace,
    requestKey,
    stdout: 'prefix AKIAIOSFODNN7EXAMPLE suffix',
    maxBytes: 15,
  });
  const artifact = result.artifacts.find((entry) =>
    entry.path.includes('stdout'),
  );
  const contents = readFileSync(join(workspace, artifact!.path), 'utf8');
  expect(contents).not.toContain('AKIAIOSFODNN7');
  expect(contents).toContain('[REDACT');
  expect(Buffer.byteLength(contents)).toBeLessThanOrEqual(15);
  expect(result.streams.stdout.truncated).toBe(true);
});

test('redacts a secret prefix cut by the owned-process capture boundary', () => {
  const workspace = root();
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const capture = captureOwnedProcessOutput({ child } as never, {
    maxBytes: 15,
  });
  child.stdout.emit('data', 'prefix AKIAIOSFODNN7EXAMPLE suffix');
  const raw = capture.finish();
  const result = persistVerificationOutput({
    root: workspace,
    requestKey,
    stdout: raw.stdout.text,
    maxBytes: 15,
  });
  const artifact = result.artifacts.find((entry) =>
    entry.path.includes('stdout'),
  );
  const contents = readFileSync(join(workspace, artifact!.path), 'utf8');
  expect(raw.stdout.truncated).toBe(true);
  expect(contents).not.toContain('AKIAIOSF');
  expect(contents).toContain('[REDACT');
});

test('redacts a private key cut by the owned-process capture boundary', () => {
  const workspace = root();
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const capture = captureOwnedProcessOutput({ child } as never, {
    maxBytes: 64,
  });
  child.stdout.emit(
    'data',
    `prefix ${privateKeyMarker('BEGIN', 'OPENSSH')}\nprivate-material-that-crosses-the-boundary`,
  );
  const raw = capture.finish();
  const result = persistVerificationOutput({
    root: workspace,
    requestKey,
    stdout: raw.stdout.text,
    maxBytes: 64,
  });
  const artifact = result.artifacts.find((entry) =>
    entry.path.includes('stdout'),
  );
  const contents = readFileSync(join(workspace, artifact!.path), 'utf8');
  expect(raw.stdout.truncated).toBe(true);
  expect(contents).not.toContain('private-material');
  expect(contents).toContain('[REDACTED]');
});

test('redacts private keys in persisted text attachments', () => {
  const workspace = root();
  const attachmentRoot = join(workspace, 'private-key-attachment');
  mkdirSync(attachmentRoot);
  const path = join(attachmentRoot, 'key.txt');
  writeFileSync(
    path,
    `${privateKeyMarker('BEGIN', 'RSA')}\nprivate-material\n${privateKeyMarker('END', 'RSA')}`,
  );
  const [artifact] = persistPlaywrightAttachments({
    root: workspace,
    requestKey,
    attachmentRoot,
    attachments: [{ path }],
  });
  const contents = readFileSync(join(workspace, artifact.path), 'utf8');
  expect(contents).toBe('[REDACTED]');
});
test('bounds attachment bytes again after redaction expansion', {
  timeout: 60_000,
}, () => {
  const workspace = root();
  const attachmentRoot = join(workspace, 'expanding-attachments');
  mkdirSync(attachmentRoot);
  const attachments = Array.from({ length: 32 }, (_, index) => {
    const path = join(attachmentRoot, `${index}.txt`);
    writeFileSync(path, 'token=x\n'.repeat(8_192));
    return { path };
  });
  expect(() =>
    persistPlaywrightAttachments({
      root: workspace,
      requestKey,
      attachmentRoot,
      attachments,
    }),
  ).toThrow('redaction exceeds total byte cap');
});
