import { chatHostImageMapFromEvent } from '@kontourai/station-contracts/chat-host-images';
import { claudeArtifactLinkOfEvent } from '@kontourai/station-contracts/claude-artifact';
import { appearanceProposalReferenceOfEvent } from '@kontourai/station-contracts/custom-appearance';
import type {
  InputRequestOutcome,
  InputRequestRecord,
} from '@kontourai/station-contracts/input-request';
import { withoutTrailingText } from '@kontourai/station-shared/runtime-event-projection';
import { toolPurposeView } from '../../components/chat/tool-display-view';
import type { StationStateScope } from '../../connections/station-state';
import type { ChatContentPart } from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { serverTurnLive } from '../../utils/conversation-activity';
import {
  derivePlanArtifactFromStreamingDelta,
  derivePlanArtifactFromStreamingState,
} from '../../utils/planArtifacts';
import { extractUIBlocks } from '../../utils/uiBlocks';
import {
  appendStreamingText,
  createAssistantStreamingMessage,
  streamingTextTail,
  toolPartSettleableBy,
  upsertTextPart,
  upsertToolPart,
  upsertToolResultBlocks,
  upsertToolResultFiles,
} from './messageParts';
import type { OrchestrationEvent } from './types';

function getStreamingMessage(
  chat: ReturnType<typeof activeChatsStore.getSnapshot>[string],
) {
  return chat.streamingMessage || createAssistantStreamingMessage();
}

/**
 * #2309: is this delta provider output with no turn open? A CLI can finish
 * background work after its turn closed and then reply on its own: its
 * deltas carry no turn id, and no terminal turn event will ever follow them
 * (conversation claude:1790098279239 read as active forever this way). A
 * delta that names a turn is always in-turn. One that names none is turn-less
 * when no turn is open by the server's record (or, on an older server, by
 * the legacy fold's explicit `false`), and this composer is not waiting on
 * its own send to open one.
 */
function isTurnlessDelta(
  chat: ReturnType<typeof activeChatsStore.getSnapshot>[string],
  event: { turnId?: string },
): boolean {
  if (event.turnId !== undefined) return false;
  const server = serverTurnLive(chat);
  if (server !== undefined) return !server;
  return chat.orchestrationTurnOpen === false && chat.status !== 'sending';
}

/**
 * Turn-less output is not a live stream, so it never builds the streaming
 * shell. It is durable, though, and the server's transcript projection folds
 * it into a message, so the bounded window is asked to re-read: debounced
 * while the output keeps coming, and at least every
 * `TURNLESS_REFETCH_MAX_WAIT_MS` so a long reply still appears as it grows.
 */
const TURNLESS_REFETCH_DEBOUNCE_MS = 1_500;
const TURNLESS_REFETCH_MAX_WAIT_MS = 10_000;
const turnlessRefetch = new Map<
  string,
  { timer: ReturnType<typeof setTimeout>; firstAt: number }
>();

function scheduleTurnlessRefetch(
  threadId: string,
  now = Date.now(),
  station?: StationStateScope,
): void {
  const chatStore = activeChatsStore.forStation(station);
  const refetchKey = JSON.stringify([station?.runtimeKey ?? 'host', threadId]);
  const pending = turnlessRefetch.get(refetchKey);
  if (pending) clearTimeout(pending.timer);
  const firstAt = pending?.firstAt ?? now;
  const delay = Math.max(
    0,
    Math.min(
      TURNLESS_REFETCH_DEBOUNCE_MS,
      firstAt + TURNLESS_REFETCH_MAX_WAIT_MS - now,
    ),
  );
  const timer = setTimeout(() => {
    turnlessRefetch.delete(refetchKey);
    const chat = chatStore.getChatForExecutionSession(threadId);
    if (!chat) return;
    chatStore.updateChat(threadId, {
      orchestrationHistoryRevision:
        (chat.orchestrationHistoryRevision ?? 0) + 1,
    });
  }, delay);
  turnlessRefetch.set(refetchKey, { timer, firstAt });
}

