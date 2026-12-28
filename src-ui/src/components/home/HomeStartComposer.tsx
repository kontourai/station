import { useNewChatDefaultCapability } from '@kontourai/station-sdk';
import React, {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AfterFirstView } from '../../app-shell/AfterFirstView';
import { markHomeStartPainted } from '../../app-shell/after-home-paint';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { type AgentData, useAgents } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useNavigation } from '../../contexts/NavigationContext';
import {
  useScopedProjectRunLocationsQuery,
  useScopedProjectsQuery,
} from '../../contexts/ProjectsContext';
import { useRegionModelOptional } from '../../contexts/RegionModelContext';
import {
  resolveStartContextFromProjectSlug,
  useStartWorkspaceChoice,
  useWorktreeBaseRefresh,
  worktreeBaseNoteForStation,
} from '../../hooks/startContext';
import { effectiveExecutionStationId } from '../../hooks/useExecutionStationCatalog';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useKeepTrying } from '../../hooks/useKeepTrying';
import { useNewChatSelectionModel } from '../../hooks/useNewChatSelectionModel';
import { useOwnFailure, useStationReachable } from '../../hooks/useOwnFailure';
import { useProjectAccents } from '../../hooks/useProjectAccents';
import { usePromptLinkActions } from '../../hooks/usePromptLinkActions';
import {
  canStartAgent,
  useHomeStartProject,
  useStartSelection,
} from '../../hooks/useStartSelection';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import {
  dispatchNewChatIntent,
  type FleetRequest,
  MANAGE_FLEET_EVENT,
  type NewChatHandoff,
  type NewChatIntent,
  type NewChatStartBinding,
  type NewChatStartSelection,
  openNewChatDraft,
  type StartAutopilot,
  startBindingRefusal,
  stationIdentityKey,
} from '../../lib/newChatIntent';
import { textIsKept } from '../../lib/text-is-kept';
import type { WaitingStart } from '../../lib/waiting-start';
import { chatRegion } from '../../regions/region-model';
import type { ApprovalMode } from '../../utils/approvalMode';
import type { AgentFixRoute } from '../AgentReadinessCell';
import { agentRunnability } from '../agent-runnability';
import { Button } from '../Button';
import { useDockNewChatDraftOpen } from '../chat-dock/dockNewChatDraftPresence';
import { checkingAgentLabel } from '../chat-start/CheckingAgent';
import {
  type StartAgentChip,
  StartComposer,
  type StartProjectChip,
} from '../chat-start/StartComposer';
import type { StartPickerMenu } from '../chat-start/StartPickerMenus';
import {
  MENU_UNAVAILABLE,
  StartPickerMenusOnDemand,
} from '../chat-start/StartPickerMenusOnDemand';
import {
  StationChoiceTrigger,
  useStartStationChoice,
} from '../chat-start/StartStationControl';
import { settledAgentName } from '../chat-start/start-agent-problem';
import { useAgentEnable } from '../chat-start/useAgentEnable';
import {
  CHOOSE_WHO,
  type KeptPress,
  type KeptStart,
  mayOpenByItself,
} from '../chat-start/useKeptStart';
import { engineSignInLine } from '../engine-sign-in/engine-sign-in-line';
import { storedProjectIcon } from '../icons/ProjectIcon';
import { LazyBoundary, noCard } from '../LazyBoundary';
import {
  GLOBAL_CONTEXT,
  NO_PROJECT_LABEL,
  newChatProjectModelNote,
  resolveNewChatAgentEnable,
  resolveNewChatWorkspaceHint,
  withProjectRunLocations,
  workspaceHintText,
} from '../modals/new-chat-modal-utils';
import { describeReadFailure, SkeletonList } from '../state';
import type { AttachedNoticeMessage } from '../state/AttachedNotice';
import { engineAgentFor, signInTargetFor } from './first-run-sign-in';
import { useFirstRunStart, useHomeAutopilotStation } from './first-run-start';
import type { KeptStartHandler } from './HomeKeptStart';
import { publishHomeEngineAsk } from './homeEngineAsk';
import type { Newcomer } from './StartSuggestion';
import { useSettlingEngine } from './useSettlingEngine';

// The setup guidance loads on first use, outside Home's bundle.
const loadHomeChatSetupHelper = () => import('./HomeChatSetupHelper');
const loadSuggestion = () =>
  import('./StartSuggestion').then((module) => ({
    default: module.StartSuggestion,
  }));
const loadHomeKeptStart = () => import('./HomeKeptStart');

/**
 * Personal Home draft returns stay with their originating verified authority,
 * including late dock callbacks after Home unmounts. Scoped module stores use
 * v2 tab sessionStorage when available; blocked or failed storage cannot
 * guarantee reload persistence, and closing the tab drops the stored drafts.
 * Unverified personal Home uses instance memory only, without reload or
 * remount persistence. Legacy unscoped v1 bytes remain untouched, unassigned
 * and unrestored here; current access does not establish their authorship,
 * and no safe legacy recovery path is implemented. Project stores keep their
 * separate project-keyed behavior. Restore swaps with newer text; Discard
 * removes only the waiting draft.
 */
