import { createHash } from 'node:crypto';
import type {
  ExternalMonitorConfig,
  ExternalMonitorDecision,
  ExternalMonitorObservation,
  ExternalMonitorState,
} from '@kontourai/station-contracts/external-monitor';
import type { IntegrationSecretResolver } from '../secrets/secret-binding-administration.js';

const API = 'https://api.github.com';
const GITHUB_PROBE_DEADLINE_MS = 10_000;
const GITHUB_PROBE_MAX_BYTES = 128 * 1024;
const GITHUB_PROBE_MAX_PAGES = 4;
/** Refusal diagnostics are not source capture; inspect one bounded fragment. */
const GITHUB_403_DIAGNOSTIC_MAX_BYTES = 4 * 1024;
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,98}[A-Za-z0-9])?$/;
type MonitorFetch = (input: string, init: RequestInit) => Promise<Response>;
type GitHubPullRequestTarget = Readonly<{
  owner: string;
  repository: string;
  number: number;
}>;

export function parseGitHubPullRequestTarget(
  target: string,
): GitHubPullRequestTarget {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new Error('Monitor target must be an HTTPS GitHub pull request URL');
  }
  const p = url.pathname.split('/').filter(Boolean);
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'github.com' ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    p.length !== 4 ||
    p[2] !== 'pull' ||
    !NAME.test(p[0]) ||
    !NAME.test(p[1]) ||
    !/^[1-9][0-9]{0,8}$/.test(p[3])
  )
    throw new Error(
      'Monitor target must be exactly https://github.com/<owner>/<repo>/pull/<number>',
    );
  return { owner: p[0], repository: p[1], number: Number(p[3]) };
}
const obs = (
  outcome: ExternalMonitorObservation['outcome'],
  detail: string,
  extra: Partial<ExternalMonitorObservation> = {},
): ExternalMonitorObservation => ({
  outcome,
  observedAt: new Date().toISOString(),
  detail,
  ...extra,
});
const rec = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
async function json(
  fetcher: MonitorFetch,
  url: string,
  init: RequestInit,
  limits: Readonly<{ maxBytes?: number; notFoundDetail?: string }> = {},
): Promise<
  | { value: unknown; sourceTime?: string; link?: string }
  | { outcome: 'terminal' | 'unauthorized' | 'unavailable'; detail: string }
> {
  const maxBytes = limits.maxBytes ?? GITHUB_PROBE_MAX_BYTES;
  const r = await abortable(fetcher(url, init), init.signal);
  if (r.redirected || r.type === 'opaqueredirect')
    return {
      outcome: 'unavailable',
      detail: 'GitHub probe refused a redirect.',
    };
  if (r.status === 401)
    return {
      outcome: 'unauthorized',
      detail: 'GitHub did not authorize this monitor credential.',
    };
  if (r.status === 403)
    return (await githubRateLimited(r))
      ? {
          outcome: 'unavailable',
          detail: 'GitHub rate limit prevented this probe.',
        }
      : {
          outcome: 'unauthorized',
          detail: 'GitHub did not authorize this monitor credential.',
        };
  if (r.status === 404 || r.status === 410)
    return {
      outcome: 'terminal',
      detail: limits.notFoundDetail ?? 'The pull request is unavailable.',
    };
  if (!r.ok)
    return {
      outcome: 'unavailable',
      detail: `GitHub probe returned HTTP ${r.status}.`,
    };
  const length = Number(r.headers.get('content-length') ?? '0');
  if (!Number.isFinite(length) || length > maxBytes)
    return {
      outcome: 'unavailable',
      detail: 'GitHub response exceeded the monitor byte limit.',
    };
  const reader = r.body?.getReader();
  if (!reader)
    return { outcome: 'unavailable', detail: 'GitHub response had no body.' };
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const n = await reader.read();
    if (n.done) break;
    size += n.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return {
        outcome: 'unavailable',
        detail: 'GitHub response exceeded the monitor byte limit.',
      };
    }
    chunks.push(n.value);
  }
  try {
    return {
      value: JSON.parse(
        new TextDecoder().decode(
          Buffer.concat(chunks.map((x) => Buffer.from(x))),
        ),
      ),
      sourceTime: r.headers.get('date') ?? undefined,
      link: r.headers.get('link') ?? undefined,
    };
  } catch {
    return {
      outcome: 'unavailable',
      detail: 'GitHub returned malformed monitor data.',
    };
  }
}

