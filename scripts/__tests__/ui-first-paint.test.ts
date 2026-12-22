import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  commentApprovedHead,
  firstPaintApprovalSource,
  firstPaintLabelApproved,
  readFirstPaintApproval,
} from '../lib/ui-first-paint-approval.mjs';
import {
  compareFirstPaint,
  FIRST_PAINT_MERGE_ALLOWANCE_BYTES,
  FIRST_PAINT_TOTAL_LIMIT_BYTES,
  type FirstPaintRequest,
  type FirstPaintSample,
  summarizeFirstPaintRequests,
} from '../lib/ui-first-paint-measurement.mjs';

const origin = 'http://127.0.0.1:43123';
const beforePaint = (
  pathname: string,
  type: string,
  overrides: Partial<FirstPaintRequest> = {},
): FirstPaintRequest => ({
  url: origin + pathname,
  type,
  startedMs: 90,
  response: {
    status: 200,
    mimeType: 'text/javascript',
    headers: { 'Content-Length': '145', 'content-encoding': 'br' },
  },
  ...overrides,
});

describe('cold Home request accounting', () => {
  it('charges full encoded bodies for preloads, prefetches, and duplicate network requests before the marker', () => {
    const result = summarizeFirstPaintRequests(
      [
        beforePaint('/entry.js', 'Script'),
        beforePaint('/favicon.png', 'Image', {
          response: undefined,
          failure: 'net::ERR_ABORTED',
        }),
        beforePaint('/preload.mjs?rev=2', 'Script'),
        beforePaint('/prefetch.js', 'Prefetch'),
        beforePaint('/prefetch.js', 'Other', { failure: 'net::ERR_ABORTED' }),
        beforePaint('/extensionless', 'Other'),
        beforePaint('/at-paint.js', 'Script', { startedMs: 100 }),
        beforePaint('/later.js', 'Script', {
          startedMs: 101,
          response: undefined,
        }),
        beforePaint('/theme.css', 'Stylesheet', {
          response: {
            status: 200,
            mimeType: 'text/css',
            headers: { 'content-length': 27 },
          },
        }),
      ],
      origin,
      100,
      30,
    );
    expect(result.requests).toBe(5);
    expect(result.encodedBytes).toBe(725);
    expect(result.assets.map(({ path }) => path)).toEqual([
      '/entry.js',
      '/preload.mjs?rev=2',
      '/prefetch.js',
      '/prefetch.js',
      '/extensionless',
    ]);
  });

  it.each([
    { response: undefined },
    {
      response: {
        status: 200,
        mimeType: 'text/javascript',
        headers: { 'content-length': '14.5' },
      },
    },
    {
      response: {
        status: 304,
        mimeType: 'text/javascript',
        headers: { 'content-length': '145' },
      },
    },
    { response: undefined, failure: 'net::ERR_ABORTED' },
  ])('refuses an unmeasurable early JavaScript response (%j)', (overrides) => {
    expect(() =>
      summarizeFirstPaintRequests(
        [
          beforePaint('/entry.js', 'Script'),
          beforePaint('/prefetch.js', 'Prefetch', overrides),
        ],
        origin,
        100,
        30,
      ),
    ).toThrow(/Incomplete pre-paint JavaScript response: \/prefetch\.js/);
  });

  it('refuses an external pre-paint script outside the fixture', () => {
    expect(() =>
      summarizeFirstPaintRequests(
        [
          beforePaint('/entry.js', 'Script', {
            url: 'https://example.test/entry.js',
          }),
        ],
        origin,
        100,
        30,
      ),
    ).toThrow(/External request before Home paint/);
  });
});

