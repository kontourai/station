#!/usr/bin/env node
// Nightly documentation freshness sweep (#2923). Pull requests own the
// freshness of what they change; entries staled by a combination of merges
// are reported here instead of failing the merge queue or main.
//
//   node scripts/docs-freshness-sweep.mjs --report <path>
//   node scripts/docs-freshness-sweep.mjs --upsert --report <path> --repo <owner/name>
//
// --report runs the catch-up report (`docs:impact --catch-up`) plus capture
// freshness and writes ONE issue body. --upsert keeps a single tracking issue
// with a stable title current: open while reviews or coverage gaps remain.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  assertReportRevision,
  postableReport,
  runGh,
  upsertTrackingIssue,
} from './lib/tracking-issue.mjs';

export const SWEEP_ISSUE_TITLE = 'Documentation freshness sweep';
export const SWEEP_ISSUE_LABELS = Object.freeze(['documentation', 'P2']);
const MARKER = 'docs-freshness-sweep';
/** GitHub refuses issue bodies over 65,536 characters. */
export const SWEEP_BODY_LIMIT = 60_000;

export function buildFreshnessReport({
  revision,
  generatedAt,
  staleReviews,
  staleCaptures,
  removedDependencies,
  unmappedCount,
  unrecordedDocuments = [],
  partialReviews = [],
}) {
  const staleCount =
    staleReviews.length + staleCaptures.length + removedDependencies.length;
  const outstanding =
    staleCount + unrecordedDocuments.length + partialReviews.length;
  const head = [
    `<!-- ${MARKER} stale=${outstanding} revision=${revision} -->`,
    `# ${SWEEP_ISSUE_TITLE}`,
    '',
    `Swept ${revision} (${generatedAt}). Pull requests must re-review records their own diff makes stale. The sweep also tracks gaps in review coverage. Review each changed input against its recorded revision (\`npm run docs:review:record -- --show-delta <path>\` prints the diff), then record it with \`npm run docs:review:record -- <path> --note "<what you checked>"\`. See [Maintaining documentation](../blob/main/docs/guides/documentation-review-ledger.md#keep-reviews-fresh).`,
    '',
    `Stale reviews: ${staleReviews.length}. Stale captures: ${staleCaptures.length}. Removed review coverage: ${removedDependencies.length}. Unmapped changed paths since the coverage baseline: ${unmappedCount} (see \`npm run docs:impact -- --catch-up\`).`,
    '',
    `Without a review record: ${unrecordedDocuments.length}. Partial reviews: ${partialReviews.length}. These counts describe review coverage. Classify new documents and review current claims before recording them. Preserve historical and generated material.`,
    '',
  ];
  const lines = [
    ...staleReviews.map(
      (review) =>
        `- [ ] review \`${review.path}\`: ${review.changedInputs.map((input) => `\`${input}\` (reviewed ${String(review.reviewedRevisions?.[input]).slice(0, 12)})`).join(', ')}`,
    ),
    ...staleCaptures.map(
      (capture) =>
        `- [ ] capture \`${capture.path}\`: ${capture.changed.map((input) => `\`${input}\``).join(', ')}`,
    ),
    ...removedDependencies.map(
      (entry) =>
        `- [ ] removed coverage \`${entry.path}\` (record removed: ${entry.recordRemoved}): ${entry.sourcesRemoved.map((input) => `\`${input}\``).join(', ')}`,
    ),
    ...partialReviews.map((path) => `- [ ] partial review \`${path}\``),
    ...unrecordedDocuments.map((path) => `- [ ] no review record \`${path}\``),
  ];
  if (!lines.length) lines.push('_No outstanding reviews or coverage gaps._');
  const body = [...head];
  let length = body.join('\n').length;
  for (const [index, line] of lines.entries()) {
    const omitted = `\n_${lines.length - index} more entries omitted from this issue; the sweep job log lists all of them._`;
    if (length + line.length + 1 + omitted.length > SWEEP_BODY_LIMIT) {
      body.push(omitted.trim());
      break;
    }
    body.push(line);
    length += line.length + 1;
  }
  return { staleCount: outstanding, body: `${body.join('\n')}\n`, lines };
}

