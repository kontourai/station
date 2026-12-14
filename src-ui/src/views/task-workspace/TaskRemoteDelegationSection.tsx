import { parseVerifiedWorkspaceRevision } from '@kontourai/station-contracts/execution-preparation';
import type {
  TaskRecord,
  TaskRemoteDelegation,
} from '@kontourai/station-contracts/task-graph';
import { useTaskRemoteDelegationsQuery } from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import './TaskRemoteDelegationSection.css';
import { StatusChip } from '../../components/StatusChip';
import { StatusSummary } from '../../components/StatusSummary';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';

type RequestScope = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;

function AttemptStatus({ evidence }: Pick<TaskRemoteDelegation, 'evidence'>) {
  if (evidence.state === 'refused')
    return <StatusChip tone="negative">Start refused</StatusChip>;
  if (evidence.state === 'unknown')
    return <StatusChip tone="caution">Start unconfirmed</StatusChip>;
  switch (evidence.result?.outcome) {
    case 'completed':
      return <StatusChip tone="positive">Completed</StatusChip>;
    case 'aborted':
      return <StatusChip tone="neutral">Stopped</StatusChip>;
    case 'error':
      return <StatusChip tone="negative">Failed</StatusChip>;
    case 'exited':
    case 'interrupted':
      return <StatusChip tone="caution">Interrupted</StatusChip>;
    default:
      return <StatusChip tone="neutral">Start confirmed</StatusChip>;
  }
}

function DelegationAttempt({
  attemptId,
  environmentId,
  runnerName,
  evidence,
}: TaskRemoteDelegation) {
  const accepted = evidence.state === 'accepted' ? evidence : undefined;
  const revision = parseVerifiedWorkspaceRevision(accepted?.workspaceRevision);
  return (
    <details className="task-workspace__record-details">
      <summary>
        <span className="remote-delegation__status">
          <AttemptStatus evidence={evidence} />
        </span>
        {runnerName ?? 'Paired Station'}
      </summary>
      <div className="content-stack">
        {evidence.state === 'unknown' && (
          <p>The runner may have started. Wait for confirmation.</p>
        )}
        {accepted?.result && <blockquote>{accepted.result.text}</blockquote>}
        <StatusSummary
          title={revision?.resourceId ?? 'Workspace revision'}
          badge={
            revision
              ? { label: 'Matched', tone: 'positive' }
              : { label: 'Unverified', tone: 'neutral' }
          }
          current={revision?.value}
          checkedAt={revision ? Date.parse(revision.checkedAt) : undefined}
        />
        <details>
          <summary>Run IDs</summary>
          <dl className="task-workspace__details">
            <div className="task-workspace__detail">
              <dt>Station</dt>
              <dd>{environmentId}</dd>
            </div>
            <div className="task-workspace__detail">
              <dt>Attempt</dt>
              <dd>{attemptId}</dd>
            </div>
            {accepted && (
              <>
                <div className="task-workspace__detail">
                  <dt>Runner Task</dt>
                  <dd>{accepted.taskId}</dd>
                </div>
                <div className="task-workspace__detail">
                  <dt>Run</dt>
                  <dd>{accepted.turnId}</dd>
                </div>
              </>
            )}
          </dl>
        </details>
      </div>
    </details>
  );
}

export function TaskRemoteDelegationSection({ task }: { task: TaskRecord }) {
  const previews = useSurfaceVisibilityFlags();
  const scope = useHostRequestAuthorityScope();
  if (!scope || !task.sessionId || !previews.has('peer-delegation-recovery'))
    return null;
  return (
    <RemoteDelegations
      key={JSON.stringify([
        scope.apiBase,
        scope.authorityKey,
        task.id,
        task.createdAt,
      ])}
      task={task}
      scope={scope}
    />
  );
}

function RemoteDelegations({
  task,
  scope,
}: {
  task: TaskRecord;
  scope: RequestScope;
}) {
  const view = useTaskRemoteDelegationsQuery(task.id, task.createdAt, scope);
  if (!scope.isCurrent()) return null;
  if (view.isLoading)
    return <SkeletonBlock label="Loading remote delegations" />;
  if (view.isError)
    return (
      <ErrorState
        variant="compact"
        title="Remote delegations unavailable"
        action={
          <Button
            onClick={() => void view.refetch()}
            disabled={view.isFetching}
          >
            Retry
          </Button>
        }
      />
    );
  if (!view.data?.attempts.length) return null;
  return (
    <section
      className="content-stack task-workspace__remote-delegations"
      aria-label="Remote delegations"
    >
      <h3>Remote delegations</h3>
      {view.data.attempts.map((attempt) => (
        <DelegationAttempt key={attempt.attemptId} {...attempt} />
      ))}
      {view.data.more && <p>Showing the most recent attempts.</p>}
    </section>
  );
}
