import type { SchedulerSchedule } from '@kontourai/station-contracts/scheduler';
import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import '../Segmented.css';
import { DateField } from '../DateField';
import { ErrorState } from '../state/ErrorState';
import { TimeField } from '../TimeField';
import { CronEditor, cronExpression, cronFields } from './CronEditor';
import {
  browserTimeZone,
  datetimeLocalValue,
  type ExactIntervalUnit,
  intervalToMs,
  splitEveryMs,
  tomorrowMorning,
} from './scheduleValue';

const presets = [
  'Every day',
  'Weekdays',
  'Weekly',
  'Every few hours',
  'Once',
  'Custom',
] as const;
type Preset = (typeof presets)[number];
const days = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
const weekdays = [1, 2, 3, 4, 5];
const hourSteps = [1, 2, 3, 4, 6, 8, 12];
const units = ['seconds', 'minutes', 'hours', 'days'] as const;

function expandDays(field: string): number[] {
  if (field === '*') return days.map((_, day) => day);
  const expanded = new Set<number>();
  for (const part of field.split(',')) {
    if (!/^[0-6](?:-[0-6])?$/.test(part)) return [];
    const [first, last = first] = part.split('-').map(Number);
    if (last < first) return [];
    for (let day = first; day <= last; day++) expanded.add(day);
  }
  return [...expanded].sort((a, b) => a - b);
}

function recurringHours(hour: number, step: number): string {
  // The phase wraps at midnight. A cron step starting at `hour` would omit
  // the earlier hours of every day.
  if (step === 1) return '*';
  return Array.from(
    { length: 24 / step },
    (_, index) => (hour % step) + index * step,
  ).join(',');
}

function readPreset(schedule: SchedulerSchedule): {
  preset: Preset;
  time: string;
  days: number[];
  step: number;
} {
  const defaults = {
    preset: (schedule.kind === 'at' ? 'Once' : 'Custom') as Preset,
    time: '08:00',
    days: weekdays,
    step: 4,
  };
  if (schedule.kind !== 'cron') return defaults;
  const match = /^(\d{1,2})\s+([^\s]+)\s+\*\s+\*\s+([^\s]+)$/.exec(
    schedule.expr.trim(),
  );
  if (!match || Number(match[1]) > 59) return defaults;
  const [, minute, hour, dayField] = match;
  const selected = expandDays(dayField);
  const time = (h: number) =>
    `${String(h).padStart(2, '0')}:${minute.padStart(2, '0')}`;
  if (/^\d{1,2}$/.test(hour) && Number(hour) < 24 && selected.length) {
    const preset =
      selected.length === 7
        ? 'Every day'
        : selected.join(',') === weekdays.join(',')
          ? 'Weekdays'
          : 'Weekly';
    return { ...defaults, preset, days: selected, time: time(Number(hour)) };
  }
  if (dayField !== '*') return defaults;
  const first = Number(hour.split(',')[0]);
  for (const step of hourSteps) {
    if (
      hour === `*/${step}` ||
      (Number.isInteger(first) &&
        first >= 0 &&
        first < 24 &&
        hour === recurringHours(first, step)) ||
      (step === 1 && hour === '*')
    )
      return {
        ...defaults,
        preset: 'Every few hours',
        time: time(Number.isFinite(first) ? first : 0),
        step,
      };
  }
  return defaults;
}

