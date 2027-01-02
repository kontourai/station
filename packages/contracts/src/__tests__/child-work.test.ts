import { describe, expect, test } from 'vitest';
import {
  applyChildWorkDelta,
  CHILD_WORK_ITEMS_MAX_PER_REPORTER,
  CHILD_WORK_STATUSES,
  CHILD_WORK_SUMMARY_MAX_CHARS,
  CHILD_WORK_TOOL_NAME_MAX_CHARS,
  type ChildWorkDelta,
  type ChildWorkItem,
  type ChildWorkRegistryState,
  childWorkCutOff,
  childWorkDisplayStatus,
  childWorkForReporter,
  childWorkKey,
  childWorkKindOf,
  childWorkSettleFromItem,
  createEmptyChildWorkRegistry,
  cutChildWorkText,
  forgetChildWorkReporter,
  parseChildWorkTranscriptRef,
  projectDelegateChildWork,
} from '../child-work.js';

const REPORTER = 'thread-1';

function item(childId: string, extra: Partial<ChildWorkItem> = {}) {
  return {
    producer: 'engine-subagent',
    reporterThreadId: REPORTER,
    childId,
    status: 'running',
    ...extra,
  } as ChildWorkItem;
}

function snapshot(...running: ChildWorkItem[]): ChildWorkDelta {
  return {
    kind: 'snapshot',
    producer: 'engine-subagent',
    reporterThreadId: REPORTER,
    running,
  };
}

function settle(
  childId: string,
  status: Extract<ChildWorkDelta, { kind: 'settle' }>['status'],
  extra: Partial<Extract<ChildWorkDelta, { kind: 'settle' }>> = {},
): ChildWorkDelta {
  return {
    kind: 'settle',
    producer: 'engine-subagent',
    reporterThreadId: REPORTER,
    childId,
    status,
    ...extra,
  };
}

function fold(...deltas: ChildWorkDelta[]): ChildWorkRegistryState {
  return deltas.reduce(applyChildWorkDelta, createEmptyChildWorkRegistry());
}

test('steer controls are bounded and cannot survive settlement or an omitted snapshot', () => {
  const key = item('child', {
    controls: {
      stop: 'provider-task-stop',
      steer: { turnId: 'turn', images: true },
    },
  });
  const running = fold(snapshot(key));
  expect(childWorkForReporter(running, REPORTER)[0].controls).toEqual(
    key.controls,
  );
  const ended = applyChildWorkDelta(running, settle('child', 'completed'));
  expect(childWorkForReporter(ended, REPORTER)[0].controls).toEqual({
    stop: 'provider-task-stop',
  });
  const afterLate = applyChildWorkDelta(ended, snapshot(key));
  expect(
    childWorkForReporter(afterLate, REPORTER)[0].controls?.steer,
  ).toBeUndefined();
  const omitted = applyChildWorkDelta(running, snapshot());
  expect(
    childWorkForReporter(omitted, REPORTER)[0].controls?.steer,
  ).toBeUndefined();
  const oversized = fold(
    snapshot(
      item('child', {
        controls: {
          stop: 'provider-task-stop',
          steer: { turnId: 'é'.repeat(257) },
        },
      }),
    ),
  );
  expect(childWorkForReporter(oversized, REPORTER)[0].controls).toEqual({
    stop: 'provider-task-stop',
  });
});

function get(state: ChildWorkRegistryState, childId: string) {
  return state.items[
    childWorkKey({
      producer: 'engine-subagent',
      reporterThreadId: REPORTER,
      childId,
    })
  ];
}

