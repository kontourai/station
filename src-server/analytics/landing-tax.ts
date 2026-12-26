import type {
  LinkedPullRequestSnapshot,
  PullRequestLinkIdentity,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import { pullRequestFeedbackKey } from '@kontourai/station-contracts/pull-request-feedback';
import type { UsageReceipt } from '@kontourai/station-contracts/usage-rollup';
import { providerUsageScope } from '@kontourai/station-shared/usage-fold';

type KeptPullRequest = PullRequestLinkIdentity & { taskId: string };

/** Local, read-only snapshot join. Never refresh a forge or expose Task IDs here. */
export function landingOverhead(
  receipts: readonly UsageReceipt[],
  keeps: readonly KeptPullRequest[],
  snapshots: ReadonlyMap<string, LinkedPullRequestSnapshot>,
) {
  const byTask = new Map<string, Set<string>>();
  for (const keep of keeps) {
    const keys = byTask.get(keep.taskId) ?? new Set<string>();
    keys.add(pullRequestFeedbackKey(keep));
    byTask.set(keep.taskId, keys);
  }
  let pre = 0,
    post = 0,
    unmatched = 0,
    unsupported = 0,
    attributed = 0,
    afterClose = 0;
  const merged = new Set<string>(),
    closed = new Set<string>();
  let closedUnmergedTokens = 0;
  for (const r of receipts) {
    // A separate cost-only observation carries no token evidence.
    if (
      r.reportedCost &&
      r.inputTokens === undefined &&
      r.outputTokens === undefined
    )
      continue;
    if (
      providerUsageScope(r.provider) !== 'per-turn' ||
      r.inputTokens === undefined ||
      r.outputTokens === undefined ||
      !r.occurredAt ||
      !Number.isFinite(Date.parse(r.occurredAt))
    ) {
      unsupported++;
      continue;
    }
    const keys = r.taskId ? byTask.get(r.taskId) : undefined;
    const key = keys?.size === 1 ? [...keys][0] : undefined;
    const snapshot = key ? snapshots.get(key) : undefined;
    const opened = Date.parse(snapshot?.createdAt ?? '');
    const state = snapshot?.pullRequestState;
    const end =
      state === 'OPEN'
        ? Infinity
        : Date.parse(
            (state === 'MERGED' ? snapshot?.mergedAt : snapshot?.closedAt) ??
              '',
          );
    if (
      !key ||
      !snapshot ||
      !Number.isFinite(opened) ||
      !['OPEN', 'MERGED', 'CLOSED'].includes(state ?? '') ||
      !(end >= opened)
    ) {
      unmatched++;
      continue;
    }
    const at = Date.parse(r.occurredAt);
    if (at > end) {
      afterClose++;
      continue;
    }
    const tokens = r.inputTokens + r.outputTokens;
    if (at < opened) pre += tokens;
    else post += tokens;
    attributed++;
    if (state === 'MERGED') merged.add(key);
    if (state === 'CLOSED') {
      closed.add(key);
      closedUnmergedTokens += tokens;
    }
  }
  return {
    attributedReceipts: attributed,
    unmatchedReceipts: unmatched,
    unsupportedReceipts: unsupported,
    afterCloseReceipts: afterClose,
    observedMergedPrs: merged.size,
    observedClosedUnmergedPrs: closed.size,
    ...(attributed
      ? { prePrOpenTokens: pre, postPrOpenTokens: post, closedUnmergedTokens }
      : {}),
    ...(pre + post > 0 ? { landingTaxRatio: post / (pre + post) } : {}),
  };
}
