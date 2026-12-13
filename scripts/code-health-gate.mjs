import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { holdHeavyCheckSlotForProcess } from './lib/heavy-check-slots.mjs';
import { ensureLivenessScale } from './lib/liveness-scale-resolve.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  runFallowAnalysis,
  summarizeFallowReports,
} from './run-fallow-audit.mjs';

/** Fallow 3.33 assigns repeated function names an occurrence suffix, so
 * each complexity row counts once. Validate every row and both totals.
 * See fallow-rs/fallow crates/api/src/audit_complexity.rs. */
function complexityCounts(report, totalRows) {
  if (report.complexity == null && totalRows === 0)
    return { introduced: 0, inherited: 0 };
  const findings = report.complexity?.findings;
  if (!Array.isArray(findings) || findings.length !== totalRows)
    throw new Error('Code-health report has incomplete complexity rows');
  let introduced = 0;
  for (const finding of findings) {
    if (
      !finding ||
      typeof finding.introduced !== 'boolean' ||
      ['path', 'name', 'exceeded'].some(
        (field) => typeof finding[field] !== 'string' || !finding[field].trim(),
      )
    )
      throw new Error(
        'Code-health report has incomplete complexity finding attribution',
      );
    if (finding.introduced) introduced++;
  }
  return { introduced, inherited: findings.length - introduced };
}

/**
 * Fallow 3.48 attributes duplication by clone REGION, not by clone group. The
 * detector keeps each maximal repeat, so one paste can be several groups whose
 * instances overlap; the audit merges those into one region, grades the
 * region, and counts regions in `duplication_introduced` and
 * `duplication_inherited` (fallow-rs/fallow crates/api/src/audit_run/
 * clone_regions.rs and audit_keys.rs `duplication_introduced_count`). Only when
 * it graded no region does it fall back to counting groups. `summary.
 * duplication_clone_groups` always counts groups, so the two totals differ
 * whenever a region holds more than one group (#5839).
 *
 * `null` means the report carries no `clone_regions`: the group rule applies,
 * as it did for every report before regions. A report that does carry them
 * must partition its groups: each group in exactly one region, each region
 * flagged, each group carrying a `region` index that names the region listing
 * it, and each region's flag agreeing with its groups (introduced exactly when
 * any group in it is). Anything else is refused rather than counted.
 */
function duplicationRegionCounts(report, totalGroups) {
  const regions = report.duplication?.clone_regions;
  if (regions === undefined) return null;
  const groups = report.duplication.clone_groups;
  const incomplete = () =>
    new Error(
      'Code-health report has incomplete duplication region attribution',
    );
  if (
    !Array.isArray(regions) ||
    !Array.isArray(groups) ||
    groups.length !== totalGroups
  )
    throw incomplete();
  const owner = new Array(totalGroups).fill(-1);
  let introduced = 0;
  for (const [index, region] of regions.entries()) {
    if (
      typeof region?.introduced !== 'boolean' ||
      !Array.isArray(region.groups) ||
      region.groups.length === 0
    )
      throw incomplete();
    for (const group of region.groups) {
      if (
        !Number.isSafeInteger(group) ||
        group < 0 ||
        group >= totalGroups ||
        owner[group] !== -1
      )
        throw incomplete();
      owner[group] = index;
    }
    if (region.introduced) introduced++;
  }
  if (
    owner.includes(-1) ||
    groups.some(
      (group, i) =>
        !group ||
        group.region !== owner[i] ||
        typeof group.introduced !== 'boolean',
    )
  )
    throw incomplete();
  // Fallow grades a region introduced exactly when one of its groups adds
  // duplication, so an inherited region cannot hold an introduced group, and an
  // introduced region may still hold inherited ones.
  for (const region of regions) {
    if (region.groups.some((g) => groups[g].introduced) !== region.introduced)
      throw incomplete();
  }
  return { introduced, inherited: regions.length - introduced };
}

