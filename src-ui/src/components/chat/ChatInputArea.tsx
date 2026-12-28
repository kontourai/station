import type { ChatSendMode } from '@kontourai/station-contracts/account-preferences';
import {
  type EngineId,
  isDetectedEngineApp,
  parseEngineId,
} from '@kontourai/station-contracts/agent-identity';
import type {
  AcpApprovalControl,
  ToolPolicyDelivery,
} from '@kontourai/station-contracts/engine-capability-matrix';
import type { ProjectChatApprovalDefault } from '@kontourai/station-contracts/project-chat-defaults';
import type { EngineApprovalReviewer } from '@kontourai/station-contracts/provider';
import {
  EXECUTION_MODE,
  type ExecutionMode,
} from '@kontourai/station-contracts/tool';
import type { STTState as VoiceState } from '@kontourai/station-sdk';
import { CHAT_INPUT_MAX_CHARS } from '@shared/chat-input-limits';
import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { setShortcutContext } from '../../contexts/KeyboardShortcutsContext';
import type { AgentModelEntry } from '../../hooks/useAgentModelCatalog';
import {
  AGENT_MODEL_LABEL,
  useAgentModelLabel,
} from '../../hooks/useAgentModelLabel';
import { useApprovalModeControl } from '../../hooks/useApprovalModeControl';
import { hasUploadsInFlight } from '../../hooks/useComposerAttachments';
import { useDockSlotDevice, useIsMobile } from '../../hooks/useIsMobile';
import { useMobileVisualViewport } from '../../hooks/useMobileVisualViewport';
import type { SlashCommand } from '../../hooks/useSlashCommands';
import { DEFAULT_CHAT_SEND_MODE } from '../../lib/account-preference-values';
import {
  commandQueryAt,
  mentionQueryAt,
  pullRequestQueryAt,
} from '../../lib/composerTrigger';
import { scaledPx } from '../../lib/font-preferences';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { modelChoiceKey } from '../../settings/modelPickerSelection';
import type {
  ComposerAttachmentStageSnapshot,
  FileAttachment,
} from '../../types';
import type { AdvertisedAcpMode } from '../../utils/acpSessionMode';
import { type DraftQuote, isCitation } from '../../utils/answer-quotes';
import {
  type ApprovalMode,
  approvalModeKnobSupported,
  nonAcpApprovalEngine,
  type SessionApprovalOverride,
} from '../../utils/approvalMode';
import { filesFromDataTransfer } from '../../utils/attachment-file-transfer';
import type { RefusedAttachment } from '../../utils/chatAttachments';
import type { SavedCitation } from '../../utils/citations';
import {
  type EffectiveModelSource,
  modelResetSourceLabel,
  modelSourceLabel,
} from '../../utils/execution';
import {
  type ModelProviderOption,
  modelOptionLabel,
  type SelectableModel,
  shortModelLabel,
} from '../../utils/modelCapabilities';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import type {
  AutocompleteKey,
  AutocompleteKeyboardController,
} from '../AutocompleteSelector';
import { AgentModelChip } from '../agent-model/AgentModelChip';
import type { AgentModelChoice } from '../agent-model/AgentModelPicker';
import { PickerApprovals } from '../agent-model/PickerApprovals';
import { WhileAway } from '../attention/station-away';
import { Button } from '../Button';
import {
  ComposerAutopilotStatus,
  type ComposerAutopilotSummary,
} from '../ComposerChoiceSummary';
import {
  ComposerActionsMenu,
  type ComposerActionsMenuProps,
} from '../chat-dock/ComposerActionsMenu';
import type { StartComposerVoice } from '../chat-start/StartComposer';
import { PENDING_START_DRAFT_REASON } from '../chat-start/startChatSelection';
import { ConversationManagedPolicyProvider } from '../conversation/ConversationConnectionContext';
import { ConversationStopControl } from '../conversation/ConversationStopControl';
import { AgentIcon } from '../icons/AgentIcon';
import { sameEngineMark } from '../icons/BrandIcon';
import {
  CloseGlyph,
  SendGlyph,
  SendModeGlyph,
  SparkleGlyph,
  TrashGlyph,
} from '../icons/Glyph';
import { Keycap } from '../Keycap';
import { ResponsiveDialogSurface } from '../ResponsiveDialogSurface';
import { VoiceOrb } from '../voice/VoiceOrb';
import { ComposerVoice } from '../voice/voiceCallEntry';
import type { ChildReplyRun } from './ChildWorkInstructionPanel';
import { ComposerIconAction } from './ComposerIconAction';
import { ComposerMessageField } from './ComposerMessageField';
import {
  appendComposerSessionReference,
  composerDisplayValue,
  composerMentionWireLength,
  insertComposerMention,
  insertComposerPullRequestReference,
  insertComposerSessionReference,
  isCitationAnchorToken,
  parseComposerTokens,
  reconcileComposerDisplay,
  sessionReferenceBlockReason,
} from './composer-mentions';
import {
  CONVERSATION_REFERENCE_DRAG_TYPE,
  draggedConversationReference,
  endConversationReferenceDrag,
} from './conversationReferenceDrag';
import type {
  PullRequestReferenceChoice,
  PullRequestReferenceTarget,
} from './PullRequestReferenceMenu';
import {
  UnconfirmedDiscardConfirm,
  useUnconfirmedDiscardDisclosure,
} from './UnconfirmedDiscardConfirm';
import './chat.css';
import '../control-surfaces.css';
import { TEXT_HAS_NO_ROOM } from '../../utils/storage-is-full';
import { SkeletonBlock, SkeletonList } from '../state';
import { AttachedNotice } from '../state/AttachedNotice';

const AgentModelPicker = React.lazy(() =>
  import('../agent-model/AgentModelPicker').then((module) => ({
    default: module.AgentModelPicker,
  })),
);

const PortableDraftsMenu = React.lazy(() =>
  import('./PortableDraftsMenu').then((module) => ({
    default: module.PortableDraftsMenu,
  })),
);

const AcpSessionModeFields = React.lazy(() =>
  import('../badges/AcpSessionModeSheet').then((module) => ({
    default: module.AcpSessionModeFields,
  })),
);

const MentionAutocomplete = React.lazy(() =>
  import('./MentionAutocomplete').then((module) => ({
    default: module.MentionAutocomplete,
  })),
);
const PullRequestReferenceMenu = React.lazy(() =>
  import('./PullRequestReferenceMenu').then((module) => ({
    default: module.PullRequestReferenceMenu,
  })),
);
const PullRequestLinkOffer = React.lazy(() =>
  import('./PullRequestLinkOffer').then((module) => ({
    default: module.PullRequestLinkOffer,
  })),
);
const ComposerAttachmentStrip = React.lazy(() =>
  import('./ComposerAttachmentStrip').then((module) => ({
    default: module.ComposerAttachmentStrip,
  })),
);
const FileAttachmentInput = React.lazy(() =>
  import('./FileAttachmentInput').then((module) => ({
    default: module.FileAttachmentInput,
  })),
);
const SlashCommandSelector = React.lazy(() =>
  import('./SlashCommandSelector').then((module) => ({
    default: module.SlashCommandSelector,
  })),
);
const ModelSelectorAutocomplete = React.lazy(() =>
  import('../ModelSelector').then((module) => ({
    default: module.ModelSelectorAutocomplete,
  })),
);
const CitationEditor = React.lazy(() =>
  import('./CitationEditor').then((module) => ({
    default: module.CitationEditor,
  })),
);
const ComposerMentionChips = React.lazy(() =>
  import('./ComposerMentionChips').then((module) => ({
    default: module.ComposerMentionChips,
  })),
);

function isPortableDraftShortcut(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
}): boolean {
  return event.key === 's' && (event.metaKey || event.ctrlKey);
}

interface ChatInputAreaProps {
  activity?: React.ReactNode;
  layoutReservationRef?: React.RefObject<(() => void) | null>;
  /**
   * The context-window meter for the chat on screen, shown beside the model
   * picker it measures. It moved here from the dock header, which is for the
   * chat's identity and the dock's own controls.
   */
  contextMeter?: React.ReactNode;
  /**
   * This chat's autopilot control, a compact chip beside the context meter.
   * It shows whether autopilot is on and opens its own small menu, so the
   * state no longer takes a strip and a full-width button above the composer.
   */
  autopilot?: React.ReactNode;
  // Session info
  /**
   * The active chat session's stable identity (thread id) — used only to
   * key the approval-mode chip so its local confirm state resets on a
   * session switch instead of leaking onto the newly active session
   * (archive#727 3). Not otherwise read by this component.
   */
  sessionId?: string;
  activeConversationId?: string;
  // Input state
  hasQuotedContext?: boolean;
  draftText?: string;
  editingQueue?: boolean;
  queueEditSaving?: boolean;
  queueEditTargetRef?: (node: HTMLDivElement | null) => void;
  quoteContext?: readonly DraftQuote[];
  /**
   * The citation editor: which citation's editor is open (by anchor id),
   * whether comments are offered (Citations preview), and its actions.
   */
  citationEditor?: {
    openId: string | null;
    comments: boolean;
    onOpen: (citationId: string) => void;
    onClose: () => void;
    onSave: (citation: SavedCitation) => void;
  };
  input: string;
  workingDirectory?: string | null;
  /**
   * The Project `workingDirectory` belongs to (#2412: file lookups name
   * their Project, and the server refuses a folder outside it). Without one,
   * `@` file mentions are not offered.
   */
  mentionProjectSlug?: string | null;
  mentionRequestScope?: {
    apiBase: string;
    authorityKey: string;
    isCurrent: () => boolean;
  };
  mentionAuthority?: string | null;
  /**
   * The conversation a `#` pull request menu lists for, in the Project
   * `mentionProjectSlug` names. Present only when the Pull request references
   * preview is on for this Station; absent, `#` is text.
   */
  pullRequestConversationId?: string;
  attachments: FileAttachment[];
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onEnabledChange?: (element: HTMLTextAreaElement | null) => void;
  // Status
  disabled: boolean;
  /** A busy continuation may accept a draft while sends remain blocked. */
  allowDraftWhileDisabled?: boolean;
  /**
   * A turn is outstanding — see `isTurnInFlight` (active-chats-state.ts) for
   * the derivation. Renamed from `hasAbortController` in the fix:
   * the old name WAS the defect, because holding a browser abort controller
   * stopped being true seconds into a turn that ran for minutes.
   */
  turnInFlight: boolean;
  stopInActivity?: boolean;
  /**
   * Whether the running turn offers an explicit steer. A follow-up queues
   * by default, including when the engine can steer.
   */
  busyFollowUp?: 'steer' | 'queue';
  busySteeringKind?: 'native' | 'safe-stop';
  /**
   * The host queues a follow-up together with its files
   * (`followUpAttachments`), so a draft with files can be queued mid-turn.
   */
  busyQueueTakesFiles?: boolean;
  busySteeringUnavailableReason?: string;
  busySteeringDiagnostic?: string;
  /** Hold the draft as a follow-up instead of steering the open turn. */
  onQueueFollowUp?: () => Promise<void>;
  queueToolbarRef?: (element: HTMLDivElement | null) => void;
  followUpPresentation?: {
    effect?: string;
    showEffect?: boolean;
  };
  /**
   * a Stop request is in flight. The control stays visible (the
   * turn is still the thing on screen) but is disabled and labelled with what
   * is actually happening, so a second press cannot dispatch a second cancel.
   */
  stopPending?: boolean;
  modelSupportsAttachments: boolean;
  fileAttachmentsSupported?: boolean;
  /**
   * Why images can't be attached here (archive#3344) — the engine's own
   * `imageInput` reason or the selected model's. Shown at paste time so the
   * refusal names something actionable instead of a generic line.
   */
  modelProviderLabel?: string;
  executionEngineLabel?: string;
  executionEngineId?: string;
  /**
   * The engine this chat's Agent is configured for now, when it differs from
   * the engine `executionEngineLabel` names for the live Session.
   */
  agentEngineMove?: {
    to: string;
    /** The Session's engine binding has ended, so the next turn starts on `to`. */
    nextTurn: boolean;
  };
  // Display
  fontSize: number;
  dockHeight: number;
  // Model selector
  currentModel?: string;
  currentModelSource?: EffectiveModelSource;
  canModelSelect: boolean;
  modelSelectionReason?: string;
  modelsStale?: boolean;
  modelsLoading?: boolean;
  agentDefaultModel?: string;
  defaultModelSource?: EffectiveModelSource;
  availableModels: SelectableModel[];
  pickerModels?: SelectableModel[];
  modelProviders?: ModelProviderOption[];
  currentProviderId?: string;
  currentExecutionAgentId?: string;
  modelQuery: string | null;
  agentConnectionId?: string;
  modelRuntimeOptions?: Record<string, unknown>;
  // Approval mode (archive#727) — External-agent sessions only
  executionMode?: ExecutionMode;
  approvalModeIsNewSession?: boolean;
  approvalModeAgentDefault?: unknown;
  /** A new chat's Project approval layer (`ProjectChatApprovalDefault`). */
  approvalModeProjectDefault?: ProjectChatApprovalDefault;
  /** The new chat's Project layer could not be read (or is still loading). */
  approvalModeProjectDefaultUnavailable?: boolean;
  /** This Station's `AppConfig.defaultApprovalMode` (#2144 slice 6). */
  approvalModeStationDefault?: unknown;
  toolPolicyDelivery?: ToolPolicyDelivery;
  lastAppliedApprovalMode?: unknown;
  reportedApprovalReviewer?: EngineApprovalReviewer;
  /**
   * The session approval override: the pending pick, else the confirmed one
   * (`sessionApprovalOverride`, #2334). Not read from `modelRuntimeOptions`,
   * which holds model controls only.
   */
  approvalModeOverride?: SessionApprovalOverride;
  acpSessionModes?: AdvertisedAcpMode[];
  acpCurrentModeId?: string;
  acpRequestedModeId?: string;
  /**
   * #3290: an ACP session's approval control, from its connection
   * (`acpApprovalControl`). `engineId` is the engine identity the approval
   * surfaces read (`acpApprovalFor`), `null` when the engine decides.
   * Absent for every other engine, which uses `agentConnectionId`.
   */
  acpApproval?: {
    control: AcpApprovalControl;
    engineId: string | null;
    engineName?: string;
  };
  // Slash commands
  commandQuery: string | null;
  slashCommands: SlashCommand[];
  // Handlers
  onInputChange: (value: string) => void;
  onSend: (intent?: 'steer', suggestedText?: string) => Promise<void>;
  promptSuggestion?: { text: string; dismiss: () => void };
  onCancel: () => void;
  onClearInput: () => void;
  selectAttachmentFiles?: (files: File[]) => Promise<void>;
  attachmentError?: string | null;
  refusedAttachments?: RefusedAttachment[];
  onDismissRefusedAttachment?: (id: string) => void;
  /** Non-blocking attach-time note (e.g. image support not yet confirmed). */
  attachmentNotice?: string;
  /** The browser has no room for the text: a reload would lose it. */
  textHasNoRoom?: boolean;
  /**
   * The send is blocked only by its attachments: the validation line offers to
   * remove them, so the fix is reachable where the reason is shown (the
   * transcript's error card can be out of view in a short dock).
   */
  removalUnblocksSend?: boolean;
  /** Why nothing can be attached; tapping the paperclip reports it. */
  attachUnavailableReason?: string;
  /**
   * Shows why nothing was attached when the paperclip is tapped without an
   * attachment path.
   */
  onAttachUnavailable: (reason: string) => void;
  attachmentStages?: ComposerAttachmentStageSnapshot[];
  sendBlockedReason?: string;
  /**
   * The host already sends this draft once its uploads finish (a new chat's
   * first message), so Send waits with it instead of sending a second time.
   */
  sendQueuedForUploads?: boolean | 'start';
  /**
   * The latest send-failure notice, one line. Shown in the composer only when
   * a dock too short for the transcript steps it aside (the notice lives there).
   */
  sendFailureNotice?: string;
  /** A quiet line above the draft about what the next send also does. */
  composerNotice?: string;
  stagedAgentNotice?: {
    label: string;
    onUndo?: () => void;
    onCheck?: () => void;
    checkLabel?: string;
  };
  /**
   * A send queued to retry by itself, with its Discard. The controls row shows
   * the button only when the dock is too short to show the transcript that
   * holds the same notice (`data-composer-priority`). It takes no height of its
   * own there (the row is already a touch row), so the draft keeps its floor;
   * the notice's words are its description. A queued send is not a failure, so
   * this is not the send-failure line.
   */
  queuedRetryNotice?: {
    text: string;
    onDiscard: () => void;
    /** Ask first with the shared unconfirmed-message discard. */
    confirm?: boolean;
  };
  onRetryAttachmentStage?: (id: string) => void | Promise<void>;
  onCancelAttachmentStage?: (id: string) => void | Promise<void>;
  onReplaceAttachmentFile?: (id: string, files: File[]) => void | Promise<void>;
  onRemoveAttachment: (id: string) => void;
  onClearAttachments: () => void;
  modelAgentSlug?: string;
  modelAgents?: () => readonly AgentModelEntry[];
  defaultModelAgentSlug?: string;
  renderModelConfirmation?: (
    choice: AgentModelChoice | undefined,
    actions: { cancel: () => void; close: () => void },
  ) => React.ReactNode;
  newChatDefaultModel?: string;
  onModelSelect: (model: SelectableModel, keepPickerOpen?: boolean) => void;
  onModelReset: () => void;
  /**
   * Why the model/engine reset is refused right now. Set, the picker's reset
   * is disabled with it shown, and the composer's reset chip stays in place
   * disabled with it as its description.
   */
  modelResetDisabledReason?: string;
  /**
   * False when this conversation cannot take the reset at all (the server's
   * open resolution denies changes). The composer then offers no reset chip.
   * Defaults to true.
   */
  modelResetOffered?: boolean;
  onModelClose: () => void;
  /** Omit for a fixed reply target. A known identity remains visible. */
  onModelOpen?: () => void;
  onModelRuntimeOptionChange: (
    key: string,
    value: string | number | boolean | null | undefined,
  ) => void;
  onApprovalModeChange: (mode: ApprovalMode) => void;
  acpModeDisabledReason?: string;
  onAcpSessionModeChange?: (
    modeId: string,
  ) => void | string | Promise<void | string>;
  onCommandSelect: (command: SlashCommand) => Promise<void>;
  onCommandClose: () => void;
  onHistoryUp: () => void;
  onHistoryDown: () => void;
  onRestorePortableDraft?: (
    text: string,
    attachments: FileAttachment[],
    quotes?: readonly DraftQuote[],
  ) => void;
  /**
   * The draft changed; `commandQuery` is the command the caret is in
   * (`commandQueryAt`), which the composer reads with its trigger detector.
   */
  updateFromInput: (value: string, commandQuery: string | null) => void;
  closeAll: () => void;
  // Voice mode (optional — omit to hide the mic button)
  voiceCall?: React.ReactNode;
  voiceState?: VoiceState;
  voiceSupported?: boolean;
  voiceUnsupportedReason?: string;
  voiceError?: string;
  onVoiceStart?: () => void;
  onVoiceStop?: () => void;
  /** Discards a recording without adding its words. */
  onVoiceCancel?: () => void;
  /**
   * Delegate / Commands / Files / Task-context grouped into one "+" menu
   * (docs/design/chat-composer.md §3.2). Omitted when the active session has
   * no project (those actions are project-scoped) — the composer then shows
   * just attach + mic + model + Send.
   */
  secondaryActions?: ComposerActionsMenuProps;
  /**
   * The menu is withheld only until the chat's open read answers: its slot is
   * held so the controls beside it do not move when it arrives.
   */
  secondaryActionsPending?: boolean;
  /** The visible, context-preserving Agent handoff entry point. */
  agentLabel?: string;
  agentIcon?: React.ReactNode;
  agentIconEngine?: EngineId;
  /**
   * How the Agent is reached ("via model-proxy (home-server)"), when it is
   * not direct. Kept apart from the name so a narrow composer drops it first
   * (#3050); the accessible name always carries it.
   */
  agentRoute?: string;
  onOpenAgentHandoff?: () => void;
  agentHandoffTriggerRef?: React.RefObject<HTMLButtonElement | null>;
  agentHandoffDisabled?: boolean;
  agentHandoffDisabledReason?: string;
  workspaceRefused?: boolean;
  /**
   * The server refused this caller a send here: the disabled composer shows
   * no "Write a message" placeholder (its `sendBlockedReason` says why).
   */
  sendRefused?: boolean;
  /** A record may continue into a new owned chat instead of replying here. */
  submitAction?: {
    label: string;
    placeholder: string;
    /** It can be written, not sent. The host says why. */
    locked?: boolean;
    /** The Station is away: words stand in the button's room. */
    away?: boolean;
  };
  /**
   * The conversation's open read is still in flight: Send is disabled and
   * the placeholder names the wait. With `allowDraftWhileDisabled` the draft
   * stays editable, so a slow open does not cost the user their typing. It
   * occupies no new space, so the transcript above keeps its height.
   */
  loadingConversation?: boolean;
  onStartNewChat?: (
    initialMessage?: string,
    attachments?: FileAttachment[],
  ) => void | Promise<void>;
}

