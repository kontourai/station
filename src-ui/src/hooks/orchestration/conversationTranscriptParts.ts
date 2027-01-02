import type { OrchestrationSequencedEvent } from '@kontourai/station-contracts/orchestration';
import type {
  ConversationMessage,
  MessagePart,
} from '@kontourai/station-shared/conversation-message';
import type { ChatMessage } from '../../types';
import { extractUIBlocks } from '../../utils/uiBlocks';
import { upsertToolResultBlocks } from './messageParts';

type ContentPart = NonNullable<ChatMessage['contentParts']>[number];

/**
 * The ONE mapping from a projected conversation part to the content part the
 * message renderers (`MessageContent`, `MessageBubble`) read. The chat dock
 * used to own it inline; the Activity session detail rendered the same
 * projection with a hand-picked subset of these fields, so a runtime error's
 * code (translation), a file's blobRef/name, a cancelled or approval-bound
 * call all rendered differently in the two places for one event.
 */
export function conversationPartToContentParts(
  part: MessagePart,
): ContentPart[] {
  const mapped = {
    type: part.type,
    content: part.text,
    url: part.url,
    blobRef: part.blobRef,
    mediaType: part.mediaType,
    name: part.name,
    toolCallId: part.toolCallId,
    sourceEventId: part.sourceEventId,
    toolName: part.toolName,
    ...(part.toolKind !== undefined ? { toolKind: part.toolKind } : {}),
    ...(part.toolTitle !== undefined ? { toolTitle: part.toolTitle } : {}),
    ...(part.toolServerTitle !== undefined
      ? { toolServerTitle: part.toolServerTitle }
      : {}),
    args: part.args,
    result: part.result,
    output: part.output,
    ...(part.htmlReply ? { htmlReply: part.htmlReply } : {}),
    ...(part.mcpAppPreview ? { mcpAppPreview: part.mcpAppPreview } : {}),
    ...(part.claudeArtifact ? { claudeArtifact: part.claudeArtifact } : {}),
    ...(part.appearanceProposal
      ? { appearanceProposal: part.appearanceProposal }
      : {}),
    ...(part.stationControlRefusal
      ? { stationControlRefusal: part.stationControlRefusal }
      : {}),
    ...(part.outputTruncated ? { outputTruncated: true } : {}),
    ...(part.modelReroute ? { modelReroute: part.modelReroute } : {}),
    error: part.error,
    cancelled: part.cancelled,
    state: part.state,
    isError: part.isError,
    progressMessage: part.progressMessage,
    ...(part.startedAt !== undefined ? { startedAt: part.startedAt } : {}),
    ...(part.completedAt !== undefined
      ? { completedAt: part.completedAt }
      : {}),
    runtimeError: part.runtimeError,
    runtimeErrorCode: part.runtimeErrorCode,
    needsApproval: part.needsApproval,
    approvalId: part.approvalId,
    approvalThreadId: part.approvalThreadId,
    approvalEventId: part.approvalEventId,
    ...(part.approvalContentEvent
      ? { approvalContentEvent: part.approvalContentEvent }
      : {}),
    ...(part.spilledText ? { spilledText: part.spilledText } : {}),
    ...(part.contentThreadId ? { contentThreadId: part.contentThreadId } : {}),
    ...(part.approvalToolName !== undefined
      ? { approvalToolName: part.approvalToolName }
      : {}),
    approvalSessionGrant: part.approvalSessionGrant,
    allowedDecisions: part.allowedDecisions,
    approvalServerGrant: part.approvalServerGrant,
    approvalRuleGrant: part.approvalRuleGrant,
    ...(part.approvalAllGrant ? { approvalAllGrant: true as const } : {}),
    approvalStatus: part.approvalStatus,
    ...(part.approvalDecidedBy
      ? { approvalDecidedBy: part.approvalDecidedBy }
      : {}),
    ...(part.inputRequestRecord
      ? { inputRequestRecord: { ...part.inputRequestRecord } }
      : {}),
  } as ContentPart;
  // Preserve the same tool-result identity and sanitized blocks as the live
  // renderer when a completed turn enters durable replay.
  return part.type === 'tool-invocation' &&
    part.sourceEventId &&
    part.toolCallId
    ? (upsertToolResultBlocks(
        [mapped],
        part.toolCallId,
        part.sourceEventId,
        extractUIBlocks(part.output),
      ) as ContentPart[])
    : [mapped];
}

