import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  findLandingBase,
  MAX_UNPROVEN_LANDINGS,
} from '../main-landing-base.mjs';

const REPOSITORY = 'kontourai/station';
const WORKFLOW = 'ci.yml';
const JOB = 'Main landing verdict';
const WITH_VERDICT = `jobs:\n  main-landing-verdict:\n    name: ${JOB}\n`;
const WITHOUT_VERDICT = 'jobs:\n  fast-checks:\n    name: fast-checks\n';
const sha = (number: number) => number.toString(16).padStart(40, '0');

type Landing = {
  /** Whether the commit's own workflow has the verdict job. */
  verdictJob?: boolean;
  run?: Record<string, unknown> | null;
  job?: Record<string, unknown> | null;
  jobs?: Array<Record<string, unknown>>;
  queue?: boolean;
  queueBase?: string;
};

/**
 * Main as a line of landings, newest first. Landing `index` is commit
 * `sha(count - index)`, and the pushed commit sits on top of them.
 */
function main(landings: Landing[]) {
  const pushed = sha(landings.length + 1);
  const seen: string[] = [];
  const landingOf = (commit: string) =>
    landings[landings.length - Number.parseInt(commit, 16)];
  const request = async (path: string): Promise<unknown> => {
    seen.push(path);
    const query = new URL(`https://api.invalid/${path}`);
    const commit = query.searchParams.get('head_sha');
    if (commit) {
      const id = Number.parseInt(commit, 16);
      const landing = landingOf(commit);
      const identity = {
        head_sha: commit,
        path: `.github/workflows/${WORKFLOW}`,
        status: 'completed',
        conclusion: 'success',
        run_attempt: 1,
        created_at: '2026-12-28T00:00:00Z',
        repository: { full_name: REPOSITORY },
        head_repository: { full_name: REPOSITORY },
      };
      if (query.searchParams.get('event') === 'push') {
        const runs =
          landing.run === null
            ? []
            : [
                {
                  ...identity,
                  id,
                  event: 'push',
                  head_branch: 'main',
                  ...landing.run,
                },
              ];
        return { total_count: runs.length, workflow_runs: runs };
      }
      const runs = landing.queue
        ? [
            {
              ...identity,
              id: id + 1000,
              event: 'merge_group',
              head_branch: `gh-readonly-queue/main/pr-7-${landing.queueBase ?? sha(id - 1)}`,
            },
          ]
        : [];
      return { total_count: runs.length, workflow_runs: runs };
    }
    const match = /runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(path);
    if (!match) throw new Error(`unexpected request ${path}`);
    const id = Number(match[1]);
    const bound = {
      run_id: id,
      run_attempt: Number(match[2]),
      status: 'completed',
      conclusion: 'success',
    };
    if (id > 1000) {
      const jobs = ['fast-checks', 'Merge-queue regression'].map((name) => ({
        ...bound,
        name,
        head_sha: sha(id - 1000),
        steps: [
          { name: 'Mark fast-checks provisional', conclusion: 'skipped' },
        ],
      }));
      return { total_count: jobs.length, jobs };
    }
    const landing = landingOf(sha(id));
    const verdict = { ...bound, name: JOB, head_sha: sha(id), ...landing.job };
    const jobs = landing.jobs ?? (landing.job === null ? [] : [verdict]);
    return { total_count: jobs.length, jobs };
  };
  return {
    seen,
    options: {
      sha: pushed,
      repository: REPOSITORY,
      workflow: WORKFLOW,
      job: JOB,
      request,
      parentOf: (commit: string) => {
        const parent = Number.parseInt(commit, 16) - 1;
        if (parent < 0) throw new Error('no parent');
        return sha(parent);
      },
      fileAt: (commit: string) =>
        landingOf(commit)?.verdictJob === false
          ? WITHOUT_VERDICT
          : WITH_VERDICT,
      // As in git: whether the commit or anything below it had the job.
      everHad: (commit: string) =>
        landings
          .slice(landings.length - Number.parseInt(commit, 16))
          .some(({ verdictJob }) => verdictJob !== false),
    },
  };
}

