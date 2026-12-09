import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import type {
  CanonicalRuntimeEvent,
  RequestOpenedEvent,
} from '@kontourai/station-contracts/runtime-events';
import {
  approvalDecisions,
  isCardAnsweredRequestEvent,
} from '@kontourai/station-shared/input-request';
import {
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

export const SERVER_LOG_APPROVAL_TITLE = 'Allow this server log query?';

function isServerLogApproval(event: RequestOpenedEvent): boolean {
  return (
    event.requestType === 'approval' &&
    event.title === SERVER_LOG_APPROVAL_TITLE &&
    event.payload?.toolName === 'read_logs'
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
