import type {
  EngineAccountEngine,
  EngineAccountUsageHistory,
} from '@kontourai/station-contracts/engine-accounts';
import type { UsageRollup } from '@kontourai/station-contracts/usage-rollup';
import { useDevicePresentation } from '@kontourai/station-sdk';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import {
  type EngineAccount,
  type EngineAccountLogin,
  useCreateEngineAccountMutation,
  useEngineAccountAttemptQuery,
  useEngineAccountLoginMutation,
  useEngineAccountLoginQuery,
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
  useEngineActivityQuery,
  useProviderAllowanceMutation,
} from '@kontourai/station-sdk/engine-accounts';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Select } from '@kontourai/ui/react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { AccountWindows } from '../components/AccountWindows';
import { Button } from '../components/Button';
import { DisclosureToggle } from '../components/DisclosureToggle';
import { providerSignInLink } from '../components/engine-sign-in/sign-in-links';
import { InlineLink } from '../components/InlineLink';
import { useWarningVisibility } from '../components/notifications/hidden-warnings';
import { PageSection } from '../components/PageSection';
import { ResponsiveSurfaceActions } from '../components/ResponsiveDialogSurface';
import {
  Empty,
  ErrorState,
  ReadFailure,
  SkeletonBlock,
  useRetainedReadFailure,
} from '../components/state';
import { WarningNote } from '../components/state/WarningNote';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useBackgroundStatusReconciliation } from '../hooks/useBackgroundStatusReconciliation';
import { useCoarseNow } from '../hooks/useCoarseNow';
import { formatCost, useShowEstimatedCosts } from '../lib/cost-formatting';
import { openExternalLink } from '../platform/openExternalLink';
import {
  formatDateTime,
  formatDuration,
  relativeTimeAgoFromIso,
} from '../utils/relativeTime';
import { describeStationFailure } from '../utils/stationFailure';
import { subscriptionName } from './providers/provider-rows';
import './EngineAccountOverview.css';

type ApiScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

const ENGINE_ACCOUNT_LABELS: Record<EngineAccountEngine, string> = {
  claude: 'Claude',
  codex: 'Codex',
  muse: 'Muse Code',
};

/**
 * What this caller may do with the engine's accounts, read once from the
 * authority observation. The card and the activity section each read it (one
 * query between them), so neither mounts before the answer is known.
 */
