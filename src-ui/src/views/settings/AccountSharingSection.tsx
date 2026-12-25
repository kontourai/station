import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type {
  AccountSharingChoice,
  AccountSharingOriginOption,
  AccountSharingSettingView,
} from '@kontourai/station-contracts/local-accounts';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  applyAccountSharingSetting,
  getAccountSharingSetting,
} from '@kontourai/station-sdk/local-accounts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ExternalLinkGlyph } from '../../components/icons/Glyph';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { Tag } from '../../components/Tag';
import { Toggle } from '../../components/Toggle';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { isLoopbackOrigin } from '../../lib/accountSharingOrigin';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import {
  accountSharingConsentReviewMode,
  prepareAccountSharingConsentReview,
  type ReviewNotDecided,
} from '../../platform/native/accountSharingConsent';
import { userFacingErrorMessage } from '../../utils/errorText';
import { settingsRow } from './settings-catalog';

/** How often to look again while the Station restarts into a change. */
const RESTART_POLL_MS = 1_500;

const RECONCILE_MAX_MS = 60_000;

const SOURCE_LABEL: Record<
  AccountSharingOriginOption['sources'][number],
  string
> = {
  'tailscale-serve': 'Tailscale Serve',
  'allowed-origin': 'Allowed origin',
  'bound-host': 'Station address',
  get 'station-loopback'() {
    return currentDeviceNoun().stationComputerStart;
  },
};
const UNAVAILABLE_LABEL: Record<
  NonNullable<AccountSharingOriginOption['unavailable']>,
  string
> = {
  'requires-https': 'Needs HTTPS',
  'not-a-browser-origin': 'Not in ALLOWED_ORIGINS',
};

/** The Station-wide Feature Preview that offers this section. */
export const ACCOUNT_SHARING_PREVIEW_ID = 'project-sharing-setting';
const sharingRow = settingsRow('project-sharing');

/**
 * #4305: Settings → Advanced → System → Project sharing with local accounts. Operator
 * only; applying restarts the Station through its process supervisor. Shown
 * only while its Feature Preview is on; the server refuses otherwise too.
 */
export function AccountSharingSection() {
  const authority = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery();
  const offered = previews.data?.some(
    (preview) => preview.id === ACCOUNT_SHARING_PREVIEW_ID && preview.enabled,
  );
  return authority && offered ? (
    <div {...sharingRow} tabIndex={-1}>
      <SharingControls
        key={`${authority.apiBase}:${authority.authorityKey}`}
        authority={authority}
      />
    </div>
  ) : null;
}

function activeChoice(view: AccountSharingSettingView): AccountSharingChoice {
  return view.active.localAccounts && view.active.publicOrigin
    ? { enabled: true, publicOrigin: view.active.publicOrigin }
    : { enabled: false };
}
function sameChoice(a: AccountSharingChoice, b: AccountSharingChoice) {
  return a.enabled
    ? b.enabled && a.publicOrigin === b.publicOrigin
    : !b.enabled;
}

// The new generation can serve Settings before it commits its startup
// choice. A matching staged choice needs a recheck, not another restart.
function isCommitting(view?: AccountSharingSettingView) {
  return (
    !!view?.pending?.ready &&
    sameChoice(view.pending.choice, activeChoice(view))
  );
}

/**
 * When Station's last reported outcome was recorded: null when it has none,
 * undefined when this page could not read it.
 */
function lastOutcomeAt(view?: AccountSharingSettingView) {
  if (!view || view.storedUnreadable) return undefined;
  return view.lastApply?.at ?? null;
}

interface SharingError {
  title: string;
  description?: string;
}

const CONFIRMATION_EXPIRED: SharingError = {
  title: 'Confirmation expired',
  description: 'Review the change again.',
};

function reviewNotDecidedError(
  refusal: ReviewNotDecided,
  apiBase: string,
  reviewUrl: string,
): SharingError {
  switch (refusal.code) {
    case 'consent_review_unreachable':
      return {
        title: refusal.message,
        description: 'Check that Station is running, then try again.',
      };
    case 'transport_refused':
      return {
        title: 'Could not reach Station',
        description: 'Check that Station is running, then try again.',
      };
    case 'consent_broker_refused':
      return { title: refusal.message };
    case 'consent_review_in_progress':
      return {
        title: 'Another approval is open',
        description: 'Finish it, then review the change again.',
      };
    case 'unsupported':
      return {
        title: 'This app cannot show the review',
        description: 'Update it, then review the change again.',
      };
    case 'requester_session_missing':
      break;
    default:
      return {
        title: 'Reconnect this app to Station',
        description: 'Then review the change again.',
      };
  }
  // The app holds a review session only for the host it is connected to.
  const review = new URL(reviewUrl);
  return review.hostname !== new URL(apiBase).hostname &&
    !isLoopbackOrigin(review.origin)
    ? {
        title: `Connect to this Station at ${review.hostname}`,
        description: 'Then review the change again.',
      }
    : {
        title: 'This review is no longer available',
        description: 'Review the change again.',
      };
}

