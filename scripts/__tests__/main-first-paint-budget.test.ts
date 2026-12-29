import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FIRST_PAINT_MERGE_ALLOWANCE_BYTES,
  FIRST_PAINT_TOTAL_LIMIT_BYTES,
} from '../lib/ui-first-paint-measurement.mjs';
import {
  judgeMainFirstPaint,
  LANDING_ALLOWANCE_BYTES,
  landingOf,
  TOTAL_LIMIT_BYTES,
} from '../main-first-paint-budget.mjs';

const report = (encodedBytes: number, requests = 0, total = 700_000) => ({
  result: {
    delta: { encodedBytes, requests },
    candidate: { encodedBytes: total },
  },
});
const landing = (name: string, approved = false) => ({
  sha: name.repeat(40),
  head: name.repeat(40),
  approved,
});
const judge = (
  measured: ReturnType<typeof report>,
  landings: Array<ReturnType<typeof landing>>,
  reports: Record<string, unknown> = {},
) =>
  judgeMainFirstPaint({
    report: measured,
    landings,
    reportOf: (head: string) => reports[head[0]],
  }).ok;

describe('growth of the cold Home start over a range of landings', () => {
  it('uses the limits every pull request is measured against', () => {
    expect(LANDING_ALLOWANCE_BYTES).toBe(FIRST_PAINT_MERGE_ALLOWANCE_BYTES);
    expect(TOTAL_LIMIT_BYTES).toBe(FIRST_PAINT_TOTAL_LIMIT_BYTES);
  });

  it('gives each landing its allowance and not one byte more', () => {
    const two = [landing('a'), landing('b')];
    expect(judge(report(2048), two)).toBe(true);
    expect(judge(report(2049), two)).toBe(false);
    expect(judge(report(1025), [landing('a')])).toBe(false);
    // A plain push, such as a record commit, brings no allowance.
    expect(judge(report(1), [])).toBe(false);
  });

  it('allows approved growth only up to what that head measured', () => {
    const landings = [landing('a', true), landing('b')];
    const reports = { a: report(5000, 2) };
    expect(judge(report(6024, 2), landings, reports)).toBe(true);
    expect(judge(report(6025, 2), landings, reports)).toBe(false);
    expect(judge(report(6024, 3), landings, reports)).toBe(false);
    expect(judge(report(6024, 2), [landing('a'), landing('b')])).toBe(false);
  });

  it('never allows a request that no approved head added', () => {
    expect(judge(report(0, 1), [landing('a')])).toBe(false);
    expect(judge(report(-500, 0), [landing('a')])).toBe(true);
  });

  it('holds the total limit unless a head in the range was approved', () => {
    const over = report(500, 0, TOTAL_LIMIT_BYTES + 1);
    expect(judge(over, [landing('a')])).toBe(false);
    expect(judge(over, [landing('a', true)], { a: report(2000) })).toBe(true);
  });

  it('judges nothing from a malformed report', () => {
    expect(() => judge({ result: {} } as never, [landing('a')])).toThrow(
      'malformed',
    );
    expect(() => judge(report(9000), [landing('a', true)], {})).toThrow(
      'malformed',
    );
  });
});

describe('the landed pull request and its approval', () => {
  const sha = 'd'.repeat(40);
  const head = 'e'.repeat(40);
  const approvers = new Set(['owner']);
  const routes = (changes: Record<string, unknown> = {}) => {
    const base: Record<string, unknown> = {
      [`commits/${sha}/pulls`]: [
        {
          number: 7,
          merge_commit_sha: sha,
          merged_at: '2026-12-28T00:00:00Z',
          head: { sha: head },
          labels: [{ name: 'first-paint-approved' }],
        },
      ],
      'issues/7/events': [
        {
          event: 'labeled',
          label: { name: 'first-paint-approved' },
          actor: { login: 'owner' },
        },
      ],
      'pulls/7/reviews': [],
      'issues/7/comments': [
        { user: { login: 'owner' }, body: `first-paint-approved ${head}` },
      ],
      ...changes,
    };
    return async (path: string) => {
      const key = path.replace('repos/o/r/', '').replace(/\?.*$/, '');
      if (!(key in base)) throw new Error(`unexpected ${path}`);
      return base[key];
    };
  };
  const read = (changes?: Record<string, unknown>) =>
    landingOf({ sha, repository: 'o/r', request: routes(changes), approvers });

  it('accepts an approval that names exactly the landed head', async () => {
    expect(await read()).toEqual({ sha, head, approved: true });
  });

  it.each([
    [
      'an earlier head',
      {
        'issues/7/comments': [
          {
            user: { login: 'owner' },
            body: `first-paint-approved ${'f'.repeat(40)}`,
          },
        ],
      },
    ],
    [
      'somebody else',
      {
        'issues/7/comments': [
          { user: { login: 'guest' }, body: `first-paint-approved ${head}` },
        ],
      },
    ],
    ['nobody', { 'issues/7/comments': [] }],
  ])('refuses an approval of %s', async (_name, changes) => {
    expect((await read(changes))?.approved).toBe(false);
  });

  it('knows a push without a pull request, and refuses two', async () => {
    const key = `commits/${sha}/pulls`;
    expect(await read({ [key]: [] })).toBeNull();
    const [pull] = (await routes()(`repos/o/r/${key}`)) as unknown[];
    await expect(read({ [key]: [pull, pull] })).rejects.toThrow('ambiguous');
  });
});

it('says that an unreadable range is no finding about the start size', () => {
  const result = spawnSync(
    process.execPath,
    [resolve(import.meta.dirname, '../main-first-paint-budget.mjs')],
    {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', GITHUB_SHA: 'a'.repeat(40) },
    },
  );
  expect(result.status).toBe(2);
  expect(result.stderr).toContain('no finding about it');
});
