import { describe, expect, test } from 'vitest';
import {
  balanceHeavyFiles,
  digestText,
  FAST_CHECKS_PART_JOBS,
  FAST_CHECKS_PLAN_KIND,
  FAST_CHECKS_PR_MAX_SHARD_COUNT,
  FAST_CHECKS_RECEIPT_KIND,
  FAST_CHECKS_SHARD_COUNT,
  fastChecksPlanShardCount,
  fastChecksShardCount,
  parseFastChecksShard,
  sliceFastChecksPlan,
  validateFastChecksPlan,
  validateFastChecksReceipt,
  verifyFastChecks,
} from '../lib/fast-checks-shards.mjs';

const HEAD = 'a'.repeat(40);
const RUN_ID = '4242';

type Plan = {
  schemaVersion: number;
  kind: string;
  base: string;
  headSha: string;
  shardCount: number;
  deferredLanes: Array<{ id: string; reasons: string[] }>;
  groups: Array<{ resourceGroup: string; files: string[] }>;
  fileCount: number;
};

function plan(
  groups: Plan['groups'],
  { deferred = false, shardCount = FAST_CHECKS_SHARD_COUNT } = {},
): Plan {
  return {
    schemaVersion: 1,
    kind: FAST_CHECKS_PLAN_KIND,
    base: 'base-sha',
    headSha: HEAD,
    shardCount,
    deferredLanes: deferred
      ? [{ id: 'test-full', reasons: ['escalation: pnpm-lock.yaml'] }]
      : [],
    groups,
    fileCount: groups.reduce((total, group) => total + group.files.length, 0),
  };
}

const SEVEN_FILES = plan([
  {
    resourceGroup: 'ordinary',
    files: ['a/a.test.ts', 'a/b.test.ts', 'a/c.test.ts', 'a/d.test.ts'],
  },
  {
    resourceGroup: 'process-heavy',
    files: ['b/e.test.ts', 'b/f.test.ts'],
  },
  { resourceGroup: 'process-exclusive', files: ['c/g.test.ts'] },
]);

function receiptsFor(
  subject: Plan,
  planText: string,
  overrides: Record<number, Record<string, unknown>> = {},
) {
  return Array.from({ length: subject.shardCount }, (_, offset) => {
    const index = offset + 1;
    const { files } = sliceFastChecksPlan(subject, {
      index,
      count: subject.shardCount,
    });
    const status = files.length ? 'completed' : 'empty';
    return {
      path: `receipts/fast-checks-receipt-${index}/fast-checks-shard-receipt.json`,
      text: JSON.stringify({
        schemaVersion: 1,
        kind: FAST_CHECKS_RECEIPT_KIND,
        shard: `${index}/${subject.shardCount}`,
        runId: RUN_ID,
        runAttempt: 1,
        headSha: HEAD,
        planSha256: digestText(planText),
        status,
        passed: true,
        files,
        counts: {
          executed: files.length,
          passed: files.length,
          failed: 0,
          infrastructureErrors: 0,
        },
        ...overrides[index],
      }),
    };
  });
}

const successNeeds = Object.fromEntries([
  ['classify', { result: 'skipped' }],
  ...FAST_CHECKS_PART_JOBS.map((job) => [job, { result: 'success' }]),
]);

function verify({
  subject = SEVEN_FILES,
  needs = successNeeds as Record<string, { result: string }>,
  overrides = {} as Record<number, Record<string, unknown>>,
  mutateReceipts = (receipts: Array<{ path: string; text: string }>) =>
    receipts,
} = {}) {
  const planText = `${JSON.stringify(subject, null, 2)}\n`;
  return verifyFastChecks({
    needs,
    planText,
    receipts: mutateReceipts(receiptsFor(subject, planText, overrides)),
    shardCount: subject.shardCount,
    runId: RUN_ID,
    headSha: HEAD,
  });
}

