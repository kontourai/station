import type {
  ConversationPullRequestLinksProjection,
  PullRequestLinkIdentity,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  type ClientRequestOptions,
  getJson,
  mutateJson,
  readEnvelopeData,
} from './http';

const read = <T>(response: Response) =>
  readEnvelopeData<T>(response, 'Conversation pull requests unavailable');
const path = (apiBase: string, conversationId: string) => {
  if (!conversationId) throw new Error('Conversation identity is required');
  return `${apiBase}/api/conversation-pull-requests/${encodeURIComponent(conversationId)}`;
};

export async function getConversationPullRequestLinks(
  apiBase: string,
  conversationId: string,
  options?: ClientRequestOptions,
): Promise<ConversationPullRequestLinksProjection> {
  const result = await read<ConversationPullRequestLinksProjection>(
    await getJson(path(apiBase, conversationId), options),
  );
  if (result.conversationId !== conversationId || !Array.isArray(result.links))
    throw new Error(
      'Conversation pull request response has the wrong identity',
    );
  return result;
}

export async function linkConversationPullRequest(
  apiBase: string,
  conversationId: string,
  identity: PullRequestLinkIdentity,
  options?: ClientRequestOptions,
) {
  const result = await read<{ conversationId: string }>(
    await mutateJson(path(apiBase, conversationId), 'POST', options, identity),
  );
  if (result.conversationId !== conversationId)
    throw new Error(
      'Conversation pull request response has the wrong identity',
    );
  return result;
}

export async function unlinkConversationPullRequest(
  apiBase: string,
  conversationId: string,
  identity: PullRequestLinkIdentity,
  options?: ClientRequestOptions,
) {
  const result = await read<{ conversationId: string }>(
    await mutateJson(
      path(apiBase, conversationId),
      'DELETE',
      options,
      identity,
    ),
  );
  if (result.conversationId !== conversationId)
    throw new Error(
      'Conversation pull request response has the wrong identity',
    );
  return result;
}
