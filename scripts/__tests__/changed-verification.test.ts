import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { INDEPENDENT_GATES } from '../independent-gates.mjs';
import { execFileSyncBounded } from '../lib/bounded-capture.mjs';
import { incompleteDiagnosticReasons } from '../lib/changed-verification-diagnostics.mjs';
import { directUiComponentImporterTests } from '../lib/dependency-change-scan.mjs';
import { loadProductLawManifest } from '../lib/product-laws.mjs';
import { attachCiFastDiagnostics } from '../lib/verification-ci-fast-diagnostics.mjs';
import { runProductLawGate } from '../product-law-gate.mjs';
import {
  capEscalatedImporters,
  changedDeadlineFromEnv,
  changedPaths,
  decideEscalatedImporters,
  discoverRelatedTestFiles,
  ESCALATED_IMPORTER_ABSENT_REASON,
  ESCALATED_IMPORTER_CAP_REASON,
  ESCALATED_IMPORTER_DEFERRAL_REASON,
  ESCALATED_IMPORTER_LIMITS,
  ESCALATED_IMPORTER_TOTAL_CAP,
  ESCALATED_IMPORTER_UNCOVERED_REASON,
  escalateUnavailableExplicitTests,
  parseRelatedTestDiscovery,
  planChangedVerificationShards,
  planChangedVitestExecutions,
  prepareChangedSelection,
  productLawEvidenceTests,
  RELATED_DISCOVERY_FLOOR_MS,
  RELATED_DISCOVERY_RESERVE_MS,
  relatedDiscoveryTimeoutMs,
  renderChangedVerificationSummary,
  runChangedVerification,
  runOwnedChangedCommand,
  runRepresentativeNarrowDiffFixture,
  selectChangedVerification,
  validateChangedVerificationReceipt,
  validateSelectedTestFiles,
} from '../run-changed-verification.mjs';
import {
  FAST_STATIC_COMMANDS,
  SELECTOR_DEFERRED_EXIT_CODE,
} from '../run-ci-fast.mjs';
import {
  buildTestImpactManifest,
  E2E_CONTRACT_BOUNDARIES,
  FALLOW_BASELINE_FILES,
  SPAWNED_SCRIPT_EDGES,
  TAILSCALE_PUBLIC_INGRESS_IMPACT_BOUNDARY,
  TEST_IMPACT_MANIFEST,
  UNMODELLED_INPUT_EDGES,
  validateTestImpactManifest,
} from '../test-impact-manifest.mjs';
import { FIXTURE_TOOLCHAIN_IDENTITY } from './fixtures/verification-toolchain.mjs';

const makeTempDir = trackTempDirs();

const scenarios = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        './fixtures/changed-verification/scenarios.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
);
const passingReport = readFileSync(
  fileURLToPath(
    new URL(
      './fixtures/changed-verification/vitest-passing-report.json',
      import.meta.url,
    ),
  ),
  'utf8',
);
const zeroTestReport = readFileSync(
  fileURLToPath(
    new URL(
      './fixtures/changed-verification/vitest-zero-test-report.json',
      import.meta.url,
    ),
  ),
  'utf8',
);
const failingReport = readFileSync(
  fileURLToPath(
    new URL(
      './fixtures/changed-verification/vitest-failing-report.json',
      import.meta.url,
    ),
  ),
  'utf8',
);
// Captured verbatim from Vitest 3.2.6's own JSON reporter running one passing
// test, a two-test `describe.skipIf(true)` block, and one `test.todo`.
const skippedReport = readFileSync(
  fileURLToPath(
    new URL(
      './fixtures/changed-verification/vitest-skipped-report.json',
      import.meta.url,
    ),
  ),
  'utf8',
);

// Independently authored from the direct repository reads in each test. Do
// not derive this from TEST_IMPACT_MANIFEST: it is the completeness oracle for
// the production mapping, not another projection of that mapping.
const EXPECTED_GOVERNED_READERS = {
  '.github/workflows/**': [
    'scripts/__tests__/android-channel-release-generation.test.ts',
    'scripts/__tests__/android-firebase-workflow-env.test.ts',
    'scripts/__tests__/android-network-policy.test.ts',
    'scripts/__tests__/backlog-priority-policy.test.ts',
    'scripts/__tests__/ci-event-environment.test.ts',
    'scripts/__tests__/ci-fast-checks-job-graph.test.ts',
    'scripts/__tests__/ci-workflow-contract.test.ts',
    'scripts/__tests__/ci-workflow-governance.test.ts',
    'scripts/__tests__/container-release.test.ts',
    'scripts/__tests__/e2e-manifest.test.ts',
    'scripts/__tests__/issue-lifecycle-workflow.test.ts',
    'scripts/__tests__/nightly-build-identity.test.ts',
    'scripts/__tests__/node-runtime-contract.test.ts',
    'scripts/__tests__/promotion-full-regression-workflow.test.ts',
    'scripts/__tests__/publish-oidc-exchange-status.test.ts',
    'scripts/__tests__/publish-package-releases.test.ts',
    'scripts/__tests__/release-cargo-producer.test.ts',
    'scripts/__tests__/release-ring-workflow.test.ts',
    'scripts/__tests__/release-workflow.test.ts',
    'scripts/__tests__/security-analysis-workflow.test.ts',
    'scripts/__tests__/server-build-portability.test.ts',
    'scripts/__tests__/trust-reconcile-manifest.test.ts',
    'scripts/__tests__/verification-lanes.test.ts',
  ],
  '.github/workflows/publish-release.yml': [
    'scripts/__tests__/release-availability-driver.test.ts',
    'scripts/__tests__/release-availability.test.ts',
  ],
  '.veritas/**': [
    'scripts/__tests__/evidence-check-execution-gate.test.ts',
    'scripts/__tests__/proof-family-lane-governance.test.ts',
    'scripts/__tests__/veritas-readiness-evidence.test.ts',
    'scripts/__tests__/veritas-repo-map.test.ts',
  ],
} as const;

function provenance(workspaceDigest = 'b'.repeat(64)) {
  if (typeof workspaceDigest !== 'string') workspaceDigest = 'b'.repeat(64);
  return {
    repositoryId: 'd'.repeat(64),
    worktree: process.cwd(),
    headSha: 'a'.repeat(40),
    workspaceDigest,
    environmentDigest: 'e'.repeat(64),
    dependencyDigest: 'c'.repeat(64),
    nodeVersion: process.version,
    toolchain: 'npm@fixture',
    toolchainIdentity: FIXTURE_TOOLCHAIN_IDENTITY,
    platform: process.platform,
    arch: process.arch,
  };
}

function reportedRun({ status = 0, report = passingReport, result = {} } = {}) {
  return vi.fn((_command, args) => {
    if (args.includes('--eval'))
      return {
        status: 0,
        stdout: JSON.stringify([
          'src-server/routes/chat/__tests__/chat-context.test.ts',
        ]),
      };
    const outputFile = args.find((arg) => arg.startsWith('--outputFile='));
    if (report && outputFile)
      writeFileSync(outputFile.slice('--outputFile='.length), report);
    return { status, ...result };
  });
}

function splitResourceGroups(files: string[]) {
  return {
    ordinary: files.slice(0, 1),
    processHeavy: files.slice(1),
    processExclusive: [],
    coordinatorExclusive: [],
    credentialLedgerExclusive: [],
    sharedOutput: [],
    dogfoodReconcile: [],
  };
}

const DOCS_FRAMEWORK_TESTS = [
  'scripts/__tests__/documentation-impact.test.ts',
  'scripts/__tests__/documentation-freshness.test.ts',
  'scripts/__tests__/documentation-review-notes.test.ts',
];