describe('fast-checks adaptive shard count', () => {
  // Small and medium plans keep exactly their pre-#5829 counts; by file
  // count alone only a plan above 1,600 files (four shards of 400) takes more
  // than four. #6693 adds the process-heavy term below.
  test.each([
    [0, 1],
    [1, 1],
    [100, 1],
    [101, 2],
    [200, 2],
    [201, 3],
    [300, 3],
    [301, 4],
    [1193, 4],
    [1571, 4],
    [1600, 4],
    [1601, 5],
    [2000, 5],
    [2001, 6],
    [2758, 7],
    [3200, 8],
    [6400, 16],
    [6401, 16],
    [100000, 16],
  ])('%i files take %i shard(s)', (fileCount, expected) => {
    expect(fastChecksShardCount(fileCount)).toBe(expected);
  });

  test('never exceeds the maximum and keeps every large shard at 400 files or fewer', () => {
    for (let fileCount = 0; fileCount <= 6400; fileCount += 1) {
      const count = fastChecksShardCount(fileCount);
      expect(count).toBeGreaterThanOrEqual(1);
      expect(count).toBeLessThanOrEqual(16);
      if (fileCount > 1600) expect(fileCount / count).toBeLessThanOrEqual(400);
    }
  });

  test('respects maxShards ceiling for PR inner loops while keeping the full ceiling by default', () => {
    expect(FAST_CHECKS_PR_MAX_SHARD_COUNT).toBe(6);
    expect(
      fastChecksShardCount(2758, { maxShards: FAST_CHECKS_PR_MAX_SHARD_COUNT }),
    ).toBe(6);
    expect(
      fastChecksShardCount(2758, {
        processHeavy: 273,
        maxShards: FAST_CHECKS_PR_MAX_SHARD_COUNT,
      }),
    ).toBe(6);
    expect(
      fastChecksShardCount(200, { maxShards: FAST_CHECKS_PR_MAX_SHARD_COUNT }),
    ).toBe(2);
    expect(() => fastChecksShardCount(10, { maxShards: 0 })).toThrow(
      'maxShards',
    );
    expect(() => fastChecksShardCount(10, { maxShards: 17 })).toThrow(
      'maxShards',
    );
  });

  test.each([-1, 1.5, Number.NaN, '5'])('rejects %s', (value) => {
    expect(() => fastChecksShardCount(value as number)).toThrow(
      'non-negative integer',
    );
  });
});

describe('fast-checks process-heavy shard density (#6693)', () => {
  // Literal boundaries: above 300 files a shard takes at most 35
  // process-heavy files; at 300 files or fewer the count is unchanged.
  test.each([
    // [files, process-heavy, shards]
    [100, 100, 1],
    [300, 300, 3],
    [301, 140, 4],
    [301, 141, 5],
    [1193, 140, 4],
    // #6693: ~386 files and 44 process-heavy a shard overran twice.
    [1545, 177, 6],
    // 2026-12-09: 1,334 files with 61 process-heavy a shard overran twice.
    [1334, 242, 7],
    // The 400-file term still wins when it asks for more.
    [2758, 100, 7],
    [2758, 273, 8],
    [6400, 600, 16],
    [6400, 6400, 16],
  ])(
    '%i files with %i process-heavy take %i shard(s)',
    (fileCount, processHeavy, expected) => {
      expect(fastChecksShardCount(fileCount, { processHeavy })).toBe(expected);
    },
  );

  test('keeps every shard of a plan above 300 files at 35 process-heavy files or fewer below the cap', () => {
    for (let fileCount = 301; fileCount <= 3000; fileCount += 37)
      for (
        let processHeavy = 0;
        processHeavy <= fileCount;
        processHeavy += 13
      ) {
        const count = fastChecksShardCount(fileCount, { processHeavy });
        expect(count).toBeLessThanOrEqual(16);
        if (count < 16)
          expect(
            processHeavy / count,
            `${fileCount}/${processHeavy}`,
          ).toBeLessThanOrEqual(35);
        expect(count).toBeGreaterThanOrEqual(fastChecksShardCount(fileCount));
      }
  });

  test.each([
    [-1, 'process-heavy count'],
    [1.5, 'process-heavy count'],
    [11, 'process-heavy count'],
  ])('rejects a process-heavy count of %s', (processHeavy, message) => {
    expect(() => fastChecksShardCount(10, { processHeavy })).toThrow(message);
  });

  test('the plan count reads the process-heavy group, and its slices carry at most 35 of those files each', () => {
    // The #6693 merge-group plan's shape.
    const files = (prefix: string, length: number) =>
      Array.from({ length }, (_, i) => `${prefix}/f-${i}.test.ts`);
    const subject = plan([
      { resourceGroup: 'ordinary', files: files('o', 1356) },
      { resourceGroup: 'process-heavy', files: files('h', 177) },
      { resourceGroup: 'process-exclusive', files: files('x', 10) },
      { resourceGroup: 'credential-ledger-exclusive', files: files('c', 1) },
      { resourceGroup: 'shared-output', files: files('s', 1) },
    ]);
    expect(subject.fileCount).toBe(1545);
    const count = fastChecksPlanShardCount(subject);
    expect(count).toBe(6);
    const slices = Array.from({ length: count }, (_, offset) =>
      sliceFastChecksPlan(subject, { index: offset + 1, count }),
    );
    const inGroup = (
      slice: ReturnType<typeof sliceFastChecksPlan>,
      name: string,
    ) =>
      slice.groups.find((group) => group.resourceGroup === name)?.files
        .length ?? 0;
    for (const slice of slices) {
      expect(inGroup(slice, 'process-heavy')).toBeLessThanOrEqual(30);
      expect(inGroup(slice, 'process-exclusive')).toBeLessThanOrEqual(2);
    }
    // The same files grouped as ordinary keep the four-shard count.
    expect(
      fastChecksPlanShardCount(
        plan([{ resourceGroup: 'ordinary', files: files('o', 1545) }]),
      ),
    ).toBe(4);
  });
});

