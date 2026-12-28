import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { ProjectChatApprovalDefault } from '@kontourai/station-contracts/project-chat-defaults';
import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import type { STTState } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { AfterFirstView } from '../../app-shell/AfterFirstView';
import type { AgentData } from '../../contexts/AgentsContext';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { useAgentModelLabel } from '../../hooks/useAgentModelLabel';
import { useChatPaneFileDrop } from '../../hooks/useChatPaneFileDrop';
import { useFileAttachment } from '../../hooks/useFileAttachment';
import { useDockSlotDevice } from '../../hooks/useIsMobile';
import {
  composerReturnSends,
  isComposerSubmitKey,
} from '../../lib/composerReturnKey';
import { answerForReload, type LostByReload } from '../../lib/reload-loses';
import { textIsKept } from '../../lib/text-is-kept';
import { holdTyping, takeTypingBack } from '../../lib/typing-ahead';
import type { ApprovalMode } from '../../utils/approvalMode';
import { filesFromDataTransfer } from '../../utils/attachment-file-transfer';
import {
  MODEL_NOT_REPORTED,
  modelOptionLabel,
  type SelectableModel,
} from '../../utils/modelCapabilities';
import { ActionOverflowMenu, type OverflowAction } from '../ActionOverflowMenu';
import { isEngineProvenanceAgent } from '../agent-provenance';
import { Button } from '../Button';
import { ComposerChoice } from '../ComposerChoice';
import { ComposerRunControl } from '../ComposerRunControl';
import { InfoTip } from '../InfoTip';
import { AgentIcon } from '../icons/AgentIcon';
import { resolveBrandKey } from '../icons/BrandIcon';
import {
  ArrowDownGlyph,
  CloseGlyph,
  LockGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import { displayableProjectIcon, ProjectIcon } from '../icons/ProjectIcon';
import { LazyBoundary, noCard } from '../LazyBoundary';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
  Skeleton,
  SkeletonBlock,
} from '../state';
import { CHECKING_AGENT, CheckingAgent } from './CheckingAgent';
import type { CompleteCheck } from './KeptStartNotice';
import { StartApprovalSummary } from './StartApprovalSummary';
import { PENDING_START_DRAFT_REASON } from './startChatSelection';
import {
  type KeptEnd,
  type KeptPress,
  type KeptStart,
  STARTS_WHEN_READY,
  useKeptStart,
} from './useKeptStart';
import { useRestingLine } from './useRestingLine';
import './StartComposer.css';

const loadVoiceOrb = () =>
  import('../voice/VoiceOrb').then(({ VoiceOrb }) => ({ default: VoiceOrb }));
const loadStartDictation = () => import('./StartDictation');
const loadRemoteStartModel = () => import('./RemoteStartModel');
const loadKeptStartNotice = () => import('./KeptStartNotice');
/** Between leaving the field and the press on Start that caused it. */
const JUST_LEFT_MS = 700;
/** A press on Start that begins something shows as pending well before. */
const NOTHING_BEGAN_MS = 400;
const pendingMic = <Skeleton variant="circle" width="44px" height="44px" />;
const WORKSPACE_LABELS: Record<WorkspaceIsolationMode, string> = {
  shared: 'The folder',
  worktree: 'Separate copy',
};

export function RemovableStartChip({
  label,
  removeLabel,
  onRemove,
  disabled,
  className,
}: {
  label: string;
  removeLabel: string;
  onRemove: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`start-composer__chip start-composer__chip--removable${className ? ` ${className}` : ''}`}
    >
      <span className="start-composer__chip-text">{label}</span>
      <button
        type="button"
        className="start-composer__chip-remove"
        aria-label={removeLabel}
        disabled={disabled}
        onClick={onRemove}
      >
        <CloseGlyph />
      </button>
    </span>
  );
}

/**
 * Files for the new chat's first message. They are handed to the chat Start
 * opens, which stages them under the engine and Model it runs (the same
 * intake, limits and image check as a reply), so nothing here guesses what
 * that engine accepts.
 */
export interface StartComposerFiles {
  list: readonly File[];
  onAdd: (files: File[]) => void;
  onRemove: (index: number) => void;
}

const loadStartFileThumbnail = () => import('./StartFileThumbnail');

/** Dictation into the prompt; the same control the chat composer offers. */
export interface StartComposerVoice {
  state: STTState;
  supported: boolean;
  unsupportedReason?: string;
  error?: string;
  onStart: () => void;
  onStop: () => void;
  /** Discards a recording without adding its words. */
  onCancel?: () => void;
}

/**
 * Dictation the mic's own chunk runs, for a surface whose first paint should
 * not wait for it. Words are appended to the draft as it reads on arrival.
 */
export interface StartComposerDictation {
  readDraft: () => string;
  onDraft: (next: string) => void;
  /** Keeps a recording under way while another composer has the screen. */
  hidden?: boolean;
}

// The chat composer's picker list (FileAttachmentInput): images, including
// HEIF some pickers do not class as image/*, and the document types.
const START_FILE_ACCEPT = 'image/*,.heic,.heif,.pdf,.txt,.csv,.md,.json';

function StartAttachButton({
  onAdd,
  disabled,
  disabledReason,
}: {
  onAdd: (files: File[]) => void;
  disabled?: boolean;
  disabledReason?: string;
}) {
  const { fileInputRef, attachButtonRef, handleFileSelect, openFilePicker } =
    useFileAttachment({
      onFilesSelected: (files) => {
        if (!disabled) onAdd(files);
      },
    });
  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={START_FILE_ACCEPT}
        onChange={handleFileSelect}
        disabled={disabled}
        hidden
      />
      <button
        type="button"
        ref={attachButtonRef}
        className="start-composer__tool"
        aria-label="Attach files"
        title="Attach files"
        disabled={disabled}
        aria-describedby={disabled ? disabledReason : undefined}
        onClick={openFilePicker}
      >
        <svg
          aria-hidden="true"
          focusable="false"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
        </svg>
      </button>
    </>
  );
}

