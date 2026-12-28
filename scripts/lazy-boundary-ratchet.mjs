#!/usr/bin/env node

// Counted-baseline gate for #2773 (unguarded code-split surfaces).
//
// A `lazy()` import that rejects is cached by React FOREVER — the rejected
// promise is reused on every subsequent render, so nothing recovers without a
// full reload. A bare `<Suspense fallback={null}>` with no error boundary
// above it therefore turns one 404'd chunk into a blank application.
//
// That is not hypothetical: `station upgrade` and `station service install`
// rebuild `dist-ui` in place, so any tab open across a deploy requests chunk
// filenames that no longer exist. It happened five times in one session on
// 2026-08-15 while delivering builds.
//
// The repo already owns the fix — `src-ui/src/components/LazyBoundary.tsx`
// contains the pending state, catches the rejection, and retries with a
// freshly created lazy component rather than React's cached one. The gap is
// adoption, not capability: 3 files used it against 17 mounting bare when
// this gate was written. An unadopted fix regrows silently, so the count of
// bare mounts may only ever fall.
//
// Follows the established ratchet family (pure exported functions + a
// `main()` gated behind `invokedDirectly(import.meta.url)`,
// `git ls-files`-scoped, checked-in baseline). Counted rather than
// zero-tolerance because the migration is per-call-site: `LazyBoundary` owns
// the `lazy()` creation, so each adoption restructures its call site and a
// big-bang conversion of every surface at once is its own risk.
//
// Scope-integrity note (station#1559 class): a pathspec that silently stops
// matching would make this gate vacuously green, so SCOPE_SENTINELS pins
// files that held a bare mount when the gate was introduced, and the gate
// fails if any of them falls out of the scanned list.

import { readFileSync } from 'node:fs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { gitLsFiles } from './lib/ratchet-utils.mjs';

const SCAN_PATHSPECS = ['src-ui/src'];

const SCOPE_SENTINELS = [
  'src-ui/src/App.tsx',
  'src-ui/src/components/OnboardingGate.tsx',
  'src-ui/src/components/chat-dock/ChatDock.tsx',
];

const BASELINE_PATH = 'scripts/lazy-boundary-baseline.json';

/**
 * A Suspense whose fallback is `null` and which is not wrapped by
 * `LazyBoundary`. `fallback={null}` specifically: a surface that renders a
 * real pending state has been thought about, while `null` is the shape that
 * silently blanks.
 */
const BARE_SUSPENSE = /<Suspense\b[^>]*\bfallback\s*=\s*\{\s*null\s*\}[^>]*>/g;

export function listScannedFiles() {
  return gitLsFiles(['--', ...SCAN_PATHSPECS])
    .filter((line) => line.endsWith('.tsx'))
    .filter((line) => !line.includes('__tests__'));
}

export function countBareMounts(
  files,
  read = (file) => readFileSync(file, 'utf8'),
) {
  const occurrences = [];
  for (const file of files) {
    const source = read(file);
    const matches = source.match(BARE_SUSPENSE);
    if (matches) occurrences.push({ file, count: matches.length });
  }
  return occurrences;
}

/** Where `lazy()` itself belongs: every other late part goes through these. */
const LAZY_OWNER = 'src-ui/src/components/LazyBoundary.tsx';

/**
 * A plain `lazy()`. Its failure takes away whatever stands around it, up to
 * the nearest boundary, and it never comes back by itself. `latePart`,
 * `LazyBoundary` and `renewableLazy` (as `routeLazy`) keep the failure in the
 * part's own place and ask for the file again when the connection is back.
 */
