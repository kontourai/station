import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';

const makeRepoDir = trackTempDirs({ lifetime: 'file' });
const makeOutputDir = trackTempDirs();
const exec = promisify(execFile);
const script = resolve(import.meta.dirname, '../ios-merge-queue-reuse.mjs');
const repository = 'owner/repo';
const workflow = '.github/workflows/build-ios.yml';
const classifier = 'scripts/classify-ci-change.mjs';

type Changes = Record<string, string>;
type Entry = ReturnType<typeof entry>;
type Run = ReturnType<typeof priorRun>;
type Fixture = ReturnType<typeof createFixture>;

function entry(number: number, head: string, base: string, sha: string) {
  return {
    baseCommit: { oid: base },
    headCommit: { oid: sha },
    pullRequest: {
      number,
      headRefOid: head,
      baseRefName: 'main',
      headRepository: { nameWithOwner: repository },
    },
  };
}

function createFixture() {
  const cwd = makeRepoDir('station-ios-reuse-');
  const commits: string[] = [];
  const data = (contents: string) =>
    `data ${Buffer.byteLength(contents)}\n${contents}\n`;
  const commit = (parent: number | null, label: string, changes: Changes) => {
    const mark = commits.length + 1;
    const ref = label === 'main' ? 'main' : `fixture-${mark}`;
    const files = Object.entries(changes).map(
      ([path, contents]) => `M 100644 inline ${path}\n${data(contents)}`,
    );
    commits.push(
      `commit refs/heads/${ref}\nmark :${mark}\n` +
        'committer Fixture <fixture@example.test> 1700000000 +0000\n' +
        data(label) +
        (parent === null ? '' : `from :${parent}\n`) +
        files.join('') +
        '\n',
    );
    return mark;
  };
  const xcode = 'select Xcode_26.6\n';
  const olderWorkflow = commit(null, 'previous workflow definition', {
    [workflow]: 'older workflow\n',
    [classifier]: 'trusted policy\n',
    'src-desktop/src/lib.rs': 'before\n',
    '.nvmrc': '24\n',
    'pnpm-lock.yaml': 'before\n',
    'src-desktop/Cargo.lock': 'before\n',
    'src-ui/src/App.tsx': 'before\n',
  });
  const previousMain = commit(olderWorkflow, 'updated workflow', {
    [workflow]: xcode,
  });
  const main = commit(previousMain, 'main', { '.nvmrc': '24.23.0\n' });
  const head = commit(main, 'PR head', { 'src-desktop/src/lib.rs': 'after\n' });
  const candidate = (label: string, changes: Changes) =>
    commit(main, label, { 'src-desktop/src/lib.rs': 'after\n', ...changes });
  const queueHead = candidate('squashed PR', {
    'docs/example.md': 'different commit and tree\n',
    'CHANGELOG.md': 'unrelated markdown\n',
    '.changeset/example.md': 'release note\n',
    '.github/workflows/unrelated.yml': 'unrelated workflow\n',
    'tests/e2e/fixture.txt': 'unrelated test fixture\n',
  });
  const changed = {
    native: candidate('native difference', {
      'src-desktop/src/lib.rs': 'third version\n',
    }),
    bundle: candidate('bundle difference', {
      'src-ui/src/App.tsx': 'different bundle\n',
    }),
    xcode: candidate('Xcode difference', {
      [workflow]: xcode.replace('26.6', '26.7'),
    }),
    node: candidate('Node difference', { '.nvmrc': '25\n' }),
    pnpm: candidate('pnpm difference', { 'pnpm-lock.yaml': 'after\n' }),
    cargo: candidate('Cargo difference', {
      'src-desktop/Cargo.lock': 'after\n',
    }),
    classifier: candidate('classifier difference', {
      [classifier]: 'return false\n',
    }),
    'config/dependency-lifecycle-allowlist.json': candidate(
      'lifecycle policy difference',
      {
        'config/dependency-lifecycle-allowlist.json': '{}\n',
      },
    ),
    '.gitattributes': candidate('Git attributes difference', {
      '.gitattributes': '* text=auto\n',
    }),
    'tsconfig.json': candidate('TypeScript configuration difference', {
      'tsconfig.json': '{}\n',
    }),
    'tests/ios-runtime-smoke/fixture.txt': candidate(
      'smoke fixture difference',
      {
        'tests/ios-runtime-smoke/fixture.txt': 'new fixture\n',
      },
    ),
    fabricated: candidate('fabricated receipt', {
      'docs/fake-build-receipt.json': '{"conclusion":"success"}',
    }),
  };
  const prefix = commit(main, 'queue prefix', {
    'docs/first.md': 'first PR\n',
  });
  const multi = commit(prefix, 'combined candidate', {
    'src-desktop/src/lib.rs': 'after\n',
  });
  const iosPrefix = commit(main, 'queue prefix with an iOS input', {
    'src-ui/src/App.tsx': 'earlier PR changes the bundle\n',
  });
  const multiWithIosPrefix = commit(
    iosPrefix,
    'combined candidate with two changes',
    {
      'src-desktop/src/lib.rs': 'after\n',
    },
  );
  const earlierHead = commit(previousMain, 'earlier PR based on old main', {
    'src-desktop/src/lib.rs': 'after\n',
  });
  const earlierQueued = candidate('earlier PR queued on new main', {});
  const revertNode = { '.nvmrc': '24\n' };
  const revertHead = commit(main, 'anchor PR reverts Node version', revertNode);
  const revertQueued = commit(
    earlierQueued,
    'candidate reverts Node version',
    revertNode,
  );
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd, windowsHide: true });
  const input = `${commits.join('') + commits.map((_, index) => `get-mark :${index + 1}\n`).join('')}done\n`;
  const shas = execFileSync('git', ['fast-import', '--quiet'], {
    cwd,
    encoding: 'utf8',
    input,
    windowsHide: true,
  })
    .trim()
    .split('\n');
  const sha = (mark: number) => shas[mark - 1];
  return {
    cwd,
    head: sha(head),
    main: sha(main),
    queueHead: sha(queueHead),
    olderWorkflow: sha(olderWorkflow),
    changed: Object.fromEntries(
      Object.entries(changed).map(([kind, mark]) => [kind, sha(mark)]),
    ),
    members: [
      entry(8, sha(head), sha(prefix), sha(multi)),
      entry(7, sha(prefix), sha(main), sha(prefix)),
    ],
    membersWithIosPrefix: [
      entry(8, sha(head), sha(iosPrefix), sha(multiWithIosPrefix)),
      entry(7, sha(iosPrefix), sha(main), sha(iosPrefix)),
    ],
    membersMatchingEarlierHead: [
      entry(8, sha(revertHead), sha(earlierQueued), sha(revertQueued)),
      entry(7, sha(earlierHead), sha(main), sha(earlierQueued)),
    ],
  };
}