describe('cold Home comparison', () => {
  const sample = (...assets: [string, number][]): FirstPaintSample => ({
    requests: assets.length,
    encodedBytes: assets.reduce((sum, [, bytes]) => sum + bytes, 0),
    assets: assets.map(([path, encodedBytes]) => ({
      path,
      encodedBytes,
      encoding: 'br',
    })),
    composerPaintMs: 10,
  });
  const sizeOf = ({
    path,
    encodedBytes,
  }: FirstPaintSample['assets'][number]) => ({
    identity: path.replace(/-[a-f0-9]{8}\.js$/, '.js'),
    normalizedBytes: encodedBytes,
  });
  const summarize = (base: FirstPaintSample[], candidate: FirstPaintSample[]) =>
    compareFirstPaint(
      base.map((item, index) => ({ base: item, candidate: candidate[index] })),
      sizeOf,
      sizeOf,
    );

  it('excludes a 3-to-6 start swing seen on identical hosted builds', () => {
    const samples = (starts: number) =>
      Array.from({ length: 7 }, (_, index) =>
        index < starts
          ? sample(['/entry.js', 100], ['/outboundQueueLease.js', 588])
          : sample(['/entry.js', 100]),
      );
    const result = summarize(samples(3), samples(6));
    expect(result.delta).toEqual({ requests: 0, encodedBytes: 0 });
    expect(result.ok).toBe(true);
    expect(result.ambiguousAssets).toEqual([
      {
        identity: '/outboundQueueLease.js',
        occurrence: 1,
        baseStarts: 3,
        candidateStarts: 6,
      },
    ]);
  });

  it.each([2, 5])(
    'reports a candidate-only ambiguous asset at %i starts and excludes its cost',
    (starts) => {
      const result = summarize(
        Array(7).fill(sample(['/entry-12345678.js', 100])),
        Array.from({ length: 7 }, (_, index) =>
          index < starts
            ? sample(['/entry-abcdefab.js', 100], ['/boundary.js', 20])
            : sample(['/entry-abcdefab.js', 100]),
        ),
      );
      expect(result.ok).toBe(true);
      expect(result.delta).toEqual({ requests: 0, encodedBytes: 0 });
      expect(result.ambiguousAssets).toEqual([
        {
          identity: '/boundary.js',
          occurrence: 1,
          baseStarts: 0,
          candidateStarts: starts,
        },
      ]);
    },
  );

  it.each([
    [0, 7, 1],
    [1, 6, 1],
    [6, 1, -1],
  ])(
    'charges a clear %i-to-%i change in early starts',
    (baseStarts, candidateStarts, delta) => {
      const samples = (starts: number) =>
        Array.from({ length: 7 }, (_, index) =>
          index < starts
            ? sample(['/entry.js', 100], ['/early.js', 20])
            : sample(['/entry.js', 100]),
        );
      const result = summarize(samples(baseStarts), samples(candidateStarts));
      expect(result.ok).toBe(delta <= 0);
      expect(result.delta).toEqual({
        requests: delta,
        encodedBytes: 20 * delta,
      });
      expect(result.ambiguousAssets).toEqual([]);
      expect(result.assets).toEqual([
        {
          identity: '/early.js',
          occurrence: 1,
          baseStarts,
          candidateStarts,
          baseBytes: delta === -1 ? 20 : 0,
          candidateBytes: delta === 1 ? 20 : 0,
        },
      ]);
    },
  );

  it('charges a repeat request independently when it starts early in six samples', () => {
    const base = sample(['/entry.js', 100]);
    const repeated = sample(['/entry.js', 100], ['/entry.js', 100]);
    const result = summarize(Array(7).fill(base), [
      base,
      ...Array(6).fill(repeated),
    ]);
    expect(result.ok).toBe(false);
    expect(result.delta).toEqual({ requests: 1, encodedBytes: 100 });
    expect(result.assets[0]?.occurrence).toBe(2);
  });

  it.each([
    ['the whole allowance', 100, 100 + FIRST_PAINT_MERGE_ALLOWANCE_BYTES, true],
    ['one byte over it', 100, 101 + FIRST_PAINT_MERGE_ALLOWANCE_BYTES, false],
    [
      'growth that ends at the total limit',
      FIRST_PAINT_TOTAL_LIMIT_BYTES - 1,
      FIRST_PAINT_TOTAL_LIMIT_BYTES,
      true,
    ],
    [
      'one byte past the total limit',
      FIRST_PAINT_TOTAL_LIMIT_BYTES,
      FIRST_PAINT_TOTAL_LIMIT_BYTES + 1,
      false,
    ],
    [
      'a smaller page still above the total limit',
      FIRST_PAINT_TOTAL_LIMIT_BYTES + 9,
      FIRST_PAINT_TOTAL_LIMIT_BYTES + 8,
      true,
    ],
  ])('judges bytes alone: %s', (_name, before, after, ok) => {
    const result = summarize(
      Array(7).fill(sample(['/entry.js', before])),
      Array(7).fill(sample(['/entry.js', after])),
    );
    expect(result.ok).toBe(ok);
    expect(result.delta).toEqual({
      requests: 0,
      encodedBytes: after - before,
    });
  });

  it('rejects an incomplete set of seven pairs', () => {
    const entry = sample(['/entry.js', 100]);
    expect(() => summarize(Array(6).fill(entry), Array(6).fill(entry))).toThrow(
      '7 complete pairs',
    );
  });
});