function useAccountAccess() {
  const scope = useHostRequestAuthorityScope();
  const authority = useQuery({
    queryKey: ['engine-account-authority', scope?.apiBase, scope?.authorityKey],
    queryFn: ({ signal }) => {
      if (!scope) throw new Error('Connect to this Station.');
      return getAuthorityObservation(scope.apiBase, {
        requestScope: scope,
        signal,
      });
    },
    enabled: !!scope,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const grant = authority.data?.grant;
  return {
    scope,
    authority,
    canManage:
      grant?.kind === 'operator' ||
      grant?.grantedScopes.includes('access:manage') === true,
    canLogin:
      grant?.kind === 'operator' ||
      grant?.grantedScopes.includes('engine:login') === true,
    canChangeProviderAllowance: grant?.kind === 'operator',
  };
}

/**
 * The account Station's chats use on this engine, as a card: its name, its plan
 * and how fresh the reading is, every limit it reports, and the one thing to do
 * when it is signed out. The account follows the one picked under Runs through,
 * so there is no second Account select here; "All accounts" opens the
 * subscription's page for the others.
 */
export function EngineAccountCard({
  connectionId,
  engine,
  engineOn = true,
}: {
  connectionId: string;
  engine: EngineAccountEngine;
  /** False when the engine is turned off: Station neither asks it nor signs it in. */
  engineOn?: boolean;
}) {
  const access = useAccountAccess();
  const { scope, authority } = access;
  if (!scope) return <p>Connect to this Station to view accounts.</p>;
  if (authority.isLoading)
    return <SkeletonBlock count={2} label="Loading account access" />;
  if (authority.isError || !authority.data)
    return (
      <ErrorState
        variant="compact"
        title="Account access couldn't be checked"
        action={
          <Button size="sm" onClick={() => void authority.refetch()}>
            Retry
          </Button>
        }
      />
    );
  return (
    <AccountCard
      key={`${scope.apiBase}:${scope.authorityKey}:${connectionId}`}
      connectionId={connectionId}
      engine={engine}
      scope={scope}
      canManage={access.canManage}
      canChangeProviderAllowance={access.canChangeProviderAllowance}
      canLogin={access.canLogin}
      engineOn={engineOn}
    />
  );
}

function AccountCard({
  connectionId,
  engine,
  scope,
  canManage,
  canChangeProviderAllowance,
  canLogin,
  engineOn,
}: {
  connectionId: string;
  engine: EngineAccountEngine;
  scope: ApiScope;
  canManage: boolean;
  canChangeProviderAllowance: boolean;
  canLogin: boolean;
  engineOn: boolean;
}) {
  // Set only by Add account: the new account is shown, so it can be signed in,
  // until the person goes back to the one in use.
  const [justAdded, setJustAdded] = useState<string | undefined>();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [notice, setNotice] = useState('');
  const now = useCoarseNow(undefined, {
    intervalMs: 60_000,
    enabled: canManage,
  });
  // Read for everyone: whether this caller may sign in is the answer of the
  // read itself (the same check the login routes make), and `canLogin` is only
  // the answer for a server that does not say.
  const accounts = useEngineAccountsQuery(connectionId, scope, true);
  // The default account and a saved profile are admitted by different checks,
  // so each says its own (`signInAllowed`). An older Station says only the
  // default account's answer (`allowed`), and a profile falls back to the grant.
  const signInAllowedFor = (entry: EngineAccount | undefined) =>
    entry?.signInAllowed ??
    (entry?.ref === null
      ? (accounts.data?.allowed?.signIn ?? canLogin)
      : canLogin);
  // Named as Home names it: the engine, not the company.
  const engineName =
    engine === 'claude' ? 'Claude Code' : ENGINE_ACCOUNT_LABELS[engine];
  const hostName = useDevicePresentation(scope.apiBase)?.hostName;
  const active = accounts.data?.activeProfileRef ?? null;
  const ref =
    justAdded !== undefined &&
    accounts.data?.accounts.some((entry) => entry.ref === justAdded)
      ? justAdded
      : active;
  const account = accounts.data?.accounts.find((entry) => entry.ref === ref);
  const usage = useEngineAccountUsageQuery(
    connectionId,
    ref,
    scope,
    // An engine that is turned off is never asked for its allowance: the read
    // reaches the provider, which an off engine must not.
    !!account && canManage && engineOn,
  );
  const create = useCreateEngineAccountMutation(connectionId, scope);
  const providerAllowanceMutation = useProviderAllowanceMutation(scope);
  const allowance = account?.providerAllowance;
  const allowanceNoticeId = useId();
  const refresh = () => {
    void accounts.refetch();
    if (canManage && engineOn) void usage.refetch();
  };
  if (accounts.isLoading)
    return <SkeletonBlock count={3} label="Loading engine accounts" />;
  if (!canManage && !canLogin && (accounts.isError || !accounts.data))
    return (
      <PageSection title="Account" headingAs="h2">
        <p>Account access is disabled for this device.</p>
      </PageSection>
    );
  if (accounts.isError || !accounts.data)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load accounts"
        action={
          <Button size="sm" onClick={() => void accounts.refetch()}>
            Retry
          </Button>
        }
      />
    );
  if (!canManage && !accounts.data.accounts.some(signInAllowedFor))
    return (
      <PageSection title="Account" headingAs="h2">
        <p>Account access is disabled for this device.</p>
      </PageSection>
    );
  const signedIn = account?.authState === 'authenticated';
  const checked = relativeTimeAgoFromIso(usage.data?.fetchedAt, now);
  const plan = usage.data?.planLabel;
  const description = !engineOn
    ? undefined
    : checked
      ? `${plan ? `${plan} · checked` : 'Checked'} ${checked}`
      : undefined;
  return (
    <PageSection
      title={account?.label ?? 'Account'}
      description={description}
      headingAs="h2"
      actions={
        <>
          {canManage && engineOn && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setAdding(!adding)}
            >
              {adding ? 'Cancel' : 'Add account'}
            </Button>
          )}
          <InlineLink
            to={`/customize/providers/signed-in/${encodeURIComponent(connectionId)}`}
            className="engine-account-card__all"
          >
            All accounts
          </InlineLink>
        </>
      }
    >
      <div className="engine-account-overview">
        {adding && engineOn && (
          <form
            className="engine-account-overview__add"
            onSubmit={(event) => {
              event.preventDefault();
              if (!name.trim() || create.isPending) return;
              create.mutate(
                { ref: `account-${randomCorrelationId()}`, label: name.trim() },
                {
                  onSuccess: (profile) => {
                    setJustAdded(profile.ref);
                    setAdding(false);
                    setName('');
                    void accounts.refetch();
                    setNotice('Account added. Sign in to connect it.');
                  },
                },
              );
            }}
          >
            <label>
              Account name
              <input
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Personal or Work"
              />
            </label>
            <Button type="submit" pending={create.isPending}>
              Add
            </Button>
            {create.isError && (
              <p role="alert">Station couldn't add the account. Try again.</p>
            )}
          </form>
        )}
        {account && ref !== active && (
          <p className="engine-account-card__note">
            Not in use yet. Sign in, then choose it under Runs through.{' '}
            <Button
              size="sm"
              variant="ghost"
              tone="link"
              onClick={() => {
                setJustAdded(undefined);
                setNotice('');
              }}
            >
              Show the account in use
            </Button>
          </p>
        )}
        {account && !signedIn && (
          <div className="engine-account-overview__account">
            <strong>
              {account.authState === 'unauthenticated'
                ? 'Signed out'
                : engineOn
                  ? 'Status unavailable'
                  : 'Not checked'}
            </strong>
            <Button size="sm" onClick={refresh} disabled={accounts.isFetching}>
              Refresh
            </Button>
          </div>
        )}
        {account && (
          <AccountLogin
            key={ref ?? 'default'}
            account={account}
            connectionId={connectionId}
            scope={scope}
            allowed={signInAllowedFor(account)}
            engineOn={engineOn}
            engineName={engineName}
            subscription={subscriptionName(engine)}
            hostName={hostName}
            onCompleted={() => {
              refresh();
              setNotice('Signed in.');
            }}
          />
        )}
        {notice && <p role="status">{notice}</p>}
        {signedIn &&
          engineOn &&
          (canManage ? (
            <AccountLimits
              warningId={JSON.stringify([
                'allowance',
                connectionId,
                ref,
                account.namespace,
              ])}
              accountName={`${engineName} · ${account.label}`}
              allowRetainedReading={allowance?.enabled !== false}
              usage={usage}
              now={now}
            />
          ) : (
            <p>Limit access requires credential-management permission.</p>
          ))}
        {allowance && (
          <div className="engine-account-card__allowance">
            <label>
              <input
                type="checkbox"
                role="switch"
                aria-checked={allowance.enabled}
                checked={allowance.enabled}
                disabled={
                  !canChangeProviderAllowance ||
                  providerAllowanceMutation.isPending
                }
                aria-describedby={allowanceNoticeId}
                onChange={(event) => {
                  providerAllowanceMutation.mutate(
                    {
                      accountKey: allowance.accountKey,
                      noticeRevision: event.target.checked
                        ? allowance.noticeRevision
                        : null,
                    },
                    {
                      onSuccess: () => {
                        void accounts.refetch();
                        if (engineOn) void usage.refetch();
                      },
                    },
                  );
                }}
              />
              Show allowance from {allowance.provider}
            </label>
            <p id={allowanceNoticeId}>{allowance.notice}</p>
            {providerAllowanceMutation.isError && (
              <p role="alert">
                Station couldn't save the provider allowance permission.
              </p>
            )}
          </div>
        )}
        {!engineOn && (
          <p className="engine-account-card__note">
            Station reads this once the engine is turned on.
          </p>
        )}
      </div>
    </PageSection>
  );
}

