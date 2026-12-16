import { createHash } from 'node:crypto';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import { isOperatorAtHostNotAgent } from '../security/coding-authority.js';
import {
  type CurrentRuntimeRequestPrincipalSecurity,
  isRuntimeRequestPrincipalCurrent,
  runtimeRequestPrincipalMayAccessHttpRoute,
} from '../security/runtime-request-security.js';
import { isCreateRequestHandle } from '../services/orchestration/create-request-claims.js';
import type { EventStore } from '../services/orchestration/event-store.js';
import type { OrchestrationService } from '../services/orchestration/orchestration-service.js';
import type { ChatMemoryPolicy } from './chat-memory-policy.js';
import {
  isMemoryDraftText,
  type MemoryReviewService,
} from './memory-review.js';
import type { MemoryRootManager } from './memory-root.js';

export interface ChatMemoryTurn {
  message: string;
  conversationId?: string;
  onPending(): void;
}

interface CaptureDeps {
  enabled(): boolean;
  security: CurrentRuntimeRequestPrincipalSecurity;
  chatMemory: Pick<ChatMemoryPolicy, 'read'>;
  manager: Pick<MemoryRootManager, 'ensureRoot'>;
  review: Pick<MemoryReviewService, 'proposeDraft' | 'queue'>;
  store:
    | Pick<
        EventStore,
        'readConversationProjectScope' | 'conversationForSession'
      >
    | undefined;
  service: Pick<
    OrchestrationService,
    'sessionRecordedOwnerId' | 'sessionDispatchFacts' | 'isCoordinatorForPerson'
  >;
  ownsConversation(owner: string, id: string): boolean;
  standingHome(owner: string, id: string): boolean;
}

function explicitDraft(text: string) {
  const match = /^Remember: ([^=\r\n\u2028\u2029]{1,80}) = (.{1,2000})$/u.exec(
    text,
  );
  if (!match || !isMemoryDraftText(text) || redactSecrets(text) !== text)
    return;
  const topic = match[1]!.trim();
  const value = match[2]!.trim();
  if (topic && value && topic.length <= 80 && value.length <= 2000)
    return { topic, value };
}

/** Only the current composer's complete statement can be considered. No transcript reads. */
export function prepareChatMemoryCapture(
  deps: CaptureDeps,
  request: Request,
  scope: SessionReadAuthority,
  turn: ChatMemoryTurn,
) {
  if (scope.mode !== 'personal') return;
  const owner = scope.userId;
  const { service, store } = deps;
  const current = (id: string) =>
    deps.enabled() &&
    !request.signal.aborted &&
    isRuntimeRequestPrincipalCurrent(request, deps.security) &&
    runtimeRequestPrincipalMayAccessHttpRoute(request, deps.security, {
      method: 'POST',
      path: '/api/knowledge/memory/proposals',
    }) &&
    isOperatorAtHostNotAgent(request) &&
    deps.chatMemory.read(owner, id).mode === 'normal';
  try {
    if (!store || !turn.conversationId || !current(turn.conversationId)) return;
    const draft = explicitDraft(turn.message);
    if (!draft) return;
    const conversationId = turn.conversationId;
    const allowed = (id: string) => {
      if (
        !current(id) ||
        (store.conversationForSession(id)?.conversationId ?? id) !==
          conversationId ||
        service.sessionRecordedOwnerId(id) !== owner ||
        store.readConversationProjectScope(id)?.projectSlug !== null ||
        !deps.ownsConversation(owner, conversationId) ||
        service.isCoordinatorForPerson(conversationId, owner) ||
        deps.standingHome(owner, conversationId)
      )
        return false;
      const facts = service.sessionDispatchFacts(id);
      return !facts.delegatedChild && !facts.taskBound;
    };

    let fresh: string | undefined;
    return {
      // Only the actual provider invocation reaches here. A joined or replayed
      // send can return an identical handle without starting another turn.
      sending(id: string, person: string, input: string) {
        try {
          if (person === owner && input === turn.message && allowed(id))
            fresh = id;
        } catch {
          fresh = undefined;
        }
      },
      async accepted(result: unknown) {
        if (
          !fresh ||
          !isCreateRequestHandle(result) ||
          result.sessionId !== fresh ||
          result.conversationId !== conversationId
        )
          return;
        const sessionId = fresh;
        const assertCurrent = () => {
          if (!allowed(sessionId))
            throw new Error('Private memory access ended.');
        };
        const requestKey =
          'chat:' +
          createHash('sha256')
            .update(JSON.stringify([owner, sessionId, result.providerTurnId]))
            .digest('hex');
        const root = await deps.manager.ensureRoot(scope, assertCurrent);
        const proposalId = await deps.review.proposeDraft(
          scope,
          root,
          assertCurrent,
          { requestKey, draft },
          { sessionId, turnId: result.providerTurnId, excerpt: turn.message },
        );
        const queue = await deps.review.queue(scope, root, assertCurrent);
        assertCurrent();
        if (
          queue.items.some(
            (item) =>
              item.proposed.proposalId === proposalId &&
              item.status === 'pending',
          )
        )
          turn.onPending();
      },
    };
  } catch {
    // An unreadable policy or unavailable preview is a refusal to capture.
    return;
  }
}
