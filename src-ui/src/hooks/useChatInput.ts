import {
  ENGINE_CAPABILITY_MATRICES,
  resolveEngineCapabilityMatrix,
} from '@kontourai/station-contracts/engine-capability-matrix';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { EXECUTION_MODE } from '@kontourai/station-contracts/tool';
import { modelLabelParts } from '@kontourai/station-shared/model-label';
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
import { idleAfterFirstView } from '../app-shell/after-home-paint';
import type { AskParent } from '../components/chat-dock/ChildChatNavigationContext';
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
import { reloadStation } from '../lib/reload-station';
import {
  loadSendPart,
  preloadSendParts,
  SendPartMissingError,
} from '../lib/send-parts';
import { resolveTurnModel } from '../lib/turnModel';
import { useConstrainedNetwork } from '../platform/networkCost';
import { isUsageCommand, usageSlashCommand } from '../slashCommands/usage';
import type { FileAttachment } from '../types';
import type { DraftQuote } from '../utils/answer-quotes';
import type { ApprovalMode } from '../utils/approvalMode';
import { approvalModeLabel, approvalPickUpdate } from '../utils/approvalMode';
import type { SavedCitation } from '../utils/citation-model';
import { conversationAwaitsFirstTurn } from '../utils/conversationFirstTurn';
import {
  type BindingStatus,
  type EffectiveModelSource,
  resolveBindingStatus,
} from '../utils/execution';
import {
  modelIdentityLabel,
  modelOptionLabel,
  type SelectableModel,
  sanitizeRuntimeOptionsForModel,
  updateModelRuntimeOption,
} from '../utils/modelCapabilities';
import { StationUiError } from '../utils/StationUiError';
import { sanitizeChatInput } from '../utils/sanitizeChatInput';
import {
  describeFailedAction,
  describeStationFailure,
} from '../utils/stationFailure';
import {
  draftWithOutgoing,
  hasOutgoingText,
  takeText,
} from './composer-outgoing';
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
  | 'droppedModel'
  | 'agentConnectionId'
  | 'providerOptions'
  | 'executionMode'
  | 'provider'
  | 'providerId'
  | 'defaultProviderId'
  | 'orchestrationProvider'
  | 'commandNotice'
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
    droppedModel: state.droppedModel,
    agentConnectionId: state.agentConnectionId,
    providerOptions: state.providerOptions,
    executionMode: state.executionMode,
    provider: state.provider,
    providerId: state.providerId,
    defaultProviderId: state.defaultProviderId,
    orchestrationProvider: state.orchestrationProvider,
    commandNotice: state.commandNotice,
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
  /** The last read of the list failed or covers only part of it. */
  modelsUnchecked?: boolean;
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
  chatDetailsCommands?: {
    canStartFresh: boolean;
    /** `refused` keeps the typed command; the caller said why. */
    run: (command: string) => 'handled' | 'refused' | false;
  };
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
  showSendFailureToast?: boolean;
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

function droppedModelNotice(
  dropped: string,
  current: string | undefined,
  models: readonly SelectableModel[],
) {
  // A model absent from the picker can still be running in this chat.
  if (dropped === current) return;
  const before = modelIdentityLabel(dropped, models);
  const after = current
    ? modelIdentityLabel(current, models)
    : 'the default model';
  // A short and full spelling of the same model (Opus 5, Claude Opus 5)
  // is not a switch. Keep the full names when the providers differ.
  if (current && modelLabelParts(before).rest === modelLabelParts(after).rest) {
    // Several connections can offer the same id. Don't guess which one ran.
    const provider = (id: string) => {
      const matches = models.filter((model) => model.id === id);
      if (matches.length !== 1) return;
      const model = matches[0];
      return (
        model.catalogRoute?.providerId ?? model.providerName ?? model.providerId
      );
    };
    const from = provider(dropped);
    const to = provider(current);
    if (from && to && from !== to)
      return `${before} is no longer offered by ${from}. Using ${after} from ${to}.`;
    return;
  }
  return `${before} is no longer offered. Using ${after}.`;
}

