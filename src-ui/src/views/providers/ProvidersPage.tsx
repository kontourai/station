import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { isAutomaticCredentialRecoveryEnabled } from '@kontourai/station-contracts/connection-recovery';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import {
  useEngineConnectionsQuery,
  useFeaturePreviewsQuery,
  useGlobalKnowledgeStatusQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { useEffect, useRef } from 'react';
import { getPathForView } from '../../app-shell/routing';
import { AllowanceMeter } from '../../components/AllowanceMeter';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { AgentIcon } from '../../components/icons/AgentIcon';
import { BrandIcon } from '../../components/icons/BrandIcon';
import { LazyBoundary } from '../../components/LazyBoundary';
import { PageCallout } from '../../components/PageCallout';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import {
  Empty,
  ErrorState,
  Skeleton,
  SkeletonList,
} from '../../components/state';
import { Tag } from '../../components/Tag';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useEngineRecovery } from '../../hooks/useEngineRecovery';
import { allowancePercent } from '../../lib/accountAllowance';
import { joinNames } from '../../utils/joinNames';
import {
  deriveConnectionHealth,
  modelHealthInput,
} from '../connections-hub/connection-health';
import { connectionProblem } from '../connections-hub/connection-problems';
import type { ProviderConnection } from '../provider-settings/types';
import {
  accountAllowance,
  accountsReadWords,
  enginesRoutedThrough,
  keyFacts,
  modelsText,
  providerBrand,
  providerPillTone,
  providerTag,
  resetWords,
  type SubscriptionProvider,
  usedByWords,
} from './provider-rows';
import { useSubscriptionProviders } from './useSubscriptionProviders';
import './ProvidersPage.css';

const loadSpeechServices = () =>
  import('./SpeechServices').then(({ SpeechServices }) => ({
    default: SpeechServices,
  }));

let providerReturn: { entry: number; destination: string } | null = null;

function rememberProviderLink(destination: string) {
  providerReturn = { entry: navigationStore.getHistoryIndex(), destination };
}

/** A provider Station found on this computer and can add in one step. */
export interface DetectedProvider {
  type: string;
  name: string;
  label: string;
  detail: string;
}

type ApiScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/**
 * One account's allowance. A read Station cannot make shows why, in words,
 * and never a bar: an empty bar would say "nothing left". A refresh that
 * failed shows the failure, not the numbers read before it.
 */
function AccountAllowance({
  engineId,
  account,
  scope,
}: {
  engineId: string;
  account: { ref: string | null; label: string; authState: string };
  scope: ApiScope;
}) {
  const now = useCoarseNow(undefined, { intervalMs: 60_000, enabled: true });
  const signedIn = account.authState === 'authenticated';
  const unknown = account.authState === 'unknown';
  const usage = useEngineAccountUsageQuery(
    engineId,
    account.ref,
    scope,
    signedIn,
  );
  const allowance = accountAllowance(usage.data);
  const reset = resetWords(allowance?.resetsAt, now);
  return (
    <li className="provider-account">
      <span className="provider-account__name" title={account.label}>
        {account.label}
      </span>
      {!signedIn ? (
        <span className="provider-account__note">
          {unknown ? 'Status unavailable' : 'Signed out'}
        </span>
      ) : usage.isLoading ? (
        <Skeleton variant="line" className="provider-account__skeleton" />
      ) : usage.isError ? (
        <span className="provider-account__note">
          Limits could not be loaded.
        </span>
      ) : allowance ? (
        <>
          <AllowanceMeter left={allowance.left} label={allowance.windowLabel} />
          <span className="provider-account__left">
            {allowancePercent(allowance.left)} left{reset ? ` · ${reset}` : ''}
          </span>
        </>
      ) : (
        <span className="provider-account__note">
          Not visible to Station
          {usage.data?.status === 'unknown' ? `. ${usage.data.reason}` : ''}
        </span>
      )}
    </li>
  );
}

