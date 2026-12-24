import type { UsageRollup } from '@kontourai/station-contracts/usage-rollup';
import { useMemo } from 'react';
import type { EngineUsage } from '../../lib/usage-cost';
import { formatTokenCount } from '../../utils/formatTokenCount';
import { type DayColumn, DayColumns } from './DayColumns';
import {
  axisCeiling,
  byEngine,
  dayLabel,
  engineSeries,
  seriesLabel,
  type TokenDay,
  tokenDays,
  UNSPLIT_SERIES,
} from './usage-days';

function dayFigure(day: TokenDay): string {
  if (!day.recorded) return 'no usage recorded';
  if (day.tokens === undefined) return 'tokens not reported';
  return `${formatTokenCount(day.tokens)} tokens`;
}

/**
 * Tokens for each day of the read's own window, by engine, and what the
 * colours mean. The caller decides how many days it asks for.
 */
export function TokensByDay({
  usage,
  split,
}: {
  usage: Pick<UsageRollup, 'rows' | 'window'>;
  /** Each engine's own read; absent until they have answered. */
  split?: readonly EngineUsage[];
}) {
  const days = useMemo(() => tokenDays(usage, split ?? []), [usage, split]);
  const peak = Math.max(0, ...days.map((day) => day.tokens ?? 0));
  // In the order the reads returned (most turns first), so a stack and its
  // legend agree; the unsplit remainder is always last.
  const present = new Set(
    days.flatMap((day) => day.parts.map(({ series }) => series)),
  );
  const series = [
    ...new Set((split ?? []).map(({ provider }) => engineSeries(provider))),
    UNSPLIT_SERIES,
  ].filter((name) => present.has(name));
  const columns: DayColumn[] = days.map((day) => {
    const parts = byEngine(day.parts);
    return {
      key: day.date,
      label: dayLabel(day.date),
      detail: `${dayLabel(day.date)}: ${dayFigure(day)}${split && parts ? ` (${parts})` : ''}`,
      recorded: day.recorded,
      total: day.tokens ?? 0,
      parts: day.parts.map((part) => ({
        series: part.series,
        value: part.tokens,
      })),
    };
  });
  return (
    <>
      <DayColumns
        name="Tokens on a day"
        days={columns}
        ceiling={axisCeiling(peak)}
        formatTick={formatTokenCount}
      />
      {/* Its line is there before the engines are, so the plot keeps its
          height when they arrive. */}
      <ul className="series-legend" aria-label="Engines">
        {(split ? series : []).map((name) => (
          <li key={name}>
            <span
              className="series-legend__swatch"
              data-series={name}
              aria-hidden="true"
            />
            {seriesLabel(name)}
          </li>
        ))}
      </ul>
    </>
  );
}
