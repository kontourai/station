import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { ADDITIONAL_INTERACTIVE_APPROVAL_ENGINES } from '@kontourai/station-contracts/account-preferences';
import { WRITTEN_FOR_SOMEBODY_ELSE_CODE } from '@kontourai/station-contracts/application-session';
import {
  EXECUTION_CREDENTIAL_CHANGED_CODE,
  EXECUTION_ENGINE_CHANGED_CODE,
  type ExpectedCredentialSelection,
  type ResolvedExecutionEngine,
} from '@kontourai/station-contracts/execution-target';
import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import {
  CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE,
  type InterruptTurnResult,
  SESSION_START_HELD_CODE,
  TURN_START_BUSY_CODE,
  TURN_START_HELD_CODE,
  TURN_START_HELD_UNTIL_RESTART_CODE,
} from '@kontourai/station-contracts/orchestration';
import {
  ACP_APPROVAL_GOVERNANCE_REFUSED_CODE,
  ATTACHMENT_DISK_LOW_CODE,
  ATTACHMENT_INPUT_UNSUPPORTED_CODE,
  ATTACHMENT_LIMIT_REACHED_CODE,
  errorCodeOf,
  isSteerConflictCode,
  MODEL_NOT_ADVERTISED_CODE,
  PROVIDER_SESSION_START_FAILED_CODE,
} from '@kontourai/station-contracts/provider';
import type { DevicePresentation } from '@kontourai/station-contracts/system-status';
import {
  type ChatHttpError,
  conversationQueries,
  interruptOrchestrationTurn,
  isProvablyNotSent,
  projectChatDefaultsQueryKey,
  useInvalidateQuery,
  useQueryClient,
} from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  type ForegroundMessageReceipt,
  readConversationInboxHead,
  submitConversationSteer,
} from '@kontourai/station-sdk/client';
import { turnInterruptedContinueBoundaryId } from '@kontourai/station-shared/conversation-message';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  skillExperienceAttachmentInputs,
  skillExperienceInputErrors,
} from '@kontourai/station-shared/skill-experience-values';
import { useCallback, useRef } from 'react';
import { stationComputer } from '../components/host-action/host-action-copy';
import type { StationConnection } from '../connections/station-connection';
import { conversationAccessFor } from '../connections/station-connection';
import {
  chatBelongsToStation,
  outboundStationIdentity,
} from '../connections/station-state';
import { useAccountPreferences } from '../contexts/AccountPreferencesContext';
import { useActiveChatActions } from '../contexts/ActiveChatsContext';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import {
  type ChatMessage,
  type EphemeralEnd,
  ephemeralAfterSend,
  isTurnInFlight,
} from '../contexts/active-chats-state';
import {
  activeChatsStore,
  type ChatUIState,
} from '../contexts/active-chats-store';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { conversationOpenPhase } from '../contexts/conversation-open-policy';
import { useManagedApprovalCeiling } from '../contexts/ManagedPolicyContext';
import { useNavigationOptional } from '../contexts/NavigationContext';
import { useToast } from '../contexts/ToastContext';
import { personalApprovalMode } from '../lib/account-preference-values';
import {
  type ObservedAgentCatalog,
  observedEngine,
} from '../lib/expectedEngine';
import { stationIdentityKey } from '../lib/newChatIntent';
import type {
  LiveOutboundDispatch,
  OutboundDispatchClaim,
  OutboundDispatchTransportResult,
} from '../lib/outboundQueue';
import { loadSendPart, SendPartMissingError } from '../lib/send-parts';
import type { SkillExperienceDraft } from '../lib/skill-experience-draft';
import { TASK_SHAPING_INSTRUCTION } from '../lib/task-shaping';
import type { ComposerAttachmentStageSnapshot, FileAttachment } from '../types';
import {
  acpApprovalFor,
  approvalModeChipLabel,
  approvalModeKnobSupported,
  approvalPickReceived,
  FULL_ACCESS_REFUSAL_SUMMARY,
  fullAccessRefusalNotice,
  isFullAccessRefusal,
  nonAcpApprovalEngine,
  sessionApprovalOverride,
  supersededPickNote,
} from '../utils/approvalMode';
import {
  type ChatErrorTranslation,
  chatErrorHintFor,
  SESSION_START_INDETERMINATE_CODE,
  translateChatError,
} from '../utils/chatErrorTranslation';
import { liveTurnTarget } from '../utils/conversation-activity';
import { userFacingErrorMessage } from '../utils/errorText';
import { sessionAdapterSupportsSteering } from '../utils/execution';
import { withDeliveryCheck } from '../utils/messageDeliveryState';
import { describeStationFailure, saidByStation } from '../utils/stationFailure';
import { isReplayThread } from './orchestration/replay/replay-registry';
import type { ACPConnectionInfo } from './useACPConnections';
import { buildOutgoingUserMessage } from './useActiveChatSessions.helpers';
import { useStreamingMessage } from './useStreamingMessage';

/** See `takenText` on a send. */
export interface TakenComposerText {
  /** Exactly as it was typed. */
  readonly text: string;
  left(): void;
  giveBack(): void;
  /**
   * Sends it again after a refusal gave it back: only this text leaves the box,
   * and the saved draft keeps it until something else holds it. `undefined`
   * when it went back to the box with an earlier refused message meanwhile.
   */
  resend<T>(
    send: (composer: {
      onDurable: () => void;
      takenText: TakenComposerText;
    }) => Promise<T>,
  ): Promise<T | undefined>;
}

interface SendTransaction {
  submittedDraft: string;
  // archive#1311 merge: these hold the client's own `ChatUIState.messages`
  // (from `options.state?.messages` and `buildOutgoingUserMessage(...).messages`
  // respectively) — genuinely `ChatMessage[]`, not the backend-shaped
  // `ActiveChatConversationMessage` (whose `timestamp` is `string | number`
  // since archive#1311, no longer structurally assignable to `ChatMessage`'s
  // `number`).
  originalMessages: ChatMessage[];
  optimisticMessages: ChatMessage[];
  /**
   * archive#1293: the stable client id `buildOutgoingUserMessage` assigned
   * to the optimistic user message this transaction appended — the rollback
   * below removes exactly this entry by id rather than requiring
   * `latestState.messages` to still be the exact array reference set at
   * send time (which any intervening `updateChat` — turn finalize,
   * rehydrate, openConversation — silently invalidates).
   */
  optimisticMessageClientId?: string;
  attachments?: FileAttachment[];
  /** Byte-free selected-stage snapshot, restored only after a definitive rejection. */
  attachmentStages?: ComposerAttachmentStageSnapshot[];
  /**
   * A message Station composed, not the composer's (`preserveComposer`), or
   * an outbox replay of one the composer let go long ago: it took nothing
   * from the composer, so a rejection gives nothing back to it.
   */
  composed?: true;
  /** The box is not this message's any more: a refusal gives the text back. */
  takenText?: TakenComposerText;
}

type UserCancelableAbortController = AbortController & {
  /** Set only by the Stop path before it releases the foreground observer. */
  _userInitiated?: boolean;
};

function prepareSendTransaction(options: {
  state: ChatUIState | undefined;
  submittedDraft: string;
  modelInput: string;
  attachments?: FileAttachment[];
  /** The send's idempotency key: the bubble's identity too. */
  clientTurnId: string;
  composed?: boolean;
  takenText?: TakenComposerText;
}): SendTransaction {
  const originalMessages = options.state?.messages ?? [];
  const attachmentStages = options.state?.attachmentStages;
  const composed = {
    ...(options.composed ? ({ composed: true } as const) : {}),
    ...(options.takenText ? { takenText: options.takenText } : {}),
  };
  // A resend of the same key (a replay of a kept row, a Retry) is the same
  // message: it keeps its one bubble instead of gaining a second.
  if (
    originalMessages.some(
      (message) =>
        message.role === 'user' && message.clientId === options.clientTurnId,
    )
  )
    return {
      submittedDraft: options.submittedDraft,
      originalMessages,
      optimisticMessages: originalMessages,
      optimisticMessageClientId: options.clientTurnId,
      attachments: options.attachments,
      attachmentStages,
      ...composed,
    };
  const outgoing = buildOutgoingUserMessage(
    originalMessages,
    options.modelInput,
    options.attachments,
    options.clientTurnId,
  );
  return {
    submittedDraft: options.submittedDraft,
    originalMessages,
    optimisticMessages: outgoing.messages,
    optimisticMessageClientId: outgoing.clientId,
    attachments: options.attachments,
    attachmentStages,
    ...composed,
  };
}

function rejectedSendRollback(
  transaction: SendTransaction,
  latestState: ChatUIState | undefined,
): Partial<ChatUIState> {
  const messages = latestState?.messages;
  const rollbackMessages = (() => {
    if (!messages || !transaction.optimisticMessageClientId) {
      return undefined;
    }
    const index = messages.findIndex(
      (message) =>
        message.clientId === transaction.optimisticMessageClientId &&
        !message.turnId &&
        !message.sourceEventId,
    );
    // Not found: the optimistic entry was already replaced by a real backend
    // transcript (or removed some other way) — nothing to roll back.
    if (index === -1) {
      return undefined;
    }
    const next = [...messages];
    next.splice(index, 1);
    return next;
  })();

  // Only its own bubble goes: the composer was never part of it.
  if (transaction.composed)
    return rollbackMessages ? { messages: rollbackMessages } : {};
  return {
    ...(latestState?.input === '' && !transaction.takenText
      ? { input: transaction.submittedDraft }
      : {}),
    ...((latestState?.attachments?.length ?? 0) === 0 &&
    transaction.attachments?.length
      ? { attachments: transaction.attachments }
      : {}),
    ...((latestState?.attachmentStages?.length ?? 0) === 0 &&
    transaction.attachmentStages?.length
      ? { attachmentStages: transaction.attachmentStages }
      : {}),
    ...(rollbackMessages ? { messages: rollbackMessages } : {}),
  };
}

/**
 * The refused send's one useful composer change: take the attachments back
 * off so the text can go. Their server stages are released best-effort — an
 * unreleased stage simply lapses at its TTL, which is the same outcome.
 */
async function removeRefusedAttachments(
  apiBase: string,
  sessionId: string,
  requestScope?: ApiRequestScope,
): Promise<void> {
  const stages =
    activeChatsStore.getSnapshot()[sessionId]?.attachmentStages ?? [];
  activeChatsStore.updateChat(sessionId, {
    attachments: [],
    attachmentStages: [],
  });
  const stageIds = stages.flatMap((stage) =>
    stage.stageId ? [stage.stageId] : [],
  );
  if (stageIds.length === 0) return;
  const { cancelAttachmentStage } = await import(
    '@kontourai/station-sdk/client'
  );
  await Promise.allSettled(
    stageIds.map((stageId) =>
      cancelAttachmentStage(apiBase, stageId, { requestScope }),
    ),
  );
}

type SendAdmission = 'accepted' | 'not-invoked' | 'indeterminate';

async function observeSendAdmission<T>(
  invoke: (report: (status: SendAdmission) => void) => Promise<T>,
  observer: ((status: SendAdmission) => void) | undefined,
): Promise<T> {
  let reported = false;
  const report = (status: SendAdmission) => {
    reported = true;
    observer?.(status);
  };
  try {
    const result = await invoke(report);
    if (!reported) report(result === true ? 'accepted' : 'indeterminate');
    return result;
  } catch (error) {
    if (!reported) report('indeterminate');
    throw error;
  }
}

/**
 * How long a send waits for its durable outbox row before going without one
 * (the composer then keeps its saved draft until Station answers).
 */

/**
 * The notice for a send of a message the user already discarded. It claims
 * the text is back only when it was put back; otherwise it carries the text,
 * so the words are never lost behind a draft the user has since typed.
 */
function discardedMessageNotice(
  restored: boolean,
  text: string,
  composed = false,
): { role: 'system'; endsWhen: EphemeralEnd; content: string } {
  return {
    role: 'system',
    // Echoed text survives nowhere else, so it stays until dismissed.
    endsWhen: composed || restored ? 'next-send' : 'dismissed',
    content: composed
      ? 'This message was discarded, so it was not sent.'
      : restored
        ? 'This message was discarded, so it was not sent. Its text is back in the composer.'
        : `This message was discarded, so it was not sent. Its text was:\n\n${text}`,
  };
}

const LIVE_DURABILITY_TIMEOUT_MS = 3_000;

/**
 * Station itself answered (its envelope, any status). A proxy's or tunnel's
 * 502/503/504, or any body without Station's shape, is not Station's answer
 * and proves nothing about the send.
 */
function stationAnswered(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { status, stationEnvelope } = error as {
    status?: unknown;
    stationEnvelope?: unknown;
  };
  return (
    typeof status === 'number' &&
    Number.isFinite(status) &&
    stationEnvelope === true
  );
}

/** Bound on the keys a chat remembers sending in this session. */
const LOCAL_SEND_KEYS_MAX = 32;

function withLocalSendKey(
  keys: ChatUIState['localSendKeys'],
  clientTurnId: string,
): ChatUIState['localSendKeys'] {
  return [
    ...(keys ?? []).filter((key) => key !== clientTurnId),
    clientTurnId,
  ].slice(-LOCAL_SEND_KEYS_MAX);
}

/** Refused because of its files: the text alone can be sent. */
const REFUSED_WITH_FILES: ReadonlySet<string> = new Set([
  ATTACHMENT_INPUT_UNSUPPORTED_CODE,
  ATTACHMENT_DISK_LOW_CODE,
  ATTACHMENT_LIMIT_REACHED_CODE,
]);

function withoutDeliveryCheck(
  checks: ChatUIState['deliveryChecks'],
  clientTurnId: string,
): ChatUIState['deliveryChecks'] {
  if (!checks || !(clientTurnId in checks)) return checks;
  const { [clientTurnId]: _stale, ...rest } = checks;
  return rest;
}

