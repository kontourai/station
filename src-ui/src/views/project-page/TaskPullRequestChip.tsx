import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  describeTaskPullRequest,
  type TaskPullRequestFact,
} from '@kontourai/station-contracts/task-lane';
import { StatusChip } from '../../components/StatusChip';
import { TASK_TONE } from './taskStatusPresentation';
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
  // A GitLab merge request reads "MR !42", a pull request "PR #42" (#4834).
  const { abbreviation, reference } = pullRequestWording(fact);
  return (
    <button
      type="button"
      className="task-pr-open"
      tabIndex={tabIndex}
      aria-describedby={describedBy}
      onClick={() => onOpen(fact)}
    >
      <StatusChip tone={TASK_TONE[tone].badge}>
        {abbreviation} {reference}
        {facts.length > 1 ? ` +${facts.length - 1}` : ''} · {word}
      </StatusChip>
    </button>
  );
}
