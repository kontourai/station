import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { engineAccountsQueryOptions } from '@kontourai/station-sdk/engine-accounts';
import { useQueries } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import type { ProviderConnection } from '../provider-settings/types';
import {
  type NativeSignIn,
  proxiedSignInCandidates,
  type SubscriptionProvider,
  subscriptionProviders,
} from './provider-rows';

/** An account read the server refused: this person may not manage sign-ins. */
function refused(error: unknown): boolean {
  const status =
    error instanceof Error ? (error as { status?: number }).status : undefined;
  return status === 401 || status === 403;
}

/**
 * The subscriptions, and what is still unknown about them. An engine that
 * connects through a proxy key shares its sign-in readiness cell with the key,
 * so Station reads its accounts before calling it a subscription. A read that
 * answered with no signed-in account, or was refused, leaves the engine out
 * for good; a read still pending, or one that failed for any other reason
 * (`unavailable`), leaves it unknown, and `retry` asks again.
 *
 * The Providers page and the Customize list's count both ask here, so they
 * cannot disagree. Pass `enabled: false` from a view that draws neither: it
 * then makes no account request.
 */
export function useSubscriptionProviders(
  engines: readonly AgentConnectionView[],
  models: readonly Pick<ProviderConnection, 'id' | 'name'>[],
  { enabled = true }: { enabled?: boolean } = {},
): {
  providers: SubscriptionProvider[];
  pending: boolean;
  unavailable: boolean;
  /** The engines whose account read failed, so a notice can name them. */
  unavailableEngineIds: string[];
  retry: () => void;
} {
  const scope = useHostRequestAuthorityScope();
  const candidates = enabled ? proxiedSignInCandidates(engines) : [];
  const reads = useQueries({
    queries: candidates.map((id) =>
      engineAccountsQueryOptions(
        id,
        scope ?? { apiBase: '', authorityKey: '' },
        Boolean(scope),
      ),
    ),
  });
  const byEngine = new Map<string, NativeSignIn>();
  candidates.forEach((id, index) => {
    const read = reads[index];
    const data = read && 'data' in read ? read.data : undefined;
    if (!scope || !read) byEngine.set(id, 'not-signed-in');
    else if (read.isError)
      byEngine.set(id, refused(read.error) ? 'not-signed-in' : 'unavailable');
    else if (!data) byEngine.set(id, 'pending');
    else
      byEngine.set(
        id,
        data.accounts.some((account) => account.authState === 'authenticated')
          ? 'signed-in'
          : 'not-signed-in',
      );
  });
  const states = [...byEngine.values()];
  return {
    providers: subscriptionProviders(
      engines,
      models,
      (id) => byEngine.get(id) ?? 'not-signed-in',
    ),
    pending: states.includes('pending'),
    unavailable: states.includes('unavailable'),
    unavailableEngineIds: candidates.filter(
      (id) => byEngine.get(id) === 'unavailable',
    ),
    retry: () => {
      for (const read of reads) if (read.isError) void read.refetch();
    },
  };
}
