import type {
  AttentionPeerRequestReference,
  AttentionRequestReference,
} from '@kontourai/station-contracts/attention';
import {
  eventRequestInstance,
  peerRequestInstanceKey,
  registryRequestInstance,
} from '@kontourai/station-contracts/attention-request-instance';
import type { SessionGrantScope } from '@kontourai/station-contracts/input-request';
import {
  attentionRequestQueryKey,
  submitToolApproval,
} from '@kontourai/station-sdk';
import {
  inspectAttentionRequest,
  respondToRequest,
  StationRequestAuthorityError,
} from '@kontourai/station-sdk/client';
import { useCallback } from 'react';
import { useActiveChatActions } from '../../contexts/ActiveChatsContext';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { useToast } from '../../contexts/ToastContext';
import { useCaptureInboxDecision } from '../../hooks/useRecordInboxDecision';
import type { ToolApprovalOutcome } from '../chat/ToolCallDisplay';
import { useOptionalConversationConnection } from './ConversationConnectionContext';
import { createTaskConversationActions } from './task-conversation-actions';

type ToolApprovalAction =
  | 'once'
  | 'trust'
  | 'trust-server'
  | 'trust-rule'
  | 'trust-all'
  | 'deny';
type CapturedApprovalAuthority = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;
type ApprovalCapability =
  | 'approvalAnswer'
  | 'approvalInspect'
  | 'approvalTrustServer'
  | 'approvalTrustTool'
  | 'inputAnswer';

/**
 * One exact-request decision: the typed choice the request published, never
 * its label. A session grant carries its separately authorized scope.
 */
export interface ExactApprovalChoice {
  decision: 'accept' | 'acceptForSession' | 'decline';
  sessionGrantScope?: SessionGrantScope;
}

/** The connection capability a session grant of this scope needs. */
function sessionGrantCapability(
  choice: ExactApprovalChoice,
): 'approvalTrustServer' | 'approvalTrustTool' | undefined {
  if (choice.decision !== 'acceptForSession') return undefined;
  return choice.sessionGrantScope === 'server'
    ? 'approvalTrustServer'
    : 'approvalTrustTool';
}

export function isAcceptedRequestReceipt(receipt: unknown, threadId: string) {
  return (
    !!receipt &&
    typeof receipt === 'object' &&
    'status' in receipt &&
    receipt.status === 'accepted' &&
    'threadId' in receipt &&
    receipt.threadId === threadId &&
    'commandType' in receipt &&
    receipt.commandType === 'respondToRequest'
  );
}

/** The decision an orchestration adapter's `respondToRequest` understands. */
function orchestrationDecisionForToolApproval(
  action: ToolApprovalAction,
): 'accept' | 'acceptForSession' | 'decline' {
  // Same mapping the approval toast uses (`approvalHandlers.ts`): the "Allow
  // <tool> for this session" grant is the adapter's session grant for this
  // tool, not a local list.
  return action === 'once'
    ? 'accept'
    : action === 'trust' ||
        action === 'trust-server' ||
        action === 'trust-rule' ||
        action === 'trust-all'
      ? 'acceptForSession'
      : 'decline';
}

/**
 * The inline approval card's answer.
 *
 * #2316: every card is built from a `request.opened` runtime event (the
 * transcript projection is the only writer of `approvalId`), and its request
 * id lives only in the adapter session that minted it. Claude, ACP, Codex and
 * Station-agent sessions all answer through orchestration `respondToRequest`
 * on that session (the Station-agent adapter resolves its ApprovalRegistry
 * entry from there). The card used to post to `/tool-approval/:id`, which
 * consults only the ApprovalRegistry, so a Claude session's request 404'd and
 * the click did nothing. `approvalThreadId` (the event's own `threadId`) is
 * the discriminator: present → orchestration; absent → the registry route,
 * kept only for a part that does not carry the field.
 *
 * `approvalEventId` (the `request.opened` event id) rides along as
 * `expectedRequestEventId`, so the server answers only the exact prompt the
 * user saw, after verifying it is still open and answerable.
 *
 * Resolves only when the server accepted the decision and REJECTS otherwise
 * (HTTP error, network failure, `success: false`), so the card can say the
 * decision did not land instead of pretending it did. One refusal is not a
 * failure: when the request is no longer open (answered from the toast,
 * closed by the engine, cancelled, or expired), the request itself says so,
 * and the call resolves `already-settled`. That is
 * read from the request's current state, never guessed from the error text.
 * Local bookkeeping (toast, pending list, streaming row) changes only after
 * success; the card itself clears when the durable `request.resolved`
 * arrives.
 */