export function handleTextDeltaEvent(
  event: Extract<OrchestrationEvent, { method: 'content.text-delta' }>,
  station?: StationStateScope,
) {
  handleContentDelta(event, 'text', station);
}

export function handleReasoningDeltaEvent(
  event: Extract<OrchestrationEvent, { method: 'content.reasoning-delta' }>,
  station?: StationStateScope,
) {
  handleContentDelta(event, 'reasoning', station);
}

/**
 * #6860: per Session, the newest text item its live reply grew from and how
 * much of it this client received: what a `content.text-discarded` takes back.
 * `end` is where that text ends in the reply. Another length there means
 * something else rewrote the reply, and the count no longer describes it.
 */
interface ReceivedTextItem {
  turnId?: string;
  itemId: string;
  length: number;
  end: number;
  /** An earlier part of the item is in the reply but was not counted. */
  partial?: true;
}
const receivedTextItems = new Map<string, ReceivedTextItem>();
const RECEIVED_TEXT_ITEMS_MAX = 64;

function receivedTextKey(threadId: string, station?: StationStateScope) {
  return JSON.stringify([station?.runtimeKey ?? 'host', threadId]);
}

function countReceivedText(
  event: Extract<OrchestrationEvent, { method: 'content.text-delta' }>,
  before: number,
  station?: StationStateScope,
) {
  const key = receivedTextKey(event.threadId, station);
  const last = receivedTextItems.get(key);
  const same = last?.itemId === event.itemId && last.turnId === event.turnId;
  receivedTextItems.delete(key);
  receivedTextItems.set(key, {
    turnId: event.turnId,
    itemId: event.itemId,
    length: (same ? last.length : 0) + event.delta.length,
    end: before + event.delta.length,
    ...((same && (last.partial || last.end !== before)) ||
    // The first text this client counts, after text it did not.
    (!last && before > 0)
      ? { partial: true as const }
      : {}),
  });
  if (receivedTextItems.size > RECEIVED_TEXT_ITEMS_MAX) {
    const oldest = receivedTextItems.keys().next().value;
    if (oldest !== undefined) receivedTextItems.delete(oldest);
  }
}