const PLAIN_LAZY = /(?<![\w.])(?:React\.)?lazy\(/g;

export function countPlainLazy(
  files,
  read = (file) => readFileSync(file, 'utf8'),
) {
  return files
    .filter((file) => file !== LAZY_OWNER)
    .map((file) => ({
      file,
      count: read(file).match(PLAIN_LAZY)?.length ?? 0,
    }))
    .filter(({ count }) => count > 0);
}

/** The opening tags of one component, with `{…}` kept whole. */
function openingTags(source, name) {
  const tags = [];
  for (const { index } of source.matchAll(new RegExp(`<${name}\\b`, 'g'))) {
    let depth = 0;
    let end = index + name.length + 1;
    // The type arguments of `<LazyBoundary<Props<Part>> …>`.
    let types = 0;
    do {
      if (source[end] === '<') types += 1;
      else if (source[end] === '>') types -= 1;
      if (types) end += 1;
    } while (types && end < source.length);
    if (source[end] === '>') end += 1;
    for (; end < source.length; end += 1) {
      const character = source[end];
      if (character === '{') depth += 1;
      else if (character === '}') depth -= 1;
      else if (character === '>' && depth === 0) break;
    }
    tags.push(source.slice(index, end));
  }
  return tags;
}

/**
 * A `LazyBoundary` that shows nothing while it loads, and says nothing about
 * what shows when its file does not arrive: then a card appears where nobody
 * saw anything missing. `opens`, `surface`, `unavailable` or `quiet` answers
 * that.
 */
export function countUnansweredQuietParts(
  files,
  read = (file) => readFileSync(file, 'utf8'),
) {
  return files
    .map((file) => ({
      file,
      count: openingTags(read(file), 'LazyBoundary').filter(
        (tag) =>
          (/\bpending=\{\s*null\s*\}/.test(tag) || !/\bpending=/.test(tag)) &&
          !/\b(?:unavailable|surface|opens)=|\squiet\b/.test(tag),
      ).length,
    }))
    .filter(({ count }) => count > 0);
}

export const sum = (occurrences) =>
  occurrences.reduce((total, { count }) => total + count, 0);

export function evaluate(occurrences, files, baseline) {
  const total = sum(occurrences);
  const missingSentinels = SCOPE_SENTINELS.filter(
    (sentinel) => !files.includes(sentinel),
  );
  return {
    total,
    occurrences,
    missingSentinels,
    ceiling: baseline.bareSuspenseCeiling,
    ok: missingSentinels.length === 0 && total <= baseline.bareSuspenseCeiling,
  };
}

function main() {
  const files = listScannedFiles();
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  const result = evaluate(countBareMounts(files), files, baseline);

  if (result.missingSentinels.length > 0) {
    console.error(
      `FAIL: lazy-boundary ratchet scope lost these files: ${result.missingSentinels.join(', ')}`,
    );
    process.exit(1);
  }
  if (!result.ok) {
    console.error(
      `FAIL: ${result.total} bare <Suspense fallback={null}> mounts exceeds the ceiling of ${result.ceiling}.`,
    );
    console.error(
      'A rejected lazy() import is cached by React permanently, so an unguarded',
    );
    console.error(
      'chunk 404 (every station upgrade rebuilds dist-ui) blanks the app until reload.',
    );
    console.error(
      'Wrap the surface in LazyBoundary (src-ui/src/components/LazyBoundary.tsx)',
    );
    console.error('rather than raising this number.');
    for (const entry of result.occurrences) {
      console.error(`  ${entry.file}: ${entry.count}`);
    }
    process.exit(1);
  }
  for (const [found, ceiling, what, advice] of [
    [
      countPlainLazy(files),
      baseline.plainLazyCeiling,
      'plain lazy() parts',
      'Use latePart or LazyBoundary (src-ui/src/components/LazyBoundary.tsx), or routeLazy for a page:\na part whose file is lost then leaves its surroundings alone and comes back by itself.',
    ],
    [
      countUnansweredQuietParts(files),
      baseline.unansweredQuietPartsCeiling,
      "LazyBoundary uses that show nothing and don't say what stands there when the file is lost",
      'Say what stands there when the file does not arrive: opens={{ title, closeLabel }} for a\nwindow, a surface with the name people know for a part with a place, quiet for one nobody asked for.',
    ],
  ]) {
    const count = sum(found);
    if (count > ceiling) {
      console.error(
        `FAIL: ${count} ${what} exceeds the ceiling of ${ceiling}.\n${advice}`,
      );
      for (const entry of found)
        console.error(`  ${entry.file}: ${entry.count}`);
      process.exit(1);
    }
    console.log(`OK: ${count} ${what} (ceiling ${ceiling}); may only fall.`);
  }
  console.log(
    `OK: ${result.total} bare Suspense mounts (ceiling ${result.ceiling}); LazyBoundary adoption may only grow.`,
  );
}

if (invokedDirectly(import.meta.url)) {
  main();
}
