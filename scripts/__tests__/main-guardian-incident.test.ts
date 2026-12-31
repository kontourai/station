import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  extractCiIncidentFromText,
  formatCiIncidentMarker,
} from '@kontourai/plumb/incident';
import { GitHubIssueLeaseStore } from '@kontourai/plumb/lease';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  CHECKOUT_ACTION,
  PNPM_SETUP_ACTION,
  SETUP_NODE_ACTION,
  WINDOWS_PR_EVIDENCE_UPLOAD_ACTION,
} from '../actionlint-gate.mjs';
import {
  DEFAULT_BRANCH,
  DEFAULT_CLASSIFICATION_LABELS,
  DEFAULT_INCIDENT_LABEL,
  DEFAULT_WORKER_ID,
  DEFAULT_WORKFLOW_PATH,
  parseGuardianArgs,
  recordFailure,
  recordGreen,
  sanitizeDiagnostic,
} from '../main-guardian-incident.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const makeTempDir = trackTempDirs();

const FIXED_EPOCH = new Date('2026-12-25T19:30:00.000Z');
const REPOSITORY = 'kontourai/station';
const GREEN_SHA = '1111111111111111111111111111111111111111';
const FAILED_SHA_1 = '2222222222222222222222222222222222222222';
const FAILED_SHA_2 = '3333333333333333333333333333333333333333';
const RECOVERED_SHA = '4444444444444444444444444444444444444444';
const TEST_TOKEN = 'ghs_super_secret_guardian_token_123456';

const trustedAuthor = {
  user: { login: 'guardian-maintainer' },
  author_association: 'MEMBER',
  created_at: FIXED_EPOCH.toISOString(),
};

interface FakeIssue {
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  state_reason?: string;
  labels: Array<{ name: string }>;
  html_url: string;
  pull_request?: unknown;
}

interface FakeComment {
  user: { login: string; type: string };
  author_association: string;
  id: number;
  body: string;
}

