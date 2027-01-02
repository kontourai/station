import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BaseSequencer } from 'vitest/node';
import config from '../../vitest.config';
import {
  buildVitestCommand,
  ORDINARY_SHARD_DESCRIPTORS,
  PROCESS_HEAVY_MAX_WORKERS,
} from '../run-vitest-corpus.mjs';
import {
  assertOrdinaryVitestSelection,
  assertWindowsCommandLineFits,
  buildVitestResourceGroups,
  COORDINATOR_EXCLUSIVE_VITEST_FILES,
  CREDENTIAL_LEDGER_EXCLUSIVE_VITEST_FILES,
  compactExactPaths,
  DOGFOOD_RECONCILE_PREFIX,
  discoverVitestFiles,
  discoverVitestResourceGroups,
  hasDirectChildProcessImport,
  isDogfoodReconcileFile,
  ordinaryVitestExcludes,
  PROCESS_EXCLUSIVE_VITEST_FILES,
  PROCESS_HEAVY_VITEST_FILES,
  QUARANTINE_MAX_DAYS,
  QUARANTINE_MAX_ENTRIES,
  QUARANTINED_VITEST_FILES,
  quarantinedVitestFiles,
  SHARED_OUTPUT_VITEST_FILES,
  VITEST_RESOURCE_MANIFEST,
  vitestQuarantineErrors,
  WINDOWS_COMMAND_LINE_LIMIT,
} from '../vitest-resource-manifest.mjs';

const temporaryRoots: string[] = [];
const REVIEWED_RESOURCE_HEAVY_VITEST_FILES = Object.freeze([
  'scripts/__tests__/classify-ci-change.test.ts',
  'src-server/runtime/bootstrap/__tests__/runtime-service-bootstrap.test.ts',
  'scripts/__tests__/verification-reporter.test.ts',
  'packages/cli/src/__tests__/service.test.ts',
  'src-server/services/checkpoints/__tests__/checkpoint-restore.test.ts',
  'packages/cli/src/__tests__/config.test.ts',
  'src-server/services/orchestration/__tests__/credential-recovery-module.test.ts',
  'src-server/runtime/bootstrap/__tests__/native-engine-adoption.test.ts',
  'src-ui/src/__tests__/vite-sdk-client-alias.test.ts',
  // The installer and supervisor start real Node children indirectly.
  'src-server/services/devices/toolchain/__tests__/device-tool-runtime.process.test.ts',
  // #699: buildPlugin starts esbuild's service child; no direct import.
  'packages/shared/src/__tests__/plugin-build.test.ts',
  // The plugin builders launch npm and its children through the build API.
  'packages/shared/src/__tests__/plugin-dependency-install.test.ts',
  'src-server/routes/plugins/__tests__/plugin-bundles-npm.test.ts',
]);

function temporaryRoot() {
  const root = mkdtempSync(join(tmpdir(), 'station-vitest-resource-'));
  temporaryRoots.push(root);
  return root;
}

