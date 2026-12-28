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

const CLEANUP_POLL_MS = 5_000;
/** How long after a Session's end Station may still be looking at its copy. */
const CLEANUP_WINDOW_MS = 2 * 60_000;

/**
 * `endedAt`: when the chat's Session ended. What became of its copy is known
 * a moment later, so it is asked again for a while, and only then.
 */
export function useSessionWorktreeFacts(
  conversationId: string | undefined,
  { endedAt }: { endedAt?: string } = {},
) {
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
    ...(endedAt ? { refetchOnMount: 'always' as const } : {}),
    refetchInterval: ({ state: { data } }) =>
      endedAt &&
      Date.now() - Date.parse(endedAt) < CLEANUP_WINDOW_MS &&
      (!data || (data.worktree && !data.settlement && !data.preserved))
        ? CLEANUP_POLL_MS
        : false,
  });
}