interface FakeRunFixture {
  id: number;
  workflowId: number;
  name: string;
  path: string;
  headBranch: string;
  event?: string;
  conclusion?: string;
  headRepo?: string;
  headSha: string;
  runAttempt: number;
  createdAt: string;
  jobs: Array<{
    id: number;
    name: string;
    conclusion: string;
    steps: Array<{ name: string; conclusion: string }>;
    logBody: string;
  }>;
  priorGreenRuns: Array<{
    id: number;
    head_sha: string;
    conclusion: string;
    created_at: string;
    path: string;
    name: string;
  }>;
  compareCommits: Array<{
    sha: string;
    message: string;
  }>;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createFakeGitHubApi(options: {
  runs?: Record<number, FakeRunFixture>;
  initialIssues?: FakeIssue[];
  initialComments?: Record<number, FakeComment[]>;
}) {
  const runs = options.runs ?? {};
  const issues: FakeIssue[] = [...(options.initialIssues ?? [])];
  const comments = new Map<number, FakeComment[]>();
  for (const [issueNumber, list] of Object.entries(
    options.initialComments ?? {},
  )) {
    comments.set(Number(issueNumber), [...list]);
  }
  let nextIssueNumber =
    issues.reduce((max, issue) => Math.max(max, issue.number), 0) + 1;
  let nextCommentId = 100;
  const requests: Array<{ method: string; url: string }> = [];

  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    requests.push({ method, url: rawUrl });
    const url = new URL(rawUrl);

    // Cross-origin log download target (must not receive Authorization header).
    if (url.origin === 'https://logs.example.invalid') {
      const headers = new Headers(init?.headers);
      if (headers.has('authorization')) {
        throw new Error('Authorization token leaked to cross-origin log host');
      }
      const jobId = Number(url.pathname.slice(1));
      for (const run of Object.values(runs)) {
        const job = run.jobs.find((entry) => entry.id === jobId);
        if (job) {
          return new Response(job.logBody, { status: 200 });
        }
      }
      return new Response('not found', { status: 404 });
    }

    const prefix = `/repos/${REPOSITORY}`;
    if (!url.pathname.startsWith(prefix)) {
      throw new Error(`Unexpected GitHub API request: ${method} ${rawUrl}`);
    }
    const route = url.pathname.slice(prefix.length);

    // GET /actions/runs/:runId
    const runMatch = /^\/actions\/runs\/(\d+)$/.exec(route);
    if (method === 'GET' && runMatch) {
      const run = runs[Number(runMatch[1])];
      if (!run) return jsonResponse({ message: 'Not Found' }, 404);
      return jsonResponse({
        id: run.id,
        workflow_id: run.workflowId,
        event: run.event ?? 'push',
        status: 'completed',
        conclusion: run.conclusion ?? 'failure',
        repository: { full_name: REPOSITORY },
        head_repository: { full_name: run.headRepo ?? REPOSITORY },
        name: run.name,
        path: run.path,
        head_branch: run.headBranch,
        head_sha: run.headSha,
        run_attempt: run.runAttempt,
        html_url: `https://github.com/${REPOSITORY}/actions/runs/${run.id}`,
        created_at: run.createdAt,
      });
    }

    // GET /actions/runs/:runId/jobs or /attempts/:attempt/jobs
    const jobsMatch = /^\/actions\/runs\/(\d+)(?:\/attempts\/\d+)?\/jobs$/.exec(
      route,
    );
    if (method === 'GET' && jobsMatch) {
      const run = runs[Number(jobsMatch[1])];
      if (!run) return jsonResponse({ message: 'Not Found' }, 404);
      return jsonResponse({
        total_count: run.jobs.length,
        jobs: run.jobs.map((job) => ({
          run_id: run.id,
          run_attempt: run.runAttempt,
          head_sha: run.headSha,
          status: 'completed',
          id: job.id,
          name: job.name,
          conclusion: job.conclusion,
          steps: job.steps.map((step) => ({ ...step, status: 'completed' })),
        })),
      });
    }

    // GET /actions/jobs/:jobId/logs -> 302 redirect to cross-origin log host
    const logMatch = /^\/actions\/jobs\/(\d+)\/logs$/.exec(route);
    if (method === 'GET' && logMatch) {
      return new Response(null, {
        status: 302,
        headers: {
          location: `https://logs.example.invalid/${logMatch[1]}`,
        },
      });
    }

    if (route === '/commits/main') return jsonResponse({ sha: RECOVERED_SHA });
    if (route === '/actions/workflows/ci.yml/runs') {
      const selected = Object.values(runs).filter(
        (run) =>
          run.headSha === url.searchParams.get('head_sha') &&
          url.searchParams.get('event') === 'push',
      );
      const workflow_runs = await Promise.all(
        selected.map(async (run) =>
          (
            await fetchImpl(new URL(`${prefix}/actions/runs/${run.id}`, url))
          ).json(),
        ),
      );
      return jsonResponse({ total_count: selected.length, workflow_runs });
    }
    // GET /actions/workflows/:workflowId/runs
    const wfRunsMatch = /^\/actions\/workflows\/(\d+)\/runs$/.exec(route);
    if (method === 'GET' && wfRunsMatch) {
      const workflowId = Number(wfRunsMatch[1]);
      const matchingRun = Object.values(runs).find(
        (run) => run.workflowId === workflowId,
      );
      return jsonResponse({
        workflow_runs: (matchingRun?.priorGreenRuns ?? []).map((run) => ({
          ...run,
          event: 'push',
          status: 'completed',
          head_branch: 'main',
          head_repository: { full_name: REPOSITORY },
          workflow_id: workflowId,
        })),
      });
    }

    // GET /compare/:base...:head
    const compareMatch = /^\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/.exec(
      route,
    );
    if (method === 'GET' && compareMatch) {
      const headSha = compareMatch[2];
      const matchingRun = Object.values(runs).find(
        (run) => run.headSha === headSha,
      );
      return jsonResponse({
        status: matchingRun?.compareCommits.some(
          (c) => c.sha === compareMatch[1],
        )
          ? 'behind'
          : 'ahead',
        ahead_by: 1,
        behind_by: 0,
        merge_base_commit: { sha: compareMatch[1] },
        commits: (matchingRun?.compareCommits ?? []).map((commit) => ({
          sha: commit.sha,
          commit: { message: commit.message },
        })),
      });
    }

    // GET /issues
    if (method === 'GET' && route === '/issues') {
      const state = url.searchParams.get('state') ?? 'open';
      const requiredLabels = (url.searchParams.get('labels') ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const filtered = issues.filter((issue) => {
        if (state !== 'all' && issue.state !== state) return false;
        const issueLabels = new Set(issue.labels.map((label) => label.name));
        return requiredLabels.every((name) => issueLabels.has(name));
      });
      return jsonResponse(filtered);
    }

    // POST /issues
    if (method === 'POST' && route === '/issues') {
      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        title: string;
        body: string;
        labels?: string[];
      };
      const number = nextIssueNumber;
      nextIssueNumber += 1;
      const created: FakeIssue = {
        ...trustedAuthor,
        number,
        title: payload.title,
        body: payload.body,
        state: 'open',
        labels: (payload.labels ?? []).map((name) => ({ name })),
        html_url: `https://github.com/${REPOSITORY}/issues/${number}`,
      };
      issues.push(created);
      comments.set(number, []);
      return jsonResponse(created, 201);
    }

    // PATCH /issues/:number
    const patchIssueMatch = /^\/issues\/(\d+)$/.exec(route);
    if (method === 'GET' && patchIssueMatch) {
      const issue = issues.find(
        (entry) => entry.number === Number(patchIssueMatch[1]),
      );
      return issue ? jsonResponse(issue) : jsonResponse({}, 404);
    }
    if (method === 'PATCH' && patchIssueMatch) {
      const number = Number(patchIssueMatch[1]);
      const issue = issues.find((entry) => entry.number === number);
      if (!issue) return jsonResponse({ message: 'Not Found' }, 404);
      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        body?: string;
        state?: 'open' | 'closed';
        state_reason?: string;
      };
      if (payload.body !== undefined) issue.body = payload.body;
      if (payload.state !== undefined) issue.state = payload.state;
      if (payload.state_reason !== undefined) {
        issue.state_reason = payload.state_reason;
      }
      return jsonResponse(issue);
    }

