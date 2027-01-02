import {
  useEngineConnectionsQuery,
  useModelConnectionsQuery,
  useSetCredentialRecoveryAutomaticPolicyMutation,
} from '@kontourai/station-sdk';
import { useEngineAccountUsageQuery } from '@kontourai/station-sdk/engine-accounts';
import { Select } from '@kontourai/ui/react';
import { useId, useMemo } from 'react';
import { AccountWindows } from '../../components/AccountWindows';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { hostLabel } from '../../components/host-action/host-action-copy';
import { InlineLink } from '../../components/InlineLink';
import { AgentIcon } from '../../components/icons/AgentIcon';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { PageFrameActions } from '../../components/page-frame';
import { SettledOutcome, SWITCH_WORDS } from '../../components/SettledOutcome';
import { StatusChip } from '../../components/StatusChip';
import { Empty, Skeleton, SkeletonList } from '../../components/state';
import { Tag } from '../../components/Tag';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useEngineAccountSwitch } from '../../hooks/useEngineAccountSwitch';
import { accountSwitchWarning } from '../../hooks/useEngineRecovery';
import { describeStationFailure } from '../../utils/stationFailure';
import { useCustomizeDetailHeader } from '../CustomizeSectionFrame';
import { CustomizeDetailTitle } from '../customize/CustomizeDetailTitle';
import { accountsReadWords } from './provider-rows';
import { useSubscriptionProviders } from './useSubscriptionProviders';
import './SubscriptionPage.css';

type ApiScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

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
  const ref = account.ref;
  const signedIn = account.authState === 'authenticated';
  const usage = useEngineAccountUsageQuery(
    engineId,
    account.ref,
    scope,
    signedIn,
  );
  const data = signedIn && !usage.isError ? usage.data : undefined;
  const plan = [
    data?.planLabel,
    account.ref === null && account.label !== 'Default account'
      ? 'Default account'
      : undefined,
    signedIn
      ? undefined
      : account.authState === 'unknown'
        ? 'Status unavailable'
        : 'Signed out',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="subscription-account">
      <div className="subscription-account__head">
        <div className="subscription-account__who">
          <span className="subscription-account__name">{account.label}</span>
          {inUse && <Tag>{`In use by ${engineName}`}</Tag>}
          {plan && <span className="subscription-account__plan">{plan}</span>}
        </div>
        {!inUse && canSwitch && ref !== null && signedIn && (
          <Button
            size="sm"
            pending={switching}
            onClick={() => onUse(ref)}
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
        <AccountWindows windows={data.windows} now={now} />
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
  const {
    scope,
    accounts,
    known,
    active,
    recovery,
    canSwitch,
    apply,
    selected,
    choose,
    confirm,
  } = useEngineAccountSwitch(engineId);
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
  const policy = useSetCredentialRecoveryAutomaticPolicyMutation({
    requestScope: scope,
  });
  const selectId = useId();

  const { navigate } = useNavigation();
  const presentation = useDevicePresentation();
  const through = subscription?.through ?? 'this engine';
  const detail = useMemo(
    () => ({
      title: subscription ? (
        <CustomizeDetailTitle
          icon={
            <AgentIcon
              agent={{ name: subscription.through, slug: subscription.engine }}
              size={24}
            />
          }
          name={subscription.name}
          status={<StatusChip tone="positive">Signed in</StatusChip>}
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

  const automatic =
    !recovery.isError && recovery.data?.policy?.automatic === true;
  const failure = policy.error;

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
      <div className="page-columns">
        <div className="page-columns__main">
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
                {known.map((account) => (
                  <AccountCard
                    key={account.ref ?? 'default'}
                    engineId={engineId}
                    engineName={through}
                    account={account}
                    inUse={account.ref === active}
                    canSwitch={
                      canSwitch &&
                      (!apply.isPending || apply.ref === account.ref)
                    }
                    switching={apply.isPending && apply.ref === account.ref}
                    scope={scope}
                    onUse={choose}
                  />
                ))}
              </ul>
            )}
            {/* No action: trying again asks first, because it can cost money. */}
            <div className="settled-outcome-host">
              <SettledOutcome
                dismissible
                state={apply.state}
                words={SWITCH_WORDS}
              />
            </div>
            {failure && (
              <p className="subscription-page__failure" role="alert">
                {describeStationFailure(failure).body}
              </p>
            )}
            <p className="subscription-page__footnote">
              {through} reports these limits. Agents pinned to an account keep
              using it when you change the default.
            </p>
          </PageSection>
        </div>
        <aside className="page-columns__aside">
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
              onChange={(event) => {
                if (scope.isCurrent())
                  policy.mutate({
                    id: engineId,
                    automatic: event.target.value === 'automatic',
                  });
              }}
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
            <dl className="page-facts">
              <dt>Sign-in</dt>
              <dd>{`${through}, on ${hostLabel(presentation)}`}</dd>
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
        isOpen={!!selected}
        title={`Use ${selected?.label ?? 'this account'} for ${through}?`}
        message={accountSwitchWarning}
        confirmLabel="Check and switch"
        variant="warning"
        onConfirm={confirm}
        onCancel={() => choose(null)}
      />
    </div>
  );
}
