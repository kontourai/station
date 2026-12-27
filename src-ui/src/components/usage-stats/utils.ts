import { formatUsdBreakdown } from '../../lib/cost-formatting';
import {
  modelIdLabels,
  modelOptionLabel,
  prettifyModelId,
} from '../../utils/modelCapabilities';

export function formatRecordedCost(
  stats: {
    cost?: number;
    reportedCostUsd?: number;
    estimatedCostUsd?: number;
  },
  showEstimates: boolean,
  fractionDigits?: number,
): string {
  return (
    formatUsdBreakdown(
      stats.reportedCostUsd,
      stats.estimatedCostUsd ?? legacyCostEstimate(stats),
      showEstimates,
      fractionDigits,
    ) ?? 'Not reported'
  );
}

export function legacyCostEstimate(stats: {
  cost?: number;
  reportedCostUsd?: number;
  estimatedCostUsd?: number;
}): number | undefined {
  return stats.reportedCostUsd === undefined &&
    stats.estimatedCostUsd === undefined
    ? stats.cost || undefined
    : undefined;
}

export function getTotalUsageConversations(lifetime: {
  totalConversations?: number;
  totalSessions?: number;
}): number {
  return lifetime.totalConversations ?? lifetime.totalSessions ?? 0;
}

export function getTopUsageEntries<T extends { messages: number }>(
  items: Record<string, T>,
  limit = 5,
): Array<[string, T]> {
  return Object.entries(items)
    .sort(([, a], [, b]) => b.messages - a.messages)
    .slice(0, limit);
}

type UsageModel = Parameters<typeof modelOptionLabel>[0] & {
  id: string;
  originalId?: string;
};
type ModelUsage = {
  messages: number;
  cost?: number;
  reportedCostUsd?: number;
  estimatedCostUsd?: number;
};

export function getUsageModelDisplayName(
  models: readonly UsageModel[],
  modelId: string,
): string {
  const modelInfo = models.find(
    (model) => model.id === modelId || model.originalId === modelId,
  );
  return modelInfo ? modelOptionLabel(modelInfo) : prettifyModelId(modelId);
}

/** The names in one list of recorded models; two that read alike stay apart. */
export const getUsageModelNames = (
  models: readonly UsageModel[],
  modelIds: readonly string[],
) => modelIdLabels(modelIds, (id) => getUsageModelDisplayName(models, id));

export function getAgentModelBreakdown({
  agentStats,
  models,
}: {
  agentStats: { models?: Record<string, ModelUsage> };
  models: readonly UsageModel[];
}) {
  if (!agentStats.models) {
    return [];
  }

  const nameOf = getUsageModelNames(models, Object.keys(agentStats.models));
  return Object.entries(agentStats.models)
    .map(([modelId, stats]) => ({
      modelId,
      displayName: nameOf(modelId),
      messages: stats.messages,
      cost: stats.cost,
      reportedCostUsd: stats.reportedCostUsd,
      estimatedCostUsd: stats.estimatedCostUsd,
    }))
    .sort((a, b) => b.messages - a.messages);
}
