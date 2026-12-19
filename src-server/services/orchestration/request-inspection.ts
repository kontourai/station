import {
  ATTENTION_DECISION_BODY_MAX_CHARS,
  ATTENTION_REQUEST_ID_MAX_CHARS,
  type AttentionRequestInspection,
  type AttentionRequestReference,
} from '@kontourai/station-contracts/attention';
import { approvalChoicesOutsideOwnerChat } from '@kontourai/station-contracts/input-request';
import {
  hasRuntimeEventContentRefs,
  isRuntimeEventContentRef,
  requestBoundCallIds,
} from '@kontourai/station-contracts/runtime-event-content';
import type { RequestOpenedEvent } from '@kontourai/station-contracts/runtime-events';
import { displayMultilineText } from '@kontourai/station-shared/display-text';
import {
  inputRequestUrlFromRequestEvent,
  isCardAnsweredRequestEvent,
} from '@kontourai/station-shared/input-request';
import { redactSecrets } from '@kontourai/station-shared/redaction';
import {
  toolRequestDisplayName,
  toolRequestFromPayload,
  toolRequestPreviewFromPayload,
} from '@kontourai/station-shared/tool-request-preview';
import { approvalContentBinding } from './event-content-spill.js';
import type { EventStore } from './event-store.js';
import { presentOpenRequest } from './request-presentation.js';

export function attentionRequestReference(
  request: RequestOpenedEvent,
  expectedThreadId?: string,
): AttentionRequestReference | undefined {
  if (expectedThreadId !== undefined && request.threadId !== expectedThreadId)
    return undefined;
  if (
    request.requestType !== 'approval' &&
    request.requestType !== 'permission'
  )
    return undefined;
  const values = [request.threadId, request.requestId, request.eventId];
  if (
    values.some(
      (value) =>
        typeof value !== 'string' ||
        !value.trim() ||
        value.length > ATTENTION_REQUEST_ID_MAX_CHARS,
    )
  )
    return undefined;
  return {
    threadId: request.threadId,
    requestId: request.requestId,
    requestEventId: request.eventId,
  };
}

export class RequestEventGuardError extends Error {
  constructor(
    readonly code:
      | 'request_event_changed'
      | 'request_verification_unavailable'
      | 'request_content_not_loaded',
    message: string,
  ) {
    super(message);
    this.name = 'RequestEventGuardError';
  }
}

type InspectedRequestFact =
  | Omit<
      Extract<AttentionRequestInspection, { state: 'open' }>,
      'answerability' | 'canRespond'
    >
  | Exclude<AttentionRequestInspection, { state: 'open' }>;

/** Only structured, complete call arguments can support a decision in a row. */
function inlineDecisionBody(
  event: RequestOpenedEvent,
  store?: Pick<EventStore, 'boundToolStartedEvents'>,
): string | undefined {
  const payload = event.payload;
  if (
    !payload ||
    event.spilledContent ||
    hasRuntimeEventContentRefs(payload) ||
    payload.inputRequest !== undefined ||
    payload.mcpElicitation !== undefined ||
    payload.questionnaire !== undefined ||
    payload.networkApprovalContext != null ||
    payload.grantRoot != null
  )
    return undefined;

  const boundIds = requestBoundCallIds(event);
  if (boundIds.length > 1) return undefined;
  if (boundIds.length) {
    try {
      const bound = store?.boundToolStartedEvents(event.threadId, boundIds);
      if (
        !bound?.length ||
        bound.some(
          (tool) => tool.spilledContent || hasRuntimeEventContentRefs(tool),
        )
      )
        return undefined;
    } catch {
      return undefined;
    }
  }
  const { toolName, toolInput } = toolRequestFromPayload(payload);
  let body: string | undefined;
  if (
    event.provider === 'codex' &&
    typeof payload.command === 'string' &&
    (payload.kind === undefined || payload.kind === 'command') &&
    payload.command.trim()
  ) {
    body =
      typeof payload.cwd === 'string' && payload.cwd.trim()
        ? `${payload.command}

Working directory: ${payload.cwd}`
        : payload.command;
  } else if (toolName && toolInput && typeof toolInput === 'object') {
    body = `${toolName}
${JSON.stringify(toolInput, null, 2)}`;
  }
  if (
    !body?.trim() ||
    body.length > ATTENTION_DECISION_BODY_MAX_CHARS ||
    redactSecrets(body) !== body
  )
    return undefined;
  // Check that safe display changes only ASCII padding. Preserve it in the
  // approved text, where whitespace can matter to a command or argument.
  const withoutPadding = body
    .split('\n')
    .map((line) => line.replace(/^ +| +$/g, '').replace(/ +/g, ' '))
    .filter(Boolean)
    .join('\n');
  return displayMultilineText(body) === withoutPadding ? body : undefined;
}

