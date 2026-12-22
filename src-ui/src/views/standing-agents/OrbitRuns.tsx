import type { RunSummary } from '@kontourai/station-contracts/runs';
import type {
  StandingAgentRecord,
  StandingAgentRoutineLink,
} from '@kontourai/station-contracts/standing-agents';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useEffect, useMemo, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import { cronToHuman } from '../../lib/scheduleSentence';
import { durationText, runInstant } from '../../utils/runTime';
import { type AutomationRun, automationRuns } from '../schedule/automationRuns';
import { OrbitPatch, type OrbitRunTrigger, patchVariant } from './OrbitPatch';
import { OrbitReceipt } from './OrbitReceipt';
import { useOrbitHistory, useStandingAgentRoutines } from './useStandingAgents';

const outcomes: Record<AutomationRun['outcome'], string> = {
  worked: 'Completed',
  failed: 'Failed',
  unknown: 'Outcome unknown',
  skipped: 'Skipped',
  'nothing-to-do': 'Nothing to do',
  running: 'Running',
  waiting: 'Waiting',
};
const labels: Record<OrbitRunTrigger, string> = {
  manual: 'Manual',
  schedule: 'Scheduled',
  webhook: 'Webhook routine',
  unknown: 'Routine',
};

export function recentRuns(
  routines: StandingAgentRoutineLink[],
  runs: RunSummary[],
  conversationId: string,
) {
  const grouped = new Map<string, RunSummary[]>();
  for (const run of runs) {
    if (!run.sourceId || run.metadata?.skipped === 'late') continue;
    const rows = grouped.get(run.sourceId) ?? [];
    rows.push(run);
    grouped.set(run.sourceId, rows);
  }
  return routines
    .flatMap((job) =>
      automationRuns(
        grouped.get(job.id) ?? [],
        { name: job.id, provider: 'built-in' },
        24,
      )
        .filter(
          (row) => !row.conversationId || row.conversationId === conversationId,
        )
        .map((row) => {
          // Webhooks and Run now share a manual scheduler claim. Only the routine kind is known.
          const trigger: OrbitRunTrigger = job.eventTrigger
            ? 'webhook'
            : row.manual
              ? 'manual'
              : job.cron
                ? 'schedule'
                : 'unknown';
          const when = runInstant(Date.parse(row.startedAt), { date: true });
          return {
            id: row.id,
            logId: row.run.metadata?.legacyLogId,
            duration: row.durationSecs,
            job,
            when,
            trigger,
            label: `${job.name} · ${when}`,
            failed: row.outcome === 'failed',
            outcome: outcomes[row.outcome],
            reason: row.reason,
            startedAt: row.startedAt,
          };
        }),
    )
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
    .slice(-24);
}

