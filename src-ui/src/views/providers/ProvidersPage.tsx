import { isAutomaticCredentialRecoveryEnabled } from '@kontourai/station-contracts/connection-recovery';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import {
  useCredentialRecoveryQuery,
  useEngineConnectionsQuery,
  useGlobalKnowledgeStatusQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import {
  useEngineAccountsQuery,
  useEngineAccountUsageQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { Badge } from '@kontourai/ui/react';
import type { ReactNode } from 'react';
import { getPathForView } from '../../app-shell/routing';
import { AllowanceMeter } from '../../components/AllowanceMeter';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { AgentIcon } from '../../components/icons/AgentIcon';
import { BrandIcon } from '../../components/icons/BrandIcon';
import { PageCallout } from '../../components/PageCallout';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { StatusPill } from '../../components/StatusPill';
import {
  Empty,
  ErrorState,
  Skeleton,
  SkeletonList,
} from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import {
  type ConnectionHealth,
  deriveConnectionHealth,
  modelHealthInput,
} from '../connections-hub/connection-health';
import { connectionProblem } from '../connections-hub/connection-problems';
import type { ProviderConnection } from '../provider-settings/types';
import {
  accountAllowance,
  enginesRoutedThrough,
  keyFacts,
  modelsText,
  providerFixLabel,
  providerTag,
  resetWords,
  type SubscriptionProvider,
  subscriptionProviders,
  usedByWords,
} from './provider-rows';
import './ProvidersPage.css';

/** A provider Station found on this computer and can add in one step. */
export interface DetectedProvider {
  type: string;
  name: string;
  label: string;
  detail: string;
}

type ApiScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/** The row's whole surface opens its page; its own action sits above that. */
function RowLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <InlineLink to={to} className="provider-row__link">
      {children}
    </InlineLink>
  );
}

/**
 * One account's allowance. A read Station cannot make shows why, in words,
 * and never a bar: an empty bar would say "nothing left".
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
      <span className="provider-account__name">{account.label}</span>
      {!signedIn ? (
        <span className="provider-account__note">Signed out</span>
      ) : usage.isLoading ? (
        <Skeleton variant="line" className="provider-account__skeleton" />
      ) : allowance ? (
        <>
          <AllowanceMeter left={allowance.left} label={allowance.windowLabel} />
          <span className="provider-account__left">
            {allowance.left}% left{reset ? ` · ${reset}` : ''}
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
  const recovery = useCredentialRecoveryQuery(provider.id);
  // Absence of the record, a refused read and `automatic: false` all mean off.
  const switching = isAutomaticCredentialRecoveryEnabled(recovery.data?.policy);
  const known = accounts.data?.accounts ?? [];
  return (
    <PageRow
      className="provider-row"
      title={
        <>
          <AgentIcon
            agent={{ name: provider.through, slug: provider.engine }}
            size={24}
          />
          <RowLink to={`/customize/engines/${encodeURIComponent(provider.id)}`}>
            {provider.name}
          </RowLink>
        </>
      }
      description={`Signed in through ${provider.through}${switching ? ' · switches accounts when one runs out' : ''}`}
      status={<StatusPill tone="positive">Signed in</StatusPill>}
    >
      {accounts.isLoading ? (
        <SkeletonList count={1} withIcon={false} label="Reading accounts" />
      ) : accounts.isError ? (
        <p className="provider-row__meta">
          Not visible to Station. Accounts are read with permission to manage
          sign-ins.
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
      <p className="provider-row__meta">
        <span>
          <span className="provider-row__meta-label">Used by · </span>
          {provider.usedBy}
        </span>
      </p>
    </PageRow>
  );
}

function pillTone(
  health: ConnectionHealth,
): 'positive' | 'caution' | 'neutral' {
  if (health.verdict === 'ready') return 'positive';
  return health.needsAttention ? 'caution' : 'neutral';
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
  const fix = problem ? providerFixLabel(provider, problem.fix, health) : null;
  return (
    <PageRow
      className="provider-row"
      title={
        <>
          <BrandIcon
            name={provider.name}
            id={provider.type}
            identiconSeed={`provider:${provider.id}`}
            size={24}
          />
          <RowLink to={route}>{provider.name}</RowLink>
          {tag && <Badge value={tag} tone="neutral" />}
        </>
      }
      description={keyFacts(provider)}
      status={<StatusPill tone={pillTone(health)}>{health.label}</StatusPill>}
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
      <p className="provider-row__meta">
        <span>{modelsText(provider, health)}</span>
        <span>
          <span className="provider-row__meta-label">Used by · </span>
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
  const models = useModelConnectionsQuery();
  const engines = useEngineConnectionsQuery();
  const knowledge = useGlobalKnowledgeStatusQuery();
  const modelList = (models.data ?? []) as ProviderConnection[];
  const engineList = engines.data ?? [];
  const subscriptions = subscriptionProviders(engineList);
  const searchModelId = knowledge.data?.embedding?.id;

  return (
    <div className="providers-page content-stack">
      {detected.map((found) => (
        <PageCallout
          key={found.type}
          calloutId={`provider-detected-${found.type}`}
          tone="info"
          ariaLabel={`${found.name} found on this computer`}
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
      <PageSection
        title="Subscriptions"
        description="You signed in to these through an engine. The engine owns the sign-in; Station reads what's left."
      >
        {engines.isLoading ? (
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
        ) : subscriptions.length === 0 ? (
          <Empty
            variant="compact"
            label="Nothing signed in yet"
            description="Sign in to Claude Code or Codex and it appears here."
            action={
              <InlineLink
                to="/customize/engines"
                className="providers-page__link"
              >
                Open Engines
              </InlineLink>
            }
          />
        ) : (
          scope &&
          subscriptions.map((provider) => (
            <SubscriptionRow
              key={provider.id}
              provider={provider}
              scope={scope}
            />
          ))
        )}
      </PageSection>
      <PageSection
        title="Keys and local models"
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
            description="Add a provider to give Station's own engine a model."
            action={
              <InlineLink
                to="/customize/providers/new"
                className="providers-page__link"
              >
                Add a provider
              </InlineLink>
            }
          />
        ) : (
          modelList.map((provider) => (
            <KeyProviderRow
              key={provider.id}
              provider={provider}
              engines={engineList}
              searchesWithIt={searchModelId === provider.id}
              onOpen={onOpenProvider}
            />
          ))
        )}
      </PageSection>
      <p className="providers-page__note">
        Pick a provider and account per engine on its page. Station only
        switches accounts if you turn that on for an engine.
      </p>
    </div>
  );
}