/** What the signed-in account reports: every window, or why none is shown. */
function AccountLimits({
  warningId,
  accountName,
  allowRetainedReading,
  usage,
  now,
}: {
  warningId: string;
  accountName: string;
  allowRetainedReading: boolean;
  usage: ReturnType<typeof useEngineAccountUsageQuery>;
  now: number;
}) {
  const failure = useRetainedReadFailure(usage, { held: true });
  const current = usage.data?.status === 'ok' ? usage.data : undefined;
  const unknown = usage.data?.status === 'unknown' ? usage.data : undefined;
  // History contains no source marker to distinguish private provider reads
  // from official engine reads after the account's provider choice is off.
  const previousObservation = unknown?.history?.observations
    .filter((reading) => reading.status === 'ok' && reading.windows.length > 0)
    .at(-1);
  const retainedQueryReading =
    failure?.retryable && current?.windows.length ? current : undefined;
  const lastReading = allowRetainedReading
    ? failure
      ? retainedQueryReading
      : previousObservation
    : undefined;
  const exhausted = !failure && current?.exhausted;
  const reason = failure?.detail ?? unknown?.reason;
  const warningLabel = lastReading
    ? `Couldn't refresh the allowance for ${accountName}`
    : exhausted
      ? `Allowance reached for ${accountName}`
      : unknown && !failure
        ? `Allowance unavailable for ${accountName}`
        : undefined;
  const { hidden, onHide } = useWarningVisibility(
    warningId,
    warningLabel
      ? {
          label: warningLabel,
          fingerprint: exhausted
            ? JSON.stringify([
                'exhausted',
                current?.windows
                  .map((window) =>
                    JSON.stringify([
                      window.id,
                      window.resetsAt,
                      window.limitReached,
                      window.allowed,
                    ]),
                  )
                  .sort(),
              ])
            : JSON.stringify(['unavailable', reason, lastReading?.fetchedAt]),
        }
      : current?.windows.length && !failure
        ? null
        : undefined,
    (storedFingerprint) =>
      !failure &&
      (Boolean(current?.windows.length) ||
        (Boolean(unknown) && !storedFingerprint.startsWith('["exhausted",'))),
  );
  const refresh = () => void usage.refetch();

  if (failure && !lastReading)
    return (
      <ReadFailure failure={failure} thing="the limits" onRetry={refresh} />
    );
  if (usage.isLoading)
    return <SkeletonBlock count={1} label="Loading allowance" />;
  if (lastReading) {
    const observed = formatDateTime(lastReading.fetchedAt);
    return (
      <>
        {!hidden && (
          <WarningNote
            onHide={onHide}
            onRetry={refresh}
            retrying={usage.isFetching}
          >
            {`${accountName}'s allowance couldn't be read. Showing its last reading${observed ? `, from ${observed}` : ''}.`}
            {reason && <span> {reason}</span>}
          </WarningNote>
        )}
        {hidden && (
          <p className="engine-account-card__note">
            Last reading · {observed || 'Time not reported'}
          </p>
        )}
        <AccountWindows windows={lastReading.windows} now={now} />
      </>
    );
  }
  if (current && current.windows.length > 0)
    return (
      <>
        <AccountWindows windows={current.windows} now={now} />
        {exhausted && !hidden && (
          <WarningNote onHide={onHide}>
            Allowance reached. Wait for a reset or use another account.
          </WarningNote>
        )}
      </>
    );
  return (
    <>
      <p className="engine-account-card__note">Not visible to Station.</p>
      {unknown && !hidden && (
        <WarningNote onHide={onHide}>{unknown.reason}</WarningNote>
      )}
    </>
  );
}

/**
 * What this engine has done through this Station: its usage, cost and trend,
 * for the account in use or for every account, and the allowance history
 * folded under it.
 */
export function EngineActivity({
  connectionId,
  engine,
  engineOn = true,
}: {
  connectionId: string;
  engine: EngineAccountEngine;
  engineOn?: boolean;
}) {
  const access = useAccountAccess();
  const { scope, authority } = access;
  if (!scope || authority.isLoading || authority.isError || !authority.data)
    return null;
  return (
    <ActivitySection
      key={`${scope.apiBase}:${scope.authorityKey}:${connectionId}`}
      connectionId={connectionId}
      engine={engine}
      scope={scope}
      canManage={access.canManage}
      engineOn={engineOn}
    />
  );
}