    // POST /issues/:number/labels
    const labelsMatch = /^\/issues\/(\d+)\/labels$/.exec(route);
    if (method === 'POST' && labelsMatch) {
      const number = Number(labelsMatch[1]);
      const issue = issues.find((entry) => entry.number === number);
      if (!issue) return jsonResponse({ message: 'Not Found' }, 404);
      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        labels?: string[];
      };
      const existing = new Set(issue.labels.map((label) => label.name));
      for (const name of payload.labels ?? []) {
        if (!existing.has(name)) {
          issue.labels.push({ name });
          existing.add(name);
        }
      }
      return jsonResponse(issue.labels);
    }

    // GET /issues/:number/comments
    const commentsMatch = /^\/issues\/(\d+)\/comments$/.exec(route);
    if (method === 'GET' && commentsMatch) {
      const number = Number(commentsMatch[1]);
      return jsonResponse(comments.get(number) ?? []);
    }

    // POST /issues/:number/comments
    if (method === 'POST' && commentsMatch) {
      const number = Number(commentsMatch[1]);
      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        body: string;
      };
      const comment: FakeComment = {
        ...trustedAuthor,
        user: { login: 'github-actions[bot]', type: 'Bot' },
        author_association: 'NONE',
        id: nextCommentId,
        body: payload.body,
      };
      nextCommentId += 1;
      const list = comments.get(number) ?? [];
      list.push(comment);
      comments.set(number, list);
      return jsonResponse(comment, 201);
    }

    throw new Error(`Unexpected GitHub API request: ${method} ${rawUrl}`);
  };

  return { fetch: fetchImpl, issues, comments, requests };
}

function createRunFixture(
  overrides: Partial<FakeRunFixture> & { id: number; headSha: string },
): FakeRunFixture {
  return {
    workflowId: 7001,
    name: 'PR: CI',
    path: DEFAULT_WORKFLOW_PATH,
    headBranch: DEFAULT_BRANCH,
    runAttempt: 1,
    createdAt: '2026-12-25T19:20:00.000Z',
    jobs: [
      {
        id: overrides.id * 10 + 1,
        name: 'Fast checks (shard 2)',
        conclusion: 'failure',
        steps: [
          { name: 'Checkout', conclusion: 'success' },
          { name: 'Run focused shard', conclusion: 'failure' },
        ],
        logBody: `FAIL scripts/foo.test.ts\nleaked=${TEST_TOKEN}\nAssertionError: expected 1 to be 2\n`,
      },
      {
        id: overrides.id * 10 + 2,
        name: 'PR title',
        conclusion: 'success',
        steps: [{ name: 'Check title', conclusion: 'success' }],
        logBody: 'ok',
      },
    ],
    priorGreenRuns: [
      {
        id: 8000,
        head_sha: GREEN_SHA,
        conclusion: 'success',
        created_at: '2026-12-25T18:00:00.000Z',
        path: DEFAULT_WORKFLOW_PATH,
        name: 'PR: CI',
      },
    ],
    compareCommits: [
      {
        sha: overrides.headSha,
        message: 'fix: tighten lease check (#4812)\n\nDetailed body',
      },
    ],
    ...overrides,
  };
}

function evaluateWorkflowIf(
  expression: string,
  context: {
    github: Record<string, unknown>;
  },
): boolean {
  const body = expression
    .trim()
    .replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
    .replace(/\s+/g, ' ');
  const stripped = body
    .replace(/'[^']*'/g, '')
    .replace(/github(?:\.[A-Za-z_]+)+/g, '')
    .replace(/==|!=|&&|\|\||[()\s]/g, '');
  if (stripped) {
    throw new Error(`Unsupported workflow expression syntax: ${stripped}`);
  }
  const js = body
    .replace(
      /github((?:\.[A-Za-z_]+)+)/g,
      (_match, path: string) => `github${path.replaceAll('.', '?.')}`,
    )
    .replace(/==/g, '===')
    .replace(/!===/g, '!==');
  return new Function('github', `return Boolean(${js});`)(
    context.github,
  ) as boolean;
}