export function useChatInput({
  apiBase,
  sessionId,
  agentSlug,
  conversationId,
  orchestrationSession,
  availableModels,
  modelsStale = false,
  modelsUnchecked = false,
  bindingStatus,
  runtimeConnection,
  agentDefaultModel,
  defaultModelSource,
  onSessionMigrate,
  onAuthError,
  onOpenNewChat,
  chatDetailsCommands,
  isChatVisible = true,
  showSendFailureToast = true,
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
      setDraft(sid, draftWithOutgoing(sid, ''));
    },
    [setDraft],
  );

  const resolvedBindingStatus = useMemo(
    () =>
      bindingStatus ??
      resolveBindingStatus({ agent: currentAgent, chatState: activeChatState }),
    [bindingStatus, currentAgent, activeChatState],
  );

  // Slash commands
  const { commands: slashCommands } = useSlashCommands(
    agentSlug,
    activeChatState,
    bindingStatus,
    availableModels,
    commandQuery !== null,
    chatDetailsCommands,
  );
  const handleSlashCommand = useSlashCommandHandler();

  const slashCommandHandler = useCallback(
    async (sid: string, command: string) => {
      const local = chatDetailsCommands?.run(command.trim().toLowerCase());
      if (local === 'refused') {
        closeAll();
        return true;
      }
      if (local === 'handled') {
        updateChat(sid, { input: '' });
        closeAll();
        dropSavedDraftText(sid);
        return true;
      }
      if (
        connection &&
        connection.routeKind !== 'host' &&
        !isUsageCommand(command)
      )
        return false;
      const result = await handleSlashCommand(sid, command, {
        onInputCleared,
        availableModels,
        bindingStatus: resolvedBindingStatus,
        autocomplete: {
          openModel,
          openNewChat: onOpenNewChat,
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
      chatDetailsCommands,
      updateChat,
      dropSavedDraftText,
      connection,
      openModel,
      onOpenNewChat,
      closeCommand,
      closeAll,
      onInputCleared,
      availableModels,
      resolvedBindingStatus,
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
      if (showSendFailureToast && !noticeHasVisibleSurface) {
        showToast(
          describeFailedAction(
            'Message not sent.',
            describeStationFailure(error),
          ),
          { tone: 'error' },
        );
      }
    },
    slashCommandHandler,
  );

  // Input value
  const input = activeChatState?.input || '';
  /** Only while the box still holds the line it answers. */
  const commandNotice =
    activeChatState?.commandNotice?.line === input.trim()
      ? activeChatState.commandNotice
      : undefined;
  const textFromBefore = useSyncExternalStore(chatDraftsStore.subscribe, () =>
    chatDraftsStore.hasTextFromBefore(sessionId ?? ''),
  );
  const textHasNoRoom = useSyncExternalStore(chatDraftsStore.subscribe, () =>
    chatDraftsStore.hasNoRoom(sessionId ?? ''),
  );
  const quotes = useSyncExternalStore(chatDraftsStore.subscribe, () =>
    chatDraftsStore.getQuotes(sessionId ?? ''),
  );
  // The draft as it would send, for the length check. Composition loads with
  // the first quote rather than at startup; until then the plain text
  // stands in.
  const needsComposition = quotes.length > 0 || input.includes('@[q:');
  const [composedDraft, setComposedDraft] = useState<{
    input: string;
    quotes: readonly DraftQuote[];
    text: string;
  } | null>(null);
  useEffect(() => {
    if (!needsComposition) return;
    let live = true;
    void loadSendPart.quotes().then(
      ({ composeQuotedReply }) => {
        if (!live) return;
        let text = input;
        try {
          text = composeQuotedReply(input, quotes);
        } catch {
          // A damaged anchor: the send refuses it with the reason.
        }
        setComposedDraft({ input, quotes, text });
      },
      () => {
        // The plain text stands in, and the send says what is missing.
      },
    );
    return () => {
      live = false;
    };
  }, [input, quotes, needsComposition]);
  const quotedDraftText =
    needsComposition &&
    composedDraft?.input === input &&
    composedDraft.quotes === quotes
      ? composedDraft.text
      : input;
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
  const chosenModel = activeChatState?.requestedModel;
  const modelNotice =
    chosenModel == null && activeChatState?.droppedModel
      ? droppedModelNotice(
          activeChatState.droppedModel,
          currentModel,
          availableModels,
        )
      : modelsUnchecked &&
          chosenModel &&
          !availableModels.some((model) => model.id === chosenModel)
        ? 'Couldn’t check the model list. Your choice is kept.'
        : undefined;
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
  const stationModels =
    activeChatState?.executionMode === EXECUTION_MODE.STATION;
  const hasSelectableStationModel = availableModels.some(
    (model) => model.providerId && model.available !== false,
  );
  const engineModelSelection = resolveEngineCapabilityMatrix(
    activeChatState?.agentConnectionId,
    stationModels
      ? { engineId: 'station' }
      : (runtimeConnection ?? { type: activeChatState?.provider }),
  ).modelSelection;
  // ACP applies a model only at session start. OpenCode can switch its
  // native session model before the next prompt. The server honours a changed
  // model on the next send by starting a successor session with it
  // (`conversation-lineage.ts` `needsModelRestart`), which is free for a
  // conversation that never ran a turn — nothing to carry over — so only a
  // conversation with engine history keeps the picker closed.
  const continuationModelSelection = stationModels
    ? engineModelSelection
    : (ENGINE_CAPABILITY_MATRICES[activeChatState?.provider ?? '']
        ?.modelSelection ?? engineModelSelection);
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
      : // Chat workspace's reason (its Setup links to Providers); without the
        // preview the picker keeps main's words.
        chatDetailsCommands && stationModels && !hasSelectableStationModel
        ? 'No ready provider offers a model for this chat.'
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
    (stationModels
      ? hasSelectableStationModel
      : availableModels.length === 0 ||
        support.model_selection ||
        runtimeHasSessionOptions);

  const flushDraft = useCallback(() => {
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = null;
    const pending = pendingDraftRef.current;
    pendingDraftRef.current = null;
    if (pending)
      setDraft(
        pending.sessionId,
        draftWithOutgoing(pending.sessionId, pending.text),
      );
  }, [setDraft]);

  useEffect(() => {
    if (!sessionId) return;
    // A text on its way is in the saved draft only in case Station closes now.
    const restored = hasOutgoingText(sessionId) ? '' : getDraft(sessionId);
    // Only into an empty composer. What the composer already holds is the
    // newer text: its last words may not have been saved.
    if (restored && !activeChatsStore.getSnapshot()[sessionId]?.input) {
      updateChat(sessionId, { input: restored });
    }
    // The same dock can switch chats before the next autosave.
    return flushDraft;
  }, [sessionId, getDraft, updateChat, flushDraft]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushDraft();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () =>
      document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [flushDraft]);

  // Handlers
  const handleInputChange = useCallback(
    (value: string) => {
      if (!sessionId) return;
      const cleanValue = sanitizeChatInput(value);
      updateChat(sessionId, { input: cleanValue });
      pendingDraftRef.current = { sessionId, text: cleanValue };
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = setTimeout(flushDraft, 500);
    },
    [sessionId, updateChat, flushDraft],
  );

  /**
   * Cites a passage into the reply: its anchor goes at the composer's caret
   * (the end when the composer has none) and the citation is saved with the
   * draft. `focus` puts the caret after it, for typing on.
   */
  const insertCitation = useCallback(
    async (citation: SavedCitation, options: { focus?: boolean } = {}) => {
      if (!sessionId) return;
      const { insertCitationAnchor } = await import(
        '../components/chat/composer-mention-wire'
      );
      const current = activeChatsStore.getSnapshot()[sessionId]?.input ?? '';
      const textarea = textareaRef.current;
      const { value: next, caretAfter: end } = insertCitationAnchor(
        current,
        textarea
          ? { shown: textarea.value, caret: textarea.selectionEnd }
          : null,
        citation,
      );
      chatDraftsStore.addQuote(sessionId, citation);
      handleInputChange(next);
      flushDraft();
      if (options.focus && textarea) {
        requestAnimationFrame(() => {
          textarea.focus({ preventScroll: true });
          if (end !== null) textarea.setSelectionRange(end, end);
        });
      }
    },
    [sessionId, handleInputChange, flushDraft],
  );
  const updateCitation = useCallback(
    (citation: SavedCitation) => {
      if (sessionId) chatDraftsStore.updateCitation(sessionId, citation);
    },
    [sessionId],
  );

  // Before the first message, so that none has to fetch anything on its way.
  // Where data costs, only once somebody writes.
  const constrained = useConstrainedNetwork();
  const writing = input !== '';
  useEffect(() => {
    if (!constrained) return idleAfterFirstView(preloadSendParts);
    if (writing) preloadSendParts();
  }, [constrained, writing]);

  // Assigned below, once the attachment scheduler exists.
  const stageFilesRef = useRef<
    (files: readonly FileAttachment[], signal?: AbortSignal) => Promise<boolean>
  >(async () => false);

  /**
   * The text a send carries, from the composer draft (or `overrideText`):
   * mentions expanded, quotes composed in, the size limit and the quote's
   * Station checked. A refusal comes back as `{ refused }` with its reason,
   * for the caller to show where the person is looking; `null` means the
   * draft changed while mentions were being read. Every send path that
   * leaves this composer uses it, so none skips a check.
   */
  const composeOutgoingText = useCallback(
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
      // A file mention, conversation reference or pull request reference.
      if (/@\[[mrp]:/u.test(canonicalDraft)) {
        const { expandComposerMentions } = await loadSendPart.mentions();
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
      let composed = expanded.text ?? canonicalDraft;
      // Plain text needs nothing that would have to be loaded.
      if (submittedQuotes.length > 0 || composed.includes('@[q:')) {
        const { composeQuotedReply } = await loadSendPart.quotes();
        try {
          composed = composeQuotedReply(composed, submittedQuotes);
        } catch (cause) {
          return { refused: describeStationFailure(cause).body };
        }
      }
      const text = sanitizeChatInput(composed);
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

  const prepareOutgoingText = useCallback(
    async (
      overrideText?: string,
    ): Promise<
      PreparedOutgoingText | { refused: string; needsReload?: boolean } | null
    > => {
      try {
        return await composeOutgoingText(overrideText);
      } catch (error) {
        if (!(error instanceof SendPartMissingError)) throw error;
        return {
          refused: `Not sent. ${error.notice} Your words are still here.`,
          needsReload: error.needsReload,
        };
      }
    },
    [composeOutgoingText],
  );

  const handleSend = useCallback(
    async (
      overrideText?: string,
      overrideAttachments?: FileAttachment[],
      options?: {
        /**
         * Ambient, model-facing context (timezone, attached files, …) delivered
         * out-of-band (archive#685) — never spliced into the sent/persisted text.
         */
        ambientContext?: string;
        /** Hold this as a follow-up even when the engine can steer. */
        queueOnBusy?: boolean;
        requireSteer?: boolean;
        /** The host holds a queued follow-up's files (`followUpAttachments`). */
        queueFilesOnBusy?: boolean;
        /** Called once the send has settled: whether Station admitted it. */
        onSent?: (admitted: boolean, result: boolean | undefined) => void;
        /** What became of this send at the server: see `useSendMessage`. */
        onAdmission?: (
          status: 'accepted' | 'not-invoked' | 'indeterminate',
          error?: unknown,
        ) => void;
        onAccepted?: NonNullable<
          Parameters<typeof sendMessageAction>[7]
        >['onAccepted'];
        onStationRefusal?: (error: unknown) => void;
        onForegroundRequest?: NonNullable<
          Parameters<typeof sendMessageAction>[7]
        >['onForegroundRequest'];
        onPreparationRefusal?: (reason: string) => void;
        onPrepared?: (message: string, connection?: StationConnection) => void;
        startSignal?: AbortSignal;
      },
    ) => {
      if (!sessionId || !agentSlug) return;
      const submittedExperienceDraft = activeChatState?.skillExperienceDraft;
      const chatNow = () => activeChatsStore.getSnapshot()[sessionId];
      if (
        chatNow()?.attachmentStages?.some((stage) => stage.state !== 'complete')
      )
        return;
      // Enter takes the text and empties the box before anything is waited
      // for, so what is typed next is a message of its own. A command keeps its
      // line until it has run: one that cannot run is left to be corrected.
      const typed = overrideText === undefined ? (chatNow()?.input ?? '') : '';
      const taken =
        typed.trim() && !typed.trimStart().startsWith('/')
          ? takeText(sessionId, typed)
          : undefined;
      /** Saves what the box holds now, with any text still on its way. */
      const saveBox = () => {
        pendingDraftRef.current = null;
        if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
        const kept = draftWithOutgoing(sessionId, chatNow()?.input ?? '');
        if (kept || chatDraftsStore.getQuotes(sessionId).length)
          setDraft(sessionId, kept);
        else clearDraft(sessionId);
      };
      const giveBack = () => {
        if (!taken) return;
        updateChat(sessionId, {
          input: taken.giveBack(chatNow()?.input ?? ''),
        });
        saveBox();
      };
      const filesAtEnter = chatNow()?.attachments ?? [];
      if (taken) {
        updateChat(sessionId, { input: '' });
        saveBox();
        // Station takes one message at a time, so the next waits for its answer
        // to the one before: sent together, one was refused as already running.
        await taken.previousAnswered;
        if (!taken.isHeld()) {
          options?.onSent?.(false, false);
          return;
        }
      }
      const prepared = await prepareOutgoingText(taken?.text ?? overrideText);
      if (options?.startSignal?.aborted || !prepared) {
        giveBack();
        return;
      }
      if ('refused' in prepared) {
        giveBack();
        if (options?.onPreparationRefusal)
          options.onPreparationRefusal(prepared.refused);
        else if (prepared.needsReload !== undefined)
          addEphemeralMessage(sessionId, {
            role: 'system',
            endsWhen: 'next-send',
            sendFailure: true,
            content: prepared.refused,
            ...(prepared.needsReload
              ? {
                  action: {
                    label: 'Reload',
                    handler: reloadStation,
                  },
                }
              : {}),
          });
        else showToast(prepared.refused, { tone: 'error' });
        return;
      }
      const { text, draft: canonicalDraft, quotes: submittedQuotes } = prepared;
      // The files that were there at Enter, less any an earlier message took.
      let selectedAttachments =
        overrideAttachments ??
        (taken
          ? filesAtEnter.filter((file) =>
              chatNow()?.attachments?.some(({ id }) => id === file.id),
            )
          : attachments);
      if (
        !text.trim() &&
        selectedAttachments.length === 0 &&
        attachmentStages.length === 0
      )
        return;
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
        if (
          unstaged.length > 0 &&
          !(await stageFilesRef.current(unstaged, options?.startSignal))
        ) {
          if (options?.startSignal?.aborted) return;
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
              { tone: 'error' },
            );
          return;
        }
      }

      if (options?.startSignal?.aborted) {
        giveBack();
        return;
      }
      // History recalls words: quotes read inline, never as the model's block.
      if (text.trim())
        addToInputHistory(
          sessionId,
          (text.includes('<station_citations>')
            ? await loadSendPart.citations().then(
                ({ sentCitationsToPlainText }) =>
                  sentCitationsToPlainText(text),
                () => canonicalDraft,
              )
            : text
          ).trim(),
        );
      // The composer's text is saved before the send clears it: a debounced
      // keystroke still pending would otherwise exist only in memory until
      // the outbox row is written.
      if (!taken && overrideText === undefined && input) {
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
        if (taken) {
          taken.release();
          chatDraftsStore.consumeQuotes(sessionId, submittedQuotes);
          saveBox();
          return;
        }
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
      options?.onPrepared?.(text.trim(), connection);
      let left = false;
      const sending = sendMessageAction(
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
          onDurable: handOffDraft,
          ...(taken
            ? {
                takenText: {
                  left: () => {
                    left = true;
                  },
                  giveBack,
                },
              }
            : {}),
          ...(options?.onAdmission ? { onAdmission: options.onAdmission } : {}),
          ...(options?.onAccepted ? { onAccepted: options.onAccepted } : {}),
          ...(options?.onStationRefusal
            ? { onStationRefusal: options.onStationRefusal }
            : {}),
          ...(options?.onForegroundRequest
            ? { onForegroundRequest: options.onForegroundRequest }
            : {}),
        },
      );
      let sent: Awaited<typeof sending>;
      try {
        sent = await sending;
      } catch (error) {
        giveBack();
        throw error;
      }
      if (taken) {
        // It is somewhere else once it left (a refusal after that gives it back
        // itself) or waits in the chat's queue or the outbox. Anything else,
        // a send that ended without an answer included, was not sent.
        const after = chatNow();
        const elsewhere =
          left ||
          sent === true ||
          (sent !== false &&
            (after?.status === 'queued' ||
              after?.queuedMessages?.includes(text.trim())));
        if (!elsewhere) giveBack();
        else if (taken.isHeld()) handOffDraft();
        taken.answered();
        const result = typeof sent === 'boolean' ? sent : undefined;
        options?.onSent?.(result === true, result);
        return;
      }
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
      const sendResult = typeof sent === 'boolean' ? sent : undefined;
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
          options?.onSent?.(sendResult === true, sendResult);
          return;
        }
        pendingDraftRef.current = null;
        if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
        clearDraft(sessionId);
      }
      // Whether Station admitted the send: one kept in the outbox for its
      // delivery lookup, or refused, was not.
      options?.onSent?.(sendResult === true, sendResult);
    },
    [
      sessionId,
      mentionRequestScope,
      agentSlug,
      addEphemeralMessage,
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

  // A request from a child reader is a new, visible parent message.
  // Only a foreground receipt or the host queue confirms where it went.
  const askParent = useCallback<AskParent>(
    async (text) => {
      if (!sessionId || !agentSlug || connection?.isCurrent() === false)
        return { kind: 'failed', reason: 'Parent chat unavailable' };
      const result: { value: Awaited<ReturnType<AskParent>> } = {
        value: { kind: 'failed', reason: "Couldn't send to the parent chat." },
      };
      const key = randomCorrelationId();
      await sendMessageAction(
        sessionId,
        agentSlug,
        conversationId,
        text,
        [],
        undefined,
        key,
        {
          connection,
          preserveComposer: true,
          queueOnBusy: true,
          onQueued: () => {
            result.value = { kind: 'queued' };
          },
          onAccepted: (receipt) => {
            result.value = {
              kind: 'sent',
              messageId: 'turn-input:' + receipt.providerTurnId,
            };
          },
          onAdmission: (status, error) => {
            if (status === 'indeterminate')
              result.value = {
                kind: 'failed',
                reason:
                  "Couldn't confirm delivery. Check the parent before sending again.",
              };
            else if (error)
              result.value = {
                kind: 'failed',
                reason: describeStationFailure(error).body,
              };
          },
        },
      );
      return result.value;
    },
    [sessionId, agentSlug, conversationId, connection, sendMessageAction],
  );

  /**
   * Send words spoken in a call while the composer holds something. Like a
   * composed message, the composer is not part of it: its draft, quotes and
   * files are neither sent nor cleared, a refusal puts nothing back in it,
   * and nothing is sent while a turn is running.
   */
  const sendSpokenMessage = useCallback(
    async (
      spoken: string,
      options: {
        ambientContext?: string;
        onAccepted?: NonNullable<
          Parameters<typeof sendMessageAction>[7]
        >['onAccepted'];
        startSignal?: AbortSignal;
      } = {},
    ) => {
      if (!sessionId || !agentSlug || options.startSignal?.aborted)
        return false;
      const text = sanitizeChatInput(spoken).trim();
      if (!text || text.length > CHAT_INPUT_MAX_CHARS) return false;
      return sendMessageAction(
        sessionId,
        agentSlug,
        conversationId,
        text,
        [],
        options.ambientContext,
        undefined,
        {
          preserveComposer: true,
          connection,
          ...(options.onAccepted ? { onAccepted: options.onAccepted } : {}),
        },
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
      showToast('Restoring this conversation before Stop is available.', {
        tone: 'info',
      });
      return;
    }
    // Pass the tab's store key: useCancelMessage keys its activeChatsStore
    // snapshot by this id and resolves the receipted child session itself.
    // Passing currentSessionId here made that lookup miss whenever the child
    // id drifted from the tab id, so Stop silently answered not-running.
    const outcome = await cancelMessage(sessionId);
    if (outcome.kind === 'not-running') return;
    const content = describeStopTurnOutcome(
      outcome,
      activeChatsStore.getSnapshot()[sessionId]?.stoppingTurnId,
    );
    if (!content) return;
    addEphemeralMessage(sessionId, {
      role: 'system',
      endsWhen: 'next-send',
      content,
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
    (files: FileAttachment[], draftText?: string) => {
      if (!sessionId) return;
      const current = activeChatsStore.getSnapshot()[sessionId];
      if (!current)
        throw new StationUiError('The target chat closed before file intake.');
      const input =
        draftText === undefined
          ? undefined
          : [current.input, sanitizeChatInput(draftText)]
              .filter(Boolean)
              .join('\n\n');
      if (input !== undefined && input.length > CHAT_INPUT_MAX_CHARS)
        throw new StationUiError(
          'The capture description does not fit in this message.',
        );
      updateChat(sessionId, {
        attachments: [...(current.attachments ?? []), ...files],
        ...(input === undefined ? {} : { input }),
      });
      if (input !== undefined) {
        pendingDraftRef.current = { sessionId, text: input };
        flushDraft();
      }
    },
    [sessionId, updateChat, flushDraft],
  );

  // Only when nothing at all can be attached: the paperclip then explains
  // the engine's own answer on tap instead of sitting silently disabled.
  const attachUnavailableReason =
    !attachmentCapabilities.images && !attachmentCapabilities.files
      ? attachmentCapabilities.imageRefusal
      : undefined;
  const {
    error: attachmentError,
    refusedAttachments,
    dismissRefusedAttachment,
    selectFiles: selectAttachmentFiles,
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

  stageFilesRef.current = async (files, signal) => {
    if (!signal || !sessionId) return stageFiles(files);
    // Discard just this send’s chips if sharing ends before dispatch.
    const owned = new Set(files.map((file) => file.id));
    const discard = () => {
      for (const file of files) void removeAttachmentStage(file.id);
      const current = activeChatsStore.getSnapshot()[sessionId];
      if (!current) return;
      updateChat(sessionId, {
        attachments: current.attachments?.filter((file) => !owned.has(file.id)),
        attachmentStages: current.attachmentStages?.filter(
          (stage) => !owned.has(stage.clientAttachmentId),
        ),
      });
    };
    signal.addEventListener('abort', discard, { once: true });
    try {
      const staged = await stageFiles(files);
      if (signal.aborted) return false;
      const current = activeChatsStore.getSnapshot()[sessionId];
      if (
        !current ||
        current.input ||
        current.skillExperienceDraft ||
        current.pendingApprovals?.length ||
        isTurnInFlight(current) ||
        conversationOpenPhase(current) !== 'writable' ||
        chatDraftsStore.getQuotes(sessionId).length ||
        current.attachments?.some((file) => !owned.has(file.id)) ||
        current.attachmentStages?.some(
          (stage) => !owned.has(stage.clientAttachmentId),
        )
      ) {
        discard();
        throw new StationUiError(
          'Chat changed. Check the composer before trying again.',
        );
      }
      return staged;
    } finally {
      signal.removeEventListener('abort', discard);
    }
  };

  const intakeOwner = useRef({
    apiBase,
    sessionId,
    isChatVisible,
    attachmentCapabilities,
  });
  intakeOwner.current = {
    apiBase,
    sessionId,
    isChatVisible,
    attachmentCapabilities,
  };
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
      ({ registerChatFileReceiver }) => {
        if (closed) return;
        unregister = registerChatFileReceiver(
          apiBase,
          sessionId,
          intakeOwner,
          (files, operation) => intake.current(files, operation),
        );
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
    (model: SelectableModel, keepPickerOpen = false) => {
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
        droppedModel: undefined,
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
          endsWhen: 'next-send',
          content: `Model selected: **${model.providerName ? `${model.providerName} · ` : ''}${modelOptionLabel(model)}**`,
        });
      }
      if (!keepPickerOpen) closeModel();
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
        { tone: 'warning' },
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
      // Until the engine confirms a model reset, only new picks apply.
      // After confirmation, start from the new model's reported options.
      const options =
        current?.requestedProviderOptions ??
        (current?.requestedModel === null
          ? {}
          : (current?.providerOptions ?? {}));
      updateChat(sessionId, {
        requestedProviderOptions: updateModelRuntimeOption(options, key, value),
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
          endsWhen: 'next-send',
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
      // refused or superseded pick must not first read as set. The request
      // loads on use; if it cannot load, the pick stays queued for the send.
      void import('./approvalModePickRequest')
        .then(({ sendApprovalModePick }) =>
          sendApprovalModePick({
            mode,
            sessionId,
            threadId,
            basedOnSequence: current?.approvalPostureSequence ?? null,
            connection,
            apiBase,
            updateChat,
            addEphemeralMessage,
            notePickSet,
          }),
        )
        .catch(notePickSet);
    },
    [apiBase, connection, sessionId, updateChat, addEphemeralMessage],
  );

  const handleAcpSessionModeChange = useCallback(
    async (modeId: string) => {
      if (!sessionId) return;
      const current = activeChatsStore.getSnapshot()[sessionId];
      if (!current || connection?.isCurrent() === false) return;
      if (!current.orchestrationSessionStarted) {
        return 'Send a message to start the session before changing engine mode.';
      }
      if (current.currentModeId === modeId) return;
      const threadId = current.currentSessionId ?? sessionId;
      const scope = connection?.requestScope;
      try {
        // Loaded on use: the dock loads this hook at Home's first paint.
        const { setSessionEngineMode } = await import(
          '@kontourai/station-sdk/client/session-engine-mode'
        );
        const result = await setSessionEngineMode(apiBase, threadId, modeId, {
          requestScope: scope,
        });
        const latest = activeChatsStore.getSnapshot()[sessionId];
        if (
          !latest ||
          (latest.currentSessionId ?? sessionId) !== threadId ||
          connection?.isCurrent() === false
        )
          return;
        if (result.state === 'applied') {
          updateChat(sessionId, {
            currentModeId: result.modeId,
            providerOptions: updateModelRuntimeOption(
              latest.providerOptions ?? {},
              'mode',
              result.modeId,
            ),
            ...(latest.requestedProviderOptions
              ? {
                  requestedProviderOptions: updateModelRuntimeOption(
                    latest.requestedProviderOptions,
                    'mode',
                    undefined,
                  ),
                }
              : {}),
          });
          return;
        }
        if (result.state === 'unsupported')
          return 'Update Station to change engine mode here.';
        if (result.state === 'refused')
          return result.reason === 'busy'
            ? 'Wait for the current turn to finish before changing engine mode.'
            : 'This session can’t use the selected engine mode.';
        return 'The engine hasn’t confirmed the mode change.';
      } catch {
        const latest = activeChatsStore.getSnapshot()[sessionId];
        if (
          latest &&
          (latest.currentSessionId ?? sessionId) === threadId &&
          connection?.isCurrent() !== false
        )
          return 'The engine hasn’t confirmed the mode change.';
      }
    },
    [sessionId, connection, apiBase, updateChat],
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
      droppedModel: undefined,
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
      endsWhen: 'next-send',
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
      canSendLiveImages: isChatVisible && attachmentCapabilities.images,
      quotes,
      quotedDraftText,
      removeQuote,
      insertCitation,
      updateCitation,
      input,
      attachments,
      attachmentError,
      refusedAttachments,
      dismissRefusedAttachment,
      attachmentStages,
      sendBlockedReason,
      attachmentNotice,
      textFromBefore,
      textHasNoRoom,
      attachUnavailableReason,
      removalUnblocksSend,
      currentModel,
      canModelSelect,
      modelSelectionReason,
      modelsStale,
      commandNotice,
      modelNotice,
      modelQuery,
      commandQuery,
      slashCommands:
        connection && connection.routeKind !== 'host'
          ? [usageSlashCommand]
          : slashCommands,
      // Handlers
      handleInputChange,
      handleSend,
      prepareOutgoingText,
      askParent,
      sendComposedMessage,
      sendSpokenMessage,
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
      isChatVisible,
      attachmentCapabilities.images,
      input,
      quotes,
      quotedDraftText,
      removeQuote,
      insertCitation,
      updateCitation,
      attachments,
      attachmentError,
      refusedAttachments,
      dismissRefusedAttachment,
      attachmentStages,
      sendBlockedReason,
      attachmentNotice,
      textFromBefore,
      textHasNoRoom,
      attachUnavailableReason,
      removalUnblocksSend,
      currentModel,
      canModelSelect,
      modelSelectionReason,
      modelsStale,
      commandNotice,
      modelNotice,
      modelQuery,
      commandQuery,
      slashCommands,
      handleInputChange,
      handleSend,
      prepareOutgoingText,
      askParent,
      sendComposedMessage,
      sendSpokenMessage,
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