describe('applyChildWorkDelta', () => {
  test('a settle before any listing is a tombstone a later snapshot or upsert cannot resurrect', () => {
    const settled = fold(settle('a', 'completed'));
    expect(get(settled, 'a')?.status).toBe('completed');

    const afterSnapshot = applyChildWorkDelta(settled, snapshot(item('a')));
    expect(get(afterSnapshot, 'a')?.status).toBe('completed');
    const afterUpsert = applyChildWorkDelta(settled, {
      kind: 'upsert',
      item: item('a', { progress: 'still going?' }),
    });
    expect(afterUpsert).toBe(settled);
  });

  test('a duplicate settle enriches absent result/usage once and never changes the status', () => {
    const first = fold(
      snapshot(item('a', { title: 'Explore', backgrounded: true })),
      settle('a', 'completed'),
    );
    expect(get(first, 'a')?.result).toBeUndefined();

    const enriched = applyChildWorkDelta(
      first,
      settle('a', 'failed', {
        result: { summary: 'done: 3 files' },
        usage: { totalTokens: 12 },
      }),
    );
    expect(get(enriched, 'a')).toMatchObject({
      status: 'completed',
      title: 'Explore',
      result: { summary: 'done: 3 files' },
      usage: { totalTokens: 12 },
    });

    // A later settle cannot overwrite what the enrichment filled…
    const again = applyChildWorkDelta(
      enriched,
      settle('a', 'completed', {
        result: { summary: 'different' },
        usage: { totalTokens: 99 },
      }),
    );
    expect(again).toBe(enriched);
    // …and a third identical settle is the same reference.
    const identical = applyChildWorkDelta(
      enriched,
      settle('a', 'failed', {
        result: { summary: 'done: 3 files' },
        usage: { totalTokens: 12 },
      }),
    );
    expect(identical).toBe(enriched);
  });

  test('#3308 a running usage figure the first settle left is replaced by the later settle that reports usage', () => {
    // Claude's frame order: task_progress (upsert), task_updated completed
    // (settle, no usage), task_notification completed (settle, final usage).
    const progressed = fold(
      snapshot(item('a', { title: 'Background task test' })),
      {
        kind: 'upsert',
        item: item('a', {
          title: 'Background task test',
          usage: { totalTokens: 40141, toolUses: 1, durationMs: 1854 },
        }),
      },
    );
    const firstSettle = applyChildWorkDelta(
      progressed,
      settle('a', 'completed'),
    );
    expect(get(firstSettle, 'a')).toMatchObject({
      status: 'completed',
      usage: { totalTokens: 40141 },
      usageProvisional: true,
    });

    const final = applyChildWorkDelta(
      firstSettle,
      settle('a', 'completed', {
        result: { summary: 'background-ok' },
        usage: { totalTokens: 41833, toolUses: 1, durationMs: 3677 },
      }),
    );
    expect(get(final, 'a')).toEqual(
      item('a', {
        status: 'completed',
        title: 'Background task test',
        usage: { totalTokens: 41833, toolUses: 1, durationMs: 3677 },
        result: { summary: 'background-ok' },
      }),
    );

    // Once a settle reported usage it is sticky: a stale duplicate is a no-op.
    const stale = applyChildWorkDelta(
      final,
      settle('a', 'completed', { usage: { totalTokens: 40141 } }),
    );
    expect(stale).toBe(final);
    // Identity and result stay fill-only on the replacing settle.
    const titled = applyChildWorkDelta(
      firstSettle,
      settle('a', 'completed', {
        usage: { totalTokens: 41833 },
        identity: { title: 'renamed' },
      }),
    );
    expect(get(titled, 'a')?.title).toBe('Background task test');
  });

  test('#3308 usage a settle reported stays sticky against a later settle', () => {
    const settled = fold(
      snapshot(item('a', { usage: { totalTokens: 10 } })),
      settle('a', 'completed', { usage: { totalTokens: 50 } }),
    );
    expect(get(settled, 'a')?.usageProvisional).toBeUndefined();
    expect(
      applyChildWorkDelta(
        settled,
        settle('a', 'completed', { usage: { totalTokens: 10 } }),
      ),
    ).toBe(settled);
  });

  test('#3308 a child left unresolved keeps a provisional running figure; producers cannot set the flag', () => {
    const unresolved = fold(
      snapshot(item('a', { usage: { totalTokens: 7 } })),
      snapshot(),
    );
    expect(get(unresolved, 'a')).toMatchObject({
      status: 'unresolved',
      usageProvisional: true,
    });
    // A running item never carries it, whatever the producer sent.
    const running = fold(
      snapshot(
        item('b', { usage: { totalTokens: 1 }, usageProvisional: true }),
      ),
    );
    expect(get(running, 'b')?.usageProvisional).toBeUndefined();
    // A tombstone's usage came from its settle.
    const tomb = fold(
      settle('c', 'completed', {
        usage: { totalTokens: 3 },
        identity: { usageProvisional: true } as never,
      }),
    );
    expect(get(tomb, 'c')?.usageProvisional).toBeUndefined();
  });

  test('#3308 a duration-only settle over a running figure leaves it provisional until the token figure arrives', () => {
    const partial = fold(
      snapshot(item('a', { usage: { totalTokens: 40141, toolUses: 1 } })),
      settle('a', 'completed', { usage: { durationMs: 3000 } }),
    );
    expect(get(partial, 'a')).toMatchObject({
      usage: { totalTokens: 40141, toolUses: 1, durationMs: 3000 },
      usageProvisional: true,
    });
    const final = applyChildWorkDelta(
      partial,
      settle('a', 'completed', {
        usage: { totalTokens: 41833, toolUses: 1, durationMs: 3677 },
      }),
    );
    // #3337: the duration the first settle reported is sticky; only the
    // running fields are replaced.
    expect(get(final, 'a')?.usage).toEqual({
      totalTokens: 41833,
      toolUses: 1,
      durationMs: 3000,
    });
    expect(get(final, 'a')?.usageProvisional).toBeUndefined();
  });

  test('#3337 a field a settle reported stays sticky while other fields are still running figures', () => {
    const partial = fold(
      snapshot(item('a', { usage: { totalTokens: 100 } })),
      settle('a', 'completed', { usage: { durationMs: 5 } }),
    );
    expect(get(partial, 'a')).toMatchObject({
      usage: { totalTokens: 100, durationMs: 5 },
      usageProvisional: true,
      usageRunningFields: ['totalTokens'],
    });
    // A stale duration-only settle cannot move the reported duration.
    const stale = applyChildWorkDelta(
      partial,
      settle('a', 'completed', { usage: { durationMs: 1 } }),
    );
    expect(stale).toBe(partial);
    // The running token count is still replaced by a settle that reports it,
    // and the duration stays the one first reported.
    const final = applyChildWorkDelta(
      partial,
      settle('a', 'completed', { usage: { totalTokens: 120, durationMs: 9 } }),
    );
    expect(get(final, 'a')?.usage).toEqual({
      totalTokens: 120,
      durationMs: 5,
    });
    expect(get(final, 'a')?.usageProvisional).toBeUndefined();
    expect(get(final, 'a')?.usageRunningFields).toBeUndefined();

    // A replay keeps the split: the token count stays running, the duration
    // sticky, cold and onto the live item.
    const replay = childWorkSettleFromItem(get(partial, 'a') as ChildWorkItem);
    expect(replay).toMatchObject({
      usageProvisional: true,
      usageRunningFields: ['totalTokens'],
    });
    expect(replay?.identity).not.toHaveProperty('usageRunningFields');
    const cold = fold(replay as ChildWorkDelta);
    expect(get(cold, 'a')).toEqual(get(partial, 'a'));
    expect(applyChildWorkDelta(partial, replay as ChildWorkDelta)).toBe(
      partial,
    );
    expect(
      get(
        fold(
          replay as ChildWorkDelta,
          settle('a', 'completed', { usage: { durationMs: 1 } }),
        ),
        'a',
      )?.usage,
    ).toEqual({ totalTokens: 100, durationMs: 5 });
    // An empty or unknown-only running list is not a settled report: the
    // replay restates running figures, and the real final figure still wins.
    const live = fold(
      snapshot(item('d', { usage: { totalTokens: 40141 } })),
      settle('d', 'completed'),
    );
    for (const usageRunningFields of [[], ['bogus']] as never[]) {
      const replayed = applyChildWorkDelta(
        live,
        settle('d', 'completed', {
          usage: { totalTokens: 1 },
          usageProvisional: true,
          usageRunningFields,
        }),
      );
      expect(replayed).toBe(live);
      const coldReplay = fold(
        settle('d', 'completed', {
          usage: { totalTokens: 1 },
          usageProvisional: true,
          usageRunningFields,
        }),
        settle('d', 'completed', { usage: { totalTokens: 41833 } }),
      );
      expect(get(coldReplay, 'd')?.usage).toEqual({ totalTokens: 41833 });
      expect(get(coldReplay, 'd')?.usageProvisional).toBeUndefined();
    }
    // Producers cannot claim the field split: identity never carries it.
    const tomb = fold(
      settle('c', 'completed', {
        usage: { totalTokens: 3 },
        identity: {
          usageProvisional: true,
          usageRunningFields: ['totalTokens'],
        } as never,
      }),
    );
    expect(get(tomb, 'c')).not.toHaveProperty('usageRunningFields');
    expect(get(tomb, 'c')?.usageProvisional).toBeUndefined();
  });

  test('#3308 childWorkSettleFromItem keeps provisional usage provisional through a replay', () => {
    const live = fold(
      snapshot(item('a', { usage: { totalTokens: 40141 } })),
      settle('a', 'completed'),
    );
    const stored = get(live, 'a') as ChildWorkItem;
    const replay = childWorkSettleFromItem(stored);
    expect(replay).toMatchObject({
      kind: 'settle',
      usage: { totalTokens: 40141 },
      usageProvisional: true,
    });
    expect(replay?.identity).not.toHaveProperty('usageProvisional');
    const finalSettle = settle('a', 'completed', {
      usage: { totalTokens: 41833 },
    });
    // Replayed into an empty registry (a cold seed or a fresh client)…
    const cold = fold(replay as ChildWorkDelta, finalSettle);
    expect(get(cold, 'a')?.usage).toEqual({ totalTokens: 41833 });
    // …or onto the live provisional item: the replay changes nothing.
    expect(applyChildWorkDelta(live, replay as ChildWorkDelta)).toBe(live);
    // A provisional replay never displaces usage a settle reported.
    const settled = fold(
      settle('b', 'completed', { usage: { totalTokens: 9 } }),
    );
    expect(
      applyChildWorkDelta(
        settled,
        settle('b', 'completed', {
          usage: { totalTokens: 1 },
          usageProvisional: true,
        }),
      ),
    ).toBe(settled);
    // A running item has no settle.
    expect(childWorkSettleFromItem(item('c'))).toBeUndefined();
  });

  test('a reconnect snapshot that omits a running child marks it unresolved, not completed', () => {
    const state = fold(snapshot(item('a'), item('b')), snapshot(item('b')));
    expect(get(state, 'a')?.status).toBe('unresolved');
    expect(get(state, 'b')?.status).toBe('running');
  });

  test('a snapshot only speaks for its own producer', () => {
    const state = fold(snapshot(item('a')), {
      kind: 'snapshot',
      producer: 'station-delegate',
      reporterThreadId: REPORTER,
      running: [],
    });
    expect(get(state, 'a')?.status).toBe('running');
  });

  test('a later real settle corrects unresolved; other terminals stay sticky', () => {
    const unresolved = fold(snapshot(item('a')), snapshot());
    const corrected = applyChildWorkDelta(
      unresolved,
      settle('a', 'failed', { result: { summary: 'boom' } }),
    );
    expect(get(corrected, 'a')).toMatchObject({
      status: 'failed',
      result: { summary: 'boom' },
    });
    // stopped-unconfirmed is correctable too.
    const unconfirmed = fold(
      snapshot(item('b')),
      settle('b', 'stopped-unconfirmed'),
    );
    expect(
      get(applyChildWorkDelta(unconfirmed, settle('b', 'cancelled')), 'b')
        ?.status,
    ).toBe('cancelled');
    // But a real terminal is sticky against another real terminal.
    const done = fold(settle('c', 'completed'));
    expect(
      get(applyChildWorkDelta(done, settle('c', 'failed')), 'c')?.status,
    ).toBe('completed');
  });

  test('not-reported records the reason, clears nothing, and differs from reported-empty', () => {
    const reported = fold(snapshot());
    const notReported = applyChildWorkDelta(fold(snapshot(item('a'))), {
      kind: 'not-reported',
      reporterThreadId: REPORTER,
      reason: 'The engine reports no subagent identity.',
    });
    expect(notReported.notReported[REPORTER]).toBe(
      'The engine reports no subagent identity.',
    );
    expect(get(notReported, 'a')?.status).toBe('running');
    expect(reported.notReported[REPORTER]).toBeUndefined();
    expect(childWorkForReporter(reported, REPORTER)).toEqual([]);
  });

  test('a summary past the bound is cut and flagged; a short one is not', () => {
    const long = 'x'.repeat(CHILD_WORK_SUMMARY_MAX_CHARS + 10);
    const cut = get(
      fold(settle('a', 'completed', { result: { summary: long } })),
      'a',
    );
    expect(cut?.result?.summary).toHaveLength(CHILD_WORK_SUMMARY_MAX_CHARS);
    expect(cut?.result?.summaryTruncated).toBe(true);
    const short = get(
      fold(settle('b', 'completed', { result: { summary: 'ok' } })),
      'b',
    );
    expect(short?.result).toEqual({ summary: 'ok' });
  });

  test('summary origin survives settlement and bounded normalization', () => {
    const item = get(
      fold(
        settle('reported', 'completed', {
          result: {
            summary: 'I will investigate next.',
            source: 'provider-summary',
          },
        }),
      ),
      'reported',
    );
    expect(item?.result).toEqual({
      summary: 'I will investigate next.',
      source: 'provider-summary',
    });
  });

  test('a returned result replaces a truncated report, preserves recovery, and cannot be overwritten by later summaries', () => {
    const report = fold(
      settle('reported', 'completed', {
        result: {
          summary: 'x'.repeat(CHILD_WORK_SUMMARY_MAX_CHARS + 1),
          source: 'provider-summary',
          handle: { kind: 'session', threadId: 'child-session' },
        },
      }),
    );
    const returned = applyChildWorkDelta(
      report,
      settle('reported', 'completed', {
        result: { summary: 'Actual report', source: 'tool-return' },
      }),
    );
    expect(get(returned, 'reported')?.result).toEqual({
      summary: 'Actual report',
      source: 'tool-return',
      handle: { kind: 'session', threadId: 'child-session' },
    });
    const later = applyChildWorkDelta(
      returned,
      settle('reported', 'completed', {
        result: { summary: 'Last utterance', source: 'child-message' },
      }),
    );
    expect(get(later, 'reported')?.result).toEqual(
      get(returned, 'reported')?.result,
    );
  });

  test('late result origin cannot relabel a different retained summary', () => {
    const first = fold(
      settle('reported', 'completed', { result: { summary: 'first report' } }),
    );
    const different = applyChildWorkDelta(
      first,
      settle('reported', 'completed', {
        result: { summary: 'different message', source: 'child-message' },
      }),
    );
    expect(get(different, 'reported')?.result).toEqual({
      summary: 'first report',
    });
    const matching = applyChildWorkDelta(
      first,
      settle('reported', 'completed', {
        result: { summary: 'first report', source: 'provider-summary' },
      }),
    );
    expect(get(matching, 'reported')?.result).toEqual({
      summary: 'first report',
      source: 'provider-summary',
    });
  });

  test('a handle-only return preserves recovery without claiming returned text or replacing an earlier report', () => {
    const handleOnly = settle('reported', 'completed', {
      result: {
        source: 'tool-return',
        handle: { kind: 'transcript-file', path: '/reports/child.jsonl' },
      },
    });
    const withoutReport = fold(handleOnly);
    expect(get(withoutReport, 'reported')?.result).toEqual({
      handle: { kind: 'transcript-file', path: '/reports/child.jsonl' },
    });

    const report = settle('reported', 'completed', {
      result: {
        summary: 'Provider report',
        source: 'provider-summary',
        handle: { kind: 'session', threadId: 'child-session' },
      },
    });
    expect(get(fold(report, handleOnly), 'reported')?.result).toEqual({
      summary: 'Provider report',
      source: 'provider-summary',
      handle: { kind: 'session', threadId: 'child-session' },
    });
  });

  test('truncated matching prefixes cannot establish report identity or truncation', () => {
    const prefix = 'x'.repeat(CHILD_WORK_SUMMARY_MAX_CHARS);
    for (const original of [prefix, `${prefix} first suffix`]) {
      const first = fold(
        settle('reported', 'completed', { result: { summary: original } }),
      );
      const after = applyChildWorkDelta(
        first,
        settle('reported', 'completed', {
          result: {
            summary: `${prefix} different suffix`,
            source: 'child-message',
          },
        }),
      );
      expect(get(after, 'reported')?.result).toEqual(
        get(first, 'reported')?.result,
      );
    }
  });

  test('absent usage stays absent; invalid figures are dropped, not zeroed', () => {
    const none = get(fold(settle('a', 'completed')), 'a');
    expect(none).not.toHaveProperty('usage');
    const partial = get(
      fold(
        settle('b', 'completed', {
          usage: { totalTokens: Number.NaN, toolUses: -1, durationMs: 40 },
        }),
      ),
      'b',
    );
    expect(partial?.usage).toEqual({ durationMs: 40 });
  });

  test('depth ≤ 0 is dropped as unreported', () => {
    const state = fold(
      snapshot(item('a', { depth: 0 }), item('b', { depth: 2 })),
    );
    expect(get(state, 'a')).not.toHaveProperty('depth');
    expect(get(state, 'b')?.depth).toBe(2);
  });

  test('upsert merges progress into a running child and a later snapshot keeps it', () => {
    const state = fold(
      snapshot(item('a', { title: 'Explore' })),
      { kind: 'upsert', item: item('a', { progress: 'Reading files' }) },
      snapshot(item('a', { title: 'Explore' })),
    );
    expect(get(state, 'a')).toMatchObject({
      title: 'Explore',
      progress: 'Reading files',
      status: 'running',
    });
  });

  test('the latest tool survives omitted updates, snapshots, settlement and cold replay', () => {
    const updated = fold(
      snapshot(item('a'), item('b', { latestTool: 'Bash' })),
      { kind: 'upsert', item: item('a', { latestTool: ' Read ' }) },
      { kind: 'upsert', item: item('a', { progress: 'Checking sources' }) },
      snapshot(item('a'), item('b')),
    );
    expect(get(updated, 'a')).toMatchObject({
      latestTool: 'Read',
      progress: 'Checking sources',
    });
    const settled = applyChildWorkDelta(updated, settle('a', 'completed'));
    const replay = childWorkSettleFromItem(get(settled, 'a')!);
    expect(replay).toMatchObject({ identity: { latestTool: 'Read' } });
    expect(get(fold(replay!), 'a')).toEqual(get(settled, 'a'));
    expect(
      applyChildWorkDelta(settled, {
        kind: 'upsert',
        item: item('a', { latestTool: 'Write' }),
      }),
    ).toBe(settled);
    expect(get(applyChildWorkDelta(settled, snapshot()), 'b')).toMatchObject({
      status: 'unresolved',
      latestTool: 'Bash',
    });
  });

  test.each(['', '   ', 'x'.repeat(CHILD_WORK_TOOL_NAME_MAX_CHARS + 1)])(
    'an empty or overlong tool name is unreported (%j)',
    (latestTool) => {
      expect(
        get(fold(snapshot(item('a', { latestTool }))), 'a'),
      ).not.toHaveProperty('latestTool');
    },
  );

  test('a tool name at the contract bound is retained', () => {
    const latestTool = 'x'.repeat(CHILD_WORK_TOOL_NAME_MAX_CHARS);
    expect(
      get(fold(snapshot(item('a', { latestTool }))), 'a')?.latestTool,
    ).toBe(latestTool);
  });

  test('a no-op delta returns the same reference', () => {
    const state = fold(snapshot(item('a')));
    expect(applyChildWorkDelta(state, snapshot(item('a')))).toBe(state);
    const notReported = applyChildWorkDelta(state, {
      kind: 'not-reported',
      reporterThreadId: REPORTER,
      reason: 'r',
    });
    expect(
      applyChildWorkDelta(notReported, {
        kind: 'not-reported',
        reporterThreadId: REPORTER,
        reason: 'r',
      }),
    ).toBe(notReported);
  });

  test('the running set per reporter is bounded', () => {
    const many = Array.from(
      { length: CHILD_WORK_ITEMS_MAX_PER_REPORTER + 5 },
      (_, i) => item(`c${i}`),
    );
    const state = fold(snapshot(...many));
    expect(childWorkForReporter(state, REPORTER)).toHaveLength(
      CHILD_WORK_ITEMS_MAX_PER_REPORTER,
    );
    expect(
      applyChildWorkDelta(state, { kind: 'upsert', item: item('extra') }),
    ).toBe(state);
  });

  test('a settle identity cannot re-key the child', () => {
    const state = fold(
      snapshot(item('a')),
      settle('a', 'completed', {
        identity: { childId: 'evil' } as never,
      }),
    );
    expect(get(state, 'a')?.childId).toBe('a');
  });

  test('forgetChildWorkReporter drops the reporter only', () => {
    const other = { ...item('z'), reporterThreadId: 'thread-2' };
    const state = fold(snapshot(item('a')), {
      kind: 'snapshot',
      producer: 'engine-subagent',
      reporterThreadId: 'thread-2',
      running: [other],
    });
    const forgotten = forgetChildWorkReporter(state, REPORTER);
    expect(childWorkForReporter(forgotten, REPORTER)).toEqual([]);
    expect(childWorkForReporter(forgotten, 'thread-2')).toHaveLength(1);
  });
});

