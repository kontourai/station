import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { e2eManifest, listSpecFiles } from '../../tests/e2e-manifest.mjs';
import JourneyReporter, {
  assess,
  countCases,
  verdict as evaluateCounts,
  groups,
  journeyPlan,
  known,
  publicNames,
  suiteCommands,
} from '../browser-journeys.mjs';
import { record, render } from '../browser-journeys-report.mjs';
import { planParts, readManifest } from '../browser-specs-by-hand.mjs';

const temp = trackTempDirs();
const source = readFileSync('tests/e2e-manifest.mjs', 'utf8');
const read = (path: string) => readFileSync(path, 'utf8');
const manifest = journeyPlan(source, read);
const files = listSpecFiles();
const sha = 'a'.repeat(40);

const names = publicNames(manifest, manifest);
const reportEnv = {
  SOURCE: sha,
  OUTCOME: 'success',
  GITHUB_RUN_ATTEMPT: '1',
  NAMES: JSON.stringify(names),
};

function verdict(...args: Parameters<typeof evaluateCounts>) {
  return render({
    ...reportEnv,
    RESULT: JSON.stringify({ sha, attempt: '1', ...evaluateCounts(...args) }),
  });
}

function complete() {
  return groups.map((buckets) => ({
    sha,
    buckets,
    ok: true,
    rows: countCases(
      manifest,
      buckets,
      manifest.flatMap(({ path: file, group }) =>
        group === buckets
          ? [
              { id: file, file, prior: -1 },
              { id: file, status: 'passed' },
            ]
          : [],
      ),
    ),
  }));
}