/**
 * An EMPTY comparison: the analyzer was asked for everything changed since a
 * commit and found no changed file at all, so it emits no `dead_code` section
 * rather than an empty one. That is not a malformed report — there was nothing
 * to attribute — and refusing it with `Missing unused_exports findings` named a
 * symptom two steps from its cause (#2094). It is reached by dispatching PR: CI on
 * `main`: a dispatch has no pull request, so `STATION_CI_FAST_BASE` is empty,
 * the base falls back to `origin/main`, and on `main` that IS the head.
 *
 * Derived from the report's own `changed_files_count` rather than from
 * comparing the two SHAs, because the question is what the analyzer compared,
 * not what it was asked to compare: an empty commit reaches the same state
 * with two different SHAs. The summary totals must agree — a report claiming
 * findings while reporting no changed file is malformed and must still be
 * refused, and an absent count is not a zero.
 *
 * This infers no base. The note in `runCodeHealthGate` still holds: the base
 * is whatever the caller supplied, and nothing here derives one from a branch.
 */
function comparedNothing(report, summary) {
  return (
    report.changed_files_count === 0 &&
    summary.dead_code_issues === 0 &&
    summary.complexity_findings === 0 &&
    summary.duplication_clone_groups === 0
  );
}

/** Scores and estimated coverage require judgment; new unused API needs a caller. */
export function evaluateCodeHealthAudit(report, base, head) {
  const summary = summarizeFallowReports('changed', [report]);
  if (
    report.kind !== 'audit' ||
    report.base_ref !== base ||
    typeof report.head_sha !== 'string' ||
    report.head_sha.length < 7 ||
    !head.startsWith(report.head_sha) ||
    report.attribution?.gate !== 'new-only'
  )
    throw new Error(
      'Code-health report lacks the requested base/head attribution',
    );
  const introduced = {};
  let duplicationUnit = 'clone groups';
  for (const [kind, total] of [
    ['dead_code', summary.dead_code_issues],
    ['complexity', summary.complexity_findings],
    ['duplication', summary.duplication_clone_groups],
  ]) {
    const added = report.attribution[`${kind}_introduced`];
    const inherited = report.attribution[`${kind}_inherited`];
    // Complexity and duplication attribute per row / per region; the rest
    // count against the summary total.
    const rows =
      kind === 'complexity'
        ? complexityCounts(report, total)
        : kind === 'duplication'
          ? duplicationRegionCounts(report, total)
          : null;
    if (kind === 'duplication' && rows) duplicationUnit = 'clone regions';
    if (
      !Number.isSafeInteger(added) ||
      added < 0 ||
      !Number.isSafeInteger(inherited) ||
      inherited < 0 ||
      (rows
        ? added !== rows.introduced || inherited !== rows.inherited
        : added + inherited !== total)
    )
      throw new Error(`Code-health report has incomplete ${kind} attribution`);
    introduced[kind] = added;
  }
  const emptyComparison = comparedNothing(report, summary);
  const blockers = [];
  for (const kind of ['unused_exports', 'unused_types']) {
    const findings = report.dead_code?.[kind];
    if (!Array.isArray(findings)) {
      // The two cases the old message could not tell apart: the analyzer
      // returned no attribution for a comparison that HAD changed files
      // (a real fault, still refused), versus a comparison that had nothing
      // to attribute.
      if (emptyComparison) continue;
      throw new Error(
        `Code-health report has no ${kind} attribution for ${report.changed_files_count} changed file(s)`,
      );
    }
    for (const finding of findings) {
      if (typeof finding.introduced !== 'boolean')
        throw new Error(`Missing ${kind} finding attribution`);
      if (finding.introduced) blockers.push({ kind, ...finding });
    }
  }
  return {
    passed: blockers.length === 0,
    emptyComparison,
    introduced,
    // What `introduced.duplication` counts: regions on fallow 3.48 and later,
    // groups on a report with no `clone_regions`.
    duplicationUnit,
    blockers,
    summary,
  };
}