describe('projectDelegateChildWork', () => {
  const base = {
    threadId: 'del-1',
    createdAt: '2026-09-23T10:00:00.000Z',
  };
  const endedAt = '2026-09-23T10:05:00.000Z';

  // A delegate whose latest reply stopped at the engine's output limit is a
  // finished child, but not a whole one: the item carries it beside the
  // status, and a surface words it "Cut off".
  test('a finished delegate whose latest turn was cut off carries cutOff, and a running or whole one does not', () => {
    const delegation = { taskId: 'del-1', parentTaskId: 'chat-1' };
    const finished = {
      ...base,
      hasActiveTurn: false,
      lifecycleState: 'completed',
      delegation,
    };
    const cutOff = projectDelegateChildWork({
      ...finished,
      lastTurnCutOff: 'max-tokens',
    });
    expect(cutOff).toMatchObject({ status: 'completed', cutOff: true });
    expect(childWorkCutOff(cutOff!)).toBe(true);
    expect(projectDelegateChildWork(finished)).not.toHaveProperty('cutOff');
    expect(
      projectDelegateChildWork({
        ...finished,
        hasActiveTurn: true,
        lifecycleState: 'running',
        lastTurnCutOff: 'max-tokens',
      }),
    ).not.toHaveProperty('cutOff');
  });

  test('a delegate with a parent is a running child of that parent while its turn is open', () => {
    expect(
      projectDelegateChildWork(
        {
          ...base,
          conversationId: 'conv-1',
          hasActiveTurn: true,
          lifecycleState: 'running',
          delegation: {
            taskId: 'del-1',
            parentTaskId: 'chat-1',
            title: 'Review the diff',
            targetId: 'reviewer',
          },
        },
        { depth: 2 },
      ),
    ).toEqual({
      producer: 'station-delegate',
      reporterThreadId: 'del-1',
      childId: 'del-1',
      status: 'running',
      parent: { taskId: 'chat-1' },
      depth: 2,
      title: 'Review the diff',
      kindLabel: 'reviewer',
      result: {
        handle: {
          kind: 'session',
          threadId: 'del-1',
          conversationId: 'conv-1',
        },
      },
      startedAt: '2026-09-23T10:00:00.000Z',
      controls: { stop: 'delegate-interrupt' },
    });
  });

  test('depth is only what the launch recorded: absent and non-positive stay absent', () => {
    const source = {
      ...base,
      hasActiveTurn: true,
      delegation: { taskId: 'del-1', parentTaskId: 'chat-1' },
    };
    expect(projectDelegateChildWork(source)).not.toHaveProperty('depth');
    expect(projectDelegateChildWork(source, { depth: 0 })).not.toHaveProperty(
      'depth',
    );
  });

  test('a CLI delegate with no parent is a root-level child (no parent)', () => {
    const child = projectDelegateChildWork(
      {
        ...base,
        hasActiveTurn: false,
        lifecycleState: 'completed',
        delegation: { taskId: 'del-1' },
      },
      { endedAt },
    );
    expect(child).toMatchObject({ status: 'completed', endedAt });
    expect(child).not.toHaveProperty('parent');
  });

  test('#2459: a finished delegate with no terminal time has no end — and a running one never has one', () => {
    const settled = projectDelegateChildWork({
      ...base,
      hasActiveTurn: false,
      lifecycleState: 'completed',
      delegation: { taskId: 'del-1' },
    });
    expect(settled).not.toHaveProperty('endedAt');
    const running = projectDelegateChildWork(
      {
        ...base,
        hasActiveTurn: true,
        delegation: { taskId: 'del-1' },
      },
      { endedAt },
    );
    expect(running).not.toHaveProperty('endedAt');
  });

  test('terminal status derives from lifecycle; no terminal lifecycle is unresolved', () => {
    const status = (lifecycleState: string) =>
      projectDelegateChildWork({
        ...base,
        hasActiveTurn: false,
        lifecycleState,
        delegation: { taskId: 'del-1', parentTaskId: 'chat-1' },
      })?.status;
    expect(status('failed')).toBe('failed');
    expect(status('canceled')).toBe('cancelled');
    expect(status('needs_input')).toBe('unresolved');
  });

  test('a peer delegation carries no local stop control and no local session handle', () => {
    const peer = projectDelegateChildWork({
      ...base,
      hasActiveTurn: true,
      delegation: {
        taskId: 'del-1',
        parentTaskId: 'chat-1',
        environmentKind: 'peer',
      },
    });
    expect(peer).not.toHaveProperty('controls');
    expect(peer).not.toHaveProperty('result');
  });

  test('a session that is not a delegate projects nothing', () => {
    expect(projectDelegateChildWork({ ...base, hasActiveTurn: true })).toBe(
      undefined,
    );
  });
});

