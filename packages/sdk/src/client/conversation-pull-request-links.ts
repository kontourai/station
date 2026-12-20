import type {
  ConversationPullRequestLinksProjection,
  PullRequestLinkIdentity,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import type { PullRequestReferences } from '@kontourai/station-contracts/pull-request-provider';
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

/**
 * What a reference read asks for: the Project (and optionally the chat's
 * Session, whose worktree may be a different checkout) whose repository to
 * list, plus at most one of a text search or an exact number.
 */
export interface PullRequestReferenceQuery {
  project: string;
  thread?: string;
  search?: string;
  ref?: string;
}

/**
 * The composer's `#` menu read (Pull request references preview): recent
 * pull requests of the repository the Project's checkout resolves to, a
 * search, or one exact number. A Station with the preview off refuses with
 * `StationHttpError` code `feature_preview_disabled`.
 */
export async function getPullRequestReferences(
  apiBase: string,
  query: PullRequestReferenceQuery,
  options?: ClientRequestOptions,
): Promise<PullRequestReferences> {
  if (!query.project) throw new Error('Project identity is required');
  const params = new URLSearchParams({ project: query.project });
  if (query.thread) params.set('thread', query.thread);
  if (query.search) params.set('q', query.search);
  if (query.ref) params.set('ref', query.ref);
  const result = await readEnvelopeData<PullRequestReferences>(
    await getJson(`${apiBase}/api/pull-requests/references?${params}`, options),
    'Pull requests unavailable',
  );
  if (
    typeof result?.available !== 'boolean' ||
    (result.available && !Array.isArray(result.pullRequests))
  )
    throw new Error('Pull request references response is malformed');
  return result;
}