async function runCodeHealthGate(root, baseRef) {
  const git = (args) =>
    execFileSyncBounded('git', args, {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  // Never infer the base from this branch's upstream: after a push that may be
  // the candidate itself, which would turn every new finding into inherited debt.
  const base = git(['rev-parse', '--verify', `${baseRef}^{commit}`]);
  const head = git(['rev-parse', 'HEAD']);
  const parent = join(root, '.kontourai/code-health');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, 'review-'));
  const args = ['--changed-since', base, '--gate', 'new-only'];
  // Candidate baseline edits cannot hide its new findings. Always read the
  // three allowances from the same immutable upstream revision being compared.
  for (const [file, option] of [
    ['dead-code.json', '--dead-code-baseline'],
    ['health.json', '--health-baseline'],
    ['dupes.json', '--dupes-baseline'],
  ]) {
    const path = join(directory, file);
    writeFileSync(
      path,
      `${git(['show', `${base}:fallow-baselines/${file}`])}\n`,
    );
    args.push(option, path);
  }
  const reportPath = join(directory, 'audit.json');
  const report = await runFallowAnalysis(root, 'audit', reportPath, args);
  if (git(['rev-parse', 'HEAD']) !== head)
    throw new Error('Source revision changed during code-health analysis');
  const result = {
    base,
    head,
    report: relative(root, reportPath),
    ...evaluateCodeHealthAudit(report, base, head),
  };
  writeFileSync(
    join(directory, 'gate.json'),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  return result;
}

if (invokedDirectly(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length && !args[0].startsWith('--base=')))
      throw new Error(
        'Usage: node scripts/code-health-gate.mjs [--base=<ref>]',
      );
    const base =
      args[0]?.slice('--base='.length) ||
      process.env.STATION_CI_FAST_BASE ||
      'origin/main';
    if (!base || base.startsWith('-'))
      throw new Error('Invalid code-health base');
    // One fallow audit reached 5.1 GiB; two worktrees running this gate at
    // once got a Station engine OOM-killed (#5080). Queue for the host-wide
    // heavy-check slot, however the gate was started.
    if (!(await holdHeavyCheckSlotForProcess('code-health-gate')))
      throw new Error('No heavy-check slot; the gate did not run');
    await ensureLivenessScale();
    const result = await runCodeHealthGate(process.cwd(), base);
    console.log(JSON.stringify(result, null, 2));
    // An empty comparison must say what it is rather than borrow the verdict
    // of a real one: this run evaluated nothing, which is not the same claim
    // as "nothing was wrong" (#2094).
    console.log(
      result.emptyComparison
        ? `Compared ${result.base} against ${result.head}: no changed file, so nothing was analyzed and no unused export or type was evaluated. This is not a statement about the tree's code health. A PR: CI dispatch on main reaches this — a dispatch has no pull request, so the base falls back to origin/main, which on main IS the head. Pass --base=<ref> or set STATION_CI_FAST_BASE to compare against something.`
        : 'New unused exports/types require a real caller or an explicit entrypoint/public-API contract. Review other introduced findings in the raw report; complexity and estimated coverage are advisory.',
    );
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        result.emptyComparison
          ? `\n### Code-health change review\n\nNo changed file between base ${result.base} and source ${result.head}, so nothing was analyzed. The zeroes below are the absence of a comparison, not the absence of findings.\n`
          : `\n### Code-health change review\n\nNew candidates: ${result.introduced.dead_code} dead/dependency, ${result.introduced.complexity} complexity, ${result.introduced.duplication} ${result.duplicationUnit} (${result.summary.duplication_clone_groups} clone groups in all). Unused export/type blockers: ${result.blockers.length}.\n\nSource: ${result.head}; base: ${result.base}. Full report: ${result.report} in the fast-feedback artifact. Counts describe candidates, not confirmed defects.\n`,
      );
    process.exitCode = result.passed ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