export function useSendMessage(
  hostApiBase: string,
  onActiveSessionChange?: (newSessionId: string) => void,
  onError?: (error: Error) => void,
  handleSlashCommand?: (
    sessionId: string,
    content: string,
  ) => Promise<
    | boolean
    | string
    | 'CLEAR'
    | {
        text: string;
        mcpPromptOrigin: import('@kontourai/station-contracts/mcp-prompts').AgentMcpPromptOrigin;
      }
  >,
) {
  const {
    updateChat: updateChatState,
    clearInput,
    assignConversationId,
    addEphemeralMessage,
    clearEphemeralMessages,
  } = useActiveChatActions();
  const { clearStreamingMessage: clearStreamingState } = useStreamingMessage();
  const invalidate = useInvalidateQuery();
  const showToast = useToast(true)?.showToast;
  const navigate = useNavigationOptional()?.navigate;
  const queryClient = useQueryClient();
  const accountPreferences = useAccountPreferences();
  const managedCeiling = useManagedApprovalCeiling().ceiling;
  const {
    namespace: experienceNamespace,
    status: experienceAuthorityStatus,
    observation: authorityObservation,
  } = useAuthorityPersistence();
  const stationEnvironmentId = authorityObservation?.environmentId;
  const authorityRef = useRef({
    namespace: experienceNamespace,
    status: experienceAuthorityStatus,
  });
  authorityRef.current = {
    namespace: experienceNamespace,
    status: experienceAuthorityStatus,
  };
  // The preferences as the latest render holds them: a first send that waited
  // for a save reads these, not the ones its closure was made with.
  const accountPreferencesRef = useRef(accountPreferences);
  accountPreferencesRef.current = accountPreferences;
  const sendMessage = useCallback(
    async (
      sessionId: string,
      agentSlug: string,
      conversationId: string | undefined,
      content: string,
      attachments?: FileAttachment[],
      // Ambient, model-facing context (timezone, geolocation, …) delivered
      // out-of-band (archive#685): never part of `content`, so the rendered and
      // persisted user turn stays exactly what the user typed.
      ambientContext?: string,
      // archive#1207: a client-generated per-turn idempotency key. Omitted
      // for every genuinely new turn (a fresh id is generated below) —
      // passed explicitly ONLY by this turn's own Retry handler (see the
      // catch block), so a retried turn reuses the SAME id rather than
      // minting a new one. Lets a future outbound-queue/dedup consumer
      // recognize a turn that actually landed just
      // before a disconnect instead of double-sending it.
      turnId?: string,
      // The durable outbound queue owns deferred replay. A busy replay must
      // stay durable, rather than also entering this legacy in-memory queue.
      options?: {
        connection?: StationConnection;
        skillExperienceDraft?: SkillExperienceDraft;
        experienceRequestScope?: import('@kontourai/station-sdk/client').ApiRequestScope & {
          isCurrent: () => boolean;
        };
        skipInMemoryQueueOnBusy?: boolean;
        /**
         * When a turn is already running on a steering engine, still hold
         * this as a follow-up instead of injecting it. Steer remains the
         * default send-while-busy path.
         */
        queueOnBusy?: boolean;
        requireSteer?: boolean;
        /**
         * With `queueOnBusy`: the host holds a follow-up's files with it
         * (`followUpAttachments`), so a busy send with files is queued.
         */
        queueFilesOnBusy?: boolean;
        /**
         * A message Station composed, not the composer's: the composer's
         * text, attachments and visual skill are neither sent nor cleared,
         * and a refusal puts nothing back in it.
         */
        preserveComposer?: boolean;
        /** The person's original text when this caller already prepared the send. */
        restoreDraft?: string;
        /** Form ownership observes admission without inferring delivery from the legacy return value. */
        onAdmission?: (status: SendAdmission, error?: unknown) => void;
        onAccepted?: (receipt: ForegroundMessageReceipt) => void;
        /** A foreground request was explicitly refused by Station. */
        onStationRefusal?: (error: unknown) => void;
        onAuthError?: () => void;
        onForegroundRequest?: (clientTurnId: string) => void;
        /**
         * Called once this send's text is durable in the outbox, before its
         * request is made: the composer's saved draft may be let go then.
         * Not called when the send cannot be made durable (attachments, a
         * visual skill, a replay, or storage unavailable).
         */
        onDurable?: () => void;
        /**
         * The composer's text was taken out of the box when the person pressed
         * Enter (`takeText`): the box holds what they typed since, which this
         * send never clears. `left` once the chat shows the message instead;
         * `giveBack` where a refusal would return the text to the box.
         */
        takenText?: TakenComposerText;
        /** Retire recovery actions whose originating submission was superseded. */
        claimRetry?: () => boolean;
        /** Start again: continue the chat past an engine start that is held. */
        startAgain?: true;
        skipPersonalApprovalDefault?: boolean;
        /**
         * State-bound capability supplied only by OutboundDispatchModule. A
         * replay under it leaves the composer alone, as `preserveComposer`
         * does: its outbox row holds the message.
         */
        dispatch?: OutboundDispatchClaim;
        executionSnapshot?: {
          projectSlug?: string;
          executionAgentId?: string;
          executionOnCurrentStation?: boolean;
          expectedDefinitionFingerprint?: string;
          /** What the replayed first send was shown, from its outbox row. */
          expectedEngine?: ResolvedExecutionEngine;
          expectedCredential?: ExpectedCredentialSelection;
          initialChatMemoryMode?: import('@kontourai/station-contracts/knowledge-memory').InitialChatMemoryMode;
          requestedModel?: string | null;
          requestedProviderOptions?: Record<string, unknown>;
          model?: string;
          providerOptions?: Record<string, unknown>;
        };
      },
    ) => {
      if (isReplayThread(sessionId))
        throw new Error('Replay conversations are read-only.');
      let queueBusyFollowUp = false;
      // A resend from this message's refusal: once it is held for sending,
      // the draft the refusal put back must not outlive a reload beside it.
      const releaseRestoredDraft = () => {
        if (chatDraftsStore.get(sessionId).trim() === content.trim())
          chatDraftsStore.clear(sessionId);
      };
      /**
       * A resend from this message's refusal. Text the composer took goes
       * through it again, so only that leaves the box it went back to.
       */
      const resendRefused = <T>(
        send: (composer: {
          onDurable: () => void;
          takenText?: TakenComposerText;
        }) => Promise<T>,
      ): Promise<T | undefined> => {
        if (options?.takenText) return options.takenText.resend(send);
        // The draft the rollback restored is this message: sending it empties
        // the composer as a send would.
        if (
          !preserveComposer &&
          activeChatsStore.getSnapshot()[sessionId]?.input === content
        )
          updateChatState(sessionId, { input: '' });
        return send({ onDurable: releaseRestoredDraft });
      };
      const updateChat = (key: string, updates: Partial<ChatUIState>) => {
        if (!queueBusyFollowUp || key !== sessionId) {
          updateChatState(key, updates);
          return;
        }
        const {
          status: _status,
          error: _error,
          abortController: _abortController,
          pendingClientTurnId: _pendingClientTurnId,
          sendAwaitingTurnStart: _sendAwaitingTurnStart,
          durableClientTurnId: _durableClientTurnId,
          ...nonLifecycleUpdates
        } = updates;
        if (Object.keys(nonLifecycleUpdates).length)
          updateChatState(key, nonLifecycleUpdates);
      };
      const clearStreamingMessage = (key: string) => {
        if (!queueBusyFollowUp || key !== sessionId) clearStreamingState(key);
      };
      const allChats = activeChatsStore.getSnapshot();
      let currentState = allChats[sessionId];
      const connection = options?.connection;
      const apiBase = connection?.targetApiBase ?? hostApiBase;
      const requestScope = connection
        ? {
            ...connection.requestScope,
            isCurrent: () => connection.isCurrent(),
          }
        : accountPreferences.requestScope;
      const inboxRequestScope = requestScope;
      const station = connection
        ? outboundStationIdentity(connection)
        : {
            apiBase,
            environmentId: stationEnvironmentId,
            authorityNamespace: experienceNamespace ?? undefined,
            host: true,
          };
      if (
        (connection &&
          (!connection.isCurrent() ||
            connection.capabilities.send.state !== 'allowed')) ||
        (currentState && !chatBelongsToStation(currentState, connection))
      ) {
        const reason =
          'Reconnect to the Station that owns this conversation before sending.';
        onError?.(new Error(reason));
        return options?.dispatch
          ? { kind: 'deferred' as const, reason }
          : false;
      }
      const remote = connection && connection.routeKind !== 'host';
      if (
        !connection &&
        currentState?.stationBinding &&
        currentState.stationBinding.environmentId !== stationEnvironmentId
      )
        return options?.dispatch
          ? {
              kind: 'deferred' as const,
              reason: 'The owning Station is not verified.',
            }
          : false;
      if (
        currentState?.queuedApprovalDefaultNamespace &&
        (!experienceNamespace || experienceAuthorityStatus !== 'verified')
      ) {
        if (options?.dispatch)
          return {
            kind: 'deferred',
            reason: 'Waiting for account verification.',
          } satisfies OutboundDispatchTransportResult;
        addEphemeralMessage(sessionId, {
          role: 'system',
          endsWhen: 'next-send',
          content: 'Connect to this chat’s account before sending.',
        });
        return false;
      }
      if (
        currentState?.queuedApprovalDefaultNamespace &&
        currentState.queuedApprovalDefaultNamespace !== experienceNamespace
      ) {
        currentState = {
          ...currentState,
          queuedApprovalMode: undefined,
          queuedApprovalDefaultNamespace: undefined,
        };
        updateChat(sessionId, {
          queuedApprovalMode: undefined,
          queuedApprovalDefaultNamespace: undefined,
        });
      }

      const firstInteractiveSend =
        !conversationId &&
        !currentState?.conversationId &&
        !currentState?.orchestrationSessionStarted &&
        !options?.dispatch;
      // The selected model already travels on this send. Pending picker
      // history alone need not delay Start for the saved account settings.
      const preferencesSaving =
        accountPreferences.status !== 'loading' &&
        accountPreferences.status !== 'error' &&
        (accountPreferences.savingNonPickerPreferences ??
          accountPreferences.saving);
      let savedInTime = true;
      // What this send starts from: the closure's own, unless it waited. After
      // a wait the settled preferences and the authority as they are now decide
      // the first dispatch, never the ones from before the save.
      let prefs = accountPreferencesRef.current;
      let authority = authorityRef.current;
      if (firstInteractiveSend && !remote && preferencesSaving) {
        savedInTime = (await accountPreferences.whenSaved?.()) ?? false;
        prefs = accountPreferencesRef.current;
        authority = authorityRef.current;
        // The chat may have changed while the save settled.
        currentState =
          activeChatsStore.getSnapshot()[sessionId] ?? currentState;
      }
      if (
        firstInteractiveSend &&
        !remote &&
        (prefs.status === 'loading' || prefs.status === 'error' || !savedInTime)
      ) {
        addEphemeralMessage(sessionId, {
          role: 'system',
          endsWhen: 'next-send',
          content:
            prefs.status === 'error'
              ? "Couldn't load your account preferences. Reload saved preferences in Settings before starting this chat."
              : prefs.status === 'loading'
                ? 'Wait for account preferences to finish loading before starting this chat.'
                : 'Station couldn’t confirm your preferences were saved yet. Start again once they are.',
        });
        return false;
      }
      if (
        currentState?.taskShaping &&
        !ambientContext?.includes(TASK_SHAPING_INSTRUCTION)
      )
        ambientContext = [ambientContext, TASK_SHAPING_INSTRUCTION]
          .filter(Boolean)
          .join('\n\n');
      // A Continue key marks the message composed on every send of it that
      // comes through here (a Retry, an outbox replay), not only the first.
      // The queue drain sends without touching the composer anyway.
      const interruptedContinuation =
        turnInterruptedContinueBoundaryId(turnId) !== undefined;
      const preserveComposer =
        options?.preserveComposer === true || interruptedContinuation;
      // An outbox replay is not the composer's message either: its row holds
      // the text, and the composer holds whatever the person has typed and
      // staged since. It sends and clears none of that, and its failure puts
      // nothing back (the row keeps the message).
      const leaveComposer = preserveComposer || options?.dispatch !== undefined;
      // What a refusal restores to an empty composer: nothing, for a message
      // the composer does not hold.
      const submittedDraft = leaveComposer
        ? ''
        : (options?.restoreDraft ?? content);
      const experienceDraft =
        options?.dispatch || preserveComposer
          ? undefined
          : currentState?.skillExperienceDraft;
      if (
        !options?.dispatch &&
        !preserveComposer &&
        (experienceDraft ||
          currentState?.skillExperienceDraftInvalid ||
          options?.skillExperienceDraft)
      ) {
        const refusal = currentState?.skillExperienceDraftInvalid
          ? 'The saved visual skill selection could not be read. Choose it again or explicitly remove it before sending.'
          : !options?.skillExperienceDraft
            ? 'Review the visual skill and send it explicitly; your selection has not been sent.'
            : !experienceDraft ||
                options.skillExperienceDraft !== experienceDraft
              ? 'Visual skill inputs changed while preparing this message. Review them and send again; your current draft has not been sent.'
              : authority.status !== 'verified' ||
                  !authority.namespace ||
                  experienceDraft?.namespace !== authority.namespace ||
                  experienceDraft.apiBase !== apiBase ||
                  !options.experienceRequestScope?.isCurrent() ||
                  options.experienceRequestScope.apiBase !== apiBase
                ? 'This visual skill draft belongs to an unverified or different Station. Return to its Station or choose it again.'
                : navigator.onLine === false
                  ? 'Reconnect before starting this visual skill. It will not replay automatically.'
                  : isTurnInFlight(currentState)
                    ? 'Wait for the current turn before starting another visual skill.'
                    : Object.values(
                        skillExperienceInputErrors(
                          experienceDraft.definition,
                          options.skillExperienceDraft.start.inputs,
                          attachments?.length
                            ? attachments.length
                            : (currentState.attachmentStages?.length ?? 0),
                          skillExperienceAttachmentInputs(
                            experienceDraft.definition.inputs
                              .filter((input) => input.kind === 'attachments')
                              .map((input) => input.id),
                            attachments?.length
                              ? attachments.map((attachment) => attachment.id)
                              : (currentState.attachmentStages?.map(
                                  (stage) => stage.clientAttachmentId,
                                ) ?? []),
                            experienceDraft.attachmentAssignments,
                          ),
                        ),
                      )[0];
        if (refusal) {
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'next-send',
            content: refusal,
          });
          options?.onAdmission?.('not-invoked');
          return false;
        }
      }
      const sourceStart = experienceDraft
        ? options?.skillExperienceDraft?.start
        : undefined;
      // Steer is more input on the OPEN turn (`steerTurn`). Queue is a
      // follow-up that waits for `turn.completed` and starts a new turn.
      // Durable outbound replay stays durable either way — it must not
      // collapse into either the in-memory queue or a live steer.
      let steerOpenTurn = false;
      // #2309: "is a turn busy" is the server's open turn (on any device, in
      // any lineage child) or this composer's own unacknowledged send. A
      // server that sends no activity record keeps the legacy local status.
      const turnBusy =
        isTurnInFlight(currentState) ||
        (!!options?.dispatch &&
          !!currentState &&
          conversationOpenPhase(currentState) === 'busy');

      const initialChatMemoryMode = options?.dispatch
        ? options.executionSnapshot?.initialChatMemoryMode
        : currentState?.initialChatMemoryMode;
      if (
        initialChatMemoryMode &&
        (turnBusy ||
          (options?.dispatch && !options.dispatch.manualMemoryRetry) ||
          station.host !== true ||
          currentState?.orchestrationSessionStarted ||
          currentState?.currentSessionId ||
          currentState?.conversationId ||
          (!options?.dispatch && conversationId !== undefined) ||
          currentState?.taskShaping ||
          sourceStart ||
          /^\/[^\s:]+:[^\s]+/.test(content) ||
          currentState?.executionOnCurrentStation === false ||
          (requestScope && !requestScope.isCurrent()))
      ) {
        const reason =
          'Start a new chat on this Station to use this private memory choice.';
        if (options?.dispatch) return { kind: 'refused' as const, reason };
        addEphemeralMessage(sessionId, {
          role: 'system',
          endsWhen: 'next-send',
          content: reason,
        });
        options?.onAdmission?.('not-invoked');
        return false;
      }
      if (turnBusy && currentState) {
        if (/^\/[^\s:]+:[^\s]+/.test(content)) {
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'turn-idle',
            content:
              'MCP prompts cannot be queued or steered during a turn. Send this prompt after the current turn finishes.',
          });
          return false;
        }
        if (
          attachments?.length &&
          !(options?.queueOnBusy && options.queueFilesOnBusy)
        ) {
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'turn-idle',
            content:
              'Messages with attachments cannot be queued during a turn yet. Your message is still in the composer; send it when the turn finishes.',
          });
          return false;
        }
        // Composed continuations must never be steered or queued.
        if (
          preserveComposer &&
          (!options?.queueOnBusy || interruptedContinuation)
        ) {
          return options?.dispatch
            ? ({
                kind: 'deferred',
                reason: 'A turn is still running in this conversation.',
              } satisfies OutboundDispatchTransportResult)
            : undefined;
        }
        if (options?.skipInMemoryQueueOnBusy && !options.dispatch) {
          return undefined;
        }
        // #2324 (D4): a turn the engine opened on its own is not a turn the
        // user is steering. Their message waits for it to finish, queued,
        // rather than being folded into a reply they did not ask for.
        const steeringCapable =
          !options?.dispatch &&
          !options?.queueOnBusy &&
          !currentState.queueSendNowPending &&
          !currentState.queueDrainSettling &&
          currentState.conversationActivity?.openTurn?.trigger !== 'provider' &&
          sessionAdapterSupportsSteering(
            currentState.orchestrationDurability,
          ) &&
          !(attachments && attachments.length > 0);
        if (!steeringCapable) {
          queueBusyFollowUp = true;
        } else {
          steerOpenTurn = true;
        }
      }

      if (options?.requireSteer && !steerOpenTurn) {
        addEphemeralMessage(sessionId, {
          role: 'system',
          endsWhen: 'dismissed',
          sendFailure: true,
          content:
            'The running turn can no longer be steered. Your draft is still in the composer.',
        });
        return false;
      }

      let mcpPromptOrigin:
        | import('@kontourai/station-contracts/mcp-prompts').AgentMcpPromptOrigin
        | undefined;
      if (!sourceStart && content.startsWith('/') && handleSlashCommand) {
        const result = await handleSlashCommand(sessionId, content);
        if (result === true || result === 'CLEAR') {
          return options?.dispatch
            ? ({
                kind: 'not-invoked',
              } satisfies OutboundDispatchTransportResult)
            : undefined;
        }
        if (typeof result === 'string' && result !== 'CLEAR') {
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'next-send',
            content: `Slash command **${content}** was sent as user message`,
          });
          content = result;
        }
        if (
          typeof result === 'object' &&
          result !== null &&
          'mcpPromptOrigin' in result
        ) {
          if (steerOpenTurn) {
            if (!options?.takenText)
              updateChat(sessionId, { input: submittedDraft });
            addEphemeralMessage(sessionId, {
              role: 'system',
              endsWhen: 'turn-idle',
              content:
                'MCP prompts cannot be sent as steering. Send this prompt after the current turn finishes.',
            });
            return false;
          }
          content = result.text;
          mcpPromptOrigin = result.mcpPromptOrigin;
        }
      }

      const notifyAdmission = () => {
        try {
          options?.onAdmission?.('accepted');
        } catch {
          /* Observers cannot undo durable admission. */
        }
      };
      if (steerOpenTurn && currentState) {
        const clientInputId = randomCorrelationId();
        const claimState = activeChatsStore.getSnapshot()[sessionId];
        if (!claimState) return false;
        if (!claimState.conversationId) {
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'dismissed',
            sendFailure: true,
            content:
              'Open the conversation before steering. Your message is still in the composer.',
          });
          options?.onAdmission?.('not-invoked');
          return false;
        }
        if (!authority.namespace || authority.status === 'unavailable') {
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'dismissed',
            sendFailure: true,
            content: 'Verify your Station connection before steering.',
          });
          return false;
        }
        updateChat(sessionId, { queueSendNowPending: true });
        let liveSteer: LiveOutboundDispatch | undefined;
        let failureMessage =
          'Check your Station connection, then try steering again.';
        try {
          const usableInboxScope =
            inboxRequestScope?.isCurrent() &&
            inboxRequestScope.apiBase === apiBase
              ? inboxRequestScope
              : undefined;
          if (authority.status !== 'verified' && !usableInboxScope)
            throw new Error('Station authority is unavailable.');
          const requestOptions = usableInboxScope
            ? { requestScope: usableInboxScope }
            : requestScope
              ? { requestScope: requestScope }
              : {};
          const authorityIsCurrent = () =>
            authorityRef.current.namespace === authority.namespace &&
            authorityRef.current.status !== 'unavailable' &&
            (!usableInboxScope || usableInboxScope.isCurrent()) &&
            (!requestScope || requestScope.isCurrent());
          let expectedHead: string;
          try {
            expectedHead = await readConversationInboxHead(
              apiBase,
              claimState.conversationId,
              requestOptions,
            );
          } catch (error) {
            const cached =
              inboxRequestScope?.isCurrent() &&
              inboxRequestScope.apiBase === apiBase
                ? queryClient.getQueryData<unknown>([
                    'conversation-inbox',
                    apiBase,
                    inboxRequestScope.authorityKey,
                    claimState.conversationId,
                    'head',
                  ])
                : undefined;
            if (typeof cached !== 'string' || !cached || cached.length > 4096)
              throw error;
            expectedHead = cached;
          }
          if (!authorityIsCurrent())
            throw new Error('Station authority changed.');
          failureMessage =
            'Station could not save the steer on this device. Try again.';
          const { outboundDispatch } = await loadSendPart.queue();
          const durable = outboundDispatch.beginLive({
            clientTurnId: clientInputId,
            sessionId,
            agentSlug,
            conversationId: claimState.conversationId,
            content,
            inboxSteerHead: expectedHead,
            station,
          });
          let timedOut = false;
          liveSteer = await Promise.race([
            durable,
            new Promise<undefined>((resolve) =>
              setTimeout(() => {
                timedOut = true;
                resolve(undefined);
              }, LIVE_DURABILITY_TIMEOUT_MS),
            ),
          ]);
          if (!liveSteer) {
            if (timedOut)
              void durable
                .then((late) => late.refused())
                .catch(() => undefined);
            throw new Error('Could not save this steer before sending.');
          }
          if (!authorityIsCurrent()) {
            failureMessage =
              'The Station connection changed. Try steering again.';
            await liveSteer.refused();
            liveSteer = undefined;
            throw new Error('Station authority changed.');
          }
          if (options?.takenText) options.takenText.left();
          else if (
            activeChatsStore.getSnapshot()[sessionId]?.input === submittedDraft
          )
            clearInput(sessionId);
          try {
            options?.onDurable?.();
          } catch {
            // The durable claim cannot be undone by an observer.
          }
          if (authorityRef.current.status !== 'verified') {
            await liveSteer.unanswered();
            notifyAdmission();
            return true;
          }
          const accepted = await submitConversationSteer(
            apiBase,
            claimState.conversationId,
            { key: clientInputId, message: content, expectedHead },
            requestOptions,
          );
          if (accepted.state === 'cancelled') {
            await liveSteer.indeterminate(
              'Station reports this key was dismissed.',
              { listed: true },
            );
            notifyAdmission();
            return true;
          }
          await liveSteer.accepted();
          invalidate(['conversation-inbox']);
          notifyAdmission();
          return true;
        } catch (error) {
          if (liveSteer) {
            const code = errorCodeOf(error);
            if (
              (code === 'inbox_stale_head' ||
                isSteerConflictCode(code) ||
                saidByStation(error)) &&
              stationAnswered(error)
            ) {
              failureMessage =
                saidByStation(error) ??
                (code === 'inbox_stale_head'
                  ? 'The conversation changed before Station could accept the steer. Try again.'
                  : 'This steer conflicted with an earlier message. Review the conversation.');
              await liveSteer.refused();
              const typed =
                activeChatsStore.getSnapshot()[sessionId]?.input ?? '';
              if (options?.takenText) options.takenText.giveBack();
              else if (typed === '')
                updateChat(sessionId, { input: submittedDraft });
              else if (submittedDraft && saidByStation(error))
                updateChat(sessionId, {
                  input: `${submittedDraft}\n\n${typed}`,
                });
            } else {
              await liveSteer.unanswered();
              addEphemeralMessage(sessionId, {
                role: 'system',
                endsWhen: 'turn-idle',
                content:
                  'Steering was not confirmed. Station will be checked before retrying.',
              });
              notifyAdmission();
              return true;
            }
          }
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'dismissed',
            sendFailure: true,
            content: failureMessage,
          });
          options?.onAdmission?.('not-invoked');
          return false;
        } finally {
          updateChat(sessionId, { queueSendNowPending: false });
        }
      }

      // archive#1207: reuse the id passed in by a Retry handler; mint a
      // fresh one for every other call (first send, queued-message drain,
      // "Continue" after tool-calls/length) since those are genuinely new
      // turns, not a resend of this one. It is also the bubble's id, so the
      // turn's `turn.started` (which carries it) matches this message.
      if (
        currentState &&
        firstInteractiveSend &&
        !options?.skipPersonalApprovalDefault &&
        !remote &&
        (!connection ||
          connection.capabilities.personalDefaults.state === 'allowed') &&
        currentState.queuedApprovalMode === undefined &&
        (options?.executionSnapshot
          ? options.executionSnapshot.executionOnCurrentStation
          : currentState?.executionOnCurrentStation) !== false
      ) {
        if (requestScope && !requestScope.isCurrent()) return false;
        const catalog = queryClient.getQueryData<ObservedAgentCatalog>([
          'agents',
        ]);
        const selectedAgent =
          (options?.executionSnapshot
            ? options.executionSnapshot.executionAgentId
            : currentState?.executionAgentId) ?? agentSlug;
        const engine = observedEngine(catalog, selectedAgent);
        const engineId =
          engine?.kind === 'connection' ? engine.connectionId : undefined;
        const agentDefault = catalog?.agents?.find(
          (agent) => agent.slug === selectedAgent,
        )?.execution?.approvalMode;
        const acp = acpApprovalFor(
          queryClient
            .getQueryData<ACPConnectionInfo[]>(['acp-connections'])
            ?.find((entry) => entry.id === engineId),
        );
        const approvalEngine = acp
          ? acp.engineId
          : nonAcpApprovalEngine(engineId);
        const personalDefault =
          (!agentDefault || agentDefault === 'connection-default') &&
          approvalModeKnobSupported(approvalEngine, acp?.control)
            ? personalApprovalMode(prefs.data?.values, approvalEngine)
            : undefined;
        if (personalDefault) {
          currentState = {
            ...currentState,
            queuedApprovalMode: personalDefault,
            queuedApprovalDefaultNamespace: authority.namespace ?? undefined,
          };
          updateChat(sessionId, {
            queuedApprovalMode: personalDefault,
            queuedApprovalDefaultNamespace: authority.namespace ?? undefined,
          });
        }
      }
      const resolvedTurnId = turnId ?? randomCorrelationId();
      const latestBeforeSend = activeChatsStore.getSnapshot()[sessionId];
      if (!queueBusyFollowUp && isTurnInFlight(latestBeforeSend)) {
        if (
          initialChatMemoryMode ||
          sourceStart ||
          mcpPromptOrigin ||
          interruptedContinuation ||
          (preserveComposer && !options?.queueOnBusy) ||
          (attachments?.length &&
            !(options?.queueOnBusy && options.queueFilesOnBusy))
        ) {
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'turn-idle',
            content:
              'A turn started while preparing this message. Send it after that turn finishes.',
          });
          options?.onAdmission?.('not-invoked');
          return false;
        }
        queueBusyFollowUp = true;
      }
      currentState = latestBeforeSend;
      const startAutopilot = currentState?.startAutopilot;
      const startWorkspaceMode = currentState?.startWorkspaceMode;
      if (startWorkspaceMode && options?.dispatch) {
        return {
          kind: 'not-invoked',
          reason: 'Send the first turn with a workspace choice from the chat.',
        } satisfies OutboundDispatchTransportResult;
      }
      if (startAutopilot && options?.dispatch) {
        return {
          kind: 'not-invoked',
          reason: 'Send the first Autopilot turn from the chat.',
        } satisfies OutboundDispatchTransportResult;
      }
      const transaction = prepareSendTransaction({
        state: currentState,
        submittedDraft,
        modelInput: content,
        attachments,
        clientTurnId: resolvedTurnId,
        composed: leaveComposer,
        takenText: options?.takenText,
      });
      // The conversation this send names; the delivery lookup asks by it.
      // A replay sends (and is looked up) under the conversation its row
      // recorded, never one the chat learned since.
      const sentConversationId =
        (options?.dispatch ? conversationId : undefined) ??
        currentState?.conversationId ??
        conversationId ??
        sessionId;

      // What this chat's first send was shown, stated only for a chat's first
      // send: a conversation already bound to an engine continues there. A
      // replay states what its own row recorded, unchanged, never what the
      // snapshot shows now: the row is the first send's own record, and the
      // server refuses it if the engine or account has moved on since.
      const isFirstSend =
        currentState?.conversationId === undefined &&
        conversationId === undefined &&
        !options?.dispatch;
      const firstSendEngine = options?.dispatch
        ? options.executionSnapshot?.expectedEngine
        : isFirstSend
          ? observedEngine(
              queryClient.getQueryData<ObservedAgentCatalog>(
                connection
                  ? ['agents', apiBase, connection.requestScope.authorityKey]
                  : ['agents'],
              ),
              (options?.executionSnapshot
                ? options.executionSnapshot.executionAgentId
                : currentState?.executionAgentId) ?? agentSlug,
            )
          : undefined;
      const firstSendCredential = options?.dispatch
        ? options.executionSnapshot?.expectedCredential
        : isFirstSend
          ? currentState?.expectedCredential
          : undefined;

      const abortController = new AbortController();
      // Set once the request is about to go out. A failure before that
      // reached nothing, whatever it was.
      let requestMade = false;

      // What was typed, or added as a file, since Enter is the next message's.
      const sentIds = new Set(attachments?.map(({ id }) => id));
      const filesLeft = options?.takenText
        ? {
            attachments: currentState?.attachments?.filter(
              ({ id }) => !sentIds.has(id),
            ),
            attachmentStages: currentState?.attachmentStages?.filter(
              ({ clientAttachmentId }) => !sentIds.has(clientAttachmentId),
            ),
          }
        : { attachments: [], attachmentStages: [] };
      if (options?.takenText) options.takenText.left();
      else if (!leaveComposer) clearInput(sessionId);
      // The person sent again: a notice about what they did last (command
      // output, a refused attempt, a confirmation) has been read and acted on.
      // An outbox replay is not their send and leaves those notices alone.
      const settledNotices = options?.dispatch
        ? undefined
        : ephemeralAfterSend(
            activeChatsStore.getSnapshot()[sessionId]?.ephemeralMessages,
          );
      updateChat(sessionId, {
        ...(settledNotices ? { ephemeralMessages: settledNotices } : {}),
        status: 'sending',
        // #2309: the optimistic window the server has not acknowledged yet.
        sendAwaitingTurnStart: true,
        messages: transaction.optimisticMessages,
        abortController,
        // The window a Stop has to be held through, named (
        // review): from here until this dispatch's own `turn.started`.
        pendingClientTurnId: resolvedTurnId,
        ...(leaveComposer ? {} : filesLeft),
        // A new attempt for this key: a lookup answer about an earlier one
        // (a `received` whose refusal was lost in transit, before the
        // lookup-driven resend) describes nothing in flight now.
        deliveryChecks: withoutDeliveryCheck(
          activeChatsStore.getSnapshot()[sessionId]?.deliveryChecks,
          resolvedTurnId,
        ),
        // This window's own message: without any later fact it reads "Not
        // confirmed", never delivered.
        localSendKeys: withLocalSendKey(
          activeChatsStore.getSnapshot()[sessionId]?.localSendKeys,
          resolvedTurnId,
        ),
        durableClientTurnId: undefined,
      });

      /** The words go back to the box, with why and what helps. */
      const notSentAfterAll = (reason: string, reload = false): false => {
        options?.takenText?.giveBack();
        updateChat(sessionId, {
          ...rejectedSendRollback(
            transaction,
            activeChatsStore.getSnapshot()[sessionId],
          ),
          status: 'idle',
          error: undefined,
          abortController: undefined,
          pendingClientTurnId: undefined,
          sendAwaitingTurnStart: undefined,
        });
        clearStreamingMessage(sessionId);
        addEphemeralMessage(sessionId, {
          role: 'system',
          endsWhen: 'next-send',
          sendFailure: true,
          content: `${requestMade ? 'Not confirmed.' : 'Not sent.'} ${reason} Your words are back in the box.`,
          ...(reload
            ? {
                action: {
                  label: 'Reload',
                  handler: () => window.location.reload(),
                },
              }
            : {}),
        });
        options?.onAdmission?.(requestMade ? 'indeterminate' : 'not-invoked');
        return false;
      };

      // Durable BEFORE the request: from here until Station answers, the
      // text lives in the outbox as `invoking`, so closing the app cannot lose
      // it, and a relaunch asks Station what became of this key instead of
      // guessing. Text-only composer sends; a replay already has its row, and
      // attachment bytes and visual skills are not kept there.
      let live: LiveOutboundDispatch | undefined;
      if (
        !options?.dispatch &&
        !startAutopilot &&
        !(isFirstSend && startWorkspaceMode) &&
        !sourceStart &&
        !mcpPromptOrigin &&
        !attachments?.length &&
        (preserveComposer || !currentState?.attachmentStages?.length)
      ) {
        try {
          const { outboundDispatch } = await loadSendPart.queue();
          const durable = outboundDispatch.beginLive({
            clientTurnId: resolvedTurnId,
            station,
            sessionId,
            agentSlug,
            executionAgentId: currentState?.executionAgentId,
            executionOnCurrentStation: currentState?.executionOnCurrentStation,
            expectedDefinitionFingerprint:
              currentState?.expectedDefinitionFingerprint,
            ...(initialChatMemoryMode ? { initialChatMemoryMode } : {}),
            ...(firstSendEngine ? { expectedEngine: firstSendEngine } : {}),
            ...(firstSendCredential
              ? { expectedCredential: firstSendCredential }
              : {}),
            conversationId: sentConversationId,
            projectSlug: currentState?.projectSlug,
            content,
            ambientContext,
            requestedModel: currentState?.requestedModel,
            requestedProviderOptions: currentState?.requestedProviderOptions,
            model: currentState?.model,
            providerOptions: currentState?.providerOptions,
          });
          // Bounded: a stuck lock or storage must not hold the send. Past the
          // bound the send goes without the durable row (the composer keeps
          // its saved draft until Station answers), and a row that lands late
          // is let go, since nothing here will settle it.
          let timedOut = false;
          live = await Promise.race([
            durable,
            new Promise<undefined>((resolve) =>
              setTimeout(() => {
                timedOut = true;
                resolve(undefined);
              }, LIVE_DURABILITY_TIMEOUT_MS),
            ),
          ]);
          if (!live && timedOut)
            void durable.then((late) => late.refused()).catch(() => undefined);
        } catch (error) {
          const refusal = (error as { name?: unknown })?.name;
          if (
            refusal === 'OutboundRowInFlightError' ||
            refusal === 'OutboundKeyRetiredError'
          ) {
            // This exact message is already on its way, or may already have
            // reached the agent: its outbox row is where it is settled.
            // Sending it from here would bypass that record.
            updateChat(sessionId, {
              status: 'idle',
              abortController: undefined,
              pendingClientTurnId: undefined,
              sendAwaitingTurnStart: undefined,
              // A bubble this call added goes; the outbox list shows the row.
              ...(transaction.optimisticMessages !==
              transaction.originalMessages
                ? {
                    messages: activeChatsStore
                      .getSnapshot()
                      [sessionId]?.messages?.filter(
                        (message) => message.clientId !== resolvedTurnId,
                      ),
                  }
                : {}),
            });
            const retiredAs =
              refusal === 'OutboundKeyRetiredError'
                ? (error as { reason?: unknown }).reason
                : undefined;
            if (retiredAs === 'discarded') {
              // The user discarded this message (in some window) and is now
              // sending it again: the text goes back to the composer, never
              // lost, and a new send of it is a new message.
              const latest = activeChatsStore.getSnapshot()[sessionId];
              const restored =
                !!options?.takenText || (latest?.input ?? '') === '';
              if (options?.takenText) options.takenText.giveBack();
              else if (restored)
                updateChat(sessionId, { input: submittedDraft });
              addEphemeralMessage(
                sessionId,
                discardedMessageNotice(
                  restored,
                  submittedDraft,
                  preserveComposer,
                ),
              );
              options?.onAdmission?.('not-invoked');
              return false;
            }
            addEphemeralMessage(sessionId, {
              role: 'system',
              endsWhen: 'next-send',
              content:
                retiredAs === 'accepted'
                  ? 'This message was already delivered, so it was not sent again.'
                  : 'This message is already on its way or may have reached the agent, so it was not sent again. Check it in the outbox list.',
            });
            // Never "not sent": it was delivered, or may well arrive. A
            // caller told it was not sent would offer it again under a new key.
            options?.onAdmission?.(
              retiredAs === 'accepted' ? 'accepted' : 'indeterminate',
            );
            return false;
          }
          // Storage unavailable: send as before, and the composer keeps its
          // saved draft until Station answers.
          live = undefined;
        }
        if (live) {
          updateChat(sessionId, { durableClientTurnId: resolvedTurnId });
          try {
            options?.onDurable?.();
          } catch {
            // An observer cannot undo the durable record.
          }
        }
      }
      // A slow answer: ask Station whether it has this send. Reports only, so
      // the send neither waits for this part nor fails without it.
      let watching = !options?.dispatch;
      let stopWatching: (() => void) | undefined;
      const stopDeliveryWatch = () => {
        watching = false;
        stopWatching?.();
      };
      if (watching)
        void loadSendPart.delivery().then(
          ({ watchInFlightDelivery }) => {
            if (!watching) return;
            stopWatching = watchInFlightDelivery({
              apiBase,
              requestScope,
              conversationId: sentConversationId,
              clientTurnId: resolvedTurnId,
              projectSlug: currentState?.projectSlug,
              onAnswer: (outcome) => {
                if (connection && !connection.isCurrent()) return;
                updateChat(
                  sessionId,
                  withDeliveryCheck(
                    activeChatsStore.getSnapshot()[sessionId],
                    resolvedTurnId,
                    outcome,
                  ),
                );
                void live?.observed(outcome);
              },
            });
          },
          () => undefined,
        );

      try {
        const {
          cachedSummaryAwaitsFirstTurn,
          dispatchForeground,
          dispatchPossiblyQueuedForeground,
          dispatchQueuedForeground,
          publishConversationInboxReceipt,
          refreshPatchReviews,
        } = await loadSendPart.dispatch();
        // #2436: the server applies the conversation's recorded posture to
        // this turn. The only posture this send carries is a pick the server
        // has not received yet (no session yet, or picked offline); it is
        // recorded on receipt, before the turn. A replayed turn carries the
        // chat's CURRENT queued pick, never one captured when it was queued.
        const carriedApprovalPick = currentState?.queuedApprovalMode;
        // Use a hint on hosts that support the personal layer. Keep the
        // carried-pick fallback for the original engine overrides on older hosts.
        const values = prefs.data?.values;
        const hasExpandedApprovalDefaults =
          values?.interactiveApprovalDefault !== undefined ||
          ADDITIONAL_INTERACTIVE_APPROVAL_ENGINES.some(
            (engine) =>
              values?.interactiveApprovalModes?.[engine] !== undefined,
          );
        const carriedAsHint =
          carriedApprovalPick !== undefined &&
          carriedApprovalPick !== 'connection-default' &&
          currentState?.queuedApprovalDefaultNamespace !== undefined &&
          (managedCeiling !== undefined ||
            hasExpandedApprovalDefaults ||
            (!!currentState.projectSlug &&
              !(
                requestScope &&
                queryClient.getQueryData(
                  projectChatDefaultsQueryKey(
                    requestScope,
                    authority.namespace ?? undefined,
                    currentState.projectSlug,
                  ),
                ) === null
              )));
        const dispatchInput = {
          apiBase,
          sessionId,
          agentSlug,
          executionAgentId: options?.executionSnapshot
            ? options.executionSnapshot.executionAgentId
            : currentState?.executionAgentId,
          executionOnCurrentStation: options?.executionSnapshot
            ? options.executionSnapshot.executionOnCurrentStation
            : currentState?.executionOnCurrentStation,
          expectedDefinitionFingerprint: options?.executionSnapshot
            ? options.executionSnapshot.expectedDefinitionFingerprint
            : currentState?.expectedDefinitionFingerprint,
          // What the composer's snapshot showed this Agent running on, and what
          // the person signed in to: stated for a chat's first send (above), and
          // for its replay exactly as its outbox row recorded them. The server
          // refuses a send whose engine or account is not this one.
          expectedEngine: firstSendEngine,
          expectedCredential: firstSendCredential,
          projectSlug: options?.executionSnapshot
            ? options.executionSnapshot.projectSlug
            : currentState?.projectSlug,
          setApprovalMode: carriedAsHint ? undefined : carriedApprovalPick,
          setApprovalModeBasedOn: currentState?.approvalPostureSequence ?? null,
          startWorkspaceMode: isFirstSend ? startWorkspaceMode : undefined,
          requestedModel: options?.executionSnapshot
            ? options.executionSnapshot.requestedModel
            : currentState?.requestedModel,
          requestedProviderOptions: options?.executionSnapshot
            ? options.executionSnapshot.requestedProviderOptions
            : currentState?.requestedProviderOptions,
          model: options?.executionSnapshot
            ? options.executionSnapshot.model
            : currentState?.model,
          providerOptions: options?.executionSnapshot
            ? options.executionSnapshot.providerOptions
            : currentState?.providerOptions,
          message: content,
          ...(mcpPromptOrigin ? { mcpPromptOrigin } : {}),
          conversationId: sentConversationId,
          attachments,
          // A composed message, or a replay, carries none of the composer's
          // staged files.
          attachmentStages: leaveComposer
            ? undefined
            : currentState?.attachmentStages,
          ambientContext,
          clientTurnId: resolvedTurnId,
          ...(options?.startAgain ? { startAgain: true as const } : {}),
          ...(initialChatMemoryMode ? { initialChatMemoryMode } : {}),
          // The outbox admits this restricted row only after the person chose Retry.
          automaticBackground: Boolean(
            options?.dispatch && !initialChatMemoryMode,
          ),
          onRequest: () => {
            requestMade = true;
            options?.onForegroundRequest?.(resolvedTurnId);
          },
          signal: abortController.signal,
          skillExperience: sourceStart,
          skillExperienceAttachmentRoles: experienceDraft?.definition.inputs
            .filter((input) => input.kind === 'attachments')
            .map((input) => input.id),
          skillExperienceAttachmentAssignments:
            experienceDraft?.attachmentAssignments,
          requestScope: sourceStart
            ? options?.experienceRequestScope
            : requestScope,
          ...(carriedAsHint
            ? { personalApprovalDefault: carriedApprovalPick }
            : {}),
        };
        const offerInbox = Boolean(
          !queueBusyFollowUp &&
            !initialChatMemoryMode &&
            currentState?.conversationId &&
            (!preserveComposer ||
              (options?.queueOnBusy && !interruptedContinuation)) &&
            !dispatchInput.setApprovalMode &&
            !dispatchInput.startWorkspaceMode &&
            !dispatchInput.expectedDefinitionFingerprint &&
            !dispatchInput.attachments?.length &&
            !dispatchInput.attachmentStages?.length &&
            !dispatchInput.mcpPromptOrigin &&
            !dispatchInput.skillExperience &&
            dispatchInput.executionOnCurrentStation !== false,
        );
        if (startAutopilot) {
          if (
            !requestScope?.isCurrent() ||
            stationIdentityKey({
              apiBase,
              authorityKey: requestScope.authorityKey,
            }) !== startAutopilot.stationKey ||
            station.host !== true ||
            !isFirstSend ||
            queueBusyFollowUp ||
            sourceStart ||
            mcpPromptOrigin
          ) {
            throw new Error(
              'Start Autopilot from the original Station in a new chat.',
            );
          }
          const { armStartAutopilot } = await loadSendPart.autopilot();
          await armStartAutopilot(
            apiBase,
            sentConversationId,
            startAutopilot.seconds,
            {
              requestScope,
              signal: abortController.signal,
            },
          );
          if (!requestScope.isCurrent())
            throw new Error('The Station connection changed.');
          updateChat(sessionId, { startAutopilot: undefined });
        }
        if (queueBusyFollowUp && requestScope && !requestScope.isCurrent())
          throw new Error('The Station connection changed.');
        const queuedResult = queueBusyFollowUp
          ? await dispatchQueuedForeground(dispatchInput)
          : offerInbox
            ? await dispatchPossiblyQueuedForeground(dispatchInput)
            : undefined;
        const refreshPatchComments = (executionSessionId: string) =>
          refreshPatchReviews(
            queryClient,
            requestScope,
            apiBase,
            content,
            executionSessionId,
            currentState?.messages,
          );
        if (queuedResult?.outcome === 'queued') {
          refreshPatchComments(
            currentState?.currentSessionId ?? sentConversationId,
          );
          stopDeliveryWatch();
          publishConversationInboxReceipt(
            queryClient,
            requestScope,
            apiBase,
            queuedResult,
          );
          await live?.accepted();
          if (requestScope && !requestScope.isCurrent()) return true;
          const latest = activeChatsStore.getSnapshot()[sessionId];
          const ownsPendingSend =
            latest?.pendingClientTurnId === resolvedTurnId &&
            latest.abortController === abortController;
          const restorePreviousSend =
            ownsPendingSend &&
            latest.status === 'sending' &&
            latest.openTurnId === currentState?.openTurnId &&
            latest.orchestrationTurnOpen ===
              currentState?.orchestrationTurnOpen &&
            (latest.orchestrationHistoryRevision ?? 0) ===
              (currentState?.orchestrationHistoryRevision ?? 0);
          // Queued, not refused: the held entry owns the text and any files,
          // so neither returns to the composer; only the optimistic bubble goes.
          const {
            input: _input,
            attachments: _attachments,
            attachmentStages: _attachmentStages,
            ...rollback
          } = rejectedSendRollback(transaction, latest);
          updateChat(sessionId, {
            ...rollback,
            ...(latest?.abortController === abortController
              ? {
                  abortController: restorePreviousSend
                    ? currentState?.abortController
                    : undefined,
                }
              : {}),
            ...(ownsPendingSend
              ? {
                  pendingClientTurnId: restorePreviousSend
                    ? currentState?.pendingClientTurnId
                    : undefined,
                  sendAwaitingTurnStart: restorePreviousSend
                    ? currentState?.sendAwaitingTurnStart
                    : undefined,
                }
              : {}),
            ...(restorePreviousSend
              ? { status: currentState?.status ?? 'idle' }
              : {}),
          });
          options?.onAdmission?.('accepted');
          return options?.dispatch
            ? ({ kind: 'queued' } satisfies OutboundDispatchTransportResult)
            : true;
        }
        const receipt = queuedResult
          ? queuedResult.receipt
          : await dispatchForeground(dispatchInput);

        stopDeliveryWatch();
        refreshPatchComments(receipt.sessionId);
        // Station answered with the turn: the transcript holds it now.
        await live?.accepted();
        if (connection && !connection.isCurrent())
          return options?.dispatch
            ? {
                kind: 'accepted' as const,
                providerTurnId: receipt.providerTurnId,
              }
            : true;
        updateChat(
          sessionId,
          withDeliveryCheck(
            activeChatsStore.getSnapshot()[sessionId],
            resolvedTurnId,
            'started',
          ),
        );
        if (sourceStart) invalidate(['skills', 'experiences', 'session']);
        if (currentState?.conversationId !== receipt.conversationId) {
          assignConversationId(sessionId, receipt.conversationId);
        }
        updateChat(sessionId, {
          // Admission does not say the turn is still running. Its terminal
          // event may already have settled the optimistic sending state.
          abortController: undefined,
          orchestrationSessionStarted: true,
          ...(sourceStart &&
          activeChatsStore.getSnapshot()[sessionId]?.skillExperienceDraft ===
            experienceDraft
            ? {
                skillExperienceDraft: undefined,
                skillExperienceDraftInvalid: undefined,
                skillExperienceActive: true,
              }
            : {}),
          // A continuation can start a child execution session. Keep the
          // durable tab keyed by its conversation while routing subsequent
          // live controls/events to the server-receipted child identity.
          currentSessionId: receipt.sessionId,
          ...(initialChatMemoryMode
            ? { initialChatMemoryMode: undefined }
            : {}),
          executionAgentId: receipt.resolution.executionAgentId,
          // #4162: only a send that started its Session says which engine
          // connection that Session runs on; a turn sent to a running Session
          // leaves the observation where its own start put it.
          ...(receipt.sessionStarted
            ? {
                agentConnectionId:
                  receipt.resolution.engine.kind === 'connection'
                    ? receipt.resolution.engine.connectionId
                    : undefined,
                agentConnectionObservedFor: receipt.sessionId,
              }
            : {}),
          ...(isFirstSend && startWorkspaceMode
            ? { startWorkspaceMode: undefined }
            : {}),
          // #2436: the carried pick is settled only by what the server
          // reports became of it, never by the send's success alone. A
          // Station that reports nothing (an older one, or another Station
          // this send was forwarded to) leaves it queued, and the next send
          // carries it again, as the options channel always did there.
          ...(carriedApprovalPick && receipt.approvalMode
            ? approvalPickReceived(
                activeChatsStore.getSnapshot()[sessionId],
                carriedApprovalPick,
                receipt.approvalMode,
              )
            : {}),
          // A hint the server did not apply (a higher layer decided) is
          // spent all the same: it belongs to this first send only.
          ...(carriedAsHint && !receipt.approvalMode
            ? {
                queuedApprovalMode: undefined,
                queuedApprovalDefaultNamespace: undefined,
              }
            : {}),
        });
        if (carriedApprovalPick && receipt.approvalMode?.recorded === false) {
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'next-send',
            content: supersededPickNote(receipt.approvalMode.approvalMode),
          });
        }
        // The send above can bring either the conversation's root Session or
        // a later continuation Session into existence. A newly current child
        // is not in the cached list every reader of
        // `useOrchestrationSessionsQuery` is holding. Nothing else invalidates
        // that key on this path (`AttentionCard.tsx` is the only other writer,
        // and it fires on a different surface), and `staleTime` alone never
        // triggers a refetch. Invalidate on the first start OR when the
        // receipted execution identity changes; otherwise the dock looks for
        // the new child in a pre-child cache and falsely reports "Session
        // record missing" even though that record is durable on the server.
        //
        // #2310 review H1/F4: also when the cached list still calls this
        // conversation a Draft, or Failed only because its earlier sends did
        // not take. Opening either marks the chat started, so neither
        // condition above fires on this send, and every surface would keep
        // the pre-send answer.
        if (
          !currentState?.orchestrationSessionStarted ||
          currentState.currentSessionId !== receipt.sessionId ||
          cachedSummaryAwaitsFirstTurn(
            queryClient,
            [
              receipt.sessionId,
              receipt.conversationId,
              currentState?.conversationId,
            ],
            requestScope,
          )
        ) {
          invalidate(['orchestration-sessions']);
          invalidate(conversationQueries.inventory().queryKey);
        }
        if (
          receipt.privateMemory === 'pending-review' &&
          station.host &&
          requestScope?.apiBase === hostApiBase &&
          requestScope.isCurrent()
        ) {
          // A notice is local to the initiating Station and owner. An observer
          // failure must never turn an accepted chat into a request to resend.
          try {
            for (const resource of ['queue', 'recall', 'proposals'])
              void invalidate([
                'memory',
                resource,
                hostApiBase,
                requestScope.authorityKey,
              ]);
            showToast?.(
              'Ready for review in Your knowledge.',
              undefined,
              8000,
              navigate
                ? [
                    {
                      label: 'Review',
                      variant: 'primary',
                      onClick: () => {
                        if (requestScope.isCurrent())
                          navigate('/settings', { view: 'knowledge' });
                      },
                    },
                  ]
                : undefined,
            );
          } catch {
            // The review remains available in Settings.
          }
        }
        options?.onAdmission?.('accepted');
        options?.onAccepted?.(receipt);
        onActiveSessionChange?.(sessionId);
        return options?.dispatch
          ? ({
              kind: 'accepted',
              providerTurnId: receipt.providerTurnId,
            } satisfies OutboundDispatchTransportResult)
          : true;
      } catch (error) {
        stopDeliveryWatch();
        if (error instanceof SendPartMissingError) {
          // Nothing was requested. A replay waits in its row for the next pass,
          // or says there what this page can't do.
          if (options?.dispatch) {
            clearStreamingMessage(sessionId);
            updateChat(sessionId, {
              status: latestBeforeSend?.status ?? 'idle',
              abortController: undefined,
              pendingClientTurnId: undefined,
              sendAwaitingTurnStart: undefined,
            });
            return {
              kind: error.needsReload
                ? ('refused' as const)
                : ('deferred' as const),
              reason: error.notice,
            };
          }
          // This page can't send any more, so its queue couldn't either. And a
          // start with Autopilot must not go out later without it.
          if (error.needsReload || startAutopilot) {
            await live?.refused();
            return notSentAfterAll(error.notice, error.needsReload);
          }
        }
        if (connection && !connection.isCurrent()) {
          await live?.unanswered();
          return options?.dispatch ? { kind: 'unanswered' as const } : false;
        }
        const deliveryWasObserved = () => {
          const observedChat = activeChatsStore.getSnapshot()[sessionId];
          return (
            !options?.dispatch &&
            observedChat?.deliveryChecks?.[resolvedTurnId] === 'started'
          );
        };
        const settleObservedDelivery = async () => {
          await live?.accepted();
          const latest = activeChatsStore.getSnapshot()[sessionId];
          if (latest?.abortController === abortController)
            updateChat(sessionId, {
              abortController: undefined,
              ...(latest.pendingClientTurnId === resolvedTurnId
                ? {
                    pendingClientTurnId: undefined,
                    sendAwaitingTurnStart: undefined,
                  }
                : {}),
            });
          options?.onAdmission?.('accepted');
          return true;
        };
        // A witnessed start outranks a later failure of this HTTP response.
        if (deliveryWasObserved()) return settleObservedDelivery();
        // The outbox row follows what the answer proves. Station's own
        // answer: a refusal started nothing (the composer gets the text back
        // below), and a may-have-started answer keeps the row as unconfirmed
        // evidence, never resent, and says so in the chat. A send this
        // device refused before making the request started nothing either:
        // the row goes and the composer gets the text back. Anything else is
        // no answer: the row is released for Station's delivery lookup (the
        // queue notice below) and the composer is not handed a second copy.
        // The message is only ever in one of the two.
        let liveAwaitsLookup = false;
        if (live) {
          const queue = await import('../lib/outboundQueue').catch(
            () => undefined,
          );
          const foreground = queue?.readForeground(error);
          const userStopped =
            (abortController as UserCancelableAbortController)._userInitiated &&
            abortController.signal.aborted;
          if (foreground) {
            // Station said it may have started: keep the text as unconfirmed
            // evidence (never resent), and say so on the message.
            await live.indeterminate('Station could not confirm the start.');
            updateChat(
              sessionId,
              withDeliveryCheck(
                activeChatsStore.getSnapshot()[sessionId],
                resolvedTurnId,
                'indeterminate',
              ),
            );
          } else if (stationAnswered(error) || userStopped) {
            // Station refused it (nothing started): the composer gets the
            // text back below.
            await live.refused();
          } else if (remote) {
            // No answer through a paired Station: kept as unconfirmed.
            await live.indeterminate('Check delivery before retrying.');
          } else if (
            !requestMade &&
            queue?.classifyUndeliverableSend(error) === null
          ) {
            // Failed here before any request was made (a send this device
            // would not build), so nothing reached Station: the composer gets
            // the text back below, and no row is left to be sent again beside
            // it. A transport failure this early (the send code itself could
            // not be loaded) still waits in the outbox for the connection.
            await live.refused();
          } else {
            // No answer from Station: only its delivery lookup can say what
            // happened, so the row is released for that, never resent blind.
            await live.unanswered();
            liveAwaitsLookup = true;
          }
        }
        // Refused because somebody else is signed in: nothing reached the
        // chat, so the kept message waits for its writer as before.
        if (
          options?.dispatch &&
          errorCodeOf(error) === WRITTEN_FOR_SOMEBODY_ELSE_CODE
        ) {
          updateChat(sessionId, {
            ...rejectedSendRollback(
              transaction,
              activeChatsStore.getSnapshot()[sessionId],
            ),
            status: 'idle',
            abortController: undefined,
            pendingClientTurnId: undefined,
            sendAwaitingTurnStart: undefined,
          });
          clearStreamingMessage(sessionId);
          return {
            kind: 'deferred',
          } satisfies OutboundDispatchTransportResult;
        }
        if (sourceStart) {
          options?.takenText?.giveBack();
          const latest = activeChatsStore.getSnapshot()[sessionId];
          const rollback = rejectedSendRollback(transaction, latest);
          updateChat(sessionId, {
            ...rollback,
            status: 'idle',
            abortController: undefined,
            pendingClientTurnId: undefined,
            sendAwaitingTurnStart: undefined,
          });
          clearStreamingMessage(sessionId);
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'dismissed',
            content: `Visual skill start was not confirmed. Your selection is retained; inspect the conversation before trying again. ${describeStationFailure(error).body}`,
          });
          invalidate(['orchestration-sessions']);
          return false;
        }
        // #2436: a carried full access this device may not grant refused the
        // whole send. The pick is dropped (resending it could only be
        // refused again).
        if (isFullAccessRefusal(error)) {
          const latest = activeChatsStore.getSnapshot()[sessionId];
          if (latest?.queuedApprovalMode === 'never')
            updateChat(sessionId, { queuedApprovalMode: undefined });
        }
        // #1796: the refusal is decided before anything runs, so the chat
        // did not fail. It returns to `idle` (the state a send declined
        // before any engine saw it already uses, below) instead of `error`,
        // which the inbox would call "Failed". The notice is a structured
        // card, not the generic "Retrying may help" error, and the only way
        // on is an explicit send at the mode the chat already has.
        if (isFullAccessRefusal(error) && !options?.dispatch) {
          if (stationAnswered(error)) options?.onStationRefusal?.(error);
          options?.takenText?.giveBack();
          const refusedState = activeChatsStore.getSnapshot()[sessionId];
          const rollback = rejectedSendRollback(transaction, refusedState);
          updateChat(sessionId, {
            ...rollback,
            status: 'idle',
            error: undefined,
            abortController: undefined,
            pendingClientTurnId: undefined,
            sendAwaitingTurnStart: undefined,
          });
          clearStreamingMessage(sessionId);
          if (!queueBusyFollowUp) clearEphemeralMessages(sessionId);
          const standing = sessionApprovalOverride(
            activeChatsStore.getSnapshot()[sessionId],
          );
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'dismissed',
            sendFailure: true,
            content: FULL_ACCESS_REFUSAL_SUMMARY,
            fullAccessRefusal: {
              ...fullAccessRefusalNotice(error, 'message-not-sent'),
              draftRestored: !!options?.takenText || 'input' in rollback,
            },
            // Offered only when the chat's own mode is not full access, so
            // the resend cannot carry what was just refused.
            ...(standing?.mode === 'never'
              ? {}
              : {
                  action: {
                    label: `Send without full access (current mode: ${
                      standing
                        ? approvalModeChipLabel(standing.mode)
                        : 'Default'
                    })`,
                    whileInBox: options?.takenText?.text ?? rollback.input,
                    handler: () => {
                      if (options?.claimRetry && !options.claimRetry()) return;
                      const now = activeChatsStore.getSnapshot()[sessionId];
                      if (
                        rollback.attachments &&
                        now?.attachments === rollback.attachments
                      )
                        updateChat(sessionId, {
                          attachments: [],
                          attachmentStages: [],
                        });
                      return observeSendAdmission(
                        (onAdmission) =>
                          resendRefused((composer) =>
                            sendMessage(
                              sessionId,
                              agentSlug,
                              now?.conversationId ?? conversationId,
                              content,
                              attachments,
                              ambientContext,
                              resolvedTurnId,
                              {
                                connection,
                                queueOnBusy: options?.queueOnBusy,
                                onAdmission,
                                claimRetry: options?.claimRetry,
                                ...composer,
                                skipPersonalApprovalDefault: true,
                                ...(preserveComposer
                                  ? { preserveComposer: true }
                                  : {}),
                              },
                            ),
                          ),
                        options?.onAdmission,
                      );
                    },
                  },
                }),
          });
          options?.onAdmission?.('not-invoked');
          return false;
        }
        // Stop deliberately releases the browser's foreground observer after
        // the server has settled the interrupt. Fetch rejects with the abort
        // reason (a string in browsers), which used to fall through as an
        // empty ChatHttpError and overwrite the honest turn.aborted outcome
        // with `Error: An unknown error occurred` plus Retry.
        if (
          (abortController as UserCancelableAbortController)._userInitiated &&
          abortController.signal.aborted
        ) {
          clearStreamingMessage(sessionId);
          updateChat(sessionId, {
            status: 'idle',
            error: undefined,
            abortController: undefined,
          });
          return options?.dispatch
            ? ({
                kind: 'not-invoked',
                reason: 'Stopped by request',
              } satisfies OutboundDispatchTransportResult)
            : false;
        }
        const err = error as Error &
          Partial<ChatHttpError> & {
            override?: { token: string; expiresAt: number };
          };

        const latestState = activeChatsStore.getSnapshot()[sessionId];

        // archive#1224 (offline), as #3652 refined it: a send that produced
        // no answer from Station (a thrown fetch, a proxy's or tunnel's
        // response, or a browser that reports no network) is not a refusal.
        // `classifyUndeliverableSend` names which; none proves the request
        // never arrived. A live send's row is released for Station's
        // delivery lookup (sent once only if Station never received it); any
        // other send is recorded awaiting that lookup under its key.
        // The optimistic bubble is kept,
        // never rolled back, and reads as waiting for Station until it goes.
        // A queue chunk outage is itself an unavailable durable path. Keep
        // the foreground error total rather than stranding the composer in
        // `sending` because its error classifier could not load.
        const queueModule = await import('../lib/outboundQueue').catch(
          () => undefined,
        );
        const undeliverableCause =
          queueModule?.classifyUndeliverableSend(err) ?? null;
        if (remote && !options?.dispatch && !stationAnswered(err)) {
          clearStreamingMessage(sessionId);
          updateChat(sessionId, {
            ...withDeliveryCheck(
              activeChatsStore.getSnapshot()[sessionId],
              resolvedTurnId,
              'indeterminate',
            ),
            status: 'idle',
            error: undefined,
            abortController: undefined,
            pendingClientTurnId: undefined,
            sendAwaitingTurnStart: undefined,
          });
          options?.onAdmission?.('indeterminate');
          return false;
        }

        if (
          undeliverableCause &&
          (mcpPromptOrigin || (isFirstSend && startWorkspaceMode)) &&
          !options?.dispatch
        ) {
          updateChat(sessionId, {
            status: 'error',
            error: mcpPromptOrigin
              ? 'The prompt send was not confirmed. Inspect the conversation before running it again.'
              : 'The chat start was not confirmed. Check the conversation before sending again.',
            abortController: undefined,
            pendingClientTurnId: undefined,
            sendAwaitingTurnStart: undefined,
          });
          options?.onAdmission?.('indeterminate');
          return false;
        }
        // A live row released for the lookup above waits there whatever the
        // failure was (an answer that could not be read, say): the same
        // notice, and no rollback into the composer.
        if ((undeliverableCause || liveAwaitsLookup) && !options?.dispatch) {
          try {
            const { outboundDispatch } = await loadSendPart.queue();
            // A live send already has its outbox row, settled by the outcome
            // branch above (with no answer, `live.unanswered()` released it
            // for Station's delivery lookup), so it is not queued again.
            if (!live)
              await outboundDispatch.recordUnanswered(
                {
                  station,
                  clientTurnId: resolvedTurnId,
                  sessionId,
                  agentSlug,
                  executionAgentId: currentState?.executionAgentId,
                  executionOnCurrentStation:
                    currentState?.executionOnCurrentStation,
                  expectedDefinitionFingerprint:
                    currentState?.expectedDefinitionFingerprint,
                  ...(initialChatMemoryMode ? { initialChatMemoryMode } : {}),
                  ...(firstSendEngine
                    ? { expectedEngine: firstSendEngine }
                    : {}),
                  ...(firstSendCredential
                    ? { expectedCredential: firstSendCredential }
                    : {}),
                  conversationId: sentConversationId,
                  projectSlug: currentState?.projectSlug,
                  content,
                  attachments,
                  ambientContext,
                  requestedModel: currentState?.requestedModel,
                  requestedProviderOptions:
                    currentState?.requestedProviderOptions,
                  model: currentState?.model,
                  providerOptions: currentState?.providerOptions,
                },
                error,
              );
          } catch (queueError) {
            clearStreamingMessage(sessionId);
            const retiredAs =
              (queueError as { name?: unknown })?.name ===
              'OutboundKeyRetiredError'
                ? (queueError as { reason?: unknown }).reason
                : undefined;
            if (retiredAs !== undefined) {
              // Settled already: never "Send unavailable", which invites a
              // resend of a message that was delivered or that the user
              // threw away. A discarded text still goes back to the user.
              const latest = activeChatsStore.getSnapshot()[sessionId];
              const restored =
                retiredAs === 'discarded' &&
                (!!options?.takenText || (latest?.input ?? '') === '');
              if (restored) options?.takenText?.giveBack();
              updateChat(sessionId, {
                status: 'idle',
                abortController: undefined,
                pendingClientTurnId: undefined,
                sendAwaitingTurnStart: undefined,
                ...(restored && !options?.takenText
                  ? { input: submittedDraft }
                  : {}),
                // Not sent from here: the bubble this call added goes.
                ...(transaction.optimisticMessages !==
                transaction.originalMessages
                  ? {
                      messages: latest?.messages?.filter(
                        (message) => message.clientId !== resolvedTurnId,
                      ),
                    }
                  : {}),
              });
              addEphemeralMessage(
                sessionId,
                retiredAs === 'discarded'
                  ? discardedMessageNotice(
                      restored,
                      submittedDraft,
                      preserveComposer,
                    )
                  : {
                      role: 'system',
                      endsWhen: 'next-send',
                      content:
                        'This message was already delivered, so it was not sent again.',
                    },
              );
              options?.onAdmission?.(
                retiredAs === 'discarded' ? 'not-invoked' : 'accepted',
              );
              return false;
            }
            // Neither Station nor this browser holds it, so the box does.
            return notSentAfterAll(
              requestMade
                ? `Station didn’t confirm it, and ${currentDeviceNoun().noun} couldn’t keep it. Check the chat before you send it again.`
                : `${describeStationFailure(error, connection).body} ${currentDeviceNoun().sentenceStart} couldn’t keep it for later either.`,
            );
          }
          // A turn can arrive while the durable claim above is released.
          if (deliveryWasObserved()) return settleObservedDelivery();
          clearStreamingMessage(sessionId);
          updateChat(sessionId, {
            status: 'queued',
            abortController: undefined,
          });
          // archive#1292: appended via addEphemeralMessage (not spread onto
          // `updates` above) so this notice gets a real id/timestamp — see
          // the completion-notice comment above for why that matters.
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'retry-settled',
            queuedRetry: true,
            // archive#3686. Neither line asserts a network condition or a
            // moment of recovery, because this device observes neither.
            //
            // "Couldn't reach Station" was the first attempt and was still
            // wrong: a bare TypeError is not proof the request never arrived
            // (see the SDK's `isProvablyNotSent`, which exists for exactly
            // that reason), and "sends when it's back" misdescribes the retry
            // trigger too — the queue flushes as soon as health reports
            // connected, which may be immediately.
            content:
              undeliverableCause === 'browser-reports-offline'
                ? 'Your browser reports no network — queued to retry automatically'
                : "Send wasn't confirmed — queued to retry automatically",
            action: {
              // No answer came back, so the message may already have
              // reached Station: Discard asks first, with the risk stated
              // (`UnconfirmedDiscardConfirm`).
              label: 'Discard…',
              confirm: 'unconfirmed-discard',
              handler: async () => {
                try {
                  const { discardMessage } = await import(
                    '../lib/messageDeliveryActions'
                  );
                  const { outboundDispatch } = await import(
                    '../lib/outboundQueue'
                  );
                  // An unanswered send awaits lookup and needs the explicit
                  // withdrawal. Once Station has answered that it never
                  // received it, the row is an ordinary unsent message (not
                  // gone yet, or Not sent) and is discarded as one. A status
                  // that cannot be read is treated as still unconfirmed.
                  const rowStatus = await outboundDispatch
                    .rowStatus(resolvedTurnId, station, sentConversationId)
                    .catch(() => undefined);
                  await discardMessage(
                    sessionId,
                    resolvedTurnId,
                    rowStatus === 'pending' || rowStatus === 'failed'
                      ? 'not-sent'
                      : 'unconfirmed',
                    station,
                    sentConversationId,
                  );
                  updateChat(sessionId, { status: 'idle' });
                } catch (discardError) {
                  updateChat(sessionId, {
                    status: 'error',
                    error: `Discard failed: ${describeStationFailure(discardError).body}`,
                  });
                }
              },
            },
          });
          options?.onAdmission?.('accepted');
          return false;
        }

        const foreground = queueModule?.readForeground(err);
        const providerAmbiguityRefused =
          queueModule?.isVerifiedProviderAmbiguityRefusal(err) === true;
        const foregroundIndeterminate =
          !!foreground ||
          (err.code === MODEL_PROVIDER_AMBIGUOUS_CODE &&
            !providerAmbiguityRefused);
        if (foregroundIndeterminate && !options?.dispatch && !live) {
          updateChat(
            sessionId,
            withDeliveryCheck(
              activeChatsStore.getSnapshot()[sessionId],
              resolvedTurnId,
              'indeterminate',
            ),
          );
        }
        const observedSessionId = foreground?.sessionId;
        if (!foregroundIndeterminate) options?.takenText?.giveBack();
        const rollbackComposer = foregroundIndeterminate
          ? {}
          : {
              ...rejectedSendRollback(transaction, latestState),
              ...(stationAnswered(error)
                ? {
                    deliveryChecks: withoutDeliveryCheck(
                      latestState?.deliveryChecks,
                      resolvedTurnId,
                    ),
                  }
                : {}),
            };
        // Pre-stream fetch-level failure (agent-not-found, model-override
        // validation, provider-resolution throws, or the SDK's
        // `ChatHttpError` carrying the server's real HTTP-error body — see
        // archive#191). Translated via the same shared table the mid-stream
        // SSE path uses, so the copy is consistent regardless of which of
        // the two raw-error surfaces produced it.
        const refusal =
          foreground?.translation ??
          (err.code === SESSION_START_HELD_CODE ||
          err.code === PROVIDER_SESSION_START_FAILED_CODE
            ? {
                ...describeStationFailure(err, connection, resolvedTurnId),
                ...translateChatError({
                  code: err.code,
                  message: err.message,
                  // Blank in a chat rebuilt from its unsent messages.
                  agentName:
                    latestState?.agentName ||
                    queryClient
                      .getQueryData<ObservedAgentCatalog>(
                        connection
                          ? [
                              'agents',
                              apiBase,
                              connection.requestScope.authorityKey,
                            ]
                          : ['agents'],
                      )
                      ?.agents?.find((agent) => agent.slug === agentSlug)?.name,
                }),
              }
            : describeStationFailure(err, connection, resolvedTurnId));
        // Channel answers carry the same agent in both fields. The refusal
        // has no code, so keep the match specific to this response.
        const sent = options?.executionSnapshot ?? currentState;
        const channelReply =
          'delivery' in refusal &&
          refusal.delivery === 'refused' &&
          err.status === 400 &&
          !err.code &&
          !!sent?.projectSlug &&
          sent.executionAgentId === agentSlug &&
          err.message ===
            'Execution override requires an available receiver-owned default engine Agent';
        const failure = channelReply
          ? {
              ...refusal,
              body: 'This answer was given in a channel. Reply there.',
            }
          : refusal;
        // Which computer is full depends on where this person sits. A chat of
        // another Station keeps the server's neutral words.
        const translated =
          err.code === ATTACHMENT_DISK_LOW_CODE && !connection
            ? {
                ...failure,
                body: failure.body.replace(
                  'The computer Station runs on',
                  // As the page already knows it: no request of its own.
                  stationComputer(
                    queryClient.getQueryData<{
                      devicePresentation?: DevicePresentation;
                    }>(['system-status', hostApiBase])?.devicePresentation,
                  ),
                ),
              }
            : failure;
        const terminalSession = foregroundIndeterminate
          ? false
          : (translated as ChatErrorTranslation).terminalSession;
        // Refused because an earlier start on this Session blocks it: nothing
        // was sent and nothing failed (that turn may still be running). The
        // chat is not marked failed, and there is no blind Retry; the notice
        // says what clears it, and the text is back in the composer.
        const startHeld =
          !foregroundIndeterminate && err.code === SESSION_START_HELD_CODE;
        const turnStartBlocked =
          startHeld ||
          (!foregroundIndeterminate &&
            (err.code === TURN_START_HELD_CODE ||
              err.code === TURN_START_HELD_UNTIL_RESTART_CODE ||
              err.code === TURN_START_BUSY_CODE ||
              err.code === CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE));
        const dispatchClaim = options?.dispatch;
        if (dispatchClaim && !providerAmbiguityRefused) {
          // Once the foreground call has begun, neither an abort, a network
          // error, nor an HTTP/receipt error proves the provider did nothing.
          // Latch durable evidence before any observer or return path can
          // make this claim replayable.
          await dispatchClaim!.indeterminate(translated.title);
        }
        if (
          foregroundIndeterminate &&
          observedSessionId &&
          !activeChatsStore.getSnapshot()[sessionId]?.conversationId
        ) {
          // Persist the observed session identity before surfacing the
          // non-retryable notice, so reload/navigation keeps the evidence.
          // Only a chat with no conversation yet adopts it: a continuation's
          // observed session is a successor Session, not the Conversation.
          assignConversationId(sessionId, observedSessionId);
        }
        updateChat(sessionId, {
          // `terminalSession` is a Station-side refusal: the conversation has
          // ended, so the send was declined before any engine saw it. Writing
          // `'error'` here is what `chatLifecycleLabel` (home-view-model.ts)
          // turns into the inbox's "Failed" — and `Failed` outranks the
          // server's truthful `Completed` in LIFECYCLE_PRIORITY, so the
          // misattribution wins the merge. Nothing failed; leave the chat
          // non-error and let the persisted server lifecycle name it. The
          // refusal itself is carried by the ephemeral notice below, which
          // already suppresses Retry for exactly this case.
          status:
            foregroundIndeterminate ||
            terminalSession ||
            turnStartBlocked ||
            providerAmbiguityRefused ||
            saidByStation(err)
              ? 'idle'
              : 'error',
          error:
            channelReply || providerAmbiguityRefused
              ? translated.body
              : userFacingErrorMessage(err),
          abortController: undefined,
          ...(foregroundIndeterminate
            ? {
                orchestrationSessionStarted: true,
              }
            : {}),
          ...rollbackComposer,
        });
        // Error observers are diagnostic. Classification and user-visible
        // evidence above remain authoritative if one of them throws.
        try {
          if (
            options?.onAuthError &&
            err.status === 401 &&
            stationAnswered(err)
          )
            options.onAuthError();
          else onError?.(err);
        } catch {
          // Intentional isolation: do not let an observer cause replay.
        }
        // archive#1292: this error notice replaces whatever ephemeral
        // notices preceded it (matching the previous behavior of assigning
        // a brand-new `ephemeralMessages` array here) rather than
        // accumulating — clear first, then add through addEphemeralMessage
        // so id/timestamp are always assigned (never defaulting to
        // timestamp 0, which used to sort this notice ahead of the whole
        // transcript instead of next to the turn it belongs to).
        // A hint recommending a new chat follows the server's last answer on
        // whether this caller may start one (`callerAccess.startChat`).
        // A separate copy was refused before anything started, and the person
        // had chosen it for this chat: working in the folder is the other choice.
        const checkoutHint =
          isFirstSend && startWorkspaceMode === 'worktree'
            ? (translated as ChatErrorTranslation).checkoutHint
            : undefined;
        const failureHint = chatErrorHintFor(
          checkoutHint ? { ...translated, hint: checkoutHint } : translated,
          conversationAccessFor(
            activeChatsStore.getSnapshot()[sessionId],
            connection,
          ),
        );
        if (!queueBusyFollowUp) clearEphemeralMessages(sessionId);
        // Set only when this refusal put the text back in the box.
        const returnedText = foregroundIndeterminate
          ? undefined
          : (options?.takenText?.text ?? rollbackComposer.input);
        const textIsInBox =
          (err.code === SESSION_START_INDETERMINATE_CODE ||
            err.code === PROVIDER_SESSION_START_FAILED_CODE ||
            turnStartBlocked) &&
          returnedText !== undefined;
        const sendAgain = (
          clientTurnId: string | undefined,
          target: string | undefined,
          extra?: { startAgain?: true; preserveComposer?: true },
          claimed?: () => void,
        ) => {
          if (options?.claimRetry && !options.claimRetry()) return;
          claimed?.();
          return observeSendAdmission(
            (onAdmission) =>
              resendRefused((composer) =>
                sendMessage(
                  sessionId,
                  agentSlug,
                  target,
                  content,
                  attachments,
                  ambientContext,
                  clientTurnId,
                  {
                    connection,
                    queueOnBusy: options?.queueOnBusy,
                    onAdmission,
                    claimRetry: options?.claimRetry,
                    ...composer,
                    ...extra,
                  },
                ),
              ),
            options?.onAdmission,
          );
        };
        const sameChat = latestState?.conversationId ?? conversationId;
        const retry = {
          label: 'Retry',
          whileInBox: returnedText,
          handler: () => sendAgain(resolvedTurnId, sameChat),
        };
        // The same message, in the other place: another request, so another id.
        const startInCheckout = checkoutHint
          ? {
              label: 'Start without a separate copy',
              whileInBox: returnedText,
              handler: () =>
                sendAgain(undefined, sameChat, undefined, () =>
                  updateChat(sessionId, { startWorkspaceMode: 'shared' }),
                ),
            }
          : undefined;
        const failureMessage = {
          role: 'system' as const,
          // With the text back in the box the card holds nothing of its own,
          // and once the person sends again it is no longer true.
          endsWhen: textIsInBox
            ? ('next-send' as const)
            : ('dismissed' as const),
          sendFailure: true,
          ...(!foregroundIndeterminate &&
          !terminalSession &&
          !(providerAmbiguityRefused && dispatchClaim) &&
          stationAnswered(err) &&
          (providerAmbiguityRefused ||
            translated.title === 'Not sent' ||
            translated.title === 'Request failed')
            ? {
                deliveryNotice: {
                  clientTurnId: resolvedTurnId,
                  text: content,
                  description: translated.body,
                  ...(channelReply || saidByStation(err)
                    ? { canRetry: false }
                    : {}),
                  ...(providerAmbiguityRefused
                    ? {
                        code: MODEL_PROVIDER_AMBIGUOUS_CODE,
                        environmentId: station.environmentId,
                      }
                    : saidByStation(err)
                      ? { code: err.code }
                      : {}),
                  // The sentence already says all of it.
                  diagnostic: saidByStation(err)
                    ? ''
                    : [err.code, err.message].filter(Boolean).join(': '),
                  state: 'not-sent' as const,
                },
              }
            : {}),
          // Title on its own line, as `formatChatErrorDisplay` shapes the
          // transcript's error markers: "Error: thread … Provider session…"
          // ran the label into the engine's text.
          content: `**${translated.title}**\n\n${translated.body}${
            failureHint ? `\n\n${failureHint}` : ''
          }${
            textIsInBox
              ? ' Your message is back in the box below.'
              : // An outbox send: its row was kept above (`indeterminate`)
                // and the composer was not touched, so the message waits in
                // the pending list.
                turnStartBlocked && dispatchClaim
                ? ' Your message is kept in the pending list.'
                : ''
          }`,
          ...(terminalSession ? { terminalSession: true } : {}),
          // A workspace refusal is permanent for this conversation. Other
          // failures retry with the same id and latest conversation id.
          // A start the server could not confirm either way may have
          // created the session (Codex then refuses a resend: "thread …
          // already has an active writer"), so it gets no blind Retry.
          // An attachment refusal gets no Retry — the same send is refused
          // again — but the one composer change that makes the text sendable.
          // (Other `retryable: false` classes, e.g. an engine sign-in, keep
          // Retry here: after signing in on the host, it is the next step.)
          action:
            REFUSED_WITH_FILES.has(err.code ?? '') && !dispatchClaim
              ? {
                  label: 'Remove attachments',
                  handler: () =>
                    removeRefusedAttachments(apiBase, sessionId, requestScope),
                }
              : startHeld && !dispatchClaim
                ? {
                    label: 'Start again',
                    note: 'Continues from this chat’s history',
                    whileInBox: returnedText,
                    // The same key: Station sends this message once, however
                    // often this is pressed. A chat that never began has
                    // nothing on Station to continue: its message begins
                    // another.
                    handler: () =>
                      sendAgain(
                        resolvedTurnId,
                        activeChatsStore.getSnapshot()[sessionId]
                          ?.conversationId ??
                          conversationId ??
                          `${agentSlug}:${Date.now()}`,
                        {
                          startAgain: true,
                          ...(preserveComposer
                            ? { preserveComposer: true }
                            : {}),
                        },
                      ),
                  }
                : terminalSession ||
                    foregroundIndeterminate ||
                    turnStartBlocked ||
                    channelReply ||
                    dispatchClaim ||
                    err.code === SESSION_START_INDETERMINATE_CODE ||
                    // #3290: refused again until the configuration or mode
                    // changes; the hint names that step.
                    err.code === ACP_APPROVAL_GOVERNANCE_REFUSED_CODE ||
                    // The chips changed under the user; a blind resend would run
                    // on the new engine without them having looked.
                    err.code === EXECUTION_ENGINE_CHANGED_CODE ||
                    // The account is not the one signed in to: a blind resend
                    // would run on whichever it is now.
                    err.code === EXECUTION_CREDENTIAL_CHANGED_CODE ||
                    // Refused for the same model every time; the user has to
                    // choose another, so a blind Retry only repeats the refusal.
                    err.code === MODEL_NOT_ADVERTISED_CODE ||
                    saidByStation(err) ||
                    providerAmbiguityRefused
                  ? undefined
                  : (startInCheckout ?? retry),
          ...(startInCheckout ? { secondAction: retry } : {}),
        };

        if (failureMessage.deliveryNotice) {
          // A verified refusal belongs to the person's message, using the same
          // transcript bubble and delivery actions for every Station route.
          const latest = activeChatsStore.getSnapshot()[sessionId];
          const optimistic = transaction.optimisticMessages.find(
            (message) => message.clientId === resolvedTurnId,
          );
          updateChat(sessionId, {
            messages: [
              ...(latest?.messages ?? []).filter(
                (message) => message.clientId !== resolvedTurnId,
              ),
              {
                ...optimistic,
                id: optimistic?.id ?? resolvedTurnId,
                role: 'user',
                clientId: resolvedTurnId,
                content,
                timestamp: optimistic?.timestamp ?? Date.now(),
                deliveryNotice: failureMessage.deliveryNotice,
                action: failureMessage.action,
              },
            ],
          });
        } else if (!(providerAmbiguityRefused && dispatchClaim)) {
          addEphemeralMessage(sessionId, failureMessage);
        }
        // The engine just answered the image question for itself; the
        // inventory read that carries its handshake answer is cached for
        // minutes and may predate that answer. Re-read it so the composer's
        // chips and Send gate reflect the refusal instead of "Ready".
        if (err.code === ATTACHMENT_INPUT_UNSUPPORTED_CODE) {
          invalidate(['connections', 'engines']);
        }
        // The engine answered for itself which models it offers, or the
        // Agent's binding changed under the snapshot the composer showed: the
        // composer's snapshot of the Agent, its engine and that list is what
        // let the model be chosen or the engine be assumed. Re-read all three
        // so the picker and the next send reflect the engine this chat
        // actually resolved to.
        if (
          err.code === MODEL_NOT_ADVERTISED_CODE ||
          err.code === EXECUTION_ENGINE_CHANGED_CODE ||
          err.code === EXECUTION_CREDENTIAL_CHANGED_CODE
        ) {
          invalidate(['agents']);
          invalidate(['acp-connections']);
          invalidate(['connections', 'engines']);
        }
        // A send that did not take can turn a Draft into a first-send failure
        // (or leave one). The composer reads that from the session list, which
        // is otherwise fetched once — without this the model picker a refused
        // first send should unlock stayed locked until a reload.
        if (!foregroundIndeterminate && !dispatchClaim) {
          invalidate(['orchestration-sessions']);
        }
        if (foregroundIndeterminate) {
          invalidate(['orchestration-sessions']);
          invalidate(conversationQueries.inventory().queryKey);
          onActiveSessionChange?.(sessionId);
        }
        clearStreamingMessage(sessionId);
        if (
          foregroundIndeterminate ||
          (dispatchClaim && !providerAmbiguityRefused)
        )
          throw err;
        if (options?.dispatch && providerAmbiguityRefused) {
          return {
            kind: 'refused',
            reason: translated.body,
            code: MODEL_PROVIDER_AMBIGUOUS_CODE,
          } satisfies OutboundDispatchTransportResult;
        }
        if (options?.dispatch) {
          return {
            kind: 'not-invoked',
            reason: translated.title,
          } satisfies OutboundDispatchTransportResult;
        }
        if (
          options?.onStationRefusal &&
          stationAnswered(err) &&
          err.status !== undefined &&
          err.status >= 400
        )
          options.onStationRefusal(err);
        if (providerAmbiguityRefused || isProvablyNotSent(err))
          options?.onAdmission?.('not-invoked', err);
        else options?.onAdmission?.('indeterminate');
        return false;
      }
    },
    [
      addEphemeralMessage,
      accountPreferences.requestScope,
      accountPreferences.status,
      accountPreferences.saving,
      accountPreferences.savingNonPickerPreferences,
      accountPreferences.whenSaved,
      managedCeiling,
      experienceNamespace,
      experienceAuthorityStatus,
      hostApiBase,
      assignConversationId,
      clearEphemeralMessages,
      clearInput,
      clearStreamingState,
      handleSlashCommand,
      invalidate,
      showToast,
      navigate,
      queryClient,
      onActiveSessionChange,
      onError,
      updateChatState,
      stationEnvironmentId,
    ],
  );

  return sendMessage;
}

