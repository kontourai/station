import { SESSION_STATUS_WORDS } from '@kontourai/station-contracts/session-attention';
import {
  type OrchestrationSessionSummary,
  OrchestrationSessionsContext,
} from '@kontourai/station-sdk';
import {
  type DelegatedTaskEventPage,
  isApiRequestScope,
  observeDelegatedTaskEvents,
} from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useContext } from 'react';
import { useCopyToClipboardToast } from '../../hooks/useCopyToClipboardToast';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { CopyGlyph } from '../icons/Glyph';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { PeerTaskHeader } from './PeerTaskHeader';

const badges = {
  queued: { label: SESSION_STATUS_WORDS.queued, tone: 'active' },
  running: { label: SESSION_STATUS_WORDS.running, tone: 'active' },
  stalled: { label: 'No progress', tone: 'caution' },
  needs_input: { label: SESSION_STATUS_WORDS.answer, tone: 'caution' },
  review_pending: { label: SESSION_STATUS_WORDS.approval, tone: 'caution' },
  blocked: { label: SESSION_STATUS_WORDS.blocked, tone: 'caution' },
  completed: { label: SESSION_STATUS_WORDS.done, tone: 'positive' },
  canceled: { label: SESSION_STATUS_WORDS.stopped, tone: 'neutral' },
  failed: { label: SESSION_STATUS_WORDS.failed, tone: 'negative' },
  unknown: { label: 'Unknown', tone: 'neutral' },
} as const;

type Result = Pick<
  DelegatedTaskEventPage,
  'status' | 'nextCursor' | 'hasMore' | 'currentSessionId'
> & {
  replies: {
    turn: string;
    text: string;
    truncated: boolean;
    /** Streamed text by message, until the turn's final text replaces it. */
    items?: { itemId?: string; text: string; truncated: boolean }[];
  }[];
  pendingTurn?: string;
  omitted: boolean;
  failure?: string;
};
const MAX_REPLIES = 20;
const MAX_TEXT = 16_384;
const MAX_PAGES = 4;

function isTerminal(status: Result['status']) {
  return status === 'completed' || status === 'failed' || status === 'canceled';
}

function appendPage(
  previous: Result | undefined,
  page: DelegatedTaskEventPage,
): Result {
  const { status, nextCursor, hasMore, currentSessionId } = page;
  const replies = [...(previous?.replies ?? [])];
  let failure = previous?.failure;
  let pendingTurn = previous?.pendingTurn;
  for (const event of page.events) {
    if (
      event.kind === 'runtime' &&
      event.severity === 'error' &&
      typeof event.text === 'string'
    )
      failure = event.text;
    if (event.method === 'content.text-discarded') {
      const index = replies.findIndex((reply) => reply.turn === event.turnId);
      const reply = replies[index];
      if (reply?.items) {
        const items = reply.items.filter(
          (item) => item.itemId !== event.itemId,
        );
        replies[index] = {
          turn: reply.turn,
          items,
          text: items.map((item) => item.text).join(''),
          truncated: items.some((item) => item.truncated),
        };
      }
      continue;
    }
    if (event.kind !== 'message') continue;
    // Some older engines omit turn IDs. End the implicit turn with its final event.
    const turn = event.turnId ?? pendingTurn ?? `sequence:${event.sequence}`;
    pendingTurn = event.method === 'turn.completed' ? undefined : turn;
    if (typeof event.text !== 'string' || !event.text) continue;
    const index = replies.findIndex((reply) => reply.turn === turn);
    const streamed = replies[index];
    const delta = event.method === 'content.text-delta';
    // Once a delta is clipped, later chunks would join across missing text.
    if (delta && streamed?.truncated) continue;
    // A final preview can be shorter than the text already received for this
    // turn. A complete or revised answer always replaces the stream.
    const keepStream =
      event.method === 'turn.completed' &&
      event.truncated &&
      streamed?.text.startsWith(event.text);
    const text = delta
      ? (streamed?.text ?? '') + event.text
      : keepStream
        ? streamed.text
        : event.text;
    const kept = delta
      ? event.text.slice(
          0,
          Math.max(0, MAX_TEXT - (streamed?.text ?? '').length),
        )
      : '';
    replies[index < 0 ? replies.length : index] = {
      turn,
      ...(delta
        ? {
            items: [
              ...(streamed?.items ?? []),
              {
                itemId: event.itemId,
                text: kept,
                truncated: Boolean(
                  event.truncated || kept.length < event.text.length,
                ),
              },
            ],
          }
        : {}),
      text: text.slice(0, MAX_TEXT),
      truncated: Boolean(event.truncated || text.length > MAX_TEXT),
    };
  }
  return {
    status,
    nextCursor,
    hasMore,
    currentSessionId,
    failure,
    pendingTurn,
    omitted: Boolean(previous?.omitted || replies.length > MAX_REPLIES),
    replies: replies.slice(-MAX_REPLIES),
  };
}

