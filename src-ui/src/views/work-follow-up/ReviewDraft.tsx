import type {
  SaveWorkReviewDraft,
  WorkReviewDraft,
  WorkReviewDraftState,
} from '@kontourai/station-contracts/work-review';
import {
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from '@kontourai/station-sdk';
import { getWorkReviewSelection } from '@kontourai/station-sdk/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { Dialog } from '../../components/Dialog';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ErrorState, LastingState, SkeletonList } from '../../components/state';
import { AttachedNotice } from '../../components/state/AttachedNotice';
import { OutcomeChip } from '../../components/WriteOutcome';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { copyToClipboard } from '../../lib/clipboard';
import { ReviewExample } from './ReviewExample';
import {
  choices,
  fields,
  initialReview,
  labels,
  proposeReview,
} from './review-proposal';
import './WorkFollowUp.css';

const loadReview = () => import('./WorkReview');

type Props = { message?: string; onClose: () => void };
type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

class AccessLost extends Error {}
class DraftConflict extends Error {}

async function requestDraft(
  scope: Scope,
  signal?: AbortSignal,
  edit?: SaveWorkReviewDraft,
) {
  if (!scope.isCurrent()) throw new AccessLost();
  const url = `${scope.apiBase}/api/pull-request-feedback/work-map/review-draft`;
  const response = edit
    ? await mutateJson(url, 'POST', { requestScope: scope }, edit)
    : await getJson(url, { requestScope: scope, signal });
  if ([401, 403, 404].includes(response.status)) throw new AccessLost();
  if (response.status === 409) throw new DraftConflict();
  const data = await readEnvelopeOrThrow<WorkReviewDraftState>(response);
  if (!scope.isCurrent()) throw new AccessLost();
  if (!data) throw Error('Draft unavailable.');
  return data;
}

export default function ReviewDraft({ message, onClose }: Props) {
  const scope = useHostRequestAuthorityScope();
  const [owner] = useState(scope);
  const enabled = useSurfaceVisibilityFlags().has('work-follow-up');
  const id = useId();
  const active =
    enabled &&
    owner?.isCurrent() &&
    scope &&
    owner.authorityKey === scope.authorityKey &&
    owner.apiBase === scope.apiBase;
  const query = useQuery({
    queryKey: ['review-draft', owner?.apiBase, owner?.authorityKey, id],
    queryFn: ({ signal }) => {
      if (!owner) throw new AccessLost();
      return requestDraft(owner, signal);
    },
    enabled: !!active,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    networkMode: 'always',
  });
  const [denied, setDenied] = useState(false);
  if (!owner || !active || denied || query.error instanceof AccessLost)
    return (
      <Dialog
        title="Review unavailable"
        onClose={onClose}
        closeLabel="Close review"
      >
        Check that Work map is on and you own this personal Station. Older
        versions may need an update.
      </Dialog>
    );
  if (!query.data || query.error)
    return (
      <Dialog title="Draft review" onClose={onClose} closeLabel="Close review">
        {query.error ? (
          <ErrorState
            title="Couldn’t open draft"
            action={<Button onClick={() => void query.refetch()}>Retry</Button>}
          />
        ) : (
          <SkeletonList count={3} label="Loading draft" />
        )}
      </Dialog>
    );
  return (
    <EditReview
      message={message}
      scope={owner}
      saved={query.data}
      onClose={onClose}
      onDenied={() => setDenied(true)}
    />
  );
}

function valueLabel<K extends keyof WorkReviewDraft>(
  draft: WorkReviewDraft,
  key: K,
) {
  const options: Record<string, string> = choices[key];
  return options[draft[key]];
}

// The phone sheet may be scrolled to the last choice when the preview replaces it.
function focusChanges(heading: HTMLHeadingElement | null) {
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView?.({ block: 'nearest' });
}

function EditReview({
  message,
  onClose,
  scope,
  saved,
  onDenied,
}: Props & {
  scope: Scope;
  saved: WorkReviewDraftState;
  onDenied: () => void;
}) {
  const prefix = useId();
  const noticeId = useId();
  const [base, setBase] = useState(saved);
  const original = base.current ?? initialReview;
  const [suggestion] = useState(() =>
    message ? proposeReview(message, original) : null,
  );
  const [draft, setDraft] = useState(suggestion ?? original);
  const shareRequested = /\bshare only (?:my |the )?ranking and view\b/i.test(
    message ?? '',
  );
  const selection = useQuery({
    queryKey: ['draft-suggestion', scope.apiBase, scope.authorityKey, prefix],
    queryFn: ({ signal }) => getWorkReviewSelection(scope, signal),
    enabled: false,
    gcTime: 0,
    retry: false,
    networkMode: 'always',
  });
  const offer =
    selection.isSuccess && !selection.isFetching ? selection.data : null;
  const notice = selection.isFetching
    ? null
    : selection.isError
      ? {
          tone: 'warning' as const,
          text: 'Suggestion unavailable. Choose a ranking or try again.',
        }
      : selection.isSuccess && !offer
        ? {
            tone: 'info' as const,
            text: 'No suggested ranking. Choose your own below.',
          }
        : null;
  const [review, setReview] = useState(shareRequested);
  const [live, setLive] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const changed = fields.filter((key) => draft[key] !== original[key]);
  const save = useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: (edit: SaveWorkReviewDraft) =>
      requestDraft(scope, undefined, edit),
    onSuccess: (next) => {
      setBase(next);
      setDraft(next.current ?? initialReview);
      setConfirmed(true);
      setReview(false);
    },
    onError: (error) => {
      if (error instanceof AccessLost) onDenied();
    },
  });
  const latest = useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: () => requestDraft(scope),
    onSuccess: (next) => {
      // Preserve unrelated edits from the other device. Show overlapping
      // choices against its saved values before allowing another write.
      const combined = { ...(next.current ?? initialReview) };
      for (const key of changed) Object.assign(combined, { [key]: draft[key] });
      setDraft(combined);
      setBase(next);
      setReview(true);
      save.reset();
    },
    onError: (error) => {
      if (error instanceof AccessLost) onDenied();
    },
  });
  const busy = save.isPending || latest.isPending;
  const { guard, DiscardModal } = useUnsavedGuard(
    changed.length > 0,
    () => !busy,
  );
  const close = () => {
    if (!busy) guard(onClose);
  };
  const update = (next: WorkReviewDraft) => {
    setDraft(next);
    setConfirmed(false);
  };
  const conflict = save.error instanceof DraftConflict;
  const customer = draft.order === 'customer-impact';
  const order =
    draft.order === 'oldest-first' || draft.order === 'downstream-impact'
      ? draft.order
      : null;
  if (live && order)
    return (
      <Dialog
        title="Review blocked Tasks"
        size="lg"
        closeLabel="Close review"
        onClose={close}
        footer={<Button onClick={() => setLive(false)}>Back to draft</Button>}
      >
        <LazyBoundary
          load={loadReview}
          componentProps={{
            policy: { order, packageDigest: '' },
            presentation: draft.presentation,
            onNavigate: close,
          }}
          pending={<SkeletonList count={2} label="Loading Projects" />}
        />
      </Dialog>
    );
  return (
    <>
      <Dialog
        title={review ? 'Review preview' : 'Draft review'}
        subtitle={
          confirmed ? 'Saved privately · Inactive' : 'Private · Inactive'
        }
        closeLabel="Close review"
        onClose={close}
        dismissible={!busy}
        footer={
          <>
            {review && save.error && (
              <OutcomeChip
                lead
                tone="caution"
                chip={
                  conflict
                    ? latest.error
                      ? 'Latest draft unavailable'
                      : 'Another device saved a change'
                    : 'Save unconfirmed'
                }
                hover={
                  conflict
                    ? 'Compare with the latest draft before saving.'
                    : 'Reconnect and save again. Retrying the same choices keeps your previous draft.'
                }
              />
            )}
            <Button
              disabled={busy}
              onClick={review ? () => setReview(false) : close}
            >
              {review ? 'Back' : changed.length ? 'Cancel' : 'Done'}
            </Button>
            {review && conflict ? (
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => latest.mutate()}
              >
                {latest.isPending ? 'Comparing…' : 'Compare latest'}
              </Button>
            ) : review ? (
              <Button
                variant="primary"
                disabled={busy || !changed.length}
                onClick={() =>
                  save.mutate({ expectedRevision: base.revision, draft })
                }
              >
                {save.isPending ? 'Saving…' : 'Save inactive'}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={!changed.length && !base.current}
                onClick={() => setReview(true)}
              >
                {changed.length ? 'Review changes' : 'Preview draft'}
              </Button>
            )}
          </>
        }
      >
        <div className="work-editor review-draft">
          {review ? (
            <>
              <div aria-live="polite">
                <h3 key={base.revision} ref={focusChanges} tabIndex={-1}>
                  {latest.isSuccess && 'Compared with latest · '}
                  {changed.length
                    ? 'Changes'
                    : base.current
                      ? 'Saved choices'
                      : 'No saved draft'}
                </h3>
                <ul>
                  {(changed.length ? changed : fields).map((key) => (
                    <li key={key}>
                      {labels[key]} ·{' '}
                      {changed.length > 0 && `${valueLabel(original, key)} → `}
                      {valueLabel(draft, key)}
                    </li>
                  ))}
                </ul>
              </div>
              <ReviewExample draft={draft} />
              <section>
                <strong>
                  {valueLabel(draft, 'trigger')} ·{' '}
                  {valueLabel(draft, 'destination')}
                </strong>
                <p>
                  Saving starts no work, sets no schedule and grants no access.
                  Follow-up needs your approval.
                </p>
                <p>
                  No model calls or spending. If a model is unavailable, you can
                  still edit and preview.
                </p>
                {draft.destination === 'plan' && (
                  <p>
                    Project plan needs a Project and the built-in plan pane.
                  </p>
                )}
                {(draft.coordinator !== 'none' ||
                  draft.reviewer !== 'none') && (
                  <p>
                    Install the suggested Skills and choose local agents
                    separately. Availability is unchecked.
                  </p>
                )}
                <small>
                  No extra code runs. No Project, account, tool or delivery
                  setting is attached.
                </small>
              </section>
              <RankingAndView draft={draft} expanded={shareRequested} />
              {order && base.current && !changed.length && (
                <section className="work-note">
                  <Button onClick={() => setLive(true)}>
                    Try on live Tasks…
                  </Button>
                  <small>
                    Choose a Project next. Only ranking and presentation carry
                    over.
                  </small>
                </section>
              )}
            </>
          ) : (
            <>
              {message && (
                <LastingState>
                  <small>
                    {suggestion
                      ? 'Station matched a few phrases from your message and ignored other wording.'
                      : 'No clear match. Choose the changes below.'}{' '}
                    Only the choices are saved.
                  </small>
                </LastingState>
              )}
              <ActionRow
                primaryFirst
                primary={
                  <AttachedNotice notice={notice} id={noticeId}>
                    <Button
                      aria-describedby={notice ? noticeId : undefined}
                      disabled={selection.isFetching}
                      onClick={() => void selection.refetch()}
                    >
                      {selection.isFetching ? 'Checking…' : 'Check suggestion'}
                    </Button>
                  </AttachedNotice>
                }
                secondary={
                  base.previous && (
                    <Button
                      onClick={() => base.previous && update(base.previous)}
                    >
                      Restore previous draft
                    </Button>
                  )
                }
                overflowLabel="More draft actions"
                overflow={
                  changed.length
                    ? [
                        {
                          key: 'reset',
                          label: 'Reset changes',
                          onSelect: () => update(original),
                        },
                      ]
                    : []
                }
              />
              {offer ? (
                <section className="work-note">
                  <strong>{offer.question}</strong>
                  <small>
                    {offer.author} · {offer.name} · {offer.version}
                  </small>
                  <p>{choices.order[offer.order]}</p>
                  <Button
                    disabled={draft.order === offer.order}
                    onClick={() => update({ ...draft, order: offer.order })}
                  >
                    Copy ranking
                  </Button>
                </section>
              ) : null}
              <div className="review-draft__choices">
                {fields.map((key) => (
                  <div key={key} className="work-note">
                    <label htmlFor={prefix + key}>{labels[key]}</label>
                    <ChoiceMenu
                      fieldId={prefix + key}
                      label={labels[key]}
                      value={draft[key]}
                      options={Object.entries(choices[key]).map(
                        ([id, label]) => ({ id, label }),
                      )}
                      onChange={(value) => update({ ...draft, [key]: value })}
                    />
                    {changed.includes(key) && (
                      <small>Was · {valueLabel(original, key)}</small>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
          {customer && (
            <p>
              How should we identify customer impact? Waiting chats alone leave
              impact unknown.
            </p>
          )}
          {draft.scope !== 'all' && (
            <p>
              Tasks lack a verified{' '}
              {draft.scope === 'releases' ? 'release' : 'internal tooling'}{' '}
              label, so this filter can’t run. Unknowns stay visible.
            </p>
          )}
        </div>
      </Dialog>
      <DiscardModal />
    </>
  );
}

function RankingAndView({
  draft,
  expanded,
}: {
  draft: WorkReviewDraft;
  expanded: boolean;
}) {
  const [copied, setCopied] = useState<boolean>();
  const sentence =
    draft.order === 'oldest-first' || draft.order === 'downstream-impact'
      ? `${valueLabel(draft, 'order')}. Show results in ${draft.destination === 'chat' ? 'chat' : 'the Project plan'}.`
      : null;
  return (
    <details open={expanded}>
      <summary>Ranking and view</summary>
      {sentence ? (
        <>
          <p>{sentence}</p>
          <Button
            onClick={async () => setCopied(await copyToClipboard(sentence))}
          >
            {copied ? 'Copied' : 'Copy ranking and view'}
          </Button>
          {copied === false && (
            <OutcomeChip
              tone="caution"
              chip="Select and copy the sentence above"
            />
          )}
        </>
      ) : (
        <p>Choose a supported ranking to copy a rule and view.</p>
      )}
      <small>
        Presentation, filters and timing stay local. Saving sends nothing.
      </small>
    </details>
  );
}
