/**
 * #3149: pull requests whose fast-checks plan did not run a suite they broke,
 * found first by scheduled qualification. Each case runs the REAL selector
 * (`prepareChangedSelection` over the real manifest and the real tree) on the
 * incident's own changed-path list, recorded from `git diff --name-only
 * <merge>^1 <merge>` in fixtures/test-impact-incidents/changed-paths.json, and
 * asserts the broken suite is selected. Suite paths are spelled out here, not
 * read from the manifest under test.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  configuredVitestEnvironment,
  vitestEnvironmentSuites,
} from '../lib/dependency-change-scan.mjs';
import {
  planChangedVerificationShards,
  prepareChangedSelection,
} from '../run-changed-verification.mjs';
import { FAST_STATIC_COMMANDS } from '../run-ci-fast.mjs';
import {
  dependencyChangeEdges,
  REPO_SCAN_SUITES,
} from '../test-impact-manifest.mjs';

const root = process.cwd();
const incidents: Record<string, { merge: string; paths: string[] }> =
  JSON.parse(
    readFileSync(
      join(
        root,
        'scripts/__tests__/fixtures/test-impact-incidents/changed-paths.json',
      ),
      'utf8',
    ),
  );

const head = (path: string): string | null => {
  const absolute = join(root, path);
  return existsSync(absolute) ? readFileSync(absolute, 'utf8') : null;
};

function select(
  paths: readonly string[],
  readBaseFile: (path: string) => string | null = head,
  preserveMappedTargets = false,
) {
  return prepareChangedSelection('incident', {
    root,
    changedPathsFn: () => ({ mergeBase: 'incident-base', paths: [...paths] }),
    readBaseFile,
    preserveMappedTargets,
  });
}

const selected = (result: ReturnType<typeof select>) =>
  result.selection.tests.map((entry: { path: string }) => entry.path);
const executed = (result: ReturnType<typeof select>) =>
  result.executionSelection.tests.map((entry: { path: string }) => entry.path);

// Every test or lane reason a dependency-change edge contributed.
const dependencyReasons = (result: ReturnType<typeof select>) =>
  [...result.selection.tests, ...result.selection.lanes]
    .flatMap((entry: { reasons: string[] }) => entry.reasons)
    .filter((reason: string) =>
      /dependency .*\(#3149\)|import this changed dependency/.test(reason),
    );

describe('dispatch-scope contract dependencies (#3335)', () => {
  const guard =
    'src-server/runtime/routes/__tests__/runtime-routes-station-control-dispatch-scope.test.ts';

  test.each([
    'packages/contracts/src/execution-preparation.ts',
    'packages/contracts/src/execution-target.ts',
  ])('retains the posture guard when only %s changes', (path) => {
    for (const hosted of [false, true]) {
      const result = select([path], head, hosted);
      expect(executed(result)).toContain(guard);
      expect(result.selection.lanes).toContainEqual(
        expect.objectContaining({ id: 'ci-fast' }),
      );
    }
  });

  test('an unrelated high-fanout contract keeps the guard out of its explicit selection', () => {
    const result = select(['packages/contracts/src/agent.ts']);
    expect(executed(result)).not.toContain(guard);
    expect(result.selection.lanes).toContainEqual(
      expect.objectContaining({ id: 'ci-fast' }),
    );
  });
});

describe('Nightly regressions outside the import graph', () => {
  test.each([
    [
      'packages/contracts/src/engine-capability-matrix.ts',
      'src-server/providers/__tests__/engine-durability-profile.test.ts',
    ],
    [
      'tests/gallery-screen-sources.json',
      'scripts/__tests__/gallery-screen-coverage.test.ts',
    ],
    [
      'src-ui/src/pages/AppearancePage.tsx',
      'src-ui/src/__tests__/appearance-page-keyboard.test.ts',
    ],
    [
      'src-ui/src/hooks/useAppearanceStudioEnabled.ts',
      'src-ui/src/__tests__/appearance-page-keyboard.test.ts',
    ],
    [
      'src-server/security/confinement/__tests__/seatbelt.process.test.ts',
      'scripts/__tests__/check-required-tests-ran.test.ts',
    ],
    [
      'src-server/security/confinement/__tests__/bubblewrap.process.test.ts',
      'scripts/__tests__/check-required-tests-ran.test.ts',
    ],
    [
      'src-ui/src/views/project-settings/OverviewNotificationsSection.tsx',
      'src-ui/src/__tests__/project-settings.browser.test.tsx',
    ],
    [
      'src-ui/src/views/ProjectSettingsView.tsx',
      'src-ui/src/__tests__/project-settings.browser.test.tsx',
    ],
    [
      'docs/reference/play-data-safety.md',
      'src-server/services/__tests__/privacy-inventory.test.ts',
    ],
    [
      'docs/privacy-policy.md',
      'src-server/services/__tests__/privacy-inventory.test.ts',
    ],
    [
      'src-desktop/gen/apple/PrivacyInfo.xcprivacy',
      'src-server/services/__tests__/privacy-inventory.test.ts',
    ],
    [
      'src-ui/src/components/refresh/ListRefresh.css',
      'src-ui/src/__tests__/inbox-swipe.browser.test.tsx',
    ],
    [
      'src-ui/src/components/refresh/ListRefresh.tsx',
      'src-ui/src/__tests__/inbox-swipe.browser.test.tsx',
    ],
    [
      'src-server/adapters/node-pty-adapter.ts',
      'src-server/services/infra/__tests__/workload-resources.process.test.ts',
    ],
    [
      'src-server/services/infra/workload-resources.ts',
      'src-server/services/infra/__tests__/workload-resources.process.test.ts',
    ],
    ['docs/learn/atlas.js', 'scripts/__tests__/learning-atlas.browser.test.ts'],
    [
      'docs/learn/index.html',
      'scripts/__tests__/learning-atlas.browser.test.ts',
    ],
    [
      'scripts/lib/learning-markdown.mjs',
      'scripts/__tests__/learning-atlas.browser.test.ts',
    ],
    [
      'tests/interactive-workspace-performance-bridge.spec.ts',
      'scripts/__tests__/interactive-workspace-performance-host-gate.test.ts',
    ],
  ])('%s selects its executable contract %s', (path, suite) => {
    expect(executed(select([path], head, true))).toContain(suite);
  });
});

describe('#3200: a sibling dependency bump selects the suites importing it', () => {
  const FLOW_AGENTS = '@kontourai/flow-agents';
  const AGENT_POLICY =
    'src-server/services/agents/__tests__/agent-policy-service.test.ts';
  const BASE_VERSION = '6.4.0';

  // The base side of the bump: the real head files with flow-agents moved back
  // to an older version, so the fixture keeps the exact shape pnpm writes.
  function flowAgentsBase(path: string): string | null {
    const text = head(path);
    if (text === null) return null;
    if (path.endsWith('package.json')) {
      const manifest = JSON.parse(text);
      for (const section of ['dependencies', 'devDependencies'])
        if (manifest[section]?.[FLOW_AGENTS])
          manifest[section][FLOW_AGENTS] = BASE_VERSION;
      return `${JSON.stringify(manifest, null, 2)}\n`;
    }
    if (path === 'pnpm-lock.yaml') {
      const rewritten = text.replace(
        /('@kontourai\/flow-agents':\n\s+specifier: )[^\n]+(\n\s+version: )[^\n]+/g,
        `$1${BASE_VERSION}$2${BASE_VERSION}`,
      );
      expect(rewritten).not.toBe(text);
      return rewritten;
    }
    return text;
  }

  test('the incident diff selects agent-policy-service for the bump', () => {
    // The hosted fast-checks planner keeps every mapped target; the local
    // profile drops explicit tests above its 32-entry cap (#1911), which
    // this tree-dependent selection can cross as suites are added.
    const result = select(incidents['3200'].paths, flowAgentsBase, true);
    const entry = result.selection.tests.find(
      (test: { path: string }) => test.path === AGENT_POLICY,
    );
    expect(entry?.reasons.join('\n')).toContain(FLOW_AGENTS);
    // The incident escalates; explicit tests are what an escalated plan runs.
    expect(
      result.selection.lanes.map((lane: { id: string }) => lane.id),
    ).toContain('ci-fast');
    expect(executed(result)).toContain(AGENT_POLICY);
  });

  test('a lockfile-only bump of a direct dependency selects it too', () => {
    const result = select(['pnpm-lock.yaml'], flowAgentsBase);
    expect(executed(result)).toContain(AGENT_POLICY);
  });

  test('the same paths with no version change select nothing for it', () => {
    const result = select(['package.json', 'pnpm-lock.yaml'], head);
    expect(selected(result)).not.toContain(AGENT_POLICY);
    expect(dependencyReasons(result)).toEqual([]);
  });

  test('third-party and workspace bumps do not select external importers', () => {
    for (const [section, name] of [
      ['devDependencies', 'vitest'],
      ['dependencies', '@kontourai/station-sdk'],
    ]) {
      const result = select(['package.json'], (path) => {
        const manifest = JSON.parse(head(path) as string);
        manifest[section][name] = '0.0.1';
        return JSON.stringify(manifest);
      });
      expect(dependencyReasons(result), name).toEqual([]);
    }
  });
});

describe('#4631: a test-runtime environment bump runs the suites in that environment', () => {
  // The suites that failed in the queue for four unrelated pull requests
  // after jsdom 31 merged with them deferred (#4910/#4911). None imports
  // jsdom; each declares the jsdom environment in its docblock.
  const BROKEN = [
    'src-ui/src/__tests__/MCPToolUIFrame.test.tsx',
    'src-ui/src/__tests__/TaskRoomComposer.test.tsx',
    'src-ui/src/__tests__/settings-catalog-completeness.test.tsx',
  ];
  // A node-environment suite (no docblock; the root default is node).
  const NODE_SUITE = 'scripts/__tests__/run-ci-fast.test.ts';
  const runtimeReasons = (result: ReturnType<typeof select>) =>
    result.selection.tests
      .flatMap((entry: { reasons: string[] }) => entry.reasons)
      .filter((reason: string) => reason.includes('(#4631)'));

  // The base side: the real head files with jsdom moved back a major, in the
  // exact shape pnpm writes, as #4631's own diff moved it forward.
  function jsdomBase(path: string): string | null {
    const text = head(path);
    if (text === null) return null;
    if (path.endsWith('package.json')) {
      const manifest = JSON.parse(text);
      for (const section of ['dependencies', 'devDependencies'])
        if (manifest[section]?.jsdom) manifest[section].jsdom = '^29.1.1';
      return `${JSON.stringify(manifest, null, 2)}\n`;
    }
    if (path === 'pnpm-lock.yaml') {
      const rewritten = text.replace(
        /(\n {6}jsdom:\n {8}specifier: )[^\n]+(\n {8}version: )[^\n]+/g,
        '$1^29.1.1$2 29.1.1',
      );
      expect(rewritten).not.toBe(text);
      return rewritten;
    }
    return text;
  }

  test('the hosted plan runs every jsdom suite, and the deferral stays explicit', () => {
    const result = select(['package.json', 'pnpm-lock.yaml'], jsdomBase, true);
    for (const suite of BROKEN) expect(executed(result)).toContain(suite);
    expect(executed(result)).not.toContain(NODE_SUITE);
    const jsdomSuites = vitestEnvironmentSuites({ root }).get('jsdom') ?? [];
    // 1,362 jsdom suites when written; the bound only guards a derivation
    // that silently came back nearly empty.
    expect(jsdomSuites.length).toBeGreaterThan(1000);
    expect(executed(result)).toEqual(expect.arrayContaining(jsdomSuites));
    // The manifest edits still escalate: running the jsdom suites narrows
    // what the deferral leaves unrun, it does not discharge it.
    expect(
      result.selection.lanes.map((lane: { id: string }) => lane.id),
    ).toContain('ci-fast');
  });

  test('a lockfile-only jsdom bump selects them too', () => {
    const result = select(['pnpm-lock.yaml'], jsdomBase, true);
    for (const suite of BROKEN) expect(executed(result)).toContain(suite);
  });

  test('no version change, or a non-environment bump, selects none of them', () => {
    expect(runtimeReasons(select(['package.json', 'pnpm-lock.yaml']))).toEqual(
      [],
    );
    for (const [section, name] of [
      ['devDependencies', 'vitest'],
      ['devDependencies', 'react'],
    ]) {
      const result = select(['package.json'], (path) => {
        const manifest = JSON.parse(head(path) as string);
        expect(manifest[section]?.[name], name).toBeDefined();
        manifest[section][name] = '0.0.1';
        return JSON.stringify(manifest);
      });
      expect(runtimeReasons(result), name).toEqual([]);
    }
  });

  test('environments follow the docblock, then the configured default', () => {
    // Assembled, because Vitest reads this pragma anywhere in a test file's
    // text: spelled out here it would run this suite under jsdom.
    const pragma = (environment: string) =>
      `/** @vitest${'-'}environment ${environment} */\n`;
    const sources: Record<string, string> = {
      'a.test.ts': pragma('jsdom'),
      'b.test.ts': `// ${pragma('happy-dom')}`,
      'c.test.ts': '// no docblock\n',
      'd.test.ts': pragma('node'),
      'tests/e.spec.ts': pragma('jsdom'),
    };
    const suites = (defaultEnvironment: string) =>
      Object.fromEntries(
        vitestEnvironmentSuites({
          root,
          testFiles: Object.keys(sources),
          read: (path) => sources[path],
          defaultEnvironment,
        }),
      );
    expect(suites('node')).toEqual({
      jsdom: ['a.test.ts'],
      'happy-dom': ['b.test.ts'],
    });
    expect(suites('jsdom')).toEqual({
      jsdom: ['a.test.ts', 'c.test.ts'],
      'happy-dom': ['b.test.ts'],
    });
    expect(configuredVitestEnvironment(root)).toBe('node');
  });

  test('a config the scan cannot read exactly is refused, not guessed', () => {
    const config = (test: string) => () =>
      `import { defineConfig } from 'vitest/config';\nexport default defineConfig({ test: ${test} });\n`;
    expect(
      configuredVitestEnvironment(root, config("{ environment: 'jsdom' }")),
    ).toBe('jsdom');
    expect(configuredVitestEnvironment(root, config('{}'))).toBe('node');
    for (const test of [
      "{ environment: process.env.ENV ?? 'node' }",
      "{ environmentMatchGlobs: [['**/*.tsx', 'jsdom']] }",
      '{ projects: [] }',
      '{ ...shared }',
    ])
      expect(
        () => configuredVitestEnvironment(root, config(test)),
        test,
      ).toThrow(/test runtime: vitest\.config\.ts/);
  });
});

