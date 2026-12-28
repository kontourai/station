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
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ExternalLinkGlyph } from '../../components/icons/Glyph';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import {
  AttachedNotice,
  ErrorState,
  SkeletonBlock,
} from '../../components/state';
import { Tag } from '../../components/Tag';
import { Toggle } from '../../components/Toggle';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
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

const FAST_CHECKS_MS = 60_000;
const SLOW_CHECK_MS = 15_000;

const UNAVAILABLE_LABEL: Record<
  NonNullable<AccountSharingOriginOption['unavailable']>,
  string
> = {
  'requires-https': 'Needs HTTPS',
  'not-a-browser-origin': 'Not in ALLOWED_ORIGINS',
};

const INVITATION = 'Invite people by link. No email needed.';

/**
 * Said in place of the invitation while this Station cannot restart into a
 * change, to whoever can change it. Only `station start` and
 * `station service run` go through the process supervisor; `--watch`,
 * `STATION_DIRECT_LAUNCH=1` and the desktop sidecar do not, so the browser
 * sentence names only the first two. The app ships no `station` command and
 * does not install the service itself yet (the decision of 8 December,
 * `docs/decisions/desktop-host-lifecycle.md`), so inside the app there is
 * nothing a person can do.
 */
const RESTART_UNAVAILABLE =
  'Station can’t restart itself here. Start it with station start or as a service first.';
const RESTART_UNAVAILABLE_IN_APP =
  'Not possible in the app yet. A Station installed as a service can do it.';

/**
 * Said when every address offered is this computer's own. A reachable one
 * comes only from a Tailscale Serve address (Reachable from Connect a
 * device) or an HTTPS entry of ALLOWED_ORIGINS.
 */
const LOOPBACK_ONLY =
  'Nobody else can reach this Station. To invite people, turn on Reachable from Connect a device or allow an HTTPS address in ALLOWED_ORIGINS.';

function originHint(option: AccountSharingOriginOption) {
  if (option.unavailable) return UNAVAILABLE_LABEL[option.unavailable];
  if (isLoopbackOrigin(option.origin))
    return `Only people ${currentDeviceNoun().onStationComputer} can use this address.`;
  if (option.sources.includes('tailscale-serve'))
    return 'People you invite can sign in through Tailscale.';
  return 'People you invite need to reach this address to sign in.';
}

