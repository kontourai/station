import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import type {
  LandingTaxSummary,
  UsageCoverage,
  UsageReceipt,
} from '@kontourai/station-contracts/usage-rollup';
import { describe, expect, test } from 'vitest';
import { createAnalyticsRoutes } from '../../routes/operations/analytics.js';
import { computeLandingTax } from '../landing-tax.js';
import { UsageRollupService } from '../usage-rollup-service.js';

const WINDOW = { from: '2026-12-12', to: '2026-12-25' };

function receipt(overrides: Partial<UsageReceipt>): UsageReceipt {
  return {
    id: overrides.id ?? 'r-1',
    stationId: 'local',
    provider: 'claude',
    taskId: 'task-1',
    turnId: 'turn-1',
    occurredAt: '2026-12-20T10:00:00.000Z',
    observedAt: '2026-12-20T10:00:01.000Z',
    inputTokens: 1_000,
    outputTokens: 500,
    pricing: { status: 'unpriced' },
    ...overrides,
  };
}

const COMPLETE_COVERAGE: UsageCoverage = {
  stationId: 'local',
  state: 'complete',
  window: WINDOW,
};

describe('Landing Tax % analytics', () => {
  test('computes pre-PR vs post-PR split, landingTaxRatio, deadBranchTokens, tokensPerMergedPr, and trigger breakdown', () => {
    const summary = computeLandingTax({
      window: WINDOW,
      coverage: [COMPLETE_COVERAGE],
      receipts: [
        // task-merged: 1500 pre-PR (user), 500 post-PR (ci_failure) -> total 2000, ratio 0.25
        receipt({
          id: 'r-1',
          taskId: 'task-merged',
          turnId: 't-pre',
          occurredAt: '2026-12-20T10:00:00.000Z',
          inputTokens: 1_000,
          outputTokens: 500,
        }),
        receipt({
          id: 'r-2',
          taskId: 'task-merged',
          turnId: 't-ci',
          occurredAt: '2026-12-20T12:00:00.000Z',
          inputTokens: 400,
          outputTokens: 100,
        }),
        // task-dead: closed_unmerged, 1000 pre-PR + 3000 post-PR (git_conflict + poll) -> deadBranchTokens += 4000
        receipt({
          id: 'r-3',
          taskId: 'task-dead',
          turnId: 't-d1',
          occurredAt: '2026-12-21T09:00:00.000Z',
          inputTokens: 800,
          outputTokens: 200,
        }),
        receipt({
          id: 'r-4',
          taskId: 'task-dead',
          turnId: 't-d2',
          occurredAt: '2026-12-21T11:00:00.000Z',
          inputTokens: 1_500,
          outputTokens: 500,
        }),
        receipt({
          id: 'r-5',
          taskId: 'task-dead',
          turnId: 't-d3',
          occurredAt: '2026-12-21T12:00:00.000Z',
          inputTokens: 900,
          outputTokens: 100,
        }),
        // task-stale: open + staleDirty -> deadBranchTokens += 1000
        receipt({
          id: 'r-6',
          taskId: 'task-stale',
          turnId: 't-s1',
          occurredAt: '2026-12-22T12:00:00.000Z',
          inputTokens: 700,
          outputTokens: 300,
        }),
      ],
      milestones: [
        {
          taskId: 'task-merged',
          prFirstOpenedAt: '2026-12-20T11:00:00.000Z',
          prTerminalState: 'merged',
          turnTriggers: { 't-pre': 'user', 't-ci': 'ci_failure' },
        },
        {
          taskId: 'task-dead',
          prFirstOpenedAt: '2026-12-21T10:00:00.000Z',
          prTerminalState: 'closed_unmerged',
          turnTriggers: {
            't-d1': 'user',
            't-d2': 'git_conflict',
            't-d3': 'poll',
          },
        },
        {
          taskId: 'task-stale',
          prFirstOpenedAt: '2026-12-22T10:00:00.000Z',
          prTerminalState: 'open',
          staleDirty: true,
        },
      ],
    });

    expect(summary.prePrOpenTokens).toBe(2_500);
    expect(summary.postPrOpenTokens).toBe(4_500);
    expect(summary.totalTaskTokens).toBe(7_000);
    expect(summary.landingTaxRatio).toBeCloseTo(4_500 / 7_000, 6);
    expect(summary.deadBranchTokens).toBe(5_000);
    expect(summary.tokensPerMergedPr).toBe(7_000);
    expect(summary.mergedPrCount).toBe(1);
    expect(summary.closedUnmergedPrCount).toBe(1);
    expect(summary.openPrCount).toBe(1);
    expect(summary.staleDirtyPrCount).toBe(1);
    expect(summary.tokensByTrigger).toEqual({
      user: 2_500,
      ci_failure: 500,
      git_conflict: 2_000,
      poll: 1_000,
    });
    const mergedTask = summary.tasks.find((t) => t.taskId === 'task-merged')!;
    expect(mergedTask.landingTaxRatio).toBeCloseTo(0.25, 6);
  });

  test('unknown and partial coverage stay honest and never report missing data as 0', () => {
    const empty = computeLandingTax({
      window: WINDOW,
      coverage: [
        {
          stationId: 'local',
          state: 'unknown',
          reason: 'no indexed usage observations',
          window: WINDOW,
        },
      ],
      receipts: [],
      milestones: [],
    });
    expect(empty.landingTaxRatio).toBeUndefined();
    expect(empty.deadBranchTokens).toBeUndefined();
    expect(empty.tokensPerMergedPr).toBeUndefined();
    expect(empty.totalTaskTokens).toBeUndefined();

    // Receipt missing tokens and receipt missing timestamp downgrade complete -> partial
    const partial = computeLandingTax({
      window: WINDOW,
      coverage: [COMPLETE_COVERAGE],
      receipts: [
        receipt({
          id: 'r-no-tokens',
          taskId: 'task-a',
          inputTokens: undefined,
          outputTokens: undefined,
        }),
        receipt({
          id: 'r-no-time',
          taskId: 'task-a',
          occurredAt: undefined,
          observedAt: undefined,
          inputTokens: 500,
          outputTokens: 500,
        }),
      ],
      milestones: [
        {
          taskId: 'task-a',
          prFirstOpenedAt: '2026-12-20T11:00:00.000Z',
          prTerminalState: 'open',
        },
      ],
    });
    expect(partial.coverage[0]!.state).toBe('partial');
    expect(partial.landingTaxRatio).toBeUndefined();
    expect(partial.tokensPerMergedPr).toBeUndefined();
    expect(partial.totalTaskTokens).toBe(1_000);
  });

  test('GET /landing-tax enforces read authority and returns LandingTaxSummary', async () => {
    const rollup = new UsageRollupService([
      {
        stationId: 'local',
        read: async () => ({
          receipts: [
            receipt({
              id: 'r-1',
              taskId: 'task-1',
              occurredAt: '2026-12-20T09:00:00.000Z',
              inputTokens: 600,
              outputTokens: 400,
            }),
            receipt({
              id: 'r-2',
              taskId: 'task-1',
              occurredAt: '2026-12-20T12:00:00.000Z',
              inputTokens: 600,
              outputTokens: 400,
            }),
          ],
          aggregateReceipts: [
            receipt({
              id: 'r-1',
              taskId: 'task-1',
              occurredAt: '2026-12-20T09:00:00.000Z',
              inputTokens: 600,
              outputTokens: 400,
            }),
            receipt({
              id: 'r-2',
              taskId: 'task-1',
              occurredAt: '2026-12-20T12:00:00.000Z',
              inputTokens: 600,
              outputTokens: 400,
            }),
          ],
          coverage: COMPLETE_COVERAGE,
        }),
      },
    ]);

    let authorized = false;
    const app = createAnalyticsRoutes(
      undefined,
      rollup,
      () =>
        authorized
          ? sessionReadAuthorityFromRequest('local-user', undefined, undefined)
          : (undefined as never),
      undefined,
      'local',
      undefined,
      undefined,
      undefined,
      undefined,
      () => [
        {
          taskId: 'task-1',
          prFirstOpenedAt: '2026-12-20T11:00:00.000Z',
          prTerminalState: 'merged',
        },
      ],
    );

    const denied = await app.request('/landing-tax?days=14');
    expect(denied.status).toBe(403);

    authorized = true;
    const ok = await app.request('/landing-tax?days=14');
    expect(ok.status).toBe(200);
    const json = (await ok.json()) as {
      success: boolean;
      data: LandingTaxSummary;
    };
    expect(json.success).toBe(true);
    expect(json.data.landingTaxRatio).toBeCloseTo(0.5, 6);
    expect(json.data.tokensPerMergedPr).toBe(2_000);
    expect(json.data.deadBranchTokens).toBe(0);
  });
});
