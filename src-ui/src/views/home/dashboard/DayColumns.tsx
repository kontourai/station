import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useState,
} from 'react';

export interface DayColumn {
  key: string;
  /** Under the axis, and first in the readout: "Dec 22". */
  label: string;
  /** The day in words, for the readout and assistive technology. */
  detail: string;
  /** False: nothing was recorded, drawn as a gap in the baseline. */
  recorded: boolean;
  total: number;
  parts: readonly { series: string; value: number }[];
}

/**
 * Columns over days, stacked by series. The plot is one control: a pointer,
 * a finger or the arrow keys choose a day and the line above says its
 * figures, so fourteen narrow columns need no target of their own.
 */
export function DayColumns({
  name,
  days,
  ceiling,
  formatTick,
  readout,
}: {
  name: string;
  days: readonly DayColumn[];
  ceiling: number;
  formatTick: (value: number) => string;
  readout: (day: DayColumn) => ReactNode;
}) {
  const last = days.length - 1;
  const [chosen, setChosen] = useState<number>();
  const index = Math.min(chosen ?? last, last);
  const day = days[index];
  if (!day) return null;
  const choose = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = Math.floor(
      ((event.clientX - box.left) / Math.max(box.width, 1)) * days.length,
    );
    setChosen(Math.min(last, Math.max(0, at)));
  };
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = {
      ArrowLeft: index - 1,
      ArrowDown: index - 1,
      ArrowRight: index + 1,
      ArrowUp: index + 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setChosen(Math.min(last, Math.max(0, next)));
  };
  return (
    <div className="day-columns">
      <p className="day-columns__readout">{readout(day)}</p>
      <div className="day-columns__frame">
        <div className="day-columns__ticks" aria-hidden="true">
          <span>{formatTick(ceiling)}</span>
          <span>{formatTick(ceiling / 2)}</span>
          <span>0</span>
        </div>
        <div
          className="day-columns__plot"
          role="slider"
          tabIndex={0}
          aria-label={name}
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={index}
          aria-valuetext={day.detail}
          onPointerDown={choose}
          onPointerMove={choose}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') setChosen(undefined);
          }}
          onKeyDown={step}
        >
          {days.map((column, position) => (
            <span
              key={column.key}
              className="day-columns__day"
              data-chosen={position === index || undefined}
              data-unrecorded={!column.recorded || undefined}
            >
              {column.parts.map((part) => (
                <span
                  key={part.series}
                  className="day-columns__part"
                  data-series={part.series}
                  style={{ blockSize: `${(part.value / ceiling) * 100}%` }}
                />
              ))}
            </span>
          ))}
        </div>
        <div className="day-columns__axis" aria-hidden="true">
          <span>{days[0].label}</span>
          <span>{days[last].label}</span>
        </div>
      </div>
    </div>
  );
}
