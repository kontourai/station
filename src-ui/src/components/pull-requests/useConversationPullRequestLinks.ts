import type { PullRequestLinkIdentity } from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  getConversationPullRequestLinks,
  linkConversationPullRequest,
  unlinkConversationPullRequest,
} from '@kontourai/station-sdk/conversation-pull-request-links';
import { removeDerivedPullRequest } from '@kontourai/station-sdk/pull-request-feedback';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { userFacingErrorMessage } from '../../utils/errorText';

export const linkKey = (link: PullRequestLinkIdentity) =>
  JSON.stringify([
    link.provider,
    link.host,
    link.repository.owner,
    link.repository.name,
    link.ref,
  ]);

/**
 * How long a chat's link observations count as current. Every consumer of
 * one chat (pull requests pane, Details, inspector, session card, link chip,
 * hover card) shares one cache entry, so mounting another of them inside this
 * window reads the cache instead of the server; a link the server has no
 * snapshot for costs a live provider read.
 */
export const CONVERSATION_PULL_REQUEST_LINKS_STALE_MS = 30_000;

/**
 * Nothing pushes a link's refreshed status to the client: the server's
 * snapshot scheduler and feedback poller only refresh what the next read
 * returns. While a consumer is on screen it reads again on this cadence
 * (not while the page is hidden). Observer timers restart on every update of
 * the shared entry, so any number of consumers poll once per interval.
 */
export const CONVERSATION_PULL_REQUEST_LINKS_REFETCH_MS = 60_000;

export const conversationPullRequestLinksQueryKey = (
  apiBase: string | undefined,
  authorityKey: string | undefined,
  conversationId: string,
) =>
  [
    'conversation-pull-request-links',
    apiBase,
    authorityKey,
    conversationId,
  ] as const;

/**
 * A chat's pull request links, and the two writes on them. One hook for the
 * pull requests pane and a session's Details, so both read one cache entry
 * and a link made in one is seen by the other on its next read.
 */
export function useConversationPullRequestLinks(conversationId: string) {
  const scope = useHostRequestAuthorityScope();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const queryKey = conversationPullRequestLinksQueryKey(
    scope?.apiBase,
    scope?.authorityKey,
    conversationId,
  );
  const links = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      getConversationPullRequestLinks(scope!.apiBase, conversationId, {
        signal,
        requestScope: scope!,
      }),
    enabled: !!scope?.isCurrent() && !!conversationId,
    retry: false,
    staleTime: CONVERSATION_PULL_REQUEST_LINKS_STALE_MS,
    // Station's client default is `false`: a mount after the stale window
    // reads again; one inside it reads the cache.
    refetchOnMount: true,
    refetchInterval: CONVERSATION_PULL_REQUEST_LINKS_REFETCH_MS,
  });
  const mutate = async (
    /**
     * `remove-derived`: a pull request found on the chat's Task branch,
     * removed from the chat for good (its agent feedback stops with it).
     */
    action: 'link' | 'unlink' | 'remove-derived',
    identity: PullRequestLinkIdentity,
  ): Promise<boolean> => {
    if (!scope?.isCurrent() || pending) return false;
    setPending(`${action}:${linkKey(identity)}`);
    setMutationError(null);
    try {
      if (action === 'link')
        await linkConversationPullRequest(
          scope.apiBase,
          conversationId,
          identity,
          { requestScope: scope },
        );
      else if (action === 'remove-derived') {
        await removeDerivedPullRequest(
          scope.apiBase,
          conversationId,
          {
            provider: identity.provider,
            host: identity.host,
            repository: {
              owner: identity.repository.owner,
              name: identity.repository.name,
            },
            ref: identity.ref,
          },
          { requestScope: scope },
        );
        // The chat's feedback, and a Project's count of what its defaults
        // still have on.
        void queryClient.invalidateQueries({
          queryKey: ['pull-request-feedback'],
        });
        void queryClient.invalidateQueries({
          queryKey: ['pull-request-feedback-defaults'],
        });
      } else
        await unlinkConversationPullRequest(
          scope.apiBase,
          conversationId,
          identity,
          { requestScope: scope },
        );
      // Every consumer of this chat (and an unmounted hover card's cached
      // copy) reads the write now, not when its stale window ends.
      if (scope.isCurrent())
        await queryClient.invalidateQueries({ queryKey, exact: true });
      return true;
    } catch (error) {
      if (scope.isCurrent())
        setMutationError(
          error instanceof Error
            ? userFacingErrorMessage(error)
            : 'Pull request link failed',
        );
      return false;
    } finally {
      if (scope.isCurrent()) setPending(null);
    }
  };
  return {
    links,
    mutate,
    pending,
    mutationError,
    canWrite: !!scope?.isCurrent(),
  };
}