it('runs each eligible public file once with no more than three concurrent groups', () => {
  const workflow = load(
    readFileSync('.github/workflows/browser-journeys.yml', 'utf8'),
  ) as {
    on: Record<string, unknown>;
    jobs: Record<
      string,
      {
        strategy: {
          matrix: { buckets: string[] };
          'fail-fast': boolean;
          'max-parallel': number;
        };
        permissions: Record<string, string>;
        steps: {
          run?: string;
          uses?: string;
          with?: Record<string, string>;
          env?: Record<string, string>;
        }[];
      }
    >;
  };
  expect(Object.keys(workflow.on).sort()).toEqual([
    'schedule',
    'workflow_dispatch',
  ]);
  expect(workflow.jobs.run.strategy).toEqual({
    'fail-fast': false,
    'max-parallel': 3,
    matrix: { buckets: groups.slice(0, -1) },
  });
  expect(workflow.jobs.mac).toMatchObject({
    needs: ['choose', 'run'],
    'runs-on': 'macos-15',
    env: { BUCKETS: groups.at(-1) },
    permissions: { contents: 'read', actions: 'read' },
  });
  expect(workflow.jobs.assess).toMatchObject({
    needs: ['choose', 'run', 'mac'],
  });
  expect(workflow.jobs.run.permissions).toEqual({
    contents: 'read',
    actions: 'read',
  });
  expect(
    workflow.jobs.run.steps.some((s) =>
      s.run?.includes('node .main/scripts/browser-journeys.mjs run'),
    ),
  ).toBe(true);
  expect(
    workflow.jobs.choose.steps.some((s) =>
      s.run?.includes('git rev-list --first-parent HEAD'),
    ),
  ).toBe(true);
  const { report, assess: reader } = workflow.jobs;
  expect(reader.permissions).toEqual({ contents: 'read' });
  expect(report.permissions).toEqual({ contents: 'read', issues: 'write' });
  expect(report.steps.map((step) => step.uses?.split('@')[0])).toEqual([
    'actions/checkout',
    'actions/github-script',
  ]);
  expect(report.steps[0].with).toEqual({
    ref: `\${{ github.sha }}`,
    'persist-credentials': false,
    'sparse-checkout': 'scripts/browser-journeys-report.mjs',
    'sparse-checkout-cone-mode': false,
  });
  expect(report.steps[1].env?.NAMES).toBe(`\${{ needs.choose.outputs.names }}`);
  expect(report.steps[1].with?.script).toContain(
    '/scripts/browser-journeys-report.mjs',
  );
  expect(read('scripts/browser-journeys-report.mjs')).not.toMatch(
    /\b(?:import|require)\b/,
  );
  const expected = planParts([], readManifest(source), read).parts.flatMap(
    (part) => part.specs.split(' '),
  );
  const selected = groups.flatMap((group) =>
    suiteCommands(manifest, group).flatMap((args) =>
      args
        .filter((arg: string) => arg.startsWith('--spec='))
        .map((arg: string) => arg.slice('--spec='.length)),
    ),
  );
  expect(selected.sort()).toEqual(expected.sort());
  const [mac] = suiteCommands(manifest, 'macos');
  expect(mac.filter((arg: string) => arg.startsWith('--spec=')).sort()).toEqual(
    ['--spec=tests/home-font-swap.spec.ts', '--spec=tests/task-review.spec.ts'],
  );
  const filter = (args: string[]) => {
    const option = args.find((arg) => arg.startsWith('--grep='));
    if (!option) throw Error('Missing host selection');
    return new RegExp(option.slice('--grep='.length));
  };
  const review = filter(mac);
  expect(
    review.test(
      'chromium task-review.spec.ts Task review on an isolated Station live Claude replies through its bound tool with verified commit evidence',
    ),
  ).toBe(false);
  expect(
    review.test(
      'chromium task-review.spec.ts Task review on an isolated Station captures a real Browser session and posts a keyboard region pin',
    ),
  ).toBe(true);
  const linux = filter(
    suiteCommands(manifest, 'smoke-live,first-run,starter-clean-install').find(
      (args) => args[0] === '--suite=smoke-live',
    )!,
  );
  expect(
    linux.test(
      'chromium interactive-workspace-performance-bridge.spec.ts Interactive workspace production bridge (#2892) executes isolated real Station targets and aggregates one build receipt',
    ),
  ).toBe(false);
  expect(
    linux.test(
      'chromium interactive-workspace-performance-bridge.spec.ts Brief driver functional controls Brief driver follows the mounted Plan autosave journey without a reference verdict',
    ),
  ).toBe(true);
  expect(
    linux.test(
      'chromium interactive-workspace-performance-bridge.spec.ts Interactive workspace reference host gate (#577) reports NOT_VERIFIED without provisioning a Station or launching a browser',
    ),
  ).toBe(true);
  const linuxSuites = workflow.jobs.run.strategy.matrix.buckets.flatMap(
    (group) => suiteCommands(manifest, group).map(([suite]) => suite),
  );
  expect(
    linuxSuites.filter((suite) => suite === '--suite=product'),
  ).toHaveLength(3);
  expect(
    linuxSuites.filter((suite) => suite === '--suite=extended'),
  ).toHaveLength(2);
  expect(manifest.map((m) => m.path)).toEqual(e2eManifest.map((m) => m.path));
  const result = verdict(manifest, files, complete(), sha, true);
  expect(result.green).toBe(true);
  expect(result.body).toContain(
    `${expected.length} passed · ${files.length - expected.length} files run elsewhere`,
  );
  for (const entry of manifest.filter((m) => !m.group)) {
    expect(result.body).not.toContain(entry.path);
    expect(known.some((k) => k.path === entry.path)).toBe(false);
  }
});

it('excludes sensitive areas, account, peer and Gallery cases before forming commands', () => {
  const fixture = [
    "path: 'tests/synthetic.spec.ts', bucket: 'product', surface: 'Chat'",
    "path: 'tests/synthetic-device.spec.ts', bucket: 'product', surface: 'Device'",
    "path: 'tests/synthetic-login.spec.ts', bucket: 'extended', requiresAccount: true, surface: 'Chat'",
    "path: 'tests/synthetic-second.spec.ts', bucket: 'product', surface: 'Chat'",
    "path: 'tests/pictures.spec.ts', bucket: 'screenshot', surface: 'Gallery'",
  ].join('\n');
  const plan = journeyPlan(fixture, (file: string) =>
    file.endsWith('-second.spec.ts')
      ? "import { peer } from './helpers/peer-demo';"
      : '',
  );
  expect(groups.flatMap((group) => suiteCommands(plan, group))).toEqual([
    ['--suite=product', '--spec=tests/synthetic.spec.ts'],
  ]);
});