describe('changed verification selection', () => {
  test.each([
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'patches/dependency.patch',
  ])('does not silently narrow shared dependency changes: %s', (path) => {
    expect(selectChangedVerification([path])).toMatchObject({
      escalated: true,
    });
  });
  /**
   * #2065. `packages/contracts/` escalates the whole `ci-fast` lane, and an
   * ordinary edge naming `tests` sets `hasExplicitBoundary`, which SUPPRESSES
   * that escalation — so an edge added to widen a receipt silently replaces a
   * lane with one test and still reports `escalated: false` (the #1563/#1613
   * trap `run-changed-verification.mjs` documents in its own words). The edge
   * for `layout.ts` is `supplemental` for exactly that reason, and nothing
   * else in the repo pins the difference: the manifest validator accepts both
   * shapes, and the receipt reads complete either way.
   *
   * Both halves are asserted, because each fails for a different mistake:
   * dropping `supplemental` loses the lane, and dropping the edge loses the
   * named test.
   */
  test('the unmodelled-input edges only add their suites (#2176)', () => {
    // Each edge's path is compared against the same manifest WITHOUT these
    // edges: related paths, lanes and escalation must be identical and the
    // tests exactly the old tests plus the edge's own, so no edge can trade
    // the import graph (or a contracts escalation) for one named suite.
    const without = TEST_IMPACT_MANIFEST.filter(
      (edge) => !UNMODELLED_INPUT_EDGES.includes(edge),
    );
    expect(without).toHaveLength(
      TEST_IMPACT_MANIFEST.length - UNMODELLED_INPUT_EDGES.length,
    );
    // The loop below is satisfied by an empty list, so the list must not be
    // empty. Not an exact count: two pull requests that each add an edge
    // would both write the same number and fail whichever lands second.
    expect(UNMODELLED_INPUT_EDGES.length).toBeGreaterThan(0);
    // One edge pinned by name, so deleting it still fails here.
    expect(
      UNMODELLED_INPUT_EDGES.filter(
        (edge) => edge.pattern === 'scripts/diff-whitespace-gate.mjs',
      ).map((edge) => edge.tests),
    ).toEqual([['scripts/__tests__/run-ci-fast.test.ts']]);
    for (const edge of UNMODELLED_INPUT_EDGES) {
      expect(edge.supplemental, edge.pattern).toBe(true);
      const path = edge.pattern.endsWith('/**')
        ? `${edge.pattern.slice(0, -2)}plugin.json`
        : edge.pattern;
      const before = selectChangedVerification([path], without);
      const after = selectChangedVerification([path]);
      expect(after.relatedPaths, path).toEqual(before.relatedPaths);
      expect(after.lanes, path).toEqual(before.lanes);
      expect(after.escalated, path).toBe(before.escalated);
      expect(
        after.tests.map((entry) => entry.path),
        path,
      ).toEqual(
        [
          ...new Set([
            ...before.tests.map((entry) => entry.path),
            ...(edge.tests ?? []),
          ]),
        ].sort(),
      );
    }
  });
  test('a supplemental edge widens the layout contract receipt without narrowing it', () => {
    const selection = selectChangedVerification([
      'packages/contracts/src/layout.ts',
    ]);
    expect(selection.escalated).toBe(true);
    expect(selection.lanes.map((lane) => lane.id)).toContain('ci-fast');
    expect(selection.tests.map((test) => test.path)).toContain(
      'src-server/services/plugins/__tests__/distribution-profile-service.test.ts',
    );
  });

  test.each([
    [scenarios.sourceEdges.server, 'server boundary'],
    [scenarios.sourceEdges.ui, 'UI boundary'],
    [scenarios.sourceEdges.package, 'package boundary'],
    [scenarios.sourceEdges.script, 'script boundary'],
  ])('selects related %s edge', (path, reason) => {
    const selection = selectChangedVerification([path]);
    expect(selection.relatedPaths).toEqual([path]);
    // Every src-ui change additionally carries the supplemental glossary
    // copy ratchet, which reads UI sources by path (no import edge).
    const supplementalVocabulary = path.startsWith('src-ui/src/')
      ? [
          {
            path: 'src-ui/src/__tests__/station-vocabulary.test.ts',
            reasons: [
              `glossary copy ratchet scans all src-ui sources by path: ${path}`,
            ],
          },
        ]
      : [];
    // The shell files are also read by path by the chrome-notice scan
    // (#2176); the UI fixture is one of them.
    const supplementalShellChrome = [
      'src-ui/src/App.tsx',
      'src-ui/src/main.tsx',
    ].includes(path)
      ? [
          {
            path: 'src-ui/src/__tests__/shell-chrome-notice-primitive.test.ts',
            reasons: [
              `suite reads this file by path, outside the import graph (#2176): ${path}`,
            ],
          },
        ]
      : [];
    const supplementalDocs = path.startsWith('scripts/')
      ? [...DOCS_FRAMEWORK_TESTS].sort().map((test) => ({
          path: test,
          reasons: [`documentation validator framework self-tests: ${path}`],
        }))
      : [];
    expect(selection.tests).toEqual([
      ...supplementalShellChrome,
      ...supplementalVocabulary,
      ...supplementalDocs,
    ]);
    expect(selection.lanes).toEqual([]);
    expect(selection.escalated, reason).toBe(false);
  });
  test('recognizes .test.ts, .test.tsx, and .spec.ts through related selection', () => {
    for (const path of Object.values(scenarios.testFiles)) {
      const selection = selectChangedVerification([path]);
      expect(selection.relatedPaths).toEqual([]);
      // A changed src-ui test also carries the supplemental glossary copy
      // ratchet on top of its own changed-test selection.
      const supplementalVocabulary = path.startsWith('src-ui/src/')
        ? [
            {
              path: 'src-ui/src/__tests__/station-vocabulary.test.ts',
              reasons: [
                `glossary copy ratchet scans all src-ui sources by path: ${path}`,
              ],
            },
          ]
        : [];
      expect(selection.tests).toEqual([
        {
          path,
          reasons: [`changed test file: ${path}`],
        },
        ...supplementalVocabulary,
      ]);
    }
  });
  test.each([
    'examples/demo/feature.test.ts',
    'packages/contracts/src/new-contract.test.ts',
  ])(
    'runs changed test %s exactly even outside a narrow source boundary',
    (path) => {
      const selection = selectChangedVerification([path]);
      expect(selection).toMatchObject({
        escalated: false,
        lanes: [],
        relatedPaths: [],
      });
      expect(selection.tests.map((entry) => entry.path)).toContain(path);
    },
  );
  test('selects every governed workflow reader that import analysis cannot see', () => {
    const workflow = '.github/workflows/ci.yml';
    const selection = selectChangedVerification([workflow]);
    expect(selection.escalated).toBe(false);
    expect(selection.lanes).toEqual([]);
    expect(selection.tests.map(({ path }) => path)).toEqual(
      EXPECTED_GOVERNED_READERS['.github/workflows/**'],
    );
    expect(selection.tests.map(({ path }) => path)).toContain(
      'scripts/__tests__/ci-workflow-contract.test.ts',
    );
  });
  test('selects the release-availability readers when their workflow changes', () => {
    const selected = selectChangedVerification([
      '.github/workflows/publish-release.yml',
    ]).tests.map((entry) => entry.path);
    expect(selected).toContain(
      'scripts/__tests__/release-availability-driver.test.ts',
    );
    expect(selected).toContain(
      'scripts/__tests__/release-availability.test.ts',
    );
  });
  test('manifest covers the independently inventoried direct governed-data readers', () => {
    for (const [pattern, readers] of Object.entries(
      EXPECTED_GOVERNED_READERS,
    )) {
      const edge = TEST_IMPACT_MANIFEST.find(
        (candidate) => candidate.pattern === pattern,
      );
      expect(edge?.tests, pattern).toEqual(readers);
    }
  });
  test('fails closed when an explicit governed-data target is missing', () => {
    const selection = selectChangedVerification(['.github/workflows/ci.yml']);
    const escalated = escalateUnavailableExplicitTests(selection, {
      root: '/repo',
      pathExists: (path) => !path.endsWith('ci-workflow-contract.test.ts'),
    });
    expect(escalated.escalated).toBe(true);
    expect(escalated.lanes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'test-full',
          reasons: [
            'unavailable explicit test: scripts/__tests__/ci-workflow-contract.test.ts',
          ],
        }),
      ]),
    );
  });
  test('executes a changed red test directly and propagates its failure', async () => {
    const added = 'scripts/__tests__/changed-verification.test.ts';
    const run = reportedRun({ status: 1, report: failingReport });
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({ mergeBase: 'base-sha', paths: [added] }),
      pathExists: () => true,
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['run', `./${added}`]),
    );
    expect(result.exitCode).toBe(1);
    expect(result.receipt.terminal).toMatchObject({
      status: 'failed',
      passed: false,
    });
  });
  test('routes E2E and native/nightly boundaries to named deferred lanes', () => {
    expect(
      selectChangedVerification([scenarios.deferredEdges.e2e]).lanes,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'verify-e2e-full' }),
      ]),
    );
    expect(
      selectChangedVerification([scenarios.deferredEdges.native]).lanes,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'verify-local' })]),
    );
    expect(
      selectChangedVerification([scenarios.deferredEdges.nightly]).lanes,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'verify-local' })]),
    );
  });
  test('routes every explicit E2E product-contract boundary to the full E2E lane', () => {
    expect(Object.values(scenarios.e2eContract)).toEqual(
      expect.arrayContaining(E2E_CONTRACT_BOUNDARIES),
    );
    for (const path of E2E_CONTRACT_BOUNDARIES) {
      const selection = selectChangedVerification([path]);
      expect(selection.relatedPaths).toEqual([]);
      expect(selection.lanes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'verify-e2e-full',
            reasons: expect.arrayContaining([
              `E2E product-contract control boundary: ${path}`,
            ]),
          }),
        ]),
      );
    }
  });
  test('keeps a nearby ordinary script on narrow related selection', () => {
    const selection = selectChangedVerification([
      scenarios.e2eContract.ordinaryScript,
    ]);
    expect(selection.relatedPaths).toEqual([
      scenarios.e2eContract.ordinaryScript,
    ]);
    expect(selection.lanes).toEqual([]);
  });
  test('a Basis pane manifest change names its readers instead of reaching related discovery (#3860)', () => {
    // Vitest's default forceRerunTriggers match any package.json, so a
    // manifest handed to related discovery selects all ~3,700 suites on a
    // hosted checkout and overruns the fast-checks shard budget.
    const selection = selectChangedVerification([
      'packages/basis-pane/package.json',
    ]);
    expect(selection.relatedPaths).toEqual([]);
    expect(selection.tests.map(({ path }) => path)).toEqual([
      'packages/basis-pane/src/__tests__/task-basis-collection-boundary.test.ts',
      'scripts/__tests__/basis-mcp-apps.test.ts',
    ]);
  });
  test('a root package.json change escalates and still names its readers (#2176)', () => {
    // Before, its ordinary doc-example edge cancelled the escalation, so a
    // package.json-only change completed on one documentation suite.
    const selection = selectChangedVerification(['package.json']);
    expect(selection.escalated).toBe(true);
    expect(selection.lanes.map(({ id }) => id)).toEqual([
      'ci-fast',
      'test-full',
    ]);
    expect(selection.tests.map(({ path }) => path)).toEqual(
      expect.arrayContaining([
        'scripts/__tests__/public-doc-contract-examples.test.ts',
        'scripts/__tests__/basis-mcp-apps.test.ts',
      ]),
    );
  });
  test('fails closed for risky selection', () => {
    for (const paths of [
      [scenarios.escalations.rootConfig],
      [scenarios.escalations.vitestConfig],
      [scenarios.escalations.viteConfig],
      [scenarios.escalations.biomeConfig],
      [scenarios.escalations.tsconfig],
      [scenarios.escalations.selector],
      [scenarios.escalations.highFanout],
      [scenarios.escalations.unknown],
      [],
    ])
      expect(selectChangedVerification(paths).lanes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: expect.any(String) }),
        ]),
      );
  });
  test('uses focused tests for an explicitly mapped high-fanout Pane contract', () => {
    const selection = selectChangedVerification([
      'packages/contracts/src/workspace-pane.ts',
    ]);
    expect(selection.escalated).toBe(false);
    expect(selection.lanes).toEqual([]);
    expect(selection.tests.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([
        'packages/contracts/src/__tests__/workspace-pane.test.ts',
        'packages/sdk/src/__tests__/workspacePaneConformance.test.ts',
        'packages/sdk/src/__tests__/browser-entry-bundles.test.ts',
      ]),
    );
  });
  // http.ts is pinned in full, with the same #2301 checks, by 'the SDK
  // transport edge names exactly its own-behaviour suites' below.
  test.each([
    'packages/sdk/src/client/bounded-response.ts',
    'packages/sdk/src/client/client-origin.ts',
  ])(
    'selects the SDK transport suites for %s instead of its import graph (#2301)',
    (path) => {
      const selection = selectChangedVerification([path]);
      // Nearly the whole UI imports the transport; its graph must not reach
      // the fast lane, where 9,035 tests overran the hosted budget.
      expect(selection.relatedPaths).not.toContain(path);
      expect(selection.tests.map((entry) => entry.path)).toEqual(
        expect.arrayContaining([
          'packages/sdk/src/__tests__/fetch-sse.test.ts',
          'packages/sdk/src/__tests__/authenticated-client-transport.test.ts',
          'packages/sdk/src/__tests__/client-entry-portability.test.ts',
          'src-ui/src/contexts/__tests__/ApiBaseContext.native-transport-order.test.tsx',
        ]),
      );
      // No lane: a lane would switch the WHOLE diff to deferred execution.
      expect(selection.lanes).toEqual([]);
    },
  );
  test('a transport change still EXECUTES the related suites of the files changed with it (#2301)', async () => {
    const discovered: string[][] = [];
    const run = reportedRun();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [
          'packages/sdk/src/client/http.ts',
          'src-ui/src/hooks/useServerEvents.ts',
        ],
      }),
      discoverRelatedFiles: async (_root: string, relatedPaths: string[]) => {
        discovered.push([...relatedPaths]);
        return [
          'src-ui/src/hooks/orchestration/__tests__/ensureOrchestrationEventStream.test.ts',
        ];
      },
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    // The co-changed file's graph is discovered; the transport's is not.
    expect(discovered).toEqual([['src-ui/src/hooks/useServerEvents.ts']]);
    // Both reached the runner: the transport's own suites AND the related
    // suite discovered for the co-changed file.
    const runArgs = run.mock.calls.flatMap(([, args]) => args as string[]);
    expect(runArgs).toEqual(
      expect.arrayContaining([
        './packages/sdk/src/__tests__/fetch-sse.test.ts',
        './src-ui/src/hooks/orchestration/__tests__/ensureOrchestrationEventStream.test.ts',
      ]),
    );
    // Nothing was deferred, so the result can complete rather than read
    // provisional on a selection that dropped the rest of the diff.
    expect(result.receipt.terminal.status).toBe('completed');
  });
  test('related discovery receives the merge base for SDK barrel refinement (#2707)', async () => {
    const discovered: Array<{ paths: string[]; base: unknown }> = [];
    await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun(),
      changedPathsFn: () => ({
        mergeBase: 'merge-base-sha',
        paths: ['packages/sdk/src/client/scheduler.ts'],
      }),
      discoverRelatedFiles: async (
        _root: string,
        relatedPaths: string[],
        options?: { base?: string },
      ) => {
        discovered.push({ paths: [...relatedPaths], base: options?.base });
        return ['packages/sdk/src/__tests__/scheduler.test.ts'];
      },
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    // The merge base, not the `--base` ref: refinement reads the module as
    // it was where this diff starts.
    expect(discovered).toEqual([
      {
        paths: ['packages/sdk/src/client/scheduler.ts'],
        base: 'merge-base-sha',
      },
    ]);
  });
  test.each([
    [
      'a pattern it cannot match',
      {
        pattern: 'packages/sdk/src/client/**',
        except: ['packages/sdk/src/clients/http.ts'],
        related: true,
      },
      'impact edge exception outside its pattern: packages/sdk/src/client/** except packages/sdk/src/clients/http.ts',
    ],
    [
      'a wildcard entry',
      {
        pattern: 'packages/sdk/src/client/**',
        except: ['packages/sdk/src/client/*.ts'],
        related: true,
      },
      'impact edge exception must be an exact path: packages/sdk/src/client/** except packages/sdk/src/client/*.ts',
    ],
    [
      'an excepted path no other edge owns',
      {
        pattern: 'packages/cli/src/**',
        except: ['packages/cli/src/unowned-module.ts'],
        related: true,
      },
      'impact edge exception has no explicit owner: packages/cli/src/** except packages/cli/src/unowned-module.ts',
    ],
    [
      'a supplemental edge',
      {
        pattern: 'packages/sdk/src/client/**',
        except: ['packages/sdk/src/client/http.ts'],
        supplemental: true,
        tests: ['x.test.ts'],
      },
      'supplemental impact edge may not declare exceptions: packages/sdk/src/client/**',
    ],
  ])(
    'an impact-edge exception on %s is a validation error',
    (_name, edge, message) => {
      expect(
        validateTestImpactManifest([
          ...TEST_IMPACT_MANIFEST,
          { ...edge, reason: 'exception guard' },
        ]),
      ).toContain(message);
    },
  );
  test.each([
    ['conditional', { whenAll: ['packages/sdk/src/queries.ts'] }],
    ['related', { related: true }],
    ['lane-carrying', { lanes: ['test-full'] }],
  ])('a %s owner does not own an excepted path', (_name, shape) => {
    // Each shape lets the excepted path fall back to (or re-add) the graph,
    // or defer the whole diff, so none may stand in for an explicit owner.
    const withoutOwner = TEST_IMPACT_MANIFEST.filter(
      (edge) => edge.pattern !== 'packages/sdk/src/client/http.ts',
    );
    expect(
      validateTestImpactManifest([
        ...withoutOwner,
        {
          pattern: 'packages/sdk/src/client/http.ts',
          tests: ['packages/sdk/src/__tests__/fetch-sse.test.ts'],
          ...shape,
          reason: 'owner-shape guard',
        },
      ]),
    ).toContain(
      'impact edge exception has no explicit owner: packages/sdk/src/client/** except packages/sdk/src/client/http.ts',
    );
  });
  test.each([
    [
      'packages/sdk/src/client/api-error-message.ts',
      [
        'packages/sdk/src/__tests__/api-error-message.test.ts',
        'packages/sdk/src/__tests__/client-entry-portability.test.ts',
        'packages/sdk/src/__tests__/client-fetchers-failure-paths.test.ts',
      ],
    ],
    [
      'packages/sdk/src/client/chatHttpError.ts',
      [
        'packages/sdk/src/__tests__/chatRuntimeStream.test.ts',
        'packages/sdk/src/__tests__/client-entry-portability.test.ts',
        'packages/sdk/src/__tests__/client-execution.test.ts',
        'src-ui/src/hooks/orchestration/__tests__/queueDrain.test.ts',
      ],
    ],
    [
      'packages/sdk/src/client/index.ts',
      ['packages/sdk/src/__tests__/client-entry-portability.test.ts'],
    ],
  ])(
    'a broad-graph SDK module (%s) selects its own suites, not its import graph (#2326)',
    (path, suites) => {
      // Each of these reaches 626–744 test files through the import graph,
      // which overruns the fast lane; consumers run in the merge-queue full
      // regression instead. No lane: a lane would defer the whole diff.
      const selection = selectChangedVerification([path]);
      expect(selection.relatedPaths).not.toContain(path);
      expect(selection.tests.map((entry) => entry.path).sort()).toEqual(
        [...suites].sort(),
      );
      expect(selection.lanes).toEqual([]);
    },
  );
  test.each([
    [
      'src-server/services/orchestration/event-store.ts',
      [
        'src-server/routes/orchestration/__tests__/attachments.routes.test.ts',
        'src-server/runtime/routes/__tests__/runtime-routes-device-session-chat-principal.test.ts',
        'src-server/services/orchestration/__tests__/event-store-append-statements.test.ts',
        'src-server/services/orchestration/__tests__/event-store-corruption-watch.test.ts',
        'src-server/services/orchestration/__tests__/event-store-quarantine.test.ts',
        'src-server/services/orchestration/__tests__/event-store-tool-images.test.ts',
        'src-server/services/orchestration/__tests__/event-store-turn-attachments.test.ts',
        'src-server/services/orchestration/__tests__/event-store.test.ts',
        'src-server/services/orchestration/__tests__/isolated-transcript-search.test.ts',
        'src-server/services/orchestration/__tests__/session-event-reads.test.ts',
        'src-server/services/orchestration/__tests__/session-work-item-event-store.test.ts',
        'src-server/services/orchestration/__tests__/revision-evidence-persistence.test.ts',
        'src-server/services/orchestration/__tests__/credential-application-ledger.test.ts',
        'src-server/services/orchestration/__tests__/recovery-ledger.test.ts',
      ],
    ],
    [
      'src-server/services/orchestration/transcript-search-queries.ts',
      [
        'src-server/services/orchestration/__tests__/event-store.test.ts',
        'src-server/services/orchestration/__tests__/isolated-transcript-search.test.ts',
        'src-server/services/orchestration/__tests__/session-transcript-reads-usage.test.ts',
      ],
    ],
  ])(
    'the orchestration store module (%s) selects exactly its own suites, not its import graph (#2610)',
    (path, suites) => {
      // ~160 related test files overran the fast lane with zero failures;
      // consumers run in the merge-queue full regression. Pinned in full so
      // trimming a suite is a visible change, and no lane: a lane would
      // defer the whole diff.
      const selection = selectChangedVerification([path]);
      expect(selection.relatedPaths).not.toContain(path);
      expect(selection.tests.map((entry) => entry.path).sort()).toEqual(
        [...suites].sort(),
      );
      expect(selection.lanes).toEqual([]);
    },
  );
  test('the SDK transport edge names exactly its own-behaviour suites', () => {
    const selection = selectChangedVerification([
      'packages/sdk/src/client/http.ts',
    ]);
    // #2301: its import graph must not reach the fast lane, and no lane may
    // switch the whole diff to deferred execution.
    expect(selection.relatedPaths).not.toContain(
      'packages/sdk/src/client/http.ts',
    );
    expect(selection.lanes).toEqual([]);
    // Pinned in full: trimming a suite from the list is a coverage loss that
    // a sampled arrayContaining would not notice.
    expect(selection.tests.map((entry) => entry.path).sort()).toEqual([
      'packages/sdk/src/__tests__/authenticated-client-transport.test.ts',
      'packages/sdk/src/__tests__/client-entry-portability.test.ts',
      'packages/sdk/src/__tests__/client-fetchers-failure-paths.test.ts',
      'packages/sdk/src/__tests__/client-origin.test.ts',
      'packages/sdk/src/__tests__/client-request-timeout.test.ts',
      'packages/sdk/src/__tests__/fetch-sse.test.ts',
      'packages/sdk/src/__tests__/request-inspection.test.ts',
      'packages/sdk/src/__tests__/scoped-request-authority.test.ts',
      'packages/sdk/src/__tests__/scoped-request-invocation-boundaries.test.tsx',
      'src-ui/src/__tests__/useServerEvents-authority-stability.test.tsx',
      'src-ui/src/contexts/__tests__/ApiBaseContext.credential-wake.test.tsx',
      'src-ui/src/contexts/__tests__/ApiBaseContext.native-transport-order.test.tsx',
    ]);
  });
  test('selects portable client source scans and accepted-turn CLI consumers', () => {
    // bounded-response.ts / client-origin.ts / http.ts are the transport:
    // see the SDK transport test above.
    for (const path of [
      'packages/sdk/src/client/projects.ts',
      'packages/sdk/src/client/future-client.ts',
    ]) {
      expect(
        selectChangedVerification([path]).tests.map((entry) => entry.path),
      ).toContain(
        'packages/sdk/src/__tests__/client-entry-portability.test.ts',
      );
      expect(selectChangedVerification([path]).relatedPaths).toContain(path);
    }
    expect(
      selectChangedVerification([
        'packages/cli/src/commands/session-client.ts',
      ]).tests.map((entry) => entry.path),
    ).toEqual(
      expect.arrayContaining([
        'packages/cli/src/__tests__/core.test.ts',
        'packages/cli/src/__tests__/core-http.test.ts',
      ]),
    );
    expect(
      selectChangedVerification(['packages/cli/src/commands/session-client.ts'])
        .relatedPaths,
    ).toContain('packages/cli/src/commands/session-client.ts');
  });
  test('selects the capability-matrix suites instead of its import graph (#2458)', () => {
    const path = 'packages/contracts/src/engine-capability-matrix.ts';
    const selection = selectChangedVerification([path]);
    // contracts/agent.ts, config.ts and tool.ts import the matrix, so its
    // graph is most of the corpus and overran the hosted fast-lane budget.
    expect(selection.relatedPaths).not.toContain(path);
    expect(selection.tests.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([
        'packages/contracts/src/__tests__/engine-capability-matrix.test.ts',
        'src-server/providers/__tests__/child-work-conformance.test.ts',
        'src-server/services/orchestration/__tests__/attached-session-adoption.test.ts',
        'src-server/services/orchestration/__tests__/orchestration-service.test.ts',
      ]),
    );
    expect(selection.lanes).toEqual([]);
  });
  test.each([
    [
      'src-server/services/orchestration/attached-session-adoption.ts',
      'src-server/services/orchestration/__tests__/orchestration-service.test.ts',
    ],
    [
      'src-server/runtime/frameworks/strands-message-sync.ts',
      'scripts/__tests__/proof-repo-guardrails-fail-closed.test.ts',
    ],
    [
      'src-ui/src/index.css',
      'src-ui/src/__tests__/ChatDockActiveIdentity.overflow.test.tsx',
    ],
  ])(
    'supplements graph coverage for the explicit check of %s',
    (path, testPath) => {
      const selection = selectChangedVerification([path]);
      expect(selection.tests.map((entry) => entry.path)).toContain(testPath);
      expect(selection.relatedPaths).toContain(path);
    },
  );
  test('keeps the guardrail proof runner explicit-only: nothing imports it, so an empty discovery must never be requested', () => {
    const path = 'scripts/proof-repo-guardrails.mjs';
    const selection = selectChangedVerification([path]);
    expect(selection.tests.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([
        'scripts/__tests__/proof-repo-guardrails-fail-closed.test.ts',
        'scripts/__tests__/repo-guardrail-source.test.ts',
      ]),
    );
    expect(selection.relatedPaths).not.toContain(path);
  });
  test('uses focused tests for the project-bound file preview contract', () => {
    const selection = selectChangedVerification([
      'packages/contracts/src/workspace-file-preview.ts',
    ]);
    expect(selection.escalated).toBe(false);
    expect(selection.lanes).toEqual([]);
    expect(selection.tests.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([
        'packages/contracts/src/__tests__/workspace-file-preview.test.ts',
        'packages/sdk/src/__tests__/workspace-file-preview-query.integration.test.tsx',
        'packages/sdk/src/__tests__/browser-entry-bundles.test.ts',
      ]),
    );
  });
  test('pairs the project file-preview pairing declaration with its leaf-scope guard', () => {
    const selection = selectChangedVerification([
      'src-server/security/pairing-route-scopes.ts',
    ]);
    expect(selection.escalated).toBe(false);
    expect(selection.lanes).toEqual([]);
    expect(selection.tests.map((entry) => entry.path)).toContain(
      'src-server/security/__tests__/pairing-route-scopes.test.ts',
    );
  });
  test('bounds the Tailscale public-ingress resolver to its parser and device-pairing route contracts', () => {
    const selection = selectChangedVerification([
      'src-server/services/tailscale/public-ingress-origin.ts',
    ]);
    expect(selection).toMatchObject({ escalated: false, lanes: [] });
    expect(selection.relatedPaths).toEqual([]);
    expect(selection.tests.map((entry) => entry.path)).toEqual([
      'src-server/runtime/__tests__/device-pairing-routes.test.ts',
      'src-server/services/tailscale/__tests__/public-ingress-origin.test.ts',
    ]);
  });
  test('bounds the acknowledgement repair to the SDK barrel and pairing guards', async () => {
    const paths = [
      'packages/sdk/src/index.ts',
      'packages/sdk/src/queries.ts',
      'src-server/security/__tests__/pairing-route-scopes.test.ts',
      'src-server/security/pairing-route-scopes.ts',
    ];
    const selection = selectChangedVerification(paths);
    expect(selection).toMatchObject({ escalated: false, lanes: [] });
    expect(selection.relatedPaths).toEqual([]);
    expect(selection.tests.map(({ path }) => path)).toEqual([
      'packages/sdk/src/__tests__/publicBarrel.test.ts',
      // #3149: every src-server/security change also runs the production
      // HTTP security composition suite.
      'src-server/routes/system/__tests__/authority-observation.routes.test.ts',
      'src-server/security/__tests__/pairing-route-scopes.test.ts',
    ]);

    const run = reportedRun();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({ mergeBase: 'base-sha', paths }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(result.diagnostic).toBe(true);
    expect(result.completion).toBe(false);
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0][1]).toEqual(
      expect.arrayContaining([
        'run',
        './packages/sdk/src/__tests__/publicBarrel.test.ts',
        './src-server/security/__tests__/pairing-route-scopes.test.ts',
      ]),
    );
  });
  test('keeps an isolated SDK root-barrel change on conservative related selection', () => {
    const selection = selectChangedVerification(['packages/sdk/src/index.ts']);
    expect(selection.tests).toEqual([]);
    expect(selection.lanes).toEqual([]);
    expect(selection.relatedPaths).toEqual(['packages/sdk/src/index.ts']);
  });
  test('selects the browser bundle guard for both portable Pane entrypoints', () => {
    for (const path of [
      'packages/contracts/src/workspace-pane.ts',
      'packages/sdk/src/workspace-pane.ts',
    ]) {
      const selection = selectChangedVerification([path]);
      expect(selection.tests.map((entry) => entry.path)).toContain(
        'packages/sdk/src/__tests__/browser-entry-bundles.test.ts',
      );
    }
  });
  test('still escalates an unmapped high-fanout contract path', () => {
    const selection = selectChangedVerification([
      'packages/contracts/src/new-unmapped-contract.ts',
    ]);
    expect(selection.escalated).toBe(true);
    expect(selection.tests).toEqual([]);
    expect(selection.lanes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'ci-fast' })]),
    );
  });
  test('does not match a specific dynamic seam by prefix', () => {
    const path = `${scenarios.sourceEdges.dynamicScript}.bak`;
    const selection = selectChangedVerification([path]);
    expect(selection.relatedPaths).toEqual([path]);
    expect(selection.tests.map(({ path }) => path)).toEqual(
      [...DOCS_FRAMEWORK_TESTS].sort(),
    );
  });
  test('routes non-code fixture files to a bounded lane instead of related', () => {
    const selection = selectChangedVerification([
      scenarios.sourceEdges.fixtureReadme,
    ]);
    expect(selection.relatedPaths).toEqual([]);
    expect(selection.lanes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'prepush' })]),
    );
  });
  test('accumulates stable reasons independently of changed-path order', () => {
    const paths = [
      scenarios.sourceEdges.dynamicScript,
      scenarios.deferredEdges.docs,
    ];
    expect(selectChangedVerification(paths)).toEqual(
      selectChangedVerification([...paths].reverse()),
    );
  });
  test('retains every sorted reason for a shared named lane', () => {
    const selection = selectChangedVerification([
      'src-desktop/z-last.rs',
      'src-desktop/a-first.rs',
    ]);
    expect(selection.lanes).toEqual([
      {
        id: 'verify-local',
        reasons: [
          'native boundary: src-desktop/a-first.rs',
          'native boundary: src-desktop/z-last.rs',
        ],
      },
    ]);
  });
  test('captures committed, staged, unstaged, deleted, renamed, and untracked paths', () => {
    const responses = new Map([
      ['merge-base origin/main HEAD', 'base-sha\n'],
      [
        'diff --name-status -z base-sha..HEAD',
        `D\0${scenarios.gitChanges.deleted}\0`,
      ],
      [
        'diff --cached --name-status -z',
        `M\0${scenarios.gitChanges.staged}\0R100\0${scenarios.gitChanges.renamedFrom}\0${scenarios.gitChanges.renamedTo}\0`,
      ],
      ['diff --name-status -z', ''],
      [
        'ls-files --others --exclude-standard -z',
        `${scenarios.gitChanges.untracked}\0`,
      ],
    ]);
    const result = changedPaths({
      root: '/repo',
      base: 'origin/main',
      gitCommand: (_root, args) => responses.get(args.join(' ')) ?? '',
    });
    expect(result).toEqual({
      mergeBase: 'base-sha',
      paths: [
        scenarios.gitChanges.deleted,
        scenarios.gitChanges.renamedFrom,
        scenarios.gitChanges.renamedTo,
        scenarios.gitChanges.staged,
        scenarios.gitChanges.untracked,
      ].sort(),
    });
  });
  test('runs related source selection without broad surface globs', async () => {
    const run = reportedRun();
    const writeReceipt = vi.fn();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt,
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1][1]).toEqual(
      expect.arrayContaining([
        'run',
        '--maxWorkers=4',
        './src-server/routes/chat/__tests__/chat-context.test.ts',
      ]),
    );
    expect(result.executed.map((entry) => entry.kind)).toEqual(['related']);
    expect(run.mock.calls.flatMap(([, args]) => args)).not.toEqual(
      expect.arrayContaining([
        'test-full',
        'src-server/**/*.{test,spec}.{ts,tsx}',
      ]),
    );
    expect(result.receipt.terminal).toMatchObject({
      status: 'completed',
      passed: true,
    });
    expect(result.receipt.counts).toMatchObject({
      executed: 3,
      passed: 3,
      failed: 0,
      infrastructureErrors: 0,
    });
    // Breadcrumb before cleanup, then selection, the bound diagnostic, and
    // the receipt last.
    expect(writeReceipt.mock.calls.map(([path]) => path)).toEqual([
      '.kontourai/test-impact/changed-diagnostics.json',
      '.kontourai/test-impact/changed-selection.json',
      '.kontourai/test-impact/changed-diagnostics.json',
      '.kontourai/test-impact/changed-verification.json',
    ]);
    expect(result.receipt.artifacts.map(({ path }) => path)).toEqual([
      '.kontourai/test-impact/changed-selection.json',
      '.kontourai/test-impact/changed-diagnostics.json',
    ]);
  });
  test('deduplicates related and explicit files into canonical mixed resource groups', async () => {
    const ordinary = 'src-server/routes/chat/__tests__/chat-context.test.ts';
    const heavy = 'scripts/__tests__/changed-verification.test.ts';
    const exclusive =
      'src-server/routes/environments/__tests__/remote-home-transfer-decision.test.ts';
    const planned = await planChangedVitestExecutions(
      process.cwd(),
      {
        relatedPaths: ['src-server/services/orchestration/event-store.ts'],
        tests: [
          { path: heavy, reasons: ['explicit heavy'] },
          { path: exclusive, reasons: ['explicit duplicate'] },
        ],
        lanes: [],
      },
      {
        discoverRelated: () => [ordinary, exclusive],
      },
    );
    expect(planned.map(({ resourceGroup }) => resourceGroup)).toEqual([
      'ordinary',
      'process-heavy',
      'process-exclusive',
    ]);
    expect(planned[0]?.command).toEqual(
      expect.arrayContaining(['--maxWorkers=4', `./${ordinary}`]),
    );
    expect(planned[1]?.command).toEqual(
      expect.arrayContaining(['--maxWorkers=2', `./${heavy}`]),
    );
    expect(planned[2]?.command).toEqual(
      expect.arrayContaining([
        '--maxWorkers=1',
        '--no-file-parallelism',
        `./${exclusive}`,
      ]),
    );
    expect(
      planned
        .flatMap(({ command }) => command)
        .filter((arg) => arg === `./${exclusive}`),
    ).toHaveLength(1);
  });
  test('rejects a mixed existing and missing selection before planning any group', async () => {
    await expect(
      planChangedVitestExecutions(process.cwd(), {
        relatedPaths: [],
        tests: [
          {
            path: 'src-server/routes/chat/__tests__/chat-context.test.ts',
            reasons: ['existing'],
          },
          { path: 'src-server/missing.test.ts', reasons: ['missing'] },
        ],
        lanes: [],
      }),
    ).rejects.toThrow('test is missing: src-server/missing.test.ts');
  });
  test('rejects outside-workspace and symlink-selected test paths', () => {
    expect(() =>
      validateSelectedTestFiles(process.cwd(), ['../outside.test.ts']),
    ).toThrow('unsafe test path');

    const temporary = mkdtempSync(join(tmpdir(), 'station-selected-test-'));
    const root = join(temporary, 'root');
    const outside = join(temporary, 'outside.test.ts');
    mkdirSync(root);
    writeFileSync(outside, 'export {}\n');
    symlinkSync(outside, join(root, 'linked.test.ts'));
    try {
      expect(() => validateSelectedTestFiles(root, ['linked.test.ts'])).toThrow(
        'not a direct workspace file',
      );
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });
  test('records empty related discovery as an empty selection, not an infrastructure failure', async () => {
    // #1757: discovery that ran and matched nothing is a selection decision.
    // The child that produced the empty answer is the discovery process
    // itself, so `run` is called exactly once and no Vitest child follows.
    const run = vi.fn(async () => ({
      status: 0,
      signal: null,
      stdout: '[]',
      stderr: '',
      launch: { attempted: true, started: true },
      cleanup: { status: 'passed', survivingOwnedChildren: 0 },
    }));
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(result.executed).toEqual([]);
    expect(result.preparation).toBeUndefined();
    expect(result.receipt.counts).toMatchObject({
      executed: 0,
      infrastructureErrors: 0,
    });
    expect(result.receipt.terminal.status).toBe('provisional');
    expect(result.receipt.terminal.passed).toBe(false);
    // Exit 3 must name the next lane (docs/guides/testing.md) and the
    // test-changed lane declares that empty selections escalate to named
    // deferred lanes (scripts/verification-lanes.mjs).
    expect(result.selection.lanes).toEqual([
      {
        id: 'test-full',
        reasons: [
          `no related suites for ${scenarios.sourceEdges.server}; declare a boundary in scripts/test-impact-manifest.mjs if a test reads this file`,
        ],
      },
    ]);
    expect(result.selection.escalated).toBe(true);
    expect(result.nextCommands.map(({ id }) => id)).toEqual(['test-full']);
    // Pinned to the constant run-ci-fast reads, and to its literal value:
    // the whole point of this status is that ci:fast passes over it.
    expect(SELECTOR_DEFERRED_EXIT_CODE).toBe(3);
    expect(result.exitCode).toBe(SELECTOR_DEFERRED_EXIT_CODE);
    expect(result.emptyRelatedSelection).toMatchObject({
      relatedPaths: [scenarios.sourceEdges.server],
      remedy:
        'declare a boundary in scripts/test-impact-manifest.mjs if a test reads this file',
    });
    const summary = renderChangedVerificationSummary(result);
    expect(summary).toContain('[test:changed] lanes: test-full');
    expect(summary).toContain(
      `[test:changed] no related suites for: ${scenarios.sourceEdges.server}`,
    );
    expect(summary).toContain(
      '[test:changed] remedy: declare a boundary in scripts/test-impact-manifest.mjs if a test reads this file',
    );
  });
  function emptyDiscoveryRun() {
    // Discovery answers `[]`; every Vitest child passes. So the only thing
    // that can make the result provisional is the empty-discovery decision.
    return vi.fn(async (_command: string, args: string[]) => {
      const ok = {
        status: 0,
        signal: null,
        stderr: '',
        launch: { attempted: true, started: true },
        cleanup: { status: 'passed', survivingOwnedChildren: 0 },
      };
      if (args.includes('--eval')) return { ...ok, stdout: '[]' };
      const outputFile = args.find((arg) => arg.startsWith('--outputFile='));
      if (outputFile)
        writeFileSync(outputFile.slice('--outputFile='.length), passingReport);
      return { ...ok, stdout: '' };
    });
  }
  function runWithEmptyDiscovery(paths: string[]) {
    return runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: emptyDiscoveryRun(),
      changedPathsFn: () => ({ mergeBase: 'base-sha', paths }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
  }
  const EMPTY_RELATED_REMEDY =
    'declare a boundary in scripts/test-impact-manifest.mjs if a test reads this file';
  // Covered only by a GLOB edge: the src-ui copy ratchet scans every UI file.
  const GLOB_ONLY = 'src-ui/src/views/settings/utils.ts';
  // Named EXACTLY by a derived path-read pin (#1807): the ratchet test reads
  // this baseline file's text. Real discovery finds no importer of it.
  const EXACT_PIN = 'scripts/claim-fixture-baseline.json';
  test('preconditions: one path is covered only by a glob edge, the other by an exact pin', () => {
    const manifest = buildTestImpactManifest({ root: process.cwd() });
    const glob = selectChangedVerification([GLOB_ONLY], manifest);
    expect(glob.relatedPaths).toEqual([GLOB_ONLY]);
    expect(glob.ownedRelatedPaths).toEqual([]);
    expect(glob.tests.map((entry) => entry.path)).toContain(
      'src-ui/src/__tests__/station-vocabulary.test.ts',
    );
    const pin = selectChangedVerification([EXACT_PIN], manifest);
    expect(pin.relatedPaths).toEqual([EXACT_PIN]);
    expect(pin.ownedRelatedPaths).toEqual([EXACT_PIN]);
    expect(pin.tests.map((entry) => entry.path)).toContain(
      'scripts/__tests__/claim-fixture-ratchet.test.ts',
    );
  });
  test('a glob-only test does not satisfy an empty related discovery (#2176)', async () => {
    const result = await runWithEmptyDiscovery([GLOB_ONLY]);
    // The ratchet still runs...
    expect(result.executed.flatMap((execution) => execution.command)).toContain(
      './src-ui/src/__tests__/station-vocabulary.test.ts',
    );
    // ...but the file is an open obligation, exactly as with no glob edge.
    // Before #2176 this was exit 0 and a `completed` receipt.
    expect(result.exitCode).toBe(SELECTOR_DEFERRED_EXIT_CODE);
    expect(result.receipt.terminal.status).toBe('provisional');
    expect(result.selection.lanes).toEqual([
      {
        id: 'test-full',
        reasons: [
          `no related suites for ${GLOB_ONLY}; ${EMPTY_RELATED_REMEDY}`,
        ],
      },
    ]);
    expect(result.emptyRelatedSelection?.relatedPaths).toEqual([GLOB_ONLY]);
  });
  test('ci:fast accepts the diagnostic a post-run escalation leaves behind', async () => {
    // The selection escalates only after Vitest has run and the early
    // diagnostic breadcrumb is on disk. The diagnostic ci:fast attaches must
    // still be the one the receipt digest-binds, or fast-checks turns a green
    // provisional run into infrastructure_error.
    const worktree = makeTempDir('station-changed-binding-');
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: emptyDiscoveryRun(),
      changedPathsFn: () => ({ mergeBase: 'base-sha', paths: [GLOB_ONLY] }),
      collectProvenance: provenance,
      writeReceipt(path: string, contents: string) {
        mkdirSync(dirname(join(worktree, path)), { recursive: true });
        writeFileSync(join(worktree, path), contents);
      },
    });
    // Reached the seam: suites ran, then the selection escalated.
    expect(result.executed.length).toBeGreaterThan(0);
    expect(result.selection.lanes.map(({ id }) => id)).toEqual(['test-full']);
    const attached = attachCiFastDiagnostics(
      { lane: { id: 'ci-fast' }, before: { ...provenance(), worktree } },
      {},
    );
    expect(attached.unavailableAttachments).toBeUndefined();
    expect(attached.attachments).toEqual([
      {
        name: 'changed-test-diagnostics',
        path: join(worktree, '.kontourai/test-impact/changed-diagnostics.json'),
        contentType: 'application/json',
      },
    ]);
    const diagnostic = JSON.parse(
      readFileSync(
        join(worktree, '.kontourai/test-impact/changed-diagnostics.json'),
        'utf8',
      ),
    );
    expect(diagnostic.selection).toMatchObject({
      deferredLanes: ['test-full'],
      escalated: true,
    });
  });
  test('an exact path-read pin covers its file when discovery is empty (#2176)', async () => {
    // A ratchet-baseline bump has no importer by construction; the pin test
    // IS its coverage, so it must not go provisional.
    const result = await runWithEmptyDiscovery([EXACT_PIN]);
    expect(result.executed.flatMap((execution) => execution.command)).toContain(
      './scripts/__tests__/claim-fixture-ratchet.test.ts',
    );
    expect(result.exitCode).toBe(0);
    expect(result.receipt.terminal.status).toBe('completed');
    expect(result.selection.lanes).toEqual([]);
    expect(result.emptyRelatedSelection).toBeUndefined();
  });
  test('an empty discovery for a mixed set escalates only the uncovered path (#2176)', async () => {
    // Discovery is one call for the whole set; when it returns nothing, each
    // path is judged by whether an edge names it exactly.
    const result = await runWithEmptyDiscovery([EXACT_PIN, GLOB_ONLY]);
    expect(result.exitCode).toBe(SELECTOR_DEFERRED_EXIT_CODE);
    expect(result.selection.lanes).toEqual([
      {
        id: 'test-full',
        reasons: [
          `no related suites for ${GLOB_ONLY}; ${EMPTY_RELATED_REMEDY}`,
        ],
      },
    ]);
    expect(result.emptyRelatedSelection?.relatedPaths).toEqual([GLOB_ONLY]);
    expect(result.executed.flatMap((execution) => execution.command)).toEqual(
      expect.arrayContaining([
        './scripts/__tests__/claim-fixture-ratchet.test.ts',
        './src-ui/src/__tests__/station-vocabulary.test.ts',
      ]),
    );
  });
  test('an empty related discovery still escalates a path with no supplemental test', async () => {
    const path = 'src-server/routes/chat/chat.ts';
    const result = await runWithEmptyDiscovery([path]);
    expect(result.exitCode).toBe(SELECTOR_DEFERRED_EXIT_CODE);
    expect(result.selection.lanes.map(({ id }) => id)).toEqual(['test-full']);
  });
  test('a path whose own edge names tests is covered by them when its discovery is empty', async () => {
    // The other direction: a spawned-not-imported script has no importer by
    // construction, and its own edge's test IS its coverage. Escalating it
    // would make every such script change provisional.
    const path = 'scripts/build-desktop.mjs';
    expect(selectChangedVerification([path]).ownedRelatedPaths).toEqual([path]);
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: emptyDiscoveryRun(),
      changedPathsFn: () => ({ mergeBase: 'base-sha', paths: [path] }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(result.exitCode).toBe(0);
    expect(result.receipt.terminal.status).toBe('completed');
    expect(result.selection.lanes).toEqual([]);
    expect(result.emptyRelatedSelection).toBeUndefined();
  });
  test('keeps discovery output it could not have produced an infrastructure failure', async () => {
    // The fail-closed half of #1757: an empty array is an answer, but output
    // that is not an array of usable paths means discovery could not run.
    for (const stdout of ['null', '{}', '["ok.test.ts", ""]', 'not-json']) {
      const result = await runChangedVerification(['--base=origin/main'], {
        root: process.cwd(),
        run: async () => ({
          status: 0,
          signal: null,
          stdout,
          stderr: '',
          launch: { attempted: true, started: true },
          cleanup: { status: 'passed', survivingOwnedChildren: 0 },
        }),
        changedPathsFn: () => ({
          mergeBase: 'base-sha',
          paths: [scenarios.sourceEdges.server],
        }),
        collectProvenance: provenance,
        writeReceipt: vi.fn(),
      });
      expect(result.emptyRelatedSelection).toBeUndefined();
      expect(result.preparation).toMatchObject({
        phase: 'related-discovery',
        infrastructureError: true,
      });
      expect(result.receipt.terminal.status).toBe('infrastructure_error');
      expect(result.exitCode).toBe(1);
    }
  });
  test('redacts and bounds retained preparation failures with explicit truncation', async () => {
    const writeReceipt = vi.fn();
    const secret = 'fixture-preparation-secret';
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: vi.fn(),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      discoverRelatedFiles: async () => {
        throw new Error(
          `Authorization: Bearer ${secret}\n${'detail '.repeat(2_000)}`,
        );
      },
      collectProvenance: provenance,
      writeReceipt,
    });
    expect(result.preparation).toMatchObject({
      errorTruncated: true,
      infrastructureError: true,
    });
    expect(Buffer.byteLength(result.preparation.error)).toBeLessThanOrEqual(
      2 * 1024,
    );
    expect(result.preparation.error).toContain('[REDACTED]');
    expect(JSON.stringify(result)).not.toContain(secret);
    const diagnostics = writeReceipt.mock.calls
      .filter(
        ([path]) => path === '.kontourai/test-impact/changed-diagnostics.json',
      )
      .map(([, contents]) => contents);
    expect(diagnostics).not.toHaveLength(0);
    expect(diagnostics.every((contents) => !contents.includes(secret))).toBe(
      true,
    );
  });
  test.each([
    [{ status: 0, stdout: 'not-json' }, 'malformed JSON'],
    [{ status: 0, stdout: 'null' }, 'no valid test files'],
    [{ status: 0, stdout: '[""]' }, 'no valid test files'],
    [{ status: 1, stderr: 'discovery failed' }, 'discovery failed'],
  ])('fails closed on malformed related discovery: %s', (result, message) => {
    expect(() => parseRelatedTestDiscovery(result)).toThrow(message);
  });
  test('routes every spawned-not-imported script to a test that references it', () => {
    // Derived, not asserted: each edge must name a test file that exists and
    // actually references the script, and the selector must reach it. An edge
    // naming a test that never mentions the script would be a coverage claim
    // nothing computes.
    //
    // What this does NOT prove is that the reference is an execution or a
    // source read rather than a command-text pin. A call-argument scan cannot
    // decide it: most of these thirteen tests build the path through a const or
    // a join() before spawning it, and one splits it across join arguments,
    // so the literal never appears inside a spawn call. That judgement stays
    // with the reviewer of the edge; the pin-only candidates were rejected by
    // hand and the docblock on SPAWNED_SCRIPT_EDGES records the rule.
    expect(SPAWNED_SCRIPT_EDGES.length).toBe(13);
    for (const edge of SPAWNED_SCRIPT_EDGES) {
      expect(existsSync(edge.pattern), edge.pattern).toBe(true);
      expect(edge.related, edge.pattern).toBe(true);
      const scriptName = edge.pattern.slice('scripts/'.length);
      for (const testPath of edge.tests) {
        expect(existsSync(testPath), testPath).toBe(true);
        expect(readFileSync(testPath, 'utf8'), testPath).toContain(scriptName);
      }
      const selection = selectChangedVerification([edge.pattern]);
      expect(
        selection.tests.map(({ path }) => path),
        edge.pattern,
      ).toEqual([...new Set([...edge.tests, ...DOCS_FRAMEWORK_TESTS])].sort());
      // The explicit tests supplement the import graph rather than replacing
      // it, so a future importing test still selects.
      expect(selection.relatedPaths, edge.pattern).toEqual([edge.pattern]);
    }
  });
  test.each([
    { files: [], globalTriggeredPaths: ['foreign.ts'] },
    { files: [], globalTriggeredPaths: null },
    { files: {}, globalTriggeredPaths: [] },
    {
      files: [],
      globalTriggeredPaths: [
        join(process.cwd(), 'scripts/run-changed-verification.mjs'),
        join(process.cwd(), 'scripts/run-changed-verification.mjs'),
      ],
    },
    [],
  ])(
    'refuses malformed hosted global-trigger metadata %j',
    async (metadata) => {
      await expect(
        discoverRelatedTestFiles(
          process.cwd(),
          ['scripts/run-changed-verification.mjs'],
          {
            deferGlobalTriggers: true,
            refine: (_root, paths) => ({ paths, decisions: [] }),
            run: async () => ({
              status: 0,
              stdout: JSON.stringify(metadata),
              stderr: '',
            }),
          },
        ),
      ).rejects.toMatchObject({ phase: 'related-discovery' });
    },
  );

  test('reads an empty related discovery array as an empty selection', () => {
    expect(parseRelatedTestDiscovery({ status: 0, stdout: '[]' })).toEqual([]);
  });
  test('plans nothing when related discovery matches no suite', async () => {
    await expect(
      planChangedVitestExecutions(
        process.cwd(),
        {
          relatedPaths: ['scripts/dependency-advisory-exceptions.json'],
          tests: [],
          lanes: [],
        },
        { discoverRelated: () => [] },
      ),
    ).resolves.toEqual([]);
  });
  test('preserves a failed discovery launch as prelaunch provenance', async () => {
    let failure:
      | (Error & { childStarted?: boolean; phase?: string })
      | undefined;
    try {
      await discoverRelatedTestFiles(
        process.cwd(),
        ['scripts/run-changed-verification.mjs'],
        {
          run: async () => ({
            status: null,
            signal: null,
            stdout: '',
            stderr: '',
            error: new Error('spawn failed'),
            launch: { attempted: true, started: false },
          }),
        },
      );
      throw new Error('expected discovery to fail');
    } catch (error) {
      failure = error as Error & { childStarted?: boolean; phase?: string };
    }
    expect(failure.phase).toBe('related-discovery');
    expect(failure.childStarted).toBe(false);
    expect(failure.message).toContain('spawn failed');
  });
  test('propagates failed discovery cleanup evidence', async () => {
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: async () => ({
        status: null,
        signal: null,
        stdout: '',
        stderr: '',
        error: new Error('discovery tree did not settle'),
        launch: { attempted: true, started: true },
        cleanup: { status: 'failed', survivingOwnedChildren: 1 },
      }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(result.preparation).toMatchObject({
      childStarted: true,
      cleanup: { status: 'failed', survivingOwnedChildren: 1 },
    });
    expect(result.receipt.cleanup).toEqual({
      status: 'failed',
      survivingOwnedChildren: 1,
    });
  });
  test('does not launch an owned command for an already-aborted signal', async () => {
    const controller = new AbortController();
    controller.abort('cancelled before launch');
    const execute = vi.fn();
    const result = await runOwnedChangedCommand(
      process.execPath,
      ['--version'],
      {
        cwd: process.cwd(),
        execute,
        processLabel: 'pre-aborted fixture',
        signal: controller.signal,
      },
    );
    expect(execute).not.toHaveBeenCalled();
    expect(result.launch).toEqual({ attempted: false, started: false });
    expect(result.error?.message).toContain('cancelled before launch');
  });
  test('cancels a ready owned parent and descendant and proves both settle', async () => {
    const temporary = mkdtempSync(join(tmpdir(), 'station-owned-tree-'));
    const readyPath = join(temporary, 'ready.json');
    const controller = new AbortController();
    let identities: { parent: number; descendant: number } | undefined;
    const isAlive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      const pending = runOwnedChangedCommand(
        process.execPath,
        [
          '--eval',
          `const { spawn } = require('node:child_process');
const { renameSync, writeFileSync } = require('node:fs');
const descendant = spawn(process.execPath, ['--eval', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
// Written beside the path and renamed into place, so the test never reads a file that exists but is still empty.
writeFileSync(process.argv[1] + '.partial', JSON.stringify({ parent: process.pid, descendant: descendant.pid }));
renameSync(process.argv[1] + '.partial', process.argv[1]);
setInterval(() => {}, 1000);`,
          readyPath,
        ],
        {
          cwd: process.cwd(),
          processLabel: 'ready descendant fixture',
          signal: controller.signal,
          timeoutMs: 10_000,
        },
      );
      const readyDeadline = Date.now() + 5_000;
      while (!existsSync(readyPath) && Date.now() < readyDeadline)
        await new Promise((resolve) => setTimeout(resolve, 20));
      expect(existsSync(readyPath)).toBe(true);
      identities = JSON.parse(readFileSync(readyPath, 'utf8'));
      expect(isAlive(identities.parent)).toBe(true);
      expect(isAlive(identities.descendant)).toBe(true);

      controller.abort('fixture ready');
      const result = await pending;
      expect(result.launch).toEqual({ attempted: true, started: true });
      expect(result.error?.message).toContain('fixture ready');
      expect(isAlive(identities.parent)).toBe(false);
      expect(isAlive(identities.descendant)).toBe(false);
    } finally {
      controller.abort('test cleanup');
      for (const pid of identities
        ? [identities.descendant, identities.parent]
        : []) {
        if (isAlive(pid)) process.kill(pid, 'SIGKILL');
      }
      rmSync(temporary, { recursive: true, force: true });
    }
  }, 20_000);
  test('aggregates sequential resource reports and fails fast between groups', async () => {
    const passingRun = reportedRun();
    const common = {
      root: process.cwd(),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.dynamicScript],
      }),
      resourcePartition: splitResourceGroups,
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    };
    const passed = await runChangedVerification(['--base=origin/main'], {
      ...common,
      run: passingRun,
    });
    expect(passingRun).toHaveBeenCalledTimes(2);
    expect(passed.receipt.counts).toMatchObject({ executed: 6, passed: 6 });

    const failingRun = reportedRun({ status: 1, report: failingReport });
    const failed = await runChangedVerification(['--base=origin/main'], {
      ...common,
      run: failingRun,
    });
    expect(failingRun).toHaveBeenCalledOnce();
    expect(failed.executed).toHaveLength(1);
    expect(failed.receipt.terminal.status).toBe('failed');
  });
  test('stops between resource groups without recording an unstarted child', async () => {
    const controller = new AbortController();
    const run = reportedRun();
    const writeReceipt = vi.fn();
    run.mockImplementationOnce((_command, args) => {
      const outputFile = args.find((arg) => arg.startsWith('--outputFile='));
      if (outputFile)
        writeFileSync(outputFile.slice('--outputFile='.length), passingReport);
      controller.abort('cancelled between groups');
      return { status: 0 };
    });
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      signal: controller.signal,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.dynamicScript],
      }),
      resourcePartition: splitResourceGroups,
      collectProvenance: provenance,
      writeReceipt,
    });
    expect(run).toHaveBeenCalledOnce();
    expect(result.executed).toHaveLength(1);
    expect(result.preparation).toMatchObject({
      phase: 'resource-execution',
      childStarted: false,
      infrastructureError: true,
    });
    expect(result.receipt).toMatchObject({
      terminal: { status: 'infrastructure_error', passed: false },
      counts: { executed: 3, infrastructureErrors: 1 },
    });
    const diagnostics = writeReceipt.mock.calls
      .filter(
        ([path]) => path === '.kontourai/test-impact/changed-diagnostics.json',
      )
      .map(([, contents]) => JSON.parse(contents));
    expect(diagnostics).not.toHaveLength(0);
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          complete: false,
          preparation: expect.objectContaining({
            phase: 'resource-execution',
            childStarted: false,
          }),
        }),
      ]),
    );
    expect(diagnostics.every((entry) => entry.complete === false)).toBe(true);
  });
  test('records an integer exit and infrastructure error when the explicit Vitest child has no status', async () => {
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({
        status: null,
        report: null,
        result: { signal: 'SIGTERM' },
      }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.dynamicScript],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });

    expect(result.executed).toEqual([
      expect.objectContaining({
        kind: 'explicit',
        exitCode: 1,
        infrastructureError: true,
        error: 'Vitest child terminated by signal SIGTERM',
      }),
    ]);
  });
  test('retains a redacted bounded child infrastructure cause in the diagnostic artifact', async () => {
    const writeReceipt = vi.fn();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({
        status: null,
        report: null,
        result: {
          error: new Error(
            `Authorization: Bearer fixture-child-secret\n${'detail '.repeat(1000)}`,
          ),
        },
      }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.dynamicScript],
      }),
      collectProvenance: provenance,
      writeReceipt,
    });
    expect(result.receipt.terminal.status).toBe('infrastructure_error');
    expect(result.executed[0].error).toContain('[REDACTED]');
    expect(Buffer.byteLength(result.executed[0].error)).toBeLessThanOrEqual(
      2048,
    );
    const diagnostic = writeReceipt.mock.calls.find(
      ([path]) => path === '.kontourai/test-impact/changed-diagnostics.json',
    );
    expect(diagnostic).toBeDefined();
    const artifact = JSON.parse(diagnostic![1]);
    expect(artifact.counts).toMatchObject({
      infrastructureErrors: 1,
      parserErrors: 0,
    });
    expect(artifact.executions[0].error).toBe(result.executed[0].error);
    expect(JSON.stringify(result)).not.toContain('fixture-child-secret');
  });
  test('retains failed cleanup with a conservative nonzero survivor sentinel', async () => {
    const terminate = vi.fn(async () => {});
    const forceTerminate = vi.fn(async () => {});
    const execution = {
      child: { pid: 4242 },
      completion: Promise.resolve({ status: 0, signal: null }),
      completionRequiresCleanup: false,
      isAlive: () => true,
      terminate,
      forceTerminate,
    };
    const run = (command, args, options) =>
      runOwnedChangedCommand(command, args, {
        ...options,
        execute: () => execution,
        waitForSettlement: async () => false,
      });
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.dynamicScript],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(terminate).toHaveBeenCalledOnce();
    expect(forceTerminate).toHaveBeenCalledOnce();
    expect(result.receipt.cleanup).toEqual({
      status: 'failed',
      survivingOwnedChildren: 1,
    });
    expect(result.receipt.terminal).toMatchObject({
      status: 'infrastructure_error',
      passed: false,
    });
  });
  test('persists stable diagnostics before removing the temporary Vitest report', async () => {
    let temporaryReport = '';
    let existedAtStableWrite: boolean | undefined;
    const run = vi.fn((_command, args) => {
      if (args.includes('--eval'))
        return {
          status: 0,
          stdout: JSON.stringify([
            'src-server/routes/chat/__tests__/chat-context.test.ts',
          ]),
        };
      temporaryReport = args
        .find((arg) => arg.startsWith('--outputFile='))
        .slice('--outputFile='.length);
      writeFileSync(temporaryReport, passingReport);
      return { status: 0 };
    });
    await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt(path) {
        // The first diagnostic write is the breadcrumb taken before cleanup;
        // the final rewrite beside the receipt comes after the report is gone.
        if (
          path === '.kontourai/test-impact/changed-diagnostics.json' &&
          existedAtStableWrite === undefined
        )
          existedAtStableWrite = existsSync(temporaryReport);
      },
    });
    expect(existedAtStableWrite).toBe(true);
    expect(existsSync(temporaryReport)).toBe(false);
  });
  test('runs a specific dynamic target without duplicating it through related', async () => {
    const run = reportedRun();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.dynamicScript],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    // One invocation per resource group: the suites that spawn a script
    // importing this module join the named targets (#2922), and every
    // invocation is explicit -- none comes from related discovery.
    expect(run).toHaveBeenCalled();
    expect(run.mock.calls.flatMap((call) => call[1])).toEqual(
      expect.arrayContaining([
        './scripts/__tests__/prepush-tier.test.ts',
        './scripts/__tests__/verification-lanes.test.ts',
      ]),
    );
    expect(result.executed.length).toBe(run.mock.calls.length);
    expect(new Set(result.executed.map((entry) => entry.kind))).toEqual(
      new Set(['explicit']),
    );
  });
  test.each([30, 31])(
    'keeps direct UI importers only when all fit alongside %i explicit suites',
    (explicitCount) => {
      const root = makeTempDir('station-deferred-ui-importers-');
      const component = 'src-ui/src/components/modals/NewChatModal.tsx';
      const directPaths = [
        'src-ui/src/__tests__/NewChatModalEngineChips.test.tsx',
        'src-ui/src/__tests__/NewChatModalWorkspaceHint.test.tsx',
      ];
      const write = (path: string, source: string) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), source);
      };
      write(component, 'export const NewChatModal = () => null;');
      write('src-ui/src/__tests__/NewChatModal.tsx', 'export {};');
      write(
        directPaths[0],
        "import { NewChatModal } from '@/components/modals/NewChatModal';",
      );
      write(
        directPaths[1],
        "const modal = await import('../components/modals/NewChatModal.js');",
      );
      write(
        'src-ui/src/__tests__/DifferentModal.test.tsx',
        "import './NewChatModal'; // This name resolves to a different file.",
      );
      write(
        'config/product-laws.json',
        JSON.stringify(loadProductLawManifest()),
      );
      const git = (args: string[]) =>
        execFileSyncBounded('git', args, { cwd: root, windowsHide: true });
      git(['init', '--quiet']);
      git(['add', '.']);
      git([
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        'commit',
        '--quiet',
        '-m',
        'local selector fixture',
      ]);
      appendFileSync(join(root, component), '\n');
      write('docs-private/notes.bin', 'genuinely unrouted path');
      const explicit = Array.from({ length: explicitCount }, (_, index) => {
        const path = `src-ui/src/__tests__/Explicit-${index}.test.ts`;
        write(path, 'export {};');
        return path;
      });

      const { selection, executionSelection, localUiImporters } =
        prepareChangedSelection('HEAD', { root });
      expect(selection.lanes).toContainEqual(
        expect.objectContaining({ id: 'ci-fast' }),
      );
      expect(executionSelection.relatedPaths).toEqual([]);
      expect(localUiImporters?.tests.map(({ path }) => path)).toEqual(
        directPaths,
      );
      expect(
        directUiComponentImporterTests(root, [
          component.replaceAll('/', '\\'),
        ]).map(({ path }) => path),
      ).toEqual(directPaths);
      const fits = explicitCount === 30;
      expect(localUiImporters?.disposition).toBe(
        fits ? 'selected' : 'cap-exceeded',
      );
      expect(executionSelection.tests.map(({ path }) => path).sort()).toEqual(
        [...explicit, ...(fits ? directPaths : [])].sort(),
      );
    },
  );

  test('keeps broad related-test expansion deferred', async () => {
    const run = vi.fn();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server, scenarios.deferredEdges.e2e],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(run).not.toHaveBeenCalled();
    expect(result.executed).toEqual([]);
    expect(result.exitCode).toBe(3);
    expect(result.nextCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'verify-e2e-full',
          command: 'npm run verify:e2e:full',
        }),
      ]),
    );
    expect(result.receipt.terminal).toMatchObject({
      status: 'provisional',
      passed: false,
    });
  });
  test.each([false, true])(
    'runs known tests beside deferred obligations and propagates failures=%s',
    async (fails) => {
      const run = reportedRun({
        status: fails ? 1 : 0,
        report: fails ? failingReport : passingReport,
      });
      const result = await runChangedVerification(['--base=origin/main'], {
        root: process.cwd(),
        run,
        changedPathsFn: () => ({
          mergeBase: 'base-sha',
          paths: [
            'src-ui/src/components/modals/useNewChatSetupReturn.ts',
            scenarios.deferredEdges.e2e,
          ],
        }),
        collectProvenance: provenance,
        writeReceipt: vi.fn(),
      });
      expect(run).toHaveBeenCalledOnce();
      expect(run.mock.calls[0][1]).toEqual(
        expect.arrayContaining([
          'run',
          './src-ui/src/__tests__/NewChatModalEngineChips.test.tsx',
          './src-ui/src/__tests__/NewChatModalSetupReturn.test.tsx',
        ]),
      );
      expect(result.exitCode).toBe(fails ? 1 : 3);
      expect(result.receipt.terminal).toMatchObject({
        status: fails ? 'failed' : 'provisional',
        passed: false,
      });
      expect(result.nextCommands.length).toBeGreaterThan(0);
    },
  );

  test('explains without execution but never records a pass', async () => {
    const result = await runChangedVerification(
      ['--base=origin/main', '--explain'],
      {
        root: process.cwd(),
        changedPathsFn: () => ({
          mergeBase: 'base-sha',
          paths: [scenarios.sourceEdges.server],
        }),
        collectProvenance: provenance,
        writeReceipt: vi.fn(),
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.receipt.terminal).toMatchObject({
      status: 'provisional',
      passed: false,
    });
  });
  test('derives affected product-law routing from the manifest and names the law ID', async () => {
    const result = await runChangedVerification(
      ['--base=origin/main', '--explain'],
      {
        root: process.cwd(),
        changedPathsFn: () => ({
          mergeBase: 'base-sha',
          paths: ['src-ui/src/hooks/orchestration/queueDrain.ts'],
        }),
        collectProvenance: provenance,
        writeReceipt: vi.fn(),
      },
    );
    expect(result.productLaws).toEqual([
      'station.queue-dispatch.ordered-drain',
    ]);
    // #2887: the law adds its evidence; it does not defer the diff.
    expect(result.selection.lanes).toEqual([]);
    expect(result.selection.escalated).toBe(false);
    expect(result.selection.relatedPaths).toEqual([
      'src-ui/src/hooks/orchestration/queueDrain.ts',
    ]);
    expect(result.selection.tests).toContainEqual({
      path: 'src-ui/src/hooks/orchestration/__tests__/queueDrain.test.ts',
      reasons: expect.arrayContaining([
        'product law station.queue-dispatch.ordered-drain: its observation suite (product-law-gate also runs it in the ci:fast statics)',
        'product law station.queue-dispatch.ordered-drain: its fault-injection suite (product-law-gate also runs it in the ci:fast statics)',
      ]),
    });
    expect(renderChangedVerificationSummary(result)).toContain(
      'product laws: station.queue-dispatch.ordered-drain',
    );
  });
  test('a law path runs its related suites and the law observation end to end (#2887)', async () => {
    const run = reportedRun();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: ['src-ui/src/hooks/orchestration/queueDrain.ts'],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    // Related discovery ran (the diff's own selection) ...
    expect(
      run.mock.calls.some(([, args]) => (args as string[]).includes('--eval')),
    ).toBe(true);
    // ... and the law's observation suite ran beside it.
    const commands = result.executed.flatMap((execution) => execution.command);
    expect(commands).toContain(
      './src-ui/src/hooks/orchestration/__tests__/queueDrain.test.ts',
    );
    expect(result.selection.lanes).toEqual([]);
    expect(result.receipt.terminal.status).toBe('completed');
    expect(result.exitCode).toBe(0);
  });
  test('product-law-gate observes every law in both phases with no changed-path input', async () => {
    const manifest = loadProductLawManifest({ rootDir: process.cwd() });
    expect(manifest.laws.length).toBeGreaterThan(0);
    const observed: Array<Record<string, unknown>> = [];
    // The gate is given no changed paths at all: nothing about a diff can
    // narrow which laws it observes.
    const result = await runProductLawGate({
      rootDir: process.cwd(),
      observe: async (observation: Record<string, unknown>) => {
        observed.push(observation);
        return { status: 'PASS' };
      },
    });
    expect(result.errors).toEqual([]);
    // Every law, in both phases: no path filter decides which laws run.
    expect(
      observed.map(({ lawId, phase }) => `${lawId}:${phase}`).sort(),
    ).toEqual(
      manifest.laws
        .flatMap((law: { id: string }) => [
          `${law.id}:behavior`,
          `${law.id}:fault-injection`,
        ])
        .sort(),
    );
  });

  test('law evidence is selected only as a vitest-file with a test file', () => {
    const law = (evidence: Record<string, unknown>) => ({
      laws: [
        {
          id: 'station.example.law',
          observation: {
            kind: 'vitest-file',
            testFile: 'scripts/__tests__/observed.test.ts',
            selector: 'x',
          },
          faultInjection: evidence,
        },
      ],
    });
    expect(
      productLawEvidenceTests(
        law({
          kind: 'vitest-file',
          testFile: 'scripts/__tests__/injected.test.ts',
          selector: 'y',
        }),
        ['station.example.law'],
      ).map(({ path }) => path),
    ).toEqual([
      'scripts/__tests__/observed.test.ts',
      'scripts/__tests__/injected.test.ts',
    ]);
    expect(() =>
      productLawEvidenceTests(law({ kind: 'playwright', spec: 'x' }), [
        'station.example.law',
      ]),
    ).toThrow(
      "product law station.example.law has fault-injection evidence of kind 'playwright' without a Vitest test file",
    );
    expect(() =>
      productLawEvidenceTests(law({ kind: 'vitest-file' }), [
        'station.example.law',
      ]),
    ).toThrow(
      "product law station.example.law has fault-injection evidence of kind 'vitest-file' without a Vitest test file",
    );
    // A law the diff does not name is never inspected.
    expect(productLawEvidenceTests(law({ kind: 'playwright' }), [])).toEqual(
      [],
    );
  });

  test('every product law is observed by the ci:fast statics, which is why a law path need not defer', () => {
    // product-law-gate runs inside verification:policy:gate, a ci:fast
    // static, and evaluates every law in the manifest.
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['verification:policy:gate']).toBe(
      'node scripts/independent-gates.mjs verification:policy:gate',
    );
    expect(
      INDEPENDENT_GATES['verification:policy:gate'].map(
        (script) => pkg.scripts[script],
      ),
    ).toContain('node scripts/product-law-gate.mjs');
    expect(
      FAST_STATIC_COMMANDS.some(
        ([command, args]) =>
          command === 'npm' &&
          args[0] === 'run' &&
          args[1] === 'verification:policy:gate',
      ),
    ).toBe(true);
  });
  test.each([
    [['docs-private/notes.bin']],
    [
      [
        'src-ui/src/hooks/orchestration/queueDrain.ts',
        'docs-private/notes.bin',
      ],
    ],
  ])(
    'a truly unknown path still defers, law path or not: %j',
    async (paths) => {
      const result = await runChangedVerification(
        ['--base=origin/main', '--explain'],
        {
          root: process.cwd(),
          changedPathsFn: () => ({ mergeBase: 'base-sha', paths }),
          collectProvenance: provenance,
          writeReceipt: vi.fn(),
        },
      );
      expect(result.selection.escalated).toBe(true);
      expect(result.selection.lanes).toEqual([
        expect.objectContaining({
          id: 'ci-fast',
          reasons: expect.arrayContaining([
            'unknown changed path: docs-private/notes.bin',
          ]),
        }),
      ]);
    },
  );
  test('renders a bounded terminal handoff while retaining full selection only in the artifact', () => {
    const output = renderChangedVerificationSummary({
      paths: Array.from({ length: 20 }, (_, index) => `src/${index}.ts`),
      selection: {
        relatedPaths: Array.from(
          { length: 12 },
          (_, index) => `src/related-${index}.ts`,
        ),
        tests: Array.from({ length: 12 }, (_, index) => ({
          path: `scripts/__tests__/target-${index}.test.ts`,
          reasons: ['fixture'],
        })),
        lanes: Array.from({ length: 8 }, (_, index) => ({
          id: `lane-${index}`,
          reasons: ['fixture'],
        })),
      },
      receipt: { terminal: { status: 'provisional' } },
    });
    expect(output).toContain(
      '20 changed path(s); 24 focused target(s), 8 deferred lane(s)',
    );
    expect(output).toContain('scripts/__tests__/target-0.test.ts');
    expect(output).toContain('lane-0');
    expect(output).toContain('.kontourai/test-impact/changed-selection.json');
    expect(output).toContain('truncated');
    expect(output).not.toContain('src/related-9.ts');
    expect(Buffer.byteLength(output)).toBeLessThan(3_000);
  });
  test('counts an ordinary Vitest exit as a test failure, not infrastructure', async () => {
    const writeReceipt = vi.fn();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({
        status: 1,
        report: failingReport,
      }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt,
    });
    expect(result.receipt).toMatchObject({
      terminal: { status: 'failed', passed: false },
      counts: { executed: 3, passed: 2, failed: 1, infrastructureErrors: 0 },
    });
    const diagnostics = JSON.parse(
      writeReceipt.mock.calls.find(
        ([path]) => path === '.kontourai/test-impact/changed-diagnostics.json',
      )?.[1],
    );
    expect(diagnostics).toMatchObject({
      complete: true,
      counts: { executed: 3, passed: 2, failed: 1 },
      executions: [
        {
          failureIdentitiesComplete: true,
          failedTests: [
            {
              file: 'example.test.ts',
              name: 'example contract preserves the failed identity',
              excerpt: expect.stringContaining('[REDACTED]'),
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(diagnostics)).not.toContain(
      'fixture-super-secret-token',
    );
  });
  test('marks aggregate failures without assertion identities incomplete', async () => {
    const writeReceipt = vi.fn();
    await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({
        status: 1,
        report: JSON.stringify({
          numTotalTestSuites: 1,
          numTotalTests: 3,
          numPassedTests: 2,
          numFailedTests: 1,
        }),
      }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt,
    });
    const diagnostics = JSON.parse(
      writeReceipt.mock.calls.find(
        ([path]) => path === '.kontourai/test-impact/changed-diagnostics.json',
      )?.[1],
    );
    expect(diagnostics.complete).toBe(false);
    expect(diagnostics.executions[0]).toMatchObject({
      failureIdentitiesComplete: false,
      failureIdentityCount: 0,
      failedTests: [],
    });
  });
  test('does not trust green JSON when the Vitest child exits nonzero', async () => {
    const writeReceipt = vi.fn();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({ status: 1 }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt,
    });
    expect(result.exitCode).toBe(1);
    expect(result.receipt).toMatchObject({
      terminal: { status: 'failed', exitCode: 1, passed: false },
      counts: { executed: 3, passed: 3, failed: 0, infrastructureErrors: 0 },
    });
    const diagnostics = JSON.parse(
      writeReceipt.mock.calls.find(
        ([path]) => path === '.kontourai/test-impact/changed-diagnostics.json',
      )?.[1],
    );
    expect(diagnostics).toMatchObject({
      complete: false,
      incompleteReasons: [
        'related: Vitest exited 1 without reporting a failed test',
      ],
    });
  });
  test('records only the started group when a combined run exits nonzero after passing assertions', async () => {
    // A shared script can independently defer test-full as its importer
    // count grows. Use a direct test path to isolate the fail-fast receipt.
    const common = {
      root: process.cwd(),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [
          scenarios.sourceEdges.server,
          'src-server/routes/chat/__tests__/chat-lifecycle.test.ts',
        ],
      }),
      resourcePartition: splitResourceGroups,
      collectProvenance: provenance,
    };
    const control = await runChangedVerification(['--base=origin/main'], {
      ...common,
      run: reportedRun(),
      writeReceipt: vi.fn(),
    });
    expect(control.executed.map((entry) => entry.resourceGroup)).toEqual([
      'ordinary',
      'process-heavy',
    ]);

    const run = reportedRun({ status: 1, report: passingReport });
    const writeReceipt = vi.fn();
    const result = await runChangedVerification(['--base=origin/main'], {
      ...common,
      run,
      writeReceipt,
    });
    expect(result.exitCode).toBe(1);
    expect(run).toHaveBeenCalledTimes(2);
    expect(result.executed.map((entry) => entry.kind)).toEqual(['combined']);
    const diagnostics = JSON.parse(
      writeReceipt.mock.calls.find(
        ([path]) => path === '.kontourai/test-impact/changed-diagnostics.json',
      )?.[1],
    );
    expect(diagnostics.executions.map(({ kind }) => kind)).toEqual([
      'combined',
    ]);
    expect(diagnostics.incompleteReasons).toEqual([
      'combined: Vitest exited 1 without reporting a failed test',
    ]);
  });
  test('records spawn failures as infrastructure errors', async () => {
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({
        result: { status: null, error: new Error('ENOENT') },
      }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(result.exitCode).toBe(1);
    expect(result.receipt).toMatchObject({
      terminal: { status: 'infrastructure_error', passed: false },
      counts: { executed: 0, passed: 0, failed: 0, infrastructureErrors: 1 },
    });
  });
  test('captures provenance before spawning and rejects a drifted result', async () => {
    const events: string[] = [];
    const run = reportedRun();
    const orderedRun = vi.fn((...args: Parameters<typeof run>) => {
      events.push('spawn');
      return run(...args);
    });
    let calls = 0;
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: orderedRun,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: () => {
        calls += 1;
        events.push(calls === 1 ? 'before' : 'after');
        return provenance(calls === 1 ? 'b'.repeat(64) : 'e'.repeat(64));
      },
      writeReceipt: vi.fn(),
    });
    expect(events).toEqual(['before', 'spawn', 'spawn', 'after']);
    expect(result.receipt).toMatchObject({
      terminal: { status: 'completed', passed: false },
      provenance: { stable: false },
    });
    expect(result.exitCode).toBe(1);
  });
  test('turns a valid zero-test report into a named provisional escalation', async () => {
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({ report: zeroTestReport }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(result.exitCode).toBe(3);
    expect(result.nextCommands).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'test-full' })]),
    );
    expect(result.receipt.terminal).toMatchObject({
      status: 'provisional',
      passed: false,
    });
  });
  test('reports a deliberate skip as skipped, not failed (#1737)', async () => {
    const writeReceipt = vi.fn();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({ status: 0, report: skippedReport }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt,
    });
    expect(result.exitCode).toBe(0);
    expect(result.receipt).toMatchObject({
      terminal: { status: 'completed', passed: true, exitCode: 0 },
      // Four tests were reported; one ran. `executed` counts what ran, so the
      // receipt's `passed === executed` pass invariant still holds honestly.
      counts: { executed: 1, passed: 1, failed: 0, infrastructureErrors: 0 },
    });
    const diagnostics = JSON.parse(
      writeReceipt.mock.calls.find(
        ([path]) => path === '.kontourai/test-impact/changed-diagnostics.json',
      )?.[1],
    );
    expect(diagnostics.complete).toBe(true);
    expect(diagnostics.incompleteReasons).toEqual([]);
    expect(diagnostics.counts).toMatchObject({
      executed: 1,
      passed: 1,
      failed: 0,
      skipped: 2,
      todo: 1,
    });
    expect(diagnostics.executions[0]).toMatchObject({
      failureIdentitiesComplete: true,
      failedTests: [],
      counts: { failed: 0, skipped: 2, todo: 1 },
    });
  });
  test('fails closed when a report leaves an outcome unaccounted for', async () => {
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({
        report: JSON.stringify({
          numTotalTestSuites: 1,
          numTotalTests: 5,
          numPassedTests: 2,
          numFailedTests: 1,
          numPendingTests: 1,
          numTodoTests: 0,
        }),
      }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(result.exitCode).toBe(1);
    expect(result.receipt.terminal).toMatchObject({
      status: 'parser_error',
      passed: false,
    });
    expect(result.executed[0].error).toBe(
      'Vitest JSON report left 1 test outcome(s) unaccounted for',
    );
  });
  test('fails closed when a report double-counts an outcome', async () => {
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({
        report: JSON.stringify({
          numTotalTestSuites: 1,
          numTotalTests: 2,
          numPassedTests: 1,
          numFailedTests: 0,
          numPendingTests: 1,
          numTodoTests: 1,
        }),
      }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(result.exitCode).toBe(1);
    expect(result.executed[0].error).toBe(
      'Vitest JSON report counted overlapping test outcomes',
    );
  });
  test('fails closed when a test never finished rather than calling it skipped', async () => {
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({
        report: JSON.stringify({
          numTotalTestSuites: 1,
          numTotalTests: 2,
          numPassedTests: 1,
          numFailedTests: 0,
          numPendingTests: 1,
          numTodoTests: 0,
          testResults: [
            {
              name: 'example.test.ts',
              assertionResults: [
                { fullName: 'ran', status: 'passed', failureMessages: [] },
                {
                  fullName: 'never settled',
                  // Vitest maps a still-running or queued test to `pending`.
                  status: 'pending',
                  failureMessages: [],
                },
              ],
            },
          ],
        }),
      }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(result.exitCode).toBe(1);
    expect(result.receipt.terminal).toMatchObject({ status: 'parser_error' });
    expect(result.executed[0].error).toBe(
      'Vitest JSON report contains 1 test(s) that never finished',
    );
  });
  test('a diff that escalates to ci-fast writes an incomplete diagnostic (#1706)', async () => {
    const run = reportedRun({ report: passingReport });
    const writeReceipt = vi.fn();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        // README.md has no impact edge, so it escalates to ci-fast.
        paths: [scenarios.sourceEdges.server, 'README.md'],
      }),
      collectProvenance: provenance,
      writeReceipt,
    });
    expect(result.exitCode).toBe(3);
    expect(result.selection).toMatchObject({ escalated: true });
    const diagnostics = JSON.parse(
      writeReceipt.mock.calls.find(
        ([path]) => path === '.kontourai/test-impact/changed-diagnostics.json',
      )?.[1],
    );
    expect(diagnostics.selection).toMatchObject({
      relatedPathCount: 1,
      deferredLanes: ['ci-fast'],
      escalated: true,
    });
    expect(diagnostics.executions).toEqual([]);
    expect(diagnostics.complete).toBe(false);
    expect(diagnostics.incompleteReasons).toEqual([
      'ci-fast deferred: its suite did not run here; Merge-queue regression runs it before merge',
      '1 selected target(s), and no test executed',
    ]);
  });
  test('a deferral owned outside the selection leaves a run that executed complete (#1706)', () => {
    // The shape of a healthy hosted receipt: E2E defers on every pull
    // request by design, and the selected suites ran.
    expect(
      incompleteDiagnosticReasons({
        selection: {
          relatedPathCount: 4,
          exactTestCount: 7,
          deferredLanes: ['verify-e2e-full'],
          escalated: false,
        },
        executions: [
          {
            kind: 'explicit',
            exitCode: 0,
            infrastructureError: false,
            counts: { executed: 88, passed: 88, failed: 0 },
            failureIdentitiesComplete: true,
          },
        ],
      }),
    ).toEqual([]);
    expect(
      incompleteDiagnosticReasons({
        selection: {
          relatedPathCount: 5,
          exactTestCount: 3,
          deferredLanes: ['ci-fast'],
          escalated: true,
        },
        executions: [
          {
            kind: 'explicit',
            exitCode: 0,
            infrastructureError: false,
            counts: { executed: 75, passed: 75, failed: 0 },
            failureIdentitiesComplete: true,
          },
        ],
      }),
    ).toEqual([
      'ci-fast deferred: its suite did not run here; Merge-queue regression runs it before merge',
    ]);
    // An owned deferral does not excuse selected suites that never ran:
    // nothing outside this selection runs them either.
    expect(
      incompleteDiagnosticReasons({
        selection: {
          relatedPathCount: 1,
          exactTestCount: 0,
          deferredLanes: ['verify-e2e-full'],
          escalated: false,
        },
        executions: [],
      }),
    ).toEqual(['1 selected target(s), and no test executed']);
  });
  test('escalates a selection in which every test declined to run', async () => {
    const writeReceipt = vi.fn();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({
        report: JSON.stringify({
          numTotalTestSuites: 1,
          numTotalTests: 3,
          numPassedTests: 0,
          numFailedTests: 0,
          numPendingTests: 3,
          numTodoTests: 0,
        }),
      }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt,
    });
    expect(result.exitCode).toBe(3);
    expect(result.receipt.terminal).toMatchObject({
      status: 'provisional',
      passed: false,
    });
    expect(
      result.selection.lanes.find((lane) => lane.id === 'test-full')?.reasons,
    ).toEqual([
      'Vitest executed zero of 3 selected test(s) (3 skipped, 0 todo) for related verification',
    ]);
    const diagnostics = JSON.parse(
      writeReceipt.mock.calls.find(
        ([path]) => path === '.kontourai/test-impact/changed-diagnostics.json',
      )?.[1],
    );
    expect(diagnostics.complete).toBe(false);
    expect(diagnostics.incompleteReasons).toEqual([
      'related: Vitest executed zero of 3 selected test(s) (3 skipped, 0 todo)',
      'test-full deferred: its suite did not run here; Merge-queue regression runs it before merge',
    ]);
  });
  test('names the identity shortfall when failures outrun the identity bound', async () => {
    const writeReceipt = vi.fn();
    await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({
        status: 1,
        report: JSON.stringify({
          numTotalTestSuites: 1,
          numTotalTests: 25,
          numPassedTests: 0,
          numFailedTests: 25,
          numPendingTests: 0,
          numTodoTests: 0,
          testResults: [
            {
              name: 'example.test.ts',
              assertionResults: Array.from({ length: 25 }, (_, index) => ({
                fullName: `failure ${index}`,
                status: 'failed',
                failureMessages: ['boom'],
              })),
            },
          ],
        }),
      }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt,
    });
    const diagnostics = JSON.parse(
      writeReceipt.mock.calls.find(
        ([path]) => path === '.kontourai/test-impact/changed-diagnostics.json',
      )?.[1],
    );
    expect(diagnostics.complete).toBe(false);
    expect(diagnostics.incompleteReasons).toEqual([
      'related: 25 failing test(s), 25 identified, 5 omitted',
    ]);
  });
  test('fails closed when Vitest does not produce a valid JSON report', async () => {
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun({ report: '{not json' }),
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.sourceEdges.server],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(result.exitCode).toBe(1);
    expect(result.receipt.terminal).toMatchObject({
      status: 'parser_error',
      passed: false,
    });
  });
  test.each([
    'retained',
    'missing',
    'oversized',
    'missing-companion',
    'malformed-companion',
    'ambiguous-companion',
    'retention-unavailable',
    'repeated',
  ] as const)(
    'keeps a real Vitest failure truthful with %s diagnostic reports',
    async (mode) => {
      const root = makeTempDir('station-vitest-primary-error-');
      const fixture = 'scripts/__tests__/primary-error.test.ts';
      mkdirSync(join(root, 'config'), { recursive: true });
      writeFileSync(
        join(root, 'config/product-laws.json'),
        readFileSync(join(process.cwd(), 'config/product-laws.json')),
      );
      mkdirSync(dirname(join(root, fixture)), { recursive: true });
      writeFileSync(
        join(root, fixture),
        `import { describe, test } from ${JSON.stringify(import.meta.resolve('vitest'))};
describe('primary error fixture', () => {
  test('preserves the primary message api_key=secret-query-token', () => {
    const cause = new Error('nested root failure; Authorization: Bearer secret-fixture-token');
    const message = process.env.STATION_FIXTURE_FAILURE_MESSAGE;
    const error = new Error(message, { cause });
    error.stack = 'Error: STACK_TRACE_ERROR\\n at declaration (fixture.js:1:1)\\n attempt ' + process.env.STATION_FIXTURE_ATTEMPT;
    throw error;
  });
});\n`,
      );
      writeFileSync(
        join(root, 'vitest.config.mjs'),
        'export default { test: { testTimeout: 30000, hookTimeout: 30000 } };\n',
      );
      execFileSyncBounded('git', ['init', '--quiet'], {
        cwd: root,
        windowsHide: true,
      });
      execFileSyncBounded('git', ['add', '.'], {
        cwd: root,
        windowsHide: true,
      });
      execFileSyncBounded(
        'git',
        [
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.test',
          'commit',
          '--quiet',
          '-m',
          'reporter fixture',
        ],
        { cwd: root, windowsHide: true },
      );
      let originalReport:
        | {
            testResults: {
              assertionResults: { failureMessages: string[] }[];
            }[];
          }
        | undefined;
      let temporaryReport = '';
      let attempt = 0;
      const runFailure = () =>
        runChangedVerification(['--base=HEAD'], {
          root,
          vitestPath: join(process.cwd(), 'node_modules/vitest/vitest.mjs'),
          changedPathsFn: () => ({ mergeBase: 'HEAD', paths: [fixture] }),
          collectProvenance: () => ({ ...provenance(), worktree: root }),
          // The fixture deliberately has no installed graph: this control owns
          // reporting through the real pinned Vitest, not dependency admission.
          assertDependencyProvenance: () => {},
          resourcePartition: splitResourceGroups,
          run: async (command, args, options) => {
            const currentAttempt = ++attempt;
            const child = await runOwnedChangedCommand(command, args, {
              ...options,
              env: {
                ...(options.env ?? process.env),
                STATION_FIXTURE_FAILURE_MESSAGE:
                  currentAttempt === 1
                    ? 'fixture primary failure'
                    : 'fixture primary failure second attempt',
                STATION_FIXTURE_ATTEMPT: String(currentAttempt),
              },
            });
            temporaryReport = args
              .find((arg) => arg.startsWith('--outputFile='))!
              .slice('--outputFile='.length);
            originalReport = JSON.parse(readFileSync(temporaryReport, 'utf8'));
            if (mode === 'missing') rmSync(temporaryReport);
            if (mode === 'oversized')
              appendFileSync(temporaryReport, ' '.repeat(16 * 1024 * 1024));
            if (mode === 'retention-unavailable') {
              mkdirSync(join(root, '.kontourai/test-impact'), {
                recursive: true,
              });
              writeFileSync(
                join(root, '.kontourai/test-impact/failed-reports'),
                'blocked',
              );
            }
            const companionPath = `${temporaryReport}.errors.json`;
            if (existsSync(companionPath)) {
              if (mode === 'missing-companion') rmSync(companionPath);
              if (mode === 'malformed-companion')
                writeFileSync(companionPath, '{invalid-json');
              if (mode === 'ambiguous-companion') {
                const companion = JSON.parse(
                  readFileSync(companionPath, 'utf8'),
                );
                companion.tests.push(companion.tests[0]);
                writeFileSync(companionPath, JSON.stringify(companion));
              }
            }
            return child;
          },
        });
      const result = await runFailure();
      const officialMessages =
        originalReport?.testResults[0].assertionResults[0].failureMessages.join(
          '\n',
        );
      expect(officialMessages).toContain('STACK_TRACE_ERROR');
      expect(officialMessages).not.toContain('fixture primary failure');
      expect(result.exitCode).toBe(1);
      expect(result.receipt.terminal.passed).toBe(false);
      expect(existsSync(temporaryReport)).toBe(
        mode === 'retention-unavailable',
      );
      if (mode === 'retention-unavailable') {
        expect(result.receipt.counts).toMatchObject({
          executed: 1,
          passed: 0,
          failed: 1,
          infrastructureErrors: 0,
        });
        expect(result.executed[0].failedTests[0].excerpt).toContain(
          'fixture primary failure',
        );
        expect(result.executed[0].retainedReports).toEqual([]);
        expect(result.executed[0].retentionFailure.reasons).toHaveLength(2);
        expect(result.executed[0].retentionFailure.temporaryDirectory).toBe(
          dirname(temporaryReport),
        );
        expect(existsSync(`${temporaryReport}.errors.json`)).toBe(true);
        rmSync(dirname(temporaryReport), { recursive: true });
        return;
      }
      if (mode === 'retained' || mode === 'oversized') {
        expect(
          result.executed[0].failedTests[0].excerpt,
          'the primary error must survive a differing declaration stack',
        ).toContain('fixture primary failure');
      }
      expect(
        Array.isArray(result.executed[0].retainedReports),
        'failed raw reports must survive temporary cleanup',
      ).toBe(true);
      const reports = result.executed[0].retainedReports;
      for (const report of reports)
        expect(report.path).toMatch(
          /^\.kontourai\/test-impact\/failed-reports\/[a-f0-9]{64}\//,
        );
      const standard = reports.find(
        (report) => !report.path.endsWith('.errors.json'),
      );
      expect(result.receipt.artifacts).toContainEqual(standard);
      const retained = readFileSync(join(root, standard.path), 'utf8');
      expect(createHash('sha256').update(retained).digest('hex')).toBe(
        standard.sha256,
      );
      if (mode === 'missing') {
        expect(JSON.parse(retained)).toEqual({
          omitted: 'Vitest wrote no JSON report',
        });
        expect(result.receipt.terminal.status).toBe('parser_error');
      } else {
        expect(result.receipt.counts).toMatchObject({
          executed: 1,
          passed: 0,
          failed: 1,
          infrastructureErrors: 0,
        });
        const failure = result.executed[0].failedTests[0];
        if (
          mode === 'missing-companion' ||
          mode === 'malformed-companion' ||
          mode === 'ambiguous-companion'
        ) {
          expect(failure.excerpt).toContain('STACK_TRACE_ERROR');
          expect(failure.excerpt).not.toContain('fixture primary failure');
          expect(failure.errors).toBeUndefined();
          expect(failure.primaryErrorUnavailable).toContain(
            mode === 'ambiguous-companion' ? 'ambiguous' : 'no readable',
          );
        } else {
          expect(failure.excerpt).toContain('fixture primary failure');
          expect(failure.excerpt).toContain('nested root failure');
          expect(failure.errors[0]).toMatchObject({
            message: 'fixture primary failure',
            stack: expect.stringContaining('STACK_TRACE_ERROR'),
            cause: { message: expect.stringContaining('nested root failure') },
          });
        }
        if (mode === 'oversized')
          expect(JSON.parse(retained).omitted).toContain('exceeds 16777216');
        else expect(JSON.parse(retained).numFailedTests).toBe(1);
      }
      const companion = reports.find((report) =>
        report.path.endsWith('.errors.json'),
      );
      const details = readFileSync(join(root, companion.path), 'utf8');
      expect(createHash('sha256').update(details).digest('hex')).toBe(
        companion.sha256,
      );
      if (mode === 'missing-companion') {
        expect(JSON.parse(details)).toEqual({
          omitted: 'Vitest wrote no JSON report',
        });
      } else if (mode !== 'malformed-companion') {
        expect(details).toContain('fixture primary failure');
        expect(details).toContain('nested root failure');
      } else
        expect(JSON.parse(details)).toEqual({
          omitted: 'Vitest report is not valid JSON',
        });
      expect(details).not.toContain('secret-fixture-token');
      expect(retained).not.toContain('secret-query-token');
      expect(details).not.toContain('secret-query-token');
      expect(result.receipt.artifacts).toContainEqual(companion);
      const attached = attachCiFastDiagnostics(
        {
          lane: { id: 'ci-fast' },
          env: {},
          before: { ...provenance(), worktree: root },
        },
        {},
      );
      expect(attached.unavailableAttachments).toBeUndefined();
      const diagnostic = JSON.parse(
        readFileSync(attached.attachments[0].path, 'utf8'),
      );
      expect(diagnostic.executions[0].retainedReports).toEqual(reports);
      if (mode === 'repeated') {
        const subsequent = await runFailure();
        expect(subsequent.receipt.request.key).toBe(result.receipt.request.key);
        expect(subsequent.executed[0].resourceGroup).toBe(
          result.executed[0].resourceGroup,
        );
        expect(subsequent.executed[0].failedTests[0].excerpt).toContain(
          'fixture primary failure second attempt',
        );
        const allReports = [
          ...reports,
          ...subsequent.executed[0].retainedReports,
        ];
        for (const report of allReports) {
          const bytes = readFileSync(join(root, report.path));
          expect(createHash('sha256').update(bytes).digest('hex')).toBe(
            report.sha256,
          );
        }
        expect(new Set(allReports.map((report) => report.path)).size).toBe(4);
      }
    },
  );
  test('retains real suite setup errors when every assertion is skipped', async () => {
    const root = makeTempDir('station-vitest-suite-error-');
    const report = join(root, 'result.json');
    writeFileSync(
      join(root, 'setup-failure.test.mjs'),
      `import { beforeAll, describe, test } from ${JSON.stringify(import.meta.resolve('vitest'))};
describe('service prerequisite', () => {
  beforeAll(() => { throw new Error('fixture setup failed; Authorization: Bearer secret-fixture-token'); });
  test('requires the service', () => { throw new Error('assertion must not run'); });
});\n`,
    );
    writeFileSync(join(root, 'vitest.config.mjs'), 'export default {};\n');
    const child = await runOwnedChangedCommand(
      process.execPath,
      [
        join(process.cwd(), 'node_modules/vitest/vitest.mjs'),
        'run',
        '--maxWorkers=1',
        '--reporter=json',
        `--reporter=${fileURLToPath(new URL('../lib/vitest-error-reporter.mjs', import.meta.url))}`,
        `--outputFile=${report}`,
      ],
      { cwd: root, processLabel: 'suite failure reporter fixture' },
    );
    expect(child.status).toBe(1);
    expect(JSON.parse(readFileSync(report, 'utf8'))).toMatchObject({
      numFailedTests: 0,
      numPendingTests: 1,
      success: false,
    });
    const details = readFileSync(`${report}.errors.json`, 'utf8');
    expect(JSON.parse(details)).toMatchObject({
      tests: [],
      suites: [
        {
          name: expect.stringContaining('service prerequisite'),
          errors: [
            { message: expect.stringContaining('fixture setup failed') },
          ],
        },
      ],
      omittedSuites: 0,
    });
    expect(child.stderr).toContain('fixture setup failed');
    expect(details).not.toContain('secret-fixture-token');
    expect(child.stderr).not.toContain('secret-fixture-token');
  });
  test('escalates a deleted related path to test-full without spawning', async () => {
    const run = vi.fn();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        paths: [scenarios.gitChanges.deleted],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(run).not.toHaveBeenCalled();
    expect(result.exitCode).toBe(3);
    expect(result.nextCommands).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'test-full' })]),
    );
    expect(result.selection.lanes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'test-full',
          reasons: [
            `unavailable related path: ${scenarios.gitChanges.deleted}`,
          ],
        }),
      ]),
    );
  });
  test('rejects a malformed receipt and an incorrect lane', () => {
    expect(
      validateChangedVerificationReceipt({
        request: { laneId: 'ci-fast' },
      }),
    ).toEqual(
      expect.arrayContaining([
        'changed verification receipt must use the test-changed lane',
        expect.stringContaining('schema validation failed'),
      ]),
    );
  });
  test('makes deletion of a required dynamic edge a validation failure', () => {
    const withoutNative = TEST_IMPACT_MANIFEST.filter(
      (edge) => edge.pattern !== 'src-desktop/**',
    );
    expect(validateTestImpactManifest(withoutNative)).toContain(
      'required impact edge missing: src-desktop/**',
    );
  });
  test.each(E2E_CONTRACT_BOUNDARIES)(
    'makes deletion of E2E control boundary %s a validation failure',
    (boundary) => {
      const withoutBoundary = TEST_IMPACT_MANIFEST.filter(
        (edge) => edge.pattern !== boundary,
      );
      expect(validateTestImpactManifest(withoutBoundary)).toContain(
        `required impact edge missing: ${boundary}`,
      );
    },
  );
  test.each([
    [
      'removal',
      TEST_IMPACT_MANIFEST.filter(
        (edge) =>
          edge.pattern !== TAILSCALE_PUBLIC_INGRESS_IMPACT_BOUNDARY.pattern,
      ),
      `required Tailscale ingress impact edge must be unique: ${TAILSCALE_PUBLIC_INGRESS_IMPACT_BOUNDARY.pattern} (found 0)`,
    ],
    [
      'narrowing',
      TEST_IMPACT_MANIFEST.map((edge) =>
        edge.pattern === TAILSCALE_PUBLIC_INGRESS_IMPACT_BOUNDARY.pattern
          ? {
              ...edge,
              tests: [TAILSCALE_PUBLIC_INGRESS_IMPACT_BOUNDARY.tests[0]],
            }
          : edge,
      ),
      `required Tailscale ingress impact edge must select exactly resolver and device-pairing route tests: ${TAILSCALE_PUBLIC_INGRESS_IMPACT_BOUNDARY.pattern}`,
    ],
    [
      'related-only',
      TEST_IMPACT_MANIFEST.map((edge) =>
        edge.pattern === TAILSCALE_PUBLIC_INGRESS_IMPACT_BOUNDARY.pattern
          ? { ...edge, tests: undefined, related: true }
          : edge,
      ),
      `required Tailscale ingress impact edge must select exactly resolver and device-pairing route tests: ${TAILSCALE_PUBLIC_INGRESS_IMPACT_BOUNDARY.pattern}`,
    ],
    [
      'conflicting duplicate',
      [
        ...TEST_IMPACT_MANIFEST,
        {
          pattern: TAILSCALE_PUBLIC_INGRESS_IMPACT_BOUNDARY.pattern,
          tests: ['scripts/__tests__/changed-verification.test.ts'],
          reason: 'conflicting duplicate',
        },
      ],
      `required Tailscale ingress impact edge must be unique: ${TAILSCALE_PUBLIC_INGRESS_IMPACT_BOUNDARY.pattern} (found 2)`,
    ],
  ] as const)(
    'rejects Tailscale ingress boundary %s',
    (_name, manifest, expected) => {
      expect(validateTestImpactManifest(manifest)).toContain(expected);
    },
  );
  test.each(E2E_CONTRACT_BOUNDARIES)(
    'rejects prepush substitution for E2E control boundary %s',
    (boundary) => {
      const substituted = TEST_IMPACT_MANIFEST.map((edge) =>
        edge.pattern === boundary
          ? {
              pattern: boundary,
              lanes: ['prepush'],
              reason: edge.reason,
            }
          : edge,
      );
      expect(validateTestImpactManifest(substituted)).toContain(
        `required E2E contract edge must be exactly verify-e2e-full: ${boundary}`,
      );
    },
  );
  test.each(E2E_CONTRACT_BOUNDARIES)(
    'rejects related-only E2E control boundary %s',
    (boundary) => {
      const relatedOnly = TEST_IMPACT_MANIFEST.map((edge) =>
        edge.pattern === boundary
          ? { pattern: boundary, related: true, reason: edge.reason }
          : edge,
      );
      expect(validateTestImpactManifest(relatedOnly)).toContain(
        `required E2E contract edge must be exactly verify-e2e-full: ${boundary}`,
      );
    },
  );
  test.each(E2E_CONTRACT_BOUNDARIES)(
    'rejects a missing E2E lane for control boundary %s',
    (boundary) => {
      const missingLanes = TEST_IMPACT_MANIFEST.map((edge) =>
        edge.pattern === boundary
          ? { pattern: boundary, reason: edge.reason }
          : edge,
      );
      expect(validateTestImpactManifest(missingLanes)).toContain(
        `required E2E contract edge must be exactly verify-e2e-full: ${boundary}`,
      );
    },
  );
  test.each(E2E_CONTRACT_BOUNDARIES)(
    'rejects a conflicting duplicate E2E control boundary %s',
    (boundary) => {
      const duplicate = [
        ...TEST_IMPACT_MANIFEST,
        {
          pattern: boundary,
          lanes: ['prepush'],
          reason: 'conflicting test duplicate',
        },
      ];
      expect(validateTestImpactManifest(duplicate)).toContain(
        `required E2E contract edge must be unique: ${boundary} (found 2)`,
      );
    },
  );
  test('runs the representative narrow diff through non-explain selection and reports timing/counts', async () => {
    const worktreeCommand = vi.fn();
    const runChanged = vi.fn(() => ({
      paths: ['src-server/routes/chat/__tests__/chat-context.test.ts'],
      selection: {
        relatedPaths: ['src-server/routes/chat/__tests__/chat-context.test.ts'],
      },
      receipt: { counts: { executed: 12, passed: 12, failed: 0 } },
      exitCode: 0,
    }));
    const now = vi.fn().mockReturnValueOnce(100).mockReturnValueOnce(145);
    // Stub Git worktree creation so this unit test does not touch the real
    // repository, while leaving the production helper's real selector call
    // and isolation lifecycle observable.
    worktreeCommand.mockImplementation((args: string[]) => {
      if (args[1] === 'add') {
        const fixtureRoot = args[3];
        mkdirSync(fixtureRoot, { recursive: true });
        writeFileSync(
          join(fixtureRoot, 'package.json'),
          readFileSync(join(process.cwd(), 'package.json')),
        );
        writeFileSync(
          join(fixtureRoot, 'pnpm-workspace.yaml'),
          readFileSync(join(process.cwd(), 'pnpm-workspace.yaml')),
        );
        // Materialize every workspace the copied root manifest declares — a
        // hardcoded list here silently diverges when a package is added to
        // the real manifest (station#4200's board-pane ENOENTed the
        // provenance walk until this derived).
        const declaredWorkspaces = JSON.parse(
          readFileSync(join(process.cwd(), 'package.json'), 'utf8'),
        ).workspaces as string[];
        for (const workspace of declaredWorkspaces) {
          mkdirSync(join(fixtureRoot, workspace), { recursive: true });
          writeFileSync(
            join(fixtureRoot, workspace, 'package.json'),
            readFileSync(join(process.cwd(), workspace, 'package.json')),
          );
        }
        const target = `${fixtureRoot}/src-server/routes/chat/__tests__/chat-context.test.ts`;
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, 'export {}\n');
      }
    });
    expect(
      await runRepresentativeNarrowDiffFixture({
        root: process.cwd(),
        runChanged,
        now,
        worktreeCommand,
      }),
    ).toEqual({
      fixture: 'src-server/routes/chat/__tests__/chat-context.test.ts',
      paths: ['src-server/routes/chat/__tests__/chat-context.test.ts'],
      elapsedMs: 45,
      counts: { executed: 12, passed: 12, failed: 0 },
      selection: {
        relatedPaths: ['src-server/routes/chat/__tests__/chat-context.test.ts'],
      },
      exitCode: 0,
    });
    expect(runChanged).toHaveBeenCalledWith(['--base=HEAD'], {
      root: expect.stringContaining('station-test-changed-fixture-'),
      vitestPath: join(process.cwd(), 'node_modules', 'vitest', 'vitest.mjs'),
    });
    expect(worktreeCommand).toHaveBeenNthCalledWith(
      1,
      ['worktree', 'add', '--detach', expect.any(String), 'HEAD'],
      process.cwd(),
    );
    expect(worktreeCommand).toHaveBeenNthCalledWith(
      2,
      ['worktree', 'remove', '--force', expect.any(String)],
      process.cwd(),
    );
  });

  test('runs the representative narrow diff through the real CLI and fixture-local dependencies', () => {
    const result = spawnSync(
      process.execPath,
      ['scripts/run-changed-verification.mjs', '--representative-narrow-diff'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        // This includes creating and removing the full fixture checkout, which
        // is the load-sensitive part. Measured on a 15-core macOS dev host
        // (2026-09-28): 4-9s at load 10-25, 11-15s at load 36-70 (CPU-bound
        // stress), 22-26s with eight concurrent fixtures at load ~70, where
        // the checkout add/remove was ~2/3 of the run. The former 30s budget
        // failed under sibling-lane load; 120s is ~4.5x the contended worst.
        // spawnSync's timeout is not a hard bound: after SIGTERM it still
        // waits for the CLI's cleanup, so a timeout can report well past it.
        timeout: 120_000,
        windowsHide: true,
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toContain(
      'workspace dependency provenance rejected',
    );
    expect(result.stdout).toContain('[test:changed] 1 changed path(s)');
    expect(result.stdout).toContain(
      'src-server/routes/chat/__tests__/chat-context.test.ts',
    );
  }, 125_000);
});

