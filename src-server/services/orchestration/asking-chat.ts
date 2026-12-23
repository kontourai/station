/**
 * The chat that asked for a delegated one.
 *
 * Every reader of a chat gets what describes that chat. Which chat asked for
 * it is a fact about the other chat, so a reader gets it only when they may
 * open that one; otherwise the fields are absent, as for a chat nobody asked
 * for. Both exits of the record use this module: the summary
 * (`inputOrigin.askingChat`, `delegation.parentTaskId`) and the recorded start
 * that streams and event pages carry.
 *
 * `askingChat` itself comes only from a start Station derived or attested,
 * never from the free-text `parentTaskId`.
 */
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { DELEGATION_PROVENANCE_METADATA_KEY } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';

export interface ReaderChats {
  /** A chat this reader may open; `undefined` when they may not, or it is gone. */
  open(chatId: string): { readonly title?: string } | undefined;
  /**
   * Whether the ID names a chat of this Station at all. `parentTaskId` is free
   * text and can also name a Task or another Station's work.
   */
  isChat(chatId: string): boolean;
}

type Origin = NonNullable<OrchestrationSessionSummary['inputOrigin']>;

export function withAskingChat(
  summary: OrchestrationSessionSummary,
  /** The conversation a derived or attested start names. */
  asked: string | undefined,
  chats: ReaderChats,
): OrchestrationSessionSummary {
  const { delegation, inputOrigin, childWork } = summary;
  if (!delegation) return summary;
  const open =
    asked && asked !== summary.threadId && asked !== summary.conversationId
      ? chats.open(asked)
      : undefined;
  const named = delegation.parentTaskId;
  const keepNamed =
    named === undefined ||
    chats.open(named) !== undefined ||
    (named !== asked && !chats.isChat(named));
  let shown = summary;
  if (asked && open && inputOrigin) {
    const askingChat: Origin['askingChat'] = {
      conversationId: asked,
      ...(open.title ? { title: open.title } : {}),
    };
    shown = { ...shown, inputOrigin: { ...inputOrigin, askingChat } };
  }
  if (!keepNamed) {
    const { parentTaskId: _named, ...rest } = delegation;
    shown = { ...shown, delegation: rest };
    if (childWork?.asChild?.parent) {
      const { parent: _parent, ...asChild } = childWork.asChild;
      shown = { ...shown, childWork: { ...childWork, asChild } };
    }
  }
  return shown;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The start's record of who asked, or undefined when the event has none. */
function askingRecord(
  event: CanonicalRuntimeEvent,
): Record<string, unknown> | undefined {
  if (
    event.method !== 'session.started' &&
    event.method !== 'session.configured'
  )
    return undefined;
  const metadata = record(event.metadata);
  return metadata &&
    (metadata.parentTaskId !== undefined ||
      metadata.parentConversationId !== undefined ||
      metadata.delegation !== undefined ||
      metadata[DELEGATION_PROVENANCE_METADATA_KEY] !== undefined)
    ? metadata
    : undefined;
}

/** Whether {@link startEventForReader} could answer differently per reader. */
export function namesAskingChat(event: CanonicalRuntimeEvent): boolean {
  return askingRecord(event) !== undefined;
}

/** A wire projection. The stored event keeps its whole record. */
export function startEventForReader(
  event: CanonicalRuntimeEvent,
  chats: ReaderChats,
): CanonicalRuntimeEvent {
  const metadata = askingRecord(event);
  if (!metadata) return event;
  const may = (value: unknown) =>
    value === undefined ||
    (typeof value === 'string' && chats.open(value) !== undefined);
  const delegation = record(metadata.delegation);
  const context =
    may(metadata.parentConversationId) &&
    may(delegation?.parentConversationId) &&
    may(delegation?.parentSessionId) &&
    may(delegation?.rootConversationId);
  const asked =
    delegation?.parentConversationId ?? metadata.parentConversationId;
  const named =
    may(metadata.parentTaskId) ||
    (metadata.parentTaskId !== asked &&
      typeof metadata.parentTaskId === 'string' &&
      !chats.isChat(metadata.parentTaskId));
  if (context && named) return event;
  const {
    parentTaskId,
    parentConversationId,
    delegation: recorded,
    [DELEGATION_PROVENANCE_METADATA_KEY]: provenance,
    ...rest
  } = metadata;
  return {
    ...event,
    metadata: {
      ...rest,
      ...(named && parentTaskId !== undefined ? { parentTaskId } : {}),
      ...(context
        ? {
            ...(parentConversationId !== undefined
              ? { parentConversationId }
              : {}),
            ...(recorded !== undefined ? { delegation: recorded } : {}),
            ...(provenance !== undefined
              ? { [DELEGATION_PROVENANCE_METADATA_KEY]: provenance }
              : {}),
          }
        : {}),
    },
  } as CanonicalRuntimeEvent;
}