it('refuses absent, stale, duplicated, incomplete or unsuccessful evidence', () => {
  for (const damage of [
    'no part',
    'stale',
    'duplicate',
    'no tests',
    'red bucket',
    'wrong bucket',
    'wrong case',
    'failure hidden in a passing row',
  ]) {
    const parts = complete();
    const group = parts[0];
    if (damage === 'no part') parts.pop();
    if (damage === 'stale') group.sha = 'b'.repeat(40);
    if (damage === 'duplicate') group.rows[0] = group.rows[1];
    if (damage === 'no tests') group.rows[0].passed = 0;
    if (damage === 'red bucket') group.ok = false;
    if (damage === 'wrong bucket') group.buckets = groups[1];
    if (damage === 'wrong case')
      Object.assign(group.rows[0], {
        failed: 1,
        failedCases: [1],
        known: [-2],
      });
    if (damage === 'failure hidden in a passing row')
      Object.assign(group.rows[0], { failedCases: [1] });
    expect(verdict(manifest, files, parts, sha, true).green, damage).toBe(
      false,
    );
  }
  expect(verdict(manifest, files.slice(1), complete(), sha, true).green).toBe(
    false,
  );
  expect(verdict(manifest, files, complete(), sha, false).green).toBe(false);
});

it('distinguishes a new failure in a known red spec, blocked, interrupted and missing cases without publishing details', () => {
  const file = join(temp('browser-counts-'), 'events');
  const entry = known[0];
  const spec = manifest.find(
    (m) => m.path === (entry?.path ?? 'tests/mobile-chat-composer.spec.ts'),
  );
  if (!spec) throw Error('Missing reporter fixture');
  const bucket = spec.group;
  if (!bucket) throw Error('Missing bucket');
  const tests = [
    'failed',
    'passed',
    'skipped',
    'timedOut',
    'interrupted',
    'unfinished',
  ].map((status, i) => ({
    id: String(i),
    status,
    title: i === 0 ? entry?.title : 'private title',
    location: { file: resolve(spec.path) },
    parent: { title: entry?.parent ?? '' },
  }));
  const reporter = new JourneyReporter();
  vi.stubEnv('BROWSER_SPECS_RESULTS', file);
  try {
    reporter.onBegin({}, { allTests: () => tests });
    for (const test of tests.slice(0, -1).reverse())
      reporter.onTestEnd(test, {
        status: test.status,
        duration: 123,
        error: { message: 'secret' },
      });
  } finally {
    vi.unstubAllEnvs();
  }
  const raw = readFileSync(file, 'utf8');
  expect(raw).not.toMatch(/private title|secret/);
  const events = raw
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const parts = complete();
  const part = parts[groups.indexOf(bucket)];
  const index = manifest.indexOf(spec);
  const row = countCases(manifest, bucket, events).find(
    (r) => r.index === index,
  );
  const target = part.rows.find((r) => r.index === index);
  if (!row || !target) throw Error('No counts for test spec');
  expect(row.durationMs).toBe(5 * 123);
  expect(row.failedCases).toEqual([1, 4]);
  expect(JSON.stringify(row)).not.toMatch(/private title|secret/);
  Object.assign(target, row);
  const result = verdict(manifest, files, parts, sha, true);
  expect(result.green).toBe(false);
  if (entry) expect(result.body).toContain('Known failure');
  expect(result.body).toContain('NEW failure');
  expect(result.body).toContain('Blocked');
  expect(result.body).toContain('Unfinished');
  expect(result.body).not.toMatch(/private title|secret/);
  for (const failedCases of [[1], [1, 1], [1, 7], [0, 4], [1, 'secret']]) {
    Object.assign(target, { failedCases });
    expect(verdict(manifest, files, parts, sha, true).body).toContain(
      'Missing or invalid group',
    );
  }
  expect(() => countCases(manifest, bucket, [events[0], events[0]])).toThrow();
  expect(() => countCases(manifest, bucket, [events.at(-1)])).toThrow();
});