export function reportStaleCount(report) {
  const match = new RegExp(
    `^<!-- ${MARKER} stale=(\\d+) revision=([a-f0-9]{40}) -->$`,
    'm',
  ).exec(report);
  if (!match) throw new Error(`report is missing the ${MARKER} marker`);
  return Number(match[1]);
}

export function reportRevision(report) {
  const match = new RegExp(
    `^<!-- ${MARKER} stale=\\d+ revision=([a-f0-9]{40}) -->$`,
    'm',
  ).exec(report);
  if (!match) throw new Error(`report is missing the ${MARKER} marker`);
  return match[1];
}

const checkedOutRevision = () =>
  execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();

/**
 * Create, update, reopen or close the single tracking issue. The report comes
 * from another job, so it must be stamped with this job's checkout (`head`;
 * that proves it is current, not who wrote it), and it is posted only through
 * `postableReport` (no live mentions, size bound on the posted text).
 * @param {{ repo: string, reportPath: string, head?: string, gh?: (args: string[]) => string }} input
 */
export function upsertFreshnessIssue({
  repo,
  reportPath,
  head = checkedOutRevision(),
  gh = runGh,
}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? ''))
    throw new Error('--repo must be owner/name');
  const report = readFileSync(reportPath, 'utf8');
  assertReportRevision(reportRevision(report), head);
  return upsertTrackingIssue({
    repo,
    reportPath: postableReport(reportPath),
    title: SWEEP_ISSUE_TITLE,
    labels: SWEEP_ISSUE_LABELS,
    outstanding: reportStaleCount(report),
    gh,
  });
}

export async function collectFreshnessReport({ root = process.cwd() } = {}) {
  // Loaded here, not at the top: the report needs installed packages
  // (`yaml`, `@kontourai/corpus`), while `--upsert` runs in the workflow job
  // that holds `issues: write` and installs nothing (#4270). Keeping the
  // upsert path's static import graph to Node built-ins is what lets it run
  // there.
  const [{ documentationCatchUp }, { checkDocumentationFreshness }] =
    await Promise.all([
      import('./documentation-impact.mjs'),
      import('./lib/documentation-freshness.mjs'),
    ]);
  const catchUp = await documentationCatchUp({ root });
  if (catchUp.catchUp.historyUnavailable)
    throw new Error(catchUp.catchUp.historyUnavailable);
  const media = await checkDocumentationFreshness({
    root,
    policy: { mode: 'advisory', reason: 'Nightly sweep' },
  });
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
  return buildFreshnessReport({
    revision,
    generatedAt: new Date().toISOString(),
    staleReviews: catchUp.catchUp.staleReviews,
    staleCaptures: media.advisory.filter((entry) => entry.kind === 'capture'),
    removedDependencies: catchUp.catchUp.removedDependencies,
    unmappedCount: catchUp.unmappedPaths.length,
    unrecordedDocuments: catchUp.catchUp.unrecordedDocuments,
    partialReviews: catchUp.catchUp.partialReviews,
  });
}

export async function main(argv = process.argv.slice(2)) {
  const flag = (name) => {
    const index = argv.indexOf(name);
    if (index < 0) return undefined;
    const value = argv[index + 1];
    if (!value || value.startsWith('--'))
      throw new Error(`${name} requires a value`);
    return value;
  };
  const reportPath = flag('--report');
  if (!reportPath) throw new Error('--report <path> is required');
  if (argv.includes('--upsert')) {
    const result = upsertFreshnessIssue({ repo: flag('--repo'), reportPath });
    console.log(
      `[docs-freshness-sweep] ${result.action}${result.number ? ` #${result.number}` : ''}`,
    );
    return;
  }
  const report = await collectFreshnessReport();
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, report.body);
  console.log(`[docs-freshness-sweep] ${report.staleCount} outstanding items`);
  for (const line of report.lines) console.log(line);
}

if (invokedDirectly(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(
      `docs-freshness-sweep: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
