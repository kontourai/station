/**
 * Landing Tax % analytics: joins canonical `UsageReceipt` observations with
 * Task PR milestones (`prFirstOpenedAt`, `prTerminalState`, `staleDirty`,
 * and per-turn trigger tags `user` | `ci_failure` | `git_conflict` | `poll`)
 * to measure post-PR token efficiency honestly.
 *
 * Honesty contract: missing or unattributed data is NEVER reported as 0.
 * Ratios and token totals stay `undefined` whenever underlying coverage or
 * milestone evidence is absent, and partial splits downgrade coverage state.
 */

import type {
  LandingTaxSummary,
  LandingTaxTaskBreakdown,
  LandingTaxTaskMilestone,
  LandingTaxTurnTrigger,
  UsageCoverage,
  UsageReceipt,
} from '@kontourai/station-contracts/usage-rollup';

function receiptTokens(receipt: UsageReceipt): number | undefined {
  if (receipt.inputTokens === undefined && receipt.outputTokens === undefined) {
    return undefined;
  }
  return (receipt.inputTokens ?? 0) + (receipt.outputTokens ?? 0);
}

function receiptTimestampMs(receipt: UsageReceipt): number | undefined {
  const raw = receipt.occurredAt ?? receipt.observedAt;
  if (!raw) return undefined;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export interface ComputeLandingTaxInput {
  window: { from: string; to: string };
  receipts: readonly UsageReceipt[];
  coverage: readonly UsageCoverage[];
  milestones: readonly LandingTaxTaskMilestone[];
}

export function computeLandingTax(
  input: ComputeLandingTaxInput,
): LandingTaxSummary {
  const milestoneByTask = new Map<string, LandingTaxTaskMilestone>();
  for (const milestone of input.milestones) {
    milestoneByTask.set(milestone.taskId, milestone);
  }

  const receiptsByTask = new Map<string, UsageReceipt[]>();
  for (const receipt of input.receipts) {
    if (!receipt.taskId) continue;
    const list = receiptsByTask.get(receipt.taskId) ?? [];
    list.push(receipt);
    receiptsByTask.set(receipt.taskId, list);
  }

  const taskIds = new Set<string>([
    ...milestoneByTask.keys(),
    ...receiptsByTask.keys(),
  ]);

  let missingTimestampForSplit = false;
  let missingTokens = false;

  let totalPrePr: number | undefined;
  let totalPostPr: number | undefined;
  let totalPrTaskTokens: number | undefined;
  let totalAllTaskTokens: number | undefined;
  let deadBranchTokens: number | undefined;
  let observedDeadBranchTasks = 0;
  let mergedPrCount = 0;
  let closedUnmergedPrCount = 0;
  let openPrCount = 0;
  let staleDirtyPrCount = 0;

  const globalTokensByTrigger: Partial<Record<LandingTaxTurnTrigger, number>> =
    {};
  const tasks: LandingTaxTaskBreakdown[] = [];

  for (const taskId of [...taskIds].sort()) {
    const milestone = milestoneByTask.get(taskId);
    const taskReceipts = receiptsByTask.get(taskId) ?? [];

    const openedMs =
      milestone?.prFirstOpenedAt !== undefined &&
      Number.isFinite(Date.parse(milestone.prFirstOpenedAt))
        ? Date.parse(milestone.prFirstOpenedAt)
        : undefined;

    if (milestone?.prTerminalState === 'merged') mergedPrCount += 1;
    else if (milestone?.prTerminalState === 'closed_unmerged')
      closedUnmergedPrCount += 1;
    else if (milestone?.prTerminalState === 'open') {
      openPrCount += 1;
      if (milestone.staleDirty) staleDirtyPrCount += 1;
    }

    let taskTotal: number | undefined;
    let taskPre: number | undefined;
    let taskPost: number | undefined;
    const taskTriggers: Partial<Record<LandingTaxTurnTrigger, number>> = {};

    for (const receipt of taskReceipts) {
      const tokens = receiptTokens(receipt);
      if (tokens === undefined) {
        missingTokens = true;
        continue;
      }
      taskTotal = (taskTotal ?? 0) + tokens;
      if (openedMs !== undefined) {
        const ts = receiptTimestampMs(receipt);
        if (ts === undefined) {
          missingTimestampForSplit = true;
        } else if (ts < openedMs) {
          taskPre = (taskPre ?? 0) + tokens;
        } else {
          taskPost = (taskPost ?? 0) + tokens;
        }
      }
      const trigger =
        receipt.turnId && milestone?.turnTriggers
          ? milestone.turnTriggers[receipt.turnId]
          : undefined;
      if (trigger) {
        taskTriggers[trigger] = (taskTriggers[trigger] ?? 0) + tokens;
        globalTokensByTrigger[trigger] =
          (globalTokensByTrigger[trigger] ?? 0) + tokens;
      }
    }

    if (taskTotal !== undefined) {
      totalAllTaskTokens = (totalAllTaskTokens ?? 0) + taskTotal;
    }

    const hasPr =
      openedMs !== undefined || milestone?.prTerminalState !== undefined;
    if (hasPr && taskTotal !== undefined) {
      totalPrTaskTokens = (totalPrTaskTokens ?? 0) + taskTotal;
      if (openedMs !== undefined) {
        // When a task has both a valid prFirstOpenedAt and timestamped receipts,
        // a split side with zero receipts on that side is genuinely 0.
        if (taskPre !== undefined || taskPost !== undefined) {
          const pre = taskPre ?? 0;
          const post = taskPost ?? 0;
          taskPre = pre;
          taskPost = post;
          totalPrePr = (totalPrePr ?? 0) + pre;
          totalPostPr = (totalPostPr ?? 0) + post;
        }
      }
    }

    const isDeadBranch =
      milestone?.prTerminalState === 'closed_unmerged' ||
      (milestone?.prTerminalState === 'open' && milestone.staleDirty === true);
    if (isDeadBranch && taskTotal !== undefined) {
      observedDeadBranchTasks += 1;
      deadBranchTokens = (deadBranchTokens ?? 0) + taskTotal;
    }

    const taskRatio =
      openedMs !== undefined &&
      taskPost !== undefined &&
      taskTotal !== undefined &&
      taskTotal > 0
        ? taskPost / taskTotal
        : undefined;

    tasks.push({
      taskId,
      ...(milestone?.prFirstOpenedAt
        ? { prFirstOpenedAt: milestone.prFirstOpenedAt }
        : {}),
      ...(milestone?.prTerminalState
        ? { prTerminalState: milestone.prTerminalState }
        : {}),
      ...(milestone?.staleDirty ? { staleDirty: true } : {}),
      ...(taskPre !== undefined ? { prePrOpenTokens: taskPre } : {}),
      ...(taskPost !== undefined ? { postPrOpenTokens: taskPost } : {}),
      ...(taskTotal !== undefined ? { totalTaskTokens: taskTotal } : {}),
      ...(taskRatio !== undefined ? { landingTaxRatio: taskRatio } : {}),
      ...(Object.keys(taskTriggers).length > 0
        ? { tokensByTrigger: taskTriggers }
        : {}),
      receiptCount: taskReceipts.length,
    });
  }

  const coverage: UsageCoverage[] = input.coverage.map((entry) => {
    const reasons: string[] = [];
    if (entry.reason) reasons.push(entry.reason);
    if (missingTokens)
      reasons.push(
        'some receipts had no token counts and were excluded from sums',
      );
    if (missingTimestampForSplit)
      reasons.push(
        'some receipts had no timestamp and were excluded from pre/post-PR split',
      );
    if (
      (missingTokens || missingTimestampForSplit) &&
      entry.state === 'complete'
    ) {
      return {
        ...entry,
        state: 'partial' as const,
        reason: reasons.join('; '),
      };
    }
    return reasons.length > 0 && reasons.join('; ') !== entry.reason
      ? { ...entry, reason: reasons.join('; ') }
      : entry;
  });

  const hasKnownCoverage = coverage.some(
    (entry) => entry.state === 'complete' || entry.state === 'partial',
  );
  const splitDenominator =
    totalPrePr !== undefined && totalPostPr !== undefined
      ? totalPrePr + totalPostPr
      : undefined;
  const landingTaxRatio =
    totalPostPr !== undefined &&
    splitDenominator !== undefined &&
    splitDenominator > 0
      ? totalPostPr / splitDenominator
      : undefined;

  const tokensPerMergedPr =
    mergedPrCount > 0 && totalPrTaskTokens !== undefined
      ? totalPrTaskTokens / mergedPrCount
      : undefined;

  const finalDeadBranchTokens =
    observedDeadBranchTasks > 0
      ? deadBranchTokens
      : hasKnownCoverage &&
          totalPrTaskTokens !== undefined &&
          closedUnmergedPrCount === 0 &&
          staleDirtyPrCount === 0
        ? 0
        : undefined;

  return {
    window: input.window,
    coverage,
    ...(landingTaxRatio !== undefined ? { landingTaxRatio } : {}),
    ...(totalPrePr !== undefined ? { prePrOpenTokens: totalPrePr } : {}),
    ...(totalPostPr !== undefined ? { postPrOpenTokens: totalPostPr } : {}),
    ...(totalAllTaskTokens !== undefined
      ? { totalTaskTokens: totalAllTaskTokens }
      : {}),
    ...(finalDeadBranchTokens !== undefined
      ? { deadBranchTokens: finalDeadBranchTokens }
      : {}),
    ...(tokensPerMergedPr !== undefined ? { tokensPerMergedPr } : {}),
    mergedPrCount,
    closedUnmergedPrCount,
    openPrCount,
    staleDirtyPrCount,
    tokensByTrigger: globalTokensByTrigger,
    tasks,
  };
}
