import { StationHttpError } from '@kontourai/station-sdk/client';
import { isLearningAccessRefusal } from '@kontourai/station-sdk/client/learning-review';
import {
  type LearningReviewRequestScope,
  useProposeProjectLearningMutation,
} from '@kontourai/station-sdk/learning-review-query';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useEffect, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { ErrorState } from '../../components/state';
import { errorText } from '../../utils/errorText';
import type { LearningReviewProposalContext } from './LearningReviewPanel';

interface Project {
  slug: string;
  projectId: string;
}

export function LearningAudience({
  slug,
  projectId,
  publish,
}: Project & { publish: boolean }) {
  return (
    <dl className="learning-review__facts">
      <div>
        <dt>Project</dt>
        <dd>
          {slug} · {projectId}
        </dd>
      </div>
      <div>
        <dt>After activation</dt>
        <dd>
          {publish
            ? 'Members with access to this Project and the source Task can read the lesson in future Task briefs and under Shared work.'
            : 'Only the Station operator’s future Task briefs.'}
        </dd>
      </div>
    </dl>
  );
}

export function LearningProposalReview({
  slug,
  projectId,
  authority,
  source,
  onDirty,
  onSourceFailure,
  onComplete,
}: Project & {
  authority: LearningReviewRequestScope;
  source: LearningReviewProposalContext;
  onDirty(dirty: boolean): void;
  onSourceFailure(message: string): void;
  onComplete(): void;
}) {
  const [draft, setDraft] = useState(() => ({
    title: source.title,
    body: source.body,
    expectedEffect: '',
    intentId: randomCorrelationId(),
    learningId: randomCorrelationId(),
  }));
  const [publish, setPublish] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const mutation = useProposeProjectLearningMutation(
    slug,
    projectId,
    authority,
  );
  const stale =
    mutation.error instanceof StationHttpError &&
    mutation.error.code === 'stale';
  const refused = isLearningAccessRefusal(mutation.error);
  useEffect(() => {
    if (reviewing) heading.current?.focus();
  }, [reviewing]);
  useEffect(() => {
    if (refused || stale)
      onSourceFailure(
        stale ? 'Source version changed' : 'Source access changed',
      );
  }, [refused, stale, onSourceFailure]);
  if (refused || stale) return null;
  const change = (key: 'title' | 'body' | 'expectedEffect', value: string) => {
    onDirty(true);
    setDraft((current) => ({
      ...current,
      [key]: value,
      intentId: randomCorrelationId(),
    }));
  };
  const { selection, expectedSourceRef } = source;
  const submit = () => {
    if (!authority.isCurrent() || mutation.isPending) return;
    mutation.mutate(
      {
        ...draft,
        ...(publish ? { publishToProject: true as const } : {}),
        source: selection,
        expectedSourceRef,
        kind: 'guideline',
      },
      { onSuccess: onComplete },
    );
  };
  return (
    <div className="learning-review learning-review__proposal">
      <h4 tabIndex={-1} ref={heading}>
        {reviewing ? 'Check your proposal' : 'Propose instructions'}
      </h4>
      <dl className="learning-review__facts">
        <div>
          <dt>
            {selection.kind === 'task-standing'
              ? 'Task source'
              : 'Rated response'}
          </dt>
          <dd>
            {selection.kind === 'task-standing'
              ? `${selection.taskId} · ${selection.recordKind} · ${selection.key} · v${selection.version}`
              : `${selection.conversationId} · ${selection.turnId} · ${selection.ratingId}`}
          </dd>
        </div>
        <div>
          <dt>Source revision</dt>
          <dd>{expectedSourceRef.revision}</dd>
        </div>
      </dl>
      {source.truncated && (
        <p>Check the full response before using this excerpt.</p>
      )}
      {reviewing ? (
        <>
          <dl className="learning-review__wording">
            <div>
              <dt>Title</dt>
              <dd>{draft.title}</dd>
            </div>
            <div>
              <dt>Proposed instructions</dt>
              <dd>{draft.body}</dd>
            </div>
            <div>
              <dt>Expected effect</dt>
              <dd>{draft.expectedEffect}</dd>
            </div>
          </dl>
          <p>
            Only the Station operator can review this proposal. Approval and
            activation are separate.
          </p>
          <LearningAudience
            slug={slug}
            projectId={projectId}
            publish={publish}
          />
          {mutation.error && (
            <ErrorState
              variant="compact"
              title="Proposal not confirmed"
              description={errorText(mutation.error)}
            />
          )}
          <ActionRow
            overflowLabel="More proposal actions"
            secondary={
              <Button
                disabled={mutation.isPending}
                onClick={() => {
                  mutation.reset();
                  setReviewing(false);
                }}
              >
                Edit
              </Button>
            }
            primary={
              <Button
                variant="primary"
                pending={mutation.isPending}
                pendingLabel="Submitting…"
                disabled={!authority.isCurrent()}
                onClick={submit}
              >
                Propose to owner
              </Button>
            }
          />
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setReviewing(true);
          }}
        >
          <label>
            Title
            <input
              required
              maxLength={240}
              value={draft.title}
              onChange={(event) => change('title', event.target.value)}
            />
          </label>
          <label>
            Proposed instructions
            <textarea
              required
              maxLength={16384}
              value={draft.body}
              onChange={(event) => change('body', event.target.value)}
            />
          </label>
          <label>
            Expected effect
            <textarea
              required
              maxLength={2048}
              value={draft.expectedEffect}
              onChange={(event) => change('expectedEffect', event.target.value)}
            />
          </label>
          {selection.kind === 'task-standing' && (
            <>
              <Checkbox
                checked={publish}
                onChange={(checked) => {
                  setPublish(checked);
                  onDirty(true);
                  setDraft((current) => ({
                    ...current,
                    intentId: randomCorrelationId(),
                  }));
                }}
              >
                Publish to Project members on activation
              </Checkbox>
              {publish && (
                <p>
                  Check the title and instructions for private details. Include
                  the decision, alternatives and checks.
                </p>
              )}
            </>
          )}
          <Button
            type="submit"
            disabled={
              !draft.title.trim() ||
              !draft.body.trim() ||
              !draft.expectedEffect.trim()
            }
          >
            Review proposal
          </Button>
        </form>
      )}
    </div>
  );
}