async function ordinaryShardFiles(
  files: readonly string[],
  index: number,
  count: number,
) {
  // Delegate the mapping to Vitest's installed BaseSequencer. `vitest list`
  // deliberately reports all discovered files and does not apply --shard.
  const sequencer = new BaseSequencer({
    config: { root: process.cwd(), shard: { index, count } },
  } as never);
  const selected = await sequencer.shard(
    files.map((moduleId) => ({ moduleId })) as never,
  );
  return selected.map((spec) => spec.moduleId).sort();
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

// Reuse one discovery snapshot; other test files may create or remove fixtures.
let repositoryDiscovery: {
  readonly files: readonly string[];
  readonly groups: ReturnType<typeof discoverVitestResourceGroups>;
};

beforeAll(() => {
  const files = discoverVitestFiles();
  const groups = buildVitestResourceGroups(files);
  assertOrdinaryVitestSelection(groups);
  repositoryDiscovery = Object.freeze({ files, groups });
}, 70_000);

/** The ordinary group's command as the runner builds it, at worst-case paths. */
function worstCaseOrdinaryCommand(excludes: readonly string[]): string[] {
  const longPath = `C:\\${'x'.repeat(256)}`;
  const shard = ORDINARY_SHARD_DESCRIPTORS.at(-1);
  if (!shard) throw new Error('no ordinary shard');
  return buildVitestCommand({ ...shard, noFileParallelism: true }, ['x'], {
    root: longPath,
    ordinaryExcludes: excludes,
    coverageDirectory: longPath,
  });
}

describe('Vitest resource manifest', () => {
  it('names the files missing from and unexpectedly in a compact ordinary selection', () => {
    const groups = {
      ordinary: ['scripts/__tests__/expected.test.ts'],
    } as ReturnType<typeof buildVitestResourceGroups>;
    const spawnSync = (() => ({
      status: 0,
      stdout: 'scripts/__tests__/unexpected.test.ts\n',
      stderr: '',
    })) as never;
    expect(() => assertOrdinaryVitestSelection(groups, { spawnSync })).toThrow(
      /missing from selection \(1\): scripts\/__tests__\/expected\.test\.ts; unexpected in selection \(1\): scripts\/__tests__\/unexpected\.test\.ts/,
    );
  });
  it('partitions Vitest discovery exactly once with no omitted files', () => {
    const discovered = repositoryDiscovery.files;
    const groups = repositoryDiscovery.groups;
    const classified = Object.values(groups).flat();

    expect(classified).toHaveLength(discovered.length);
    expect(new Set(classified).size).toBe(discovered.length);
    expect([...classified].sort()).toEqual(discovered);
    expect(groups.dogfoodReconcile.length).toBeGreaterThan(0);
    expect(groups.ordinary.length).toBeGreaterThan(0);
    expect(assertOrdinaryVitestSelection(groups)).toEqual(groups.ordinary);
  }, 70_000);

  it('refuses a discovery listing past the 64 MiB capture bound by name (#2787)', () => {
    let requested: unknown;
    expect(() =>
      discoverVitestFiles({
        spawnSync: ((
          _command: string,
          _args: string[],
          options: { maxBuffer?: number },
        ) => {
          requested = options.maxBuffer;
          return {
            status: null,
            stdout: 'scripts/__tests__/truncated.test.ts\n',
            stderr: '',
            error: Object.assign(new Error('spawnSync node ENOBUFS'), {
              code: 'ENOBUFS',
            }),
          };
        }) as never,
      }),
    ).toThrow(/list --filesOnly wrote more than 67108864 bytes/);
    expect(requested).toBe(67_108_864);
  });

  it('proves eight ordinary slices cover the canonical corpus exactly once', async () => {
    // Vitest sorts a SHA-1 path projection and slices that ordered set. This
    // calls the installed selector itself—not a reimplementation—so changes
    // in discovery count or Vitest shard semantics force an explicit mapping
    // review instead of silently moving #1156's failing slice elsewhere.
    const ordinary = repositoryDiscovery.groups.ordinary;
    // Every assertion below is relative to `ordinary.length`, so an empty
    // corpus would satisfy all of them; pin the floor independently.
    expect(ordinary.length).toBeGreaterThan(0);
    const eighths = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        ordinaryShardFiles(ordinary, index + 1, 8),
      ),
    );
    const allEighths = eighths.flat();

    expect(allEighths).toHaveLength(ordinary.length);
    expect(new Set(allEighths).size).toBe(ordinary.length);
    expect([...new Set(allEighths)].sort()).toEqual([...ordinary].sort());

    // Vitest guarantees deterministic coverage for one chosen shard count;
    // it does not promise that two adjacent eighths equal a separately
    // computed quarter when the corpus size changes. Eight-way coverage is
    // the canonical contract and is proved above without a legacy partition.
  }, 70_000);

  // station#3465 disposition, made assertable in code (coordinator review):
  // packages/connect's whole test suite already rides the no-exclusion path
  // into the ordinary resource group (confirmed by hand during that issue's
  // investigation) — pin it so a future accidental exclusion reds a named
  // test instead of silently shrinking coverage again.
  it('keeps every packages/connect test file in the ordinary group (station#3465)', () => {
    // Exact independent oracle, not a floor (station#3465 review, second
    // pass): a real `git ls-files` call over the package directory is a
    // second, separate enumeration from `discoverVitestFiles()` (which
    // shells to `vitest list --filesOnly`) — up to 8 connect files could
    // have silently dropped out of vitest's own discovery and a `> 30` floor
    // would not notice, the same shape as this repo's own
    // `> 300`-vs-420-leaves precedent.
    const trackedConnectTests = execFileSync(
      'git',
      ['ls-files', 'packages/connect/**/*.test.*'],
      { encoding: 'utf8' },
    )
      .trim()
      .split('\n')
      .filter(Boolean);
    expect(trackedConnectTests.length).toBeGreaterThan(0);

    const discovered = repositoryDiscovery.files;
    const connectFiles = discovered.filter((file) =>
      file.startsWith('packages/connect/'),
    );
    expect([...connectFiles].sort()).toEqual([...trackedConnectTests].sort());

    const groups = repositoryDiscovery.groups;
    for (const file of connectFiles) {
      expect(groups.ordinary).toContain(file);
    }
  }, 70_000);

  it('keeps the small retention case ordinary and the full backlog process-heavy', () => {
    const groups = repositoryDiscovery.groups;
    expect(groups.ordinary).toContain(
      'packages/agent-runtime/src/__tests__/turn-retention.test.ts',
    );
    expect(groups.processHeavy).toContain(
      'packages/agent-runtime/src/__tests__/turn-retention.process.test.ts',
    );
  });

  it('keeps every current direct child-process importer out of ordinary', () => {
    const groups = repositoryDiscovery.groups;
    for (const file of PROCESS_HEAVY_VITEST_FILES) {
      expect(groups.processHeavy).toContain(file);
    }
    for (const file of PROCESS_EXCLUSIVE_VITEST_FILES) {
      expect(groups.processExclusive).toContain(file);
    }
    for (const file of SHARED_OUTPUT_VITEST_FILES) {
      expect(groups.sharedOutput).toContain(file);
    }
    expect(groups.ordinary).not.toContain(
      'src-ui/src/contexts/__tests__/ApiBaseContext.test.tsx',
    );
  }, 70_000);

  it('classifies the policy documentation reader exactly once as shared output', () => {
    const policyReader = 'scripts/__tests__/verification-policy-gate.test.ts';
    const groups = repositoryDiscovery.groups;
    expect(
      SHARED_OUTPUT_VITEST_FILES.filter((file) => file === policyReader),
    ).toEqual([policyReader]);
    expect(groups.sharedOutput.filter((file) => file === policyReader)).toEqual(
      [policyReader],
    );
    expect(groups.ordinary).not.toContain(policyReader);
    expect(groups.processHeavy).not.toContain(policyReader);
    expect(groups.processExclusive).not.toContain(policyReader);
  }, 70_000);

  it('keeps reviewed indirect and host-resource seams in the two-worker group', () => {
    const groups = repositoryDiscovery.groups;

    expect(PROCESS_HEAVY_MAX_WORKERS).toBe(2);
    expect(PROCESS_HEAVY_VITEST_FILES).toEqual(
      expect.arrayContaining(REVIEWED_RESOURCE_HEAVY_VITEST_FILES),
    );
    expect(groups.processHeavy).toEqual(
      expect.arrayContaining(REVIEWED_RESOURCE_HEAVY_VITEST_FILES),
    );
    for (const file of REVIEWED_RESOURCE_HEAVY_VITEST_FILES) {
      expect(groups.ordinary).not.toContain(file);
    }
  }, 70_000);

  it('classifies runtime bootstrap exactly once as process heavy', () => {
    const file =
      'src-server/runtime/bootstrap/__tests__/runtime-service-bootstrap.test.ts';
    const groups = repositoryDiscovery.groups;
    expect(groups.processHeavy.filter((entry) => entry === file)).toEqual([
      file,
    ]);
    expect(groups.ordinary).not.toContain(file);
    expect(groups.processExclusive).not.toContain(file);
    expect(groups.sharedOutput).not.toContain(file);
  }, 70_000);

  it.each([
    'packages/shared/src/__tests__/plugin-scaffold.test.ts',
    'scripts/__tests__/play-upload-retry.test.ts',
    'packages/agent-runtime/src/__tests__/r1-outbox.test.ts',
    'src-server/services/__tests__/html-reply-preview.process.test.ts',
  ])(
    'classifies deadline-sensitive ownership exactly once as process exclusive: %s',
    (file) => {
      const groups = repositoryDiscovery.groups;
      expect(groups.processExclusive.filter((entry) => entry === file)).toEqual(
        [file],
      );
      expect(groups.ordinary).not.toContain(file);
      expect(groups.processHeavy).not.toContain(file);
      expect(groups.sharedOutput).not.toContain(file);
    },
    70_000,
  );

  it('classifies the multi-worker remote-home bootstrap exactly once as process exclusive', () => {
    const file =
      'src-server/routes/environments/__tests__/remote-home-transfer-decision.test.ts';
    const groups = repositoryDiscovery.groups;
    expect(groups.processExclusive.filter((entry) => entry === file)).toEqual([
      file,
    ]);
    expect(groups.ordinary).not.toContain(file);
    expect(groups.processHeavy).not.toContain(file);
    expect(groups.sharedOutput).not.toContain(file);
  }, 70_000);

  it('classifies the credential DDL proof exactly once in its exclusive phase', () => {
    const file =
      'src-server/services/orchestration/__tests__/credential-application-ledger.test.ts';
    const groups = repositoryDiscovery.groups;
    expect(CREDENTIAL_LEDGER_EXCLUSIVE_VITEST_FILES).toEqual([file]);
    expect(
      groups.credentialLedgerExclusive.filter((entry) => entry === file),
    ).toEqual([file]);
    expect(groups.ordinary).not.toContain(file);
    expect(groups.processHeavy).not.toContain(file);
    expect(groups.processExclusive).not.toContain(file);
    expect(groups.sharedOutput).not.toContain(file);
  }, 70_000);

  it('classifies the verification coordinator exactly once in its exclusive phase', () => {
    const file = 'scripts/__tests__/verification-coordinator.test.ts';
    const groups = repositoryDiscovery.groups;
    expect(COORDINATOR_EXCLUSIVE_VITEST_FILES).toEqual([file]);
    expect(
      groups.coordinatorExclusive.filter((entry) => entry === file),
    ).toEqual([file]);
    expect(groups.ordinary).not.toContain(file);
    expect(groups.processHeavy).not.toContain(file);
    expect(groups.processExclusive).not.toContain(file);
    expect(groups.credentialLedgerExclusive).not.toContain(file);
    expect(groups.sharedOutput).not.toContain(file);
  }, 70_000);

  it('recognizes bare and import-equals child-process forms before they can enter ordinary', () => {
    for (const source of [
      "import { spawn } from 'child_process'; void spawn;",
      "const child = require('child_process'); void child;",
      "import child = require('child_process'); void child;",
      "const child = await import('child_process'); void child;",
      "import child = require('node:child_process'); void child;",
    ]) {
      expect(hasDirectChildProcessImport(source)).toBe(true);
    }
    expect(
      hasDirectChildProcessImport('const text = "import(\'child_process\')";'),
    ).toBe(false);
  });

  it('proves the compact ordinary selection matches exactly and stays below Windows argv limits', () => {
    const groups = repositoryDiscovery.groups;
    const excludes = ordinaryVitestExcludes();
    expect(excludes).toContain(`${DOGFOOD_RECONCILE_PREFIX}*.test.ts`);
    expect(excludes).toContain(`${DOGFOOD_RECONCILE_PREFIX}/**`);
    expect(assertOrdinaryVitestSelection(groups)).toEqual(groups.ordinary);
    // The command the runner actually builds, with worst-case (MAX_PATH)
    // root, coverage directory, and node paths rather than this host's.
    expect(WINDOWS_COMMAND_LINE_LIMIT).toBe(32_767);
    expect(
      assertWindowsCommandLineFits(worstCaseOrdinaryCommand(excludes)),
    ).toBeLessThan(WINDOWS_COMMAND_LINE_LIMIT);
  }, 70_000);

  it('keeps room below the Windows limit for the next entries', () => {
    // Entries come from many branches at once: early enough to act on it, not
    // when Windows already refuses to start the tests.
    expect(
      assertWindowsCommandLineFits(
        worstCaseOrdinaryCommand(ordinaryVitestExcludes()),
      ),
      'the list of special test files has little room left on Windows; make ordinaryVitestExcludes shorter before adding to it',
    ).toBeLessThan(30_000);
  });

  it('refuses an ordinary command line that could exceed the Windows limit', () => {
    // One file per directory compacts to nothing: an oversized exclusion.
    const oversized = Array.from(
      { length: 700 },
      (_, index) => `src-server/oversized-${index}/__tests__/a.test.ts`,
    );
    const excludes = ordinaryVitestExcludes({
      ...VITEST_RESOURCE_MANIFEST,
      processHeavy: {
        ...VITEST_RESOURCE_MANIFEST.processHeavy,
        files: [...VITEST_RESOURCE_MANIFEST.processHeavy.files, ...oversized],
      },
    });
    expect(() =>
      assertWindowsCommandLineFits(worstCaseOrdinaryCommand(excludes)),
    ).toThrow(/over the Windows limit of 32767/);
  });

  it('compacts exact paths into exact per-directory alternations', () => {
    expect(
      compactExactPaths([
        'a/__tests__/y.test.ts',
        'a/__tests__/x.test.ts',
        'b/z.test.ts',
        'c/odd,name.test.ts',
        'a/__tests__/x.test.ts',
        'a/__tests__/w.test.tsx',
        // Inside braces, `..` reads as a range.
        'a/__tests__/v1..2.test.ts',
      ]),
    ).toEqual([
      'a/__tests__/w.test.tsx',
      'a/__tests__/{x,y}.test.ts',
      'b/z.test.ts',
      'a/__tests__/v1..2.test.ts',
      'c/odd,name.test.ts',
    ]);
  });

  it('uses Vitest configuration to exclude sibling worktrees from discovery', () => {
    expect((config.test as { exclude?: string[] }).exclude).toContain(
      '**/station-worktrees/**',
    );
  });

  it('rejects a direct child-process importer that was not reviewed into a bounded process group', () => {
    const root = temporaryRoot();
    const ordinary = 'ordinary.test.ts';
    const heavy = 'heavy.test.ts';
    const dogfood = `${DOGFOOD_RECONCILE_PREFIX}.test.ts`;
    for (const path of [ordinary, heavy, dogfood]) {
      const target = join(root, path);
      const directory = target.slice(0, target.lastIndexOf('/'));
      if (directory) mkdirSync(directory, { recursive: true });
      writeFileSync(
        target,
        path === ordinary
          ? "import { spawn } from 'node:child_process'; void spawn;\n"
          : 'export {};\n',
      );
    }
    expect(() =>
      buildVitestResourceGroups([ordinary, heavy, dogfood], {
        root,
        manifest: {
          processHeavy: { files: [heavy] },
          processExclusive: { files: [] },
          coordinatorExclusive: { files: [] },
          credentialLedgerExclusive: { files: [] },
          sharedOutput: { files: [] },
        },
      }),
    ).toThrow(/needs an explicit resource classification/);
  });

  it('rejects duplicate or undiscovered manifest paths rather than silently selecting a subset', () => {
    const root = temporaryRoot();
    const first = 'first.test.ts';
    const dogfood = `${DOGFOOD_RECONCILE_PREFIX}.test.ts`;
    for (const path of [first, dogfood]) {
      const target = join(root, path);
      const directory = target.slice(0, target.lastIndexOf('/'));
      if (directory) mkdirSync(directory, { recursive: true });
      writeFileSync(target, 'export {};\n');
    }
    expect(() =>
      buildVitestResourceGroups([first, dogfood], {
        root,
        manifest: {
          processHeavy: { files: [first] },
          processExclusive: { files: [] },
          coordinatorExclusive: { files: [] },
          credentialLedgerExclusive: { files: [] },
          sharedOutput: { files: [first] },
        },
      }),
    ).toThrow(/must be disjoint/);
    expect(() =>
      buildVitestResourceGroups([first, dogfood], {
        root,
        manifest: {
          processHeavy: { files: ['missing.test.ts'] },
          processExclusive: { files: [] },
          coordinatorExclusive: { files: [] },
          credentialLedgerExclusive: { files: [] },
          sharedOutput: { files: [] },
        },
      }),
    ).toThrow(/is not discovered/);
  });

  it('recognizes the historical dogfood group without allowing overlap', () => {
    expect(isDogfoodReconcileFile(`${DOGFOOD_RECONCILE_PREFIX}.test.ts`)).toBe(
      true,
    );
    expect(
      isDogfoodReconcileFile(
        `${DOGFOOD_RECONCILE_PREFIX}/installer-process.test.ts`,
      ),
    ).toBe(true);
    expect(isDogfoodReconcileFile('scripts/__tests__/ordinary.test.ts')).toBe(
      false,
    );
  });
});

