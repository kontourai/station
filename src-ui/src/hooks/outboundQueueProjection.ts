import type { StationConnection } from '../connections/station-connection';
import {
  chatBelongsToStation,
  outboundStationIdentity,
  stationStateKey,
} from '../connections/station-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import {
  currentOutboundStation,
  type OutboundDispatchTurn,
  type OutboundRetiredKeys,
  type OutboundStationIdentity,
  outboundStationKey,
  outboundTurnKey,
  rowBelongsToStation,
} from '../lib/outboundQueue';
import { outboundQueueUnavailableReported } from '../lib/outboundQueueReporting';

export interface OutboundQueuedTurnProjection {
  clientTurnId: string;
  content: string;
  attachments?: OutboundDispatchTurn['attachments'];
  createdAt: number;
  status: 'pending' | 'invoking' | 'accepted' | 'failed' | 'may-have-started';
  lastError?: string;
  /** Station's newest delivery-lookup answer for this row's key. */
  deliveryCheck?: OutboundDispatchTurn['deliveryCheck'];
  /**
   * The row was written for another Station (its API base): it waits for
   * that Station and is never sent anywhere else.
   */
  waitingForStation?: string;
  /**
   * Held behind a turn by another window or by one that closed: nothing
   * sends it until the user does.
   */
  heldElsewhere?: true;
  /** A held copy whose window is proven closed: only the user sends it. */
  heldByClosedWindow?: true;
  /** Pending behind an earlier not-sent row of its chat (see `claimNext`). */
  behindUnsent?: true;
  /** No answer came back; Station's delivery lookup decides it. */
  awaitingLookup?: true;
  /** Claimed by a renderer still running: its send is under way there. */
  sendUnderWay?: true;
}

/**
 * Keys of pending rows that `claimNext` cannot reach until the user acts: an
 * earlier row of the same session was not sent (`failed`). Rows it skips (an
 * unconfirmed one, or a held copy) hold nothing back; rows it waits on while
 * they are under way (`invoking`, `accepted`, an earlier `pending`) carry the
 * block along. Read from every row, including ones not listed.
 */
function pendingBehindUnsent(
  entries: readonly OutboundDispatchTurn[],
): Set<string> {
  const blocked = new Set<string>();
  const sessionsBlocked = new Set<string>();
  for (const entry of entries) {
    if (entry.status === 'failed' && !entry.heldBy) {
      sessionsBlocked.add(
        JSON.stringify([outboundStationKey(entry.station), entry.sessionId]),
      );
    } else if (
      entry.status === 'pending' &&
      !entry.heldBy &&
      sessionsBlocked.has(
        JSON.stringify([outboundStationKey(entry.station), entry.sessionId]),
      )
    ) {
      blocked.add(outboundTurnKey(entry));
    }
  }
  return blocked;
}