/**
 * The least transcript height that floats the status row over the
 * transcript's end. The end keeps room for the row (chat.css), and below this
 * that room would cost a short dock's last message its header line.
 */
const STATUS_FLOAT_MIN_TRANSCRIPT_PX = 240;
const RETRY_ACTION_MIN_TRANSCRIPT_CONTENT_PX = 44;

/**
 * What keeps the status row in the composer however much room there is: text
 * with no surface of its own (chat.css names the same).
 */
const STATUS_ROW_STAYS =
  '.chat-input__next-turn-notice, .chat-input__composer-notice, .agent-schedule-notes, .chat-check-backs';

/**
 * The status row floats over the transcript's end (`data-status-floats` on
 * the dock body) only when that end is directly above the composer: a
 * transcript with rows, nothing that takes room between it and the composer
 * (a notice card, the pending list, a banner), and room to spare. Anywhere
 * else the row keeps its line in the composer, so the pill never covers a
 * card or its controls.
 *
 * The end keeps the row's room (`data-status-room`) wherever the row could
 * float, including while what it holds keeps it in the composer: a notice
 * arriving there must not move the rows of a reader away from the end (a
 * phone moved them by the room's height).
 *
 * A phone composer's box reaches up over a floating row so its clip holds the
 * row (control-surfaces.css). It reaches only while the row shows something
 * (`data-status-reach` on the composer): an appearance that paints the
 * composer drew the empty room as a band above every idle draft. Returns
 * whether the reach changed: the composer's reserved height counts it, so
 * the caller reserves again.
 */
function placeStatusRow(body: HTMLElement, composer: HTMLElement) {
  // A conversation still opening (the empty transcript's busy status, which
  // the transcript replaces in place) decides as its transcript will: the
  // room is then already kept when the rows arrive, instead of arriving a
  // frame after them and lifting every row by its height.
  const transcript = body.querySelector<HTMLElement>(
    ':scope > .chat-messages:is([data-surface="transcript"], .chat-messages--empty[aria-busy="true"])',
  );
  let floats =
    transcript !== null &&
    !body.hasAttribute('data-composer-priority') &&
    !body.hasAttribute('data-laptop');
  for (
    let node = transcript?.nextElementSibling;
    floats && node && node !== composer;
    node = node.nextElementSibling
  ) {
    const style = getComputedStyle(node);
    if (
      style.display !== 'none' &&
      style.position !== 'absolute' &&
      style.position !== 'fixed' &&
      node.getBoundingClientRect().height > 0
    )
      floats = false;
  }
  const row = composer.querySelector<HTMLElement>(':scope > .chat-input__meta');
  if (floats && transcript) {
    // Measured the same way floating or not, so the decision cannot flip
    // itself: a row in the composer's flow would be the transcript's if it
    // floated.
    const rowInFlow =
      row && getComputedStyle(row).position !== 'absolute'
        ? row.getBoundingClientRect().height
        : 0;
    // A busy placeholder above the transcript (the chat record still being
    // read) hands its height to the transcript as it leaves. Counted now, the
    // decision is the same before and after, so the room does not arrive with
    // the answer and lift every row by its height (a phone reopening a chat).
    let yielding = 0;
    for (
      let node = transcript.previousElementSibling;
      node;
      node = node.previousElementSibling
    )
      if (node.matches('[aria-busy="true"]'))
        yielding += node.getBoundingClientRect().height;
    floats =
      transcript.clientHeight + rowInFlow + yielding >=
      STATUS_FLOAT_MIN_TRANSCRIPT_PX;
  }
  const room = floats;
  // A row that stays in the composer does not float, and the turn rail's
  // steps (keyed to `data-status-floats`) come down with it.
  if (
    transcript?.hasAttribute('data-question-visible') ||
    row?.querySelector(STATUS_ROW_STAYS)
  )
    floats = false;
  if (room !== body.hasAttribute('data-status-room'))
    body.toggleAttribute('data-status-room', room);
  if (floats !== body.hasAttribute('data-status-floats'))
    body.toggleAttribute('data-status-floats', floats);
  // Read after the attribute: a floating row is out of flow, so its height
  // is its content's whether or not the composer reaches over it.
  const reach =
    floats && row !== null && row.getBoundingClientRect().height > 0;
  if (reach === composer.hasAttribute('data-status-reach')) return false;
  composer.toggleAttribute('data-status-reach', reach);
  return true;
}

const draftMeasurementMirrors = new WeakSet<Node>();
const draftRowSizes = new WeakMap<
  HTMLTextAreaElement,
  {
    metrics: string;
    height: number;
  }
>();

/**
 * Everything about the draft's box and text that decides where its lines
 * wrap and how tall they stand. The mirror below copies these from the
 * draft's computed style, because no stylesheet reaches inside its shadow
 * root.
 */
const DRAFT_TEXT_METRICS = [
  'box-sizing',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border-top-style',
  'border-right-style',
  'border-bottom-style',
  'border-left-style',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'overflow-x',
  'overflow-y',
  'scrollbar-gutter',
  'scrollbar-width',
  'font-family',
  'font-size',
  'font-size-adjust',
  'font-style',
  'font-weight',
  'font-stretch',
  'font-kerning',
  'font-optical-sizing',
  'font-feature-settings',
  'font-variation-settings',
  'font-variant-caps',
  'font-variant-ligatures',
  'font-variant-numeric',
  'font-variant-east-asian',
  'font-variant-alternates',
  'font-variant-position',
  'font-synthesis',
  'line-height',
  'letter-spacing',
  'word-spacing',
  'text-transform',
  'text-indent',
  'text-rendering',
  'tab-size',
  'white-space',
  'white-space-collapse',
  'text-wrap-mode',
  'text-wrap-style',
  'overflow-wrap',
  'word-break',
  'line-break',
  'hyphens',
  'direction',
  'unicode-bidi',
  'writing-mode',
  'text-orientation',
] as const;

/**
 * The draft's measuring twin: a textarea of the same width and text metrics,
 * kept beside the draft for the draft's lifetime and given each new value.
 *
 * It lives in a closed shadow root and stays put. Inserting and removing a
 * fresh clone on every key (what this did first) is a DOM insertion and a
 * removal per key, and in this app every insertion schedules a `:has()`
 * invalidation on each affected ancestor up to the root, two document-wide
 * style passes per keystroke. Setting a textarea's value is not an insertion.
 * The shadow root keeps the twin out of document selectors, so no stylesheet
 * or `.chat-input textarea` query ever finds a second draft.
 */
interface DraftMirror {
  mirror: HTMLTextAreaElement;
  metrics: string;
}
const draftMirrors = new WeakMap<Element, DraftMirror>();

function draftMirror(textarea: HTMLTextAreaElement): DraftMirror | null {
  const parent = textarea.parentElement;
  if (!parent) return null;
  const existing = draftMirrors.get(parent);
  if (existing?.mirror.isConnected) return existing;
  const host = textarea.ownerDocument.createElement('span');
  draftMeasurementMirrors.add(host);
  host.setAttribute('aria-hidden', 'true');
  // The fieldset is positioned and has no padding. The twin takes its full
  // width, as the draft does, so it can join the draft's first layout instead
  // of forcing an earlier one to read the draft's pixel width.
  Object.assign(host.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    width: '100%',
    height: '0',
    overflow: 'hidden',
    visibility: 'hidden',
    pointerEvents: 'none',
    // The twin's own layout and paint stay inside this box: a new value
    // invalidates nothing around it and never paints.
    contain: 'strict',
  });
  const mirror = textarea.ownerDocument.createElement('textarea');
  mirror.tabIndex = -1;
  // Nothing reads the twin's words, so the browser need not check them.
  mirror.spellcheck = false;
  mirror.autocomplete = 'off';
  Object.assign(mirror.style, {
    display: 'block',
    margin: '0',
    width: '100%',
    height: 'auto',
    minHeight: '0',
    maxHeight: 'none',
    resize: 'none',
  });
  host.attachShadow({ mode: 'closed' }).append(mirror);
  parent.appendChild(host);
  const created = { mirror, metrics: '' };
  draftMirrors.set(parent, created);
  return created;
}

/**
 * Stops React rewriting the draft's text node on every keystroke.
 *
 * For a controlled textarea React also sets `defaultValue` to each new value,
 * and a textarea's default value is its text content: every key removed the
 * draft's text node and inserted a new one. In this app any insertion or
 * removal schedules a `:has()` invalidation on each affected ancestor up to
 * the root, so each key paid for a document-wide style pass. Nothing reads
 * the draft's default value (it is in no form to reset), so report the live
 * value as the default: React then finds them equal and leaves the node be.
 */
function keepDraftTextNode(textarea: HTMLTextAreaElement): () => void {
  const native = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'defaultValue',
  );
  const setNative = native?.set;
  if (!setNative) return () => {};
  // The draft it mounted with is still its text content, and would stay so
  // after a send cleared the value. Empty it once, keeping the value (and
  // with it the caret, at the end, as mounting left it).
  if (textarea.textContent) {
    const { value } = textarea;
    setNative.call(textarea, '');
    textarea.value = value;
  }
  Object.defineProperty(textarea, 'defaultValue', {
    configurable: true,
    get: () => textarea.value,
    set: (value: string) => setNative.call(textarea, value),
  });
  return () => {
    Reflect.deleteProperty(textarea, 'defaultValue');
  };
}

/**
 * The textarea's auto-height, clamped to the viewport, and the draft's floor:
 * two lines (or its whole content, when shorter). In a short dock the draft
 * may shrink to the floor and scroll, never below it.
 *
 * "Its whole content" is measured at one row: an empty textarea is two rows
 * tall by default, and a floor taken from that would reserve two lines for a
 * draft nobody has typed, at the transcript's expense.
 */
function sizeDraft(
  textarea: HTMLTextAreaElement,
  availableHeight: number,
  resting: boolean,
): number | null {
  // Measure out of flow: collapsing the live draft lets the browser clamp
  // the pinned transcript while the composer is temporarily shorter (#3661).
  const twin = draftMirror(textarea);
  if (!twin) return null;
  const { mirror } = twin;
  // Computed style is live. Read all of it before writing the twin so the
  // reads cost one style pass on every key, not one per property.
  const style = getComputedStyle(textarea);
  const textMetrics = DRAFT_TEXT_METRICS.map((name) =>
    style.getPropertyValue(name),
  );
  const fontSize = Number.parseFloat(style.fontSize) || 16;
  const line = Number.parseFloat(style.lineHeight) || fontSize * 1.2;
  const chrome =
    (Number.parseFloat(style.paddingTop) || 0) +
    (Number.parseFloat(style.paddingBottom) || 0) +
    (Number.parseFloat(style.borderTopWidth) || 0) +
    (Number.parseFloat(style.borderBottomWidth) || 0);
  const signature = textMetrics.join('|');
  if (twin.metrics !== signature) {
    twin.metrics = signature;
    DRAFT_TEXT_METRICS.forEach((name, index) =>
      mirror.style.setProperty(name, textMetrics[index] ?? ''),
    );
  }
  // The twin takes no placeholder: an empty draft is one line tall whatever
  // its placeholder says. A placeholder that wraps counts toward
  // `scrollHeight`, and gave a phone's empty field a second line, or one the
  // resting field cut through.
  mirror.value = textarea.value;
  // Only the intrinsic two-row minimum is independent of the draft and
  // wrapping width. Measure text at one row on every key, including deletes
  // and IME edits, without a second layout to rediscover the same minimum.
  const known = draftRowSizes.get(textarea);
  const metrics = [
    style.fontFamily,
    style.fontSize,
    style.lineHeight,
    style.fontWeight,
    style.paddingTop,
    style.paddingBottom,
    textarea.rows,
  ].join('|');
  const minimum = known?.metrics === metrics ? known.height : 0;
  mirror.rows = known && minimum ? 1 : textarea.rows;
  const measured = mirror.scrollHeight;
  const draftHeight = measured && Math.max(minimum, measured);
  let contentHeight = measured;
  if (!minimum && measured) {
    const height = mirror.clientHeight;
    if (height) draftRowSizes.set(textarea, { metrics, height });
    if (measured <= height) {
      mirror.rows = 1;
      contentHeight = mirror.scrollHeight;
    }
  }
  // Not laid out (the composer mounted hidden, e.g. behind a phone's inbox):
  // a measurement of 0 would pin the draft at zero height until the next
  // keystroke. Leave it alone and let the caller measure again once shown.
  if (draftHeight === 0) return null;
  const maxHeight = resting
    ? Math.ceil(line + chrome)
    : Math.min(160, Math.max(88, availableHeight * 0.3));
  const height = Math.min(draftHeight, maxHeight);
  textarea.style.height = `${height}px`;
  textarea.style.overflowY =
    !resting && draftHeight > maxHeight ? 'auto' : 'hidden';
  const floor = Math.min(height, contentHeight, Math.ceil(2 * line + chrome));
  textarea.style.minHeight = `${floor}px`;
  return floor;
}