function priorRun({ number, headRefOid }: Entry['pullRequest'], id = 300) {
  return {
    id,
    run_attempt: 2,
    head_sha: headRefOid,
    head_branch: 'feature',
    event: 'pull_request_target',
    path: workflow,
    repository: { full_name: repository },
    head_repository: { full_name: repository },
    status: 'completed',
    created_at: new Date().toISOString(),
    conclusion: 'success',
    pull_requests: [
      { number, head: { sha: headRefOid }, base: { ref: 'main' } },
    ],
  };
}

async function decide(
  fixture: Fixture,
  members: Entry[],
  runs: Run[],
  options: {
    queueError?: boolean;
    skippedBuild?: boolean;
    reusedRunId?: number;
    workflowSha?: string;
  } = {},
) {
  const [anchor] = members;
  const sha = anchor.headCommit.oid;
  const base = anchor.baseCommit.oid;
  const number = anchor.pullRequest.number;
  const calls: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '', 'http://127.0.0.1');
    calls.push(url.pathname);
    res.setHeader('Content-Type', 'application/json');
    const send = (value: unknown) => res.end(JSON.stringify(value));
    if (req.headers.authorization !== 'Bearer fixture-token') {
      res.statusCode = 401;
      return send({});
    }
    if (url.pathname === '/graphql' && req.method === 'POST') {
      if (options.queueError) {
        res.statusCode = 503;
        return send({});
      }
      return send({
        data: {
          repository: {
            mergeQueue: {
              entries: {
                pageInfo: { hasNextPage: false },
                nodes: members,
              },
            },
          },
        },
      });
    }
    if (
      url.pathname ===
      `/repos/${repository}/actions/workflows/build-ios.yml/runs`
    ) {
      const matching = runs.filter(
        (run) => run.head_sha === url.searchParams.get('head_sha'),
      );
      return send({ total_count: matching.length, workflow_runs: matching });
    }
    const jobMatch = /\/actions\/runs\/(\d+)\/attempts\/2\/jobs$/.exec(
      url.pathname,
    );
    const run = runs.find(({ id }) => id === Number(jobMatch?.[1]));
    if (run) {
      return send({
        total_count: 1,
        jobs: [
          {
            run_id: run.id,
            head_sha: run.head_sha,
            name: 'build-ios-verification',
            labels: [
              run.id === options.reusedRunId ? 'ubuntu-22.04' : 'macos-26',
            ],
            conclusion: options.skippedBuild ? 'skipped' : 'success',
            steps: options.skippedBuild
              ? []
              : [
                  {
                    name:
                      'Check out iOS source ' +
                      run.head_sha +
                      ' with workflow ' +
                      (options.workflowSha ??
                        (run.event === 'pull_request_target'
                          ? fixture.main
                          : run.head_sha)),
                    conclusion: 'success',
                  },
                  {
                    name: 'Prove the packaged WKWebView leaves startup',
                    conclusion: 'success',
                  },
                ],
          },
        ],
      });
    }
    res.statusCode = 404;
    return send({});
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Expected fixture server address');
  const scratch = makeOutputDir('station-ios-reuse-output-');
  const output = join(scratch, 'outputs');
  const api = `http://127.0.0.1:${address.port}`;
  try {
    const { stdout } = await exec(process.execPath, [script], {
      cwd: fixture.cwd,
      windowsHide: true,
      env: {
        ...process.env,
        GH_TOKEN: 'fixture-token',
        GITHUB_API_URL: api,
        GITHUB_GRAPHQL_URL: `${api}/graphql`,
        GITHUB_EVENT_NAME: 'merge_group',
        GITHUB_REPOSITORY: repository,
        GITHUB_REF: `refs/heads/gh-readonly-queue/main/pr-${number}-${base}`,
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_SHA: sha,
        MERGE_GROUP_BASE: base,
        GITHUB_OUTPUT: output,
      },
    });
    const [decision, ...evidence] = readFileSync(output, 'utf8')
      .trimEnd()
      .split('\n');
    return { stdout, decision, summary: evidence.join('\n'), calls };
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
}

