import type { ProjectSharedTaskSummary } from '@kontourai/station-contracts/project-shared-task';
import {
  normalizeTaskReviewText,
  parseTaskReviewAnchor,
  type SharedAnswerReviewAnchor,
  type SharedAnswerReviewThread,
  TASK_REVIEW_LIMITS,
} from '@kontourai/station-contracts/task-review';
import type {
  SharedResultRef,
  SharedTaskIdentity,
} from '@kontourai/station-contracts/task-room-work';
import { sharedAnswerReviewQueryKey } from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  appendSharedAnswerReview,
  createSharedAnswerReview,
  fetchSharedAnswerReview,
} from '@kontourai/station-sdk/shared-answer-review';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useQuery } from '@tanstack/react-query';
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import {
  CheckGlyph,
  MessageGlyph,
  RefreshGlyph,
  SparkleGlyph,
} from '../../components/icons/Glyph';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { GuestReviewLink } from './GuestReviewLink';
import { GuestReviewSelection, type ReviewAgent } from './GuestReviewSelection';
import type { GuestAgentRead } from './GuestTaskAgent';
import { discussionLink } from './guest-review-link';

type AgentReply = NonNullable<SharedAnswerReviewThread['agentReplies']>[number];
type LocateReply = (
  reply: AgentReply,
) => { number: number; open(threadId: string): void } | undefined;

type Quote = Extract<SharedAnswerReviewAnchor, { kind: 'text-quote' }>;
type Target =
  | { kind: 'comment'; quote?: Quote }
  | { kind: 'reply' | 'resolved' | 'reopened'; threadId: string };
type Draft = { target: Target; text: string; uncertain?: boolean };
const empty: Draft = { target: { kind: 'comment' }, text: '' };

// One editor per publication. Changing answers and changing threads both
// require the same discard decision, even with the comments collapsed.
export function useAnswerReviewDraft() {
  const [draft, setDraft] = useState(empty);
  const [busy, setBusy] = useState(false);
  const { guard, DiscardModal } = useUnsavedGuard(!!draft.text.trim());
  function change(target: Target, then?: () => void) {
    if (busy) return;
    guard(() => {
      setDraft({ target, text: '' });
      then?.();
    });
  }
  return { draft, setDraft, busy, setBusy, change, DiscardModal };
}

function selectedQuote(
  root: HTMLElement | null,
  text: string,
): Quote | undefined {
  const selection = document.getSelection();
  if (
    !root ||
    !selection ||
    selection.rangeCount !== 1 ||
    selection.isCollapsed
  )
    return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return;
  const exact = range.toString();
  if (!exact.trim() || exact.length > TASK_REVIEW_LIMITS.quoteChars) return;
  const source = normalizeTaskReviewText(text);
  // Plain text preserves offsets, including repeated words. In rendered
  // Markdown only admit a unique literal substring of the source.
  const node = range.startContainer;
  const plain =
    node === range.endContainer &&
    node.nodeType === Node.TEXT_NODE &&
    node.parentElement?.parentElement === root &&
    node.parentElement.tagName === 'PRE' &&
    node.textContent === source;
  const start = plain ? range.startOffset : source.indexOf(exact);
  if (start < 0 || (!plain && start !== source.lastIndexOf(exact))) return;
  const end = start + exact.length;
  if (source.slice(start, end) !== exact) return;
  const anchor = parseTaskReviewAnchor({
    kind: 'text-quote',
    start,
    end,
    exact,
    prefix: source.slice(Math.max(0, start - 32), start),
    suffix: source.slice(end, end + 32),
  });
  return anchor?.kind === 'text-quote' ? anchor : undefined;
}

const labels = {
  comment: ['Comment on this answer', 'Post'],
  reply: ['Reply to this thread', 'Post'],
  resolved: ['Resolution reason', 'Resolve'],
  reopened: ['Reason for reopening (optional)', 'Reopen'],
} as const;