function readStoredHeldDrafts(key: string): readonly string[] {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    // Anything but a list of strings is not ours to restore.
    return Array.isArray(parsed) &&
      parsed.every((entry) => typeof entry === 'string')
      ? parsed
      : [];
  } catch {
    return [];
  }
}
function writeStoredHeldDrafts(next: readonly string[], key: string) {
  try {
    if (next.length === 0) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, JSON.stringify(next));
  } catch {
    // The write failed (quota, blocked storage): an older list left behind
    // would bring back a discarded draft and miss a newer one on reload, so
    // leave nothing. The drafts still live for this page's life.
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // Storage is unreachable altogether; nothing stale can be read back.
    }
  }
}
function createHeldDraftStore(key?: string) {
  let drafts: readonly string[] = key ? readStoredHeldDrafts(key) : [];
  const listeners = new Set<() => void>();
  const set = (next: readonly string[]) => {
    drafts = next;
    if (key) writeStoredHeldDrafts(next, key);
    for (const listener of listeners) listener();
  };
  return {
    snapshot: () => drafts,
    set,
    hold: (text: string) => {
      if (text.trim() && !drafts.includes(text)) set([...drafts, text]);
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload: () => {
      if (key) drafts = readStoredHeldDrafts(key);
    },
  };
}
const homeDraftStores = new Map<
  string,
  ReturnType<typeof createHeldDraftStore>
>();
const projectDraftStores = new Map<
  string,
  ReturnType<typeof createHeldDraftStore>
>();

/** Test seam: a fresh tab. */
export function resetHeldHomeDraftsForTests() {
  for (const store of homeDraftStores.values()) store.set([]);
}

/** Test seam: what a reload does, reading the drafts back from storage. */
export function reloadHeldHomeDraftsForTests() {
  for (const store of homeDraftStores.values()) store.reload();
}

// Only the field and its links need every edit. Setup observes whether
// there is text, while dispatch and dictation can read the latest draft
// synchronously, even during a hand-off to the dock.
function createPromptStore() {
  let prompt = '';
  const listeners = new Set<() => void>();
  return {
    read: () => prompt,
    hasText: () => Boolean(prompt.trim()),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (next: string) => {
      if (next === prompt) return;
      prompt = next;
      for (const listener of listeners) listener();
    },
  };
}

function HomePromptComposer({
  promptStore,
  context,
  overflowActions = [],
  ...props
}: Omit<React.ComponentProps<typeof StartComposer>, 'prompt'> & {
  context: string;
  promptStore: ReturnType<typeof createPromptStore>;
}) {
  const prompt = useSyncExternalStore(
    promptStore.subscribe,
    promptStore.read,
    promptStore.read,
  );
  const links = usePromptLinkActions({ prompt, context });
  return (
    <StartComposer
      {...props}
      prompt={prompt}
      overflowActions={[...overflowActions, ...links]}
    />
  );
}

/**
 * Home's start: the same `StartComposer`, chips and memory as the dock's
 * draft (`NewChatModal`), over the same start context
 * (`resolveStartContextFromProjectSlug`). Home starts in No project and
 * changes only when the person picks a project in its chip; the dock's
 * remembered project (which opening any project rebinds) is neither read
 * nor written, so the chip is the only thing that decides where a chat from
 * Home goes, and a pick on Home never moves the dock.
 *
 * Start hands the dock exactly what the chips show (context, Agent, Model
 * and runtime options) and the dock starts it through the same path its own
 * composer uses. Work that leaves the page is handed to the dock's composer
 * with the draft, because only the dock survives the page change and brings
 * the draft back: a setup journey, and visual skills (choosing one needs the
 * Registry). Enable needs no page change and runs here.
 *
 * With no Agent to offer at all (a fresh install), Start still goes: the
 * dock's automatic start prepares an engine, as Home's Start always did.
 */
export function HomeStartComposer({
  compact = false,
  firstSession = false,
  newcomer,
  chooseEngineFirst = false,
  allowSetupHandoff = true,
  lede,
  projectSlug,
  projectPrompt,
  projectInputRef,
  onShapeTask,
  renderProjectLayout,
  waiting,
}: {
  compact?: boolean;
  firstSession?: boolean;
  /** No chat of the person's own is known on this device yet. */
  newcomer?: Newcomer;
  /**
   * Nothing is installed and no engine can run: the cards above this composer
   * ask for that choice (and hold the page's heading), so Start waits and says
   * so beside itself.
   */
  chooseEngineFirst?: boolean;
  allowSetupHandoff?: boolean;
  /** What Station found, in one sentence under the first-run heading. */
  lede?: string;
  /** A Project page fixes its context without rebinding Home or the dock. */
  projectSlug?: string;
  projectPrompt?: string;
  projectInputRef?: React.RefObject<HTMLTextAreaElement | null>;
  onShapeTask?: (prompt: string) => void;
  renderProjectLayout?: (
    composer: React.ReactNode,
    selection?: ReturnType<typeof useNewChatSelectionModel>,
  ) => React.ReactNode;
  /** The page is gone; this carries out the Start that was pressed on it. */
  waiting?: WaitingStart;
}) {
  const { namespace, status } = useAuthorityPersistence();
  const reachable = useStationReachable();
  const requestScope = useHostRequestAuthorityScope();
  const homeStationKey = useHomeAutopilotStation();
  // No Home is around to say it once its page is gone.
  const currentStationKey =
    waiting && requestScope ? stationIdentityKey(requestScope) : homeStationKey;
  const { setDockState, isDockOpen, isDockMaximized, dockMode, activeChat } =
    useNavigation();
  const { foldLeft, foldRight } = useChatWorkspacePreview();
  const isMobile = useIsMobile();
  const dockDraftOpen = useDockNewChatDraftOpen();
  const [homePainted, setHomePainted] = useState(false);
  // An open dock showing a chat or its New chat draft has a composer of its
  // own, so Home's steps aside. An open dock with neither offers none. One
  // folded to a strip for want of room, or with another pane in front of Chat,
  // such as the terminal, shows none. Then Home keeps its own.
  const dockFolded =
    !isDockMaximized &&
    ((dockMode === 'left' && foldLeft) || (dockMode === 'right' && foldRight));
  const regions = useRegionModelOptional()?.regions;
  const chatAt = regions && chatRegion(regions);
  const chatBehind =
    regions && chatAt
      ? regions[chatAt].visible && regions[chatAt].occupant !== 'chat'
      : false;
  const dockHoldsComposer =
    isDockOpen &&
    !dockFolded &&
    !chatBehind &&
    (Boolean(activeChat) || dockDraftOpen);
  const composerHidden =
    Boolean(waiting) || (!projectSlug && dockHoldsComposer);
  useEffect(() => {
    if (projectSlug || waiting) return;
    // The first callback runs before the browser paints the mounted form.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        // Also with the composer in the dock: the rest of Home must not wait
        // for a form that is not coming.
        markHomeStartPainted();
        setHomePainted(true);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [projectSlug, waiting]);
  const previews = useSurfaceVisibilityFlags();
  const startScope = JSON.stringify([namespace, projectSlug]);
  const draftStore = useMemo(() => {
    if (!projectSlug && (status !== 'verified' || !namespace?.trim()))
      return createHeldDraftStore();
    const stores = projectSlug ? projectDraftStores : homeDraftStores;
    const key = projectSlug
      ? `station-project-held-drafts:${startScope}`
      : `station-home-held-drafts-v2:${JSON.stringify(namespace)}`;
    let store = stores.get(key);
    if (!store) {
      store = createHeldDraftStore(key);
      stores.set(key, store);
    }
    return store;
  }, [namespace, projectSlug, startScope, status]);
  const agents = useAgents();
  const projectsQuery = useScopedProjectsQuery();
  const projects = projectsQuery.data ?? [];
  // Loaded means a real, successful list: the pending AND the errored shape
  // both read as `[]`, and an errored list must not resolve a bound project
  // to a guessed No project (`useProjects().isConfirmedLoaded`'s rule). A
  // failed read is said by the setup alert below.
  const projectsLoaded =
    projectsQuery.isSuccess &&
    !projectsQuery.isPlaceholderData &&
    projectsQuery.data !== undefined;
  // Home's own pick, not the dock's remembered binding: opening a project
  // rebinds the dock silently, and a chat from Home must not follow that.
  // A folderless project runs in the home folder.
  const [pickedContext, chooseProject] = useHomeStartProject();
  const homeContext = resolveStartContextFromProjectSlug(
    pickedContext === GLOBAL_CONTEXT ? null : pickedContext,
    projects,
    projectsLoaded,
  );
  const startContext = projectSlug
    ? projectsLoaded
      ? projectSlug
      : undefined
    : homeContext;
  const context = startContext ?? GLOBAL_CONTEXT;
  const contextPending = !startContext;
  const fixedProjectMissing = Boolean(
    projectSlug &&
      projectsLoaded &&
      !projects.some((project) => project.slug === projectSlug),
  );
  const [agentSearch, setAgentSearch] = useState('');
  // Where each project's chats run, merged in once that read answers; the
  // list itself never waits on project folders (#3391).
  const runLocations = useScopedProjectRunLocationsQuery().data;
  const projectsWithRunLocations = useMemo(
    () => withProjectRunLocations(projects, runLocations),
    [projects, runLocations],
  );
  const selection = useNewChatSelectionModel({
    agents,
    projects: projectsWithRunLocations,
    selectedContext: context,
    agentSearch,
    revalidateSelection: true,
  });
  const {
    viewModel,
    defaultSelection,
    acpConnections,
    runtimeLoading,
    modelsLoading,
    runtimeFetching,
    modelsFetching,
    setupFetching,
    setupError,
    setupErrorOf,
    refreshSetup,
    agentConnections,
    selectedContextResolved,
  } = selection;
  const [promptStore] = useState(createPromptStore);
  const { read: readDraft, set: setPrompt } = promptStore;
  const hasMessage = useSyncExternalStore(
    promptStore.subscribe,
    promptStore.hasText,
    promptStore.hasText,
  );
  // Files go to the dock with the prompt and leave this field only once a
  // chat started with them; a dismissed start keeps them here.
  const [startFiles, setStartFiles] = useState<File[]>([]);
  const baseStart = useStartSelection(
    selection,
    context,
    hasMessage || startFiles.length > 0,
  );
  const workspaceEnabled = previews.has('start-workspace-choice');
  const workspace = useStartWorkspaceChoice(
    JSON.stringify([currentStationKey, context]),
    workspaceEnabled,
    selection.projectChatDefaults,
  );
  // The Permissions chip's pick rides every selection this composer sends.
  const [approvalPick, setApprovalPick] = useState<ApprovalMode>();
  const [autopilot, setAutopilot] = useState<StartAutopilot>();
  const startAutopilot =
    autopilot?.stationKey === currentStationKey ? autopilot : undefined;
  // A checkout or worktree chosen before the page was left.
  const [keptWorkspace, setKeptWorkspace] = useState(waiting?.workspaceMode);
  const workspaceMode = workspace.mode ?? keptWorkspace;
  const start = {
    ...baseStart,
    startSelection: (
      ...args: Parameters<typeof baseStart.startSelection>
    ): NewChatStartSelection => {
      const chosen = baseStart.startSelection(...args);
      return {
        ...chosen,
        ...(workspaceEnabled &&
        workspaceMode &&
        stationFor(args[0]) === 'current'
          ? { workspaceMode }
          : {}),
        ...(approvalPick ? { approvalMode: approvalPick } : {}),
        ...(startAutopilot && stationFor(args[0]) === 'current'
          ? { autopilot: startAutopilot }
          : {}),
      };
    },
  };
  // Both dock paths capture the sending render. Keep any newer choices.
  const clearSentOptions = () => {
    setStartFiles((current) =>
      current.filter((file) => !startFiles.includes(file)),
    );
    setApprovalPick((current) =>
      current === approvalPick ? undefined : current,
    );
    setAutopilot((current) => (current === autopilot ? undefined : current));
  };
  const held = useSyncExternalStore(
    draftStore.subscribe,
    draftStore.snapshot,
    draftStore.snapshot,
  );
  const [heldAnnouncement, setHeldAnnouncement] = useState('');
  const homeInputRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = projectInputRef ?? homeInputRef;
  /** What happened to a draft sent to the dock, in a sentence. */
  const [notice, setNotice] = useState<AttachedNoticeMessage | null>(null);
  const restoreDraft = (first: string, rest: string[]) => {
    // Publish the new value before the synchronous store notification,
    // so another waiting draft cannot replace the one being restored.
    setPrompt(first);
    draftStore.set(rest);
    setNotice({
      text: 'Your draft is back from the chat dock.',
      tone: 'info',
    });
  };
  // Start was pressed before Station was ready, and how that stands.
  const [keptStart, setKeptStart] = useState<KeptStart>();
  const [keptNow, setKeptNow] = useState<KeptStart>({});
  const [cannotBecause, setCannotBecause] = useState<string>();
  const [textHasRoom, setTextHasRoom] = useState(true);
  const decideKept = useRef<KeptStartHandler>(null);
  // A draft that comes back goes into the field only while the field is
  // empty; otherwise it waits behind "Restore your earlier draft", so the
  // text being typed is never overwritten. On mount (a Home remounted after
  // setup left the page) an empty field takes the oldest one back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: restoreDraft writes stable setters and the subscribed store.
  useEffect(() => {
    let heldCount = draftStore.snapshot().length;
    const restoreIfEmpty = () => {
      const drafts = draftStore.snapshot();
      const grew = drafts.length > heldCount;
      heldCount = drafts.length;
      const [first, ...rest] = drafts;
      if (first === undefined) {
        setHeldAnnouncement('');
        return;
      }
      if (readDraft().trim()) {
        // The Earlier draft group appears while someone is typing: say so.
        if (grew)
          setHeldAnnouncement(
            'An earlier draft came back from the chat dock. Restore or discard it below the message.',
          );
        return;
      }
      restoreDraft(first, rest);
    };
    restoreIfEmpty();
    return draftStore.subscribe(restoreIfEmpty);
  }, [draftStore]);
  const [pending, setPending] = useState(false);
  const [menu, setMenu] = useState<StartPickerMenu | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const currentStartScope = useRef(startScope);
  currentStartScope.current = startScope;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // First run: an engine that is installed but not signed in turns Start into
  // "Sign in and start". The chip shows that engine, and the message waits here
  // (it is never cleared) until the sign-in is done and it can be sent.
  const firstRun = useFirstRunStart();
  // The station a start would run on. A sign-in here signs in this Station's
  // engine, so it only stands in for Start when the message runs on it.
  const stationFor = (target: AgentData | undefined) =>
    effectiveExecutionStationId(
      target ? start.modelChoiceFor(target)?.environmentId : undefined,
      viewModel.selectedProject?.defaultEnvironment,
    );
  // The list is not whole yet: what nobody picked, the Agent and the engine to
  // sign in to alike, is settled once every Agent is back.
  const agentsUpdating =
    start.waiting ||
    (selection.agentsUpdating === true && start.agentSource !== 'picked');
  // Asking for an engine comes first: there is no engine here to sign in to.
  const chosenAgentNeedsSetup =
    start.agent && !agentRunnability(start.agent).runnable;
  const signInCandidate =
    firstRun &&
    !chooseEngineFirst &&
    !agentsUpdating &&
    (firstSession || chosenAgentNeedsSetup)
      ? signInTargetFor({
          rows: firstRun.found.rows,
          agent: start.agent,
          agentSource: start.agentSource,
          agents: viewModel.flatList,
        })
      : undefined;
  // Whom the person counts on is never exchanged for another to sign in to.
  const signInTarget =
    signInCandidate &&
    (!start.settled || start.settled.slug === signInCandidate.agent.slug) &&
    stationFor(signInCandidate.agent) === 'current'
      ? signInCandidate
      : undefined;
  const agent = signInTarget?.agent ?? start.agent;
  // Several engines are ready and nobody chose one: Start asks.
  const needsChoice =
    !agent && !start.settled && defaultSelection?.needsChoice === true;
  const enabler = useAgentEnable({
    scopedAgents: viewModel.scopedAgents ?? [],
    selectedProjectSlug: viewModel.selectedProject?.slug,
    isCurrent: () => mounted.current,
    onFeedback: setFeedback,
    refreshSetup,
    onReady: (ready, created) => {
      start.chooseAgent(ready.slug);
      setMenu(null);
      if (created) void refreshSetup().catch(() => undefined);
    },
  });

  /**
   * Empty the field of `sent` only if it still holds exactly that; then an
   * earlier draft waiting to come back takes the empty field.
   */
  const clearSent = (sent: string) => {
    if (readDraft() !== sent) return;
    const [first, ...rest] = draftStore.snapshot();
    if (first === undefined) setPrompt('');
    else restoreDraft(first, rest);
  };

  const showChat = () => showChatPageOrDock(() => setDockState(true));
  /** The message is in its chat now. */
  const sent = (text: string) => {
    workspace.reset();
    clearSent(text);
    clearSentOptions();
  };

  const noDock = () =>
    setNotice({
      text: 'No chat dock is open to take this. Open the chat dock and try again; your message is kept here.',
      tone: 'warning',
    });

  /**
   * Hand the draft to the dock's composer and let it finish there. Only a
   * dock that took it may empty this field; if the dock's draft is then
   * dismissed (closed, or its setup journey cancelled), the text comes back.
   */
  const handOff = (handoff: NewChatHandoff, agentSlug = agent?.slug) => {
    const target = agentSlug
      ? viewModel.flatList.find((candidate) => candidate.slug === agentSlug)
      : undefined;
    setMenu(null);
    if (inFlight.current) return;
    const prompt = readDraft();
    const intent: NewChatIntent = {
      initialPrompt: prompt,
      ...(startFiles.length ? { initialFiles: startFiles } : {}),
      selection: start.startSelection(target ?? agent),
      handoff,
      // Dismissed: the dock's draft as it last read (edits included) comes
      // back; started: it lives in its chat now.
      onClosed: (outcome, dockDraft) => {
        if (outcome === 'dismissed') draftStore.hold(dockDraft ?? prompt);
        else clearSentOptions();
      },
    };
    const taken = () => {
      // Only the text that was sent leaves the field. An earlier draft that
      // came back during this dispatch (its dock draft dismissed by this one)
      // then takes the emptied field.
      clearSent(prompt);
      setNotice({
        text: 'Your draft moved to the chat dock to finish there.',
        tone: 'info',
      });
    };
    if (projectSlug) setDockState(true);
    if (dispatchNewChatIntent(intent)) {
      taken();
      return;
    }
    // No chat is listening yet: show it, then offer the draft again.
    inFlight.current = true;
    void openNewChatDraft(
      intent,
      showChat,
      undefined,
      () => mounted.current,
    ).then((accepted) => {
      inFlight.current = false;
      if (!mounted.current) return;
      if (accepted) taken();
      else noDock();
    });
  };

  const repair = (target: typeof agent & object, route: AgentFixRoute) => {
    if (route === 'enable' && resolveNewChatAgentEnable(target)) {
      void enabler.enable(target);
      return;
    }
    handOff({ kind: 'repair', agentSlug: target.slug, route }, target.slug);
  };

  const loading =
    runtimeLoading ||
    modelsLoading ||
    contextPending ||
    !selectedContextResolved;
  const choosingAgent = !agent && !needsChoice && agentsUpdating;
  const effectiveChoice = agent ? start.modelFor(agent) : undefined;
  const modelLabel =
    effectiveChoice?.engineName && effectiveChoice.executionAgentId
      ? `${effectiveChoice.label} · ${effectiveChoice.engineName}`
      : effectiveChoice?.label;
  const needsLocalSetup = Boolean(
    agent &&
      stationFor(agent) === 'current' &&
      !agentRunnability(agent).runnable,
  );
  const agentChip: StartAgentChip =
    // One that is ready can still be picked meanwhile, whatever the menu's
    // search shows.
    loading ||
    (choosingAgent &&
      !(viewModel.scopedAgents ?? []).some(
        (entry) => agentRunnability(entry).runnable,
      ))
      ? { status: 'loading', retry: selection.retrySettledAgent }
      : {
          status: 'ready',
          agent,
          agentName: start.settled && settledAgentName(start.settled),
          modelLabel,
          offeredModels: effectiveChoice?.offered,
          effortLabel: effectiveChoice?.effortLabel,
          executionAgent:
            agents.find(
              (entry) => entry.slug === effectiveChoice?.executionAgentId,
            ) ?? agent,
          executionAgentId: agent
            ? start.modelChoiceFor(agent)?.executionAgentId
            : undefined,
          environmentId: agent
            ? start.modelChoiceFor(agent)?.environmentId
            : undefined,
          onChooseModel: start.chooseOnlyModel,
          needsSetup: needsLocalSetup,
          modelNote: agent
            ? newChatProjectModelNote({
                projectChatDefaults: selection.projectChatDefaults,
                agentSlug: agent.slug,
                effectiveModel: selection.defaultEffectiveModelForAgent(agent),
                chosen: !!start.modelChoiceFor(agent),
              })
            : undefined,
          approvalProjectDefault:
            selection.projectChatDefaults?.approvalMode.resolved,
          approvalProjectDefaultUnavailable:
            selection.projectChatDefaultsUnavailable,
          approvalPick,
          approvalConnections: acpConnections,
          onApprovalPick: (mode) => {
            setApprovalPick(mode);
            setAutopilot(undefined);
          },
          autopilot:
            currentStationKey && stationFor(agent) === 'current'
              ? {
                  seconds: startAutopilot?.seconds,
                  onPick: (seconds) => {
                    setApprovalPick(undefined);
                    setAutopilot(
                      seconds
                        ? { stationKey: currentStationKey, seconds }
                        : undefined,
                    );
                  },
                }
              : undefined,
        };
  // The sidebar's colours, from the one project list it shows.
  const accents = useProjectAccents();
  const selectedProject = viewModel.selectedProject;
  // #4389: where a No project chat runs on this Station.
  const noProjectChatFolder = useConfig()?.noProjectChatFolder ?? 'private';
  const option = viewModel.currentContextOption;
  const isGlobal = context === GLOBAL_CONTEXT;
  const workspaceHint = resolveNewChatWorkspaceHint({
    agent,
    project: viewModel.selectedProject,
    acpConnections,
    noProjectChatFolder: isGlobal ? noProjectChatFolder : undefined,
  });
  const projectChip: StartProjectChip = contextPending
    ? { status: 'loading' }
    : {
        status: 'ready',
        // A project the list no longer has keeps its own name (its slug),
        // never a No project the start would not use.
        label: option?.label ?? (isGlobal ? NO_PROJECT_LABEL : context),
        isGlobal,
        accent: isGlobal ? undefined : accents.get(context),
        icon: selectedProject ? storedProjectIcon(selectedProject) : undefined,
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
  const canHandOffSetup = allowSetupHandoff && !start.settled;
  // Setup shows only for an Agent that was picked or saved as the default and
  // cannot start.
  // With no Agent to offer, Start hands the dock its automatic start, which
  // prepares an engine; the dock's draft owns the setup card then.
  // The sign-in sheet is the fix for an engine that needs one, so the setup
  // guidance does not repeat it.
  const cannotStart =
    needsLocalSetup && !signInTarget && !start.waiting ? agent : undefined;
  // Its engine is signed in, so its Agent can start in a moment: that is a
  // wait Station ends by looking again, not a setup the person has to do.
  const settling = useSettlingEngine(
    cannotStart &&
      firstRun?.found.rows.find(
        ({ id, step }) =>
          id === cannotStart.execution?.agentConnectionId &&
          (step === 'signed-in' || step === 'ready'),
      )?.name,
    refreshSetup,
  );
  const preparing = firstRun?.preparing ?? settling;
  // Found on the computer, and the person adds it: the button is right below.
  const addFirst =
    !agent &&
    !needsChoice &&
    !choosingAgent &&
    !start.problem &&
    firstRun?.found.rows.some(({ step }) => step === 'add') === true;
  // A dock over the whole page (a phone's, or full screen) hides the cards.
  const engineAsk =
    projectSlug || isMobile || (isDockOpen && isDockMaximized)
      ? undefined
      : chooseEngineFirst
        ? 'choose'
        : addFirst
          ? 'add'
          : undefined;
  useEffect(() => {
    publishHomeEngineAsk(engineAsk);
    return () => publishHomeEngineAsk(undefined);
  }, [engineAsk]);
  const signInLine =
    !onShapeTask && agent && stationFor(agent) === 'current'
      ? engineSignInLine(
          agentConnections,
          agent.execution?.agentConnectionId,
          hasMessage,
        )
      : undefined;
  // The line with its "Sign in" is all that is needed then.
  const setupAgent = preparing || signInLine ? undefined : cannotStart;
  const worktreeBaseNoteFor = (target: typeof agent) =>
    worktreeBaseNoteForStation(
      selection.projectChatDefaults,
      stationFor(target),
      workspaceEnabled ? workspace.mode : undefined,
    );
  const worktreeBaseNote = worktreeBaseNoteFor(signInTarget?.agent ?? agent);
  useWorktreeBaseRefresh(
    !composerHidden && Boolean(worktreeBaseNote),
    selection.refetchProjectChatDefaults,
  );
  const starting = pending || Boolean(firstRun?.pendingStart);
  const stationChoiceDisabled =
    starting ||
    contextPending ||
    fixedProjectMissing ||
    !selectedContextResolved;
  // Keep a hidden Home draft under its original authority without replacing
  // the open chat. The held-draft store can only keep verified text.
  const takeDraftToFleet = useEffectEvent(
    (event: CustomEvent<FleetRequest>) => {
      if (waiting) return;
      const prompt = readDraft();
      if (event.defaultPrevented || !(prompt || startFiles.length)) return;
      if (
        composerHidden &&
        !starting &&
        !startFiles.length &&
        status === 'verified' &&
        namespace?.trim()
      ) {
        draftStore.hold(prompt);
        return;
      }
      event.preventDefault();
      if (composerHidden || stationChoiceDisabled)
        event.detail.blocked = starting
          ? 'starting'
          : composerHidden
            ? 'hidden'
            : 'project';
      else handOff({ kind: 'fleet' });
    },
  );
  useEffect(() => {
    window.addEventListener(MANAGE_FLEET_EVENT, takeDraftToFleet);
    return () =>
      window.removeEventListener(MANAGE_FLEET_EVENT, takeDraftToFleet);
  }, []);

  const stationChoice = useStartStationChoice({
    environmentId: agent
      ? start.modelChoiceFor(agent)?.environmentId
      : undefined,
    defaultEnvironment: viewModel.selectedProject?.defaultEnvironment,
    canChoose: Boolean(agent),
    offerConnected:
      !projectSlug &&
      !onShapeTask &&
      previews.has('paired-station-chats') &&
      !!viewModel.scopedAgents?.length &&
      (chooseEngineFirst || addFirst),
    projectSelected: Boolean(viewModel.selectedProject),
  });
  const pairedChat =
    stationChoice.paired && previews.has('paired-station-chats');
  const needsEngine = chooseEngineFirst && !pairedChat;
  // A connected Station is offered instead, which says why: once is enough.
  const problem = stationChoice.offers.length ? undefined : start.problem;
  // Still being found out. Away, or a read that failed and is made again, is
  // no answer yet either.
  const checking =
    choosingAgent ||
    start.waiting ||
    loading ||
    setupFetching ||
    runtimeFetching ||
    modelsFetching;
  const noAnswerYet =
    checking || !reachable || Boolean(preparing) || Boolean(setupError);
  const mayStart =
    !worktreeBaseNote && !needsEngine && !addFirst && !fixedProjectMissing;
  const ready =
    mayStart &&
    !noAnswerYet &&
    (Boolean(signInTarget) ||
      needsChoice ||
      Boolean(problem) ||
      (agent
        ? canStartAgent(agent, start.modelChoiceFor(agent), pairedChat)
        : canHandOffSetup));
  const canStart = ready && hasMessage;

  /**
   * Start the message in the chat dock, on `target` (the chip's Agent unless a
   * sign-in just made another ready). A start held for a sign-in carries what it
   * was bound to; the dock checks it again before it starts the chat.
   */
  const startWith = (
    target: typeof agent,
    bound?: NewChatStartBinding,
    kept?: KeptPress,
  ) => {
    if (worktreeBaseNoteFor(target)) {
      if (bound) firstRun?.declineDefault();
      return;
    }
    if (inFlight.current) return;
    const decided = kept ? decideKept.current?.(target) : undefined;
    if (decided) return decided === 'taken';
    // The chat may not be able to load, which would put the message out of
    // sight, so it stays here until Station is back.
    if (!reachable) {
      if (bound) firstRun?.declineDefault();
      setKeptStart({ since: Date.now() });
      return;
    }
    // Whether the dock accepted the bound start and said so: after that the
    // default belongs to the record, and nothing here releases it.
    let committed = false;
    if (projectSlug) setDockState(true);
    const sentText = readDraft();
    const intent: NewChatIntent = {
      startWithDefault: true,
      initialPrompt: sentText,
      ...(startFiles.length ? { initialFiles: startFiles } : {}),
      // No Agent to offer: the dock prepares one (first run).
      selection: target
        ? start.startSelection(target)
        : {
            context: start.startSelection().context,
            // Named, but not read yet: the dock starts it or nobody.
            ...(start.settled && { agentSlug: start.settled.slug }),
          },
      ...(bound
        ? {
            binding: bound,
            // The dock reports whether it checked the start and took it: the
            // default for new chats is recorded on its word, and only then.
            onBoundStart: (result: 'verified' | 'refused') => {
              if (result === 'verified') {
                committed = true;
                firstRun?.commitDefault(bound);
              } else firstRun?.declineDefault();
            },
          }
        : target && start.agentSource === 'picked'
          ? {
              // Saving it makes Station update its Agents, so not before
              // the message is in.
              onBoundStart: (result: 'verified' | 'refused') => {
                if (result === 'verified') selection.recordAnswer?.(target);
              },
            }
          : {}),
      onClosed: (outcome, dockDraft) => {
        inFlight.current = false;
        // A bound start that was dismissed records nothing. One that started
        // waits for the dock's word on its first send (it reports `verified`
        // or `refused` itself), so the default is never recorded for a send
        // that Station then refused.
        if (bound && !committed && outcome !== 'started')
          firstRun?.declineDefault();
        if (outcome === 'dismissed') {
          const returned = dockDraft ?? sentText;
          // The field moved on (or Home is gone): the dock's draft
          // waits behind Restore rather than being dropped.
          if (!mounted.current || readDraft() !== sentText)
            draftStore.hold(returned);
          // Untouched here: the dock's edits replace what was sent.
          else if (returned.trim() && returned !== sentText)
            setPrompt(returned);
        }
        if (!mounted.current) return;
        setPending(false);
        // Started: the message is in its chat now, so the text that was
        // sent leaves the field (anything else there stays).
        if (outcome === 'started') sent(sentText);
      },
    };
    const isCurrentStart = () =>
      mounted.current && currentStartScope.current === startScope;
    inFlight.current = true;
    setPending(true);
    setNotice(null);
    void openNewChatDraft(intent, showChat, undefined, isCurrentStart).then(
      (accepted) => {
        if (accepted) return;
        inFlight.current = false;
        if (bound) firstRun?.declineDefault();
        if (!mounted.current) return;
        setPending(false);
        if (isCurrentStart()) noDock();
      },
    );
  };

  // Home's own box; a Project's and the first run's are always open.
  const line = compact && !projectSlug;
  // In the line the agent's place says what could not be read, so it covers
  // nothing, and nobody has to retry. Anywhere else the alert below does.
  // Asking again is not an answer yet, so what failed stands until one comes.
  const [failedOf, setFailedOf] = useState(setupErrorOf);
  if (setupErrorOf ? setupErrorOf !== failedOf : failedOf && !setupFetching)
    setFailedOf(setupErrorOf);
  const setupInLine = line && failedOf !== undefined && failedOf !== 'projects';
  const setupFailed = useOwnFailure(setupInLine);
  useKeepTrying(setupInLine, () => void refreshSetup().catch(() => undefined));
  const shownAgentChip: StartAgentChip = setupFailed
    ? {
        status: 'failed',
        words:
          failedOf === 'agents'
            ? "Couldn't load your agents"
            : "Couldn't check your engines",
      }
    : setupInLine
      ? { status: 'loading' }
      : agentChip;
  const startButton = useRef<HTMLButtonElement | null>(null);
  /**
   * Start: ask first when several engines are ready and none was chosen, or
   * when the Agent the box names can't start. The message stays.
   */
  const begin = (kept?: KeptPress) => {
    // A Station that is away answers first; it cannot show the list either.
    if ((needsChoice || (problem && !signInTarget)) && reachable) {
      // Nobody is there to ask, or expects to be asked any more.
      if (kept && (composerHidden || !mayOpenByItself(kept))) return false;
      setAgentSearch('');
      setMenu({ kind: 'agents', trigger: startButton.current, asking: true });
      return 'asked';
    }
    return startWith(agent, undefined, kept);
  };

  // The sign-in sheet says "Your message is kept" while there is one to keep.
  const setMessageKept = firstRun?.setMessageKept;
  useEffect(() => {
    setMessageKept?.(hasMessage);
  }, [hasMessage, setMessageKept]);

  // The hint under Start names the engine to sign in to, and says what that will
  // decide: the default, only when Station will record it (none is stored and it
  // can be recorded).
  const config = useConfig();
  const recordsDefault =
    useNewChatDefaultCapability(Boolean(signInTarget)).data === true &&
    !config?.newChatDefault;
  const signInNote = signInTarget ? (
    recordsDefault ? (
      <>
        Your message is kept while you sign in.{' '}
        <strong>{signInTarget.row.name}</strong> becomes the default for new
        chats; you can change it any time.
      </>
    ) : (
      <>
        Your message is kept while you sign in to{' '}
        <strong>{signInTarget.row.name}</strong>.
      </>
    )
  ) : undefined;

  // A sign-in that Start opened has finished: the message goes on that
  // engine's Agent as soon as Station sees it can run. Until then Start reads
  // "Starting…", the message stays in the field, and Station keeps looking.
  const pendingStart = firstRun?.pendingStart ?? null;
  const finishPendingStart = firstRun?.finishPendingStart;
  const resumeAgent = pendingStart
    ? viewModel.flatList.find(
        (entry) => entry.slug === pendingStart.binding.agentSlug,
      )
    : undefined;
  const resumeReady =
    Boolean(resumeAgent && agentRunnability(resumeAgent).runnable) &&
    !loading &&
    !fixedProjectMissing &&
    !setupError &&
    !setupFetching &&
    !runtimeFetching &&
    !modelsFetching;
  const refreshSetupRef = useRef(refreshSetup);
  refreshSetupRef.current = refreshSetup;
  const readAgain = keptNow.since !== undefined && Boolean(setupError);
  useEffect(() => {
    if (!readAgain) return;
    const beat = setInterval(
      () => void refreshSetupRef.current().catch(() => undefined),
      2500,
    );
    return () => clearInterval(beat);
  }, [readAgain]);
  const resumeName = resumeAgent?.name ?? 'The engine';
  // What the message was to go to still has to be what it would go to: the same
  // Station (by its own identity, not "current"), connection, Agent and place to
  // run. Otherwise it is kept and the person is told. The account is read again
  // just before the send.
  const refusal =
    pendingStart && resumeAgent
      ? startBindingRefusal(pendingStart.binding, {
          stationKey: firstRun?.stationKey ?? '',
          station: stationFor(resumeAgent),
          connectionId: resumeAgent.execution?.agentConnectionId,
          agentSlug: resumeAgent.slug,
        })
      : undefined;
  const keepMessage = (reason: string) => {
    firstRun?.declineDefault();
    setNotice({
      text: `Signed in, but your message was not sent: ${reason}. It is kept here; choose where it should go and press Start.`,
      tone: 'info',
    });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: one wait per pending start, keyed by its token; the closures read the latest refs.
  useEffect(() => {
    if (!pendingStart) return;
    const giveUp = setTimeout(() => {
      finishPendingStart?.(pendingStart.token);
      // The wait ran out with the message unsent: the same outcome as a refusal.
      firstRun?.declineDefault();
      setNotice({
        text: `Signed in, but ${resumeName} isn’t ready yet. Your message is kept; press Start when it is.`,
        tone: 'info',
      });
    }, 30_000);
    return () => clearTimeout(giveUp);
  }, [pendingStart?.token]);
  // The readiness this start waits on is read here, on every beat of the wait
  // the provider keeps (it also re-reads the connection inventory), not on a
  // timer of this surface's own.
  const beat = firstRun?.pendingBeat;
  // biome-ignore lint/correctness/useExhaustiveDependencies: one read per beat of one wait.
  useEffect(() => {
    if (!pendingStart) return;
    void refreshSetupRef.current().catch(() => undefined);
  }, [pendingStart?.token, beat]);
  const resumeStart = useEffectEvent(startWith);
  // biome-ignore lint/correctness/useExhaustiveDependencies: this runs once per pending start, when it can run.
  useEffect(() => {
    if (!pendingStart) return;
    if (refusal) {
      finishPendingStart?.(pendingStart.token);
      keepMessage(refusal);
      return;
    }
    if (!resumeReady) return;
    const held = pendingStart;
    // The account is read again here, at the send, not taken from the moment
    // the sign-in finished: the engine must say it is signed in and chats must
    // run on that default account.
    finishPendingStart?.(held.token);
    void (async () => {
      const unverified = await firstRun?.verifyAccount(held.binding);
      // The page went away during the read: the message was not sent.
      if (!mounted.current) {
        firstRun?.declineDefault();
        return;
      }
      if (unverified) {
        keepMessage(unverified);
        return;
      }
      // The message was emptied while signing in: nothing is left to send.
      if (!readDraft().trim()) {
        firstRun?.declineDefault();
        return;
      }
      resumeStart(resumeAgent, held.binding);
    })();
  }, [pendingStart, resumeReady, refusal]);

  // "Use …" on a row: that engine becomes the chip's choice for this message.
  const chosen = firstRun?.chosen;
  // The Agent of an engine that was just added may arrive a moment later.
  const chosenSlug =
    chosen && engineAgentFor(chosen.connectionId, viewModel.flatList)?.slug;
  // biome-ignore lint/correctness/useExhaustiveDependencies: one choice per click, keyed by its token.
  useEffect(() => {
    if (chosenSlug) start.chooseAgent(chosenSlug);
  }, [chosen?.token, chosenSlug]);

  const firstHeading =
    firstSession && !chooseEngineFirst
      ? 'Start your first conversation'
      : undefined;
  // What the box has to say comes first.
  const signInEngine = agentConnections.find(
    ({ id }) => id === agent?.execution?.agentConnectionId,
  );
  // The short of what stands under the open box, in the order it stands there.
  const atRest = !reachable
    ? undefined
    : signInLine && signInEngine
      ? `${signInEngine.name} needs a sign-in`
      : setupError && !setupInLine
        ? "Couldn't load your Projects"
        : noAnswerYet || stationChoice.offers.length
          ? undefined
          : (problem?.replace(/( right now| any more)?\.$/, '') ??
            (setupAgent && `${setupAgent.name} isn't available`));
  const speaks =
    keptNow.since !== undefined ||
    Boolean(keptNow.ended || notice || feedback || held.length > 0);
  const startSurface = (
    <div hidden={composerHidden}>
      <HomePromptComposer
        compact={compact}
        placeholder={line ? 'What would you like to do?' : projectPrompt}
        rest={line ? 'line' : undefined}
        keepOpen={speaks}
        atRest={atRest}
        suggestion={
          newcomer && (
            <AfterFirstView>
              <LazyBoundary
                load={loadSuggestion}
                pending={null}
                unavailable={() => null}
                componentProps={{
                  newcomer,
                  ready:
                    ready &&
                    !signInTarget &&
                    !problem &&
                    (agent || needsChoice) &&
                    !speaks &&
                    !startFiles.length,
                  place: workspaceHint.kind,
                  field: textareaRef,
                  draft: promptStore,
                }}
              />
            </AfterFirstView>
          )
        }
        menuOpen={menu !== null}
        hideLocation={
          Boolean(projectSlug) ||
          (firstSession &&
            !stationChoice.choosable &&
            !stationChoice.offers.length)
        }
        startLabel={onShapeTask ? 'Create task' : 'Start'}
        heading={firstHeading}
        headingLevel={firstSession ? 1 : 2}
        hideHeading={chooseEngineFirst || Boolean(projectPrompt)}
        startBlockedReason={
          stationChoice.offers.length
            ? undefined
            : needsEngine
              ? 'Choose an engine above to start'
              : preparing
                ? `Getting ${preparing} ready…`
                : addFirst
                  ? 'Add an engine below to start'
                  : undefined
        }
        startUnavailableReason={
          worktreeBaseNote ??
          (stationChoice.offers.length ? 'No engine is ready here.' : undefined)
        }
        workspace={
          stationFor(agent) === 'current' ? workspace.control : undefined
        }
        lede={firstSession ? lede : undefined}
        firstRun={firstSession}
        textareaRef={textareaRef}
        context={context}
        promptStore={promptStore}
        onPromptChange={(value) => {
          setPrompt(value);
          if (feedback && !pending) setFeedback(null);
          if (notice) setNotice(null);
        }}
        agent={shownAgentChip}
        onOpenModel={(trigger) =>
          setMenu({ kind: 'model', trigger, agentSlug: agent?.slug })
        }
        stationControl={
          <StationChoiceTrigger
            key={JSON.stringify([namespace, context, agent?.slug])}
            {...stationChoice}
            onSetup={() => handOff({ kind: 'connections' })}
            onUnavailable={setFeedback}
            onUse={(station, trigger) => {
              setFeedback(null);
              if (agent) start.setExecutionEnvironment(agent, station.id);
              else setMenu({ kind: 'agents', trigger, forStation: station });
            }}
            onBack={
              pairedChat && agent
                ? () => start.setExecutionEnvironment(agent, 'current')
                : undefined
            }
            disabled={stationChoiceDisabled}
            onOpen={(trigger, offer) =>
              setMenu({
                kind: 'station',
                offer,
                trigger,
                agentSlug: agent?.slug,
              })
            }
          />
        }
        projectFixed={Boolean(projectSlug)}
        onOpenAgents={(trigger) => {
          setAgentSearch('');
          setMenu({ kind: 'agents', trigger });
        }}
        project={projectChip}
        onClearProject={() => chooseProject(GLOBAL_CONTEXT)}
        onOpenProject={(trigger) => setMenu({ kind: 'project', trigger })}
        overflowActions={[
          ...(previews.has('private-memory') && stationFor(agent) === 'current'
            ? [
                {
                  key: 'private-memory',
                  label: 'Private memory',
                  haspopup: 'dialog' as const,
                  onSelect: () => handOff({ kind: 'memory' }),
                },
              ]
            : []),
          {
            key: 'skills',
            label: 'Use a visual skill',
            haspopup: 'dialog' as const,
            onSelect: () => handOff({ kind: 'skills' }),
          },
        ]}
        canStart={onShapeTask ? hasMessage : canStart}
        checking={mayStart && hasMessage && noAnswerYet}
        checkingLabel={checkingAgentLabel(config, start.settled)}
        kept={keptStart}
        cannotBecause={
          needsChoice
            ? CHOOSE_WHO
            : signInTarget
              ? `${signInTarget.agent.name} needs a sign-in first.`
              : // The box's own line says that already.
                cannotBecause === problem
                ? undefined
                : cannotBecause
        }
        textHasRoom={textHasRoom}
        onKept={setKeptNow}
        pending={starting}
        files={{
          list: startFiles,
          onAdd: (files) => setStartFiles((current) => [...current, ...files]),
          onRemove: (index) =>
            setStartFiles((current) =>
              current.filter((_, position) => position !== index),
            ),
        }}
        voice={
          !waiting && (projectSlug || homePainted)
            ? {
                readDraft,
                onDraft: setPrompt,
                hidden: composerHidden,
              }
            : composerHidden
              ? undefined
              : 'pending'
        }
        onStart={(button, kept) => {
          if (onShapeTask) {
            onShapeTask(readDraft().trim());
            return;
          }
          // An engine that needs a sign-in: sign in first; the message starts
          // on that engine once it can run, and stays here until then.
          if (signInTarget && firstRun) {
            // Nor does it start unseen: that Agent can't run yet.
            if (kept && (composerHidden || !mayOpenByItself(kept)))
              return false;
            firstRun.signIn(signInTarget.row, {
              agentSlug: signInTarget.agent.slug,
              station: stationFor(signInTarget.agent),
            });
            return 'asked';
          }
          startButton.current = button ?? null;
          return begin(kept);
        }}
        notice={
          feedback
            ? {
                tone: 'warning',
                text: feedback,
                onDismiss: () => setFeedback(null),
              }
            : notice
              ? { ...notice, onDismiss: () => setNotice(null) }
              : null
        }
        signInFirst={!onShapeTask && Boolean(signInTarget)}
        note={
          signInNote ??
          signInLine ??
          // Nothing is unavailable while Station is still looking, or away.
          (onShapeTask || noAnswerYet ? undefined : problem)
        }
      >
        {fixedProjectMissing && (
          <p role="alert">
            This Project is unavailable. Your message is kept; reconnect or
            reopen the Project before starting.
          </p>
        )}
        <p className="sr-only" aria-live="polite">
          {held.length > 0 ? heldAnnouncement : ''}
        </p>
        {held.length > 0 && (
          <fieldset className="start-composer__held" aria-label="Earlier draft">
            <p className="start-composer__note">
              Earlier draft: “
              {held[0].length > 60 ? `${held[0].slice(0, 60)}…` : held[0]}”
            </p>
            <div className="start-composer__held-actions">
              <Button
                variant="secondary"
                onClick={() => {
                  // A swap, never a loss: the field's text waits in its place.
                  const [first, ...rest] = draftStore.snapshot();
                  if (first === undefined) return;
                  const current = readDraft();
                  const next = current.trim() ? [current, ...rest] : rest;
                  draftStore.set(next);
                  setPrompt(first);
                  // The group (and this button) goes away: keep focus.
                  if (next.length === 0) textareaRef.current?.focus();
                }}
              >
                Restore your earlier draft
              </Button>
              <Button
                variant="link"
                onClick={() => {
                  const next = draftStore.snapshot().slice(1);
                  draftStore.set(next);
                  if (next.length === 0) textareaRef.current?.focus();
                }}
              >
                Discard it
              </Button>
            </div>
          </fieldset>
        )}
        {!feedback &&
          setupError &&
          !setupInLine &&
          !(
            agentChip.status === 'loading' && agentChip.retry !== undefined
          ) && (
            // A failed setup read offers its own retry beside the sentence; it
            // used to be bare text under the composer with no way forward.
            <p role="alert" className="start-composer__alert">
              <span>{describeReadFailure(setupError)}</span>
              <Button
                variant="link"
                // A retry that fails again leaves `setupError` saying so; the
                // rethrown error's own message is the parser text this
                // alert exists to hide.
                onClick={() => void refreshSetup().catch(() => undefined)}
              >
                Retry
              </Button>
            </p>
          )}
        {!loading && setupAgent && (
          <LazyBoundary
            load={loadHomeChatSetupHelper}
            surface={{ id: 'home-chat-setup', label: 'setup options' }}
            pending={<SkeletonList count={1} label="Loading setup options" />}
            componentProps={{
              agent: setupAgent,
              connections: agentConnections,
              busy: enabler.inFlight || setupFetching,
              onRepair: repair,
              onConnect: () => handOff({ kind: 'connections' }),
              // A failed check leaves `setupError` saying so (with its own
              // retry); feedback here would outlive a later success.
              onCheck: () => void refreshSetup().catch(() => undefined),
            }}
          />
        )}
      </HomePromptComposer>
      <AfterFirstView now={textIsKept}>
        <LazyBoundary
          load={loadHomeKeptStart}
          unavailable={noCard}
          shareAcrossMounts
          pending={null}
          componentProps={{
            handler: decideKept,
            box: {
              waiting,
              projectSlug,
              station: { address: requestScope?.apiBase ?? '', namespace },
              now: keptNow,
              draft: promptStore,
              handedOver: pending,
              files: startFiles,
              picks: { approvalPick, autopilot, workspaceMode },
              agent,
              settled: start.settled,
              problem,
              loading: loading || start.waiting,
              dockShows: dockHoldsComposer
                ? `${activeChat} ${dockDraftOpen}`
                : '',
              selection,
              startSelection: start.startSelection,
              pickedContext,
              choose: chooseProject,
              start: baseStart,
              fill: (from) => {
                setPrompt(from.text);
                setStartFiles(from.files);
                setApprovalPick(from.approvalPick);
                setAutopilot(from.autopilot);
                setKeptWorkspace(from.workspaceMode);
              },
              give: setKeptStart,
              sayWhy: setCannotBecause,
              room: setTextHasRoom,
              busy: (busy) => {
                inFlight.current = busy;
                setPending(busy);
              },
              sent,
            },
          }}
        />
      </AfterFirstView>
      {menu && (
        <StartPickerMenusOnDemand
          onUnavailable={() => {
            setMenu(null);
            setNotice({ tone: 'warning', text: MENU_UNAVAILABLE });
          }}
          menu={menu}
          setMenu={setMenu}
          layer="popover"
          selection={selection}
          start={start}
          context={context}
          search={agentSearch}
          onSearch={setAgentSearch}
          onFeedbackClear={() => {
            setFeedback(null);
            setNotice(null);
          }}
          onSetup={(kind) => handOff({ kind })}
          onRepair={repair}
          enablePending={enabler.inFlight}
          onChooseProject={chooseProject}
          canCreateProject={stationFor(agent) === 'current'}
          icons={
            new Map(
              menu.kind === 'project'
                ? projects.flatMap((project) => {
                    const icon = storedProjectIcon(project);
                    return icon ? [[project.slug, icon] as const] : [];
                  })
                : [],
            )
          }
          accents={accents}
        />
      )}
    </div>
  );
  return (
    <>
      {firstHeading && !projectSlug && dockHoldsComposer && (
        // The box is in the dock; the heading keeps the look it has above it.
        <div className="start-composer__destination">
          <h1>{firstHeading}</h1>
        </div>
      )}
      {renderProjectLayout
        ? renderProjectLayout(startSurface, loading ? undefined : selection)
        : startSurface}
    </>
  );
}