export function projectOutboundQueueEntries(
  entries: readonly OutboundDispatchTurn[],
  retired: OutboundRetiredKeys = {
    discarded: [],
    accepted: [],
  },
  connection?: StationConnection,
  retainedStation?: OutboundStationIdentity,
): void {
  const belongs = (chat: Parameters<typeof chatBelongsToStation>[0]) =>
    retainedStation?.binding
      ? !chat.stationBindingInvalid &&
        stationStateKey(chat.stationBinding) ===
          stationStateKey(retainedStation.binding)
      : chatBelongsToStation(chat, connection);
  settleRetiredBubbles(retired, belongs);
  const behindUnsent = pendingBehindUnsent(entries);
  const groups = new Map<string, OutboundDispatchTurn[]>();
  for (const entry of entries) {
    const owner = connection
      ? outboundStationIdentity(connection)
      : retainedStation;
    if (owner && !rowBelongsToStation(entry, owner)) continue;
    // A live send this renderer is still waiting on is already on screen as
    // its own bubble, with the chat saying "Sending"; listing it here too
    // would show the message twice and call the chat queued.
    if (entry.liveInFlight) continue;
    // A follow-up this window's own queue holds is listed there; its row is
    // only the durable copy. One held anywhere else (another window, or a
    // window that closed) is listed here, never sent without the user.
    if (entry.heldHere) continue;
    const group = groups.get(entry.sessionId) ?? [];
    group.push(entry);
    groups.set(entry.sessionId, group);
  }

  // A refused queued follow-up the chat already shows as "Not sent" (same
  // key) is listed once, there; its durable row stays behind it.
  for (const [sessionId, queued] of [...groups]) {
    const unsent = new Set(
      (activeChatsStore.getSnapshot()[sessionId]?.unsentMessages ?? []).map(
        (record) => record.id,
      ),
    );
    if (unsent.size === 0) continue;
    const visible = queued.filter(
      (entry) => !(entry.status === 'failed' && unsent.has(entry.clientTurnId)),
    );
    if (visible.length) groups.set(sessionId, visible);
    else groups.delete(sessionId);
  }

  for (const [sessionId, chat] of Object.entries(
    activeChatsStore.getSnapshot(),
  )) {
    if (!belongs(chat) || groups.has(sessionId)) continue;
    if (
      !chat.outboundQueuedTurns?.length &&
      !chat.ephemeralMessages?.some((message) => message.queuedRetry)
    )
      continue;
    // This read succeeded, so an outage an earlier one reported is over.
    const outageReported = outboundQueueUnavailableReported(chat);
    activeChatsStore.updateChat(sessionId, {
      outboundQueuedTurns: [],
      ephemeralMessages: chat.ephemeralMessages?.filter(
        (message) => !message.queuedRetry,
      ),
      ...(chat.status === 'queued' ||
      (outageReported && chat.status === 'error')
        ? { status: 'idle' }
        : {}),
      ...(outageReported ? { error: undefined } : {}),
    });
  }

  for (const [sessionId, queued] of groups) {
    const chat = activeChatsStore.getSnapshot()[sessionId];
    if (chat && !belongs(chat)) continue;
    if (!activeChatsStore.getSnapshot()[sessionId]) {
      const first = queued[0]!;
      activeChatsStore.initChat(sessionId, {
        agentSlug: first.agentSlug,
        agentName: '',
        title: 'New chat',
        // A restricted first send names its future conversation with the draft
        // ID. A failed or unanswered request is not proof that it exists.
        ...(first.initialChatMemoryMode && first.status !== 'accepted'
          ? { initialChatMemoryMode: first.initialChatMemoryMode }
          : { conversationId: first.conversationId }),
        stationBinding: first.station?.binding,
        executionAgentId: first.executionAgentId,
        executionOnCurrentStation: first.executionOnCurrentStation,
        expectedDefinitionFingerprint: first.expectedDefinitionFingerprint,
        requestedModel: first.requestedModel,
        requestedProviderOptions: first.requestedProviderOptions,
        model: first.model,
        providerOptions: first.providerOptions,
        ...(first.projectSlug ? { projectSlug: first.projectSlug } : {}),
      });
    }
    // A copy held by another or a closed window is listed first: it was
    // written before anything queued after it, and it waits on the user.
    const ordered = [
      ...queued.filter((entry) => entry.heldBy),
      ...queued.filter((entry) => !entry.heldBy),
    ];
    // A message Station accepted was delivered: its row only waits for the
    // turn it started to end, so a chat holding nothing else is not waiting
    // on the connection and keeps the status its turn gives it.
    const waiting = ordered.some((entry) => entry.status !== 'accepted');
    const outageReported = outboundQueueUnavailableReported(chat);
    // The queued-retry notice explains a message still waiting to be sent.
    // Once Station accepted every row, its row only waits for the turn to
    // end, so the notice (and its Discard) describes a state that is over.
    const staleRetryNotice =
      !waiting && !!chat?.ephemeralMessages?.some((m) => m.queuedRetry);
    activeChatsStore.updateChat(sessionId, {
      ...(staleRetryNotice
        ? {
            ephemeralMessages: chat?.ephemeralMessages?.filter(
              (message) => !message.queuedRetry,
            ),
          }
        : {}),
      ...(waiting
        ? { status: 'queued' as const }
        : chat?.status === 'queued' ||
            (outageReported && chat?.status === 'error')
          ? { status: 'idle' as const }
          : {}),
      // This read succeeded, so an outage an earlier one reported is over.
      ...(outageReported ? { error: undefined } : {}),
      outboundQueuedTurns: ordered.map(
        ({
          clientTurnId,
          content,
          attachments,
          createdAt,
          status,
          lastError,
          mergedTurns,
          deliveryCheck,
          station,
          conversationId,
          heldBy,
          awaitingLookup,
          sendUnderWay,
          holderGone,
        }) => ({
          clientTurnId,
          content,
          attachments,
          createdAt,
          status,
          lastError,
          mergedTurns,
          ...(deliveryCheck ? { deliveryCheck } : {}),
          ...(heldBy ? { heldElsewhere: true as const } : {}),
          ...(heldBy && holderGone
            ? { heldByClosedWindow: true as const }
            : {}),
          ...(awaitingLookup ? { awaitingLookup: true as const } : {}),
          ...(sendUnderWay ? { sendUnderWay: true as const } : {}),
          ...(behindUnsent.has(
            outboundTurnKey({
              clientTurnId,
              station,
              conversationId,
              sessionId,
            }),
          )
            ? { behindUnsent: true as const }
            : {}),
          ...(station &&
          (retainedStation ||
            !rowBelongsToStation(
              { station },
              connection
                ? outboundStationIdentity(connection)
                : currentOutboundStation(),
            ))
            ? { waitingForStation: station.apiBase }
            : {}),
        }),
      ),
    });
  }
}