/** #6860: the engine is rewriting the message it had half written. */
export function handleTextDiscardedEvent(
  event: Extract<OrchestrationEvent, { method: 'content.text-discarded' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  const message = chat?.streamingMessage;
  const key = receivedTextKey(event.threadId, station);
  const received = receivedTextItems.get(key);
  receivedTextItems.delete(key);
  const content = message?.content ?? '';
  // A plan read from the reply goes with the text it was read from.
  const plan = chat?.planArtifact;
  const read =
    plan && derivePlanArtifactFromStreamingState({ streamingMessage: message });
  const planTakenBack =
    plan &&
    read?.source === plan.source &&
    read.rawText.startsWith(plan.rawText);
  if (
    !message ||
    !received ||
    received.itemId !== event.itemId ||
    received.turnId !== event.turnId ||
    received.partial ||
    received.end !== content.length
  ) {
    // What this client holds cannot be told apart from the abandoned text.
    // As after a reconnect (`reconnectCatchUpUpdates`): the live copy goes, so
    // the turn's end cannot commit it, and the stored transcript shows the
    // turn instead.
    if (chat)
      chatStore.updateChat(event.threadId, {
        orchestrationHistoryRevision:
          (chat.orchestrationHistoryRevision ?? 0) + 1,
        streamingMessage: undefined,
        openTurnShellSuperseded: true,
        ...(planTakenBack ? { planArtifact: null } : {}),
      });
    return;
  }
  const streamingMessage = {
    role: 'assistant' as const,
    content: content.slice(0, content.length - received.length),
    contentParts: withoutTrailingText(
      message.contentParts ?? [],
      received.length,
      'content',
    ),
  };
  // Everything left was counted: the replacement starts at a known place.
  receivedTextItems.set(key, {
    itemId: '',
    length: 0,
    end: streamingMessage.content.length,
  });
  chatStore.updateChat(event.threadId, {
    streamingMessage,
    ...(planTakenBack
      ? {
          planArtifact: derivePlanArtifactFromStreamingState(
            { streamingMessage },
            event.createdAt,
          ),
        }
      : {}),
  });
}

function handleContentDelta(
  event: Extract<
    OrchestrationEvent,
    { method: 'content.text-delta' | 'content.reasoning-delta' }
  >,
  type: 'text' | 'reasoning',
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (!chat) return;
  if (isTurnlessDelta(chat, event)) {
    scheduleTurnlessRefetch(event.threadId, undefined, station);
    return;
  }
  const streamingMessage = getStreamingMessage(chat);

  const split =
    type === 'text' ? streamingTextTail(streamingMessage) : undefined;
  const content =
    type === 'text'
      ? `${streamingMessage.content || ''}${event.delta}`
      : streamingMessage.content;
  const nextStreamingMessage = split
    ? appendStreamingText(content, split.completed, {
        ...split.tail,
        content: split.tail.content + event.delta,
      })
    : {
        role: 'assistant' as const,
        content,
        contentParts: upsertTextPart(
          streamingMessage.contentParts,
          type,
          event.delta,
          event.itemId,
        ),
      };

  if (event.method === 'content.text-delta')
    countReceivedText(event, (streamingMessage.content || '').length, station);

  // #2309: no `status: 'sending'` here. A delta is content for a turn some
  // other signal already opened; it never mints liveness on its own.
  chatStore.updateChat(event.threadId, {
    // Real content is flowing — the transient "Thinking…" hint is stale.
    activityHint: undefined,
    streamingMessage: nextStreamingMessage,
    // The terminal fold also parses the final unterminated line.
    planArtifact: derivePlanArtifactFromStreamingDelta(
      chat,
      nextStreamingMessage,
      type,
      event.delta,
      event.createdAt,
      split?.tail ?? streamingMessage.contentParts?.at(-1),
    ),
  });
}

/**
 * station#1569 (item 2) / station#1586 (item 4): does a message's own turn
 * identity contradict the turn an event names? Both ids must be present — a
 * message carrying no turn id makes no competing claim, and rejecting it
 * would strand every pre-turn-id row.
 *
 * Stated once and shared by all three tool handlers: the terminal's
 * historical scan, and (station#1586 M1) the opener and progress paths that
 * write into the streaming shell.
 */
function turnContradicts(
  messageTurnId: string | undefined,
  eventTurnId: string | undefined,
): boolean {
  return (
    eventTurnId !== undefined &&
    messageTurnId !== undefined &&
    messageTurnId !== eventTurnId
  );
}

/**
 * Newest-first index of the committed ASSISTANT message belonging to
 * `turnId`.
 *
 * The role filter is load-bearing (station#1586 fix round, B): a failed turn's
 * only turnId-bearing message is the `role: 'user'` error marker
 * `handleRuntimeErrorEvent` appends (`turnHandlers.ts`), and its renderer
 * short-circuits on `isSystemEvent` (`ChatDockBody.tsx`) without ever
 * iterating `contentParts`. Routing a tool row there would file it where
 * nothing renders it — worse than the documented fallback, which at least
 * shows the row on the streaming shell.
 */
function committedMessageIndexForTurn(
  messages: ReturnType<typeof activeChatsStore.getSnapshot>[string]['messages'],
  turnId: string | undefined,
): number {
  if (turnId === undefined) return -1;
  const list = messages ?? [];
  for (let position = list.length - 1; position >= 0; position -= 1) {
    const candidate = list[position];
    if (candidate.turnId === turnId && candidate.role === 'assistant') {
      return position;
    }
  }
  return -1;
}

/**
 * station#1586 (M1): the opener and progress paths wrote into the streaming
 * shell unconditionally, so a `tool.started` naming turn A that arrives after
 * turn B has opened put an A-row in B's bubble — and the terminal rule then
 * (correctly) sent A's outcome to A's own message, leaving that row running
 * forever in B. Both writers now place the row on the message whose turn the
 * event names, exactly as the terminal does; with no such message they fall
 * back to the streaming shell, which is what every pre-turn-id event and
 * every event for the turn actually streaming still gets.
 *
 * The durable side agrees (#1594): `runtime-event-projection.ts`'s
 * `tool.started` case routes a start for an already-emitted turn onto that
 * turn's message and carries it, so a reload reproduces what this shows
 * rather than folding the start by stream position.
 *
 * `isProcessingStep` is set only for the streaming path: it describes the
 * turn in flight, and activity on an EARLIER turn says nothing about it
 * (same reasoning the terminal's historical branch already carries).
 */
function upsertToolPartOnEventTurn(
  event: Extract<
    OrchestrationEvent,
    { method: 'tool.started' | 'tool.progress' }
  >,
  updates: Parameters<typeof upsertToolPart>[2],
  station?: StationStateScope,
): void {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (!chat) return;
  if (turnContradicts(chat.openTurnId, event.turnId)) {
    const messages = chat.messages ?? [];
    const index = committedMessageIndexForTurn(messages, event.turnId);
    if (index >= 0) {
      const nextMessages = [...messages];
      nextMessages[index] = {
        ...messages[index],
        contentParts: upsertToolPart(
          messages[index].contentParts,
          event.toolCallId,
          updates,
        ),
      };
      chatStore.updateChat(event.threadId, { messages: nextMessages });
      return;
    }
  }
  const streamingMessage = getStreamingMessage(chat);
  chatStore.updateChat(event.threadId, {
    activityHint: undefined,
    isProcessingStep: true,
    ...(event.method === 'tool.started'
      ? {
          planArtifact: derivePlanArtifactFromStreamingState(
            chat,
            event.createdAt,
          ),
        }
      : {}),
    streamingMessage: {
      ...streamingMessage,
      contentParts: upsertToolPart(
        streamingMessage.contentParts,
        event.toolCallId,
        updates,
      ),
    },
  });
}

export function handleToolStartedEvent(
  event: Extract<OrchestrationEvent, { method: 'tool.started' }>,
  station?: StationStateScope,
) {
  upsertToolPartOnEventTurn(
    event,
    {
      toolName: event.toolName,
      ...(event.toolKind !== undefined ? { toolKind: event.toolKind } : {}),
      ...(event.toolTitle !== undefined ? { toolTitle: event.toolTitle } : {}),
      ...(event.toolServerTitle !== undefined
        ? { toolServerTitle: event.toolServerTitle }
        : {}),
      purpose: toolPurposeView(event),
      args: event.arguments || {},
      // docs/design/event-content-spill.md: lets the row load spilled values.
      ...(event.spilledContent ? { contentThreadId: event.threadId } : {}),
      state: 'running',
      activityAt: event.createdAt,
      // `activityAt` moves with every progress frame; this is the start the
      // row's elapsed time counts from (the projection stamps the same value).
      startedAt: event.createdAt,
    },
    station,
  );
}

export function handleToolProgressEvent(
  event: Extract<OrchestrationEvent, { method: 'tool.progress' }>,
  station?: StationStateScope,
) {
  upsertToolPartOnEventTurn(
    event,
    {
      state: 'running',
      progressMessage: event.message,
      ...(event.outputReceipt?.truncated
        ? { outputTruncated: true as const }
        : {}),
      activityAt: event.createdAt,
    },
    station,
  );
}

/**
 * station#1558: does this part list already hold the call this result
 * settles? A part already pinned to a DIFFERENT terminal event id is a
 * distinct durable result and does not count.
 *
 * station#1569 (H1): shares `toolPartSettleableBy` with `upsertToolPart`
 * rather than restating it. These two must agree — this one decides WHICH
 * message the result lands on, that one decides which row inside it — and
 * when they disagreed about an `unresolved` row the scan skipped past the
 * message holding the call and the upsert then appended a second row to a
 * different message entirely.
 */
function holdsToolCall(
  parts: ChatContentPart[] | undefined,
  toolCallId: string,
  resultEventId: string | undefined,
): boolean {
  return (parts ?? []).some((part) =>
    toolPartSettleableBy(part, toolCallId, resultEventId),
  );
}

export function handleToolCompletedEvent(
  event: Extract<OrchestrationEvent, { method: 'tool.completed' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (!chat) return;
  if (
    chat.activityHint?.kind === 'retrying' &&
    !turnContradicts(chat.openTurnId, event.turnId)
  ) {
    chatStore.updateChat(event.threadId, { activityHint: undefined });
  }
  const streamingMessage = getStreamingMessage(chat);

  // archive#3117: `policyDenied` is derived server-side from the real
  // ToolCallDenial (pre-tool-policy.ts's deny, carried through the engine
  // adapter and the station-agent relay) — never inferred here from the
  // mere presence of an error. Its absence means "we don't know why this
  // failed", not "policy denied it", so no fallback is applied.
  const policyDenied = event.policyDenied === true;
  const updates = {
    toolName: event.toolName,
    ...(event.toolKind !== undefined ? { toolKind: event.toolKind } : {}),
    purpose: toolPurposeView(event),
    ...(event.stationDelivery ? { args: event.stationDelivery } : {}),
    sourceEventId: event.eventId,
    completedAt: event.createdAt,
    state:
      event.status === 'success'
        ? 'completed'
        : event.status === 'cancelled'
          ? 'cancelled'
          : // station#1558: an `unresolved` result reports that no outcome
            // will ever arrive — the session ended with the call open. It is
            // its own state: not `error` (nothing observed the tool fail),
            // not `cancelled` (nobody asked it to stop), and not `completed`
            // (there is no result). The durable projection
            // (`runtime-event-projection.ts`) derives the identical state.
            event.status === 'unresolved'
            ? 'unresolved'
            : 'error',
    result: event.output,
    ...(event.spilledContent ? { contentThreadId: event.threadId } : {}),
    ...(event.htmlReply ? { htmlReply: event.htmlReply } : {}),
    mcpAppPreview: event.mcpAppResourceUri
      ? {
          version: 1 as const,
          sessionId: event.threadId,
          eventId: event.eventId,
        }
      : undefined,
    ...(claudeArtifactLinkOfEvent(event)
      ? { claudeArtifact: claudeArtifactLinkOfEvent(event) }
      : {}),
    ...(appearanceProposalReferenceOfEvent(event)
      ? { appearanceProposal: appearanceProposalReferenceOfEvent(event) }
      : {}),
    error: event.error,
    ...(event.outputReceipt?.truncated
      ? { outputTruncated: true as const }
      : {}),
    // archive#3167: `isError` means "failed" specifically — a
    // cancellation is a correct user-initiated outcome, not a failure,
    // so it must not flip this. Anything downstream that counts
    // failures from this flag (e.g. `thread-projection.ts`'s export
    // fold) must not start counting cancellations.
    isError: event.status === 'error',
    // Overrides any call-time `approvalStatus` (e.g. an optimistic
    // 'auto-approved' from the session's own trust list) — Station's
    // own policy can deny a call the client believed was pre-approved
    // (config-protection runs before the auto-approve check), and
    // this is the authoritative, later verdict.
    ...(policyDenied ? { approvalStatus: 'policy-denied' as const } : {}),
  };

  const settle = (parts: ChatContentPart[] | undefined) => {
    const next = upsertToolPart(parts, event.toolCallId, updates);
    // `eventId` is optional on the live event envelope. A missing identity
    // is a corrupt/incomplete result, not a license to coalesce its blocks
    // by the reusable tool-call id; retain the terminal result above but
    // omit unpinnable UI blocks.
    if (!event.eventId) return next;
    const withBlocks = upsertToolResultBlocks(
      next,
      event.toolCallId,
      event.eventId,
      extractUIBlocks(event.output),
    );
    return event.attachments?.length
      ? upsertToolResultFiles(withBlocks, {
          ...event,
          eventId: event.eventId,
        })
      : withBlocks;
  };

  // station#1558: a result belongs to the turn that ISSUED the call, which
  // the event names (`turnId`, PR #1560) and which is not always the turn
  // streaming right now — a stopped turn's in-flight tool and a backgrounded
  // Task both settle after their turn's bubble was committed. Folding by
  // stream position moved the row (or invented a result-only one) onto the
  // wrong turn. The durable projection (`runtime-event-projection.ts`) and
  // the provenance fold (`turn-provenance-fold.ts`) both attribute by
  // `turnId`; this is the live path saying the same thing.
  // station#1586 (item 4): the streaming message is subject to the same turn
  // rule as every committed one. It carries no `turnId` of its own — the
  // shell is identified by `chat.openTurnId` (archive#1410) — so the check
  // reads that instead, and is otherwise the committed scan's rule verbatim:
  // a contradiction needs BOTH ids present, because a row with no turn
  // identity makes no competing claim. Without it the fast path below settled
  // by call id alone, so a terminal naming turn A landed on the streaming
  // turn B's row whenever a provider reuses call ids across turns — the
  // defect the committed scan already refuses, reached by the one route that
  // never consulted it.
  const streamingTurnContradicts = turnContradicts(
    chat.openTurnId,
    event.turnId,
  );
  if (
    streamingTurnContradicts ||
    !holdsToolCall(
      streamingMessage.contentParts,
      event.toolCallId,
      event.eventId,
    )
  ) {
    const messages = chat.messages ?? [];
    let index = -1;
    // Fix round (M2): matching the call id is not enough. When the event
    // names a turn and a committed row belongs to a DIFFERENT one, settling
    // there would put the newer turn's result on the older row — the same
    // misattribution by another route, which a provider that reuses call ids
    // across turns would hit. Such a row is skipped and the named-turn route
    // below takes over. A row carrying no turn id of its own is not a
    // mismatch: there is no competing claim, and rejecting it would strand
    // every pre-turn-id row.
    for (let position = messages.length - 1; position >= 0; position -= 1) {
      const candidate = messages[position];
      if (
        !turnContradicts(candidate.turnId, event.turnId) &&
        holdsToolCall(candidate.contentParts, event.toolCallId, event.eventId)
      ) {
        index = position;
        break;
      }
    }
    if (index === -1) {
      // No call to match anywhere: the row becomes a standalone result on the
      // turn the event names. Only when that turn has no committed message
      // either (it is the streaming one, or it predates this client's
      // history) does the streaming message take it, below.
      index = committedMessageIndexForTurn(messages, event.turnId);
    }
    if (index >= 0) {
      const nextMessages = [...messages];
      nextMessages[index] = {
        ...messages[index],
        contentParts: settle(messages[index].contentParts),
      };
      // `isProcessingStep` describes the turn in flight. A result for an
      // EARLIER turn says nothing about it, so it is left alone.
      chatStore.updateChat(event.threadId, { messages: nextMessages });
      return;
    }
  }

  // Last resort: the event's turn has no committed message and no row
  // anywhere else, so the streaming shell takes it — including when
  // `streamingTurnContradicts`, which is a disclosed gap rather than a
  // decision (station#1586 item 4). Two shapes reach it: a turn this client
  // never received in its history, and (#1594) a turn this client DID
  // stream whose shell was discarded rather than committed —
  // `handleTurnAbortedEvent` (`turnHandlers.ts`) clears `streamingMessage`
  // and `openTurnId` outright, so an aborted turn's late terminal finds no
  // message of its own either. That is pre-existing behaviour and unchanged
  // here. There is nowhere else to put the row, and dropping a terminal
  // outright would leave its call running forever.
  chatStore.updateChat(event.threadId, {
    activityHint: undefined,
    isProcessingStep: false,
    streamingMessage: {
      ...streamingMessage,
      contentParts: settle(streamingMessage.contentParts),
    },
  });
}

/**
 * #3390: the live half of an input request's transcript record. The
 * projection (`runtime-event-projection.ts`'s `request.opened`) writes the
 * record for every turn it renders; the open turn is rendered by the
 * streaming shell instead, so the record goes there too, at the same
 * position, and takes its outcome from the live `request.resolved`. Nothing
 * is written when no turn is streaming: the projection owns that row.
 */
export function openInputRequestRecordPart(
  event: { threadId: string; turnId?: string },
  record: InputRequestRecord,
  /** A decision bound to a call already on the shell has its row; skip it. */
  toolCallId?: string,
  station?: StationStateScope,
): void {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (!chat?.streamingMessage || !chat.orchestrationTurnOpen) return;
  if (turnContradicts(chat.openTurnId, event.turnId)) return;
  const parts = chat.streamingMessage.contentParts ?? [];
  if (
    parts.some(
      (part) =>
        part.inputRequestRecord?.requestId === record.requestId &&
        part.inputRequestRecord.threadId === record.threadId,
    ) ||
    (toolCallId !== undefined &&
      parts.some((part) => part.toolCallId === toolCallId))
  )
    return;
  chatStore.updateChat(event.threadId, {
    streamingMessage: {
      ...chat.streamingMessage,
      contentParts: [
        ...parts,
        { type: 'input-request', inputRequestRecord: record },
      ],
    },
  });
}

export function settleInputRequestRecordPart(
  event: { threadId: string; requestId: string },
  outcome: (kind: InputRequestRecord['kind']) => InputRequestOutcome,
  station?: StationStateScope,
): void {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  const parts = chat?.streamingMessage?.contentParts;
  if (!chat?.streamingMessage || !parts) return;
  const index = parts.findIndex(
    (part) =>
      part.inputRequestRecord?.requestId === event.requestId &&
      part.inputRequestRecord.threadId === event.threadId,
  );
  if (index < 0) return;
  const record = parts[index].inputRequestRecord!;
  const next = [...parts];
  next[index] = {
    ...parts[index],
    inputRequestRecord: { ...record, outcome: outcome(record.kind) },
  };
  chatStore.updateChat(event.threadId, {
    streamingMessage: { ...chat.streamingMessage, contentParts: next },
  });
}

/**
 * chat-host-images: the images a settled turn's reply named, onto that
 * turn's committed assistant row. The event follows the turn's terminal, so
 * the row is normally committed by now; a row this client never received
 * (another device's history page) gets it from the durable projection.
 */
export function handleHostImagesEvent(
  event: Extract<OrchestrationEvent, { method: 'content.host-images' }>,
  station?: StationStateScope,
) {
  const chatStore = activeChatsStore.forStation(station);
  const chat = chatStore.getChatForExecutionSession(event.threadId);
  if (!chat) return;
  const messages = chat.messages ?? [];
  const index = committedMessageIndexForTurn(messages, event.turnId);
  if (index < 0) return;
  const next = chatHostImageMapFromEvent(event);
  const prior = messages[index].hostImages;
  const nextMessages = [...messages];
  nextMessages[index] = {
    ...messages[index],
    hostImages: prior
      ? {
          images: { ...prior.images, ...next.images },
          refused: { ...prior.refused, ...next.refused },
        }
      : next,
  };
  chatStore.updateChat(event.threadId, { messages: nextMessages });
}
