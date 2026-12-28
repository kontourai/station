import {
  type ConversationPullRequestLinkObservation,
  linkedPullRequestChecks,
  linkedPullRequestDescription,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { useOrchestrationSessionActivityQuery } from '@kontourai/station-sdk';
import { useEffect, useMemo, useRef } from 'react';
import { LinkedPullRequestMark } from '../../components/pull-requests/LinkedPullRequestMark';
import { PULL_REQUEST_CHECKS_LABEL } from '../../components/pull-requests/pull-request-checks-label';
import type { StationConnection } from '../../connections/station-connection';
import type { BackgroundTaskEntry } from '../../contexts/background-tasks-store';
import { markdownPreviewLine } from '../../utils/markdownPreviewLine';
import { sessionFailureText } from '../../utils/sessionFailure';
import { latestReplyText } from './chatRollup';

/**
 * What a delegate brought back, inside its row: one line of its last reply
 * (or why it failed), and its linked pull request with the check state. Each
 * is drawn only from facts already read; nothing here asks for more.
 */
export function DelegateOutcome({
  entry,
  session,
  station,
  pullRequests,
}: {
  entry: BackgroundTaskEntry;
  session?: OrchestrationSessionSummary;
  station?: StationConnection;
  pullRequests?: readonly ConversationPullRequestLinkObservation[];
}) {
  const activity = useOrchestrationSessionActivityQuery(
    entry.delegateThreadId ?? entry.id,
    station?.targetApiBase,
    {
      ...(station ? { readTarget: station } : {}),
      enabled: entry.state !== 'running',
      staleTime: 30_000,
      retry: false,
      cancelWhenInactive: true,
    },
  );
  const events = useMemo(
    () => activity.data?.events.map(({ event }) => event),
    [activity.data],
  );
  // A cached activity read may predate settlement. Read the missing end once.
  const readEnd = useRef(false);
  const { refetch } = activity;
  useEffect(() => {
    if (
      entry.state === 'running' ||
      readEnd.current ||
      !events ||
      events.some(({ method }) =>
        [
          'turn.completed',
          'turn.aborted',
          'runtime.error',
          'session.exited',
        ].includes(method),
      )
    )
      return;
    readEnd.current = true;
    void refetch();
  }, [entry.state, events, refetch]);
  const result = useMemo(() => {
    if (entry.state === 'running') return undefined;
    const failure =
      entry.state === 'failed' && session
        ? sessionFailureText(session, events ? [...events] : [])
        : undefined;
    const reply =
      failure ??
      latestReplyText(events ?? [], entry.delegateThreadId ?? entry.id);
    return reply ? markdownPreviewLine(reply) : undefined;
  }, [entry, session, events]);
  const primary = pullRequests?.[0];
  const checks = primary && linkedPullRequestChecks(primary);
  return (
    <>
      {result && <span className="agents-pane__result">{result}</span>}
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