describe('main-guardian-incident', () => {
  it('collects a bounded ci-incident/v1 packet, writes the artifact, and opens one unclaimed lease issue', async () => {
    const fake = createFakeGitHubApi({
      runs: {
        9001: createRunFixture({ id: 9001, headSha: FAILED_SHA_1 }),
      },
    });
    const outputDir = makeTempDir('main-guardian-incident-');
    const outputPath = join(outputDir, 'incident.json');

    const result = await recordFailure({
      repository: REPOSITORY,
      runId: 9001,
      token: TEST_TOKEN,
      outputPath,
      fetch: fake.fetch,
      now: () => FIXED_EPOCH,
      generateToken: () => 'intake-token-1',
    });

    expect(result.mode).toBe('record-failure');
    expect(result.runId).toBe(9001);
    expect(result.headSha).toBe(FAILED_SHA_1);
    expect(result.lastGreenSha).toBe(GREEN_SHA);
    expect(result.failedJobCount).toBe(1);
    expect(result.suspectCommitCount).toBe(1);
    expect(result.escalationStatus).toBe('executed');
    expect(result.leaseState).toBe('unclaimed');
    expect(result.issueNumber).toBe(1);

    // Durable issue carries both Plumb's incident marker and Station's labels.
    expect(fake.issues).toHaveLength(1);
    const issue = fake.issues[0];
    expect(issue.state).toBe('open');
    expect(issue.labels.map((label) => label.name).sort()).toEqual(
      [DEFAULT_INCIDENT_LABEL, ...DEFAULT_CLASSIFICATION_LABELS].sort(),
    );
    expect(issue.body).not.toContain(TEST_TOKEN);

    const parsedFromIssue = extractCiIncidentFromText(issue.body);
    expect(parsedFromIssue).not.toBeNull();
    expect(parsedFromIssue?.schemaVersion).toBe('ci-incident/v1');
    expect(parsedFromIssue?.episodeKey).toBe(result.episodeKey);
    expect(parsedFromIssue?.failedJobs[0]?.failedSteps).toEqual([
      'Run focused shard',
    ]);
    expect(parsedFromIssue?.failedJobs[0]?.logTail).toContain('[REDACTED]');
    expect(parsedFromIssue?.failedJobs[0]?.logTail).not.toContain(TEST_TOKEN);
    expect(parsedFromIssue?.suspectCommits).toEqual([
      {
        sha: FAILED_SHA_1,
        subject: 'fix: tighten lease check (#4812)',
        prNumber: 4812,
      },
    ]);

    // Artifact JSON matches the embedded marker packet and redacts tokens.
    const artifactRaw = readFileSync(outputPath, 'utf8');
    expect(artifactRaw).not.toContain(TEST_TOKEN);
    const artifact = JSON.parse(artifactRaw);
    expect(artifact).toEqual(parsedFromIssue);
  });

  it('waits for the issue label index before releasing the intake lease without duplicating the issue', async () => {
    const fake = createFakeGitHubApi({
      runs: { 9001: createRunFixture({ id: 9001, headSha: FAILED_SHA_1 }) },
    });
    let staleReads = 0;
    const result = await recordFailure({
      repository: REPOSITORY,
      runId: 9001,
      token: TEST_TOKEN,
      fetch: async (input, init) => {
        if (
          fake.issues.length &&
          String(input).includes('/issues?') &&
          staleReads++ < 2
        )
          return jsonResponse([]);
        return fake.fetch(input, init);
      },
    });
    expect(result.issueNumber).toBe(1);
    expect(fake.issues).toHaveLength(1);
    expect(fake.issues[0].labels.map((l) => l.name)).toContain('ci:red');
    expect(fake.comments.get(1)?.map((c) => c.body.split(' ')[0])).toEqual([
      'Claiming',
      'Released',
    ]);
    expect(result.leaseState).toBe('unclaimed');
  });

  it('refreshes an existing open issue on repeat failures while preserving another worker active lease', async () => {
    const fake = createFakeGitHubApi({
      runs: {
        9001: createRunFixture({ id: 9001, headSha: FAILED_SHA_1 }),
        9002: createRunFixture({
          id: 9002,
          headSha: FAILED_SHA_2,
          compareCommits: [
            { sha: FAILED_SHA_1, message: 'fix: tighten lease check (#4812)' },
            { sha: FAILED_SHA_2, message: 'chore: follow-up tweak (#4813)' },
          ],
        }),
      },
    });

    const first = await recordFailure({
      repository: REPOSITORY,
      runId: 9001,
      token: TEST_TOKEN,
      fetch: fake.fetch,
      now: () => FIXED_EPOCH,
      generateToken: () => 'intake-token-1',
    });
    expect(fake.issues).toHaveLength(1);

    // A local Station plugin worker claims the lease before the next push fails.
    const workerStore = new GitHubIssueLeaseStore({
      repository: REPOSITORY,
      token: TEST_TOKEN,
      fetch: fake.fetch,
      now: () => new Date(FIXED_EPOCH.getTime() + 60_000),
      generateToken: () => 'station-worker-token-1',
    });
    const claim = await workerStore.claim({
      episodeKey: first.episodeKey,
      workerId: 'station-local-plugin',
      workerKind: 'station',
      ttlSeconds: 1800,
    });
    expect(claim.acquired).toBe(true);

    const second = await recordFailure({
      repository: REPOSITORY,
      runId: 9002,
      token: TEST_TOKEN,
      fetch: fake.fetch,
      now: () => new Date(FIXED_EPOCH.getTime() + 120_000),
      generateToken: () => 'intake-token-2',
    });

    // Still one issue, body refreshed to run 9002, active Station lease untouched.
    expect(fake.issues).toHaveLength(1);
    expect(second.episodeKey).toBe(first.episodeKey);
    expect(second.escalationStatus).toBe('claimed-by-other');
    expect(second.leaseState).toBe('claimed');
    const updatedIncident = extractCiIncidentFromText(fake.issues[0].body);
    expect(updatedIncident?.runId).toBe(9002);
    expect(updatedIncident?.headSha).toBe(FAILED_SHA_2);
    expect(updatedIncident?.suspectCommits.map((c) => c.prNumber)).toEqual([
      4812, 4813,
    ]);

    const status = await workerStore.status(
      first.episodeKey,
      new Date(FIXED_EPOCH.getTime() + 120_000),
    );
    expect(status.state).toBe('claimed');
    expect(status.lease?.workerId).toBe('station-local-plugin');
  });

  it.each([
    { conclusion: 'success' },
    { conclusion: 'cancelled' },
    { event: 'merge_group' },
    { headBranch: 'feature' },
    { headRepo: 'fork/station' },
    { path: '.github/workflows/other.yml' },
  ])(
    'rejects a manual non-incident before creating any issue %o',
    async (overrides) => {
      const fake = createFakeGitHubApi({
        runs: {
          9001: createRunFixture({
            id: 9001,
            headSha: FAILED_SHA_1,
            ...overrides,
          }),
        },
      });
      await expect(
        recordFailure({
          repository: REPOSITORY,
          runId: 9001,
          token: TEST_TOKEN,
          fetch: fake.fetch,
        }),
      ).rejects.toThrow(/canonical/);
      expect(fake.issues).toHaveLength(0);
    },
  );

  it('closes matching open incident issues as verified-green, leaves unrelated ci:red trackers open, and no-ops when clean', async () => {
    const recovery = createRunFixture({
      id: 9009,
      headSha: RECOVERED_SHA,
      conclusion: 'success',
      jobs: [
        {
          id: 41,
          name: 'fast-checks statics',
          conclusion: 'success',
          logBody: '',
          steps: [
            'Run fast CI lane',
            'Verify critical browser journeys before merge',
          ].map((name) => ({ name, conclusion: 'success' })),
        },
        {
          id: 42,
          name: 'fast-checks',
          conclusion: 'success',
          logBody: '',
          steps: [
            { name: 'Mark fast-checks provisional', conclusion: 'skipped' },
          ],
        },
        {
          id: 43,
          name: 'Fast checks (shard 2)',
          conclusion: 'success',
          logBody: '',
          steps: [],
        },
      ],
    });
    const fake = createFakeGitHubApi({
      runs: {
        9001: createRunFixture({ id: 9001, headSha: FAILED_SHA_1 }),
        9009: recovery,
      },
      initialIssues: [
        {
          number: 50,
          title: 'Main pipeline red: Nightly',
          body: '<!-- main-health-tracker -->\nWorkflow: Nightly\n',
          state: 'open',
          labels: [{ name: DEFAULT_INCIDENT_LABEL }, { name: 'bug' }],
          html_url: `https://github.com/${REPOSITORY}/issues/50`,
        },
      ],
    });

    const recorded = await recordFailure({
      repository: REPOSITORY,
      runId: 9001,
      token: TEST_TOKEN,
      fetch: fake.fetch,
      now: () => FIXED_EPOCH,
      generateToken: () => 'intake-token-1',
    });
    expect(recorded.issueNumber).toBe(51);

    const verify = (greenSha = RECOVERED_SHA) =>
      recordGreen({
        repository: REPOSITORY,
        greenSha,
        token: TEST_TOKEN,
        fetch: fake.fetch,
      });
    const writes = () => fake.requests.filter((r) => r.method !== 'GET').length;
    const intakeWrites = writes();
    expect((await verify(GREEN_SHA)).closed).toEqual([]);
    recovery.jobs[0].conclusion = 'skipped';
    expect((await verify()).closed).toEqual([]);
    recovery.jobs[0].conclusion = 'success';
    recovery.jobs[1].steps[0].conclusion = 'success';
    expect((await verify()).closed).toEqual([]);
    recovery.jobs[1].steps[0].conclusion = 'skipped';
    recovery.jobs[2].conclusion = 'skipped';
    expect((await verify()).closed).toEqual([]);
    recovery.jobs[2].conclusion = 'success';
    recovery.compareCommits.push({
      sha: FAILED_SHA_1,
      message: 'simulate divergent history',
    });
    expect((await verify()).closed).toEqual([]);
    recovery.compareCommits.pop();
    const tracker = fake.issues[1];
    const body = tracker.body;
    const packet = extractCiIncidentFromText(body);
    if (!packet) throw new Error('Missing intake packet');
    const withRequirements = (extra: Partial<typeof packet>) =>
      body.replace(
        formatCiIncidentMarker(packet),
        formatCiIncidentMarker({ ...packet, ...extra }),
      );
    for (const extra of [
      { recoveryJobNames: ['outstanding browser regression'] },
      { recoveryEvidenceIncomplete: true as const },
    ]) {
      tracker.body = withRequirements(extra);
      expect(tracker.body).not.toBe(body);
      expect((await verify()).closed).toEqual([]);
    }
    tracker.body = body;
    const stale = await recordGreen({
      repository: REPOSITORY,
      greenSha: RECOVERED_SHA,
      token: TEST_TOKEN,
      fetch: async (input, init) =>
        String(input).endsWith('/issues/51') &&
        (init?.method ?? 'GET') === 'GET'
          ? jsonResponse({
              ...tracker,
              body: withRequirements({ recoveryEvidenceIncomplete: true }),
            })
          : fake.fetch(input, init),
    });
    expect(stale.closed).toEqual([]);
    fake.issues.unshift({
      ...tracker,
      number: 49,
      ...trustedAuthor,
      author_association: 'NONE',
    } as FakeIssue);
    tracker.body = withRequirements({ recoveryEvidenceIncomplete: true });
    expect((await verify()).closed).toEqual([]);
    fake.issues.shift();
    tracker.body = body;
    expect(writes()).toBe(intakeWrites);
    const closed = await recordGreen({
      repository: REPOSITORY,
      greenSha: RECOVERED_SHA,
      workflowPath: DEFAULT_WORKFLOW_PATH,
      branch: DEFAULT_BRANCH,
      runUrl: `https://github.com/${REPOSITORY}/actions/runs/9009`,
      token: TEST_TOKEN,
      fetch: fake.fetch,
      now: () => new Date(FIXED_EPOCH.getTime() + 300_000),
    });

    expect(closed.matchedCount).toBe(1);
    expect(closed.closed).toEqual([
      {
        issueNumber: 51,
        episodeKey: recorded.episodeKey,
        outcomeKind: 'verified-green',
        fixSha: RECOVERED_SHA,
      },
    ]);

    // Guardian incident issue is closed as completed with verified-green outcome.
    const guardianIssue = fake.issues.find((entry) => entry.number === 51);
    expect(guardianIssue?.state).toBe('closed');
    expect(guardianIssue?.state_reason).toBe('completed');
    const guardianComments = fake.comments.get(51) ?? [];
    expect(
      guardianComments.some((comment) =>
        comment.body.includes('"kind":"verified-green"'),
      ),
    ).toBe(true);

    // Main: Health tracker carrying ci:red was untouched.
    const healthIssue = fake.issues.find((entry) => entry.number === 50);
    expect(healthIssue?.state).toBe('open');

    // Subsequent green run is a clean no-op with zero issue writes.
    const requestCountBeforeNoop = fake.requests.length;
    const noop = await recordGreen({
      repository: REPOSITORY,
      greenSha: RECOVERED_SHA,
      workflowPath: DEFAULT_WORKFLOW_PATH,
      branch: DEFAULT_BRANCH,
      token: TEST_TOKEN,
      fetch: fake.fetch,
      now: () => new Date(FIXED_EPOCH.getTime() + 600_000),
    });
    expect(noop.matchedCount).toBe(0);
    expect(noop.closed).toEqual([]);
    expect(
      fake.requests
        .slice(requestCountBeforeNoop)
        .every((request) => request.method === 'GET'),
    ).toBe(true);
  });

  it('closes dynamic fast-checks shard incidents when a smaller sharded main run is verified green, but refuses empty or failing shard sets', async () => {
    const failedShardRun = createRunFixture({
      id: 9011,
      headSha: FAILED_SHA_1,
      jobs: [
        {
          id: 90111,
          name: 'fast-checks shard 9',
          conclusion: 'failure',
          steps: [{ name: 'Run fast-checks shard', conclusion: 'failure' }],
          logBody: 'FAIL src-server/example.test.ts\n',
        },
        {
          id: 90112,
          name: 'fast-checks',
          conclusion: 'failure',
          steps: [
            {
              name: 'Require every fast-checks part job to succeed',
              conclusion: 'failure',
            },
          ],
          logBody: 'fast-checks-shard: failure\n',
        },
        {
          id: 90113,
          name: 'Main landing verdict',
          conclusion: 'failure',
          steps: [{ name: 'Require fast-checks', conclusion: 'failure' }],
          logBody: 'failed\n',
        },
      ],
    });
    const recovery = createRunFixture({
      id: 9012,
      headSha: RECOVERED_SHA,
      conclusion: 'success',
      jobs: [
        {
          id: 90121,
          name: 'fast-checks statics',
          conclusion: 'success',
          logBody: '',
          steps: [
            { name: 'Run fast CI lane', conclusion: 'success' },
            {
              name: 'Verify critical browser journeys before merge',
              conclusion: 'success',
            },
          ],
        },
        {
          id: 90122,
          name: 'fast-checks',
          conclusion: 'success',
          logBody: '',
          steps: [
            { name: 'Mark fast-checks provisional', conclusion: 'skipped' },
          ],
        },
        {
          id: 90123,
          name: 'Main landing verdict',
          conclusion: 'success',
          logBody: '',
          steps: [],
        },
      ],
    });
    const fake = createFakeGitHubApi({
      runs: {
        9011: failedShardRun,
        9012: recovery,
      },
    });
    const recorded = await recordFailure({
      repository: REPOSITORY,
      runId: 9011,
      token: TEST_TOKEN,
      fetch: fake.fetch,
      now: () => FIXED_EPOCH,
      generateToken: () => 'intake-token-shard',
    });

    const verify = () =>
      recordGreen({
        repository: REPOSITORY,
        greenSha: RECOVERED_SHA,
        token: TEST_TOKEN,
        fetch: fake.fetch,
        now: () => new Date(FIXED_EPOCH.getTime() + 300_000),
      });

    // Zero executed fast-checks shards (empty plan) cannot close a shard failure.
    expect((await verify()).closed).toEqual([]);

    // A skipped or failing shard job in the recovery run refuses closure.
    recovery.jobs.push(
      {
        id: 90124,
        name: 'fast-checks shard 1',
        conclusion: 'success',
        logBody: '',
        steps: [],
      },
      {
        id: 90125,
        name: 'fast-checks shard 2',
        conclusion: 'skipped',
        logBody: '',
        steps: [],
      },
    );
    expect((await verify()).closed).toEqual([]);

    // Non-shard jobs from the incident (Main landing verdict) must still pass.
    recovery.jobs[4].conclusion = 'success';
    recovery.jobs[2].conclusion = 'skipped';
    expect((await verify()).closed).toEqual([]);

    // With 2 passing shards (fewer than the failed shard 9) and Main landing
    // verdict passing, the incident closes cleanly as verified-green.
    recovery.jobs[2].conclusion = 'success';
    const closed = await verify();
    expect(closed.closed).toEqual([
      {
        issueNumber: recorded.issueNumber,
        episodeKey: recorded.episodeKey,
        outcomeKind: 'verified-green',
        fixSha: RECOVERED_SHA,
      },
    ]);
    expect(fake.issues[0]?.state).toBe('closed');
  });

  it('refuses malformed or truncated listings and never forwards credentials to a foreign next page', async () => {
    for (const [payload, next, reason] of [
      [{}, '', 'Invalid incident issue listing'],
      [[], 'https://api.github.com/next', 'Incomplete incident issue listing'],
      [
        [],
        'https://other.invalid/next',
        'Unexpected incident pagination origin',
      ],
    ] as const) {
      const urls: string[] = [];
      await expect(
        recordGreen({
          repository: REPOSITORY,
          greenSha: RECOVERED_SHA,
          token: TEST_TOKEN,
          fetch: async (input) => {
            urls.push(String(input));
            return Response.json(payload, {
              headers: next ? { link: `<${next}>; rel="next"` } : {},
            });
          },
        }),
      ).rejects.toThrow(reason);
      expect(
        urls.every((url) => new URL(url).origin === 'https://api.github.com'),
      ).toBe(true);
    }
  });

  it('parses CLI/env arguments fail-closed and redacts tokens in diagnostics', () => {
    const failure = parseGuardianArgs(
      ['record-failure', '--label', 'ci-guardian', '--output', '/tmp/out.json'],
      {
        GITHUB_REPOSITORY: REPOSITORY,
        FAILED_RUN_ID: '12345',
        GH_TOKEN: TEST_TOKEN,
      },
    );
    expect(failure.mode).toBe('record-failure');
    expect(failure.label).toBe('ci-guardian');
    expect(failure.extraLabels).toEqual([]);
    expect(failure.workerId).toBe(DEFAULT_WORKER_ID);

    const green = parseGuardianArgs(['record-green'], {
      GITHUB_REPOSITORY: REPOSITORY,
      GREEN_SHA: RECOVERED_SHA.toUpperCase(),
      WORKFLOW_PATH: DEFAULT_WORKFLOW_PATH,
      GH_TOKEN: TEST_TOKEN,
    });
    expect(green.mode).toBe('record-green');
    expect(green.greenSha).toBe(RECOVERED_SHA);

    expect(() =>
      parseGuardianArgs(['record-failure'], {
        GITHUB_REPOSITORY: REPOSITORY,
        FAILED_RUN_ID: 'not-a-number',
        GH_TOKEN: TEST_TOKEN,
      }),
    ).toThrow(/FAILED_RUN_ID/);

    expect(() =>
      parseGuardianArgs(['record-green'], {
        GITHUB_REPOSITORY: REPOSITORY,
        GREEN_SHA: 'not-a-sha',
        GH_TOKEN: TEST_TOKEN,
      }),
    ).toThrow(/GREEN_SHA/);

    expect(
      sanitizeDiagnostic(
        new Error(`API failed with ${TEST_TOKEN}`),
        TEST_TOKEN,
      ),
    ).toBe('API failed with [REDACTED]');
  });
});

