import type { SchedulerSchedule } from '@kontourai/station-contracts/scheduler';
import { usePreviewSchedule } from '../../hooks/useScheduler';
import { scheduleSentence } from '../../lib/scheduleSentence';

export function scheduleMoment(time: number, timezone?: string): string {
  return new Date(time).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(timezone ? { timeZone: timezone, timeZoneName: 'short' } : {}),
  });
}

export function ScheduleReadBack({
  schedule,
  paused = false,
  finished = false,
  nextRun,
}: {
  schedule: SchedulerSchedule;
  paused?: boolean;
  finished?: boolean;
  nextRun?: string;
}) {
  const timezone =
    schedule.kind === 'cron' ? (schedule.timezone ?? 'UTC') : undefined;
  const { data, isLoading, isError } = usePreviewSchedule(
    schedule.kind === 'cron' ? schedule.expr : null,
    schedule.kind === 'cron' ? schedule.timezone : undefined,
  );
  const dates = (data ?? [])
    .map((value) => Date.parse(value))
    .filter(Number.isFinite)
    .slice(0, 3);
  const intervalStart =
    nextRun === undefined
      ? Date.now() + (schedule.kind === 'every' ? schedule.everyMs : 0)
      : Date.parse(nextRun);
  const sentence = scheduleSentence(schedule, timezone);
  const detail = paused
    ? 'No runs while paused.'
    : finished
      ? undefined
      : schedule.kind === 'at'
        ? 'Runs once'
        : schedule.kind === 'every'
          ? Number.isFinite(intervalStart)
            ? `${nextRun === undefined ? 'First run about' : 'Next run'} ${scheduleMoment(intervalStart)}, then ${sentence.toLowerCase()}`
            : undefined
          : dates.length
            ? `Next: ${dates.map((time) => scheduleMoment(time, timezone)).join(' · ')}`
            : isLoading
              ? 'Checking next runs…'
              : isError
                ? 'Couldn’t read the next runs.'
                : undefined;
  return (
    <div className="schedule-read-back" aria-live="polite">
      <p className="automation-page__when">
        {sentence}
        {timezone && !sentence.includes(timezone) ? ` (${timezone})` : ''}
      </p>
      {detail && <p className="automation-page__muted">{detail}</p>}
    </div>
  );
}
