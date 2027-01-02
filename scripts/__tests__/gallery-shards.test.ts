import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { MAX_SECOND_CAPTURES } from '../../tests/helpers/gallery-screen-attempt';
import {
  COMPARED_TOGETHER_PREFIX,
  partitionScreens,
  RUN_SECOND_CAPTURES,
  SCREENS_PER_SHARD,
} from '../gallery-shards.mjs';
import { spawnSyncBounded } from '../lib/bounded-capture.mjs';
import { hashScreenshot, runDiff } from '../screenshot-diff.mjs';
import { summarizeGallery } from '../usability-feedback.mjs';

// The nightly Gallery's split and its recombination. The merge cases run the
// workflow's own step text under bash against the artifact layout
// actions/download-artifact leaves.

const root = resolve(import.meta.dirname, '../..');
const makeTempDir = trackTempDirs();

type Step = { id?: string; name?: string; run?: string };
const { jobs } = load(
  readFileSync(join(root, '.github/workflows/nightly-gallery.yml'), 'utf8'),
) as { jobs: Record<string, { steps: Step[] }> };
function stepRun(job: string, id: string) {
  const run = jobs[job].steps.find(
    (step) => step.id === id || step.name === id,
  )?.run;
  if (!run) throw new Error(`${job} has no ${id} step`);
  return run;
}

function bash(script: string, cwd: string, env: Record<string, string>) {
  const temp = makeTempDir('gallery-shards-runner-');
  const output = join(temp, 'output');
  writeFileSync(output, '');
  const run = spawnSyncBounded('bash', ['-c', script], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: output,
      ...env,
    },
  });
  return {
    status: run.status,
    out: `${run.stdout}${run.stderr}`,
    output: readFileSync(output, 'utf8'),
  };
}