describe('#3251: CLI service entry points that compose shared modules', () => {
  const ENTRY_POINTS =
    'packages/cli/src/__tests__/service-dev-home-entry-points.test.ts';

  test('the incident diff runs the entry-point suite despite escalating', () => {
    const result = select(incidents['3251'].paths);
    expect(
      result.selection.lanes.map((lane: { id: string }) => lane.id),
    ).toContain('ci-fast');
    expect(executed(result)).toContain(ENTRY_POINTS);
  });

  // #4891's derived edges add ten suites for this diff's `lib.rs` change,
  // which takes it past the local profile's bound of 32 explicit tests.
  test('locally the suites only a native-literal edge selected go first; the hosted plan keeps them', () => {
    const NATIVE_ONLY = 'scripts/__tests__/native-release-config.test.ts';
    const local = select(incidents['3251'].paths);
    expect(selected(local).length).toBeGreaterThan(32);
    expect(selected(local)).toContain(NATIVE_ONLY);
    expect(executed(local)).not.toContain(NATIVE_ONLY);
    expect(executed(local).length).toBeGreaterThan(0);
    expect(
      executed(select(incidents['3251'].paths, undefined, true)),
    ).toContain(NATIVE_ONLY);
  });

  test('a shared host-owner claim change alone runs it', () => {
    const result = select(['packages/shared/src/instance-registry.ts']);
    expect(executed(result)).toContain(ENTRY_POINTS);
  });

  test('a service.ts change keeps its import graph, not just the docs check', () => {
    const result = select(['packages/cli/src/commands/service.ts']);
    expect(result.selection.relatedPaths).toContain(
      'packages/cli/src/commands/service.ts',
    );
    expect(selected(result)).toContain(
      'scripts/__tests__/native-recovery-docs.test.ts',
    );
  });
});