describe('cutChildWorkText', () => {
  test('flags a cut only when text follows the last allowed surrogate pair', () => {
    const text = '😀🚀';
    expect(cutChildWorkText(text, 2)).toStrictEqual({ text });
    expect(cutChildWorkText('😀🚀🌙', 2)).toStrictEqual({
      text,
      truncated: true,
    });
  });

  test.each([
    ['\ud800x\udc00😀', 3, '\ud800x\udc00'],
    ['😀x', 0, ''],
    ['😀x', 1.5, '😀'],
    ['a😀xy', -1, 'a😀x'],
    ['x', Number.NaN, ''],
  ] as const)('cuts %j at %s code points', (input, max, text) => {
    expect(cutChildWorkText(input, max)).toStrictEqual({
      text,
      truncated: true,
    });
  });
});

describe('#3163 a child’s own model and transcript identity', () => {
  const SESSION = '00000000-0000-4000-8000-000000000003';
  const fold = (...deltas: ChildWorkDelta[]) =>
    childWorkForReporter(
      deltas.reduce(applyChildWorkDelta, createEmptyChildWorkRegistry()),
      REPORTER,
    );

  test('a reported model survives a later listing that omits it, and the settle keeps it', () => {
    const model = {
      id: 'claude-sonnet-4-5',
      source: 'subagent-reply',
    } as const;
    const [settled] = fold(
      snapshot(item('a')),
      { kind: 'upsert', item: item('a', { model }) },
      snapshot(item('a')),
      settle('a', 'completed'),
    );
    expect(settled).toMatchObject({ status: 'completed', model });
  });

  test.each([
    ['a synthetic reply', { id: '<synthetic>', source: 'subagent-reply' }],
    ['an empty id', { id: '  ', source: 'spawn-result' }],
    ['an over-long id', { id: 'm'.repeat(201), source: 'child-thread' }],
    ['an unknown source', { id: 'gpt-5.5', source: 'parent-session' }],
  ])('%s is not a model', (_label, model) => {
    const [only] = fold(
      snapshot(item('a', { model: model as ChildWorkItem['model'] })),
    );
    expect(only.model).toBeUndefined();
  });

  test.each([
    [
      'a path-like agent id',
      { sessionId: SESSION, agentId: '../../etc/passwd' },
    ],
    ['a non-UUID session', { sessionId: '../x', agentId: 'a1' }],
    [
      'an unknown kind',
      { kind: 'transcript-file', sessionId: SESSION, agentId: 'a1' },
    ],
  ])('%s is not a transcript ref', (_label, ref) => {
    const [only] = fold(
      snapshot(
        item('a', {
          transcript: {
            kind: 'claude-subagent',
            ...ref,
          } as ChildWorkItem['transcript'],
        }),
      ),
    );
    expect(only.transcript).toBeUndefined();
  });

  test('a well-formed ref is kept', () => {
    const transcript = {
      kind: 'claude-subagent',
      sessionId: SESSION,
      agentId: 'a3849bb64b339db79',
    } as const;
    expect(fold(snapshot(item('a', { transcript })))[0].transcript).toEqual(
      transcript,
    );
  });

  const CODEX_THREAD = '01a15c8b-3a97-7700-ab44-0d4e19ca09dd';

  test.each([
    [
      'a bare thread ref',
      { kind: 'codex-thread', threadId: CODEX_THREAD },
      { kind: 'codex-thread', threadId: CODEX_THREAD },
    ],
    [
      'a POSIX config home',
      { kind: 'codex-thread', threadId: CODEX_THREAD, configHome: '/h/.codex' },
      { kind: 'codex-thread', threadId: CODEX_THREAD, configHome: '/h/.codex' },
    ],
    [
      'a Windows config home',
      {
        kind: 'codex-thread',
        threadId: CODEX_THREAD,
        configHome: 'C:\\Users\\b\\.codex',
      },
      {
        kind: 'codex-thread',
        threadId: CODEX_THREAD,
        configHome: 'C:\\Users\\b\\.codex',
      },
    ],
    [
      'a ref carrying members of another kind',
      {
        kind: 'codex-thread',
        threadId: CODEX_THREAD,
        sessionId: SESSION,
        path: '/etc/passwd',
      },
      { kind: 'codex-thread', threadId: CODEX_THREAD },
    ],
  ])(
    'a Codex thread ref: %s is kept, and only its own members',
    (_label, raw, kept) => {
      expect(parseChildWorkTranscriptRef(raw)).toEqual(kept);
      expect(
        fold(
          snapshot(
            item('a', { transcript: raw as ChildWorkItem['transcript'] }),
          ),
        )[0].transcript,
      ).toEqual(kept);
    },
  );

  test.each([
    ['a path-like thread id', { threadId: '../../sessions/x' }],
    ['a rollout file name', { threadId: `rollout-${CODEX_THREAD}.jsonl` }],
    ['a missing thread id', {}],
    ['a numeric thread id', { threadId: 7 }],
    [
      'a relative config home',
      { threadId: CODEX_THREAD, configHome: '.codex' },
    ],
    [
      'a config home with NUL',
      { threadId: CODEX_THREAD, configHome: '/h/\0/.codex' },
    ],
    ['a non-string config home', { threadId: CODEX_THREAD, configHome: 1 }],
  ])('a Codex thread ref with %s is not a ref', (_label, ref) => {
    const raw = { kind: 'codex-thread', ...ref };
    expect(parseChildWorkTranscriptRef(raw)).toBeUndefined();
    expect(
      fold(
        snapshot(item('a', { transcript: raw as ChildWorkItem['transcript'] })),
      )[0].transcript,
    ).toBeUndefined();
  });

  test('a Claude ref is not read as a Codex one, or the reverse', () => {
    expect(
      parseChildWorkTranscriptRef({
        kind: 'codex-thread',
        sessionId: SESSION,
        agentId: 'a1',
      }),
    ).toBeUndefined();
    expect(
      parseChildWorkTranscriptRef({
        kind: 'claude-subagent',
        threadId: CODEX_THREAD,
      }),
    ).toBeUndefined();
  });
});