describe('.github/workflows/main-guardian.yml contract', () => {
  const workflowText = readFileSync(
    resolve(REPO_ROOT, '.github/workflows/main-guardian.yml'),
    'utf8',
  );
  const workflow = load(workflowText) as {
    name: string;
    on: {
      workflow_run: {
        workflows: string[];
        types: string[];
        branches: string[];
      };
      workflow_dispatch: {
        inputs: Record<string, { required?: boolean; type?: string }>;
      };
    };
    permissions: Record<string, string>;
    concurrency: { group: string; 'cancel-in-progress': boolean };
    jobs: Record<
      string,
      {
        if: string;
        'runs-on': string;
        steps: Array<{
          uses?: string;
          with?: Record<string, unknown>;
          run?: string;
        }>;
      }
    >;
  };

  it('pins workflow identity, triggers, least-privilege permissions, concurrency, and pinned action SHAs', () => {
    expect(workflow.name).toBe('Main: Guardian');
    expect(workflow.on.workflow_run).toEqual({
      workflows: ['PR: CI'],
      types: ['completed'],
      branches: ['main'],
    });
    expect(workflow.on.workflow_dispatch.inputs.run_id).toMatchObject({
      required: true,
      type: 'string',
    });
    expect(workflow.permissions).toEqual({
      contents: 'read',
      actions: 'read',
      issues: 'write',
    });
    expect(workflow.concurrency).toEqual({
      group: 'main-guardian-main',
      queue: 'max',
      'cancel-in-progress': false,
    });

    const allowedActions = new Set([
      CHECKOUT_ACTION,
      PNPM_SETUP_ACTION,
      SETUP_NODE_ACTION,
      WINDOWS_PR_EVIDENCE_UPLOAD_ACTION,
    ]);
    for (const job of Object.values(workflow.jobs)) {
      expect(job['runs-on']).toBe('ubuntu-24.04');
      for (const step of job.steps) {
        if (!step.uses) continue;
        expect(allowedActions.has(step.uses)).toBe(true);
        if (step.uses === CHECKOUT_ACTION) {
          expect(step.with?.['persist-credentials']).toBe(false);
        }
        if (step.uses === PNPM_SETUP_ACTION) {
          expect(step.with?.install).toBe(false);
        }
        if (step.uses === SETUP_NODE_ACTION) {
          expect(step.with?.['package-manager-cache']).toBe(false);
        }
        if (step.uses === WINDOWS_PR_EVIDENCE_UPLOAD_ACTION) {
          expect(step.with?.['retention-days']).toBe(14);
          expect(step.with?.['if-no-files-found']).toBe('error');
        }
      }
    }
  });

  it('guards record-failure and record-green strictly to canonical push-to-main PR: CI runs', () => {
    const failureIf = workflow.jobs['record-failure'].if;
    const greenIf = workflow.jobs['record-green'].if;

    const makeContext = (overrides: {
      event_name?: string;
      conclusion?: string;
      run_event?: string;
      head_branch?: string;
      head_repo?: string;
    }) => ({
      github: {
        event_name: overrides.event_name ?? 'workflow_run',
        repository: REPOSITORY,
        event: {
          workflow_run: {
            conclusion: overrides.conclusion ?? 'failure',
            event: overrides.run_event ?? 'push',
            head_branch: overrides.head_branch ?? 'main',
            head_repository: {
              full_name: overrides.head_repo ?? REPOSITORY,
            },
          },
        },
      },
    });

    // record-failure runs on canonical main push failure/timed_out and manual dispatch.
    expect(evaluateWorkflowIf(failureIf, makeContext({}))).toBe(true);
    expect(
      evaluateWorkflowIf(failureIf, makeContext({ conclusion: 'timed_out' })),
    ).toBe(true);
    expect(
      evaluateWorkflowIf(
        failureIf,
        makeContext({ event_name: 'workflow_dispatch' }),
      ),
    ).toBe(true);
    // Rejects PRs, merge groups, forks, non-main branches, and success/cancelled.
    expect(
      evaluateWorkflowIf(
        failureIf,
        makeContext({ run_event: 'pull_request_target' }),
      ),
    ).toBe(false);
    expect(
      evaluateWorkflowIf(failureIf, makeContext({ run_event: 'merge_group' })),
    ).toBe(false);
    expect(
      evaluateWorkflowIf(failureIf, makeContext({ head_repo: 'fork/station' })),
    ).toBe(false);
    expect(
      evaluateWorkflowIf(failureIf, makeContext({ head_branch: 'feature' })),
    ).toBe(false);
    expect(
      evaluateWorkflowIf(failureIf, makeContext({ conclusion: 'success' })),
    ).toBe(false);
    expect(
      evaluateWorkflowIf(failureIf, makeContext({ conclusion: 'cancelled' })),
    ).toBe(false);

    // record-green runs ONLY on canonical main push success.
    expect(
      evaluateWorkflowIf(greenIf, makeContext({ conclusion: 'success' })),
    ).toBe(true);
    expect(evaluateWorkflowIf(greenIf, makeContext({}))).toBe(false);
    expect(
      evaluateWorkflowIf(
        greenIf,
        makeContext({ event_name: 'workflow_dispatch', conclusion: 'success' }),
      ),
    ).toBe(false);
    expect(
      evaluateWorkflowIf(
        greenIf,
        makeContext({
          conclusion: 'success',
          run_event: 'pull_request_target',
        }),
      ),
    ).toBe(false);
    expect(
      evaluateWorkflowIf(
        greenIf,
        makeContext({ conclusion: 'success', head_repo: 'fork/station' }),
      ),
    ).toBe(false);
  });
});
