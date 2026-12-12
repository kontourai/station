import {
  type TurnPatchComment,
  type TurnPatchCommentAnchor,
  turnPatchCommentContext,
} from '@kontourai/station-contracts/diff-comment';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import {
  createTurnPatchComment,
  readCheckpointTurnDiff,
  readTurnPatchReview,
} from '@kontourai/station-sdk/client/checkpoint-restore';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, useSyncExternalStore } from 'react';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { chatDraftsStore } from '../../contexts/chat-drafts-store';
import { describeStationFailure } from '../../utils/stationFailure';
import type { ChatTurnPatchTarget } from '../chat/ChatTurnPatchContext';
import { ErrorState } from '../state/ErrorState';
import { ObservedDiffPanel } from './DiffPanel';

export function ChatInspectorTurnPatch({
  target,
}: {
  target: ChatTurnPatchTarget;
}) {
  const { apiBase, scope, sessionId, turnId, station } = target;
  const canReview = () =>
    scope.isCurrent() && (station ? station.isCurrent() : target.host === true);
  const previews = useFeaturePreviewsQuery(
    apiBase,
    { enabled: canReview() },
    scope,
  );
  const reviewing =
    canReview() &&
    previews.data?.some(
      (preview) => preview.id === 'chat-workspace' && preview.enabled,
    ) === true;
  const queryKey = [
    'turn-checkpoint-diff',
    apiBase,
    scope.authorityKey,
    sessionId,
    turnId,
    reviewing,
  ];
  const query = useQuery({
    queryKey,
    enabled: scope.isCurrent(),
    queryFn: async ({ signal }) => {
      const review = reviewing
        ? await readTurnPatchReview(apiBase, sessionId, turnId, scope, signal)
        : null;
      const patch =
        review?.patch ??
        (await readCheckpointTurnDiff(
          apiBase,
          sessionId,
          turnId,
          scope,
          signal,
        ));
      return { patch, review };
    },
  });
  const review = query.data?.review;
  const create = useMutation({
    mutationFn: (
      input: TurnPatchCommentAnchor & { body: string; revision: string },
    ) => createTurnPatchComment(apiBase, sessionId, turnId, scope, input),
    onSuccess: () => void query.refetch(),
  });

  const chatKey = activeChatsStore.getChatKeyForExecutionSession(
    sessionId,
    station,
  );
  const hasAttached = (comment: TurnPatchComment) => {
    const excerpt = turnPatchCommentContext(comment);
    return (
      !!chatKey &&
      chatDraftsStore
        .getQuotes(chatKey)
        .some(
          (quote) =>
            'kind' in quote &&
            quote.kind === 'patch-comment' &&
            quote.origin === apiBase &&
            quote.excerpt === excerpt,
        )
    );
  };
  const attach = (comment: TurnPatchComment) => {
    if (!canReview()) throw new Error('Open this chat to attach the comment.');
    const key = activeChatsStore.getChatKeyForExecutionSession(
      sessionId,
      station,
    );
    if (!key) throw new Error('Open this chat to attach the comment.');
    const excerpt = turnPatchCommentContext(comment);
    if (hasAttached(comment)) return;
    chatDraftsStore.addQuote(key, {
      version: 1,
      kind: 'patch-comment',
      origin: apiBase,
      label: `${comment.filePath}:${comment.lineNumber}`,
      excerpt,
    });
  };

  return (
    <ObservedDiffPanel
      diff={scope.isCurrent() ? (query.data?.patch ?? '') : ''}
      loading={scope.isCurrent() && query.isPending}
      error={
        query.isError || !scope.isCurrent()
          ? 'Turn patch is unavailable.'
          : null
      }
      onRetry={scope.isCurrent() ? () => void query.refetch() : undefined}
      observationKey={JSON.stringify(queryKey)}
      turnReview={
        reviewing && review
          ? {
              comments: review.comments,
              renderLine: (anchor, comments, open, onToggle) => (
                <PatchCommentLine
                  key={JSON.stringify([review.revision, anchor])}
                  comments={comments}
                  open={open}
                  onToggle={onToggle}
                  onAttach={attach}
                  hasAttached={hasAttached}
                  onAdd={(body) =>
                    create.mutateAsync({
                      ...anchor,
                      body,
                      revision: review.revision,
                    })
                  }
                />
              ),
            }
          : undefined
      }
    />
  );
}

function PatchCommentLine({
  comments,
  open,
  onToggle,
  onAdd,
  onAttach,
  hasAttached,
}: {
  comments: readonly TurnPatchComment[];
  open: boolean;
  onToggle: () => void;
  onAdd: (body: string) => Promise<TurnPatchComment>;
  onAttach: (comment: TurnPatchComment) => void;
  hasAttached: (comment: TurnPatchComment) => boolean;
}) {
  const attached = useSyncExternalStore(chatDraftsStore.subscribe, () =>
    comments.map((comment) => (hasAttached(comment) ? '1' : '0')).join(''),
  );
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="turn-patch-comment-line">
      <button
        type="button"
        className="turn-patch-comment-marker"
        aria-expanded={open}
        aria-label={
          comments.length
            ? `Show ${comments.length} line ${comments.length === 1 ? 'comment' : 'comments'}`
            : 'Add patch comment'
        }
        onClick={onToggle}
      >
        {comments.length || '+'}
      </button>
      {open && (
        <div className="diff-comment-thread">
          {comments.map((comment, index) => (
            <div className="diff-comment" key={comment.id}>
              <div className="diff-comment__body">{comment.body}</div>
              <div className="diff-comment__meta">
                {comment.sentWith ? (
                  <span>Sent</span>
                ) : attached[index] === '1' ? (
                  <span>Attached</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        onAttach(comment);
                        setError(null);
                      } catch (failure) {
                        setError(describeStationFailure(failure).body);
                      }
                    }}
                  >
                    Attach to next message
                  </button>
                )}
              </div>
            </div>
          ))}
          <form
            className="diff-comment-composer"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!body.trim() || saving) return;
              setSaving(true);
              setError(null);
              try {
                const comment = await onAdd(body.trim());
                setBody('');
                onAttach(comment);
              } catch (failure) {
                setError(describeStationFailure(failure).body);
              } finally {
                setSaving(false);
              }
            }}
          >
            <textarea
              aria-label="Comment"
              placeholder="Write a comment"
              className="diff-comment-composer__input"
              value={body}
              maxLength={2000}
              rows={3}
              onChange={(event) => setBody(event.target.value)}
            />
            <button
              type="submit"
              className="diff-comment-composer__submit"
              disabled={saving || !body.trim()}
            >
              Comment and attach
            </button>
          </form>
          {error && <ErrorState title={error} variant="compact" mark="glyph" />}
        </div>
      )}
    </div>
  );
}
