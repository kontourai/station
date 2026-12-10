import type { EngineAccountUsageWindow } from '@kontourai/station-contracts/engine-accounts';
import {
  useEngineConnectionsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  engineAccountsQueryOptions,
  engineAccountUsageQueryOptions,
} from '@kontourai/station-sdk/engine-accounts';
import { useQueries } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useIsMobile } from '../../hooks/useIsMobile';
import { resetWords } from '../../views/providers/provider-rows';
import { useSubscriptionProviders } from '../../views/providers/useSubscriptionProviders';
import { AllowanceMeter } from '../AllowanceMeter';
import { Button } from '../Button';
import { InlineLink } from '../InlineLink';
import { ChartGlyph } from '../icons/Glyph';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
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
  const accountReads = useQueries({
    queries: providers.map(({ id, engine, engineOn }) =>
      engineAccountsQueryOptions(id, scope, engineOn && engine !== 'muse'),
    ),
  });
  const activeAccounts = accountReads.map(({ isSuccess, data }) =>
    isSuccess
      ? data.accounts.find(({ ref }) => ref === data.activeProfileRef)
      : undefined,
  );
  const usageReads = useQueries({
    queries: providers.map(({ id, engine, engineOn }, index) =>
      engineAccountUsageQueryOptions(
        id,
        activeAccounts[index]?.ref ?? null,
        scope,
        engineOn &&
          engine !== 'muse' &&
          activeAccounts[index]?.authState === 'authenticated',
      ),
    ),
  });
  const subscriptionsWithUsage = providers.map((provider, index) => {
    const accounts = accountReads[index];
    const usage = usageReads[index];
    const account = activeAccounts[index];
    const canRead =
      provider.engineOn &&
      provider.engine !== 'muse' &&
      account?.authState === 'authenticated';
    const report = canRead && usage.isSuccess ? usage.data : undefined;
    return {
      ...provider,
      accountLabel: account?.label,
      loading:
        provider.engineOn &&
        (accounts.isLoading || (canRead && usage.isLoading)),
      unavailable:
        provider.engineOn && (accounts.isError || (canRead && usage.isError)),
      windows: report?.status === 'ok' ? report.windows : [],
      reason: !provider.engineOn
        ? 'Engine is off'
        : report?.status === 'unknown'
          ? report.reason
          : undefined,
      retry: () =>
        void (accounts.isError ? accounts.refetch() : usage.refetch()),
    };
  });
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

export function UsageStatusCapsule({ scope }: { scope: ApiRequestScope }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  const isMobile = useIsMobile();
  const now = useCoarseNow(undefined, { enabled: open, intervalMs: 60_000 });
  const { subscriptions, models, loading, unavailable, retry } =
    useAllowances(scope);
  const low = subscriptions.some(({ windows }) =>
    windows.some(({ usedPercent }) => usedPercent > 90),
  );

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="app-toolbar__icon-btn header-usage__trigger"
        aria-label={low ? 'Usage, allowance below 10%' : 'Usage'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <StatusChipFrame tone={low ? 'caution' : 'neutral'}>
          <ChartGlyph />
          {!isMobile && <span>Usage</span>}
        </StatusChipFrame>
      </button>
      {open && (
        <ResponsiveDialogSurface
          layer="popover"
          ariaLabel="Provider allowances"
          anchorRef={trigger}
          overlayClassName="composer-popover-overlay composer-popover-overlay--end"
          panelClassName="composer-popover-panel"
          onClose={close}
        >
          <ResponsiveDialogHeader
            title="Provider allowances"
            closeLabel="Close provider allowances"
            onClose={close}
          />
          <div className="header-usage__body content-stack">
            {loading && (
              <Skeleton variant="line" aria-label="Reading providers" />
            )}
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
            {!loading &&
              !unavailable &&
              !subscriptions.length &&
              !models.length && <Empty label="Connect a provider" />}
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
                      <AllowanceWindow
                        key={window.id}
                        window={window}
                        now={now}
                      />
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
            <InlineLink to="/customize/providers" onNavigate={close}>
              Open Providers
            </InlineLink>
          </div>
        </ResponsiveDialogSurface>
      )}
    </>
  );
}
