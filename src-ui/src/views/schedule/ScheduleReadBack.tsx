import type { SchedulerSchedule } from '@kontourai/station-contracts/scheduler';
import {
  type ClientRequestOptions,
  previewSchedule,
} from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { browserTimeZone } from '../../components/scheduler/scheduleValue';
import { usePreviewSchedule } from '../../hooks/useScheduler';
import { scheduleSentence } from '../../lib/scheduleSentence';
import { inAnotherZone, runInstant } from '../../utils/runTime';
import { AwaitedText } from './AwaitedText';
import '../ScheduleView.css';

const DAY_MS = 86_400_000;

export function scheduleMoment(time: number, timezone?: string): string {
  return runInstant(time, {
    weekday: true,
    date: true,
    zone: Boolean(timezone),
    timeZone: timezone,
  });
}

interface ReadBackProps {
  schedule: SchedulerSchedule;
  paused?: boolean;
  holdReason?: string;
  finished?: boolean;
  nextRun?: string;
  scope?: NonNullable<ClientRequestOptions['requestScope']> & {
    isCurrent(): boolean;
  };
  previewEnabled?: boolean;
  /**
   * The editor's reading: the rule and its next runs both in the schedule's
   * zone, so the hour a person types is the hour they read. Without it the
   * next runs are on the reader's clock, as in the list and the week.
   */
  showScheduleZone?: boolean;
}

export function ScheduleReadBack(props: ReadBackProps) {
  return props.scope ? (
    <ScopedScheduleReadBack {...props} scope={props.scope} />
  ) : (
    <HostScheduleReadBack {...props} />
  );
}

function HostScheduleReadBack(props: ReadBackProps) {
  const cron = props.schedule.kind === 'cron' ? props.schedule : undefined;
  const result = usePreviewSchedule(
    props.previewEnabled === false || props.holdReason
      ? null
      : (cron?.expr ?? null),
    cron?.timezone,
  );
  return <ReadBack {...props} result={result} />;
}

function ScopedScheduleReadBack(
  props: ReadBackProps & {
    scope: NonNullable<ReadBackProps['scope']>;
  },
) {
  const { scope, schedule, previewEnabled } = props;
  const cron = schedule.kind === 'cron' ? schedule : undefined;
  const result = useQuery({
    queryKey: [
      'automation-form-preview',
      scope.apiBase,
      scope.authorityKey,
      cron?.expr,
      cron?.timezone,
    ],
    enabled: Boolean(scope.isCurrent() && cron && previewEnabled !== false),
    queryFn: ({ signal }) =>
      previewSchedule(scope.apiBase, cron!.expr, 3, {
        timezone: cron!.timezone,
        requestScope: scope,
        signal,
      }),
    staleTime: 60_000,
  });
  return <ReadBack {...props} result={result} />;
}

function ReadBack({
  schedule,
  paused = false,
  holdReason,
  finished = false,
  nextRun,
  previewEnabled,
  showScheduleZone,
  result: { data, isLoading, isError },
}: ReadBackProps & {
  result: { data?: string[]; isLoading?: boolean; isError?: boolean };
}) {
  const timezone =
    schedule.kind === 'cron' ? (schedule.timezone ?? 'UTC') : undefined;
  const dates = (previewEnabled === false ? [] : (data ?? []))
    .map((value) => Date.parse(value))
    .filter(Number.isFinite)
    .slice(0, 3);
  const sentence = scheduleSentence(
    schedule,
    showScheduleZone ? timezone : browserTimeZone(),
  );
  const whose =
    !showScheduleZone && inAnotherZone(schedule, browserTimeZone())
      ? ' your time'
      : '';
  const moment = (time: number) =>
    scheduleMoment(time, showScheduleZone ? timezone : undefined);
  function describeNextRun() {
    if (holdReason) return holdReason;
    if (paused) {
      const resumeTime = schedule.kind === 'cron' ? dates[0] : undefined;
      return resumeTime === undefined
        ? 'No runs while paused.'
        : `No runs while paused. Resumes with the next ${moment(resumeTime)}${whose}.`;
    }
    if (finished) return undefined;
    if (schedule.kind === 'at') return 'Runs once';
    if (schedule.kind === 'every') {
      const start =
        nextRun === undefined
          ? Date.now() + schedule.everyMs
          : Date.parse(nextRun);
      if (!Number.isFinite(start)) return undefined;
      const label = nextRun === undefined ? 'First run about' : 'Next run';
      return `${label} ${scheduleMoment(start)}, then ${sentence.toLowerCase()}`;
    }
    if (previewEnabled === false) return undefined;
    if (dates.length)
      return `Next: ${dates.map(moment).join(' · ')}${whose && `,${whose}`}`;
    if (isLoading)
      return (
        <AwaitedText label="Loading next runs">
          Next:{' '}
          {[1, 2, 3]
            .map((day) => moment(Date.now() + day * DAY_MS))
            .join(' · ')}
        </AwaitedText>
      );
    if (isError) return 'Couldn’t read the next runs.';
    return undefined;
  }
  const detail = describeNextRun();
  return (
    <div className="schedule-read-back" aria-live="polite">
      <p className="schedule-read-back__rule">
        {sentence}
        {showScheduleZone && timezone && ` · ${timezone}`}
      </p>
      {detail && <p className="schedule-read-back__next">{detail}</p>}
    </div>
  );
}