/**
 * A phone's draft rests at one line while the reader is away from the end of
 * the transcript beside it (`data-reader-away`, which ChatMessageList sets,
 * calling `layoutReservationRef` when it changes).
 */
function draftIsResting(root: HTMLElement, textarea: HTMLTextAreaElement) {
  return (
    root.hasAttribute('data-rest-while-reading') &&
    document.activeElement !== textarea &&
    root.parentElement?.querySelector(
      ':scope > .chat-messages[data-reader-away]',
    ) != null
  );
}

export type ChildImageControls = Pick<
  ChatInputAreaProps,
  | 'fileAttachmentsSupported'
  | 'sessionId'
  | 'attachments'
  | 'attachmentStages'
  | 'selectAttachmentFiles'
  | 'modelSupportsAttachments'
  | 'attachmentError'
  | 'refusedAttachments'
  | 'onDismissRefusedAttachment'
  | 'onRetryAttachmentStage'
  | 'onCancelAttachmentStage'
  | 'onReplaceAttachmentFile'
  | 'onRemoveAttachment'
  | 'onClearAttachments'
  | 'sendBlockedReason'
  | 'removalUnblocksSend'
>;

type ChildReplyProps = Pick<
  ChatInputAreaProps,
  | 'input'
  | 'textareaRef'
  | 'disabled'
  | 'onInputChange'
  | 'onSend'
  | 'onClearInput'
  | 'fontSize'
  | 'dockHeight'
  | 'voiceState'
  | 'voiceSupported'
  | 'voiceUnsupportedReason'
  | 'voiceError'
  | 'onVoiceStart'
  | 'onVoiceStop'
  | 'onVoiceCancel'
  | 'turnInFlight'
  | 'allowDraftWhileDisabled'
  | 'onRestorePortableDraft'
  | 'agentLabel'
  | 'currentModel'
  | 'executionEngineId'
  | 'agentIcon'
  | 'agentIconEngine'
> &
  Partial<ChildImageControls> & { childReply: true };

type ComposerProps =
  | (ChatInputAreaProps & { childReply?: false })
  | (ChildReplyProps &
      Partial<
        Record<Exclude<keyof ChatInputAreaProps, keyof ChildReplyProps>, never>
      >);

export function ChatInputArea(props: ChildReplyProps): React.ReactElement;
export function ChatInputArea(props: ChatInputAreaProps): React.ReactElement;
export function ChatInputArea(props: ComposerProps): React.ReactElement {
  // The managed approval ceiling matters only where approvals are shown; a
  // composer without them reads no policy (from a peer, say).
  return approvalModeShown(props as ApprovalModeInputs) ? (
    <ConversationManagedPolicyProvider>
      <ChatInputAreaContent {...props} />
    </ConversationManagedPolicyProvider>
  ) : (
    <ChatInputAreaContent {...props} />
  );
}

type ApprovalModeInputs = Pick<
  ChatInputAreaProps,
  'executionMode' | 'acpApproval' | 'agentConnectionId'
> & { childReply?: unknown };

/** Whether this composer offers an approval mode at all. */
function approvalModeShown({
  childReply,
  executionMode,
  acpApproval,
  agentConnectionId,
}: ApprovalModeInputs): boolean {
  const engineId = acpApproval
    ? acpApproval.engineId
    : nonAcpApprovalEngine(agentConnectionId);
  return (
    !childReply &&
    executionMode === EXECUTION_MODE.EXTERNAL &&
    acpApproval?.control !== 'engine' &&
    approvalModeKnobSupported(engineId, acpApproval?.control)
  );
}