describe('cold Home approval', () => {
  it('accepts queue attribution only for the exact head and a single queued PR', () => {
    const base = 'a'.repeat(40);
    const head = 'b'.repeat(40);
    const event = {
      action: 'checks_requested',
      merge_group: {
        head_ref: `refs/heads/gh-readonly-queue/main/pr-6244-${base}`,
        base_ref: 'refs/heads/main',
        base_sha: base,
        head_sha: head,
      },
    };
    expect(firstPaintApprovalSource(event, head, () => 1)).toBe(6244);
    expect(firstPaintApprovalSource(event, head, () => 2)).toBeNull();
    expect(firstPaintApprovalSource(event, base, () => 1)).toBeNull();
    expect(
      firstPaintApprovalSource({ action: 'checks_requested' }, head, () => 1),
    ).toBeNull();
  });

  it('requires the current approval label to have come from an approved maintainer', () => {
    const maintainers = new Set(['maintainer']);
    const labeled = {
      event: 'labeled',
      label: { name: 'first-paint-approved' },
      actor: { login: 'Maintainer' },
    };
    const unlabeled = { ...labeled, event: 'unlabeled' };
    const reapplied = { ...labeled, actor: { login: 'triager' } };
    expect(firstPaintLabelApproved([labeled], maintainers)).toBe(true);
    expect(firstPaintLabelApproved([labeled, unlabeled], maintainers)).toBe(
      false,
    );
    expect(
      firstPaintLabelApproved([labeled, unlabeled, reapplied], maintainers),
    ).toBe(false);
  });
});

describe('head-bound approval comments', () => {
  const head = 'e'.repeat(40);
  const maintainers = new Set(['maintainer']);
  it('match only a maintainer naming the exact head, any case', () => {
    const by = (login: string, body: string) => [{ user: { login }, body }];
    expect(
      commentApprovedHead(
        by('Maintainer', `First-Paint-Approved ${head.toUpperCase()}\n`),
        maintainers,
        head,
      ),
    ).toBe(true);
    expect(
      commentApprovedHead(
        by('maintainer', 'first-paint-approved'),
        maintainers,
        head,
      ),
    ).toBe(false);
    expect(
      commentApprovedHead(
        by('other', `first-paint-approved ${head}`),
        maintainers,
        head,
      ),
    ).toBe(false);
    expect(commentApprovedHead([{}], maintainers, head)).toBe(false);
  });
});