describe('release metadata and code-health baselines are known paths (#2781)', () => {
  const manifest = buildTestImpactManifest({ root: process.cwd() });
  const select = (paths: string[]) =>
    selectChangedVerification(paths, manifest);
  const CHANGESET = '.changeset/sdk-envelope-error.md';
  const CHANGESET_SUITE = 'scripts/__tests__/check-changesets.repo.test.ts';
  const BASELINE_SUITE = 'scripts/__tests__/code-health-gate.test.ts';
  // A published SDK client module: its evidence is the related graph.
  const SDK = 'packages/sdk/src/client/plugins.ts';

  test('the baseline list is exactly what code-health-gate hands fallow', () => {
    // Literal beside the derived list, so a change to either is deliberate.
    expect(FALLOW_BASELINE_FILES).toEqual([
      'fallow-baselines/dead-code.json',
      'fallow-baselines/dupes.json',
      'fallow-baselines/health.json',
    ]);
    const config = JSON.parse(readFileSync('.fallowrc.json', 'utf8'));
    expect(
      Object.entries(config)
        .flatMap(([, value]) =>
          value && typeof value === 'object' ? Object.values(value) : [],
        )
        .filter(
          (value) =>
            typeof value === 'string' && value.startsWith('fallow-baselines/'),
        )
        .sort(),
    ).toEqual([...FALLOW_BASELINE_FILES].sort());
    for (const path of FALLOW_BASELINE_FILES)
      expect(existsSync(path), path).toBe(true);
  });

  test('a changeset-only diff selects its gate suite, names its evidence, and does not defer', () => {
    const selection = select([CHANGESET]);
    expect(selection.lanes).toEqual([]);
    expect(selection.escalated).toBe(false);
    expect(selection.relatedPaths).toEqual([]);
    expect(selection.tests.map(({ path }) => path)).toEqual([CHANGESET_SUITE]);
    expect(selection.tests[0].reasons.join(' ')).toContain(
      'evidence is check-changesets',
    );
  });

  test.each(FALLOW_BASELINE_FILES)(
    'a baseline-only diff (%s) selects its gate suite, names its evidence, and does not defer',
    (path) => {
      const selection = select([path]);
      expect(selection.lanes).toEqual([]);
      expect(selection.escalated).toBe(false);
      expect(selection.tests.map(({ path: test }) => test)).toEqual([
        BASELINE_SUITE,
      ]);
      expect(selection.tests[0].reasons.join(' ')).toContain(
        'evidence is code-health-gate',
      );
    },
  );

  test('an SDK change with a changeset keeps the SDK related selection', () => {
    const alone = select([SDK]);
    const mixed = select([SDK, CHANGESET, FALLOW_BASELINE_FILES[0]]);
    expect(alone.lanes).toEqual([]);
    expect(mixed.lanes).toEqual([]);
    expect(mixed.escalated).toBe(false);
    expect(mixed.relatedPaths).toEqual(alone.relatedPaths);
    expect(mixed.relatedPaths).toContain(SDK);
    expect(mixed.tests.map(({ path }) => path)).toEqual(
      expect.arrayContaining([
        ...alone.tests.map(({ path }) => path),
        CHANGESET_SUITE,
        BASELINE_SUITE,
      ]),
    );
  });

  test.each([
    [['docs-private/notes.bin']],
    [['fallow-baselines/unlisted.json']],
    [[CHANGESET, 'docs-private/notes.bin']],
    [['.fallowrc.json']],
  ])('a truly unknown path still defers the whole diff: %j', (paths) => {
    const selection = select(paths);
    expect(selection.escalated).toBe(true);
    expect(selection.lanes).toEqual([
      expect.objectContaining({
        id: 'ci-fast',
        reasons: expect.arrayContaining([
          expect.stringMatching(/^unknown changed path: /),
        ]),
      }),
    ]);
  });

  test('end to end, a changeset-only diff completes rather than going provisional', async () => {
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun(),
      changedPathsFn: () => ({ mergeBase: 'base-sha', paths: [CHANGESET] }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(result.selection.lanes).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(result.receipt.terminal.status).toBe('completed');
    expect(result.executed.flatMap((execution) => execution.command)).toContain(
      `./${CHANGESET_SUITE}`,
    );
  });
});

describe('related discovery takes its timeout from the caller budget (#2855)', () => {
  // Literals beside the derived constants: a change to either is deliberate.
  test('pins the floor and the reserve', () => {
    expect(RELATED_DISCOVERY_FLOOR_MS).toBe(60_000);
    expect(RELATED_DISCOVERY_RESERVE_MS).toBe(30_000);
  });

  test('deadline - now - reserve, and the floor alone with no deadline', () => {
    const now = () => 1_000;
    expect(relatedDiscoveryTimeoutMs()).toBe(60_000);
    expect(
      relatedDiscoveryTimeoutMs({ deadlineAt: 1_000 + 300_000, now }),
    ).toBe(270_000);
    // Exactly the floor after the reserve is still enough.
    expect(relatedDiscoveryTimeoutMs({ deadlineAt: 1_000 + 90_000, now })).toBe(
      60_000,
    );
  });

  test.each([
    ['one millisecond under the floor', 1_000 + 89_999, '59999ms'],
    ['10s left', 1_000 + 10_000, '0ms'],
    ['a deadline already past', 0, '0ms'],
  ])(
    'refuses a budget below the floor before starting: %s',
    (_name, deadlineAt, left) => {
      expect(() =>
        relatedDiscoveryTimeoutMs({ deadlineAt, now: () => 1_000 }),
      ).toThrow(
        `Related Vitest discovery refused: ${left} of its budget remain after the 30000ms reserve, below the 60000ms minimum`,
      );
    },
  );

  test('refuses a deadline that is not an integer or allows more than the ci:fast lane', () => {
    const now = () => 1_000;
    expect(() => relatedDiscoveryTimeoutMs({ deadlineAt: 1.5, now })).toThrow(
      'Related Vitest discovery deadline is invalid',
    );
    // 15 minutes + reserve + 1ms of budget: one past the maximum.
    expect(() =>
      relatedDiscoveryTimeoutMs({
        deadlineAt: 1_000 + 15 * 60_000 + 30_000 + 1,
        now,
      }),
    ).toThrow('Related Vitest discovery timeout is invalid');
    expect(
      relatedDiscoveryTimeoutMs({
        deadlineAt: 1_000 + 15 * 60_000 + 30_000,
        now,
      }),
    ).toBe(15 * 60_000);
  });

  test('parses the selector deadline strictly from its environment', () => {
    expect(changedDeadlineFromEnv({})).toBeUndefined();
    expect(
      changedDeadlineFromEnv({
        STATION_TEST_CHANGED_DEADLINE_AT: '1700000000000',
      }),
    ).toBe(1_700_000_000_000);
    // One past Number.MAX_SAFE_INTEGER: sixteen digits, yet not exact.
    for (const value of [
      '-1',
      '1e12',
      '12.5',
      ' 12',
      'soon',
      '9007199254740993',
    ])
      expect(
        () =>
          changedDeadlineFromEnv({ STATION_TEST_CHANGED_DEADLINE_AT: value }),
        value,
      ).toThrow('STATION_TEST_CHANGED_DEADLINE_AT must be');
  });

  /**
   * A discovery child that needs `durationMs`. It answers only when the
   * timeout it was given covers that, and otherwise returns what the owned
   * runner returns on a timeout -- simulated time, no real sleep.
   */
  function timedDiscovery(durationMs: number) {
    const timeouts: number[] = [];
    const run = vi.fn(
      async (
        _command: string,
        args: string[],
        options: { timeoutMs?: number },
      ) => {
        if (!args.includes('--eval'))
          throw new Error('only discovery runs here');
        timeouts.push(options.timeoutMs as number);
        if ((options.timeoutMs as number) >= durationMs)
          return {
            status: 0,
            signal: null,
            stdout: JSON.stringify(
              args.includes('--defer-global-triggers')
                ? {
                    files: ['scripts/__tests__/changed-verification.test.ts'],
                    globalTriggeredPaths: [],
                  }
                : ['scripts/__tests__/changed-verification.test.ts'],
            ),
            stderr: '',
            launch: { attempted: true, started: true },
            cleanup: { status: 'passed', survivingOwnedChildren: 0 },
          };
        return {
          status: null,
          signal: null,
          stdout: '',
          stderr: '',
          error: new Error(
            `Related Vitest discovery timed out after ${options.timeoutMs}ms`,
          ),
          launch: { attempted: true, started: true },
          cleanup: { status: 'passed', survivingOwnedChildren: 0 },
        };
      },
    );
    return { run, timeouts };
  }
  const refineNothing = (_root: string, paths: string[]) => ({
    paths,
    decisions: [],
  });

  test('a discovery slower than 60s but inside the caller budget completes', async () => {
    const { run, timeouts } = timedDiscovery(90_000);
    await expect(
      discoverRelatedTestFiles(
        process.cwd(),
        ['scripts/lib/module-entry.mjs'],
        {
          run,
          refine: refineNothing,
          deadlineAt: 1_000 + 300_000,
          now: () => 1_000,
        },
      ),
    ).resolves.toEqual(['scripts/__tests__/changed-verification.test.ts']);
    expect(timeouts).toEqual([270_000]);
  });

  test('a discovery that outlasts the remaining budget fails closed', async () => {
    const { run, timeouts } = timedDiscovery(90_000);
    await expect(
      discoverRelatedTestFiles(
        process.cwd(),
        ['scripts/lib/module-entry.mjs'],
        {
          run,
          refine: refineNothing,
          deadlineAt: 1_000 + 100_000,
          now: () => 1_000,
        },
      ),
    ).rejects.toMatchObject({
      phase: 'related-discovery',
      message: expect.stringContaining('timed out after 70000ms'),
    });
    expect(timeouts).toEqual([70_000]);
  });

  test('with no budget a caller keeps the 60s floor, and a slower discovery fails closed', async () => {
    const { run, timeouts } = timedDiscovery(61_000);
    await expect(
      discoverRelatedTestFiles(
        process.cwd(),
        ['scripts/lib/module-entry.mjs'],
        {
          run,
          refine: refineNothing,
        },
      ),
    ).rejects.toMatchObject({ phase: 'related-discovery' });
    expect(timeouts).toEqual([60_000]);
  });

  test('the unsharded selector hands its deadline to discovery and fails closed past it', async () => {
    // Real clock through the selector, so the derived timeout is pinned
    // within the time this test itself takes.
    const deadline = Date.now() + 300_000;
    const slow = timedDiscovery(600_000);
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: slow.run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        // Below the spawned-script fan-out limit, so the diff runs inline
        // rather than deferring to test-full (#2922 review).
        paths: ['scripts/lib/learning-markdown.mjs'],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
      discoveryDeadlineAt: deadline,
    });
    expect(slow.timeouts).toHaveLength(1);
    expect(slow.timeouts[0]).toBeLessThanOrEqual(270_000);
    expect(slow.timeouts[0]).toBeGreaterThan(260_000);
    expect(result.receipt.terminal.status).toBe('infrastructure_error');
    expect(result.exitCode).toBe(1);

    const unbudgeted = timedDiscovery(600_000);
    await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: unbudgeted.run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        // Below the spawned-script fan-out limit, so the diff runs inline
        // rather than deferring to test-full (#2922 review).
        paths: ['scripts/lib/learning-markdown.mjs'],
      }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(unbudgeted.timeouts).toEqual([60_000]);
  });

  test('a timed-out discovery with unsettled ownership cannot plan retained tests', async () => {
    const run = vi.fn(async () => ({
      status: null,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: true,
      error: new Error(
        'Related Vitest discovery left an owned process tree alive',
      ),
      launch: { attempted: true, started: true },
      cleanup: { status: 'failed', survivingOwnedChildren: 1 },
    }));
    await expect(
      planChangedVerificationShards('HEAD', {
        root: process.cwd(),
        run,
        headSha: 'c'.repeat(40),
        changedPathsFn: () => ({
          mergeBase: 'HEAD',
          paths: ['src-ui/src/components/modals/NewChatModal.tsx'],
        }),
        assertDependencyProvenance: () => ({}),
      }),
    ).rejects.toThrow('left an owned process tree alive');
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('the fast-checks plan hands its deadline to discovery', async () => {
    const deadline = Date.now() + 300_000;
    const { run, timeouts } = timedDiscovery(90_000);
    const plan = await planChangedVerificationShards('HEAD', {
      root: process.cwd(),
      run,
      headSha: 'c'.repeat(40),
      assertDependencyProvenance: () => ({
        repositoryRoot: process.cwd(),
        packages: [],
      }),
      changedPathsFn: () => ({
        mergeBase: 'HEAD',
        // Below the spawned-script fan-out limit, so the diff runs inline
        // rather than deferring to test-full (#2922 review).
        paths: ['scripts/lib/learning-markdown.mjs'],
      }),
      discoveryDeadlineAt: deadline,
    });
    expect(timeouts).toHaveLength(1);
    expect(timeouts[0]).toBeLessThanOrEqual(270_000);
    expect(timeouts[0]).toBeGreaterThan(260_000);
    // Slower than the old 60s cap, inside the budget: the plan completes,
    // and records the timeout the child actually ran under (#2803's record).
    expect(plan.fileCount).toBeGreaterThan(0);
    expect(plan.relatedDiscovery?.timeoutMilliseconds).toBe(timeouts[0]);
  });
});

