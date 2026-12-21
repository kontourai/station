import type { SchedulerSchedule } from '@kontourai/station-contracts/scheduler';
import {
  type ClientRequestOptions,
  previewSchedule,
} from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { browserTimeZone } from '../../components/scheduler/scheduleValue';
import { usePreviewSchedule } from '../../hooks/useScheduler';
import { useLocale } from '../../i18n/LocaleContext';
import { scheduleSentence } from '../../lib/scheduleSentence';
import { runInstant } from '../../utils/runTime';
import '../ScheduleView.css';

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
  finished?: boolean;
  nextRun?: string;
  scope?: NonNullable<ClientRequestOptions['requestScope']> & {
    isCurrent(): boolean;
  };
  previewEnabled?: boolean;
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
    props.previewEnabled === false ? null : (cron?.expr ?? null),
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
  finished = false,
  nextRun,
  previewEnabled,
  showScheduleZone,
  result: { data, isLoading, isError },
}: ReadBackProps & {
  result: { data?: string[]; isLoading?: boolean; isError?: boolean };
}) {
  const locale = useLocale();
  const timezone =
    schedule.kind === 'cron' ? (schedule.timezone ?? 'UTC') : undefined;
  const dates = (previewEnabled === false ? [] : (data ?? []))
    .map((value) => Date.parse(value))
    .filter(Number.isFinite)
    .slice(0, 3);
  const intervalStart =
    nextRun === undefined
      ? Date.now() + (schedule.kind === 'every' ? schedule.everyMs : 0)
      : Date.parse(nextRun);
  const sentence = scheduleSentence(
    schedule,
    showScheduleZone ? timezone : browserTimeZone(),
    locale,
  );
  const resumeTime = schedule.kind === 'cron' ? dates[0] : undefined;
  const detail = paused
    ? `No runs while paused.${resumeTime === undefined ? '' : ` Resumes with the next ${scheduleMoment(resumeTime, timezone)}.`}`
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
            : previewEnabled !== false && isLoading
              ? 'Checking next runs…'
              : previewEnabled !== false && isError
                ? 'Couldn’t read the next runs.'
                : undefined;
  return (
    <div className="schedule-read-back" aria-live="polite">
      <p className="schedule-read-back__rule" dir="auto">
        {sentence}
        {showScheduleZone && timezone && ` · ${timezone}`}
      </p>
      {detail && <p className="schedule-read-back__next">{detail}</p>}
    </div>
  );
}
