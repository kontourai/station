import type {
  IndependentReviewReceipt,
  ReviewFinding,
} from '@kontourai/station-contracts/review-evidence';
import { useEffect, useRef } from 'react';
import { isReviewEvidenceIncomplete } from './reviewEvidenceCopy';
import './review-detail.css';

export function IndependentReviewReceiptDetail({
  receipt,
  projectName,
  focused = false,
}: {
  projectName?: string;
  receipt: IndependentReviewReceipt;
  focused?: boolean;
}) {
  const detailRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focused) detailRef.current?.focus();
  }, [focused]);
  return (
    <section
      ref={detailRef}
      className="review-queue-detail"
      data-testid="independent-review-receipt-detail"
      tabIndex={focused ? -1 : undefined}
    >
      <header className="review-queue-detail__header">
        <div>
          <p className="review-queue-detail__eyebrow">
            Independent review evidence · input only
          </p>
          <h3>{projectName ?? receipt.target.projectSlug}</h3>
          <p>
            {receipt.target.baseSha.slice(0, 12)} →{' '}
            {receipt.target.headSha.slice(0, 12)}
          </p>
        </div>
      </header>
      <div className="review-queue-detail__meta">
        <span>{receipt.executions.length} reviewers</span>
        <span>{receipt.findings.length} findings</span>
        <span>{new Date(receipt.completedAt).toLocaleString()}</span>
      </div>
      <ReviewEvidenceDetails
        reviewers={receipt.executions.map((execution) => ({
          name: execution.actor.displayName ?? execution.actor.actorId,
          status: execution.status,
          failureReason: execution.failureReason,
        }))}
        findings={receipt.findings}
      />
    </section>
  );
}

export function ReviewEvidenceDetails({
  reviewers,
  findings,
  omittedFindings = 0,
}: {
  reviewers: readonly {
    name: string;
    status: string;
    failureReason?: string;
  }[];
  findings: readonly ReviewFinding[];
  omittedFindings?: number;
}) {
  return (
    <>
      <p>Findings are advisory. They don't approve or block a gate.</p>
      <section aria-label="Reviewer execution status">
        <h4>Reviewer execution</h4>
        {reviewers.length ? (
          <ul>
            {reviewers.map((reviewer, index) => (
              <li key={index}>
                {reviewer.name}: {reviewer.status}
                {reviewer.failureReason ? ` — ${reviewer.failureReason}` : ''}
              </li>
            ))}
          </ul>
        ) : (
          <p>Reviewer execution is unavailable.</p>
        )}
      </section>
      {findings.length + omittedFindings === 0 && reviewers.length > 0 && (
        <p>
          {isReviewEvidenceIncomplete(reviewers)
            ? "Not every reviewer finished, so no findings doesn't mean a clean review."
            : 'All reviewers finished with no findings.'}
        </p>
      )}
      {findings.map((finding) => (
        <article
          className="review-comment-detail__body"
          key={finding.findingId}
        >
          <h4>{finding.summary}</h4>
          <p>
            {finding.location.file}:{finding.location.line} · {finding.severity}{' '}
            · {finding.confidence} confidence · {finding.basis}
          </p>
          <p>
            <strong>Trigger:</strong> {finding.scenario.stateOrInput}
          </p>
          <p>
            <strong>Wrong outcome:</strong> {finding.scenario.wrongOutcome}
          </p>
        </article>
      ))}
      {omittedFindings > 0 && (
        <p>{omittedFindings} additional findings are not shown.</p>
      )}
    </>
  );
}
