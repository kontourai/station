import type { ProposedChange } from '@kontourai/station-contracts/proposed-change';
import { useEffect, useRef } from 'react';
import { Button } from '../Button';
import './review-detail.css';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';

/**
 * The before/after read of one pending proposed change, with its two decision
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
          <p className="review-queue-detail__eyebrow">{change.contentKind}</p>
          <h3>{change.path}</h3>
          <p>
            {change.changeType} from {change.sourceRuntime} in session{' '}
            {change.sessionId}
          </p>
        </div>
        <div className="review-queue-detail__actions">
          <Button variant="secondary" disabled={pending} onClick={onApprove}>
            Approve
          </Button>
          <Button variant="danger" disabled={pending} onClick={onReject}>
            Reject
          </Button>
        </div>
      </header>

      <div className="review-queue-detail__meta">
        <span>Project {projectName ?? change.projectId}</span>
        <span>Created {new Date(change.createdAt).toLocaleString()}</span>
        <span>Status {change.status}</span>
      </div>

      <div className="review-queue-diff" data-kind={change.contentKind}>
        <SnapshotPanel
          label="Before"
          content={change.baseSnapshot?.content ?? ''}
        />
        <SnapshotPanel
          label="After"
          content={change.proposedSnapshot?.content ?? ''}
        />
      </div>
    </section>
  );
}

function SnapshotPanel({ label, content }: { label: string; content: string }) {
  return (
    <div className="review-queue-diff__panel">
      <div className="review-queue-diff__label">{label}</div>
      <pre>{content || 'No snapshot content'}</pre>
    </div>
  );
}
