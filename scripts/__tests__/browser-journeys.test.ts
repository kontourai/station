import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { e2eManifest, listSpecFiles } from '../../tests/e2e-manifest.mjs';
import JourneyReporter, {
  countCases,
  groups,
  journeyPlan,
  known,
  record,
  suiteCommands,
  verdict,
} from '../browser-journeys.mjs';
import { planParts, readManifest } from '../browser-specs-by-hand.mjs';

const temp = trackTempDirs();
const source = readFileSync('tests/e2e-manifest.mjs', 'utf8');
const read = (path: string) => readFileSync(path, 'utf8');
const manifest = journeyPlan(source, read);
const files = listSpecFiles();
const sha = 'a'.repeat(40);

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
        steps: { run?: string }[];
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
    matrix: { buckets: groups },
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
  const expected = planParts([], readManifest(source), read).parts.flatMap(
    (part) => part.specs.split(' '),
  );
  const selected = groups.flatMap((group) =>
    suiteCommands(manifest, group).flatMap((args) =>
      args.slice(1).map((arg) => arg.slice('--spec='.length)),
    ),
  );
  expect(selected.sort()).toEqual(expected.sort());
  for (const group of groups.slice(0, 3))
    expect(suiteCommands(manifest, group)[0].length).toBeGreaterThan(1);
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
      Object.assign(group.rows[0], { failed: 1, known: [-2] });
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
    'failed',
    'skipped',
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
    for (const test of tests.slice(0, 4))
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
  expect(row.durationMs).toBe(4 * 123);
  Object.assign(target, row);
  const result = verdict(manifest, files, parts, sha, true);
  expect(result.green).toBe(false);
  if (entry) expect(result.body).toContain('Known failure');
  expect(result.body).toContain('NEW failure');
  expect(result.body).toContain('Blocked');
  expect(result.body).toContain('Unfinished');
  expect(result.body).not.toMatch(/private title|secret/);
  expect(() => countCases(manifest, bucket, [events[0], events[0]])).toThrow();
  expect(() => countCases(manifest, bucket, [events.at(-1)])).toThrow();
});

it('writes one history entry across attempts and never joins an earlier attempt to a partial run', async () => {
  const dir = temp('journey-record-');
  writeFileSync(join(dir, 'manifest'), source);
  writeFileSync(join(dir, 'paths'), files.join('\n'));
  for (const [i, part] of complete().entries()) {
    const folder = join(dir, 'parts', `journeys-1-${i}`);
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
  await record(github, context, core, env, read);
  expect(core.setFailed).not.toHaveBeenCalled();
  expect(comments[0].body).toContain('Green');
  await record(
    github,
    context,
    core,
    { ...env, GITHUB_RUN_ATTEMPT: '2' },
    read,
  );
  expect(core.setFailed).toHaveBeenCalledOnce();
  expect(api.createComment).toHaveBeenCalledOnce();
  expect(api.updateComment).toHaveBeenCalledOnce();
  expect(comments[0].body).toContain('Missing or invalid group');
  expect(comments[0].body).toContain('files run elsewhere');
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
    Object.assign(row, { known: [id], failed: 1 });
    const result = verdict(manifest, files, parts, sha, true);
    expect(result.green).toBe(false);
    expect(result.body).toContain(k.date);
  }
});