describe('fast-checks shard slicing', () => {
  test('balances measured files without changing group capacities or selecting old paths', () => {
    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(
      (id) => id + '.test.ts',
    );
    const times = {
      'a.test.ts': 70,
      'd.test.ts': 60,
      'g.test.ts': 50,
      'removed.test.ts': 100,
    };
    const ordered = balanceHeavyFiles(files, 3, times);
    expect([...ordered].sort()).toEqual(files);
    expect(balanceHeavyFiles(files, 3, {})).toEqual(files);
    expect(balanceHeavyFiles(files, 3, times)).toEqual(ordered);
    const subject = plan(
      [
        { resourceGroup: 'ordinary', files: ['other.test.ts'] },
        { resourceGroup: 'process-heavy', files: ordered },
      ],
      { shardCount: 3 },
    );
    const slices = [1, 2, 3].map(
      (index) =>
        sliceFastChecksPlan(subject, { index, count: 3 }).groups.at(-1)!.files,
    );
    expect(slices.map((files) => files.length)).toEqual([2, 3, 2]);
    for (const files of slices)
      expect(files.filter((file) => Object.hasOwn(times, file))).toHaveLength(
        1,
      );
    expect(verify({ subject }).findings).toEqual([]);
  });

  test('parses exactly k/n within bounds', () => {
    expect(parseFastChecksShard('3/4')).toEqual({ index: 3, count: 4 });
    for (const value of ['0/4', '5/4', '4', '1/17', '01/4', '1/4 ', '-1/4'])
      expect(() => parseFastChecksShard(value), value).toThrow(
        /fast-checks shard must be/,
      );
  });

  test('deals round-robin across group boundaries and regroups each slice', () => {
    expect(sliceFastChecksPlan(SEVEN_FILES, { index: 1, count: 4 })).toEqual({
      groups: [
        { resourceGroup: 'ordinary', files: ['a/a.test.ts'] },
        { resourceGroup: 'process-heavy', files: ['b/e.test.ts'] },
      ],
      files: ['a/a.test.ts', 'b/e.test.ts'],
    });
    // The rotation continues into the serial group rather than restarting,
    // so its single file lands on shard 3, not always shard 1.
    expect(sliceFastChecksPlan(SEVEN_FILES, { index: 3, count: 4 })).toEqual({
      groups: [
        { resourceGroup: 'ordinary', files: ['a/c.test.ts'] },
        { resourceGroup: 'process-exclusive', files: ['c/g.test.ts'] },
      ],
      files: ['a/c.test.ts', 'c/g.test.ts'],
    });
  });

  test('is deterministic, disjoint and exhaustive for every shard count', () => {
    const all = SEVEN_FILES.groups.flatMap((group) => group.files);
    for (let count = 1; count <= 16; count += 1) {
      const slices = Array.from({ length: count }, (_, offset) =>
        sliceFastChecksPlan(SEVEN_FILES, { index: offset + 1, count }),
      );
      const union = slices.flatMap((slice) => slice.files);
      expect(new Set(union).size, `count ${count}`).toBe(union.length);
      expect([...union].sort(), `count ${count}`).toEqual([...all].sort());
      expect(
        Array.from({ length: count }, (_, offset) =>
          sliceFastChecksPlan(SEVEN_FILES, { index: offset + 1, count }),
        ),
      ).toEqual(slices);
    }
  });

  test('gives a shard beyond the plan an empty slice rather than an error', () => {
    const small = plan([
      { resourceGroup: 'ordinary', files: ['a/a.test.ts', 'a/b.test.ts'] },
    ]);
    expect(sliceFastChecksPlan(small, { index: 4, count: 4 })).toEqual({
      groups: [],
      files: [],
    });
  });
});

