import {
  discardSessionWorktree,
  getSessionWorktreeSettlement,
} from '@kontourai/station-sdk/worktree-settlement';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { projectWorktreesQueryKey } from '../../utils/projectWorktreesQueryKey';

function useWorktreeRequest(conversationId: string | undefined) {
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

export function useSessionWorktree(
  conversationId: string,
  inspecting: boolean,
) {
  const { scope, key, enabled } = useWorktreeRequest(conversationId);
  const queryClient = useQueryClient();
  const inspection = useQuery({
    queryKey: [...key, 'inspection'],
    queryFn: ({ signal }) =>
      getSessionWorktreeSettlement(scope!.apiBase, conversationId, {
        signal,
        requestScope: scope!,
        inspect: true,
      }),
    enabled: enabled && inspecting,
    retry: false,
    // What is lost is read each time the question is asked, never reused.
    staleTime: 0,
    gcTime: 0,
  });
  // One key for one decision: a retry after a lost answer completes the
  // discard it started and does not ask for a second one.
  const requestKey = useRef<string | null>(null);
  const discard = useMutation({
    // A missing folder can finish a discard without accepting a new loss.
    mutationFn: (request: {
      expectedHead?: string;
      acceptUncommittedLoss?: boolean;
    }) => {
      requestKey.current ??= `discard-${randomCorrelationId()}`;
      return discardSessionWorktree(
        scope!.apiBase,
        conversationId,
        {
          requestKey: requestKey.current,
          ...(request.expectedHead
            ? { expectedHead: request.expectedHead }
            : {}),
          ...(request.acceptUncommittedLoss
            ? { acceptUncommittedLoss: true }
            : {}),
        },
        { requestScope: scope! },
      );
    },
    // A refusal can require a different decision. Keep the key only when
    // Station sent no answer and the same request needs to be retried.
    onError: (error) => {
      if (typeof (error as { status?: unknown } | null)?.status === 'number')
        requestKey.current = null;
    },
    // Whatever the answer, the row reads what Station has now. The folder is
    // gone after a discard, so what was read from it is stale too.
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({
          queryKey: projectWorktreesQueryKey(
            scope?.apiBase,
            scope?.authorityKey,
          ),
        }),
      ]);
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['git-status'] }),
  });
  return {
    inspection,
    discard,
    /** A person changed their mind: the next decision is a new request. */
    forget: () => {
      requestKey.current = null;
      discard.reset();
    },
  };
}
