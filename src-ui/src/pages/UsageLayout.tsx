import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import { ChoiceMenu } from '../components/ChoiceMenu';
import { CalendarGlyph, ChartGlyph } from '../components/icons/Glyph';
import { Toggle } from '../components/Toggle';
import {
  periodRange,
  USAGE_PERIOD_OPTIONS,
  type UsagePeriod,
} from '../components/usage-stats/period';

const metrics = ['Messages', 'Input tokens', 'Output tokens', 'Cost'] as const;
export type Layout = {
  period: UsagePeriod;
  compact: boolean;
  bars: boolean;
  metric: (typeof metrics)[number];
};
export function defaults(): Layout {
  return {
    period: '30d',
    compact: false,
    bars: true,
    metric: 'Messages',
  };
}
export function bounds(layout: Layout) {
  const range = periodRange(layout.period);
  if (!range) return null;
  const { from, to } = range;
  const start = Date.parse(from),
    end = Date.parse(to);
  return {
    from,
    to,
    previous: {
      from: new Date(2 * start - end - MS_PER_DAY).toISOString().slice(0, 10),
      to: new Date(start - MS_PER_DAY).toISOString().slice(0, 10),
    },
  };
}
export function UsageFilters({
  layout,
  change,
}: {
  layout: Layout;
  change: (value: Layout) => void;
}) {
  function patch(partial: Partial<Layout>) {
    change({ ...layout, ...partial });
  }
  return (
    <>
      <div className="account-filters">
        <ChoiceMenu<Layout['period']>
          label="Period (UTC)"
          icon={<CalendarGlyph />}
          value={layout.period}
          options={USAGE_PERIOD_OPTIONS}
          onChange={(period) => patch({ period })}
        />
        <ChoiceMenu<Layout['metric']>
          label="Daily metric"
          icon={<ChartGlyph />}
          value={layout.metric}
          options={metrics.map((metric) => ({ id: metric, label: metric }))}
          onChange={(metric) => patch({ metric })}
        />
      </div>
      <details className="account-display-options">
        <summary>Display</summary>
        <Toggle
          checked={layout.compact}
          onChange={(compact) => patch({ compact })}
        >
          Compact rows
        </Toggle>
        <Toggle checked={layout.bars} onChange={(bars) => patch({ bars })}>
          Show bars
        </Toggle>
      </details>
    </>
  );
}