async function githubRateLimited(response: Response): Promise<boolean> {
  if (
    response.headers.get('x-ratelimit-remaining') === '0' ||
    response.headers.has('retry-after')
  )
    return true;
  // GitHub's secondary/abuse response is a 403 whose only reliable marker is
  // its JSON message. A counted reader prevents an attacker from hiding that
  // marker beyond an arbitrary oversized first chunk.
  const reader = response.body?.getReader();
  if (!reader) return false;
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    while (bytes <= GITHUB_403_DIAGNOSTIC_MAX_BYTES) {
      const next = await reader.read();
      if (next.done) break;
      const remaining = GITHUB_403_DIAGNOSTIC_MAX_BYTES + 1 - bytes;
      chunks.push(next.value.slice(0, remaining));
      bytes += next.value.byteLength;
      if (bytes > GITHUB_403_DIAGNOSTIC_MAX_BYTES) break;
    }
    return /secondary rate limit|abuse detection/i.test(
      new TextDecoder().decode(
        Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).subarray(
          0,
          GITHUB_403_DIAGNOSTIC_MAX_BYTES,
        ),
      ),
    );
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function abortable<T>(
  promise: Promise<T>,
  signal: AbortSignal | null | undefined,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted)
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function nextPage(
  link: string | undefined,
  expectedPath: string,
): string | undefined | null {
  if (!link) return undefined;
  const match = link
    .split(',')
    .map((part) => part.trim())
    .find((part) => /rel="?next"?/i.test(part));
  if (!match) return undefined;
  const address = /^<([^>]+)>/.exec(match)?.[1];
  if (!address) return null;
  try {
    const url = new URL(address);
    return url.origin === API && url.pathname === expectedPath
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

async function pages(
  fetcher: MonitorFetch,
  first: string,
  expectedPath: string,
  init: RequestInit,
  extract: (value: unknown) => readonly unknown[] | undefined,
  total: (value: unknown) => number | undefined,
): Promise<
  | readonly unknown[]
  | { outcome: 'terminal' | 'unauthorized' | 'unavailable'; detail: string }
> {
  const values: unknown[] = [];
  let url: string | undefined = first;
  let declaredTotal: number | undefined;
  for (let page = 0; url && page < GITHUB_PROBE_MAX_PAGES; page += 1) {
    const response = await json(fetcher, url, init);
    if ('outcome' in response) return response;
    const rows = extract(response.value);
    if (!rows)
      return {
        outcome: 'unavailable',
        detail: 'GitHub monitor pagination response was incomplete.',
      };
    const count = total(response.value);
    if (
      count !== undefined &&
      (!Number.isInteger(count) || count < rows.length)
    )
      return {
        outcome: 'unavailable',
        detail: 'GitHub monitor pagination response was incomplete.',
      };
    if (declaredTotal === undefined) declaredTotal = count;
    else if (count !== undefined && count !== declaredTotal)
      return {
        outcome: 'unavailable',
        detail: 'GitHub monitor pagination changed while being read.',
      };
    values.push(...rows);
    const next = nextPage(response.link, expectedPath);
    if (next === null)
      return {
        outcome: 'unavailable',
        detail: 'GitHub monitor pagination response was incomplete.',
      };
    url = next;
  }
  if (url || (declaredTotal !== undefined && values.length !== declaredTotal))
    return {
      outcome: 'unavailable',
      detail: 'GitHub monitor pagination response was incomplete.',
    };
  return values;
}
type GitHubCredential = Awaited<
  ReturnType<IntegrationSecretResolver['resolveForIntegration']>
>;

/**
 * The one GitHub credential path every monitor probe uses: an exact
 * secret-binding id resolved through the integration resolver, or no
 * credential at all. The caller settles a returned grant exactly once.
 */
export async function resolveGitHubCredential(input: {
  binding: string | undefined;
  resolver: IntegrationSecretResolver | undefined;
  integrationId: string;
  signal: AbortSignal;
}): Promise<
  { kind: 'resolved'; secret?: GitHubCredential } | { kind: 'unauthorized' }
> {
  if (!input.binding) return { kind: 'resolved' };
  if (!input.resolver) return { kind: 'unauthorized' };
  const resolution = input.resolver.resolveForIntegration({
    integrationId: input.integrationId,
    secretEnvRefs: { GITHUB_TOKEN: input.binding },
  });
  // Aborting a wait does not abort a resolver (the binding may be backed
  // by a keychain or external runner). Keep observing it: if it grants
  // after the probe deadline, immediately release that grant as failed
  // rather than retaining secret material with no child to consume it.
  void resolution.then(
    (late) => {
      if (input.signal.aborted)
        late.settlement.settle({
          outcome: 'failure',
          reason: 'child_establishment_failed',
        });
    },
    () => undefined,
  );
  return {
    kind: 'resolved',
    secret: await abortable(resolution, input.signal),
  };
}

/**
 * Resolves a GitHub credential, runs `use` with it and settles the grant
 * exactly once: a success only when `succeeded` accepts the result, and a
 * failure for any other result or a throw. A binding that cannot be resolved
 * answers `unauthorized()` without running `use`.
 */
export async function withGitHubCredential<T>(
  input: Parameters<typeof resolveGitHubCredential>[0],
  use: (secret: GitHubCredential | undefined) => Promise<T>,
  outcome: Readonly<{
    succeeded: (result: T) => boolean;
    unauthorized: () => T;
  }>,
): Promise<T> {
  const credential = await resolveGitHubCredential(input);
  if (credential.kind === 'unauthorized') return outcome.unauthorized();
  const { secret } = credential;
  let succeeded = false;
  try {
    const result = await use(secret);
    succeeded = outcome.succeeded(result);
    return result;
  } finally {
    secret?.settlement.settle(
      succeeded
        ? { outcome: 'success' }
        : { outcome: 'failure', reason: 'child_establishment_failed' },
    );
  }
}

function githubRequestInit(
  signal: AbortSignal,
  secret: GitHubCredential | undefined,
) {
  return {
    method: 'GET',
    redirect: 'error' as const,
    signal,
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Station-external-monitor',
      ...(secret?.environment.GITHUB_TOKEN
        ? { Authorization: `Bearer ${secret.environment.GITHUB_TOKEN}` }
        : {}),
    },
  };
}

export function decideExternalMonitor(input: {
  state?: ExternalMonitorState;
  observation: ExternalMonitorObservation;
  actionable: boolean;
  budget?: ExternalMonitorConfig['budget'];
}): ExternalMonitorDecision {
  const s = input.state ?? {};
  // A source/task terminal is sticky. Cadence may keep observing, but only an
  // explicit restart can make a new revision eligible to spend a model turn.
  if (s.lastOutcome === 'terminal')
    return {
      outcome: 'terminal',
      shouldDispatch: false,
      nextAction: 'Restart this monitor explicitly before dispatching again.',
    };
  // Budget exhaustion is policy, not a transient probe failure. Do not let a
  // later healthy source observation revive it; explicit restart owns that.
  if (s.lastOutcome === 'budget-exhausted')
    return {
      outcome: 'budget-exhausted',
      shouldDispatch: false,
      nextAction: 'Restart this monitor explicitly after reviewing its budget.',
    };
  const exhausted =
    s.usageKnown === false ||
    (input.budget?.maxTurns !== undefined &&
      (s.completedTurns ?? 0) >= input.budget.maxTurns) ||
    (input.budget?.maxTokens !== undefined &&
      (s.consumedTokens ?? 0) >= input.budget.maxTokens) ||
    (input.budget?.maxRuntimeMs !== undefined &&
      (s.consumedRuntimeMs ?? 0) >= input.budget.maxRuntimeMs);
  if (exhausted)
    return {
      outcome: 'budget-exhausted',
      shouldDispatch: false,
      nextAction: 'Review monitor budget and completed-turn accounting.',
    };
  if (input.observation.outcome !== 'pending')
    return {
      outcome: input.observation.outcome,
      fingerprint: input.observation.fingerprint,
      shouldDispatch: false,
      nextAction:
        input.observation.detail ?? 'Observe the next scheduled check.',
    };
  if (!input.actionable)
    return {
      outcome: 'pending',
      fingerprint: input.observation.fingerprint,
      shouldDispatch: false,
      nextAction: 'Review-ready observation succeeded without a task.',
    };
  if (!input.observation.fingerprint)
    return {
      outcome: 'unavailable',
      shouldDispatch: false,
      nextAction: 'Probe did not provide a canonical fingerprint.',
    };
  if (!s.lastSuccessfulFingerprint)
    return {
      outcome: 'baseline',
      fingerprint: input.observation.fingerprint,
      shouldDispatch: false,
      nextAction: 'Baseline recorded; a later revision may trigger a task.',
    };
  if (
    s.lastSuccessfulFingerprint === input.observation.fingerprint ||
    s.lastTriggeredFingerprint === input.observation.fingerprint
  )
    return {
      outcome: 'unchanged',
      fingerprint: input.observation.fingerprint,
      shouldDispatch: false,
      nextAction: 'No revision change detected.',
    };
  return {
    outcome: 'actionable',
    fingerprint: input.observation.fingerprint,
    shouldDispatch: true,
    nextAction: 'Dispatch exactly one task for this revision.',
  };
}
export async function probeGitHubPullRequest(
  config: ExternalMonitorConfig,
  fetcher: MonitorFetch = fetch,
  resolver?: IntegrationSecretResolver,
): Promise<{ observation: ExternalMonitorObservation; actionable: boolean }> {
  if (
    config.kind !== 'github-pull-request' ||
    config.objective !== 'review-ready'
  )
    throw new Error('Unsupported external monitor');
  const t = parseGitHubPullRequestTarget(config.target),
    c = new AbortController(),
    timer = setTimeout(() => c.abort(), GITHUB_PROBE_DEADLINE_MS);
  let secret: GitHubCredential | undefined;
  let settled = false;
  try {
    const credential = await resolveGitHubCredential({
      binding: config.credentialSecretBinding,
      resolver,
      integrationId: 'external-monitor:github-pull-request',
      signal: c.signal,
    });
    if (credential.kind === 'unauthorized')
      return {
        observation: obs(
          'unauthorized',
          'GitHub credential binding is unavailable.',
        ),
        actionable: false,
      };
    secret = credential.secret;
    if (c.signal.aborted)
      return {
        observation: obs('unavailable', 'GitHub probe timed out.'),
        actionable: false,
      };
    const base = `${API}/repos/${encodeURIComponent(t.owner)}/${encodeURIComponent(t.repository)}`,
      init = githubRequestInit(c.signal, secret);
    const pr = await json(fetcher, `${base}/pulls/${t.number}`, init);
    if ('outcome' in pr)
      return { observation: obs(pr.outcome, pr.detail), actionable: false };
    const p = rec(pr.value),
      head = p && rec(p.head);
    if (
      !p ||
      !head ||
      typeof head.sha !== 'string' ||
      typeof p.state !== 'string' ||
      typeof p.draft !== 'boolean'
    )
      return {
        observation: obs(
          'unavailable',
          'GitHub pull request response was incomplete.',
        ),
        actionable: false,
      };
    if (p.state === 'closed' || p.merged_at)
      return {
        observation: obs('terminal', 'The pull request is closed or merged.', {
          sourceTime:
            typeof p.updated_at === 'string' ? p.updated_at : undefined,
        }),
        actionable: false,
      };
    const checkPath = `/repos/${encodeURIComponent(t.owner)}/${encodeURIComponent(t.repository)}/commits/${encodeURIComponent(head.sha)}/check-runs`;
    const reviewPath = `/repos/${encodeURIComponent(t.owner)}/${encodeURIComponent(t.repository)}/pulls/${t.number}/reviews`;
    const checks = await pages(
      fetcher,
      `${API}${checkPath}?per_page=100`,
      checkPath,
      init,
      (value) => {
        const record = rec(value);
        return Array.isArray(record?.check_runs)
          ? record.check_runs
          : undefined;
      },
      (value) =>
        typeof rec(value)?.total_count === 'number'
          ? (rec(value)?.total_count as number)
          : undefined,
    );
    if (!Array.isArray(checks)) {
      const failed = checks as {
        outcome: 'terminal' | 'unauthorized' | 'unavailable';
        detail: string;
      };
      return {
        observation: obs(failed.outcome, failed.detail),
        actionable: false,
      };
    }
    const reviews = await pages(
      fetcher,
      `${API}${reviewPath}?per_page=100`,
      reviewPath,
      init,
      (value) => (Array.isArray(value) ? value : undefined),
      () => undefined,
    );
    if (!Array.isArray(reviews)) {
      const failed = reviews as {
        outcome: 'terminal' | 'unauthorized' | 'unavailable';
        detail: string;
      };
      return {
        observation: obs(failed.outcome, failed.detail),
        actionable: false,
      };
    }
    const runs = checks;
    const stableRuns = runs
      .map(rec)
      .filter((x): x is Record<string, unknown> => Boolean(x))
      .map((x) => ({
        name: x.name,
        status: x.status,
        conclusion: x.conclusion ?? '',
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const latestReviews = new Map<string, { state: string; at: number }>();
    for (const value of reviews) {
      const review = rec(value),
        user = review && rec(review.user);
      const reviewer =
        user &&
        (typeof user.login === 'string'
          ? user.login
          : typeof user.id === 'number'
            ? String(user.id)
            : undefined);
      const state = review?.state;
      if (!reviewer || typeof state !== 'string')
        return {
          observation: obs(
            'unavailable',
            'GitHub monitor response was partial.',
          ),
          actionable: false,
        };
      const submitted =
        typeof review.submitted_at === 'string'
          ? Date.parse(review.submitted_at)
          : Number.NaN;
      const at = Number.isFinite(submitted)
        ? submitted
        : Number(review.id ?? 0);
      const current = latestReviews.get(reviewer);
      if (!current || at >= current.at)
        latestReviews.set(reviewer, { state: state.toUpperCase(), at });
    }
    const stableReviews = [...latestReviews.entries()]
      .map(([reviewer, review]) => ({ reviewer, state: review.state }))
      .sort((a, b) => a.reviewer.localeCompare(b.reviewer));
    if (
      stableRuns.length !== runs.length ||
      stableRuns.some(
        (x) => typeof x.name !== 'string' || typeof x.status !== 'string',
      )
    )
      return {
        observation: obs('unavailable', 'GitHub monitor response was partial.'),
        actionable: false,
      };
    const failing = stableRuns.some((x) =>
        ['failure', 'timed_out', 'cancelled', 'action_required'].includes(
          String(x.conclusion),
        ),
      ),
      pending = stableRuns.some((x) => x.status !== 'completed'),
      changes = stableReviews.some(
        (review) => review.state === 'CHANGES_REQUESTED',
      ),
      conflict = p.mergeable === false || p.mergeable_state === 'dirty',
      actionable = !p.draft && !pending && (failing || changes || conflict),
      fp = createHash('sha256')
        .update(
          JSON.stringify({
            head: head.sha,
            draft: p.draft,
            state: p.state,
            mergeable:
              p.mergeable === false
                ? 'conflict'
                : p.mergeable === true
                  ? 'clean'
                  : 'pending',
            checks: stableRuns,
            reviews: stableReviews,
          }),
        )
        .digest('hex');
    secret?.settlement.settle({ outcome: 'success' });
    settled = true;
    return {
      observation: obs(
        // A completed, clean non-draft PR has satisfied this monitor's only
        // objective. It is not a quiet "pending" sample: terminalizing it
        // lets the scheduler make one durable completion announcement.
        !p.draft && !pending && !actionable ? 'terminal' : 'pending',
        p.draft || pending
          ? 'Pull request is draft or checks are pending.'
          : actionable
            ? 'Checks, review, or mergeability require action.'
            : 'Pull request is review-ready.',
        {
          fingerprint: fp,
          sourceTime:
            typeof p.updated_at === 'string' ? p.updated_at : undefined,
        },
      ),
      actionable,
    };
  } catch (e) {
    return {
      observation: obs(
        'unavailable',
        e instanceof Error && e.name === 'AbortError'
          ? 'GitHub probe timed out.'
          : 'GitHub probe failed.',
      ),
      actionable: false,
    };
  } finally {
    clearTimeout(timer);
    if (secret && !settled)
      secret.settlement.settle({
        outcome: 'failure',
        reason: 'child_establishment_failed',
      });
  }
}

/** A workflow run is large (two embedded repositories); one page stays bounded. */
const GITHUB_WORKFLOW_RUNS_MAX_BYTES = 1024 * 1024;
const GITHUB_WORKFLOW_RUNS_MAX_PER_PAGE = 30;
const WORKFLOW_FILE = /^[A-Za-z0-9_.-]{1,100}\.ya?ml$/;

export type GitHubWorkflowRunListing =
  | Readonly<{ kind: 'runs'; runs: readonly unknown[]; partial: boolean }>
  | Readonly<{
      kind: 'failed';
      outcome: 'terminal' | 'unauthorized' | 'unavailable';
      detail: string;
    }>;

/**
 * Lists the newest completed workflow runs of one repository, or of one
 * workflow file in it, through the same GitHub REST transport and
 * credential path as the pull-request monitor. One bounded page, no
 * pagination. The runs are returned raw for the Automation normalizer,
 * and the caller's ledger decides which runs are new.
 */
export async function listGitHubWorkflowRuns(
  input: Readonly<{
    repository: string;
    /** A file under `.github/workflows/`, e.g. `main-qualification.yml`. */
    workflowFile?: string;
    credentialSecretBinding?: string;
    perPage: number;
    /** The caller's lifetime, e.g. the scheduler stopping. */
    signal?: AbortSignal;
  }>,
  fetcher: MonitorFetch = fetch,
  resolver?: IntegrationSecretResolver,
): Promise<GitHubWorkflowRunListing> {
  const [owner, repository, extra] = input.repository.split('/');
  if (!owner || !repository || extra !== undefined)
    throw new Error('Repository must be owner/repo');
  if (!NAME.test(owner) || !NAME.test(repository))
    throw new Error('Repository must be owner/repo');
  if (
    input.workflowFile !== undefined &&
    !WORKFLOW_FILE.test(input.workflowFile)
  )
    throw new Error('Workflow file must be a .yml or .yaml file name');
  if (
    !Number.isInteger(input.perPage) ||
    input.perPage < 1 ||
    input.perPage > GITHUB_WORKFLOW_RUNS_MAX_PER_PAGE
  )
    throw new RangeError('perPage out of range');
  const c = new AbortController(),
    timer = setTimeout(() => c.abort(), GITHUB_PROBE_DEADLINE_MS);
  const stop = () => c.abort();
  if (input.signal?.aborted) c.abort();
  input.signal?.addEventListener('abort', stop, { once: true });
  try {
    return await withGitHubCredential<GitHubWorkflowRunListing>(
      {
        binding: input.credentialSecretBinding,
        resolver,
        integrationId: 'automation:github-poll',
        signal: c.signal,
      },
      (secret) =>
        listWorkflowRunPage(
          input,
          owner,
          repository,
          fetcher,
          c.signal,
          secret,
        ),
      {
        succeeded: (listing) => listing.kind === 'runs',
        unauthorized: () => ({
          kind: 'failed',
          outcome: 'unauthorized',
          detail: 'GitHub credential binding is unavailable.',
        }),
      },
    );
  } catch (e) {
    return {
      kind: 'failed',
      outcome: 'unavailable',
      detail:
        e instanceof Error && e.name === 'AbortError'
          ? 'GitHub probe timed out.'
          : 'GitHub probe failed.',
    };
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', stop);
  }
}

async function listWorkflowRunPage(
  input: Readonly<{ workflowFile?: string; perPage: number }>,
  owner: string,
  repository: string,
  fetcher: MonitorFetch,
  signal: AbortSignal,
  secret: GitHubCredential | undefined,
): Promise<GitHubWorkflowRunListing> {
  const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/actions`;
  const path = input.workflowFile
    ? `${base}/workflows/${encodeURIComponent(input.workflowFile)}/runs`
    : `${base}/runs`;
  const response = await json(
    fetcher,
    `${path}?status=completed&per_page=${input.perPage}`,
    githubRequestInit(signal, secret),
    {
      maxBytes: GITHUB_WORKFLOW_RUNS_MAX_BYTES,
      notFoundDetail: 'The repository or workflow is unavailable.',
    },
  );
  if ('outcome' in response)
    return {
      kind: 'failed',
      outcome: response.outcome,
      detail: response.detail,
    };
  const runs = rec(response.value)?.workflow_runs;
  const total = rec(response.value)?.total_count;
  if (
    !Array.isArray(runs) ||
    runs.length > input.perPage ||
    !Number.isSafeInteger(total) ||
    Number(total) < runs.length
  )
    return {
      kind: 'failed',
      outcome: 'unavailable',
      detail: 'GitHub workflow run response was incomplete.',
    };
  return {
    kind: 'runs',
    runs,
    partial:
      Number(total) > runs.length || /rel="next"/.test(response.link ?? ''),
  };
}