function SharingControls({
  authority,
}: {
  authority: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  useDecisionSurface('account-sharing');
  const client = useQueryClient();
  const nameId = useId();
  const key = [
    'operator-account-sharing',
    authority.apiBase,
    authority.authorityKey,
  ];
  const [restarting, setRestarting] = useState<{
    choice: AccountSharingChoice;
    /** `lastOutcomeAt` before this change could be approved. */
    previousApplyAt: string | null | undefined;
    until: number;
    replyLost?: boolean;
  }>();
  const [confirmation, setConfirmation] = useState<{
    id: string;
    reviewUrl: string;
    expiresAt: number;
    opened?: boolean;
    previousApplyAt: string | null | undefined;
    choice: AccountSharingChoice;
  }>();
  const [reviewing, setReviewing] = useState(false);
  const [commitDelayed, setCommitDelayed] = useState(false);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      getAccountSharingSetting(authority.apiBase, {
        requestScope: authority,
        signal,
      }),
    retry: restarting ? 3 : false,
    // Station may run on this computer. A read that waited for the browser to
    // report a network would hold up the review without saying why.
    networkMode: 'always',
    // That mode turns this off, and a read that failed offline must recover.
    refetchOnReconnect: true,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: ({ state }) =>
      restarting || confirmation || (!commitDelayed && isCommitting(state.data))
        ? RESTART_POLL_MS
        : false,
  });
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: async (choice: AccountSharingChoice) => {
      const result = await applyAccountSharingSetting(
        authority.apiBase,
        choice,
        { requestScope: authority },
      );
      if (!result.changed || !('confirmation' in result)) return { result };
      // Station refuses an approval once its record has changed. An outcome it
      // reports after this read is this confirmation's, or has ended it.
      const { isSuccess, data } = await query.refetch();
      return {
        result,
        previousApplyAt: isSuccess ? lastOutcomeAt(data) : undefined,
      };
    },
  });
  const [draft, setDraft] = useState<AccountSharingChoice>();
  const [error, setError] = useState<SharingError>();
  const [uncertain, setUncertain] = useState(false);

  const [needsRecheck, setNeedsRecheck] = useState(false);
  const view = query.data;
  const committing = isCommitting(view);
  useEffect(() => {
    if (!committing) {
      setCommitDelayed(false);
      return;
    }
    const timeout = window.setTimeout(() => setCommitDelayed(true), 30_000);
    return () => window.clearTimeout(timeout);
  }, [committing]);
  const observedActiveChoice = useRef<AccountSharingChoice | undefined>(
    undefined,
  );
  useEffect(() => {
    if (!view) return;
    const active = activeChoice(view);
    const previous = observedActiveChoice.current;
    observedActiveChoice.current = active;
    if (previous && !sameChoice(previous, active)) {
      setDraft((current) =>
        current && sameChoice(current, active) ? undefined : current,
      );
      setError(undefined);
      void client.invalidateQueries({
        queryKey: [
          'operator-accounts',
          authority.apiBase,
          authority.authorityKey,
        ],
        exact: true,
      });
    }
  }, [view, client, authority.apiBase, authority.authorityKey]);
  useEffect(() => {
    if (!confirmation) return;
    if (view && sameChoice(activeChoice(view), confirmation.choice)) {
      setConfirmation(undefined);
      setDraft(undefined);
      setError(undefined);
      return;
    }
    const timer = window.setTimeout(
      () => {
        setConfirmation(undefined);
        setDraft(confirmation.choice);
        if (confirmation.opened) {
          setRestarting({
            choice: confirmation.choice,
            previousApplyAt: confirmation.previousApplyAt,
            until: Date.now() + RECONCILE_MAX_MS,
            replyLost: true,
          });
        } else {
          setError(CONFIRMATION_EXPIRED);
        }
      },
      Math.max(0, confirmation.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [confirmation, view]);

  useEffect(() => {
    if (!restarting) return;
    if (query.isSuccess && view) {
      if (sameChoice(activeChoice(view), restarting.choice)) {
        setRestarting(undefined);
        setDraft(undefined);
        setError(undefined);
        return;
      }
      // Compare Station's own times: this device's clock may differ. A change
      // that is still pending has no outcome, whatever the last one was.
      if (
        !view.pending &&
        view.lastApply &&
        restarting.previousApplyAt !== undefined &&
        view.lastApply.at !== restarting.previousApplyAt &&
        sameChoice(view.lastApply.choice, restarting.choice) &&
        view.lastApply.outcome !== 'applied'
      ) {
        setRestarting(undefined);
        setDraft(restarting.choice);
        return;
      }
    }
    const timer = window.setTimeout(
      () => {
        setRestarting(undefined);
        setDraft(restarting.choice);
        setNeedsRecheck(true);
        setError({
          title: 'The change was not confirmed',
          description: 'Check Station before trying again.',
        });
      },
      Math.max(0, restarting.until - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [restarting, view, query.isSuccess]);

  async function apply() {
    if (!draft) return;
    if (!needsRecheck) setError(undefined);
    let previousApplyAt = lastOutcomeAt(view);
    try {
      if (needsRecheck) {
        const checked = await query.refetch();
        if (!checked.isSuccess) return;
        previousApplyAt = lastOutcomeAt(checked.data);
        const applied = sameChoice(activeChoice(checked.data), draft);
        if (!applied && checked.data.pending?.ready) return;
        setNeedsRecheck(false);
        setError(undefined);
        if (applied) {
          setDraft(undefined);
          return;
        }
      }
      const { result, ...created } = await mutation.mutateAsync(draft);
      if (result.changed && 'confirmation' in result) {
        setConfirmation({
          previousApplyAt: created.previousApplyAt,
          id: result.confirmation.id,
          reviewUrl: result.confirmation.reviewUrl,
          expiresAt: result.confirmation.expiresAt,
          choice: draft,
        });
      } else {
        setUncertain(result.changed && result.durabilityUncertain === true);
        if (result.changed)
          setRestarting({
            choice: draft,
            previousApplyAt,
            until: Date.now() + RECONCILE_MAX_MS,
          });
      }
      setDraft(undefined);
      await client.invalidateQueries({ queryKey: key });
    } catch (cause) {
      if (
        cause instanceof StationHttpError &&
        cause.code === 'consent_unavailable'
      ) {
        setError({
          title: 'Station could not open the review',
          description:
            'Nothing changed. Try again in a minute, or restart Station if this continues.',
        });
        return;
      }
      if (
        cause instanceof StationHttpError &&
        cause.status >= 400 &&
        cause.status < 500
      ) {
        setError({ title: userFacingErrorMessage(cause) });
        return;
      }
      setRestarting({
        choice: draft,
        previousApplyAt,
        until: Date.now() + RECONCILE_MAX_MS,
        replyLost: true,
      });
      await client.invalidateQueries({ queryKey: key });
    } finally {
      mutation.reset();
    }
  }

  async function recheck() {
    const shown = error;
    const { isSuccess, data } = await query.refetch();
    // An armed change can still take effect, so its warning stays.
    if (!isSuccess || (needsRecheck && data.pending?.ready)) return;
    setNeedsRecheck(false);
    setError((current) => (current === shown ? undefined : current));
  }

  async function reviewConfirmation() {
    if (!confirmation || reviewing) return;
    const surface = prepareAccountSharingConsentReview();
    if (!surface) {
      setError({ title: 'Allow pop-ups to open the confirmation page' });
      return;
    }
    setError(undefined);
    setReviewing(true);
    setConfirmation({ ...confirmation, opened: true });
    try {
      const status = await surface.show(
        confirmation.id,
        confirmation.reviewUrl,
      );
      if (typeof status === 'object') {
        setConfirmation(undefined);
        setRestarting(undefined);
        const active = observedActiveChoice.current;
        if (!active || !sameChoice(active, confirmation.choice)) {
          setDraft(confirmation.choice);
          setError(
            reviewNotDecidedError(
              status,
              authority.apiBase,
              confirmation.reviewUrl,
            ),
          );
        }
        await client.invalidateQueries({ queryKey: key });
      } else if (status !== undefined) {
        setConfirmation(undefined);
        if (status === 'approved') {
          setRestarting({
            choice: confirmation.choice,
            previousApplyAt: confirmation.previousApplyAt,
            until: Date.now() + RECONCILE_MAX_MS,
          });
        } else {
          setRestarting(undefined);
          if (status === 'expired') {
            setDraft(confirmation.choice);
            setError(CONFIRMATION_EXPIRED);
          } else {
            setError(undefined);
          }
        }
        await client.invalidateQueries({ queryKey: key });
      }
    } catch {
      surface.close();
      setDraft(confirmation.choice);
      setConfirmation(undefined);
      setRestarting({
        choice: confirmation.choice,
        previousApplyAt: confirmation.previousApplyAt,
        until: Date.now() + RECONCILE_MAX_MS,
        replyLost: true,
      });
      await client.invalidateQueries({ queryKey: key });
    } finally {
      setReviewing(false);
    }
  }

  const title = sharingRow.title;
  if (query.isPending)
    return <SkeletonBlock label="Loading sign-in setup" count={2} />;
  // Keep the draft and its reason on screen while Station cannot be reached.
  // A gateway answers 5xx for a stopped Station; 401, 403 and 404 are answers.
  const unreachable =
    query.isError &&
    !(query.error instanceof StationHttpError && query.error.status < 500);
  const working = !!(error || draft || confirmation || mutation.isPending);
  if (query.isError && !restarting && !(view && working && unreachable)) {
    const status =
      query.error instanceof StationHttpError ? query.error.status : undefined;
    const code =
      query.error instanceof StationHttpError ? query.error.code : undefined;
    return status === 403 ? (
      <p className="settings__field-hint" role="status">
        Only the Station operator can change this. Open Settings on the Station
        host.
      </p>
    ) : code === 'feature_preview_disabled' ? (
      <p className="settings__field-hint" role="status">
        Turn on Project sharing setting in Advanced → Feature previews.
      </p>
    ) : status === 404 ? (
      <p className="settings__field-hint" role="status">
        This Station cannot change this from Settings. Update Station to use it.
      </p>
    ) : (
      <ErrorState
        title="Project sharing unavailable"
        description={userFacingErrorMessage(query.error)}
        action={<Button onClick={() => void query.refetch()}>Retry</Button>}
      />
    );
  }
  if (!view)
    return (
      <p className="settings__field-hint" role="status">
        Station is restarting…
      </p>
    );

  const locked = view.source === 'deployment';
  const active = activeChoice(view);
  const choice = confirmation?.choice ?? restarting?.choice ?? draft ?? active;
  const busy =
    !!confirmation ||
    !!restarting ||
    committing ||
    reviewing ||
    mutation.isPending;
  const selectable = view.origins.filter((option) => !option.unavailable);
  // Turning it on again preselects the last stored address, if still offered.
  const storedOrigin = view.stored?.enabled
    ? view.stored.publicOrigin
    : undefined;
  const defaultOrigin =
    selectable.find((option) => option.origin === storedOrigin)?.origin ??
    selectable.find(
      (option) =>
        !isLoopbackOrigin(option.origin) &&
        new URL(option.origin).protocol === 'https:',
    )?.origin ??
    selectable[0]?.origin ??
    '';
  const changed = !sameChoice(choice, active);
  const canRestart = view.restart === 'supervised';
  const statusBadge = committing ? (
    commitDelayed ? (
      <StatusChip tone="caution">Unconfirmed</StatusChip>
    ) : (
      <StatusChip tone="active" running>
        Saving
      </StatusChip>
    )
  ) : confirmation ? (
    <StatusChip tone="caution">Awaiting review</StatusChip>
  ) : restarting ? (
    <StatusChip tone="active" running>
      {restarting.replyLost ? 'Checking' : 'Restarting'}
    </StatusChip>
  ) : changed ? (
    <StatusChip tone="caution">Unsaved</StatusChip>
  ) : (
    <StatusChip tone={view.active.localAccounts ? 'positive' : 'neutral'}>
      {view.active.localAccounts
        ? 'On'
        : view.active.externalProvider
          ? 'Provider'
          : 'Off'}
    </StatusChip>
  );

  return (
    <div className="content-stack account-sharing">
      {locked ? (
        <div className="account-sharing__locked">
          <Tag>Set by the deployment</Tag>
          {view.active.publicOrigin && (
            <span className="account-sharing__origin-value">
              {view.active.publicOrigin}
            </span>
          )}
          <details>
            <summary>Configuration</summary>
            <p className="settings__field-hint">
              Restart Station after changing {view.lockedBy.join(', ')}.
            </p>
          </details>
        </div>
      ) : (
        <>
          <PageRow
            title={title}
            description="Invite people by link. No email needed."
            status={statusBadge}
            control={
              <Toggle
                checked={choice.enabled}
                disabled={busy}
                label={title}
                onChange={(enabled) =>
                  setDraft(
                    enabled
                      ? { enabled: true, publicOrigin: defaultOrigin }
                      : { enabled: false },
                  )
                }
              />
            }
          />
          {choice.enabled && (
            <fieldset className="account-sharing__origins" disabled={busy}>
              <legend>Sign-in address</legend>
              {view.origins.map((option) => (
                <label
                  key={option.origin}
                  className={`account-sharing__origin${option.unavailable ? ' account-sharing__origin--unavailable' : ''}`}
                >
                  <input
                    type="radio"
                    name={`${nameId}-origin`}
                    disabled={option.unavailable !== undefined}
                    checked={choice.publicOrigin === option.origin}
                    onChange={() =>
                      setDraft({ enabled: true, publicOrigin: option.origin })
                    }
                  />
                  <span>
                    <span className="account-sharing__origin-value">
                      {option.origin}
                    </span>
                    <span className="settings__field-hint">
                      {isLoopbackOrigin(option.origin)
                        ? `Only people ${currentDeviceNoun().onStationComputer} can use this address.`
                        : option.sources
                            .map((source) => SOURCE_LABEL[source])
                            .join(' · ')}
                      {option.unavailable &&
                        ` · ${UNAVAILABLE_LABEL[option.unavailable]}`}
                    </span>
                  </span>
                </label>
              ))}
              {selectable.length === 0 && (
                <p className="settings__field-hint" role="status">
                  No usable address. Add an HTTPS origin to ALLOWED_ORIGINS.
                </p>
              )}
            </fieldset>
          )}
          {restarting ? (
            <p className="settings__field-hint" role="status">
              {restarting.replyLost
                ? 'Checking whether Station applied this change…'
                : 'Waiting for Station to finish applying this change…'}
            </p>
          ) : null}
          {!restarting && !confirmation && changed && (
            <ActionRow
              className="account-sharing__actions"
              overflowLabel="Sign-in setup actions"
              secondary={
                <Button
                  disabled={mutation.isPending}
                  onClick={() => {
                    setDraft(undefined);
                    if (needsRecheck) void recheck();
                    else setError(undefined);
                  }}
                >
                  Cancel
                </Button>
              }
              primary={
                <Button
                  variant="primary"
                  disabled={
                    !canRestart ||
                    query.isFetching ||
                    reviewing ||
                    view.pending?.ready === true ||
                    mutation.isPending ||
                    (choice.enabled &&
                      !selectable.some(
                        ({ origin }) => origin === choice.publicOrigin,
                      ))
                  }
                  onClick={() => void apply()}
                >
                  Review change
                </Button>
              }
            />
          )}
          {!canRestart && (
            <p className="settings__field-hint" role="status">
              Station can apply this only when its process supervisor runs it.
            </p>
          )}
        </>
      )}
      {view.lastApply && view.lastApply.outcome !== 'applied' && (
        <p className="settings__field-hint" role="status">
          {view.lastApply.outcome === 'rolled-back'
            ? 'The last change was rolled back.'
            : 'The last change was not applied.'}{' '}
          {view.lastApply.reason}
        </p>
      )}
      {committing && commitDelayed && (
        <ErrorState
          title="Save unconfirmed"
          description="The change is active, but Station could not confirm it will survive a restart."
          action={
            <Button
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Check again
            </Button>
          }
        />
      )}
      {view.pending && !committing && !restarting && !confirmation && (
        <p className="settings__field-hint" role="status">
          {view.pending.ready
            ? 'A change is still pending. Check Station before trying again.'
            : 'A previous change is still pending. Apply again to finish it.'}
        </p>
      )}
      {confirmation && (
        <ActionRow
          className="account-sharing__actions"
          overflowLabel="Sign-in setup actions"
          primary={
            accountSharingConsentReviewMode() === 'native' ? (
              <Button
                disabled={reviewing}
                onClick={() => void reviewConfirmation()}
              >
                Review in the app dialog
              </Button>
            ) : (
              <a
                className="account-sharing__review"
                href={confirmation.reviewUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-description="Confirm the restart in a new tab."
                onClick={(event) => {
                  event.preventDefault();
                  void reviewConfirmation();
                }}
              >
                Open review <ExternalLinkGlyph />
              </a>
            )
          }
        />
      )}
      {uncertain && (
        <p className="settings__field-hint" role="status">
          The change was published, but its durability could not be confirmed.
          Check the setting after restart.
        </p>
      )}
      {view.startupFailure && (
        <p className="settings__field-hint" role="status">
          {view.startupFailure}
        </p>
      )}
      {!restarting && (unreachable || (needsRecheck && error)) ? (
        <ErrorState
          variant="compact"
          {...(error ?? {
            title: 'Could not reach Station',
            description: 'Check that Station is running, then try again.',
          })}
          retrying={query.isFetching}
          onRetry={() => void recheck()}
        />
      ) : (
        error && <ErrorState variant="compact" {...error} />
      )}
    </div>
  );
}
