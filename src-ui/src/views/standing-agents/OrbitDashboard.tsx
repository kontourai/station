import type {
  OrbitDashboard as Layout,
  StandingAgentRecord,
} from '@kontourai/station-contracts/standing-agents';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { runInstant } from '../../utils/runTime';
import { OrbitPullRequests } from './OrbitPullRequests';
import { OrbitReceipt } from './OrbitReceipt';
import { recentRuns } from './OrbitRuns';
import {
  dashboardProposal,
  defaultDashboard,
  type OrbitScope,
  proposalPrompt,
} from './orbitDashboardLayout';
import { useOrbitHistory, useStandingAgentRoutines } from './useStandingAgents';

function RoutineCard({
  agent,
  scope,
  history,
  routines,
  openChat,
  setup,
  onDraft,
}: {
  agent: StandingAgentRecord;
  scope: OrbitScope;
  history: boolean;
  openChat: () => void;
  setup: () => void;
  routines: ReturnType<typeof useStandingAgentRoutines>;
  onDraft: (text: string) => void;
}) {
  const jobs = routines.data;
  const query = useOrbitHistory(scope, history ? jobs : undefined, history);
  if (routines.isPending || (history && jobs?.length && query.isPending))
    return <SkeletonBlock />;
  const error = routines.isError
    ? routines
    : history && query.isError
      ? query
      : null;
  if (error)
    return (
      <ErrorState
        variant="compact"
        title="Routine unavailable"
        action={<Button onClick={() => void error.refetch()}>Retry</Button>}
      />
    );
  if (!jobs?.length)
    return (
      <Empty
        variant="compact"
        label={
          history ? 'Run history will appear here.' : 'Add a routine in Setup.'
        }
      />
    );
  if (history) {
    const rows = recentRuns(jobs, query.data ?? [], agent.home.conversationId);
    const row = rows.at(-1);
    const previous =
      row &&
      rows
        .slice(0, -1)
        .reverse()
        .find((item) => item.job.id === row.job.id);
    return row ? (
      <>
        <strong>{row.job.name}</strong>
        <p className="orbit-panel-meta">
          {row.outcome} · {row.when}
        </p>
        {row.job.supportsReceipts && typeof row.logId === 'string' ? (
          <OrbitReceipt
            key={row.id}
            scope={scope}
            agent={agent}
            job={row.job}
            logId={row.logId}
            running={row.outcome === 'Running'}
            openChat={openChat}
            previous={
              previous && typeof previous.logId === 'string'
                ? { logId: previous.logId, when: previous.when }
                : undefined
            }
          />
        ) : null}
        <Button
          onClick={() =>
            onDraft(
              `Explain the ${row.job.name} run from ${row.when} (${row.outcome}) and suggest next steps. Ask before making changes.`,
            )
          }
        >
          {row.failed ? 'Investigate run' : 'Review results'}
        </Button>
      </>
    ) : (
      <Empty variant="compact" label="Run history will appear here." />
    );
  }
  const next = jobs
    .filter((job) => job.enabled && job.nextRun && !job.eventTrigger)
    .sort(
      (a, b) => Date.parse(a.nextRun ?? '') - Date.parse(b.nextRun ?? ''),
    )[0];
  if (next?.nextRun)
    return (
      <>
        <strong>{next.name}</strong>
        <time dateTime={next.nextRun}>
          {runInstant(Date.parse(next.nextRun), {
            date: true,
            weekday: true,
            zone: true,
          })}
        </time>
      </>
    );
  return (
    <>
      <p>
        {jobs.some((job) => job.enabled && job.eventTrigger)
          ? 'Waiting for a webhook'
          : jobs.some((job) => job.enabled)
            ? 'No scheduled time available'
            : 'All routines paused'}
      </p>
      <Button onClick={setup}>Manage routines</Button>
    </>
  );
}

