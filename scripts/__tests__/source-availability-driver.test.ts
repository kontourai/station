import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';
import {
  createSourceLabelAdapter,
  runSourceAvailability,
} from '../source-availability-driver.mjs';

const sha = 'a'.repeat(40);
const before = 'b'.repeat(40);
const push = {
  repository: { full_name: 'kontourai/station' },
  ref: 'refs/heads/main',
  before,
  after: sha,
};
const fullPush = [
  sha,
  ...Array.from({ length: 255 }, (_, i) =>
    (i + 1).toString(16).padStart(40, '0'),
  ),
];

describe('source availability driver', () => {
  test('locks the workflow to exact protected-main source and the tested driver', () => {
    const workflow = readFileSync(
      '.github/workflows/source-availability.yml',
      'utf8',
    );
    expect(workflow).toContain('push:');
    expect(workflow).toContain('branches: [main]');
    expect(workflow).toContain('ref: $' + '{{ github.sha }}');
    expect(workflow).toContain('persist-credentials: false');
    expect(workflow).toContain('fetch-depth: 257');
    expect(workflow).toContain('node scripts/source-availability-driver.mjs');
    expect(workflow).not.toMatch(
      /pull_request|github-script|npm\s|self-hosted|actions\/cache|upload-artifact/,
    );
  });
  test('does no mutation for malformed facts', async () => {
    const api = {
      pullsForCommit: vi.fn(),
      getIssue: vi.fn(),
      addLabel: vi.fn(),
      removeLabel: vi.fn(),
    };
    await expect(
      runSourceAvailability(
        { repository: { full_name: 'evil/repo' } },
        { api, exec: vi.fn(), checkedOutSha: sha },
      ),
    ).resolves.toMatchObject({ kind: 'ignored' });
    expect(api.addLabel).not.toHaveBeenCalled();
  });
  test('repairs a higher-stage race in favor of the higher stage', async () => {
    const getIssue = vi
      .fn()
      .mockResolvedValueOnce({ labels: [] })
      .mockResolvedValueOnce({ labels: ['stage:source', 'stage:preview'] })
      .mockResolvedValueOnce({ labels: ['stage:preview'] });
    const api = { getIssue, addLabel: vi.fn(), removeLabel: vi.fn() };
    await expect(createSourceLabelAdapter(api).project(1)).resolves.toEqual({
      kind: 'higher-won',
    });
    expect(api.removeLabel).toHaveBeenCalledWith(1, 'stage:source');
  });
  test('recovers an ambiguous add by exact readback', async () => {
    const api = {
      getIssue: vi
        .fn()
        .mockResolvedValueOnce({ labels: [] })
        .mockResolvedValueOnce({ labels: ['stage:source'] }),
      addLabel: vi.fn().mockRejectedValue(new Error('response lost')),
      removeLabel: vi.fn(),
    };
    await expect(createSourceLabelAdapter(api).project(1)).resolves.toEqual({
      kind: 'source',
    });
  });
  test('counts one large merge as one main landing and excludes the prior tip', async () => {
    const exec = vi
      .fn()
      .mockReturnValue([sha, before, 'c'.repeat(40)].join('\n'));
    const api = { pullsForCommit: vi.fn().mockResolvedValue([]) };
    await expect(
      runSourceAvailability(push, { api, exec, checkedOutSha: sha }),
    ).resolves.toEqual({ kind: 'projected', outcomes: [] });
    expect(exec).toHaveBeenCalledWith(
      'git',
      ['rev-list', '--first-parent', '--max-count=257', sha],
      expect.anything(),
    );
    expect(api.pullsForCommit.mock.calls).toEqual([[sha]]);
  });

  test('accepts exactly 256 landings when the prior tip is present', async () => {
    const api = { pullsForCommit: vi.fn().mockResolvedValue([]) };
    const exec = vi.fn().mockReturnValue([...fullPush, before].join('\n'));
    await expect(
      runSourceAvailability(push, { api, exec, checkedOutSha: sha }),
    ).resolves.toEqual({ kind: 'projected', outcomes: [] });
    expect(api.pullsForCommit.mock.calls).toEqual(
      fullPush.map((commit) => [commit]),
    );
  });

  test.each([
    ['missing prior tip', [sha]],
    ['wrong tip', ['c'.repeat(40), sha, before]],
    ['invalid commit', [sha, 'bad', before]],
    ['over 256 landings', [...fullPush, 'c'.repeat(40), before]],
  ] as const)('refuses %s before looking up any pull', async (_, history) => {
    const api = { pullsForCommit: vi.fn() };
    const exec = vi.fn().mockReturnValue(history.join('\n'));
    await expect(
      runSourceAvailability(push, { api, exec, checkedOutSha: sha }),
    ).resolves.toEqual({ kind: 'unavailable' });
    expect(api.pullsForCommit).not.toHaveBeenCalled();
  });

  test('projects bounded authoritative facts deterministically', async () => {
    const api = {
      pullsForCommit: vi.fn().mockResolvedValue([
        {
          number: 7,
          merged_at: 'x',
          merge_commit_sha: sha,
          base: { ref: 'main', repo: { full_name: 'kontourai/station' } },
        },
      ]),
      closingIssuesForPull: vi.fn().mockResolvedValue([
        {
          number: 1,
          repository: { full_name: 'kontourai/station' },
        },
      ]),
      getIssue: vi
        .fn()
        .mockResolvedValueOnce({ labels: [] })
        .mockResolvedValueOnce({ labels: ['stage:source'] }),
      addLabel: vi.fn(),
      removeLabel: vi.fn(),
    };
    const exec = vi.fn().mockReturnValue([sha, before].join('\n'));
    await expect(
      runSourceAvailability(push, { api, exec, checkedOutSha: sha }),
    ).resolves.toMatchObject({ kind: 'projected' });
    expect(api.addLabel).toHaveBeenCalledWith(1, 'stage:source');
    expect(api.closingIssuesForPull).toHaveBeenCalledWith(7);
  });
  test('projects a multi-commit merge push whose commits each return their own pull object', async () => {
    // pullsForCommit yields a DISTINCT object per commit for the same pull;
    // deriving facts over the raw array left duplicates without
    // closingIssues and failed every merge-commit push.
    const mergeSha = sha;
    const previousLanding = 'c'.repeat(40);
    const pullFor = () => ({
      number: 7,
      merged_at: 'x',
      merge_commit_sha: mergeSha,
      base: { ref: 'main', repo: { full_name: 'kontourai/station' } },
    });
    const api = {
      pullsForCommit: vi.fn().mockImplementation(async () => [pullFor()]),
      closingIssuesForPull: vi
        .fn()
        .mockResolvedValue([
          { number: 1, repository: { full_name: 'kontourai/station' } },
        ]),
      getIssue: vi
        .fn()
        .mockResolvedValueOnce({ labels: [] })
        .mockResolvedValueOnce({ labels: ['stage:source'] }),
      addLabel: vi.fn(),
      removeLabel: vi.fn(),
    };
    const exec = vi
      .fn()
      .mockReturnValue([mergeSha, previousLanding, before].join('\n'));
    await expect(
      runSourceAvailability(push, { api, exec, checkedOutSha: mergeSha }),
    ).resolves.toMatchObject({ kind: 'projected' });
    expect(api.pullsForCommit.mock.calls).toEqual([
      [mergeSha],
      [previousLanding],
    ]);
    expect(api.closingIssuesForPull).toHaveBeenCalledTimes(1);
  });

  test('makes label conflicts and failed readback fail the run', async () => {
    const api = {
      pullsForCommit: vi.fn().mockResolvedValue([
        {
          number: 7,
          merged_at: 'x',
          merge_commit_sha: sha,
          base: { ref: 'main', repo: { full_name: 'kontourai/station' } },
        },
      ]),
      closingIssuesForPull: vi.fn().mockResolvedValue([
        {
          number: 1,
          repository: { full_name: 'kontourai/station' },
        },
      ]),
      getIssue: vi
        .fn()
        .mockResolvedValueOnce({ labels: [] })
        .mockResolvedValueOnce({
          labels: ['stage:source', 'stage:preview', 'stage:stable'],
        })
        .mockResolvedValueOnce({
          labels: ['stage:preview', 'stage:stable'],
        }),
      addLabel: vi.fn(),
      removeLabel: vi.fn(),
    };
    const exec = vi.fn().mockReturnValue([sha, before].join('\n'));
    await expect(
      runSourceAvailability(push, { api, exec, checkedOutSha: sha }),
    ).resolves.toMatchObject({ kind: 'unavailable' });
    expect(api.removeLabel).toHaveBeenCalledWith(1, 'stage:source');
  });
});