/** Keep the destination visible while output loads or a read needs a retry. */
export function PeerTaskFrame({
  session,
  status,
  view = 'conversation',
  children,
}: {
  session: OrchestrationSessionSummary;
  status?: Result['status'];
  view?: 'pending' | 'output' | 'conversation';
  children: ReactNode;
}) {
  return (
    <section className="sessions-detail">
      <PeerTaskHeader
        session={session}
        view={view}
        title={session.displayTitle}
        badge={status && badges[status]}
      />
      <div className="sessions-detail__scroll">{children}</div>
    </section>
  );
}

/** A sender's task grant can read projected output without opening a peer chat. */
export function PeerTaskResult({
  apiBase,
  chatFontSize = 14,
  session,
}: {
  apiBase: string;
  chatFontSize?: number;
  session: OrchestrationSessionSummary;
}) {
  const copy = useCopyToClipboardToast();
  const scope = useContext(OrchestrationSessionsContext)?.scope;
  const { environmentId, taskId } = session.delegation ?? {};
  const current = () =>
    scope?.isCurrent?.() === true &&
    isApiRequestScope(scope) &&
    scope.apiBase === apiBase;
  const available = Boolean(
    current() &&
      environmentId?.trim() &&
      taskId?.trim() &&
      taskId !== '.' &&
      taskId !== '..',
  );
  const result = useQuery<Result>({
    queryKey: [
      'peer-task-result',
      apiBase,
      scope?.authorityKey,
      session.threadId,
      environmentId,
      taskId,
    ],
    enabled: available,
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) => {
      const data = state.data;
      if (state.error || !data || data.hasMore || isTerminal(data.status))
        return false;
      return data.status === 'running' || data.status === 'queued'
        ? 2000
        : 10000;
    },
    queryFn: async ({ client, queryKey, signal }) => {
      // Resume at the sender's opaque cursor, retaining only bounded display text.
      const prior = client.getQueryState<Result>(queryKey);
      let output = prior?.status === 'success' ? prior.data : undefined;
      for (let index = 0; ; index++) {
        if (!available || !current() || !taskId || !environmentId)
          throw new Error('Station unavailable');
        const page = await observeDelegatedTaskEvents(
          apiBase,
          taskId,
          {
            environmentId,
            cursor: output?.nextCursor,
            limit: 100,
          },
          {
            signal,
            requestScope: scope,
            redirect: 'error',
            requireCredential: scope?.requiresEnrolledCredential ?? true,
            maxResponseBytes: 2_000_000,
          },
        );
        if (
          !current() ||
          !Object.hasOwn(badges, page.status) ||
          !Array.isArray(page.events) ||
          page.events.length > 100 ||
          page.environment.id !== environmentId ||
          page.taskId !== taskId ||
          (output && output.currentSessionId !== page.currentSessionId) ||
          !page.nextCursor ||
          ((page.hasMore || page.events.length > 0) &&
            page.nextCursor === output?.nextCursor)
        ) {
          throw new Error('Task result unavailable');
        }
        output = appendPage(output, page);
        if (!output.hasMore || index + 1 === MAX_PAGES) return output;
      }
    },
  });
  if (!available)
    return (
      <PeerTaskFrame view="output" session={session}>
        <ErrorState
          title="Task unavailable"
          description="Reconnect to the Station that sent this task."
        />
      </PeerTaskFrame>
    );
  if (!result.isSuccess)
    return (
      <PeerTaskFrame view="output" session={session}>
        {result.isError ? (
          <ErrorState
            title="Couldn't load task output"
            description={describeStationFailure(result.error).body}
            onRetry={() => void result.refetch()}
            retrying={result.isFetching}
          />
        ) : (
          <SkeletonBlock label="Reading task output" />
        )}
      </PeerTaskFrame>
    );
  const { status, replies, failure, omitted, hasMore } = result.data;
  return (
    <PeerTaskFrame view="output" session={session} status={status}>
      {omitted && <small>Showing the latest {MAX_REPLIES} replies.</small>}
      {replies.length > 0 && (
        <div role="log" aria-label="Task replies" className="content-stack">
          {replies.map(({ turn, text, truncated }) => (
            <div className="peer-task-reply" key={turn}>
              <div>
                <div
                  className="message assistant"
                  style={{ fontSize: chatFontSize }}
                  dir="auto"
                >
                  {text}
                </div>
                {truncated && <small>Showing part of this reply.</small>}
              </div>
              <button
                type="button"
                className="message-details__copy"
                title="Copy answer"
                aria-label="Copy answer"
                onClick={() => void copy(text)}
              >
                <CopyGlyph />
              </button>
            </div>
          ))}
        </div>
      )}
      {status === 'failed' && failure ? (
        <p className="sessions-detail__error">{failure}</p>
      ) : !replies.length && !hasMore ? (
        <Empty
          label={
            isTerminal(status) ? 'No output returned' : 'Waiting for output'
          }
        />
      ) : null}
      {hasMore && (
        <Button
          disabled={result.isFetching}
          onClick={() => void result.refetch()}
        >
          Load more output
        </Button>
      )}
    </PeerTaskFrame>
  );
}
