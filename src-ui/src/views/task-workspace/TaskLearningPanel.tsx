import type {
  TaskLearningCandidate,
  TaskLearningStore,
  TaskLearningView,
} from '@kontourai/station-contracts/task-memory';
import {
  useDismissTaskLearningMutation,
  usePromoteTaskLearningMutation,
  useTaskLearningQuery,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import type { LearningReviewRequestScope } from '@kontourai/station-sdk/learning-review-query';
import { Input } from '@kontourai/ui/react';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { errorText } from '../../utils/errorText';
import { isStationTransportFailure } from '../../utils/stationTransportFailure';
import { LearningRecordReviewButton } from '../learning-review/LearningRecordActions';

const KIND_LABEL = { decision: 'Decision', dead_end: 'Dead end' } as const;

function defaultTitle(candidate: TaskLearningCandidate) {
  const { kind, key } = candidate.record;
  return `${KIND_LABEL[kind]}: ${key.replaceAll('-', ' ')}`;
}

/**
 * Learning (#4003, layer 4): a done Task's standing decisions and dead ends,
 * offered for the Project's knowledge store. A person promotes each one,
 * edited, or dismisses it. Nothing is promoted on its own.
 */
export function TaskLearningPanel({
  taskId,
  projectId,
  projectSlug,
  taskCreatedAt,
  authority,
}: {
  taskId: string;
  projectId?: string;
  projectSlug?: string;
  taskCreatedAt?: string;
  authority?: LearningReviewRequestScope;
}) {
  const learning = useTaskLearningQuery(taskId);
  const titleId = useId();
  // Keep the editor mounted across a connection failure, never a refused read.
  const failure = learning.error;
  const transient =
    failure instanceof StationHttpError
      ? failure.status >= 500 ||
        failure.status === 408 ||
        failure.status === 429
      : isStationTransportFailure(failure);
  const view = failure && !transient ? undefined : learning.data;
  // A pending promotion still needs a person: it stays with the open ones.
  const needsReview = (c: TaskLearningCandidate) =>
    c.review.state === 'open' || c.review.state === 'pending';
  const open = view?.candidates.filter(needsReview) ?? [];
  const reviewed = view?.candidates.filter((c) => !needsReview(c)) ?? [];
  return (
    <section
      className="task-workspace__section task-memory task-learning"
      aria-labelledby={titleId}
      data-testid="task-learning-panel"
    >
      <div className="task-workspace__section-heading">
        <div>
          <h3 id={titleId} className="task-workspace__section-title">
            Lessons for the Project
          </h3>
          {view && !failure && (
            <p>
              Promote lessons to share them with{' '}
              <strong>{view.projectSlug}</strong>.
            </p>
          )}
        </div>
      </div>
      {learning.isLoading ? (
        <SkeletonList count={2} label="Reading the Task’s lessons" />
      ) : failure || !view ? (
        <ErrorState
          variant="compact"
          title={
            view
              ? 'Couldn’t refresh lessons'
              : 'Couldn’t read the Task’s lessons'
          }
          description={errorText(failure)}
          action={
            <Button
              disabled={learning.isFetching}
              onClick={() => void learning.refetch()}
            >
              Retry
            </Button>
          }
        />
      ) : null}
      {view && (
        <>
          {!failure && view.stores.length === 0 ? (
            <NoStore view={view} />
          ) : null}
          {!failure && view.candidates.length === 0 ? (
            <Empty
              variant="compact"
              label="Nothing to promote"
              description="This Task recorded no standing decisions or dead ends."
            />
          ) : !failure && open.length === 0 ? (
            <Empty variant="compact" label="Every lesson has been reviewed" />
          ) : (
            <ul
              className="task-memory__entries"
              key={JSON.stringify([
                authority?.apiBase,
                authority?.authorityKey,
                projectId,
                taskId,
                taskCreatedAt,
              ])}
            >
              {open.map((candidate) => (
                <CandidateItem
                  key={candidate.knowledgeRecordId}
                  taskId={taskId}
                  candidate={candidate}
                  stores={view.stores}
                  project={view.projectSlug}
                  refreshState={
                    failure
                      ? 'failed'
                      : learning.isFetching
                        ? 'pending'
                        : 'ready'
                  }
                  refreshStores={() => void learning.refetch()}
                  learningContext={
                    projectId && projectSlug && taskCreatedAt && authority
                      ? { projectId, projectSlug, taskCreatedAt, authority }
                      : undefined
                  }
                />
              ))}
            </ul>
          )}
          {!failure && reviewed.length ? (
            <details className="task-memory__history">
              <summary>Reviewed ({reviewed.length})</summary>
              <ul className="task-memory__entries">
                {reviewed.map((candidate) => (
                  <li
                    key={candidate.knowledgeRecordId}
                    className="task-memory__entry"
                    data-testid="task-learning-reviewed"
                  >
                    <p className="task-memory__text">{candidate.record.text}</p>
                    {projectId && projectSlug && taskCreatedAt && authority && (
                      <LearningRecordReviewButton
                        slug={projectSlug}
                        projectId={projectId}
                        authority={authority}
                        selection={{
                          kind: 'task-standing',
                          taskId,
                          taskCreatedAt,
                          recordKind:
                            candidate.record.kind === 'dead_end'
                              ? 'dead-end'
                              : 'decision',
                          key: candidate.record.key,
                          version: candidate.record.version,
                        }}
                      />
                    )}

                    <p className="task-memory__meta">
                      <span className="task-memory__tier">
                        {KIND_LABEL[candidate.record.kind]}
                      </span>
                      <code className="task-memory__key">
                        {candidate.record.key}
                      </code>
                      <span>
                        {candidate.review.state === 'promoted'
                          ? `Promoted to ${storeName(view.stores, candidate.review.rootId)}`
                          : candidate.review.state === 'promotion-store-gone'
                            ? 'Promotion recorded; its store is no longer one of this Project’s'
                            : 'Dismissed'}
                      </span>
                    </p>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
    </section>
  );
}

function storeName(stores: readonly TaskLearningStore[], rootId: string) {
  const name = stores.find((s) => s.rootId === rootId)?.displayName;
  if (!name) return rootId;
  return stores.some((s) => s.displayName === name && s.rootId !== rootId)
    ? `${name} · ${rootId}`
    : name;
}

function NoStore({ view }: { view: TaskLearningView }) {
  const { setProject } = useNavigation();
  return (
    <div className="task-learning__no-store" role="status">
      <p>
        This Project has no writable knowledge store. Create one under Knowledge
        stores.
      </p>
      <Button size="sm" onClick={() => setProject(view.projectSlug)}>
        Open the Project
      </Button>
    </div>
  );
}

function CandidateItem({
  taskId,
  candidate,
  stores,
  project,
  refreshState,
  refreshStores,
  learningContext,
}: {
  taskId: string;
  candidate: TaskLearningCandidate;
  stores: readonly TaskLearningStore[];
  project: string;
  refreshState: 'pending' | 'failed' | 'ready';
  refreshStores: () => void;
  learningContext?: {
    projectId: string;
    projectSlug: string;
    taskCreatedAt: string;
    authority: LearningReviewRequestScope;
  };
}) {
  const { record, review } = candidate;
  const refreshing = refreshState !== 'ready';
  // A promotion is recorded and its store is here, but the record is not in
  // it: it can only be finished, in that store (review round 5).
  const pending = review.state === 'pending' ? review : undefined;
  const pinnedStores = pending
    ? stores.filter((store) => store.rootId === pending.rootId)
    : stores;
  const promote = usePromoteTaskLearningMutation(taskId);
  const dismiss = useDismissTaskLearningMutation(taskId);
  const group = useId();
  const [draft, setDraft] = useState<{
    title: string;
    text: string;
    store?: TaskLearningStore;
  }>();
  // The list may refresh while the person edits. A reused root ID can
  // point to a different library, even if the label stayed the same.
  const target = pinnedStores.find(
    (store) =>
      store.rootId === draft?.store?.rootId &&
      store.registrationId === draft.store.registrationId,
  );
  const dirty =
    draft !== undefined &&
    (draft.text !== record.text || draft.title !== defaultTitle(candidate));
  const { guard, DiscardModal } = useUnsavedGuard(dirty);
  const identity = {
    kind: record.kind,
    key: record.key,
    version: record.version,
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (
      !draft?.text.trim() ||
      !draft.title.trim() ||
      !target ||
      busy ||
      refreshing
    )
      return;
    promote.mutate(
      {
        ...identity,
        title: draft.title,
        text: draft.text,
        rootId: target.rootId,
        ...(target.registrationId
          ? { expectedRegistrationId: target.registrationId }
          : {}),
      },
      {
        onError: (error) => {
          if (
            error instanceof StationHttpError &&
            error.code === 'task_learning_store_changed'
          ) {
            setDraft({ ...draft, store: undefined });
            refreshStores();
          }
        },
      },
    );
  };
  const busy = promote.isPending || dismiss.isPending;
  if (refreshState === 'failed' && !draft) return null;
  return (
    <li className="task-memory__entry" data-testid="task-learning-candidate">
      <p className="task-memory__text">{record.text}</p>
      {refreshState !== 'failed' && learningContext && (
        <LearningRecordReviewButton
          slug={learningContext.projectSlug}
          projectId={learningContext.projectId}
          authority={learningContext.authority}
          selection={{
            kind: 'task-standing',
            taskId,
            taskCreatedAt: learningContext.taskCreatedAt,
            recordKind: record.kind === 'dead_end' ? 'dead-end' : 'decision',
            key: record.key,
            version: record.version,
          }}
        />
      )}

      <p className="task-memory__meta">
        <span className="task-memory__tier" data-tier="standing">
          {KIND_LABEL[record.kind]}
        </span>
        <code className="task-memory__key">{record.key}</code>
        {record.version > 1 ? <span>v{record.version}</span> : null}
      </p>
      {pending ? (
        <p className="task-memory__note" role="status">
          {`A promotion into ${storeName(stores, pending.rootId)} is recorded, but its record is not in that store yet. Finish the promotion to write it there.`}
        </p>
      ) : null}
      {draft ? (
        <form className="task-memory__form" onSubmit={submit}>
          <label className="task-memory__field" htmlFor={`${group}-title`}>
            <span>Title</span>
            <Input
              id={`${group}-title`}
              value={draft.title}
              disabled={busy}
              onChange={(event) =>
                setDraft({ ...draft, title: event.target.value })
              }
            />
          </label>
          <label className="task-memory__field">
            <span>What the Project should keep</span>
            <textarea
              value={draft.text}
              rows={4}
              disabled={busy}
              onChange={(event) =>
                setDraft({ ...draft, text: event.target.value })
              }
            />
          </label>
          {pinnedStores.length ? (
            <div
              className="task-memory__field"
              role="radiogroup"
              aria-labelledby={group}
            >
              <span id={group}>Knowledge store · {project}</span>
              {!target && !refreshing && (
                <span role="status">
                  Destination changed. Choose a store to continue.
                </span>
              )}
              {pinnedStores.map((store) => (
                <label
                  className="task-learning__store choice-tile"
                  key={store.rootId}
                >
                  <input
                    type="radio"
                    name={group}
                    value={store.rootId}
                    checked={target === store}
                    disabled={busy || refreshing}
                    onChange={() => {
                      promote.reset();
                      setDraft({ ...draft, store });
                    }}
                  />
                  <span>{storeName(pinnedStores, store.rootId)}</span>
                </label>
              ))}
            </div>
          ) : null}
          {target && promote.error ? (
            <p className="task-memory__note" role="alert">
              {errorText(promote.error)}
            </p>
          ) : null}
          <div className="task-memory__actions">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={
                refreshing ||
                !target ||
                !draft.text.trim() ||
                !draft.title.trim()
              }
              pending={promote.isPending}
              pendingLabel={pending ? 'Finishing…' : 'Promoting…'}
            >
              {pending ? 'Finish promotion' : 'Promote'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                guard(() => {
                  setDraft(undefined);
                  promote.reset();
                })
              }
            >
              Cancel
            </Button>
          </div>
          <DiscardModal />
        </form>
      ) : (
        <div className="task-memory__actions">
          {
            <Button
              size="sm"
              disabled={pinnedStores.length === 0 || busy}
              onClick={() =>
                setDraft({
                  title: defaultTitle(candidate),
                  text: record.text,
                  store: pinnedStores[0],
                })
              }
            >
              {pending ? 'Finish promotion…' : 'Promote…'}
            </Button>
          }
          {pending ? null : (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              pending={dismiss.isPending}
              pendingLabel="Dismissing…"
              onClick={() => dismiss.mutate(identity)}
            >
              Dismiss
            </Button>
          )}
          {dismiss.error ? (
            <p className="task-memory__note" role="alert">
              {errorText(dismiss.error)}
            </p>
          ) : null}
        </div>
      )}
    </li>
  );
}
