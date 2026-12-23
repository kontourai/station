import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import { Input } from '@kontourai/ui/react';
import { useState } from 'react';
import { ActionRow } from '../components/ActionRow';
import { Button } from '../components/Button';
import { ChoiceMenu } from '../components/ChoiceMenu';
import { DateField } from '../components/DateField';
import {
  CalendarGlyph,
  ChartGlyph,
  SettingsGlyph,
  TrashGlyph,
} from '../components/icons/Glyph';
import { SectionLayoutEditor } from '../components/SectionLayoutEditor';
import { SectionPreview } from '../components/SectionPreview';
import { ErrorState } from '../components/state';
import {
  periodRange,
  USAGE_PERIOD_OPTIONS,
  type UsagePeriod,
} from '../components/usage-stats/period';
import { readDisplay, updateDisplay } from '../lib/account-display';

const widgets = ['Summary', 'Daily records', 'Comparison'] as const;
type Widget = (typeof widgets)[number];
const metrics = ['Messages', 'Input tokens', 'Output tokens', 'Cost'] as const;
export type Layout = {
  period: UsagePeriod | 'custom';
  from: string;
  to: string;
  compact: boolean;
  order: Widget[];
  hidden: Widget[];
  metric: (typeof metrics)[number];
  bars: boolean;
};
export function defaults(): Layout {
  return {
    ...periodRange('30d')!,
    period: '30d',
    compact: false,
    order: [...widgets],
    hidden: ['Comparison'],
    metric: 'Messages',
    bars: true,
  };
}
export function bounds(layout: Layout) {
  const range =
    layout.period === 'custom' ? layout : periodRange(layout.period);
  if (!range) return null;
  const { from, to } = range;
  const start = Date.parse(from),
    end = Date.parse(to);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start > end ||
    end - start >= 366 * MS_PER_DAY
  )
    return false;
  return {
    from,
    to,
    previous: {
      from: new Date(2 * start - end - MS_PER_DAY).toISOString().slice(0, 10),
      to: new Date(start - MS_PER_DAY).toISOString().slice(0, 10),
    },
  };
}
type View = { name: string; layout: Layout };
function valid(view: View) {
  if (!view) return false;
  const { name, layout: l } = view;
  return (
    typeof name === 'string' &&
    l &&
    ['today', '7d', '30d', 'all', 'custom'].includes(l.period) &&
    metrics.includes(l.metric) &&
    typeof l.from === 'string' &&
    typeof l.to === 'string' &&
    typeof l.compact === 'boolean' &&
    typeof l.bars === 'boolean' &&
    Array.isArray(l.order) &&
    Array.isArray(l.hidden) &&
    l.order.length === widgets.length &&
    widgets.every((w) => l.order.includes(w)) &&
    l.hidden.every((w) => widgets.includes(w))
  );
}
function parseViews(raw: string | null): View[] {
  try {
    const data = JSON.parse(raw ?? '[]');
    return Array.isArray(data) ? data.filter(valid) : [];
  } catch {
    return [];
  }
}
export function LayoutEditor({
  layout,
  change,
  storageKey,
}: {
  layout: Layout;
  change: (value: Layout) => void;
  storageKey: string;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [views, setViews] = useState(() => parseViews(readDisplay(storageKey)));
  function persist(action: 'save' | 'delete', view: View) {
    // A second tab may have edited this same list since the editor opened.
    let conflict = false;
    let next: View[] = [];
    const saved = updateDisplay(storageKey, (raw) => {
      const current = parseViews(raw);
      const match = current.find((item) => item.name === view.name);
      if (action === 'save' && !match) next = [...current, view];
      else if (
        action === 'delete' &&
        JSON.stringify(match) === JSON.stringify(view)
      )
        next = current.filter((item) => item !== match);
      else {
        conflict = true;
        next = current;
      }
      return next;
    });
    if (!saved) {
      setError(`Could not save views ${currentDeviceNoun().location}.`);
      return;
    }
    setViews(next);
    setError(
      conflict ? 'Saved views changed. Review the list and try again.' : '',
    );
    if (!conflict && action === 'save') setName('');
  }
  function patch(partial: Partial<Layout>) {
    change({ ...layout, ...partial });
  }
  const { order, hidden } = layout;
  const previews = {
    Summary: layout.bars ? 'bars' : 'text',
    'Daily records': layout.compact ? 'compact' : 'comfortable',
    Comparison: layout.bars ? 'comparison' : 'text',
  } as const;
  return (
    <>
      <div className="account-filters">
        <ChoiceMenu<Layout['period']>
          label="Period (UTC)"
          icon={<CalendarGlyph />}
          value={layout.period}
          options={[...USAGE_PERIOD_OPTIONS, { id: 'custom', label: 'Custom' }]}
          onChange={(period) => patch({ period })}
        />
        <ChoiceMenu<Layout['metric']>
          label="Daily metric"
          icon={<ChartGlyph />}
          value={layout.metric}
          options={metrics.map((metric) => ({ id: metric, label: metric }))}
          onChange={(metric) => patch({ metric })}
        />
        {layout.period === 'custom' &&
          (['from', 'to'] as const).map((key) => (
            <label key={key}>
              {key === 'from' ? 'From' : 'To'}{' '}
              <DateField
                value={layout[key]}
                onChange={(e) => patch({ [key]: e.target.value })}
              />
            </label>
          ))}
      </div>
      <details className="profile-card account-customize">
        <summary>
          <SettingsGlyph />
          Customize and save views
        </summary>
        <div className="account-customize__body">
          <div className="account-customize__group">
            <h3>Sections</h3>
            <SectionLayoutEditor
              items={order}
              describe={(widget) => ({
                id: widget,
                label: widget,
                shown: !hidden.includes(widget),
                preview: previews[widget],
              })}
              onReorder={(order) => patch({ order })}
              onToggle={(widget, shown) =>
                patch({
                  hidden: shown
                    ? hidden.filter((item) => item !== widget)
                    : [...hidden, widget],
                })
              }
            />
          </div>
          <div className="account-customize__group">
            <h3>Display</h3>
            <div className="account-customize__display">
              <Button
                variant="ghost"
                aria-pressed={layout.compact}
                onClick={() => patch({ compact: !layout.compact })}
              >
                <SectionPreview preview={previews['Daily records']} />
                Compact rows
              </Button>
              <Button
                variant="ghost"
                aria-pressed={layout.bars}
                onClick={() => patch({ bars: !layout.bars })}
              >
                <SectionPreview preview={previews.Summary} />
                Show bars
              </Button>
            </div>
          </div>
          <div className="account-customize__group">
            <h3>Saved views</h3>
            {views.map((view) => (
              <div className="account-customize__saved" key={view.name}>
                <Button variant="ghost" onClick={() => change(view.layout)}>
                  {view.name}
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Delete ${view.name}`}
                  title={`Delete ${view.name}`}
                  onClick={() => persist('delete', view)}
                >
                  <TrashGlyph />
                </Button>
              </div>
            ))}
            <Input
              aria-label="View name"
              placeholder="View name"
              maxLength={64}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <ActionRow
              align="end"
              overflowLabel="View actions"
              secondary={
                <Button variant="ghost" onClick={() => change(defaults())}>
                  Restore defaults
                </Button>
              }
              primary={
                <Button
                  variant="primary"
                  disabled={
                    !name.trim() ||
                    (!bounds(layout) && layout.period !== 'all') ||
                    views.some((v) => v.name === name.trim())
                  }
                  onClick={() => persist('save', { name: name.trim(), layout })}
                >
                  Save view
                </Button>
              }
            />
          </div>
        </div>
        {error && <ErrorState variant="compact" title={error} />}
      </details>
    </>
  );
}
