import { type ReactNode, useId, useRef, useState } from 'react';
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
  keyboardNavigation = false,
}: {
  label: string;
  marks: readonly UsageChartMark[];
  vertical?: boolean;
  showValues?: boolean;
  hint?: string;
  keyboardNavigation?: boolean;
}) {
  const tooltipId = useId();
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [tabStop, setTabStop] = useState<string>();
  const containerRef = useRef<HTMLDivElement>(null);
  const tabStopKey = marks.some((mark) => mark.key === tabStop)
    ? tabStop
    : marks[0]?.key;
  const activeKey = hovered ?? focused;
  const active = marks.find((mark) => mark.key === activeKey);
  useMenuFocus<HTMLDivElement>(
    Boolean(active),
    () => {
      setHovered(undefined);
      setFocused(undefined);
    },
    containerRef,
    { focusOnOpen: false, dismissOnOutsidePress: keyboardNavigation },
  );
  const peak = Math.max(0, ...marks.map((mark) => mark.value ?? 0)) || 1;

  return (
    <div
      ref={containerRef}
      className="usage-chart"
      data-vertical={vertical || undefined}
      data-keyboard-navigation={keyboardNavigation || undefined}
    >
      <div className="usage-chart__readout">
        {!active && hint}
        {active && (
          <div id={tooltipId} role="tooltip">
            <strong>{active.measurement}</strong>
            {' · '}
            {active.label}
            {active.detail && <> · {active.detail}</>}
          </div>
        )}
      </div>
      <ul aria-label={label} className="usage-chart__plot">
        {marks.map((mark, index) => (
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
              tabIndex={
                keyboardNavigation && mark.key !== tabStopKey ? -1 : undefined
              }
              onFocus={() => {
                setFocused(mark.key);
                if (keyboardNavigation) setTabStop(mark.key);
              }}
              onKeyDown={(event) => {
                if (!keyboardNavigation) return;
                const last = marks.length - 1;
                const next = {
                  Home: 0,
                  End: last,
                  ArrowUp: index > 0 ? index - 1 : last,
                  ArrowDown: index < last ? index + 1 : 0,
                }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                containerRef.current
                  ?.querySelectorAll<HTMLButtonElement>('.usage-chart__mark')
                  [next]?.focus();
              }}
              onBlur={() => setFocused(undefined)}
              onClick={() => setFocused(mark.key)}
            >
              <span className="usage-chart__label">
                {mark.icon}
                {mark.label}
              </span>
              <span className="usage-chart__track" aria-hidden="true">
                {(
                  mark.segments ?? [
                    {
                      key: mark.key,
                      value:
                        mark.value ??
                        (keyboardNavigation && mark.muted ? peak : 0),
                    },
                  ]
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
