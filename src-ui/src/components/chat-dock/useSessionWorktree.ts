import { getSessionWorktreeSettlement } from '@kontourai/station-sdk/worktree-settlement';
import { useQuery } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

export function useWorktreeRequest(conversationId: string | undefined) {
  const scope = useHostRequestAuthorityScope();
  return {
    scope,
    key: [
      'session-worktree',
      scope?.apiBase,
      scope?.authorityKey,
      conversationId,
    ],
    enabled: !!scope?.isCurrent() && !!conversationId,
  };
}

export function useSessionWorktreeFacts(conversationId: string | undefined) {
  const { scope, key, enabled } = useWorktreeRequest(conversationId);
  return useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      getSessionWorktreeSettlement(scope!.apiBase, conversationId!, {
        signal,
        requestScope: scope!,
      }),
    enabled,
    retry: false,
    retryOnMount: false,
  });
}
