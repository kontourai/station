import type {
  ConversationHistoryLink,
  ConversationHistoryLinkDecision,
  LinkedConversationPage,
  LinkedConversationText,
} from '@kontourai/station-contracts/environment-security';
import { useQueryClient } from '@tanstack/react-query';
import { envelopeError } from '../client/api-error-message';
import { getJson, mutateJson, readJsonBody } from '../client/http';
import {
  type ApiRequestScope,
  useApiMutation,
  useApiQuery,
} from '../query-core';

const path = '/api/auth/history-link';
const keys = (scope: ApiRequestScope) => [
  'linked-conversation-history',
  scope.apiBase,
  scope.authorityKey,
];
const config = {
  retry: false,
  gcTime: 0,
  staleTime: 0,
  refetchOnMount: 'always',
  refetchOnWindowFocus: true,
  cancelWhenInactive: true,
} as const;

async function result<T>(response: Response): Promise<T> {
  const body = await readJsonBody(response);
  if (!response.ok || !body)
    throw envelopeError(response, body, 'History is unavailable.');
  return body as T;
}

export function useConversationHistoryLinkQuery(
  scope: ApiRequestScope,
  open: boolean,
) {
  return useApiQuery<ConversationHistoryLink>(
    [...keys(scope), 'status'],
    async (signal) => {
      const response = await getJson(scope.apiBase + path, {
        requestScope: scope,
        signal,
        timeoutMs: 5000,
      });
      if (response.status === 404) return { state: 'unavailable' };
      return result<ConversationHistoryLink>(response);
    },
    { ...config, ...(open ? { refetchInterval: 3000 } : {}) },
  );
}

export function useChangeConversationHistoryLink(scope: ApiRequestScope) {
  const client = useQueryClient();
  return useApiMutation(
    async (decision: ConversationHistoryLinkDecision) =>
      result<ConversationHistoryLink>(
        await mutateJson(
          scope.apiBase + path,
          'POST',
          { requestScope: scope },
          decision,
        ),
      ),
    {
      evictSettledVariables: true,
      onSuccess(link) {
        client.removeQueries({ queryKey: [...keys(scope), 'content'] });
        client.setQueryData([...keys(scope), 'status'], link);
      },
      invalidateKeys: [[...keys(scope), 'status']],
    },
  );
}

function useContent<T>(
  scope: ApiRequestScope,
  revision: string,
  options: Record<string, string>,
) {
  const params = new URLSearchParams({ revision, ...options });
  return useApiQuery<T>(
    [...keys(scope), 'content', params.toString()],
    async (signal) =>
      result<T>(
        await getJson(`${scope.apiBase + path}/conversations?${params}`, {
          requestScope: scope,
          signal,
          timeoutMs: 10000,
          maxResponseBytes: 1024 * 1024,
        }),
      ),
    config,
  );
}

export function useLinkedConversationPage(
  scope: ApiRequestScope,
  revision: string,
  cursor?: string,
) {
  return useContent<LinkedConversationPage>(
    scope,
    revision,
    cursor ? { cursor } : {},
  );
}

export function useLinkedConversationText(
  scope: ApiRequestScope,
  revision: string,
  conversation: string,
  session?: number,
) {
  return useContent<LinkedConversationText>(scope, revision, {
    conversation,
    ...(session === undefined ? {} : { session: String(session) }),
  });
}
