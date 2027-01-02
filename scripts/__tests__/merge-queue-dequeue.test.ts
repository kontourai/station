import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { execFileSyncBounded } from '../lib/bounded-capture.mjs';

const exec = promisify(execFile);
const script = resolve(import.meta.dirname, '../merge-queue-dequeue.mjs');
const makeTempDir = trackTempDirs();
const AUTHOR = 'station-automation[bot]';
const GROUP_SHA = 'c'.repeat(40);
const OTHER_GROUP_SHA = 'd'.repeat(40);

type Call = {
  method: string;
  path: string;
  body?: {
    body?: string;
    query?: string;
    variables?: { id?: string; head?: string; number?: number };
  };
};
type Comment = {
  id: number;
  issue_url?: string;
  node_id?: string;
  user: { login: string };
  body: string;
};

/**
 * A loopback GitHub serving exactly the shapes the dequeue script reads:
 * GraphQL timeline, Actions runs and artifacts, check runs and annotations,
 * the pull request and its issue comments. Every request is recorded.
 */
async function fakeGitHub(state: {
  removals: Array<{
    createdAt: string;
    reason: string;
    id?: string;
    beforeCommit?: { oid: string };
  }>;
  head?: { oid: string; committedDate: string };
  pr?: Record<string, unknown>;
  comments?: Comment[];
  /** Failing checks with long annotations, to exceed the body limit. */
  noisyChecks?: number;
  runnerCancellation?: {
    allocated: boolean;
    acquisitionAnnotation: boolean;
    earlierCancellations?: number;
  };
  respond?: (call: Call) => { body: unknown; status?: number } | undefined;
}) {
  const calls: Call[] = [];
  const cancelledCheck = (id: number, name: string) => ({
    id,
    name,
    conclusion: 'cancelled',
    app: { slug: 'github-actions' },
    html_url: `https://github.com/owner/repo/actions/runs/501/job/${id}`,
    details_url: `https://github.com/owner/repo/actions/runs/501/job/${id}`,
  });
  const server = createServer(async (req, res) => {
    let bytes = '';
    for await (const chunk of req) bytes += chunk;
    const path = (req.url ?? '').replace('/repos/owner/repo/', '/');
    const call = {
      method: req.method ?? 'GET',
      path,
      ...(bytes ? { body: JSON.parse(bytes) } : {}),
    };
    calls.push(call);
    res.setHeader('content-type', 'application/json');
    const send = (value: unknown) => res.end(JSON.stringify(value));
    const overridden = state.respond?.(call);
    if (overridden) {
      res.statusCode = overridden.status ?? 200;
      return send(overridden.body);
    }
    if (path === '/graphql' && bytes.includes('minimizeComment'))
      return send({
        data: { minimizeComment: { minimizedComment: { isMinimized: true } } },
      });
    if (path === '/graphql')
      return send({
        data: {
          repository: {
            pullRequest: {
              commits: { nodes: state.head ? [{ commit: state.head }] : [] },
              timelineItems: { nodes: state.removals },
            },
          },
        },
      });
    if (path.startsWith('/actions/runs?'))
      return send({
        workflow_runs: [
          {
            id: 501,
            head_branch: `gh-readonly-queue/main/pr-7-${'a'.repeat(40)}`,
            head_sha: GROUP_SHA,
            created_at: new Date(Date.now() - 20 * 60_000).toISOString(),
          },
          {
            id: 502,
            head_branch: `gh-readonly-queue/main/pr-8-${'a'.repeat(40)}`,
            head_sha: OTHER_GROUP_SHA,
            created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
          },
        ],
      });
    if (
      path.startsWith(`/commits/${GROUP_SHA}/check-runs`) &&
      state.noisyChecks
    )
      return send({
        check_runs: Array.from({ length: state.noisyChecks }, (_, i) => ({
          id: 100 + i,
          name: `noisy check ${i}`,
          conclusion: 'failure',
          details_url: 'https://github.com/owner/repo/actions/runs/501/job/1',
        })),
      });
    if (/^\/check-runs\/1[0-9]{2}\/annotations/.test(path))
      return send(
        Array.from({ length: 8 }, (_, i) => ({
          annotation_level: 'failure',
          path: `src/${'deep/'.repeat(80)}file${i}.test.ts`,
          title: 'T'.repeat(400),
          message: 'M'.repeat(2_000),
        })),
      );
    if (
      path.startsWith(`/commits/${GROUP_SHA}/check-runs`) &&
      state.runnerCancellation
    )
      return send({
        check_runs: [
          ...Array.from(
            { length: state.runnerCancellation.earlierCancellations ?? 0 },
            (_, index) => cancelledCheck(20 + index, `Waiting job ${index}`),
          ),
          cancelledCheck(13, 'build-ios-verification'),
        ],
      });
    const job = /^\/actions\/jobs\/(\d+)$/.exec(path);
    if (job && state.runnerCancellation) {
      const id = Number(job[1]);
      const allocated = id === 13 && state.runnerCancellation.allocated;
      return send({
        id,
        run_id: 501,
        head_sha: GROUP_SHA,
        name: id === 13 ? 'build-ios-verification' : `Waiting job ${id - 20}`,
        conclusion: 'cancelled',
        runner_id: allocated ? 123 : 0,
        runner_name: allocated ? 'hosted runner' : '',
        steps: allocated ? [{ name: 'Set up job', conclusion: 'success' }] : [],
      });
    }
    if (/^\/check-runs\/(13|[23]\d)\/annotations/.test(path))
      return send([
        {
          annotation_level: 'failure',
          path: '.github',
          message:
            path.startsWith('/check-runs/13/') &&
            state.runnerCancellation?.acquisitionAnnotation
              ? 'The job was not acquired by Runner of type hosted even after multiple attempts'
              : 'The run was canceled by @github-actions[bot].',
        },
      ]);
    if (path.startsWith(`/commits/${GROUP_SHA}/check-runs`))
      return send({
        check_runs: [
          {
            id: 11,
            name: 'fast-checks shard 2',
            conclusion: 'failure',
            html_url: 'https://github.com/owner/repo/actions/runs/501/job/11',
            details_url:
              'https://github.com/owner/repo/actions/runs/501/job/11',
          },
          {
            id: 12,
            name: 'Windows PR portable floor',
            conclusion: 'success',
            details_url:
              'https://github.com/owner/repo/actions/runs/503/job/12',
          },
        ],
      });
    if (path.startsWith('/check-runs/11/annotations'))
      return send([
        {
          annotation_level: 'failure',
          path: 'src-ui/Row.test.tsx',
          title: 'row geometry @everyone',
          message: 'AssertionError: actions wrapped under the row',
        },
        {
          annotation_level: 'failure',
          path: '.github',
          message: 'Process completed with exit code 1.',
        },
      ]);
    if (path.startsWith('/actions/runs/501/artifacts'))
      return send({
        artifacts: [
          {
            id: 901,
            name: 'fast-checks-vitest-reports-2-501-1',
            size_in_bytes: 4096,
            expired: false,
          },
          { id: 902, name: 'expired', size_in_bytes: 1, expired: true },
        ],
      });
    if (path === '/pulls/7') return send(state.pr ?? {});
    if (path.startsWith('/issues/7/comments') && req.method === 'GET')
      return send(state.comments ?? []);
    if (req.method === 'POST' || req.method === 'PATCH') return send({ id: 1 });
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  return {
    calls,
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

function writes(calls: Call[]) {
  return calls.filter(
    (call) => call.method !== 'GET' && call.path !== '/graphql',
  );
}
function minimized(calls: Call[]) {
  return calls
    .filter((call) => call.body?.query?.includes('minimizeComment'))
    .map((call) => call.body?.variables?.id);
}

/** A base checkout whose origin holds main and a pull-request head. */
function repositories(prContent: string) {
  const root = makeTempDir('station-dequeue-');
  const remote = join(root, 'remote.git');
  const work = join(root, 'author');
  const checkout = join(root, 'checkout');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  execFileSync('git', ['init', '--bare', '-q', remote], { windowsHide: true });
  mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'config', 'user.name', 'Fixture');
  git(work, 'config', 'user.email', 'fixture@example.test');
  writeFileSync(join(work, 'a.txt'), 'base\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'base');
  git(work, 'remote', 'add', 'origin', remote);
  git(work, 'push', '-q', 'origin', 'main');
  git(work, 'checkout', '-q', '-b', 'feature');
  writeFileSync(join(work, prContent === 'clean' ? 'b.txt' : 'a.txt'), 'pr\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'pr');
  const head = git(work, 'rev-parse', 'HEAD');
  git(work, 'push', '-q', 'origin', 'HEAD:refs/pull/7/head');
  git(work, 'checkout', '-q', 'main');
  writeFileSync(join(work, 'a.txt'), 'main moved\n');
  git(work, 'commit', '-qam', 'main moved');
  git(work, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', remote, checkout);
  return { root, checkout, head };
}

async function run(
  api: { url: string },
  {
    cwd,
    reason,
    bin,
    policyScript = script,
    payload,
    actionsToken = 'actions-token',
    preload,
    paused = '',
  }: {
    cwd: string;
    reason?: string;
    bin?: string;
    policyScript?: string;
    payload?: Record<string, unknown>;
    actionsToken?: string;
    preload?: string;
    paused?: string;
  },
) {
  const event = join(cwd, '..', `event-${Math.random()}.json`);
  writeFileSync(
    event,
    JSON.stringify({
      action: 'dequeued',
      pull_request: { number: 7 },
      reason,
      ...payload,
    }),
  );
  const args = preload ? ['--import', pathToFileURL(preload).href] : [];
  return exec(process.execPath, [...args, policyScript], {
    cwd,
    env: {
      ...process.env,
      PATH: bin ? `${bin}:${process.env.PATH}` : process.env.PATH,
      GITHUB_EVENT_PATH: event,
      GITHUB_RUN_ID: '601',
      GITHUB_REPOSITORY: 'owner/repo',
      GITHUB_API_URL: api.url,
      GITHUB_GRAPHQL_URL: `${api.url}/graphql`,
      GH_TOKEN: 'app-token',
      ACTIONS_TOKEN: actionsToken,
      COMMENT_AUTHOR: AUTHOR,
      REQUEUE_PAUSED: paused,
    },
    windowsHide: true,
  });
}

function fakeGh(root: string) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, 'gh'),
    '#!/bin/sh\nprintf "%s\\n" "$*" >> "$0.calls"\n',
  );
  chmodSync(join(bin, 'gh'), 0o755);
  return { bin, calls: () => readFileSync(join(bin, 'gh.calls'), 'utf8') };
}

const recent = () => new Date(Date.now() - 60_000).toISOString();

const QUEUED_HEAD = 'e'.repeat(40);
const retryMutation = ({ body }: Call) =>
  body?.query?.includes('enqueuePullRequest');

type RetryFixtureOptions = {
  head?: string;
  prState?: string;
  iosConclusion?: string;
  otherConclusion?: string;
  otherStatus?: string;
  cancelledOffset?: number;
  commitState?: string;
  integration?: number;
  acquisition?: boolean;
  busy?: boolean;
  busyAfterReservation?: boolean;
  ruleError?: boolean;
  humanActor?: boolean;
  botEnqueue?: boolean;
  enqueuerOverride?: string;
  attempts?: number;
  enqueueOffset?: number;
  moveAfterReservation?: boolean;
  patchError?: boolean;
  livePr?: Record<string, unknown>;
  lastRemovalId?: string;
  event?: Record<string, unknown>;
  iosRun?: Record<string, unknown>;
  dequeueRun?: Record<string, unknown>;
  labels?: string[];
  competingRemoval?: boolean;
  removalSha?: string;
  otherIos?:
    | 'skipped'
    | 'classifying'
    | 'slow-then-skipped'
    | 'classifying-then-skipped'
    | 'classifying-then-building';
  failAfterClassification?: boolean;
  appEntry?: 'before-reservation' | 'after-reservation';
  humanRequeuesAfterReservation?: boolean;
  unverifiedReservation?: boolean;
  enqueueResult?: 'error' | 'unconfirmed';
  /** Age of the removal; the default matches a delivery a minute later. */
  removedMinutesAgo?: number;
};

async function retryFixture({
  head = QUEUED_HEAD,
  prState = 'OPEN',
  iosConclusion = 'cancelled',
  otherConclusion = 'success',
  otherStatus = 'completed',
  cancelledOffset = -1000,
  commitState = 'success',
  integration = 15368,
  acquisition = true,
  busy = false,
  busyAfterReservation = false,
  ruleError = false,
  humanActor = true,
  botEnqueue = false,
  enqueuerOverride,
  attempts = 0,
  enqueueOffset = 2000,
  moveAfterReservation = false,
  patchError = false,
  livePr = {},
  lastRemovalId = 'RFMQE_current',
  event = {},
  iosRun = {},
  dequeueRun = {},
  labels = ['macos-26'],
  competingRemoval = false,
  removalSha = GROUP_SHA,
  otherIos,
  failAfterClassification = false,
  appEntry,
  humanRequeuesAfterReservation = false,
  unverifiedReservation = false,
  enqueueResult,
  removedMinutesAgo = 1,
}: RetryFixtureOptions = {}) {
  const removedAt = new Date(
    Date.now() - removedMinutesAgo * 60_000,
  ).toISOString();
  const addedAt = new Date(Date.parse(removedAt) - 19 * 60_000).toISOString();
  /** Mutable, so a test can change GitHub between two deliveries. */
  const live = {
    busy,
    otherConclusion,
    appEntry,
    ruleError,
    /** Events after the removal, newest last. */
    laterEvents: [] as Array<{ __typename: string; id: string }>,
  };
  const removal = {
    id: 'RFMQE_current',
    createdAt: removedAt,
    reason: 'failed_checks',
    beforeCommit: { oid: removalSha },
  };
  const repository = 'owner/repo';
  const app = { slug: 'github-actions', id: 15368 };
  const ios = {
    id: 13,
    name: 'build-ios-verification',
    status: 'completed',
    conclusion: iosConclusion,
    head_sha: GROUP_SHA,
    app,
    details_url: 'https://github.com/owner/repo/actions/runs/501/job/13',
  };
  const comments: Comment[] = Array.from({ length: attempts }, (_, index) => ({
    id: index + 1,
    node_id: `comment_${index + 1}`,
    user: { login: AUTHOR },
    body: `<!-- station-merge-queue-dequeue failure:old-${index} -->\n<!-- station-ios-requeue ${QUEUED_HEAD} RFMQE_previous_${index} ${new Date(Date.parse(addedAt) + enqueueOffset).toISOString()} -->`,
  }));
  let otherJobReads = 0;
  /** The pull request last asked about; the merge group belongs to it. */
  let number = 7;
  const responder = (call: Call) => {
    const { method, body } = call;
    const url = new URL(call.path, 'https://api.github.test');
    const path = url.pathname;
    number = body?.variables?.number ?? number;
    const groupBranch = `gh-readonly-queue/main/pr-${number}-${'a'.repeat(40)}`;
    if (path === '/graphql' && retryMutation(call)) {
      if (enqueueResult === 'error') return { status: 503, body: {} };
      if (enqueueResult === 'unconfirmed')
        return {
          body: { data: { enqueuePullRequest: { mergeQueueEntry: null } } },
        };
      return {
        body: {
          data: {
            enqueuePullRequest: {
              mergeQueueEntry: {
                id: 'entry',
                enqueuedAt: new Date().toISOString(),
              },
            },
          },
        },
      };
    }
    // Pull request 8 only ever leaves the queue by merging.
    if (path === '/graphql' && body?.variables?.number === 8)
      return {
        body: {
          data: {
            repository: {
              pullRequest: {
                commits: { nodes: [] },
                timelineItems: {
                  nodes: [
                    { id: 'RFMQE_8', createdAt: recent(), reason: 'merge' },
                  ],
                },
              },
            },
          },
        },
      };
    if (path === '/graphql' && body?.query?.includes('headRefOid')) {
      const reserved = comments.length > attempts;
      const queued =
        live.appEntry === 'before-reservation' ||
        (reserved && live.appEntry === 'after-reservation');
      return {
        body: {
          data: {
            repository: {
              mergeQueue: {
                entries: {
                  totalCount: queued ? 1 : 0,
                  pageInfo: { hasNextPage: false },
                  nodes: queued
                    ? [
                        {
                          enqueuer: {
                            __typename: 'Bot',
                            login: 'station-automation',
                          },
                        },
                      ]
                    : [],
                },
              },
              pullRequest: {
                id: 'PR_fixture',
                state: prState,
                isDraft: false,
                headRefOid:
                  moveAfterReservation && comments.length > attempts
                    ? OTHER_GROUP_SHA
                    : head,
                baseRefName: 'main',
                headRepository: { nameWithOwner: repository },
                mergeQueueEntry:
                  reserved && humanRequeuesAfterReservation
                    ? { id: 'human-entry' }
                    : null,
                autoMergeRequest: null,
                timelineItems: {
                  nodes: [
                    ...(attempts
                      ? [
                          {
                            __typename: 'RemovedFromMergeQueueEvent',
                            id: `RFMQE_previous_${attempts - 1}`,
                          },
                        ]
                      : []),
                    {
                      __typename: 'AddedToMergeQueueEvent',
                      id: 'human_queue_entry',
                      createdAt: addedAt,
                      actor:
                        attempts || botEnqueue
                          ? { __typename: 'Bot', login: 'station-automation' }
                          : humanActor
                            ? { __typename: 'User', login: 'maintainer' }
                            : null,
                      enqueuer: {
                        login:
                          enqueuerOverride ??
                          (attempts || botEnqueue ? AUTHOR : 'maintainer'),
                      },
                    },
                    {
                      __typename: 'RemovedFromMergeQueueEvent',
                      id: lastRemovalId,
                    },
                    ...live.laterEvents,
                  ].slice(-3),
                },
                ...livePr,
              },
            },
          },
        },
      };
    }
    if (path === '/actions/runs')
      return {
        body: {
          workflow_runs: [
            {
              id: 501,
              head_branch: groupBranch,
              head_sha: GROUP_SHA,
              created_at: addedAt,
            },
          ],
        },
      };
    if (path === '/actions/runs/501')
      return {
        body: {
          id: 501,
          head_branch: groupBranch,
          head_sha: GROUP_SHA,
          created_at: addedAt,
          path: '.github/workflows/build-ios.yml',
          status: 'completed',
          conclusion: 'failure',
          event: 'merge_group',
          repository: { full_name: repository },
          head_repository: { full_name: repository },
          run_attempt: 1,
          ...iosRun,
        },
      };
    if (path === '/actions/runs/601')
      return {
        body: {
          id: 601,
          head_sha: QUEUED_HEAD,
          path: '.github/workflows/landing-automation.yml',
          event: 'pull_request_target',
          created_at: new Date(Date.parse(removedAt) + 4000).toISOString(),
          actor: { type: 'Bot', login: 'github-merge-queue[bot]' },
          repository: { full_name: repository },
          head_repository: { full_name: repository },
          ...dequeueRun,
        },
      };
    if (path === '/actions/workflows/build-ios.yml/runs') {
      const active =
        (otherIos ||
          live.busy ||
          (busyAfterReservation && comments.length > attempts)) &&
        url.searchParams.get('status') === 'in_progress';
      return {
        body: {
          total_count: active ? 1 : 0,
          workflow_runs: active ? [{ id: 999 }] : [],
        },
      };
    }
    if (path === '/actions/runs/999/jobs') {
      otherJobReads++;
      const pending =
        otherIos === 'classifying' ||
        (otherIos === 'slow-then-skipped' && otherJobReads < 4) ||
        (otherIos?.startsWith('classifying-then-') && otherJobReads === 1);
      const skip =
        otherIos === 'skipped' ||
        otherIos === 'slow-then-skipped' ||
        otherIos === 'classifying-then-skipped';
      return {
        body: {
          total_count: 2,
          jobs: [
            {
              name: 'classify',
              status: pending ? 'in_progress' : 'completed',
              conclusion: pending ? null : 'success',
            },
            pending
              ? {
                  name: 'build-ios-verification',
                  status: 'queued',
                  conclusion: null,
                }
              : skip
                ? {
                    name: 'build-ios-verification',
                    status: 'completed',
                    conclusion: 'skipped',
                  }
                : {
                    name: 'build-ios-verification',
                    status: 'in_progress',
                    conclusion: null,
                  },
          ],
        },
      };
    }
    if (path === `/commits/${GROUP_SHA}/check-runs`)
      return {
        body: {
          check_runs: [
            ios,
            {
              id: 11,
              name: 'Merge-queue regression',
              status: otherStatus,
              conclusion:
                failAfterClassification && otherJobReads > 1
                  ? 'failure'
                  : otherStatus === 'completed'
                    ? live.otherConclusion
                    : null,
              completed_at:
                otherStatus === 'completed'
                  ? new Date(
                      Date.parse(removedAt) + cancelledOffset,
                    ).toISOString()
                  : null,
              head_sha: GROUP_SHA,
              app,
            },
          ],
        },
      };
    if (path === '/actions/jobs/13')
      return {
        body: {
          id: 13,
          name: ios.name,
          conclusion: ios.conclusion,
          run_id: 501,
          run_attempt: 1,
          head_sha: GROUP_SHA,
          labels,
          runner_id: 0,
          runner_name: '',
          steps: [],
        },
      };
    if (path === '/check-runs/13/annotations')
      return {
        body: [
          {
            annotation_level: 'failure',
            path: '.github',
            message: acquisition
              ? 'The job was not acquired by Runner of type hosted even after multiple attempts'
              : 'The run was canceled by @github-actions[bot].',
          },
        ],
      };
    if (path === '/branches/main')
      return { body: { protection: { enabled: false } } };
    if (path === '/rules/branches/main')
      return live.ruleError
        ? { status: 403, body: {} }
        : {
            body: [
              {
                type: 'required_status_checks',
                parameters: {
                  required_status_checks: [
                    { context: 'build-ios-verification' },
                    {
                      context: 'Merge-queue regression',
                      integration_id: integration,
                    },
                    { context: 'Source verification policy' },
                  ],
                },
              },
            ],
          };
    if (path === `/commits/${GROUP_SHA}/status`)
      return {
        body: {
          sha: GROUP_SHA,
          total_count: commitState === 'absent' ? 0 : 1,
          statuses:
            commitState === 'absent'
              ? []
              : [{ context: 'Source verification policy', state: commitState }],
        },
      };
    if (path === '/issues/comments') return { body: comments };
    if (/^\/issues\/\d+\/comments$/.test(path) && method === 'GET')
      return {
        body: comments.filter(
          ({ issue_url }) =>
            !issue_url ||
            path.endsWith(`/${issue_url.split('/').at(-1)}/comments`),
        ),
      };
    if (path === '/issues/7/comments') {
      const id = comments.length + 1;
      const comment = {
        id,
        node_id: `comment_${id}`,
        issue_url: `https://api.github.test/repos/${repository}/issues/7`,
        body: body?.body ?? '',
        user: { login: AUTHOR },
      };
      comments.push(comment);
      return {
        body: unverifiedReservation ? { ...comment, id: 'invalid' } : comment,
      };
    }
    if (path.startsWith('/issues/comments/') && method === 'GET')
      return {
        body: comments.find(({ id }) => path === `/issues/comments/${id}`),
      };
    if (path.startsWith('/issues/comments/') && method === 'PATCH') {
      if (patchError) return { status: 503, body: {} };
      const comment = comments.find(
        ({ id }) => path === `/issues/comments/${id}`,
      );
      if (!comment) return { status: 404, body: {} };
      comment.body = body?.body ?? '';
      return { body: comment };
    }
  };
  const removals = competingRemoval
    ? [
        {
          ...removal,
          id: 'RFMQE_competing',
          createdAt: new Date(Date.parse(removedAt) - 1000).toISOString(),
        },
        removal,
      ]
    : [removal];
  const api = await fakeGitHub({ removals, respond: responder });
  const payload = {
    number: 7,
    reason: removal.reason,
    repository: { full_name: repository },
    sender: { login: 'github-merge-queue[bot]', type: 'Bot' },
    pull_request: {
      number: 7,
      base: { ref: 'main' },
      head: { sha: QUEUED_HEAD, repo: { full_name: repository } },
    },
    ...event,
  };
  return { ...api, payload, comments, live, removal };
}

it.each([0, 1])(
  'requeues the unchanged human-enqueued head once for attempt %i',
  async (attempts) => {
    const api = await retryFixture({ attempts });
    const cwd = makeTempDir('station-ios-requeue-');
    try {
      await run(api, { cwd, payload: api.payload });
      await run(api, { cwd, payload: api.payload });
      expect(api.calls.filter(retryMutation)).toEqual([
        expect.objectContaining({
          body: expect.objectContaining({
            variables: { id: 'PR_fixture', head: QUEUED_HEAD },
          }),
        }),
      ]);
      const attemptWrites = writes(api.calls);
      expect(attemptWrites.map(({ method }) => method)).toEqual([
        'POST',
        'PATCH',
      ]);
      expect(api.calls.indexOf(attemptWrites[0])).toBeLessThan(
        api.calls.findIndex(retryMutation),
      );
      expect(api.comments.at(-1)?.body).toContain(
        `Attempt ${attempts + 1} of 2`,
      );
      expect(api.comments.at(-1)?.body).toContain(
        'Automatically re-queued after GitHub could not acquire a hosted macOS runner',
      );
    } finally {
      await api.close();
    }
  },
);

it.each([
  {
    name: 'a real iOS failure',
    iosConclusion: 'failure',
    reason: 'starvation-unproven',
    logOnly: true,
  },
  {
    name: 'a concurrent required failure',
    otherConclusion: 'failure',
    reason: 'other-check-failed',
  },
  {
    name: 'a failed check while the summary check does not exist yet',
    commitState: 'absent',
    otherConclusion: 'failure',
    reason: 'other-check-failed',
  },
  {
    name: 'a check cancelled before removal while the summary does not exist yet',
    commitState: 'absent',
    otherConclusion: 'cancelled',
    reason: 'required-check-cancelled-early',
  },
  {
    name: 'a required check cancelled before removal',
    otherConclusion: 'cancelled',
    reason: 'required-check-cancelled-early',
  },
  {
    name: 'a generic cancellation',
    acquisition: false,
    reason: 'starvation-unproven',
    logOnly: true,
  },
  { name: 'a moved head', head: OTHER_GROUP_SHA, reason: 'head-moved' },
  { name: 'a closed PR', prState: 'CLOSED', reason: 'pr-closed' },
  { name: 'a draft conversion', livePr: { isDraft: true }, reason: 'pr-draft' },
  {
    name: 'a human re-enqueue',
    livePr: { mergeQueueEntry: { id: 'human-entry' } },
    reason: 'already-queued',
  },
  {
    name: 'a human arming auto-merge',
    livePr: { autoMergeRequest: { enabledAt: '2026-12-07T22:15:00Z' } },
    reason: 'already-armed',
  },
  {
    name: 'a later queue event',
    lastRemovalId: 'RFMQE_other',
    reason: 'timeline-advanced',
  },
  {
    name: 'a different webhook sender',
    event: { sender: { login: 'owner', type: 'User' } },
    reason: 'event-sender',
    logOnly: true,
  },
  {
    name: 'unavailable separate evidence credentials',
    actionsToken: 'app-token',
    reason: 'token-unavailable',
    logOnly: true,
  },
  {
    name: 'a missing exact removed candidate',
    removalSha: OTHER_GROUP_SHA,
    reason: 'candidate-mismatch',
    logOnly: true,
  },
  {
    name: 'a webhook missing the queued head',
    event: { pull_request: { number: 7, base: { ref: 'main' } } },
    reason: 'event-head',
    logOnly: true,
  },
  {
    name: 'a webhook for another PR',
    event: { number: 8 },
    reason: 'event-pr-number',
    logOnly: true,
  },
  {
    name: 'a webhook for another repo',
    event: { repository: { full_name: 'owner/other' } },
    reason: 'event-repository',
    logOnly: true,
  },
  {
    name: 'a missing human actor',
    humanActor: false,
    reason: 'no-human-intent',
  },
  {
    name: 'a human actor with a conflicting app enqueuer',
    enqueuerOverride: AUTHOR,
    reason: 'no-human-intent',
  },
  {
    name: 'an app-armed enqueue without an attempt marker',
    botEnqueue: true,
    reason: 'no-human-intent',
  },
  {
    name: 'an App enqueue outside the timestamp window',
    attempts: 1,
    enqueueOffset: 31_000,
    reason: 'no-human-intent',
  },
  {
    name: 'a dequeue receipt for a different head',
    dequeueRun: { head_sha: OTHER_GROUP_SHA },
    reason: 'dequeue-run-mismatch',
  },
  {
    name: 'a dequeue receipt from a different workflow',
    dequeueRun: { path: '.github/workflows/ci.yml' },
    reason: 'dequeue-run-mismatch',
  },
  {
    name: 'a dequeue receipt outside the dispatch window',
    dequeueRun: { created_at: '2020-01-01T00:00:00Z' },
    reason: 'dequeue-run-mismatch',
  },
  {
    name: 'two removals close to the dequeue receipt',
    competingRemoval: true,
    reason: 'dequeue-run-mismatch',
  },
  { name: 'the attempt limit', attempts: 2, reason: 'attempt-limit' },
  {
    name: 'an evidence API error',
    ruleError: true,
    reason: 'evidence-api-error',
  },
  { name: 'a Linux job', labels: ['ubuntu-22.04'], reason: 'runner-label' },
  {
    name: 'another iOS workflow run ID',
    iosRun: { id: 777 },
    reason: 'ios-workflow-mismatch',
  },
  {
    name: 'a different workflow file',
    iosRun: { path: '.github/workflows/ci.yml' },
    reason: 'ios-workflow-mismatch',
  },
  {
    name: 'a non-queue workflow event',
    iosRun: { event: 'pull_request_target' },
    reason: 'ios-workflow-mismatch',
  },
  {
    name: 'an iOS run for another candidate',
    iosRun: { head_sha: OTHER_GROUP_SHA },
    reason: 'ios-workflow-mismatch',
  },
  {
    name: 'an iOS run in another repo',
    iosRun: { repository: { full_name: 'owner/other' } },
    reason: 'ios-workflow-mismatch',
  },
  {
    name: 'an iOS run from a different head repo',
    iosRun: { head_repository: { full_name: 'owner/fork' } },
    reason: 'ios-workflow-mismatch',
  },
  {
    name: 'an iOS run on a different queue ref',
    iosRun: { head_branch: `gh-readonly-queue/main/pr-8-${'a'.repeat(40)}` },
    reason: 'ios-workflow-mismatch',
  },
  {
    name: 'an unfinished iOS run',
    iosRun: { status: 'in_progress' },
    reason: 'ios-workflow-mismatch',
  },
  {
    name: 'a successful iOS run',
    iosRun: { conclusion: 'success' },
    reason: 'ios-workflow-mismatch',
  },
  {
    name: 'a superseded iOS job attempt',
    iosRun: { run_attempt: 2 },
    reason: 'ios-workflow-mismatch',
  },
  {
    name: 'an iOS run from before the enqueue',
    iosRun: { created_at: '2020-01-01T00:00:00Z' },
    reason: 'ios-workflow-mismatch',
  },
  {
    name: 'a required check integration mismatch',
    integration: 7,
    reason: 'required-check-origin',
  },
  {
    name: 'a failed commit status',
    commitState: 'failure',
    reason: 'other-check-failed',
  },
])(
  'reports $name without reserving or requeuing',
  async ({ reason, logOnly, actionsToken, ...options }) => {
    const api = await retryFixture(options);
    try {
      const { stdout } = await run(api, {
        cwd: makeTempDir('station-ios-requeue-'),
        payload: api.payload,
        actionsToken,
      });
      expect(api.calls.filter(retryMutation)).toHaveLength(0);
      expect(writes(api.calls).map(({ method }) => method)).toEqual(['POST']);
      expect(stdout).toContain(`requeue declined: ${reason}`);
      const report = api.comments.at(-1)?.body;
      expect(report).toContain('Removed from the merge queue');
      if (logOnly) expect(report).not.toContain('Automatic iOS retry');
      else expect(report).toContain(`Automatic iOS retry skipped (${reason})`);
      expect(report).not.toContain('station-ios-requeue');
    } finally {
      await api.close();
    }
  },
);

it.each([
  { name: 'a running required check', otherStatus: 'in_progress' },
  {
    name: 'a required check cancelled at removal',
    otherConclusion: 'cancelled',
    cancelledOffset: 0,
  },
  {
    name: 'a required check cancelled after removal',
    otherConclusion: 'cancelled',
    cancelledOffset: 1000,
  },
  { name: 'a pending commit status', commitState: 'pending' },
  {
    name: 'a required summary check GitHub has not created yet',
    commitState: 'absent',
  },
  {
    name: 'an undocumented webhook reason',
    event: { reason: 'vendor_reason' },
  },
  { name: 'no webhook reason', event: { reason: undefined } },
  {
    name: "Blacksmith's macOS 26 runner",
    labels: ['blacksmith-6vcpu-macos-26'],
  },
  {
    name: 'an active workflow with a skipped iOS job',
    otherIos: 'skipped' as const,
  },
])('requeues with $name', async (options) => {
  const api = await retryFixture(options);
  try {
    await run(api, {
      cwd: makeTempDir('station-ios-requeue-'),
      payload: api.payload,
    });
    expect(api.calls.filter(retryMutation)).toHaveLength(1);
    expect(api.comments.at(-1)?.body).toContain('Automatically re-queued');
  } finally {
    await api.close();
  }
});

/** Preloaded into the worker: its classifier waits are logged, not slept. */
function instantClassifierTimer(cwd: string) {
  const preload = join(cwd, 'classification-timer.mjs');
  writeFileSync(
    preload,
    `
import timers from 'node:timers/promises';
import { syncBuiltinESMExports } from 'node:module';
const original = timers.setTimeout;
timers.setTimeout = (delay, ...rest) => {
  if (![30000,60000,90000].includes(delay)) return original(delay, ...rest);
  console.log('Classifier delay ' + delay);
  return Promise.resolve();
};
syncBuiltinESMExports();
`,
  );
  return preload;
}
const classifierDelays = (stdout: string) =>
  [...stdout.matchAll(/Classifier delay (\d+)/g)].map((m) => Number(m[1]));

it.each([
  { otherIos: 'classifying-then-skipped', result: 'enqueued' },
  { otherIos: 'slow-then-skipped', result: 'enqueued' },
  { otherIos: 'classifying-then-building', result: 'ios-busy' },
  { otherIos: 'classifying', result: 'ios-classification-pending' },
  {
    otherIos: 'classifying-then-skipped',
    failAfterClassification: true,
    result: 'other-check-failed',
  },
] as const)(
  'bounds the wait for $otherIos and reports $result',
  async ({ result, ...options }) => {
    const api = await retryFixture(options);
    const cwd = makeTempDir('station-ios-classifier-');
    const preload = instantClassifierTimer(cwd);
    try {
      const { stdout } = await run(api, { cwd, preload, payload: api.payload });
      const waits =
        options.otherIos === 'classifying' ||
        options.otherIos === 'slow-then-skipped'
          ? [30000, 60000, 90000]
          : [30000];
      expect(classifierDelays(stdout)).toEqual(waits);
      const jobReads = api.calls.filter(({ path }) =>
        path.startsWith('/actions/runs/999/jobs?'),
      );
      expect(jobReads).toHaveLength(
        waits.length + (result === 'enqueued' ? 2 : 1),
      );
      expect(api.calls.filter(retryMutation)).toHaveLength(
        result === 'enqueued' ? 1 : 0,
      );
      const report = api.comments.at(-1)?.body;
      if (result === 'enqueued')
        expect(report).toContain('Automatically re-queued');
      else if (result.startsWith('ios-')) {
        expect(report).toContain('Waiting to requeue automatically.');
        expect(report).not.toContain('Automatic iOS retry skipped');
      } else
        expect(report).toContain(`Automatic iOS retry skipped (${result})`);
    } finally {
      await api.close();
    }
  },
);

it.each([
  {
    name: 'a human queues the PR',
    humanRequeuesAfterReservation: true,
    reason: 'already-queued',
  },
])('declines after reserving when $name', async ({ reason, ...options }) => {
  const api = await retryFixture(options);
  try {
    const { stdout } = await run(api, {
      cwd: makeTempDir('station-ios-requeue-'),
      payload: api.payload,
    });
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
    expect(writes(api.calls).map(({ method }) => method)).toEqual([
      'POST',
      'PATCH',
    ]);
    expect(stdout).toContain(`requeue declined: ${reason}`);
    expect(api.comments.at(-1)?.body).toContain(
      `Automatic iOS retry skipped (${reason})`,
    );
  } finally {
    await api.close();
  }
});

it.each([
  { enqueueResult: 'error', reason: 'enqueue-api-error' },
  { enqueueResult: 'unconfirmed', reason: 'enqueue-unconfirmed' },
] as const)(
  'consumes the reservation on $reason',
  async ({ enqueueResult, reason }) => {
    const api = await retryFixture({ enqueueResult });
    const cwd = makeTempDir('station-ios-requeue-');
    try {
      const { stdout } = await run(api, { cwd, payload: api.payload });
      await run(api, { cwd, payload: api.payload });
      expect(api.calls.filter(retryMutation)).toHaveLength(1);
      expect(writes(api.calls).map(({ method }) => method)).toEqual([
        'POST',
        'PATCH',
      ]);
      expect(stdout).toContain(`requeue declined: ${reason}`);
      const report = api.comments.at(-1)?.body;
      expect(report).toContain(
        `<!-- station-ios-requeue ${QUEUED_HEAD} RFMQE_current -->`,
      );
      expect(report).toContain(`Automatic iOS retry skipped (${reason})`);
      expect(report).not.toContain('Automatically re-queued');
    } finally {
      await api.close();
    }
  },
);

it('declines without a verified reservation response', async () => {
  const api = await retryFixture({ unverifiedReservation: true });
  try {
    const { stdout } = await run(api, {
      cwd: makeTempDir('station-ios-requeue-'),
      payload: api.payload,
    });
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
    expect(writes(api.calls).map(({ method }) => method)).toEqual(['POST']);
    expect(stdout).toContain('requeue declined: reservation-unverified');
  } finally {
    await api.close();
  }
});

it('gives the attempt back and waits when another iOS run starts after the reservation', async () => {
  const api = await retryFixture({ busyAfterReservation: true });
  try {
    const { stdout } = await run(api, {
      cwd: makeTempDir('station-ios-requeue-'),
      payload: api.payload,
    });
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
    expect(writes(api.calls).map(({ method }) => method)).toEqual([
      'POST',
      'PATCH',
    ]);
    expect(stdout).toContain('requeue declined: ios-busy');
    const report = api.comments.at(-1)?.body;
    expect(report).toContain(
      `<!-- station-ios-wait ${QUEUED_HEAD} RFMQE_current -->`,
    );
    expect(report).not.toContain('station-ios-requeue');
  } finally {
    await api.close();
  }
});

const WAITING = 'Waiting to requeue automatically.';
/** Another pull request merged, which is also a `dequeued` event. */
const OTHER_MERGED = { number: 8, pull_request: { number: 8 } };
const deliver = (
  api: Awaited<ReturnType<typeof retryFixture>>,
  cwd: string,
  payload: Record<string, unknown> = OTHER_MERGED,
) => run(api, { cwd, payload });

/** A removal that found another iOS build active, and is now waiting. */
async function waitingFixture(options: RetryFixtureOptions = {}) {
  const api = await retryFixture({ busy: true, ...options });
  const cwd = makeTempDir('station-ios-wait-');
  await deliver(api, cwd, api.payload);
  expect(api.comments.at(-1)?.body).toContain(WAITING);
  expect(api.calls.filter(retryMutation)).toHaveLength(0);
  return { api, cwd };
}

it('waits for another iOS build, then requeues once when it has finished', async () => {
  const { api, cwd } = await waitingFixture();
  try {
    const { stdout: still } = await deliver(api, cwd);
    expect(still).toContain('resumed #7 waiting');
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
    expect(api.comments).toHaveLength(1);

    api.live.busy = false;
    const { stdout } = await deliver(api, cwd);
    expect(stdout).toContain('resumed #7 requeued');
    expect(api.calls.filter(retryMutation)).toHaveLength(1);
    expect(api.comments).toHaveLength(1);
    expect(api.comments[0].body).toContain('Automatically re-queued');
    expect(api.comments[0].body).toContain('Attempt 1 of 2');
    expect(api.comments[0].body).not.toContain(WAITING);

    // Another finished run finds nothing left to do.
    expect((await deliver(api, cwd)).stdout).toContain('resumed nothing');
    expect(api.calls.filter(retryMutation)).toHaveLength(1);
  } finally {
    await api.close();
  }
});

it.each([
  {
    name: 'another check failed meanwhile',
    change: { otherConclusion: 'failure' },
    line: 'Another check recorded a failure. Requeue it yourself when ready.',
  },
])('gives up with one line when $name', async ({ change, line }) => {
  const { api, cwd } = await waitingFixture();
  try {
    Object.assign(api.live, { busy: false }, change);
    await deliver(api, cwd);
    await deliver(api, cwd);
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
    expect(api.comments).toHaveLength(2);
    expect(api.comments[0].body).not.toContain(WAITING);
    expect(api.comments[0].body).not.toContain('station-ios-wait');
    expect(api.comments[1].body).toBe(
      `<!-- station-merge-queue-dequeue gave-up:RFMQE_current -->\nNot put back in the merge queue: ${line}`,
    );
  } finally {
    await api.close();
  }
});

it('looks once for each waiting pull request, so the new removal still gets its wait and its report', async () => {
  const api = await retryFixture({ otherIos: 'classifying' });
  const cwd = makeTempDir('station-ios-several-');
  const { createdAt } = api.removal;
  for (const number of [11, 12, 13])
    api.comments.push({
      id: 100 + number,
      node_id: `comment_${number}`,
      issue_url: `https://api.github.test/repos/owner/repo/issues/${number}`,
      user: { login: AUTHOR },
      body: `<!-- station-merge-queue-dequeue failure:${createdAt} -->\n<!-- station-ios-wait ${QUEUED_HEAD} RFMQE_current -->\n${WAITING}`,
    });
  try {
    const { stdout } = await run(api, {
      cwd,
      preload: instantClassifierTimer(cwd),
      payload: api.payload,
    });
    // Each was looked at, up to the other candidate's classification.
    expect(stdout).toContain('resumed #11 waiting, #12 waiting, #13 waiting');
    expect(
      api.calls.filter(({ path }) =>
        path.startsWith('/actions/runs/999/jobs?'),
      ),
    ).toHaveLength(3 + 4);
    // Only the new removal sleeps: three minutes of the job's ten.
    expect(classifierDelays(stdout)).toEqual([30_000, 60_000, 90_000]);
    expect(stdout).not.toMatch(/#1[123]: waiting \d+s/);
    const report = api.comments.at(-1);
    expect(report?.issue_url).toMatch(/\/issues\/7$/);
    expect(report?.body).toContain(
      `<!-- station-ios-wait ${QUEUED_HEAD} RFMQE_current -->`,
    );
    expect(report?.body).toContain(WAITING);
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
  } finally {
    await api.close();
  }
});

it('stops waiting two hours after the removal even when the way is clear', async () => {
  const { api, cwd } = await waitingFixture({ removedMinutesAgo: 29 });
  try {
    api.live.busy = false;
    const clock = join(cwd, 'clock.mjs');
    writeFileSync(
      clock,
      'const now = Date.now; Date.now = () => now() + 92 * 60_000;\n',
    );
    await run(api, {
      cwd,
      payload: OTHER_MERGED,
      preload: clock,
    });
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
    expect(api.comments[1].body).toContain(
      'The way was not clear within two hours. Requeue it yourself when ready.',
    );
  } finally {
    await api.close();
  }
});

it.each([
  {
    name: 'a person turned auto-merge off after the removal',
    laterEvents: [{ __typename: 'AutoMergeDisabledEvent', id: 'AMDE_person' }],
  },
  {
    name: 'a person queued it and took it out again',
    laterEvents: [
      { __typename: 'AddedToMergeQueueEvent', id: 'ATMQE_person' },
      { __typename: 'RemovedFromMergeQueueEvent', id: 'RFMQE_person' },
    ],
  },
  { name: 'the pull request merged', livePr: { state: 'MERGED' } },
  { name: 'its owner made it a draft', livePr: { isDraft: true } },
  { name: 'a new head was pushed', livePr: { headRefOid: OTHER_GROUP_SHA } },
])('stops waiting silently when $name', async ({ livePr, laterEvents }) => {
  const changed: Record<string, unknown> = {};
  const { api, cwd } = await waitingFixture({ livePr: changed });
  try {
    api.live.busy = false;
    Object.assign(changed, livePr);
    api.live.laterEvents = laterEvents ?? [];
    await deliver(api, cwd);
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
    expect(api.comments).toHaveLength(1);
    expect(api.comments[0].body).toContain('No longer waiting.');
    expect(api.comments[0].body).not.toContain('station-ios-wait');
  } finally {
    await api.close();
  }
});

it.each([
  {
    name: 'this app has another pull request queued',
    change: { appEntry: 'before-reservation' as const },
  },
  { name: 'GitHub’s API failed', change: { ruleError: true } },
])('keeps waiting when $name', async ({ change }) => {
  const { api, cwd } = await waitingFixture();
  try {
    Object.assign(api.live, { busy: false }, change);
    expect((await deliver(api, cwd)).stdout).toContain('resumed #7 waiting');
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
    expect(api.comments).toHaveLength(1);
    expect(api.comments[0].body).toContain(WAITING);
  } finally {
    await api.close();
  }
});

it('requeues nothing while paused, without using up an attempt', async () => {
  const api = await retryFixture();
  const cwd = makeTempDir('station-ios-paused-');
  try {
    await run(api, { cwd, payload: api.payload, paused: 'yes' });
    await run(api, { cwd, payload: OTHER_MERGED, paused: 'yes' });
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
    expect(api.comments).toHaveLength(1);
    expect(api.comments[0].body).toContain(
      `${WAITING} Automatic requeues are paused for the whole repository.`,
    );
    expect(api.comments[0].body).toContain('make this pull request a draft');
    expect(api.comments[0].body).not.toContain('station-ios-requeue');

    expect((await deliver(api, cwd)).stdout).toContain('resumed #7 requeued');
    expect(api.comments[0].body).toContain('Attempt 1 of 2');
  } finally {
    await api.close();
  }
});

it('reads the pause from the repository variable', () => {
  const { jobs } = load(
    readFileSync(
      resolve(
        import.meta.dirname,
        '../../.github/workflows/landing-automation.yml',
      ),
      'utf8',
    ),
  ) as { jobs: Record<string, { steps: Array<{ env?: object }> }> };
  expect(jobs.dequeue.steps.at(-1)?.env).toMatchObject({
    REQUEUE_PAUSED: '$' + '{{ vars.STATION_RETRY_PAUSED }}',
  });
});

it('waits its turn behind this app’s own requeue, then follows it', async () => {
  const { api, cwd } = await waitingFixture({
    busy: false,
    appEntry: 'before-reservation',
  });
  try {
    api.live.appEntry = undefined;
    expect((await deliver(api, cwd)).stdout).toContain('resumed #7 requeued');
    expect(api.calls.filter(retryMutation)).toHaveLength(1);
  } finally {
    await api.close();
  }
});

it('waits when the app queues another PR after the reservation', async () => {
  const { api } = await waitingFixture({
    busy: false,
    appEntry: 'after-reservation',
  });
  await api.close();
});

it("ignores a waiting marker in another account's comment", async () => {
  const { api, cwd } = await waitingFixture();
  try {
    api.live.busy = false;
    api.comments[0].user.login = 'someone-else';
    expect((await deliver(api, cwd)).stdout).toContain('resumed nothing');
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
  } finally {
    await api.close();
  }
});

it('logs a failed report update after GitHub confirms an enqueue', async () => {
  const api = await retryFixture({ patchError: true });
  try {
    const { stderr } = await run(api, {
      cwd: makeTempDir('station-ios-requeue-'),
      payload: api.payload,
    });
    expect(api.calls.filter(retryMutation)).toHaveLength(1);
    expect(stderr).toContain(
      'requeue report update failed: comment 1, enqueue confirmed',
    );
    expect(api.comments.at(-1)?.body).toContain('attempt 1 of 2 reserved');
  } finally {
    await api.close();
  }
});

it.each([
  {
    allocated: false,
    acquisitionAnnotation: true,
    earlierCancellations: 0,
    reported: true,
  },
  {
    allocated: true,
    acquisitionAnnotation: true,
    earlierCancellations: 0,
    reported: false,
  },
  {
    allocated: false,
    acquisitionAnnotation: false,
    earlierCancellations: 0,
    reported: false,
  },
  {
    allocated: false,
    acquisitionAnnotation: true,
    earlierCancellations: 11,
    reported: true,
  },
])(
  'reports runner acquisition only with matching job metadata and an annotation ($allocated, $acquisitionAnnotation, $earlierCancellations earlier cancellations)',
  async ({ reported, ...runnerCancellation }) => {
    const cwd = makeTempDir('station-dequeue-runner-');
    const api = await fakeGitHub({
      removals: [{ createdAt: recent(), reason: 'failed_checks' }],
      runnerCancellation,
    });
    try {
      await run(api, { cwd });
      const report = writes(api.calls)[0]?.body?.body;
      expect(report).toBeDefined();
      if (!reported) {
        expect(report).toContain('No completed failing check run was recorded');
        expect(report).not.toContain('build-ios-verification');
        expect(report).not.toContain(
          'Requeue the pull request to retry verification',
        );
      } else {
        expect(report).toContain('build-ios-verification');
        expect(report).toContain(
          'cancelled this job before it acquired a runner',
        );
        expect(report).toContain('The job was not acquired by Runner');
        expect(report).toContain(
          'Requeue the pull request to retry verification',
        );
        expect(report).not.toContain('Waiting job');
      }
    } finally {
      await api.close();
    }
  },
);

it('does not enqueue a head that changes after the attempt was reserved', async () => {
  const api = await retryFixture({ moveAfterReservation: true });
  try {
    await run(api, {
      cwd: makeTempDir('station-ios-requeue-'),
      payload: api.payload,
    });
    expect(api.calls.filter(retryMutation)).toHaveLength(0);
    expect(writes(api.calls).map(({ method }) => method)).toEqual([
      'POST',
      'PATCH',
    ]);
    expect(api.comments.at(-1)?.body).toContain(
      'Automatic iOS retry skipped (head-moved)',
    );
    expect(api.comments.at(-1)?.body).not.toContain('Automatically re-queued');
  } finally {
    await api.close();
  }
});

describe.runIf(process.platform !== 'win32')(
  'merge-queue dequeue report',
  () => {
    it('names the failing check, its test annotations and artifacts, once per removal', async () => {
      const cwd = makeTempDir('station-dequeue-failure-');
      const removedAt = recent();
      const api = await fakeGitHub({
        removals: [{ createdAt: removedAt, reason: 'failed_checks' }],
        comments: [
          // Another account's marker is not this app's report.
          {
            id: 3,
            user: { login: 'someone' },
            body: '<!-- station-merge-queue-dequeue x -->',
          },
        ],
      });
      try {
        const { stdout } = await run(api, { cwd });
        expect(stdout).toContain('dequeue: reported-failure');
        const posted = writes(api.calls);
        expect(posted).toHaveLength(1);
        expect(posted[0]).toMatchObject({
          method: 'POST',
          path: '/issues/7/comments',
        });
        const body = posted[0].body?.body ?? '';
        expect(
          body.startsWith(
            `<!-- station-merge-queue-dequeue failure:${removedAt} -->`,
          ),
        ).toBe(true);
        expect(body).toContain('fast-checks shard 2');
        expect(body).not.toContain('Automatic iOS retry');
        expect(body).toContain('src-ui/Row.test.tsx :: row geometry @everyone');
        expect(body).toContain('AssertionError: actions wrapped under the row');
        // Untrusted names stay inside a literal block, so the mention is inert.
        expect(body).toMatch(/```text\n[^`]*@everyone[^`]*\n```/);
        expect(body).not.toContain('Process completed with exit code');
        expect(body).not.toContain('Windows PR portable floor');
        expect(body).toContain(
          'https://github.com/owner/repo/actions/runs/501/artifacts/901',
        );
        expect(body).not.toContain('/artifacts/902');
        expect(body).not.toContain('d'.repeat(12));
      } finally {
        await api.close();
      }
    });

    it('posts a new report for a new removal, minimizes its earlier one, and skips a removal already reported', async () => {
      const cwd = makeTempDir('station-dequeue-update-');
      const removedAt = recent();
      const comments: Comment[] = [
        {
          id: 44,
          node_id: 'IC_old',
          user: { login: AUTHOR },
          body: '<!-- station-merge-queue-dequeue failure:2026-01-01T00:00:00Z -->\nold',
        },
      ];
      const api = await fakeGitHub({
        removals: [{ createdAt: removedAt, reason: 'failed_checks' }],
        comments,
      });
      try {
        await run(api, { cwd });
        // A new comment notifies the owner; an edit would be silent.
        const posted = writes(api.calls);
        expect(posted).toEqual([
          expect.objectContaining({
            method: 'POST',
            path: '/issues/7/comments',
          }),
        ]);
        expect(minimized(api.calls)).toEqual(['IC_old']);
        comments.push({
          id: 45,
          node_id: 'IC_new',
          user: { login: AUTHOR },
          body: posted[0].body?.body ?? '',
        });
        api.calls.length = 0;
        const { stdout } = await run(api, { cwd });
        expect(stdout).toContain('already reported');
        expect(writes(api.calls)).toEqual([]);
        expect(minimized(api.calls)).toEqual([]);
      } finally {
        await api.close();
      }
    });

    it("ignores a forged marker in another account's comment, even for this exact removal", async () => {
      const cwd = makeTempDir('station-dequeue-forged-');
      const removedAt = recent();
      const api = await fakeGitHub({
        removals: [{ createdAt: removedAt, reason: 'failed_checks' }],
        comments: [
          {
            id: 9,
            node_id: 'IC_forged',
            user: { login: 'someone' },
            body: `<!-- station-merge-queue-dequeue failure:${removedAt} -->\nnothing to see`,
          },
        ],
      });
      try {
        const { stdout } = await run(api, { cwd });
        expect(stdout).toContain('posted the removal report');
        expect(writes(api.calls)).toEqual([
          expect.objectContaining({
            method: 'POST',
            path: '/issues/7/comments',
          }),
        ]);
        expect(minimized(api.calls)).toEqual([]);
      } finally {
        await api.close();
      }
    });

    it("keeps a report of many noisy checks under GitHub's comment limit, marking truncation", async () => {
      const cwd = makeTempDir('station-dequeue-noisy-');
      const api = await fakeGitHub({
        removals: [{ createdAt: recent(), reason: 'failed_checks' }],
        noisyChecks: 12,
      });
      try {
        await run(api, { cwd });
        const body = writes(api.calls)[0]?.body?.body ?? '';
        expect(body.length).toBeGreaterThan(30_000);
        expect(body.length).toBeLessThan(65_536);
        // Every shown check keeps its own section and says it was cut.
        for (let i = 0; i < 10; i++) expect(body).toContain(`noisy check ${i}`);
        expect(
          body.match(/Truncated to fit the comment size limit/g),
        ).toHaveLength(10);
        expect(body).toContain('2 more failing check(s) omitted.');
      } finally {
        await api.close();
      }
    });

    it('routes dequeue events without arming the PR', () => {
      const workflow = load(
        readFileSync(
          resolve(
            import.meta.dirname,
            '../../.github/workflows/landing-automation.yml',
          ),
          'utf8',
        ),
      ) as { jobs: Record<string, { if: string }> };
      const sameRepo = (action: string, label?: string) => ({
        event_name: 'pull_request_target',
        repository: 'owner/repo',
        event: {
          action,
          ...(label ? { label: { name: label } } : {}),
          pull_request: { head: { repo: { full_name: 'owner/repo' } } },
        },
      });
      expect(evaluate(workflow.jobs.arm.if, sameRepo('dequeued'))).toBe(false);
      expect(evaluate(workflow.jobs.arm.if, sameRepo('reopened'))).toBe(true);
      expect(
        evaluate(workflow.jobs.arm.if, sameRepo('labeled', 'station-autoland')),
      ).toBe(true);
      expect(evaluate(workflow.jobs.dequeue.if, sameRepo('dequeued'))).toBe(
        true,
      );
      expect(evaluate(workflow.jobs.dequeue.if, sameRepo('reopened'))).toBe(
        false,
      );
    });

    /**
     * Replays event sequences through the workflow's own concurrency and `if`
     * expressions under GitHub's documented group rule: one running and one
     * pending run per group, and a newly queued run cancels the pending one.
     * Workflow-level concurrency applies to every run; job-level concurrency
     * is modelled as applying only to a job whose `if` admits it (a skipped
     * job is not queued). That second rule is GitHub's behaviour as
     * documented, not something a local test can observe.
     */
    it('never lets an event the arm job skips displace a pending arm run', () => {
      type Job = {
        if: string;
        concurrency?: { group: string; 'cancel-in-progress': boolean };
      };
      const workflow = load(
        readFileSync(
          resolve(
            import.meta.dirname,
            '../../.github/workflows/landing-automation.yml',
          ),
          'utf8',
        ),
      ) as {
        concurrency?: { group: string; 'cancel-in-progress': boolean };
        jobs: Record<string, Job>;
      };
      const pr = {
        number: 7,
        head: { ref: 'feature', repo: { full_name: 'owner/repo' } },
      };
      const otherPr = {
        number: 8,
        head: { ref: 'other-feature', repo: { full_name: 'owner/repo' } },
      };
      const events: Record<string, Record<string, unknown>> = {
        labelB: {
          event_name: 'pull_request_target',
          event: {
            action: 'labeled',
            label: { name: 'station-autoland' },
            pull_request: otherPr,
          },
        },
        greenCiB: {
          event_name: 'workflow_run',
          event: {
            workflow_run: {
              conclusion: 'success',
              event: 'pull_request_target',
              head_branch: 'other-feature',
              head_repository: { full_name: 'owner/repo' },
            },
          },
        },
        label: {
          event_name: 'pull_request_target',
          event: {
            action: 'labeled',
            label: { name: 'station-autoland' },
            pull_request: pr,
          },
        },
        otherLabel: {
          event_name: 'pull_request_target',
          event: {
            action: 'labeled',
            label: { name: 'documentation' },
            pull_request: pr,
          },
        },
        dequeued: {
          event_name: 'pull_request_target',
          event: { action: 'dequeued', pull_request: pr },
        },
        greenCi: {
          event_name: 'workflow_run',
          event: {
            workflow_run: {
              conclusion: 'success',
              event: 'pull_request_target',
              head_branch: 'feature',
              head_repository: { full_name: 'owner/repo' },
            },
          },
        },
        redCi: {
          event_name: 'workflow_run',
          event: {
            workflow_run: {
              conclusion: 'failure',
              event: 'pull_request_target',
              head_branch: 'feature',
              head_repository: { full_name: 'owner/repo' },
            },
          },
        },
      };
      const context = (name: string) => ({
        repository: 'owner/repo',
        ...events[name],
      });
      const interpolate = (template: string, github: Record<string, unknown>) =>
        template.replace(/\$\{\{([\s\S]*?)\}\}/g, (_match, body: string) =>
          String(evaluate(`\${{${body}}}`, github)),
        );
      // Returns the events whose arm job executes, in arrival order. The
      // first event's run is already running when the rest arrive.
      const replay = (names: string[]) => {
        const groups = new Map<string, { running: number; pending?: number }>();
        const cancelled = new Set<number>();
        const queue = (group: string, index: number) => {
          const slot = groups.get(group);
          if (!slot) return groups.set(group, { running: index });
          if (slot.pending !== undefined) cancelled.add(slot.pending);
          slot.pending = index;
        };
        names.forEach((name, index) => {
          const github = context(name);
          if (workflow.concurrency)
            queue(interpolate(workflow.concurrency.group, github), index);
          const arm = workflow.jobs.arm;
          if (arm.concurrency && evaluate(arm.if, github))
            queue(interpolate(arm.concurrency.group, github), index);
        });
        return names.filter(
          (name, index) =>
            !cancelled.has(index) &&
            evaluate(workflow.jobs.arm.if, context(name)),
        );
      };
      // Two real runs: the newer pending run replaces the older one, which
      // loses nothing because every arm run re-reads the live PR.
      expect(replay(['label', 'greenCi', 'label'])).toEqual(['label', 'label']);
      // Real, then irrelevant: the pending real run survives.
      for (const irrelevant of ['otherLabel', 'dequeued', 'redCi'])
        expect(replay(['label', 'greenCi', irrelevant])).toEqual([
          'label',
          'greenCi',
        ]);
      // Irrelevant, then real.
      expect(replay(['greenCi', 'otherLabel', 'label'])).toEqual([
        'greenCi',
        'label',
      ]);
      // Label and CI events for one PR share one group, so arm runs for the
      // same PR never overlap.
      expect(
        interpolate(
          workflow.jobs.arm.concurrency?.group ?? '',
          context('label'),
        ),
      ).toBe(
        interpolate(
          workflow.jobs.arm.concurrency?.group ?? '',
          context('greenCi'),
        ),
      );
      expect(workflow.jobs.arm.concurrency?.['cancel-in-progress']).toBe(false);
      // Another PR's arm events neither displace this PR's pending arm run
      // nor queue behind it: the key separates PRs.
      for (const other of ['labelB', 'greenCiB'])
        expect(replay(['label', 'greenCi', other])).toEqual([
          'label',
          'greenCi',
          other,
        ]);
      const group = (name: string) =>
        interpolate(workflow.jobs.arm.concurrency?.group ?? '', context(name));
      expect(group('labelB')).not.toBe(group('label'));
      expect(group('greenCiB')).toBe(group('labelB'));
    });

    it('loads the trusted workflow helper when a PR event base predates that helper', async () => {
      const directory = makeTempDir('station-dequeue-policy-revision-');
      const cwd = join(directory, 'repository');
      mkdirSync(cwd);
      const git = (...args: string[]) =>
        execFileSyncBounded('git', args, {
          cwd,
          encoding: 'utf8',
          windowsHide: true,
          maxBuffer: 1024 * 1024,
        }).trim();
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'Fixture');
      git('config', 'user.email', 'fixture@example.test');
      writeFileSync(join(cwd, 'base.txt'), 'event base\n');
      git('add', '.');
      git('commit', '-qm', 'event base');
      const eventBase = git('rev-parse', 'HEAD');
      mkdirSync(join(cwd, 'scripts', 'lib'), { recursive: true });
      for (const path of [
        'merge-queue-dequeue.mjs',
        'qualification-evidence.mjs',
        // The trusted checkout is the whole tree at workflow_sha, so the
        // fixture carries the helper's full local import closure.
        'lib/bounded-capture.mjs',
        'lib/ci-runners.mjs',
        'lib/github-evidence-fetch.mjs',
        'lib/module-entry.mjs',
      ]) {
        writeFileSync(
          join(cwd, 'scripts', path),
          readFileSync(resolve(import.meta.dirname, '..', path)),
        );
      }
      git('add', '.');
      git('commit', '-qm', 'trusted policy helper');
      const workflowSha = git('rev-parse', 'HEAD');
      git('checkout', '-q', '-b', 'candidate', eventBase);
      mkdirSync(join(cwd, 'scripts'), { recursive: true });
      writeFileSync(
        join(cwd, 'scripts', 'merge-queue-dequeue.mjs'),
        "throw new Error('candidate code executed');\n",
      );
      git('add', '.');
      git('commit', '-qm', 'untrusted candidate helper');
      const candidateSha = git('rev-parse', 'HEAD');
      const workflow = load(
        readFileSync(
          resolve(
            import.meta.dirname,
            '../../.github/workflows/landing-automation.yml',
          ),
          'utf8',
        ),
      ) as {
        jobs: Record<
          string,
          { steps: Array<{ uses?: string; with?: { ref?: string } }> }
        >;
      };
      const api = await fakeGitHub({
        removals: [{ createdAt: recent(), reason: 'merged' }],
      });
      try {
        for (const baseSha of [eventBase, workflowSha]) {
          const context = {
            workflow_sha: workflowSha,
            sha: workflowSha,
            event: {
              pull_request: {
                base: { sha: baseSha },
                head: { sha: candidateSha },
              },
            },
          };
          for (const job of ['arm', 'dequeue']) {
            const checkout = workflow.jobs[job].steps.find((step) =>
              step.uses?.startsWith('actions/checkout@'),
            );
            expect(checkout?.with?.ref).toBeTruthy();
            const ref = String(evaluate(checkout?.with?.ref ?? '', context));
            expect(ref).toBe(workflowSha);
            git('checkout', '-q', '--detach', ref);
          }
          const result = await run(api, {
            cwd,
            policyScript: join(cwd, 'scripts', 'merge-queue-dequeue.mjs'),
          });
          expect(result.stdout).toContain('dequeue: ignored');
          expect(git('rev-parse', 'HEAD')).toBe(workflowSha);
        }
        expect(pathsWithoutQuery(api)).toEqual([
          '/issues/comments',
          '/graphql',
          '/issues/comments',
          '/graphql',
        ]);
      } finally {
        await api.close();
      }
    });

    it('lists the files that really conflict with main and does not re-arm', async () => {
      const { root, checkout, head } = repositories('conflict');
      const gh = fakeGh(root);
      const api = await fakeGitHub({
        removals: [{ createdAt: recent(), reason: 'merge_conflict' }],
        head: {
          oid: head,
          committedDate: new Date(Date.now() - 3_600_000).toISOString(),
        },
        pr: autolandPr(head),
      });
      try {
        const { stdout } = await run(api, { cwd: checkout, bin: gh.bin });
        expect(stdout).toContain('dequeue: reported-conflict');
        const body = writes(api.calls)[0]?.body?.body ?? '';
        expect(body).toContain('conflicts with main');
        expect(body).toMatch(/```text\na\.txt\n```/);
        expect(gh.calls).toThrow();
      } finally {
        await api.close();
      }
    });

    it('re-arms an opted-in PR that merges cleanly with main, silently and once per head', async () => {
      const { root, checkout, head } = repositories('clean');
      const gh = fakeGh(root);
      const committedDate = new Date(Date.now() - 3_600_000).toISOString();
      const first = { createdAt: recent(), reason: 'merge_conflict' };
      const api = await fakeGitHub({
        removals: [first],
        head: { oid: head, committedDate },
        pr: autolandPr(head),
      });
      try {
        const { stdout } = await run(api, { cwd: checkout, bin: gh.bin });
        expect(stdout).toContain('dequeue: rearmed');
        expect(gh.calls()).toBe(
          `pr merge 7 --repo owner/repo --auto --match-head-commit ${head}\n`,
        );
        expect(writes(api.calls)).toEqual([]);
      } finally {
        await api.close();
      }
      // The same head removed for a conflict again: report, never re-arm twice.
      const again = await fakeGitHub({
        removals: [
          {
            createdAt: new Date(Date.now() - 600_000).toISOString(),
            reason: 'merge_conflict',
          },
          first,
        ],
        head: { oid: head, committedDate },
        pr: autolandPr(head),
      });
      try {
        const { stdout } = await run(again, { cwd: checkout, bin: gh.bin });
        expect(stdout).toContain('dequeue: reported-repeated');
        expect(gh.calls()).toBe(
          `pr merge 7 --repo owner/repo --auto --match-head-commit ${head}\n`,
        );
        expect(writes(again.calls)[0]?.body?.body).toContain('at most once');
      } finally {
        await again.close();
      }
    });

    it('does not re-arm a clean PR without the station-autoland label', async () => {
      const { root, checkout, head } = repositories('clean');
      const gh = fakeGh(root);
      const api = await fakeGitHub({
        removals: [{ createdAt: recent(), reason: 'merge_conflict' }],
        head: {
          oid: head,
          committedDate: new Date(Date.now() - 3_600_000).toISOString(),
        },
        pr: { ...autolandPr(head), labels: [] },
      });
      try {
        const { stdout } = await run(api, { cwd: checkout, bin: gh.bin });
        expect(stdout).toContain('dequeue: reported-clean');
        expect(gh.calls).toThrow();
        expect(writes(api.calls)[0]?.body?.body).toContain('merges cleanly');
      } finally {
        await api.close();
      }
    });

    it('ignores a removal by merge, and a stale removal from an earlier dequeue', async () => {
      const cwd = makeTempDir('station-dequeue-ignore-');
      for (const removal of [
        { createdAt: recent(), reason: 'merged' },
        {
          createdAt: new Date(Date.now() - 3_600_000).toISOString(),
          reason: 'failed_checks',
        },
      ]) {
        const api = await fakeGitHub({ removals: [removal] });
        try {
          const { stdout } = await run(api, { cwd });
          expect(stdout).toContain('dequeue: ignored');
          // The one other read looks for requeues still waiting.
          expect(pathsWithoutQuery(api)).toEqual([
            '/issues/comments',
            '/graphql',
          ]);
        } finally {
          await api.close();
        }
      }
    });
  },
);

const pathsWithoutQuery = (api: { calls: Array<{ path: string }> }) =>
  api.calls.map((call) => call.path.split('?')[0]);

function autolandPr(head: string) {
  return {
    number: 7,
    state: 'open',
    draft: false,
    base: { ref: 'main' },
    head: { sha: head, repo: { full_name: 'owner/repo' } },
    labels: [{ name: 'station-autoland' }],
    auto_merge: null,
  };
}

/**
 * Evaluates a GitHub Actions `if:` expression made only of `github.*`
 * properties, string literals, ==, !=, && and || (what landing automation
 * uses). Anything else is refused, so a richer expression fails loudly.
 */
function evaluate(expression: string, github: Record<string, unknown>) {
  const body = expression.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
  const stripped = body
    .replace(/'[^']*'/g, '')
    .replace(/github(?:\.[A-Za-z_]+)+/g, '')
    .replace(/==|!=|&&|\|\||[()\s]/g, '');
  if (stripped) throw new Error(`unsupported expression syntax: ${stripped}`);
  const js = body
    .replace(
      /github((?:\.[A-Za-z_]+)+)/g,
      (_m, path: string) => `github${path.replaceAll('.', '?.')}`,
    )
    .replace(/==/g, '===')
    .replace(/!===/g, '!==');
  return new Function('github', `return (${js});`)(github) as boolean;
}
