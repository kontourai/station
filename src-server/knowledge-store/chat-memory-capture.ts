import { createHash } from 'node:crypto';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import { isOperatorAtHostNotAgent } from '../security/coding-authority.js';
import {
  type CurrentRuntimeRequestPrincipalSecurity,
  isRuntimeRequestPrincipalCurrent,
  runtimeRequestPrincipalMayAccessHttpRoute,
} from '../security/runtime-request-security.js';
import { sameOwner } from '../services/identity/operator-owner.js';
import { isCreateRequestHandle } from '../services/orchestration/create-request-claims.js';
import type { EventStore } from '../services/orchestration/event-store.js';
import type { OrchestrationService } from '../services/orchestration/orchestration-service.js';
import { chatMemoryIntent } from './chat-memory-intent.js';
import type { ChatMemoryPolicy } from './chat-memory-policy.js';
import type { MemoryReviewService } from './memory-review.js';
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
  manager: Pick<MemoryRootManager, 'ensureRoot' | 'findRoot'>;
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
    if (!store || !turn.conversationId || !deps.enabled()) return;
    const intent = chatMemoryIntent(turn.message);
    if (!intent || !current(turn.conversationId)) return;
    const { kind, ...draft } = intent;
    const conversationId = turn.conversationId;
    const allowed = (id: string) => {
      if (
        !current(id) ||
        (store.conversationForSession(id)?.conversationId ?? id) !==
          conversationId ||
        !sameOwner(service.sessionRecordedOwnerId(id), owner) ||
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
          // Execution trims the submitted message. Keep the original excerpt
          // for review, but compare against exactly what dispatch accepted.
          if (person === owner && input === turn.message.trim() && allowed(id))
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
        const root =
          kind === 'correction'
            ? await deps.manager.findRoot(scope, assertCurrent)
            : await deps.manager.ensureRoot(scope, assertCurrent);
        if (!root) return;
        const proposalId = await deps.review.proposeDraft(
          scope,
          root,
          assertCurrent,
          { requestKey, draft },
          {
            kind,
            sessionId,
            turnId: result.providerTurnId,
            excerpt: turn.message,
          },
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
