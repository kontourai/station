import {
  SCHEDULER_CHECK_EXIT,
  SCHEDULER_CHECK_LIMITS,
  type SchedulerJobCheck,
} from '@kontourai/station-contracts/scheduler';
import { Select } from '@kontourai/ui/react';

const TIMEOUTS: ReadonlyArray<readonly [number, string]> = [
  [30, '30 seconds'],
  [60, '1 minute'],
  [300, '5 minutes'],
  [600, '10 minutes'],
];

export interface CheckScriptValue {
  script: string;
  timeoutSecs: number;
}

export function checkScriptValue(
  check: SchedulerJobCheck | undefined,
): CheckScriptValue {
  return {
    script: check?.script ?? '',
    timeoutSecs:
      check?.timeoutSecs ?? SCHEDULER_CHECK_LIMITS.defaultTimeoutSecs,
  };
}

/** The check to send; an empty script is none. */
export function checkFromValue(
  value: CheckScriptValue,
): SchedulerJobCheck | undefined {
  return value.script.trim() ? { ...value } : undefined;
}

/** #6862: the script that decides whether each run starts the agent. */
export function CheckScriptField({
  value,
  onChange,
}: {
  value: CheckScriptValue;
  onChange: (value: CheckScriptValue) => void;
}) {
  const options = TIMEOUTS.some(([secs]) => secs === value.timeoutSecs)
    ? TIMEOUTS
    : [
        [value.timeoutSecs, `${value.timeoutSecs} seconds`] as const,
        ...TIMEOUTS,
      ];
  return (
    <div className="schedule__field">
      <label htmlFor="schedule-check" className="schedule__field-label">
        Check first (optional)
      </label>
      <textarea
        id="schedule-check"
        className="schedule__check-script"
        value={value.script}
        onChange={(event) => onChange({ ...value, script: event.target.value })}
        rows={3}
        maxLength={SCHEDULER_CHECK_LIMITS.scriptMaxChars}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-describedby="schedule-check-hint"
        placeholder={`git fetch -q || exit 1\nnew=$(git log ..@{u}) || exit 1\n[ -n "$new" ] || exit ${SCHEDULER_CHECK_EXIT.nothingToDo}`}
      />
      <span id="schedule-check-hint" className="schedule__field-hint">
        Runs on Station’s computer. Exit {SCHEDULER_CHECK_EXIT.work} starts the
        agent, {SCHEDULER_CHECK_EXIT.nothingToDo} means nothing to do, and
        anything else fails the run.
      </span>
      {value.script.trim() && (
        <Select
          aria-label="Stop the check after"
          value={String(value.timeoutSecs)}
          onChange={(event) =>
            onChange({ ...value, timeoutSecs: Number(event.target.value) })
          }
        >
          {options.map(([secs, label]) => (
            <option key={secs} value={secs}>
              Stop after {label}
            </option>
          ))}
        </Select>
      )}
    </div>
  );
}
