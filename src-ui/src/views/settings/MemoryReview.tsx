import type {
  MemoryClaimView,
  MemoryDecisionOutcome,
  MemoryDecisionRequest,
  MemoryQueueItem,
  MemoryRecallEntry,
} from '@kontourai/station-contracts/knowledge-memory';
import {
  createPrivateMemoryClient,
  PrivateMemoryRequestError,
  privateMemoryHostSupport,
  useApiMutation,
  useApiQuery,
  useFeaturePreviewsQuery,
} from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Input } from '@kontourai/ui/react';
import { useQueryClient } from '@tanstack/react-query';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { toastStore } from '../../contexts/ToastContext';
import { MemoryDelete } from './MemoryDelete';
import { MemoryDraft } from './MemoryDraft';
import { MemorySkillDraft } from './MemorySkillDraft';
import './MemoryReview.css';
import { StatusChip } from '../../components/StatusChip';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';

const LABEL: Record<
  MemoryRecallEntry['review']['label'],
  { text: string; tone: 'positive' | 'caution' | 'neutral' | 'active' }
> = {
  confirmed: { text: 'Confirmed', tone: 'positive' },
  corrected: { text: 'Corrected', tone: 'positive' },
  'in-review': { text: 'Needs a decision', tone: 'caution' },
  unreviewed: { text: 'Not reviewed', tone: 'neutral' },
};

const DECISION_TEXT: Record<MemoryDecisionOutcome, string> = {
  accept: 'Remembered',
  correct: 'Corrected',
  reject: 'Not remembered',
  hold: 'Left open',
};

/** What a memory says, in plain words: what it is about, then the value. */
function ClaimLine({ claim }: { claim: MemoryClaimView }) {
  return (
    <p className="memory-review__claim">
      <span className="memory-review__subject">
        {claim.subject} · {claim.property}
      </span>
      <span>{claim.value}</span>
    </p>
  );
}

function Evidence({ label, claim }: { label: string; claim: MemoryClaimView }) {
  return (
    <figure className="memory-review__evidence">
      <figcaption>{label}</figcaption>
      <ClaimLine claim={claim} />
      {claim.source.excerpt !== claim.value && (
        <blockquote>“{claim.source.excerpt}”</blockquote>
      )}
      <small>
        <time dateTime={claim.source.observedAt}>
          {new Date(claim.source.observedAt).toLocaleDateString()}
        </time>
      </small>
    </figure>
  );
}

function isReviewed({ label }: Pick<MemoryRecallEntry['review'], 'label'>) {
  return label === 'confirmed' || label === 'corrected';
}

function ClaimHistory({ entry }: { entry: MemoryRecallEntry }) {
  const linked = new Set(
    [...entry.replaces, ...entry.replacedBy].map((other) => other.claimId),
  );
  const conflicts = entry.conflictsWith.filter(
    (other) => !linked.has(other.claimId),
  );
  if (!linked.size && !conflicts.length) return null;
  return (
    <dl className="memory-review__history">
      {entry.replaces.map((other) => (
        <div key={other.claimId}>
          <dt>{isReviewed(entry.review) ? 'Replaces' : 'Would replace'}</dt>
          <dd>{other.text}</dd>
        </div>
      ))}
      {entry.replacedBy.map((other) => (
        <div key={other.claimId}>
          <dt>{isReviewed(other) ? 'Replaced by' : 'Proposed change'}</dt>
          <dd>{other.text}</dd>
        </div>
      ))}
      {conflicts.length > 0 && (
        <div>
          <dt>Disagrees with</dt>
          {conflicts.map((other) => (
            <dd key={other.claimId}>
              {other.text}
              {isReviewed(other) && ' (confirmed)'}
            </dd>
          ))}
        </div>
      )}
    </dl>
  );
}

