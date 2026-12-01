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

/**
 * The subscriptions, and whether every proxied engine's own accounts have been
 * read yet. An engine that connects through a proxy key shares its sign-in
 * readiness cell with the key, so Station reads its accounts before calling it
 * a subscription. The Providers page and the Customize list's count both ask
 * here, so they cannot disagree.
 */
export function useSubscriptionProviders(
  engines: readonly AgentConnectionView[],
  models: readonly Pick<ProviderConnection, 'id' | 'name'>[],
): { providers: SubscriptionProvider[]; pending: boolean } {
  const scope = useHostRequestAuthorityScope();
  const candidates = proxiedSignInCandidates(engines);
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
    if (!scope || !read || read.isError) byEngine.set(id, 'not-signed-in');
    else if (!data) byEngine.set(id, 'pending');
    else
      byEngine.set(
        id,
        data.accounts.some((account) => account.authState === 'authenticated')
          ? 'signed-in'
          : 'not-signed-in',
      );
  });
  return {
    providers: subscriptionProviders(
      engines,
      models,
      (id) => byEngine.get(id) ?? 'not-signed-in',
    ),
    pending: [...byEngine.values()].includes('pending'),
  };
}