export function SchedulePresets({
  initial,
  onChange,
}: {
  initial: SchedulerSchedule;
  onChange: (schedule: SchedulerSchedule) => void;
}) {
  const [start] = useState(() => readPreset(initial));
  const [preset, setPreset] = useState(start.preset);
  const [custom, setCustom] = useState<'cron' | 'every'>(
    initial.kind === 'every' ? 'every' : 'cron',
  );
  const [time, setTime] = useState(start.time);
  const [selected, setSelected] = useState(start.days);
  const [step, setStep] = useState(start.step);
  const [cron, setCron] = useState(() =>
    cronFields(initial.kind === 'cron' ? initial.expr : '0 8 * * *'),
  );
  const [interval, setInterval] = useState(() =>
    splitEveryMs(initial.kind === 'every' ? initial.everyMs : 60_000),
  );
  const [at, setAt] = useState(() =>
    datetimeLocalValue(
      initial.kind === 'at' ? initial.timeMs : tomorrowMorning(),
    ),
  );
  const [deleteAfterRun, setDeleteAfterRun] = useState(
    initial.kind === 'at' && initial.deleteAfterRun === true,
  );
  const timezone =
    initial.kind === 'cron' ? initial.timezone : browserTimeZone();
  const inZone = (expr: string): SchedulerSchedule => ({
    kind: 'cron',
    expr,
    ...(timezone ? { timezone } : {}),
  });
  function once(value: string, remove: boolean): SchedulerSchedule {
    const timeMs =
      initial.kind === 'at' && value === datetimeLocalValue(initial.timeMs)
        ? initial.timeMs
        : new Date(value).getTime();
    return { kind: 'at', timeMs, deleteAfterRun: remove };
  }
  function calendar(
    mode: Preset,
    wallTime: string,
    runDays: number[],
    hourStep: number,
  ) {
    const [hour, minute] = wallTime.split(':').map(Number);
    const weekday =
      mode === 'Weekly' ? runDays.join(',') : mode === 'Weekdays' ? '1-5' : '*';
    const hours =
      mode === 'Every few hours'
        ? recurringHours(hour, hourStep)
        : String(hour);
    onChange(
      inZone(wallTime && weekday ? `${minute} ${hours} * * ${weekday}` : ''),
    );
  }
  function updateInterval(value: number, unit: ExactIntervalUnit) {
    setInterval({ value, unit });
    onChange({ kind: 'every', everyMs: intervalToMs(value, unit) });
  }
  function choose(next: Preset) {
    if (next === preset) return;
    setPreset(next);
    if (next === 'Once') onChange(once(at, deleteAfterRun));
    else if (next === 'Custom') {
      if (custom === 'cron') onChange(inZone(cronExpression(cron)));
      else updateInterval(interval.value, interval.unit);
    } else calendar(next, time, selected, step);
  }

  return (
    <div className="schedule-mode-editor">
      <fieldset
        className="segmented schedule-mode-editor__tabs schedule-mode-editor__presets"
        aria-label="Schedule preset"
      >
        {presets.map((choice) => (
          <button
            key={choice}
            type="button"
            className="segmented__option schedule-mode-editor__tab"
            aria-pressed={preset === choice}
            onClick={() => choose(choice)}
          >
            {choice}
          </button>
        ))}
      </fieldset>
      {preset === 'Custom' ? (
        <>
          <fieldset
            className="segmented schedule-mode-editor__tabs"
            aria-label="Custom schedule type"
          >
            <button
              type="button"
              className="segmented__option"
              aria-pressed={custom === 'cron'}
              onClick={() => {
                if (custom === 'cron') return;
                setCustom('cron');
                onChange(inZone(cronExpression(cron)));
              }}
            >
              Cron
            </button>
            <button
              type="button"
              className="segmented__option"
              aria-pressed={custom === 'every'}
              onClick={() => {
                if (custom === 'every') return;
                setCustom('every');
                updateInterval(interval.value, interval.unit);
              }}
            >
              Exact interval
            </button>
          </fieldset>
          {custom === 'cron' ? (
            <CronEditor
              parts={cron}
              onChange={(parts) => {
                setCron(parts);
                onChange(inZone(cronExpression(parts)));
              }}
            />
          ) : (
            <div className="schedule-mode-editor__time-row">
              <label htmlFor="schedule-interval">Repeat every</label>
              <input
                className="schedule-mode-editor__number"
                id="schedule-interval"
                aria-label="Interval value"
                type="number"
                min={1}
                value={interval.value}
                onChange={(event) =>
                  updateInterval(Number(event.target.value), interval.unit)
                }
              />
              <Select
                aria-label="Interval unit"
                value={interval.unit}
                onChange={(event) =>
                  updateInterval(
                    interval.value,
                    event.target.value as ExactIntervalUnit,
                  )
                }
              >
                {units.map((unit) => (
                  <option key={unit}>{unit}</option>
                ))}
              </Select>
            </div>
          )}
        </>
      ) : preset === 'Once' ? (
        <>
          <label className="schedule__field schedule-mode-editor__once">
            <span className="schedule__field-label">Run once at</span>
            <DateField
              type="datetime-local"
              value={at}
              onChange={(event) => {
                setAt(event.target.value);
                onChange(once(event.target.value, deleteAfterRun));
              }}
            />
          </label>
          <label className="schedule-mode-editor__time-row">
            <input
              type="checkbox"
              checked={deleteAfterRun}
              onChange={(event) => {
                setDeleteAfterRun(event.target.checked);
                onChange(once(at, event.target.checked));
              }}
            />
            <span>Remove it after it runs</span>
          </label>
        </>
      ) : (
        <>
          {preset === 'Weekly' && (
            <fieldset
              className="schedule-mode-editor__days"
              aria-label="Run on days"
            >
              {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                <button
                  key={day}
                  type="button"
                  className="schedule-mode-editor__day"
                  aria-label={days[day]}
                  aria-pressed={selected.includes(day)}
                  onClick={() => {
                    const next = selected.includes(day)
                      ? selected.filter((value) => value !== day)
                      : [...selected, day].sort((a, b) => a - b);
                    setSelected(next);
                    calendar(preset, time, next, step);
                  }}
                >
                  {days[day][0]}
                </button>
              ))}
            </fieldset>
          )}
          {preset === 'Weekly' && selected.length === 0 && (
            <ErrorState
              variant="compact"
              mark="glyph"
              title="Choose at least one day."
            />
          )}
          <div
            className={
              preset === 'Every few hours'
                ? 'schedule-mode-editor__time-row'
                : 'schedule__field'
            }
          >
            {preset === 'Every few hours' && (
              <>
                <label htmlFor="schedule-hours">Every</label>
                <Select
                  id="schedule-hours"
                  aria-label="Hours between runs"
                  value={step}
                  onChange={(event) => {
                    const hours = Number(event.target.value);
                    setStep(hours);
                    calendar(preset, time, selected, hours);
                  }}
                >
                  {hourSteps.map((hours) => (
                    <option key={hours}>{hours}</option>
                  ))}
                </Select>
              </>
            )}
            <label
              htmlFor="schedule-time"
              className={
                preset === 'Every few hours'
                  ? undefined
                  : 'schedule__field-label'
              }
            >
              {preset === 'Every few hours' ? 'hours, starting at' : 'Time'}
            </label>
            <TimeField
              id="schedule-time"
              aria-label={`Time in ${timezone ?? 'UTC'}`}
              value={time}
              onChange={(next) => {
                setTime(next);
                calendar(preset, next, selected, step);
              }}
            />
          </div>
        </>
      )}
    </div>
  );
}