export function inspectRequestEvent(
  store:
    | Pick<
        EventStore,
        | 'readCurrentRequestEvent'
        | 'boundToolStartedEvents'
        | 'resolveCanonicalEventContent'
      >
    | undefined,
  reference: AttentionRequestReference,
  expectedProvider?: string,
): InspectedRequestFact {
  const unavailable = (): InspectedRequestFact => ({
    state: 'unavailable',
    reference,
    message:
      'This request could not be verified. Refresh attention before responding.',
  });
  if (!store) return unavailable();
  let current: ReturnType<EventStore['readCurrentRequestEvent']>;
  try {
    current = store.readCurrentRequestEvent(
      reference.threadId,
      reference.requestId,
    );
  } catch {
    return unavailable();
  }
  if (current.state !== 'found') return unavailable();
  const event = current.event.payload;
  if (
    current.event.threadId !== reference.threadId ||
    event.eventId !== current.event.id ||
    event.method !== current.event.method ||
    event.provider !== current.event.provider ||
    (expectedProvider !== undefined && event.provider !== expectedProvider) ||
    event.threadId !== reference.threadId ||
    event.requestId !== reference.requestId
  )
    return unavailable();
  if (event.method === 'request.resolved')
    return {
      state: 'resolved',
      reference,
      message: 'This request has already been resolved.',
    };
  if (event.method !== 'request.opened') return unavailable();
  if (
    current.event.id !== reference.requestEventId ||
    event.eventId !== reference.requestEventId
  ) {
    return {
      state: 'changed',
      reference,
      message:
        'This request changed after the attention item was created. Refresh attention and inspect the current request.',
    };
  }
  if (
    !attentionRequestReference(event) ||
    typeof event.createdAt !== 'string' ||
    event.createdAt.length > 128 ||
    !Number.isFinite(Date.parse(event.createdAt)) ||
    typeof event.title !== 'string' ||
    (event.description !== undefined &&
      typeof event.description !== 'string' &&
      !isRuntimeEventContentRef(event.description)) ||
    (event.payload !== undefined &&
      (!event.payload ||
        typeof event.payload !== 'object' ||
        Array.isArray(event.payload)))
  )
    return unavailable();
  const decisionBody = inlineDecisionBody(
    event,
    store?.boundToolStartedEvents
      ? { boundToolStartedEvents: store.boundToolStartedEvents.bind(store) }
      : undefined,
  );
  const withoutOwnerOnlyChoices = approvalChoicesOutsideOwnerChat(
    event.allowedDecisions,
  );
  const canLoadAllow =
    withoutOwnerOnlyChoices === undefined ||
    withoutOwnerOnlyChoices.some((choice) => choice.decision === 'accept');
  let allowedDecisions = withoutOwnerOnlyChoices;
  let approvalContentDigest: string | undefined;
  if (canLoadAllow) {
    try {
      const binding = approvalContentBinding(event, (callIds) =>
        store.boundToolStartedEvents(reference.threadId, callIds),
      );
      if (binding.required) {
        approvalContentDigest = binding.viewedContentDigest;
        allowedDecisions ??= approvalChoicesOutsideOwnerChat(
          store.resolveCanonicalEventContent(event).allowedDecisions,
        );
      }
    } catch {
      return unavailable();
    }
  }
  // One bounded line each, the same reading the toast and card use.
  const toolName = toolRequestDisplayName(
    toolRequestFromPayload(event.payload).toolName,
  );
  const preview = toolRequestPreviewFromPayload(event.payload);
  return {
    state: 'open',
    reference,
    ...(approvalContentDigest ? { approvalContentDigest } : {}),
    provider: event.provider,
    requestType: event.requestType as 'approval' | 'permission',
    ...presentOpenRequest(event),
    ...(toolName ? { toolName } : {}),
    ...(preview ? { preview } : {}),
    ...(decisionBody ? { decisionBody } : {}),
    ...(event.guardianReason ? { guardianReason: event.guardianReason } : {}),
    openedAt: event.createdAt,
    // Every choice the engine offers this viewer, session grants included
    // (owner-chat-only ones were removed above). `cancel` is not a person's
    // choice here.
    ...(allowedDecisions
      ? {
          allowedDecisions: allowedDecisions.filter(
            (choice) => choice.decision !== 'cancel',
          ),
        }
      : {}),
    ...(allowedDecisions &&
    !allowedDecisions.some((choice) => choice.decision === 'accept')
      ? { approvalOnceUnavailable: true as const }
      : {}),
    ...(isCardAnsweredRequestEvent(event) ? { requiresAnswers: true } : {}),
  };
}

/** An input answer cannot reuse the approval/permission decision channel. */
export function inputRequestReference(
  request: RequestOpenedEvent,
  expectedThreadId: string,
): AttentionRequestReference | undefined {
  if (request.requestType !== 'input' || request.threadId !== expectedThreadId)
    return undefined;
  if (
    [request.threadId, request.requestId, request.eventId].some(
      (value) =>
        typeof value !== 'string' ||
        !value.trim() ||
        value.length > ATTENTION_REQUEST_ID_MAX_CHARS,
    )
  )
    return undefined;
  return {
    threadId: request.threadId,
    requestId: request.requestId,
    requestEventId: request.eventId,
  };
}

export function readCurrentInputRequest(
  store: Pick<EventStore, 'readCurrentRequestEvent'> | undefined,
  reference: AttentionRequestReference,
  provider?: string,
  options?: { includeLink: boolean },
): RequestOpenedEvent | null {
  if (!store) return null;
  try {
    const current = store.readCurrentRequestEvent(
      reference.threadId,
      reference.requestId,
    );
    if (current.state !== 'found') return null;
    const event = current.event.payload;
    if (
      event.method !== 'request.opened' ||
      current.event.method !== event.method ||
      event.eventId !== current.event.id ||
      event.eventId !== reference.requestEventId ||
      event.threadId !== reference.threadId ||
      current.event.threadId !== reference.threadId ||
      event.requestId !== reference.requestId ||
      event.provider !== current.event.provider ||
      (provider !== undefined && event.provider !== provider) ||
      (!inputRequestReference(event, reference.threadId) &&
        !(options?.includeLink && inputRequestUrlFromRequestEvent(event)))
    )
      return null;
    return event;
  } catch {
    return null;
  }
}