describe('fast-checks plan and receipt validation', () => {
  test('accepts a well-formed plan and a deferred empty plan', () => {
    expect(validateFastChecksPlan(SEVEN_FILES)).toEqual([]);
    expect(validateFastChecksPlan(plan([], { deferred: true }))).toEqual([]);
  });

  test.each([
    ['an undeferred empty plan', plan([]), 'an undeferred plan must select'],
    [
      'a duplicated test',
      plan([
        { resourceGroup: 'ordinary', files: ['a/a.test.ts'] },
        { resourceGroup: 'process-heavy', files: ['a/a.test.ts'] },
      ]),
      'plan names a test twice',
    ],
    [
      'an unsafe path',
      plan([{ resourceGroup: 'ordinary', files: ['../escape.test.ts'] }]),
      'unsafe test path',
    ],
    [
      'a miscounted plan',
      { ...SEVEN_FILES, fileCount: 6 },
      'fileCount 6 does not match 7',
    ],
    [
      'a short head sha',
      { ...SEVEN_FILES, headSha: 'abc' },
      'headSha must be a full commit sha',
    ],
  ])('rejects %s', (_name, subject, message) => {
    expect(validateFastChecksPlan(subject).join('\n')).toContain(message);
  });

  test('rejects a receipt whose passed flag disagrees with its status', () => {
    const [receipt] = receiptsFor(SEVEN_FILES, JSON.stringify(SEVEN_FILES)).map(
      ({ text }) => JSON.parse(text),
    );
    expect(validateFastChecksReceipt(receipt)).toEqual([]);
    expect(
      validateFastChecksReceipt({ ...receipt, status: 'failed' }),
    ).toContain('receipt passed must agree with its status');
  });
});