export function OrbitDashboard({
  agent,
  scope,
  reply,
  draft: onDraft,
  openChat,
  setup,
  edit,
}: {
  agent: StandingAgentRecord;
  scope: OrbitScope;
  reply?: string;
  draft: (text: string) => boolean;
  openChat: () => void;
  setup: () => void;
  edit: (suggestion?: Layout) => void;
}) {
  const dashboard = agent.dashboard ?? defaultDashboard;
  const routines = useStandingAgentRoutines(
    scope,
    agent.id,
    dashboard.sections.some(
      (section) => section === 'runs' || section === 'schedule',
    ),
    60_000,
  );
  const noSchedule =
    routines.data?.length === 0 && dashboard.sections.includes('schedule');
  const [request, setRequest] = useState('');
  const id = useId();
  const proposal = reply && dashboardProposal(reply);
  const excerpt = reply?.replace(/\s+/g, ' ');
  return (
    <>
      <section className="content-stack">
        <div className="orbit-panel-line">
          <h2>{dashboard.shortcuts.length ? 'Shortcuts' : 'Overview'}</h2>
          <Button onClick={() => edit()}>Customize</Button>
        </div>
        {dashboard.shortcuts.length > 0 && (
          <div className="orbit-shortcuts">
            {dashboard.shortcuts.map((item) => (
              <Button
                key={item.label}
                title={item.prompt}
                onClick={() => onDraft(item.prompt)}
              >
                {item.label}
              </Button>
            ))}
          </div>
        )}
      </section>
      {noSchedule ? (
        <div className="content-stack">
          <p>{agent.instructions}</p>
          <Button onClick={setup}>Manage routines</Button>
        </div>
      ) : null}
      {proposal && JSON.stringify(proposal) !== JSON.stringify(dashboard) ? (
        <section className="orbit-panel-item content-stack">
          <strong>{agent.name} suggested a dashboard</strong>
          <Button variant="primary" onClick={() => edit(proposal)}>
            Review suggestion
          </Button>
        </section>
      ) : null}
      <div className="orbit-card-grid">
        {dashboard.sections.map((section) => {
          if ((section === 'runs' || section === 'schedule') && noSchedule)
            return null;
          if (section === 'reply')
            return (
              <section
                className="orbit-panel-item content-stack"
                key={section}
                data-card={section}
              >
                <h3>Latest reply</h3>
                <p className="orbit-panel-reply">
                  {proposal
                    ? 'Dashboard suggestion in chat.'
                    : excerpt
                      ? excerpt.length > 160
                        ? `${excerpt.slice(0, 160)}…`
                        : excerpt
                      : reply === undefined
                        ? 'Open chat to see the latest reply.'
                        : 'No reply yet.'}
                </p>
                <Button
                  onClick={() =>
                    onDraft(
                      'Summarize what changed since the last update. Cite sources and flag anything that needs my decision.',
                    )
                  }
                >
                  What changed?
                </Button>
              </section>
            );
          if (section === 'pullRequests')
            return (
              <section
                className="orbit-panel-item content-stack"
                key={section}
                data-card={section}
              >
                <OrbitPullRequests
                  conversationId={agent.home.conversationId}
                  onDraft={onDraft}
                />
              </section>
            );
          return (
            <section
              className="orbit-panel-item content-stack"
              key={section}
              data-card={section}
            >
              <h3>{section === 'runs' ? 'Last run' : 'Next run'}</h3>
              <RoutineCard
                agent={agent}
                scope={scope}
                routines={routines}
                openChat={openChat}
                setup={setup}
                history={section === 'runs'}
                onDraft={onDraft}
              />
            </section>
          );
        })}
      </div>
      <section className="orbit-panel-item content-stack">
        <label htmlFor={id}>Ask {agent.name} to customize</label>
        <textarea
          id={id}
          rows={2}
          value={request}
          onChange={(e) => setRequest(e.target.value)}
          maxLength={600}
          placeholder="Add a weekly review shortcut…"
        />
        <Button
          onClick={() => {
            if (onDraft(proposalPrompt(dashboard, request))) setRequest('');
          }}
        >
          Draft request
        </Button>
        <p className="orbit-panel-meta">
          Review the message before sending. Suggestions need your approval.
        </p>
      </section>
    </>
  );
}