describe('#4935, #4999: a new Station home root and the dev-home seed', () => {
  // The seed suite imports the registry, but `packages/shared/` escalates,
  // which drops related discovery: both pull requests added a root and
  // reached main with this suite failing on 2026-11-16.
  const SEED = 'scripts/__tests__/seed-dev-home.test.ts';

  // The hosted shard plan keeps every mapped target; the local profile drops
  // them all past 32, and #4935's diff selects more than that.
  test.each(['4935', '4999'])(
    'the hosted plan for the #%s diff runs the seed suite despite escalating',
    (incident) => {
      const result = select(incidents[incident].paths, undefined, true);
      expect(
        result.selection.lanes.map((lane: { id: string }) => lane.id),
      ).toContain('ci-fast');
      expect(executed(result)).toContain(SEED);
    },
  );

  test('a registry change alone runs it', () => {
    const result = select([
      'packages/shared/src/station-home-store-registry.ts',
    ]);
    expect(executed(result)).toContain(SEED);
  });
});

describe('bundled registry changes (#7088)', () => {
  const route =
    'src-server/routes/plugins/__tests__/registry-app-facts.routes.test.ts';
  const registration =
    'src-server/providers/registries/__tests__/register-manifest-registry.test.ts';
  const discover = 'src-ui/src/views/apps/__tests__/DiscoverView.test.tsx';

  test('the hosted selection runs the route test on the original diff', () => {
    expect(executed(select(incidents['7088'].paths, head, true))).toContain(
      route,
    );
  });

  test('each shipped catalog selects its readers without expanding other examples', () => {
    for (const file of ['kontour.json', 'default.json']) {
      const tests = executed(select([`examples/registry/${file}`], head, true));
      expect(tests).toEqual(expect.arrayContaining([route, registration]));
      if (file === 'kontour.json') expect(tests).toContain(discover);
    }
    const other = executed(select(['examples/registry/README.md'], head, true));
    expect(other).not.toContain(route);
  });
});