function ChatInputAreaContent({
  childReply,
  activity,
  layoutReservationRef,
  contextMeter,
  autopilot,
  sessionId,
  activeConversationId,
  input,
  workingDirectory,
  mentionProjectSlug,
  mentionRequestScope,
  mentionAuthority,
  pullRequestConversationId,
  hasQuotedContext = false,
  draftText,
  editingQueue = false,
  queueEditSaving = false,
  queueEditTargetRef,
  quoteContext,
  citationEditor,
  attachments = [],
  textareaRef,
  onEnabledChange,
  disabled,
  allowDraftWhileDisabled = false,
  turnInFlight,
  stopInActivity = false,
  busySteeringKind = 'native',
  busyQueueTakesFiles = false,
  busySteeringUnavailableReason,
  busySteeringDiagnostic,
  busyFollowUp = 'queue',
  onQueueFollowUp,
  followUpPresentation,
  queueToolbarRef,
  stopPending = false,
  modelSupportsAttachments = false,
  fileAttachmentsSupported = modelSupportsAttachments,
  modelProviderLabel,
  executionEngineLabel,
  executionEngineId,
  agentEngineMove,
  fontSize,
  dockHeight,
  currentModel,
  currentModelSource,
  canModelSelect,
  modelSelectionReason,
  modelsStale = false,
  modelsLoading = false,
  agentDefaultModel,
  defaultModelSource,
  availableModels = [],
  pickerModels,
  currentProviderId,
  currentExecutionAgentId,
  modelQuery = null,
  agentConnectionId,
  modelRuntimeOptions,
  executionMode,
  approvalModeIsNewSession,
  approvalModeAgentDefault,
  approvalModeProjectDefault,
  approvalModeProjectDefaultUnavailable,
  approvalModeStationDefault,
  toolPolicyDelivery,
  lastAppliedApprovalMode,
  reportedApprovalReviewer,
  approvalModeOverride,
  acpSessionModes = [],
  acpApproval,
  acpCurrentModeId,
  acpRequestedModeId,
  commandQuery = null,
  slashCommands = [],
  onInputChange,
  onSend,
  promptSuggestion,
  onCancel,
  onClearInput,
  selectAttachmentFiles,
  attachmentError = null,
  refusedAttachments,
  onDismissRefusedAttachment,
  attachmentNotice,
  textHasNoRoom = false,
  sendFailureNotice,
  composerNotice,
  stagedAgentNotice,
  queuedRetryNotice,
  attachUnavailableReason,
  onAttachUnavailable,
  removalUnblocksSend: removalUnblocksSendProp = false,
  attachmentStages = [],
  sendBlockedReason: sendBlockedReasonProp,
  sendQueuedForUploads = false,
  onRetryAttachmentStage,
  onCancelAttachmentStage,
  onReplaceAttachmentFile,
  onRemoveAttachment,
  onClearAttachments,
  modelAgentSlug,
  modelAgents,
  defaultModelAgentSlug,
  renderModelConfirmation,
  newChatDefaultModel,
  onModelSelect,
  onModelReset,
  modelResetDisabledReason,
  modelResetOffered = true,
  onModelClose,
  onModelOpen,
  onModelRuntimeOptionChange,
  onApprovalModeChange,
  acpModeDisabledReason,
  onAcpSessionModeChange,
  onCommandSelect,
  onCommandClose,
  onHistoryUp,
  onHistoryDown,
  onRestorePortableDraft,
  updateFromInput,
  closeAll,
  voiceCall,
  voiceState,
  voiceSupported,
  voiceUnsupportedReason,
  voiceError,
  onVoiceStart,
  onVoiceStop,
  onVoiceCancel,
  secondaryActions,
  secondaryActionsPending = false,
  agentLabel,
  agentIcon,
  agentIconEngine,
  agentRoute,
  workspaceRefused = false,
  sendRefused = false,
  submitAction,
  loadingConversation = false,
  onStartNewChat,
}: ComposerProps) {
  const textareaDisabled = disabled && !allowDraftWhileDisabled;
  useEffect(() => {
    onEnabledChange?.(textareaDisabled ? null : textareaRef.current);
    return () => onEnabledChange?.(null);
  }, [textareaDisabled, textareaRef, onEnabledChange]);
  const isMobile = useIsMobile();
  const chatWorkspace = useChatWorkspacePreview().enabled;
  const phoneCompact = isMobile && !childReply && !editingQueue;
  const [autopilotSummary, setAutopilotSummary] =
    useState<ComposerAutopilotSummary | null>(null);
  const attachPickerOpen = useRef<(() => void) | null>(null);
  const phoneActionsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const modelReturnDraft = useRef<HTMLTextAreaElement | null>(null);
  const [pendingModel, setPendingModel] = useState<AgentModelChoice>();
  const [requestedEngineMode, setRequestedEngineMode] = useState<{
    sessionId?: string;
    mode: string;
  }>();
  const [engineModeError, setEngineModeError] = useState<string>();
  const modelSession = useRef(sessionId);
  modelSession.current = sessionId;
  const pendingMode =
    requestedEngineMode?.sessionId === sessionId
      ? requestedEngineMode?.mode
      : undefined;
  const [initialModelFocus, setInitialModelFocus] = useState<
    'search' | 'approvals'
  >('search');
  const closeModel = () => {
    setPendingModel(undefined);
    setEngineModeError(undefined);
    setInitialModelFocus('search');
    modelReturnDraft.current = null;
    onModelClose?.();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: The picker state belongs to the active session.
  useEffect(() => {
    setPendingModel(undefined);
    setEngineModeError(undefined);
    setInitialModelFocus('search');
    modelReturnDraft.current = null;
  }, [sessionId]);
  const currentAgentSlug = modelAgentSlug ?? agentLabel ?? '';
  const selectModel = (choice: AgentModelChoice, keepOpen: boolean) => {
    if (
      choice.agentSlug !== currentAgentSlug ||
      choice.model.executionAgentId !== currentExecutionAgentId
    ) {
      setPendingModel(choice);
      if (input.startsWith('/model ')) onModelOpen?.();
      return;
    }
    setPendingModel(undefined);
    onModelSelect?.(choice.model, keepOpen);
    if (!keepOpen) closeModel();
  };
  const hasSendableDraft = Boolean(
    input.trim() || hasQuotedContext || attachments.length,
  );
  const compactSendMode =
    turnInFlight &&
    onQueueFollowUp &&
    followUpPresentation &&
    !submitAction &&
    !workspaceRefused;
  const showSendMode =
    turnInFlight && onQueueFollowUp && (hasSendableDraft || compactSendMode);
  const phoneWhisperMode =
    phoneCompact &&
    Boolean(showSendMode) &&
    hasSendableDraft &&
    Boolean(onQueueFollowUp);
  const phoneWhisperStop =
    phoneCompact &&
    Boolean(turnInFlight) &&
    hasSendableDraft &&
    Boolean(onCancel) &&
    !stopInActivity;
  const startPending = sendQueuedForUploads === 'start';
  // The phone bar's `+` always holds Attach and the draft actions. While a
  // chat opens or resolves, the conversation withholds its own actions
  // (handoff, delegation); `+` then offers only the message ones instead of
  // falling back to separate Attach and overflow buttons, which reflowed
  // the bar on every send.
  const phoneAttachInMenu =
    phoneCompact && !startPending && (!childReply || modelSupportsAttachments);
  const attachDisabled =
    disabled ||
    startPending ||
    (!modelSupportsAttachments && !fileAttachmentsSupported);
  const attachUnavailable =
    disabled || startPending ? undefined : attachUnavailableReason;
  // #3290: while Station governs OpenCode (it reports running a Station
  // mode), only build and plan are offered: the server refuses the user's own
  // agents then. On OpenCode's own settings the full list stays.
  const modeChoices =
    acpApproval?.control === 'station' &&
    lastAppliedApprovalMode &&
    lastAppliedApprovalMode !== 'connection-default'
      ? acpSessionModes.filter((mode) => /^(build|plan)$/.test(mode.id))
      : acpSessionModes;
  // #3290: an ACP session's approval identity comes from its connection's
  // command, never the connection id.
  const approvalEngineId = acpApproval
    ? acpApproval.engineId
    : nonAcpApprovalEngine(agentConnectionId);
  const showApprovalMode = approvalModeShown({
    childReply,
    executionMode,
    acpApproval,
    agentConnectionId,
  });
  // Steering takes text only (`steerTurn` carries an input string). A host
  // with `followUpAttachments` queues a draft's files with it; on any other
  // the mid-turn queue holds text only, so a draft with files cannot join a
  // running turn. The paperclip stays usable — the next message can be
  // prepared now — and this says why it waits, with the way out.
  const busyAttachmentReason =
    turnInFlight &&
    !busyQueueTakesFiles &&
    !(childReply && modelSupportsAttachments) &&
    (attachments.length > 0 || attachmentStages.length > 0)
      ? 'Files can’t be added to a running turn: Steer and Queue carry text only. Send when this turn ends, or remove them.'
      : undefined;
  const sendBlockedReason = sendBlockedReasonProp ?? busyAttachmentReason;
  const removalUnblocksSend =
    removalUnblocksSendProp ||
    (sendBlockedReasonProp === undefined && busyAttachmentReason !== undefined);
  const account = useAccountPreferences();
  const accountSendMode =
    (account.status === 'account'
      ? account.data?.values.chatDefaultSendMode
      : undefined) ?? DEFAULT_CHAT_SEND_MODE;
  const [sendModeOverride, setSendModeOverride] = useState<ChatSendMode>();
  const [sendModeOpen, setSendModeOpen] = useState(false);
  const sendMode = sendModeOverride ?? accountSendMode;
  const queuesFiles =
    turnInFlight &&
    busyQueueTakesFiles &&
    (attachments.length > 0 || attachmentStages.length > 0);
  const canSteer = busyFollowUp === 'steer' && !queuesFiles;
  const steeringSelected = sendMode === 'steer' && canSteer;
  const modeLabel = `Send mode: ${steeringSelected ? 'Steer' : 'Queue'}`;
  const sendLabel = compactSendMode
    ? steeringSelected
      ? 'Steer current turn'
      : 'Queue for next turn'
    : (submitAction?.label ?? 'Send');
  useEffect(() => {
    void sessionId;
    setSendModeOverride(undefined);
    setSendModeOpen(false);
    setSendAfterUploads(false);
  }, [sessionId]);
  const { chatReturnBehavior } = useDeviceSettings();
  const { coarsePointer } = useDockSlotDevice();
  const returnSends =
    chatReturnBehavior === 'send' ||
    (chatReturnBehavior === 'auto' && !coarsePointer);
  const submitsPending = useRef(0);
  const sendPointerDraft = useRef<HTMLTextAreaElement | null>(null);
  const [submission, setSubmission] = useState<{
    sessionId: typeof sessionId;
    mode: 'send' | 'queue' | 'steer';
  } | null>(null);
  const pendingFollowUp =
    submission && submission.sessionId === sessionId
      ? submission.mode
      : undefined;
  const activeSubmission = pendingFollowUp ? submission : null;
  const [slowSubmission, setSlowSubmission] = useState<typeof submission>(null);
  useEffect(() => {
    if (!activeSubmission) return;
    const timer = setTimeout(() => setSlowSubmission(activeSubmission), 15_000);
    return () => clearTimeout(timer);
  }, [activeSubmission]);
  const submissionIsSlow =
    activeSubmission !== null && activeSubmission === slowSubmission;
  // Send while a file is still uploading: the send waits for the upload and
  // goes by itself once every file is staged, never without its files. An
  // upload that fails (or is stopped or removed) drops the wait; its chip
  // then says why, with Retry or Remove.
  const uploadsInFlight = hasUploadsInFlight(attachmentStages);
  const [sendAfterUploads, setSendAfterUploads] = useState(false);
  const waitingForUploads = Boolean(sendQueuedForUploads || sendAfterUploads);
  const startDescriptionId = React.useId();
  const pendingDescription = startPending ? startDescriptionId : undefined;
  const refusalReasons = [
    ...new Set(refusedAttachments?.map(({ reason }) => reason)),
  ];
  const otherAttachmentError =
    attachmentError && !refusalReasons.includes(attachmentError)
      ? attachmentError
      : null;
  const submit = async (suggestedText?: string) => {
    if (editingQueue || sendQueuedForUploads || submitAction?.locked) return;
    // The box is empty once its message was taken, so text in it is the next
    // message; without any, this is a second press of the same Enter.
    if (submitsPending.current && !textareaRef.current?.value.trim()) return;
    if (uploadsInFlight) {
      setSendAfterUploads(true);
      return;
    }
    const steer = turnInFlight && steeringSelected;
    const queue = turnInFlight && onQueueFollowUp;
    submitsPending.current += 1;
    setSubmission({
      sessionId,
      mode: steer ? 'steer' : queue ? 'queue' : 'send',
    });
    try {
      if (steer) {
        await onSend('steer');
      } else if (queue) {
        await queue();
      } else if (suggestedText) {
        await onSend(undefined, suggestedText);
      } else {
        await onSend();
      }
    } finally {
      submitsPending.current -= 1;
      if (!submitsPending.current) setSubmission(null);
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: `submit` is this render's closure over the settled draft; the wait's own state is the trigger.
  useEffect(() => {
    if (!sendAfterUploads) return;
    if (sendBlockedReason || attachmentError || disabled) {
      setSendAfterUploads(false);
      return;
    }
    if (uploadsInFlight) return;
    setSendAfterUploads(false);
    void submit();
  }, [
    sendAfterUploads,
    uploadsInFlight,
    sendBlockedReason,
    attachmentError,
    disabled,
  ]);
  const removeAttachment = (id: string) => {
    setSendAfterUploads(false);
    onRemoveAttachment?.(id);
  };
  const [portableDraftsOpen, setPortableDraftsOpen] = useState(false);
  /** The Station access whose inventory refused every chat reference. */
  const [chatMentionsRefusedFor, setChatMentionsRefusedFor] = useState<
    string | null
  >(null);
  const [mentionQuery, setMentionQuery] = useState<{
    start: number;
    end: number;
    query: string;
  } | null>(null);
  const mentionListboxId = React.useId();
  const [mentionActiveDescendant, setMentionActiveDescendant] = useState<
    string | undefined
  >();
  const mentionKeyboardController = useRef<
    ((key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean) | null
  >(null);
  // Fences a menu choice's queued caret restore: a chat switch or any typing
  // after the choice supersedes it.
  const mentionGeneration = useRef(0);
  const [pullRequestQuery, setPullRequestQuery] = useState<{
    start: number;
    end: number;
    query: string;
  } | null>(null);
  const [pullRequestLinkOffer, setPullRequestLinkOffer] = useState<
    PullRequestReferenceChoice['reference'] | null
  >(null);
  // The command and `/model` lists take their keys from this textarea, which
  // names the highlighted row through aria-activedescendant.
  // Built here, not by the conversation that loads at Home's first paint.
  const pullRequestReferences: PullRequestReferenceTarget | undefined =
    pullRequestConversationId && mentionProjectSlug && mentionRequestScope
      ? {
          projectSlug: mentionProjectSlug,
          sessionId,
          conversationId: pullRequestConversationId,
          requestScope: mentionRequestScope,
        }
      : undefined;
  const menuListboxId = React.useId();
  const [menuActiveDescendant, setMenuActiveDescendant] = useState<
    string | undefined
  >();
  const menuKeyboardController = useRef<AutocompleteKeyboardController | null>(
    null,
  );
  const lastSyncedCaret = useRef<{ value: string; caret: number } | null>(null);
  const isComposing = useRef(false);
  // Anchors the model picker popover to its trigger on desktop (archive#999).
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const visualViewport = useMobileVisualViewport();
  // biome-ignore lint/correctness/useExhaustiveDependencies: these identities fence stale mention offsets even though the effect only clears local state.
  useEffect(() => {
    mentionGeneration.current += 1;
    setMentionQuery(null);
    setPullRequestQuery(null);
    setPullRequestLinkOffer(null);
  }, [
    sessionId,
    workingDirectory,
    mentionAuthority,
    mentionRequestScope?.apiBase,
    mentionRequestScope?.authorityKey,
    pullRequestReferences?.conversationId,
    pullRequestReferences?.requestScope.authorityKey,
  ]);
  const engineId = parseEngineId(acpApproval?.engineId ?? executionEngineId);
  const sessionEngineId =
    executionEngineId === 'acp' ? engineId : parseEngineId(executionEngineId);
  const isOverride = currentModelSource === 'session override';
  const routeSuffix = agentRoute ? ` · via ${agentRoute}` : undefined;
  const setupAgentLabel =
    routeSuffix && agentLabel?.endsWith(routeSuffix)
      ? agentLabel.slice(0, -routeSuffix.length)
      : agentLabel;
  const {
    accessibleName: modelAccessibleLabel,
    model,
    effort: effortLabel,
    modelIdentity,
  } = useAgentModelLabel({
    agent: setupAgentLabel,
    provider:
      modelProviderLabel !== executionEngineLabel
        ? modelProviderLabel
        : undefined,
    modelId: currentModel || agentDefaultModel,
    models: availableModels,
    providerId: currentProviderId,
    runtimeOptions: modelRuntimeOptions,
  });
  const modelLabel = model ?? setupAgentLabel ?? 'Model not reported';
  const modelSource =
    currentModelSource ??
    defaultModelSource ??
    (agentDefaultModel ? 'agent default' : 'unknown');
  const agentEngineMoveSentence = agentEngineMove
    ? agentEngineMove.nextTurn
      ? `Next message: ${agentEngineMove.to}.`
      : `Session engine: ${executionEngineLabel ?? 'engine unknown'}. Agent default: ${agentEngineMove.to}.`
    : undefined;
  const modelDescription = [
    executionEngineLabel !== setupAgentLabel && executionEngineLabel,
    // The label drops the route; the description keeps it.
    agentRoute && `Connection: ${agentRoute}.`,
    agentEngineMoveSentence,
    currentExecutionAgentId || isOverride
      ? 'Changed for this conversation.'
      : undefined,
    modelIdentity !== modelLabel && modelIdentity,
    modelSource !== 'unknown'
      ? `(${modelSourceLabel(modelSource)})`
      : undefined,
    !canModelSelect
      ? `Unavailable: ${modelSelectionReason ?? 'You can’t change the model for this chat'}`
      : undefined,
  ]
    .filter(Boolean)
    .join(' ');
  const mentionLocation =
    workingDirectory && mentionProjectSlug
      ? { projectSlug: mentionProjectSlug, workingDir: workingDirectory }
      : null;
  const fileMentionsAvailable = Boolean(mentionLocation && mentionRequestScope);
  // #6606: `@` also mentions chats, with or without a Project folder. The
  // `@` menu's own inventory read says when this Station never admits a
  // reference (a hosted Station marks every chat ineligible); from then on
  // `@` offers files only, or nothing, for that Station access.
  const chatMentionScopeKey = JSON.stringify([
    mentionRequestScope?.apiBase ?? '',
    mentionRequestScope?.authorityKey ?? '',
  ]);
  const chatMentionsAvailable =
    !childReply &&
    Boolean(mentionAuthority) &&
    mentionRequestScope?.isCurrent() === true &&
    chatMentionsRefusedFor !== chatMentionScopeKey;
  const mentionAutocompleteAvailable =
    fileMentionsAvailable || chatMentionsAvailable;
  // A composer whose sending the server refused invites no typing: its
  // reason, under the draft, says why. The phone bar's draft is about half
  // the screen wide, so its hints stay to one line: a wrapped placeholder
  // grows the empty bar by a line each time the hint changes (an opening
  // chat flips between hints while its first turn starts). Send's disabled
  // state still says a draft waits; `/` still opens commands.
  const placeholder =
    (childReply ? 'Write a message…' : undefined) ??
    submitAction?.placeholder ??
    (sendRefused
      ? ''
      : workspaceRefused
        ? 'This conversation continues from its original workspace — start a new chat to work here'
        : loadingConversation
          ? allowDraftWhileDisabled
            ? phoneCompact
              ? 'Start typing…'
              : 'Start typing. You can send once this chat opens…'
            : 'Loading chat…'
          : allowDraftWhileDisabled
            ? turnInFlight
              ? phoneCompact
                ? 'Draft a follow-up…'
                : 'Draft a follow-up while this turn finishes…'
              : 'Waiting on this chat — check again above to send…'
            : turnInFlight
              ? followUpPresentation
                ? 'Write a message…'
                : steeringSelected
                  ? busySteeringKind === 'native'
                    ? 'Steer this turn…'
                    : 'Send at a safe boundary…'
                  : 'Queue a follow-up…'
              : phoneCompact
                ? // A phone's field is too narrow for the hints, and its +
                  // menu lists files and commands.
                  'Write a message…'
                : mentionAutocompleteAvailable
                  ? 'Write a message — @ to mention, / for commands…'
                  : 'Write a message — / for commands…');
  const modelPickerOpen =
    modelQuery !== null &&
    (Boolean(pendingModel) || !input.startsWith('/model '));
  const composerTokens = childReply ? [] : parseComposerTokens(input);
  const draftCitations = useMemo(
    () =>
      new Map(
        (quoteContext ?? [])
          .filter(isCitation)
          .map((citation) => [citation.id, citation] as const),
      ),
    [quoteContext],
  );
  const openCitation = citationEditor?.openId
    ? draftCitations.get(citationEditor.openId)
    : undefined;
  const openCitationAnchor = openCitation
    ? composerTokens.find(
        (token) =>
          isCitationAnchorToken(token) && token.citationId === openCitation.id,
      )
    : undefined;
  const displayInput = childReply
    ? input
    : composerDisplayValue(input, composerTokens);

  // archive#2807: the draft's size against the same limit every server
  // turn-starting schema derives from (chatSchema AND the orchestration
  // seam this composer actually posts to). A courtesy check only — the
  // server is the authority — but it lets the composer say exactly how
  // much to remove instead of letting the turn fail as a provider error.
  const overLimitBy =
    (childReply
      ? input.length
      : draftText === undefined
        ? composerMentionWireLength(input, composerTokens)
        : composerMentionWireLength(draftText)) - CHAT_INPUT_MAX_CHARS;
  const isOverLimit = overLimitBy > 0;
  /** An answer's button leaves its room to words while the Station is away. */
  const withRoom = (button: React.ReactElement) =>
    submitAction ? (
      <WhileAway away={submitAction.away === true}>{button}</WhileAway>
    ) : (
      button
    );
  // A blocked Send is disabled; it must not keep the active accent that reads
  // as "ready". The send-mode segment takes the same accent when Send is ready
  // so the pair reads as one split button.
  const sendReady =
    !isOverLimit &&
    !submitAction?.locked &&
    !sendBlockedReason &&
    !waitingForUploads &&
    (workspaceRefused || hasSendableDraft);
  const syncMentionQuery = (value: string, cursor: number) => {
    const trigger = mentionAutocompleteAvailable
      ? mentionQueryAt(value, cursor)
      : null;
    setMentionQuery(trigger ? { ...trigger, end: cursor } : null);
  };
  const mentionAutocompleteOpen = Boolean(
    mentionQuery && mentionAutocompleteAvailable,
  );
  const pullRequestTarget = childReply ? undefined : pullRequestReferences;
  const syncPullRequestQuery = (value: string, cursor: number) => {
    const trigger = pullRequestTarget
      ? pullRequestQueryAt(value, cursor)
      : null;
    setPullRequestQuery(trigger ? { ...trigger, end: cursor } : null);
  };
  const pullRequestMenuOpen = Boolean(
    !startPending && pullRequestQuery && pullRequestTarget,
  );
  const selectPullRequest = (choice: PullRequestReferenceChoice) => {
    if (!pullRequestQuery) return;
    const generation = mentionGeneration.current;
    const { reference } = choice;
    const next = insertComposerPullRequestReference(
      input,
      pullRequestQuery.start,
      pullRequestQuery.end,
      {
        ref: reference.ref,
        provider: reference.provider,
        host: reference.host,
        repository: reference.repository,
        url: reference.url,
        title: reference.title,
      },
    );
    onInputChange(next);
    updateFromInput?.(next, commandQueryAt(next));
    setPullRequestQuery(null);
    setPullRequestLinkOffer(choice.linked ? null : reference);
    requestAnimationFrame(() => {
      if (mentionGeneration.current !== generation) return;
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      const cursor = pullRequestQuery.start + reference.ref.length + 2;
      textarea.setSelectionRange(cursor, cursor);
    });
  };
  const modelArgumentMenuOpen =
    !startPending &&
    !childReply &&
    modelQuery !== null &&
    !modelPickerOpen &&
    input.startsWith('/model ');
  // A command runs on select, so a draft-only composer (busy wait,
  // conversation still opening) opens no selector.
  const commandMenuOpen =
    !startPending && !childReply && commandQuery !== null && !disabled;
  const menuListboxOpen =
    modelArgumentMenuOpen || commandMenuOpen || pullRequestMenuOpen;
  const suggestion =
    !input &&
    !draftText &&
    !hasSendableDraft &&
    !disabled &&
    !sendBlockedReason &&
    !workspaceRefused &&
    !sendRefused &&
    !submission &&
    !turnInFlight &&
    !editingQueue &&
    !waitingForUploads &&
    !attachmentStages.length &&
    !attachmentError &&
    !sendFailureNotice &&
    !submitAction &&
    !modelPickerOpen &&
    !menuListboxOpen &&
    !mentionAutocompleteOpen &&
    (!voiceState || voiceState === 'idle')
      ? promptSuggestion
      : undefined;
  const hideMobileSubmit = isMobile && !hasSendableDraft && !suggestion;
  const acceptSuggestion = (action: 'insert' | 'send' | 'dismiss') => {
    const field = textareaRef.current;
    if (
      !suggestion ||
      !field ||
      field.value ||
      field.disabled ||
      submitsPending.current > 0 ||
      isComposing.current
    )
      return;
    suggestion.dismiss();
    if (action === 'send') {
      void submit(suggestion.text);
    } else {
      if (action === 'insert') onInputChange(suggestion.text);
      field.focus();
    }
  };
  const activeListboxId = mentionAutocompleteOpen
    ? mentionListboxId
    : menuListboxOpen
      ? menuListboxId
      : undefined;
  const activeDescendant = mentionAutocompleteOpen
    ? mentionActiveDescendant
    : menuListboxOpen
      ? menuActiveDescendant
      : undefined;
  /** Re-read the triggers at the caret: the menus follow it, not the draft's end. */
  const syncTriggersAtCaret = (value: string, caret: number) => {
    lastSyncedCaret.current = { value, caret };
    if (!modelPickerOpen)
      updateFromInput?.(value, commandQueryAt(value, caret));
    syncMentionQuery(value, caret);
    syncPullRequestQuery(value, caret);
  };
  /** Puts a chosen mention in the draft and the caret just after it. */
  const commitMention = (next: string, caret: number) => {
    const generation = mentionGeneration.current;
    onInputChange(next);
    updateFromInput?.(next, commandQueryAt(next));
    setMentionQuery(null);
    requestAnimationFrame(() => {
      if (mentionGeneration.current !== generation) return;
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
    });
  };
  /**
   * The `+` menu's "Mention a file or chat": types `@` at the caret, which
   * opens the `@` menu there.
   */
  const startMention = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const caret = textarea.selectionStart ?? displayInput.length;
    const before = displayInput.slice(0, caret);
    const separator = before.length === 0 || /\s$/u.test(before) ? '' : ' ';
    const nextDisplay = `${before}${separator}@${displayInput.slice(caret)}`;
    const nextCaret = caret + separator.length + 1;
    const next = reconcileComposerDisplay(input, nextDisplay, nextCaret);
    onInputChange(next);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(nextCaret, nextCaret);
      syncTriggersAtCaret(next, nextCaret);
    });
  };
  const selectCommand = (command: SlashCommand) => {
    // The menu opens only for the message's first word. With more text after
    // it, choosing a command edits that word; running it would drop the text.
    const rest = input.slice(input.match(/^\S*/u)?.[0].length ?? 0);
    if (!rest.trim()) {
      void onCommandSelect?.(command);
      return;
    }
    const next = `${command.cmd}${rest}`;
    onInputChange(next);
    onCommandClose?.();
    const caret = command.cmd.length + 1;
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
    });
  };

  const queuedRetryText = queuedRetryNotice?.text;
  // The queued notice's Discard opens the shared confirmation first; it
  // closes again whenever the notice goes.
  const queuedDiscard = useUnconfirmedDiscardDisclosure();
  if (!queuedRetryText && queuedDiscard.open) queuedDiscard.close();
  const queuedRetryDescriptionId = React.useId();
  const composerRootRef = useRef<HTMLDivElement | null>(null);
  // The draft's two-line floor, written by the per-keystroke sizing below and
  // read by the reservation.
  const draftFloorRef = useRef(0);
  const visualViewportHeightRef = useRef(visualViewport.height);
  useLayoutEffect(() => {
    visualViewportHeightRef.current = visualViewport.height;
  }, [visualViewport.height]);
  const scheduleReserveRef = useRef<(() => void) | null>(null);
  // The draft could not be measured yet (the composer was hidden).
  const draftUnsizedRef = useRef(false);

  // Size before setting up the reservation so its first measurement can use
  // this floor without creating a second mirror on every conversation open.
  useLayoutEffect(() => {
    // A replacement reservation clears the previous minimum height.
    void layoutReservationRef;
    // Value changes are a resize trigger even though the measurement reads DOM.
    void input;
    // An empty draft is as tall as its hint: a long opening hint that wraps
    // must not leave its height behind once the resting hint replaces it.
    void placeholder;
    // So are the rows around the draft: they change what the composer needs.
    void attachments.length;
    void attachmentStages.length;
    void sendBlockedReason;
    void attachmentError;
    void attachmentNotice;
    void sendFailureNotice;
    void queuedRetryText;
    const textarea = textareaRef.current;
    const root = composerRootRef.current;
    if (!textarea || !root) return;
    const { style } = textarea;
    const { height, minHeight, overflowY } = style;
    const previousFloor = draftFloorRef.current;
    const floor = sizeDraft(
      textarea,
      visualViewport.height || dockHeight,
      draftIsResting(root, textarea),
    );
    draftUnsizedRef.current = floor === null;
    if (floor !== null) draftFloorRef.current = floor;
    if (
      style.height !== height ||
      style.minHeight !== minHeight ||
      style.overflowY !== overflowY ||
      draftFloorRef.current !== previousFloor
    )
      scheduleReserveRef.current?.();
  }, [
    attachmentError,
    attachmentNotice,
    attachmentStages.length,
    attachments.length,
    dockHeight,
    input,
    layoutReservationRef,
    placeholder,
    sendBlockedReason,
    sendFailureNotice,
    queuedRetryText,
    textareaRef,
    visualViewport.height,
  ]);

  // React keeps a controlled textarea's default value (its text content) in
  // step with its value; see keepDraftTextNode.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    return keepDraftTextNode(textarea);
  }, [textareaRef]);

  // Owns the observers and the dock-level reservation. It must not depend on
  // `input`: a keystroke would otherwise rebuild both observers and re-run
  // the forced-reflow measurement for every character.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const root = composerRootRef.current;
    if (!textarea || !root) return;
    let resting = draftIsResting(root, textarea);
    const sizeIfShown = () => {
      const floor = sizeDraft(
        textarea,
        visualViewportHeightRef.current || dockHeight,
        resting,
      );
      draftUnsizedRef.current = floor === null;
      if (floor !== null) draftFloorRef.current = floor;
    };
    let draftWidth = textarea.clientWidth;
    const body = root.parentElement;
    // Not rendered (a phone's Inbox covers the reader with `hidden`): every
    // reading below would be zero, and acting on them leaves the composer
    // squeezed, its actions unstacked and the transcript without its padding
    // (data-composer-priority), shifting the reader's place when it returns.
    // Keep the last reservation instead and redo it as soon as a resize
    // shows the composer, before that frame paints.
    const rendered = () => root.getClientRects().length > 0;
    let reserveWhenShown = false;
    // The composer reserves room for that floor plus every row that does not
    // shrink (chips, messages, controls). Without this the dock squeezed the
    // composer itself and the controls row painted over the draft; with it,
    // the banner and the transcript give way instead.
    //
    // `again`: this pass follows a changed status-row reach and does not
    // start another, so two passes are the most one change costs.
    const reserve = (again = false) => {
      reserveWhenShown = !rendered();
      if (reserveWhenShown) return;
      // A sideways cover leaves little room beside Send. Stack actions when
      // the visible chat body can fit the draft, controls and a few lines
      // of transcript. The body already excludes the keyboard and header.
      root.toggleAttribute(
        'data-stack-actions',
        !!body && body.clientWidth <= 600 && body.clientHeight >= 215,
      );
      // Sized while hidden: measure the draft now that a resize says it shows.
      const width = textarea.clientWidth;
      const shouldRest = draftIsResting(root, textarea);
      if (
        draftUnsizedRef.current ||
        width !== draftWidth ||
        resting !== shouldRest
      ) {
        resting = shouldRest;
        sizeIfShown();
        draftWidth = width;
      }
      const floor = draftFloorRef.current;
      // The composer's natural height with the draft at its floor: unsqueezed
      // (no shrink, no cap) so overlapping rows cannot hide height.
      const saved = [
        root.style.minHeight,
        root.style.flexShrink,
        root.style.maxHeight,
      ] as const;
      // The draft's floor is applied by arithmetic, not by shrinking the
      // textarea to it: a layout with the composer even one line shorter
      // hands that line to the transcript above, and the browser clamps a
      // transcript pinned to its newest message to the taller box. Restoring
      // the textarea does not restore the scroll position, so the frame
      // painted with a one-line gap under the newest message.
      // With transitions off: reduced motion leaves every property a 0.01ms
      // transition, and a transition read in the same task still holds its
      // starting value, so the old reservation measured as the natural height
      // and the composer could grow but never shrink back.
      const measure = () => {
        const transition = root.style.transition;
        root.style.transition = 'none';
        root.style.minHeight = '';
        root.style.flexShrink = '0';
        root.style.maxHeight = 'none';
        const height = Math.ceil(
          root.getBoundingClientRect().height -
            textarea.getBoundingClientRect().height +
            floor,
        );
        root.style.flexShrink = saved[1];
        root.style.maxHeight = saved[2];
        root.style.transition = transition;
        return height;
      };
      if (!body?.classList.contains('chat-dock__body')) {
        const next = `${measure()}px`;
        root.style.minHeight = saved[0] === next ? saved[0] : next;
        return;
      }
      // In a dock too short for the transcript's and the banner's own frame
      // (padding and border) on top of the composer and its fixed siblings,
      // the banner steps aside and the transcript gives up its padding
      // (data-composer-priority) rather than the composer overflowing its
      // dock. The transcript is never taken out of the layout: this is a
      // measurement, and a reading that went stale must not be able to remove
      // the conversation.
      //
      // Always decided in the plain layout, with the attribute off: what the
      // attribute changes (the banner, the transcript's padding, the
      // send-failure line) then cannot feed back into the decision.
      body.removeAttribute('data-composer-priority');
      let needed = measure();
      // `others`: siblings that keep their size. `yielding`: what the
      // transcript and the banner still occupy once shrunk to their frame.
      let others = 0;
      let yielding = 0;
      let closedFailure = 0;
      for (const child of body.children) {
        if (child === root || !(child instanceof HTMLElement)) continue;
        const style = getComputedStyle(child);
        // Out of flow (the dock's visually hidden status region, an overlay):
        // it takes no room from the composer.
        if (
          style.display === 'none' ||
          style.position === 'absolute' ||
          style.position === 'fixed'
        )
          continue;
        const edge = (name: string) =>
          Number.parseFloat(style.getPropertyValue(name)) || 0;
        const margins = edge('margin-top') + edge('margin-bottom');
        const isFailure = child.classList.contains(
          'chat-dock__session-failure',
        );
        if (isFailure && style.flexShrink === '0') {
          closedFailure += child.getBoundingClientRect().height + margins;
        } else if (child.classList.contains('chat-messages') || isFailure) {
          yielding +=
            margins +
            edge('padding-top') +
            edge('padding-bottom') +
            edge('border-top-width') +
            edge('border-bottom-width');
        } else if (child.classList.contains('queued-messages-presence')) {
          // The pending list yields down to its toggle row and, while open,
          // its first row whole; the rest scroll.
          const kept = child.querySelectorAll(
            '.queued-messages__toggle, .queued-messages__content:not([hidden]) .queued-messages__list > :first-child',
          );
          for (const part of kept)
            yielding += part.getBoundingClientRect().height;
          yielding += margins;
        } else {
          others += child.getBoundingClientRect().height + margins;
        }
      }
      // Notices before the log move its origin. A queue or tall draft can
      // also need more than the bottom segment. Keep Send reachable first.
      if (body.hasAttribute('data-laptop')) {
        const lower = Number.parseFloat(
          body.style.getPropertyValue('--fold-split-end'),
        );
        body.toggleAttribute(
          'data-laptop-blocked',
          !body.firstElementChild?.classList.contains('chat-messages') ||
            !!root.querySelector('.composer-attachments') ||
            !!body.querySelector(
              ':scope > .queued-messages-presence, :scope > .chat-dock__session-failure',
            ) ||
            needed + others > lower,
        );
      }
      const available = body.clientHeight - others;
      const transcriptSpace = available - (needed + closedFailure + yielding);
      const priority = transcriptSpace < -0.5;
      // A dock held at its minimum height above a tall keyboard extends past
      // the top of what the person can see; the transcript's own Discard can
      // sit in that hidden part even if there is room below it.
      const hiddenAbove = Math.max(
        0,
        (window.visualViewport?.offsetTop ?? 0) -
          body.getBoundingClientRect().top,
      );
      body.toggleAttribute(
        'data-composer-retry-action',
        !priority &&
          (hiddenAbove > 0 ||
            transcriptSpace < RETRY_ACTION_MIN_TRANSCRIPT_CONTENT_PX) &&
          root.querySelector('.chat-input__queued-retry-actions') !== null,
      );
      if (priority) {
        // Measure with the send-failure line visible before reserving room
        // for the closed banner. The draft keeps its floor ahead of Details.
        body.setAttribute('data-composer-priority', '');
        needed = measure();
      }
      const keepFailure =
        closedFailure > 0 && available >= needed + closedFailure;
      if (priority && keepFailure)
        body.setAttribute('data-composer-priority', 'keep-failure');
      // The reservation never exceeds what the dock can give: past that point
      // Send staying on screen outranks the draft's two-line floor.
      const granted = Math.max(
        0,
        Math.min(needed, available - (keepFailure ? closedFailure : 0)),
      );
      // A shortfall comes out of the draft's floor, so it scrolls rather than
      // overflowing onto the controls row.
      textarea.style.minHeight = `${Math.max(0, floor - (needed - granted))}px`;
      const next = `${granted}px`;
      root.style.minHeight = saved[0] === next ? saved[0] : next;
      if (placeStatusRow(body, root) && !again) reserve(true);
    };
    reserve();

    // A burst of observer callbacks (and the keystroke) measures once a frame.
    let frame = 0;
    let disposed = false;
    // A changed reach is reserved for before this frame paints: the old
    // reservation would take the difference from the transcript until the
    // next one, and its rows would move.
    const placeNow = () => {
      if (
        body?.classList.contains('chat-dock__body') &&
        rendered() &&
        placeStatusRow(body, root)
      )
        reserve(true);
    };
    const flushReserve = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      placeNow();
      reserve();
    };
    if (layoutReservationRef) layoutReservationRef.current = flushReserve;
    const scheduleReserve = () => {
      if (frame || disposed) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!disposed) reserve();
      });
    };
    scheduleReserveRef.current = scheduleReserve;
    const cleanup = () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      if (scheduleReserveRef.current === scheduleReserve)
        scheduleReserveRef.current = null;
      if (layoutReservationRef?.current === flushReserve)
        layoutReservationRef.current = null;
      // The attribute restyles the transcript and banner through
      // `.chat-dock__body`, which outlives this composer (replay mounts
      // none): do not leave it behind.
      body?.removeAttribute('data-composer-priority');
      body?.removeAttribute('data-composer-retry-action');
      body?.removeAttribute('data-status-floats');
      body?.removeAttribute('data-status-room');
      body?.removeAttribute('data-laptop-blocked');
      root.removeAttribute('data-stack-actions');
      root.removeAttribute('data-status-reach');
      root.style.minHeight = '';
      textarea.style.minHeight = '';
    };
    // Rows around the draft mount late (the lazy chip strip) or change size
    // on their own (wrapping chips); re-reserve whenever any of them does.
    if (typeof ResizeObserver === 'undefined') return cleanup;
    const observed =
      '.chat-input__meta, .chat-controls-row, .chat-input__textarea-wrapper > :not(textarea)';
    // A card that appears, or grows from nothing, above the composer takes
    // the status row back into the composer before that frame paints (the
    // reservation waits a frame).
    const observer = new ResizeObserver(() => {
      // Shown again: a frame's wait would paint the reservation it skipped.
      if (reserveWhenShown && rendered()) flushReserve();
      else {
        placeNow();
        scheduleReserve();
      }
    });
    const observeRows = () => {
      observer.disconnect();
      // The keyboard can consume the safe-area padding without resizing
      // the field. Recompute the reserved height when the content box changes.
      observer.observe(root);
      observer.observe(textarea);
      if (body) {
        observer.observe(body);
        // The reservation depends on every sibling's size (a loading
        // skeleton, the status line, the banner), not only on the dock's:
        // one that appears, leaves or resizes without changing the dock's own
        // height must still be re-measured.
        for (const sibling of body.children)
          if (sibling !== root) observer.observe(sibling);
        // A shrunk pending list keeps its box when it opens or closes, so
        // its panel is watched instead: opening changes what it keeps.
        for (const panel of body.querySelectorAll(
          ':scope > .queued-messages-presence .queued-messages',
        ))
          observer.observe(panel);
      }
      for (const row of root.querySelectorAll(observed)) observer.observe(row);
    };
    observeRows();
    const mutations = new MutationObserver((records) => {
      if (
        records.length > 0 &&
        records.every((record) => {
          if (record.type !== 'childList') return false;
          if (record.target === textarea) return true;
          const changedNodes = [...record.addedNodes, ...record.removedNodes];
          return (
            changedNodes.length > 0 &&
            changedNodes.every((node) => draftMeasurementMirrors.has(node))
          );
        })
      )
        return;
      observeRows();
      placeNow();
      scheduleReserve();
    });
    mutations.observe(root, { childList: true, subtree: true });
    if (body) {
      mutations.observe(body, {
        childList: true,
        attributeFilter: ['data-laptop'],
      });
      body.addEventListener('toggle', scheduleReserve, true);
    }
    return () => {
      observer.disconnect();
      mutations.disconnect();
      body?.removeEventListener('toggle', scheduleReserve, true);
      cleanup();
    };
  }, [dockHeight, layoutReservationRef, textareaRef]);

  useLayoutEffect(() => {
    void attachmentError;
    void attachmentNotice;
    void attachmentStages.length;
    void attachments.length;
    void dockHeight;
    void queuedRetryText;
    void sendBlockedReason;
    void sendFailureNotice;
    void visualViewport.height;
    scheduleReserveRef.current?.();
  }, [
    attachmentError,
    attachmentNotice,
    attachmentStages.length,
    attachments.length,
    dockHeight,
    queuedRetryText,
    sendBlockedReason,
    sendFailureNotice,
    visualViewport.height,
  ]);

  // A producer that unmounts while focused never fires blur; without this
  // the context stays true globally and every {not:'composerFocused'}
  // shortcut stays dead.
  useEffect(() => () => setShortcutContext('composerFocused', false), []);

  const keepDraftFocus = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (
      event.button === 0 &&
      document.activeElement === textareaRef.current &&
      target instanceof Element &&
      event.currentTarget.contains(target) &&
      target.closest(
        '.chat-input__send-btn, .chat-input__send-mode, .chat-input__clear, .chat-input__blocked-action, .composer-attachments button, .agent-model-trigger',
      )
    )
      event.preventDefault();
  };

  const approval = useApprovalModeControl({
    paletteChatId: showApprovalMode ? sessionId : undefined,
    engineConnectionId: approvalEngineId,
    acpControl: acpApproval?.control,
    toolPolicyDelivery,
    sessionOverride: approvalModeOverride?.mode,
    sessionOverrideState: approvalModeOverride?.state,
    isNewSession: approvalModeIsNewSession,
    agentDefault: approvalModeAgentDefault,
    projectDefault: approvalModeProjectDefault,
    projectDefaultUnavailable: approvalModeProjectDefaultUnavailable,
    stationDefault: approvalModeStationDefault,
    lastAppliedApprovalMode,
    reportedApprovalReviewer,
    openPermissions: React.useCallback(() => {
      setInitialModelFocus('approvals');
      onModelOpen?.();
    }, [onModelOpen]),
  });
  const baseModels =
    pickerModels ??
    (canModelSelect
      ? availableModels
      : availableModels.map((route) => ({
          ...route,
          available: false,
          unavailableReason:
            modelSelectionReason ??
            'This engine can’t change the model for this chat.',
        })));
  const entries: readonly AgentModelEntry[] = (modelQuery !== null
    ? modelAgents?.()
    : undefined) ?? [
    {
      slug: currentAgentSlug,
      name: setupAgentLabel ?? executionEngineLabel ?? 'Current agent',
      engineId: sessionEngineId,
      models: baseModels,
    },
  ];
  const currentEntry = entries.find((entry) => entry.slug === currentAgentSlug);
  const commandEntries =
    currentEntry && isDetectedEngineApp(currentEntry)
      ? [currentEntry]
      : entries;
  const selectedModel = baseModels.find(
    (entry) =>
      entry.id === (currentModel || agentDefaultModel) &&
      entry.executionAgentId === currentExecutionAgentId &&
      (!currentProviderId || entry.providerId === currentProviderId),
  );
  const confirmation =
    modelPickerOpen &&
    (renderModelConfirmation?.(pendingModel, {
      cancel: () => setPendingModel(undefined),
      close: closeModel,
    }) ??
      (pendingModel ? (
        <span role="status">
          {pendingModel.model.unavailableReason ??
            'This chat can’t switch agents right now.'}
        </span>
      ) : null));
  const modelPicker = !childReply &&
    modelPickerOpen &&
    onModelRuntimeOptionChange && (
      <React.Suspense
        fallback={
          // Only the first open of a page load waits for the picker's code;
          // it waits on a surface of its own, never bare over the page.
          <ResponsiveDialogSurface
            layer="popover"
            ariaLabel={AGENT_MODEL_LABEL}
            onClose={closeModel}
            anchorRef={modelButtonRef}
            // As the picker it stands in for: a phone keeps the draft focused.
            composerTextareaRef={phoneCompact ? textareaRef : undefined}
            preserveComposerFocus={
              phoneCompact && initialModelFocus !== 'approvals'
            }
            initialFocusPolicy="desktop"
            overlayClassName="composer-popover-overlay composer-popover-overlay--start"
            panelClassName="composer-popover-panel chat-input__model-popover-panel"
          >
            <div className="session-model-picker__loading">
              <SkeletonList count={3} withIcon={false} label="Loading models" />
            </div>
          </ResponsiveDialogSurface>
        }
      >
        <AgentModelPicker
          key={sessionId}
          entries={entries}
          agentSlug={currentAgentSlug}
          defaultAgentSlug={defaultModelAgentSlug}
          modelKey={selectedModel ? modelChoiceKey(selectedModel) : undefined}
          executionAgentId={currentExecutionAgentId}
          anchorRef={modelButtonRef}
          returnFocusTarget={modelReturnDraft.current}
          composerTextareaRef={phoneCompact ? textareaRef : undefined}
          initialFocus={initialModelFocus}
          loading={modelsLoading}
          stale={modelsStale}
          runtimeOptions={modelRuntimeOptions}
          defaultForNewChats={newChatDefaultModel}
          engineNote={{
            engine: executionEngineLabel
              ? `${agentEngineMove?.nextTurn ? 'Previous engine' : 'Current engine'}: ${executionEngineLabel}`
              : undefined,
            connection: agentRoute ? `Connection: ${agentRoute}` : undefined,
            move: agentEngineMove
              ? agentEngineMove.nextTurn
                ? `Next turn on ${agentEngineMove.to}`
                : `Agent default: ${agentEngineMove.to}`
              : undefined,
          }}
          // As before the shared picker: outside the Chat workspace preview
          // the reset is always offered, so an override the source does not
          // flag (the same model on another provider) can still be undone.
          reset={
            modelResetOffered &&
            (!chatWorkspace || (isOverride && !currentExecutionAgentId)) &&
            onModelReset
              ? {
                  label: `Use ${modelResetSourceLabel(defaultModelSource)}`,
                  onReset: onModelReset,
                  disabledReason: modelResetDisabledReason,
                }
              : undefined
          }
          autopilot={phoneCompact ? autopilot : undefined}
          approvals={
            executionMode === EXECUTION_MODE.EXTERNAL &&
            acpApproval?.control === 'engine' ? (
              <span>
                {acpApproval.engineName?.trim() || 'This engine'} decides which
                of its actions ask before they run.
              </span>
            ) : showApprovalMode && onApprovalModeChange ? (
              <PickerApprovals
                key={sessionId}
                control={approval}
                engineConnectionId={approvalEngineId}
                isNewSession={approvalModeIsNewSession}
                onChange={onApprovalModeChange}
              />
            ) : undefined
          }
          engineModes={
            modeChoices.length > 0 && onAcpSessionModeChange ? (
              <React.Suspense fallback={null}>
                <AcpSessionModeFields
                  key={sessionId}
                  modes={modeChoices}
                  currentModeId={acpRequestedModeId ?? acpCurrentModeId}
                  disabledReason={
                    acpModeDisabledReason ??
                    (turnInFlight
                      ? 'Wait for the current turn to finish.'
                      : undefined)
                  }
                  feedback={engineModeError}
                  pendingName={
                    pendingMode && pendingMode !== acpCurrentModeId
                      ? modeChoices.find((mode) => mode.id === pendingMode)
                          ?.name
                      : undefined
                  }
                  onSelect={async (mode) => {
                    if (pendingMode) return;
                    const request = { sessionId, mode };
                    setRequestedEngineMode(request);
                    setEngineModeError(undefined);
                    try {
                      const feedback = await onAcpSessionModeChange(mode);
                      if (feedback && modelSession.current === sessionId)
                        setEngineModeError(feedback);
                    } finally {
                      setRequestedEngineMode((current) =>
                        current === request ? undefined : current,
                      );
                    }
                  }}
                />
              </React.Suspense>
            ) : undefined
          }
          confirmation={confirmation}
          onClose={closeModel}
          onSelect={(choice, options) => selectModel(choice, options.keepOpen)}
          onRuntimeOptionChange={onModelRuntimeOptionChange}
        />
      </React.Suspense>
    );

  const sendModeButton = showSendMode ? (
    <button
      type="button"
      className={`chat-input__send-mode ${
        sendReady ? 'chat-input__send-mode--active' : ''
      }${phoneWhisperMode ? ' chat-input__send-mode--whisper' : ''}`}
      aria-label={modeLabel}
      title={
        canSteer
          ? steeringSelected
            ? 'Switch to Queue'
            : busySteeringKind === 'safe-stop'
              ? 'Steer when safe'
              : 'Switch to Steer'
          : queuesFiles
            ? 'Messages with attachments are queued.'
            : (busySteeringDiagnostic ??
              busySteeringUnavailableReason ??
              modeLabel)
      }
      aria-pressed={canSteer ? steeringSelected : undefined}
      tabIndex={hideMobileSubmit ? -1 : 0}
      aria-haspopup={canSteer ? undefined : 'dialog'}
      aria-expanded={canSteer ? undefined : sendModeOpen}
      onClick={() => {
        if (canSteer) setSendModeOverride(steeringSelected ? 'queue' : 'steer');
        else setSendModeOpen(true);
      }}
    >
      {(!compactSendMode || phoneWhisperMode) && (
        <span className="chat-input__mode-label">
          {steeringSelected ? 'Steer' : 'Queue'}
        </span>
      )}
      <SendModeGlyph />
    </button>
  ) : null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: delegates pointer focus protection for composer buttons.
    <div
      className="chat-input"
      data-phone-compact={phoneCompact || undefined}
      data-turn-live={turnInFlight || undefined}
      data-has-draft={hasSendableDraft || undefined}
      data-touch={coarsePointer ? (isMobile ? 'phone' : 'wide') : undefined}
      data-rest-while-reading={
        (isMobile && chatWorkspace && !editingQueue) || undefined
      }
      // Composer popovers stay inside this column (ResponsiveDialogSurface).
      data-popover-boundary=""
      ref={composerRootRef}
      onMouseDown={keepDraftFocus}
      onPointerDown={keepDraftFocus}
    >
      {modelPicker}
      {phoneCompact && autopilot && !modelPickerOpen && (
        <ComposerAutopilotStatus.Provider value={setAutopilotSummary}>
          <div hidden>{autopilot}</div>
        </ComposerAutopilotStatus.Provider>
      )}

      {/* Destination notices and conversation status stay above the draft. */}
      <div className="chat-input__meta">
        {!stagedAgentNotice && agentEngineMove?.nextTurn && (
          // The closed composer settings trigger has no room for a destination name,
          // so the one fact that changes what the next send does gets its own
          // line at every width (the open panel's caption repeats it).
          <p className="chat-input__next-turn-notice">
            Next turn starts on{' '}
            <span className="chat-input__next-turn-destination">
              {agentEngineMove.to}
            </span>
          </p>
        )}
        {stagedAgentNotice && (
          <p className="chat-input__next-turn-notice">
            {stagedAgentNotice.label}{' '}
            {stagedAgentNotice.onCheck && (
              <Button onClick={stagedAgentNotice.onCheck}>
                {stagedAgentNotice.checkLabel}
              </Button>
            )}
            {stagedAgentNotice.onUndo && (
              <Button onClick={stagedAgentNotice.onUndo}>Undo</Button>
            )}
          </p>
        )}
        {composerNotice && (
          <p className="chat-input__composer-notice">{composerNotice}</p>
        )}
        {pullRequestLinkOffer && pullRequestTarget && (
          <React.Suspense fallback={null}>
            <PullRequestLinkOffer
              key={`${pullRequestLinkOffer.repository.owner}/${pullRequestLinkOffer.repository.name}#${pullRequestLinkOffer.ref}`}
              target={pullRequestTarget}
              reference={pullRequestLinkOffer}
              onDone={() => setPullRequestLinkOffer(null)}
            />
          </React.Suspense>
        )}
        <div className="chat-input__activity">
          {activity}
          {phoneCompact &&
            autopilotSummary?.active &&
            !phoneWhisperStop &&
            !phoneWhisperMode && (
              <span className="chat-input__autopilot-whisper">
                Autopilot
                {autopilotSummary.remaining
                  ? ` · ${autopilotSummary.remaining}`
                  : ''}
              </span>
            )}
          {(phoneWhisperStop || phoneWhisperMode) && (
            <div
              className="chat-input__whisper-controls"
              data-follow-up-mode={steeringSelected ? 'steer' : 'queue'}
            >
              {phoneWhisperStop && onCancel && (
                <ConversationStopControl
                  onCancel={onCancel}
                  stopPending={stopPending}
                />
              )}
              {phoneWhisperMode && sendModeButton}
            </div>
          )}
        </div>
      </div>

      <div className="chat-input__capsule" data-surface="composer">
        <AttachedNotice
          notice={
            textHasNoRoom
              ? {
                  ...TEXT_HAS_NO_ROOM,
                  detail: undefined,
                  action: {
                    label: 'Saved drafts',
                    onClick: () => setPortableDraftsOpen(true),
                  },
                }
              : null
          }
          place="over"
          side="top"
        />
        {phoneCompact && (
          <div className="chat-input__phone-leading">
            {(!childReply || modelSupportsAttachments) && (
              <React.Suspense fallback={null}>
                <FileAttachmentInput
                  attachments={attachments}
                  onFilesSelected={selectAttachmentFiles ?? (async () => {})}
                  disabled={attachDisabled}
                  disabledDescriptionId={pendingDescription}
                  supportsImages={modelSupportsAttachments}
                  supportsFiles={fileAttachmentsSupported}
                  unavailableReason={attachUnavailable}
                  onUnavailable={onAttachUnavailable}
                  hideTrigger={phoneAttachInMenu}
                  openPickerRef={
                    phoneAttachInMenu ? attachPickerOpen : undefined
                  }
                />
              </React.Suspense>
            )}
            {!startPending && (
              <ComposerActionsMenu
                {...(secondaryActions ?? {
                  triggerRef: phoneActionsTriggerRef,
                  commandLauncherDisabled: true,
                  commandLauncherShortcut: '',
                  onOpenDelegation: () => {},
                  onOpenCommandLauncher: () => {},
                  projectActionsAvailable: false,
                })}
                onOpenCodingLayout={undefined}
                attachAction={
                  phoneAttachInMenu
                    ? {
                        disabled: attachDisabled,
                        unavailableReason:
                          !modelSupportsAttachments && !fileAttachmentsSupported
                            ? attachUnavailable
                            : undefined,
                        count: attachments.length,
                        onSelect: () => attachPickerOpen.current?.(),
                      }
                    : undefined
                }
                onOpenSavedDrafts={() => setPortableDraftsOpen(true)}
                onClearMessage={input ? onClearInput : undefined}
                onStartMention={
                  mentionAutocompleteAvailable ? startMention : undefined
                }
              />
            )}
          </div>
        )}
        <ComposerMessageField>
          <span id={startDescriptionId} className="sr-only" role="status">
            {startPending ? PENDING_START_DRAFT_REASON : null}
          </span>
          {(attachments.length > 0 ||
            attachmentStages.length > 0 ||
            Boolean(refusedAttachments?.length)) && (
            <React.Suspense
              fallback={<SkeletonBlock label="Attachment controls" />}
            >
              <ComposerAttachmentStrip
                attachments={attachments}
                disabledDescriptionId={pendingDescription}
                stages={attachmentStages}
                refusals={refusedAttachments}
                onDismissRefusal={onDismissRefusedAttachment}
                onRemove={removeAttachment}
                onRetry={onRetryAttachmentStage}
                onCancel={onCancelAttachmentStage}
                onReplaceFile={onReplaceAttachmentFile}
                imagesRefused={!modelSupportsAttachments}
              />
            </React.Suspense>
          )}
          {/* Attachment state sits right under the chips it is about, above
              the draft: in a short dock the draft is what shrinks, so the
              reason Send is blocked (and its fix) stays visible. */}
          {refusalReasons.length > 0 && (
            <div className="chat-input__attachment-notice" role="status">
              {refusalReasons.map((reason) => (
                <div key={reason}>{reason}</div>
              ))}
            </div>
          )}
          {otherAttachmentError && (
            <div className="chat-input__attachment-error" role="alert">
              {otherAttachmentError}
            </div>
          )}
          {sendBlockedReason && !otherAttachmentError && (
            <div
              id={`composer-attachment-send-gate-${sessionId}`}
              className="chat-input__attachment-error"
              role="status"
            >
              {sendBlockedReason}
              {removalUnblocksSend && !startPending && (
                <span className="chat-input__blocked-actions">
                  <button
                    type="button"
                    className="chat-input__blocked-action"
                    onClick={onClearAttachments}
                  >
                    Remove attachments
                  </button>
                </span>
              )}
            </div>
          )}
          {waitingForUploads && !sendBlockedReason && !attachmentError && (
            <div
              className="chat-input__attachment-notice chat-input__upload-wait"
              role="status"
            >
              {startPending ? 'Starting…' : 'Sends when uploads finish'}
              {sendAfterUploads && (
                <span className="chat-input__blocked-actions">
                  <button
                    type="button"
                    className="chat-input__blocked-action"
                    onClick={() => setSendAfterUploads(false)}
                  >
                    Don't send
                  </button>
                </span>
              )}
            </div>
          )}
          {attachmentNotice &&
            !waitingForUploads &&
            !sendBlockedReason &&
            !attachmentError && (
              <div className="chat-input__attachment-notice" role="status">
                {attachmentNotice}
              </div>
            )}
          {(submissionIsSlow ||
            pendingFollowUp === 'queue' ||
            pendingFollowUp === 'steer') && (
            <div className="chat-input__attachment-notice" role="status">
              {submissionIsSlow
                ? 'Still submitting…'
                : pendingFollowUp === 'steer'
                  ? 'Sending steer…'
                  : 'Queueing…'}
            </div>
          )}
          {sendFailureNotice && (
            <div className="chat-input__send-failure" role="status">
              {sendFailureNotice}
            </div>
          )}
          {!startPending && composerTokens.length > 0 && (
            <React.Suspense
              fallback={
                <button type="button" disabled aria-label="Loading attachments">
                  Attach
                </button>
              }
            >
              <ComposerMentionChips
                value={input}
                onChange={(next) => {
                  onInputChange(next);
                  updateFromInput?.(next, commandQueryAt(next));
                }}
                onFocusInput={() => textareaRef.current?.focus()}
                tokens={composerTokens}
                citations={draftCitations}
                onOpenCitation={citationEditor?.onOpen}
              />
            </React.Suspense>
          )}
          {!startPending &&
            citationEditor &&
            openCitation &&
            openCitationAnchor && (
              <React.Suspense fallback={null}>
                <CitationEditor
                  key={openCitation.id}
                  citation={openCitation}
                  commentsEnabled={citationEditor.comments}
                  onSave={citationEditor.onSave}
                  onClose={citationEditor.onClose}
                />
              </React.Suspense>
            )}
          {!startPending && mentionQuery && mentionAutocompleteAvailable && (
            <React.Suspense fallback={null}>
              <MentionAutocomplete
                files={
                  mentionLocation && mentionRequestScope
                    ? {
                        location: mentionLocation,
                        requestScope: mentionRequestScope,
                      }
                    : null
                }
                chats={
                  chatMentionsAvailable && mentionRequestScope
                    ? {
                        scope: mentionRequestScope,
                        activeConversationId,
                        blockReason: (conversationId) =>
                          sessionReferenceBlockReason({
                            value: input,
                            conversationId,
                            activeConversationId,
                            authority: mentionAuthority,
                            isCurrent: mentionRequestScope.isCurrent,
                          }),
                      }
                    : null
                }
                onChatsUnavailable={() =>
                  setChatMentionsRefusedFor(chatMentionScopeKey)
                }
                query={mentionQuery.query}
                listboxId={mentionListboxId}
                keyboardController={mentionKeyboardController}
                onActiveDescendantChange={setMentionActiveDescendant}
                anchorRef={textareaRef}
                onSelectFile={(entry) => {
                  if (!mentionLocation) return;
                  const next = insertComposerMention(
                    input,
                    mentionQuery.start,
                    mentionQuery.end,
                    {
                      label: entry.name,
                      path: entry.path,
                      workspace: mentionLocation.workingDir,
                      authority: mentionAuthority ?? '',
                      type: entry.type,
                    },
                  );
                  commitMention(
                    next,
                    mentionQuery.start + entry.name.length + 2,
                  );
                }}
                onSelectChat={(chat) => {
                  if (
                    !mentionAuthority ||
                    sessionReferenceBlockReason({
                      value: input,
                      conversationId: chat.id,
                      activeConversationId,
                      authority: mentionAuthority,
                      isCurrent: mentionRequestScope?.isCurrent,
                    })
                  )
                    return;
                  const next = insertComposerSessionReference(
                    input,
                    mentionQuery.start,
                    mentionQuery.end,
                    {
                      label: chat.title,
                      conversationId: chat.id,
                      projectSlug: chat.projectSlug,
                      authority: mentionAuthority,
                    },
                  );
                  const inserted = parseComposerTokens(next).find(
                    (token) =>
                      'conversationId' in token &&
                      token.conversationId === chat.id,
                  );
                  commitMention(
                    next,
                    mentionQuery.start + (inserted?.label.length ?? 0) + 2,
                  );
                }}
              />
            </React.Suspense>
          )}
          {pullRequestMenuOpen && pullRequestQuery && pullRequestTarget && (
            <React.Suspense fallback={null}>
              <PullRequestReferenceMenu
                target={pullRequestTarget}
                query={pullRequestQuery.query}
                listboxId={menuListboxId}
                keyboardController={menuKeyboardController}
                onActiveDescendantChange={setMenuActiveDescendant}
                anchorRef={textareaRef}
                onSelect={selectPullRequest}
              />
            </React.Suspense>
          )}
          {modelArgumentMenuOpen && modelQuery !== null && (
            <React.Suspense fallback={null}>
              <ModelSelectorAutocomplete
                query={modelQuery}
                listboxId={menuListboxId}
                keyboardController={menuKeyboardController}
                onActiveDescendantChange={setMenuActiveDescendant}
                models={commandEntries.flatMap((entry) =>
                  entry.models.map((route) => ({
                    ...route,
                    agentSlug: entry.slug,
                    originalId: route.originalId || route.id,
                  })),
                )}
                currentModel={currentModel}
                agentDefaultModel={agentDefaultModel}
                anchorRef={textareaRef}
                onSelect={(route) => {
                  const owner = route.agentSlug ?? currentAgentSlug;
                  if (
                    owner !== currentAgentSlug ||
                    route.executionAgentId !== currentExecutionAgentId
                  ) {
                    onInputChange?.('');
                  }
                  selectModel({ agentSlug: owner, model: route }, false);
                }}
                onClose={onModelClose}
              />
            </React.Suspense>
          )}
          {commandMenuOpen && commandQuery !== null && (
            <React.Suspense fallback={null}>
              <SlashCommandSelector
                query={commandQuery}
                commands={slashCommands}
                engineName={executionEngineLabel}
                anchorRef={textareaRef}
                listboxId={menuListboxId}
                keyboardController={menuKeyboardController}
                onActiveDescendantChange={setMenuActiveDescendant}
                onSelect={selectCommand}
                onClose={onCommandClose}
              />
            </React.Suspense>
          )}
          {queueEditTargetRef && (
            <div
              ref={queueEditTargetRef}
              className="chat-input__queue-edit-slot"
            />
          )}
          <textarea
            rows={phoneCompact ? 1 : undefined}
            maxLength={
              childReply || editingQueue ? CHAT_INPUT_MAX_CHARS : undefined
            }
            ref={textareaRef}
            data-native-image-paste={
              !startPending && selectAttachmentFiles && modelSupportsAttachments
                ? JSON.stringify([
                    sessionId,
                    activeConversationId,
                    mentionAuthority,
                  ])
                : undefined
            }
            // The placeholder changes with the turn and is empty while
            // sending is refused, so it cannot be the field's name (#4403).
            aria-label="Message"
            aria-autocomplete={
              mentionAutocompleteAvailable || !childReply ? 'list' : undefined
            }
            aria-haspopup={
              mentionAutocompleteAvailable || !childReply
                ? 'listbox'
                : undefined
            }
            aria-controls={activeListboxId}
            aria-activedescendant={activeDescendant}
            data-suggestion={suggestion ? true : undefined}
            placeholder={suggestion ? '' : placeholder}
            value={displayInput}
            disabled={textareaDisabled}
            readOnly={queueEditSaving || startPending}
            aria-describedby={pendingDescription}
            tabIndex={0}
            onFocus={(e) => {
              scheduleReserveRef.current?.();
              setShortcutContext('composerFocused', true);
              if (startPending) return;
              updateFromInput?.(input, commandQueryAt(input));
              // Blur closes the file picker; refocusing inside an `@` query brings it
              // back, as it does for the other pickers. Read the caret a frame later: a
              // click focuses on mousedown, before the caret moves to the click point.
              const textarea = e.currentTarget;
              const focusedValue = textarea.value;
              requestAnimationFrame(() => {
                if (
                  document.activeElement !== textarea ||
                  textarea.value !== focusedValue
                )
                  return;
                syncTriggersAtCaret(
                  input,
                  textarea.selectionStart ?? focusedValue.length,
                );
              });
            }}
            onBlur={() => {
              scheduleReserveRef.current?.();
              setShortcutContext('composerFocused', false);
              if (!modelPickerOpen) closeAll?.();
              // The file picker is portaled out of the composer, so it no
              // longer hides with it; close it like the other pickers.
              setMentionQuery(null);
              setPullRequestQuery(null);
            }}
            onChange={(e) => {
              if (startPending) return;
              // Typing supersedes a caret restore a menu choice queued.
              mentionGeneration.current += 1;
              const next = childReply
                ? e.target.value
                : reconcileComposerDisplay(
                    input,
                    e.target.value,
                    e.target.selectionEnd ?? undefined,
                  );
              onInputChange(next);
              const caret = e.target.selectionStart ?? e.target.value.length;
              lastSyncedCaret.current = { value: next, caret };
              updateFromInput?.(next, commandQueryAt(next, caret));
              syncMentionQuery(next, caret);
              syncPullRequestQuery(next, caret);
            }}
            onSelect={(e) => {
              // Moving the caret (arrows, a click, a tap) re-reads the triggers,
              // so a menu never acts on a word the caret has left.
              if (startPending || isComposing.current) return;
              const textarea = e.currentTarget;
              if (textarea.selectionStart !== textarea.selectionEnd) return;
              const caret = textarea.selectionStart;
              const last = lastSyncedCaret.current;
              if (last && last.value === input && last.caret === caret) return;
              if (document.activeElement !== textarea) return;
              syncTriggersAtCaret(input, caret);
            }}
            onPaste={(event) => {
              if (startPending) {
                event.preventDefault();
                return;
              }
              if (editingQueue) return;
              const files = filesFromDataTransfer(event.clipboardData);
              if (files.length === 0) return;
              if (childReply && !selectAttachmentFiles) {
                if (!event.clipboardData.getData('text/plain'))
                  event.preventDefault();
                return;
              }
              event.preventDefault();
              void selectAttachmentFiles?.(files);
            }}
            onDragOver={(event) => {
              if (startPending) return;
              if (
                !event.dataTransfer.types.includes(
                  CONVERSATION_REFERENCE_DRAG_TYPE,
                )
              )
                return;
              const conversationId = event.dataTransfer.getData(
                CONVERSATION_REFERENCE_DRAG_TYPE,
              );
              const candidate = draggedConversationReference(
                conversationId,
                mentionRequestScope,
              );
              if (
                (!conversationId || candidate) &&
                !sessionReferenceBlockReason({
                  value: input,
                  conversationId: conversationId || '__dragged__',
                  activeConversationId,
                  authority: mentionAuthority,
                  isCurrent: mentionRequestScope?.isCurrent,
                })
              )
                event.preventDefault();
            }}
            onDrop={(event) => {
              if (startPending) {
                event.preventDefault();
                return;
              }
              const conversationId = event.dataTransfer.getData(
                CONVERSATION_REFERENCE_DRAG_TYPE,
              );
              if (!conversationId) return;
              event.preventDefault();
              // An Activity or inbox row this window is dragging from the
              // same Station access scope.
              const candidate = draggedConversationReference(
                conversationId,
                mentionRequestScope,
              );
              endConversationReferenceDrag();
              if (!candidate) return;
              const reason = sessionReferenceBlockReason({
                value: input,
                conversationId,
                activeConversationId,
                authority: mentionAuthority,
                isCurrent: mentionRequestScope?.isCurrent,
              });
              if (reason) return;
              const next = appendComposerSessionReference(input, {
                label: candidate.title || 'Conversation',
                conversationId,
                projectSlug: candidate.projectSlug,
                authority: mentionAuthority!,
              });
              onInputChange(next);
              updateFromInput?.(next, commandQueryAt(next));
              textareaRef.current?.focus();
            }}
            onKeyDown={async (e) => {
              if (editingQueue) return;
              if (isComposing.current || isComposingKeyEvent(e)) return;
              if (e.defaultPrevented) return;
              if (startPending && e.key !== 'Enter') return;

              if (
                !startPending &&
                mentionAutocompleteOpen &&
                (e.key === 'ArrowDown' ||
                  e.key === 'ArrowUp' ||
                  (e.key === 'Enter' && !e.shiftKey))
              ) {
                const handled =
                  mentionKeyboardController.current?.(
                    e.key as 'ArrowDown' | 'ArrowUp' | 'Enter',
                  ) ?? false;
                if (handled || e.key !== 'Enter') {
                  e.preventDefault();
                  return;
                }
              }

              if (
                menuListboxOpen &&
                (e.key === 'ArrowDown' ||
                  e.key === 'ArrowUp' ||
                  ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey))
              ) {
                const handled =
                  menuKeyboardController.current?.(e.key as AutocompleteKey) ??
                  false;
                if (handled) {
                  e.preventDefault();
                  return;
                }
              }

              const suggestionShortcut =
                suggestion &&
                !e.currentTarget.value &&
                !e.shiftKey &&
                !e.ctrlKey &&
                !e.altKey &&
                !e.metaKey;
              if (
                suggestionShortcut &&
                (e.key === 'Tab' || e.key === 'ArrowRight')
              ) {
                e.preventDefault();
                acceptSuggestion('insert');
                return;
              }

              if (isPortableDraftShortcut(e)) {
                e.preventDefault();
                setPortableDraftsOpen(true);
                return;
              }

              if (
                !e.shiftKey &&
                e.currentTarget.selectionStart === e.currentTarget.selectionEnd
              ) {
                const cursor = e.currentTarget.selectionStart;
                const adjacentMention = composerTokens.find((mention) => {
                  if (e.key === 'Backspace')
                    return cursor === mention.displayEnd;
                  if (e.key === 'Delete')
                    return cursor === mention.displayStart;
                  if (e.key === 'ArrowLeft')
                    return (
                      cursor > mention.displayStart &&
                      cursor <= mention.displayEnd
                    );
                  if (e.key === 'ArrowRight')
                    return (
                      cursor >= mention.displayStart &&
                      cursor < mention.displayEnd
                    );
                  return false;
                });
                if (adjacentMention) {
                  e.preventDefault();
                  if (e.key === 'Backspace' || e.key === 'Delete') {
                    const next = `${input.slice(0, adjacentMention.canonicalStart)}${input.slice(adjacentMention.canonicalEnd)}`;
                    onInputChange(next);
                    updateFromInput?.(next, commandQueryAt(next));
                  }
                  const nextCursor =
                    e.key === 'ArrowRight'
                      ? adjacentMention.displayEnd
                      : adjacentMention.displayStart;
                  requestAnimationFrame(() =>
                    textareaRef.current?.setSelectionRange(
                      nextCursor,
                      nextCursor,
                    ),
                  );
                  return;
                }
              }

              if (
                e.key === 'Escape' &&
                (suggestionShortcut ||
                  commandQuery !== null ||
                  modelQuery !== null ||
                  mentionQuery !== null ||
                  pullRequestQuery !== null)
              ) {
                // Dismiss only the composer's active suggestion or menu. The
                // dock must stay open even before a menu attaches its own
                // keyboard listener (#6692).
                e.preventDefault();
                e.stopPropagation();
                if (suggestionShortcut) {
                  acceptSuggestion('dismiss');
                } else {
                  closeAll?.();
                  setMentionQuery(null);
                  setPullRequestQuery(null);
                }
                return;
              }

              if (e.key === 'Tab' && !e.shiftKey) return;

              if (onHistoryUp && e.key === 'ArrowUp' && !input.includes('\n')) {
                e.preventDefault();
                onHistoryUp();
                return;
              }

              if (
                onHistoryDown &&
                e.key === 'ArrowDown' &&
                !input.includes('\n')
              ) {
                e.preventDefault();
                onHistoryDown();
                return;
              }

              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.altKey &&
                (e.ctrlKey || e.metaKey || returnSends)
              ) {
                e.preventDefault();
                if (workspaceRefused && !startPending && !isOverLimit) {
                  await onStartNewChat?.(input, attachments);
                } else if (
                  (input.trim() ||
                    hasQuotedContext ||
                    attachments.length > 0) &&
                  !isOverLimit &&
                  !sendBlockedReason &&
                  !disabled
                )
                  await submit();
              }
            }}
            onCompositionStart={() => {
              isComposing.current = true;
            }}
            onCompositionEnd={() => {
              isComposing.current = false;
            }}
            style={
              {
                '--composer-font-size': scaledPx(fontSize),
                resize: 'none',
                minHeight: 0,
              } as React.CSSProperties
            }
          />
          {suggestion && (
            <fieldset
              className="chat-suggestion"
              aria-label="Suggested next prompt"
              style={
                {
                  '--composer-font-size': scaledPx(fontSize),
                } as React.CSSProperties
              }
            >
              <Button
                variant="ghost"
                className="chat-suggestion__insert"
                aria-label={`Insert suggestion: ${suggestion.text}`}
                title="Insert suggestion"
                onClick={() => acceptSuggestion('insert')}
              >
                <SparkleGlyph />
                <span dir="auto">{suggestion.text}</span>
                {!coarsePointer && !isMobile && <Keycap>Tab</Keycap>}
              </Button>
              <Button
                variant="ghost"
                className="chat-suggestion__dismiss"
                aria-label="Dismiss suggestion"
                title="Dismiss suggestion (Esc)"
                onClick={() => acceptSuggestion('dismiss')}
              >
                <CloseGlyph />
              </Button>
            </fieldset>
          )}
          {isOverLimit && (
            <div className="chat-input__attachment-error" role="alert">
              {overLimitBy.toLocaleString('en-US')} characters over the limit
              &mdash; remove that many to send
            </div>
          )}
          {voiceState === 'error' && voiceError && (
            <div className="chat-input__attachment-error" role="alert">
              {voiceError}
            </div>
          )}
        </ComposerMessageField>
        <div className="chat-controls-row">
          {!phoneCompact && (!childReply || modelSupportsAttachments) && (
            <React.Suspense fallback={null}>
              <FileAttachmentInput
                attachments={attachments}
                onFilesSelected={selectAttachmentFiles ?? (async () => {})}
                // A running turn does not disable the paperclip: files join the
                // draft for the next message (`busyAttachmentReason` says why
                // they cannot steer or queue). Only a composer that cannot
                // take input at all, or a model that takes nothing, refuses.
                disabled={attachDisabled}
                disabledDescriptionId={pendingDescription}
                supportsImages={modelSupportsAttachments}
                supportsFiles={fileAttachmentsSupported}
                unavailableReason={attachUnavailable}
                onUnavailable={onAttachUnavailable}
              />
            </React.Suspense>
          )}
          {/* A phone row has one voice control: Talk folds behind the mic. */}
          <ComposerVoice
            fold={phoneCompact && Boolean(onVoiceStart && onVoiceStop)}
            call={voiceCall}
          >
            {(call) =>
              voiceState !== undefined &&
              onVoiceStart &&
              onVoiceStop &&
              // Typing beside a recording must not take its Stop away.
              (!phoneCompact ||
                (!hasSendableDraft && !suggestion) ||
                voiceState === 'listening' ||
                voiceState === 'transcribing') && (
                <VoiceOrb
                  // A press still checking the Station belongs to its chat.
                  key={sessionId}
                  state={voiceState}
                  supported={voiceSupported ?? false}
                  unsupportedReason={voiceUnsupportedReason}
                  // Dictation only writes the draft, so a running turn is no
                  // reason to refuse it.
                  disabled={
                    startPending || (disabled && !allowDraftWhileDisabled)
                  }
                  onStart={onVoiceStart}
                  onStop={onVoiceStop}
                  onCancel={onVoiceCancel}
                  rightAnchored={phoneCompact}
                  call={call}
                />
              )
            }
          </ComposerVoice>
          {!phoneCompact &&
            !startPending &&
            (secondaryActions ? (
              <ComposerActionsMenu
                {...secondaryActions}
                onStartMention={
                  mentionAutocompleteAvailable ? startMention : undefined
                }
              />
            ) : (
              secondaryActionsPending && (
                <span
                  aria-hidden="true"
                  className="composer-actions-menu__held"
                  style={{ flex: 'none', inlineSize: 44, blockSize: 44 }}
                />
              )
            ))}
          {!startPending && (
            <React.Suspense fallback={null}>
              <PortableDraftsMenu
                textOnly={!!childReply}
                hideTrigger={isMobile || coarsePointer}
                input={input}
                quotes={quoteContext}
                attachments={attachments}
                open={portableDraftsOpen}
                onOpenChange={setPortableDraftsOpen}
                onRestore={(draft) => {
                  onRestorePortableDraft?.(
                    draft.text,
                    draft.attachments,
                    draft.quotes,
                  );
                }}
              />
            </React.Suspense>
          )}
          {!startPending && (isMobile || coarsePointer) && !phoneCompact && (
            <ActionOverflowMenu
              label="More draft options"
              actions={[
                {
                  key: 'drafts',
                  label: 'Saved drafts',
                  onSelect: () => setPortableDraftsOpen(true),
                },
                ...(input
                  ? [
                      {
                        key: 'clear',
                        label: 'Clear message',
                        onSelect: onClearInput,
                      },
                    ]
                  : []),
              ]}
            />
          )}
          {!startPending && input && !isMobile && !coarsePointer && (
            <ComposerIconAction
              label="Clear message"
              className="chat-input__clear"
              onClick={onClearInput}
            >
              <TrashGlyph className="chat-input__send-glyph" />
            </ComposerIconAction>
          )}
          {queuedRetryNotice && (
            <span className="chat-input__queued-retry-actions">
              {queuedRetryNotice.confirm ? (
                <button
                  type="button"
                  aria-describedby={queuedRetryDescriptionId}
                  {...queuedDiscard.triggerProps}
                >
                  Discard…
                </button>
              ) : (
                <button
                  type="button"
                  aria-describedby={queuedRetryDescriptionId}
                  onClick={queuedRetryNotice.onDiscard}
                >
                  Discard
                </button>
              )}
              <span id={queuedRetryDescriptionId} className="sr-only">
                {queuedRetryNotice.text}
              </span>
            </span>
          )}
          <span className="chat-controls-row__spacer" />
          {contextMeter}
          {!phoneCompact && autopilot}
          {(onModelOpen || childReply || model || setupAgentLabel) && (
            <div className="composer-choices chat-input__settings">
              <AgentModelChip
                buttonRef={modelButtonRef}
                agentMark={agentIcon}
                engineId={
                  agentIcon && sameEngineMark(agentIconEngine, sessionEngineId)
                    ? undefined
                    : sessionEngineId
                }
                // The trigger shows the model without its route
                // ("zai-coding-plan/GLM-5.4" reads "GLM-5.4"), as the start
                // composer and the chat header do; the accessible name, the
                // description and the picker keep it whole.
                model={shortModelLabel(
                  modelLabel,
                  availableModels.map((option) => modelOptionLabel(option)),
                )}
                effort={effortLabel}
                label={modelAccessibleLabel}
                description={modelDescription}
                // The move shows on the closed trigger; a next-turn move has
                // its own notice above the draft instead.
                notice={
                  agentEngineMove && !agentEngineMove.nextTurn
                    ? 'Default differs'
                    : undefined
                }
                safety={
                  showApprovalMode &&
                  (approval.displayedMode === 'never' ||
                    approval.hasPendingState ||
                    approvalModeOverride?.state === 'requested')
                    ? approval.approvalLabel
                    : undefined
                }
                open={modelPickerOpen}
                disabled={!onModelOpen}
                onOpen={() => {
                  modelReturnDraft.current =
                    textareaRef.current === document.activeElement
                      ? textareaRef.current
                      : null;
                  onModelOpen?.();
                }}
              />
            </div>
          )}
          {/* On a phone Send and the mode picker take no room until there is
              something to send, so Stop sits after them, at the row's edge,
              and typing never moves it. Desktop keeps Stop first; its mode
              picker also waits for a draft. */}
          <div
            className="chat-input__send-group"
            data-stop-placement={isMobile ? 'trailing' : undefined}
          >
            {turnInFlight && onCancel && !stopInActivity && !isMobile && (
              <ConversationStopControl
                onCancel={onCancel}
                stopPending={stopPending}
              />
            )}
            {queueToolbarRef && (
              <div className="chat-input__queue-slot" ref={queueToolbarRef} />
            )}
            <div
              className="chat-input__submit-controls"
              data-follow-up-mode={
                compactSendMode || phoneWhisperMode
                  ? steeringSelected
                    ? 'steer'
                    : 'queue'
                  : undefined
              }
              aria-hidden={hideMobileSubmit || undefined}
              data-concealed={hideMobileSubmit || undefined}
            >
              {!phoneWhisperMode && sendModeButton}
              {withRoom(
                <button
                  type="button"
                  onPointerDown={(event) => {
                    const textarea = textareaRef.current;
                    sendPointerDraft.current =
                      event.button === 0 && textarea === document.activeElement
                        ? textarea
                        : null;
                  }}
                  onClick={async (event) => {
                    const draft = sendPointerDraft.current;
                    sendPointerDraft.current = null;
                    if (
                      event.detail > 0 &&
                      draft &&
                      draft === textareaRef.current &&
                      draft !== document.activeElement
                    ) {
                      draft.focus({ preventScroll: true });
                    }
                    if (suggestion) {
                      acceptSuggestion('send');
                    } else if (workspaceRefused && !isOverLimit) {
                      await onStartNewChat?.(input, attachments);
                    } else if (
                      (input.trim() ||
                        hasQuotedContext ||
                        attachments.length > 0) &&
                      !isOverLimit
                    ) {
                      await submit();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (
                      !disabled &&
                      e.key === 'Enter' &&
                      !isOverLimit &&
                      (workspaceRefused ||
                        input.trim() ||
                        hasQuotedContext ||
                        attachments.length > 0)
                    ) {
                      e.preventDefault();
                      if (workspaceRefused) {
                        void onStartNewChat?.(input, attachments);
                      } else {
                        void submit();
                      }
                    }
                  }}
                  disabled={
                    editingQueue ||
                    disabled ||
                    (!!submission && !input.trim()) ||
                    waitingForUploads ||
                    isOverLimit ||
                    !!submitAction?.locked ||
                    !!sendBlockedReason ||
                    (workspaceRefused
                      ? !onStartNewChat
                      : !suggestion &&
                        !input.trim() &&
                        !hasQuotedContext &&
                        attachments.length === 0)
                  }
                  tabIndex={hideMobileSubmit ? -1 : 0}
                  data-suggestion={suggestion ? true : undefined}
                  aria-label={
                    suggestion
                      ? 'Send suggestion'
                      : workspaceRefused
                        ? 'Start new chat'
                        : sendLabel
                  }
                  data-submit-action={submitAction ? 'continuation' : undefined}
                  aria-describedby={
                    pendingDescription ??
                    (sendBlockedReason
                      ? `composer-attachment-send-gate-${sessionId}`
                      : undefined)
                  }
                  title={
                    workspaceRefused
                      ? 'Start new chat'
                      : suggestion
                        ? 'Send suggestion'
                        : (sendBlockedReason ?? sendLabel)
                  }
                  className={`send-button chat-input__send-btn ${
                    sendReady || suggestion
                      ? 'chat-input__send-btn--active'
                      : 'chat-input__send-btn--inactive'
                  }`}
                >
                  <SendGlyph className="chat-input__send-glyph" />
                  {!compactSendMode && !suggestion && (
                    <span className="chat-input__send-label">{sendLabel}</span>
                  )}
                </button>,
              )}
            </div>
            {turnInFlight &&
              onCancel &&
              !stopInActivity &&
              isMobile &&
              !phoneWhisperStop && (
                <ConversationStopControl
                  onCancel={onCancel}
                  stopPending={stopPending}
                />
              )}
          </div>
          {sendModeOpen && !canSteer && showSendMode && (
            <ResponsiveDialogSurface
              layer="popover"
              preserveComposerFocus
              composerTextareaRef={textareaRef}
              ariaLabel="Send mode"
              onClose={() => setSendModeOpen(false)}
              overlayClassName="composer-popover-overlay composer-popover-overlay--end"
              panelClassName="composer-popover-panel"
            >
              <Button
                variant="ghost"
                className="chat-input__mode-option"
                disabled
              >
                Steer this turn
              </Button>
              <p role="status" className="chat-input__mode-note">
                {queuesFiles
                  ? 'Messages with attachments are queued.'
                  : (busySteeringUnavailableReason ??
                    'Steering unavailable for this draft')}
              </p>
            </ResponsiveDialogSurface>
          )}
        </div>
        {turnInFlight &&
          followUpPresentation?.effect &&
          hasSendableDraft &&
          ((followUpPresentation.showEffect && steeringSelected) ||
            (busyFollowUp !== 'steer' && sendMode === 'steer')) && (
            <small className="chat-follow-up-effect" role="status">
              {busyFollowUp === 'steer'
                ? followUpPresentation.effect
                : (busySteeringUnavailableReason ??
                  'Steering unavailable for this draft')}
            </small>
          )}
        {/* The composer clips what overflows it in a short dock, which is
            the only dock that shows this Discard…. Its question opens as the
            composer's own popover (a sheet on a phone): above everything,
            after the button in reading order, Escape or a tap outside keeps
            the message. */}
        {queuedRetryNotice?.confirm && queuedDiscard.open && (
          <ResponsiveDialogSurface
            layer="popover"
            role="alertdialog"
            ariaLabel="Discard this message?"
            onClose={queuedDiscard.confirmProps.onKeep}
            anchorRef={queuedDiscard.triggerProps.ref}
            overlayClassName="composer-popover-overlay composer-popover-overlay--start"
            panelClassName="composer-popover-panel chat-input__queued-retry-confirm"
          >
            <UnconfirmedDiscardConfirm
              {...queuedDiscard.confirmProps}
              onConfirm={() => {
                queuedDiscard.close();
                queuedRetryNotice.onDiscard();
              }}
            />
          </ResponsiveDialogSurface>
        )}
      </div>
    </div>
  );
}