describe('an exhausted budget and the selector children (#2855 review)', () => {
  function discoveryThatMustNotStart() {
    return vi.fn(async () => {
      throw new Error('discovery started despite an exhausted budget');
    });
  }
  const refineNothing = (_root: string, paths: string[]) => ({
    paths,
    decisions: [],
  });

  test.each([
    ['10s left', 1_000 + 10_000],
    ['a deadline already past', 0],
  ])(
    'discovery with %s is refused, attributably, without starting a child',
    async (_name, deadlineAt) => {
      const run = discoveryThatMustNotStart();
      await expect(
        discoverRelatedTestFiles(
          process.cwd(),
          ['scripts/lib/module-entry.mjs'],
          { run, refine: refineNothing, deadlineAt, now: () => 1_000 },
        ),
      ).rejects.toMatchObject({
        phase: 'related-discovery',
        childStarted: false,
        message: expect.stringContaining(
          'Related Vitest discovery refused: 0ms of its budget remain',
        ),
      });
      expect(run).not.toHaveBeenCalled();
    },
  );

  test('the unsharded selector writes an infrastructure_error receipt naming the remaining budget', async () => {
    const run = discoveryThatMustNotStart();
    const writeReceipt = vi.fn();
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run,
      changedPathsFn: () => ({
        mergeBase: 'base-sha',
        // Below the spawned-script fan-out limit, so the diff runs inline
        // rather than deferring to test-full (#2922 review).
        paths: ['scripts/lib/learning-markdown.mjs'],
      }),
      collectProvenance: provenance,
      writeReceipt,
      discoveryDeadlineAt: Date.now() + 10_000,
    });
    expect(run).not.toHaveBeenCalled();
    expect(result.receipt.terminal.status).toBe('infrastructure_error');
    expect(result.preparation).toMatchObject({
      phase: 'related-discovery',
      error: expect.stringContaining('of its budget remain'),
    });
  });

  test('no owned child inherits the selector discovery deadline', async () => {
    const seen: Array<Record<string, string | undefined>> = [];
    const execute = vi.fn(
      (
        _command,
        _args,
        _spawn,
        _label,
        options: { env: Record<string, string | undefined> },
      ) => {
        seen.push(options.env);
        throw new Error('stop after capturing the spawn environment');
      },
    );
    vi.stubEnv('STATION_TEST_CHANGED_DEADLINE_AT', '1700000000000');
    try {
      await runOwnedChangedCommand(process.execPath, ['-e', ''], {
        cwd: process.cwd(),
        execute,
        processLabel: 'inherited environment',
      });
      await runOwnedChangedCommand(process.execPath, ['-e', ''], {
        cwd: process.cwd(),
        execute,
        processLabel: 'explicit environment',
        env: {
          PATH: process.env.PATH,
          STATION_TEST_CHANGED_DEADLINE_AT: '1700000000000',
        },
      });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(seen).toHaveLength(2);
    for (const env of seen) {
      expect(env).not.toHaveProperty('STATION_TEST_CHANGED_DEADLINE_AT');
      expect(env.PATH).toBe(process.env.PATH);
    }
  });
});