describe('#5010: an escalated diff runs the suites near its escalated files', () => {
  // #5010 changed thirteen modules under packages/shared and packages/contracts
  // and reached main with these suites failing (main qualification run
  // 43925029422). Each imports a changed shared module directly, or through
  // one module, and the escalation skipped related discovery for both.
  const NEAR_IMPORTERS = [
    // packages/shared/src/product-telemetry.ts, one edge away
    'src-server/services/__tests__/usage-telemetry-service.test.ts',
    // packages/shared/src/prebuilt-archive.ts, one edge away
    'scripts/__tests__/accepted-release-parity.test.ts',
    // packages/shared/src/prebuilt-archive.ts, two edges away
    'src-server/routes/system/__tests__/archive-update-routes.test.ts',
  ];

  // Real related discovery (a Vitest child). Its timeout derives from this
  // deadline (less a 30 s reserve), so a loaded host waits up to 510 s
  // instead of failing at the 60 s floor, inside the test's own 600 s. On a
  // host at load 50, the #5010 discovery alone took over 190 s.
  const PLAN_TEST_TIMEOUT_MS = 600_000;
  const makeTempDir = trackTempDirs();
  const hostedPlan = (paths: readonly string[], planRoot = root) =>
    planChangedVerificationShards('HEAD', {
      root: planRoot,
      changedPathsFn: () => ({ mergeBase: 'HEAD', paths: [...paths] }),
      headSha: 'c'.repeat(40),
      discoveryDeadlineAt: Date.now() + PLAN_TEST_TIMEOUT_MS - 60_000,
      ...(planRoot === root ? {} : { assertDependencyProvenance: () => ({}) }),
    });

  test(
    'the hosted plan runs them, and still defers ci-fast for every escalated path',
    async () => {
      const plan = await hostedPlan(incidents['5010'].paths);
      const files = plan.groups.flatMap(
        (group: { files: string[] }) => group.files,
      );
      expect(files).toEqual(expect.arrayContaining(NEAR_IMPORTERS));
      const ciFast = plan.deferredLanes.find(
        (lane: { id: string }) => lane.id === 'ci-fast',
      );
      expect(ciFast?.reasons).toEqual(
        expect.arrayContaining([
          'escalation: packages/shared/src/prebuilt-archive.ts',
          'escalation: packages/shared/src/product-telemetry.ts',
        ]),
      );
      expect(plan.escalatedImporters?.paths).toContainEqual(
        expect.objectContaining({
          path: 'packages/shared/src/prebuilt-archive.ts',
          disposition: 'selected',
          depth: 2,
        }),
      );
      // Vite reports real paths; a seed named under a symlinked root must
      // still match them (it silently matched fewer when compared as given).
      const seed = 'packages/shared/src/product-telemetry.ts';
      const linked = join(makeTempDir('incident-symlinked-root-'), 'station');
      symlinkSync(root, linked);
      const entryFor = (planned: typeof plan) =>
        planned.escalatedImporters?.paths.find(
          (candidate: { path: string }) => candidate.path === seed,
        );
      const direct = entryFor(plan);
      expect(direct).toMatchObject({ disposition: 'selected' });
      expect(entryFor(await hostedPlan([seed], linked))).toEqual(direct);
    },
    2 * PLAN_TEST_TIMEOUT_MS,
  );

  test('the selection itself, and so the local profile, does not change', () => {
    const local = select(incidents['5010'].paths);
    expect(local.executionSelection).not.toHaveProperty('escalatedSeeds');
    expect(local.selection).not.toHaveProperty('escalationPaths');
    for (const suite of NEAR_IMPORTERS)
      expect(executed(local)).not.toContain(suite);
    const hosted = select(incidents['5010'].paths, undefined, true);
    expect(hosted.executionSelection.escalatedSeeds).toEqual(
      expect.arrayContaining([
        'packages/shared/src/prebuilt-archive.ts',
        'packages/shared/src/product-telemetry.ts',
      ]),
    );
    // A workflow has no importer graph to query.
    expect(hosted.executionSelection.escalatedSeeds).not.toContain(
      '.github/workflows/release.yml',
    );
  });

  test('#4904 deleted an escalated module: it is named absent, not queried', () => {
    const DELETED = 'packages/contracts/src/workspace-activity-pane.ts';
    expect(incidents['4904'].paths).toContain(DELETED);
    expect(existsSync(join(root, DELETED))).toBe(false);
    const hosted = select(incidents['4904'].paths, undefined, true);
    expect(hosted.executionSelection.escalatedSeeds).not.toContain(DELETED);
    expect(hosted.executionSelection.escalatedUnqueried).toContainEqual({
      path: DELETED,
      disposition: 'absent',
      depth: null,
      suites: 0,
    });
  });
});

