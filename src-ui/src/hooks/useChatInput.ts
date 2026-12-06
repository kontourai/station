import {
  ENGINE_CAPABILITY_MATRICES,
  resolveEngineCapabilityMatrix,
} from '@kontourai/station-contracts/engine-capability-matrix';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { EXECUTION_MODE } from '@kontourai/station-contracts/tool';
import { setOrchestrationApprovalMode } from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { CHAT_INPUT_MAX_CHARS } from '@shared/chat-input-limits';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  buildLastChosenModelBindingKey,
  isProviderManagedAgent,
} from '../components/modals/new-chat-modal-utils';
import type { StationConnection } from '../connections/station-connection';
import {
  type ChatUIState,
  useActiveChatActions,
  useActiveChatSelector,
} from '../contexts/ActiveChatsContext';
import { useAgent } from '../contexts/AgentsContext';
import { isTurnInFlight } from '../contexts/active-chats-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import { chatDraftsStore } from '../contexts/chat-drafts-store';
import { conversationOpenPhase } from '../contexts/conversation-open-policy';
import { useToast } from '../contexts/ToastContext';
import { resolveTurnModel } from '../lib/turnModel';
import type { FileAttachment } from '../types';
import { composeQuotedReply, type DraftQuote } from '../utils/answer-quotes';
import type { ApprovalMode } from '../utils/approvalMode';
import {
  approvalModeLabel,
  approvalPickReceived,
  approvalPickUpdate,
  FULL_ACCESS_REFUSAL_SUMMARY,
  fullAccessRefusalNotice,
  isFullAccessRefusal,
  supersededPickNote,
} from '../utils/approvalMode';
import { conversationAwaitsFirstTurn } from '../utils/conversationFirstTurn';
import {
  type BindingStatus,
  type EffectiveModelSource,
  resolveBindingStatus,
} from '../utils/execution';
import {
  type SelectableModel,
  sanitizeRuntimeOptionsForModel,
  updateModelRuntimeOption,
} from '../utils/modelCapabilities';
import { sanitizeChatInput } from '../utils/sanitizeChatInput';
import type { SideChatOrigin } from '../utils/side-chats';
import { describeStationFailure } from '../utils/stationFailure';
import { clearLastChosenModel } from './lastChosenModel';
import { readPendingEngineStart } from './orchestration/engineStartWaits';
import { describeStopTurnOutcome } from './useActiveChatSessionMessaging';
import { useCancelMessage, useSendMessage } from './useActiveChatSessions';
import { useAutocompleteState } from './useAutocompleteState';
import { useComposerAttachments } from './useComposerAttachments';
import { useSlashCommandHandler } from './useSlashCommandHandler';
import type { SlashCommand } from './useSlashCommands';
import { useSlashCommands } from './useSlashCommands';

// The composer only ever reads this subset of ChatUIState (see the reads
// below plus resolveBindingStatus's/useSlashCommands' chatState params).
// Selecting just these fields — instead of the whole session via
// useActiveChatState — means an unrelated field changing elsewhere in the
// session (e.g. `messages` growing while streaming) no longer forces this
// hook, and the components that call it, to recompute.
type ComposerChatSlice = Pick<
  ChatUIState,
  | 'conversationOpenState'
  | 'conversationOpenPending'
  | 'conversationOpenFailed'
  | 'input'
  | 'skillExperienceDraft'
  | 'attachments'
  | 'attachmentStages'
  | 'model'
  | 'requestedModel'
  | 'requestedModelSource'
  | 'requestedProviderOptions'
  | 'agentConnectionId'
  | 'currentModeId'
  | 'providerOptions'
  | 'executionMode'
  | 'provider'
  | 'providerId'
  | 'defaultProviderId'
  | 'orchestrationProvider'
> & { turnInFlight: boolean };

function selectComposerSlice(
  state: ChatUIState | null,
): ComposerChatSlice | null {
  if (!state) return null;
  return {
    turnInFlight: isTurnInFlight(state),
    conversationOpenState: state.conversationOpenState,
    conversationOpenPending: state.conversationOpenPending,
    conversationOpenFailed: state.conversationOpenFailed,
    input: state.input,
    skillExperienceDraft: state.skillExperienceDraft,
    attachments: state.attachments,
    attachmentStages: state.attachmentStages,
    model: state.model,
    requestedModel: state.requestedModel,
    requestedModelSource: state.requestedModelSource,
    requestedProviderOptions: state.requestedProviderOptions,
    agentConnectionId: state.agentConnectionId,
    currentModeId: state.currentModeId,
    providerOptions: state.providerOptions,
    executionMode: state.executionMode,
    provider: state.provider,
    providerId: state.providerId,
    defaultProviderId: state.defaultProviderId,
    orchestrationProvider: state.orchestrationProvider,
  };
}

interface UseChatInputOptions {
  connection?: StationConnection;
  apiBase: string;
  sessionId: string | null;
  agentSlug: string | null;
  conversationId?: string;
  /**
   * The server's summary of the chat's current Session. With the chat's own
   * turn state it says whether the conversation has never run a turn (see
   * `conversationAwaitsFirstTurn`): such a conversation has no engine history
   * a model switch could strand.
   */
  orchestrationSession?: Pick<
    OrchestrationSessionSummary,
    'draft' | 'terminalAttribution'
  > | null;
  availableModels: SelectableModel[];
  modelsStale?: boolean;
  bindingStatus?: BindingStatus;
  /**
   * The chat's backing engine connection (a model connection for
   * Station-engine chats, the runtime connection otherwise). Carries the
   * canonical `engineId` the capability-matrix resolver needs — without it
   * every external engine resolves to the unknown matrix and the model
   * button renders disabled as "does not support model selection"
   * (caught by the new-chat provider-managed E2E lane).
   */
  runtimeConnection?: {
    engineId?: string;
    type?: string;
    config?: { engineId?: unknown };
  } | null;
  agentDefaultModel?: string;
  defaultModelSource?: EffectiveModelSource;
  onSessionMigrate?: (newSessionId: string) => void;
  onAuthError?: () => void;
  onOpenNewChat?: () => void;
  /**
   * Side chats preview: the surface's action that opens a side chat of this
   * conversation, sending `question` when it has one, and answers why it
   * could not. Present only where a side chat can start; `/side` is offered
   * and runs only with it. `from` is the chat and authority of the submission,
   * so a side chat is never started from whichever chat is on screen later.
   */
  onStartSideChat?: (
    question: string,
    from: SideChatOrigin,
  ) => string | undefined;
  /**
   * Why this composer takes no input right now (a side chat is opening and the
   * line it came from must not change): no files can be added while it is set,
   * and the host shows the reason in place of Send.
   */
  lockedReason?: string;
  /**
   * archive#1294: whether the transcript this
   * session's send-failure notice would render into is actually visible
   * right now — e.g. `ChatDock`'s `isDockOpen`. Defaults to `true` for
   * callers (like `ACPChatPanel`) that only ever mount while their own
   * transcript is on screen. `hasSessionContext` alone (below) checks store
   * *existence*, not visibility: a send failing while the dock is
   * collapsed has a chat state to write the notice into, but nothing on
   * screen renders it — suppressing the toast in that case would leave the
   * failure with NO visible surface at all.
   */
  isChatVisible?: boolean;
  attachmentCapabilities?: {
    images: boolean;
    files: boolean;
    imageRefusal?: string;
    /** Attach-time note when image support is not confirmed. */
    imageCaveat?: string;
  };
  /** Exact workspace authority used to resolve persisted file mentions. */
  workingDirectory?: string | null;
  mentionRequestScope?: {
    apiBase: string;
    authorityKey: string;
    isCurrent: () => boolean;
  };
  mentionAuthority?: string | null;
}

