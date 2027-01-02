import type { WorkspaceIsolationMode } from '@kontourai/station-contracts/workspace-isolation';
import type { StationConnection } from '../../connections/station-connection';
import { useConversationStartTarget } from '../../hooks/useConversationStartTarget';
import { textIsKept } from '../../lib/text-is-kept';
import { ResponsiveDialogSurface } from '../ResponsiveDialogSurface';
import './TaskChatStart.css';
import type { InitialChatMemoryMode } from '@kontourai/station-contracts/knowledge-memory';
import type { ProjectRunLocations } from '@kontourai/station-contracts/project';
import type { InstalledSkillExperienceV1 } from '@kontourai/station-contracts/skill-experience';
import {
  type DelegatedTaskHandle,
  useSkillExperienceInventoryQuery,
} from '@kontourai/station-sdk';
import { fetchEngineAccounts } from '@kontourai/station-sdk/engine-accounts';
import {
  applyReturnFocus,
  captureReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  sameSkillExperienceIdentity,
  skillExperienceInputDefaults,
  skillExperiencesCanExecute,
} from '@kontourai/station-shared/skill-experience-values';
import React, {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AfterFirstView } from '../../app-shell/AfterFirstView';
import type { AgentData } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useOptionalShortcutRegistry } from '../../contexts/KeyboardShortcutsContext';
import type { ProjectMetadata } from '../../contexts/ProjectsContext';
import {
  resolveStartContextFromProjectSlug,
  useStartWorkspaceChoice,
  useWorktreeBaseRefresh,
  worktreeBaseNoteForStation,
} from '../../hooks/startContext';
import { useChatPaneFileDrop } from '../../hooks/useChatPaneFileDrop';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { effectiveExecutionStationId } from '../../hooks/useExecutionStationCatalog';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useKeyboardShortcut } from '../../hooks/useKeyboardShortcut';
import { useNewChatSelectionModel } from '../../hooks/useNewChatSelectionModel';
import { useStationReachable } from '../../hooks/useOwnFailure';
import { usePromptLinkActions } from '../../hooks/usePromptLinkActions';
import {
  trackContextAgent,
  trackRecentAgent,
} from '../../hooks/useRecentAgents';
import { clearDeclinedNewChatDefault } from '../../hooks/useRecordNewChatDefault';
import {
  canStartAgent,
  useBindStartProject,
  useStartSelection,
} from '../../hooks/useStartSelection';
import { useIsStationMember } from '../../hooks/useStationPolicyReadOnly';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import {
  accountBindingRefusal,
  type NewChatHandoff,
  type NewChatStartBinding,
  type NewChatStartSelection,
  startBindingRefusal,
  stationIdentityKey,
} from '../../lib/newChatIntent';
import type { SkillExperienceDraft } from '../../lib/skill-experience-draft';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../../lib/startup-presentation';
import { TASK_SHAPING_INSTRUCTION } from '../../lib/task-shaping';
import { type ApprovalMode, approvalModeLabel } from '../../utils/approvalMode';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  type EffectiveModelSource,
  modelResetSourceLabel,
} from '../../utils/execution';
import {
  type NewChatModelChoice,
  resolveModelChoice,
  sanitizeRuntimeOptionsForModel,
  updateModelRuntimeOption,
} from '../../utils/modelCapabilities';
import { sanitizeChatInput } from '../../utils/sanitizeChatInput';
import {
  STATION_FLEET_PATH,
  STATION_PATH,
} from '../../views/station/station-sections';
import {
  type AgentFixRoute,
  AgentReadinessCell,
  agentFixRoute,
} from '../AgentReadinessCell';
import { agentRunnability } from '../agent-runnability';
import { Button } from '../Button';
import { FullAccessRefusalCard } from '../chat/FullAccessRefusalCard';
import type { ChatScope } from '../chat-dock/ChatScopeLine';
import { chatModelProvider } from '../chat-dock/chat-dock-utils';
import {
  AgentPickerGroups,
  NO_AGENT_SETUP_HINT,
} from '../chat-start/AgentPickerRow';
import { checkingAgentLabel } from '../chat-start/CheckingAgent';
import {
  ContextLabelSeparator,
  ContextPickerOptions,
  CwdBreadcrumb,
  contextGlyph,
} from '../chat-start/ContextPickerOptions';
import {
  DraftContextChips,
  DraftMemoryChip,
  DraftSkillChip,
} from '../chat-start/DraftStartChips';
import { SeveralModelStartNote } from '../chat-start/SeveralModelApprovalSummary';
import {
  ExtraModelChip,
  SeveralModelRow,
} from '../chat-start/SeveralModelStartControls';
import { useStartApproval } from '../chat-start/StartApprovalSummary';
import {
  type StartAgentChip,
  StartComposer,
  StartPickerMenus,
  type StartProjectChip,
} from '../chat-start/StartComposer';
import type { StartPickerMenu } from '../chat-start/StartPickerMenus';
import {
  StationChoiceTrigger,
  useStartStationChoice,
} from '../chat-start/StartStationControl';
import { settledAgentName } from '../chat-start/start-agent-problem';
import {
  MAX_START_MODELS,
  readStartChatSelection,
  type SeveralModelStart,
  type StartAnother,
  type StartChatArguments,
  startEffort,
} from '../chat-start/startChatSelection';
import { useAgentEnable } from '../chat-start/useAgentEnable';
import {
  CHOOSE_WHO,
  type KeptStart,
  mayOpenByItself,
} from '../chat-start/useKeptStart';
import {
  appendDictation,
  useStartDictation,
} from '../chat-start/useStartDictation';
import {
  buildCodingChatInitialMessage,
  type CodingChatContextDraft,
  composeStartMessage,
} from '../coding-layout/chatContextDraft';
import { engineSignInLine } from '../engine-sign-in/engine-sign-in-line';
import {
  inItsWindow,
  LazyBoundary,
  latePart,
  missingNotice,
  noCard,
} from '../LazyBoundary';
import '../chat-start/ChatStart.css';
import {
  modelPickerProviders,
  NEW_CHAT_AGENT_UNAVAILABLE_FALLBACK,
  resolveNewChatAgentUnavailability,
  scheduleSelectedAgentVisibility,
} from '../chat-start/startPickerPresentation';
import { useDialogHistoryHost } from '../DialogHistoryHost';
import { registerDialogHistory } from '../dialog-history';
import { HomeFolderLabel } from '../HomeFolderLabel';
import { useHomeEngineAsk } from '../home/homeEngineAsk';
import { ArrowDownGlyph, WarningGlyph } from '../icons/Glyph';
import { LayoutIcon } from '../icons/LayoutIcon';
import { ModelPickerDialogFrame } from '../session/ModelPickerDialogFrame';
import { SkillExperiencePicker } from '../skill-experiences/SkillExperiencePicker';
import { describeReadFailure, Empty, ErrorState, SkeletonList } from '../state';
import { AutomaticEnginePreparation } from './AutomaticEnginePreparation';
import {
  GLOBAL_CONTEXT,
  NO_PROJECT_LABEL,
  newChatProjectModelNote,
  PROJECT_PENDING_LABEL,
  resolveNewChatAgentEnable,
  resolveNewChatInitialContext,
  resolveNewChatWorkspaceHint,
  withProjectRunLocations,
  workspaceHintText,
} from './new-chat-modal-utils';
import {
  type NewChatSetupAuthority,
  useNewChatSetupReturn,
} from './useNewChatSetupReturn';
import {
  addedModelKey,
  startModelKey,
  startModelLabel,
  useSeveralModelChoices,
} from './useSeveralModelChoices';
import { useStartAnother } from './useStartAnother';

const ChatSetupHelper = latePart(
  () =>
    import('../chat-start/ChatSetupHelper').then((module) => ({
      default: module.ChatSetupHelper,
    })),
  {
    pending: () => <SkeletonList count={1} label="Loading setup options" />,
    // Without setup there is no way on from here, so it says so in its place.
    missing: missingNotice('the setup options'),
  },
);
const DelegationLauncher = latePart(
  () =>
    import('../chat-dock/DelegationLauncher').then((module) => ({
      default: module.DelegationLauncher,
    })),
  inItsWindow(({ title = 'Run on a Station', onClose }) => ({
    title,
    closeLabel: 'Close delegation',
    size: 'lg',
    onClose,
  })),
);
const SessionModelPicker = latePart(
  () =>
    import('../session/SessionModelPicker').then((module) => ({
      default: module.SessionModelPicker,
    })),
  {
    pending: ({ onClose, returnFocusTarget }) => (
      <ModelPickerDialogFrame
        onClose={onClose}
        returnFocusTarget={returnFocusTarget}
      >
        <SkeletonList count={3} label="Loading models" />
      </ModelPickerDialogFrame>
    ),
    missing: (props, ...state) => (
      <ModelPickerDialogFrame
        onClose={props.onClose}
        returnFocusTarget={props.returnFocusTarget}
      >
        {missingNotice()(props, ...state)}
      </ModelPickerDialogFrame>
    ),
  },
);

/** Re-exported for callers that imported it from here before it moved. */
export { ContextPickerOptions };

const loadChatMemory = () => import('../chat-dock/ChatMemoryDialog');
const NO_PROJECT_ACCENTS: ReadonlyMap<string, string> = new Map();
const START_ANOTHER_SHORTCUT = 'chat.startAnother';
const AGENT_GONE_FROM_LIST =
  "The Agent you selected isn't available right now. Choose another Agent to continue.";
const UNCONFIRMED_START_REASON =
  'This start was not confirmed. Check the chat before sending again.';

function StartAnotherShortcut({ onSend }: { onSend: () => boolean }) {
  useKeyboardShortcut(
    START_ANOTHER_SHORTCUT,
    'Enter',
    ['cmd', 'shift'],
    'Send and start another',
    onSend,
  );
  return null;
}

const loadNewChatKeptText = () => import('./NewChatKeptText');

function startTailFor(
  choice: NewChatModelChoice | undefined,
  {
    experience,
    send,
    files,
    ambientContext,
    approval,
    workspaceMode,
    memoryMode,
  }: {
    experience?: SkillExperienceDraft;
    send: boolean;
    files?: File[];
    ambientContext?: string;
    approval?: ApprovalMode;
    workspaceMode?: WorkspaceIsolationMode;
    memoryMode?: InitialChatMemoryMode;
  },
) {
  const tail: [
    experience?: SkillExperienceDraft,
    send?: boolean,
    executionAgentId?: string,
    fingerprint?: string,
    executionOnCurrentStation?: boolean,
    files?: File[],
    ambientContext?: string,
    approval?: ApprovalMode,
    autopilot?: import('../../lib/newChatIntent').StartAutopilot,
    workspaceMode?: WorkspaceIsolationMode,
    memoryMode?: InitialChatMemoryMode,
  ] =
    choice?.environmentId === 'current'
      ? [
          experience,
          send,
          choice.executionAgentId,
          choice.expectedDefinitionFingerprint,
          true,
        ]
      : choice?.executionAgentId
        ? [
            experience,
            send,
            choice.executionAgentId,
            choice.expectedDefinitionFingerprint,
          ]
        : send
          ? [experience, true]
          : experience
            ? [experience]
            : [];
  if (files?.length) tail[5] = files;
  if (ambientContext) tail[6] = ambientContext;
  if (approval) tail[7] = approval;
  if (workspaceMode) tail[9] = workspaceMode;
  if (memoryMode) tail[10] = memoryMode;
  return tail;
}

interface NewChatModalProps {
  agents: AgentData[];
  projects: ProjectMetadata[];
  activeProjectSlug?: string | null;
  onSelect: (...args: StartChatArguments) => void | Promise<void>;
  onSelectSeveral?: (
    starts: SeveralModelStart[],
    draftText: string,
  ) => void | Promise<void>;
  onStartAnother?: (
    starts: SeveralModelStart[],
    draftText: string,
    another: StartAnother,
  ) => void | Promise<void>;
  onClose: () => void;
  /** The person navigated away mid-setup: the draft is left, not dismissed. */
  onLeave?: () => void;
  /**
   * The person went to another page with the draft on screen. True when the
   * draft's owner has dealt with it (it stays, or its owner left it); without
   * it, or on false, the draft is dismissed as Back dismisses it.
   */
  onPageChange?: () => boolean;
  /** A remote start's task was accepted on `stationName`. */
  onTaskStarted?: (task: DelegatedTaskHandle, stationName: string) => void;
  onConversationStarted?: (
    agent: AgentData,
    start: {
      connection: StationConnection;
      projectSlug?: string;
      projectName?: string;
      executionAgentId?: string;
      expectedDefinitionFingerprint?: string;
      model?: string;
      providerOptions?: Record<string, unknown>;
      text: string;
    },
  ) => void;
  draftContext?: CodingChatContextDraft | null;
  requestAuthority?: NewChatSetupAuthority;
  startWithDefault?: boolean;
  initialPrompt?: string;
  /** Files Home's composer attached with its prompt. */
  initialFiles?: File[];
  startSurface?: boolean;
  taskShaping?: boolean;
  /**
   * What Home's composer chose (its chips), carried with a start or a
   * hand-off. A start uses exactly this; it never substitutes a default.
   */
  startSelection?: NewChatStartSelection;
  /** Work Home's composer handed over: a setup journey, or visual skills. */
  handoff?: NewChatHandoff;
  /** Home sent choices that did not parse: say so, keep the message. */
  selectionInvalid?: boolean;
  /**
   * What a start held for a sign-in was bound to. The automatic start runs only
   * while the Agent it would start, its connection, the Station it would run on
   * and the connected Station all still match; otherwise the composer opens
   * with the message kept and says why.
   */
  startBinding?: NewChatStartBinding;
  /** The binding Home sent did not parse: no automatic start. */
  startBindingInvalid?: boolean;
  /** Called once, when the bound start has been checked and is about to start. */
  onBoundStart?: (result: 'verified' | 'refused') => void;
  /** Says once whether the message this draft is about to send is in. */
  onFirstSend?: (report: (result: 'verified' | 'refused') => void) => void;
  /** The dock already refused the bound start when it took the request. */
  startRefusal?: string;
  onScopeChange?: (scope: ChatScope | undefined) => void;
  projectsUnavailable?: boolean;
  /**
   * The draft's text as it changes, so a dismissal can hand it back, and
   * whether it holds attachments (a draft of files alone is still a draft).
   */
  onDraftChange?: (text: string, hasFiles: boolean) => void;
  /**
   * Whether the project chip may rebind the dock (`chatDockProjectSlug`).
   * False for a dock scoped to one project, which never moves the ambient
   * binding.
   */
  projectBindable?: boolean;
  /** The person chose this Project for the draft; undefined for none. */
  onProjectChosen?: (slug: string | undefined) => void;
  /** False while `projects` is the pending, not-yet-loaded list (#3350). */
  projectsLoaded?: boolean;
  /**
   * The sidebar's colours over its whole project list (`useProjectAccents`,
   * read by the dock), so a dock scoped to one project still paints that
   * project in the sidebar's colour.
   */
  projectAccentBySlug?: ReadonlyMap<string, string>;
  /**
   * The sidebar's project icons (`useProjectIcons`, read by the dock).
   * Required: a caller that forgot it would draw every project as a dot.
   */
  projectIconBySlug: ReadonlyMap<string, string>;
  /**
   * #3391: where each project's chats run, from the dock's run-locations
   * read. Absent until it answers; the composer then names the stored folder.
   */
  projectRunLocations?: ProjectRunLocations;
  /**
   * Whether the draft is on screen (the dock that holds it is open). A
   * collapsed dock keeps it mounted but hidden; it then holds no Back entry.
   */
  historyActive?: boolean;
  /** A layout's default draft stays interactive but has no view to go back to. */
  holdBackEntry?: boolean;
  canFocusDraft?: () => boolean;
  returnFocusOverride?: React.RefObject<HTMLElement[] | null>;
  /** The draft came back from a setup journey: show it again. */
  onReturnFromSetup?: () => void;
}

