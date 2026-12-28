import { WRITTEN_FOR_SOMEBODY_ELSE_CODE } from '@kontourai/station-contracts/application-session';
import {
  AGENTS_REFRESHING_CODE,
  CONTINUATION_WORKSPACE_REFUSAL_CODES,
  ENGINE_NO_ANSWER_CODE,
  ENGINE_NOT_READY_CODE,
} from '@kontourai/station-contracts/execution-target';
import {
  CLIENT_TURN_IN_FLIGHT_CODE,
  MUSE_TURN_SLOT_RELEASING_CODE,
  PROVIDER_SESSION_START_FAILED_CODE,
  PROVIDER_SESSION_STARTING_CODE,
  PROVIDER_TURN_IN_PROGRESS_CODE,
} from '@kontourai/station-contracts/provider';
import {
  ADOPTION_CONTINUATION_IN_PROGRESS_CODE,
  RESOURCE_ENGINE_START_CAPACITY_CODE,
} from '@kontourai/station-contracts/provider-failure';
import { SESSION_ENDED_REJECTION_CODE } from '@kontourai/station-contracts/session-lifecycle';
import { contextRegistry } from '@kontourai/station-sdk';
import { ChatHttpError } from '@kontourai/station-sdk/client';
import {
  outboundStationIdentity,
  type StationStateScope,
} from '../../connections/station-state';
import type {
  ChatUIState,
  PendingMessageMetadata,
} from '../../contexts/active-chats-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { dispatchForeground } from '../../lib/foregroundMessageDispatch';
import {
  approvalPickReceived,
  supersededPickNote,
} from '../../utils/approvalMode';
import { ambientContextForSend } from '../../utils/chatAmbientContext';
import { serverTurnLive } from '../../utils/conversation-activity';
import { userFacingErrorMessage } from '../../utils/errorText';
import { describeStationFailure } from '../../utils/stationFailure';
import { buildOutgoingUserMessage } from '../useActiveChatSessions.helpers';

/**
 * Refusal codes the server itself declares retryable but returns as 400:
 * the chat route's catch-all (orchestration.ts) collapses EVERY
 * non-indeterminate dispatch error into a 400 whose body carries the error's
 * `code` — including adoption continuation
 * (`adoption_continuation_in_progress`, "retry shortly"). So
 * this discriminator must consult the parsed body code, not just the class
 * and status.
 */
const PROVIDER_REJECTION_CODES: ReadonlySet<string> = new Set([
  MUSE_TURN_SLOT_RELEASING_CODE,
  PROVIDER_SESSION_START_FAILED_CODE,
  PROVIDER_TURN_IN_PROGRESS_CODE,
  PROVIDER_SESSION_STARTING_CODE,
  CLIENT_TURN_IN_FLIGHT_CODE,
]);

/**
 * Station had waited already and says only "not now": the message keeps its
 * place, and the drain goes on by itself for a while.
 */
const NOT_NOW_CODES: ReadonlySet<string> = new Set([
  AGENTS_REFRESHING_CODE,
  ENGINE_NO_ANSWER_CODE,
]);

const RETRYABLE_REJECTION_CODES: ReadonlySet<string> = new Set([
  ...NOT_NOW_CODES,
  // A person signs in or sets the engine up, and then sends it as it is.
  ENGINE_NOT_READY_CODE,
  RESOURCE_ENGINE_START_CAPACITY_CODE,
  ADOPTION_CONTINUATION_IN_PROGRESS_CODE,
  // Somebody else is signed in: these words stay with who wrote them.
  WRITTEN_FOR_SOMEBODY_ELSE_CODE,
  // A direct conversation can be lazily bound when its queued follow-up is
  // retried. Dropping the message here discarded the only user-owned copy
  // before that binding could happen.
  CONTINUATION_WORKSPACE_REFUSAL_CODES[5],
  // A conversation that was NEVER bound to a workspace: the
  // caller can continue it as it is or bind one, so the follow-up must be
  // retained for that retry, not discarded as a permanent rejection.
  CONTINUATION_WORKSPACE_REFUSAL_CODES[6],
]);

