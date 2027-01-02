import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import type {
  ProjectWorkFacts,
  ProjectWorkTask,
} from '@kontourai/station-contracts/work-follow-up';
import { useMemo } from 'react';
import { Button } from '../../components/Button';
import { Empty, FilteredEmpty } from '../../components/state';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { type ReviewView, reviewRows } from './work-review-model';

type Row = ReturnType<typeof reviewRows>[number];

function explanation(row: Row) {
  switch (row.reason) {
    case 'unranked':
      return 'No ranking selected';
    case 'recorded-block-time':
      return `Waiting since ${new Date(row.waitSince!).toLocaleString()}`;
    case 'unknown-block-time':
      return 'Wait time unknown';
    case 'no-observed-waits':
      return 'No observed chat waits';
    case 'unknown-impact':
      return 'Impact unknown';
    case 'readable-chats-waiting-on-blocking-change': {
      const count = row.linkedPullWaits!.count;
      return count === 1
        ? '1 chat waiting on this change'
        : `${count} chats waiting on this change`;
    }
  }
}

function evidence(task: ProjectWorkTask) {
  const wait = task.blocker;
  if (!wait) return 'Wait reason unknown';
  if (wait.kind === 'repair')
    return `Repair stopped · ${wait.reason.replaceAll('-', ' ')}`;
  const pull = wait.pullRequest;
  return pull
    ? `Waiting on checks · ${pull.repository.owner}/${pull.repository.name}${pullRequestWording(pull).reference}`
    : 'Waiting on pull request checks';
}

export function WorkReviewResult({
  facts,
  view,
  packageDigest,
  open,
  pending,
  showAll,
}: {
  facts: ProjectWorkFacts;
  view: ReviewView;
  packageDigest: string;
  open: (task: ProjectWorkTask) => void;
  pending: boolean;
  showAll: () => void;
}) {
  const { order, presentation, rankedOnly } = view;
  const rows = useMemo(
    () => reviewRows(facts, order ? { order, packageDigest } : null),
    [facts, order, packageDigest],
  );
  const now = useCoarseNow();
  const partial = facts.coverage === 'page';
  const ranked = rows.filter((row) => row.rank);
  const visible = rankedOnly && order ? ranked : rows;
  const grouped = presentation === 'grouped';
  const stale = now - Date.parse(facts.observedAt) > 15 * 60_000;
  function list(items: Row[]) {
    return (
      <ol>
        {items.map((row) => {
          const { task, rank } = row;
          const change = row.linkedPullWaits?.change;
          return (
            <li key={task.taskId}>
              <div className="work-review__task">
                <strong>
                  {rank === 1 ? 'Proposed · ' : rank ? `#${rank} · ` : ''}
                  {task.title}
                </strong>
                <Button
                  aria-label={`Open Task ${task.title}`}
                  onClick={() => open(task)}
                  disabled={pending}
                >
                  Open Task
                </Button>
              </div>
              <p>
                {explanation(row)} · {evidence(task)}
              </p>
              <details open={view.evidence}>
                <summary>Evidence for {task.title}</summary>
                <p>
                  Task {task.taskId} · {task.evidence}
                </p>
                {task.blocker && (
                  <p>Recorded {new Date(task.blocker.at).toLocaleString()}</p>
                )}
                {change && (
                  <p>
                    Change {change.head} · observed{' '}
                    {new Date(change.observedAt).toLocaleString()}
                  </p>
                )}
                {task.pulls?.some((pull) => pull.availability === 'stale') && (
                  <p>Old pull request data excluded from ranking.</p>
                )}
              </details>
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <>
      <p role="status">
        {visible.length} of {rows.length} blocked Tasks ·{' '}
        {partial ? `First ${facts.tasks.length} Tasks only · ` : ''}
        {stale
          ? 'Stale · refresh to check again'
          : `Observed ${new Date(facts.observedAt).toLocaleString()}`}
      </p>
      {!rows.length ? (
        <Empty
          label={partial ? 'No blocked Tasks on this page' : 'No blocked Tasks'}
        />
      ) : !visible.length ? (
        <FilteredEmpty title="No ranked Tasks" onClear={showAll} />
      ) : grouped ? (
        <div className="work-review__groups">
          {!!ranked.length && (
            <div>
              <h4>Ranked</h4>
              {list(ranked)}
            </div>
          )}
          {visible.length > ranked.length && (
            <div>
              <h4>{order ? 'Insufficient evidence' : 'Blocked'}</h4>
              {list(visible.filter((row) => !row.rank))}
            </div>
          )}
        </div>
      ) : (
        list(visible)
      )}
    </>
  );
}
