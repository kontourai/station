import type {
  EngineAccountUsage,
  EngineAccountUsageWindow,
} from '@kontourai/station-contracts/engine-accounts';
import { useModelConnectionsQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import {
  EngineAccountRequestError,
  engineAccountUsageQueryOptions,
} from '@kontourai/station-sdk/engine-accounts';
import { skipToken, useQuery } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAccessManagement } from '../../hooks/useCanManageAccess';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { savedKeyIsUsed } from '../../views/provider-settings/utils';
import { AccountWindows } from '../AccountWindows';
import { Button } from '../Button';
import { ErrorState, Skeleton } from '../state';
import './ChatUsageBase.css';

export type ChatUsageAccountBinding =
  | {
      kind: 'subscription';
      id: string;
      name: string;
      profileRef?: string | null;
    }
  | { kind: 'model'; id: string };

export type ChatAccountUsageView =
  | {
      /**
       * `unbound`: no account is bound to read; `restricted`: the reader
       * lacks `access:manage` (or the host refused the read as such).
       */
      status: 'restricted' | 'loading' | 'unbound';
      windows?: never;
      planLabel?: never;
    }
  | {
      /** The read failed for another reason; it can be tried again. */
      status: 'error';
      retry: () => void;
      windows?: never;
      planLabel?: never;
    }
  | {
      status: 'reported' | 'unreported';
      windows: EngineAccountUsageWindow[];
      planLabel?: string;
    };

export const ACCOUNT_ADMIN_ONLY = 'Visible to the Station admin';
/** The chat's engine is bound to no account: nothing to show anyone. */
export const ACCOUNT_UNBOUND = 'No account for this chat';

/** The allowance closest to running out, the one a chat runs into first. */
export function tightestWindow(
  windows: readonly EngineAccountUsageWindow[] | undefined,
): EngineAccountUsageWindow | undefined {
  return windows?.reduce<EngineAccountUsageWindow | undefined>(
    (tightest, window) =>
      !tightest || window.usedPercent > tightest.usedPercent
        ? window
        : tightest,
    undefined,
  );
}

/** "62% left": what remains of one allowance, never below zero. */
export function allowanceLeftText(window: EngineAccountUsageWindow): string {
  return `${Math.round(Math.max(0, 100 - window.usedPercent))}% left`;
}

function chatAccountUsageView(usage: EngineAccountUsage): ChatAccountUsageView {
  const windows = usage.status === 'ok' ? usage.windows : [];
  return {
    status: windows.length ? 'reported' : 'unreported',
    planLabel: usage.planLabel,
    windows,
  };
}

export function useChatAccountUsage(
  connectionId?: string,
  profileRef?: string | null,
): ChatAccountUsageView {
  const scope = useHostRequestAuthorityScope();
  const access = useAccessManagement(Boolean(connectionId));
  const allowed = access === 'allowed';
  const options =
    scope && connectionId && allowed
      ? engineAccountUsageQueryOptions(
          connectionId,
          profileRef ?? null,
          scope,
          true,
        )
      : ({
          queryKey: ['chat-account-usage-disabled'],
          queryFn: skipToken,
        } as const);
  const query = useQuery<EngineAccountUsage>(options);
  if (!connectionId) return { status: 'unbound' };
  if (access === 'pending') return { status: 'loading' };
  if (!allowed || !scope?.isCurrent()) return { status: 'restricted' };
  if (query.isError)
    // A 403 is the host saying the reader may not see it, not a failure.
    return query.error instanceof EngineAccountRequestError &&
      query.error.status === 403
      ? { status: 'restricted' }
      : { status: 'error', retry: () => void query.refetch() };
  if (query.isPending) return { status: 'loading' };
  return query.data
    ? chatAccountUsageView(query.data)
    : { status: 'restricted' };
}

export function ChatUsageAccount({
  scope,
  binding,
}: {
  scope: ApiRequestScope;
  binding: ChatUsageAccountBinding;
}) {
  return binding.kind === 'subscription' ? (
    <SubscriptionUsage binding={binding} />
  ) : (
    <ModelUsage scope={scope} id={binding.id} />
  );
}

function SubscriptionUsage({
  binding,
}: {
  binding: Extract<ChatUsageAccountBinding, { kind: 'subscription' }>;
}) {
  const usage = useChatAccountUsage(binding.id, binding.profileRef);
  const now = useCoarseNow(undefined, { enabled: usage.status === 'reported' });
  return (
    <section className="conversation-usage" aria-label="Account limits">
      <h4>{binding.name}</h4>
      {usage.status === 'restricted' ? (
        <p>{ACCOUNT_ADMIN_ONLY}</p>
      ) : usage.status === 'error' ? (
        <ErrorState
          variant="compact"
          title="Couldn't read account limits"
          action={<Button onClick={usage.retry}>Retry</Button>}
        />
      ) : usage.status === 'loading' ? (
        <Skeleton variant="line" aria-label="Reading account limits" />
      ) : usage.status === 'reported' ? (
        <>
          {usage.planLabel && <p>{usage.planLabel}</p>}
          <AccountWindows windows={usage.windows ?? []} now={now} />
          <p>Shared by every chat on this account.</p>
        </>
      ) : (
        <p>Account limits not reported</p>
      )}
    </section>
  );
}

function ModelUsage({ scope, id }: { scope: ApiRequestScope; id: string }) {
  const models = useModelConnectionsQuery({
    readTarget: { targetApiBase: scope.apiBase, requestScope: scope },
  });
  const connection = models.data?.find((item) => item.id === id);
  if (models.isLoading)
    return <Skeleton variant="line" aria-label="Reading provider" />;
  if (models.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load provider"
        action={<Button onClick={() => void models.refetch()}>Retry</Button>}
      />
    );
  return (
    <section className="conversation-usage" aria-label="Account limits">
      <h4>{connection?.name ?? 'Account limits'}</h4>
      <p>
        {connection &&
        (connection.type === 'bedrock' || savedKeyIsUsed(connection))
          ? 'Pay per use. No allowance to show.'
          : 'Account limits not reported'}
      </p>
    </section>
  );
}