/**
 * A definitive client rejection (HTTP 4xx) fails identically on every retry
 * requeueing it at the head poisons the drain into an infinite refusal
 * loop (archive#3027). Discriminated on the SDK's typed
 * ChatHttpError seam (status + parsed body code), never on reason text.
 * Excluded from the drop, keeping the requeue path:
 * - a response that is not Station's answer (a proxy's HTML 403 or 404,
 *   #2708): it keeps its status but says nothing Station decided;
 * - indeterminate refusals: the turn MAY have started;
 * - 401 (re-pairing/auth recovery fixes it), 408/429 (timeout/backpressure);
 * - server-declared-retryable body codes (see RETRYABLE_REJECTION_CODES).
 */
function isDefinitiveClientRejection(error: unknown): boolean {
  if (!(error instanceof ChatHttpError)) return false;
  if (!error.stationEnvelope) return false;
  if (error.status < 400 || error.status >= 500) return false;
  if (error.status === 401 || error.status === 408 || error.status === 429) {
    return false;
  }
  if ((error as { outcome?: unknown }).outcome === 'indeterminate') {
    return false;
  }
  if (
    error.code !== undefined &&
    (RETRYABLE_REJECTION_CODES.has(error.code) ||
      (PROVIDER_REJECTION_CODES.has(error.code) &&
        (error.kind === undefined || error.retryable !== false)))
  )
    return false;

  return true;
}

/** How long a drained send waits for its durable row before going without. */
const DRAIN_DURABILITY_TIMEOUT_MS = 3_000;

/** #2324 review L2: bounded re-drains for a send refused by a provider turn. */
const PROVIDER_TURN_REDRAIN_DELAY_MS = 1_000;
const PROVIDER_TURN_REDRAIN_MAX_ATTEMPTS = 10;
/**
 * `provider_turn_in_progress` also answers a send made while the engine
 * rewinds the conversation, which may wait up to 30 s on the engine: the
 * drain keeps trying a little longer than that before it asks for a retry.
 */
const BUSY_CONVERSATION_REDRAIN_MAX_ATTEMPTS = 35;
const providerTurnRedrainAttempts = new Map<string, number>();
const providerTurnRedrainTimers = new Map<
  string,
  ReturnType<typeof setTimeout>
>();

/**
 * The retry fires later, with the `apiBase` it was scheduled under. It is
 * dropped (#2324 delta review) when the chat is gone or no longer names the
 * same conversation and execution by then — a removed chat or a switched
 * Station is not where this message was headed — and a newer schedule for
 * the same chat replaces an older one.
 */
function scheduleProviderTurnRedrain(
  retry: () => void,
  threadId: string,
  code: string,
  station?: StationStateScope,
): void {
  if (station && !station.isCurrent()) return;
  const chatStore = activeChatsStore.forStation(station);
  const attempts =
    providerTurnRedrainAttempts.get(
      JSON.stringify([station?.runtimeKey, threadId]),
    ) ?? 0;
  const maxAttempts =
    code === PROVIDER_TURN_IN_PROGRESS_CODE
      ? BUSY_CONVERSATION_REDRAIN_MAX_ATTEMPTS
      : PROVIDER_TURN_REDRAIN_MAX_ATTEMPTS;
  if (attempts >= maxAttempts) {
    providerTurnRedrainAttempts.delete(
      JSON.stringify([station?.runtimeKey, threadId]),
    );
    // Out of automatic retries: nothing else would send this message, so
    // say so beside it and offer Retry rather than leaving it silently
    // queued. The message itself stays at the head of the queue.
    if (chatStore.getSnapshot()[threadId]?.queuedMessages?.length) {
      chatStore.updateChat(threadId, {
        queuedMessageFailure: {
          message:
            code === PROVIDER_SESSION_STARTING_CODE
              ? 'The session is still starting. Your message is still queued; retry to send it.'
              : code === CLIENT_TURN_IN_FLIGHT_CODE
                ? 'An earlier attempt of this message has not finished. It is still queued; retry to send it.'
                : code === ENGINE_NO_ANSWER_CODE
                  ? 'The engine has not answered. Your message is still queued; retry to send it.'
                  : code === AGENTS_REFRESHING_CODE
                    ? 'Your agents aren’t ready yet. Your message is still queued; retry to send it.'
                    : 'The conversation is still busy. Your message is still queued; retry to send it.',
          code,
          at: Date.now(),
        },
      });
    }
    return;
  }
  providerTurnRedrainAttempts.set(
    JSON.stringify([station?.runtimeKey, threadId]),
    attempts + 1,
  );
  const scheduled = chatStore.getSnapshot()[threadId];
  const binding = [scheduled?.conversationId, scheduled?.currentSessionId];
  const previous = providerTurnRedrainTimers.get(
    JSON.stringify([station?.runtimeKey, threadId]),
  );
  if (previous) clearTimeout(previous);
  providerTurnRedrainTimers.set(
    JSON.stringify([station?.runtimeKey, threadId]),
    setTimeout(() => {
      providerTurnRedrainTimers.delete(
        JSON.stringify([station?.runtimeKey, threadId]),
      );
      const chat = chatStore.getSnapshot()[threadId];
      if (
        !chat ||
        chat.conversationId !== binding[0] ||
        chat.currentSessionId !== binding[1]
      ) {
        providerTurnRedrainAttempts.delete(
          JSON.stringify([station?.runtimeKey, threadId]),
        );
        return;
      }
      // An open turn drains the queue when it ends; only a queue nothing
      // would drain is retried here.
      if (!chat.queuedMessages?.length || serverTurnLive(chat) === true) {
        providerTurnRedrainAttempts.delete(
          JSON.stringify([station?.runtimeKey, threadId]),
        );
        return;
      }
      retry();
    }, PROVIDER_TURN_REDRAIN_DELAY_MS),
  );
}

