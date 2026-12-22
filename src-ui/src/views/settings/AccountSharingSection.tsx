import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type {
  AccountSharingChoice,
  AccountSharingOriginOption,
  AccountSharingSettingView,
} from '@kontourai/station-contracts/local-accounts';
import { isSharingOrigin } from '@kontourai/station-contracts/station-routes';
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
import {
  isLoopbackOrigin,
  sharingAddressIssue,
} from '../../lib/accountSharingOrigin';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { userFacingErrorMessage } from '../../utils/errorText';
import { settingsRow } from './settings-catalog';

/** How often to look again while the Station restarts into a change. */
const RESTART_POLL_MS = 1_500;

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
  }>();
  const [confirmation, setConfirmation] = useState<{
    reviewUrl: string;
    expiresAt: number;
    choice: AccountSharingChoice;
  }>();
  useEffect(() => {
    if (!confirmation) return;
    const timeout = window.setTimeout(
      () => setConfirmation(undefined),
      Math.max(0, confirmation.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [confirmation]);
  const [commitDelayed, setCommitDelayed] = useState(false);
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
    refetchInterval: ({ state }) =>
      restarting || confirmation || (!commitDelayed && isCommitting(state.data))
        ? RESTART_POLL_MS
        : false,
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
  const localAccounts = view?.active.localAccounts;
  const previous = useRef(localAccounts);
  useEffect(() => {
    if (localAccounts === undefined) return;
    if (previous.current !== undefined && previous.current !== localAccounts)
      void client.invalidateQueries({
        queryKey: [
          'operator-accounts',
          authority.apiBase,
          authority.authorityKey,
        ],
      });
    previous.current = localAccounts;
  }, [client, authority.apiBase, authority.authorityKey, localAccounts]);
  if (
    confirmation &&
    view &&
    sameChoice(activeChoice(view), confirmation.choice)
  )
    setConfirmation(undefined);
  // The restart is over once the Station reports the change, or reports a
  // later apply outcome that is not it.
  if (
    restarting &&
    view &&
    (sameChoice(activeChoice(view), restarting.choice) ||
      (view.lastApply &&
        view.lastApply.at >= restarting.since &&
        view.lastApply.outcome !== 'applied'))
  )
    setRestarting(undefined);

  async function apply() {
    if (!draft) return;
    setError(undefined);
    const since = new Date().toISOString();
    try {
      const result = await mutation.mutateAsync(draft);
      if (result.changed && 'confirmation' in result) {
        setConfirmation({
          reviewUrl: result.confirmation.reviewUrl,
          expiresAt: result.confirmation.expiresAt,
          choice: draft,
        });
      } else {
        setUncertain(result.changed && result.durabilityUncertain === true);
        if (result.changed) setRestarting({ choice: draft, since });
      }
      setDraft(undefined);
      await client.invalidateQueries({ queryKey: key });
    } catch (cause) {
      setError(userFacingErrorMessage(cause));
      await client.invalidateQueries({ queryKey: key });
    } finally {
      mutation.reset();
    }
  }

  const title = sharingRow.title;
  if (query.isPending)
    return <SkeletonBlock label="Loading sign-in setup" count={2} />;
  if (query.isError && !restarting) {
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
    !!confirmation || !!restarting || committing || mutation.isPending;
  const options = view.origins.filter(
    ({ origin }) => !isLoopbackOrigin(origin),
  );
  const selectable = options.filter(
    (option) => !option.unavailable && isSharingOrigin(option.origin),
  );
  // Turning it on again preselects the last stored address, if still offered.
  const storedOrigin = view.stored?.enabled
    ? view.stored.publicOrigin
    : undefined;
  const defaultOrigin =
    selectable.find((option) => option.origin === storedOrigin)?.origin ??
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
      Restarting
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
              {isSharingOrigin(view.active.publicOrigin)
                ? view.active.publicOrigin
                : sharingAddressIssue(view.active.publicOrigin)}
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
              {active.enabled && !isSharingOrigin(active.publicOrigin) && (
                <p className="settings__field-hint">
                  {sharingAddressIssue(active.publicOrigin)}. Choose a new
                  sign-in address.
                </p>
              )}
              {options.map((option) => (
                <label
                  key={option.origin}
                  className={`account-sharing__origin${option.unavailable ? ' account-sharing__origin--unavailable' : ''}`}
                >
                  <input
                    type="radio"
                    name={`${nameId}-origin`}
                    disabled={!selectable.includes(option)}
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
                  </span>
                </label>
              ))}
              {selectable.length === 0 && (
                <p className="settings__field-hint" role="status">
                  Open this page through an allowed HTTPS address.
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
                  disabled={mutation.isPending}
                  onClick={() => setDraft(undefined)}
                >
                  Cancel
                </Button>
              }
              primary={
                <Button
                  variant="primary"
                  disabled={
                    !canRestart ||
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
            ? 'A previous change is still pending. Restart Station to finish applying it.'
            : 'A previous change is still pending. Apply again to finish it.'}
        </p>
      )}
      {confirmation && (
        <ActionRow
          className="account-sharing__actions"
          overflowLabel="Sign-in setup actions"
          primary={
            <a
              className="account-sharing__review"
              href={confirmation.reviewUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-description="Confirm the restart in a new tab."
            >
              Open review <ExternalLinkGlyph />
            </a>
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
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
