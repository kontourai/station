import type { EngineAccountUsageWindow } from '@kontourai/station-contracts/engine-accounts';
import {
  useEngineConnectionsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useAccountAllowances } from '../../hooks/useAccountAllowances';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { resetWords } from '../../views/providers/provider-rows';
import { useSubscriptionProviders } from '../../views/providers/useSubscriptionProviders';
import { AllowanceMeter } from '../AllowanceMeter';
import { Button } from '../Button';
import { InlineLink } from '../InlineLink';
import { StatusChipFrame } from '../StatusChipFrame';
import { Empty, ErrorState, Skeleton } from '../state';
import './UsageStatusCapsule.css';

function useAllowances(scope: ApiRequestScope) {
  const readTarget = { targetApiBase: scope.apiBase, requestScope: scope };
  const engines = useEngineConnectionsQuery({ readTarget });
  const models = useModelConnectionsQuery({ readTarget });
  const subscriptions = useSubscriptionProviders(
    engines.isSuccess ? engines.data : [],
    models.data ?? [],
  );
  const providers = subscriptions.providers.map((provider) => ({
    ...provider,
    engineOn:
      engines.data?.some(({ id, enabled }) => id === provider.id && enabled) ===
      true,
  }));
  const allowances = useAccountAllowances(
    providers.map(({ id, engine, engineOn }) => ({
      id,
      enabled: engineOn && engine !== 'muse',
    })),
    scope,
  );
  const subscriptionsWithUsage = providers.map((provider, index) => ({
    ...provider,
    ...allowances[index],
    reason: provider.engineOn ? allowances[index].reason : 'Engine is off',
  }));
  return {
    subscriptions: subscriptionsWithUsage,
    models: models.isSuccess ? models.data : [],
    loading: engines.isLoading || models.isLoading || subscriptions.pending,
    unavailable: engines.isError || models.isError || subscriptions.unavailable,
    retry: () => {
      if (engines.isError) void engines.refetch();
      if (models.isError) void models.refetch();
      subscriptions.retry();
    },
  };
}

function AllowanceWindow({
  window,
  now,
}: {
  window: EngineAccountUsageWindow;
  now: number;
}) {
  const left = Math.max(0, 100 - window.usedPercent);
  const leftText = `${left.toLocaleString(undefined, { maximumFractionDigits: 2 })}% left`;
  const reset = resetWords(window.resetsAt, now);
  return (
    <div className="header-usage__window">
      <span>{window.label}</span>
      <span>
        {leftText}
        {reset ? (
          <>
            {' '}
            · <time dateTime={window.resetsAt}>{reset}</time>
          </>
        ) : null}
      </span>
      <AllowanceMeter left={left} leftText={leftText} label={window.label} />
    </div>
  );
}

export default function HeaderAllowanceStatus({
  scope,
  warningId,
  onNavigate,
}: {
  scope: ApiRequestScope;
  warningId?: string;
  onNavigate?: () => void;
}) {
  const now = useCoarseNow(undefined, {
    enabled: !warningId,
    intervalMs: 60_000,
  });
  const { subscriptions, models, loading, unavailable, retry } =
    useAllowances(scope);
  if (warningId) {
    const low = subscriptions.some(({ windows }) =>
      windows.some(({ usedPercent }) => usedPercent > 90),
    );
    return low ? (
      <StatusChipFrame tone="caution">
        <span id={warningId} className="sr-only">
          Allowance below 10%
        </span>
        <span aria-hidden="true" title="Allowance below 10%">
          !
        </span>
      </StatusChipFrame>
    ) : null;
  }
  return (
    <section
      className="header-usage__body content-stack"
      aria-label="Provider allowances"
    >
      <strong>Provider allowances</strong>
      {loading && <Skeleton variant="line" aria-label="Reading providers" />}
      {unavailable && (
        <ErrorState
          variant="compact"
          title="Some providers could not be read"
          action={
            <Button size="sm" onClick={retry}>
              Retry
            </Button>
          }
        />
      )}
      {!loading && !unavailable && !subscriptions.length && !models.length && (
        <Empty label="Connect a provider" />
      )}
      {subscriptions.map(
        ({
          id,
          name,
          accountLabel,
          loading,
          unavailable,
          windows,
          reason,
          retry,
        }) => (
          <section key={id} className="content-stack" aria-label={name}>
            <strong>
              {name}
              {accountLabel && accountLabel !== 'Default'
                ? ` · ${accountLabel}`
                : ''}
            </strong>
            {loading ? (
              <Skeleton variant="line" aria-label="Reading allowance" />
            ) : unavailable ? (
              <ErrorState
                variant="compact"
                title="Allowance could not be read"
                action={
                  <Button size="sm" onClick={retry}>
                    Retry
                  </Button>
                }
              />
            ) : windows.length ? (
              windows.map((window) => (
                <AllowanceWindow key={window.id} window={window} now={now} />
              ))
            ) : (
              <span>{reason ?? 'Allowance not reported'}</span>
            )}
          </section>
        ),
      )}
      {models.map(({ id, name }) => (
        <div key={id} className="header-usage__window">
          <strong>{name}</strong>
          <span>Allowance not reported</span>
        </div>
      ))}
      <InlineLink to="/customize/providers" onNavigate={onNavigate}>
        Open Providers
      </InlineLink>
    </section>
  );
}