/**
 * What a Stop press produced, for the composer to render. Every variant except
 * `not-running` names something the SERVER derived or something this client
 * can prove about its own request — none of them is the caller asserting an
 * engine state.
 */
export type StopTurnOutcome =
  /** The server reported what its cancel settled as. */
  | { kind: 'settled'; result: InterruptTurnResult }
  /**
   * The request never answered inside the client budget, or failed in a way
   * that does not prove it never left this browser. The turn may well have
   * stopped; nothing here knows.
   */
  | { kind: 'indeterminate'; reason: string }
  /** The request provably never left this client, so nothing was interrupted. */
  | { kind: 'failed'; reason: string }
  /** There was no local turn in flight to stop. */
  | { kind: 'not-running' };

/** The user-facing sentence for a settled/failed/indeterminate Stop. */
export function describeStopTurnOutcome(
  outcome: StopTurnOutcome,
  stoppingTurnId?: string,
): string | undefined {
  switch (outcome.kind) {
    case 'settled':
      // The answer itself will say Canceled. An extra message at receipt
      // time would both announce the end too soon and move the answer.
      if (
        (outcome.result.outcome === 'cooperative' ||
          outcome.result.outcome === 'forced') &&
        outcome.result.turnId === stoppingTurnId
      )
        return;
      switch (outcome.result.outcome) {
        case 'cooperative':
          // Deliberately not "the engine was stopped": on this path Station
          // keeps the session resumable and its engine process warm
          // (`persistResumableStoppedSession`). Saying otherwise would be a
          // label describing something the server did not do.
          return 'Stopped. The turn was interrupted and the engine is kept warm for this conversation.';
        case 'forced':
          // "ended its process" is not uniformly
          // evidenced — `stopSession` closes the engine's handles and some
          // adapters (Claude's SDK path among them) return without observing
          // an OS process exit. What IS evidenced end to end is that the
          // cancel went unacknowledged and Station tore the session down
          // itself, so that is what this says.
          return 'Stopped. The engine did not acknowledge in time, so Station forced the turn to stop and tore the session down.';
        case 'turn-completed':
          return 'The turn finished before the stop took effect.';
        case 'pending-turn-start':
          // Honest: the engine session did not exist yet. Station recorded
          // the cancel and applies it to the turn the moment it starts.
          return 'Stop requested. The engine had not started this turn yet — it will be interrupted as soon as it does.';
        case 'no-active-turn':
          return 'There was no turn running to stop.';
      }
      break;
    case 'indeterminate':
      return `Stop requested — waiting for the engine. ${outcome.reason}`;
    case 'failed':
      return `Stop failed: ${outcome.reason}`;
    case 'not-running':
      return 'There was no turn running to stop.';
  }
  return 'There was no turn running to stop.';
}