export function GuestAnswerReview({
  apiBase,
  shared,
  task,
  reference,
  principalId,
  read,
  open,
  root,
  text,
  editor,
  agent,
  readOnly = false,
  locate,
  restoreThread,
  children,
}: {
  apiBase: string;
  shared: ProjectSharedTaskSummary;
  task: SharedTaskIdentity;
  reference: SharedResultRef;
  principalId: string;
  read: GuestAgentRead;
  open: boolean;
  root: RefObject<HTMLElement | null>;
  text: string;
  editor: ReturnType<typeof useAnswerReviewDraft>;
  agent?: ReviewAgent;
  readOnly?: boolean;
  restoreThread?: {
    threadId: string;
    history: RefObject<HTMLFieldSetElement | null>;
  };
  locate: LocateReply;
  children: ReactNode;
}) {
  const visit = useId();
  const [adding, setAdding] = useState(false);
  const [missingLink, setMissingLink] = useState<string>();
  const add = useRef<HTMLButtonElement>(null);
  const [choosing, setChoosing] = useState(false);
  const [expanded, setExpanded] = useState(!!restoreThread);
  const restore = useRef(restoreThread);
  const returnedThread = useRef<HTMLElement>(null);
  const [selection, setSelection] = useState<Quote>();
  const field = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const { draft, setDraft, busy, setBusy, change } = editor;
  const { target, uncertain } = draft;
  const args = [apiBase, task, reference, principalId] as const;
  const reviews = useQuery({
    queryKey: [...sharedAnswerReviewQueryKey(principalId, reference), visit],
    enabled: open,
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) =>
      read(signal, (options) => fetchSharedAnswerReview(...args, options)),
    refetchInterval: expanded && !busy && !uncertain ? 5000 : false,
  });
  const threads = reviews.isSuccess ? reviews.data : undefined;
  async function copyTarget(threadId: string) {
    // Recheck the signed-in reader and exact publication before handing
    // anything to the clipboard, including on a long-open comments panel.
    setMissingLink(undefined);
    const checked = await reviews.refetch();
    if (
      checked.isSuccess &&
      checked.data.some((thread) => thread.threadId === threadId)
    )
      return discussionLink(shared, reference, threadId);
    setMissingLink(threadId);
  }
  useEffect(() => {
    if (
      missingLink &&
      threads?.some((thread) => thread.threadId === missingLink)
    )
      setMissingLink(undefined);
  }, [missingLink, threads]);
  useEffect(() => {
    if (!open || !threads || !restore.current) return;
    // A late review must not pull focus out of a draft.
    if (restore.current.history.current?.contains(document.activeElement))
      returnedThread.current?.focus();
    restore.current = undefined;
  }, [open, threads]);
  useEffect(() => {
    if (readOnly || !open || !threads) return;
    function capture() {
      setSelection(selectedQuote(root.current, text));
    }
    document.addEventListener('selectionchange', capture);
    return () => document.removeEventListener('selectionchange', capture);
  }, [readOnly, open, root, text, threads]);
  function start(next: Target) {
    change(next, () => {
      setAdding(next.kind === 'comment');
      setExpanded(true);
      setSelection(undefined);
      window.requestAnimationFrame(() => field.current?.focus());
    });
  }
  const current =
    target.kind === 'comment'
      ? undefined
      : threads?.find((item) => item.threadId === target.threadId);
  const stale =
    target.kind !== 'comment' &&
    (!current ||
      (target.kind === 'reopened') !== (current.state === 'resolved'));
  const reason = target.kind === 'resolved' || target.kind === 'reopened';
  const body = draft.text.trim();
  const disabled =
    busy || !!uncertain || stale || (!body && target.kind !== 'reopened');
  async function post() {
    if (readOnly || disabled || sending.current || !open || !threads) return;
    sending.current = true;
    setBusy(true);
    const operationId = randomCorrelationId();
    try {
      await read(undefined, (options) =>
        target.kind === 'comment'
          ? createSharedAnswerReview(
              ...args,
              { operationId, body, anchor: target.quote ?? { kind: 'whole' } },
              options,
            )
          : appendSharedAnswerReview(
              ...args,
              target.threadId,
              target.kind === 'reply'
                ? { operationId, kind: 'reply', body }
                : target.kind === 'resolved'
                  ? { operationId, kind: 'resolved', reason: body }
                  : {
                      operationId,
                      kind: 'reopened',
                      ...(body ? { reason: body } : {}),
                    },
              options,
            ),
      );
      setDraft(empty);
      setAdding(false);
    } catch {
      // A failed acknowledgement never makes the same draft sendable again.
      setDraft({ ...draft, uncertain: true });
    } finally {
      await reviews.refetch();
      sending.current = false;
      setBusy(false);
    }
  }
  const [label, action] = labels[target.kind];
  const newThread = target.kind === 'comment';
  const count = threads?.length;
  const composing =
    !newThread || !count || adding || target.quote || !!draft.text || uncertain;
  function cancel() {
    change(empty.target, () => {
      setAdding(false);
      window.requestAnimationFrame(() =>
        (add.current ?? field.current)?.focus(),
      );
    });
  }
  const unavailable =
    reviews.error instanceof StationHttpError &&
    [401, 403, 404].includes(reviews.error.status);
  const retry = reviews.isError && !unavailable;
  const composer = (
    <div className="guest-review__editor">
      {target.kind === 'comment' && target.quote && (
        <blockquote>{target.quote.exact}</blockquote>
      )}
      <label>
        {label}
        <textarea
          ref={field}
          rows={2}
          value={draft.text}
          disabled={busy}
          readOnly={uncertain || stale}
          maxLength={
            reason
              ? TASK_REVIEW_LIMITS.reasonChars
              : TASK_REVIEW_LIMITS.bodyChars
          }
          onChange={(event) => setDraft({ ...draft, text: event.target.value })}
        />
      </label>
      {uncertain && (
        <p role="status">
          Update unconfirmed. Check the comments before starting again.
        </p>
      )}
      {stale && <p role="status">This thread changed. Check its status.</p>}
      <div className="guest-agent__row guest-agent__actions">
        {(!newThread || count || target.quote || uncertain) && (
          <Button variant="ghost" disabled={busy} onClick={cancel}>
            {uncertain ? 'Start fresh' : 'Cancel'}
          </Button>
        )}
        {!uncertain && !stale && (
          <Button
            variant="primary"
            pending={busy}
            disabled={disabled}
            onClick={() => void post()}
          >
            {action}
          </Button>
        )}
      </div>
    </div>
  );
  return (
    <>
      <div className="guest-agent__row guest-agent__actions">
        {((threads && (!readOnly || !!count)) || retry) && (
          <Button
            variant="ghost"
            aria-expanded={threads ? expanded : undefined}
            aria-controls={threads ? visit : undefined}
            onClick={() =>
              retry ? void reviews.refetch() : setExpanded(!expanded)
            }
          >
            <MessageGlyph />{' '}
            {retry
              ? 'Retry comments'
              : count
                ? `Comments · ${count}`
                : 'Comments'}
          </Button>
        )}
        {!readOnly && selection && threads && (
          <Button
            variant="secondary"
            disabled={busy}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => start({ kind: 'comment', quote: selection })}
          >
            Quote
          </Button>
        )}
        {!(selection && threads) && children}
      </div>
      {(missingLink ||
        (restoreThread &&
          (reviews.isError ||
            (threads &&
              !threads.some(
                (item) => item.threadId === restoreThread.threadId,
              ))))) && <p role="status">This discussion is unavailable.</p>}
      {threads && (
        <section
          className="guest-review"
          hidden={!expanded}
          aria-label="Answer comments"
          id={visit}
        >
          {threads.map((thread, index) => (
            <Thread
              key={thread.threadId}
              thread={thread}
              getLink={() => copyTarget(thread.threadId)}
              returnRef={
                thread.threadId === restoreThread?.threadId
                  ? returnedThread
                  : undefined
              }
              locate={locate}
              index={index}
              principalId={principalId}
              busy={busy}
              start={readOnly ? undefined : start}
            >
              {!readOnly && current === thread ? composer : null}
            </Thread>
          ))}
          {!readOnly && composing && !current && composer}
          {!readOnly && !!count && (
            <div className="guest-agent__row guest-agent__actions">
              {!composing && (
                <Button
                  ref={add}
                  variant="ghost"
                  disabled={busy}
                  onClick={() => start({ kind: 'comment' })}
                >
                  <MessageGlyph /> Add comment
                </Button>
              )}
              {agent &&
                !agent.threadClosed &&
                threads.some((thread) => thread.state === 'open') && (
                  <Button
                    variant="secondary"
                    disabled={busy || agent.locked}
                    onClick={() => setChoosing(true)}
                  >
                    <SparkleGlyph /> Select feedback
                  </Button>
                )}
            </div>
          )}
        </section>
      )}
      {!readOnly &&
        agent &&
        open &&
        (choosing || (agent.recovery && threads)) && (
          <GuestReviewSelection
            agent={agent}
            principalId={principalId}
            threads={threads ?? []}
            text={text}
            refresh={async () => {
              const checked = await reviews.refetch();
              return checked.isSuccess ? checked.data : undefined;
            }}
            close={() => {
              agent.recovery?.clear();
              setChoosing(false);
            }}
          />
        )}
    </>
  );
}

