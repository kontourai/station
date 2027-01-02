import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import type {
  UsageCoverage,
  UsageRollup,
  UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import { isDeclaredUsageProvider } from '@kontourai/station-shared/usage-fold';
import {
  type EngineUsage,
  engineName,
  usageRowTokens,
} from '../../lib/usage-cost';
import { formatTokenCount } from '../../utils/formatTokenCount';

/** Engines drawn as their own series; more become "Other engines". */
export const MAX_ENGINE_SERIES = 5;

/** The window's tokens; nothing reported stays absent, never zero. */
export function usageTokens(
  rows: readonly UsageRollupRow[],
): number | undefined {
  const reported = rows.flatMap((row) => usageRowTokens(row) ?? []);
  return reported.length
    ? reported.reduce((sum, tokens) => sum + tokens, 0)
    : undefined;
}

/** What the usage figures leave out, or `null` when the read was complete. */
export function coverageNote(
  coverage: readonly UsageCoverage[],
): string | null {
  if (coverage.length === 0) return 'Usage coverage is unknown';
  const observed = coverage.reduce(
    (sum, source) => sum + (source.observedTurnCount ?? 0),
    0,
  );
  const reporting = coverage.reduce(
    (sum, source) => sum + (source.usageReportedTurnCount ?? 0),
    0,
  );
  if (observed > reporting)
    return `From ${reporting.toLocaleString()} of ${observed.toLocaleString()} turns`;
  // `unknown` with no turn observed is a window nothing ran in, not a gap.
  return coverage.every(
    ({ state, observedTurnCount }) =>
      state === 'complete' || (state === 'unknown' && observedTurnCount === 0),
  )
    ? null
    : 'Some usage is missing';
}

/** The engines this Station observed in the window, most turns first. */
export function observedEngines(coverage: readonly UsageCoverage[]): string[] {
  const turns = new Map<string, number>();
  for (const source of coverage)
    for (const { provider, observedTurnCount } of source.providers ?? [])
      if (isDeclaredUsageProvider(provider) && observedTurnCount !== 0)
        turns.set(
          provider,
          (turns.get(provider) ?? 0) + (observedTurnCount ?? 0),
        );
  return [...turns]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([provider]) => provider);
}

export interface TokenDay {
  /** The UTC date, `YYYY-MM-DD`. */
  date: string;
  /** False: Station has no usage record for the day, which is not zero. */
  recorded: boolean;
  tokens?: number;
  parts: { series: string; tokens: number }[];
}

/**
 * The series an engine is drawn as. Station's own providers (Bedrock, Ollama)
 * share one name on screen, so they share one series.
 */
export function engineSeries(provider: string): string {
  return engineDisplayLabel(provider) === 'Station' ? 'station' : provider;
}

/** The series for tokens the per-engine reads did not account for. */
export const UNSPLIT_SERIES = 'unsplit';

/**
 * Every UTC day of the read's own window, with its tokens by engine. A day the
 * store has no row for is kept and marked, so a gap is never drawn as a zero.
 */
export function tokenDays(
  usage: Pick<UsageRollup, 'rows' | 'window'>,
  split: readonly EngineUsage[],
): TokenDay[] {
  const byDay = (rows: readonly UsageRollupRow[]) =>
    new Map(rows.flatMap((row) => (row.day ? [[row.day, row] as const] : [])));
  const totals = byDay(usage.rows);
  const engines = split.map(({ provider, rows }) => ({
    provider,
    rows: byDay(rows),
  }));
  const days: TokenDay[] = [];
  const end = Date.parse(`${usage.window.to}T00:00:00Z`);
  for (
    let time = Date.parse(`${usage.window.from}T00:00:00Z`);
    time <= end;
    time += MS_PER_DAY
  ) {
    const date = new Date(time).toISOString().slice(0, 10);
    const row = totals.get(date);
    const total = row && usageRowTokens(row);
    const parts: TokenDay['parts'] = [];
    for (const { provider, rows } of engines) {
      const engineRow = rows.get(date);
      const tokens = engineRow && usageRowTokens(engineRow);
      if (!tokens) continue;
      const series = engineSeries(provider);
      const part = parts.find((one) => one.series === series);
      if (part) part.tokens += tokens;
      else parts.push({ series, tokens });
    }
    const split = parts.reduce((sum, part) => sum + part.tokens, 0);
    // The engine reads can be a moment newer than the total, never older.
    const tokens = total === undefined ? undefined : Math.max(total, split);
    if (tokens !== undefined && tokens > split)
      parts.push({ series: UNSPLIT_SERIES, tokens: tokens - split });
    days.push({
      date,
      recorded: row !== undefined,
      ...(tokens === undefined ? {} : { tokens }),
      parts,
    });
  }
  return days;
}

/** The first round number at or above `value`, for the axis. */
export function axisCeiling(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 4, 5, 10].find((multiple) => multiple * power >= value);
  return (step ?? 10) * power;
}

const utcDay = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
export const dayLabel = (date: string) => utcDay.format(new Date(date));

export const seriesLabel = (series: string) =>
  series === UNSPLIT_SERIES
    ? 'Other engines'
    : series === 'station'
      ? 'Station'
      : engineName(series);

/** "Claude Code 3k, Codex 1k". */
export const byEngine = (parts: TokenDay['parts']) =>
  parts
    .map(
      ({ series, tokens }) =>
        `${seriesLabel(series)} ${formatTokenCount(tokens)}`,
    )
    .join(', ');
