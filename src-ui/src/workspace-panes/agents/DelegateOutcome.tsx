import {
  type ConversationPullRequestLinkObservation,
  linkedPullRequestChecks,
  linkedPullRequestDescription,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { useMemo } from 'react';
import { subagentSummaryPreview } from '../../components/chat/DelegatedWorkCard';
import { LinkedPullRequestMark } from '../../components/pull-requests/LinkedPullRequestMark';
import { PULL_REQUEST_CHECKS_LABEL } from '../../components/pull-requests/pull-request-checks-label';
import type { BackgroundTaskEntry } from '../../contexts/background-tasks-store';
import { sessionFailureText } from '../../utils/sessionFailure';
import { latestReplyText } from './chatRollup';
import { DelegateKeptWork } from './DelegateKeptWork';

/**
 * What a delegate brought back, inside its row: one line of its last reply
 * (or why it failed), and its linked pull request with the check state. Each
 * is drawn from facts already read. Only an ended delegate's own copy is
 * asked for: whether Station kept it, and why.
 */
export function DelegateOutcome({
  entry,
  session,
  events,
  pullRequests,
  readsHost = true,
}: {
  entry: BackgroundTaskEntry;
  session?: OrchestrationSessionSummary;
  /** The delegate's latest turn, as its row already reads it. */
  events: readonly CanonicalRuntimeEvent[] | undefined;
  pullRequests?: readonly ConversationPullRequestLinkObservation[];
  /** False for a chat of another Station, whose copies stay on that Station. */
  readsHost?: boolean;
}) {
  const result = useMemo(() => {
    if (entry.state === 'running') return undefined;
    const failure =
      entry.state === 'failed' && session
        ? sessionFailureText(session, events ? [...events] : [])
        : undefined;
    const reply =
      failure ??
      latestReplyText(events ?? [], entry.delegateThreadId ?? entry.id);
    return reply ? subagentSummaryPreview(reply) : undefined;
  }, [entry, session, events]);
  const primary = pullRequests?.[0];
  const checks = primary && linkedPullRequestChecks(primary);
  return (
    <>
      {result && <span className="agents-pane__result">{result}</span>}
      {readsHost && session?.status === 'closed' && (
        <DelegateKeptWork session={session} />
      )}
      {primary && (
        <span
          className="agents-pane__pull-request"
          title={linkedPullRequestDescription(primary)}
        >
          <LinkedPullRequestMark
            link={primary}
            extra={(pullRequests?.length ?? 1) - 1}
          />
          <span className="sr-only">
            Pull request {linkedPullRequestDescription(primary)}
          </span>
          {checks && (
            <span aria-hidden="true">{PULL_REQUEST_CHECKS_LABEL[checks]}</span>
          )}
        </span>
      )}
    </>
  );
}
