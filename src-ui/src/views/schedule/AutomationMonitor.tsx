import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { PageSection } from '../../components/PageSection';
import { localTime } from '../../components/scheduler/JobDetail';
import { ErrorState } from '../../components/state';
import {
  isPlainLeftClick,
  useNavigation,
} from '../../contexts/NavigationContext';
import {
  useResolveIndeterminateJobMonitor,
  useRestartJobMonitor,
} from '../../hooks/useScheduler';

function monitorTime(ms: number) {
  if (ms > 0 && ms % 60000 === 0) return `${(ms / 60000).toLocaleString()} min`;
  if (ms > 0 && ms % 1000 === 0) return `${(ms / 1000).toLocaleString()} sec`;
  return `${ms.toLocaleString()} ms`;
}

function monitorAmount(
  used?: number,
  limit?: number,
  format = (n: number) => n.toLocaleString(),
) {
  if (used === undefined)
    return limit === undefined
      ? 'Not reported'
      : `Not reported · limit ${format(limit)}`;
  return limit === undefined
    ? format(used)
    : `${format(used)} of ${format(limit)}`;
}

export function AutomationMonitor({
  name,
  jobId,
  monitor,
  state,
}: {
  name: string;
  jobId: string | undefined;
  monitor: NonNullable<SchedulerJob['monitor']>;
  state: SchedulerJob['monitorState'];
}) {
  const { navigate } = useNavigation();
  const restart = useRestartJobMonitor();
  const resolve = useResolveIndeterminateJobMonitor();
  const [expanded, setExpanded] = useState(false);
  // Unknown totals may still include earlier receipts, or a zero from SUM.
  const usage = state?.usageKnown === true ? state : undefined;
  const { budget } = monitor;
  const limits = [
    budget?.maxTurns !== undefined &&
      `${budget.maxTurns.toLocaleString()} ${budget.maxTurns === 1 ? 'turn' : 'turns'}`,
    budget?.maxTokens !== undefined &&
      `${budget.maxTokens.toLocaleString()} tokens`,
    budget?.maxRuntimeMs !== undefined && monitorTime(budget.maxRuntimeMs),
  ]
    .filter(Boolean)
    .join(' · ');
  const taskId = state?.triggeredTaskId;
  const taskHref = taskId ? `/tasks/${encodeURIComponent(taskId)}` : null;
  const triggerId = state?.triggerId;
  const fingerprint =
    state?.lastTriggeredFingerprint ?? state?.lastSuccessfulFingerprint;
  const paused = state?.usageKnown === false;
  const unresolved = paused || state?.needsResolution === true;
  const canRestart = !unresolved && state?.lastOutcome === 'terminal';
  return (
    <PageSection
      region
      className="page-section--embedded"
      bodyClassName="automation-page__monitor"
      title="Monitor"
      headingAs="h3"
    >
      {unresolved ? (
        <p role="status">
          {paused
            ? 'This run’s usage wasn’t reported, so the monitor is paused.'
            : 'Station couldn’t confirm how this Task ended, so the monitor is paused.'}
          {triggerId && ' Resolve it from Task evidence to continue.'}
        </p>
      ) : canRestart ? (
        <p role="status">
          This monitor stopped. Restarting clears its usage and lets it start
          new Tasks.
        </p>
      ) : state?.nextAction ? (
        <p>{state.nextAction}</p>
      ) : null}
      <dl className="automation-page__facts">
        {taskHref && (
          <>
            <dt>Task</dt>
            <dd>
              <a
                href={taskHref}
                onClick={(event) => {
                  if (!isPlainLeftClick(event)) return;
                  event.preventDefault();
                  navigate(taskHref);
                }}
              >
                {taskId}
              </a>
            </dd>
          </>
        )}
        {usage ? (
          <>
            <dt>Turns</dt>
            <dd>{monitorAmount(usage.completedTurns, budget?.maxTurns)}</dd>
            <dt>Tokens</dt>
            <dd>{monitorAmount(usage.consumedTokens, budget?.maxTokens)}</dd>
            <dt>Run time</dt>
            <dd>
              {monitorAmount(
                usage.consumedRuntimeMs,
                budget?.maxRuntimeMs,
                monitorTime,
              )}
            </dd>
          </>
        ) : (
          <>
            <dt>Usage</dt>
            <dd>Not reported</dd>
            {limits && (
              <>
                <dt>Budget</dt>
                <dd>{limits}</dd>
              </>
            )}
          </>
        )}
      </dl>
      {unresolved && triggerId && resolve.isError && (
        <ErrorState
          variant="compact"
          title={
            paused ? 'Couldn’t resolve usage' : 'Couldn’t confirm the result'
          }
          description="Check the Task and try again."
        />
      )}
      {canRestart && restart.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t restart the monitor"
          description="Reload the page and try again."
        />
      )}
      <div className="automation-page__monitor-actions">
        <DisclosureToggle
          expanded={expanded}
          onToggle={() => setExpanded(!expanded)}
        >
          Probe details
        </DisclosureToggle>
        {unresolved && triggerId && (
          <Button
            onClick={() => resolve.mutate({ target: name, triggerId })}
            pending={resolve.isPending}
            pendingLabel="Checking Task evidence…"
          >
            Resolve from Task evidence
          </Button>
        )}
        {canRestart && (
          <Button
            onClick={() => restart.mutate({ target: name, jobId })}
            pending={restart.isPending}
            pendingLabel="Restarting…"
          >
            Restart monitor
          </Button>
        )}
      </div>
      {expanded && (
        <dl className="automation-page__probe">
          <dt>Pull request to review</dt>
          <dd>{monitor.target}</dd>
          <dt>Last probe</dt>
          <dd>
            {state?.lastOutcome?.replaceAll('-', ' ') ?? 'Not observed'}
            {state?.lastObservedAt && ` · ${localTime(state.lastObservedAt)}`}
          </dd>
          {fingerprint && (
            <>
              <dt>Fingerprint</dt>
              <dd>{fingerprint}</dd>
            </>
          )}
          {budget?.maxWallRuntimeMs !== undefined && (
            <>
              <dt>Wall time limit</dt>
              <dd>{monitorTime(budget.maxWallRuntimeMs)}</dd>
            </>
          )}
        </dl>
      )}
    </PageSection>
  );
}
