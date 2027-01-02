#!/usr/bin/env node
// Splits the nightly Gallery capture into parallel shards and puts their
// evidence back together as the one gallery a single capture would have left.
//
//   node scripts/gallery-shards.mjs plan  --map=<screen-sources.json>
//   node scripts/gallery-shards.mjs merge --map=<screen-sources.json> --shards=<dir> --tree=<sha> --out=<gallery>
//
// Both print `key=value` lines for GITHUB_OUTPUT on stdout and everything a
// person reads on stderr. The plan is every screen the map declares, which
// tests/screenshots.spec.ts refuses to start without matching.
//
// `merge` exits 1, before writing anything, unless every planned shard
// delivered exactly one receipt and manifest for the same tree and the screens
// together are the declared list, each exactly once. It recomputes the plan
// from the list, so it judges against what should have been captured rather
// than against what the shards say they were asked for. A shard whose screens
// failed is still delivered evidence: that prints `capture=failure`, and the
// workflow fails on it without comparing anything.
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { invokedDirectly } from './lib/module-entry.mjs';

/**
 * Screens one shard may hold before the plan adds another, sized for GitHub's
 * runners, which the nightly must fit whichever runner it is given. On
 * 2026-12-22 the five full captures that finished 628 screens there took 3093
 * to 3448 s, at most 5.5 s a screen with the build and boot; setup added about
 * 3 minutes. So 400 screens is about 40 minutes of the job's 90 (80 for the
 * capture itself). Raising this makes every run longer to save a runner.
 */
export const SCREENS_PER_SHARD = 400;

/**
 * After its last screen, tests/screenshots.spec.ts compares photographs of
 * these screens with each other (light with dark, one state with the next)
 * and silently skips a pair whose partner it did not capture. They therefore
 * always share a shard.
 */
export const COMPARED_TOGETHER_PREFIX = 'project-';

/**
 * MAX_SECOND_CAPTURES in tests/helpers/gallery-screen-attempt.ts. Each shard
 * has its own budget; this keeps the run's total what one capture allowed.
 */
export const RUN_SECOND_CAPTURES = 5;

const SCREEN_NAME = /^[a-z0-9][a-z0-9-]*$/;
const RECEIPT = 'gallery/shard.json';

/** Every name exactly once; depends on the set of names, not their order. */
export function partitionScreens(names) {
  const sorted = [...names].sort();
  if (sorted.length === 0) throw new Error('there are no screens to capture');
  const invalid = sorted.filter((name) => !SCREEN_NAME.test(name));
  if (invalid.length > 0)
    throw new Error(`invalid screen names: ${invalid.join(', ')}`);
  if (new Set(sorted).size !== sorted.length)
    throw new Error('a screen is listed twice');
  /** @type {string[][]} */
  const shards = Array.from(
    { length: Math.ceil(sorted.length / SCREENS_PER_SHARD) },
    () => [],
  );
  const together = (name) => name.startsWith(COMPARED_TOGETHER_PREFIX);
  shards[0].push(...sorted.filter(together));
  for (const name of sorted.filter((candidate) => !together(candidate)))
    shards
      .reduce((least, shard) => (shard.length < least.length ? shard : least))
      .push(name);
  return shards
    .filter((screens) => screens.length > 0)
    .map((screens, index) => ({ shard: index + 1, screens }));
}

const readScreens = (map) =>
  Object.keys(JSON.parse(readFileSync(map, 'utf8')).screens);

function runPlan(options) {
  const expected = readScreens(options.map);
  const plan = partitionScreens(expected);
  console.log(
    `shards=${JSON.stringify(
      plan.map(({ shard, screens }) => ({ shard, screens: screens.join(',') })),
    )}`,
  );
  console.error(
    `Capturing the full Gallery: ${expected.length} screen(s) in ${plan.length} shard(s) of ${plan.map(({ screens }) => screens.length).join(', ')}.`,
  );
}

const isFile = (path) =>
  lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;

/**
 * The delivered shards. actions/download-artifact unpacks a lone artifact
 * into the directory itself and several into one subdirectory each, so a
 * shard is found, and numbered, by its receipt rather than by its path.
 */
function readShards(root) {
  const roots = existsSync(root)
    ? [root, ...readdirSync(root).map((entry) => join(root, entry))]
    : [];
  return roots
    .filter((dir) => isFile(join(dir, RECEIPT)))
    .map((dir) => {
      const receipt = JSON.parse(readFileSync(join(dir, RECEIPT), 'utf8'));
      const manifest = join(dir, 'gallery/capture.json');
      const capture = isFile(manifest)
        ? JSON.parse(readFileSync(manifest, 'utf8'))
        : null;
      return { dir, receipt, capture };
    });
}