const numbered = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}-${index}`);

describe('partitionScreens', () => {
  const declared = Object.keys(
    JSON.parse(
      readFileSync(join(root, 'tests/gallery-screen-sources.json'), 'utf8'),
    ).screens,
  );

  it('puts every declared screen in exactly one shard, whatever their order', () => {
    const plan = partitionScreens(declared);
    expect(plan.flatMap(({ screens }) => screens).sort()).toEqual(
      [...declared].sort(),
    );
    expect(partitionScreens([...declared].reverse())).toEqual(plan);
    expect(partitionScreens(declared)).toEqual(plan);
  });

  it('adds a shard only when the last one would pass its limit, and balances them', () => {
    const sizes = (count: number) =>
      partitionScreens(numbered('screen', count)).map(
        ({ screens }) => screens.length,
      );
    expect(sizes(1)).toEqual([1]);
    expect(sizes(SCREENS_PER_SHARD)).toEqual([SCREENS_PER_SHARD]);
    expect(sizes(SCREENS_PER_SHARD + 1)).toEqual([201, 200]);
    // Today's gallery.
    expect(sizes(628)).toEqual([314, 314]);
    expect(sizes(2 * SCREENS_PER_SHARD + 1)).toEqual([267, 267, 267]);
  });

  it('keeps the screens the capture compares with each other in one shard', () => {
    const plan = partitionScreens(declared);
    const holding = plan.filter(({ screens }) =>
      screens.some((name) => name.startsWith(COMPARED_TOGETHER_PREFIX)),
    );
    expect(holding).toHaveLength(1);
    // The capture's comparison reads only these; a wider one would need them
    // kept together too.
    const spec = readFileSync(join(root, 'tests/screenshots.spec.ts'), 'utf8');
    const compared = spec.slice(spec.indexOf('const projectHashes = new Map('));
    expect(compared.slice(0, 200)).toContain(
      `shot.screen.name.startsWith('${COMPARED_TOGETHER_PREFIX}')`,
    );
  });

  it('plans no idle shard when the screens cannot be split', () => {
    const plan = partitionScreens(numbered('project-x', 500));
    expect(plan.map(({ screens }) => screens.length)).toEqual([500]);
  });

  it('refuses a list it cannot place exactly once', () => {
    expect(() => partitionScreens([])).toThrow('no screens to capture');
    expect(() => partitionScreens(['home', 'home'])).toThrow('listed twice');
    expect(() => partitionScreens(['home', '../x'])).toThrow('invalid screen');
  });
});

it('allows a run the second captures one capture allows', () => {
  expect(RUN_SECOND_CAPTURES).toBe(MAX_SECOND_CAPTURES);
});

const pixel = (() => {
  const png = new PNG({ width: 1, height: 1 });
  png.data.fill(255);
  return PNG.sync.write(png);
})();

type Shard = {
  receipt?: Record<string, unknown>;
  capture?: Record<string, unknown> | null;
  screens?: string[];
  failed?: string[];
};

/**
 * A checkout holding the script and a map of 404 screens, so two shards, with
 * one delivered artifact directory per entry of `shards`. A lone artifact is
 * unpacked without a directory of its own.
 */
function mergeFixture({
  change = (shards: Shard[]) => shards,
}: {
  change?: (shards: Shard[]) => Shard[];
} = {}) {
  const dir = makeTempDir('gallery-shards-merge-');
  const names = [
    'home',
    'agents',
    'project-a-dark',
    'project-a-light',
    ...numbered('screen', SCREENS_PER_SHARD),
  ];
  mkdirSync(join(dir, 'scripts/lib'), { recursive: true });
  mkdirSync(join(dir, 'tests'));
  for (const file of ['gallery-shards.mjs', 'lib/module-entry.mjs'])
    copyFileSync(join(root, 'scripts', file), join(dir, 'scripts', file));
  writeFileSync(
    join(dir, 'tests/gallery-screen-sources.json'),
    JSON.stringify({
      screens: Object.fromEntries(names.map((name) => [name, []])),
    }),
  );
  writeFileSync(join(dir, '.gitignore'), 'gallery/\ntest-results/\n');
  const setup = bash(
    `git init -q && git add . && git commit -qm main &&
     git rev-parse 'HEAD^{tree}' >> "$GITHUB_OUTPUT"`,
    dir,
    {},
  );
  const tree = setup.output.trim();
  if (!/^[0-9a-f]{40}$/.test(tree))
    throw new Error(`fixture setup failed: ${setup.out}`);
  const planned: Shard[] = partitionScreens(names).map(
    ({ shard, screens }) => ({
      receipt: { shard, capture: 'success', tree },
      screens,
    }),
  );
  const delivered = change(planned);
  delivered.forEach(
    ({ receipt, capture, screens = [], failed = [] }, index) => {
      const artifact =
        delivered.length === 1
          ? join(dir, 'test-results/gallery-shards')
          : join(
              dir,
              'test-results/gallery-shards',
              `gallery-shard-1-${index}`,
            );
      const gallery = join(artifact, 'gallery');
      for (const sub of ['diagnostics', 'transients'])
        mkdirSync(join(gallery, sub), { recursive: true });
      if (receipt)
        writeFileSync(join(gallery, 'shard.json'), JSON.stringify(receipt));
      writeFileSync(join(gallery, 'index.html'), `index ${receipt?.shard}`);
      writeFileSync(join(gallery, 'diagnostics/asset-network-v3.json'), '{}');
      writeFileSync(
        join(gallery, `transients/${screens[0]}.attempt-1.png`),
        pixel,
      );
      for (const name of screens)
        writeFileSync(join(gallery, `${name}.png`), pixel);
      if (capture === null) return;
      writeFileSync(
        join(gallery, 'capture.json'),
        JSON.stringify({
          schemaVersion: 1,
          runId: null,
          capturedAt: `2026-12-22T00:00:0${index}.000Z`,
          assetDiagnosticsRetention: 'RETAINED',
          assetDiagnosticsBudget: { shard: index },
          expected: names.length,
          selection: screens,
          secondCaptures: [],
          screens: screens.map((name) => ({
            name,
            file: `${name}.png`,
            ok: !failed.includes(name),
            error: failed.includes(name)
              ? '\u001b[31mdid not render\u001b[39m\nCall log:'
              : null,
          })),
          ...capture,
        }),
      );
    },
  );
  const run = (env: Record<string, string> = {}) =>
    bash(stepRun('screenshot-diff', 'merge'), dir, {
      PLAN_ATTEMPT: '1',
      GITHUB_RUN_ATTEMPT: '1',
      ...env,
    });
  const merged = () =>
    JSON.parse(readFileSync(join(dir, 'gallery/capture.json'), 'utf8'));
  return { dir, names, run, merged };
}
const only =
  (index: number, change: (shard: Shard) => Shard) => (shards: Shard[]) =>
    shards.map((shard, at) => (at === index ? change(shard) : shard));

describe('combining the shards', () => {
  it('leaves what one full capture would have left', () => {
    const { dir, names, run, merged } = mergeFixture();
    const result = run();
    expect(result.status, result.out).toBe(0);
    expect(result.output).toBe('capture=success\n');
    const capture = merged();
    expect(capture.selection).toBeNull();
    expect(capture.expected).toBe(names.length);
    expect(capture.screens.map(({ name }: { name: string }) => name)).toEqual(
      names,
    );
    expect(capture.capturedAt).toBe('2026-12-22T00:00:00.000Z');
    expect(
      capture.shards.map(
        (shard: { assetDiagnosticsBudget: unknown }) =>
          shard.assetDiagnosticsBudget,
      ),
    ).toEqual([{ shard: 0 }, { shard: 1 }]);
    for (const file of [
      'gallery/index.html',
      'gallery/index.shard-1.html',
      'gallery/index.shard-2.html',
      'gallery/diagnostics/asset-network-v3.shard-1.json',
      'gallery/diagnostics/asset-network-v3.shard-2.json',
      'gallery/transients/project-a-dark.attempt-1.png',
    ])
      expect(existsSync(join(dir, file)), file).toBe(true);
    // The comparator accepts it unscoped, which it refuses for a partial one.
    const { width, height, sha256 } = hashScreenshot(pixel);
    const baseline = join(dir, 'baseline.json');
    writeFileSync(
      baseline,
      JSON.stringify({
        screens: names.map((name) => ({ name, width, height, sha256 })),
      }),
    );
    const diff = runDiff(
      {
        gallery: join(dir, 'gallery'),
        baseline,
        screens: null,
        diffDir: null,
        reportOnly: true,
      },
      { log: () => {} },
    );
    expect(diff).toMatchObject({ exitCode: 0, comparisons: names.length });
  });

  it('says when a re-run judges evidence photographed by an earlier attempt', () => {
    const result = mergeFixture().run({
      GITHUB_RUN_ATTEMPT: '2',
    });
    expect(result.status, result.out).toBe(0);
    expect(result.out).toContain('Use Re-run all jobs');
  });

  it('delivers failing screens, so the nightly can name them', () => {
    const { run, merged } = mergeFixture({
      change: only(1, (shard) => ({
        ...shard,
        receipt: { ...shard.receipt, capture: 'failure' },
        failed: shard.screens?.slice(0, 1),
      })),
    });
    const result = run();
    const failing = merged().screens.filter(({ ok }: { ok: boolean }) => !ok);
    expect(result.status, result.out).toBe(0);
    expect(failing).toHaveLength(1);
    // Named with its reason, on one line, where Main: Health quotes it.
    expect(result.out).toContain(
      `::error title=Gallery capture failed::1 screen(s) failed: ${failing[0].name} (did not render)\n`,
    );
    expect(result.output).toBe('capture=failure\n');
  });

  it('fails for a shard that failed without a failing screen, and says so', () => {
    const result = mergeFixture({
      change: only(0, (shard) => ({
        ...shard,
        receipt: { ...shard.receipt, capture: 'failure' },
      })),
    }).run();
    expect(result.status, result.out).toBe(0);
    expect(result.output).toBe('capture=failure\n');
    expect(result.out).toContain('shard 1 failed without a failing screen');
  });

  it('holds the run to one second-capture budget', () => {
    const passed = { second: 'passed' };
    const withSeconds = (first: number, second: number) =>
      mergeFixture({
        change: (shards) =>
          shards.map((shard, index) => ({
            ...shard,
            capture: {
              secondCaptures: [
                ...Array(index === 0 ? first : second).fill(passed),
                { second: 'budget-exhausted' },
              ],
            },
          })),
      }).run();
    expect(withSeconds(3, 2).output).toBe('capture=success\n');
    const over = withSeconds(3, 3);
    expect(over.output).toBe('capture=failure\n');
    expect(over.out).toContain('6 screens needed a second capture');
  });
});

describe('refusing shards that are not one complete capture', () => {
  const cases: Array<[string, (shards: Shard[]) => Shard[], string]> = [
    ['nothing was uploaded', () => [], 'no evidence from shard 1, 2 of 2'],
    [
      'a shard is missing',
      (shards) => shards.slice(0, 1),
      'no evidence from shard 2 of 2',
    ],
    [
      'a shard uploaded no receipt',
      only(1, (shard) => ({ ...shard, receipt: undefined })),
      'no evidence from shard 2 of 2',
    ],
    [
      'a shard uploaded no manifest',
      only(1, (shard) => ({ ...shard, capture: null })),
      'shard 2 left no capture manifest',
    ],
    [
      'a shard ran out of time before its manifest',
      only(1, (shard) => ({
        ...shard,
        capture: null,
        receipt: { ...shard.receipt, capture: 'failure' },
      })),
      'shard 2 left no capture manifest',
    ],
    [
      'a shard captured no screens',
      only(1, (shard) => ({ ...shard, screens: [] })),
      'missing screen(s): ',
    ],
    [
      'a shard was delivered twice',
      (shards) => [...shards, shards[1]],
      'shard 2 was delivered twice',
    ],
    [
      "a shard's capture was cancelled",
      only(1, (shard) => ({
        ...shard,
        receipt: { ...shard.receipt, capture: 'cancelled' },
      })),
      'shard 2 did not finish its capture (cancelled)',
    ],
    [
      'a screen is missing',
      only(1, (shard) => ({ ...shard, screens: shard.screens?.slice(1) })),
      '1 missing screen(s): ',
    ],
    [
      'a screen was captured by both shards',
      (shards) =>
        only(1, (shard) => ({
          ...shard,
          screens: [...(shard.screens ?? []), shards[0].screens?.[0] ?? ''],
        }))(shards),
      '1 duplicated screen(s): project-a-dark',
    ],
    [
      'a screen nobody planned was captured',
      only(1, (shard) => ({
        ...shard,
        screens: [...(shard.screens ?? []), 'surprise'],
      })),
      '1 unexpected screen(s): surprise',
    ],
    [
      'a shard photographed another tree',
      only(1, (shard) => ({
        ...shard,
        receipt: { ...shard.receipt, tree: 'f'.repeat(40) },
      })),
      'shard 2 photographed tree ffff',
    ],
    [
      'the capture knew another screen list',
      only(1, (shard) => ({ ...shard, capture: { expected: 3 } })),
      'shard 2 captured from a list of 3 screens',
    ],
    [
      'a shard hides a failing screen',
      only(1, (shard) => ({ ...shard, failed: shard.screens?.slice(0, 1) })),
      'shard 2 reports success but failed',
    ],
  ];

  it.each(cases)('when %s', (_label, change, message) => {
    const { dir, run } = mergeFixture({ change });
    const result = run();
    expect(result.status, result.out).toBe(1);
    expect(result.out).toContain(message);
    expect(result.output).toBe('');
    expect(existsSync(join(dir, 'gallery/capture.json'))).toBe(false);
  });

  it('when a rendered screen has no image', () => {
    const { dir, run } = mergeFixture();
    rmSync(
      join(
        dir,
        'test-results/gallery-shards/gallery-shard-1-0/gallery/home.png',
      ),
      { force: true },
    );
    rmSync(
      join(
        dir,
        'test-results/gallery-shards/gallery-shard-1-1/gallery/home.png',
      ),
      { force: true },
    );
    const result = run();
    expect(result.status, result.out).toBe(1);
    expect(result.out).toContain('home.png is not a file');
    expect(existsSync(join(dir, 'gallery/capture.json'))).toBe(false);
  });
});

describe('the nightly combines every screen or gives no verdict', () => {
  it('leaves a gallery the usability review and the baseline tools accept', () => {
    const { dir, names, run, merged } = mergeFixture();
    const result = run();
    expect(result.status, result.out).toBe(0);
    expect(result.output).toBe('capture=success\n');
    expect(merged()).toMatchObject({
      schemaVersion: 1,
      expected: names.length,
      selection: null,
    });
    // As scripts/usability-feedback.mjs lists them: every top-level PNG.
    const images = readdirSync(join(dir, 'gallery')).filter((file) =>
      file.endsWith('.png'),
    );
    expect(summarizeGallery(merged(), images)).toMatchObject({
      status: 'PASS',
    });
  });

  it('starts only from a finished plan and finished shards', () => {
    const admit = (PLAN_RESULT: string, CAPTURE_RESULT: string) =>
      bash(stepRun('screenshot-diff', 'admit'), makeTempDir('gallery-admit-'), {
        PLAN_RESULT,
        CAPTURE_RESULT,
      }).status;
    expect(admit('success', 'success')).toBe(0);
    for (const result of ['failure', 'cancelled', 'skipped', '']) {
      expect(admit(result, 'success'), `plan ${result}`).toBe(1);
      expect(admit('success', result), `shards ${result}`).toBe(1);
    }
  });

  it('fails a complete gallery with a failing screen, and not as a pixel change', () => {
    const { status, out } = bash(
      stepRun('screenshot-diff', 'Refuse a capture with failing screens'),
      makeTempDir('gallery-failed-'),
      {},
    );
    expect(status).toBe(1);
    expect(out).toContain('This is not a pixel change');
  });

  it('compares with the last nightly that has a gallery, never with itself', () => {
    const find = (available: Record<string, string[]>, listing = 'ok') => {
      const dir = makeTempDir('gallery-previous-');
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      // `gh api` lists runs newest first; `gh run download` serves artifacts.
      writeFileSync(
        join(bin, 'gh'),
        [
          '#!/usr/bin/env bash',
          `if [[ "$1" == api ]]; then ${listing === 'ok' ? "printf '9\\n8\\n7\\n6\\n'" : 'exit 1'}; exit; fi`,
          'dir="${@: -1}"; mkdir -p "$dir"',
          'case "$3" in',
          ...Object.entries(available).map(
            ([run, files]) =>
              `${run}) ${files.map((file) => `echo "$3" > "$dir/${file}"`).join('; ')} ;;`,
          ),
          '*) exit 1 ;;',
          'esac',
        ].join('\n'),
        { mode: 0o755 },
      );
      const result = bash(stepRun('screenshot-diff', 'previous'), dir, {
        PATH: `${bin}:${process.env.PATH}`,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_RUN_ID: '9',
      });
      return { ...result, dir };
    };
    // 8 has no artifact, 7 was cancelled before its manifest.
    const found = find({
      9: ['capture.json'],
      7: ['home.png'],
      6: ['capture.json'],
    });
    expect(found.status, found.out).toBe(0);
    expect(found.output).toBe('run=6\n');
    const kept = readdirSync(join(found.dir, 'test-results/previous-gallery'));
    expect(kept).toEqual(['capture.json']);
    for (const none of [find({}), find({ 6: ['capture.json'] }, 'down')]) {
      expect(none.status, none.out).toBe(0);
      expect(none.output).toBe('');
      expect(none.out).toContain('No earlier nightly gallery could be read');
    }
  });

  it('says "no verdict", and never a pixel change, in the run and its summary', () => {
    const dir = makeTempDir('gallery-no-verdict-');
    const summary = join(dir, 'summary.md');
    const said = (job: string, step: string, env: Record<string, string>) => {
      writeFileSync(summary, '');
      const { out } = bash(stepRun(job, step), dir, {
        GITHUB_STEP_SUMMARY: summary,
        ...env,
      });
      return { out, summary: readFileSync(summary, 'utf8') };
    };
    const capture = said(
      'screenshot-diff',
      'Report that there is no verdict',
      {},
    );
    // main-health.yml quotes an annotation's message without its title.
    expect(capture.out).toMatch(/^::error title=[^:]+::No verdict: /);
    expect(capture.summary).toContain('### Gallery: no verdict');
    for (const text of [capture.out, capture.summary])
      expect(text).toContain('This is not a pixel change');
    const review = 'Summarize review coverage';
    expect(said('image-review', review, { COMBINED: '' }).summary).toContain(
      'The capture gave no verdict',
    );
    expect(said('image-review', review, { COMBINED: 'success' }).summary).toBe(
      '',
    );
  });
});
