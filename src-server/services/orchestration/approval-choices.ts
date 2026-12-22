import {
  type AllowedApprovalDecision,
  approvalChoicesOutsideOwnerChat,
} from '@kontourai/station-contracts/input-request';
import type {
  CanonicalRuntimeEvent,
  RequestOpenedEvent,
} from '@kontourai/station-contracts/runtime-events';
import type { ConversationMessage } from '@kontourai/station-shared/conversation-message';
import {
  approvalDecisions,
  isCardAnsweredRequestEvent,
} from '@kontourai/station-shared/input-request';
import {
  CLAUDE_WORKSPACE_RULES_MARK,
  SESSION_ALL_GRANT_LABEL,
  STATION_BROWSER_SERVER_GRANT_LABEL,
  toolApprovalPolicy,
  toolRequestAllGrantFromPayload,
  toolRequestFromPayload,
  toolRequestGrantLabel,
  toolRequestRuleGrantFromPayload,
  toolRequestServerGrantFromPayload,
  toolRequestSessionGrantFromPayload,
} from '@kontourai/station-shared/tool-request-preview';

function isServerLogApproval(event: RequestOpenedEvent): boolean {
  return event.approvalOrigin === 'server-log';
}

/** #6861: the Claude adapter asks whether a settings file may allow tools. */
export function isClaudeWorkspaceRulesRequest(
  event: Pick<RequestOpenedEvent, 'provider' | 'payload'>,
): boolean {
  return (
    event.provider === 'claude' &&
    event.payload?.[CLAUDE_WORKSPACE_RULES_MARK] === true
  );
}

export function computeAllowedApprovalDecisions(
  event: RequestOpenedEvent,
): AllowedApprovalDecision[] | undefined {
  if (event.requestType === 'input' || isCardAnsweredRequestEvent(event))
    return undefined;
  if (isServerLogApproval(event)) {
    return approvalDecisions({
      sessionGrantLabel: 'Allow server log queries for this session',
    }).map((choice) => ({ ...choice, requiresOwnerChat: true }));
  }
  // #6067: one Agent and one target, answered by a person. No session,
  // server or "allow everything" grant is offered: none could cover it.
  if (event.approvalOrigin === 'default-tools-target') {
    return approvalDecisions({
      onceLabel: 'Approve',
      singleCallApproval: true,
    }).map((choice) =>
      choice.decision === 'decline' ? { ...choice, label: 'Decline' } : choice,
    );
  }
  // #6861: it speaks for every later chat in the project, so only the owner
  // may allow it. Anyone who may answer approvals can keep it asking.
  if (isClaudeWorkspaceRulesRequest(event)) {
    return approvalDecisions({
      onceLabel: 'Allow this file',
      singleCallApproval: true,
      includeCancel: true,
    }).map((choice) =>
      choice.decision === 'accept'
        ? { ...choice, requiresOwnerChat: true }
        : choice.decision === 'decline'
          ? { ...choice, label: 'Keep asking' }
          : choice,
    );
  }
  const { payload, provider } = event;
  const grant = toolRequestSessionGrantFromPayload(payload, provider);
  return approvalDecisions({
    canAllow: toolApprovalPolicy(payload, provider).once,
    sessionGrantLabel: toolRequestGrantLabel(
      toolRequestFromPayload(payload).toolName,
      grant,
    ),
    ruleGrantLabel: toolRequestRuleGrantFromPayload(payload, provider)?.label,
    serverGrantLabel:
      toolRequestServerGrantFromPayload(payload, provider) === 'server'
        ? STATION_BROWSER_SERVER_GRANT_LABEL
        : undefined,
    allGrantLabel: toolRequestAllGrantFromPayload(payload, provider)
      ? SESSION_ALL_GRANT_LABEL
      : undefined,
    includeCancel: true,
  }).map((choice) =>
    grant === 'tool' &&
    choice.decision === 'acceptForSession' &&
    !choice.sessionGrantScope
      ? { ...choice, bulkToolGrant: true }
      : grant === 'edit-mode' &&
          choice.decision === 'acceptForSession' &&
          !choice.sessionGrantScope
        ? { ...choice, requiresApprovalMode: true }
        : choice,
  );
}

/** Stamp at publication. Adapter-supplied choices cannot override this projection. */
export function publishApprovalDecisions(
  event: CanonicalRuntimeEvent,
): CanonicalRuntimeEvent {
  if (event.method !== 'request.opened') return event;
  const { allowedDecisions: _adapterChoices, ...opening } = event;
  const allowedDecisions = computeAllowedApprovalDecisions(opening);
  return allowedDecisions ? { ...opening, allowedDecisions } : opening;
}

/** Project owner-chat choices at the authenticated viewer boundary. */
function approvalChoicesForViewer<
  T extends { allowedDecisions?: AllowedApprovalDecision[] },
>(source: T, ownerChat: boolean): T {
  if (
    ownerChat ||
    !source.allowedDecisions?.some(
      (choice) => choice.decision !== 'cancel' && choice.requiresOwnerChat,
    )
  )
    return source;
  const visible = approvalChoicesOutsideOwnerChat(source.allowedDecisions);
  return { ...source, allowedDecisions: visible?.length ? visible : undefined };
}

export function approvalMessagesForViewer(
  messages: readonly ConversationMessage[],
  ownerChat: boolean,
): ConversationMessage[] {
  return messages.map((message) =>
    ownerChat || !Array.isArray(message.parts)
      ? message
      : {
          ...message,
          parts: message.parts.map((part) =>
            part.type === 'tool-invocation'
              ? approvalChoicesForViewer(part, false)
              : part,
          ),
        },
  );
}

export function approvalEventForViewer(
  event: CanonicalRuntimeEvent,
  ownerChat: boolean,
): CanonicalRuntimeEvent {
  return event.method === 'request.opened'
    ? approvalChoicesForViewer(event, ownerChat)
    : event;
}

/** Whether someone who is not in the owner's own chat has an answer to give. */
export function answerableOutsideOwnerChat(
  event: CanonicalRuntimeEvent,
): boolean {
  if (event.method !== 'request.opened') return true;
  const shown = approvalChoicesForViewer(event, false);
  return (
    shown === event ||
    shown.allowedDecisions?.some((choice) => choice.decision !== 'cancel') ===
      true
  );
}

export function restoreApprovalDecisions(
  event: CanonicalRuntimeEvent,
): CanonicalRuntimeEvent {
  return event.method === 'request.opened' &&
    ((event.allowedDecisions === undefined && !event.spilledContent) ||
      (isServerLogApproval(event) &&
        !event.allowedDecisions?.some(
          (choice) => choice.decision !== 'cancel' && choice.requiresOwnerChat,
        )))
    ? publishApprovalDecisions(event)
    : event;
}
