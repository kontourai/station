import {
  type ConversationPullRequestLinkObservation,
  linkedPullRequestChecks,
  linkedPullRequestVisualState,
  pullRequestWording,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  PullRequestClosedGlyph,
  PullRequestDraftGlyph,
  PullRequestGlyph,
  PullRequestMergedGlyph,
} from '../icons/Glyph';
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
 * and color carry open/draft/merged/closed, and a dot marks the checks on an open pull request.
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
  const checks = linkedPullRequestChecks(link);
  return (
    <span
      className="linked-pr-mark"
      data-state={state}
      data-checks={checks}
      aria-hidden="true"
    >
      <Glyph className="linked-pr-mark__glyph" />
      <span className="linked-pr-mark__ref">
        {pullRequestWording(link).reference}
      </span>
      {checks ? <span className="linked-pr-mark__checks" /> : null}
      {extra > 0 ? (
        <span className="linked-pr-mark__extra">+{extra}</span>
      ) : null}
    </span>
  );
}
