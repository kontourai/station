import { formatUsdBreakdown } from '../../lib/cost-formatting';
import { modelOptionLabel } from '../../utils/modelCapabilities';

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

export function getTopUsageEntries<T extends Record<string, any>>(
  items: T,
  limit = 5,
): Array<[string, any]> {
  return Object.entries(items)
    .sort(([, a], [, b]) => (b as any).messages - (a as any).messages)
    .slice(0, limit);
}

export function getUsageModelDisplayName(
  models: any[],
  modelId: string,
): string {
  const modelInfo = models.find(
    (model) => model.id === modelId || model.originalId === modelId,
  );
  return (modelInfo && modelOptionLabel(modelInfo)) || modelId;
}

export function getAgentModelBreakdown({
  agentStats,
  models,
}: {
  agentStats: any;
  models: any[];
}) {
  if (!agentStats.models) {
    return [];
  }

  return Object.entries(agentStats.models)
    .map(([modelId, stats]: [string, any]) => ({
      modelId,
      displayName: getUsageModelDisplayName(models, modelId),
      messages: stats.messages,
      cost: stats.cost,
      reportedCostUsd: stats.reportedCostUsd,
      estimatedCostUsd: stats.estimatedCostUsd,
    }))
    .sort((a, b) => b.messages - a.messages);
}
