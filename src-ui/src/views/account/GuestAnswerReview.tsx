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
import {
  appendSharedAnswerReview,
  createSharedAnswerReview,
  fetchSharedAnswerReview,
  StationHttpError,
} from '@kontourai/station-sdk/client';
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
import { CheckGlyph, MessageGlyph } from '../../components/icons/Glyph';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import type { GuestAgentRead } from './GuestTaskAgent';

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
  comment: ['Comment on this answer', 'Post comment'],
  reply: ['Reply to this thread', 'Post reply'],
  resolved: ['Resolution reason', 'Resolve thread'],
  reopened: ['Reason for reopening (optional)', 'Reopen thread'],
} as const;

export function GuestAnswerReview({
  apiBase,
  task,
  reference,
  principalId,
  read,
  open,
  root,
  text,
  editor,
  children,
}: {
  apiBase: string;
  task: SharedTaskIdentity;
  reference: SharedResultRef;
  principalId: string;
  read: GuestAgentRead;
  open: boolean;
  root: RefObject<HTMLElement | null>;
  text: string;
  editor: ReturnType<typeof useAnswerReviewDraft>;
  children: ReactNode;
}) {
  const visit = useId();
  const [expanded, setExpanded] = useState(false);
  const [selection, setSelection] = useState<Quote>();
  const field = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const { draft, setDraft, busy, setBusy, change } = editor;
  const { target, uncertain } = draft;
  const args = [apiBase, task, reference, principalId] as const;
  const reviews = useQuery({
    queryKey: ['guest-answer-review', visit, principalId, reference],
    enabled: open,
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) =>
      read(signal, (options) => fetchSharedAnswerReview(...args, options)),
    refetchInterval: expanded && !busy && !uncertain ? 5000 : false,
  });
  const threads = reviews.isSuccess ? reviews.data : undefined;
  useEffect(() => {
    if (!open || !threads) return;
    function capture() {
      setSelection(selectedQuote(root.current, text));
    }
    document.addEventListener('selectionchange', capture);
    return () => document.removeEventListener('selectionchange', capture);
  }, [open, root, text, threads]);
  function start(next: Target) {
    change(next, () => {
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
    if (disabled || sending.current || !open || !threads) return;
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
  const unavailable =
    reviews.error instanceof StationHttpError &&
    [401, 403, 404].includes(reviews.error.status);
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
      <div className="guest-agent__row">
        {!uncertain && !stale && (
          <Button
            variant="secondary"
            pending={busy}
            disabled={disabled}
            onClick={() => void post()}
          >
            {action}
          </Button>
        )}
        {(!newThread || target.quote || uncertain) && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => change(empty.target)}
          >
            {uncertain ? 'Start fresh' : 'Cancel'}
          </Button>
        )}
      </div>
    </div>
  );
  return (
    <>
      <div className="guest-agent__row">
        {threads && (
          <Button
            variant="ghost"
            aria-expanded={expanded}
            aria-controls={visit}
            onClick={() => setExpanded(!expanded)}
          >
            <MessageGlyph /> Comments{count ? ` · ${count}` : ''}
          </Button>
        )}
        {selection && threads && (
          <Button
            variant="secondary"
            disabled={busy}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => start({ kind: 'comment', quote: selection })}
          >
            Quote selection
          </Button>
        )}
        {reviews.isError && !unavailable && (
          <Button variant="ghost" onClick={() => void reviews.refetch()}>
            Retry comments
          </Button>
        )}
        {!(selection && threads) && children}
      </div>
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
              index={index}
              principalId={principalId}
              busy={busy}
              start={start}
            >
              {current === thread ? composer : null}
            </Thread>
          ))}
          {(newThread || !current) && composer}
        </section>
      )}
    </>
  );
}

function Thread({
  thread,
  index,
  principalId,
  busy,
  start,
  children,
}: {
  thread: SharedAnswerReviewThread;
  index: number;
  principalId: string;
  busy: boolean;
  start(target: Target): void;
  children: ReactNode;
}) {
  const { threadId, events, state, anchor } = thread;
  return (
    <article aria-label={`Thread ${index + 1} · ${state}`}>
      {anchor.kind === 'text-quote' && <blockquote>{anchor.exact}</blockquote>}
      {events.map((event, i) => (
        <p key={`${event.createdAt}-${i}`}>
          <strong>{event.actorId === principalId ? 'You' : 'Teammate'}</strong>
          {event.kind === 'resolved' && (
            <>
              {' '}
              <CheckGlyph /> Resolved
            </>
          )}
          {event.kind === 'reopened' && ' reopened this thread'}
          <span>{'body' in event ? event.body : event.reason}</span>
        </p>
      ))}
      {children ?? (
        <div className="guest-agent__row">
          {state === 'open' ? (
            <>
              <Button
                variant="ghost"
                disabled={busy}
                aria-label={`Reply to thread ${index + 1}`}
                onClick={() => start({ kind: 'reply', threadId })}
              >
                Reply
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => start({ kind: 'resolved', threadId })}
              >
                <CheckGlyph /> Resolve
              </Button>
            </>
          ) : (
            <Button
              variant="ghost"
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