function SignInAddress({ origin }: { origin: string }) {
  return (
    <span className="account-sharing__origin-value" dir="ltr">
      {origin.split(/(?<=\.|\/\/)/).map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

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

interface SharingConfirmation {
  id: string;
  reviewUrl: string;
  expiresAt: number;
  opened?: boolean;
  previousApplyAt: string | null | undefined;
  choice: AccountSharingChoice;
}

// The native requester session dies with the app. Save only the proposed
// setting, never a review URL, request ID or permission to send a decision.
function rememberReview(key: string, request: SharingConfirmation) {
  const value = JSON.stringify({
    choice: request.choice,
    expiresAt: request.expiresAt,
  });
  try {
    localStorage.setItem(key, value);
  } catch {
    return;
  }
  return () => {
    try {
      if (localStorage.getItem(key) === value) localStorage.removeItem(key);
    } catch {
      // A storage failure cannot change the result of the system dialog.
    }
  };
}

function takeInterruptedDraft(
  key: string,
  view: AccountSharingSettingView,
): AccountSharingChoice | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    localStorage.removeItem(key);
    const { choice, expiresAt } = JSON.parse(raw);
    if (
      typeof expiresAt !== 'number' ||
      expiresAt <= Date.now() ||
      view.source !== 'setting' ||
      view.pending?.ready ||
      view.storedUnreadable
    )
      return;
    if (choice.enabled === false) return { enabled: false };
    if (
      choice.enabled === true &&
      view.origins.some(
        (option) =>
          !option.unavailable && option.origin === choice.publicOrigin,
      )
    )
      return { enabled: true, publicOrigin: choice.publicOrigin };
  } catch {
    // Recovery is optional on devices that block local storage.
  }
}

interface SharingError {
  title: string;
  description?: string;
  offlineSinceRead?: number;
}

function unreachableError(cause: unknown) {
  return !(
    cause instanceof StationHttpError &&
    cause.status >= 400 &&
    cause.status < 500
  );
}

const STATION_UNREACHABLE: SharingError = {
  title: 'Station is not responding.',
  description: 'Checking automatically. Your changes are still here.',
};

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
    case 'transport_refused':
      return STATION_UNREACHABLE;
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
        title: 'Reconnect this app to your Station',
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
  const [watch, setWatch] = useState<{
    choice: AccountSharingChoice;
    /** `lastOutcomeAt` before this change could be approved. */
    previousApplyAt: string | null | undefined;
    until: number;
    delayed?: boolean;
    cancelledAfterRead?: number;
    replyLost?: boolean;
    uncertainSave?: boolean;
  }>();
  const restarting = watch?.delayed ? undefined : watch;
  const [confirmation, setConfirmation] = useState<SharingConfirmation>();
  const native = accountSharingConsentReviewMode() === 'native';
  const { namespace } = useAuthorityPersistence();
  const recoveryKey =
    native && namespace
      ? JSON.stringify(['station.sharing-review', authority.apiBase, namespace])
      : undefined;
  const [error, setError] = useState<SharingError>();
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
    refetchInterval: ({ state }) => {
      if (
        state.error instanceof StationHttpError &&
        [401, 403, 404].includes(state.error.status)
      )
        return false;
      if (restarting || confirmation) return RESTART_POLL_MS;
      if (isCommitting(state.data))
        return commitDelayed ? SLOW_CHECK_MS : RESTART_POLL_MS;
      return watch ||
        state.data?.pending ||
        error?.offlineSinceRead !== undefined ||
        (state.status === 'error' && unreachableError(state.error))
        ? SLOW_CHECK_MS
        : false;
    },
  });
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: (choice: AccountSharingChoice) =>
      applyAccountSharingSetting(authority.apiBase, choice, {
        requestScope: authority,
      }),
  });
  const [submitting, setSubmitting] = useState(false);
  const [draft, setDraft] = useState<AccountSharingChoice>();
  const view = query.data;
  const recovered = useRef(false);
  useEffect(() => {
    if (
      !recoveryKey ||
      recovered.current ||
      !query.isFetchedAfterMount ||
      !query.isSuccess ||
      !view
    )
      return;
    recovered.current = true;
    const saved = takeInterruptedDraft(recoveryKey, view);
    if (saved && !sameChoice(saved, activeChoice(view)))
      setDraft((current) => current ?? saved);
  }, [recoveryKey, query.isFetchedAfterMount, query.isSuccess, view]);
  useEffect(() => {
    if (
      query.isSuccess &&
      error?.offlineSinceRead !== undefined &&
      query.dataUpdatedAt !== error.offlineSinceRead
    )
      setError(undefined);
  }, [query.isSuccess, query.dataUpdatedAt, error]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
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
          setWatch({
            choice: confirmation.choice,
            previousApplyAt: confirmation.previousApplyAt,
            until: Date.now() + FAST_CHECKS_MS,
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
    if (!watch) return;
    if (query.isSuccess && view) {
      if (sameChoice(activeChoice(view), watch.choice)) {
        setWatch(undefined);
        setError(undefined);
        return;
      }
      // Cancel discards the draft, but a restart may still be in flight.
      if (
        watch.cancelledAfterRead !== undefined &&
        query.dataUpdatedAt !== watch.cancelledAfterRead &&
        !view.storedUnreadable &&
        !view.pending?.ready
      ) {
        setWatch(undefined);
        return;
      }
      // Compare Station's own times. A pending change has no outcome yet.
      if (
        !view.pending &&
        view.lastApply &&
        watch.previousApplyAt !== undefined &&
        view.lastApply.at !== watch.previousApplyAt &&
        sameChoice(view.lastApply.choice, watch.choice) &&
        view.lastApply.outcome !== 'applied'
      ) {
        setWatch(undefined);
        if (!watch.delayed) setDraft(watch.choice);
        return;
      }
    }
    if (watch.delayed) return;
    const timer = window.setTimeout(
      () => {
        setDraft(watch.choice);
        setWatch({ ...watch, delayed: true });
      },
      Math.max(0, watch.until - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [watch, view, query.isSuccess, query.dataUpdatedAt]);

  function connectionFailure() {
    return {
      ...STATION_UNREACHABLE,
      offlineSinceRead: client.getQueryState(key)?.dataUpdatedAt ?? 0,
    };
  }

  // Compare outcomes against a read started after creation, before the operator
  // can decide. The native dialog can open while that read is in flight.
  async function readPreviousOutcome() {
    const { isSuccess, data } = await query.refetch();
    return isSuccess ? lastOutcomeAt(data) : undefined;
  }

  async function apply() {
    if (!draft || !authority.isCurrent()) return;
    setError(undefined);
    setSubmitting(true);
    let previousApplyAt = lastOutcomeAt(view);
    try {
      if (watch?.delayed) {
        const checked = await query.refetch();
        if (!mounted.current || !authority.isCurrent() || !checked.isSuccess)
          return;
        previousApplyAt = lastOutcomeAt(checked.data);
        const applied = sameChoice(activeChoice(checked.data), draft);
        if (checked.data.storedUnreadable || checked.data.pending?.ready)
          return;
        setWatch(undefined);
        if (applied) {
          setDraft(undefined);
          return;
        }
      }
      const result = await mutation.mutateAsync(draft);
      if (!mounted.current || !authority.isCurrent()) return;
      if (result.changed && 'confirmation' in result) {
        const request = {
          ...result.confirmation,
          previousApplyAt: native ? undefined : await readPreviousOutcome(),
          choice: draft,
        };
        setDraft(undefined);
        if (native) {
          await reviewConfirmation(request);
          return;
        }
        setConfirmation(request);
      } else {
        setDraft(undefined);
        if (result.changed)
          setWatch({
            choice: draft,
            previousApplyAt,
            until: Date.now() + FAST_CHECKS_MS,
            uncertainSave: result.durabilityUncertain,
          });
      }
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
      if (native && (!(cause instanceof StationHttpError) || !cause.code)) {
        // A failed request for a dialog has sent no native decision.
        setError(connectionFailure());
      } else {
        setWatch({
          choice: draft,
          previousApplyAt,
          until: Date.now() + FAST_CHECKS_MS,
          replyLost: true,
        });
      }
      await client.invalidateQueries({ queryKey: key });
    } finally {
      setSubmitting(false);
      mutation.reset();
    }
  }

  async function recheck() {
    const { isSuccess } = await query.refetch();
    if (!isSuccess) return;
    setError((current) => (current === error ? undefined : current));
  }

  async function reviewConfirmation(request: SharingConfirmation) {
    if (reviewing || !authority.isCurrent()) return;
    const surface = prepareAccountSharingConsentReview();
    if (!surface) {
      setError({ title: 'Allow pop-ups to open the confirmation page' });
      return;
    }
    setError(undefined);
    setReviewing(true);
    setConfirmation({ ...request, opened: true });
    const forget = recoveryKey
      ? rememberReview(recoveryKey, request)
      : undefined;
    // A late read may already include this decision. Snapshot only what
    // arrived while the dialog was open, without delaying the restart watch.
    let previousApplyAt = request.previousApplyAt;
    if (native) {
      void readPreviousOutcome().then((at) => {
        previousApplyAt = at;
      });
    }
    try {
      const status = await surface.show(request.id, request.reviewUrl);
      if (status === undefined) return; // The browser review is still open.
      setConfirmation(undefined);
      if (status === 'approved') {
        setWatch({
          choice: request.choice,
          previousApplyAt,
          until: Date.now() + FAST_CHECKS_MS,
        });
      } else {
        setWatch(undefined);
        if (typeof status === 'object') {
          const active = observedActiveChoice.current;
          if (!active || !sameChoice(active, request.choice)) {
            setDraft(request.choice);
            const refusal = reviewNotDecidedError(
              status,
              authority.apiBase,
              request.reviewUrl,
            );
            setError(
              refusal === STATION_UNREACHABLE ? connectionFailure() : refusal,
            );
          }
        } else if (status === 'expired') {
          setDraft(request.choice);
          setError(CONFIRMATION_EXPIRED);
        }
      }
    } catch {
      surface.close();
      setDraft(request.choice);
      setConfirmation(undefined);
      setWatch({
        choice: request.choice,
        previousApplyAt,
        until: Date.now() + FAST_CHECKS_MS,
        replyLost: true,
      });
    } finally {
      forget?.();
      setReviewing(false);
    }
    void client.invalidateQueries({ queryKey: key });
  }

  const title = sharingRow.title;
  if (query.isPending)
    return <SkeletonBlock label="Loading sign-in setup" count={2} />;
  // Keep the draft and its reason on screen while Station cannot be reached.
  // A gateway answers 5xx for a stopped Station; 401, 403 and 404 are answers.
  const unreachable = query.isError && unreachableError(query.error);
  const working = !!(
    watch ||
    committing ||
    error ||
    draft ||
    confirmation ||
    submitting
  );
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
    !!confirmation || !!restarting || committing || reviewing || submitting;
  const selectable = view.origins.filter((option) => !option.unavailable);
  // This computer's own address helps nobody invited, so it is preselected
  // only when the operator stored it.
  const reachable = selectable.filter(
    (option) => !isLoopbackOrigin(option.origin),
  );
  // Turning it on again preselects the last stored address, if still offered.
  const storedOrigin = view.stored?.enabled
    ? view.stored.publicOrigin
    : undefined;
  const defaultOrigin =
    selectable.find((option) => option.origin === storedOrigin)?.origin ??
    reachable.find((option) => new URL(option.origin).protocol === 'https:')
      ?.origin ??
    reachable[0]?.origin ??
    '';
  const changed = !sameChoice(choice, active);
  const canRestart = view.restart === 'supervised';
  const restartUnavailable = native
    ? RESTART_UNAVAILABLE_IN_APP
    : RESTART_UNAVAILABLE;
  const notice =
    !watch &&
    !committing &&
    (unreachable || error?.offlineSinceRead !== undefined)
      ? (error ?? STATION_UNREACHABLE)
      : undefined;
  const statusBadge =
    (committing && commitDelayed) || watch?.delayed ? (
      <StatusChip role="status" tone="caution" running>
        Still checking
      </StatusChip>
    ) : committing ? (
      <StatusChip role="status" tone="active" running>
        Saving
      </StatusChip>
    ) : confirmation ? (
      <StatusChip tone="caution">Awaiting review</StatusChip>
    ) : restarting ? (
      <StatusChip role="status" tone="active" running>
        {restarting.replyLost ? 'Checking' : 'Restarting'}
      </StatusChip>
    ) : changed ? (
      <StatusChip tone="caution">Unsaved</StatusChip>
    ) : (
      <StatusChip
        role="status"
        tone={view.active.localAccounts ? 'positive' : 'neutral'}
      >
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
            <SignInAddress origin={view.active.publicOrigin} />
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
            // The reason stands on the row, before anything can be filled in.
            description={canRestart ? INVITATION : restartUnavailable}
            status={statusBadge}
            control={
              <Toggle
                checked={choice.enabled}
                disabled={busy || !canRestart}
                label={canRestart ? title : `${title}. ${restartUnavailable}`}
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
                    <SignInAddress origin={option.origin} />
                    <span className="settings__field-hint">
                      {originHint(option)}
                    </span>
                  </span>
                </label>
              ))}
              {selectable.length > 0 && reachable.length === 0 && (
                <p className="settings__field-hint" role="status">
                  {LOOPBACK_ONLY}
                </p>
              )}
              {selectable.length === 0 && (
                <p className="settings__field-hint" role="status">
                  No usable address. Add an HTTPS origin to ALLOWED_ORIGINS.
                </p>
              )}
            </fieldset>
          )}
          {!restarting && !confirmation && changed && (
            <ActionRow
              className="account-sharing__actions"
              overflowLabel="Sign-in setup actions"
              secondary={
                <Button
                  disabled={submitting}
                  onClick={() => {
                    setDraft(undefined);
                    setError(undefined);
                    if (watch?.delayed) {
                      setWatch({
                        ...watch,
                        cancelledAfterRead: query.dataUpdatedAt,
                      });
                      void query.refetch();
                    }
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
                    submitting ||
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
      {view.pending && !committing && !watch && !confirmation && (
        <p className="settings__field-hint" role="status">
          {view.pending.ready
            ? 'Station is restarting. Checking automatically…'
            : 'Station hasn’t started the change yet. If this continues, select the change and review it again.'}
        </p>
      )}
      {confirmation && !native && (
        <ActionRow
          className="account-sharing__actions"
          overflowLabel="Sign-in setup actions"
          primary={
            <a
              className="inline-link account-sharing__review"
              href={confirmation.reviewUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-description="Confirm the restart in a new tab."
              onClick={(event) => {
                event.preventDefault();
                void reviewConfirmation(confirmation);
              }}
            >
              Open review <ExternalLinkGlyph />
            </a>
          }
        />
      )}
      {watch?.uncertainSave && (
        <p className="settings__field-hint" role="status">
          After restart, Settings will check whether Station saved the change.
        </p>
      )}
      {view.startupFailure && (
        <p className="settings__field-hint" role="status">
          {view.startupFailure}
        </p>
      )}
      <AttachedNotice
        className="account-sharing__notice"
        notice={
          notice
            ? {
                tone: 'warning',
                text: notice.title,
                detail: notice.description,
                action: {
                  label: 'Retry',
                  pending: query.isFetching,
                  onClick: () => void recheck(),
                },
              }
            : null
        }
      />
      {!notice && error && (
        <ErrorState
          variant="compact"
          title={error.title}
          description={error.description}
        />
      )}
    </div>
  );
}
