#!/usr/bin/env node
import { changedSources } from './lib/changed-sources.mjs';
import { reviewChanges } from './lib/implementation-review.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { MUTATIONS } from './run-test-mutations.mjs';

const advice = {
  'as-any': 'Validate the value at its boundary instead of asserting any.',
  'as-unknown':
    'Replace the double assertion with narrowing or a typed adapter.',
  'empty-catch':
    'Check that failures reach the caller or explain why they can be ignored.',
  'unowned-interval': 'Check teardown, cancellation and overlap on slow ticks.',
  'loop-io':
    'Measure calls on a large input. Check batching, user scope and freshness.',
  'duplicate-body':
    'Compare both owners before adding a second implementation.',
  'forwarding-wrapper':
    'Check for an existing API and remove redundant forwarding.',
  'sensitive-log':
    'Verify redaction with synthetic credentials and adjacent public fields.',
  'import-cycle':
    'Review shared ownership and keep type-only imports explicit.',
  dependency: 'Check for an existing dependency and run npm run audit:policy.',
  'install-script':
    'Review lifecycle execution and run npm run dependencies:check.',
};

function main(args) {
  if (args.some((arg) => !['--staged', '--json'].includes(arg)))
    throw new Error(
      'Usage: npm run check:implementation -- [--staged] [--json]',
    );
  const start = performance.now();
  const staged = args.includes('--staged');
  const changes = changedSources(staged);
  const findings = reviewChanges(changes);
  const paths = new Set(changes.map((change) => change.file));
  const mutations = MUTATIONS.filter(
    (m) => m.files.some((f) => paths.has(f.path)) || paths.has(m.test),
  ).map((m) => m.id);
  const blocked = findings.filter((f) => f.blocking).length;
  const summary = {
    scope: staged ? 'index' : 'branch and working tree',
    files: paths.size,
    blocked,
    review: findings.length - blocked,
    elapsedMs: Math.round(performance.now() - start),
  };
  if (args.includes('--json'))
    console.log(JSON.stringify({ summary, findings, mutations }));
  else printReview(summary, findings, mutations);
  if (blocked) process.exitCode = 1;
}

function printReview(summary, findings, mutations) {
  for (const f of findings) {
    const at = JSON.stringify(f.file) + (f.line ? `:${f.line}` : '');
    const detail = f.related ?? f.name;
    console.log(
      `${f.blocking ? 'FAIL' : 'REVIEW'} ${f.rule} ${at}${detail ? ' ' + JSON.stringify(detail) : ''}  ${advice[f.rule]}`,
    );
  }
  for (const id of mutations)
    console.log(
      `After a clean commit: npm run test:mutation:smoke -- --case=${id}`,
    );
  if (summary.scope !== 'index' || findings.length || mutations.length)
    console.log(
      `Implementation check (${summary.scope}) — ${summary.files} files, ${summary.blocked} blocking, ${summary.review} for review, ${summary.elapsedMs}ms`,
    );
}

if (invokedDirectly(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error('Implementation check incomplete:', error.message);
    process.exitCode = 2;
  }
}