function ActivitySection({
  connectionId,
  engine,
  scope,
  canManage,
  engineOn,
}: {
  connectionId: string;
  engine: EngineAccountEngine;
  scope: ApiScope;
  canManage: boolean;
  engineOn: boolean;
}) {
  const [activityScope, setActivityScope] = useState<'account' | 'engine'>(
    'engine',
  );
  const [days, setDays] = useState<7 | 30>(7);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyId = useId();
  const scopeId = useId();
  const now = useCoarseNow(undefined, {
    intervalMs: 60_000,
    enabled: canManage,
  });
  const accounts = useEngineAccountsQuery(connectionId, scope, true);
  const ref = accounts.data?.activeProfileRef ?? null;
  const usage = useEngineAccountUsageQuery(
    connectionId,
    ref,
    scope,
    // The same read the account card makes, so it is one request; an engine
    // that is turned off is never asked.
    accounts.isSuccess && canManage && engineOn,
  );
  const activity = useEngineActivityQuery(
    engine,
    days,
    scope,
    canManage,
    activityScope === 'account' ? ref : undefined,
  );
  const history = canManage ? usage.data?.history : undefined;
  return (
    <PageSection
      title="Activity"
      headingAs="h2"
      actions={
        <fieldset
          className="engine-account-card__period"
          aria-label="Activity period"
        >
          {([7, 30] as const).map((value) => (
            <Button
              key={value}
              size="sm"
              aria-pressed={days === value}
              onClick={() => setDays(value)}
            >
              {value} days
            </Button>
          ))}
        </fieldset>
      }
    >
      <div className="engine-account-overview">
        <div>
          <label className="editor-label" htmlFor={scopeId}>
            Activity for
          </label>
          <Select
            id={scopeId}
            value={activityScope}
            onChange={(event) =>
              setActivityScope(
                event.target.value === 'engine' ? 'engine' : 'account',
              )
            }
          >
            <option value="account">Selected account</option>
            <option value="engine">All engine accounts</option>
          </Select>
        </div>
        <small>
          {activityScope === 'engine'
            ? 'This Station · this engine · all accounts'
            : 'This Station · selected account · attributed runs'}
        </small>
        {!canManage ? (
          <p>Activity requires credential-management permission.</p>
        ) : activity.isLoading ? (
          <SkeletonBlock count={2} label="Loading activity" />
        ) : activity.isError ? (
          <ErrorState
            variant="compact"
            title="Station couldn't load the activity"
            action={
              <Button size="sm" onClick={() => void activity.refetch()}>
                Retry
              </Button>
            }
          />
        ) : activity.data ? (
          <Activity data={activity.data} engine={engine} />
        ) : null}
        {history && (
          <div className="engine-account-card__history">
            <DisclosureToggle
              className="engine-account-card__history-toggle"
              expanded={historyOpen}
              onToggle={() => setHistoryOpen((value) => !value)}
              controls={historyId}
            >
              Allowance history
            </DisclosureToggle>
            {historyOpen && (
              <div id={historyId}>
                <AllowanceHistory history={history} days={days} now={now} />
              </div>
            )}
          </div>
        )}
      </div>
    </PageSection>
  );
}

