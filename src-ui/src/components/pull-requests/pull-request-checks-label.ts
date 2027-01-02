import type { LinkedPullRequestSnapshot } from '@kontourai/station-contracts/conversation-pull-request-links';

/** A pull request's check rollup in words, wherever it stands on its own. */
export const PULL_REQUEST_CHECKS_LABEL: Record<
  NonNullable<LinkedPullRequestSnapshot['checks']>,
  string
> = {
  passing: 'Checks passing',
  failing: 'Checks failing',
  pending: 'Checks pending',
  'awaiting-approval': 'Checks need approval',
};