describe('test quarantine policy', () => {
  const now = new Date('2026-09-22T15:30:00Z');
  const SHA = '8e40e858a1b2c3d4e5f60718293a4b5c6d7e8f90';
  function entry(overrides: Record<string, unknown> = {}) {
    return {
      file: 'scripts/__tests__/flaky-example.test.ts',
      issue: 'https://github.com/kontourai/station/issues/2400',
      expires: '2026-10-06',
      evidence: `commit ${SHA} passed in https://github.com/kontourai/station/actions/runs/35756143372 and failed in run 35756143999`,
      ...overrides,
    };
  }
  const tracked = [
    'scripts/__tests__/flaky-example.test.ts',
    ...Array.from(
      { length: 6 },
      (_, index) => `scripts/__tests__/flaky-${index}.test.ts`,
    ),
  ];
  const errors = (entries: unknown[]) =>
    vitestQuarantineErrors(entries, { now, trackedFiles: tracked });

  it('accepts the checked-in list and a fully evidenced entry (false-positive control)', () => {
    expect(vitestQuarantineErrors(QUARANTINED_VITEST_FILES, { now })).toEqual(
      [],
    );
    expect(QUARANTINE_MAX_DAYS).toBe(14);
    expect(QUARANTINE_MAX_ENTRIES).toBe(5);
    // Fourteen days out is the furthest allowed expiry.
    expect(errors([entry({ expires: '2026-10-06' })])).toEqual([]);
    expect(errors([entry({ expires: '2026-09-23' })])).toEqual([]);
    expect(quarantinedVitestFiles([entry()])).toEqual([
      'scripts/__tests__/flaky-example.test.ts',
    ]);
  });

  it('turns red from the expiry date onward', () => {
    expect(errors([entry({ expires: '2026-09-22' })])).toEqual([
      expect.stringMatching(/quarantine expired on 2026-09-22/),
    ]);
    expect(errors([entry({ expires: '2026-08-01' })])).toEqual([
      expect.stringMatching(/quarantine expired on 2026-08-01/),
    ]);
  });

  it('refuses an expiry more than fourteen days out or not a calendar date', () => {
    expect(errors([entry({ expires: '2026-10-07' })])).toEqual([
      expect.stringMatching(/2026-10-07 is more than 14 days away/),
    ]);
    for (const expires of ['2026-02-30', '2026-9-30', 'next week', 20261001])
      expect(errors([entry({ expires })]), String(expires)).toEqual([
        expect.stringMatching(/expires must be a calendar date/),
      ]);
  });

  it('requires the full URL of a station issue', () => {
    for (const issue of [
      '#2400',
      '2400',
      'https://github.com/kontourai/station-archive/issues/2400',
      'http://github.com/kontourai/station/issues/2400',
      'https://github.com/kontourai/station/pull/2400',
      undefined,
    ])
      expect(errors([entry({ issue })]), String(issue)).toEqual([
        expect.stringMatching(
          /issue must be the URL of the open 'flaky' issue/,
        ),
      ]);
  });

  it('requires evidence of a same-commit disagreement: one SHA and two distinct runs', () => {
    for (const evidence of [
      'flaky on CI',
      `commit ${SHA} failed in run 35756143372`,
      `commit ${SHA} run 35756143372 and run 35756143372 disagreed`,
      'run 35756143372 passed and run 35756143999 failed',
      `commit ${SHA.slice(0, 12)} run 35756143372 run 35756143999`,
      undefined,
    ])
      expect(errors([entry({ evidence })]), String(evidence)).toEqual([
        expect.stringMatching(/evidence must cite the commit SHA/),
      ]);
  });

  it('bounds the list and rejects malformed, duplicate, or untracked files', () => {
    const six = Array.from({ length: 6 }, (_, index) =>
      entry({ file: `scripts/__tests__/flaky-${index}.test.ts` }),
    );
    expect(errors(six)).toEqual([
      'quarantine holds 6 entries; at most 5 are allowed',
    ]);
    expect(errors(six.slice(0, 5))).toEqual([]);
    expect(errors([entry(), entry()])).toEqual([
      expect.stringMatching(/file is quarantined twice/),
    ]);
    expect(errors([entry({ file: 'scripts/__tests__/gone.test.ts' })])).toEqual(
      [expect.stringMatching(/not a tracked Vitest test file/)],
    );
    for (const file of ['../escape.test.ts', '/abs.test.ts', 'README.md'])
      expect(errors([entry({ file })]), file).toEqual([
        expect.stringMatching(/file must be a repository-relative test path/),
      ]);
    // Each becomes a Vitest --exclude pattern, so a glob would widen it.
    for (const file of [
      'scripts/__tests__/*.test.ts',
      'scripts/__tests__/flaky-?.test.ts',
      'scripts/__tests__/flaky-[01].test.ts',
      'scripts/__tests__/{a,b}.test.ts',
      'scripts/__tests__/flaky-(x).test.ts',
      'scripts/__tests__/!flaky.test.ts',
    ])
      expect(errors([entry({ file })]), file).toEqual([
        expect.stringMatching(/without glob metacharacters/),
      ]);
    expect(errors([entry({ owner: 'someone' })])).toEqual([
      expect.stringMatching(/must have exactly the keys/),
    ]);
    const { evidence: _omitted, ...missing } = entry();
    expect(errors([missing])[0]).toMatch(/must have exactly the keys/);
    expect(vitestQuarantineErrors({} as never)).toEqual([
      'quarantine must be an array',
    ]);
  });
});