describe('documentation is evidence, not a whole-diff deferral (#2803)', () => {
  const manifest = buildTestImpactManifest({ root: process.cwd() });
  const select = (paths: string[]) =>
    selectChangedVerification(paths, manifest);
  const DOC = 'docs/reference/sdk.md';
  const SDK = 'packages/sdk/src/client/plugins.ts';
  const DOC_SUITES = [
    'scripts/__tests__/docs-index-reachability.test.ts',
    'scripts/__tests__/docs-reference-gate.test.ts',
    'scripts/__tests__/docs-snippets.test.ts',
    'scripts/__tests__/first-release-design.test.ts',
    'scripts/__tests__/product-docs-source-links.test.ts',
    'scripts/__tests__/repo-docs-hygiene.test.ts',
  ];

  test('a docs-only diff selects the live-docs suites, names its evidence, and does not defer', () => {
    for (const path of [DOC, 'docs/guide.md', 'docs/design/new-note.md']) {
      const selection = select([path]);
      expect(selection.lanes, path).toEqual([]);
      expect(selection.escalated, path).toBe(false);
      expect(selection.relatedPaths, path).toEqual([]);
      expect(
        selection.tests.map(({ path: test }) => test),
        path,
      ).toEqual(expect.arrayContaining(DOC_SUITES));
      const reasons = selection.tests
        .flatMap(({ reasons }) => reasons)
        .join(' ');
      expect(reasons, path).toContain('docs:reference:gate');
      expect(reasons, path).toContain('docs:links:check');
    }
  });

  test('an SDK change with its reference doc keeps the SDK related selection', () => {
    const alone = select([SDK]);
    const mixed = select([SDK, DOC]);
    expect(mixed.lanes).toEqual([]);
    expect(mixed.escalated).toBe(false);
    expect(mixed.relatedPaths).toEqual(alone.relatedPaths);
    expect(mixed.tests.map(({ path }) => path)).toEqual(
      expect.arrayContaining([
        ...alone.tests.map(({ path }) => path),
        ...DOC_SUITES,
      ]),
    );
  });

  test('a source-only Starter registry change plans documentation and discovered behavior without deferral', async () => {
    const registry = 'src-server/services/starter-work/starter-registry.ts';
    const behavioralSuites = [
      'src-server/services/starter-work/__tests__/starter-registry.test.ts',
      'src-server/routes/__tests__/starter-work.routes.test.ts',
      'src-server/routes/orchestration/__tests__/task-dispatch-full-access.routes.test.ts',
    ];
    const selection = select([registry]);
    expect(selection.relatedPaths).toEqual([registry]);
    expect(selection.tests.map(({ path }) => path)).toContain(
      'scripts/__tests__/documentation-foundations.test.ts',
    );
    const discoverRelatedFiles = vi.fn(async () => behavioralSuites);
    const plan = await planChangedVerificationShards('HEAD', {
      root: process.cwd(),
      changedPathsFn: () => ({ mergeBase: 'HEAD', paths: [registry] }),
      discoverRelatedFiles,
    });
    expect(discoverRelatedFiles).toHaveBeenCalledWith(
      process.cwd(),
      [registry],
      expect.objectContaining({ base: 'HEAD' }),
    );
    expect(plan.groups.flatMap(({ files }) => files)).toEqual(
      expect.arrayContaining([
        'scripts/__tests__/documentation-foundations.test.ts',
        ...behavioralSuites,
      ]),
    );
    expect(plan.deferredLanes).toEqual([]);
    expect(plan.mergeQueueRegressionPaths).toEqual([]);
    expect(plan.escalated).toBe(false);
    expect(plan.emptyRelatedSelection).toBeUndefined();
  });

  test('a docs change beside a truly unknown path still defers', () => {
    const selection = select([DOC, 'docs-private/notes.bin']);
    expect(selection.escalated).toBe(true);
    expect(selection.lanes.map(({ id }) => id)).toEqual(['ci-fast']);
  });

  test('end to end, a docs-only diff runs its suites and completes', async () => {
    const result = await runChangedVerification(['--base=origin/main'], {
      root: process.cwd(),
      run: reportedRun(),
      changedPathsFn: () => ({ mergeBase: 'base-sha', paths: [DOC] }),
      collectProvenance: provenance,
      writeReceipt: vi.fn(),
    });
    expect(result.selection.lanes).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(result.receipt.terminal.status).toBe('completed');
    const commands = result.executed.flatMap((execution) => execution.command);
    for (const suite of DOC_SUITES) expect(commands).toContain(`./${suite}`);
  });
});