/**
 * The Agent chip. `loading` until the start path can say which Agent and
 * Model it will use; a chip never shows a guess (label vs derivation).
 */
export type StartAgentChip =
  | { status: 'loading'; retry?: (() => void) | null }
  /** What a start needs could not be read; it is asked for again by itself. */
  | { status: 'failed'; words: string }
  | {
      status: 'ready';
      /** Absent when this context has no Agent to offer. */
      agent?: AgentData;
      /** The Agent the person counts on, while the list doesn't have it. */
      agentName?: string;
      /**
       * The resolver's Model label. The resolver's "no model" literal is a
       * gap, not a Model: the chip then names the Agent alone.
       */
      modelLabel?: string;
      /**
       * The models this Agent offers, so a `route/model` label keeps its
       * route when another of them has the same name.
       */
      offeredModels?: readonly Pick<
        SelectableModel,
        'id' | 'originalId' | 'name' | 'catalogRoute'
      >[];
      /** The reasoning effort this start requests; absent for the engine default. */
      effortLabel?: string;
      executionAgentId?: string;
      /** Catalog entry for the selected execution engine, including overrides. */
      executionAgent?: AgentData;
      environmentId?: string;
      onChooseModel?: (agent: AgentData, model: SelectableModel) => void;
      /** The Agent shown needs setup before Start can use it. */
      needsSetup: boolean;
      /** Why this Model, when a `last-used` Project chose or could not use one. */
      modelNote?: string;
      /** The selected Project's approval layer, as the server resolved it. */
      approvalProjectDefault?: ProjectChatApprovalDefault;
      /** A Project is selected but that layer could not be read. */
      approvalProjectDefaultUnavailable?: boolean;
      /** This start's own approval pick, if one was made. */
      approvalPick?: ApprovalMode;
      approvalConnections?: Parameters<
        typeof StartApprovalSummary
      >[0]['acpConnections'];
      /** Present: the Permissions chip is a picker for `approvalPick`. */
      onApprovalPick?: (mode: ApprovalMode) => void;
      autopilot?: Parameters<typeof StartApprovalSummary>[0]['autopilot'];
    };

/** The project chip: the context the start runs in. */
export type StartProjectChip =
  | { status: 'loading' }
  | {
      status: 'ready';
      label: string;
      /** The project's accent (the sidebar's), absent for No project. */
      accent?: string;
      /** The project icon, when its stored value is displayable. */
      icon?: string;
      isGlobal: boolean;
      /** The folder the chat runs in, as the project menu also states. */
      folder?: string;
      folderTitle?: string;
      folderIsHelp?: boolean;
    };

export interface StartContextItem {
  id: string;
  label: string;
  detail: string;
  selected: boolean;
}

/** The compact text box grows with its text up to this many lines. */
const COMPACT_MAX_LINES = 5;

/**
 * Agent & model with the start actions, as one unit on the tools' row:
 * Agent & model gives its width up instead of wrapping. Only what cannot give
 * width up (a removable chip's words, a longer start action) moves the unit
 * to a second row, whole, so Start is never left alone under the model it
 * starts. First-run Home stacks every control in the bar itself and takes no
 * unit.
 */
function StartRunGroup({
  stacked,
  children,
}: {
  stacked: boolean;
  children: ReactNode;
}) {
  return stacked ? (
    children
  ) : (
    <div className="start-composer__run">{children}</div>
  );
}

function clearFittedSize(element: HTMLTextAreaElement) {
  element.style.removeProperty('height');
  element.style.removeProperty('overflow-y');
}

function fitCompactTextarea(element: HTMLTextAreaElement) {
  element.style.height = 'auto';
  const content = element.scrollHeight;
  // Not laid out (hidden, or no layout engine): leave the CSS size alone.
  if (!content) {
    clearFittedSize(element);
    return;
  }
  const style = getComputedStyle(element);
  const px = (value: string) => Number.parseFloat(value) || 0;
  const lineHeight = px(style.lineHeight) || px(style.fontSize) * 1.2 || 20;
  const padding = px(style.paddingTop) + px(style.paddingBottom);
  const border = px(style.borderTopWidth) + px(style.borderBottomWidth);
  // border-box: the height includes padding and border; scrollHeight has
  // the padding but not the border.
  // As far as the box's own styles let it grow, the way a browser would.
  const max =
    px(style.maxHeight) || lineHeight * COMPACT_MAX_LINES + padding + border;
  const wanted = content + border;
  element.style.height = `${Math.min(wanted, max)}px`;
  element.style.overflowY = wanted > max ? 'auto' : 'hidden';
}

/**
 * The one way to start a chat (Home, inline, and the dock's draft): a text
 * box, an Agent chip, a project chip, an overflow for the rarer options, and
 * Start. Both surfaces render this component over `useStartSelection`, so the
 * chips mean the same thing and remember the same way on each; what differs
 * is only what Start hands the dock (`HomeStartComposer`) or starts in place
 * (`NewChatModal`).
 *
 * The chips sit in their own group, apart from Start (the button cap): a
 * chip is a choice, Start is the one action.
 */
/**
 * Whether an Agent has initials of its own for a mark. An older Station does
 * not say who made one; one that only carries its engine's name is the
 * engine's own.
 */
