import {
  useApplyCredentialProfileMutation,
  useCredentialRecoveryQuery,
  useEngineConnectionsQuery,
  useModelConnectionsQuery,
  useSetCredentialRecoveryAutomaticPolicyMutation,
} from '@kontourai/station-sdk';
import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { Select } from '@kontourai/ui/react';
import { useId, useMemo, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { AllowanceMeter } from '../../components/AllowanceMeter';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { AgentIcon } from '../../components/icons/AgentIcon';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { PageFrameActions } from '../../components/page-frame';
import { StatusChip } from '../../components/StatusChip';
import { Empty, Skeleton, SkeletonList } from '../../components/state';
import { Tag } from '../../components/Tag';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { describeStationFailure } from '../../utils/stationFailure';
import { useCustomizeDetailHeader } from '../CustomizeSectionFrame';
import { ProviderHeading } from './ProviderHeading';
import { accountsReadWords, resetWords } from './provider-rows';
import { useSubscriptionProviders } from './useSubscriptionProviders';
import './SubscriptionPage.css';

type ApiScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/** "38" left in a window, as the provider reported it. */
function leftOf(usedPercent: number): number {
  return Math.min(100, Math.max(0, Math.round(100 - usedPercent)));
}

/**
 * One account: its name and plan, who uses it, and one bar for each window the
 * provider reports ("5-hour limit", "Weekly limit") with when it resets. A read
 * Station cannot make says why, in words, and never draws an empty bar.
 */
function AccountCard({
  engineId,
  engineName,
  account,
  inUse,
  canSwitch,
  switching,
  scope,
  onUse,
}: {
  engineId: string;
  engineName: string;
  account: { ref: string | null; label: string; authState: string };
  inUse: boolean;
  /** This engine can take another account, and this one is not it. */
  canSwitch: boolean;
  switching: boolean;
  scope: ApiScope;
  onUse: (ref: string) => void;
}) {
  const now = useCoarseNow(undefined, { intervalMs: 60_000, enabled: true });
  const signedIn = account.authState === 'authenticated';
  const usage = useEngineAccountUsageQuery(
    engineId,
    account.ref,
    scope,
    signedIn,
  );
  const data = usage.data;
  return (
    <li className="subscription-account">
      <div className="subscription-account__head">
        <div className="subscription-account__who">
          <span className="subscription-account__name">{account.label}</span>
          {inUse && <Tag>{`In use by ${engineName}`}</Tag>}
          <span className="subscription-account__plan">
            {[
              data?.planLabel,
              account.ref === null ? 'Default account' : undefined,
              !signedIn
                ? account.authState === 'unknown'
                  ? 'Status unavailable'
                  : 'Signed out'
                : undefined,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        {!inUse && canSwitch && account.ref !== null && signedIn && (
          <Button
            size="sm"
            pending={switching}
            onClick={() => onUse(account.ref as string)}
            aria-label={`Use ${account.label} for ${engineName}`}
          >
            Use for {engineName}
          </Button>
        )}
      </div>
      {!signedIn ? null : usage.isLoading ? (
        <Skeleton variant="line" className="subscription-account__skeleton" />
      ) : usage.isError ? (
        <p className="subscription-account__note">
          Limits could not be loaded.
        </p>
      ) : data?.status === 'ok' && data.windows.length > 0 ? (
        <ul className="subscription-account__windows">
          {data.windows.map((window) => {
            const left = leftOf(window.usedPercent);
            const reset = resetWords(window.resetsAt, now);
            return (
              <li key={window.id}>
                <span className="subscription-account__window-label">
                  {window.label}
                </span>
                <span className="subscription-account__left">{left}% left</span>
                <AllowanceMeter left={left} label={window.label} />
                <span className="subscription-account__reset">
                  {reset
                    ? reset.charAt(0).toUpperCase() + reset.slice(1)
                    : 'No reset time reported'}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="subscription-account__note">
          Not visible to Station
          {data?.status === 'unknown' ? `. ${data.reason}` : '.'}
        </p>
      )}
    </li>
  );
}

/**
 * A subscription provider: an engine's own sign-in. The engine owns it, so
 * Station only reads what is left on each account, one bar per window and
 * never a total, and offers the two choices it can honour: which account the
 * engine uses, and whether Station switches when one runs out (off unless
 * turned on).
 */
export function SubscriptionPage({ engineId }: { engineId: string }) {
  const scope = useHostRequestAuthorityScope();
  const engines = useEngineConnectionsQuery();
  const models = useModelConnectionsQuery();
  const engineList = engines.data ?? [];
  const subscriptions = useSubscriptionProviders(
    engineList,
    (models.data ?? []) as Array<{ id: string; name: string }>,
  );
  const subscription = subscriptions.providers.find(
    (entry) => entry.id === engineId,
  );
  const accounts = useEngineAccountsQuery(
    engineId,
    scope ?? { apiBase: '', authorityKey: '' },
    Boolean(scope),
  );
  const recovery = useCredentialRecoveryQuery(engineId);
  const apply = useApplyCredentialProfileMutation();
  const policy = useSetCredentialRecoveryAutomaticPolicyMutation();
  const [toUse, setToUse] = useState<string | null>(null);
  const selectId = useId();

  const { navigate } = useNavigation();
  const through = subscription?.through ?? 'this engine';
  const detail = useMemo(
    () => ({
      title: subscription ? (
        <ProviderHeading
          icon={
            <AgentIcon
              agent={{ name: subscription.through, slug: subscription.engine }}
              size={24}
            />
          }
          name={subscription.name}
          pill={<StatusChip tone="positive">Signed in</StatusChip>}
        />
      ) : (
        'Subscription'
      ),
      subtitle: subscription
        ? `Signed in through ${subscription.through}. ${subscription.through} keeps the sign-in; Station uses it to read what's left on each account.`
        : undefined,
    }),
    [subscription],
  );
  useCustomizeDetailHeader(detail);

  if (engines.isLoading || subscriptions.pending)
    return <SkeletonList count={2} label="Loading subscription" />;
  if (!subscription || !scope)
    return (
      <Empty
        variant="compact"
        label="This subscription isn't signed in"
        description="Sign in to the engine and it shows here."
        action={
          <InlineLink to="/customize/providers">Back to Providers</InlineLink>
        }
      />
    );

  const active = recovery.data?.application.activeProfileRef;
  const canSwitch =
    !recovery.isError &&
    recovery.data?.application.capability === 'restart_resume';
  const automatic = recovery.data?.policy.automatic === true;
  const named = accounts.data?.accounts ?? [];
  const failure = apply.error ?? policy.error;

  return (
    <div className="subscription-page">
      <PageFrameActions>
        <ActionRow
          overflowLabel="More subscription actions"
          primary={
            <Button
              onClick={() =>
                navigate(`/customize/engines/${encodeURIComponent(engineId)}`)
              }
            >
              Add account
            </Button>
          }
        />
      </PageFrameActions>
      <div className="subscription-page__columns">
        <div className="subscription-page__main">
          <PageSection title="Accounts" headingAs="h2">
            {accounts.isLoading ? (
              <SkeletonList
                count={2}
                withIcon={false}
                label="Reading accounts"
              />
            ) : accounts.isError ? (
              <p className="subscription-account__note">
                {accountsReadWords(accounts.error)}{' '}
                <Button
                  size="sm"
                  variant="ghost"
                  tone="link"
                  onClick={() => void accounts.refetch()}
                >
                  Retry
                </Button>
              </p>
            ) : (
              <ul className="subscription-accounts">
                {named.map((account) => (
                  <AccountCard
                    key={account.ref ?? 'default'}
                    engineId={engineId}
                    engineName={through}
                    account={account}
                    inUse={
                      active ? account.ref === active : account.ref === null
                    }
                    canSwitch={canSwitch}
                    switching={
                      apply.isPending && apply.variables?.ref === account.ref
                    }
                    scope={scope}
                    onUse={setToUse}
                  />
                ))}
              </ul>
            )}
            {failure && (
              <p className="subscription-page__failure" role="alert">
                {describeStationFailure(failure).body}
              </p>
            )}
            <p className="subscription-page__footnote">
              Switching the account changes it for every {through} chat on this
              Station. {through} reports these numbers; Station doesn't estimate
              them.
            </p>
          </PageSection>
        </div>
        <aside className="subscription-page__aside">
          <PageSection title="Used by" headingAs="h2">
            <PageRow
              icon={
                <AgentIcon
                  agent={{ name: through, slug: subscription.engine }}
                  size={24}
                />
              }
              title={through}
              description={
                subscription.usedBy === through
                  ? undefined
                  : subscription.usedBy
              }
            />
          </PageSection>
          <PageSection title="When an account runs out" headingAs="h2">
            <label className="editor-label" htmlFor={selectId}>
              Switch to another account
            </label>
            <Select
              id={selectId}
              value={automatic ? 'automatic' : 'ask'}
              disabled={!canSwitch || policy.isPending}
              onChange={(event) =>
                policy.mutate({
                  id: engineId,
                  automatic: event.target.value === 'automatic',
                })
              }
            >
              <option value="ask">Ask me</option>
              <option value="automatic">Automatically</option>
            </Select>
            <p className="subscription-page__footnote">
              {canSwitch
                ? 'Today Station shows a banner in the chat and you choose. Automatic switching is off unless you turn it on.'
                : `${through} can't switch accounts from here.`}
            </p>
          </PageSection>
          <PageSection title="Details" headingAs="h2">
            <dl className="subscription-page__facts">
              <dt>Sign-in</dt>
              <dd>{through}, on this computer</dd>
              <dt>Ways in</dt>
              <dd>
                An API key is a separate provider.{' '}
                <InlineLink to="/customize/providers/new">Add it</InlineLink>
              </dd>
            </dl>
          </PageSection>
        </aside>
      </div>
      <ConfirmModal
        isOpen={toUse !== null}
        title={`Use this account for ${through}?`}
        message={`This changes the account for every ${through} chat on this Station.`}
        confirmLabel="Use account"
        onConfirm={() => {
          if (toUse)
            apply.mutate({ id: engineId, ref: toUse, confirmed: true });
          setToUse(null);
        }}
        onCancel={() => setToUse(null)}
      />
    </div>
  );
}
