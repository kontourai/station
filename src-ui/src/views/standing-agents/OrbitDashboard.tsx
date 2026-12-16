import type {
  OrbitDashboard as Layout,
  StandingAgentRecord,
} from '@kontourai/station-contracts/standing-agents';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import type { CompanionChat } from '../../components/chat/ChatInteractionContexts';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { runInstant } from '../../utils/runTime';
import { OrbitPullRequests } from './OrbitPullRequests';
import { recentRuns } from './OrbitRuns';
import {
  dashboardProposal,
  defaultDashboard,
  lastReply,
  proposalPrompt,
} from './orbitDashboardLayout';
import { useOrbitHistory, useStandingAgentRoutines } from './useStandingAgents';

function RoutineCard({
  agent,
  scope,
  history,
  routines,
  onDraft,
}: {
  agent: StandingAgentRecord;
  scope: ApiRequestScope;
  history: boolean;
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
      <p className="orbit-panel-meta">
        {history ? 'No recent runs.' : 'Add a routine in Setup.'}
      </p>
    );
  if (history) {
    const row = recentRuns(
      jobs,
      query.data ?? [],
      agent.home.conversationId,
    ).at(-1);
    return row ? (
      <>
        <strong>{row.job.name}</strong>
        <p className="orbit-panel-meta">
          {row.outcome} · {row.when}
        </p>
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
      <p className="orbit-panel-meta">No recent runs.</p>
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
    <p>
      {jobs.some((job) => job.enabled && job.eventTrigger)
        ? 'Waiting for a webhook'
        : jobs.some((job) => job.enabled)
          ? 'No scheduled time available'
          : 'All routines paused'}
    </p>
  );
}

export function OrbitDashboard({
  agent,
  scope,
  chat,
  edit,
  revealChat,
}: {
  agent: StandingAgentRecord;
  scope: ApiRequestScope;
  chat: CompanionChat;
  edit: (suggestion?: Layout) => void;
  revealChat: () => void;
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
  const [notice, setNotice] = useState('');
  const [request, setRequest] = useState('');
  const id = useId();
  const reply = lastReply(chat.messages);
  const proposal = reply && dashboardProposal(reply);
  const excerpt = reply?.replace(/\s+/g, ' ');
  const onDraft = (text: string) => {
    if (!scope.isCurrent() || !chat.appendDraft?.(text)) {
      setNotice(
        'The home chat is not ready for a draft. Check your access or try again.',
      );
      return false;
    }
    setNotice('');
    revealChat();
    return true;
  };
  return (
    <>
      <div className="orbit-panel-line">
        <h2>Dashboard</h2>
        <Button onClick={() => edit()}>Customize</Button>
      </div>
      {notice ? (
        <p role="status" className="orbit-panel-meta">
          {notice}
        </p>
      ) : null}
      {proposal && JSON.stringify(proposal) !== JSON.stringify(dashboard) ? (
        <section className="orbit-panel-item content-stack">
          <strong>{agent.name} suggested a dashboard</strong>
          <Button variant="primary" onClick={() => edit(proposal)}>
            Review suggestion
          </Button>
        </section>
      ) : null}
      {dashboard.shortcuts.length ? (
        <section className="orbit-panel-item content-stack">
          <h3>Shortcuts</h3>
          {dashboard.shortcuts.map((item) => (
            <Button
              key={item.label}
              title={item.prompt}
              onClick={() => onDraft(item.prompt)}
            >
              {item.label}
            </Button>
          ))}
        </section>
      ) : null}
      {dashboard.sections.map((section) => {
        if (section === 'reply')
          return (
            <section className="orbit-panel-item content-stack" key={section}>
              <h3>Latest reply</h3>
              <p className="orbit-panel-reply">
                {proposal
                  ? 'Dashboard suggestion in chat.'
                  : excerpt
                    ? excerpt.length > 160
                      ? `${excerpt.slice(0, 160)}…`
                      : excerpt
                    : chat.messages
                      ? 'No reply yet.'
                      : 'Waiting for chat history.'}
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
            <section className="orbit-panel-item content-stack" key={section}>
              <OrbitPullRequests
                conversationId={agent.home.conversationId}
                onDraft={onDraft}
              />
            </section>
          );
        return (
          <section className="orbit-panel-item content-stack" key={section}>
            <h3>{section === 'runs' ? 'Last run' : 'Next run'}</h3>
            <RoutineCard
              agent={agent}
              scope={scope}
              routines={routines}
              history={section === 'runs'}
              onDraft={onDraft}
            />
          </section>
        );
      })}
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