describe('documentation framework affected coverage', () => {
  test.each([
    'scripts/check-documentation-freshness.mjs',
    'scripts/lib/review-binding.mjs',
    'scripts/generate-station-docs.mjs',
    'scripts/__tests__/helpers/documentation-freshness-fixture.ts',
    'scripts/__tests__/documentation-review-notes.test.ts',
    'schemas/documentation-review.schema.json',
    '.github/workflows/docs-freshness-sweep.yml',
  ])('%s retains all fixture suites outside the repeated docs gate', (path) => {
    const selection = selectChangedVerification([path]);
    expect(
      selection.tests.map((entry: { path: string }) => entry.path),
    ).toEqual(expect.arrayContaining(DOCS_FRAMEWORK_TESTS));
  });

  test.each([
    'package.json',
    'pnpm-lock.yaml',
    'vitest.config.ts',
    'vitest.setup.ts',
  ])(
    '%s requires full framework qualification without displacing inline evidence',
    (path) => {
      const selection = selectChangedVerification([path]);
      expect(selection.lanes.map((lane: { id: string }) => lane.id)).toContain(
        'test-full',
      );
    },
  );

  test('an unrelated source edit does not repeat documentation framework fixtures', () => {
    const selection = selectChangedVerification([
      'src-server/unrelated-owner.ts',
    ]);
    const selectedTests = selection.tests.map(
      (entry: { path: string }) => entry.path,
    );
    for (const framework of DOCS_FRAMEWORK_TESTS)
      expect(selectedTests).not.toContain(framework);
  });

  test('unknown and empty diffs still escalate instead of claiming no affected tests', () => {
    const unknown = selectChangedVerification([
      'new-tooling/unknown-validator.xyz',
    ]);
    expect(unknown.escalated).toBe(true);
    expect(unknown.lanes.map((lane: { id: string }) => lane.id)).toContain(
      'ci-fast',
    );
    const empty = selectChangedVerification([]);
    expect(empty.escalated).toBe(true);
    expect(empty.lanes.map((lane: { id: string }) => lane.id)).toContain(
      'test-full',
    );
  });
});

