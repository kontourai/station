import { type ReactNode, useId, useState } from 'react';
import { useMenuFocus } from '../../hooks/useMenuFocus';
import './UsageViews.css';

export interface UsageChartMark {
  key: string;
  label: string;
  icon?: ReactNode;
  value?: number;
  measurement: string;
  detail?: string;
  segments?: readonly { key: string; value: number }[];
  muted?: boolean;
}

export function UsageViewChart({
  label,
  marks,
  vertical,
  showValues,
  hint,
}: {
  label: string;
  marks: readonly UsageChartMark[];
  vertical?: boolean;
  showValues?: boolean;
  hint?: string;
}) {
  const tooltipId = useId();
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const activeKey = hovered ?? focused;
  const active = marks.find((mark) => mark.key === activeKey);
  const tooltipRef = useMenuFocus<HTMLDivElement>(
    Boolean(active),
    () => {
      setHovered(undefined);
      setFocused(undefined);
    },
    undefined,
    { focusOnOpen: false },
  );
  const peak = Math.max(0, ...marks.map((mark) => mark.value ?? 0)) || 1;

  return (
    <div className="usage-chart" data-vertical={vertical || undefined}>
      <div className="usage-chart__readout">
        {!active && hint}
        {active && (
          <div ref={tooltipRef} id={tooltipId} role="tooltip">
            <strong>{active.measurement}</strong>
            {' · '}
            {active.label}
            {active.detail && <> · {active.detail}</>}
          </div>
        )}
      </div>
      <ul aria-label={label} className="usage-chart__plot">
        {marks.map((mark) => (
          <li key={mark.key}>
            <button
              type="button"
              className="usage-chart__mark"
              aria-label={
                showValues ? `${mark.label} ${mark.measurement}` : undefined
              }
              data-values={showValues || undefined}
              data-active={activeKey === mark.key || undefined}
              data-muted={mark.muted || undefined}
              aria-describedby={activeKey === mark.key ? tooltipId : undefined}
              onMouseEnter={() => setHovered(mark.key)}
              onMouseLeave={() => setHovered(undefined)}
              onFocus={() => setFocused(mark.key)}
              onBlur={() => setFocused(undefined)}
              onClick={() => setFocused(mark.key)}
            >
              <span className="usage-chart__label">
                {mark.icon}
                {mark.label}
              </span>
              <span className="usage-chart__track" aria-hidden="true">
                {(
                  mark.segments ?? [{ key: mark.key, value: mark.value ?? 0 }]
                ).map((segment) => (
                  <span
                    className="usage-chart__bar"
                    key={segment.key}
                    data-series={mark.segments && segment.key}
                    style={
                      {
                        '--usage-bar-size': `${(segment.value / peak) * 100}%`,
                      } as React.CSSProperties
                    }
                  />
                ))}
              </span>
              {showValues && <strong>{mark.measurement}</strong>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
