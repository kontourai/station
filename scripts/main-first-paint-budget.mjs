#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { githubRequest } from './ci-merge-group-verdict.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  FIRST_PAINT_APPROVAL_LABEL,
  firstPaintHeadApproved,
  firstPaintLabelApproved,
} from './lib/ui-first-paint-approval.mjs';
import { LANDING_PROOF_STEP } from './source-verification-policy.mjs';

/**
 * May the cold Home start on main have grown as much as it did?
 *
 * Every landing had its own allowance, judged on its own head. Main's range
 * can hold several landings, so it may grow by the sum of what they were
 * allowed: the normal allowance each, or, for a head whose growth the owner
 * approved, what was measured on exactly that head. Growth beyond that sum
 * comes from the combination, and nobody approved it. The total limit moves
 * only up to the total that was measured on an approved head.
 *
 * Runs only after the probe measured growth. Exit 0: accounted for. Exit 1:
 * not accounted for. Exit 2: could not be judged, which is no finding about
 * the start size.
 */

export const FIRST_PAINT_REPORT_ARTIFACT = 'first-paint';
const SHA = /^[0-9a-f]{40}$/;
/** The same numbers as FIRST_PAINT_* in ui-first-paint-measurement.mts. */
export const LANDING_ALLOWANCE_BYTES = 1024;
export const TOTAL_LIMIT_BYTES = 780_000;

function growthOf(report) {
  const { delta, candidate } = report?.result ?? {};
  if (
    ![delta?.requests, delta?.encodedBytes, candidate?.encodedBytes].every(
      Number.isSafeInteger,
    )
  )
    throw new Error('malformed first-paint report');
  return {
    requests: delta.requests,
    bytes: delta.encodedBytes,
    total: candidate.encodedBytes,
  };
}

/**
 * @param {{
 *   report: any,
 *   landings: Array<{ sha: string, head: string, approved: boolean }>,
 *   reportOf: (head: string) => any,
 * }} options
 */
export function judgeMainFirstPaint({ report, landings, reportOf }) {
  const measured = growthOf(report);
  const allowed = { requests: 0, bytes: 0, total: TOTAL_LIMIT_BYTES };
  for (const landing of landings) {
    const own = landing.approved ? growthOf(reportOf(landing.head)) : null;
    allowed.total = Math.max(allowed.total, own?.total ?? 0);
    allowed.requests += Math.max(0, own?.requests ?? 0);
    allowed.bytes += Math.max(LANDING_ALLOWANCE_BYTES, own?.bytes ?? 0);
  }
  return {
    ok:
      measured.requests <= allowed.requests &&
      (measured.bytes <= 0 ||
        (measured.bytes <= allowed.bytes && measured.total <= allowed.total)),
    measured,
    allowed,
  };
}

async function pages(request, path) {
  const rows = [];
  for (let page = 1; page <= 10; page += 1) {
    const answer = await request(`${path}?per_page=100&page=${page}`);
    if (!Array.isArray(answer)) throw new Error(`malformed answer: ${path}`);
    rows.push(...answer);
    if (answer.length < 100) return rows;
  }
  throw new Error(`truncated answer: ${path}`);
}

/** The pull request that landed as this commit, or null for a plain push. */
export async function landingOf({ sha, repository, request, approvers }) {
  const pulls = (
    await pages(request, `repos/${repository}/commits/${sha}/pulls`)
  ).filter((pull) => pull?.merge_commit_sha === sha && pull.merged_at);
  if (pulls.length === 0) return null;
  if (pulls.length > 1) throw new Error(`${sha.slice(0, 12)} is ambiguous`);
  const [{ number, head, labels }] = pulls;
  if (!Number.isSafeInteger(number) || !SHA.test(head?.sha ?? ''))
    throw new Error(`malformed pull request of ${sha.slice(0, 12)}`);
  let approved = false;
  if (labels?.some(({ name }) => name === FIRST_PAINT_APPROVAL_LABEL)) {
    const read = (path) => pages(request, `repos/${repository}/${path}`);
    approved =
      firstPaintLabelApproved(
        await read(`issues/${number}/events`),
        approvers,
      ) &&
      firstPaintHeadApproved({
        reviews: await read(`pulls/${number}/reviews`),
        comments: await read(`issues/${number}/comments`),
        maintainers: approvers,
        head: head.sha,
      });
  }
  return { sha, head: head.sha, approved };
}

function command(file, args) {
  const { error, status, stdout, stderr } = spawnSync(file, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
  });
  if (error) throw error;
  if (status !== 0)
    throw new Error(`${file} ${args[0]} exited ${status}: ${stderr.trim()}`);
  return stdout;
}

async function listed(request, path, field) {
  const answer = await request(
    `${path}${path.includes('?') ? '&' : '?'}per_page=100`,
  );
  const rows = answer?.[field];
  if (!Array.isArray(rows) || answer.total_count !== rows.length)
    throw new Error(`malformed or truncated answer: ${path}`);
  return rows;
}