/** Child instructions are addressed to a specific live turn. Their
 * delivery owner supplies the submission; the editor shares the chat capsule. */
export function ChildInstructionForm({
  name,
  editorId,
  run,
  images,
  voice,
  text,
  onChange,
  sending,
  onSubmit,
}: {
  name: string;
  editorId: string;
  run?: ChildReplyRun;
  images?: ChildImageControls;
  voice?: StartComposerVoice;
  text: string;
  onChange(value: string): void;
  sending: boolean;
  onSubmit?: () => Promise<void>;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const { chatFontSize } = useDeviceSettings();
  if (run)
    return (
      <ChatInputArea
        childReply
        agentLabel={run.engineLabel ?? 'Subagent'}
        agentIcon={<AgentIcon agent={{ name }} size={18} />}
        executionEngineId={run.engineId}
        currentModel={run.model}
        textareaRef={textareaRef}
        input={text}
        onInputChange={onChange}
        onClearInput={() => onChange('')}
        onRestorePortableDraft={onChange}
        {...images}
        fileAttachmentsSupported={false}
        onSend={async () => {
          await onSubmit?.();
        }}
        disabled={sending || !onSubmit}
        allowDraftWhileDisabled={!sending && !onSubmit}
        turnInFlight
        fontSize={chatFontSize ?? 14}
        dockHeight={window.innerHeight}
        voiceState={voice?.state}
        voiceSupported={voice?.supported}
        voiceUnsupportedReason={voice?.unsupportedReason}
        voiceError={voice?.error}
        onVoiceStart={voice?.onStart}
        onVoiceStop={voice?.onStop}
        onVoiceCancel={voice?.onCancel}
      />
    );
  const ready = !!text.trim() && !!onSubmit && !sending;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void onSubmit?.();
      }}
    >
      <label htmlFor={editorId}>Send to {name}</label>
      <textarea
        id={editorId}
        aria-label={`Send to ${name}`}
        className="editor-textarea"
        rows={3}
        value={text}
        disabled={sending}
        onChange={(event) => onChange(event.target.value)}
        maxLength={CHAT_INPUT_MAX_CHARS}
      />
      <Button
        type="submit"
        className="tap-target"
        disabled={!ready}
        pending={sending}
      >
        Send
      </Button>
    </form>
  );
}