describe('fast-checks aggregate verdict', () => {
  test('passes when every part succeeded and every shard ran its slice', () => {
    const { findings, notes } = verify();
    expect(findings).toEqual([]);
    expect(notes).toHaveLength(FAST_CHECKS_SHARD_COUNT);
  });

  test('passes ordinary provisional evidence but blocks the same execution after discovery timed out', () => {
    const subject = {
      ...SEVEN_FILES,
      deferredLanes: [{ id: 'ci-fast', reasons: ['expanded scope'] }],
    };
    const overrides = Object.fromEntries(
      Array.from({ length: subject.shardCount }, (_, index) => [
        index + 1,
        { status: 'provisional' },
      ]),
    );
    const pass = verify({ subject, overrides });
    expect(pass.findings).toEqual([]);
    expect(pass.suiteDeferrals).toEqual(['ci-fast']);

    const timedOut = {
      ...subject,
      relatedDiscovery: {
        timedOut: true,
        milliseconds: 65000,
        timeoutMilliseconds: 60000,
      },
    };
    const blocked = verify({ subject: timedOut, overrides });
    expect(blocked.findings).toEqual([
      'related discovery timed out; the retained exact suites cannot complete source verification',
    ]);
    expect(
      blocked.notes.filter((note) => note.includes('test(s) executed')),
    ).toHaveLength(subject.shardCount);
  });

  test('refuses provisional success over a group that executed no tests', () => {
    const subject = {
      ...SEVEN_FILES,
      deferredLanes: [{ id: 'ci-fast', reasons: ['expanded scope'] }],
    };
    const result = verify({
      subject,
      overrides: {
        1: {
          status: 'provisional',
          counts: {
            executed: 0,
            passed: 0,
            failed: 0,
            infrastructureErrors: 0,
          },
        },
      },
    });
    expect(result.findings.join('\n')).toContain(
      'a passing nonempty shard requires passing execution evidence',
    );
  });

  test('passes a deferred plan whose shards are all empty, and says so', () => {
    const { findings, notes } = verify({
      subject: plan([], { deferred: true }),
    });
    expect(findings).toEqual([]);
    expect(notes.join('\n')).toContain(
      'selection deferred to test-full; full-regression remains required for full qualification and release',
    );
    expect(notes.filter((note) => note.includes(': empty,'))).toHaveLength(4);
  });

  test.each([
    ['failure', "finished 'failure'"],
    ['skipped', "finished 'skipped'"],
    ['cancelled', "finished 'cancelled'"],
  ])('fails when a shard job %s', (result, message) => {
    const { findings } = verify({
      needs: { ...successNeeds, 'fast-checks-shard': { result } },
    });
    expect(findings.join('\n')).toContain(`fast-checks-shard ${message}`);
  });

  test('fails when the statics or plan job did not report at all', () => {
    const { 'fast-checks-statics': _statics, ...withoutStatics } = successNeeds;
    expect(verify({ needs: withoutStatics }).findings.join('\n')).toContain(
      "fast-checks-statics finished 'missing'",
    );
  });

  test('fails on a failing shard receipt even when every job reported success', () => {
    const { findings } = verify({
      overrides: { 2: { status: 'failed', passed: false } },
    });
    expect(findings).toContain("shard 2/4 reported 'failed'");
  });

  test('says how many planned files have a result, and which group has none', () => {
    const { findings, notes } = verify({
      overrides: {
        2: {
          status: 'failed',
          passed: false,
          filesRun: 1,
          groupsNotRun: [
            { resourceGroup: 'process-heavy', files: 1, reason: 'not started' },
          ],
        },
      },
    });
    expect(findings).toContain("shard 2/4 reported 'failed'");
    expect(notes.join('\n')).toContain(
      'shard 2/4: failed, 1 of 2 file(s) (not run: process-heavy, 1 file(s), not started)',
    );
  });

  test('refuses a passing receipt that did not run every planned file', () => {
    const { findings } = verify({ overrides: { 2: { filesRun: 1 } } });
    expect(findings.join('\n')).toContain(
      'a passing shard must have run every planned file',
    );
  });

  test('fails on a missing receipt', () => {
    const { findings } = verify({
      mutateReceipts: (receipts) => receipts.filter((_, index) => index !== 3),
    });
    expect(findings).toContain('shard 4/4 left no receipt');
  });

  test('fails when the plan was computed for another commit than the checkout (review F3)', () => {
    const planText = `${JSON.stringify(SEVEN_FILES, null, 2)}\n`;
    const other = 'b'.repeat(40);
    const { findings } = verifyFastChecks({
      needs: successNeeds,
      planText,
      receipts: receiptsFor(SEVEN_FILES, planText),
      runId: RUN_ID,
      headSha: other,
    });
    // Every receipt agrees with the plan, so only the head check can fire.
    expect(findings).toEqual([
      `plan was computed for ${HEAD}, not the checked-out ${other}`,
    ]);
  });

  test('fails on a missing plan', () => {
    expect(
      verifyFastChecks({
        needs: successNeeds,
        planText: undefined,
        receipts: [],
        runId: RUN_ID,
        headSha: HEAD,
      }).findings,
    ).toContain('the fast-checks plan artifact is missing');
  });

  test.each([
    [
      'ran a different slice',
      { 1: { files: ['a/b.test.ts', 'b/e.test.ts'] } },
      'shard 1/4 was given 2 file(s), not its 2-file slice of the plan',
    ],
    [
      'ran another plan',
      { 1: { planSha256: 'f'.repeat(64) } },
      'shard 1/4 ran a different plan',
    ],
    [
      'ran another head',
      { 1: { headSha: 'b'.repeat(40) } },
      `shard 1/4 ran ${'b'.repeat(40)}`,
    ],
    [
      'called a non-empty slice empty',
      {
        1: {
          status: 'empty',
          counts: {
            executed: 0,
            passed: 0,
            failed: 0,
            infrastructureErrors: 0,
          },
        },
      },
      "shard 1/4 reported 'empty' for a 2-file slice",
    ],
  ])('fails when a shard %s', (_name, overrides, message) => {
    expect(verify({ overrides }).findings).toContain(message);
  });

  test('ignores a receipt from another run, so that shard is missing', () => {
    expect(verify({ overrides: { 3: { runId: '1' } } }).findings).toContain(
      'shard 3/4 left no receipt',
    );
  });

  test('uses the latest attempt when a failed shard was re-run', () => {
    const subject = SEVEN_FILES;
    const planText = `${JSON.stringify(subject, null, 2)}\n`;
    const receipts = receiptsFor(subject, planText);
    const retried = JSON.parse(receipts[1].text);
    const failedFirst = {
      path: 'receipts/attempt-1/fast-checks-shard-receipt.json',
      text: JSON.stringify({
        ...retried,
        status: 'failed',
        passed: false,
      }),
    };
    receipts[1] = {
      path: receipts[1].path,
      text: JSON.stringify({ ...retried, runAttempt: 2 }),
    };
    const base = {
      needs: successNeeds,
      planText,
      runId: RUN_ID,
      headSha: HEAD,
    };
    expect(
      verifyFastChecks({ ...base, receipts: [failedFirst, ...receipts] })
        .findings,
    ).toEqual([]);
    // ...and the reverse order of attempts fails.
    const passedFirst = { ...failedFirst, text: receipts[1].text };
    receipts[1] = {
      path: receipts[1].path,
      text: JSON.stringify({
        ...retried,
        runAttempt: 3,
        status: 'failed',
        passed: false,
      }),
    };
    expect(
      verifyFastChecks({ ...base, receipts: [passedFirst, ...receipts] })
        .findings,
    ).toContain("shard 2/4 reported 'failed'");
  });

  test('fails on two receipts for the same shard attempt', () => {
    const { findings } = verify({
      mutateReceipts: (receipts) => [...receipts, receipts[0]],
    });
    expect(findings).toContain('shard 1/4 has two receipts for attempt 1');
  });

  test.each([5, 7, 16])(
    'passes a %i-way plan when every shard ran its slice',
    (shardCount) => {
      const groups = [
        {
          resourceGroup: 'ordinary',
          files: Array.from({ length: 16 }, (_, i) => `a/f${i}.test.ts`),
        },
      ];
      const { findings, notes } = verify({
        subject: plan(groups, { shardCount }),
      });
      expect(findings).toEqual([]);
      expect(notes).toHaveLength(shardCount);
    },
  );

  test('fails a plan split more ways than the maximum', () => {
    const subject = plan(SEVEN_FILES.groups, {
      shardCount: 16,
    });
    const planText = `${JSON.stringify(subject, null, 2)}\n`;
    expect(
      verifyFastChecks({
        needs: successNeeds,
        planText,
        receipts: receiptsFor(subject, planText),
        shardCount: 17,
        runId: RUN_ID,
        headSha: HEAD,
      }).findings,
    ).toContain('plan exceeds the maximum 16 shards');
  });

  test('fails a plan split a different number of ways than required', () => {
    const subject = plan(SEVEN_FILES.groups, { shardCount: 2 });
    const planText = `${JSON.stringify(subject, null, 2)}\n`;
    expect(
      verifyFastChecks({
        needs: successNeeds,
        planText,
        receipts: receiptsFor(subject, planText),
        shardCount: FAST_CHECKS_SHARD_COUNT,
        runId: RUN_ID,
        headSha: HEAD,
      }).findings,
    ).toContain(
      `plan is split 2 ways, not the required ${FAST_CHECKS_SHARD_COUNT}`,
    );
  });
});
