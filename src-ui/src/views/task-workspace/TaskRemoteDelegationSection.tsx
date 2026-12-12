import type {
  TaskRecord,
  TaskRemoteDelegation,
} from '@kontourai/station-contracts/task-graph';
import { useTaskRemoteDelegationsQuery } from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';

type RequestScope = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;

function stateLabel(evidence: TaskRemoteDelegation['evidence']) {
  if (evidence.state === 'refused') return 'Start refused';
  if (evidence.state === 'unknown') return 'Start unconfirmed';
  switch (evidence.result?.outcome) {
    case 'completed':
      return 'Completed';
    case 'aborted':
      return 'Stopped';
    case 'error':
      return 'Failed';
    case 'exited':
    case 'interrupted':
      return 'Interrupted';
    default:
      return 'Start confirmed';
  }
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
      {view.data.attempts.map(
        ({ attemptId, environmentId, runnerName, evidence }) => (
          <details key={attemptId} className="task-workspace__record-details">
            <summary>
              {runnerName ?? 'Paired Station'}{' '}
              <StatusChip tone="neutral">{stateLabel(evidence)}</StatusChip>
            </summary>
            <dl>
              <dt>Station ID</dt>
              <dd>
                <code>{environmentId}</code>
              </dd>
              <dt>Attempt</dt>
              <dd>
                <code>{attemptId}</code>
              </dd>
              <dt>Workspace revision</dt>
              <dd>
                {evidence.state === 'accepted' && evidence.workspaceRevision ? (
                  <>
                    <code>{evidence.workspaceRevision.value}</code>
                    <div>Matched when checked</div>
                  </>
                ) : (
                  'Unverified'
                )}
              </dd>
              {evidence.state === 'accepted' && (
                <>
                  <dt>Runner Task</dt>
                  <dd>
                    <code>{evidence.taskId}</code>
                  </dd>
                  <dt>Run</dt>
                  <dd>
                    <code>{evidence.turnId}</code>
                  </dd>
                </>
              )}
            </dl>
            {evidence.state === 'unknown' && (
              <p>
                The runner may have started. Wait for confirmation before
                starting again.
              </p>
            )}
            {evidence.state === 'accepted' && evidence.result && (
              <blockquote>{evidence.result.text}</blockquote>
            )}
          </details>
        ),
      )}
      {view.data.more && <p>Showing the most recent attempts.</p>}
    </section>
  );
}