function Thread({
  thread,
  getLink,
  returnRef,
  locate,
  index,
  principalId,
  busy,
  start,
  children,
}: {
  thread: SharedAnswerReviewThread;
  getLink(): Promise<string | undefined>;
  returnRef?: RefObject<HTMLElement | null>;
  locate: LocateReply;
  index: number;
  principalId: string;
  busy: boolean;
  start?(target: Target): void;
  children: ReactNode;
}) {
  const { threadId, events, state, anchor } = thread;
  return (
    <article
      ref={returnRef}
      tabIndex={returnRef ? -1 : undefined}
      aria-current={returnRef ? 'location' : undefined}
      aria-label={`Thread ${index + 1} · ${state}`}
    >
      {anchor.kind === 'text-quote' && <blockquote>{anchor.exact}</blockquote>}
      {events.map((event, i) => {
        const actor = event.actorId === principalId ? 'You' : 'Teammate';
        const key = `${event.createdAt}-${i}`;
        return 'body' in event ? (
          <p key={key}>
            <strong>{actor}</strong>
            <span>{event.body}</span>
          </p>
        ) : (
          <div key={key} className="guest-review__transition">
            {event.kind === 'resolved' ? <CheckGlyph /> : <RefreshGlyph />}
            <span>
              {actor}
              {event.kind === 'resolved'
                ? ' resolved this thread'
                : ' reopened this thread'}
            </span>
            {event.reason && <span>{event.reason}</span>}
          </div>
        );
      })}
      {thread.agentReplies?.map((reply) => {
        const publication = locate(reply);
        return (
          publication && (
            <div
              className="guest-agent__row guest-review__publication"
              key={reply.reference.sequence}
            >
              <span>
                <SparkleGlyph /> <strong>{reply.agentId}</strong> ·{' '}
                {reply.requesterId === principalId
                  ? 'Requested by you'
                  : 'Requested by teammate'}
              </span>
              <Button
                tone="link"
                variant="ghost"
                disabled={busy}
                onClick={() => publication.open(threadId)}
              >
                View answer {publication.number}
              </Button>
            </div>
          )
        );
      })}
      {children ?? (
        <div className="guest-agent__row guest-agent__actions">
          <GuestReviewLink number={index + 1} getLink={getLink} />
          {!start ? null : state === 'open' ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-label={`Reply to thread ${index + 1}`}
                onClick={() => start({ kind: 'reply', threadId })}
              >
                Reply
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => start({ kind: 'resolved', threadId })}
              >
                <CheckGlyph /> Resolve
              </Button>
            </>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => start({ kind: 'reopened', threadId })}
            >
              Reopen
            </Button>
          )}
        </div>
      )}
    </article>
  );
}
