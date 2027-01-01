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
import { Select } from '@kontourai/ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ErrorState, SkeletonList } from '../../components/state';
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
  weeklyReview,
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
  const [base, setBase] = useState(saved);
  const original = base.current ?? initialReview;
  const [suggestion] = useState(() =>
    message ? proposeReview(message, original) : null,
  );
  const [draft, setDraft] = useState(suggestion ?? original);
  const shareRequested = /\bshare only (?:my |the )?ranking and view\b/i.test(
    message ?? '',
  );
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
            <Button
              disabled={busy}
              onClick={review ? () => setReview(false) : close}
            >
              {review ? 'Back' : changed.length ? 'Cancel' : 'Done'}
            </Button>
            {review ? (
              <Button
                variant="primary"
                disabled={busy || conflict || !changed.length}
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
              {conflict && (
                <ErrorState
                  variant="compact"
                  title="Another device saved a change"
                  description="Compare your choices with the latest draft before saving."
                  action={
                    <Button disabled={busy} onClick={() => latest.mutate()}>
                      Compare latest
                    </Button>
                  }
                />
              )}
              {latest.error && (
                <ErrorState
                  variant="compact"
                  title="Latest draft unavailable"
                  description="Reconnect and try again."
                />
              )}
              {save.error && !conflict && (
                <ErrorState
                  variant="compact"
                  title="Save unconfirmed"
                  description="Reconnect and save again. Retrying the same choices keeps your previous draft."
                />
              )}
              <div aria-live="polite">
                <strong>
                  {changed.length
                    ? 'Changes'
                    : base.current
                      ? 'Saved choices'
                      : 'No saved draft'}
                </strong>
                <ul>
                  {(changed.length ? changed : fields).map((key) => (
                    <li key={key}>
                      {labels[key]} ·{' '}
                      {changed.length > 0 && `${valueLabel(original, key)} → `}
                      {valueLabel(draft, key)}
                    </li>
                  ))}
                </ul>
                {latest.isSuccess && (
                  <small>
                    Compared with the latest draft. Go back to adjust any
                    differences.
                  </small>
                )}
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
              {message && !confirmed && (
                <small>
                  {suggestion
                    ? 'Check the choices matched from your message. Other wording is ignored.'
                    : 'No clear match. Choose the changes below.'}{' '}
                  The draft keeps only these choices.
                </small>
              )}
              <div className="work-actions">
                <Button onClick={() => update(weeklyReview)}>
                  Copy weekly starter
                </Button>
                {base.previous && (
                  <Button
                    onClick={() => base.previous && update(base.previous)}
                  >
                    Restore previous draft
                  </Button>
                )}
                {changed.length > 0 && (
                  <Button onClick={() => update(original)}>
                    Reset changes
                  </Button>
                )}
              </div>
              <div className="review-draft__choices">
                {fields.map((key) => (
                  <label key={key} htmlFor={prefix + key}>
                    {labels[key]}
                    <Select
                      id={prefix + key}
                      value={draft[key]}
                      onChange={(e) =>
                        update({ ...draft, [key]: e.target.value })
                      }
                    >
                      {Object.entries(choices[key]).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </Select>
                    {changed.includes(key) && (
                      <small>Was · {valueLabel(original, key)}</small>
                    )}
                  </label>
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
            <small>Select and copy the sentence above.</small>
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