describe('merge-queue iOS build reuse', () => {
  let fixture: Fixture;
  beforeAll(() => {
    fixture = createFixture();
  }, 60_000);

  function member(sha = fixture.queueHead) {
    return entry(7, fixture.head, fixture.main, sha);
  }

  it('reuses a verified PR head across a different squash commit and records both SHAs', async () => {
    const result = await decide(
      fixture,
      [member()],
      [priorRun(member().pullRequest)],
    );
    expect(result.decision).toBe('decision=reuse');
    expect(result.summary).toContain('/actions/runs/300');
    expect(result.summary).toContain(fixture.head);
    expect(result.summary).toContain(fixture.queueHead);
  });

  it.each([
    'native',
    'bundle',
    'node',
    'pnpm',
    'cargo',
    'classifier',
    'config/dependency-lifecycle-allowlist.json',
    '.gitattributes',
    'tsconfig.json',
    'tests/ios-runtime-smoke/fixture.txt',
  ])('builds when the checked-out tree differs in %s inputs', async (kind) => {
    const result = await decide(
      fixture,
      [member(fixture.changed[kind])],
      [priorRun(member().pullRequest)],
    );
    expect(result.decision).toBe('decision=build');
    expect(result.stdout).toContain('verified tree is not equivalent for iOS');
    expect(result.summary).toBe('');
  });

  it('builds when the candidate changes the workflow and Xcode selection', async () => {
    const result = await decide(
      fixture,
      [member(fixture.changed.xcode)],
      [priorRun(member().pullRequest)],
    );
    expect(result.decision).toBe('decision=build');
    expect(result.stdout).toContain('candidate workflow differs');
  });

  it('builds when the previous successful job reports a different workflow revision', async () => {
    const result = await decide(
      fixture,
      [member()],
      [priorRun(member().pullRequest)],
      {
        workflowSha: fixture.olderWorkflow,
      },
    );
    expect(result.decision).toBe('decision=build');
    expect(result.stdout).toContain('verified workflow differs');
  });

  it('builds when GitHub cannot provide queue membership', async () => {
    const result = await decide(
      fixture,
      [member()],
      [priorRun(member().pullRequest)],
      { queueError: true },
    );
    expect(result.decision).toBe('decision=build');
    expect(result.stdout).toContain('queue lookup returned HTTP 503');
  });

  it('requires a successful physical job in the latest eligible run attempt', async () => {
    const result = await decide(
      fixture,
      [member()],
      [priorRun(member().pullRequest)],
      { skippedBuild: true },
    );
    expect(result.decision).toBe('decision=build');
    expect(result.stdout).toContain('no successful iOS build');
    expect(result.calls).toContain(
      `/repos/${repository}/actions/runs/300/attempts/2/jobs`,
    );
  });

  it('skips a newer Linux reuse verdict and cites the latest physical build', async () => {
    const pr = member().pullRequest;
    const result = await decide(
      fixture,
      [member()],
      [priorRun(pr, 300), priorRun(pr, 301)],
      { reusedRunId: 301 },
    );
    expect(result.decision).toBe('decision=reuse');
    expect(result.summary).toContain('/actions/runs/300');
    expect(result.summary).not.toContain('/actions/runs/301');
  });

  it('ignores a candidate receipt file and successful jobs from untrusted events', async () => {
    const run = priorRun(member().pullRequest);
    run.event = 'pull_request';
    const result = await decide(
      fixture,
      [member(fixture.changed.fabricated)],
      [run],
    );
    expect(result.decision).toBe('decision=build');
    expect(result.stdout).toContain('no successful iOS build');
    expect(result.calls).not.toContain(
      `/repos/${repository}/actions/runs/300/attempts/2/jobs`,
    );
  });

  it.each([
    'fork head repository',
    'wrong PR association',
    'push on main',
    'merge group on another ref',
    'older than 72 hours',
  ])('does not query jobs for a run with %s', async (kind) => {
    const anchor = member();
    const run = priorRun(anchor.pullRequest);
    switch (kind) {
      case 'fork head repository':
        run.head_repository.full_name = 'fork/repo';
        break;
      case 'wrong PR association':
        run.pull_requests[0].number += 1;
        break;
      case 'push on main':
        run.event = 'push';
        run.head_branch = 'main';
        run.head_sha = anchor.headCommit.oid;
        break;
      case 'merge group on another ref':
        run.event = 'merge_group';
        run.head_branch = `gh-readonly-queue/main/pr-8-${anchor.baseCommit.oid}`;
        run.head_sha = anchor.headCommit.oid;
        break;
      case 'older than 72 hours':
        run.created_at = new Date(
          Date.now() - 73 * 60 * 60 * 1_000,
        ).toISOString();
        break;
    }
    const result = await decide(fixture, [anchor], [run]);
    expect(result.decision).toBe('decision=build');
    expect(result.stdout).toContain('no successful iOS build');
    expect(result.calls).not.toContain(
      `/repos/${repository}/actions/runs/300/attempts/2/jobs`,
    );
  });

  it('builds fresh for a fork even when a physical candidate build exists', async () => {
    const anchor = member();
    anchor.pullRequest.headRepository.nameWithOwner = 'fork/repo';
    const run = {
      ...priorRun(anchor.pullRequest),
      event: 'merge_group',
      head_branch: `gh-readonly-queue/main/pr-7-${anchor.baseCommit.oid}`,
      head_sha: anchor.headCommit.oid,
      pull_requests: [],
    };
    const result = await decide(fixture, [anchor], [run]);
    expect(result.decision).toBe('decision=build');
    expect(result.stdout).toContain('fork pull requests require a fresh build');
  });

  it('reuses the anchor build when the earlier PR only changes docs and has no macOS proof', async () => {
    const result = await decide(fixture, fixture.members, [
      priorRun(fixture.members[0].pullRequest),
    ]);
    expect(result.decision).toBe('decision=reuse');
    expect(result.summary).toContain('PR #8 used [run 300]');
  });

  it('builds when the earlier queue member changes iOS inputs absent from the anchor build', async () => {
    const members = fixture.membersWithIosPrefix;
    const result = await decide(fixture, members, [
      priorRun(members[0].pullRequest),
    ]);
    expect(result.decision).toBe('decision=build');
    expect(result.stdout).toContain('verified tree is not equivalent for iOS');
  });

  it('reuses an earlier member build if its tree matches the candidate and the anchor has no proof', async () => {
    const members = fixture.membersMatchingEarlierHead;
    const result = await decide(fixture, members, [
      priorRun(members[1].pullRequest),
    ]);
    expect(result.decision).toBe('decision=reuse');
    expect(result.summary).toContain('PR #7 used [run 300]');
  });

  it('reuses an exact candidate that previously completed a physical merge-group build', async () => {
    const [anchor] = fixture.members;
    const run = {
      ...priorRun(anchor.pullRequest),
      event: 'merge_group',
      head_branch: `gh-readonly-queue/main/pr-8-${anchor.baseCommit.oid}`,
      head_sha: anchor.headCommit.oid,
      pull_requests: [],
    };
    const result = await decide(fixture, fixture.members, [run]);
    expect(result.decision).toBe('decision=reuse');
    expect(result.summary).toContain('PR #8 used [run 300]');
  });
});
