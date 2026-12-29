import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { jobIsIn } from '../main-landing-base.mjs';
import { readMainEvidence } from '../main-landing-evidence.mjs';

const REPOSITORY = 'kontourai/station';
const full = { full_name: REPOSITORY };
const sha = (number: number) => number.toString(16).padStart(40, '0');
const root = resolve(import.meta.dirname, '../..');

type Row = {
  /** State of the push run, or null when the commit never got one. */
  state?: string | null;
  /** Conclusion of the job that answers. */
  job?: string | null;
  /** Conclusions of the provisional marker; one skipped by default. */
  marker?: string[];
};
type Commit = {
  ci?: Row;
  windows?: Row;
  ios?: Row & { excluded?: boolean };
  queue?: boolean;
  /** Only generated documentation changed. */
  record?: boolean;
  lost?: 'ci.yml' | 'windows-pr-verification.yml';
};
const WORKFLOWS = {
  'ci.yml': { key: 'ci', job: 'Main landing verdict', id: 1000 },
  'windows-pr-verification.yml': {
    key: 'windows',
    job: 'Windows landing verdict',
    id: 2000,
  },
  'build-ios.yml': { key: 'ios', job: 'build-ios-verification', id: 3000 },
} as const;
const record: Commit = {
  record: true,
  ci: { state: null },
  windows: { state: null },
  ios: { state: null },
};

/** Commits newest first; the oldest one is `sha(1)`. */
function evidence(commits: Commit[]) {
  const numberOf = (commit: string) => Number.parseInt(commit, 16);
  const at = (number: number) => commits[commits.length - number] ?? {};
  const bound = (id: number, commit: string) => ({
    run_id: id,
    run_attempt: 1,
    head_sha: commit,
    status: 'completed',
  });
  const request = async (path: string): Promise<unknown> => {
    const url = new URL(`https://api.invalid/${path}`);
    const listing = /workflows\/([a-z-]+\.yml)\/runs/.exec(url.pathname);
    if (listing) {
      const workflow = WORKFLOWS[listing[1] as keyof typeof WORKFLOWS];
      const commit = String(url.searchParams.get('head_sha'));
      const number = numberOf(commit);
      const base = {
        head_sha: commit,
        run_attempt: 1,
        path: `.github/workflows/${listing[1]}`,
        repository: full,
        head_repository: full,
        created_at: '2026-12-28T00:00:00Z',
      };
      if (url.searchParams.get('event') === 'merge_group') {
        const runs = at(number).queue
          ? [
              {
                ...base,
                id: 9000 + number,
                event: 'merge_group',
                status: 'completed',
                conclusion: 'success',
                head_branch: `gh-readonly-queue/main/pr-7-${sha(number - 1)}`,
              },
            ]
          : [];
        return { total_count: runs.length, workflow_runs: runs };
      }
      const state = at(number)[workflow.key]?.state;
      if (state === null) return { total_count: 0, workflow_runs: [] };
      return {
        total_count: 1,
        workflow_runs: [
          {
            ...base,
            id: workflow.id + number,
            event: 'push',
            head_branch: 'main',
            status: state === 'running' ? 'in_progress' : 'completed',
            conclusion: state === 'running' ? null : (state ?? 'success'),
          },
        ],
      };
    }
    const jobs = /runs\/(\d+)\/attempts\/1\/jobs/.exec(url.pathname);
    if (jobs) {
      const id = Number(jobs[1]);
      const number = id % 1000;
      const own = bound(id, sha(number));
      if (id >= 9000) {
        const rows = ['fast-checks', 'Merge-queue regression'].map((name) => ({
          ...own,
          name,
          conclusion: 'success',
          steps: [
            { name: 'Mark fast-checks provisional', conclusion: 'skipped' },
          ],
        }));
        return { total_count: rows.length, jobs: rows };
      }
      const workflow = Object.values(WORKFLOWS).find(
        (entry) => entry.id === id - number,
      );
      if (!workflow) throw new Error(path);
      const row = at(number)[workflow.key] ?? {};
      const excluded = workflow.key === 'ios' && at(number).ios?.excluded;
      const rows = [
        {
          ...own,
          name: workflow.job,
          conclusion: excluded ? 'skipped' : (row.job ?? 'success'),
          steps: (row.marker ?? ['skipped']).map((conclusion) => ({
            name: 'Mark the landing verdict provisional',
            conclusion,
          })),
        },
        {
          ...own,
          name: 'classify',
          conclusion: 'success',
          steps: [
            {
              name: 'Confirm no native iOS inputs',
              conclusion: excluded ? 'success' : 'skipped',
            },
          ],
        },
      ].filter((entry) => row.job !== null || entry.name !== workflow.job);
      return { total_count: rows.length, jobs: rows };
    }
    if (url.pathname.endsWith('/pulls')) return [];
    throw new Error(`unexpected ${path}`);
  };
  return readMainEvidence({
    sha: sha(commits.length),
    repository: REPOSITORY,
    request,
    parentOf: (commit: string) => {
      if (numberOf(commit) === 0) throw new Error('no parent');
      return sha(numberOf(commit) - 1);
    },
    fileAt: (commit: string, path: string) => {
      const name = path.slice(path.lastIndexOf('/') + 1);
      const { job } = WORKFLOWS[name as keyof typeof WORKFLOWS];
      const has = at(numberOf(commit)).lost !== name;
      return has ? `jobs:\n  verdict:\n    name: ${job}\n` : 'jobs:\n';
    },
    // Every fixture commit comes after the verdicts were added.
    everHad: () => true,
    needsChecks: (before: string, after: string) => {
      for (let n = numberOf(before) + 1; n <= numberOf(after); n += 1)
        if (!at(n).record) return true;
      return false;
    },
  });
}

