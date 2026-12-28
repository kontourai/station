import {
  type ConversationPullRequestLinkObservation,
  linkedPullRequestDescription,
  matchLinkedPullRequests,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import { UNTITLED_CHAT_TITLE } from '@kontourai/station-contracts/conversation-title';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import {
  UNIFIED_SEARCH_V1,
  type UnifiedSearchCandidate,
  type UnifiedSearchOwner,
  type UnifiedSearchProvider,
} from '@kontourai/station-contracts/unified-search';
import type { EventStore } from '../orchestration/event-store.js';
import type { OrchestrationService } from '../orchestration/orchestration-service.js';
import { truncateUtf8 } from './station-search-providers.js';
import { UNIFIED_SEARCH_LIMITS } from './unified-search-service.js';

export interface LinkedPullRequestSearchSource {
  history: Pick<
    EventStore,
    'listConversationHistoryPage' | 'readConversationProjectSlug'
  >;
  orchestration: Pick<
    OrchestrationService,
    'readableSessionOwnerIds' | 'canUserReadConversation'
  >;
  snapshots(
    ids: readonly string[],
  ): ReadonlyMap<string, ConversationPullRequestLinkObservation[]>;
}

// Read the history index once, without hydrating transcripts or polling adapters.
const HISTORY_LIMIT = 500;

export function createLinkedPullRequestSearchProvider(
  owner: UnifiedSearchOwner,
  authority: SessionReadAuthority,
  resolveSource?: () => LinkedPullRequestSearchSource | undefined,
): UnifiedSearchProvider {
  return {
    descriptor: {
      id: 'station.linked-pull-requests',
      version: '1.0.0',
      owner,
      kinds: ['session'],
    },
    async search(request, signal) {
      const version = UNIFIED_SEARCH_V1;
      if (request.continuation)
        return {
          version,
          state: 'unavailable',
          reason: 'continuation-invalid',
        };
      const source =
        authority.mode === 'personal' ? resolveSource?.() : undefined;
      if (!source)
        return {
          version,
          state: 'restricted',
          reason: 'authorization-restricted',
        };
      if (request.filters?.taskId)
        return { version, state: 'available', results: [] };
      signal.throwIfAborted();
      const { history, orchestration } = source;
      const page = history.listConversationHistoryPage({
        ownerUserId: authority.userId,
        ownerUserIds: orchestration.readableSessionOwnerIds(authority),
        limit: HISTORY_LIMIT,
      });
      const chats = page.records.filter(
        ({ environmentId, conversationId, threadId }) =>
          !environmentId &&
          (!request.filters?.projectId ||
            history.readConversationProjectSlug(threadId) ===
              request.filters.projectId) &&
          orchestration.canUserReadConversation(conversationId, authority),
      );
      const observations = source.snapshots(
        chats.map((chat) => chat.conversationId),
      );
      const results: UnifiedSearchCandidate[] = [];
      for (const chat of chats) {
        const id = chat.conversationId;
        const [link] = matchLinkedPullRequests(
          request.query,
          observations.get(id),
        );
        if (!link) continue;
        if (results.length === request.limit)
          return {
            version,
            state: 'partial',
            reason: 'result-window',
            results,
          };
        const projectId =
          request.filters?.projectId ??
          history.readConversationProjectSlug(chat.threadId);
        const scope = {
          sessionId: chat.threadId,
          ...(projectId ? { projectId } : {}),
        };
        // The chat owns navigation. Its current Session may change after search.
        results.push({
          id,
          kind: 'session',
          scope,
          title:
            truncateUtf8(chat.title, UNIFIED_SEARCH_LIMITS.titleBytes) ||
            UNTITLED_CHAT_TITLE,
          snippet: truncateUtf8(
            linkedPullRequestDescription(link),
            UNIFIED_SEARCH_LIMITS.snippetBytes,
          ),
          matchedFields: ['label'],
          currentness: {
            state: 'current',
            observedAt: new Date(link.observedAt).toISOString(),
          },
          relevance: 0.9,
          provider: link.provider,
          openIntent: {
            kind: 'station-resource',
            resourceKind: 'session',
            resourceId: id,
            scope,
          },
        });
      }
      return page.hasMore
        ? { version, state: 'partial', reason: 'source-partial', results }
        : { version, state: 'available', results };
    },
  };
}