const repeated = (values) => [
  ...new Set(values.filter((value, index) => values.indexOf(value) !== index)),
];

/** Why these shards are not one complete capture; empty when they are. */
function shardProblems(shards, { plan, expected, tree }) {
  const problems = [];
  const delivered = shards.map(({ receipt }) => receipt.shard);
  const missing = plan.filter(({ shard }) => !delivered.includes(shard));
  if (missing.length > 0)
    problems.push(
      `no evidence from shard ${missing.map(({ shard }) => shard).join(', ')} of ${plan.length}`,
    );
  if (repeated(delivered).length > 0)
    problems.push(
      `shard ${repeated(delivered).join(', ')} was delivered twice`,
    );
  for (const { receipt, capture } of shards) {
    const label = `shard ${receipt.shard}`;
    if (!['success', 'failure'].includes(receipt.capture))
      problems.push(`${label} did not finish its capture (${receipt.capture})`);
    if (receipt.tree !== tree)
      problems.push(`${label} photographed tree ${receipt.tree}, not ${tree}`);
    if (!Array.isArray(capture?.screens)) {
      problems.push(`${label} left no capture manifest`);
      continue;
    }
    if (capture.expected !== expected.length)
      problems.push(
        `${label} captured from a list of ${capture.expected} screens, not ${expected.length}`,
      );
    const failed = capture.screens.filter(({ ok }) => ok !== true);
    if (receipt.capture === 'success' && failed.length > 0)
      problems.push(
        `${label} reports success but failed ${failed.map(({ name }) => name).join(', ')}`,
      );
  }
  const names = shards.flatMap(({ capture }) =>
    (capture?.screens ?? []).map(({ name }) => name),
  );
  const list = (label, found) => {
    if (found.length > 0)
      problems.push(
        `${found.length} ${label} screen(s): ${found.slice(0, 10).join(', ')}${found.length > 10 ? ', …' : ''}`,
      );
  };
  const captured = new Set(names);
  const wanted = new Set(expected);
  list(
    'missing',
    expected.filter((name) => !captured.has(name)),
  );
  list('duplicated', repeated(names));
  list(
    'unexpected',
    names.filter((name) => !wanted.has(name)),
  );
  return problems;
}

const MAX_NAMED = 10;
/** The first line of a screen's error, without terminal colours. */
const firstLine = (error) =>
  String(error ?? 'no error recorded')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are the input.
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .split(/\r?\n/)[0]
    .slice(0, 160);

/** The merged capture's outcome, with every reason it failed in plain words. */
function judgeShards(shards) {
  const reasons = shards
    .filter(
      ({ receipt, capture }) =>
        receipt.capture === 'failure' && capture.screens.every(({ ok }) => ok),
    )
    .map(
      ({ receipt }) =>
        `shard ${receipt.shard} failed without a failing screen (a crash or a test-level assertion)`,
    );
  const failedScreens = shards
    .flatMap(({ capture }) => capture.screens)
    .filter(({ ok }) => !ok);
  if (failedScreens.length > 0)
    reasons.unshift(
      `${failedScreens.length} screen(s) failed: ${failedScreens
        .slice(0, MAX_NAMED)
        .map(({ name, error }) => `${name} (${firstLine(error)})`)
        .join('; ')}${failedScreens.length > MAX_NAMED ? '; …' : ''}`,
    );
  const secondCaptures = shards
    .flatMap(({ capture }) => capture.secondCaptures ?? [])
    .filter(({ second }) => second !== 'budget-exhausted').length;
  if (secondCaptures > RUN_SECOND_CAPTURES)
    reasons.push(
      `${secondCaptures} screens needed a second capture, more than the ${RUN_SECOND_CAPTURES} one run allows`,
    );
  const failed =
    reasons.length > 0 ||
    shards.some(({ receipt }) => receipt.capture === 'failure');
  return { capture: failed ? 'failure' : 'success', reasons };
}

/** Copies into the merged gallery, refusing to replace another shard's file. */
function copyNew(source, target) {
  if (!isFile(source)) throw new Error(`${source} is not a file`);
  copyFileSync(source, target, constants.COPYFILE_EXCL);
}

