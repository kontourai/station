import {
  discardSessionWorktree,
  getSessionWorktreeSettlement,
} from '@kontourai/station-sdk/worktree-settlement';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

/**
 * The worktree a chat holds, what became of it, and the one write on it
 * (#5990). `inspecting` also reads from Git what a discard would lose: asked
 * for only while a person is deciding, because it spawns Git.
 */
export function useSessionWorktree(
  conversationId: string,
  { inspecting = false } = {},
) {
  const scope = useHostRequestAuthorityScope();
  const queryClient = useQueryClient();
  const key = [
    'session-worktree',
    scope?.apiBase,
    scope?.authorityKey,
    conversationId,
  ];
  const enabled = !!scope?.isCurrent() && !!conversationId;
  const facts = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      getSessionWorktreeSettlement(scope!.apiBase, conversationId, {
        signal,
        requestScope: scope!,
      }),
    enabled,
    retry: false,
  });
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
    // No head and no acceptance completes a discard that did not finish.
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
    // Whatever the answer, the row reads what Station has now. The folder is
    // gone after a discard, so what was read from it is stale too.
    // A refusal is an answer: the next try is a new request, which may
    // differ (the dialog reads what would be lost again). Only a request
    // with no answer keeps its key, so a retry completes what it started.
    onError: (error) => {
      if (typeof (error as { status?: unknown } | null)?.status === 'number')
        requestKey.current = null;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['git-status'] }),
  });
  return {
    facts,
    inspection,
    discard,
    /** A person changed their mind: the next decision is a new request. */
    forget: () => {
      requestKey.current = null;
      discard.reset();
    },
  };
}
