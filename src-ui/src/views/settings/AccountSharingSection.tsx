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
import { Button } from '../../components/Button';
import { PageSection } from '../../components/PageSection';
import { ResponsiveSurfaceActions } from '../../components/ResponsiveDialogSurface';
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
} from '../../platform/native/accountSharingConsent';
import { userFacingErrorMessage } from '../../utils/errorText';

/** How often to look again while the Station restarts into a change. */
const RESTART_POLL_MS = 1_500;
const PENDING_SETTLE_MAX_MS = 30_000;
const RECONCILE_MAX_MS = 60_000;

const SOURCE_LABEL: Record<
  AccountSharingOriginOption['sources'][number],
  string
> = {
  'tailscale-serve': 'Tailscale Serve',
  'allowed-origin': 'Allowed origin',
  'bound-host': 'Station address',
  'station-loopback': 'This computer',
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

/**
 * #4305: Settings → System → Project sharing with local accounts. Operator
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
    <SharingControls
      key={`${authority.apiBase}:${authority.authorityKey}`}
      authority={authority}
    />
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
    since: string;
    until: number;
    replyLost?: boolean;
  }>();
  const [confirmation, setConfirmation] = useState<{
    id: string;
    reviewUrl: string;
    expiresAt: number;
    opened?: boolean;
    choice: AccountSharingChoice;
  }>();
  const [reviewing, setReviewing] = useState(false);
  const pendingSettlement = useRef<
    | {
        choice: AccountSharingChoice;
        until: number;
      }
    | undefined
  >(undefined);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      getAccountSharingSetting(authority.apiBase, {
        requestScope: authority,
        signal,
      }),
    retry: restarting ? 3 : false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: ({ state }) => {
      if (restarting || confirmation) return RESTART_POLL_MS;
      const view = state.data;
      if (
        !view?.pending?.ready ||
        !sameChoice(activeChoice(view), view.pending.choice)
      ) {
        pendingSettlement.current = undefined;
        return false;
      }
      if (
        !pendingSettlement.current ||
        !sameChoice(pendingSettlement.current.choice, view.pending.choice)
      ) {
        pendingSettlement.current = {
          choice: view.pending.choice,
          until: Date.now() + PENDING_SETTLE_MAX_MS,
        };
      }
      return Date.now() < pendingSettlement.current.until
        ? RESTART_POLL_MS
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
  const [draft, setDraft] = useState<AccountSharingChoice>();
  const [error, setError] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const [needsRecheck, setNeedsRecheck] = useState(false);

  const view = query.data;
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
            since: new Date().toISOString(),
            until: Date.now() + RECONCILE_MAX_MS,
            replyLost: true,
          });
        } else {
          setError('Confirmation expired. Review the change again.');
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
      if (
        view.lastApply &&
        view.lastApply.at >= restarting.since &&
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
        setError(
          'The change was not confirmed. Check Station before trying again.',
        );
      },
      Math.max(0, restarting.until - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [restarting, view, query.isSuccess]);

  async function apply() {
    if (!draft) return;
    setError(undefined);
    const since = new Date().toISOString();
    try {
      if (needsRecheck) {
        const checked = await query.refetch();
        if (!checked.isSuccess) return;
        if (sameChoice(activeChoice(checked.data), draft)) {
          setDraft(undefined);
          setNeedsRecheck(false);
          return;
        }
        if (checked.data.pending?.ready) return;
        setNeedsRecheck(false);
      }
      const result = await mutation.mutateAsync(draft);
      if (result.changed && 'confirmation' in result) {
        setConfirmation({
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
            since,
            until: Date.now() + RECONCILE_MAX_MS,
          });
      }
      setDraft(undefined);
      await client.invalidateQueries({ queryKey: key });
    } catch (cause) {
      if (
        cause instanceof StationHttpError &&
        cause.status >= 400 &&
        cause.status < 500
      ) {
        setError(userFacingErrorMessage(cause));
        return;
      }
      setRestarting({
        choice: draft,
        since,
        until: Date.now() + RECONCILE_MAX_MS,
        replyLost: true,
      });
      await client.invalidateQueries({ queryKey: key });
    } finally {
      mutation.reset();
    }
  }

  async function reviewConfirmation() {
    if (!confirmation || reviewing) return;
    const surface = prepareAccountSharingConsentReview();
    if (!surface) {
      setError('Allow pop-ups to open the confirmation page.');
      return;
    }
    setError(undefined);
    setReviewing(true);
    setConfirmation({ ...confirmation, opened: true });
    const since = new Date().toISOString();
    try {
      const status = await surface.show(
        confirmation.id,
        confirmation.reviewUrl,
      );
      if (status !== undefined) {
        setConfirmation(undefined);
        if (status === 'approved') {
          setRestarting({
            choice: confirmation.choice,
            since,
            until: Date.now() + RECONCILE_MAX_MS,
          });
        } else {
          setRestarting(undefined);
          if (status === 'expired') {
            setDraft(confirmation.choice);
            setError('Confirmation expired. Review the change again.');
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
        since,
        until: Date.now() + RECONCILE_MAX_MS,
        replyLost: true,
      });
      await client.invalidateQueries({ queryKey: key });
    } finally {
      setReviewing(false);
    }
  }

  const title = 'Project sharing with local accounts';
  if (query.isPending)
    return (
      <PageSection className="settings__section account-sharing" title={title}>
        <SkeletonBlock count={2} />
      </PageSection>
    );
  if (query.isError && !restarting) {
    const status =
      query.error instanceof StationHttpError ? query.error.status : undefined;
    const code =
      query.error instanceof StationHttpError ? query.error.code : undefined;
    return (
      <PageSection className="settings__section account-sharing" title={title}>
        {status === 403 ? (
          <p className="settings__field-hint" role="status">
            Only the Station operator can change this. Open Settings on the
            Station host.
          </p>
        ) : code === 'feature_preview_disabled' ? (
          <p className="settings__field-hint" role="status">
            Turn on Project sharing setting in Advanced → Feature previews.
          </p>
        ) : status === 404 ? (
          <p className="settings__field-hint" role="status">
            This Station cannot change this from Settings. Update Station to use
            it.
          </p>
        ) : (
          <ErrorState
            title="Project sharing unavailable"
            description={userFacingErrorMessage(query.error)}
            action={<Button onClick={() => void query.refetch()}>Retry</Button>}
          />
        )}
      </PageSection>
    );
  }
  if (!view)
    return (
      <PageSection className="settings__section account-sharing" title={title}>
        <p className="settings__field-hint" role="status">
          Station is restarting…
        </p>
      </PageSection>
    );

  const locked = view.source === 'deployment';
  const active = activeChoice(view);
  const choice = draft ?? active;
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
  const statusBadge = (
    <StatusChip tone={view.active.localAccounts ? 'positive' : 'neutral'}>
      {view.active.localAccounts
        ? 'On'
        : view.active.externalProvider
          ? 'Provider'
          : 'Off'}
    </StatusChip>
  );

  return (
    <PageSection
      className="settings__section account-sharing"
      title={title}
      description="Invite people to Projects; they sign in with a username and password."
      actions={statusBadge}
    >
      {locked ? (
        <div className="account-sharing__locked">
          <Tag>Set by the deployment</Tag>
          <p className="settings__field-hint">
            Change {view.lockedBy.join(', ')} and restart Station to change it.
          </p>
          {view.active.publicOrigin && (
            <p className="settings__field-hint">
              Sign-in address: {view.active.publicOrigin}
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="account-sharing__toggle">
            <span id={`${nameId}-label`}>Turn on</span>
            <Toggle
              checked={choice.enabled}
              disabled={restarting !== undefined || reviewing}
              describedBy={`${nameId}-label`}
              label="Project sharing with local accounts"
              onChange={(enabled) =>
                setDraft(
                  enabled
                    ? { enabled: true, publicOrigin: defaultOrigin }
                    : { enabled: false },
                )
              }
            />
          </div>
          {choice.enabled && (
            <fieldset
              className="account-sharing__origins"
              disabled={restarting !== undefined || reviewing}
            >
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
                      {option.sources
                        .map((source) => SOURCE_LABEL[source])
                        .join(' · ')}
                      {option.unavailable &&
                        ` · ${UNAVAILABLE_LABEL[option.unavailable]}`}
                    </span>
                    {isLoopbackOrigin(option.origin) && (
                      <span className="settings__field-hint">
                        This address works only on this computer; people on
                        other devices can't reach it.
                      </span>
                    )}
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
          ) : (
            <ResponsiveSurfaceActions className="account-sharing__actions">
              <Button
                variant="primary"
                disabled={
                  !changed ||
                  !canRestart ||
                  mutation.isPending ||
                  query.isFetching ||
                  reviewing ||
                  confirmation !== undefined ||
                  view.pending?.ready === true ||
                  (choice.enabled && !choice.publicOrigin)
                }
                onClick={() => void apply()}
              >
                Review change
              </Button>
              {changed && (
                <Button onClick={() => setDraft(undefined)}>Cancel</Button>
              )}
            </ResponsiveSurfaceActions>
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
      {view.pending && !restarting && (
        <p className="settings__field-hint" role="status">
          {view.pending.ready
            ? sameChoice(activeChoice(view), view.pending.choice)
              ? 'The change is active; Station still reports it as pending.'
              : 'A change is still pending. Check Station before trying again.'
            : 'A previous change is still pending. Apply again to finish it.'}
        </p>
      )}
      {confirmation && (
        <p className="settings__field-hint" role="status">
          {accountSharingConsentReviewMode() === 'native' ? (
            <Button
              disabled={reviewing}
              onClick={() => void reviewConfirmation()}
            >
              Review in the app dialog
            </Button>
          ) : (
            <a
              href={confirmation.reviewUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-disabled={reviewing}
              onClick={(event) => {
                event.preventDefault();
                void reviewConfirmation();
              }}
            >
              Open the separate confirmation page
            </a>
          )}
        </p>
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
      {error && <p role="alert">{error}</p>}
    </PageSection>
  );
}