function QueueCard({
  item,
  busy,
  onOpen,
  onDecide,
  onDelete,
}: {
  item: MemoryQueueItem;
  busy: boolean;
  onOpen: () => void;
  onDecide: (outcome: MemoryDecisionOutcome, correctedValue?: string) => void;
  onDelete: () => void;
}) {
  useDecisionSurface('memory-review');
  const [open, setOpen] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [value, setValue] = useState('');
  const card = useRef<HTMLLIElement>(null);
  const decided = item.status === 'decided';
  const retentionId = useId();
  const rejectLabel = item.current ? 'Keep current' : 'Don’t save';
  const warn = item.reasons.some(
    (reason) =>
      reason.rule === 'visibility-widening' ||
      reason.rule === 'contradicted-by-verification',
  );
  return (
    <li
      ref={card}
      className="memory-review__card"
      aria-label={item.question}
      tabIndex={-1}
      data-row-menu=""
    >
      <div className="memory-review__card-head">
        {!open && !decided && (
          <Button
            onClick={() => {
              setOpen(true);
              // This button goes away; the choices are in the card.
              card.current?.focus();
              onOpen();
            }}
          >
            Review
          </Button>
        )}
        <div className="memory-review__heading">
          <h4>{item.question}</h4>
          {!open && !decided && (
            <span className="memory-review__subject">
              {item.proposed.property} · {item.proposed.value}
            </span>
          )}
        </div>
        {(open || decided) &&
          (decided && item.decision ? (
            <StatusChip
              tone={item.decision.outcome === 'reject' ? 'neutral' : 'positive'}
            >
              {DECISION_TEXT[item.decision.outcome]}
            </StatusChip>
          ) : item.decision?.outcome === 'hold' ? (
            <StatusChip tone="neutral">Left open</StatusChip>
          ) : (
            <StatusChip tone="caution">Needs a decision</StatusChip>
          ))}
        {decided && <Button onClick={onDelete}>Delete</Button>}
      </div>
      {(open || decided) && (
        <details open={warn}>
          <summary>Why review?</summary>
          <ul className="memory-review__reasons">
            {item.reasons.map((reason) => (
              <li key={reason.rule}>{reason.plain}</li>
            ))}
          </ul>
        </details>
      )}
      {(open || decided) && (
        <div className="memory-review__compare">
          <Evidence label="New" claim={item.proposed} />
          {item.current && (
            <Evidence label="Already remembered" claim={item.current} />
          )}
        </div>
      )}
      {open && !decided && (
        <p id={retentionId} className="memory-review__note">
          If you choose “{rejectLabel}”, Station keeps the text in Decided. To
          remove it, choose Delete.
        </p>
      )}
      {open && !decided && (
        <ActionRow
          className="memory-review__choices"
          label="Decide"
          overflowLabel="More ways to decide"
          primary={
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => onDecide('accept')}
            >
              {item.current ? 'Use new' : 'Remember'}
            </Button>
          }
          secondary={
            <Button
              disabled={busy}
              aria-describedby={retentionId}
              onClick={() => onDecide('reject')}
            >
              {rejectLabel}
            </Button>
          }
          overflow={[
            {
              key: 'correct',
              label: 'Correct it',
              disabled: busy,
              onSelect: () => setCorrecting((value) => !value),
            },
            {
              key: 'hold',
              label: 'Not sure',
              disabled: busy,
              onSelect: () => onDecide('hold'),
            },
            {
              key: 'delete',
              label: 'Delete',
              disabled: busy,
              onSelect: onDelete,
            },
          ]}
        />
      )}
      {open && !decided && correcting && (
        <form
          className="memory-review__correct"
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim()) onDecide('correct', value.trim());
          }}
        >
          <label>
            What is right?
            <input
              className="editor-input"
              value={value}
              maxLength={2000}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <Button type="submit" disabled={busy || !value.trim()}>
            Save correction
          </Button>
        </form>
      )}
    </li>
  );
}

export function MemoryReview() {
  const scope = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery();
  const enabled = Boolean(
    previews.data?.some((item) => item.id === 'private-memory' && item.enabled),
  );
  if (!enabled || !scope?.isCurrent()) return null;
  return (
    <MemoryReviewAccess
      key={JSON.stringify([scope.apiBase, scope.authorityKey])}
      scope={scope}
    />
  );
}

type ReviewScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
type ReviewChoice = Pick<MemoryDecisionRequest, 'outcome' | 'correctedValue'>;

function refusedAccess(error: unknown): error is PrivateMemoryRequestError {
  return (
    error instanceof PrivateMemoryRequestError &&
    [401, 403, 404].includes(error.status)
  );
}

function MemoryReviewAccess({ scope }: { scope: ReviewScope }) {
  const cache = useQueryClient();
  const [blocked, setBlocked] = useState(false);
  // Evict even inactive searches after the editor unmounts, before Retry paints.
  useLayoutEffect(() => {
    if (!blocked) return;
    for (const resource of ['queue', 'recall'])
      cache.removeQueries({
        queryKey: ['memory', resource, scope.apiBase, scope.authorityKey],
      });
  }, [blocked, cache, scope.apiBase, scope.authorityKey]);
  if (blocked)
    return (
      <ErrorState
        variant="compact"
        title="Private memory is unavailable"
        action={<Button onClick={() => setBlocked(false)}>Retry</Button>}
      />
    );
  return (
    <MemoryReviewPanel
      scope={scope}
      onFailure={(error) => {
        if (refusedAccess(error)) setBlocked(true);
      }}
    />
  );
}

/** The card a decision is about leaves the list, so its place is gone. */
function announce(message: string, tone: 'success' | 'info' = 'success') {
  toastStore.show(message, undefined, 4000, undefined, undefined, tone);
}