/**
 * A durable window read plus the live frames it does not hold, in server
 * sequence order: the chat dock's stitching, shared with the session detail.
 * Live frames come from the document-wide sequenced store, which keeps every
 * frame of an open turn (bounded per Station, with a truncation watermark the
 * caller answers by re-reading the window) instead of a per-view cap.
 */
export function stitchWindowWithLiveEvents(input: {
  windowEvents: readonly OrchestrationSequencedEvent[];
  watermark: number | undefined;
  liveEvents: readonly OrchestrationSequencedEvent[];
  threadIds: ReadonlySet<string | undefined>;
  previous?: readonly OrchestrationSequencedEvent[];
}): readonly OrchestrationSequencedEvent[] {
  const watermark =
    input.watermark ??
    Math.max(0, ...input.windowEvents.map((item) => item.sequence));
  // The newest window page is capped by count and bytes: a long turn reads
  // back as its `turn.started` plus its tail, with nothing between. A live
  // frame of a turn the page shows, inside the page's range but missing from
  // it, is that gap rather than a stale duplicate. Anything else at or below
  // the watermark is left to paging.
  const oldestRead = input.windowEvents.length
    ? Math.min(...input.windowEvents.map((item) => item.sequence))
    : watermark + 1;
  const windowTurnIds = new Set(
    input.windowEvents.map((item) => item.event.turnId).filter(Boolean),
  );
  const events = [...input.windowEvents];
  const persistedIds = new Set(
    input.windowEvents.map((item) => item.event.eventId).filter(Boolean),
  );
  const persistedSequences = new Set(
    input.windowEvents.map((item) => item.sequence),
  );
  for (const item of input.liveEvents) {
    if (!input.threadIds.has(item.event.threadId)) continue;
    if (
      item.sequence <= watermark &&
      (item.sequence < oldestRead || !windowTurnIds.has(item.event.turnId))
    )
      continue;
    if (
      persistedIds.has(item.event.eventId) ||
      persistedSequences.has(item.sequence)
    )
      continue;
    events.push(item);
  }
  events.sort((left, right) => left.sequence - right.sequence);
  const previous = input.previous ?? input.windowEvents;
  return events.length === previous.length &&
    events.every((item, index) => item === previous[index])
    ? previous
    : events;
}

/** Preserve message provenance and content consistently in dock and record readers. */
export function conversationMessageToChatMessage(
  message: ConversationMessage,
): ChatMessage {
  const metadata = message.metadata;
  return {
    id: message.id,
    role: message.role,
    content: message.parts
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join(''),
    contentParts: message.parts.flatMap(conversationPartToContentParts),
    timestamp: metadata?.timestamp,
    model: metadata?.model ?? undefined,
    modelOptions: metadata?.modelOptions,
    turnId: metadata?.turnId,
    sessionId: metadata?.sessionId,
    sourceEventId: metadata?.sourceEventId,
    steerInterruptedRun: metadata?.steerInterruptedRun,
    fullAccessRefused: metadata?.fullAccessRefused,
    steer: metadata?.steer,
    stationCheckBack: metadata?.stationCheckBack,
    stationMemoryContinuation: metadata?.stationMemoryContinuation,
    stationRestartContinuation: metadata?.stationRestartContinuation,
    turnInterruptedContinuation: metadata?.turnInterruptedContinuation,
    stationOrigin: metadata?.stationOrigin,
    rewound: metadata?.rewound,
    interruptedTurnBoundaryId: metadata?.interruptedTurnBoundaryId,
    turnObservationLost: metadata?.turnObservationLost,
    sender: metadata?.sender,
    answerEligible: metadata?.answerEligible,
    provenance: metadata?.provenance,
    hostImages: metadata?.hostImages,
    turnEnded: metadata?.turnEnded,
    turnEndedReason: metadata?.turnEndedReason,
    turnStoppedBy: metadata?.turnStoppedBy,
    turnCutOff: metadata?.turnCutOff,
  };
}