function SubscriptionRow({
  provider,
  scope,
}: {
  provider: SubscriptionProvider;
  scope: ApiScope;
}) {
  const accounts = useEngineAccountsQuery(provider.id, scope, true);
  const { recovery } = useEngineRecovery(provider.id);
  // Absence of the record, a refused or failed read (even one that kept its
  // earlier answer) and `automatic: false` all mean off.
  const switching =
    !recovery.isError &&
    isAutomaticCredentialRecoveryEnabled(recovery.data?.policy);
  const known = accounts.data?.accounts ?? [];
  const route = `/customize/providers/signed-in/${encodeURIComponent(provider.id)}`;
  return (
    <PageRow
      to={route}
      onNavigate={() => rememberProviderLink(route)}
      icon={
        <AgentIcon
          agent={{ name: provider.through, slug: provider.engine }}
          size={24}
        />
      }
      title={provider.name}
      description={`Signed in through ${provider.through}${switching ? ' · Station switches accounts when one runs out' : ''}`}
      status={<StatusChip tone="positive">Signed in</StatusChip>}
    >
      {accounts.isLoading ? (
        <SkeletonList count={1} withIcon={false} label="Reading accounts" />
      ) : accounts.isError ? (
        <p className="providers-page__note">
          {accountsReadWords(accounts.error)}
        </p>
      ) : (
        <ul className="provider-accounts">
          {known.map((account) => (
            <AccountAllowance
              key={account.ref ?? 'default'}
              engineId={provider.id}
              account={account}
              scope={scope}
            />
          ))}
        </ul>
      )}
      <p className="page-row__facts">
        <span>
          <span className="page-row__fact-label">Used by · </span>
          {provider.usedBy}
        </span>
      </p>
    </PageRow>
  );
}

function KeyProviderRow({
  provider,
  engines,
  searchesWithIt,
  onOpen,
}: {
  provider: ProviderConnection;
  engines: readonly AgentConnectionView[];
  searchesWithIt: boolean;
  onOpen: (id: string) => void;
}) {
  const health = deriveConnectionHealth(modelHealthInput(provider));
  const routed = enginesRoutedThrough(engines, provider.id);
  const tag = providerTag(provider, routed);
  const route = getPathForView({
    type: 'connections-model-edit',
    id: provider.id,
  })!;
  const problem = connectionProblem(health, {
    kind: 'provider',
    id: provider.id,
    name: provider.name,
    route,
  });
  const fix = problem?.fix.label ?? null;
  return (
    <PageRow
      to={route}
      onNavigate={() => rememberProviderLink(route)}
      icon={
        <BrandIcon
          name={provider.name}
          id={provider.type}
          icon={
            providerBrand(provider.type)
              ? `brand:${providerBrand(provider.type)}`
              : undefined
          }
          size={24}
        />
      }
      title={provider.name}
      tag={tag && <Tag>{tag}</Tag>}
      description={keyFacts(provider)}
      status={
        <StatusChip tone={providerPillTone(provider)}>
          {health.label}
        </StatusChip>
      }
      control={
        fix ? (
          <Button
            size="sm"
            variant="primary"
            aria-label={`${fix}, ${provider.name}`}
            onClick={() => onOpen(provider.id)}
          >
            {fix}
          </Button>
        ) : undefined
      }
    >
      <p className="page-row__facts">
        <span>{modelsText(provider, health)}</span>
        <span>
          <span className="page-row__fact-label">Used by · </span>
          {usedByWords(routed, searchesWithIt)}
        </span>
      </p>
    </PageRow>
  );
}

/**
 * Providers: what Station's engines run on, in two groups. Subscriptions are
 * signed in through an engine, which owns the sign-in, so Station only reads
 * what is left, one bar per account. Keys and local models are kept by
 * Station, one key or one address each.
 */
