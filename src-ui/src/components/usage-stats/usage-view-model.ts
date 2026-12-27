import { defaultStorage } from '@kontourai/station-connect';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { UsageRollupRow } from '@kontourai/station-contracts/usage-rollup';
import type { UsageRollupQuery } from '@kontourai/station-sdk/usage-rollup-query';
import { formatCostBuckets } from '../../lib/cost-formatting';
import { modelIdLabels } from '../../utils/modelCapabilities';

export const groupLabels = {
  day: 'Day',
  model: 'Model',
  provider: 'Provider',
  project: 'Project',
  agent: 'Agent',
  station: 'Station',
  conversation: 'Conversation',
  task: 'Task',
  connection: 'Connection',
} as const;
export type UsageGroup = keyof typeof groupLabels;

export const usageMeasures = {
  tokens: 'Tokens',
  inputTokens: 'Input tokens',
  outputTokens: 'Output tokens',
  reportedCost: 'Reported cost',
  estimatedCost: 'Estimated cost',
} as const;
export type UsageMeasure = keyof typeof usageMeasures;

export interface UsageViewDefinition {
  days: UsageRollupQuery['days'];
  groupBy: UsageGroup;
  measure: UsageMeasure;
  splitBy: '' | 'provider';
  projectSlug: string;
  chart: 'bars' | 'table';
}

export interface SavedUsageView extends UsageViewDefinition {
  id: string;
  name: string;
}

export const usagePeriods = [7, 14, 30] as const;
export const usagePresets = [
  'day',
  'model',
  'provider',
  'project',
  'agent',
] as const;
const dayLabel = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
export const defaultUsageView: UsageViewDefinition = {
  days: 14,
  groupBy: 'day',
  measure: 'tokens',
  splitBy: '',
  projectSlug: '',
  chart: 'bars',
};

function isSavedView(value: unknown): value is SavedUsageView {
  if (typeof value !== 'object' || value === null) return false;
  const view = value as Record<string, unknown>;
  return (
    typeof view.id === 'string' &&
    view.id.startsWith('saved-') &&
    typeof view.name === 'string' &&
    Boolean(view.name.trim()) &&
    typeof view.projectSlug === 'string' &&
    usagePeriods.some((period) => period === view.days) &&
    typeof view.groupBy === 'string' &&
    Object.hasOwn(groupLabels, view.groupBy) &&
    typeof view.measure === 'string' &&
    Object.hasOwn(usageMeasures, view.measure) &&
    (view.splitBy === '' || view.splitBy === 'provider') &&
    (view.chart === 'bars' || view.chart === 'table')
  );
}

function parseSavedUsageViews(raw: string | null): SavedUsageView[] {
  try {
    const value: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(value) ? value.filter(isSavedView) : [];
  } catch {
    return [];
  }
}

function savedViewsKey(personOnStation: string): string {
  return `station-usage-views:${personOnStation}`;
}

export function readPersonalUsageViews(
  personOnStation: string,
): SavedUsageView[] {
  const key = savedViewsKey(personOnStation);
  const current = defaultStorage.get(key);
  if (current !== null) return parseSavedUsageViews(current);

  try {
    const legacyPrefix = `${key}|grant=`;
    const views = new Map<string, SavedUsageView>();
    for (const legacyKey of Object.keys(window.localStorage)) {
      if (!legacyKey.startsWith(legacyPrefix)) continue;
      for (const view of parseSavedUsageViews(defaultStorage.get(legacyKey)))
        if (!views.has(view.id)) views.set(view.id, view);
    }
    return [...views.values()];
  } catch {
    return [];
  }
}

export function writePersonalUsageViews(
  personOnStation: string,
  views: SavedUsageView[],
): boolean {
  const key = savedViewsKey(personOnStation);
  const value = JSON.stringify(views);
  defaultStorage.set(key, value);
  return defaultStorage.get(key) === value;
}

/** The label of each row in one list; two models that read alike stay apart. */
export function usageGroupLabels(
  rows: readonly UsageRollupRow[],
  group: UsageGroup,
): (row: UsageRollupRow) => string {
  const keyOf = (row: UsageRollupRow) => row.key.slice(group.length + 1);
  const modelName = modelIdLabels(group === 'model' ? rows.map(keyOf) : []);
  return (row) => {
    if (group === 'agent')
      return row.agentName ?? row.agentId ?? 'Unattributed';
    const key = keyOf(row);
    if (key === 'unattributed' || key === 'null') return 'Unattributed';
    if (group === 'day' && Number.isFinite(Date.parse(key)))
      return dayLabel.format(new Date(key));
    if (group === 'provider') return engineDisplayLabel(key) ?? key;
    if (group === 'model') return modelName(key);
    return group === 'connection' && key.startsWith('"')
      ? JSON.parse(key)
      : key;
  };
}

export function usageRowCost(row: UsageRollupRow, showEstimates: boolean) {
  return (
    formatCostBuckets(
      row.reportedCostBuckets ??
        (row.reportedCost ? [row.reportedCost] : undefined),
      row.estimatedCostBuckets ??
        (row.estimatedCost ? [row.estimatedCost] : undefined),
      showEstimates,
    ) ?? 'Not reported'
  );
}

export function usageRowValue(row: UsageRollupRow, measure: UsageMeasure) {
  switch (measure) {
    case 'tokens':
      return row.inputTokens === undefined && row.outputTokens === undefined
        ? undefined
        : (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
    case 'reportedCost':
    case 'estimatedCost': {
      const buckets = row[`${measure}Buckets`];
      if (buckets && buckets.length !== 1) return undefined;
      const cost = buckets?.[0] ?? row[measure];
      return cost?.currency === 'USD' ? cost.amount : undefined;
    }
    default:
      return row[measure];
  }
}

export function formatUsageValue(
  value: number | undefined,
  measure: UsageMeasure,
) {
  if (value === undefined) return 'Not reported';
  if (measure === 'reportedCost' || measure === 'estimatedCost')
    return (
      formatCostBuckets(
        measure === 'reportedCost'
          ? [{ currency: 'USD', amount: value }]
          : undefined,
        measure === 'estimatedCost'
          ? [{ currency: 'USD', amount: value }]
          : undefined,
        true,
      ) ?? 'Not reported'
    );
  return `${value.toLocaleString()} tokens`;
}
