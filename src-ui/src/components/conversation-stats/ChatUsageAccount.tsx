import { useModelConnectionsQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useAccountAllowances } from '../../hooks/useAccountAllowances';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { savedKeyIsUsed } from '../../views/provider-settings/utils';
import { AccountWindows } from '../AccountWindows';
import { Button } from '../Button';
import { ErrorState, Skeleton } from '../state';

export type ChatUsageAccountBinding =
  | {
      kind: 'subscription';
      id: string;
      name: string;
      profileRef?: string | null;
    }
  | { kind: 'model'; id: string };

export function ChatUsageAccount({
  scope,
  binding,
}: {
  scope: ApiRequestScope;
  binding: ChatUsageAccountBinding;
}) {
  return binding.kind === 'subscription' ? (
    <SubscriptionUsage scope={scope} binding={binding} />
  ) : (
    <ModelUsage scope={scope} id={binding.id} />
  );
}

function SubscriptionUsage({
  scope,
  binding,
}: {
  scope: ApiRequestScope;
  binding: Extract<ChatUsageAccountBinding, { kind: 'subscription' }>;
}) {
  const [usage] = useAccountAllowances([{ ...binding, enabled: true }], scope);
  const now = useCoarseNow(undefined, { enabled: usage.windows.length > 0 });
  return (
    <section className="conversation-usage" aria-label="Account limits">
      <h4>
        {binding.name}
        {usage.accountLabel && usage.accountLabel !== 'Default'
          ? ` · ${usage.accountLabel}`
          : ''}
      </h4>
      {usage.restricted ? (
        <p>Visible to the Station admin</p>
      ) : usage.loading ? (
        <Skeleton variant="line" aria-label="Reading account limits" />
      ) : usage.unavailable ? (
        <ErrorState
          variant="compact"
          title="Couldn't load account limits"
          action={<Button onClick={usage.retry}>Retry</Button>}
        />
      ) : usage.windows.length ? (
        <>
          <p>Shared by every chat on this account.</p>
          <AccountWindows windows={usage.windows} now={now} />
        </>
      ) : (
        <p>{usage.reason ?? 'Account limits not reported'}</p>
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
    return <Skeleton variant="line" aria-label="Reading model connection" />;
  if (models.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load model connection"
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