describe('#4752: suites that boot the server and assert its exit status', () => {
  // #4752 changed the startup-refused status from 1 to 78 and updated one of
  // these suites; the other two failed first in main qualification. Each
  // boots `src-server/index.ts` as a child process, outside the import graph.
  const REFUSAL_SUITES = [
    'src-server/__tests__/managed-approval-ceiling.process.test.ts',
    'src-server/__tests__/managed-policy-startup.process.test.ts',
    'src-server/__tests__/managed-remote-clients.process.test.ts',
  ];

  test('the hosted plan for the incident diff runs every suite that asserts the refusal status', () => {
    expect(executed(select(incidents['4752'].paths, undefined, true))).toEqual(
      expect.arrayContaining(REFUSAL_SUITES),
    );
  });

  test.each([
    'src-server/index.ts',
    'packages/supervisor/src/protocol.ts',
    'src-server/runtime/bootstrap/managed-policy-boot.ts',
    'src-server/security/managed-approval-ceiling.ts',
    'src-server/security/managed-network-exposure.ts',
  ])('a change to %s alone runs them', (path) => {
    expect(executed(select([path]))).toEqual(
      expect.arrayContaining(REFUSAL_SUITES),
    );
  });
});

describe('#3114: security gates and the native platform boundary', () => {
  const AUTHORITY_OBSERVATION =
    'src-server/routes/system/__tests__/authority-observation.routes.test.ts';

  test('the incident diff selects the runtime security composition suite', () => {
    expect(selected(select(incidents['3114'].paths))).toContain(
      AUTHORITY_OBSERVATION,
    );
  });

  test('an escalated gate change still runs it', () => {
    const result = select([
      'src-server/runtime/bootstrap/account-bound-device-gate.ts',
      'packages/contracts/src/application-session.ts',
    ]);
    expect(executed(result)).toContain(AUTHORITY_OBSERVATION);
    const audience = select([
      'src-server/runtime/bootstrap/agent-audience-gate.ts',
      'packages/contracts/src/application-session.ts',
    ]);
    expect(executed(audience)).toContain(AUTHORITY_OBSERVATION);
    expect(executed(audience)).toContain(
      'src-server/runtime/routes/__tests__/runtime-routes-agent-audience.test.ts',
    );
  });

  test('every runtime bootstrap gate and a request-authority module select it', () => {
    const gates = readdirSync(join(root, 'src-server/runtime/bootstrap'))
      .filter((name) => /gate/.test(name) && /\.ts$/.test(name))
      .map((name) => `src-server/runtime/bootstrap/${name}`);
    expect(gates).toContain(
      'src-server/runtime/bootstrap/account-bound-device-gate.ts',
    );
    for (const path of [
      ...gates,
      'src-server/security/native-device-request-authority.ts',
    ])
      expect(selected(select([path])), path).toContain(AUTHORITY_OBSERVATION);
  });

  test('fast-checks statics run the renderer-wide native platform scan', () => {
    // No path edge can select the scan for every renderer file, so the
    // required statics run it directly.
    expect(FAST_STATIC_COMMANDS).toContainEqual([
      'npm',
      ['run', 'native-platform:ratchet'],
    ]);
    const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
      .scripts as Record<string, string>;
    expect(scripts['native-platform:ratchet']).toBe(
      'node scripts/native-platform-boundary.mjs',
    );
  });
});