describe('where the unchecked part of main starts', () => {
  it('is the commit below the push when that landing was green', async () => {
    const { options, seen } = main([{}, {}]);
    expect((await findLandingBase(options)).base).toBe(sha(2));
    expect(seen).toHaveLength(2);
  });

  it.each<[string, Landing]>([
    ['was red', { run: { conclusion: 'failure' } }],
    ['was replaced before it ran', { run: { conclusion: 'cancelled' } }],
    ['is still running', { run: { status: 'in_progress', conclusion: null } }],
    ['never got a run', { run: null }],
    ['has no verdict job', { job: null }],
    ['has a red verdict', { job: { conclusion: 'failure' } }],
    ['has a skipped verdict', { job: { conclusion: 'skipped' } }],
    [
      'has a green verdict in a cancelled run',
      { run: { conclusion: 'cancelled' }, job: { conclusion: 'success' } },
    ],
    [
      'has a green verdict in a failed run',
      { run: { conclusion: 'failure' }, job: { conclusion: 'success' } },
    ],
    ['has a verdict of another commit', { job: { head_sha: sha(99) } }],
    [
      'has a verdict of an older attempt',
      { run: { run_attempt: 2 }, job: { run_attempt: 1 } },
    ],
    ['is proven only by the queue', { run: null, queue: true }],
  ])('keeps a landing in the range that %s', async (_name, landing) => {
    const { options } = main([landing, landing, {}]);
    expect((await findLandingBase(options)).base).toBe(sha(1));
  });

  it('refuses two verdict jobs instead of picking one', async () => {
    const verdict = {
      name: JOB,
      run_id: 2,
      run_attempt: 1,
      head_sha: sha(2),
      status: 'completed',
      conclusion: 'success',
    };
    const { options } = main([{ jobs: [verdict, verdict] }, {}]);
    expect((await findLandingBase(options)).base).toBe(sha(1));
  });

  it('starts from the queue proof of the last commit without the verdict job', async () => {
    const { options } = main([
      { run: { conclusion: 'failure' } },
      { verdictJob: false, queue: true },
      { verdictJob: false, queue: true },
    ]);
    const { base, reason } = await findLandingBase(options);
    expect(base).toBe(sha(2));
    expect(reason).toContain('merge-group-run');
  });

  it.each<[string, Landing]>([
    // Nightly pushes its record commits past the queue.
    ['no queue run', { verdictJob: false }],
    [
      'a queue run on another base',
      { verdictJob: false, queue: true, queueBase: sha(77) },
    ],
  ])('keeps an older commit in the range that has %s', async (_n, landing) => {
    const { options } = main([
      landing,
      { verdictJob: false, queue: true },
      { verdictJob: false, queue: true },
    ]);
    expect((await findLandingBase(options)).base).toBe(sha(2));
  });

  it('blocks on a commit that lost the job, even with a queue proof', async () => {
    const { options } = main([
      { run: { conclusion: 'failure' } },
      { verdictJob: false, queue: true },
      {},
    ]);
    await expect(findLandingBase(options)).rejects.toThrow('lost the job');
  });

  it('blocks when the queue proof of an older commit cannot be read', async () => {
    const { options } = main([
      { verdictJob: false },
      { verdictJob: false, queue: true },
    ]);
    const request = async (path: string) =>
      path.includes(sha(2)) ? { message: 'nope' } : options.request(path);
    await expect(findLandingBase({ ...options, request })).rejects.toThrow(
      'malformed-run-listing',
    );
  });

  it('blocks when nothing within the bound is proven', async () => {
    const red = { run: { conclusion: 'failure' } };
    const { options } = main([
      ...Array.from({ length: MAX_UNPROVEN_LANDINGS }, () => red),
      {},
    ]);
    await expect(findLandingBase(options)).rejects.toThrow(
      `none of the ${MAX_UNPROVEN_LANDINGS} landings`,
    );
  });

  it.each<[string, (path: string) => unknown]>([
    ['malformed', () => ({ message: 'nope' })],
    ['truncated', () => ({ total_count: 101, workflow_runs: [], jobs: [] })],
    ['foreign', () => ({ total_count: 1, workflow_runs: [{ event: 'push' }] })],
    [
      'refused',
      () => {
        throw new Error('GitHub responded 403');
      },
    ],
  ])('blocks on a %s answer', async (_name, answer) => {
    const { options } = main([{}, {}]);
    await expect(
      findLandingBase({ ...options, request: async (path) => answer(path) }),
    ).rejects.toThrow();
  });

  it('blocks when git does not have a commit or its workflow', async () => {
    const { options } = main([{}, {}]);
    const missing = () => {
      throw new Error('git show exited 128');
    };
    await expect(
      findLandingBase({ ...options, parentOf: missing }),
    ).rejects.toThrow('128');
    await expect(
      findLandingBase({ ...options, fileAt: missing }),
    ).rejects.toThrow('128');
  });
});

