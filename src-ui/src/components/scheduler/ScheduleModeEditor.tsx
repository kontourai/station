import { useState } from 'react';
import { CronEditor } from './CronEditor';

type ScheduleMode = 'interval' | 'weekly' | 'cron';
type IntervalUnit = 'minutes' | 'hours' | 'days';

type ParsedSchedule = {
  mode: ScheduleMode;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  weeklyDays: number[];
  localTime: string;
};

const DAYS = [
  { value: 1, short: 'M', label: 'Monday' },
  { value: 2, short: 'T', label: 'Tuesday' },
  { value: 3, short: 'W', label: 'Wednesday' },
  { value: 4, short: 'T', label: 'Thursday' },
  { value: 5, short: 'F', label: 'Friday' },
  { value: 6, short: 'S', label: 'Saturday' },
  { value: 0, short: 'S', label: 'Sunday' },
] as const;

const ALL_DAYS = DAYS.map((day) => day.value);

function expandDays(value: string): number[] | null {
  if (value === '*') return [...ALL_DAYS];
  const result = new Set<number>();
  for (const part of value.split(',')) {
    if (/^\d$/.test(part)) {
      const day = Number(part);
      if (day > 6) return null;
      result.add(day);
      continue;
    }
    const match = part.match(/^(\d)-(\d)$/);
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (start > 6 || end > 6 || start > end) return null;
    for (let day = start; day <= end; day += 1) result.add(day);
  }
  return result.size > 0 ? [...result] : null;
}

// Calendar fields are wall time in the schedule's zone. The server evaluates
// that zone, including daylight saving; a browser offset would convert twice.
export function parseFriendlySchedule(cron: string): ParsedSchedule {
  const trimmed = cron.trim();
  let match = trimmed.match(/^\*\/(\d+) \* \* \* \*$/);
  if (match) {
    return {
      mode: 'interval',
      intervalValue: Number(match[1]),
      intervalUnit: 'minutes',
      weeklyDays: [...ALL_DAYS],
      localTime: '09:00',
    };
  }
  match = trimmed.match(/^0 \*\/(\d+) \* \* \*$/);
  if (match) {
    return {
      mode: 'interval',
      intervalValue: Number(match[1]),
      intervalUnit: 'hours',
      weeklyDays: [...ALL_DAYS],
      localTime: '09:00',
    };
  }
  match = trimmed.match(/^0 0 \*\/(\d+) \* \*$/);
  if (match) {
    return {
      mode: 'interval',
      intervalValue: Number(match[1]),
      intervalUnit: 'days',
      weeklyDays: [...ALL_DAYS],
      localTime: '09:00',
    };
  }

  match = trimmed.match(/^(\d{1,2}) (\d{1,2}) \* \* ([\d,*-]+)$/);
  if (match) {
    const minute = Number(match[1]);
    const hour = Number(match[2]);
    const days = expandDays(match[3]);
    if (minute < 60 && hour < 24 && days) {
      return {
        mode: 'weekly',
        intervalValue: 1,
        intervalUnit: 'hours',
        weeklyDays: days,
        localTime: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      };
    }
  }

  return {
    mode: 'cron',
    intervalValue: 1,
    intervalUnit: 'hours',
    weeklyDays: [1, 2, 3, 4, 5],
    localTime: '09:00',
  };
}

export function compileWeeklySchedule(
  localTime: string,
  localDays: number[],
): string | null {
  const match = localTime.match(/^(\d{2}):(\d{2})$/);
  if (!match || localDays.length === 0) return null;
  const localHour = Number(match[1]);
  const localMinute = Number(match[2]);
  if (localHour > 23 || localMinute > 59) return null;

  const days = [...new Set(localDays)].sort((a, b) => a - b);
  const dayExpression = days.length === 7 ? '*' : days.join(',');
  return `${localMinute} ${localHour} * * ${dayExpression}`;
}

/**
 * The calendar half of the form's single "Repeats" choice: a weekday-and-time
 * rule, or a raw cron expression. The form owns which one is showing; this
 * component owns the fields of each.
 */
export function ScheduleModeEditor({
  value,
  onChange,
  mode,
  timezone,
}: {
  value: string;
  onChange: (cron: string) => void;
  mode: 'weekly' | 'cron';
  timezone: string;
}) {
  const [initial] = useState(() => parseFriendlySchedule(value));
  const [weeklyDays, setWeeklyDays] = useState(initial.weeklyDays);
  const [localTime, setLocalTime] = useState(initial.localTime);

  const updateWeekly = (nextTime: string, nextDays: number[]) => {
    setLocalTime(nextTime);
    setWeeklyDays(nextDays);
    const cron = compileWeeklySchedule(nextTime, nextDays);
    onChange(cron ?? '');
  };

  if (mode === 'cron') return <CronEditor value={value} onChange={onChange} />;

  return (
    <div className="schedule-mode-editor__weekly">
      <fieldset className="schedule-mode-editor__days" aria-label="Run on days">
        {DAYS.map((day) => {
          const selected = weeklyDays.includes(day.value);
          return (
            <button
              key={day.label}
              type="button"
              className="schedule-mode-editor__day"
              aria-label={day.label}
              aria-pressed={selected}
              onClick={() =>
                updateWeekly(
                  localTime,
                  selected
                    ? weeklyDays.filter((value) => value !== day.value)
                    : [...weeklyDays, day.value],
                )
              }
            >
              {day.short}
            </button>
          );
        })}
      </fieldset>
      <label className="schedule-mode-editor__time-row">
        <span>At</span>
        {/* The zone is stated once, in the summary under the editor; the
            field's accessible name still carries it. */}
        <input
          aria-label={`Time in ${timezone}`}
          type="time"
          value={localTime}
          onChange={(event) => updateWeekly(event.target.value, weeklyDays)}
        />
      </label>
      {weeklyDays.length === 0 && (
        <span className="schedule__field-error" role="alert">
          Choose at least one day.
        </span>
      )}
    </div>
  );
}