function AccountLogin({
  account,
  connectionId,
  scope,
  allowed,
  engineOn,
  engineName,
  subscription,
  hostName,
  onCompleted,
}: {
  account: EngineAccount;
  connectionId: string;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  allowed: boolean;
  engineOn: boolean;
  engineName: string;
  /** The Provider choice that is the engine's own sign-in. */
  subscription: string;
  hostName: string | undefined;
  onCompleted: () => void;
}) {
  // Why Station does not sign this account in from here, when it says. A
  // connection on Station's app home also reads `terminalSignIn: false` and is
  // signed in from here, so that field alone says nothing about why.
  const whyUnavailable = account.signInUnavailable;
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState('');
  // The default account is acted on only as one named attempt, exactly as
  // Home's sheet does: the id this view sent, the server's acknowledgement of
  // it, and reads and cancels by that id. A saved profile keeps its own flow,
  // which reads and cancels the profile (its folder belongs to it alone).
  const isDefault = account.ref === null;
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [ack, setAck] = useState<{
    owner: 'yours' | 'other' | 'none';
    login: EngineAccountLogin | null;
  } | null>(null);
  // An engine that is turned off reads and polls no sign-in: its status is
  // read by hand (the account list's own refresh), never on a timer.
  const byProfile = useEngineAccountLoginQuery(
    connectionId,
    account.ref,
    scope,
    allowed && engineOn && (!isDefault || attemptId === null),
  );
  const byAttempt = useEngineAccountAttemptQuery(
    connectionId,
    scope,
    attemptId ?? '',
    allowed && engineOn && isDefault && attemptId !== null,
  );
  const mutation = useEngineAccountLoginMutation(
    connectionId,
    account.ref,
    scope,
  );
  const completed = useRef<string | undefined>(undefined);
  const polled = byAttempt.data;
  const login =
    isDefault && attemptId
      ? polled
        ? polled.login
        : (ack?.login ?? null)
      : (byProfile.data ?? null);
  const query = isDefault && attemptId ? byAttempt : byProfile;
  const owner: 'yours' | 'other' | undefined = !isDefault
    ? 'yours'
    : ack?.owner === 'other' || polled?.attempt === 'other'
      ? 'other'
      : ack?.owner === 'yours' || polled?.attempt === 'yours'
        ? 'yours'
        : undefined;
  const active =
    !!login &&
    ['starting', 'awaiting-code', 'awaiting-approval', 'verifying'].includes(
      login.phase,
    );
  // A login on the default account this view did not start: shown as running,
  // with no code field, link or cancel of its own.
  const foreign = isDefault && active && owner !== 'yours';
  useEffect(() => {
    if (
      owner === 'yours' &&
      login?.phase === 'completed' &&
      completed.current !== login.startedAt
    ) {
      completed.current = login.startedAt;
      onCompleted();
    }
  }, [login, owner, onCompleted]);
  const act = (action: Parameters<typeof mutation.mutate>[0]) => {
    let sent = action;
    let id: string | null = attemptId;
    if (isDefault && action.kind === 'start') {
      id = randomCorrelationId();
      setAttemptId(id);
      setAck(null);
      // The namespace this account was shown in: the server compares it with
      // the current one before it starts anything.
      sent = {
        kind: 'start',
        attemptId: id,
        ...(account.namespace ? { namespace: account.namespace } : {}),
      };
    } else if (isDefault && action.kind === 'code')
      sent = { ...action, ...(id ? { attemptId: id } : {}) };
    else if (isDefault && action.kind === 'cancel')
      sent = { kind: 'cancel', ...(id ? { attemptId: id } : {}) };
    // The default account never acts without an attempt of its own.
    if (isDefault && !id) return;
    mutation.mutate(sent, {
      onSuccess: (result) => {
        if (isDefault && action.kind === 'start')
          setAck({ owner: result.attempt, login: result.login });
      },
      onError: (error) => setFailure(describeStationFailure(error).body),
      onSettled: () => {
        mutation.reset();
        // The read that follows is the one this action's attempt is read by.
        if (isDefault) {
          if (id) void byAttempt.refetch();
        } else void byProfile.refetch();
      },
    });
  };
  const loginReconcile = useBackgroundStatusReconciliation({
    active: allowed && (query.isError || Boolean(failure)),
    resetKey: `${connectionId}:${account.ref ?? 'default'}:${query.isError ? 'err' : failure}`,
    initialDelayMs: 1_500,
    intervalsMs: [3_000, 6_000],
    check: async () => {
      const result = await query.refetch();
      if (!result.isError) {
        setFailure('');
        return 'settled';
      }
      return 'pending';
    },
  });
  // A signed-in account offers no sign-in, so a line about sign-in access
  // would describe nothing the person can do.
  if (!allowed && account.authState === 'authenticated') return null;
  if (!allowed)
    return (
      <small>
        {account.ref === null && !engineOn
          ? 'Turn this engine on to sign in.'
          : 'Sign-in access is disabled for this device.'}
      </small>
    );
  if (query.isError)
    return (
      <div role="alert">
        Sign-in status unavailable.
        {loginReconcile.exhausted ? (
          <>
            {' '}
            <Button onClick={() => void query.refetch()}>Check status</Button>
          </>
        ) : null}
      </div>
    );
  if (foreign)
    return (
      <small role="status">
        A sign-in is already running for {engineName}
        {hostName ? ` on ${hostName}` : ''}.
      </small>
    );
  if (active && login)
    return (
      <div className="engine-account-overview__login" aria-live="polite">
        {failure && (
          <p role="alert">
            {failure}
            {loginReconcile.exhausted ? (
              <>
                {' '}
                <Button
                  onClick={() => {
                    setFailure('');
                    void query.refetch();
                  }}
                >
                  Check status
                </Button>
              </>
            ) : null}
          </p>
        )}
        <ResponsiveSurfaceActions className="engine-account-overview__login-actions">
          {providerSignInLink(login.verificationUri) && (
            <Button
              onClick={() => {
                // Only a provider's own sign-in page, at its known entry path.
                const link = providerSignInLink(login.verificationUri);
                if (!link) {
                  setFailure(
                    'The sign-in link is not one Station can open. Start again.',
                  );
                  return;
                }
                void openExternalLink(link).catch(() =>
                  setFailure(
                    'The sign-in page could not be opened. Try opening it again.',
                  ),
                );
              }}
            >
              Open {account.login === 'browser-code' ? 'Claude' : 'OpenAI'}{' '}
              sign-in
            </Button>
          )}
          <Button
            onClick={() => act({ kind: 'cancel' })}
            pending={mutation.isPending}
          >
            Cancel
          </Button>
        </ResponsiveSurfaceActions>
        {login.userCode && (
          <div>
            <span>Verification code</span>
            <code>{login.userCode}</code>
          </div>
        )}
        {login.phase === 'awaiting-approval' && (
          <small>
            Open the sign-in page, enter this code, and approve access.
          </small>
        )}
        {login.phase === 'awaiting-code' && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!code.trim() || mutation.isPending) return;
              const value = code.trim();
              setCode('');
              act({ kind: 'code', code: value });
            }}
          >
            <label>
              Code from Claude
              <input
                type="password"
                autoComplete="off"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                maxLength={2048}
                required
              />
            </label>
            <Button type="submit" pending={mutation.isPending}>
              Finish sign-in
            </Button>
          </form>
        )}
        {(login.phase === 'starting' || login.phase === 'verifying') && (
          <small>
            {login.phase === 'starting'
              ? 'Starting sign-in…'
              : 'Checking sign-in…'}
          </small>
        )}
      </div>
    );
  return (
    <div>
      {failure && (
        <p role="alert">
          {failure}
          {loginReconcile.exhausted ? (
            <>
              {' '}
              <Button
                onClick={() => {
                  setFailure('');
                  void query.refetch();
                }}
              >
                Check status
              </Button>
            </>
          ) : null}
        </p>
      )}
      {login?.phase === 'failed' && owner === 'yours' && (
        <p role="alert">{login.reason}</p>
      )}
      {!engineOn && account.authState !== 'authenticated' && (
        <small>Turn this engine on to sign in.</small>
      )}
      {engineOn &&
        account.authState === 'unauthenticated' &&
        !whyUnavailable && (
          <Button
            disabled={
              !!failure ||
              mutation.isPending ||
              query.isLoading ||
              account.login === 'unavailable'
            }
            pending={mutation.isPending}
            onClick={() => act({ kind: 'start' })}
          >
            Sign in
          </Button>
        )}
      {engineOn &&
        account.authState === 'unknown' &&
        account.login !== 'unavailable' &&
        !whyUnavailable && (
          <small>
            Choose Refresh to check the account status before signing in.
          </small>
        )}
      {engineOn &&
        account.login === 'unavailable' &&
        account.authState !== 'authenticated' &&
        (whyUnavailable === 'own-folder'
          ? [
              `${engineName} keeps this connection’s sign-in in a folder of its own, so Station can’t sign it in from here.`,
              `Sign in to ${engineName} the way this connection was set up${hostName ? ` on ${hostName}` : ''}, then choose Refresh.`,
            ]
          : whyUnavailable === 'connect-through'
            ? [
                `This connection takes ${engineName} through a saved proxy, so its chats use the proxy’s key, not a ${engineName} sign-in.`,
                `Choose ${subscription} under Runs through to sign in here instead.`,
              ]
            : whyUnavailable === 'connection-key'
              ? [
                  `This connection’s custom settings give ${engineName} a key of its own, so its chats don’t use a ${engineName} sign-in.`,
                  `To sign in here instead, choose ${subscription} under Runs through. That replaces the custom settings.`,
                ]
              : ['Update the engine to enable sign-in.']
        ).map((line) => <small key={line}>{line}</small>)}
    </div>
  );
}
type FactRow = [string, string | number | undefined];