describe('an escalated path also runs its near importers in the hosted plan (#5010)', () => {
  // No edge names a test for this path, so whatever the plan runs for it is
  // the near-importer rule's doing.
  const SHARED = 'packages/shared/src/ports.ts';
  const NEAR = [
    'packages/shared/src/__tests__/ports.test.ts',
    'scripts/__tests__/channel-ports.test.ts',
  ];
  const names = (count: number, prefix = 's') =>
    Array.from(
      { length: count },
      (_, index) => `src/${prefix}${index}.test.ts`,
    );
  type Report = {
    path: string;
    inGraph: boolean;
    depth1Count: number;
    depth2Count: number;
    depth1?: string[];
    depth2?: string[];
  };
  const report = (
    path: string,
    depth1: string[],
    depth2: string[],
  ): Report => ({
    path,
    inGraph: true,
    depth1Count: depth1.length,
    depth2Count: depth2.length,
    depth1,
    depth2,
  });

  // Answers discovery as the child would: no related files, and the given
  // report for the seeds it was asked about.
  function fakeDiscovery(answer: (seeds: string[]) => Report[]) {
    return vi.fn(
      async (
        _root: string,
        _paths: string[],
        options?: {
          escalatedSeeds?: string[];
          onEscalatedImporters?: (entries: Report[]) => void;
        },
      ) => {
        if (options?.escalatedSeeds?.length)
          options.onEscalatedImporters?.(answer(options.escalatedSeeds));
        return [];
      },
    );
  }
  const plan = (
    paths: string[],
    discoverRelatedFiles: ReturnType<typeof fakeDiscovery>,
  ) =>
    planChangedVerificationShards('HEAD', {
      root: process.cwd(),
      changedPathsFn: () => ({ mergeBase: 'HEAD', paths }),
      discoverRelatedFiles,
      headSha: 'c'.repeat(40),
      assertDependencyProvenance: () => ({}),
    });
  const files = (planned: { groups: Array<{ files: string[] }> }) =>
    planned.groups.flatMap((group) => group.files);
  const ciFastReasons = (planned: {
    deferredLanes: Array<{ id: string; reasons: string[] }>;
  }) => planned.deferredLanes.find((lane) => lane.id === 'ci-fast')?.reasons;

  test('hosted planning follows a browser fixture through the sheet to the changed card', async () => {
    const planned = await plan(
      ['src-ui/src/components/chat-dock/SessionContextCard.tsx'],
      fakeDiscovery(() => []),
    );
    expect(files(planned)).toContain(
      'src-ui/src/__tests__/session-context-popover.browser.test.tsx',
    );
    expect(files(planned)).not.toContain(
      'src-ui/src/__tests__/toast-swipe.browser.test.tsx',
    );
  });

  test('two edges up to 100 suites, else one edge up to 100; an empty set is not selected', () => {
    expect(ESCALATED_IMPORTER_LIMITS).toEqual({ depth1: 100, depth2: 100 });
    const [two, one, over, empty, unreached, absent] = decideEscalatedImporters(
      [
        report('a.ts', names(3), names(100)),
        report('b.ts', names(100), names(101)),
        report('c.ts', names(101), names(101)),
        // re-exported through a barrel: wide at two edges, nothing direct
        report('d.ts', [], names(140)),
        report('e.ts', [], []),
        {
          path: 'f.ts',
          inGraph: false,
          depth1Count: 0,
          depth2Count: 0,
          depth1: [],
          depth2: [],
        },
      ],
    );
    expect(two).toMatchObject({ disposition: 'selected', depth: 2 });
    expect(two?.tests).toHaveLength(100);
    expect(one).toMatchObject({ disposition: 'selected', depth: 1 });
    expect(one?.tests).toHaveLength(100);
    // Over both limits: nothing selected, not the first 100.
    expect(over).toMatchObject({
      disposition: 'deferred',
      depth: null,
      tests: [],
    });
    expect(over?.reason).toBe(
      `${ESCALATED_IMPORTER_DEFERRAL_REASON}: c.ts (101 import it directly, above 100)`,
    );
    expect(empty).toMatchObject({
      disposition: 'no-suite-within-bound',
      tests: [],
    });
    expect(empty?.reason).toBe(
      `${ESCALATED_IMPORTER_UNCOVERED_REASON}: d.ts (140 within two imports, above 100; none directly)`,
    );
    expect(unreached).toMatchObject({ disposition: 'no-suite-within-bound' });
    expect(unreached?.reason).toBe(
      `${ESCALATED_IMPORTER_UNCOVERED_REASON}: e.ts (none within two imports)`,
    );
    expect(absent).toMatchObject({ disposition: 'not-in-graph', tests: [] });
    expect(absent?.reason).toBe(`${ESCALATED_IMPORTER_ABSENT_REASON}: f.ts`);
  });

  test('the total cap counts the union not otherwise planned, and above it adds none', () => {
    expect(ESCALATED_IMPORTER_TOTAL_CAP).toBe(250);
    const a = names(100, 'a');
    // b shares 25 suites with a: the union counts them once.
    const b = [...a.slice(0, 25), ...names(75, 'b')];
    const planned = 'src/planned.test.ts';
    const decide = (extra: number) => {
      const c = [planned, ...names(extra, 'c')];
      return decideEscalatedImporters([
        report('a.ts', [], a),
        report('b.ts', [], b),
        report('c.ts', [], c),
      ]);
    };
    const atCap = capEscalatedImporters(decide(75), [planned]);
    expect(atCap.added).toHaveLength(250);
    expect(atCap.suites).toHaveLength(251);
    expect(atCap.reason).toBeUndefined();
    const over = capEscalatedImporters(decide(76), [planned]);
    expect(over).toMatchObject({ suites: [], added: [] });
    expect(over.reason).toBe(
      `${ESCALATED_IMPORTER_CAP_REASON}: 251 not otherwise planned, above 250`,
    );
    expect(over.decisions.map(({ disposition }) => disposition)).toEqual([
      'over-total-cap',
      'over-total-cap',
      'over-total-cap',
    ]);
  });

  test('within the bound, the plan adds them and keeps the ci-fast deferral', async () => {
    const discovery = fakeDiscovery((seeds) =>
      seeds.map((path) => report(path, NEAR, NEAR)),
    );
    const planned = await plan([SHARED], discovery);
    expect(discovery.mock.calls[0]?.[2]?.escalatedSeeds).toEqual([SHARED]);
    expect(files(planned)).toEqual([...NEAR].sort());
    expect(ciFastReasons(planned)).toEqual([`escalation: ${SHARED}`]);
    expect(planned.escalated).toBe(true);
    expect(planned.escalatedImporters).toEqual({
      limits: { depth1: 100, depth2: 100 },
      totalCap: 250,
      suites: 2,
      added: 2,
      paths: [
        {
          path: SHARED,
          disposition: 'selected',
          depth: 2,
          depth1Count: 2,
          depth2Count: 2,
          suites: 2,
        },
      ],
    });
  });

  test('over the bound, the plan runs none of them and says why', async () => {
    const discovery = fakeDiscovery((seeds) =>
      seeds.map((path) => ({
        path,
        inGraph: true,
        depth1Count: 101,
        depth2Count: 400,
      })),
    );
    const planned = await plan([SHARED], discovery);
    expect(planned.fileCount).toBe(0);
    expect(ciFastReasons(planned)).toEqual([
      `${ESCALATED_IMPORTER_DEFERRAL_REASON}: ${SHARED} (101 import it directly, above 100)`,
      `escalation: ${SHARED}`,
    ]);
    expect(planned.escalatedImporters?.paths).toEqual([
      {
        path: SHARED,
        disposition: 'deferred',
        depth: null,
        depth1Count: 101,
        depth2Count: 400,
        suites: 0,
      },
    ]);
  });

  test('a path with no suite within the bound is named, not counted as planned', async () => {
    const discovery = fakeDiscovery((seeds) =>
      seeds.map((path) => ({
        path,
        inGraph: true,
        depth1Count: 0,
        depth2Count: 140,
        depth1: [],
      })),
    );
    const planned = await plan([SHARED], discovery);
    expect(planned.fileCount).toBe(0);
    expect(ciFastReasons(planned)).toContain(
      `${ESCALATED_IMPORTER_UNCOVERED_REASON}: ${SHARED} (140 within two imports, above 100; none directly)`,
    );
    expect(planned.escalatedImporters?.paths[0]).toMatchObject({
      disposition: 'no-suite-within-bound',
      suites: 0,
    });
  });

  test.each([
    [250, 250],
    [251, 0],
  ])(
    'a plan whose seeds would add %i suites adds %i',
    async (total, expected) => {
      const seeds = [
        'packages/contracts/src/presence.ts',
        'packages/shared/src/ports.ts',
        'packages/shared/src/product-telemetry.ts',
      ];
      // Real suites, so the plan can validate and partition them: the test
      // files the recorded incident diffs touched that still exist (a list,
      // not a walk of the tree).
      const incidents: Record<string, { paths: string[] }> = JSON.parse(
        readFileSync(
          join(
            process.cwd(),
            'scripts/__tests__/fixtures/test-impact-incidents/changed-paths.json',
          ),
          'utf8',
        ),
      );
      const suites = [
        ...new Set(
          Object.values(incidents).flatMap(({ paths }) =>
            paths.filter(
              (path) =>
                /\.test\.tsx?$/.test(path) &&
                !path.startsWith('tests/') &&
                existsSync(join(process.cwd(), path)),
            ),
          ),
        ),
      ]
        .sort()
        .slice(0, total);
      expect(suites).toHaveLength(total);
      const sizes = [100, 100, total - 200];
      const discovery = fakeDiscovery((asked) =>
        asked.map((path, index) => {
          const own = suites.slice(
            sizes.slice(0, index).reduce((sum, size) => sum + size, 0),
            sizes.slice(0, index + 1).reduce((sum, size) => sum + size, 0),
          );
          return report(path, own, own);
        }),
      );
      const planned = await plan(seeds, discovery);
      expect(planned.fileCount).toBe(expected);
      expect(planned.escalatedImporters?.added).toBe(expected);
      const capReasons = (ciFastReasons(planned) ?? []).filter(
        (reason: string) => reason.startsWith(ESCALATED_IMPORTER_CAP_REASON),
      );
      expect(capReasons).toEqual(
        expected
          ? []
          : [
              `${ESCALATED_IMPORTER_CAP_REASON}: 251 not otherwise planned, above 250`,
            ],
      );
    },
  );

  test('a non-escalated path asks for no importers and adds nothing', async () => {
    const path = 'scripts/lib/learning-markdown.mjs';
    const discovery = fakeDiscovery(() => {
      throw new Error('no escalated seed was expected');
    });
    const planned = await plan([path], discovery);
    expect(discovery.mock.calls[0]?.[2]?.escalatedSeeds).toBeUndefined();
    expect(planned.escalatedImporters).toBeUndefined();
    const { executionSelection } = prepareChangedSelection('HEAD', {
      root: process.cwd(),
      changedPathsFn: () => ({ mergeBase: 'HEAD', paths: [path, SHARED] }),
      preserveMappedTargets: true,
    });
    expect(executionSelection.escalatedSeeds).toEqual([SHARED]);
  });

  test('escalated paths with no importer graph are counted and named', async () => {
    const DELETED = 'packages/shared/src/no-such-module.ts';
    const WORKFLOW = 'pnpm-workspace.yaml';
    const discovery = fakeDiscovery((seeds) =>
      seeds.map((path) => report(path, NEAR, NEAR)),
    );
    const planned = await plan([SHARED, DELETED, WORKFLOW], discovery);
    expect(discovery.mock.calls[0]?.[2]?.escalatedSeeds).toEqual([SHARED]);
    expect(
      planned.escalatedImporters?.paths.map(
        ({ path, disposition }: { path: string; disposition: string }) => [
          path,
          disposition,
        ],
      ),
    ).toEqual([
      [DELETED, 'absent'],
      [SHARED, 'selected'],
      [WORKFLOW, 'not-importable'],
    ]);
  });

  test('a failing child fails an escalated-only plan, naming the importer query', async () => {
    const run = vi.fn(async () => ({
      status: 1,
      signal: null,
      stdout: '',
      stderr: 'vite exploded',
      launch: { attempted: true, started: true },
      cleanup: { status: 'not_required', survivingOwnedChildren: 0 },
    }));
    await expect(
      planChangedVerificationShards('HEAD', {
        root: process.cwd(),
        changedPathsFn: () => ({ mergeBase: 'HEAD', paths: [SHARED] }),
        run,
        headSha: 'c'.repeat(40),
        assertDependencyProvenance: () => ({}),
      }),
    ).rejects.toThrow(
      'Related Vitest discovery failed: vite exploded (with the escalated-importer query for 1 path(s))',
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('discovery hands the child its seeds and refuses a malformed report', async () => {
    const seed = 'packages/shared/src/ports.ts';
    const answer = (escalatedImporters: unknown) =>
      vi.fn(async () => ({
        status: 0,
        signal: null,
        stdout: JSON.stringify({
          files: [],
          globalTriggeredPaths: [],
          escalatedImporters,
        }),
        stderr: '',
        launch: { attempted: true, started: true },
        cleanup: { status: 'not_required', survivingOwnedChildren: 0 },
      }));
    const discover = (run: ReturnType<typeof answer>) => {
      let reports: unknown;
      return discoverRelatedTestFiles(process.cwd(), [], {
        run,
        deferGlobalTriggers: true,
        escalatedSeeds: [seed],
        onEscalatedImporters: (entries) => {
          reports = entries;
        },
      }).then((related) => ({ related, reports }));
    };
    const absolute = join(process.cwd(), seed);
    const good = answer({
      tests: ['b.test.ts', 'a.test.ts'],
      seeds: [
        {
          seed: absolute,
          inGraph: true,
          depth1Count: 1,
          depth2Count: 2,
          depth1: [1],
          depth2: [0, 1],
        },
      ],
    });
    await expect(discover(good)).resolves.toEqual({
      related: [],
      reports: [
        {
          path: seed,
          inGraph: true,
          depth1Count: 1,
          depth2Count: 2,
          depth1: ['a.test.ts'],
          depth2: ['a.test.ts', 'b.test.ts'],
        },
      ],
    });
    const args = good.mock.calls[0]?.[1] as string[];
    expect(args).toContain(
      `--escalated-importers=${JSON.stringify({ seeds: [absolute], limits: { depth1: 100, depth2: 100 } })}`,
    );
    for (const malformed of [
      undefined,
      // a count with no list
      {
        tests: [],
        seeds: [
          { seed: absolute, inGraph: true, depth1Count: 1, depth2Count: 1 },
        ],
      },
      // a list over its limit
      {
        tests: [],
        seeds: [
          {
            seed: absolute,
            inGraph: true,
            depth1Count: 0,
            depth2Count: 101,
            depth1: [],
            depth2: [],
          },
        ],
      },
      // another seed
      {
        tests: [],
        seeds: [
          {
            seed: `${absolute}x`,
            inGraph: true,
            depth1Count: 0,
            depth2Count: 0,
            depth1: [],
            depth2: [],
          },
        ],
      },
      // importers of a file the graph does not hold
      {
        tests: ['a.test.ts'],
        seeds: [
          {
            seed: absolute,
            inGraph: false,
            depth1Count: 1,
            depth2Count: 1,
            depth1: [0],
            depth2: [0],
          },
        ],
      },
    ])
      await expect(discover(answer(malformed))).rejects.toThrow(
        /Invalid escalated importer discovery metadata.*escalated-importer query/,
      );
  });
});

describe('push-gateway pin parity selection (#7121)', () => {
  const PIN_SUITE = 'deploy/push-gateway/test/apns-token.test.ts';
  const GATEWAY_MANIFEST = 'deploy/push-gateway/package.json';
  const root = process.cwd();

  // The base side of #7121's signing-library bump.
  function beforeBump(path: string): string | null {
    const absolute = join(root, path);
    if (!existsSync(absolute)) return null;
    const text = readFileSync(absolute, 'utf8');
    if (path === 'package.json' || path === GATEWAY_MANIFEST) {
      const manifest = JSON.parse(text);
      const section =
        path === 'package.json' ? 'devDependencies' : 'dependencies';
      for (const name of ['@noble/curves', '@noble/hashes']) {
        expect(manifest[section]?.[name], name).toBeDefined();
        manifest[section][name] = '2.5.0';
      }
      return `${JSON.stringify(manifest, null, 2)}\n`;
    }
    if (path === 'pnpm-lock.yaml')
      return text.replace(
        /('@noble\/(?:curves|hashes)':\n\s+specifier: )[^\n]+(\n\s+version: )[^\n]+/g,
        (_match, specifier: string, version: string) =>
          `${specifier}2.5.0${version}2.5.0`,
      );
    return text;
  }

  const hosted = (paths: readonly string[]) =>
    prepareChangedSelection('HEAD', {
      root,
      changedPathsFn: () => ({ mergeBase: 'HEAD', paths: [...paths] }),
      readBaseFile: beforeBump,
      preserveMappedTargets: true,
    });
  const executed = (result: ReturnType<typeof hosted>) =>
    result.executionSelection.tests.map(
      (entry: { path: string }) => entry.path,
    );
  const lanes = (result: ReturnType<typeof hosted>) =>
    Object.fromEntries(
      result.selection.lanes.map((lane: { id: string; reasons: string[] }) => [
        lane.id,
        lane.reasons,
      ]),
    ) as Record<string, string[]>;

  // `git diff --name-only --no-renames 4d76e11d88ca^1 4d76e11d88ca`: both
  // sides of the renamed patch, as the queue planner counted them.
  const INCIDENT = [
    'config/dependency-lifecycle-allowlist.json',
    'docs/conformance/station-runtime-conformance.json',
    'docs/conformance/station-runtime-conformance.md',
    'docs/conformance/tool-policy-delivery.md',
    'docs/design/ai-sdk-engine-consolidation.md',
    'docs/design/ai-sdk-engine.md',
    'docs/design/conduit-runtime-integration.md',
    'docs/guides/dependency-security.md',
    'docs/guides/development.md',
    'docs/learn/review-ledger/notes/20261229T022112.299Z-c2d82de5e71f.json',
    'docs/learn/review-ledger/notes/20261229T022758.227Z-5fc813ed66cd.json',
    'docs/learn/review-ledger/notes/20261229T051612.804Z-780d297635d4.json',
    'docs/learn/review-ledger/records/docs/architecture/module-map.md.json',
    'docs/learn/review-ledger/records/docs/conformance/tool-policy-delivery.md.json',
    'docs/learn/review-ledger/records/docs/guides/desktop-build.md.json',
    'docs/learn/review-ledger/records/docs/guides/development.md.json',
    'docs/learn/review-ledger/records/examples/mcp-ui-demo/README.md.json',
    'docs/reference/cedar-policy.md',
    'examples/builder-delivery-viewer/package.json',
    'examples/fieldwork-review/package.json',
    'package.json',
    'packages/basis-pane/package.json',
    'packages/board-pane/package.json',
    'packages/cli/package.json',
    'packages/cli/src/__tests__/bundle.test.ts',
    'packages/connect/package.json',
    'packages/sdk/package.json',
    'packages/shared/package.json',
    'packages/telemetry-broker/package.json',
    'packaging/licenses/cedar/README.md',
    'patches/modelcontextprotocol-client-2.5.0.patch',
    'patches/modelcontextprotocol-client-2.6.0.patch',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'scripts/__tests__/classify-ci-change.test.ts',
    'scripts/__tests__/release-sbom-generation.test.ts',
    'src-server/runtime/frameworks/__tests__/__fixtures__/voltagent-stream-finish-flush.mts',
    'src-server/runtime/frameworks/__tests__/voltagent-stream-finish-flush.process.test.ts',
  ];

  test('the hosted selection for the #7121 diff runs the pin suite', () => {
    expect(INCIDENT).toHaveLength(38);
    const result = hosted(INCIDENT);
    expect(result.selection.escalated).toBe(true);
    expect(lanes(result)['ci-fast']).toEqual(
      expect.arrayContaining([
        'escalation: package.json',
        'escalation: pnpm-lock.yaml',
        'escalation: patches/modelcontextprotocol-client-2.5.0.patch',
        'escalation: patches/modelcontextprotocol-client-2.6.0.patch',
      ]),
    );
    expect(lanes(result)['test-full']).toContain(
      'documentation validator framework runtime qualification: package.json',
    );
    expect(executed(result)).toEqual(
      expect.arrayContaining([
        PIN_SUITE,
        'scripts/__tests__/public-doc-contract-examples.test.ts',
        'scripts/__tests__/basis-mcp-apps.test.ts',
      ]),
    );
  });

  test('a root manifest change keeps its escalation and readers', () => {
    const result = hosted(['package.json']);
    expect(result.selection.escalated).toBe(true);
    expect(Object.keys(lanes(result))).toEqual(['ci-fast', 'test-full']);
    expect(lanes(result)['ci-fast']).toContain('escalation: package.json');
    expect(result.selection.relatedPaths).toEqual([]);
    expect(result.executionSelection.escalatedSeeds).toEqual(['package.json']);
    expect(executed(result)).toEqual(
      expect.arrayContaining([
        PIN_SUITE,
        'scripts/__tests__/public-doc-contract-examples.test.ts',
        'scripts/__tests__/basis-mcp-apps.test.ts',
      ]),
    );
  });

  test('a gateway manifest change keeps its escalation', () => {
    const result = hosted([GATEWAY_MANIFEST]);
    expect(result.selection.escalated).toBe(true);
    expect(lanes(result)).toEqual({
      'ci-fast': [`unknown changed path: ${GATEWAY_MANIFEST}`],
    });
    expect(result.selection.relatedPaths).toEqual([]);
    expect(executed(result)).toContain(PIN_SUITE);
  });

  test('changing both manifests runs the pin suite once', () => {
    const result = hosted(['package.json', GATEWAY_MANIFEST]);
    expect(result.selection.escalated).toBe(true);
    expect(lanes(result)['ci-fast']).toEqual(
      expect.arrayContaining([
        'escalation: package.json',
        `unknown changed path: ${GATEWAY_MANIFEST}`,
      ]),
    );
    expect(result.selection.relatedPaths).toEqual([]);
    const entries = result.executionSelection.tests.filter(
      (entry: { path: string }) => entry.path === PIN_SUITE,
    );
    expect(entries).toHaveLength(1);
    expect(
      entries[0].reasons.map((reason: string) => reason.split(': ').at(-1)),
    ).toEqual([GATEWAY_MANIFEST, 'package.json']);
  });

  test('unrelated manifests and gateway files do not select it', () => {
    const sdk = executed(hosted(['packages/sdk/package.json']));
    expect(sdk).toContain('packages/sdk/src/__tests__/publicBarrel.test.ts');
    expect(sdk).not.toContain(PIN_SUITE);
    for (const path of [
      'deploy/telemetry-worker/package.json',
      'deploy/push-gateway/README.md',
      'pnpm-lock.yaml',
    ]) {
      expect(existsSync(join(root, path)), path).toBe(true);
      expect(executed(hosted([path])), path).not.toContain(PIN_SUITE);
    }
  });
});