export function useApprovalAnswering(apiBase: string) {
  const target = useOptionalConversationConnection();
  apiBase = target?.apiBase ?? apiBase;
  const actions = useActiveChatActions(true);
  const capture = useCaptureInboxDecision();
  const updateChat = actions?.updateChat ?? activeChatsStore.updateChat;
  const toast = useToast(true);
  const dismissToast = toast?.dismissToast;

  const assert = useCallback(
    (scope: CapturedApprovalAuthority, capability: ApprovalCapability) => {
      if (
        !scope.isCurrent() ||
        (target?.requestScope &&
          (scope.apiBase !== target.requestScope.apiBase ||
            scope.authorityKey !== target.requestScope.authorityKey)) ||
        target?.record?.readOnly ||
        target?.record?.answeringDeniedReason ||
        (target?.station &&
          (!target.station.isCurrent() ||
            target.station.capabilities[capability].state !== 'allowed'))
      )
        throw new StationRequestAuthorityError();
    },
    [target],
  );
  const inspect = useCallback(
    async (
      reference: AttentionRequestReference,
      scope: CapturedApprovalAuthority,
      signal?: AbortSignal,
    ) => {
      assert(scope, 'approvalInspect');
      const result = await inspectAttentionRequest(
        target?.apiBase ?? scope.apiBase,
        reference,
        {
          requestScope: scope,
          signal,
        },
      );
      assert(scope, 'approvalInspect');
      return result;
    },
    [assert, target],
  );
  const exact = useCallback(
    async (
      reference: AttentionRequestReference,
      choice: ExactApprovalChoice,
      scope: CapturedApprovalAuthority,
      viewedContentDigest?: string,
    ) => {
      // A session grant is an answer AND a standing grant: it needs both,
      // as the chat card's trust actions do.
      const grant = sessionGrantCapability(choice);
      const check = () => {
        assert(scope, 'approvalAnswer');
        if (grant) assert(scope, grant);
      };
      check();
      const result = await respondToRequest(
        target?.apiBase ?? scope.apiBase,
        {
          threadId: reference.threadId,
          requestId: reference.requestId,
          expectedRequestEventId: reference.requestEventId,
          ...(viewedContentDigest && choice.decision !== 'decline'
            ? { viewedContentDigest }
            : {}),
          decision: choice.decision,
          // The typed scope, never the label (as the chat card sends it).
          ...(choice.decision === 'acceptForSession' && choice.sessionGrantScope
            ? { sessionGrantScope: choice.sessionGrantScope }
            : {}),
        },
        { requestScope: scope },
      );
      check();
      return result;
    },
    [assert, target],
  );
  /** Whether this connection may send a choice; a grant needs its trust. */
  const choiceAllowed = useCallback(
    (choice: ExactApprovalChoice) => {
      const grant = sessionGrantCapability(choice);
      return (
        !grant ||
        !target?.station ||
        (target.station.isCurrent() &&
          target.station.capabilities[grant].state === 'allowed')
      );
    },
    [target],
  );
  const inspectionKey = useCallback(
    (reference: AttentionRequestReference, scope: CapturedApprovalAuthority) =>
      attentionRequestQueryKey(reference, {
        apiBase: target?.apiBase ?? scope.apiBase,
        authorityKey: target?.station?.runtimeKey ?? scope.authorityKey,
      }),
    [target],
  );
  const task = useCallback(
    async (
      reference: AttentionPeerRequestReference,
      decision: 'accept' | 'decline',
      scope: CapturedApprovalAuthority,
      key = peerRequestInstanceKey(reference),
    ) => {
      if (!scope.isCurrent()) throw new StationRequestAuthorityError();
      const record = capture(key, scope);
      const result = await createTaskConversationActions({
        apiBase: scope.apiBase,
        requestScope: scope,
        capabilities: {
          stop: { state: 'denied', reason: 'permission-required' },
          approvalAnswer: { state: 'allowed' },
        },
      }).answer(reference.taskId, {
        requestId: reference.requestId,
        environmentId: reference.environmentId,
        decision,
      });
      if (
        result.status === 'resolved' &&
        result.requestId === reference.requestId
      )
        record(decision === 'accept' ? 'Allowed.' : 'Denied.');
      return result;
    },
    [capture],
  );

  const input = useCallback(
    async (
      reference: AttentionRequestReference,
      decision: 'accept' | 'decline' | 'cancel',
      content: Parameters<typeof respondToRequest>[1]['content'],
      scope: CapturedApprovalAuthority,
    ) => {
      assert(scope, 'inputAnswer');
      const record = capture(
        eventRequestInstance(reference.requestEventId),
        scope,
      );
      const result = await respondToRequest(
        target?.apiBase ?? scope.apiBase,
        {
          threadId: reference.threadId,
          requestId: reference.requestId,
          expectedRequestEventId: reference.requestEventId,
          decision,
          ...(decision === 'accept' && content ? { content } : {}),
        },
        { requestScope: scope },
      );
      if (isAcceptedRequestReceipt(result.receipt, reference.threadId))
        record(decision === 'accept' ? 'Answer sent.' : 'Request declined.');
      return result;
    },
    [assert, capture, target],
  );
  const taskInput = useCallback(
    async (
      reference: AttentionPeerRequestReference & {
        threadId: string;
        requestEventId: string;
      },
      message: string,
      scope: CapturedApprovalAuthority,
      key = peerRequestInstanceKey(reference),
    ) => {
      if (!scope.isCurrent()) throw new StationRequestAuthorityError();
      const record = capture(key, scope);
      const result = await createTaskConversationActions({
        apiBase: scope.apiBase,
        requestScope: scope,
        capabilities: {
          stop: { state: 'denied', reason: 'permission-required' },
          approvalAnswer: { state: 'denied', reason: 'permission-required' },
          inputAnswer: { state: 'allowed' },
        },
      }).answerInput(reference.taskId, {
        message,
        environmentId: reference.environmentId,
        expectedInputRequest: {
          threadId: reference.threadId,
          requestId: reference.requestId,
          requestEventId: reference.requestEventId,
        },
      });
      record('Answer sent.');
      return result;
    },
    [capture],
  );

  const answer = useCallback(
    async (
      sessionId: string,
      _agentSlug: string,
      approvalId: string,
      toolName: string,
      action: ToolApprovalAction,
      approvalThreadId?: string,
      approvalEventId?: string,
    ): Promise<ToolApprovalOutcome> => {
      const station = target?.station;
      if (target?.record?.readOnly || target?.record?.answeringDeniedReason)
        throw new Error('This session is read only.');
      const capability =
        action === 'trust-server'
          ? 'approvalTrustServer'
          : action === 'trust' ||
              action === 'trust-rule' ||
              action === 'trust-all'
            ? 'approvalTrustTool'
            : 'approvalAnswer';
      if (
        station &&
        (!station.isCurrent() ||
          station.capabilities[capability].state !== 'allowed')
      )
        throw new Error('This connection cannot answer this request.');
      const approved = action !== 'deny';
      let outcome: ToolApprovalOutcome = 'answered';

      if (approvalThreadId) {
        const record = approvalEventId
          ? capture(eventRequestInstance(approvalEventId), target?.requestScope)
          : undefined;
        // Loaded on demand (entry-chunk budget); a failed load rejects, which
        // the card reports as a decision that did not land.
        const { answerOrchestrationRequest } = await import(
          '../../hooks/orchestration/answerRequest'
        );
        outcome = await answerOrchestrationRequest(apiBase, {
          requestScope: target?.requestScope,
          threadId: approvalThreadId,
          requestId: approvalId,
          requestEventId: approvalEventId,
          decision: orchestrationDecisionForToolApproval(action),
          // The typed choice, never the label: the same `acceptForSession`
          // decision, widened to the whole Station browser server.
          ...(action === 'trust-server'
            ? { sessionGrantScope: 'server' }
            : action === 'trust-rule'
              ? { sessionGrantScope: 'rule' }
              : action === 'trust-all'
                ? { sessionGrantScope: 'all' }
                : {}),
        });
        if (outcome === 'answered')
          record?.(
            action === 'once'
              ? 'Allowed once.'
              : approved
                ? 'Allowed for this session.'
                : 'Denied.',
          );
      } else {
        if (station && station.routeKind !== 'host')
          throw new Error('This approval needs a current request reference.');
        const record = capture(
          registryRequestInstance(approvalId),
          target?.requestScope,
        );
        const result = await submitToolApproval(approvalId, approved);
        if (!result?.success) {
          throw new Error(
            result?.error || 'Station did not accept this approval decision.',
          );
        }
        record(approved ? 'Allowed once.' : 'Denied.');
      }

      if (target?.record) {
        target.record.onAnswered?.();
        return outcome;
      }
      const state = activeChatsStore.getSnapshot()[sessionId];
      if (!state) return outcome;

      // Dismiss the toast for this approval
      const toastId = state.approvalToasts?.get(approvalId);
      if (toastId) {
        dismissToast?.(toastId);
      }

      // Clean up approvalToasts mapping
      if (state.approvalToasts) {
        const newApprovalToasts = new Map(state.approvalToasts);
        newApprovalToasts.delete(approvalId);
        updateChat(sessionId, { approvalToasts: newApprovalToasts });
      }

      // Remove from pending approvals
      const pendingApprovals = (state.pendingApprovals || []).filter(
        (id) => id !== approvalId,
      );
      const { [approvalId]: _answered, ...pendingApprovalTurnIds } =
        state.pendingApprovalTurnIds ?? {};
      updateChat(sessionId, {
        pendingApprovals,
        pendingApprovalTurnIds,
        ...(outcome === 'answered'
          ? {
              answeredApprovals: [
                ...new Set([...(state.answeredApprovals ?? []), approvalId]),
              ],
            }
          : {}),
      });

      // Which decision settled an already-answered request is not ours to
      // claim; the durable `request.resolved` carries it.
      if (outcome === 'already-settled') return outcome;

      // For 'trust', add tool to session-specific autoApprove list
      if (action === 'trust') {
        const sessionAutoApprove = [...(state.sessionAutoApprove || [])];
        if (!sessionAutoApprove.includes(toolName)) {
          sessionAutoApprove.push(toolName);
        }
        updateChat(sessionId, { sessionAutoApprove });
      }

      // Update tool call state in streaming message if present
      if (state.streamingMessage?.contentParts) {
        const updatedParts = state.streamingMessage.contentParts.map((part) => {
          if (
            part.type === 'tool-invocation' &&
            part.approvalId === approvalId
          ) {
            return {
              ...part,
              needsApproval: false,
              cancelled: !approved,
              approvalStatus: (action === 'trust' ||
              action === 'trust-server' ||
              action === 'trust-rule' ||
              action === 'trust-all'
                ? 'auto-approved'
                : approved
                  ? 'user-approved'
                  : 'user-denied') as
                | 'auto-approved'
                | 'user-approved'
                | 'user-denied',
            };
          }
          return part;
        });

        updateChat(sessionId, {
          streamingMessage: {
            ...state.streamingMessage,
            contentParts: updatedParts,
          },
        });
      }
      return outcome;
    },
    [apiBase, capture, target, updateChat, dismissToast],
  );
  return Object.assign(answer, {
    inspect,
    inspectionKey,
    exact,
    choiceAllowed,
    input,
    task,
    taskInput,
    answerAllowed:
      !target?.record?.readOnly &&
      !target?.record?.answeringDeniedReason &&
      (!target?.station ||
        (target.station.isCurrent() &&
          target.station.capabilities.approvalAnswer.state === 'allowed')),
  });
}
