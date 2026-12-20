import { stripVTControlCharacters } from 'node:util';
import type { PullRequestLinkIdentity } from '@kontourai/station-contracts/conversation-pull-request-links';
import type {
  PullRequestFeedbackCheck,
  PullRequestFeedbackObservation,
} from '@kontourai/station-contracts/pull-request-feedback';
import type {
  PullRequestCheckDetails,
  PullRequestCheckQuery,
} from '@kontourai/station-contracts/pull-request-provider';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import { isRecord } from '../../utils/is-record.js';

type Read = (path: string) => Promise<string>;
const PAGE = 12_000;

/** Only a native Actions run on this repository can supply a job id. */
export function actionsJobId(
  identity: PullRequestLinkIdentity,
  check: PullRequestFeedbackCheck,
) {
  if (
    !check.actionsRunId ||
    !/^[1-9]\d{0,19}$/.test(check.actionsRunId) ||
    !check.url
  )
    return;
  const { owner, name } = identity.repository;
  const prefix = `https://${identity.host}/${owner}/${name}/actions/runs/${check.actionsRunId}/job/`;
  if (!check.url.toLowerCase().startsWith(prefix.toLowerCase())) return;
  return /^([1-9]\d{0,19})(?:\?check_suite_focus=true)?$/.exec(
    check.url.slice(prefix.length),
  )?.[1];
}

/** A push uses the definition on its head. Other events can use a merge
 * commit or the base branch. Never attribute those edges to the PR head. */
async function workflowNeeds(
  read: Read,
  runId: string,
  sha: string,
  jobName: string,
  repo: string,
) {
  const run = JSON.parse(await read(`actions/runs/${runId}`));
  if (
    String(run.id) !== runId ||
    run.event !== 'push' ||
    run.head_sha !== sha ||
    run.head_repository?.full_name?.toLowerCase() !== repo.toLowerCase() ||
    !/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(run.path)
  )
    return;
  const file = JSON.parse(await read(`contents/${run.path}?ref=${sha}`));
  if (
    file.encoding !== 'base64' ||
    typeof file.content !== 'string' ||
    file.content.length > 256_000
  )
    return;
  const { load } = await import('js-yaml');
  const definition = load(Buffer.from(file.content, 'base64').toString(), {
    maxDepth: 24,
    maxAliases: 0,
    maxTotalMergeKeys: 0,
  });
  if (!isRecord(definition) || !isRecord(definition.jobs)) return;
  const jobs = definition.jobs;
  const matches = Object.entries(jobs).filter(
    ([key, value]) => isRecord(value) && (value.name ?? key) === jobName,
  );
  const job = matches[0]?.[1];
  if (
    matches.length !== 1 ||
    !isRecord(job) ||
    job.strategy ||
    job.uses ||
    jobName.includes('${{')
  )
    return;
  const needs = Array.isArray(job.needs) ? job.needs : [job.needs];
  if (
    !needs.length ||
    needs.length > 64 ||
    !needs.every(
      (key) =>
        typeof key === 'string' &&
        /^[\w-]{1,100}$/.test(key) &&
        Object.hasOwn(jobs, key),
    )
  )
    return;
  return needs;
}

// Retain at most one completed, redacted job in memory for paging. Each
// request still verifies the current PR head and the job with GitHub first.
export class GitHubJobLog {
  private latest?: {
    key: string;
    value: Promise<string>;
    timer: NodeJS.Timeout;
  };
  read(key: string, completed: boolean, load: () => Promise<string>) {
    if (this.latest?.key === key && completed) return this.latest.value;
    const value = load().then((text) =>
      redactSecrets(stripVTControlCharacters(text)),
    );
    if (completed) {
      if (this.latest) clearTimeout(this.latest.timer);
      const timer = setTimeout(() => {
        this.latest = undefined;
      }, 60_000);
      timer.unref();
      this.latest = { key, value, timer };
      void value.catch(() => {
        if (this.latest?.value === value) {
          clearTimeout(timer);
          this.latest = undefined;
        }
      });
    }
    return value;
  }
}

export async function readGitHubCheckDetails(
  observation: PullRequestFeedbackObservation,
  query: PullRequestCheckQuery,
  logs: GitHubJobLog,
  gh: (args: string[]) => Promise<{ stdout: string }>,
): Promise<PullRequestCheckDetails> {
  const { identity, headSha } = observation;
  const { jobId, page } = query;
  const check = observation.checks.find(
    (entry) => actionsJobId(identity, entry) === jobId,
  );
  if (
    !check?.actionsRunId ||
    headSha !== query.headSha ||
    !/^[a-f0-9]{40,64}$/i.test(headSha)
  )
    throw Error('Job is not on this head.');
  const repo = `${identity.repository.owner}/${identity.repository.name}`;
  const read: Read = async (path) =>
    (await gh(['api', '--hostname', identity.host, `repos/${repo}/${path}`]))
      .stdout;
  const path = `actions/jobs/${jobId}`;
  const job = JSON.parse(await read(path));
  if (
    String(job.id) !== jobId ||
    job.head_sha !== headSha ||
    String(job.run_id) !== check.actionsRunId ||
    job.html_url !== check.url?.split('?')[0] ||
    typeof job.name !== 'string'
  )
    throw Error('Job identity changed.');
  const failedSteps = Array.isArray(job.steps)
    ? job.steps
        .flatMap((step: unknown) =>
          isRecord(step) &&
          step.conclusion === 'failure' &&
          typeof step.name === 'string'
            ? [redactSecrets(step.name).slice(0, 300)]
            : [],
        )
        .slice(0, 20)
    : [];
  // Redact before slicing, including across page boundaries.
  const [log, needs] = await Promise.all([
    logs
      .read(`${job.html_url}@${headSha}`, job.status === 'completed', () =>
        read(`${path}/logs`),
      )
      .catch(() => undefined),
    page === 0
      ? workflowNeeds(read, check.actionsRunId, headSha, job.name, repo).catch(
          () => undefined,
        )
      : undefined,
  ]);
  const end = (log?.length ?? 0) - page * PAGE;
  return {
    ...query,
    failedSteps,
    needs,
    earlier: end > PAGE,
    ...(log && end > 0 ? { log: log.slice(Math.max(0, end - PAGE), end) } : {}),
  };
}
