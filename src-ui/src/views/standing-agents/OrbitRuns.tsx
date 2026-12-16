import type { RunSummary } from '@kontourai/station-contracts/runs';
import type {
  StandingAgentRecord,
  StandingAgentRoutineLink,
} from '@kontourai/station-contracts/standing-agents';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useMemo, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import { runInstant } from '../../utils/runTime';
import { type AutomationRun, automationRuns } from '../schedule/automationRuns';
import { OrbitPatch, type OrbitRunTrigger } from './OrbitPatch';
import { patchVariant } from './OrbitSetup';
import { useOrbitHistory, useStandingAgentRoutines } from './useStandingAgents';

const outcomes: Record<AutomationRun['outcome'], string> = {
  worked: 'Completed',
  failed: 'Failed',
  unknown: 'Outcome unknown',
  skipped: 'Skipped',
  running: 'Running',
};
const labels: Record<OrbitRunTrigger, string> = {
  manual: 'Manual',
  schedule: 'Scheduled',
  webhook: 'Webhook routine',
  unknown: 'Routine',
};

function recentRuns(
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
          <h2>{agent.name}</h2>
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
                </span>
              </div>
              <strong>{row.job.name}</strong>
              {row.reason ? <p>{row.reason}</p> : null}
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
          {!history && hasJobs ? (
            <p>
              {next
                ? 'Next run · ' +
                  runInstant(Date.parse(next), { date: true, zone: true })
                : null}
              {next && hasEvent ? ' · ' : null}
              {hasEvent ? 'Signed webhook enabled' : null}
              {routines.data?.every((job) => !job.enabled)
                ? 'All routines paused'
                : null}
            </p>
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
                },
              },
            ]}
            primary={
              <Button variant="primary" onClick={openChat}>
                Open home chat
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
                <Button onClick={setup}>Manage routines</Button>
              )
            }
          />
        </div>
      </div>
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