it('writes one history entry across attempts and never joins an earlier attempt to a partial run', async () => {
  const dir = temp('journey-record-');
  writeFileSync(join(dir, 'manifest'), source);
  writeFileSync(join(dir, 'paths'), files.join('\n'));
  for (const [i, part] of complete().entries()) {
    const folder = join(
      dir,
      'parts',
      `journeys-1-${part.buckets === 'macos' ? 'macos' : i}`,
    );
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'counts.json'), JSON.stringify(part));
  }
  const comments: { id: number; body: string; user: { login: string } }[] = [];
  const api = {
    get: async () => ({ data: { title: 'Browser journeys: nightly runs' } }),
    listComments: vi.fn(),
    createComment: vi.fn(({ body }: { body: string }) =>
      comments.push({ body, id: 10, user: { login: 'github-actions[bot]' } }),
    ),
    updateComment: vi.fn(({ body }: { body: string }) => {
      comments[0].body = body;
    }),
  };
  const github = {
    rest: { issues: api },
    paginate: {
      async *iterator() {
        yield { data: comments };
      },
    },
  };
  const context = { repo: { owner: 'kontourai', repo: 'station' }, runId: 12 };
  const core = {
    summary: { addRaw: () => ({ write: async () => undefined }) },
    setFailed: vi.fn(),
  };
  const env = {
    RUNNER_TEMP: dir,
    SOURCE: sha,
    ISSUE: '4',
    OUTCOME: 'success',
    GITHUB_RUN_ATTEMPT: '1',
  };
  const publish = (attempt: string) => {
    const current = { ...env, GITHUB_RUN_ATTEMPT: attempt };
    return record(github, context, core, {
      ...current,
      NAMES: reportEnv.NAMES,
      RESULT: JSON.stringify(assess(current, read)),
    });
  };
  await publish('1');
  expect(core.setFailed).not.toHaveBeenCalled();
  expect(comments[0].body).toContain('Green');
  await publish('2');
  expect(core.setFailed).toHaveBeenCalledOnce();
  expect(api.createComment).toHaveBeenCalledOnce();
  expect(api.updateComment).toHaveBeenCalledOnce();
  expect(comments[0].body).toContain(
    `Missing or invalid group ${groups.length}`,
  );
  expect(comments[0].body).toContain('files run elsewhere');

  const forged = complete()[0];
  Object.assign(forged.rows[0], { log: 'FOREIGN @someone' });
  writeFileSync(
    join(dir, 'parts', 'journeys-1-0', 'counts.json'),
    JSON.stringify(forged),
  );
  await publish('1');
  expect(core.setFailed).toHaveBeenCalledTimes(2);
  expect(comments[0].body).toContain('Missing or invalid group 1');
  expect(comments[0].body).not.toContain('FOREIGN');
});

it('names only public specs present on main and refuses foreign or malformed findings', () => {
  const publicSpec = manifest.find((entry) => entry.group);
  if (!publicSpec) throw Error('Expected a public spec');
  const foreign = { ...publicSpec, path: 'tests/foreign.spec.ts' };
  const privateSpec = { ...publicSpec, surface: 'Device' };
  expect(publicNames(manifest, [foreign])).toEqual([null]);
  expect(publicNames(manifest, [privateSpec])).toEqual([null]);
  expect(publicNames(manifest, [publicSpec])).toEqual([publicSpec.path]);
  const result = {
    sha,
    attempt: '1',
    passed: 0,
    excluded: 1,
    problems: [['failed', 0, 1]],
  };
  const report = (data: unknown) =>
    render({
      ...reportEnv,
      NAMES: JSON.stringify([publicSpec.path, null]),
      RESULT: JSON.stringify(data),
    });
  expect(report(result).body).toContain(publicSpec.path);
  for (const forged of [
    { ...result, problems: [['failed', 1, 1]] },
    { ...result, problems: [['failed', 0, 'FOREIGN']] },
    { ...result, problems: [['missing', 'tests/foreign.spec.ts']] },
    { ...result, problems: [['FOREIGN', 0]] },
    { ...result, problems: [['known', 0, 11]] },
    { ...result, problems: [['failed', 0, 1, 'FOREIGN']] },
    { ...result, passed: 1, problems: [], attempt: '2' },
    { ...result, passed: 1, problems: [], sha: 'b'.repeat(40) },
    { ...result, passed: 1, problems: [], log: 'x'.repeat(60_001) },
  ]) {
    expect(report(forged)).toEqual({
      green: false,
      body: 'Red · Missing or invalid browser results',
    });
  }
});

it('never expands the dated pre-release list or turns a known failure green', () => {
  expect(known.length).toBeLessThanOrEqual(10);
  for (const [id, k] of known.entries()) {
    expect(k).not.toHaveProperty('owner');
    expect(k.date).toBe('2026-12-27');
    const parts = complete();
    const row = parts
      .flatMap((p) => p.rows)
      .find((r) => manifest[r.index].path === k.path);
    if (!row) throw Error('Remove resolved baseline entries');
    Object.assign(row, { known: [id], failed: 1, failedCases: [1] });
    const result = verdict(manifest, files, parts, sha, true);
    expect(result.green).toBe(false);
    expect(result.body).toContain(k.date);
  }
});