export function OrbitRuns({
  scope,
  agent,
  history,
  openChat,
  setup,
}: {
  scope: ApiRequestScope;
  agent: StandingAgentRecord;
  history: boolean;
  openChat: () => void;
  setup: () => void;
}) {
  const { navigate } = useNavigation();
  const routines = useStandingAgentRoutines(scope, agent.id, true);
  const hasJobs = !!routines.data?.length;
  const query = useOrbitHistory(scope, routines.data, history);
  const rows = useMemo(
    () =>
      recentRuns(
        routines.data ?? [],
        query.data ?? [],
        agent.home.conversationId,
      ),
    [routines.data, query.data, agent.home.conversationId],
  );
  const [choice, setChoice] = useState<string>();
  const picked = history ? rows.find((row) => row.id === choice) : undefined;
  const row = picked ?? rows.at(-1);
  const previous =
    row &&
    rows
      .slice(0, rows.indexOf(row))
      .reverse()
      .find((item) => item.job.id === row.job.id);
  const [refresh, setRefresh] = useState(0);
  const running = rows.some((item) => item.outcome === 'Running');
  const { refetch } = query;
  useEffect(() => {
    if (!running || history) return;
    const timer = setInterval(() => void refetch(), 10_000);
    return () => clearInterval(timer);
  }, [running, history, refetch]);
  const failure = routines.isError
    ? routines
    : hasJobs && query.isError
      ? query
      : null;
  const next = routines.data
    ?.flatMap((job) => (job.enabled && job.nextRun ? [job.nextRun] : []))
    .sort()[0];
  const hasEvent = routines.data?.some(
    (job) => job.enabled && job.eventTrigger,
  );
  const paused = hasJobs && routines.data?.every((job) => !job.enabled);
  const firstRun = paused && !row;
  const onlyJob = routines.data?.length === 1 ? routines.data[0] : undefined;
  if (failure)
    return (
      <div className="standing-agent-panel">
        <ErrorState
          title="Couldn't load routine activity"
          action={<Button onClick={() => void failure.refetch()}>Retry</Button>}
        />
      </div>
    );
  if (routines.isPending || (hasJobs && query.isPending))
    return <SkeletonBlock />;
  return (
    <section
      className="standing-agent-panel content-stack"
      aria-label={history ? 'Run history' : 'Latest activity'}
    >
      <div className="orbit-report">
        <svg
          className="orbit-landscape"
          viewBox="0 0 480 180"
          preserveAspectRatio="xMaxYMax slice"
          aria-hidden="true"
        >
          <circle cx="343" cy="113" r="88" fill="#ffb563" />
          <path
            d="M246 70H438 M246 80H438 M246 90H438 M246 100H438 M246 110H438"
            stroke="#172a42"
            strokeWidth="4"
          />
          <path
            fill="#39546d"
            d="M0 164 92 121 148 144 239 84 285 111 312 102 357 123 433 64 480 86V180H0Z"
          />
          <path
            fill="#253f59"
            d="M0 168 72 150 95 153 170 109 248 149 310 119 360 135 480 92V180H0Z"
          />
          <path
            fill="#102034"
            d="M0 178 136 140 195 162 259 132 309 154 347 142 379 147 480 109V180H0Z"
          />
          <ellipse
            cx="335"
            cy="90"
            rx="209"
            ry="66"
            transform="rotate(-21 335 90)"
            stroke="#fff0cb"
            strokeDasharray="2 5"
            fill="none"
          />
        </svg>
        <OrbitPatch
          name={agent.name}
          variant={patchVariant(agent)}
          runs={rows}
          selected={row ? rows.indexOf(row) : undefined}
          onSelect={
            history && row ? (index) => setChoice(rows[index]?.id) : undefined
          }
        />
        <div className="content-stack" aria-live="polite">
          {row ? <strong>{agent.name}</strong> : null}
          <h2>{row?.job.name ?? agent.name}</h2>
          {row ? (
            <>
              <div className="orbit-meta">
                <StatusChip
                  tone={
                    row.failed
                      ? 'negative'
                      : row.outcome === 'Completed'
                        ? 'positive'
                        : 'neutral'
                  }
                >
                  {row.outcome}
                </StatusChip>
                <span>
                  {row.when} · {labels[row.trigger]}
                  {row.duration != null
                    ? ` · ${durationText(row.duration)}`
                    : null}
                </span>
              </div>

              {row.reason ? <p>{row.reason}</p> : null}
            </>
          ) : firstRun ? (
            <>
              <strong>All routines paused</strong>
              {onlyJob?.cron ? (
                <p>
                  {cronToHuman(onlyJob.cron, {
                    timezone: onlyJob.timezone,
                  }) ?? `${onlyJob.cron} ${onlyJob.timezone ?? 'UTC'}`}
                </p>
              ) : null}
              <p>Run once or enable a routine in Setup.</p>
            </>
          ) : (
            <>
              <p>
                {hasJobs
                  ? 'No recent runs available.'
                  : 'No routines yet. Add a schedule or signed webhook in Setup.'}
              </p>
              <p>{agent.instructions}</p>
            </>
          )}
          {!history && hasJobs && !firstRun ? (
            <p>
              {next
                ? 'Next run · ' +
                  runInstant(Date.parse(next), { date: true, zone: true })
                : null}
              {next && hasEvent ? ' · ' : null}
              {hasEvent ? 'Signed webhook enabled' : null}
              {paused ? 'All routines paused' : null}
            </p>
          ) : null}
        </div>
      </div>
      {row?.job.supportsReceipts && typeof row.logId === 'string' ? (
        <OrbitReceipt
          key={`${row.id}:${refresh}`}
          previous={
            previous && typeof previous.logId === 'string'
              ? { logId: previous.logId, when: previous.when }
              : undefined
          }
          scope={scope}
          agent={agent}
          job={row.job}
          logId={row.logId}
          running={row.outcome === 'Running'}
          openChat={openChat}
        />
      ) : null}
      <ActionRow
        primaryFirst
        overflowLabel="Orbit actions"
        overflow={[
          {
            key: 'refresh',
            label: 'Refresh activity',
            disabled: routines.isFetching || query.isFetching,
            onSelect: () => {
              void routines.refetch();
              if (hasJobs) void query.refetch();
              setRefresh((value) => value + 1);
            },
          },
        ]}
        primary={
          <Button variant="primary" onClick={firstRun ? setup : openChat}>
            {firstRun ? 'Manage routines' : 'Open home chat'}
          </Button>
        }
        secondary={
          history && row ? (
            <Button
              onClick={() =>
                navigate(
                  `/automations/${encodeURIComponent(row.job.id)}?run=${encodeURIComponent(row.id)}`,
                )
              }
            >
              Run details
            </Button>
          ) : (
            <Button onClick={firstRun ? openChat : setup}>
              {firstRun ? 'Open home chat' : 'Manage routines'}
            </Button>
          )
        }
      />
      {history && rows.length > 0 ? (
        <section className="content-stack">
          <h3>Recent runs</h3>
          <p>
            Each stitch shows a run from a current routine. Showing up to 24.
          </p>
          <div className="orbit-log">
            {rows
              .slice()
              .reverse()
              .map((item) => (
                <Button
                  key={item.id}
                  variant="ghost"
                  aria-pressed={row?.id === item.id}
                  onClick={() => setChoice(item.id)}
                >
                  <span>{item.when}</span>
                  <strong>{item.job.name}</strong>
                  <span>{labels[item.trigger]}</span>
                  <span>{item.outcome}</span>
                </Button>
              ))}
          </div>
        </section>
      ) : null}
    </section>
  );
}