describe('first-paint approval on the queued source', () => {
  const scratch = trackTempDirs();
  const base = 'a'.repeat(40);
  const queue = 'b'.repeat(40);
  const previous = 'c'.repeat(40);
  const current = 'd'.repeat(40);
  const label = { name: 'first-paint-approved' };
  const labeled = { event: 'labeled', label, actor: { login: 'maintainer' } };
  const approved = {
    user: { login: 'second-maintainer' },
    state: 'APPROVED',
    commit_id: current,
  };
  const labelHistory = [labeled];

  afterEach(() => vi.unstubAllGlobals());

  async function check({
    reviews,
    comments = [],
    events = labelHistory,
    prHead,
    queuedSource = current,
    queuedCandidate = queue,
    status = 200,
  }: {
    reviews: (typeof approved)[];
    comments?: { user: { login: string }; body: string }[];
    events?: unknown[];
    prHead?: string;
    queuedSource?: string;
    queuedCandidate?: string;
    status?: number;
  }) {
    const eventFile = join(scratch('first-paint-approval-'), 'event.json');
    writeFileSync(
      eventFile,
      JSON.stringify(
        prHead
          ? { pull_request: { number: 42, head: { sha: prHead } } }
          : {
              action: 'checks_requested',
              merge_group: {
                head_ref: `refs/heads/gh-readonly-queue/main/pr-42-${base}`,
                base_ref: 'refs/heads/main',
                base_sha: base,
                head_sha: queue,
              },
            },
      ),
    );
    const repository = 'fixture/station';
    const routes = new Map<string, unknown>([
      [
        `/repos/${repository}/pulls/42`,
        {
          number: 42,
          state: 'open',
          base: { ref: 'main', repo: { full_name: repository } },
          head: { sha: current },
          labels: [label],
        },
      ],
      [`/repos/${repository}/issues/42/events`, events],
      [`/repos/${repository}/pulls/42/reviews`, reviews],
      [`/repos/${repository}/issues/42/comments`, comments],
      [
        '/graphql',
        {
          data: {
            repository: {
              pullRequest: {
                number: 42,
                headRefOid: queuedSource,
                mergeQueueEntry: {
                  state: 'AWAITING_CHECKS',
                  baseCommit: { oid: base },
                  headCommit: { oid: queuedCandidate },
                },
              },
            },
          },
        },
      ],
    ]);
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      expect(new Headers(init.headers).get('authorization')).toBe(
        'Bearer fixture-token',
      );
      expect(routes.has(url.pathname)).toBe(true);
      return Response.json(routes.get(url.pathname), {
        status: url.pathname.endsWith('/reviews') ? status : 200,
      });
    });
    return readFirstPaintApproval(
      {
        GITHUB_EVENT_NAME: prHead ? 'pull_request_target' : 'merge_group',
        GITHUB_EVENT_PATH: eventFile,
        GITHUB_SHA: queue,
        GITHUB_REPOSITORY: repository,
        GITHUB_API_URL: 'https://api.github.test',
        GITHUB_GRAPHQL_URL: 'https://api.github.test/graphql',
        GITHUB_TOKEN: 'fixture-token',
        STATION_FIRST_PAINT_APPROVERS: 'maintainer,second-maintainer',
      },
      (args: string[]) => {
        expect(args).toEqual(['rev-list', '--count', `${base}..${queue}`]);
        return '1';
      },
    );
  }

  it('admits intentional PR growth only for a live maintainer label and review on the event head', async () => {
    const request = {
      prHead: current,
      reviews: [approved],
      queuedCandidate: previous,
    };
    expect(await check(request)).toBe(true);
    expect(await check({ ...request, prHead: previous })).toBe(false);
    expect(await check({ ...request, events: [] })).toBe(false);
    expect(
      await check({
        ...request,
        reviews: [{ ...approved, commit_id: previous }],
      }),
    ).toBe(false);
  });

  it('rejects a push after the label and approval even without a push event', async () => {
    await expect(
      check({ reviews: [{ ...approved, commit_id: previous }] }),
    ).resolves.toBe(false);
  });

  it('rejects a force-push after labeling and approving the earlier head', async () => {
    await expect(
      check({
        events: [...labelHistory, { event: 'head_ref_force_pushed' }],
        reviews: [{ ...approved, commit_id: previous }],
      }),
    ).resolves.toBe(false);
  });

  it('rejects an approval on an older SHA from the labeler', async () => {
    await expect(
      check({
        reviews: [
          {
            ...approved,
            user: { login: 'maintainer' },
            commit_id: previous,
          },
        ],
      }),
    ).resolves.toBe(false);
  });

  it('rejects current-head approval from a non-maintainer', async () => {
    await expect(
      check({
        reviews: [
          {
            ...approved,
            user: { login: 'triager' },
          },
        ],
      }),
    ).resolves.toBe(false);
  });

  it("accepts the PR author's head-bound approval comment in place of a review", async () => {
    // GitHub refuses an author's approving review; a sole maintainer approves
    // their own head by comment, and the label is still required.
    const comment = {
      user: { login: 'Maintainer' },
      body: `first-paint-approved ${current}`,
    };
    await expect(check({ reviews: [], comments: [comment] })).resolves.toBe(
      true,
    );
    await expect(
      check({
        reviews: [],
        comments: [comment],
        prHead: current,
        queuedCandidate: previous,
      }),
    ).resolves.toBe(true);
    await expect(
      check({ reviews: [], comments: [comment], events: [] }),
    ).resolves.toBe(false);
  });

  it('rejects an approval comment for an older head, from a non-maintainer, or not in the exact form', async () => {
    const comment = (login: string, body: string) => ({
      user: { login },
      body,
    });
    for (const comments of [
      [comment('maintainer', `first-paint-approved ${previous}`)],
      [comment('triager', `first-paint-approved ${current}`)],
      [comment('maintainer', `first-paint-approved ${current} for now`)],
      [comment('maintainer', `LGTM first-paint-approved ${current}`)],
      [comment('maintainer', `first-paint-approved ${current.slice(0, 12)}`)],
    ])
      await expect(check({ reviews: [], comments })).resolves.toBe(false);
  });

  it('accepts a current-head review from another maintainer with the label', async () => {
    await expect(check({ reviews: [approved] })).resolves.toBe(true);
  });

  it.each(['DISMISSED', 'CHANGES_REQUESTED'])(
    'rejects a later %s review by the approver',
    async (state) => {
      await expect(
        check({ reviews: [approved, { ...approved, state }] }),
      ).resolves.toBe(false);
    },
  );

  it('rejects a review on the live head when GitHub binds it to a different queue candidate', async () => {
    await expect(
      check({ reviews: [approved], queuedCandidate: previous }),
    ).resolves.toBe(false);
    await expect(
      check({ reviews: [approved], queuedSource: previous }),
    ).resolves.toBe(false);
  });

  it('fails closed when the authenticated reviews request fails', async () => {
    await expect(check({ reviews: [], status: 403 })).rejects.toThrow(
      'HTTP 403',
    );
  });
});
