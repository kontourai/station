import type { DiffComment } from '@kontourai/station-sdk';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { RelativeTime } from '../pull-requests/RelativeTime';
import { useKeptText } from './kept-text';

interface DiffCommentThreadProps {
  comments: DiffComment[];
  /** True when the composer should be shown for this line. */
  composing: boolean;
  busy?: boolean;
  /** Under which the unfinished comment is kept (`useKeptText`). */
  draftKey?: string;
  onSubmit: (body: string, saved: () => void) => void;
  onCancel: () => void;
  onStartReply: () => void;
  onDelete: (id: string) => void;
}

/**
 * Renders the comment thread anchored to a single diff line: existing comments
 * (each deletable) plus either a "Reply" affordance or, when composing, the
 * comment composer. Presentational — all persistence is driven by the parent
 * DiffPanel via the callbacks.
 */
export function DiffCommentThread({
  comments,
  composing,
  busy,
  draftKey,
  onSubmit,
  onCancel,
  onStartReply,
  onDelete,
}: DiffCommentThreadProps) {
  const [draft, setDraft] = useKeptText(draftKey ?? null);
  const now = useCoarseNow(undefined, { enabled: comments.length > 0 });

  const submit = () => {
    const body = draft.trim();
    if (!body) return;
    // It stays in the field until it is saved: a comment that Station could
    // not take is not written twice.
    onSubmit(body, () => setDraft(''));
  };
  const cancel = () => {
    setDraft('');
    onCancel();
  };

  return (
    <div className="diff-comment-thread">
      {comments.map((comment) => (
        <div key={comment.id} className="diff-comment">
          <div className="diff-comment__body">{comment.body}</div>
          <div className="diff-comment__meta">
            <RelativeTime
              iso={comment.createdAt}
              now={now}
              className="diff-comment__time"
            />
            <button
              type="button"
              className="diff-comment__delete"
              onClick={() => onDelete(comment.id)}
              aria-label="Delete comment"
            >
              Delete
            </button>
          </div>
        </div>
      ))}

      {composing ? (
        <form
          className="diff-comment-composer"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <textarea
            className="diff-comment-composer__input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Leave a comment…"
            aria-label="Comment"
            rows={3}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                cancel();
              } else if (
                (e.metaKey || e.ctrlKey) &&
                e.key === 'Enter' &&
                !isComposingKeyEvent(e)
              ) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="diff-comment-composer__actions">
            <button
              type="button"
              className="diff-comment-composer__cancel"
              onClick={cancel}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="diff-comment-composer__submit"
              disabled={busy || !draft.trim()}
            >
              Comment
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          className="diff-comment-thread__reply"
          onClick={onStartReply}
        >
          Reply
        </button>
      )}
    </div>
  );
}
