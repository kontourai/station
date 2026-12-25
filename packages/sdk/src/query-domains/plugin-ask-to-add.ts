import { useMutation, useQueryClient } from '@tanstack/react-query';
import { _getApiBase } from '../api';
import { apiErrorMessage } from '../api-core';
import { authenticatedFetch } from '../client/http';
import { unlessDeadline } from '../client/request-deadline';

// Its own module, not `plugin-mutations.ts`: only the "Ask to add" dialog,
// which loads on demand, uses it, so it stays out of the shell's first paint.

/**
 * "Ask to add": a person who is not this Station's operator asks for an app
 * by its git URL. It files the same plugin proposal Station's agents file,
 * which the operator sees in Needs attention and completes through the
 * normal install review. The answer names only the request's id and status.
 */
export function useAskToAddPluginMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { source: string; rationale: string }) => {
      const apiBase = await _getApiBase();
      const response = await authenticatedFetch(
        `${apiBase}/api/plugin-proposals`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'install',
            source: input.source,
            rationale: input.rationale,
          }),
        },
      );
      const result = await response.json().catch(unlessDeadline(() => null));
      if (!response.ok || result?.success !== true)
        throw new Error(apiErrorMessage(result, 'Could not send the request'));
      return result as { success: true; deduplicated?: boolean };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['plugin-proposals'] });
      queryClient.invalidateQueries({ queryKey: ['attention'] });
    },
    retry: false,
  });
}
