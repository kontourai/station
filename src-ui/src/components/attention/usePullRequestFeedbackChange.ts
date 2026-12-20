import type { PullRequestFeedbackAttentionItem } from '@kontourai/station-contracts/attention';
import {
  sendPullRequestFeedbackAgain,
  turnOffPullRequestFeedback,
} from '@kontourai/station-sdk/pull-request-feedback';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

export const PULL_REQUEST_FEEDBACK_READER_REMEDY =
  "Change this from the chat on this Station's owner device.";

export function usePullRequestFeedbackChange(
  item: PullRequestFeedbackAttentionItem,
  scope: ReturnType<typeof useHostRequestAuthorityScope>,
) {
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: async (action: 'send-again' | 'turn-off') => {
      if (!scope?.isCurrent())
        throw new Error('This Station is no longer the one in view.');
      const { conversationId, identity } = item.source;
      const options = { requestScope: scope };
      if (action === 'send-again')
        await sendPullRequestFeedbackAgain(
          scope.apiBase,
          conversationId,
          identity,
          options,
        );
      else
        await turnOffPullRequestFeedback(
          scope.apiBase,
          conversationId,
          identity,
          options,
        );
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['attention'] }),
        queryClient.invalidateQueries({ queryKey: ['pull-request-feedback'] }),
      ]);
    },
  });
  return {
    change,
    sendAgain: item.viewerMayChange && item.reason !== 'agent-stopped',
  };
}
