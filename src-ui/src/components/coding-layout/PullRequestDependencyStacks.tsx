import { pullRequestWording } from '@kontourai/station-contracts/conversation-pull-request-links';
import type { PullRequest } from '@kontourai/station-contracts/pull-request-provider';
import { linkKey } from '../pull-requests/useConversationPullRequestLinks';
import {
  derivePullRequestDependencyStacks,
  type PullRequestDependencyStack,
} from './pull-request-dependency-stacks';
import './PullRequestDependencyStacks.css';

/**
 * Pull requests that target each other's branches, in merge order. Only a
 * stack of two or more is a stack worth a line; the ordinary case (every
 * pull request on main) renders nothing. The information stays; the header,
 * the refresh and the timestamp it used to carry are gone — the list's own
 * refresh covers it.
 */
export function PullRequestDependencyStacks({
  pullRequests,
  observedAt,
  onOpen,
  stacks: prepared,
}: {
  pullRequests: PullRequest[];
  observedAt: string;
  stacks?: PullRequestDependencyStack[];
  onOpen: (pullRequest: PullRequest) => void;
}) {
  const rows = new Map(pullRequests.map((pr) => [linkKey(pr), pr]));
  const stacks = (
    prepared ?? derivePullRequestDependencyStacks(pullRequests, observedAt)
  ).filter((stack) => stack.layers.length > 1 || stack.state !== 'ordered');
  if (stacks.length === 0) return null;
  return (
    <section className="pull-request-stacks" aria-label="Pull request stacks">
      <h3 className="pull-request-stacks__label">Stacked</h3>
      {stacks.map((stack) => (
        <ol key={stack.id} data-stack-state={stack.state}>
          {stack.state !== 'ordered' && <li role="alert">{stack.reason}</li>}
          {stack.layers.map(({ pullRequest: edge }) => {
            const pullRequest = rows.get(linkKey(edge));
            if (!pullRequest) return null;
            return (
              <li key={pullRequest.ref}>
                {/* The list order and the branch arrows already give the merge
                  order, so the row carries the pull request number alone. */}
                <button
                  type="button"
                  className="pull-request-stacks__open"
                  onClick={() => onOpen(pullRequest)}
                >
                  <span className="pull-request-stacks__title">
                    {pullRequestWording(pullRequest).reference}{' '}
                    {pullRequest.title}
                    {pullRequest.snapshot?.checks === 'failing'
                      ? ' · Checks failed'
                      : pullRequest.snapshot?.checks === 'pending'
                        ? ' · Checking'
                        : ''}
                  </span>
                  <span className="pull-request-stacks__branches">
                    <code>{pullRequest.sourceBranch}</code> →{' '}
                    <code>{pullRequest.targetBranch}</code>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      ))}
    </section>
  );
}
