import type { TaskWriteBackEntry } from '@kontourai/station-contracts/task-write-back';
import { gitHubIssueUrlFromWorkItemRef } from '@kontourai/station-contracts/work-item-provider';
import { useTaskWriteBackQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../../components/Button';
import {
  TrackerBrand,
  trackerFromUrl,
} from '../../components/icons/TrackerBrand';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { formatDateTime } from '../../utils/relativeTime';
import './TaskWriteBackSection.css';
import { StatusChip } from '../../components/StatusChip';
import { TrackerDelivery } from './TrackerDelivery';

const stateLabels = {
  pending: { label: 'Pending', tone: 'active' },
  succeeded: { label: 'Succeeded', tone: 'positive' },
  failed: { label: 'Failed', tone: 'negative' },
} as const;

function attemptAnchor(ordinal: number) {
  return `task-write-back-attempt-${ordinal}`;
}

function AttemptTarget({ target }: Pick<TaskWriteBackEntry, 'target'>) {
  const { system, destination, action } = target;
  if (target.kind !== 'tracker')
    return (
      <p>
        {system} · {action} · {destination}
      </p>
    );
  const github =
    system === 'github' ? gitHubIssueUrlFromWorkItemRef(destination) : null;
  const url = github ?? destination;
  const vendor = trackerFromUrl(url);
  const key = github
    ? destination.slice('github:'.length)
    : url.match(/\/(?:issue|browse)\/([A-Z][A-Z0-9_]*-[1-9]\d*)$/)?.[1];
  return (
    <p>
      {vendor && vendor.toLowerCase() === system && key ? (
        <>
          <TrackerBrand name={vendor} /> ·{' '}
          <a href={url} title={url} target="_blank" rel="noreferrer">
            {key}
          </a>
        </>
      ) : (
        <>
          {system} · {destination}
        </>
      )}{' '}
      ·{' '}
      {action
        .replace(/^Skipped · /, '')
        .replace(/ · (?:[a-f0-9]{16}|[a-f0-9]{64})$/, '')}
    </p>
  );
}

function WriteBackEntries({
  entries,
}: {
  entries: readonly TaskWriteBackEntry[];
}) {
  return (
    <ol className="task-write-back__entries">
      {entries.map((entry) => {
        const original = entry.retryOf
          ? entries.find((candidate) => candidate.id === entry.retryOf)
          : undefined;
        const retries = entry.retryOf
          ? []
          : entries.filter((candidate) => candidate.retryOf === entry.id);
        const state =
          entry.state === 'failed' &&
          entry.target.kind === 'tracker' &&
          entry.target.action.startsWith('Skipped · ')
            ? { label: 'Skipped', tone: 'neutral' as const }
            : stateLabels[entry.state];
        return (
          <li key={entry.id} id={attemptAnchor(entry.ordinal)}>
            <div className="task-write-back__entry-heading">
              <strong>Attempt {entry.ordinal}</strong>
              <StatusChip tone={state.tone}>{state.label}</StatusChip>
              <time dateTime={entry.attemptedAt}>
                {formatDateTime(entry.attemptedAt, entry.attemptedAt)}
              </time>
            </div>
            <AttemptTarget target={entry.target} />
            {entry.failureReason && <p>{entry.failureReason}</p>}
            {original && (
              <p>
                Retry of{' '}
                <a href={`#${attemptAnchor(original.ordinal)}`}>
                  attempt {original.ordinal}
                </a>
              </p>
            )}
            {retries.length > 0 && (
              <p>
                Retried in{' '}
                {retries.map((retry, index) => (
                  <span key={retry.id}>
                    {index > 0 && ', '}
                    <a href={`#${attemptAnchor(retry.ordinal)}`}>
                      attempt {retry.ordinal}
                    </a>
                  </span>
                ))}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function TaskWriteBackSection({
  taskId,
  taskCreatedAt,
  canSend,
}: {
  taskId: string;
  taskCreatedAt: string;
  canSend?: boolean;
}) {
  const authority = useHostRequestAuthorityScope();
  if (!authority) return null;
  return (
    <TaskWriteBackForAuthority
      key={`${authority.apiBase}:${authority.authorityKey}:${taskId}:${taskCreatedAt}`}
      authority={authority}
      canSend={canSend}
      taskId={taskId}
      taskCreatedAt={taskCreatedAt}
    />
  );
}

function TaskWriteBackForAuthority({
  authority,
  taskId,
  taskCreatedAt,
  canSend,
}: {
  authority: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  taskId: string;
  taskCreatedAt: string;
  canSend?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const log = useTaskWriteBackQuery(authority.apiBase, taskId, {
    requestScope: authority,
    enabled: open,
    cancelWhenInactive: true,
    keepPreviousData: false,
  });
  const wrongIncarnation = log.data?.entries.some(
    (entry) => entry.taskCreatedAt !== taskCreatedAt,
  );
  return (
    <details
      className="task-write-back"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Written to the issue</summary>
      {open && (
        <div className="task-write-back__body">
          {canSend && log.data && !wrongIncarnation && !log.isError && (
            <TrackerDelivery
              taskId={taskId}
              taskCreatedAt={taskCreatedAt}
              authority={authority}
              refresh={() => void log.refetch()}
            />
          )}
          {log.isError || wrongIncarnation ? (
            <ErrorState
              variant="compact"
              title="Write-back history unavailable"
              description="Check the Task connection and try again."
              action={<Button onClick={() => void log.refetch()}>Retry</Button>}
            />
          ) : log.isFetching || !log.data ? (
            <SkeletonBlock count={2} label="Loading write-back history" />
          ) : log.data.entries.length === 0 ? (
            <Empty
              variant="compact"
              label="Nothing recorded yet"
              description="Only writes recorded by Station appear here."
            />
          ) : (
            <WriteBackEntries entries={log.data.entries} />
          )}
        </div>
      )}
    </details>
  );
}