describe('is exactly this commit of main proven', () => {
  it('needs both verdicts and the iOS build', async () => {
    expect(await evidence([{}])).toMatchObject({
      sha: sha(1),
      ready: true,
      provisional: false,
    });
  });

  it.each<[string, Commit]>([
    ['main is red', { ci: { state: 'failure' } }],
    ['the main run was replaced', { ci: { state: 'cancelled' } }],
    ['the main run still goes on', { ci: { state: 'running' } }],
    ['main has no run', { ci: { state: null } }],
    ['the run holds no verdict', { ci: { job: null } }],
    ['the verdict was skipped', { ci: { job: 'skipped' } }],
    ['Windows is red', { windows: { state: 'failure' } }],
    ['Windows still goes on', { windows: { state: 'running' } }],
    ['Windows has no run', { windows: { state: null } }],
    ['the iOS build is red', { ios: { state: 'failure' } }],
    ['the iOS build was replaced', { ios: { state: 'cancelled' } }],
    ['iOS has no run', { ios: { state: null } }],
    ['the iOS run neither built nor excluded', { ios: { job: 'skipped' } }],
  ])('is not ready when %s, whatever is green below it', async (_n, top) => {
    expect((await evidence([top, {}, {}])).ready).toBe(false);
  });

  it('looks past a record commit without a run, but not past a red one', async () => {
    expect((await evidence([record, record, {}])).ready).toBe(true);
    expect(
      (await evidence([{ ...record, ci: { state: 'failure' } }, {}])).ready,
    ).toBe(false);
    // A record on top does not hide an unproven landing below it.
    expect(
      (await evidence([record, { ci: { state: 'failure' } }, {}])).ready,
    ).toBe(false);
  });

  it('accepts an excluded iOS build only down to a proven one', async () => {
    const excluded = { ios: { excluded: true } };
    expect((await evidence([excluded, excluded, {}])).ready).toBe(true);
    expect((await evidence([{ ...excluded, queue: true }])).ready).toBe(true);
    expect(
      (await evidence([excluded, { ios: { state: 'cancelled' } }, {}])).ready,
    ).toBe(false);
  });

  it('says when the plan deferred tests', async () => {
    expect(await evidence([{ ci: { marker: ['success'] } }])).toMatchObject({
      ready: true,
      provisional: true,
    });
  });

  it.each<[string, string[]]>([
    ['is missing', []],
    ['is there twice', ['skipped', 'skipped']],
    ['is there twice and disagrees', ['success', 'skipped']],
    ['was cancelled', ['cancelled']],
    ['failed', ['failure']],
  ])('is not ready when the mark for deferred tests %s', async (_n, marker) => {
    const result = await evidence([{ ci: { marker } }]);
    expect(result).toMatchObject({ ready: false, provisional: false });
    expect(result.reasons[0]).toContain('does not say');
  });

  it.each(['ci.yml', 'windows-pr-verification.yml'] as const)(
    'never takes a commit that lost the verdict in %s for an old one',
    async (lost) => {
      await expect(evidence([{ lost, queue: true }, {}])).rejects.toThrow(
        `in ${lost}`,
      );
      // Not at the top either: the walk below a record commit stops there.
      await expect(
        evidence([record, { lost, queue: true }, {}]),
      ).rejects.toThrow('lost the job');
    },
  );
});

describe('the command', () => {
  const makeTempDir = trackTempDirs();

  it('writes ready=false when nothing can be read', () => {
    const output = join(makeTempDir('station-landing-evidence-'), 'output');
    writeFileSync(output, '');
    const result = spawnSync(
      process.execPath,
      [join(root, 'scripts/main-landing-evidence.mjs'), '--sha=nonsense'],
      {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: output },
      },
    );
    expect(result.status).toBe(1);
    expect(readFileSync(output, 'utf8')).toMatch(
      /^ready=false\nprovisional=false\nreason=unreadable: [^\n]+\n$/,
    );
  });

  // The reader finds these by name, so a rename would silently end them.
  it.each([
    ['ci.yml', 'Main landing verdict', 'Mark the landing verdict provisional'],
    ['windows-pr-verification.yml', 'Windows landing verdict', ''],
    ['build-ios.yml', 'build-ios-verification', 'Confirm no native iOS inputs'],
  ])('finds its names in %s', (file, job, step) => {
    const text = readFileSync(join(root, '.github/workflows', file), 'utf8');
    expect(jobIsIn(text, job)).toBe(true);
    if (step) expect(text).toContain(`- name: ${step}\n`);
  });
});