function Facts({ rows }: { rows: FactRow[] }) {
  return (
    <dl className="engine-account-overview__facts">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? 'Not reported'}</dd>
        </div>
      ))}
    </dl>
  );
}
const percentFormatter = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 1,
});
function remainingPercent(usedPercent: number): string {
  const remaining = 100 - usedPercent;
  return remaining > 0 && remaining < 0.1
    ? '<0.1'
    : percentFormatter.format(remaining);
}
function historyWindowKey(
  window: EngineAccountUsageHistory['observations'][number]['windows'][number],
): string {
  return JSON.stringify([
    window.id,
    window.label,
    window.durationSeconds ?? null,
  ]);
}
function historyDuration(seconds: number | undefined): string {
  if (seconds === undefined) return 'duration unknown';
  return formatDuration(seconds * 1000);
}
function AllowanceHistory({
  history,
  days,
  now,
}: {
  history: EngineAccountUsageHistory;
  days: 7 | 30;
  now: number;
}) {
  const [selected, setSelected] = useState('');
  const [tableOpen, setTableOpen] = useState(false);
  const tableId = useId();
  const [visibleCount, setVisibleCount] = useState(50);
  const points = history.observations.filter(
    (point) => Date.parse(point.fetchedAt) >= now - days * 86400000,
  );
  const windows = new Map(
    [...points]
      .reverse()
      .flatMap((point) =>
        point.windows.map(
          (window) => [historyWindowKey(window), window] as const,
        ),
      ),
  );
  const labelCounts = new Map<string, number>();
  for (const window of windows.values())
    labelCounts.set(window.label, (labelCounts.get(window.label) ?? 0) + 1);
  const labels = new Map(
    [...windows].map(
      ([key, window]) =>
        [
          key,
          (labelCounts.get(window.label) ?? 0) > 1
            ? `${window.label} · ${historyDuration(window.durationSeconds)}`
            : window.label,
        ] as const,
    ),
  );
  const optionCounts = new Map<string, number>();
  for (const label of labels.values())
    optionCounts.set(label, (optionCounts.get(label) ?? 0) + 1);
  for (const [index, [key, label]] of [...labels].entries())
    if ((optionCounts.get(label) ?? 0) > 1)
      labels.set(key, `${label} · series ${index + 1}`);
  const id = windows.has(selected) ? selected : windows.keys().next().value;
  const observations = points.map((point) => ({
    fetchedAt: point.fetchedAt,
    observed: formatDateTime(point.fetchedAt, 'Not reported'),
    window:
      point.status === 'ok'
        ? point.windows.find((window) => historyWindowKey(window) === id)
        : undefined,
  }));
  return (
    <div className="engine-account-overview__history">
      {windows.size > 0 && (
        <label>
          Limit
          <select
            value={id}
            onChange={(event) => setSelected(event.target.value)}
          >
            {[...labels].map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      {history.status === 'unavailable' ? (
        <p role="status">
          History could not be saved. Current limits are still available.
        </p>
      ) : !observations.length ? (
        <Empty
          variant="compact"
          label="History starts here"
          description="Refresh this account to capture allowance observations."
        />
      ) : (
        <>
          <figure>
            <figcaption>
              {labels.get(id ?? '') ?? 'Allowance'} · remaining at each
              observation · {days} days
            </figcaption>
            <svg
              className="engine-account-overview__history-chart"
              viewBox={`0 0 ${Math.max(1, observations.length)} 100`}
              preserveAspectRatio="none"
              role="img"
              aria-label={`${labels.get(id ?? '') ?? 'Allowance'} remaining history, ${observations.length} hourly observations`}
            >
              {observations.map((point, index) => {
                const remaining = point.window
                  ? 100 - point.window.usedPercent
                  : 0;
                return (
                  <rect
                    key={point.fetchedAt}
                    x={index}
                    y={100 - Math.max(2, remaining)}
                    width={0.8}
                    height={Math.max(2, remaining)}
                    data-unreported={!point.window || undefined}
                  >
                    <title>{`${point.observed}: ${point.window ? `${remainingPercent(point.window.usedPercent)}% remaining` : 'Not reported'}`}</title>
                  </rect>
                );
              })}
            </svg>
            <div className="engine-account-overview__axis">
              <span>
                {new Date(observations[0]!.fetchedAt).toLocaleDateString()}
              </span>
              <span>
                {new Date(observations.at(-1)!.fetchedAt).toLocaleDateString()}
              </span>
            </div>
          </figure>
          <div className="engine-account-card__history">
            <DisclosureToggle
              expanded={tableOpen}
              onToggle={() => setTableOpen((value) => !value)}
              controls={tableId}
            >
              View observations
            </DisclosureToggle>
            {tableOpen && (
              <div
                id={tableId}
                className="engine-account-overview__history-table"
              >
                <table>
                  <caption>
                    Last {history.retentionDays} days at capture. Gaps are
                    unreported; closed profiles are not automatically purged.
                  </caption>
                  <thead>
                    <tr>
                      <th>Observed</th>
                      <th>Remaining</th>
                      <th>Reset</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...observations]
                      .reverse()
                      .slice(0, visibleCount)
                      .map((point) => (
                        <tr key={point.fetchedAt}>
                          <td>{point.observed}</td>
                          <td>
                            {point.window
                              ? `${remainingPercent(point.window.usedPercent)}%`
                              : 'Not reported'}
                          </td>
                          <td>
                            {formatDateTime(
                              point.window?.resetsAt,
                              'Not reported',
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
                {visibleCount < observations.length && (
                  <Button
                    onClick={() => setVisibleCount((count) => count + 50)}
                  >
                    Show older observations
                  </Button>
                )}
              </div>
            )}
          </div>
        </>
      )}
      <small>Hourly snapshots · captured on page refresh</small>
    </div>
  );
}
function Activity({ data, engine }: { data: UsageRollup; engine: string }) {
  const showEstimates = useShowEstimatedCosts();
  const [currency, setCurrency] = useState('USD');
  const [selectedMetric, setMetric] = useState<
    'auto' | 'tokens' | 'reported' | 'estimated'
  >('auto');
  const metric =
    !showEstimates && selectedMetric === 'estimated' ? 'auto' : selectedMetric;
  const rows = data.rows.filter((row) => row.provider === engine);
  if (!rows.length)
    return (
      <Empty
        variant="compact"
        label={
          data.coverage.some((c) => c.state !== 'complete')
            ? 'Activity unavailable'
            : 'Activity will appear here'
        }
        description={
          data.coverage.some((c) => c.state !== 'complete')
            ? 'No activity was returned. Some sources could not be read.'
            : 'Runs through this Station are recorded here.'
        }
      />
    );
  const tokens = rows.reduce(
    (sum, row) => sum + (row.inputTokens ?? 0) + (row.outputTokens ?? 0),
    0,
  );
  const reported = rows.flatMap((row) =>
    row.reportedCost ? [row.reportedCost] : (row.reportedCostBuckets ?? []),
  );
  const estimates = showEstimates
    ? rows.flatMap((row) =>
        row.estimatedCost
          ? [row.estimatedCost]
          : (row.estimatedCostBuckets ?? []),
      )
    : [];
  const amountLabel = (
    amount: number,
    currency: string,
    source: 'reported' | 'estimated',
  ) => formatCost({ amount, currency }, source, showEstimates, 2);
  const costTotal = (
    items: Array<{ amount: number; currency: string }>,
    source: 'reported' | 'estimated',
  ) => {
    const totals = new Map<string, number>();
    for (const item of items)
      totals.set(item.currency, (totals.get(item.currency) ?? 0) + item.amount);
    return (
      [...totals]
        .map(([currency, amount]) => amountLabel(amount, currency, source))
        .join(' · ') || '—'
    );
  };
  const costSource =
    metric === 'reported' || metric === 'estimated'
      ? metric
      : reported.length
        ? 'reported'
        : 'estimated';
  const chartCosts = costSource === 'reported' ? reported : estimates;
  const currencies = [...new Set(chartCosts.map((item) => item.currency))];
  const chartCurrency = currencies.includes(currency)
    ? currency
    : (currencies[0] ?? 'USD');
  const costAvailable =
    metric !== 'tokens' && (metric !== 'auto' || chartCosts.length > 0);
  const firstDay = Date.parse(data.window.from);
  const dayCount = Math.min(
    30,
    Math.round((Date.parse(data.window.to) - firstDay) / 86400000) + 1,
  );
  const chartRows = Array.from({ length: dayCount }, (_, index) => {
    const day = new Date(firstDay + index * 86400000)
      .toISOString()
      .slice(0, 10);
    return { day, row: rows.find((row) => row.day === day) };
  });
  const values = chartRows.map(({ row }) => {
    if (!row) return undefined;
    const cost =
      costSource === 'reported' ? row.reportedCost : row.estimatedCost;
    const buckets =
      costSource === 'reported'
        ? row.reportedCostBuckets
        : row.estimatedCostBuckets;
    const amounts = (cost ? [cost] : (buckets ?? [])).filter(
      (item) => item.currency === chartCurrency,
    );
    return costAvailable
      ? amounts.length
        ? amounts.reduce((sum, item) => sum + item.amount, 0)
        : undefined
      : row.inputTokens === undefined && row.outputTokens === undefined
        ? undefined
        : (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
  });
  const peak = Math.max(...values.map((value) => value ?? 0), 1);
  const partial = data.coverage.some(
    (c) =>
      c.droppedReceiptCount ||
      c.state === 'offline' ||
      c.state === 'stale' ||
      c.state === 'unknown' ||
      c.state === 'partial' ||
      c.providers?.some((p) => p.provider === engine && p.state !== 'complete'),
  );
  return (
    <>
      <div className="engine-account-overview__metrics">
        <div>
          <span>Tokens</span>
          <strong>
            {rows.some(
              (row) =>
                row.inputTokens !== undefined || row.outputTokens !== undefined,
            )
              ? tokens.toLocaleString()
              : '—'}
          </strong>
        </div>
        <div>
          <span>Reported cost</span>
          <strong>{costTotal(reported, 'reported')}</strong>
        </div>
        {showEstimates && (
          <div>
            <span>Estimated cost</span>
            <strong>{costTotal(estimates, 'estimated')}</strong>
          </div>
        )}
      </div>
      <fieldset aria-label="Trend measure">
        {(['tokens', 'reported', 'estimated'] as const)
          .filter((value) => showEstimates || value !== 'estimated')
          .map((value) => (
            <Button
              key={value}
              aria-pressed={
                metric === value ||
                (metric === 'auto' &&
                  (costAvailable ? costSource === value : value === 'tokens'))
              }
              onClick={() => setMetric(value)}
            >
              {value === 'tokens'
                ? 'Tokens'
                : value === 'reported'
                  ? 'Reported cost'
                  : 'Estimated cost'}
            </Button>
          ))}
      </fieldset>
      {costAvailable && currencies.length > 1 && (
        <label>
          Currency
          <select
            value={chartCurrency}
            onChange={(event) => setCurrency(event.target.value)}
          >
            {currencies.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
      )}
      {costAvailable && !chartCosts.length && (
        <small>No {costSource} cost observations in this period.</small>
      )}
      <figure>
        <figcaption>
          Daily {costAvailable ? `${costSource} cost` : 'tokens'}
        </figcaption>
        {costAvailable && <small>{chartCurrency}</small>}
        <div
          className="engine-account-overview__chart"
          role="img"
          aria-label={`${engine} daily ${costAvailable ? `${costSource} cost` : 'tokens'} from ${data.window.from} to ${data.window.to} UTC`}
        >
          {chartRows.map(({ day }, index) => (
            <span
              key={day}
              title={`${day}: ${values[index] === undefined ? 'Not reported' : costAvailable ? amountLabel(values[index]!, chartCurrency, costSource) : values[index]?.toLocaleString()}`}
              data-unreported={values[index] === undefined || undefined}
              style={{
                height: `${Math.max(2, ((values[index] ?? 0) / peak) * 100)}%`,
              }}
            />
          ))}
        </div>
        <div className="engine-account-overview__axis">
          <span>{data.window.from}</span>
          <span>UTC</span>
          <span>{data.window.to}</span>
        </div>
      </figure>
      <details>
        <summary>Token breakdown & capture coverage</summary>
        <small>
          Totals include reported values only. Missing token categories and
          turns remain gaps.
        </small>
        <Facts
          rows={[
            ...(
              [
                'inputTokens',
                'outputTokens',
                'cacheReadTokens',
                'cacheWriteTokens',
              ] as const
            ).map((key, index): [string, string | undefined] => [
              [
                'Input tokens',
                'Output tokens',
                'Cache read tokens',
                'Cache write tokens',
              ][index]!,
              rows.some((row) => row[key] !== undefined)
                ? rows
                    .reduce((sum, row) => sum + (row[key] ?? 0), 0)
                    .toLocaleString()
                : undefined,
            ]),
            [
              'Usage receipts',
              rows
                .reduce((sum, row) => sum + row.receiptCount, 0)
                .toLocaleString(),
            ],
            [
              'Pricing',
              [...new Set(rows.map((row) => row.pricingStatus))].join(', '),
            ],
            [
              'Estimate sources',
              [
                ...new Set(
                  estimates
                    .map((item) => item.pricingSnapshotSource)
                    .filter(Boolean),
                ),
              ].join(', ') || undefined,
            ],
            [
              'Pricing snapshots',
              [
                ...new Set(estimates.map((item) => item.pricingSnapshotId)),
              ].join(', ') || undefined,
            ],
          ]}
        />
        {data.coverage.map((coverage, index) => (
          <Facts
            key={`${coverage.stationId}:${index}`}
            rows={[
              ['Capture status', coverage.state],
              ['Source freshness', coverage.freshness],
              [
                'Source observed through',
                formatDateTime(coverage.observedThrough, 'Not reported'),
              ],
              ['Source observed turns', coverage.observedTurnCount],
              ['Source turns with usage', coverage.usageReportedTurnCount],
              ['Source reason', coverage.reason],
              ['Dropped receipts', coverage.droppedReceiptCount],
              ...(coverage.providers
                ?.filter((provider) => provider.provider === engine)
                .flatMap((provider): FactRow[] => [
                  ['Provider capture', provider.state],
                  ['Observed turns', provider.observedTurnCount],
                  ['Turns with usage', provider.usageReportedTurnCount],
                  ['Freshness', provider.freshness],
                  [
                    'Observed through',
                    formatDateTime(provider.observedThrough, 'Not reported'),
                  ],
                  ['Reason', provider.reason],
                ]) ?? []),
            ]}
          />
        ))}
      </details>
      {partial && <small>Some activity is missing.</small>}
      <small>
        Reported and estimated costs are separate. Subscription allowance is not
        a bill.
      </small>
    </>
  );
}
