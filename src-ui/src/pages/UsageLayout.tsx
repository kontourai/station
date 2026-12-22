import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { Button } from '../components/Button';
import {
  ArrowDownGlyph,
  ArrowUpGlyph,
  SettingsGlyph,
} from '../components/icons/Glyph';
import { ErrorState } from '../components/state';
import {
  periodRange,
  USAGE_PERIOD_OPTIONS,
  type UsagePeriod,
} from '../components/usage-stats/period';
import { useUiMessages } from '../i18n/UiMessages';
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
  const text = useUiMessages();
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
  return (
    <>
      <div className="account-filters">
        <label htmlFor="usage-window">
          Period (UTC){' '}
          <Select
            id="usage-window"
            value={layout.period}
            onChange={(e) =>
              patch({ period: e.target.value as Layout['period'] })
            }
          >
            {USAGE_PERIOD_OPTIONS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
            <option value="custom">Custom</option>
          </Select>
        </label>
        {layout.period === 'custom' &&
          (['from', 'to'] as const).map((key) => (
            <label key={key}>
              {key === 'from' ? 'From' : 'To'}{' '}
              <input
                type="date"
                value={layout[key]}
                onChange={(e) => patch({ [key]: e.target.value })}
              />
            </label>
          ))}
        <label htmlFor="usage-daily-metric">
          Daily metric{' '}
          <Select
            id="usage-daily-metric"
            value={layout.metric}
            onChange={(e) =>
              patch({ metric: e.target.value as Layout['metric'] })
            }
          >
            {metrics.map((m) => (
              <option key={m} value={m}>
                {text(m)}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <details className="profile-card account-customize">
        <summary>
          <SettingsGlyph />
          Customize and save views
        </summary>
        {order.map((w, i) => (
          <div key={w} className="account-line">
            <label>
              <input
                type="checkbox"
                checked={!hidden.includes(w)}
                onChange={() =>
                  patch({
                    hidden: hidden.includes(w)
                      ? hidden.filter((h) => h !== w)
                      : [...hidden, w],
                  })
                }
              />{' '}
              {text(w)}
            </label>
            {[-1, 1].map((delta) => (
              <Button
                key={delta}
                size="sm"
                variant="ghost"
                aria-label={
                  delta < 0
                    ? text`Move ${text(w)} up`
                    : text`Move ${text(w)} down`
                }
                disabled={!order[i + delta]}
                onClick={() => {
                  const reordered = [...order];
                  reordered.splice(i, 1);
                  reordered.splice(i + delta, 0, w);
                  patch({ order: reordered });
                }}
              >
                {delta < 0 ? <ArrowUpGlyph /> : <ArrowDownGlyph />}
              </Button>
            ))}
          </div>
        ))}
        <div className="account-line">
          <label>
            <input
              type="checkbox"
              checked={layout.compact}
              onChange={() => patch({ compact: !layout.compact })}
            />{' '}
            Compact rows
          </label>
          <label>
            <input
              type="checkbox"
              checked={layout.bars}
              onChange={() => patch({ bars: !layout.bars })}
            />{' '}
            Show bars
          </label>
          <Button variant="ghost" onClick={() => change(defaults())}>
            Restore defaults
          </Button>
        </div>
        <div className="account-line">
          <input
            aria-label="View name"
            placeholder="View name"
            maxLength={64}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Button
            disabled={
              !name.trim() ||
              (!bounds(layout) && layout.period !== 'all') ||
              views.some((v) => v.name === name.trim())
            }
            onClick={() => persist('save', { name: name.trim(), layout })}
          >
            Save view
          </Button>
        </div>
        {views.map((view) => (
          <div className="account-line" key={view.name}>
            <Button variant="ghost" onClick={() => change(view.layout)}>
              {view.name}
            </Button>
            <Button
              variant="ghost"
              aria-label={`Delete ${view.name}`}
              onClick={() => persist('delete', view)}
            >
              Delete
            </Button>
          </div>
        ))}
        {error && <ErrorState variant="compact" title={error} />}
      </details>
    </>
  );
}