describe('#3170: the SDK client portability scan', () => {
  const PORTABILITY =
    'packages/sdk/src/__tests__/client-entry-portability.test.ts';

  test('the incident diff selects it', () => {
    expect(selected(select(incidents['3170'].paths))).toContain(PORTABILITY);
  });

  test('it runs on every pull request as a repository scan', () => {
    // The incident escalated with more than 32 explicit tests, so its plan ran
    // none of them; the repo-scans job runs this suite regardless.
    expect(REPO_SCAN_SUITES).toContain(PORTABILITY);
  });
});

describe('dependency fan-out limit (#3149 review)', () => {
  // A package imported by more suites than the limit defers to the full lane
  // instead of naming them all; at the limit it still names each suite.
  const makeTempDir = trackTempDirs();
  function edgesFor(importers: number) {
    const fixture = makeTempDir('dependency-fanout-');
    const testFiles = Array.from(
      { length: importers },
      (_, index) => `src/__tests__/consumer-${index}.test.ts`,
    );
    mkdirSync(join(fixture, 'src', '__tests__'), { recursive: true });
    for (const file of testFiles)
      writeFileSync(
        join(fixture, file),
        "import { thing } from '@kontourai/fanout-fixture';\n",
      );
    const manifest = (version: string) =>
      JSON.stringify({
        dependencies: { '@kontourai/fanout-fixture': version },
      });
    return dependencyChangeEdges({
      root: fixture,
      paths: ['package.json'],
      readBase: () => manifest('1.0.0'),
      readHead: () => manifest('1.1.0'),
      testFiles,
    });
  }

  test('17 importers defer to test-full rather than naming every suite', () => {
    const [edge] = edgesFor(17);
    expect(edge?.deferredLanes).toEqual(['test-full']);
    expect(edge && 'tests' in edge ? edge.tests : undefined).toBeUndefined();
  });

  test('16 importers are each named', () => {
    const [edge] = edgesFor(16);
    expect(edge?.deferredLanes).toBeUndefined();
    expect(edge && 'tests' in edge ? edge.tests : []).toHaveLength(16);
  });
});