describe('the workflow step', () => {
  const makeTempDir = trackTempDirs();
  const script = resolve(import.meta.dirname, '../main-landing-base.mjs');

  function run(env: Record<string, string>) {
    const root = makeTempDir('station-landing-base-');
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Fixture',
          GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
          GIT_COMMITTER_NAME: 'Fixture',
          GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
        },
      }).trim();
    git('init', '-q', '-b', 'main');
    const file = join(root, '.github/workflows', WORKFLOW);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, WITH_VERDICT);
    for (const name of ['one', 'two', 'three']) {
      writeFileSync(join(root, name), name);
      git('add', '.');
      git('commit', '-q', '-m', name);
    }
    const output = join(root, 'output');
    writeFileSync(output, '');
    const result = spawnSync(
      process.execPath,
      [script, `--workflow=${WORKFLOW}`, `--job=${JOB}`],
      {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        env: {
          PATH: process.env.PATH ?? '',
          GITHUB_EVENT_NAME: 'push',
          GITHUB_REF: 'refs/heads/main',
          GITHUB_SHA: git('rev-parse', 'HEAD'),
          GITHUB_REPOSITORY: REPOSITORY,
          // Nothing listens there, so every lookup fails.
          GITHUB_API_URL: 'http://127.0.0.1:9',
          GITHUB_OUTPUT: output,
          GH_TOKEN: 'fixture',
          ...env,
        },
      },
    );
    return { result, output: readFileSync(output, 'utf8') };
  }

  it('reads from the history whether a workflow ever had the job', () => {
    const root = makeTempDir('station-landing-history-');
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Fixture',
          GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
          GIT_COMMITTER_NAME: 'Fixture',
          GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
        },
      }).trim();
    git('init', '-q', '-b', 'main');
    const commits = ['old', `name: ${JOB}`, 'lost again'].map((text) => {
      writeFileSync(join(root, WORKFLOW), `${text}\n`);
      git('add', '.');
      git('commit', '-q', '-m', text);
      return git('rev-parse', 'HEAD');
    });
    const ask = (cwd: string, commit: string) =>
      spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { everHad } from ${JSON.stringify(pathToFileURL(script).href)}; console.log(everHad(...process.argv.slice(1)))`,
          commit,
          WORKFLOW,
          `name: ${JOB}`,
        ],
        { cwd, encoding: 'utf8', windowsHide: true },
      );
    expect(commits.map((commit) => ask(root, commit).stdout.trim())).toEqual([
      'false',
      'true',
      'true',
    ]);
    // A cut history could hide the commit that had it.
    const shallow = join(root, 'shallow');
    git('clone', '-q', '--depth=1', pathToFileURL(root).href, shallow);
    expect(ask(shallow, commits[2]).stderr).toContain('no complete history');
  });

  it.each([
    ['GitHub cannot be read', {}],
    ['the event is no push to main', { GITHUB_EVENT_NAME: 'schedule' }],
    ['the pushed commit is unknown', { GITHUB_SHA: 'f'.repeat(40) }],
  ])('fails and names no base when %s', (_name, env) => {
    const { result, output } = run(env);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      '::error::Cannot tell which part of main is unchecked',
    );
    expect(output).toBe('');
  });
});
