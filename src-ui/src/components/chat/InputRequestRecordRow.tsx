import type {
  InputRequestOutcome,
  InputRequestRecord,
} from '@kontourai/station-contracts/input-request';
import { type ReactNode, useContext } from 'react';
import { QuestionCardsContext } from './approvalsHeld';
import { useInputRequestConnection } from './useInputRequestConnection';
import './InputRequestCard.css';

const OUTCOME_LABEL: Record<InputRequestOutcome, string> = {
  pending: 'Waiting for you',
  accepted: 'Answered',
  declined: 'Declined',
  cancelled: 'Canceled',
  allowed: 'Allowed',
  denied: 'Denied',
  opened: 'Opened',
  expired: 'Expired',
};

/**
 * #3390: the transcript's record of one input request — who asked, what,
 * and what became of it. The answer itself is never shown here; a request
 * still waiting is answered on its own card.
 */
export function InputRequestRecordRow({
  record,
}: {
  record: InputRequestRecord;
}) {
  const questions =
    record.kind === 'form' && record.questions?.length
      ? record.questions
      : undefined;
  const cards = useContext(QuestionCardsContext);
  const pendingCard =
    questions &&
    record.outcome === 'pending' &&
    cards.some(
      (card) =>
        card.inputRequest &&
        card.approvalId === record.requestId &&
        card.approvalThreadId === record.threadId &&
        card.approvalEventId === record.eventId,
    );
  const outcome =
    record.kind === 'form' &&
    record.outcome === 'expired' &&
    record.formExpiredAfterHour
      ? 'This form expired after an hour. No answer was sent.'
      : questions && record.outcome === 'accepted'
        ? 'You answered'
        : questions && record.outcome === 'declined'
          ? 'You declined'
          : OUTCOME_LABEL[record.outcome];
  const row = (
    <div
      className="input-request-record"
      data-outcome={record.outcome}
      data-request-id={record.requestId}
    >
      {questions ? (
        <span className="input-request-record__message">
          {questions.join(' ')} · <strong>{outcome}</strong>
        </span>
      ) : (
        <>
          <span className="input-request-record__asker">
            {record.kind === 'form'
              ? `${record.requester} asked`
              : record.kind === 'url'
                ? `${record.requester} sent a link`
                : `${record.requester} needed approval`}
          </span>
          {record.message && (
            <span className="input-request-record__message">
              {record.message}
            </span>
          )}
          <span className="input-request-record__outcome">{outcome}</span>
        </>
      )}
    </div>
  );
  return pendingCard ? <WhenCardUnavailable>{row}</WhenCardUnavailable> : row;
}

// Only a matching pending question needs a live connection check.
function WhenCardUnavailable({ children }: { children: ReactNode }) {
  return useInputRequestConnection().scope ? null : children;
}