function madeByPerson(agent: AgentData): boolean {
  return (
    agent.slug !== 'station' &&
    !isEngineProvenanceAgent(agent) &&
    agent.name !== (agent.engineId && engineDisplayLabel(agent.engineId)) &&
    !resolveBrandKey(agent.name.toLowerCase())
  );
}

export function StartComposer({
  prompt,
  placeholder = 'Tell Station what you want done…',
  onPromptChange,
  textareaRef,
  compact = false,
  layout = 'hero',
  heading,
  headingLevel = 2,
  firstRun = false,
  hideLocation = false,
  lede,
  agent,
  onOpenAgents,
  onOpenModel,
  modelRow,
  closeRunSetupForModel,
  modelChips,
  project,
  onOpenProject,
  onClearProject,
  projectFixed = false,
  stationControl,
  workspace,
  overflowActions,
  memory,
  skill,
  contextItems,
  onToggleContextItem,
  canStart: startAllowed,
  checking = false,
  checkingLabel,
  kept,
  cannotBecause,
  signingIn,
  textHasRoom,
  onKept,
  onKeptEnd,
  pending: starting,
  promptReadOnly,
  onStart,
  startAction,
  signInFirst = false,
  startLabel = 'Start',
  startBlockedReason,
  startUnavailableReason,
  hideHeading = false,
  rest,
  keepOpen = false,
  atRest,
  menuOpen = false,
  notice = null,
  note,
  suggestion,
  files,
  voice,
  children,
}: {
  prompt: string;
  placeholder?: string;
  onPromptChange: (value: string) => void;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  /** One line, above a page of work (Home with work). */
  compact?: boolean;
  /**
   * Home and New Chat share the inline Project heading and Station footer.
   * `draft` supplies the dock's compact spacing.
   */
  layout?: 'hero' | 'draft';
  heading?: string;
  headingLevel?: 1 | 2;
  /** One sentence under the heading: what Station found on first run. */
  lede?: string;
  /**
   * The first-run Home's arrangement: the project chip sits in the composer
   * bar beside attach and voice, and on a phone the bar stacks into full-width
   * rows (project, engine, Start).
   */
  firstRun?: boolean;
  /** Leave out the "Runs on …" row (nothing else can be chosen). */
  hideLocation?: boolean;
  agent: StartAgentChip;
  onOpenAgents: (trigger: HTMLElement) => void;
  onOpenModel?: (trigger: HTMLElement) => void;
  modelRow?: (
    control: ReactNode,
    pickerAnchor: (trigger: HTMLElement) => HTMLElement,
  ) => ReactNode;
  closeRunSetupForModel?: boolean;
  modelChips?: ReactNode;
  workspace?: {
    mode: WorkspaceIsolationMode;
    lockedReason?: string;
    unavailableReason?: string;
    /** The reason in a few words, for the menu beside the choice. */
    unavailableHint?: string;
    onChange: (mode: WorkspaceIsolationMode) => void;
  };
  project: StartProjectChip;
  onOpenProject: (trigger: HTMLElement) => void;
  onClearProject?: () => void;
  projectFixed?: boolean;
  stationControl?: ReactNode;
  overflowActions?: readonly OverflowAction[];
  memory?: {
    mode: import('@kontourai/station-contracts/knowledge-memory').InitialChatMemoryMode;
    onRemove: () => void;
  };
  /** A chosen visual skill, removable. */
  skill?: { title: string; onRemove: () => void };
  /** Context handed to this draft, each removable before Start. */
  contextItems?: StartContextItem[];
  onToggleContextItem?: (id: string) => void;
  canStart: boolean;
  /**
   * Only what is still being found out keeps Start off: nothing is missing as
   * far as the box knows. A press on Start is remembered then, and carried out
   * as soon as `canStart` turns true.
   */
  checking?: boolean;
  /** What is being looked at, in the Agent's place (`checkingAgentLabel`). */
  checkingLabel?: string;
  /** Such a press, taken up again from elsewhere; a new object each time. */
  kept?: KeptStart;
  /** Why what such a press was for cannot start, if that is known. */
  cannotBecause?: string;
  /** The person signs in for it: its clock stands still, and nothing is said. */
  signingIn?: boolean;
  /** `false`: the text could not be stored; a reload would lose it. */
  textHasRoom?: boolean;
  /** Such a press begins, ends (`since` is gone) or could not be carried out. */
  onKept?: (now: KeptStart) => void;
  /** How it ended, told once for each. */
  onKeptEnd?: (how: KeptEnd) => void;
  pending: boolean;
  promptReadOnly?: boolean;
  /**
   * `button` is where a question about the start can hang. `kept`: pressed
   * earlier, and carried out by itself now; `false` says that it could not be,
   * `'asked'` that something opened which the person answers first.
   */
  onStart: (button?: HTMLButtonElement | null, kept?: KeptPress) => unknown;
  startAction?: ReactNode;
  /**
   * The chosen engine is installed but not signed in: Start becomes "Sign in
   * and start", and `onStart` opens the sign-in that finishes the start.
   */
  signInFirst?: boolean;
  startLabel?: string;
  /**
   * Why Start cannot be pressed yet, said beside Start (nothing is installed:
   * "Choose an engine above to start"). While it is set there is no engine to
   * run on, so the Agent and Model choices are not offered either.
   */
  startBlockedReason?: string;
  startUnavailableReason?: string;
  /**
   * The page above already says what the person is choosing, so the composer
   * leaves out its own heading and lede (the first-run "Pick what will do the
   * work" cards stand where they would).
   */
  hideHeading?: boolean;
  /**
   * `line`: the box rests as one line (the field, the Project, the Agent and
   * Start) and opens over what follows it, like a menu, so nothing on the page
   * moves. Its caller keeps the line's place (`.start-line`).
   */
  rest?: 'line';
  /** Stays open whatever has the focus: it says something. */
  keepOpen?: boolean;
  /**
   * At rest, in a few words in the Agent's place, what the open box says under
   * itself. So it covers nothing, and nothing moves when it comes or goes.
   */
  atRest?: string;
  /** One of its pickers is up, so it stays as it is. */
  menuOpen?: boolean;
  /** What just happened to Start, on the box's own bottom edge. */
  notice?: AttachedNoticeMessage | null;
  /** One quiet line under the bar: what Start will do when it is unusual. */
  note?: ReactNode;
  /** A first job, over the empty field, which has a line of room for it. */
  suggestion?: ReactNode;
  /** Attach, paste or drop files for the first message. */
  files?: StartComposerFiles;
  voice?: StartComposerVoice | StartComposerDictation | 'pending';
  /** Feedback and setup that belong to this draft. */
  children?: ReactNode;
}) {
  const { coarsePointer } = useDockSlotDevice();
  // The reply composer's submit keys (#4387): Return (per the device setting)
  // and Ctrl/Cmd+Return start the chat, so the first prompt sends the way
  // every later one does.
  const { chatReturnBehavior } = useDeviceSettings();
  const returnSends = composerReturnSends(chatReturnBehavior, coarsePointer);
  const rootRef = useRef<HTMLFormElement>(null);
  const closeRunSetup = useRef<(() => void) | null>(null);
  const pickerAnchor = (trigger: HTMLElement) => {
    if (!closeRunSetupForModel) return trigger;
    const setup = rootRef.current?.querySelector<HTMLElement>(
      '.composer-run-control',
    );
    closeRunSetup.current?.();
    return setup ?? trigger;
  };
  const [fileError, setFileError] = useState<string | null>(null);
  const [starts, setStarts] = useState(0);
  const [dictationError, setDictationError] = useState<string>();
  const ownVoice =
    voice && voice !== 'pending' && 'state' in voice ? voice : undefined;
  const voiceError =
    ownVoice?.state === 'error' ? ownVoice.error : dictationError;
  const drop = useChatPaneFileDrop({
    rootRef,
    enabled: !!files && !starting,
    resetKey: `${project.status === 'ready' ? project.label : ''}|${starting}`,
    reportError: setFileError,
    selectFiles: async (selected) => {
      addFiles(selected);
      fieldRef.current?.focus();
    },
  });
  const ownTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fieldRef = textareaRef ?? ownTextareaRef;
  const leftFieldAt = useRef(0);
  // Not started after all: what was typed since stands behind the message.
  const wasPending = useRef(false);
  const giveTypingBack = useEffectEvent(() => {
    const typed = takeTypingBack();
    if (!typed) return;
    if (typed.text)
      onPromptChange(prompt ? `${prompt}\n${typed.text}` : typed.text);
    if (typed.focus) fieldRef.current?.focus();
  });
  useEffect(() => {
    if (wasPending.current && !starting) giveTypingBack();
    wasPending.current = starting;
  }, [starting]);
  const readyAgent = agent.status === 'ready' ? agent : undefined;
  const [choiceNeeded, setChoiceNeeded] = useState(false);
  const remote =
    readyAgent?.agent &&
    readyAgent.environmentId &&
    readyAgent.environmentId !== 'current' &&
    !readyAgent.executionAgentId &&
    readyAgent.onChooseModel
      ? {
          agent: readyAgent.agent,
          environmentId: readyAgent.environmentId,
          onChoose: readyAgent.onChooseModel,
          onChoiceNeeded: setChoiceNeeded,
          onOpenAgents,
        }
      : undefined;
  const canStart = startAllowed && !remote;
  const keptStart = useKeptStart({
    prompt,
    canStart,
    onStart: (kept) => onStart(startButton.current, kept),
    onWaiting: giveTypingBack,
    signingIn,
    onEnd: onKeptEnd,
    given: kept,
  });
  const [keptNotice, setKeptNotice] = useState<AttachedNoticeMessage | null>(
    null,
  );
  const complete = useRef<CompleteCheck>(null);
  const pending = starting || keptStart.since !== undefined;
  const reportKept = useEffectEvent(() =>
    onKept?.({
      since: keptStart.since,
      ended: keptStart.ended,
      bound: keptStart.bound,
    }),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: reported whenever either changes.
  useEffect(() => reportKept(), [keptStart.since, keptStart.ended]);
  const lostByReload = useEffectEvent((): LostByReload[] => [
    ...(prompt.trim() && !textIsKept(prompt) ? (['text'] as const) : []),
    ...(files?.list.length ? (['files'] as const) : []),
    ...(keptStart.since !== undefined ? (['start'] as const) : []),
  ]);
  useEffect(() => answerForReload(() => lostByReload()), []);
  const addFiles = (added: File[]) => {
    setFileError(null);
    keptStart.end('changed');
    files?.onAdd(added);
  };
  // The press led nowhere (a folder to choose first, a sign-in): the same.
  useEffect(() => {
    if (!starts || pending) return;
    const timer = setTimeout(giveTypingBack, NOTHING_BEGAN_MS);
    return () => clearTimeout(timer);
  }, [starts, pending]);
  // Gone without a chat: nothing may keep the focus.
  useEffect(() => () => void takeTypingBack(), []);
  const nativeContentSizing =
    globalThis.CSS?.supports?.('field-sizing', 'content') ?? false;
  // biome-ignore lint/correctness/useExhaustiveDependencies: prompt is the trigger; the element is read from the ref.
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    if (nativeContentSizing) {
      if (compact && field.style.height) clearFittedSize(field);
      return;
    }
    if (compact) fitCompactTextarea(field);
  }, [compact, prompt, nativeContentSizing]);
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    if (!compact) {
      clearFittedSize(field);
      return;
    }
    if (nativeContentSizing) clearFittedSize(field);
    let disposed = false;
    const refit = () => {
      if (disposed) return;
      if (nativeContentSizing) {
        if (field.style.height) clearFittedSize(field);
      } else fitCompactTextarea(field);
    };
    let width: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      refit();
    });
    observer.observe(field);
    const fonts = field.ownerDocument.fonts;
    fonts?.addEventListener('loadingdone', refit);
    void fonts?.ready.then(refit);
    return () => {
      disposed = true;
      observer.disconnect();
      fonts?.removeEventListener('loadingdone', refit);
    };
  }, [compact, fieldRef, nativeContentSizing]);
  const retryAgents = agent.status === 'loading' && agent.retry;
  const agentName = readyAgent?.agent?.name ?? readyAgent?.agentName;
  const needsModel = Boolean(remote) && choiceNeeded;
  const effort = remote ? undefined : readyAgent?.effortLabel;
  const agentModel = remote
    ? choiceNeeded
      ? 'Choose a model'
      : undefined
    : readyAgent?.modelLabel === MODEL_NOT_REPORTED
      ? undefined
      : readyAgent?.modelLabel;
  const agentIdentity = useAgentModelLabel({
    agent: agentName,
    model: agentModel,
    effort,
    fallback: 'Choose agent',
  });
  const agentText = onOpenModel
    ? (agentName ?? 'Choose agent')
    : agentIdentity.label;
  const agentNote = onOpenModel || remote ? undefined : readyAgent?.modelNote;
  // Only a `route/model` label can be shortened, so only it reads the list.
  const offeredModelLabels = agentModel?.includes('/')
    ? readyAgent?.offeredModels?.map((model) => modelOptionLabel(model))
    : undefined;
  const startButton = useRef<HTMLButtonElement>(null);
  const folderTip =
    project.status === 'ready' && project.folder && project.folderIsHelp ? (
      <InfoTip label="this chat’s folder">{project.folder}</InfoTip>
    ) : null;
  const hasLocation = !hideLocation || Boolean(workspace);
  const draft = layout === 'draft';
  const line = rest === 'line';
  const [focused, openLine] = useRestingLine(rootRef, line, menuOpen);
  const open =
    line &&
    (focused ||
      keepOpen ||
      prompt !== '' ||
      Boolean(files?.list.length || fileError || voiceError) ||
      drop.isDraggingFiles);
  const says = line && !open ? atRest : undefined;
  /** To what it says at length, and never to the field: a phone's keyboard. */
  const openFromWords = () => {
    flushSync(openLine);
    const said = rootRef.current;
    const next =
      said?.querySelector<HTMLElement>(
        ':is(.start-composer__note, .start-composer__alert) button',
      ) ??
      said?.querySelector<HTMLElement>('[data-testid="run-setup-trigger"]');
    next?.focus();
  };
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  const blockedReasonId = useId();
  const pendingReasonId = useId();
  const workspaceReasonId = useId();
  // Said under the box only where a separate copy is what would start; until
  // then the menu says it beside the choice. Never beside the same words above.
  const copyWanted = workspace?.mode === 'worktree';
  const workspaceReason =
    workspace?.lockedReason ??
    (copyWanted && !startUnavailableReason
      ? workspace.unavailableReason
      : undefined);
  const projectControl = (
    <>
      {project.status === 'ready' && (
        <button
          type="button"
          className={`choice-trigger start-composer__project${draft ? ' start-composer__chip' : ''}`}
          aria-haspopup={projectFixed ? undefined : 'dialog'}
          aria-label={`Project: ${project.label}`}
          title={project.folder}
          disabled={projectFixed || promptReadOnly}
          aria-describedby={promptReadOnly ? pendingReasonId : undefined}
          onClick={(event) => onOpenProject(event.currentTarget)}
        >
          {!project.isGlobal && (
            <ProjectIcon
              project={{ name: project.label, icon: project.icon }}
              size={displayableProjectIcon(project.icon) ? 18 : 24}
              accent={project.accent}
            />
          )}
          <span>{project.label}</span>
          {!projectFixed && <ArrowDownGlyph className="choice-caret" />}
        </button>
      )}
      {project.status === 'loading' && (
        <span
          role="status"
          aria-label="Checking which project the chat starts in"
        >
          <Skeleton variant="line" width="6rem" />
        </span>
      )}
    </>
  );
  const modelControl = onOpenModel &&
    readyAgent &&
    (!remote || choiceNeeded) && (
      <ComposerChoice
        className="start-composer__chip start-composer__chip--model"
        aria-haspopup="dialog"
        aria-label={
          agentIdentity.accessibleName +
          (agentModel ? '' : agentName ? ', Not reported' : ': Not reported')
        }
        title={remote ? undefined : readyAgent.modelNote}
        disabled={!readyAgent.agent}
        onClick={(event) => onOpenModel(pickerAnchor(event.currentTarget))}
        caption={null}
        valueClassName="chat-input__model-name"
        value={agentIdentity.modelAndEffort || 'Not reported'}
      />
    );
  return (
    <form
      ref={rootRef}
      onDragEnter={drop.onDragEnter}
      onDragOver={drop.onDragOver}
      onDragLeave={drop.onDragLeave}
      onDragEnd={drop.onDragEnd}
      onDrop={(event) => {
        drop.onDrop(event);
        if (event.defaultPrevented) event.stopPropagation();
      }}
      className={`start-composer${compact ? ' start-composer--compact' : ''}${draft ? ' start-composer--draft' : ''}${firstRun ? ' start-composer--first-run' : ''}`}
      data-rest={rest}
      data-open={open || undefined}
      data-new={suggestion ? '' : undefined}
      data-coarse-pointer={coarsePointer || undefined}
      aria-label="Start work"
      onClickCapture={(event) => {
        // Another choice is not the one Start was pressed for.
        const target = event.target as Element;
        const control = target.closest('button, select');
        if (
          pending &&
          control &&
          // A window opened from this box hands its clicks on to here.
          event.currentTarget.contains(target) &&
          !control.matches('.attached-notice *, [type="submit"]')
        )
          keptStart.end('changed');
      }}
      onSubmit={(event) => {
        // A window opened from this box has forms of its own (the code of a
        // sign-in), and React hands their submit on to here.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (pending || (!canStart && !(checking && prompt.trim()))) return;
        if (complete.current?.() === false) return;
        keptStart.end();
        setStarts((count) => count + 1);
        // A press on Start takes the focus from the field first. On a phone
        // whose keyboard was away already, it stays away.
        const writing =
          document.activeElement === fieldRef.current ||
          Date.now() - leftFieldAt.current < JUST_LEFT_MS;
        if (promptReadOnly === undefined && (writing || !coarsePointer))
          holdTyping();
        if (canStart) onStart(startButton.current);
        else keptStart.keep();
      }}
    >
      {!hideHeading && !line && (
        <div className="start-composer__destination">
          <Heading>
            {heading ?? 'What would you like to do'}
            {!heading && (
              <>
                {project.status === 'ready' && !project.isGlobal && (
                  <> in {projectControl}</>
                )}
                ?
              </>
            )}
          </Heading>
          {firstRun && lede && <p className="start-composer__lede">{lede}</p>}
          {!firstRun &&
          (heading ||
            project.status === 'loading' ||
            (project.status === 'ready' && project.isGlobal))
            ? projectControl
            : null}
          {!heading &&
            !projectFixed &&
            project.status === 'ready' &&
            !project.isGlobal &&
            onClearProject && (
              <Button
                variant="link"
                className="start-composer__without-project"
                disabled={promptReadOnly}
                onClick={onClearProject}
              >
                or start without a project
              </Button>
            )}
        </div>
      )}
      <div
        className={`start-composer__box${drop.isDraggingFiles ? ' start-composer__box--file-drag' : ''}`}
      >
        {drop.isDraggingFiles && (
          <div className="start-composer__drop-hint" role="status">
            Drop images or files to attach
          </div>
        )}
        {contextItems && contextItems.length > 0 && (
          <fieldset
            className="start-composer__context"
            aria-label="Context for this chat"
            disabled={promptReadOnly}
            aria-describedby={promptReadOnly ? pendingReasonId : undefined}
          >
            {contextItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className="start-composer__context-chip"
                disabled={promptReadOnly}
                aria-describedby={promptReadOnly ? pendingReasonId : undefined}
                aria-pressed={item.selected}
                aria-label={`${item.label}: ${item.detail}`}
                title={item.detail}
                onClick={() => onToggleContextItem?.(item.id)}
              >
                <span className="start-composer__context-label">
                  {item.label}
                </span>
                <span className="start-composer__context-detail">
                  {item.detail}
                </span>
              </button>
            ))}
          </fieldset>
        )}
        {(promptReadOnly !== undefined || starting) && (
          <span id={pendingReasonId} className="sr-only" role="status">
            {promptReadOnly || starting ? PENDING_START_DRAFT_REASON : null}
          </span>
        )}
        <textarea
          ref={fieldRef}
          data-native-image-paste={
            files && !starting
              ? JSON.stringify([project, agent.status])
              : undefined
          }
          className="editor-textarea start-composer__input"
          onBlur={() => {
            leftFieldAt.current = Date.now();
          }}
          aria-label="What would you like done?"
          placeholder={placeholder}
          rows={compact ? 1 : 3}
          value={prompt}
          readOnly={promptReadOnly}
          aria-describedby={promptReadOnly ? pendingReasonId : undefined}
          onChange={(event) => {
            if (promptReadOnly) return;
            // A changed message is not the one Start was pressed for.
            keptStart.end('changed');
            onPromptChange(event.target.value);
          }}
          onKeyDown={(event) => {
            if (!isComposerSubmitKey(event, returnSends)) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          onPaste={(event) => {
            if (!files) return;
            const pasted = filesFromDataTransfer(event.clipboardData);
            if (pasted.length === 0) return;
            event.preventDefault();
            if (promptReadOnly) return;
            addFiles(pasted);
          }}
        />
        {suggestion}
        {files && files.list.length > 0 && (
          <ul
            className="start-composer__files"
            aria-label="Files for this chat"
          >
            {files.list.map((file, index) => (
              <li
                // Files have no identity of their own; position plus name
                // tells two same-named files apart.
                key={`${index}:${file.name}`}
                className="start-composer__file"
              >
                {file.type.startsWith('image/') && (
                  <LazyBoundary
                    load={loadStartFileThumbnail}
                    shareAcrossMounts
                    pending={null}
                    componentProps={{ file }}
                  />
                )}
                <span className="start-composer__file-name">{file.name}</span>
                <button
                  type="button"
                  className="start-composer__chip-remove"
                  aria-label={`Remove ${file.name}`}
                  disabled={promptReadOnly}
                  onClick={() => files.onRemove(index)}
                >
                  <CloseGlyph />
                </button>
              </li>
            ))}
          </ul>
        )}
        {fileError && (
          <p className="start-composer__alert" role="alert">
            {fileError}
          </p>
        )}
        {voiceError && (
          <p className="start-composer__alert" role="alert">
            {voiceError}
          </p>
        )}
        {startUnavailableReason && (
          <span
            id={blockedReasonId}
            role="status"
            className="start-composer__start-reason"
          >
            {startUnavailableReason}
          </span>
        )}
        {remote && (
          <LazyBoundary
            load={loadRemoteStartModel}
            shareAcrossMounts
            pending={
              <SkeletonBlock
                className="start-composer__start-reason"
                count={1}
                label="Checking models"
              />
            }
            componentProps={remote}
          />
        )}
        <div className="start-composer__bar">
          <div className="start-composer__actions">
            <span className="start-composer__tools">
              {files && (
                <StartAttachButton
                  onAdd={addFiles}
                  disabled={promptReadOnly}
                  disabledReason={pendingReasonId}
                />
              )}
              {voice === 'pending' && pendingMic}
              {ownVoice && (
                <LazyBoundary
                  // A press still checking the Station was for the draft
                  // that just started, not the next one here.
                  key={starts}
                  load={loadVoiceOrb}
                  shareAcrossMounts
                  pending={pendingMic}
                  componentProps={ownVoice}
                />
              )}
              {voice && voice !== 'pending' && 'onDraft' in voice && (
                <LazyBoundary
                  load={loadStartDictation}
                  shareAcrossMounts
                  pending={pendingMic}
                  componentProps={{
                    ...voice,
                    starts,
                    onError: setDictationError,
                  }}
                />
              )}
              {!promptReadOnly &&
                overflowActions &&
                overflowActions.length > 0 && (
                  <ActionOverflowMenu
                    label="More start options"
                    actions={overflowActions}
                    triggerClassName="action-overflow__trigger start-composer__more"
                  />
                )}
              {firstRun && projectControl}
            </span>
            {line && projectControl}
            <StartRunGroup stacked={firstRun}>
              {startBlockedReason ? null : agent.status === 'failed' ? (
                <p role="status" className="start-composer__trying">
                  <WarningGlyph />
                  <span>{agent.words} · Trying again</span>
                </p>
              ) : retryAgents ? (
                <Button variant="ghost" tone="link" onClick={retryAgents}>
                  Retry loading agents
                </Button>
              ) : says ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="start-composer__trying start-composer__says"
                  title={says}
                  onClick={openFromWords}
                >
                  <WarningGlyph />
                  <span>{says}</span>
                </Button>
              ) : (
                <fieldset
                  className="composer-choices start-composer__chips"
                  data-needs-model={needsModel || undefined}
                  data-several-models={Boolean(modelChips) || undefined}
                  aria-label="Chat setup"
                  disabled={promptReadOnly}
                  aria-describedby={
                    promptReadOnly ? pendingReasonId : undefined
                  }
                >
                  <ComposerRunControl
                    closeHandle={
                      closeRunSetupForModel ? closeRunSetup : undefined
                    }
                    loadingLabel={
                      agent.status === 'loading'
                        ? (checkingLabel ?? CHECKING_AGENT)
                        : undefined
                    }
                    label={agentIdentity.label}
                    agentLabel={agentName}
                    // A model still to be chosen comes first: on a phone
                    // there is no room for the Agent's name as well.
                    agentFirst={!needsModel}
                    initials={Boolean(
                      readyAgent?.agent && madeByPerson(readyAgent.agent),
                    )}
                    modelLabel={agentModel}
                    offeredModels={offeredModelLabels}
                    effort={effort}
                    icon={
                      readyAgent?.agent ? (
                        <AgentIcon agent={readyAgent.agent} size="small" />
                      ) : null
                    }
                    engineId={parseEngineId(
                      (readyAgent?.executionAgent ?? readyAgent?.agent)
                        ?.engineId,
                    )}
                  >
                    {agent.status === 'loading' ? (
                      <CheckingAgent
                        label={checkingLabel}
                        className="start-composer__chip start-composer__chip--loading"
                      />
                    ) : (
                      <ComposerChoice
                        className={`start-composer__chip start-composer__chip--agent${agent.needsSetup ? ' start-composer__chip--attention' : ''}`}
                        aria-haspopup="dialog"
                        aria-label={`Agent: ${agentIdentity.label}${agent.needsSetup ? ', needs setup' : ''}${agentNote ? `. ${agentNote}` : ''}`}
                        title={agentNote}
                        onClick={(event) => onOpenAgents(event.currentTarget)}
                        changedForConversation={Boolean(
                          readyAgent?.executionAgentId,
                        )}
                        caption="Agent"
                        value={agentText}
                        icon={
                          agent.agent && (
                            <AgentIcon agent={agent.agent} size="small" />
                          )
                        }
                      />
                    )}
                    {modelControl && modelRow
                      ? modelRow(modelControl, pickerAnchor)
                      : modelControl}
                    {agent.status === 'ready' &&
                      (!agent.environmentId ||
                        agent.environmentId === 'current') &&
                      agent.agent && (
                        <StartApprovalSummary
                          agent={agent.agent}
                          executionAgentId={agent.executionAgentId}
                          acpConnections={agent.approvalConnections}
                          projectDefault={agent.approvalProjectDefault}
                          projectDefaultUnavailable={
                            agent.approvalProjectDefaultUnavailable
                          }
                          pick={agent.approvalPick}
                          onPick={agent.onApprovalPick}
                          autopilot={agent.autopilot}
                        />
                      )}
                  </ComposerRunControl>
                  {modelChips}
                  {skill && (
                    <RemovableStartChip
                      label={skill.title}
                      removeLabel={`Remove visual skill ${skill.title}`}
                      onRemove={skill.onRemove}
                    />
                  )}
                </fieldset>
              )}
              {startBlockedReason && !startUnavailableReason && (
                <span
                  id={blockedReasonId}
                  className="start-composer__start-reason"
                >
                  {startBlockedReason}
                </span>
              )}
              {/* A memory choice must stay readable when the model label shrinks. */}
              {memory && (
                <RemovableStartChip
                  label={
                    memory.mode === 'temporary' ? 'Temporary' : 'Don’t remember'
                  }
                  removeLabel="Reset private memory to Normal"
                  onRemove={memory.onRemove}
                  disabled={starting}
                />
              )}
              {startAction}
              <Button
                ref={startButton}
                type="submit"
                variant="primary"
                className="start-composer__start"
                // Once the line below says that it waits, the button is as wide
                // as ever, so nothing in this row moves.
                disabled={
                  keptStart.said ||
                  keptStart.standsStill ||
                  (!canStart && !(checking && prompt.trim()))
                }
                aria-describedby={
                  startUnavailableReason || startBlockedReason
                    ? blockedReasonId
                    : undefined
                }
                pending={pending && !keptStart.said && !keptStart.standsStill}
                pendingLabel="Starting…"
              >
                {signInFirst && <LockGlyph />}
                {signInFirst ? 'Sign in and start' : startLabel}
              </Button>
            </StartRunGroup>
          </div>
        </div>
        {/* The box's last line: where the chat runs, and in its place what
            just happened to Start. A box without that line has the notice over
            its edge instead, so nothing moves there either. */}
        <AttachedNotice
          notice={
            keptNotice ??
            // Also without the part that has all the other words.
            (keptStart.said
              ? {
                  tone: 'info',
                  text: STARTS_WHEN_READY,
                  action: { label: 'Cancel', onClick: () => keptStart.end() },
                }
              : notice)
          }
          place={hasLocation ? 'line' : 'over'}
          className="start-composer__edge"
        >
          {hasLocation && (
            <div className="start-composer__location">
              {!hideLocation && stationControl}
              {/* Where the chat runs is one line: the Station, the checkout or
                  worktree, then the folder. In the bar this choice took a row of
                  its own on a phone and pushed Start off the tools' row. */}
              {workspace && (
                // The row's compact picker, like the Station's beside it, shows
                // the choice. The select over it takes the press and the keys
                // and keeps the phone field size, so focus does not zoom a page.
                <span className="choice-trigger start-composer__workspace">
                  <span aria-hidden="true">
                    {WORKSPACE_LABELS[workspace.mode]}
                  </span>
                  <ArrowDownGlyph className="choice-caret" />
                  <Select
                    aria-label="Workspace"
                    aria-describedby={
                      starting || promptReadOnly
                        ? pendingReasonId
                        : workspaceReason
                          ? workspaceReasonId
                          : undefined
                    }
                    disabled={
                      starting ||
                      promptReadOnly ||
                      Boolean(workspace.lockedReason)
                    }
                    value={workspace.mode}
                    onChange={(event) =>
                      workspace.onChange(
                        event.target.value === 'worktree'
                          ? 'worktree'
                          : 'shared',
                      )
                    }
                  >
                    <option value="shared">{WORKSPACE_LABELS.shared}</option>
                    <option
                      value="worktree"
                      disabled={Boolean(workspace.unavailableReason)}
                    >
                      {workspace.unavailableHint
                        ? `${WORKSPACE_LABELS.worktree} (${workspace.unavailableHint})`
                        : WORKSPACE_LABELS.worktree}
                    </option>
                  </Select>
                </span>
              )}
              {workspaceReason ? (
                <span
                  id={workspaceReasonId}
                  className="start-composer__folder start-composer__reason"
                >
                  {workspaceReason}
                </span>
              ) : (
                !copyWanted &&
                project.status === 'ready' &&
                project.folder &&
                (project.folderIsHelp ? (
                  folderTip
                ) : (
                  <span
                    className="start-composer__folder"
                    title={project.folderTitle ?? project.folder}
                  >
                    {/* Beside "The folder" its name is enough. */}
                    {workspace
                      ? project.folder.replace(/^Runs in /, '')
                      : project.folder}
                  </span>
                ))
              )}
            </div>
          )}
        </AttachedNotice>
      </div>
      <AfterFirstView>
        <LazyBoundary
          load={loadKeptStartNotice}
          unavailable={noCard}
          shareAcrossMounts
          pending={null}
          componentProps={{
            kept: keptStart,
            given: kept,
            prompt,
            files: files?.list ?? [],
            canStart,
            // Its models are still being read on the other Station.
            checking: checking || Boolean(remote && !choiceNeeded),
            reasonShown: Boolean(startUnavailableReason || startBlockedReason),
            cannotBecause: needsModel ? 'Choose a model.' : cannotBecause,
            textHasRoom,
            approvalPick: readyAgent?.approvalPick,
            complete,
            startNow: () => rootRef.current?.requestSubmit(),
            onCancel: () => {
              if (!coarsePointer) fieldRef.current?.focus();
            },
            onNotice: setKeptNotice,
          }}
        />
      </AfterFirstView>
      {note && (
        <p className="start-composer__note">
          <span className="start-composer__note-text">{note}</span>
        </p>
      )}
      {children}
    </form>
  );
}