function MemoryReviewPanel({
  scope,
  onFailure,
}: {
  scope: ReviewScope;
  onFailure: (error: unknown) => void;
}) {
  const cache = useQueryClient();
  const [skill, setSkill] = useState<MemoryQueueItem | null>(null);
  const [deleting, setDeleting] = useState<MemoryClaimView | null>(null);
  const [draft, setDraft] = useState<MemoryRecallEntry | null | undefined>(
    undefined,
  );
  const client = useMemo(
    () =>
      createPrivateMemoryClient({
        apiBase: scope.apiBase,
        requestScope: scope,
      }),
    [scope],
  );
  const scopeKey = [scope.apiBase, scope.authorityKey];
  const support = useApiQuery(
    ['memory', 'support', ...scopeKey],
    () => privateMemoryHostSupport(scope.apiBase),
    { retry: false },
  );
  const supported = support.data !== 'unsupported';
  const queue = useApiQuery(
    ['memory', 'queue', ...scopeKey],
    (signal) => {
      if (!scope.isCurrent()) throw new Error('unavailable');
      return client.queue(signal);
    },
    {
      enabled: supported && support.isSuccess,
      retry: false,
      gcTime: 0,
      staleTime: 0,
      cancelWhenInactive: true,
    },
  );
  const [search, setSearch] = useState('');
  const [submitted, setSubmitted] = useState<string | null>(null);
  const recall = useApiQuery(
    ['memory', 'recall', ...scopeKey, submitted],
    (signal) => {
      if (!scope.isCurrent() || submitted === null)
        throw new Error('unavailable');
      return client.recall(submitted, 25, signal);
    },
    {
      enabled: supported && support.isSuccess && submitted !== null,
      retry: false,
      gcTime: 0,
      staleTime: 0,
      cancelWhenInactive: true,
    },
  );
  const section = useRef<HTMLElement>(null);
  // The host may have recorded a decision even when its reply was lost.
  // Keep retries local to this owner and discard them on acknowledgement.
  const unconfirmed = useRef(
    new Map<string, ReviewChoice & { requestKey: string }>(),
  );
  const decide = useApiMutation(
    async ({ itemId, ...choice }: ReviewChoice & { itemId: string }) => {
      if (!scope.isCurrent()) throw new Error('unavailable');
      let request = unconfirmed.current.get(itemId);
      if (
        !request ||
        request.outcome !== choice.outcome ||
        request.correctedValue !== choice.correctedValue
      ) {
        request = { ...choice, requestKey: randomCorrelationId() };
        unconfirmed.current.set(itemId, request);
      }
      const result = await client.decide(itemId, request);
      if (unconfirmed.current.get(itemId) === request)
        unconfirmed.current.delete(itemId);
      return result;
    },
    {
      evictSettledVariables: true,
      onError: onFailure,
      onSuccess: (result) => {
        // "Not sure" already shows its own badge, so it needs no message.
        if (result.reviewerKind === 'agent') {
          announce(
            'Saved as a note. Decide this directly on your Station to change your memory.',
          );
        } else if (result.promoted) {
          announce(
            result.outcome === 'reject'
              ? 'Not remembered. You can delete the text in Decided.'
              : 'Saved.',
          );
        }
        // The decided card leaves the list, and its buttons with it.
        section.current?.focus();
      },
      invalidateKeys: [['memory']],
    },
  );

  // The first queue read returns 404 until the operator creates a memory.
  // A later 404 can mean access was revoked while viewing the same root.
  const missing =
    refusedAccess(queue.error) && queue.error.status === 404 && !queue.data;
  const refusal =
    !missing && refusedAccess(queue.error)
      ? queue.error
      : refusedAccess(recall.error)
        ? recall.error
        : null;
  useEffect(() => {
    if (refusal) onFailure(refusal);
  }, [refusal, onFailure]);
  if (refusal) return null;
  const pending = queue.data?.items.filter((item) => item.status === 'pending');
  const decidedItems = queue.data?.items.filter(
    (item) => item.status === 'decided',
  );
  const routines = decidedItems?.filter((item) => item.canDraftSkill) ?? [];
  return (
    <section
      ref={section}
      aria-label="Review memory"
      className="memory-review"
      tabIndex={-1}
    >
      <div className="memory-review__card-head">
        <h3>Your saved memories</h3>
        {supported && support.isSuccess && (
          <Button onClick={() => setDraft(null)}>Add memory</Button>
        )}
      </div>
      {skill && (
        <MemorySkillDraft
          item={skill}
          client={client}
          isCurrent={scope.isCurrent}
          onFailure={onFailure}
          onStale={(latest) => {
            setSkill(null);
            announce('This routine has changed.', 'info');
            cache.setQueryData(['memory', 'queue', ...scopeKey], latest);
          }}
          onClose={() => setSkill(null)}
        />
      )}
      {draft !== undefined && (
        <MemoryDraft
          client={client}
          entry={draft}
          onFailure={onFailure}
          onClose={() => setDraft(undefined)}
          onProposed={() => {
            setDraft(undefined);
            announce('Ready for review.');
          }}
        />
      )}
      {deleting && (
        <MemoryDelete
          client={client}
          claim={deleting}
          scopeKey={scopeKey}
          onClose={() => setDeleting(null)}
        />
      )}
      {support.data === 'unsupported' && (
        <Empty
          label="This Station can’t review memory yet"
          description="Update Station, then come back."
        />
      )}
      {supported && (
        <>
          {queue.isFetching && !queue.data && <SkeletonList count={2} />}
          {missing && <Empty label="Nothing saved yet" />}
          {queue.isError && !missing && (
            <ErrorState
              title="Couldn't load your memories"
              action={
                <Button onClick={() => void queue.refetch()}>Retry</Button>
              }
            />
          )}
          {queue.data && pending?.length === 0 && routines.length === 0 && (
            <Empty label="Nothing is waiting for you" />
          )}
          {pending && pending.length > 0 && (
            <ul className="memory-review__list">
              {pending.map((item) => (
                <QueueCard
                  key={item.itemId}
                  item={item}
                  busy={decide.isPending}
                  onOpen={() => {
                    void client.open(item.itemId).catch(onFailure);
                  }}
                  onDecide={(outcome, correctedValue) =>
                    decide.mutate({
                      itemId: item.itemId,
                      outcome,
                      ...(correctedValue ? { correctedValue } : {}),
                    })
                  }
                  onDelete={() => setDeleting(item.proposed)}
                />
              ))}
            </ul>
          )}
          {decide.isError && (
            <ErrorState
              variant="compact"
              title="Couldn’t confirm that decision"
              action={<Button onClick={() => decide.reset()}>Dismiss</Button>}
            />
          )}
          {queue.data && queue.data.recallableWithoutReview > 0 && (
            <p className="memory-review__count">
              {queue.data.recallableWithoutReview === 1
                ? '1 more memory didn’t need checking. Confirm it in search to add it to new chats.'
                : `${queue.data.recallableWithoutReview} more memories didn’t need checking. Confirm them in search to add them to new chats.`}
            </p>
          )}
          {routines.map((item) => (
            <div key={item.itemId} className="memory-review__card-head">
              <div className="memory-review__heading">
                <span className="memory-review__subject">Repeated routine</span>
                <div className="memory-review__routine">
                  {item.proposed.value}
                </div>
              </div>
              <Button onClick={() => setSkill(item)}>Draft skill</Button>
            </div>
          ))}
          {decidedItems && decidedItems.length > 0 && (
            <details className="memory-review__decided">
              <summary>Decided ({decidedItems.length})</summary>
              <ul className="memory-review__list">
                {decidedItems.map((item) => (
                  <QueueCard
                    key={item.itemId}
                    item={item}
                    busy
                    onOpen={() => undefined}
                    onDecide={() => undefined}
                    onDelete={() => setDeleting(item.proposed)}
                  />
                ))}
              </ul>
            </details>
          )}

          {queue.data && (
            <form
              className="filter-toolbar"
              onSubmit={(event) => {
                event.preventDefault();
                if (submitted === search.trim()) void recall.refetch();
                else setSubmitted(search.trim());
              }}
            >
              <Input
                type="search"
                aria-label="Search your memory"
                placeholder="Search your memory"
                value={search}
                maxLength={200}
                onChange={(event) => setSearch(event.target.value)}
              />
              <Button type="submit">Search</Button>
            </form>
          )}
          {recall.isFetching && <SkeletonList count={2} />}
          {recall.isError && (
            <ErrorState
              title="Couldn’t search memory"
              action={
                <Button onClick={() => void recall.refetch()}>Retry</Button>
              }
            />
          )}
          {recall.data && recall.data.entries.length === 0 && (
            <Empty label="Nothing matches that" />
          )}
          {recall.data && recall.data.entries.length > 0 && (
            <ul className="memory-review__list">
              {recall.data.entries.map((entry) => (
                <li key={entry.claimId} className="memory-review__card">
                  <div className="memory-review__card-head">
                    <ClaimLine claim={entry} />
                    <div className="memory-review__card-actions">
                      {entry.replacedBy.some(isReviewed) ? (
                        <StatusChip tone="neutral">Replaced</StatusChip>
                      ) : (
                        <StatusChip tone={LABEL[entry.review.label].tone}>
                          {LABEL[entry.review.label].text}
                        </StatusChip>
                      )}
                      {entry.canCorrect && (
                        <Button onClick={() => setDraft(entry)}>Correct</Button>
                      )}
                      <Button onClick={() => setDeleting(entry)}>Delete</Button>
                    </div>
                  </div>
                  {entry.source.excerpt !== entry.value && (
                    <blockquote>“{entry.source.excerpt}”</blockquote>
                  )}
                  <ClaimHistory entry={entry} />
                  {entry.review.label === 'unreviewed' &&
                    entry.review.routing === 'uncontested' &&
                    !entry.replacedBy.some(isReviewed) &&
                    !entry.conflictsWith.some(isReviewed) && (
                      <Button
                        disabled={decide.isPending}
                        onClick={() =>
                          decide.mutate({
                            itemId: entry.itemId,
                            outcome: 'accept',
                          })
                        }
                      >
                        Confirm
                      </Button>
                    )}
                </li>
              ))}
            </ul>
          )}
          {recall.data && recall.data.notes.length > 0 && (
            <p className="memory-review__count">
              {recall.data.notes.length === 1
                ? '1 more saved item matched but isn’t a memory, so it isn’t shown.'
                : `${recall.data.notes.length} more saved items matched but aren’t memories, so they aren’t shown.`}
            </p>
          )}
        </>
      )}
    </section>
  );
}