/**
 * The measurement behind the landing proof of exactly this head. The artifact
 * has to come from this repository's `PR: CI`, from the newest attempt that
 * recorded a complete landing proof, and from that attempt or, when only
 * failed jobs were repeated, the last attempt before it that measured.
 */
export async function findReportArtifact({ head, repository, request }) {
  const api = `repos/${repository}/actions`;
  const runs = (
    await listed(
      request,
      `${api}/workflows/ci.yml/runs?event=pull_request_target&head_sha=${head}`,
      'workflow_runs',
    )
  )
    .filter(
      (run) =>
        run.event === 'pull_request_target' &&
        run.path === '.github/workflows/ci.yml' &&
        run.head_sha === head &&
        run.repository?.full_name === repository &&
        run.head_repository?.full_name === repository &&
        Number.isSafeInteger(run.id) &&
        Number.isSafeInteger(run.run_attempt),
    )
    .sort(
      (left, right) =>
        Date.parse(right.run_started_at) - Date.parse(left.run_started_at) ||
        right.id - left.id,
    );
  for (const run of runs) {
    const jobs = await listed(
      request,
      `${api}/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
      'jobs',
    );
    const proven = jobs.filter(
      (job) =>
        job.name === 'fast-checks' &&
        job.head_sha === head &&
        job.conclusion === 'success' &&
        job.steps?.some(
          (step) =>
            step.name === LANDING_PROOF_STEP && step.conclusion === 'success',
        ),
    );
    if (proven.length !== 1) continue;
    const prefix = `${FIRST_PAINT_REPORT_ARTIFACT}-${head}-${run.id}-`;
    const [artifact] = (
      await listed(request, `${api}/runs/${run.id}/artifacts`, 'artifacts')
    )
      .filter(
        (entry) =>
          entry.name.startsWith(prefix) &&
          /^[1-9][0-9]*$/.test(entry.name.slice(prefix.length)) &&
          Number(entry.name.slice(prefix.length)) <= run.run_attempt &&
          !entry.expired &&
          entry.workflow_run?.id === run.id &&
          entry.workflow_run.head_sha === head,
      )
      .sort(
        (left, right) =>
          Number(right.name.slice(prefix.length)) -
          Number(left.name.slice(prefix.length)),
      );
    if (artifact) return { run: run.id, name: artifact.name };
    break;
  }
  throw new Error(`no start size report behind the proof of ${head}`);
}

async function downloadReport(options) {
  const { run, name } = await findReportArtifact(options);
  const directory = mkdtempSync(join(tmpdir(), 'station-first-paint-'));
  try {
    command('gh', [
      'run',
      'download',
      String(run),
      '--repo',
      options.repository,
      '--name',
      name,
      '--dir',
      directory,
    ]);
    return JSON.parse(
      readFileSync(join(directory, 'ui-first-paint.json'), 'utf8'),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function main(env = process.env) {
  try {
    const { LANDING_BASE: base, GITHUB_SHA: sha, GITHUB_REPOSITORY } = env;
    if (!SHA.test(base ?? '') || !SHA.test(sha ?? ''))
      throw new Error('missing landing range');
    const request = githubRequest({
      token: env.GH_TOKEN,
      apiUrl: env.GITHUB_API_URL,
    });
    const approvers = new Set(
      (env.STATION_FIRST_PAINT_APPROVERS ?? '')
        .toLowerCase()
        .split(/[,\s]+/)
        .filter(Boolean),
    );
    const landings = [];
    const reports = new Map();
    for (const commit of command('git', [
      'rev-list',
      '--first-parent',
      `${base}..${sha}`,
    ])
      .split('\n')
      .filter(Boolean)) {
      const landing = await landingOf({
        sha: commit,
        repository: GITHUB_REPOSITORY,
        request,
        approvers,
      });
      if (!landing) continue;
      landings.push(landing);
      if (landing.approved)
        reports.set(
          landing.head,
          await downloadReport({
            head: landing.head,
            repository: GITHUB_REPOSITORY,
            request,
          }),
        );
    }
    const { ok, measured, allowed } = judgeMainFirstPaint({
      report: JSON.parse(readFileSync(env.STATION_FIRST_PAINT_REPORT, 'utf8')),
      landings,
      reportOf: (head) => reports.get(head),
    });
    const line = `Cold Home start on main: ${measured.bytes} B and ${measured.requests} requests more than ${base.slice(0, 12)}; its ${landings.length} landings account for ${allowed.bytes} B and ${allowed.requests}, up to ${allowed.total} B in total (now ${measured.total})`;
    console.log(ok ? line : `::error::${line}`);
    if (ok && env.GITHUB_OUTPUT)
      appendFileSync(env.GITHUB_OUTPUT, 'accounted=true\n');
    return ok ? 0 : 1;
  } catch (error) {
    console.error(
      `::error::The start size on main could not be judged, which is no finding about it: ${error.message}`,
    );
    return 2;
  }
}

if (invokedDirectly(import.meta.url)) process.exitCode = await main();
