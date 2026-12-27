import type {
  ProposedChange,
  ProposedChangeType,
} from '@kontourai/station-contracts/proposed-change';
import { useEffect, useRef } from 'react';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';
import { RelativeTime } from '../pull-requests/RelativeTime';
import { Empty, SkeletonBlock } from '../state';
import './review-detail.css';

const loadComparison = () => import('../coding-layout/FileComparison');

/** Nouns: nothing has been written until someone approves it. */
export const CHANGE_WORDS: Record<ProposedChangeType, string> = {
  create: 'New file',
  modify: 'Edit',
  delete: 'Deletion',
  rename: 'Rename',
};

/**
 * What one pending proposed change does, line by line, with its two decision
 * controls. Extracted from `ReviewQueueView` (#2065) so the project-scoped
 * Review layout renders the exact component the retired global queue did —
 * the snapshots are the only place a reviewer can read what a change actually
 * does, and the attention inbox deliberately carries the decision without
 * them.
 */
export function ProposedChangeDetail({
  change,
  projectName,
  pending,
  focused = false,
  onApprove,
  onReject,
}: {
  projectName?: string;
  change: ProposedChange;
  pending: boolean;
  /** Opened by Station after a decision: read from the top, not the button. */
  focused?: boolean;
  onApprove: () => void;
  onReject: () => void;
}) {
  useDecisionSurface('proposed-change');
  const detail = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focused) detail.current?.focus();
  }, [focused]);
  const now = useCoarseNow();
  const before = change.baseSnapshot?.content ?? null;
  const after = change.proposedSnapshot?.content ?? null;
  return (
    <section
      ref={detail}
      tabIndex={-1}
      aria-label={change.path}
      className="review-queue-detail"
      data-testid="review-queue-detail"
    >
      <header className="review-queue-detail__header">
        <div>
          <h3>{change.path}</h3>
          <p>
            {CHANGE_WORDS[change.changeType]} by {change.sourceRuntime} ·{' '}
            <RelativeTime iso={change.createdAt} now={now} />
            {projectName && ` · ${projectName}`}
          </p>
        </div>
        <div className="review-queue-detail__actions">
          <Button variant="danger" disabled={pending} onClick={onReject}>
            Reject
          </Button>
          <Button variant="primary" disabled={pending} onClick={onApprove}>
            Approve
          </Button>
        </div>
      </header>
      {before === null && after === null ? (
        <Empty
          variant="compact"
          label="The text wasn’t kept"
          description="Look at the file before you decide."
        />
      ) : (
        <LazyBoundary
          load={loadComparison}
          pending={<SkeletonBlock label="Loading changes" />}
          componentProps={{
            path: change.path,
            before,
            after: change.changeType === 'delete' ? null : after,
          }}
        />
      )}
    </section>
  );
}