/** "Global" sentinel for the context picker */
export function NewChatModal({
  agents,
  projects,
  activeProjectSlug,
  onSelect,
  onSelectSeveral,
  onStartAnother,
  onClose,
  onLeave,
  onPageChange,
  onTaskStarted,
  onConversationStarted,
  draftContext = null,
  requestAuthority,
  startWithDefault = false,
  initialPrompt,
  initialFiles,
  startSurface = false,
  taskShaping = false,
  startSelection,
  handoff,
  selectionInvalid = false,
  startBinding,
  startBindingInvalid = false,
  onBoundStart,
  onFirstSend,
  startRefusal,
  onDraftChange,
  onScopeChange,
  projectsUnavailable,
  projectBindable = false,
  onProjectChosen,
  projectsLoaded = true,
  projectAccentBySlug = NO_PROJECT_ACCENTS,
  projectIconBySlug,
  projectRunLocations,
  historyActive = true,
  holdBackEntry = true,
  canFocusDraft,
  returnFocusOverride,
  onReturnFromSetup,
}: NewChatModalProps) {
  const { namespace, status: authorityStatus } = useAuthorityPersistence();
  // In the automatic start, "Chat options" (or a start that cannot use
  // Home's choice) drops back to the composer, prompt and all.
  const [showChatOptions, setShowChatOptions] = useState(false);
  const [keptStart, setKeptStart] = useState<KeptStart>();
  const [textHasRoom, setTextHasRoom] = useState(true);
  // A draft of the person's own, not one handed over with choices or files.
  const keepsText =
    startSurface &&
    !startWithDefault &&
    !taskShaping &&
    !startSelection &&
    !handoff &&
    !draftContext &&
    !initialFiles;
  const [approvalPick, setApprovalPick] = useState<ApprovalMode | undefined>(
    startSelection?.approvalMode,
  );
  const automaticMode = startWithDefault && !showChatOptions;
  const previewFlags = useSurfaceVisibilityFlags();
  const chatWorkspace = previewFlags.has('chat-workspace');
  const member = useIsStationMember();
  const experienceInventory = useSkillExperienceInventoryQuery({
    enabled: !automaticMode && !member,
    refetchOnMount: 'always',
  });
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [experience, setExperience] =
    useState<InstalledSkillExperienceV1 | null>(null);
  // The visual-skill entry points appear once one is installed (or chosen),
  // so a Station without visual skills keeps its plain composer.
  const offersVisualSkills =
    !member &&
    (Boolean(experience) ||
      (experienceInventory.data?.experiences.length ?? 0) > 0);
  const [experienceInputs, setExperienceInputs] = useState<
    Record<string, string>
  >({});
  const currentExperience = experienceInventory.data?.experiences.find(
    (entry) =>
      experience &&
      sameSkillExperienceIdentity(entry.identity, experience.identity),
  );
  const isMobile = useIsMobile();
  const devicePresentation = useDevicePresentation();
  const requestActive = useRef(true);
  const initialAuthority = useRef(requestAuthority);
  useEffect(() => {
    requestActive.current = true;
    return () => {
      requestActive.current = false;
    };
  }, []);
  const automaticStartAttempted = useRef(false);
  const [discoveryCompleted, setDiscoveryCompleted] = useState(false);
  const [discoveryInProgress, setDiscoveryInProgress] = useState(false);
  const [preparedEngineId, setPreparedEngineId] = useState<
    string | undefined
  >();
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  const [shaping, setShaping] = useState(taskShaping);
  const [startFiles, setStartFiles] = useState<File[]>(initialFiles ?? []);
  const sendingAnother = useRef(false);
  const startVoice = useStartDictation((text) => {
    if (!sendingAnother.current)
      setPrompt((current) => appendDictation(current, text));
  });
  const reportDraft = useEffectEvent((text: string, hasFiles: boolean) =>
    onDraftChange?.(text, hasFiles),
  );
  const draftHasFiles = startFiles.length > 0;
  useEffect(() => {
    reportDraft(prompt, draftHasFiles);
  }, [prompt, draftHasFiles]);
  const [submitting, setSubmitting] = useState(false);
  const submitInFlight = useRef(false);
  // A Start handed the chat to the dock; its composer takes focus, not the
  // control that opened the draft.
  const startedRef = useRef(false);
  // The control that opened the model picker; focus returns there on close.
  const modelPickerTrigger = useRef<HTMLElement | null>(null);
  // Every opening goes through here so the picker always knows where to
  // return focus: the clicked control when there is one, otherwise whatever
  // holds focus (Send or the message after a setup return).
  const openModelPicker = (agent: AgentData, trigger?: HTMLElement) => {
    modelPickerTrigger.current =
      trigger ??
      (document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null);
    setModelPickerAgent(agent);
  };
  const promptRef = useRef<HTMLTextAreaElement>(null);
  // The start composer is the dock's whole start surface: drafts with
  // context, visual skills and hand-offs from Home all open in it. Only a
  // fork keeps the Agent list (it forks; it does not start).
  const composerFirst = startSurface;
  const showStart = composerFirst && !automaticMode;
  // The Station list (for "on <Station>" and the Station control) is read
  // only while the composer shows; a fork's Agent list does not use it.
  // Which chip menu is open, and the control that opened it.
  const [chipMenu, setChipMenu] = useState<StartPickerMenu | null>(null);
  const taskScope = useHostRequestAuthorityScope();
  const [remoteLaunch, setRemoteLaunch] = useState<{
    profile: AgentData;
    choice: NewChatModelChoice;
    prompt: string;
  } | null>(null);
  const [agentSearch, setAgentSearch] = useState('');
  const preservedAgentSlug = useRef<string | undefined>(undefined);
  const preserveSetupContext = useRef(false);
  const [returnedFromSetup, setReturnedFromSetup] = useState(false);
  const [admissionError, setAdmissionError] = useState<unknown>(undefined);
  const [selectedAgentIndex, setSelectedAgentIndex] = useState(0);
  // Home's choice, when it sent one, is the context; otherwise the same
  // resolution Home uses (`resolveStartContextFromProjectSlug`), which is
  // unknown while the dock names a project the list has not loaded (#3350).
  const [selectedContext, setSelectedContext] = useState<string>(
    () =>
      startSelection?.context ??
      resolveStartContextFromProjectSlug(
        activeProjectSlug,
        projects,
        projectsLoaded,
      ) ??
      GLOBAL_CONTEXT,
  );
  const [contextChosen, setContextChosen] = useState(Boolean(startSelection));
  const [contextSearch, setContextSearch] = useState('');
  // archive#3013: a click that neither dispatches nor explains itself is
  // indistinguishable from a broken app. Every handleSelect path either
  // calls onSelect or sets this.
  const [selectFeedback, setSelectFeedbackState] = useState<{
    text: string;
    nonce: number;
  } | null>(null);
  // Nonce: re-setting the SAME message must still remount the alert node so
  // role=alert announces again — React bails on identical state otherwise
  // (archive#3013).
  // useCallback so the setter is referentially stable and can be an honest
  // effect dependency (archive#3021) — the previous render-scoped arrow forced a
  // reasoned lint suppression on the effect below.
  // An app whose first start is still running (not a failure to prepare).
  const [startingNotice, setStartingNotice] = useState<string | null>(null);
  const setSelectFeedback = useCallback(
    (text: string | null) =>
      setSelectFeedbackState((current) =>
        text === null ? null : { text, nonce: (current?.nonce ?? 0) + 1 },
      ),
    [],
  );
  // The remedy for stale-context feedback is picking a workspace; doing so
  // must retire the instruction (archive#3013). The trigger read is
  // explicit so the dependency list is honest rather than suppressed (archive#3021).
  useEffect(() => {
    void selectedContext;
    setSelectFeedback(null);
  }, [selectedContext, setSelectFeedback]);
  const [contextOpen, setContextOpen] = useState(false);
  const [selectedDraftContextIds, setSelectedDraftContextIds] = useState<
    string[]
  >(() => draftContext?.items.map((item) => item.id) || []);
  const contextRef = useRef<HTMLDivElement>(null);
  const contextSelectionTouchedRef = useRef(Boolean(startSelection));
  const contextButtonRef = useRef<HTMLButtonElement>(null);
  const agentInputRef = useRef<HTMLInputElement>(null);
  const selectedAgentRef = useCallback((element: HTMLButtonElement | null) => {
    scheduleSelectedAgentVisibility(element);
  }, []);

  const projectsWithRunLocations = useMemo(
    () => withProjectRunLocations(projects, projectRunLocations),
    [projects, projectRunLocations],
  );
  const selectionModel = useNewChatSelectionModel({
    agents,
    projects: projectsWithRunLocations,
    selectedContext,
    contextSearch,
    agentSearch,
    revalidateSelection: startSurface || startWithDefault || returnedFromSetup,
  });
  const {
    viewModel,
    defaultSelection,
    // Defaulted: not every consumer/test double of the selection model
    // supplies this list, and a missing engine-connection list must degrade to
    // "no connection directory known", never to a render crash.
    acpConnections = [],
    runtimeLoading,
    modelsLoading,
    runtimeFetching = false,
    modelsFetching = false,
    setupFetching = false,
    projectCatalogResolved = true,
    setupError,
    refreshSetup,
    runtimeError,
    modelsError,
    refetchAgentConnections,
    refetchModelConnections,
    agentConnections = [],
    modelConnections = [],
    modelChoices,
    setModelChoices,
    modelPickerAgent,
    setModelPickerAgent,
    modelsForAgent,
    modelChoiceKey,
    defaultEffectiveModelForAgent,
    selectedContextResolved = true,
  } = selectionModel;
  const config = useConfig();
  const noProjectChatFolder = config?.noProjectChatFolder ?? 'private';
  const {
    isGlobal,
    selectedProject,
    currentContextOption,
    filteredContextOptions,
    groups,
    flatList,
    // Defaulted for the same test-double reason as acpConnections above; a
    // missing scoped list must degrade to "create", never a render crash.
    scopedAgents = [],
    compatibilityMessage,
  } = viewModel;
  // The composer's chips: the same selection Home's composer derives.
  const start = useStartSelection(
    selectionModel,
    selectedContext,
    Boolean(prompt.trim()) || startFiles.length > 0,
  );
  const draftAgent = start.agent;
  // Several engines are ready and nobody chose one: Start asks.
  const needsChoice =
    !draftAgent && !start.settled && defaultSelection?.needsChoice === true;
  // Nobody picked an Agent, and the list is not whole yet: neither an Agent nor
  // an engine to set up is named before every Agent is back.
  const choosingAgent =
    !draftAgent &&
    !needsChoice &&
    (start.waiting || selectionModel.agentsUpdating === true);
  // A saved default stays selected while it can't start; nothing may start by
  // itself then, on it or on another Agent.
  const defaultCanStart = Boolean(
    defaultSelection?.agent &&
      agentRunnability(defaultSelection.agent).runnable,
  );
  const promptLinkActions = usePromptLinkActions({
    prompt,
    context: selectedContext,
  });
  const startEnvironmentId = draftAgent
    ? start.modelChoiceFor(draftAgent)?.environmentId
    : undefined;
  const pairedChats =
    previewFlags.has('paired-station-chats') && !!onConversationStarted;
  const stationChoices = useStartStationChoice({
    offerConnected:
      pairedChats &&
      showStart &&
      !experience &&
      !draftContext &&
      !choosingAgent &&
      !needsChoice &&
      !selectionModel.agentsUpdating &&
      scopedAgents.length > 0 &&
      !scopedAgents.some((entry) => agentRunnability(entry).runnable),
    environmentId: startEnvironmentId,
    defaultEnvironment: selectedProject?.defaultEnvironment,
    canChoose: Boolean(draftAgent),
    projectSelected: Boolean(selectedProject),
  });
  // A connected Station is offered instead, which says why: once is enough.
  const problem = stationChoices.offers.length ? undefined : start.problem;
  const targetStart = useConversationStartTarget(
    startEnvironmentId,
    pairedChats &&
      stationChoices.stations.find(
        (station) => station.id === startEnvironmentId,
      )?.kind !== 'ssh',
  );
  // Home, in view beside this draft, already asks for an engine: one question,
  // and the box says where it is. An agent picked here, or a chat for another
  // Station, is this draft's own matter.
  const homeEngineAsk = useHomeEngineAsk();
  const homeAsks =
    targetStart.active || automaticMode || start.agentSource === 'picked'
      ? undefined
      : homeEngineAsk;
  const bindProject = useBindStartProject();
  // #3350: the dock names a project the list has not loaded yet. Until it
  // has, the chips wait and Start is unavailable. The same applies while
  // an untouched selection catches up with a restored dock Project.
  const resolvedStartContext = resolveStartContextFromProjectSlug(
    activeProjectSlug,
    projects,
    projectsLoaded,
  );
  const contextPending =
    !contextChosen &&
    !contextSelectionTouchedRef.current &&
    resolvedStartContext !== selectedContext;
  const setupReturn = useNewChatSetupReturn({
    authority: requestAuthority,
    collapseDockForSetup: true,
    readyToResume:
      automaticMode &&
      !runtimeFetching &&
      !modelsFetching &&
      !setupFetching &&
      !runtimeError &&
      !modelsError &&
      !setupError &&
      Boolean(
        preservedAgentSlug.current
          ? flatList.some(
              (agent) =>
                agent.slug === preservedAgentSlug.current &&
                (agentRunnability(agent).runnable ||
                  (resolveNewChatAgentEnable(agent) &&
                    agentFixRoute(agent) === 'enable')),
            )
          : defaultCanStart,
      ),
    onCancel: onClose,
    onLeave,
    allowedPaths: ['/apps', '/registry', '/customize', '/agents', STATION_PATH],
    revalidate: async () => {
      // Visual skills can show in the composer (opened there, or handed
      // over from Home with a message), so a Registry round trip refetches
      // them whenever this is not a fork.
      if (!member) await experienceInventory.refetch();
      if (refreshSetup) await refreshSetup();
      else
        await Promise.all([
          refetchAgentConnections?.(),
          refetchModelConnections?.(),
        ]);
    },
    onResume: (error) => {
      onReturnFromSetup?.();
      if (showStart) setAgentSearch('');
      setAdmissionError(error);
      setReturnedFromSetup(true);
      const slug = preservedAgentSlug.current;
      const index = slug
        ? flatList.findIndex((agent) => agent.slug === slug)
        : -1;
      setSelectedAgentIndex(index);
      if (slug && index < 0) setSelectFeedback(AGENT_GONE_FROM_LIST);
      if (
        selectedContext !== GLOBAL_CONTEXT &&
        !projects.some((project) => project.slug === selectedContext)
      ) {
        setSelectFeedback(
          'The workspace you selected is no longer available. Choose a workspace to continue.',
        );
      }
    },
  });
  const beginSetup = (path: string, agentSlug?: string) => {
    // Shown once setup makes it ready; backing out leaves the working choice.
    if (showStart && agentSlug)
      start.chooseAgent(agentSlug, { untilReady: true });
    if (!setupReturn.begin(path)) {
      setSelectFeedback('Reconnect to this Station before opening setup.');
      return;
    }
    preservedAgentSlug.current =
      agentSlug ?? flatList[selectedAgentIndex]?.slug;
    preserveSetupContext.current = true;
    contextSelectionTouchedRef.current = true;
    setContextOpen(false);
    setChipMenu(null);
    setModelPickerAgent(null);
  };
  const checkingSetup =
    returnedFromSetup && (setupFetching || runtimeFetching || modelsFetching);
  const returnError = returnedFromSetup
    ? (admissionError ?? setupError ?? runtimeError ?? modelsError)
    : undefined;
  useEffect(() => {
    if (
      !returnedFromSetup ||
      checkingSetup ||
      setupError ||
      runtimeError ||
      modelsError
    )
      return;
    const slug = preservedAgentSlug.current;
    if (!slug) return;
    const index = flatList.findIndex((agent) => agent.slug === slug);
    if (index !== selectedAgentIndex) {
      setSelectedAgentIndex(index);
      if (index < 0) setSelectFeedback(AGENT_GONE_FROM_LIST);
    }
  }, [
    checkingSetup,
    returnedFromSetup,
    setupError,
    selectedAgentIndex,
    flatList,
    modelsError,
    runtimeError,
    setSelectFeedback,
  ]);

  // archive#1089: the directory the highlighted agent will actually be
  // launched in. Derived from the agent, not just the project, because an
  // engine connection's own Working Directory outranks `$HOME` for a project
  // that names no directory — see resolveNewChatWorkspaceHint.
  const workspaceHint = resolveNewChatWorkspaceHint({
    agent: showStart ? draftAgent : flatList[selectedAgentIndex],
    project: selectedProject,
    acpConnections,
    // #4389: a No project chat's own folder on this Station.
    noProjectChatFolder: isGlobal ? noProjectChatFolder : undefined,
  });
  // Where a project with no folder would run with this Agent.
  const folderlessHint = resolveNewChatWorkspaceHint({
    agent: showStart ? draftAgent : flatList[selectedAgentIndex],
    project: undefined,
    acpConnections,
  });
  // Close context dropdown on outside click
  useEffect(() => {
    if (!contextOpen || isMobile) return;
    const handler = (e: MouseEvent) => {
      if (contextRef.current && !contextRef.current.contains(e.target as Node))
        setContextOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [contextOpen, isMobile]);

  // Focus agent input on mount and when context dropdown closes
  useEffect(() => {
    // Opening a picker must never summon the software keyboard before a phone
    // user asks to type. Desktop keeps the fast keyboard-first flow.
    if (isMobile || contextOpen) return;
    const focus = () => {
      if (
        document.activeElement?.closest('[role="menu"]') ||
        canFocusDraft?.() === false
      )
        return;
      if (showStart) promptRef.current?.focus();
      else agentInputRef.current?.focus();
    };
    if (initialStartupIsActive())
      return afterInitialStartup(() => {
        if (document.activeElement === document.body) focus();
      });
    focus();
  }, [canFocusDraft, contextOpen, isMobile, showStart]);

  // Keyed on the item ids: the dock builds a new draft object every render,
  // and re-selecting on each one would bring back a chip the user removed.
  const draftContextKey = draftContext?.items
    .map((item) => item.id)
    .join('\u001f');
  // biome-ignore lint/correctness/useExhaustiveDependencies: draftContextKey is the identity of draftContext's items; the effect reads the current object.
  useEffect(() => {
    setSelectedDraftContextIds((current) =>
      preserveSetupContext.current
        ? current.filter((id) =>
            draftContext?.items.some((item) => item.id === id),
          )
        : draftContext?.items.map((item) => item.id) || [],
    );
  }, [draftContextKey]);

  useEffect(() => {
    const selectedProjectStillExists = projects.some(
      (project) => project?.slug === selectedContext,
    );
    if (selectedContext !== GLOBAL_CONTEXT && !selectedProjectStillExists) {
      // Home's chosen project is kept, never swapped for a default; the start
      // refuses it out loud once the list says it is gone.
      if (startSelection && selectedContext === startSelection.context) {
        if (projectCatalogResolved && projectsLoaded) refuseMissingProject();
        return;
      }
      if (preserveSetupContext.current) {
        if (returnedFromSetup && projectCatalogResolved)
          setSelectFeedback(
            'The workspace you selected is no longer available. Choose a workspace to continue.',
          );
        return;
      }
      setSelectedContext(
        resolveNewChatInitialContext(activeProjectSlug, projects),
      );
      setSelectedAgentIndex(0);
      return;
    }
    if (contextPending && resolvedStartContext !== undefined) {
      setSelectedContext(resolvedStartContext);
      setSelectedAgentIndex(0);
    }
  }, [
    activeProjectSlug,
    projects,
    selectedContext,
    returnedFromSetup,
    projectCatalogResolved,
    projectsLoaded,
    contextPending,
    resolvedStartContext,
    startSelection,
    setSelectFeedback,
  ]);

  const stationIdForEnvironment = (environmentId: string | undefined) =>
    effectiveExecutionStationId(
      environmentId,
      selectedProject?.defaultEnvironment,
    );
  const [memoryMode, setMemoryMode] = useState<InitialChatMemoryMode>();
  const [memoryTrigger, setMemoryTrigger] = useState<HTMLElement>();
  const memoryAvailable =
    previewFlags.has('private-memory') &&
    requestAuthority?.isCurrent() &&
    !shaping &&
    !experience &&
    stationIdForEnvironment(startEnvironmentId) === 'current';
  const memoryBlocked =
    memoryMode && !memoryAvailable
      ? 'Choose a chat on this Station or reset private memory.'
      : undefined;
  const workspaceEnabled = previewFlags.has('start-workspace-choice');
  const workspace = useStartWorkspaceChoice(
    JSON.stringify([namespace, selectedContext]),
    workspaceEnabled,
    selectionModel.projectChatDefaults,
    startSelection?.context === selectedContext
      ? startSelection?.workspaceMode
      : undefined,
  );
  const workspaceModeFor = (environmentId: string | undefined) =>
    !targetStart.active &&
    !shaping &&
    !experience &&
    stationIdForEnvironment(environmentId) === 'current'
      ? workspaceEnabled
        ? workspace.mode
        : startSelection?.context === selectedContext
          ? startSelection.workspaceMode
          : undefined
      : undefined;
  const worktreeBaseNoteForEnvironment = (environmentId: string | undefined) =>
    worktreeBaseNoteForStation(
      selectionModel.projectChatDefaults,
      stationIdForEnvironment(environmentId),
      workspaceModeFor(environmentId),
    );

  const approvalSources = {
    acpConnections,
    projectDefault: selectionModel.projectChatDefaults?.approvalMode.resolved,
    projectDefaultUnavailable: selectionModel.projectChatDefaultsUnavailable,
    pick: approvalPick,
  };
  const inheritedApproval = useStartApproval(
    { ...approvalSources, pick: undefined },
    agents,
  );
  const {
    begin: beginStartAnother,
    resetFeedback: resetStartFeedback,
    announcement: startAnnouncement,
    recovery: startRecovery,
    unconfirmedPrompt,
  } = useStartAnother({
    prompt,
    approvalPick,
    inheritedMode: (slug) => inheritedApproval(slug).startMode,
    isDraftCurrent: () => requestActive.current,
    unlockDraft: () => {
      submitInFlight.current = false;
      sendingAnother.current = false;
      setSubmitting(false);
    },
    updateFeedback: setSelectFeedback,
    resetApproval: (reason) =>
      setApprovalPick(
        reason === 'accepted' &&
          (startSelection?.approvalMode === 'ask' ||
            startSelection?.approvalMode === 'connection-default')
          ? startSelection.approvalMode
          : undefined,
      ),
    clearDraft: () => {
      setMemoryMode(undefined);
      setPrompt('');
      setStartFiles([]);
      setSelectedDraftContextIds([]);
      setSelectFeedback(null);
    },
    focusDraft: () => {
      if (!isMobile && canFocusDraft?.() !== false) promptRef.current?.focus();
    },
  });

  const handleSelect = (
    agent: AgentData,
    options: {
      /** Started from the composer: its prompt and context are the message. */
      composer?: boolean;
      another?: boolean;
      /** Home's Model choice, used as given (a start from Home). */
      choice?: NewChatModelChoice;
      /** Called once with whether the dock accepted the start (its handler resolved). */
      onOutcome?: (accepted: boolean) => void;
    } = {},
  ) => {
    const composer = options.composer === true;
    const choice =
      options.choice ??
      (composer
        ? start.modelChoiceFor(agent)
        : modelChoices[modelChoiceKey(agent)]);
    const remoteChoice = Boolean(
      choice?.environmentId && choice.environmentId !== 'current',
    );
    // A typed message is sent; context alone (or a visual skill) is placed in
    // the new chat's composer to review, as an Agent-row start always did.
    const sendInitialMessage =
      composer && Boolean(prompt.trim()) && !experience;
    if (
      memoryMode &&
      (memoryBlocked ||
        stationIdForEnvironment(choice?.environmentId) !== 'current')
    ) {
      setSelectFeedback(
        'Choose a chat on this Station or reset private memory.',
      );
      return;
    }
    if (options.another && (!startAnotherOffered || !canStart || problem))
      return;
    if (composer && addedModels.length && !sendInitialMessage) return;
    if (
      !requestActive.current ||
      (initialAuthority.current && !initialAuthority.current.isCurrent())
    )
      return;
    if (setupReturn.pending) return;
    if (worktreeBaseNoteForEnvironment(choice?.environmentId)) {
      setShowChatOptions(true);
      return;
    }
    if (
      composer &&
      (runtimeError ||
        modelsError ||
        setupError ||
        setupFetching ||
        runtimeFetching ||
        modelsFetching ||
        !projectCatalogResolved)
    ) {
      setSelectFeedback(
        'Wait for chat setup to finish checking, or retry the failed connection read.',
      );
      return;
    }
    if (checkingSetup) {
      setSelectFeedback('Wait for connections to finish checking.');
      return;
    }
    if (
      returnedFromSetup &&
      (admissionError || setupError || runtimeError || modelsError)
    ) {
      setSelectFeedback(
        'Connections could not be rechecked. Retry before starting a chat.',
      );
      return;
    }
    // Keyboard selection (Enter on the filtered list) reaches here with no
    // availability filter, so this must speak rather than return silently —
    // the pointer path never arrives (the row button is disabled).
    if (agent.available === false && !remoteChoice) {
      // archive#3027: Enter on an enableable alias row triggers Enable, the
      // same action its visible button offers; non-enableable rows keep
      // speaking their reason. A connection remedy outranks Enable on the
      // keyboard path too (mirrors the row's rendering): fix the connection
      // first.
      if (
        resolveNewChatAgentEnable(agent) &&
        agentFixRoute(agent) === 'enable'
      ) {
        void handleEnable(agent);
        return;
      }
      setSelectFeedback(
        resolveNewChatAgentUnavailability(agent)?.description ??
          NEW_CHAT_AGENT_UNAVAILABLE_FALLBACK,
      );
      return;
    }
    setSelectFeedback(null);
    try {
      trackRecentAgent(agent.slug);
    } catch {
      // Storage may be unavailable (quota, private browsing) — recency
      // tracking is best-effort and must never block starting the chat.
    }
    const draftItems =
      draftContext?.items.filter((item) =>
        selectedDraftContextIds.includes(item.id),
      ) || [];
    const initialMessage = composer
      ? composeStartMessage(prompt, draftItems, draftContext?.framing)
      : (initialPrompt ??
        buildCodingChatInitialMessage(draftItems, draftContext?.framing));
    const defaultEffectiveModel = defaultEffectiveModelForAgent(agent);
    if (choice?.environmentId && choice.environmentId !== 'current') {
      if (startFiles.length > 0) {
        setSelectFeedback(
          'This remote start takes text only. Remove the files, or choose an engine on this Station.',
        );
        setShowChatOptions(true);
        return;
      }
      if (startSelection?.autopilot) {
        setSelectFeedback(
          'Autopilot is set for a chat on this Station. Choose an engine here to start.',
        );
        setShowChatOptions(true);
        return;
      }
      if (
        experience ||
        !choice.executionAgentId ||
        !choice.expectedDefinitionFingerprint ||
        choice.expectedDefinitionFingerprint !== agent.definitionFingerprint
      ) {
        setSelectFeedback(
          experience
            ? 'Visual skills aren’t available for this remote start.'
            : 'Choose a verified engine on that Station before starting.',
        );
        setShowChatOptions(true);
        return;
      }
      if (targetStart.active && onConversationStarted) {
        if (!targetStart.ready) {
          setShowChatOptions(true);
          setSelectFeedback(
            'Choose a project on that Station, or start without a project.',
          );
          return;
        }
        try {
          startedRef.current = true;
          if (!targetStart.connection?.isCurrent())
            throw new Error('Reconnect to the selected Station.');
          onConversationStarted(agent, {
            connection: targetStart.connection,
            executionAgentId: choice.executionAgentId,
            expectedDefinitionFingerprint: choice.expectedDefinitionFingerprint,
            projectSlug: targetStart.project?.slug,
            projectName: targetStart.project?.name,
            model: choice.modelId,
            providerOptions: choice.providerOptions,
            text: initialMessage ?? '',
          });
        } catch (error) {
          startedRef.current = false;
          setSelectFeedback(userFacingErrorMessage(error));
          setShowChatOptions(true);
        }
        return;
      }
      setRemoteLaunch({ profile: agent, choice, prompt: initialMessage ?? '' });
      setShowChatOptions(true);
      return;
    }
    // A Model chosen before this dialog (Home's chip, or before a setup
    // journey) can have gone meanwhile: check it before starting on it. A
    // choice kept from earlier in this tab goes the same way when the engine
    // reconnects with another catalog, so it is refused when the catalog is
    // known and no longer lists it. Availability is not checked there: an
    // engine that is merely not ready is reported by its own setup repair.
    const startModels = selectionModel.executionModelsForAgent(agent);
    const isChosen = (model: (typeof startModels)[number]) =>
      startModelKey(model) ===
      startModelKey({
        id: choice?.modelId ?? '',
        providerId: choice?.providerId || model.providerId,
        executionAgentId: choice?.executionAgentId,
      });
    const validated = validateAddedModels(
      composer && sendInitialMessage ? addedModels : [],
      startModels,
      agent,
    );
    if ('reason' in validated) {
      setSelectFeedback(validated.reason);
      return;
    }
    const selected = validated.models;
    if (
      choice?.modelId &&
      // Not listed yet is not gone; the server has the last word at the start.
      selectionModel.stillAnsweringFor(agent).length === 0 &&
      (returnedFromSetup || options.choice !== undefined
        ? !startModels.some(
            (model) => isChosen(model) && model.available !== false,
          )
        : startModels.length > 0 && !startModels.some(isChosen))
    ) {
      setSelectFeedback(
        'The Model you selected is no longer available. Choose a Model to continue.',
      );
      // An automatic start shows the composer, message kept, to choose one.
      setShowChatOptions(true);
      openModelPicker(agent);
      return;
    }
    const sessionModel =
      choice?.modelId ?? defaultEffectiveModel.id ?? undefined;
    const modelSource = choice?.modelId
      ? ('session override' as const)
      : defaultEffectiveModel.source;
    // archive#3013: dispatch is guarded because `onSelect` is the parent's handler —
    // a throw there (a failed lazy chunk, a broken route) previously vanished,
    // which from the user's seat is identical to the silent fall-through.
    const dispatch = (projectSlug?: string, projectName?: string) => {
      if (selected.length + 1 > MAX_START_MODELS) {
        setSelectFeedback('Choose up to four models.');
        return;
      }
      if (
        experience &&
        (experienceInventory.error ||
          experienceInventory.isFetching ||
          !currentExperience ||
          !skillExperiencesCanExecute(experienceInventory.data) ||
          authorityStatus !== 'verified' ||
          !namespace ||
          !requestAuthority?.isCurrent())
      ) {
        setSelectFeedback(
          'This visual skill cannot start on this Station. Refresh its source and check Station support; your input is retained.',
        );
        return;
      }
      if (
        experience?.definition.requiredContext.some(
          (context) => context.kind === 'project' && context.required,
        ) &&
        !projectSlug
      ) {
        setSelectFeedback('Choose a workspace for this visual skill.');
        return;
      }
      if (
        experience?.definition.requiredContext.some(
          (context) => context.kind === 'conversation' && context.required,
        )
      ) {
        setSelectFeedback(
          'This visual skill requires an existing conversation. Open it there.',
        );
        return;
      }
      const experienceDraft: SkillExperienceDraft | undefined =
        experience && namespace && requestAuthority
          ? {
              namespace,
              apiBase: requestAuthority.apiBase,
              definition: experience.definition,
              start: {
                identity: experience.identity,
                inputs: experienceInputs,
              },
            }
          : undefined;
      try {
        if (composer && submitInFlight.current) return;
        if (composer) {
          submitInFlight.current = true;
          sendingAnother.current = options.another === true;
          resetStartFeedback();
          if (
            options.another &&
            (startVoice?.state === 'listening' ||
              startVoice?.state === 'transcribing')
          )
            startVoice.onStop();
          setSubmitting(true);
        }
        startedRef.current = !options.another;
        const argsFor = (
          model: string | undefined,
          source: EffectiveModelSource,
          modelChoice: NewChatModelChoice | undefined,
          tail: ReturnType<typeof startTailFor>,
          engineDefault = defaultEffectiveModel,
        ): StartChatArguments => {
          return [
            agent,
            projectSlug,
            projectName,
            initialMessage ||
              (experience
                ? `Start ${experience.definition.title}.`
                : undefined),
            model,
            source,
            engineDefault.id || undefined,
            engineDefault.source,
            modelChoice?.providerOptions,
            modelChoice?.providerId,
            modelChoice?.providerType,
            ...tail,
          ];
        };
        const ambientContext = shaping ? TASK_SHAPING_INSTRUCTION : undefined;
        const args = argsFor(
          sessionModel,
          modelSource,
          choice,
          startTailFor(choice, {
            experience: experienceDraft,
            send: sendInitialMessage,
            files: startFiles,
            ambientContext,
            approval: approvalPick,
            memoryMode,
            workspaceMode: workspaceModeFor(choice?.environmentId),
          }),
        );
        const startSequence =
          options.another || (onSelectSeveral && selected.length);
        const starts = startSequence
          ? [
              {
                selection: readStartChatSelection(args),
                label: draftModel
                  ? startModelLabel(
                      draftModel,
                      startEffort(choice?.providerOptions),
                    )
                  : defaultEffectiveModel.label,
              },
              ...selected.map((model) => {
                const modelChoice = {
                  modelId: model.id,
                  providerId: model.providerId,
                  providerType: model.providerType,
                  providerOptions: sanitizeRuntimeOptionsForModel(
                    model,
                    model.effort ? { effort: model.effort } : {},
                  ),
                  executionAgentId: model.executionAgentId,
                  expectedDefinitionFingerprint:
                    model.expectedDefinitionFingerprint,
                  environmentId: choice?.environmentId,
                };
                const engine = agents.find(
                  ({ slug }) => slug === model.executionAgentId,
                );
                return {
                  selection: readStartChatSelection(
                    argsFor(
                      model.id,
                      'session override',
                      modelChoice,
                      startTailFor(modelChoice, {
                        send: true,
                        ambientContext,
                        approval: approvalPick,
                        memoryMode,
                        workspaceMode: workspaceModeFor(
                          modelChoice.environmentId,
                        ),
                      }),
                      engine
                        ? defaultEffectiveModelForAgent(engine)
                        : defaultEffectiveModel,
                    ),
                  ),
                  label: startModelLabel(model, model.effort),
                };
              }),
            ]
          : undefined;
        let admitted = !options.another;
        void Promise.resolve(
          options.another && onStartAnother && starts
            ? onStartAnother(
                starts,
                prompt,
                beginStartAnother(starts, (accepted) => {
                  admitted = accepted;
                }),
              )
            : onSelectSeveral && starts
              ? onSelectSeveral(starts, prompt)
              : onSelect(...args),
        )
          .then(() => {
            if (!admitted) return;
            options.onOutcome?.(true);
            // A chat was started on this engine: if a held start for it did not
            // go earlier, the ordinary default rule applies to it again.
            if (taskScope && agent.execution?.agentConnectionId)
              clearDeclinedNewChatDefault({
                agentSlug: agent.slug,
                connectionId: String(agent.execution.agentConnectionId),
                stationKey: stationIdentityKey(taskScope),
              });
            try {
              trackContextAgent(namespace, selectedContext, agent.slug);
            } catch {
              /* Recency must not block a started chat. */
            }
          })
          .catch((error) => {
            options.onOutcome?.(false);
            submitInFlight.current = false;
            sendingAnother.current = false;
            startedRef.current = false;
            setSubmitting(false);
            console.error('New chat start failed:', error);
            setSelectFeedback(
              'Could not start the chat. Try again; if it keeps failing, restart Station.',
            );
          });
      } catch (error) {
        options.onOutcome?.(false);
        submitInFlight.current = false;
        sendingAnother.current = false;
        startedRef.current = false;
        setSubmitting(false);
        console.error('New chat start failed:', error);
        setSelectFeedback(
          'Could not start the chat. Try again; if it keeps failing, restart Station.',
        );
      }
    };
    if (isGlobal) {
      dispatch();
    } else if (selectedProject) {
      dispatch(selectedProject.slug, selectedProject.name);
    } else {
      // The selected context names a project this modal cannot resolve
      // (mid-refetch, or a stale slug the reset effect has not caught yet).
      // Dispatching would target a workspace the server cannot resolve
      // either; swallowing the click is worse. Say what to do.
      setSelectFeedback(
        'This chat needs a project — pick one, or choose "No project".',
      );
    }
  };

  const modelChoiceFor = (agent: AgentData) =>
    modelChoices[modelChoiceKey(agent)];
  // The model-gone picker reads the composer's shared choice when the
  // composer shows, and a fork's local one otherwise.
  const pickerChoiceFor = (agent: AgentData) =>
    showStart ? start.modelChoiceFor(agent) : modelChoiceFor(agent);
  const modelFor = (agent: AgentData) =>
    resolveModelChoice(
      modelChoiceFor(agent),
      defaultEffectiveModelForAgent(agent),
      modelsForAgent(agent),
    );

  const updateModelChoice = (
    agent: AgentData,
    update: (
      current: NonNullable<(typeof modelChoices)[string]>,
    ) => NonNullable<(typeof modelChoices)[string]>,
  ) => {
    const key = modelChoiceKey(agent);
    setModelChoices((current) => ({
      ...current,
      [key]: update(current[key] ?? { providerOptions: {} }),
    }));
  };
  const modelPickerModels = modelPickerAgent
    ? modelsForAgent(modelPickerAgent)
    : [];
  const modelPickerDefault = modelPickerAgent
    ? defaultEffectiveModelForAgent(modelPickerAgent)
    : undefined;
  // A pending global catalog must not obscure an already-resolved ACP or
  // Agent-local catalog. When this Agent has no resolved models yet, keep the
  // shared picker mounted so it still owns focus, Escape, and the close action.
  // An engine that is still being asked has not said "none" yet.
  const awaitingModels = (agent: AgentData) =>
    modelsForAgent(agent).length === 0 &&
    (modelsLoading ||
      selectionModel.stillAnsweringFor(agent).some((one) => !one.noAnswer));
  const modelPickerLoading =
    !!modelPickerAgent && awaitingModels(modelPickerAgent);
  const pickerProviders = modelPickerProviders(
    modelPickerModels,
    modelConnections,
  );

  // archive#3027: Enable, shared with Home's composer. In the composer it
  // chooses the Agent (nothing starts); in the list and the automatic start
  // it behaves as if the user picked the resulting Agent.
  const { enable: handleEnable, inFlight: enableInFlight } = useAgentEnable({
    scopedAgents,
    selectedProjectSlug: selectedProject?.slug,
    isCurrent: () =>
      requestActive.current &&
      (!initialAuthority.current || initialAuthority.current.isCurrent()),
    onFeedback: setSelectFeedback,
    refreshSetup,
    onReady: (agent, created) => {
      if (showStart) {
        start.chooseAgent(agent.slug);
        setChipMenu(null);
        if (created && refreshSetup) void refreshSetup().catch(() => undefined);
      } else handleSelect(agent);
    },
  });

  const repairAgent = (agent: AgentData, route: AgentFixRoute) => {
    if (route === 'enable' && resolveNewChatAgentEnable(agent)) {
      if (!enableInFlight) void handleEnable(agent);
      return;
    }
    beginSetup(
      route === 'edit'
        ? `/agents/${encodeURIComponent(agent.slug)}`
        : route === 'models'
          ? '/customize/providers'
          : agent.execution?.agentConnectionId
            ? `/customize/engines/${encodeURIComponent(agent.execution.agentConnectionId)}`
            : '/customize/engines',
      agent.slug,
    );
  };

  const selectAfterAccountCheck = useEffectEvent(handleSelect);
  const startWorkingDefaults = useEffectEvent(
    (ready?: AgentData, prepare?: AgentData) => {
      // The last owner before the chat starts: a start held for a sign-in
      // checks what it was bound to once more, on what is true now.
      if (ready && (startBinding || startBindingInvalid)) {
        const unbound = boundStartRefusal(ready);
        if (unbound) {
          refuseBoundStart(unbound);
          return;
        }
        // The account is read here, at the last owner before the chat starts:
        // the default account must be signed in, chats must run on it, and it
        // must still be in the credential namespace it was signed in under.
        // A read that cannot say is a refusal. Only a start the dock accepts is
        // reported as verified.
        const binding = startBinding;
        const scope = taskScope;
        void (async () => {
          const refusal = await readBoundAccountRefusal(binding, scope);
          if (
            !requestActive.current ||
            (initialAuthority.current && !initialAuthority.current.isCurrent())
          )
            return refuseBoundStart(
              refusal ?? 'this request is no longer current',
            );
          if (refusal) return refuseBoundStart(refusal);
          let decided = false;
          // Only a refusal is the dialog's to report: an accepted start is
          // reported by the dock once the first send is admitted.
          const decide = (accepted: boolean) => {
            if (decided) return;
            decided = true;
            if (!accepted) onBoundStart?.('refused');
          };
          selectAfterAccountCheck(ready, {
            choice: startSelection?.model,
            onOutcome: decide,
          });
          // A start the dialog turned back (feedback shown, nothing dispatched).
          if (!startedRef.current) decide(false);
        })();
        return;
      }
      if (ready) handleSelect(ready, { choice: startSelection?.model });
      else if (prepare) void handleEnable(prepare);
    },
  );
  // Home's chips chose an Agent this dock cannot start: say so and show the
  // composer, prompt and choices intact, rather than start another Agent.
  // The draft names it, and says in its own line that it can't start.
  const refusePinnedStart = useEffectEvent(() => setShowChatOptions(true));

  // A start held for a sign-in goes ahead only on exactly what it was bound to.
  // Checked here, where the Agent list and Station choice are, at the moment
  // the start would be sent.
  const boundStartRefusal = useEffectEvent((pinned: AgentData | undefined) =>
    startBinding
      ? startBindingRefusal(startBinding, {
          stationKey: taskScope ? stationIdentityKey(taskScope) : '',
          station: effectiveExecutionStationId(
            startSelection?.model?.environmentId,
            selectedProject?.defaultEnvironment,
          ),
          connectionId: pinned?.execution?.agentConnectionId,
          agentSlug: pinned?.slug,
        })
      : startBindingInvalid
        ? 'what the start was bound to could not be read'
        : undefined,
  );
  const readBoundAccountRefusal = async (
    binding: NewChatStartBinding | undefined,
    scope: typeof taskScope,
  ): Promise<string | undefined> => {
    if (!binding || !scope) return 'Station could not confirm the sign-in';
    try {
      const accounts = await fetchEngineAccounts(binding.connectionId, scope);
      if (
        !scope.isCurrent() ||
        stationIdentityKey(scope) !== binding.stationKey
      )
        return 'this page is connected to a different Station than the one you signed in on';
      return accountBindingRefusal(binding, accounts);
    } catch {
      return 'Station could not confirm the sign-in';
    }
  };
  const refuseBoundStart = useEffectEvent((reason: string) => {
    onBoundStart?.('refused');
    setShowChatOptions(true);
    setSelectFeedback(
      `Your message was not sent: ${reason}. It is kept here; choose where it should go and press Start.`,
    );
  });
  // The dock refused a bound start when it took the request: the composer
  // shows the message and says why, with nothing started.
  const refusalShown = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: shown once per request; the setter is stable.
  useEffect(() => {
    if (!startRefusal || refusalShown.current) return;
    refusalShown.current = true;
    setSelectFeedback(
      `Your message was not sent: ${startRefusal}. It is kept here; choose where it should go and press Start.`,
    );
  }, [startRefusal]);

  const refuseMissingProject = useEffectEvent(() => {
    setShowChatOptions(true);
    setSelectFeedback(
      'The project you chose is no longer available. Choose a project to continue; your message is kept.',
    );
  });

  // Seed what Home handed over (a start that fell back, or a hand-off): the
  // chosen Agent, then that Agent's Model choice once it resolves.
  const seededSelection = useRef(false);
  useEffect(() => {
    // Only once the composer shows: an automatic start uses the selection as
    // given and must not write it to memory before anything starts.
    if (seededSelection.current || !startSelection?.agentSlug || automaticMode)
      return;
    seededSelection.current = true;
    // A hand-off for setup carries an Agent that is not ready yet; the draft
    // shows it once it is, and the working default until then.
    start.chooseAgent(startSelection.agentSlug, {
      untilReady: handoff?.kind === 'repair',
    });
  }, [start, startSelection, automaticMode, handoff?.kind]);
  const seededModel = useRef(false);
  useEffect(() => {
    if (
      seededModel.current ||
      automaticMode ||
      !startSelection?.model ||
      !draftAgent ||
      draftAgent.slug !== startSelection.agentSlug
    )
      return;
    seededModel.current = true;
    start.seedModelChoice(draftAgent, startSelection.model);
  }, [automaticMode, draftAgent, start, startSelection]);

  useEffect(() => {
    if (
      !automaticMode ||
      discoveryInProgress ||
      selectFeedback ||
      automaticStartAttempted.current ||
      setupReturn.pending ||
      runtimeLoading ||
      modelsLoading ||
      runtimeFetching ||
      modelsFetching ||
      setupFetching ||
      checkingSetup ||
      setupError ||
      runtimeError ||
      modelsError ||
      returnError ||
      contextPending ||
      !selectedContextResolved ||
      (!isGlobal && !projectCatalogResolved)
    )
      return;
    const pinnedSlug = startSelection?.agentSlug;
    if (startSelection && !isGlobal && !selectedProject) {
      // Not yet known: the dock's own list is still loading.
      if (!projectsLoaded) return;
      automaticStartAttempted.current = true;
      refuseMissingProject();
      return;
    }
    if (pinnedSlug || startBinding || startBindingInvalid) {
      const pinned = flatList.find((agent) => agent.slug === pinnedSlug);
      automaticStartAttempted.current = true;
      const unbound = boundStartRefusal(pinned);
      if (unbound) {
        refuseBoundStart(unbound);
        return;
      }
      if (
        pinned &&
        canStartAgent(
          pinned,
          startSelection?.model,
          targetStart.active &&
            startSelection?.model?.environmentId === startEnvironmentId,
        )
      )
        startWorkingDefaults(pinned);
      else refusePinnedStart();
      return;
    }
    if (
      start.waiting ||
      (!defaultSelection?.agent && selectionModel.agentsUpdating)
    )
      return;
    if (
      problem ||
      defaultSelection?.settledGone ||
      (defaultSelection?.agent && !defaultCanStart)
    ) {
      automaticStartAttempted.current = true;
      // The draft names it, with what it needs and the button that helps.
      setShowChatOptions(true);
      return;
    }
    const ready =
      defaultSelection?.agent ??
      // Several are ready, and this is the one the person just set up here.
      (preparedEngineId
        ? flatList.find(
            (agent) =>
              agent.engineId === preparedEngineId &&
              agentRunnability(agent).runnable,
          )
        : undefined);
    if (!ready && defaultSelection?.needsChoice) {
      automaticStartAttempted.current = true;
      // The draft shows "Choose agent", and its Start asks.
      setShowChatOptions(true);
      return;
    }
    const prepare = ready
      ? undefined
      : flatList.find(
          (agent) =>
            resolveNewChatAgentEnable(agent) &&
            agentFixRoute(agent) === 'enable',
        );
    if (!ready && !prepare) return;
    automaticStartAttempted.current = true;
    startWorkingDefaults(ready, prepare);
  }, [
    automaticMode,
    discoveryInProgress,
    selectFeedback,
    setupReturn.pending,
    runtimeLoading,
    modelsLoading,
    runtimeFetching,
    modelsFetching,
    setupFetching,
    checkingSetup,
    setupError,
    runtimeError,
    modelsError,
    returnError,
    isGlobal,
    projectCatalogResolved,
    contextPending,
    selectedContextResolved,
    startSelection,
    targetStart.active,
    startEnvironmentId,
    selectedProject,
    projectsLoaded,
    defaultSelection?.agent,
    defaultCanStart,
    problem,
    start.waiting,
    defaultSelection?.settledGone,
    selectionModel.agentsUpdating,
    defaultSelection?.needsChoice,
    preparedEngineId,
    flatList,
    startBinding,
    startBindingInvalid,
  ]);

  // A hand-off from Home's composer: run the setup journey (or open visual
  // skills) here, where the draft survives the page change. Once.
  const handoffRan = useRef(false);
  const runHandoffRepair = useEffectEvent(
    (agent: AgentData, route: AgentFixRoute) => repairAgent(agent, route),
  );
  const runHandoffSetup = useEffectEvent(beginSetup);
  useEffect(() => {
    if (!handoff || handoffRan.current || !showStart) return;
    if (handoff.kind === 'memory') {
      handoffRan.current = true;
      if (promptRef.current) setMemoryTrigger(promptRef.current);
      return;
    }
    if (handoff.kind === 'skills') {
      handoffRan.current = true;
      setSkillsOpen(true);
      return;
    }
    if (handoff.kind === 'connections' || handoff.kind === 'fleet') {
      handoffRan.current = true;
      runHandoffSetup(
        handoff.kind === 'fleet' ? STATION_FLEET_PATH : '/customize/engines',
      );
      return;
    }
    if (runtimeLoading || modelsLoading || contextPending) return;
    handoffRan.current = true;
    const agent =
      flatList.find((candidate) => candidate.slug === handoff.agentSlug) ??
      scopedAgents.find((candidate) => candidate.slug === handoff.agentSlug);
    if (agent) runHandoffRepair(agent, handoff.route);
    else setSelectFeedback(AGENT_GONE_FROM_LIST);
  }, [
    handoff,
    showStart,
    runtimeLoading,
    modelsLoading,
    contextPending,
    flatList,
    scopedAgents,
    setSelectFeedback,
  ]);

  // The composer's chips: a skeleton while the start path cannot yet say
  // what it will use, never a guess.
  const accents = projectAccentBySlug;
  const draftModel = draftAgent ? start.modelFor(draftAgent) : undefined;
  const draftModelLabel = draftModel && startModelLabel(draftModel);
  const needsLocalSetup = Boolean(
    draftAgent &&
      stationIdForEnvironment(startEnvironmentId) === 'current' &&
      !agentRunnability(draftAgent).runnable,
  );
  const agentChip: StartAgentChip =
    runtimeLoading ||
    modelsLoading ||
    contextPending ||
    !selectedContextResolved ||
    // One that is ready can still be picked meanwhile, whatever the menu's
    // search shows.
    (choosingAgent &&
      !scopedAgents.some((agent) => agentRunnability(agent).runnable))
      ? { status: 'loading', retry: selectionModel.retrySettledAgent }
      : {
          status: 'ready',
          agent: draftAgent,
          agentName: start.settled && settledAgentName(start.settled),
          modelLabel: draftModelLabel,
          offeredModels: draftModel?.offered,
          effortLabel: draftModel?.effortLabel,
          executionAgent:
            agents.find(
              (entry) => entry.slug === draftModel?.executionAgentId,
            ) ?? draftAgent,
          executionAgentId: draftAgent
            ? start.modelChoiceFor(draftAgent)?.executionAgentId
            : undefined,
          environmentId: draftAgent
            ? start.modelChoiceFor(draftAgent)?.environmentId
            : undefined,
          onChooseModel: start.chooseOnlyModel,
          needsSetup: needsLocalSetup,
          modelNote: draftAgent
            ? newChatProjectModelNote({
                projectChatDefaults: selectionModel.projectChatDefaults,
                agentSlug: draftAgent.slug,
                effectiveModel:
                  selectionModel.defaultEffectiveModelForAgent(draftAgent),
                chosen: !!start.modelChoiceFor(draftAgent),
              })
            : undefined,
          approvalProjectDefault:
            selectionModel.projectChatDefaults?.approvalMode.resolved,
          approvalProjectDefaultUnavailable:
            selectionModel.projectChatDefaultsUnavailable,
          approvalPick,
          approvalConnections: acpConnections,
          onApprovalPick: sendingAnother.current ? undefined : setApprovalPick,
        };
  const draftChoice = draftAgent && start.modelChoiceFor(draftAgent);
  const worktreeBase = selectionModel.projectChatDefaults?.worktreeBase;
  const workspaceMode = workspaceModeFor(startEnvironmentId);
  const availability = workspaceEnabled
    ? selectionModel.projectChatDefaults?.workspaceChoice
    : undefined;
  const severalModelsOffered = Boolean(
    onSelectSeveral &&
      draftAgent &&
      agentChip.status === 'ready' &&
      selectedProject &&
      (availability
        ? (workspaceMode ?? availability.defaultMode) === 'worktree' &&
          availability.worktreeBase === 'commit'
        : worktreeBase !== undefined &&
          worktreeBase !== 'no-commits' &&
          worktreeBase !== 'jj') &&
      stationIdForEnvironment(startEnvironmentId) === 'current' &&
      !startFiles.length &&
      !sanitizeChatInput(prompt).trimStart().startsWith('/') &&
      !experience &&
      !startBinding &&
      !startBindingInvalid &&
      !shaping &&
      !targetStart.active,
  );
  const mainModel = {
    id: draftModel?.id ?? '',
    executionAgentId: draftChoice?.executionAgentId,
    providerId:
      draftChoice?.providerId ??
      (draftAgent && defaultEffectiveModelForAgent(draftAgent).providerId),
  };
  const mainEffort = startEffort(draftChoice?.providerOptions);
  const {
    addedModels,
    addedModelBlocked,
    addModel,
    removeModel,
    validateAddedModels,
  } = useSeveralModelChoices({
    agent: draftAgent,
    agents,
    offered: severalModelsOffered,
    mainModel,
    mainEffort,
    approvalSources,
  });
  const modelCount = 1 + addedModels.length;
  const startSeveral = modelCount > 1;
  const addModelMenuAvailable =
    severalModelsOffered && chipMenu?.agentSlug === draftAgent?.slug;
  useEffect(() => {
    if (chipMenu?.kind === 'add-model' && !addModelMenuAvailable)
      setChipMenu(null);
  }, [addModelMenuAvailable, chipMenu]);
  const projectChip: StartProjectChip = targetStart.active
    ? targetStart.projects.isPending
      ? { status: 'loading' }
      : {
          status: 'ready',
          label:
            targetStart.project?.name ??
            (targetStart.context === GLOBAL_CONTEXT
              ? NO_PROJECT_LABEL
              : `Choose a project on ${stationChoices.name}`),
          isGlobal: !targetStart.project,
          folder: targetStart.project?.workingDirectory
            ? `Project folder: ${targetStart.project.workingDirectory}`
            : undefined,
        }
    : contextPending
      ? { status: 'loading' }
      : {
          status: 'ready',
          // A project the list no longer has keeps its own name (its slug),
          // never a No project the start would not use.
          label:
            currentContextOption?.label ??
            (isGlobal ? NO_PROJECT_LABEL : selectedContext),
          isGlobal,
          accent: isGlobal ? undefined : accents.get(selectedContext),
          icon: isGlobal ? undefined : projectIconBySlug.get(selectedContext),
          folder: workspaceHintText(workspaceHint),
          folderIsHelp: workspaceHint.kind === 'managed',
          folderTitle:
            'path' in workspaceHint
              ? [
                  workspaceHint.kind === 'project'
                    ? workspaceHint.repositoryRemote
                    : undefined,
                  workspaceHint.path,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : undefined,
        };
  // Report the composer's actual selection. A remote draft chooses its
  // Project on the receiving Station and may still be waiting for a choice.
  const draftProject = () => {
    if (targetStart.active) {
      if (targetStart.context === GLOBAL_CONTEXT) return NO_PROJECT_LABEL;
      if (targetStart.connectionError || targetStart.projects.isError)
        return 'Project unavailable';
      if (targetStart.projects.isPending) return PROJECT_PENDING_LABEL;
      if (!targetStart.context) return 'Choose a project';
      return targetStart.project?.name ?? 'Project unavailable';
    }
    if (
      contextPending ||
      !selectedContextResolved ||
      (!isGlobal && !projectsLoaded)
    ) {
      return projectsUnavailable
        ? 'Project unavailable'
        : PROJECT_PENDING_LABEL;
    }
    return isGlobal
      ? NO_PROJECT_LABEL
      : (selectedProject?.name ?? 'Project unavailable');
  };
  const scopeProject = draftProject();
  const scopeStation =
    targetStart.connection?.stationName ?? stationChoices.name;
  const scopeAgent =
    agentChip.status === 'ready'
      ? (agentChip.agentName ?? draftAgent?.name)
      : undefined;
  const scopeModel = scopeAgent && mainModel.id ? draftModelLabel : undefined;
  const scopeProvider =
    scopeModel && draftModel
      ? (chatModelProvider(
          draftModel.offered,
          mainModel.id,
          mainModel.providerId,
        ) ??
        (!targetStart.active && mainModel.providerId
          ? modelConnections.find(({ id }) => id === mainModel.providerId)?.name
          : undefined))
      : undefined;
  const draftApproval =
    draftAgent && scopeAgent && !targetStart.active
      ? inheritedApproval(mainModel.executionAgentId ?? draftAgent.slug)
      : undefined;
  const scopeAccess = draftApproval?.supported
    ? approvalPick
      ? approvalModeLabel(approvalPick)
      : draftApproval.resolved.source === 'project unavailable'
        ? draftApproval.label
        : approvalModeLabel(draftApproval.startMode)
    : undefined;
  useLayoutEffect(() => {
    onScopeChange?.({
      project: scopeProject,
      station: scopeStation,
      agent: scopeAgent,
      model: scopeModel,
      provider: scopeProvider,
      access: scopeAccess ? `${scopeAccess} (requested)` : 'Set at start',
    });
    return () => onScopeChange?.(undefined);
  }, [
    onScopeChange,
    scopeProject,
    scopeStation,
    scopeAgent,
    scopeModel,
    scopeProvider,
    scopeAccess,
  ]);
  const stationReachable = useStationReachable();
  const contextSelected = Boolean(
    draftContext?.items.some((item) =>
      selectedDraftContextIds.includes(item.id),
    ),
  );
  const worktreeBaseNote = worktreeBaseNoteForEnvironment(startEnvironmentId);
  const signInLine =
    !targetStart.active &&
    draftAgent &&
    stationIdForEnvironment(startEnvironmentId) === 'current'
      ? engineSignInLine(
          agentConnections,
          draftAgent.execution?.agentConnectionId,
          Boolean(prompt.trim()),
        )
      : undefined;
  useWorktreeBaseRefresh(
    showStart && historyActive && Boolean(worktreeBaseNote),
    selectionModel.refetchProjectChatDefaults,
  );
  // Still being found out.
  const unknown =
    choosingAgent ||
    start.waiting ||
    contextPending ||
    !selectedContextResolved ||
    runtimeLoading ||
    modelsLoading ||
    checkingSetup ||
    setupReturn.pending ||
    !projectCatalogResolved;
  // Read again, what is known may change: Start waits, but the box takes no
  // sentence back meanwhile.
  const checking =
    unknown || setupFetching || runtimeFetching || modelsFetching;
  const failedToRead = Boolean(
    returnError || runtimeError || modelsError || setupError,
  );
  const canStart =
    !memoryBlocked &&
    !worktreeBaseNote &&
    unconfirmedPrompt !== prompt &&
    (Boolean(prompt.trim()) || Boolean(experience) || contextSelected) &&
    (!startSeveral || Boolean(prompt.trim())) &&
    !addedModelBlocked &&
    Boolean(
      needsChoice ||
        problem ||
        (draftAgent &&
          canStartAgent(draftAgent, draftChoice, targetStart.active)),
    ) &&
    !checking &&
    !failedToRead &&
    (!targetStart.active || targetStart.ready);
  const startAnotherOffered = Boolean(
    onStartAnother &&
      showStart &&
      draftAgent &&
      agentChip.status === 'ready' &&
      stationIdForEnvironment(startEnvironmentId) === 'current' &&
      !experience &&
      !startBinding &&
      !startBindingInvalid &&
      !shaping &&
      !targetStart.active,
  );
  const canStartAnother =
    canStart && !problem && Boolean(prompt.trim()) && !submitting;
  const sendAndStartAnother = () => {
    if (startAnotherOffered && canStartAnother && draftAgent)
      handleSelect(draftAgent, { composer: true, another: true });
  };
  const shortcutRegistry = useOptionalShortcutRegistry();
  const startAnotherChord = shortcutRegistry?.getDisplay(
    START_ANOTHER_SHORTCUT,
  );
  const startAnotherShortcut =
    startAnotherChord === 'Not set' ? undefined : startAnotherChord;
  const startAnotherAriaShortcut = startAnotherShortcut
    ?.replace('⌘', 'Meta+')
    .replace('⌃', 'Control+')
    .replace('⇧', 'Shift+')
    .replace('⌥', 'Alt+')
    .replace('Ctrl+', 'Control+');
  const chooseContext = (value: string) => {
    contextSelectionTouchedRef.current = true;
    setContextChosen(true);
    preservedAgentSlug.current = undefined;
    setSelectedContext(value);
    setSelectedAgentIndex(0);
    // The project chip is remembered: it rebinds the dock, as the project
    // switcher does, so the dock's next draft opens on it. Home keeps its own
    // pick and never reads this.
    if (projectBindable) bindProject(value);
    onProjectChosen?.(value === GLOBAL_CONTEXT ? undefined : value);
  };
  const closeChatRequest = () => {
    if (setupReturn.close()) requestActive.current = false;
  };

  // On a phone the model list replaces run setup. Its anchor must stay
  // mounted after the panel and its Add button close.
  const closeHandle = useRef<(() => void) | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const replaceRunSetup = severalModelsOffered && isMobile;
  const pickerAnchor = (trigger: HTMLElement) => {
    if (!replaceRunSetup) return trigger;
    closeHandle.current?.();
    return triggerRef.current ?? trigger;
  };
  const pickerInRunSetup =
    !isMobile &&
    severalModelsOffered &&
    (chipMenu?.kind === 'add-model' ||
      (chipMenu?.kind === 'model' &&
        chipMenu.trigger?.closest('.composer-run-panel')));
  const startPicker = showStart &&
    chipMenu &&
    (chipMenu.kind !== 'add-model' || addModelMenuAvailable) && (
      <StartPickerMenus
        menu={chipMenu}
        setMenu={setChipMenu}
        layer="popover"
        selection={selectionModel}
        start={start}
        context={selectedContext}
        search={agentSearch}
        onSearch={setAgentSearch}
        onFeedbackClear={() => setSelectFeedback(null)}
        onSetup={(kind) =>
          beginSetup(kind === 'fleet' ? STATION_FLEET_PATH : '/customize')
        }
        onRepair={repairAgent}
        enablePending={enableInFlight}
        interactionDisabled={checkingSetup || setupReturn.pending}
        onChooseProject={chooseContext}
        addModel={chipMenu.kind === 'add-model' ? addModel : undefined}
        projectOverride={
          targetStart.active
            ? {
                options: targetStart.options,
                context: targetStart.context ?? '',
                workspaceHint: targetStart.project?.workingDirectory
                  ? {
                      kind: 'unverified',
                      path: targetStart.project.workingDirectory,
                    }
                  : {
                      kind: 'unchecked',
                      reason:
                        'The selected Station chooses the folder when the chat starts.',
                    },
                folderlessHint: {
                  kind: 'unchecked',
                  reason:
                    'The selected Station chooses the folder when the chat starts.',
                },
                icons: new Map(
                  (targetStart.projects.data ?? []).flatMap((project) =>
                    project.icon ? [[project.slug, project.icon]] : [],
                  ),
                ),
                accents: NO_PROJECT_ACCENTS,
                onChoose: targetStart.choose,
              }
            : undefined
        }
        icons={projectIconBySlug}
        accents={accents}
      />
    );

  if (setupReturn.suspended) return null;

  if (automaticMode) {
    const readError = returnError ?? setupError ?? runtimeError ?? modelsError;
    const preparing =
      runtimeLoading ||
      modelsLoading ||
      setupFetching ||
      runtimeFetching ||
      modelsFetching ||
      checkingSetup ||
      enableInFlight;
    const needsAttention =
      (preparedEngineId
        ? flatList.find((agent) => agent.engineId === preparedEngineId)
        : undefined) ??
      flatList.find((agent) => agentFixRoute(agent)) ??
      flatList[0];
    // The prepared app is still on its first start and has no Agent yet, so
    // nothing in the list stands for it; its notice outranks whichever agent
    // (often the built-in Station agent) the list falls back to.
    const preparedStillStarting =
      Boolean(startingNotice) &&
      !flatList.some((agent) => agent.engineId === preparedEngineId);
    const canEnableAgent = flatList.some(
      (agent) =>
        resolveNewChatAgentEnable(agent) && agentFixRoute(agent) === 'enable',
    );
    return (
      <NewChatDraftSurface
        ariaLabel="New chat"
        historyActive={historyActive && holdBackEntry}
        returnFocusOverride={returnFocusOverride}
        startedRef={startedRef}
        onClose={closeChatRequest}
        onPageChange={onPageChange}
      >
        <div className="new-chat-modal__body">
          {readError || (selectFeedback && !enableInFlight) ? (
            <ErrorState
              variant="compact"
              title="Station couldn't start this chat"
              description={
                selectFeedback?.text ?? describeReadFailure(readError)
              }
              action={
                <Button
                  onClick={() => {
                    automaticStartAttempted.current = false;
                    setSelectFeedback(null);
                    if (returnedFromSetup) setupReturn.retry();
                    else if (refreshSetup)
                      void refreshSetup().catch(() => undefined);
                    else {
                      void refetchAgentConnections?.();
                      void refetchModelConnections?.();
                    }
                  }}
                >
                  Retry
                </Button>
              }
            />
          ) : discoveryInProgress ||
            (!discoveryCompleted &&
              isGlobal &&
              !preparing &&
              !canEnableAgent &&
              !defaultSelection?.agent &&
              !defaultSelection?.settledGone &&
              !choosingAgent &&
              !automaticStartAttempted.current) ? (
            <AutomaticEnginePreparation
              agents={scopedAgents}
              refresh={async () => {
                if (refreshSetup) await refreshSetup();
              }}
              onStart={() => setDiscoveryInProgress(true)}
              isCurrent={() =>
                requestActive.current &&
                (!initialAuthority.current ||
                  initialAuthority.current.isCurrent())
              }
              onComplete={(engineId, failure, notice) => {
                setDiscoveryInProgress(false);
                setPreparedEngineId(engineId);
                setDiscoveryCompleted(true);
                if (failure) setSelectFeedback(failure);
                else setStartingNotice(notice ?? null);
              }}
            />
          ) : preparing ||
            canEnableAgent ||
            defaultSelection?.agent ||
            defaultSelection?.settledGone ||
            choosingAgent ||
            automaticStartAttempted.current ? (
            <SkeletonList
              count={1}
              label={
                enableInFlight ? 'Preparing the engine' : 'Opening your chat'
              }
            />
          ) : preparedStillStarting ? (
            <Empty
              variant="compact"
              label="The engine is still starting"
              description={startingNotice}
              action={
                <Button onClick={() => beginSetup('/customize/engines')}>
                  Open engines
                </Button>
              }
            />
          ) : needsAttention ? (
            <>
              <p>
                Station needs one thing before it can use{' '}
                {needsAttention.engineDisplayName ?? needsAttention.name}.
              </p>
              <AgentReadinessCell
                agent={needsAttention}
                environmentId={
                  targetStart.active
                    ? (targetStart.connection?.environmentId ?? null)
                    : undefined
                }
                devicePresentation={devicePresentation}
                onFix={(route) => repairAgent(needsAttention, route)}
              />
            </>
          ) : (
            <Empty
              variant="compact"
              label="Connect an engine"
              description="Station needs an engine or provider before it can help."
              action={
                <Button onClick={() => beginSetup('/customize/engines')}>
                  Connect an engine
                </Button>
              }
            />
          )}
          <Button
            variant="ghost"
            tone="link"
            onClick={() => setShowChatOptions(true)}
          >
            Chat options
          </Button>
        </div>
      </NewChatDraftSurface>
    );
  }

  return (
    <NewChatDraftSurface
      ariaLabel={showStart ? (shaping ? 'New Task' : 'New chat') : 'New Chat'}
      className={taskShaping ? 'task-chat-start' : undefined}
      // A Task's shaping draft takes focus even on a phone, as it did when
      // it covered the dock; the plain draft focuses on desktop only (the
      // effect above), so a phone keyboard waits for a tap.
      initialFocusRef={taskShaping ? promptRef : undefined}
      historyActive={historyActive && holdBackEntry}
      returnFocusOverride={returnFocusOverride}
      startedRef={startedRef}
      onDropFiles={
        showStart && !submitting
          ? (files) => setStartFiles((current) => [...current, ...files])
          : undefined
      }
      dropRefusal={
        submitting ? 'The chat is starting; add files there.' : undefined
      }
      onClose={closeChatRequest}
      onPageChange={onPageChange}
    >
      {startAnotherOffered && historyActive && shortcutRegistry && (
        <StartAnotherShortcut
          onSend={() => {
            if (
              !canStartAnother ||
              promptRef.current?.ownerDocument.activeElement !==
                promptRef.current
            )
              return false;
            sendAndStartAnother();
            return true;
          }}
        />
      )}
      <div className="new-chat-modal__header">
        {offersVisualSkills &&
          !showStart &&
          !startWithDefault &&
          !initialPrompt && (
            <SkillExperiencePicker
              query={experienceInventory}
              selected={experience}
              current={Boolean(currentExperience)}
              inputs={experienceInputs}
              onChange={setExperienceInputs}
              onSelect={(entry) => {
                if (
                  experience &&
                  sameSkillExperienceIdentity(
                    experience.identity,
                    entry.identity,
                  )
                )
                  return;
                setExperience(entry);
                setExperienceInputs(
                  skillExperienceInputDefaults(entry.definition),
                );
              }}
              onRemove={() => setExperience(null)}
              onBrowse={() => {
                preservedAgentSlug.current = flatList[selectedAgentIndex]?.slug;
                preserveSetupContext.current = true;
                setupReturn.begin('/apps/discover');
              }}
            />
          )}

        {/* Context picker (the list; the composer has its project chip) */}
        {!showStart && (
          <div className="new-chat-modal__context-picker" ref={contextRef}>
            <span className="new-chat-modal__context-label-text">
              Workspace
            </span>
            <button
              ref={contextButtonRef}
              type="button"
              className="new-chat-modal__context-button"
              aria-label={`Project: ${currentContextOption?.label || 'Select project'}`}
              onClick={() => {
                setContextOpen((v) => !v);
                setContextSearch('');
              }}
            >
              {currentContextOption && (
                <LayoutIcon
                  layout={{
                    name: currentContextOption.label,
                    icon: currentContextOption.icon,
                  }}
                  fallback={contextGlyph(currentContextOption.glyph)}
                  size={28}
                />
              )}
              <span className="new-chat-modal__context-label">
                {currentContextOption?.label || 'Select project'}
              </span>
              {'path' in workspaceHint && (
                <>
                  <ContextLabelSeparator />
                  <span className="new-chat-modal__context-dir">
                    <CwdBreadcrumb path={workspaceHint.path} />
                  </span>
                  {workspaceHint.kind === 'unverified' && (
                    <span className="new-chat-modal__context-dir">
                      (not checked yet)
                    </span>
                  )}
                </>
              )}
              {workspaceHint.kind === 'home' && (
                <>
                  <ContextLabelSeparator />
                  <HomeFolderLabel
                    className="new-chat-modal__context-dir new-chat-modal__context-dir--fallback"
                    title={
                      isGlobal
                        ? '~ (your home folder)'
                        : '~ (no project folder set — chats start in your home folder)'
                    }
                  />
                </>
              )}
              <ArrowDownGlyph className="choice-caret" />
            </button>

            {contextOpen && !isMobile && (
              <div className="new-chat-modal__dropdown">
                <ContextPickerOptions
                  folderlessHint={folderlessHint}
                  contextSearch={contextSearch}
                  onContextSearchChange={setContextSearch}
                  autoFocusFilter
                  onEscape={() => setContextOpen(false)}
                  filteredContextOptions={filteredContextOptions}
                  selectedContext={selectedContext}
                  onSelectContext={(value) => {
                    contextSelectionTouchedRef.current = true;
                    preservedAgentSlug.current = undefined;
                    setSelectedContext(value);
                    setContextOpen(false);
                    setSelectedAgentIndex(0);
                  }}
                />
              </div>
            )}
            {contextOpen && isMobile && (
              <ResponsiveDialogSurface
                layer="dialog"
                historyMode="none"
                sheetGesture={false}
                onClose={() => setContextOpen(false)}
                overlayClassName="new-chat-modal__context-sheet-overlay responsive-sheet"
                panelClassName="new-chat-modal__context-sheet"
                ariaLabel="Select project"
                returnFocusTarget={contextButtonRef.current}
              >
                <div className="new-chat-modal__context-sheet-list">
                  <ContextPickerOptions
                    folderlessHint={folderlessHint}
                    contextSearch={contextSearch}
                    onContextSearchChange={setContextSearch}
                    autoFocusFilter={false}
                    onEscape={() => setContextOpen(false)}
                    filteredContextOptions={filteredContextOptions}
                    selectedContext={selectedContext}
                    onSelectContext={(value) => {
                      contextSelectionTouchedRef.current = true;
                      preservedAgentSlug.current = undefined;
                      setSelectedContext(value);
                      setContextOpen(false);
                      setSelectedAgentIndex(0);
                    }}
                  />
                </div>
              </ResponsiveDialogSurface>
            )}
          </div>
        )}

        {!showStart && (
          <>
            {/* Agent search */}
            <input
              ref={agentInputRef}
              type="text"
              placeholder="Search agents…"
              value={agentSearch}
              onChange={(e) => {
                preservedAgentSlug.current = undefined;
                setAgentSearch(e.target.value);
                setSelectedAgentIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  preservedAgentSlug.current = undefined;
                  e.preventDefault();
                  setSelectedAgentIndex((p) =>
                    Math.min(p + 1, flatList.length - 1),
                  );
                } else if (e.key === 'ArrowUp') {
                  preservedAgentSlug.current = undefined;
                  e.preventDefault();
                  setSelectedAgentIndex((p) => Math.max(p - 1, 0));
                } else if (
                  e.key === 'Enter' &&
                  !isComposingKeyEvent(e) &&
                  flatList[selectedAgentIndex]
                ) {
                  handleSelect(flatList[selectedAgentIndex]);
                }
              }}
              className="new-chat-modal__search"
            />
          </>
        )}

        {!showStart && draftContext && draftContext.items.length > 0 && (
          <div className="new-chat-modal__draft-context">
            <div className="new-chat-modal__draft-context-title">
              {draftContext.title}
            </div>
            <div className="new-chat-modal__draft-context-desc">
              {draftContext.description}
            </div>
            <div className="new-chat-modal__draft-context-items">
              {draftContext.items.map((item) => {
                const selected = selectedDraftContextIds.includes(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`new-chat-modal__draft-chip${selected ? ' new-chat-modal__draft-chip--selected' : ''}`}
                    onClick={() =>
                      setSelectedDraftContextIds((current) =>
                        current.includes(item.id)
                          ? current.filter((value) => value !== item.id)
                          : [...current, item.id],
                      )
                    }
                  >
                    <span className="new-chat-modal__draft-chip-label">
                      {item.label}
                    </span>
                    <span className="new-chat-modal__draft-chip-detail">
                      {item.detail}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {showStart && memoryTrigger && memoryAvailable && requestAuthority && (
        <LazyBoundary
          load={loadChatMemory}
          componentProps={{
            authority: requestAuthority,
            returnFocusTarget: memoryTrigger,
            draft: {
              mode: memoryMode ?? 'normal',
              onPick: (choice) =>
                setMemoryMode(choice === 'normal' ? undefined : choice),
            },
            onClose: () => setMemoryTrigger(undefined),
          }}
          opens={{
            title: 'Private memory for this chat',
            closeLabel: 'Close private memory',
          }}
        />
      )}
      {showStart ? (
        <>
          <div className="chat-start__body new-chat-draft__body">
            <div className="new-chat-draft__lead">
              {shaping && (
                <Button
                  className="task-chat-start__chip"
                  size="sm"
                  onClick={() => setShaping(false)}
                  aria-label="Remove Shaping a Task mode"
                >
                  Shaping a Task ×
                </Button>
              )}
            </div>
            {targetStart.active &&
              !targetStart.ready &&
              !targetStart.projects.isError && (
                <p>
                  Choose a project on the selected Station, or{' '}
                  <Button
                    variant="ghost"
                    tone="link"
                    onClick={() => targetStart.choose(GLOBAL_CONTEXT)}
                  >
                    start without a project
                  </Button>
                  .
                </p>
              )}
            {targetStart.active && Boolean(targetStart.connectionError) && (
              <ErrorState
                variant="compact"
                title="Couldn’t connect to that Station"
                action={
                  <Button onClick={targetStart.reconnect}>Reconnect</Button>
                }
              />
            )}
            {targetStart.active && targetStart.projects.isError && (
              <ErrorState
                variant="compact"
                title="Couldn’t load projects on that Station"
                description={describeReadFailure(targetStart.projects.error)}
                action={
                  <Button onClick={() => void targetStart.projects.refetch()}>
                    Retry
                  </Button>
                }
              />
            )}
            {selectionInvalid && (
              <p role="alert">
                The choices sent with this chat could not be read. Choose an
                Agent and project to continue; your message is kept.
              </p>
            )}
            {/* setupError covers the project list too: a failed read is said,
              never shown as a guessed project chip. */}
            {onStartAnother && (
              <p
                role="status"
                aria-label="Start result"
                aria-atomic="true"
                className={
                  startAnnouncement?.permissions
                    ? 'start-composer__note'
                    : 'sr-only'
                }
              >
                <span className="sr-only">
                  {startAnnouncement?.sent}
                  {startAnnouncement?.permissions ? ' ' : null}
                </span>
                {startAnnouncement?.permissions}
              </p>
            )}
            {startRecovery?.fullAccess && (
              <FullAccessRefusalCard
                notice={{ ...startRecovery.fullAccess, draftRestored: true }}
              />
            )}
            {startRecovery?.action && (
              <Button
                variant="ghost"
                tone="link"
                onClick={startRecovery.action.onClick}
              >
                {startRecovery.action.label}
              </Button>
            )}
            {(selectFeedback ||
              returnError ||
              (setupError &&
                !(
                  agentChip.status === 'loading' &&
                  agentChip.retry !== undefined
                ))) && (
              // The same alert the Home composer draws: warning tone, and a
              // retry for a failed read (a choice's own feedback has none).
              <p role="alert" className="start-composer__alert">
                <span>
                  {selectFeedback?.text ??
                    describeReadFailure(returnError ?? setupError)}
                </span>
                {!selectFeedback && refreshSetup && (
                  <Button
                    variant="ghost"
                    tone="link"
                    onClick={() => {
                      if (returnedFromSetup) {
                        if (!setupReturn.retry())
                          setSelectFeedback(
                            'Reconnect to this Station before checking setup.',
                          );
                        return;
                      }
                      void refreshSetup().catch(() => undefined);
                    }}
                  >
                    Retry
                  </Button>
                )}
              </p>
            )}
            {runtimeLoading || modelsLoading ? (
              <SkeletonList count={1} label="Checking chat setup" />
            ) : needsChoice ||
              homeAsks ||
              stationChoices.offers.length ||
              choosingAgent ||
              start.waiting ||
              // The line with its "Sign in" is all that is needed then.
              signInLine ||
              // Gone from the list, and another can do it: Start asks.
              (!draftAgent &&
                scopedAgents.some(
                  (agent) => agentRunnability(agent).runnable,
                )) ? null : !draftAgent || needsLocalSetup ? (
              <ChatSetupHelper
                agents={
                  draftAgent
                    ? [draftAgent]
                    : flatList.filter(
                        (agent) => !agentRunnability(agent).runnable,
                      )
                }
                connections={agentConnections}
                devicePresentation={devicePresentation}
                environmentId={
                  targetStart.active
                    ? (targetStart.connection?.environmentId ?? null)
                    : undefined
                }
                busy={
                  enableInFlight ||
                  setupFetching ||
                  runtimeFetching ||
                  modelsFetching
                }
                onRepair={repairAgent}
                onSetup={(agent) =>
                  beginSetup(
                    agent?.execution?.agentConnectionId
                      ? `/customize/engines/${encodeURIComponent(agent.execution.agentConnectionId)}`
                      : '/customize/engines',
                    agent?.slug ?? draftAgent?.slug,
                  )
                }
                onModels={() =>
                  beginSetup('/customize/providers', draftAgent?.slug)
                }
                onCheck={() => {
                  if (refreshSetup)
                    void refreshSetup().catch((error) =>
                      setSelectFeedback(userFacingErrorMessage(error)),
                    );
                }}
              />
            ) : null}
          </div>
          {keepsText && (
            <AfterFirstView now={textIsKept}>
              <LazyBoundary
                load={loadNewChatKeptText}
                unavailable={noCard}
                pending={null}
                componentProps={{
                  openedFor: activeProjectSlug ?? '',
                  address: taskScope?.apiBase ?? '',
                  text: prompt,
                  files: startFiles,
                  context: selectedContext,
                  loading:
                    runtimeLoading ||
                    modelsLoading ||
                    contextPending ||
                    !selectedContextResolved,
                  approvalPick,
                  agents: flatList,
                  start,
                  started: startedRef,
                  setText: setPrompt,
                  setContext: (context) => {
                    contextSelectionTouchedRef.current = true;
                    setContextChosen(true);
                    setSelectedContext(context);
                  },
                  setApprovalPick,
                  room: setTextHasRoom,
                  say: setKeptStart,
                }}
              />
            </AfterFirstView>
          )}
          <StartComposer
            layout="draft"
            kept={keptStart}
            textHasRoom={textHasRoom}
            workspace={
              !targetStart.active &&
              !shaping &&
              !experience &&
              stationIdForEnvironment(startEnvironmentId) === 'current'
                ? workspace.control
                : undefined
            }
            heading={shaping ? 'Shape a Task' : undefined}
            compact={taskShaping}
            placeholder={shaping ? 'Describe the idea…' : undefined}
            prompt={prompt}
            onPromptChange={setPrompt}
            textareaRef={promptRef}
            agent={agentChip}
            onOpenModel={(trigger) =>
              setChipMenu({
                kind: 'model',
                trigger: pickerAnchor(trigger),
                agentSlug: draftAgent?.slug,
              })
            }
            runSetupRefs={
              replaceRunSetup ? { closeHandle, triggerRef } : undefined
            }
            modelRow={
              severalModelsOffered
                ? (control) => (
                    <>
                      <SeveralModelRow
                        control={control}
                        count={modelCount}
                        onAdd={(trigger) =>
                          setChipMenu({
                            kind: 'add-model',
                            trigger: pickerAnchor(trigger),
                            agentSlug: draftAgent?.slug,
                          })
                        }
                      />
                      {pickerInRunSetup && startPicker}
                    </>
                  )
                : undefined
            }
            modelChips={
              addedModels.length > 0
                ? addedModels.map((model) => (
                    <ExtraModelChip
                      key={addedModelKey(model)}
                      label={startModelLabel(model, model.effort)}
                      onRemove={() => removeModel(model)}
                    />
                  ))
                : undefined
            }
            startLabel={startSeveral ? `Start ${modelCount} chats` : undefined}
            stationControl={
              <StationChoiceTrigger
                key={JSON.stringify([
                  namespace,
                  selectedContext,
                  draftAgent?.slug,
                ])}
                {...stationChoices}
                onSetup={() => beginSetup('/customize/engines')}
                onUnavailable={setSelectFeedback}
                onUse={(station, trigger) => {
                  setSelectFeedback(null);
                  if (draftAgent)
                    start.setExecutionEnvironment(draftAgent, station.id);
                  else
                    setChipMenu({
                      kind: 'agents',
                      trigger,
                      forStation: station,
                    });
                }}
                onBack={
                  targetStart.active && draftAgent
                    ? () => start.setExecutionEnvironment(draftAgent, 'current')
                    : undefined
                }
                disabled={
                  submitting ||
                  Boolean(experience) ||
                  Boolean(draftContext) ||
                  !selectedContextResolved
                }
                onOpen={(trigger, offer) =>
                  setChipMenu({
                    kind: 'station',
                    offer,
                    trigger,
                    agentSlug: draftAgent?.slug,
                  })
                }
              />
            }
            onOpenAgents={(trigger) => {
              setAgentSearch('');
              setChipMenu({ kind: 'agents', trigger });
            }}
            project={projectChip}
            onClearProject={() =>
              targetStart.active
                ? targetStart.choose(GLOBAL_CONTEXT)
                : chooseContext(GLOBAL_CONTEXT)
            }
            onOpenProject={(trigger) =>
              setChipMenu({ kind: 'project', trigger })
            }
            memoryChip={
              memoryMode && (
                <DraftMemoryChip
                  mode={memoryMode}
                  disabled={submitting}
                  onRemove={() => setMemoryMode(undefined)}
                />
              )
            }
            overflowActions={[
              ...(memoryAvailable
                ? [
                    {
                      key: 'private-memory',
                      label: 'Private memory',
                      haspopup: 'dialog' as const,
                      onSelect: (trigger: HTMLElement) =>
                        setMemoryTrigger(trigger),
                    },
                  ]
                : []),
              ...(startAnotherOffered && isMobile
                ? [
                    {
                      key: 'start-another',
                      label: 'Send and start another',
                      shortcut: startAnotherShortcut,
                      ariaKeyShortcuts: startAnotherAriaShortcut,
                      disabled: !canStartAnother,
                      onSelect: sendAndStartAnother,
                    },
                  ]
                : []),
              ...(offersVisualSkills || skillsOpen
                ? [
                    {
                      key: 'skills',
                      label: 'Use a visual skill',
                      checked: skillsOpen || Boolean(experience),
                      onSelect: () => setSkillsOpen((open) => !open),
                    },
                  ]
                : []),
              ...promptLinkActions,
            ]}
            skillChip={
              experience && (
                <DraftSkillChip
                  title={experience.definition.title}
                  onRemove={() => setExperience(null)}
                />
              )
            }
            renderContext={
              draftContext
                ? (disabledReason) => (
                    <DraftContextChips
                      items={draftContext.items}
                      selectedIds={selectedDraftContextIds}
                      disabledReason={disabledReason}
                      onToggle={(id) =>
                        setSelectedDraftContextIds((current) =>
                          current.includes(id)
                            ? current.filter((value) => value !== id)
                            : [...current, id],
                        )
                      }
                    />
                  )
                : undefined
            }
            canStart={canStart}
            checking={
              checking &&
              !failedToRead &&
              !memoryBlocked &&
              !worktreeBaseNote &&
              !addedModelBlocked &&
              !homeAsks &&
              unconfirmedPrompt !== prompt &&
              !targetStart.active
            }
            checkingLabel={checkingAgentLabel(config, start.settled)}
            startBlockedReason={
              stationChoices.offers.length
                ? undefined
                : homeAsks &&
                  (homeAsks === 'choose'
                    ? 'Choose an engine on Home to start'
                    : 'Add an engine on Home to start')
            }
            startUnavailableReason={
              memoryBlocked ??
              worktreeBaseNote ??
              (unconfirmedPrompt === prompt
                ? UNCONFIRMED_START_REASON
                : stationChoices.offers.length
                  ? 'No engine is ready here.'
                  : undefined)
            }
            pending={submitting}
            promptReadOnly={
              onStartAnother ? submitting && sendingAnother.current : undefined
            }
            startAction={
              startAnotherOffered && !isMobile ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!canStartAnother}
                  title={startAnotherShortcut || undefined}
                  aria-keyshortcuts={startAnotherAriaShortcut}
                  onClick={sendAndStartAnother}
                >
                  Send and start another
                </Button>
              ) : undefined
            }
            cannotBecause={needsChoice ? CHOOSE_WHO : undefined}
            onStart={(button, kept) => {
              if (needsChoice || problem) {
                if (!mayOpenByItself(kept)) return false;
                setChipMenu({
                  kind: 'agents',
                  trigger: button ?? null,
                  asking: true,
                });
                return 'asked';
              }
              if (!draftAgent) return;
              // Saving it makes Station update its Agents, so not before the
              // message is in.
              if (start.agentSource === 'picked')
                onFirstSend?.((result) => {
                  if (result === 'verified')
                    selectionModel.recordAnswer?.(draftAgent);
                });
              handleSelect(draftAgent, { composer: true });
            }}
            files={{
              list: startFiles,
              onAdd: (files) => {
                if (!sendingAnother.current)
                  setStartFiles((current) => [...current, ...files]);
              },
              onRemove: (index) =>
                setStartFiles((current) =>
                  current.filter((_, position) => position !== index),
                ),
            }}
            voice={
              submitting && sendingAnother.current ? undefined : startVoice
            }
            note={
              // Nothing else can happen before the sign-in, so it comes first.
              signInLine ??
              // Nothing is unavailable while Station is still looking, or away.
              (unknown || failedToRead || !stationReachable
                ? undefined
                : problem) ??
              (worktreeBaseNote ? undefined : startSeveral && draftAgent ? (
                <SeveralModelStartNote
                  blocked={addedModelBlocked}
                  hasPrompt={Boolean(prompt.trim())}
                  mainModel={{
                    label: draftModel
                      ? startModelLabel(draftModel, mainEffort)
                      : mainModel.id,
                    agentSlug: mainModel.executionAgentId ?? draftAgent.slug,
                  }}
                  extraModels={addedModels.map((model) => ({
                    label: startModelLabel(model, model.effort),
                    agentSlug: model.executionAgentId ?? draftAgent.slug,
                  }))}
                  approvalSources={approvalSources}
                />
              ) : !prompt.trim() && contextSelected && !experience ? (
                'With no message, Start puts this context in the new chat’s composer for you to send.'
              ) : undefined)
            }
          >
            {(skillsOpen || experience) && (
              <SkillExperiencePicker
                query={experienceInventory}
                selected={experience}
                current={Boolean(currentExperience)}
                inputs={experienceInputs}
                onChange={setExperienceInputs}
                startHint="Start prepares this skill in the new chat’s composer. Attach required files there, then send explicitly."
                onSelect={(entry) => {
                  if (
                    experience &&
                    sameSkillExperienceIdentity(
                      experience.identity,
                      entry.identity,
                    )
                  )
                    return;
                  setExperience(entry);
                  setExperienceInputs(
                    skillExperienceInputDefaults(entry.definition),
                  );
                }}
                onRemove={() => setExperience(null)}
                onBrowse={() => {
                  preservedAgentSlug.current = draftAgent?.slug;
                  preserveSetupContext.current = true;
                  setupReturn.begin('/apps/discover');
                }}
              />
            )}
          </StartComposer>
        </>
      ) : (
        <div className="new-chat-modal__list">
          {compatibilityMessage && (
            <div className="new-chat-modal__compat-warning">
              <WarningGlyph /> {compatibilityMessage}
            </div>
          )}
          {selectFeedback && (
            <div
              key={selectFeedback.nonce}
              className="new-chat-modal__compat-warning new-chat-modal__select-feedback"
              role="alert"
            >
              <WarningGlyph /> {selectFeedback.text}
            </div>
          )}
          {flatList.length === 0 &&
            (runtimeLoading || modelsLoading ? (
              <div className="new-chat-modal__loading">
                <SkeletonList count={4} label="Loading agents" />
              </div>
            ) : returnError || runtimeError || modelsError ? (
              // archive#771: a settled error here used to fall straight
              // through to "Nothing to chat with yet" — indistinguishable from
              // a host with no connections at all.
              <ErrorState
                variant="compact"
                title={
                  returnError
                    ? "Couldn't recheck chat setup"
                    : "Couldn't load engines or models"
                }
                description={describeReadFailure(
                  returnError ?? runtimeError ?? modelsError,
                )}
                action={
                  <button
                    type="button"
                    onClick={() => {
                      if (returnedFromSetup) {
                        if (!setupReturn.retry())
                          setSelectFeedback(
                            'Reconnect to this Station before checking setup.',
                          );
                        return;
                      }
                      if (refreshSetup) {
                        void refreshSetup().catch(() => undefined);
                        return;
                      }
                      if (runtimeError) void refetchAgentConnections?.();
                      if (modelsError) void refetchModelConnections?.();
                    }}
                  >
                    Retry
                  </button>
                }
              />
            ) : (
              <Empty
                variant="compact"
                label="Nothing to chat with yet"
                description={NO_AGENT_SETUP_HINT}
                action={
                  <button
                    type="button"
                    className="new-chat-modal__setup-action"
                    onClick={() => beginSetup('/customize')}
                  >
                    Open Customize
                  </button>
                }
              />
            ))}
          {checkingSetup ? (
            <SkeletonList count={1} label="Checking connections" />
          ) : null}
          {flatList.length > 0 && returnError ? (
            <ErrorState
              variant="compact"
              title="Couldn't recheck chat setup"
              description={describeReadFailure(returnError)}
              action={
                <button
                  type="button"
                  onClick={() => {
                    if (returnedFromSetup) {
                      if (!setupReturn.retry())
                        setSelectFeedback(
                          'Reconnect to this Station before checking setup.',
                        );
                      return;
                    }
                    if (refreshSetup) {
                      void refreshSetup().catch(() => undefined);
                      return;
                    }
                    if (runtimeError) void refetchAgentConnections?.();
                    if (modelsError) void refetchModelConnections?.();
                  }}
                >
                  Retry connections
                </button>
              }
            />
          ) : null}
          {!admissionError && (
            <AgentPickerGroups
              groups={groups}
              flatList={flatList}
              selectedIndex={selectedAgentIndex}
              selectedRef={selectedAgentRef}
              onChoose={(agent) => handleSelect(agent)}
              onHover={(idx) => {
                if (!checkingSetup) {
                  preservedAgentSlug.current = undefined;
                  setSelectedAgentIndex(idx);
                }
              }}
              modelLabelFor={(agent) => modelFor(agent).label}
              modelUnavailableFor={(agent) =>
                modelsForAgent(agent).length === 0 && !awaitingModels(agent)
              }
              onOpenModel={(agent, trigger) => openModelPicker(agent, trigger)}
              interactionDisabled={checkingSetup || setupReturn.pending}
              fixDisabledFor={(agent) =>
                agentFixRoute(agent) === 'enable' &&
                resolveNewChatAgentEnable(agent)
                  ? enableInFlight
                  : undefined
              }
              onFix={repairAgent}
              newChatDefaultSlug={selectionModel.newChatDefaultSlug}
            />
          )}
        </div>
      )}
      {!pickerInRunSetup && startPicker}
      {remoteLaunch && taskScope && (
        <DelegationLauncher
          isOpen
          apiBase={taskScope.apiBase}
          projectSlug={selectedProject?.slug}
          projectName={selectedProject?.name}
          currentAgentId={remoteLaunch.profile.slug}
          currentModel={remoteLaunch.choice.modelId}
          executionAgentId={remoteLaunch.choice.executionAgentId}
          expectedDefinitionFingerprint={
            remoteLaunch.choice.expectedDefinitionFingerprint
          }
          initialEnvironmentId={remoteLaunch.choice.environmentId}
          providerOptions={remoteLaunch.choice.providerOptions}
          initialPrompt={remoteLaunch.prompt}
          onDraftChange={setPrompt}
          title="Run on a Station"
          submitLabel="Run task"
          routingExpanded
          onClose={() => {
            setRemoteLaunch(null);
            setShowChatOptions(true);
          }}
          onDelegated={(task, _target, placement) => {
            setRemoteLaunch(null);
            setPrompt((current) =>
              current === placement.prompt ? '' : current,
            );
            onTaskStarted?.(task, placement.stationName);
          }}
        />
      )}
      {modelPickerAgent && (
        <div
          className="new-chat-modal__model-picker-backdrop"
          role="presentation"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setModelPickerAgent(null);
          }}
        >
          <div className="new-chat-modal__model-picker">
            <SessionModelPicker
              returnFocusTarget={modelPickerTrigger.current}
              models={modelPickerModels}
              agentEngineScoped={chatWorkspace}
              loading={modelPickerLoading}
              providers={pickerProviders}
              currentProviderId={
                pickerChoiceFor(modelPickerAgent)?.providerId ??
                modelPickerDefault?.providerId
              }
              currentModel={pickerChoiceFor(modelPickerAgent)?.modelId}
              currentExecutionAgentId={
                pickerChoiceFor(modelPickerAgent)?.executionAgentId
              }
              defaultModel={modelPickerDefault?.id ?? undefined}
              defaultSourceLabel={modelResetSourceLabel(
                modelPickerDefault?.source,
              )}
              runtimeOptions={
                pickerChoiceFor(modelPickerAgent)?.providerOptions
              }
              onSelect={(model) => {
                // The composer's choices are remembered wherever they are
                // made; a fork's list keeps its choice local.
                if (showStart) {
                  start.chooseModel(modelPickerAgent, model);
                } else {
                  updateModelChoice(modelPickerAgent, (current) => ({
                    ...current,
                    modelId: model.id,
                    providerId: model.providerId,
                    providerType: model.providerType,
                    providerOptions: sanitizeRuntimeOptionsForModel(
                      model,
                      current.providerOptions,
                    ),
                  }));
                }
                setModelPickerAgent(null);
              }}
              onReset={() => {
                if (showStart) {
                  start.resetModel(modelPickerAgent);
                } else {
                  const key = modelChoiceKey(modelPickerAgent);
                  setModelChoices((current) => {
                    const { [key]: _removed, ...rest } = current;
                    return rest;
                  });
                }
                setModelPickerAgent(null);
              }}
              onRuntimeOptionChange={(key, value) =>
                showStart
                  ? start.setRuntimeOption(modelPickerAgent, key, value)
                  : updateModelChoice(modelPickerAgent, (current) => ({
                      ...current,
                      providerOptions: updateModelRuntimeOption(
                        current.providerOptions,
                        key,
                        value,
                      ),
                    }))
              }
              onClose={() => setModelPickerAgent(null)}
            />
          </div>
        </div>
      )}
    </NewChatDraftSurface>
  );
}

/**
 * The dock's draft: the start surface in the chat body, where a chat's
 * transcript and reply composer sit, not a dialog over the page. It takes
 * the dock's region and placement as they are. Escape dismisses it, as
 * leaving the draft for another chat does; a menu opened from it handles
 * its own Escape first (`ResponsiveDialogSurface` stops propagation).
 *
 * Like a dialog it takes a history entry (`registerDialogHistory`, the
 * mechanism `ResponsiveDialogSurface` uses), so a phone's Back dismisses the
 * draft rather than leaving the page — but only while it is on screen
 * (`historyActive`): a draft a collapsed dock keeps hidden holds no entry,
 * so Back there cannot discard what nobody can see. Going to another page is
 * not Back: the draft's owner decides (`onPageChange`), and one that stays has
 * no entry on the new page, so Back there leaves that page. When it goes, focus
 * returns to the control that opened it, else to the chat composer it
 * covered; after a Start the dock focuses the new chat's composer instead.
 *
 * The whole draft owns a file dropped on it (the same `useChatPaneFileDrop`
 * the composer and the chat pane use): a file let go over the line or the
 * setup panel joins the draft's files instead of the browser opening it and
 * leaving the app. A drop on the composer is the composer's own.
 */
function NewChatDraftSurface({
  children,
  ariaLabel,
  className,
  initialFocusRef,
  historyActive = true,
  returnFocusOverride,
  startedRef,
  onDropFiles,
  dropRefusal = 'This draft cannot take files.',
  onClose,
  onPageChange,
}: {
  children: React.ReactNode;
  ariaLabel: string;
  className?: string;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  historyActive?: boolean;
  returnFocusOverride?: React.RefObject<HTMLElement[] | null>;
  /** Set once Start has handed the chat over: no return focus then. */
  startedRef?: React.RefObject<boolean>;
  /** Where a dropped file goes; absent where the draft takes no files. */
  onDropFiles?: (files: File[]) => void;
  /** Why a drop is refused while `onDropFiles` is absent. */
  dropRefusal?: string;
  onClose: () => void;
  onPageChange?: () => boolean;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const [dropError, setDropError] = useState<string | null>(null);
  const drop = useChatPaneFileDrop({
    rootRef: sectionRef,
    resetKey: ariaLabel,
    reportError: setDropError,
    selectFiles: async (files) => {
      if (!onDropFiles) {
        setDropError(dropRefusal);
        return;
      }
      setDropError(null);
      onDropFiles(files);
    },
  });
  // An error belongs to the drop that caused it: a new drag, or the draft
  // starting or stopping to take files, clears it.
  const acceptsFiles = Boolean(onDropFiles);
  useEffect(() => {
    void acceptsFiles;
    void dropRefusal;
    setDropError(null);
  }, [acceptsFiles, dropRefusal]);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const historyId = useId();
  const historyHost = useDialogHistoryHost();
  // Read when the entry's deferred cleanup runs, after the commit that
  // released it: a release because the draft went out of view (still
  // mounted, `historyActive` now false) takes the orphan route and never
  // travels back, so it cannot cancel a navigation landing in the same
  // moment (#2414: a phone's setup journey collapses the dock and navigates
  // together). Only an ordinary close folds the entry by travelling back.
  const releasedOutOfView = useRef(false);
  releasedOutOfView.current = !historyActive;
  useEffect(() => {
    if (!historyActive) return;
    const host = {
      get removed() {
        return releasedOutOfView.current || Boolean(historyHost?.removed);
      },
    };
    return registerDialogHistory(
      historyId,
      (reason) => {
        if (reason === 'navigation' && onPageChangeRef.current?.()) return;
        onCloseRef.current();
      },
      host,
    );
  }, [historyActive, historyHost, historyId]);
  // Captured once, before the draft takes focus (layout effects run first).
  // StrictMode replays effects while the draft stays mounted; a second
  // capture would record the draft's own text box.
  const returnFocus = useRef<HTMLElement[] | null>(null);
  useLayoutEffect(() => {
    if (returnFocus.current === null)
      returnFocus.current = captureReturnFocus();
  }, []);
  // StrictMode replays the cleanup while the draft stays mounted: cancel that
  // provisional restore, as `ResponsiveDialogSurface` does.
  const restoreFrame = useRef<number | null>(null);
  useEffect(() => {
    if (restoreFrame.current !== null)
      cancelAnimationFrame(restoreFrame.current);
    const section = sectionRef.current;
    const surface = section?.closest<HTMLElement>(
      '.chat-dock__conversation-surface',
    );
    return () => {
      const chain = returnFocusOverride?.current ?? returnFocus.current ?? [];
      restoreFrame.current = requestAnimationFrame(() => {
        if (startedRef?.current) return;
        const composer = surface?.querySelector<HTMLElement>(
          'textarea:not([disabled])',
        );
        applyReturnFocus(
          chain.length > 0 ? chain : composer ? [composer] : [],
          section,
        );
      });
    };
  }, [returnFocusOverride, startedRef]);
  useEffect(() => {
    initialFocusRef?.current?.focus();
  }, [initialFocusRef]);
  return (
    <section
      ref={sectionRef}
      className={`new-chat-modal${className ? ` ${className}` : ''}`}
      aria-label={ariaLabel}
      data-file-drag={drop.isDraggingFiles || undefined}
      onDragEnter={(event) => {
        setDropError(null);
        drop.onDragEnter(event);
      }}
      onDragOver={drop.onDragOver}
      onDragLeave={drop.onDragLeave}
      onDragEnd={drop.onDragEnd}
      onDrop={drop.onDrop}
      // A drop the composer takes never reaches this handler; clear the
      // whole-draft cue first either way.
      onDropCapture={drop.onDragEnd}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {dropError && (
        <p
          role="alert"
          className="start-composer__alert new-chat-draft__drop-error"
        >
          {dropError}
        </p>
      )}
      {children}
    </section>
  );
}
