import {
  describeTaskPullRequest,
  type TaskPullRequestFact,
} from '@kontourai/station-contracts/task-lane';
import { TaskStateChip } from './TaskStateChip';
import './TaskPullRequestChip.css';

export function TaskPullRequestChip({
  facts,
  onOpen,
  tabIndex,
  describedBy,
}: {
  facts: readonly TaskPullRequestFact[];
  tabIndex?: number;
  describedBy?: string;
  onOpen: (fact: TaskPullRequestFact) => void;
}) {
  const fact = facts[0];
  if (!fact) return null;
  const { word, tone } = describeTaskPullRequest(fact);
  return (
    <button
      type="button"
      className="task-pr-open"
      tabIndex={tabIndex}
      aria-describedby={describedBy}
      onClick={() => onOpen(fact)}
    >
      <TaskStateChip tone={tone}>
        PR #{fact.ref}
        {facts.length > 1 ? ` +${facts.length - 1}` : ''} · {word}
      </TaskStateChip>
    </button>
  );
}