describe('interrupted: the engine process ended under a running child', () => {
  const interrupt = (childId: string) =>
    settle(childId, 'unresolved', { endedBy: 'engine-exit' });

  test('the wire statuses stay the set released clients know', () => {
    // An older client labels and counts children by this set; a status it
    // does not know rendered blank and crashed its roster count. An
    // interruption therefore rides on `unresolved` as `endedBy`.
    expect([...CHILD_WORK_STATUSES]).toEqual([
      'running',
      'completed',
      'failed',
      'cancelled',
      'stopped-unconfirmed',
      'unresolved',
    ]);
  });

  test('reads as interrupted, and only on an unresolved child', () => {
    const state = fold(snapshot(item('a')), interrupt('a'));
    expect(get(state, 'a')).toMatchObject({
      status: 'unresolved',
      endedBy: 'engine-exit',
    });
    expect(childWorkDisplayStatus(get(state, 'a'))).toBe('interrupted');
    // A bare unresolved is still "No result".
    expect(
      childWorkDisplayStatus(
        get(fold(snapshot(item('b')), settle('b', 'unresolved')), 'b'),
      ),
    ).toBe('unresolved');
    // The marker means nothing on another status, so it is dropped.
    const completed = get(
      fold(
        snapshot(item('c')),
        settle('c', 'completed', { endedBy: 'engine-exit' }),
      ),
      'c',
    );
    expect(completed.endedBy).toBeUndefined();
    expect(childWorkDisplayStatus(completed)).toBe('completed');
  });

  test('is sticky: a later report cannot overwrite an observed interruption', () => {
    const interrupted = fold(
      snapshot(item('a')),
      interrupt('a'),
      settle('a', 'completed', { result: { summary: 'late' } }),
      settle('a', 'failed'),
      snapshot(item('a')),
      { kind: 'upsert', item: item('a') },
    );
    expect(get(interrupted, 'a')).toMatchObject({
      status: 'unresolved',
      endedBy: 'engine-exit',
    });
    // As for every sticky terminal, a later settle may only fill what is
    // absent (here a summary); the outcome itself stays.
    // ...where a later outcome still corrects a bare unresolved one.
    const unresolved = fold(
      snapshot(item('a')),
      settle('a', 'unresolved'),
      settle('a', 'completed'),
    );
    expect(get(unresolved, 'a')).toMatchObject({ status: 'completed' });
  });

  test('an engine exit after a bare unresolved records the interruption', () => {
    const state = fold(
      snapshot(item('a')),
      settle('a', 'unresolved'),
      interrupt('a'),
    );
    expect(childWorkDisplayStatus(get(state, 'a'))).toBe('interrupted');
  });

  test('replays from a stored item as the same settle', () => {
    const stored = get(fold(snapshot(item('a')), interrupt('a')), 'a');
    const replay = childWorkSettleFromItem(stored);
    expect(replay).toMatchObject({
      kind: 'settle',
      status: 'unresolved',
      endedBy: 'engine-exit',
    });
    expect(get(fold(replay!, settle('a', 'completed')), 'a')).toMatchObject({
      status: 'unresolved',
      endedBy: 'engine-exit',
    });
  });
});

describe('child work kind', () => {
  const base = {
    producer: 'engine-subagent' as const,
    reporterThreadId: 'thread-1',
    childId: 'bash-1',
    status: 'running' as const,
    title: 'Push',
  };

  test('a reported kind survives the reducer; an unknown one is dropped', () => {
    const fold = (item: Record<string, unknown>) =>
      Object.values(
        applyChildWorkDelta(createEmptyChildWorkRegistry(), {
          kind: 'snapshot',
          producer: 'engine-subagent',
          reporterThreadId: 'thread-1',
          running: [item as never],
        }).items,
      )[0];
    expect(fold({ ...base, workKind: 'command' })?.workKind).toBe('command');
    expect(fold({ ...base, workKind: 'daemon' })?.workKind).toBeUndefined();
  });

  test('history without a kind reads a raw local_bash label as a command, anything else as an agent', () => {
    expect(childWorkKindOf({ workKind: 'monitor' })).toBe('monitor');
    expect(childWorkKindOf({ kindLabel: 'local_bash' })).toBe('command');
    expect(childWorkKindOf({ kindLabel: 'Explore' })).toBe('agent');
    expect(childWorkKindOf({})).toBe('agent');
  });
});