export function ProvidersPage({
  detected,
  addDisabled,
  onAddDetected,
  onOpenProvider,
}: {
  detected: readonly DetectedProvider[];
  addDisabled: boolean;
  onAddDetected: (provider: DetectedProvider) => void;
  onOpenProvider: (id: string) => void;
}) {
  const scope = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery();
  const previewOn = (id: string) =>
    previews.data?.some((p) => p.id === id && p.enabled) === true;
  // Speech tools belong to Local speech; direct servers to Station Voice.
  const speechPreviews = {
    local: previewOn('local-speech'),
    endpoints: previewOn('station-voice'),
  };
  const models = useModelConnectionsQuery();
  const engines = useEngineConnectionsQuery();
  const knowledge = useGlobalKnowledgeStatusQuery();
  const modelList = (models.data ?? []) as ProviderConnection[];
  const engineList = engines.data ?? [];
  const subscriptions = useSubscriptionProviders(engineList, modelList);
  const searchModelId = knowledge.data?.embedding?.id;
  const listRef = useRef<HTMLDivElement>(null);

  // The overview unmounts on the detail route. Match the original history
  // entry and its forward destination before focusing the new row element.
  useEffect(() => {
    const target = providerReturn;
    if (!target) return;
    // The page frame may still be tearing down the focused detail breadcrumb.
    const frame = requestAnimationFrame(() => {
      if (providerReturn !== target) return;
      if (
        target.entry !== navigationStore.getHistoryIndex() ||
        target.destination !== navigationStore.adjacentLocation(1)?.pathname ||
        document.activeElement !== document.body
      ) {
        providerReturn = null;
        return;
      }
      const link = [
        ...(listRef.current?.querySelectorAll<HTMLAnchorElement>('a[href]') ??
          []),
      ].find((row) => row.pathname === target.destination);
      if (
        link ||
        !(models.isLoading || engines.isLoading || subscriptions.pending)
      )
        providerReturn = null;
      link?.focus();
    });
    return () => cancelAnimationFrame(frame);
  });

  return (
    <div className="providers-page" ref={listRef}>
      {detected.map((found) => (
        <PageCallout
          key={found.type}
          calloutId={`provider-detected-${found.type}`}
          tone="info"
          ariaLabel={`${found.name} found ${currentDeviceNoun().onStationComputer}`}
          title={found.detail}
          action={
            <Button
              size="sm"
              disabled={addDisabled}
              title={
                addDisabled
                  ? 'A provider save is already in progress'
                  : undefined
              }
              onClick={() => onAddDetected(found)}
            >
              {found.label}
            </Button>
          }
        />
      ))}
      <PageGroup
        label="Subscriptions"
        description="You signed in to these through an engine. The engine owns the sign-in; Station reads what's left."
      >
        {engines.isLoading || subscriptions.pending ? (
          <SkeletonList count={2} label="Loading subscriptions" />
        ) : engines.isError ? (
          <ErrorState
            variant="compact"
            title="Couldn't read your subscriptions"
            description="Station could not ask its engines who is signed in."
            action={
              <Button size="sm" onClick={() => void engines.refetch()}>
                Retry
              </Button>
            }
          />
        ) : subscriptions.providers.length === 0 &&
          !subscriptions.unavailable ? (
          <Empty
            variant="compact"
            label="Nothing signed in yet"
            description="When you sign in to an engine such as Claude Code or Codex, its subscription shows here."
            action={
              <InlineLink
                to="/customize/engines"
                className="providers-page__action"
              >
                Open Engines
              </InlineLink>
            }
          />
        ) : (
          <div className="providers-page__stack">
            {scope && subscriptions.providers.length > 0 && (
              <PageGroupList>
                {subscriptions.providers.map((provider) => (
                  <SubscriptionRow
                    key={provider.id}
                    provider={provider}
                    scope={scope}
                  />
                ))}
              </PageGroupList>
            )}
            {subscriptions.unavailable && (
              <ErrorState
                variant="compact"
                title="Accounts could not be loaded."
                description={`Station could not ask ${joinNames(
                  subscriptions.unavailableEngineIds.map(
                    (id) =>
                      engineList.find((engine) => engine.id === id)?.name ?? id,
                  ),
                )} who is signed in.`}
                action={
                  <Button size="sm" onClick={subscriptions.retry}>
                    Retry
                  </Button>
                }
              />
            )}
          </div>
        )}
      </PageGroup>
      <PageGroup
        label="Keys and local models"
        description="Station keeps these. Each one is a key or an address you added."
      >
        {models.isLoading ? (
          <SkeletonList count={2} label="Loading keys and local models" />
        ) : models.error ? (
          <ErrorState
            variant="compact"
            title="Couldn't read your keys and local models"
            description="Station could not read its saved providers."
            action={
              <Button size="sm" onClick={() => void models.refetch()}>
                Retry
              </Button>
            }
          />
        ) : modelList.length === 0 ? (
          <Empty
            variant="compact"
            label="Nothing added yet"
            description="Keys and local models you add show here."
          />
        ) : (
          <PageGroupList>
            {modelList.map((provider) => (
              <KeyProviderRow
                key={provider.id}
                provider={provider}
                engines={engineList}
                searchesWithIt={searchModelId === provider.id}
                onOpen={onOpenProvider}
              />
            ))}
          </PageGroupList>
        )}
      </PageGroup>
      {(speechPreviews.local || speechPreviews.endpoints) && (
        <LazyBoundary
          key={scope?.authorityKey}
          load={loadSpeechServices}
          pending={<Skeleton variant="line" />}
          componentProps={{ scope, ...speechPreviews }}
        />
      )}
      <p className="providers-page__note">
        Pick a provider and account per engine on its page. Station only
        switches accounts if you turn that on for an engine.
      </p>
    </div>
  );
}