export async function dispatchQueuedMessage({
  apiBase,
  threadId,
  station,
  current,
  nextMessage,
  nextMetadata,
  continueUnbound,
  progress,
  retry,
}: {
  apiBase: string;
  threadId: string;
  station?: StationStateScope;
  current: ChatUIState;
  nextMessage: string;
  nextMetadata: PendingMessageMetadata;
  continueUnbound: boolean;
  progress: { attempted: boolean; accepted: boolean };
  retry: () => void;
}) {
  const chatStore = activeChatsStore.forStation(station);
  // The drained message's id is its send key, so its bubble and its
  // turn's `turn.started` share one identity.
  const outgoing = buildOutgoingUserMessage(
    current.messages,
    nextMessage,
    undefined,
    nextMetadata.id,
  );
  const clientId = outgoing.clientId;
  const messages = outgoing.messages;
  chatStore.updateChat(threadId, {
    status: 'sending',
    // #2309: this drain's dispatch is the optimistic window until the
    // server reports its turn open.
    sendAwaitingTurnStart: true,
    messages,
    // The dispatch in flight, as the composer path marks it: its
    // `turn.started` clears it and reconciles this optimistic row, and a
    // Stop before then binds its cancel to this dispatch.
    pendingClientTurnId: clientId,
  });

  if (!current.agentSlug) {
    chatStore.updateChat(threadId, {
      status: 'error',
      error: 'This chat has no agent to send to. Your message is still queued.',
      queuedMessages: [nextMessage, ...(current.queuedMessages ?? [])],
      queuedMessageMetadata: [
        nextMetadata,
        ...(current.queuedMessageMetadata ?? []),
      ],
    });
    return;
  }

  // Durable before the request, exactly like a composer send: the drained
  // message's held row becomes this send's `invoking` row under the same
  // key, so closing the app now loses nothing and never sends it twice.
  let live: import('../../lib/outboundQueue').LiveOutboundDispatch | undefined;
  try {
    const { outboundDispatch } = await import('../../lib/outboundQueue');
    const durable = outboundDispatch.beginLive({
      station: station ? outboundStationIdentity(station) : undefined,
      clientTurnId: clientId,
      sessionId: threadId,
      agentSlug: current.agentSlug,
      conversationId: current.conversationId ?? threadId,
      projectSlug: continueUnbound ? undefined : current.projectSlug,
      content: nextMessage,
      model: current.model,
      providerOptions: current.providerOptions,
    });
    live = await Promise.race([
      durable,
      new Promise<undefined>((resolve) =>
        setTimeout(() => resolve(undefined), DRAIN_DURABILITY_TIMEOUT_MS),
      ),
    ]);
    // A row that lands after the send went without it describes nothing
    // this drain will settle: let it go (the queue or the transcript holds
    // the message), never leave it to be resent.
    if (!live)
      void durable
        .then((late) =>
          // Back in the queue (a transient failure requeued it): the late
          // row becomes its held copy. Otherwise nothing will settle it.
          chatStore
            .getSnapshot()
            [threadId]?.queuedMessageMetadata?.some(
              (entry) => entry.id === clientId,
            )
            ? late.hold()
            : late.refused(),
        )
        .catch(() => undefined);
  } catch (error) {
    const refusals = await import('../../lib/outboundQueue').catch(
      () => undefined,
    );
    const retired =
      refusals && error instanceof refusals.OutboundKeyRetiredError;
    if (
      refusals &&
      (error instanceof refusals.OutboundRowInFlightError || retired)
    ) {
      // The outbox already holds this message on its way, or as possibly
      // started: sending it again from here would bypass that record. It
      // leaves the queue; its outbox row is where it is checked.
      const latest = chatStore.getSnapshot()[threadId];
      chatStore.updateChat(threadId, {
        status: 'idle',
        sendAwaitingTurnStart: undefined,
        ...(latest?.pendingClientTurnId === clientId
          ? { pendingClientTurnId: undefined }
          : {}),
        messages: latest?.messages?.filter(
          (message) => message.clientId !== clientId,
        ),
      });
      chatStore.addEphemeralMessage(threadId, {
        role: 'system',
        endsWhen: 'next-send',
        content: retired
          ? error.reason === 'discarded'
            ? 'This message was discarded. It was not sent again.'
            : 'This message was already delivered. It was not sent again.'
          : 'This queued message is already on its way or may have reached the agent. It was not sent again; check it in the outbox list.',
      });
      // It left the queue: the next one may go.
      progress.accepted = true;
      return;
    }
    // Storage unavailable: the drain sends as it always has.
    live = undefined;
  }

  if (station && !station.isCurrent()) {
    await live?.hold();
    return;
  }
  progress.attempted = true;
  await dispatchForeground({
    apiBase: station?.targetApiBase ?? apiBase,
    requestScope: station?.requestScope,
    sessionId: threadId,
    clientTurnId: clientId,
    agentSlug: current.agentSlug,
    projectSlug: continueUnbound ? undefined : current.projectSlug,
    model: current.model,
    providerOptions: current.providerOptions,
    // #2436: the server applies the recorded posture to this turn. A pick
    // it has not received yet rides along, compare-and-set against the
    // decision this chat had folded.
    setApprovalMode: current.queuedApprovalMode,
    setApprovalModeBasedOn: current.approvalPostureSequence ?? null,
    message: nextMessage,
    conversationId: current.conversationId ?? threadId,
    // Queued sends recompute ambient context at drain time so the model
    // still receives it (mirrors the server-managed drain — archive#685
    // the splice-based path embedded it, out-of-band must
    // re-attach it explicitly).
    ambientContext: ambientContextForSend(
      contextRegistry.getComposedContext(),
      nextMessage,
    ),
  })
    .then(async (receipt) => {
      await live?.accepted();
      progress.accepted = true;
      providerTurnRedrainAttempts.delete(
        JSON.stringify([station?.runtimeKey, threadId]),
      );
      // Settled only by what the server reports became of the pick (see
      // the composer send path).
      const carried = current.queuedApprovalMode;
      if (carried && receipt.approvalMode) {
        chatStore.updateChat(
          threadId,
          approvalPickReceived(
            chatStore.getSnapshot()[threadId],
            carried,
            receipt.approvalMode,
          ),
        );
        if (!receipt.approvalMode.recorded) {
          chatStore.addEphemeralMessage(threadId, {
            role: 'system',
            endsWhen: 'next-send',
            content: supersededPickNote(receipt.approvalMode.approvalMode),
          });
        }
      }
      // Say what the retry actually did: the follow-up went to the
      // conversation as it is, NOT into the project workspace the chat is
      // grouped under. Silently dropping the workspace would be a second
      // label-vs-derivation defect in the fix for the first one.
      if (!continueUnbound) return;
      chatStore.addEphemeralMessage(threadId, {
        role: 'system',
        endsWhen: 'next-send',
        content:
          'Sent to this conversation as it is. It was started without a workspace, so it does not run inside your project directory.',
      });
    })
    .catch(async (error: unknown) => {
      // The row follows the message: refused for good (kept as not sent),
      // possibly started (kept as unconfirmed evidence), or otherwise back
      // in the queue below (held, same key: the drain's next try is the same
      // message, which Station's deduplication sends at most once).
      if (live) {
        const indeterminate =
          (error as { outcome?: unknown })?.outcome === 'indeterminate';
        if (isDefinitiveClientRejection(error))
          await live.notSent(describeStationFailure(error).body);
        else if (indeterminate)
          await live.indeterminate('Station could not confirm the start.', {
            listed: true,
          });
        else await live.hold();
      }
      // A failed drain must never strand the session at 'sending' with the
      // popped message silently lost — surface it like the interactive send
      // path does and requeue the message at the head so nothing is dropped.
      const failed = chatStore.getSnapshot()[threadId];
      // archive#1293: remove the optimistic entry
      // this drain appended above, by its clientId — mirrors
      // rejectedSendRollback in useActiveChatSessionMessaging.ts. Without
      // this, the failed optimistic message stayed in `messages` while only
      // its TEXT was re-queued; the next successful drain of that same text
      // then appended a SECOND optimistic entry, producing a duplicate
      // bubble on retry-after-failure — the archive#1293 symptom from this second
      // producer of optimistic messages.
      const messagesAfterRollback = failed?.messages?.filter(
        (message) => message.clientId !== clientId,
      );
      // archive#3027: a definitive 4xx refusal is dropped instead
      // of requeued — retrying a permanent rejection forever is queue
      // poison. Transient/network failures keep the requeue-at-head path.
      // Kept by the outbox as possibly started: it is not requeued (the
      // queue would send it again); its listed row offers the check.
      if (
        live &&
        (error as { outcome?: unknown })?.outcome === 'indeterminate'
      ) {
        const failed = chatStore.getSnapshot()[threadId];
        chatStore.updateChat(threadId, {
          status: 'idle',
          error: undefined,
          sendAwaitingTurnStart: undefined,
          ...(failed?.pendingClientTurnId === clientId
            ? { pendingClientTurnId: undefined }
            : {}),
          messages: failed?.messages?.filter(
            (message) => message.clientId !== clientId,
          ),
        });
        chatStore.addEphemeralMessage(threadId, {
          role: 'system',
          endsWhen: 'next-send',
          content:
            'Station could not confirm whether your queued message reached the agent. It was not sent again; check it in the outbox list.',
        });
        progress.accepted = true;
        return;
      }
      const dropPermanentlyRejected = isDefinitiveClientRejection(error);
      // A validation refusal reads as its reasons, not schema keys (#2708).
      const reason = userFacingErrorMessage(error);
      const code =
        error instanceof ChatHttpError && typeof error.code === 'string'
          ? error.code
          : undefined;
      const sessionEnded =
        dropPermanentlyRejected && code === SESSION_ENDED_REJECTION_CODE;
      // #2324 (D4, review L2): the engine is replying on its own. Not a
      // failure of this message: it goes back to the head of the queue,
      // waiting, and the turn it waits for drains it when it ends. If no
      // turn is visibly open (it ended while this send was in flight, or
      // has not published its start yet) nothing else would drain it, so
      // the drain is retried after a short delay, a bounded number of
      // times. A send that outwaited its session's start (an ACP
      // reattach) waits the same way.
      if (
        code === PROVIDER_TURN_IN_PROGRESS_CODE ||
        code === PROVIDER_SESSION_STARTING_CODE ||
        code === CLIENT_TURN_IN_FLIGHT_CODE ||
        (code !== undefined && NOT_NOW_CODES.has(code))
      ) {
        chatStore.updateChat(threadId, {
          status: 'idle',
          error: undefined,
          sendAwaitingTurnStart: undefined,
          queuedMessages: [nextMessage, ...(failed?.queuedMessages ?? [])],
          queuedMessageMetadata: [
            nextMetadata,
            ...(failed?.queuedMessageMetadata ?? []),
          ],
          queuedMessageFailure: undefined,
          ...(messagesAfterRollback ? { messages: messagesAfterRollback } : {}),
        });
        scheduleProviderTurnRedrain(retry, threadId, code, station);
        return;
      }
      // A permanent Station-side refusal of a QUEUED follow-up is not an
      // error state of the chat: the conversation itself is settled, and
      // only this follow-up was undeliverable. Setting `status: 'error'`
      // made the inbox chip read "Failed" for it — a queue refusal
      // attributed to the agent's work (the label-without-a-derivation
      // defect). First fixed for session_ended only; the archive#3706
      // showed every other definitive 4xx still did it, with the refusal
      // now carried durably by the unsent record below, so ALL permanent
      // drops return the chat to idle. Transient failures keep 'error':
      // their send is still pending in the queue and needs attention.
      chatStore.updateChat(threadId, {
        ...(failed?.pendingClientTurnId === clientId
          ? { pendingClientTurnId: undefined }
          : {}),
        ...(dropPermanentlyRejected
          ? { status: 'idle' as const, error: undefined }
          : { status: 'error' as const, error: reason }),
        sendAwaitingTurnStart: undefined,
        queuedMessages: dropPermanentlyRejected
          ? (failed?.queuedMessages ?? [])
          : [nextMessage, ...(failed?.queuedMessages ?? [])],
        queuedMessageMetadata: dropPermanentlyRejected
          ? failed?.queuedMessageMetadata
          : [nextMetadata, ...(failed?.queuedMessageMetadata ?? [])],
        // archive#3706: a permanent drop removes the queue row and rolls
        // back the bubble, so before this the user's text survived only in
        // the ephemeral notice's echo — which never survives a reload
        // (archive#1292). Record it durably. Not a queue: nothing drains
        // it, and it leaves only by the user's own dismiss.
        ...(dropPermanentlyRejected
          ? {
              unsentMessages: [
                ...(failed?.unsentMessages ?? []),
                {
                  // `at` orders and displays; `id` is the dismiss/React
                  // key — Date.now is not an identity (two drains can
                  // settle in one millisecond; archive#3706).
                  // The send's key: its durable not-sent row has the same
                  // identity, so the two are one message (shown once,
                  // dismissed together).
                  id: clientId,
                  content: nextMessage,
                  reason: sessionEnded
                    ? 'This chat had already ended when Station tried to send it.'
                    : reason,
                  at: Date.now(),
                },
              ],
            }
          : {}),
        // recorded on the CHAT, not only as an ephemeral notice,
        // so the retained message and the reason it is still retained survive
        // a reload together. A dropped message has no queue row left to carry
        // a reason, so it keeps only the notice (which echoes the text).
        ...(dropPermanentlyRejected
          ? { queuedMessageFailure: undefined }
          : {
              queuedMessageFailure: {
                message: reason,
                ...(code ? { code } : {}),
                at: Date.now(),
              },
            }),
        ...(messagesAfterRollback ? { messages: messagesAfterRollback } : {}),
      });
      // archive#1292: routed through addEphemeralMessage (not a raw
      // `ephemeralMessages` assignment) so this notice gets a real
      // id/timestamp, same as every other failure-path notice.
      chatStore.addEphemeralMessage(threadId, {
        role: 'system',
        endsWhen: 'dismissed',
        sendFailure: true,
        // The dropped text is echoed into the notice because it survives
        // nowhere else on the drop path (bubble rolled back, queue entry
        // removed) — the user must be able to copy it back out. The requeue
        // path keeps the text in queuedMessages, so it needs no echo.
        content: sessionEnded
          ? // Attributed to what actually happened: the session had already
            // ended when the queue tried to deliver. No raw lifecycle prose,
            // but the text is still echoed — it survives nowhere else.
            `This chat had already ended, so your queued message was not sent.\nYour message: ${nextMessage}`
          : dropPermanentlyRejected
            ? `Your queued message was refused and removed from the queue: ${
                describeStationFailure(error).body
              }\nYour message: ${nextMessage}`
            : `Queued message failed to send: ${
                describeStationFailure(error).body
              }`,
      });
    });
}