/** A composer draft as a send carries it (see `prepareOutgoingText`). */
export interface PreparedOutgoingText {
  text: string;
  draft: string;
  quotes: readonly DraftQuote[];
}

export function useChatInput({
  apiBase,
  sessionId,
  agentSlug,
  conversationId,
  orchestrationSession,
  availableModels,
  modelsStale = false,
  bindingStatus,
  runtimeConnection,
  agentDefaultModel,
  defaultModelSource,
  onSessionMigrate,
  onAuthError,
  onOpenNewChat,
  onStartSideChat,
  lockedReason,
  isChatVisible = true,
  attachmentCapabilities = { images: false, files: false },
  workingDirectory,
  mentionRequestScope,
  mentionAuthority,
  connection,
}: UseChatInputOptions) {
  const { showToast } = useToast();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Autocomplete state
  const {
    commandQuery,
    modelQuery,
    updateFromInput,
    closeCommand,
    closeModel,
    openModel,
    closeAll,
    onInputCleared,
  } = useAutocompleteState();

  // History navigation index
  const [, setHistoryIndex] = useState<Map<string, number>>(new Map());

  const {
    updateChat,
    clearInput,
    addEphemeralMessage,
    addToInputHistory,
    navigateHistoryUp,
    navigateHistoryDown,
    setDraft = () => {},
    getDraft = () => '',
    clearDraft = () => {},
  } = useActiveChatActions();
  const activeChatState = useActiveChatSelector(
    sessionId || '',
    selectComposerSlice,
  );
  const hostAgent = useAgent(agentSlug || '');
  const currentAgent = connection ? undefined : hostAgent;
  const cancelMessage = useCancelMessage(apiBase, connection);

  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftRef = useRef<{ sessionId: string; text: string } | null>(
    null,
  );
  /**
   * Empties the TEXT of `sid`'s saved draft, including a keystroke of that
   * chat not yet saved. Its quotes stay: they are the person's, not the
   * command's. Another chat's pending save is left to land.
   */
  const dropSavedDraftText = useCallback(
    (sid: string) => {
      if (pendingDraftRef.current?.sessionId === sid) {
        pendingDraftRef.current = null;
        if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
      setDraft(sid, '');
    },
    [setDraft],
  );

  // Slash commands
  const { commands: slashCommands } = useSlashCommands(
    agentSlug,
    activeChatState,
    bindingStatus,
    availableModels,
    onStartSideChat !== undefined,
  );
  const handleSlashCommand = useSlashCommandHandler();

  const slashCommandHandler = useCallback(
    async (sid: string, command: string) => {
      if (connection && connection.routeKind !== 'host') return false;
      // What the chat's composer held when the line was submitted, taken now:
      // a side chat releases that text once it holds the question, and only if
      // the draft is still exactly it.
      const submittedInput = activeChatsStore.getSnapshot()[sid]?.input ?? '';
      const result = await handleSlashCommand(sid, command, {
        onInputCleared,
        availableModels,
        bindingStatus:
          bindingStatus ??
          resolveBindingStatus({
            agent: currentAgent,
            chatState: activeChatState,
            globalModels: availableModels.map((model) => ({
              id: model.id,
              name: model.name,
              originalId: model.originalId ?? model.id,
              capabilities: model.capabilities,
            })),
          }),
        autocomplete: {
          openModel,
          openNewChat: onOpenNewChat,
          startSideChat: onStartSideChat
            ? (question) =>
                onStartSideChat(question, {
                  chatId: sid,
                  apiBase,
                  line: submittedInput,
                  authority: mentionRequestScope,
                })
            : undefined,
          closeCommand,
          closeAll,
        },
      });
      // A command that ran here empties the composer: its line is not unsent
      // text, so the saved draft keeps none of it. One that did not run
      // (unknown, refused, unreadable) leaves its line in the composer to be
      // corrected, and saved with it.
      if (
        (result === true || result === 'CLEAR') &&
        !activeChatsStore.getSnapshot()[sid]?.input
      )
        dropSavedDraftText(sid);
      return result;
    },
    [
      handleSlashCommand,
      dropSavedDraftText,
      connection,
      openModel,
      onOpenNewChat,
      onStartSideChat,
      apiBase,
      mentionRequestScope,
      closeCommand,
      closeAll,
      onInputCleared,
      availableModels,
      bindingStatus,
      currentAgent,
      activeChatState,
    ],
  );

  // Send message
  const sendMessageAction = useSendMessage(
    apiBase,
    (newSessionId) => onSessionMigrate?.(newSessionId),
    (error) => {
      if (error.message.includes('401')) {
        onAuthError?.();
        return;
      }
      // archive#1294: a send failure renders its own transcript notice —
      // the ephemeral "Retry" strip (archive#1292) for a live session, or
      // the durable `[CHAT_ERROR]` block on reload — as the single owner of
      // this failure's presentation. Showing this toast on top of that
      // notice was the exact "same failure text twice" overlap archive#1294
      // reported. Only fall back to the toast when that notice has no
      // visible surface to render into — the toast is then the only signal
      // left, so it must not be suppressed.
      const hasSessionContext = !!(
        sessionId && activeChatsStore.getSnapshot()[sessionId]
      );
      // archive#1294: `hasSessionContext` alone
      // checks store *existence*, not visibility — a send failing while
      // the dock is collapsed still has a chat state to write the notice
      // into, but the notice renders nowhere on screen, and nothing else
      // (e.g. an unread badge) backstops it today. Suppress the toast only
      // when the notice is BOTH backed by live session state AND actually
      // visible.
      const noticeHasVisibleSurface = hasSessionContext && isChatVisible;
      if (!noticeHasVisibleSurface) {
        showToast(`Error: ${describeStationFailure(error).body}`, 'error');
      }
    },
    slashCommandHandler,
  );

  // Input value
  const input = activeChatState?.input || '';
  const quotes = useSyncExternalStore(chatDraftsStore.subscribe, () =>
    chatDraftsStore.getQuotes(sessionId ?? ''),
  );
  const quotedDraftText = useMemo(
    () => composeQuotedReply(input, quotes),
    [input, quotes],
  );
  const removeQuote = useCallback(
    (index: number) => {
      if (sessionId) chatDraftsStore.removeQuote(sessionId, index);
    },
    [sessionId],
  );
  const attachments = activeChatState?.attachments || [];
  const attachmentStages = activeChatState?.attachmentStages || [];
  // Through the SAME resolver the dispatcher uses, so the chip cannot name a
  // model the turn will not ask for. The old expression substituted
  // `agentDefaultModel` when `requestedModel === null` — but that is exactly
  // the case where no override is sent and the engine keeps the model it
  // already retained, which the client is holding in `activeChatState.model`.
  // It displayed the default while running the retained one (archive#3149).
  //
  // When nothing is requested and nothing has been reported, there is no
  // model to name; `undefined` lets the chip say so instead of inventing one.
  const resolvedTurnModel = resolveTurnModel({
    requestedModel: activeChatState?.requestedModel,
    model: activeChatState?.model,
  });
  const currentModel =
    resolvedTurnModel.kind === 'override'
      ? resolvedTurnModel.modelId
      : activeChatState?.model;
  const resolvedBindingStatus =
    bindingStatus ??
    resolveBindingStatus({
      agent: currentAgent,
      chatState: activeChatState,
      globalModels: availableModels.map((model) => ({
        id: model.id,
        name: model.name,
        originalId: model.originalId ?? model.id,
        capabilities: model.capabilities,
      })),
    });
  const support = resolvedBindingStatus.capabilityState;
  const runtimeHasSessionOptions = availableModels.some((model) => {
    const capabilities = model.capabilities;
    return (
      (capabilities?.supportsEffort === true &&
        (capabilities.supportedEffortLevels?.length ?? 0) > 0) ||
      capabilities?.supportsAdaptiveThinking === true ||
      capabilities?.supportsFastMode === true ||
      (capabilities?.serviceTiers?.length ?? 0) > 0 ||
      capabilities?.supportsAutoMode === true
    );
  });
  // Matrix delivery says an engine has *some* model-selection channel. The
  // launch declaration decides whether this existing conversation can accept
  // a per-turn override. ACP is start-only, so keep its picker available for
  // a fresh chat but refuse to present an unusable continuation control.
  const engineModelSelection = resolveEngineCapabilityMatrix(
    activeChatState?.agentConnectionId,
    activeChatState?.executionMode === EXECUTION_MODE.STATION
      ? { engineId: 'station' }
      : (runtimeConnection ?? { type: activeChatState?.provider }),
  ).modelSelection;
  // ACP applies a model only at session start. OpenCode can switch its
  // native session model before the next prompt. The server honours a changed
  // model on the next send by starting a successor session with it
  // (`conversation-lineage.ts` `needsModelRestart`), which is free for a
  // conversation that never ran a turn — nothing to carry over — so only a
  // conversation with engine history keeps the picker closed.
  const continuationModelSelection =
    ENGINE_CAPABILITY_MATRICES[activeChatState?.provider ?? '']
      ?.modelSelection ?? engineModelSelection;
  const continuationOverrideUnsupported =
    Boolean(conversationId) &&
    continuationModelSelection.overridePerTurn === false &&
    !conversationAwaitsFirstTurn(
      orchestrationSession,
      activeChatState?.turnInFlight ?? false,
    );
  const modelSelectionReason = continuationOverrideUnsupported
    ? 'Choose a model and any advertised thinking effort when starting a new chat with this engine.'
    : engineModelSelection.state === 'unsupported'
      ? 'This engine does not support model selection for a chat session.'
      : availableModels.length === 0
        ? 'This engine reported no selectable models.'
        : undefined;
  const requiresObservedModelCatalog =
    engineModelSelection.state === 'session' &&
    engineModelSelection.channel === 'wire';
  const hasObservedModelCatalog =
    resolvedBindingStatus.catalogSource === 'live' &&
    availableModels.length > 0;
  const canModelSelect =
    !continuationOverrideUnsupported &&
    engineModelSelection.state !== 'unsupported' &&
    (!requiresObservedModelCatalog || hasObservedModelCatalog) &&
    (availableModels.length === 0 ||
      support.model_selection ||
      runtimeHasSessionOptions);

  const flushDraft = useCallback(() => {
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = null;
    const pending = pendingDraftRef.current;
    pendingDraftRef.current = null;
    if (pending) setDraft(pending.sessionId, pending.text);
  }, [setDraft]);

  useEffect(() => {
    if (!sessionId) return;
    const restored = getDraft(sessionId);
    // Only into an empty composer. What the composer already holds is the
    // newer text, and can be longer than its saved copy, which is capped.
    if (restored && !activeChatsStore.getSnapshot()[sessionId]?.input) {
      updateChat(sessionId, { input: restored });
    }
  }, [sessionId, getDraft, updateChat]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushDraft();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flushDraft();
    };
  }, [flushDraft]);

  // Handlers
  const handleInputChange = useCallback(
    (value: string) => {
      // Locked: the text is being carried to a side chat and must not change.
      if (!sessionId || lockedReason) return;
      const cleanValue = sanitizeChatInput(value);
      updateChat(sessionId, { input: cleanValue });
      pendingDraftRef.current = { sessionId, text: cleanValue };
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = setTimeout(flushDraft, 500);
      setHistoryIndex((prev) => new Map(prev).set(sessionId, -1));
    },
    [sessionId, updateChat, flushDraft, lockedReason],
  );

  /**
   * Lets go of what a chat's composer and saved draft hold, but only if it is
   * still exactly `captured`: text typed since stays. Its timer and pending
   * save are this owner's, so they are dropped with it. Files and quotes are
   * not touched. A side chat releases the line it was asked from this way.
   */
  const releaseDraft = useCallback(
    (targetId: string, captured: string) => {
      const current = activeChatsStore.getSnapshot()[targetId]?.input ?? '';
      if (current.trim() !== captured.trim()) return;
      if (pendingDraftRef.current?.sessionId === targetId) {
        pendingDraftRef.current = null;
        if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
      updateChat(targetId, { input: '' });
      setDraft(targetId, '');
    },
    [updateChat, setDraft],
  );

  /**
   * Sets any chat's composer text and its saved draft together, the two writes
   * a keystroke makes (without waiting out the save delay). A caller that adds
   * to another chat's draft, such as Add to chat, goes through here so the
   * text survives a reload before the person types.
   */
  const writeDraft = useCallback(
    (targetId: string, text: string) => {
      const cleanValue = sanitizeChatInput(text);
      updateChat(targetId, { input: cleanValue });
      if (pendingDraftRef.current?.sessionId === targetId)
        pendingDraftRef.current = null;
      setDraft(targetId, cleanValue);
    },
    [updateChat, setDraft],
  );

  // Assigned below, once the attachment scheduler exists.
  const stageFilesRef = useRef<
    (files: readonly FileAttachment[]) => Promise<boolean>
  >(async () => false);

  /**
   * The text a send carries, from the composer draft (or `overrideText`):
   * mentions expanded, quotes composed in, the size limit and the quote's
   * Station checked. A refusal comes back as `{ refused }` with its reason,
   * for the caller to show where the person is looking; `null` means the
   * draft changed while mentions were being read. Every send path that
   * leaves this composer uses it, so none skips a check.
   */
  const prepareOutgoingText = useCallback(
    async (
      overrideText?: string,
    ): Promise<PreparedOutgoingText | { refused: string } | null> => {
      if (!sessionId) return null;
      // An override lets callers (e.g. context-composing send) supply the exact
      // text to send synchronously, avoiding a stale-closure read of `input`
      // after a just-issued handleInputChange.
      // Explicit overrides bypass the persisted composer value, so sanitize at
      // the shared send boundary as well as on ordinary input updates.
      const submittedQuotes = chatDraftsStore.getQuotes(sessionId);
      if (submittedQuotes.some((quote) => quote.origin !== apiBase))
        return {
          refused:
            'A quote belongs to another Station. Remove it or return to that Station before sending.',
        };
      const canonicalDraft = sanitizeChatInput(
        overrideText !== undefined ? overrideText : input,
      );
      let expanded = { text: canonicalDraft } as {
        text?: string;
        error?: string;
      };
      if (canonicalDraft.includes('@[m:') || canonicalDraft.includes('@[r:')) {
        const { expandComposerMentions } = await import(
          '../components/chat/composer-mention-wire'
        );
        if (
          !mentionRequestScope?.isCurrent() ||
          !activeChatsStore.getSnapshot()[sessionId] ||
          (overrideText === undefined &&
            activeChatsStore.getSnapshot()[sessionId]?.input !== input)
        )
          return null;
        expanded = expandComposerMentions(
          canonicalDraft,
          workingDirectory,
          mentionAuthority,
        );
      }
      if (expanded.error) return { refused: expanded.error };
      const text = sanitizeChatInput(
        composeQuotedReply(expanded.text ?? canonicalDraft, submittedQuotes),
      );
      if (text.length > CHAT_INPUT_MAX_CHARS)
        return {
          refused:
            'The reply and quoted context exceed the message limit. Shorten the reply or remove a quote.',
        };
      return { text, draft: canonicalDraft, quotes: submittedQuotes };
    },
    [
      sessionId,
      apiBase,
      input,
      workingDirectory,
      mentionRequestScope,
      mentionAuthority,
    ],
  );

  const handleSend = useCallback(
    async (
      overrideText?: string,
      overrideAttachments?: FileAttachment[],
      options?: {
        /**
         * Ambient, model-facing context (timezone, geolocation, …) delivered
         * out-of-band (archive#685) — never spliced into the sent/persisted text.
         */
        ambientContext?: string;
        /** Hold this as a follow-up even when the engine can steer. */
        queueOnBusy?: boolean;
        requireSteer?: boolean;
        /** The host holds a queued follow-up's files (`followUpAttachments`). */
        queueFilesOnBusy?: boolean;
        /** Called once the send has settled: whether Station admitted it. */
        onSent?: (admitted: boolean) => void;
        /**
         * Called once the message is durable (held by the outbox), before its
         * request: whoever kept a copy of the text elsewhere may let it go.
         */
        onDurable?: () => void;
        /** What became of this send at the server: see `useSendMessage`. */
        onAdmission?: (
          status: 'accepted' | 'not-invoked' | 'indeterminate',
        ) => void;
      },
    ) => {
      if (!sessionId || !agentSlug) return;
      const submittedExperienceDraft = activeChatState?.skillExperienceDraft;
      const prepared = await prepareOutgoingText(overrideText);
      if (!prepared) return;
      if ('refused' in prepared) {
        showToast(prepared.refused, 'error');
        return;
      }
      const { text, draft: canonicalDraft, quotes: submittedQuotes } = prepared;
      let selectedAttachments = overrideAttachments ?? attachments;
      if (
        !text.trim() &&
        selectedAttachments.length === 0 &&
        attachmentStages.length === 0
      )
        return;
      const incomplete = attachmentStages.some(
        (stage) => stage.state !== 'complete',
      );
      if (incomplete) return;
      // Supplied attachments (Send again's recovered turn) were never staged;
      // a turn's earlier stage was released when that turn was accepted. Send
      // refuses unstaged files, so stage them first, as composer chips.
      if (overrideAttachments?.length) {
        const staged =
          activeChatsStore.getSnapshot()[sessionId]?.attachmentStages ?? [];
        const isStaged = (attachment: FileAttachment) =>
          staged.some(
            (stage) =>
              stage.clientAttachmentId === attachment.id &&
              stage.state === 'complete',
          );
        // Each staging takes a fresh identity: the server keeps a used
        // clientAttachmentId (per login, across chats) as a completed stage or
        // accepted tombstone and refuses to stage it again, and recovered ids
        // (`retry-<index>-<n>`) repeat across chats and repeated clicks.
        selectedAttachments = overrideAttachments.map((attachment) =>
          isStaged(attachment)
            ? attachment
            : { ...attachment, id: randomCorrelationId() },
        );
        const unstaged = selectedAttachments.filter(
          (attachment) => !isStaged(attachment),
        );
        if (unstaged.length > 0 && !(await stageFilesRef.current(unstaged))) {
          // The files stay as chips showing their error. The recovered text
          // fills an empty composer; a draft already there is kept. Send again
          // stays blocked by the failed chip until it is retried or removed.
          if (
            overrideText !== undefined &&
            !activeChatsStore.getSnapshot()[sessionId]?.input
          )
            updateChat(sessionId, { input: canonicalDraft });
          else if (overrideText)
            showToast(
              'An attachment did not upload. Your draft was kept with the attachment; retry it in the composer, then send.',
              'error',
            );
          return;
        }
      }

      if (text.trim()) {
        addToInputHistory(sessionId, text.trim());
        setHistoryIndex((prev) => new Map(prev).set(sessionId, -1));
      }
      // The composer's text is saved before the send clears it: a debounced
      // keystroke still pending would otherwise exist only in memory until
      // the outbox row is written.
      if (overrideText === undefined && input) {
        pendingDraftRef.current = null;
        if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
        setDraft(sessionId, input);
      }
      // The saved draft is let go the moment the outbox holds the message
      // durably — before its request — so the text is never in both places
      // after a crash (a relaunch would otherwise offer it for a second send
      // under a new key) and never in neither.
      let draftHandedOff = false;
      const handOffDraft = () => {
        draftHandedOff = true;
        const now = activeChatsStore.getSnapshot()[sessionId];
        if (
          (now?.input && now.input !== input) ||
          chatDraftsStore
            .getQuotes(sessionId)
            .some((quote) => !submittedQuotes.includes(quote))
        ) {
          // The user is already writing the next message: keep that.
          chatDraftsStore.consumeQuotes(sessionId, submittedQuotes);
          return;
        }
        pendingDraftRef.current = null;
        if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
        clearDraft(sessionId);
      };
      const sent = await sendMessageAction(
        sessionId,
        agentSlug,
        conversationId,
        text.trim(),
        selectedAttachments,
        options?.ambientContext,
        undefined,
        {
          ...(submittedExperienceDraft
            ? {
                skillExperienceDraft: submittedExperienceDraft,
                experienceRequestScope: mentionRequestScope,
              }
            : {}),
          ...(options?.queueOnBusy ? { queueOnBusy: true } : {}),
          ...(options?.requireSteer ? { requireSteer: true } : {}),
          ...(options?.queueOnBusy && options.queueFilesOnBusy
            ? { queueFilesOnBusy: true }
            : {}),
          connection,
          onDurable: () => {
            handOffDraft();
            options?.onDurable?.();
          },
          ...(options?.onAdmission ? { onAdmission: options.onAdmission } : {}),
        },
      );
      // Refused after the handoff: the composer has the text back, so its
      // saved draft does too.
      const restored = activeChatsStore.getSnapshot()[sessionId]?.input;
      if (sent === false && draftHandedOff && restored)
        setDraft(sessionId, restored);
      // A durable offline row owns queued text. Clearing its draft prevents
      // the composer from rendering a second editable copy after a resume.
      //
      // #765 A2: the same ownership transfer applies to the mid-turn queue —
      // a send while a turn is running lands in `chat.queuedMessages`
      // (rendered as "N messages queued", with its own retry/steer controls)
      // and returns neither `true` nor a `'queued'` status. Leaving the
      // debounce-persisted draft behind meant every queued message ALSO
      // surfaced as a global "Unsent draft" row in the sidebar, forever.
      const postSendState = activeChatsStore.getSnapshot()[sessionId];
      if (
        sent === true ||
        postSendState?.status === 'queued' ||
        (sent !== false && postSendState?.queuedMessages?.includes(text.trim()))
      ) {
        if (
          (postSendState?.input && postSendState.input !== input) ||
          chatDraftsStore
            .getQuotes(sessionId)
            .some((quote) => !submittedQuotes.includes(quote))
        ) {
          chatDraftsStore.consumeQuotes(sessionId, submittedQuotes);
          options?.onSent?.(sent === true);
          return;
        }
        pendingDraftRef.current = null;
        if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
        clearDraft(sessionId);
      }
      // Whether Station admitted the send: one kept in the outbox for its
      // delivery lookup, or refused, was not.
      options?.onSent?.(sent === true);
    },
    [
      sessionId,
      mentionRequestScope,
      agentSlug,
      conversationId,
      input,
      attachments,
      attachmentStages,
      sendMessageAction,
      connection,
      updateChat,
      activeChatState?.skillExperienceDraft,
      addToInputHistory,
      clearDraft,
      setDraft,
      showToast,
      prepareOutgoingText,
    ],
  );

  /**
   * Send a message Station composed (Continue after a restart) under the
   * caller's key, so every repeat names the same turn. The composer is not
   * part of it: its draft, quotes, attachments and visual skill stay as they
   * are, and nothing is sent while a turn is running.
   */
  const sendComposedMessage = useCallback(
    async (text: string, clientTurnId: string) => {
      if (!sessionId || !agentSlug) return false;
      return sendMessageAction(
        sessionId,
        agentSlug,
        conversationId,
        text,
        [],
        undefined,
        clientTurnId,
        { preserveComposer: true, connection },
      );
    },
    [sessionId, agentSlug, conversationId, sendMessageAction, connection],
  );

  const handleCancel = useCallback(async () => {
    if (!sessionId) return;
    const currentChat = activeChatsStore.getSnapshot()[sessionId];
    // A restored durable conversation can have a child execution session.
    // Until the authorized conversation window identifies that child, Stop
    // must remain unavailable rather than guessing the legacy/root id and
    // supervising the wrong execution context.
    // An owned pending first start supplies its own authorized Stop target.
    if (
      currentChat?.conversationId &&
      !currentChat.currentSessionId &&
      !readPendingEngineStart(apiBase, currentChat.conversationId)
    ) {
      showToast(
        'Restoring this conversation before Stop is available.',
        'info',
      );
      return;
    }
    // the notice used to be written BEFORE anything was known —
    // "User canceled the ongoing request" was posted whether the interrupt
    // succeeded, was refused, or never answered, and it described the user's
    // intent rather than the engine's outcome. Now it renders the outcome the
    // server derived (cooperative / forced / already-finished) or an honest
    // indeterminate/failed state, and nothing at all when there was no turn.
    // Pass the tab's store key: useCancelMessage keys its activeChatsStore
    // snapshot by this id and resolves the receipted child session itself.
    // Passing currentSessionId here made that lookup miss whenever the child
    // id drifted from the tab id, so Stop silently answered not-running.
    const outcome = await cancelMessage(sessionId);
    if (outcome.kind === 'not-running') return;
    addEphemeralMessage(sessionId, {
      role: 'system',
      content: describeStopTurnOutcome(outcome),
    });
  }, [sessionId, apiBase, cancelMessage, addEphemeralMessage, showToast]);

  const handleClearInput = useCallback(() => {
    if (!sessionId) return;
    pendingDraftRef.current = null;
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = null;
    clearDraft(sessionId);
    clearInput(sessionId);
    onInputCleared();
  }, [sessionId, clearDraft, clearInput, onInputCleared]);

  const handleAddAttachments = useCallback(
    (files: FileAttachment[]) => {
      if (!sessionId) return;
      const existing =
        activeChatsStore.getSnapshot()[sessionId]?.attachments ?? [];
      updateChat(sessionId, { attachments: [...existing, ...files] });
    },
    [sessionId, updateChat],
  );

  // Only when nothing at all can be attached: the paperclip then explains
  // the engine's own answer on tap instead of sitting silently disabled.
  const attachUnavailableReason =
    lockedReason ??
    (!attachmentCapabilities.images && !attachmentCapabilities.files
      ? attachmentCapabilities.imageRefusal
      : undefined);
  const {
    error: attachmentError,
    selectFiles: selectAttachmentFilesWhenOpen,
    selectFilesWithResult,
    stageFiles,
    replaceFile: replaceAttachmentFile,
    setError: setAttachmentError,
    retry: retryAttachmentStage,
    cancel: cancelAttachmentStage,
    remove: removeAttachmentStage,
    sendBlockedReason,
    attachmentNotice,
    removalUnblocksSend,
  } = useComposerAttachments({
    apiBase,
    requestScope: mentionRequestScope,
    ownerKey: sessionId ?? '',
    attachments,
    stages: attachmentStages,
    capabilities: attachmentCapabilities,
    getCurrentStages: () =>
      sessionId
        ? (activeChatsStore.getSnapshot()[sessionId]?.attachmentStages ?? [])
        : [],
    getCurrentAttachments: () =>
      sessionId
        ? (activeChatsStore.getSnapshot()[sessionId]?.attachments ?? [])
        : [],
    onAddAttachments: handleAddAttachments,
    onReplaceAttachment: (replacement) => {
      if (!sessionId) return;
      const current =
        activeChatsStore.getSnapshot()[sessionId]?.attachments ?? [];
      const exists = current.some(
        (attachment) => attachment.id === replacement.id,
      );
      updateChat(sessionId, {
        attachments: exists
          ? current.map((attachment) =>
              attachment.id === replacement.id ? replacement : attachment,
            )
          : [...current, replacement],
      });
    },
    onStagesChange: (nextStages) => {
      if (sessionId) updateChat(sessionId, { attachmentStages: nextStages });
    },
  });

  stageFilesRef.current = stageFiles;

  // While the composer is locked nothing is added to it, by the paperclip or by
  // a file dropped on the chat, so nothing can arrive that a later release of
  // the locked text would then sit beside.
  const lockedRef = useRef(lockedReason);
  lockedRef.current = lockedReason;
  const selectAttachmentFiles = useCallback(
    async (files: Parameters<typeof selectAttachmentFilesWhenOpen>[0]) => {
      if (lockedRef.current) {
        setAttachmentError(lockedRef.current);
        return;
      }
      return selectAttachmentFilesWhenOpen(files);
    },
    [selectAttachmentFilesWhenOpen, setAttachmentError],
  );

  const intakeOwner = useRef({ apiBase, sessionId, isChatVisible });
  intakeOwner.current = { apiBase, sessionId, isChatVisible };
  const intake = useRef(selectFilesWithResult);
  intake.current = selectFilesWithResult;
  const intakePhase = activeChatState
    ? conversationOpenPhase(activeChatState)
    : 'resolving';
  useEffect(() => {
    if (
      !sessionId ||
      !isChatVisible ||
      intakePhase === 'resolving' ||
      intakePhase === 'busy'
    )
      return;
    let closed = false;
    let unregister: (() => void) | undefined;
    void import('../lib/conversation-file-intake').then(
      ({ registerConversationFileReceiver }) => {
        if (closed) return;
        unregister = registerConversationFileReceiver({
          apiBase,
          sessionId,
          receive: async (files, operation) => {
            const target = activeChatsStore.getSnapshot()[sessionId];
            if (lockedRef.current) throw new Error(lockedRef.current);
            if (
              !target ||
              conversationOpenPhase(target) !== 'writable' ||
              !operation.requestScope.isCurrent()
            )
              throw new Error('This chat cannot currently accept attachments.');
            return intake.current(files, {
              ...operation,
              isCurrent: () =>
                operation.requestScope.isCurrent() &&
                intakeOwner.current.apiBase === apiBase &&
                intakeOwner.current.sessionId === sessionId &&
                intakeOwner.current.isChatVisible &&
                Boolean(activeChatsStore.getSnapshot()[sessionId]) &&
                conversationOpenPhase(
                  activeChatsStore.getSnapshot()[sessionId]!,
                ) === 'writable',
            });
          },
        });
      },
    );
    return () => {
      closed = true;
      unregister?.();
    };
  }, [apiBase, sessionId, isChatVisible, intakePhase]);

  const handleRemoveAttachment = useCallback(
    (id: string) => {
      if (!sessionId) return;
      void removeAttachmentStage(id);
      const newAttachments = attachments.filter((a) => a.id !== id);
      updateChat(sessionId, {
        attachments: newAttachments,
        attachmentStages: attachmentStages.filter(
          (stage) => stage.clientAttachmentId !== id,
        ),
      });
    },
    [
      sessionId,
      attachments,
      attachmentStages,
      updateChat,
      removeAttachmentStage,
    ],
  );

  const handleClearAttachments = useCallback(() => {
    if (!sessionId) return;
    for (const stage of attachmentStages)
      void cancelAttachmentStage(stage.clientAttachmentId);
    updateChat(sessionId, { attachments: [], attachmentStages: [] });
  }, [sessionId, attachmentStages, updateChat, cancelAttachmentStage]);

  const handleModelSelect = useCallback(
    (model: SelectableModel) => {
      if (!sessionId) return;
      const agentModelId =
        typeof agentDefaultModel === 'string' ? agentDefaultModel : undefined;
      const currentModelStr = currentModel || agentModelId || '';
      const isProviderSwitch =
        activeChatState?.executionMode === EXECUTION_MODE.STATION &&
        !!model.providerId &&
        model.providerId !== activeChatState.providerId;
      const isAlreadyActive = currentModelStr === model.id && !isProviderSwitch;

      updateChat(sessionId, {
        requestedModel: model.id,
        requestedModelSource: 'session override',
        ...(isProviderSwitch
          ? {
              providerId: model.providerId,
              defaultProviderId:
                activeChatState.defaultProviderId ?? activeChatState.providerId,
              provider: model.providerType,
            }
          : {}),
        requestedProviderOptions: sanitizeRuntimeOptionsForModel(
          model,
          activeChatState?.providerOptions ?? {},
        ),
      });

      if (!isAlreadyActive) {
        addEphemeralMessage(sessionId, {
          role: 'system',
          content: `Model selected: **${model.providerName ? `${model.providerName} · ` : ''}${model.name}**`,
        });
      }
      closeModel();
    },
    [
      sessionId,
      currentModel,
      agentDefaultModel,
      activeChatState?.providerOptions,
      activeChatState?.executionMode,
      activeChatState?.providerId,
      activeChatState?.defaultProviderId,
      updateChat,
      addEphemeralMessage,
      closeModel,
    ],
  );

  const openModelForExecution = useCallback(() => {
    if (!sessionId) return;
    closeCommand();
    openModel();
  }, [sessionId, closeCommand, openModel]);

  const handleModelOpen = useCallback(() => {
    if (!sessionId) return;
    if (!canModelSelect) {
      showToast(
        modelSelectionReason ?? 'You can’t change the model for this chat.',
        'warning',
      );
      return;
    }
    closeCommand();
    openModel();
  }, [
    sessionId,
    canModelSelect,
    modelSelectionReason,
    showToast,
    closeCommand,
    openModel,
  ]);

  const handleModelRuntimeOptionChange = useCallback(
    (key: string, value: string | number | boolean | null | undefined) => {
      if (!sessionId) return;
      const current = activeChatsStore.getSnapshot()[sessionId];
      const providerOptions = updateModelRuntimeOption(
        current?.requestedProviderOptions ?? current?.providerOptions ?? {},
        key,
        value,
      );
      updateChat(sessionId, {
        requestedProviderOptions: providerOptions,
      });
    },
    [sessionId, updateChat],
  );

  const handleApprovalModeChange = useCallback(
    (mode: ApprovalMode) => {
      if (!sessionId) return;
      // #2436: a pick is a server-ordered command. It is queued until the
      // server has it; with a session to record it on, it is sent now, so
      // every device and every send path (#2418) sees it at once. Offline,
      // or before the chat has a session, it rides the next send instead.
      // Read from the store, not the render slice.
      const current = activeChatsStore.getSnapshot()[sessionId];
      const update = approvalPickUpdate(current, mode);
      if (!update) return;
      updateChat(sessionId, update);
      const notePickSet = () =>
        addEphemeralMessage(sessionId, {
          role: 'system',
          content: `Approval mode set to **${approvalModeLabel(mode)}**; it applies from the next turn.`,
        });
      const threadId = current?.orchestrationSessionStarted
        ? (current.currentSessionId ?? sessionId)
        : undefined;
      if (!threadId || connection?.routeKind === 'relay') {
        notePickSet();
        return;
      }
      // With a session the server decides now, so the note waits for it: a
      // refused or superseded pick must not first read as set.
      void setOrchestrationApprovalMode({
        threadId,
        approvalMode: mode,
        // Compare-and-set: the decision this chat had folded when the user
        // picked. A newer one it has not seen stands instead (#2436).
        basedOnSequence: current?.approvalPostureSequence ?? null,
        requestScope: connection?.requestScope,
        apiBase,
      })
        .then((result) => {
          const latest = activeChatsStore.getSnapshot()[sessionId];
          if (!latest) return;
          updateChat(sessionId, approvalPickReceived(latest, mode, result));
          if (result.recorded) notePickSet();
          else {
            addEphemeralMessage(sessionId, {
              role: 'system',
              content: supersededPickNote(result.approvalMode),
            });
          }
        })
        .catch((error: unknown) => {
          if (isFullAccessRefusal(error)) {
            // Refused, not failed: resending it could only be refused again.
            const latest = activeChatsStore.getSnapshot()[sessionId];
            if (latest?.queuedApprovalMode === mode)
              updateChat(sessionId, { queuedApprovalMode: undefined });
            addEphemeralMessage(sessionId, {
              role: 'system',
              content: FULL_ACCESS_REFUSAL_SUMMARY,
              fullAccessRefusal: fullAccessRefusalNotice(
                error,
                'pick-not-applied',
              ),
            });
            return;
          }
          // Otherwise still queued: the next send carries it, and the server
          // records it on receipt.
          notePickSet();
        });
    },
    [apiBase, connection, sessionId, updateChat, addEphemeralMessage],
  );

  const handleAcpSessionModeChange = useCallback(
    (modeId: string) => {
      if (!sessionId) return;
      const current = activeChatsStore.getSnapshot()[sessionId];
      const requested = current?.requestedProviderOptions;
      if ((requested?.mode ?? current?.currentModeId) === modeId) return;
      updateChat(sessionId, {
        requestedProviderOptions: updateModelRuntimeOption(
          requested ?? current?.providerOptions ?? {},
          'mode',
          modeId,
        ),
      });
    },
    [sessionId, updateChat],
  );

  const handleModelReset = useCallback(() => {
    if (!sessionId) return;
    const defaultModel =
      typeof agentDefaultModel === 'string' ? agentDefaultModel : undefined;
    const defaultModelOption = availableModels.find(
      (model) =>
        model.id === defaultModel &&
        (!activeChatState?.defaultProviderId ||
          model.providerId === activeChatState.defaultProviderId),
    );
    const defaultProviderId = activeChatState?.defaultProviderId;
    updateChat(sessionId, {
      // `null` is a deliberate request to omit overrides on the next send;
      // `undefined` would mean no picker request and fall back to the last
      // runtime-reported model/options at the send seam.
      requestedModel: null,
      requestedModelSource: defaultModelSource ?? 'agent default',
      requestedProviderOptions: undefined,
      ...(defaultProviderId
        ? {
            providerId: defaultProviderId,
            provider:
              defaultModelOption?.providerType ?? activeChatState?.provider,
          }
        : {}),
    });
    // Resetting is choosing the default: forget the remembered choice so
    // the next New Chat opens on the default too, not the one the user
    // just walked away from. Two exceptions:
    // - Station-engine sessions never touch this memory (same live-state
    //   gate as the select path).
    // - When the session's default IS the remembered choice
    //   (defaultModelSource 'last chosen'), the reset re-affirms that
    //   memory rather than renouncing it — clearing here would contradict
    //   the "Model reset to last chosen" message shown below.
    if (
      currentAgent &&
      activeChatState?.executionMode !== EXECUTION_MODE.STATION &&
      !isProviderManagedAgent(currentAgent) &&
      defaultModelSource !== 'last chosen'
    ) {
      try {
        clearLastChosenModel(buildLastChosenModelBindingKey(currentAgent));
      } catch {
        // Best-effort memory — never block the reset.
      }
    }
    // Says what clearing the override DOES, not what the default happens to
    // be. Clearing sends no override, so the engine keeps whatever model it
    // retained — which is frequently not `defaultModel`. The old wording
    // announced "Model reset to agent default <X>" while the session kept
    // running <Y>, printing the falsehood into the transcript (archive#3149).
    addEphemeralMessage(sessionId, {
      role: 'system',
      content:
        'Model override cleared. This session keeps the model the engine already has; the next new chat starts on the default.',
    });
    closeModel();
  }, [
    addEphemeralMessage,
    activeChatState?.defaultProviderId,
    activeChatState?.provider,
    activeChatState?.executionMode,
    agentDefaultModel,
    availableModels,
    currentAgent,
    defaultModelSource,
    sessionId,
    updateChat,
    closeModel,
  ]);

  const handleCommandSelect = useCallback(
    async (command: SlashCommand) => {
      if (!sessionId || !agentSlug) return;
      await sendMessageAction(
        sessionId,
        agentSlug,
        conversationId,
        command.cmd,
        undefined,
        undefined,
        undefined,
        { connection },
      );
      textareaRef.current?.focus();
    },
    [sessionId, agentSlug, conversationId, sendMessageAction, connection],
  );

  const handleHistoryUp = useCallback(() => {
    if (!sessionId) return;
    navigateHistoryUp(sessionId);
  }, [sessionId, navigateHistoryUp]);

  const handleHistoryDown = useCallback(() => {
    if (!sessionId) return;
    navigateHistoryDown(sessionId);
  }, [sessionId, navigateHistoryDown]);

  const handleRestorePortableDraft = useCallback(
    (
      text: string,
      restoredAttachments: FileAttachment[],
      restoredQuotes: readonly DraftQuote[] = [],
    ) => {
      if (!sessionId) return;
      chatDraftsStore.clear(sessionId);
      for (const quote of restoredQuotes)
        chatDraftsStore.addQuote(sessionId, quote);
      const cleanValue = sanitizeChatInput(text);
      updateChat(sessionId, {
        input: cleanValue,
        attachments: restoredAttachments,
        attachmentStages: [],
      });
      pendingDraftRef.current = { sessionId, text: cleanValue };
      flushDraft();
      textareaRef.current?.focus();
    },
    [sessionId, updateChat, flushDraft],
  );

  // Memoized: this object is passed whole as the `chatInput` prop to the
  // memoized ChatDockContentArea — returning a fresh literal every render
  // would defeat that memo on every unrelated re-render (e.g. the resize
  // drag's per-frame renders). Every handler here is already a stable
  // `useCallback`, so the object only changes identity when one of the
  // actual state values below changes.
  return useMemo(
    () => ({
      // Refs
      textareaRef,
      // State
      quotes,
      quotedDraftText,
      removeQuote,
      input,
      attachments,
      attachmentError,
      attachmentStages,
      sendBlockedReason,
      attachmentNotice,
      attachUnavailableReason,
      removalUnblocksSend,
      lockedReason,
      currentModel,
      canModelSelect,
      modelSelectionReason,
      modelsStale,
      modelQuery,
      commandQuery,
      slashCommands:
        connection && connection.routeKind !== 'host' ? [] : slashCommands,
      // Handlers
      handleInputChange,
      writeDraft,
      releaseDraft,
      handleSend,
      prepareOutgoingText,
      sendComposedMessage,
      handleCancel,
      handleClearInput,
      handleAddAttachments,
      selectAttachmentFiles,
      replaceAttachmentFile,
      setAttachmentError,
      retryAttachmentStage,
      cancelAttachmentStage,
      handleRemoveAttachment,
      handleClearAttachments,
      handleModelSelect,
      handleModelReset,
      handleModelRuntimeOptionChange,
      handleApprovalModeChange,
      handleAcpSessionModeChange,
      handleModelOpen,
      openModelForExecution,
      handleModelClose: closeModel,
      handleCommandSelect,
      handleCommandClose: closeCommand,
      handleHistoryUp,
      handleHistoryDown,
      handleRestorePortableDraft,
      updateFromInput,
      closeAll,
    }),
    [
      connection,
      input,
      quotes,
      quotedDraftText,
      removeQuote,
      attachments,
      attachmentError,
      attachmentStages,
      sendBlockedReason,
      attachmentNotice,
      attachUnavailableReason,
      removalUnblocksSend,
      lockedReason,
      currentModel,
      canModelSelect,
      modelSelectionReason,
      modelsStale,
      modelQuery,
      commandQuery,
      slashCommands,
      handleInputChange,
      writeDraft,
      releaseDraft,
      handleSend,
      prepareOutgoingText,
      sendComposedMessage,
      handleCancel,
      handleClearInput,
      handleAddAttachments,
      selectAttachmentFiles,
      replaceAttachmentFile,
      setAttachmentError,
      retryAttachmentStage,
      cancelAttachmentStage,
      handleRemoveAttachment,
      handleClearAttachments,
      handleModelSelect,
      handleModelReset,
      handleModelRuntimeOptionChange,
      handleApprovalModeChange,
      handleAcpSessionModeChange,
      handleModelOpen,
      openModelForExecution,
      closeModel,
      handleCommandSelect,
      closeCommand,
      handleHistoryUp,
      handleHistoryDown,
      handleRestorePortableDraft,
      updateFromInput,
      closeAll,
    ],
  );
}