/**
 * A message finished with in another window (or by the delivery lookup) is
 * settled here too. Discarded: its unsent bubble goes, as it did where it was
 * discarded. Accepted: Station started it, so the bubble records that answer
 * rather than reading as unanswered. Only this window's own unsent bubbles
 * (a key, no turn) are touched; history is never changed.
 */
function settleRetiredBubbles(
  retired: OutboundRetiredKeys,
  belongs: (chat: Parameters<typeof chatBelongsToStation>[0]) => boolean,
): void {
  if (retired.discarded.length === 0 && retired.accepted.length === 0) return;
  for (const [sessionId, chat] of Object.entries(
    activeChatsStore.getSnapshot(),
  )) {
    if (!belongs(chat)) continue;
    const partitions = retired.byConversation;
    const selected = partitions
      ? [partitions['*'], partitions[chat.conversationId ?? sessionId]]
      : [retired];
    const discarded = new Set(
      selected.flatMap((keys) => keys?.discarded ?? []),
    );
    const accepted = new Set(selected.flatMap((keys) => keys?.accepted ?? []));
    const unsent = (chat.messages ?? []).filter(
      (message) =>
        message.role === 'user' &&
        message.clientId !== undefined &&
        message.turnId === undefined,
    );
    if (unsent.length === 0) continue;
    const drop = new Set(
      unsent
        .filter((message) => discarded.has(message.clientId!))
        .map((message) => message.clientId!),
    );
    const started = unsent
      .map((message) => message.clientId!)
      .filter(
        (key) => accepted.has(key) && chat.deliveryChecks?.[key] !== 'started',
      );
    if (drop.size === 0 && started.length === 0) continue;
    activeChatsStore.updateChat(sessionId, {
      ...(drop.size
        ? {
            messages: chat.messages?.filter(
              (message) =>
                !(
                  message.role === 'user' &&
                  message.turnId === undefined &&
                  message.clientId !== undefined &&
                  drop.has(message.clientId)
                ),
            ),
          }
        : {}),
      ...(started.length
        ? {
            deliveryChecks: {
              ...(chat.deliveryChecks ?? {}),
              ...Object.fromEntries(
                started.map((key) => [key, 'started' as const]),
              ),
            },
          }
        : {}),
      localSendKeys: chat.localSendKeys?.filter(
        (key) => !drop.has(key) && !started.includes(key),
      ),
    });
  }
}
