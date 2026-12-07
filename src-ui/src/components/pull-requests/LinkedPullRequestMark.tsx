import type { ConversationPullRequestLinkObservation } from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  PullRequestClosedGlyph,
  PullRequestDraftGlyph,
  PullRequestGlyph,
  PullRequestMergedGlyph,
} from '../icons/Glyph';
import { linkedPullRequestVisualState } from './linked-pull-request-search';
import './LinkedPullRequestMark.css';

const GLYPHS = {
  open: PullRequestGlyph,
  draft: PullRequestDraftGlyph,
  merged: PullRequestMergedGlyph,
  closed: PullRequestClosedGlyph,
  unknown: PullRequestGlyph,
} as const;

/**
 * A linked pull request as a state glyph and its number: the glyph's shape
 * and color carry open/draft/merged/closed, and a dot marks failing checks.
 * Purely visual; the caller owns the accessible name.
 */
export function LinkedPullRequestMark({
  link,
  extra = 0,
}: {
  link: ConversationPullRequestLinkObservation;
  /** Further linked pull requests, shown as `+N`. */
  extra?: number;
}) {
  const state = linkedPullRequestVisualState(link);
  const Glyph = GLYPHS[state];
  const checks =
    link.status.state === 'current' && link.status.pullRequestState === 'OPEN'
      ? link.status.checks
      : undefined;
  return (
    <span
      className="linked-pr-mark"
      data-state={state}
      data-checks={checks}
      aria-hidden="true"
    >
      <Glyph className="linked-pr-mark__glyph" />
      <span className="linked-pr-mark__ref">#{link.ref}</span>
      {checks === 'failing' || checks === 'passing' || checks === 'pending' ? (
        <span className="linked-pr-mark__checks" />
      ) : null}
      {extra > 0 ? (
        <span className="linked-pr-mark__extra">+{extra}</span>
      ) : null}
    </span>
  );
}
