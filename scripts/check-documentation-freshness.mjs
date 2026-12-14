#!/usr/bin/env node
// Recorded documentation review and capture freshness under the shared
// scoped/advisory/strict policy (scripts/lib/documentation-freshness.mjs).
//
//   npm run docs:freshness:check
//   STATION_DOCS_FRESHNESS_BASE=<ref> npm run docs:freshness:check
//   npm run docs:freshness:check -- --json   # { mode, appendOnly, blocking, advisory } or { error: { code } }
//
// Exit 1 names every stale entry this change owns; stale entries outside the
// change are printed as advisory and do not fail.
import {
  assertDocumentationFresh,
  checkDocumentationFreshness,
  formatFreshnessAdvisory,
  isPullRequestContext,
} from './lib/documentation-freshness.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const entryJson = ({ kind, path, changed, rule }) => ({
  kind,
  path,
  changed,
  rule,
});

export async function main(argv = process.argv.slice(2)) {
  const json = argv.includes('--json');
  const explain = argv.includes('--explain');
  if (
    explain &&
    (!json || argv.some((arg) => !['--json', '--explain'].includes(arg)))
  )
    throw new Error(
      'Usage: check-documentation-freshness.mjs --json --explain',
    );
  if (!explain && argv.some((arg) => arg !== '--json'))
    throw new Error('Usage: check-documentation-freshness.mjs [--json]');
  const result = await checkDocumentationFreshness({ explain });
  if (json) {
    // Machine-readable result for callers and tests (#2927): the rule and
    // entries, never the wording of the human report.
    console.log(
      JSON.stringify({
        mode: result.policy.mode,
        // Preserve scoped-base diagnostics without exposing private coordinates in explanation output.
        reason: explain
          ? result.explanation.context.modeReason
          : result.policy.reason,
        base: explain
          ? result.explanation.context.declaredBase.display
          : (result.policy.base ?? null),
        mergeBase: explain
          ? result.explanation.context.mergeBase.commit
          : (result.policy.mergeBase ?? null),
        historyUnavailable:
          explain && result.historyUnavailable !== undefined
            ? 'History unavailable; details redacted.'
            : result.historyUnavailable,
        appendOnly: result.policy.appendOnly ?? 'not-checked',
        reviews: result.reviews.size,
        captures: result.captures.size,
        blocking: explain
          ? result.explanation.problems
              .slice(0, result.blocking.length)
              .map(entryJson)
          : result.blocking.map(entryJson),
        advisory: explain
          ? result.explanation.problems
              .slice(result.blocking.length)
              .map(entryJson)
          : result.advisory.map(entryJson),
        ...(explain ? { explanation: result.explanation } : {}),
      }),
    );
    if (result.blocking.length) process.exitCode = 1;
    return;
  }
  if (result.historyUnavailable) console.warn(result.historyUnavailable);
  if (result.policy.appendOnly === 'NOT_VERIFIED')
    console.warn(
      'Append-only notes: NOT_VERIFIED (no merge base to compare against); a deleted note would pass this run.',
    );
  else if (
    !['verified', 'not-applicable'].includes(result.policy.appendOnly) &&
    isPullRequestContext(process.env)
  )
    console.warn(
      `Append-only notes: not checked (${result.policy.mode}); a deleted note would pass this run.`,
    );
  const advisory = formatFreshnessAdvisory(result.policy, result.advisory);
  if (advisory) console.warn(advisory);
  assertDocumentationFresh(result);
  console.log(
    `Documentation freshness (${result.policy.mode}): ${result.reviews.size} reviews and ${result.captures.size} captures checked; ${result.advisory.length} advisory. ${result.policy.reason}`,
  );
}

if (invokedDirectly(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    if (process.argv.includes('--explain')) {
      // Public ledger refusal vocabulary; arbitrary error objects never cross
      // the opt-in diagnostic boundary (including usage/evaluation failures).
      const publicCodes = new Set([
        'archive-exists',
        'capture-review-mismatch',
        'duplicate-note',
        'invalid-json',
        'invalid-shape',
        'misplaced',
        'missing-index',
        'not-canonical',
        'notes-edited',
        'path-too-long',
        'unexpected-file',
        'unsupported-version',
        'write-failed',
        'needs-refresh',
      ]);
      const safe = {
        error: {
          code: publicCodes.has(error?.code) ? error.code : 'error',
          message:
            'Documentation freshness could not be evaluated; details redacted.',
        },
        explanation: {
          schemaVersion: 1,
          status: 'unavailable-evaluation-error',
          context: {
            head: {
              status: 'not-observed',
              commit: null,
              site: 'not-observed',
            },
            atomicSnapshot: false,
          },
          coverage: { status: 'unavailable', entries: [] },
          problems: [],
          redacted: true,
        },
      };
      if (process.argv.includes('--json')) console.log(JSON.stringify(safe));
      else console.error(safe.error.message);
    } else if (process.argv.includes('--json'))
      console.log(
        JSON.stringify({
          error: {
            ...error,
            code: error?.code ?? 'error',
            message: error instanceof Error ? error.message : String(error),
          },
        }),
      );
    else console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