export function useCancelMessage(
  apiBase?: string,
  connection?: StationConnection,
) {
  const { updateChat } = useActiveChatActions();
  const { observation } = useAuthorityPersistence();
  const hostEnvironmentId = observation?.environmentId;

  return useCallback(
    async (sessionId: string): Promise<StopTurnOutcome> => {
      const state = activeChatsStore.getSnapshot()[sessionId];
      if (
        !connection &&
        state?.stationBinding &&
        state.stationBinding.environmentId !== hostEnvironmentId
      )
        return {
          kind: 'failed',
          reason:
            'Reconnect to the Station that owns this conversation before stopping.',
        };
      if (
        (connection &&
          (!connection.isCurrent() ||
            connection.capabilities.stop.state !== 'allowed')) ||
        (state && !chatBelongsToStation(state, connection))
      )
        return {
          kind: 'failed',
          reason:
            'Reconnect to the Station that owns this conversation before stopping.',
        };
      // the old guard required a browser abort controller,
      // which the send path clears the moment the orchestration POST returns —
      // so for most of a turn's life Stop silently did nothing at all. The
      // turn, not this client's stream handle, is what decides whether there
      // is something to interrupt.
      if (!isTurnInFlight(state)) {
        return { kind: 'not-running' };
      }
      // a second press must not dispatch a second cancel or
      // produce a second receipt. The server already coalesces concurrent
      // stops onto one task, but the browser used to submit the duplicate
      // anyway — and the button stayed live because nothing recorded that a
      // stop was in flight. `stopPending` is that record, and the composer
      // disables Stop while it is set.
      if (state.stopPending) return { kind: 'not-running' };
      const abortController = state.abortController;
      if (abortController) {
        (abortController as UserCancelableAbortController)._userInitiated =
          true;
      }
      const target = liveTurnTarget(state, sessionId);
      updateChat(sessionId, {
        stopPending: true,
        stoppingTurnId: target.turnId ?? state.openTurnId,
      });
      const stillOwnsTurn = () => {
        const latest = activeChatsStore.getSnapshot()[sessionId];
        const latestTarget = latest
          ? liveTurnTarget(latest, sessionId)
          : undefined;
        return (
          (!connection || connection.isCurrent()) &&
          latest?.conversationId === state.conversationId &&
          latest?.currentSessionId === state.currentSessionId &&
          latestTarget?.threadId === target.threadId &&
          latestTarget?.turnId === target.turnId
        );
      };
      let settledResult: InterruptTurnResult | undefined;
      try {
        // The browser stream is only an observer of the engine turn. Ask the
        // orchestration owner to interrupt the exact server session before
        // releasing this local observer; otherwise Stop merely hides a turn
        // that continues spending tokens and can later be reported Done.
        const result = await interruptOrchestrationTurn({
          // A conversation may advance through multiple execution Sessions.
          // Interrupt the exact Session running the turn, not its durable
          // conversation/root identity: the server's open turn names it (and
          // the turn) when a record exists (#2309); otherwise the receipted
          // current Session.
          ...target,
          // Only meaningful while the engine has not started this turn: it
          // binds a held cancel to THIS dispatch
          ...(state.pendingClientTurnId
            ? { clientTurnId: state.pendingClientTurnId }
            : {}),
          apiBase: connection?.targetApiBase ?? apiBase,
          requestScope: connection?.requestScope,
        });
        if (!stillOwnsTurn()) return { kind: 'not-running' };
        settledResult = result;
        return { kind: 'settled', result };
      } catch (error) {
        if (!stillOwnsTurn()) return { kind: 'not-running' };
        const message = describeStationFailure(error).body;
        // The SAME derivation the continuation path uses to separate "this
        // request provably never left the browser" from "no answer, and no
        // way to know." A POST that timed out may already have interrupted
        // the turn, so it is reported as indeterminate, never as a failure.
        return isProvablyNotSent(error)
          ? { kind: 'failed', reason: message }
          : {
              kind: 'indeterminate',
              reason:
                'Station did not answer before the request ended; the turn may still have been interrupted.',
            };
      } finally {
        // Whatever the request did, this browser's observer is released and
        // the composer leaves `sending` — a rejected or hung interrupt used
        // to strand both, leaving a stream nobody was reading and a composer
        // that could never be used again.
        abortController?.abort('User cancelled');
        // A fast interrupt receipt can settle between the two click events of
        // a real double-click, while turn.aborted is still queued in the
        // browser event stream. Closing the locally-known turn from that
        // authoritative receipt prevents the second click from dispatching a
        // new interrupt against the already-interrupted turn. The deferred
        // pre-start outcome is the exception: Station has recorded intent but
        // has not yet interrupted a provider turn.
        const turnSettled =
          settledResult !== undefined &&
          settledResult.outcome !== 'pending-turn-start';
        if (!stillOwnsTurn()) {
          // Only release the old button claim; the replacement execution owns all other state.
          if (
            (!connection || connection.isCurrent()) &&
            activeChatsStore.getSnapshot()[sessionId]?.stopPending
          )
            updateChat(sessionId, { stopPending: false });
        } else
          updateChat(sessionId, {
            status: 'idle',
            abortController: undefined,
            stopPending: false,
            ...(!turnSettled && { stoppingTurnId: undefined }),
            ...(turnSettled
              ? {
                  orchestrationTurnOpen: false,
                  error: undefined,
                  // #2309: the same receipt closes the server-named turn for
                  // this client until the record itself moves on.
                  ...(target.turnId
                    ? { stopSettledTurnId: target.turnId }
                    : {}),
                }
              : {}),
          });
      }
    },
    [apiBase, connection, hostEnvironmentId, updateChat],
  );
}