function writeGallery(shards, expected, out) {
  for (const dir of ['diagnostics', 'transients'])
    mkdirSync(join(out, dir), { recursive: true });
  for (const { dir, receipt, capture } of shards) {
    const gallery = join(dir, 'gallery');
    for (const { name, file, ok } of capture.screens) {
      if (file !== `${name}.png`)
        throw new Error(`screen ${name} names the file ${file}`);
      if (ok || existsSync(join(gallery, file)))
        copyNew(join(gallery, file), join(out, file));
    }
    for (const kind of ['diagnostics', 'transients']) {
      const from = join(gallery, kind);
      // Images keep the names capture.json refers to. The metadata has one
      // fixed name in every shard, so it takes the shard's number.
      for (const file of existsSync(from) ? readdirSync(from) : [])
        copyNew(
          join(from, file),
          join(
            out,
            kind,
            file.endsWith('.png')
              ? file
              : file.replace(/(\.[^.]*)?$/, `.shard-${receipt.shard}$1`),
          ),
        );
    }
    if (isFile(join(gallery, 'index.html')))
      copyNew(
        join(gallery, 'index.html'),
        join(out, `index.shard-${receipt.shard}.html`),
      );
  }
  writeFileSync(
    join(out, 'index.html'),
    `<!doctype html>\n<meta charset="utf-8" />\n<title>Station build gallery</title>\n<h1>Station build gallery</h1>\n<ul>\n${shards
      .map(
        ({ receipt, capture }) =>
          `<li><a href="index.shard-${receipt.shard}.html">Shard ${receipt.shard}: ${capture.screens.length} screens</a></li>`,
      )
      .join('\n')}\n</ul>\n`,
  );
  const captures = shards.map(({ capture }) => capture);
  const byName = new Map(
    captures.flatMap(({ screens }) =>
      screens.map((screen) => [screen.name, screen]),
    ),
  );
  const retention = captures.map((c) => c.assetDiagnosticsRetention);
  const merged = {
    ...captures[0],
    capturedAt: captures.map(({ capturedAt }) => capturedAt).sort()[0],
    assetDiagnosticsRetention:
      retention.find((value) => value !== 'RETAINED') ?? retention[0],
    // Measured per shard; each shard's own is under `shards`.
    assetDiagnosticsBudget: null,
    selection: null,
    secondCaptures: captures.flatMap((c) => c.secondCaptures ?? []),
    lostFileCaptures: captures.flatMap((c) => c.lostFileCaptures ?? []),
    shards: shards.map(({ receipt, capture }) => ({
      ...receipt,
      screens: capture.screens.length,
      runId: capture.runId ?? null,
      capturedAt: capture.capturedAt,
      assetDiagnosticsRetention: capture.assetDiagnosticsRetention,
      assetDiagnosticsBudget: capture.assetDiagnosticsBudget ?? null,
    })),
    screens: expected.flatMap((name) => byName.get(name) ?? []),
  };
  writeFileSync(
    join(out, 'capture.json'),
    `${JSON.stringify(merged, null, 2)}\n`,
  );
}

function runMerge(options) {
  const expected = readScreens(options.map);
  const plan = partitionScreens(expected);
  const shards = readShards(options.shards).sort(
    (a, b) => a.receipt.shard - b.receipt.shard,
  );
  const problems = shardProblems(shards, {
    plan,
    expected,
    tree: options.tree,
  });
  if (problems.length > 0) throw new Error(problems.join('; '));
  const { capture, reasons } = judgeShards(shards);
  writeGallery(shards, expected, options.out);
  for (const reason of reasons)
    console.error(`::error title=Gallery capture failed::${reason}`);
  console.error(
    `Combined ${expected.length} screen(s) from ${shards.length} shard(s); capture: ${capture}.`,
  );
  console.log(`capture=${capture}`);
}

const REQUIRED = {
  plan: ['map'],
  merge: ['map', 'shards', 'tree', 'out'],
};

function main([mode, ...flags]) {
  try {
    if (!Object.hasOwn(REQUIRED, mode ?? ''))
      throw new Error('usage: gallery-shards.mjs plan|merge --...');
    const options = {};
    for (const flag of flags) {
      const match = /^--([a-z]+)=(.*)$/.exec(flag);
      if (!match || !REQUIRED[mode].includes(match[1]))
        throw new Error(`unknown argument ${flag}`);
      options[match[1]] = match[2];
    }
    for (const key of REQUIRED[mode])
      if (!options[key]) throw new Error(`${mode} requires --${key}`);
    if (mode === 'plan') runPlan(options);
    else runMerge(options);
  } catch (error) {
    console.error(
      `::error title=Gallery shards::${error instanceof Error ? error.message : error}`,
    );
    process.exitCode = 1;
  }
}

if (invokedDirectly(import.meta.url)) main(process.argv.slice(2));
