import {
  applyReturnFocus,
  captureReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  type DeviceSettingsActions,
  useDeviceSettings,
} from '../../contexts/DeviceSettingsContext';
import {
  type SurfaceIntentRecord,
  useRegionModelOptional,
} from '../../contexts/RegionModelContext';
import { useExitTransition } from '../../hooks/useExitTransition';
import {
  type NewChatClosedOutcome,
  type NewChatIntent,
  newChatIntentCarriesPayload,
} from '../../lib/newChatIntent';
import type { ActiveWorkPanel } from './ActiveWorkContextFrame';
import { CHAT_DOCK_INBOX_EXIT } from './chat-dock-utils';

/**
 * The chat the dock is working in, when it runs on this Station: its tab id,
 * and whether a reporting session belongs to it (`threadInChat`, the Agents
 * pane's own membership rule).
 */
export interface WorkingParent {
  id: string;
  owns: (threadId: string | undefined) => boolean;
}

/**
 * The dock's overlay open flags and the toggles that drive them: history,
 * inbox, the composer's command/delegation launchers, the active-work panel,
 * the mobile task switcher and the background-tasks sheet, plus the
 * new-chat request epoch.
 *
 * This is state the dock owns and threads into `ChatDockHeader`,
 * `ChatDockMobileHeader` and `ChatDockContentArea` unchanged. The reset
 * effect keyed on `activeSessionId` deliberately stays at the call site: it
 * reads the active session, which this hook does not.
 */
export function useChatDockOverlays({
  isMobile,
  composerMenuTriggerRef,
  setDeviceSetting,
  setShowNewChatModalState,
  hasConversationIntent,
  transcriptChatLink,
  onReaderIntent,
  hostSessionRef,
  workingParentPending = false,
  chatMembershipPending = false,
  heldChildIntentRef,
  newChatScopeRef,
}: {
  isMobile: boolean;
  composerMenuTriggerRef: RefObject<HTMLButtonElement | null>;
  setDeviceSetting: DeviceSettingsActions['setDeviceSetting'];
  setShowNewChatModalState: (open: boolean) => void;
  hasConversationIntent: boolean;
  transcriptChatLink?: boolean;
  onReaderIntent: () => void;
  hostSessionRef?: RefObject<WorkingParent | null>;
  /**
   * The requested chat is open but not yet the working one (a cold load).
   * A child request waits for it, so it is not read against a parent that
   * has not bound yet.
   */
  workingParentPending?: boolean;
  /**
   * The session list `owns` reads has not answered yet. Until it does, a
   * session the working chat does not own by id may still be an earlier
   * session of its conversation, so a child request naming one waits.
   */
  chatMembershipPending?: boolean;
  /**
   * Drops the child request waiting on that list, if one is: the caller
   * runs it when the reader chooses another chat, so a late answer cannot
   * open the child over that choice.
   */
  heldChildIntentRef?: RefObject<(() => void) | null>;
  /**
   * The Project the open New chat draft was opened for (`''` for none), as
   * the dock last rendered it. Kept draft text belongs to that scope.
   */
  newChatScopeRef?: RefObject<string>;
}) {
  const [mobileInboxOpen, setMobileInboxOpen] = useState(
    isMobile && !hasConversationIntent,
  );
  const [importedSessionId, setImportedSessionId] = useState<string | null>(
    null,
  );
  const regionModel = useRegionModelOptional();
  const incoming = regionModel?.surfaceIntents.chat;
  const [readerSurfaceIntent, setReaderSurfaceIntent] = useState<
    SurfaceIntentRecord & { workingSessionId?: string }
  >();
  const consumeIntent = regionModel?.consumeSurfaceIntent;
  const wasTranscriptChatLink = useRef(false);
  useEffect(() => {
    if (wasTranscriptChatLink.current && !transcriptChatLink) {
      setImportedSessionId(null);
      setReaderSurfaceIntent(undefined);
    }
    wasTranscriptChatLink.current = Boolean(transcriptChatLink);
  }, [transcriptChatLink]);
  useEffect(() => {
    if (!incoming?.session) return;
    const opensChild = Boolean(
      (incoming.childId || incoming.childSessionId) &&
        !incoming.messageAnchor &&
        !incoming.focus,
    );
    if (opensChild && workingParentPending) return;
    const hostSession = hostSessionRef?.current;
    const reusesWorkingParent = Boolean(
      opensChild && hostSession?.owns(incoming.session),
    );
    if (
      opensChild &&
      hostSession &&
      !reusesWorkingParent &&
      chatMembershipPending
    ) {
      if (!heldChildIntentRef) return;
      const { token } = incoming;
      heldChildIntentRef.current = () => consumeIntent?.('chat', token);
      return () => {
        heldChildIntentRef.current = null;
      };
    }
    onReaderIntent();
    setMobileInboxOpen(false);
    setImportedSessionId(reusesWorkingParent ? null : incoming.session);
    setReaderSurfaceIntent({
      ...incoming,
      workingSessionId: reusesWorkingParent ? hostSession!.id : undefined,
    });
    consumeIntent?.('chat', incoming.token);
  }, [
    incoming,
    consumeIntent,
    onReaderIntent,
    hostSessionRef,
    workingParentPending,
    chatMembershipPending,
    heldChildIntentRef,
  ]);
  const consumeChildIntent = useCallback(
    (token: number) =>
      setReaderSurfaceIntent((current) =>
        current?.token === token && (current.childId || current.childSessionId)
          ? {
              ...current,
              childId: undefined,
              childSessionId: undefined,
              childTitle: undefined,
            }
          : current,
      ),
    [],
  );
  // An imported conversation occupies the same reading surface as an owned chat.
  const onOpenInboxSession = useCallback(
    (threadId: string) => {
      onReaderIntent();
      setMobileInboxOpen(false);
      setReaderSurfaceIntent(undefined);
      setImportedSessionId(threadId);
    },
    [onReaderIntent],
  );
  const [newChatTaskShaping, setNewChatTaskShaping] = useState(false);
  const [newChatInitialPrompt, setNewChatInitialPrompt] = useState<
    string | undefined
  >();
  const [newChatInitialFiles, setNewChatInitialFiles] = useState<
    File[] | undefined
  >();
  const newChatOnClosed = useRef<
    ((outcome: NewChatClosedOutcome, draft?: string) => void) | undefined
  >(undefined);
  // The open draft's text as the modal last reported it, handed back with a
  // dismissal so the sender gets what the person left there.
  const newChatDraftText = useRef<string | undefined>(undefined);
  const newChatDraftHasFiles = useRef(false);
  // Whether the modal has reported this draft yet, and what the draft held
  // when this pane accepted it (the request's own prompt and files, or the
  // text a plain request restores). The composer loads on demand, so a draft
  // is accepted before it can report; until then the accepted content is what
  // it holds. The reported text above is left as the modal last reported it,
  // so a dismissal still hands back exactly that.
  const newChatDraftReported = useRef(false);
  const newChatAcceptedHasContent = useRef(false);
  const reportNewChatDraft = useCallback((text: string, hasFiles = false) => {
    newChatDraftReported.current = true;
    newChatDraftText.current = text;
    newChatDraftHasFiles.current = hasFiles;
  }, []);
  // Whether the open draft holds anything the person put there: text or an
  // attachment. Read from this pane's own draft only.
  const newChatDraftHasContent = useCallback(
    () =>
      newChatDraftReported.current
        ? Boolean(newChatDraftText.current?.trim()) ||
          newChatDraftHasFiles.current
        : newChatAcceptedHasContent.current,
    [],
  );
  // What a draft held when it was left without starting, by the Project it
  // was opened for (`''` for none): the next plain New chat for that same
  // scope opens with it, as a chat keeps its unsent draft. A draft a sender
  // opened hands its text back to that sender instead. It lives as long as
  // this dock does.
  const keptNewChatText = useRef(new Map<string, string>());
  const startingDraftTexts = useRef(new Map<string, Set<string>>());
  const activeDraftStart = useRef<{ text: string } | undefined>(undefined);
  const keptNewChatTextFor = useCallback((scope: string) => {
    const text = keptNewChatText.current.get(scope);
    return text && !startingDraftTexts.current.get(scope)?.has(text)
      ? text
      : undefined;
  }, []);
  const reserveNewChatText = useCallback((scope: string, text: string) => {
    const reserved = startingDraftTexts.current.get(scope) ?? new Set<string>();
    if (reserved.has(text)) return undefined;
    reserved.add(text);
    startingDraftTexts.current.set(scope, reserved);
    const draft = { text };
    activeDraftStart.current = draft;
    let settled = false;
    return (outcome: 'in-chat' | 'unconfirmed' | 'keep-current') => {
      if (settled) return;
      if (activeDraftStart.current === draft)
        activeDraftStart.current = undefined;
      if (outcome !== 'unconfirmed') {
        settled = true;
        reserved.delete(text);
        if (!reserved.size) startingDraftTexts.current.delete(scope);
      }
      if (
        outcome !== 'keep-current' &&
        keptNewChatText.current.get(scope) === text
      )
        keptNewChatText.current.delete(scope);
    };
  }, []);
  // Whether the open request is a plain one, which takes the kept text.
  const [newChatRestoresKept, setNewChatRestoresKept] = useState(false);
  const [newChatStartWithDefault, setNewChatStartWithDefault] = useState(false);
  const [newChatSelection, setNewChatSelection] =
    useState<NewChatIntent['selection']>();
  const [newChatHandoff, setNewChatHandoff] =
    useState<NewChatIntent['handoff']>();
  const [newChatSelectionInvalid, setNewChatSelectionInvalid] = useState(false);
  const [newChatBinding, setNewChatBinding] =
    useState<NewChatIntent['binding']>();
  const [newChatBindingInvalid, setNewChatBindingInvalid] = useState(false);
  // The open request's verdict callback, held for the close: the dock closes
  // its draft as started only after it accepted the start, so that close is
  // where a bound start is reported accepted, before the close callback runs.
  const newChatBoundStartRef = useRef<NewChatIntent['onBoundStart']>(undefined);
  const [newChatBoundStart, setNewChatBoundStart] =
    useState<NewChatIntent['onBoundStart']>();
  const takeNewChatBoundStart = useCallback(() => {
    const taken = newChatBoundStartRef.current;
    newChatBoundStartRef.current = undefined;
    return taken;
  }, []);
  const [newChatStartRefusal, setNewChatStartRefusal] = useState<string>();
  const [newChatRequestEpoch, setNewChatRequestEpoch] = useState(0);
  const setShowNewChatModal = useCallback(
    (
      open: boolean,
      options?: NewChatIntent,
      /** Why an open request ends: its chat started, or it was dismissed. */
      closedAs: NewChatClosedOutcome = 'dismissed',
    ) => {
      const closingText = newChatDraftText.current;
      const scope = newChatScopeRef?.current ?? '';
      const closingStart = activeDraftStart.current;
      activeDraftStart.current = undefined;
      // A bound start is reported accepted only once its first send is admitted
      // (the dock takes the callback when it starts the chat, see
      // `takeNewChatBoundStart`). One still here when its draft closes as
      // started was taken by nothing, so no send will answer for it.
      if (!open && closedAs === 'started')
        newChatBoundStartRef.current?.('refused');
      newChatBoundStartRef.current = open ? options?.onBoundStart : undefined;
      if (newChatOnClosed.current)
        newChatOnClosed.current(closedAs, closingText);
      else if (closedAs === 'started') keptNewChatText.current.delete(scope);
      else if (closingText !== undefined) {
        if (
          closingText.trim() &&
          closingText !== closingStart?.text &&
          !startingDraftTexts.current.get(scope)?.has(closingText)
        )
          keptNewChatText.current.set(scope, closingText);
        else if (!closingText.trim()) keptNewChatText.current.delete(scope);
      }
      const restoredText =
        open && !newChatIntentCarriesPayload(options)
          ? keptNewChatTextFor(scope)
          : undefined;
      newChatDraftText.current = undefined;
      newChatDraftHasFiles.current = false;
      newChatDraftReported.current = false;
      newChatAcceptedHasContent.current =
        open &&
        (Boolean(options?.initialPrompt?.trim()) ||
          (options?.initialFiles?.length ?? 0) > 0 ||
          Boolean(restoredText?.trim()));
      newChatOnClosed.current = open ? options?.onClosed : undefined;
      setNewChatTaskShaping(open && options?.taskShaping === true);
      setNewChatInitialPrompt(open ? options?.initialPrompt : undefined);
      setNewChatRestoresKept(open && !newChatIntentCarriesPayload(options));
      setNewChatInitialFiles(open ? options?.initialFiles : undefined);
      setNewChatStartWithDefault(open && options?.startWithDefault === true);
      setNewChatSelection(open ? options?.selection : undefined);
      setNewChatHandoff(open ? options?.handoff : undefined);
      setNewChatSelectionInvalid(open && options?.selectionInvalid === true);
      setNewChatBinding(open ? options?.binding : undefined);
      setNewChatBoundStart(
        open && options?.onBoundStart ? () => options.onBoundStart : undefined,
      );
      setNewChatBindingInvalid(open && options?.bindingInvalid === true);
      setNewChatStartRefusal(open ? options?.startRefusal : undefined);
      if (open) {
        onReaderIntent();
        setMobileInboxOpen(false);
        setReaderSurfaceIntent(undefined);
        setImportedSessionId(null);
        setNewChatRequestEpoch((epoch) => epoch + 1);
      }
      setShowNewChatModalState(open);
    },
    [
      setShowNewChatModalState,
      onReaderIntent,
      newChatScopeRef,
      keptNewChatTextFor,
    ],
  );

  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  // Persisted via the device-settings store (station#settings-revamp
  // slice 2 — previously its own raw `station.inbox.open` localStorage key).
  const { inboxOpen: isInboxOpen } = useDeviceSettings();
  // station#3309: keep the panel mounted for its exit beat so collapsing gives
  // its column back as it leaves, instead of deleting it between two frames.
  // The hook, not the CSS, owns the reduced-motion case — that branch has to
  // decline to keep the element mounted at all.
  const inboxPresence = useExitTransition(isInboxOpen, CHAT_DOCK_INBOX_EXIT);
  const [isCommandLauncherOpen, setIsCommandLauncherOpen] = useState(false);
  const [isDelegationLauncherOpen, setIsDelegationLauncherOpen] =
    useState(false);
  const [activeWorkPanel, setActiveWorkPanel] =
    useState<ActiveWorkPanel | null>(null);
  // station#1301 slice 1: one shared open/close boolean for the Background
  // tasks sheet, opened from either entry point (desktop tab-bar button,
  // the phone's ⋯ sheet row, or the transcript banner tap target).
  // `backgroundTasksTriggerRef` is the desktop anchor; on mobile it is never
  // populated (the button that owns it doesn't render there), so
  // `ResponsiveDialogSurface` falls back to its un-anchored bottom sheet.
  const [isBackgroundTasksOpen, setIsBackgroundTasksOpen] = useState(false);
  const backgroundTasksTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isMobile) setMobileInboxOpen(false);
  }, [isMobile]);

  /**
   * station#1259. `DelegationLauncher`'s `onClose` restores focus itself, but
   * it is not the only way the launcher goes away: delegating successfully
   * closes it, and so does switching task. Both left focus on `<body>`
   * (station#1126). `CommandLauncher` restores on its own close path only, so
   * the task-switch route past it had the same hole.
   *
   * The trigger is read live inside the frame rather than captured on open —
   * the composer survives both of these, so a snapshot would be strictly worse
   * (station#1259 assessment of the `onClose` restore). Routing through
   * `applyReturnFocus` is what is new: it declines when the new session's own
   * initial focus has already claimed the frame (station#1206 gap 1) and
   * verifies the focus actually landed.
   */
  const restoreComposerMenuFocus = useCallback(() => {
    requestAnimationFrame(() =>
      applyReturnFocus(captureReturnFocus(composerMenuTriggerRef.current)),
    );
  }, [composerMenuTriggerRef]);

  const openCommandLauncher = useCallback(() => {
    setActiveWorkPanel(null);
    setIsCommandLauncherOpen(true);
  }, []);

  const openDelegationLauncher = useCallback(() => {
    setActiveWorkPanel(null);
    setIsCommandLauncherOpen(false);
    setIsDelegationLauncherOpen(true);
  }, []);

  // Stable callback identities for the memoized dock subtree (
  // ChatDockContentArea): the dock re-renders every
  // rAF-coalesced frame while a resize drag is live, and inline arrow props
  // would defeat React.memo by changing identity on every one of those
  // renders even though the callbacks themselves never change behavior.
  const toggleInbox = useCallback(
    () => setDeviceSetting('inboxOpen', !isInboxOpen),
    [isInboxOpen, setDeviceSetting],
  );
  const openInboxHistory = useCallback(() => setIsHistoryOpen(true), []);
  const closeHistory = useCallback(() => setIsHistoryOpen(false), []);

  return {
    importedSessionId,
    readerSurfaceIntent,
    /** A session the URL or a caller named for Chat, not yet taken in. */
    readerIntentPending: Boolean(incoming?.session),
    consumeChildIntent,
    setImportedSessionId,
    onOpenInboxSession,
    newChatRequestEpoch,
    newChatStartWithDefault,
    newChatTaskShaping,
    newChatInitialPrompt,
    newChatRestoresKept,
    keptNewChatTextFor,
    reserveNewChatText,
    newChatInitialFiles,
    newChatSelection,
    newChatHandoff,
    newChatSelectionInvalid,
    newChatBinding,
    newChatBindingInvalid,
    newChatBoundStart,
    takeNewChatBoundStart,
    newChatStartRefusal,
    reportNewChatDraft,
    newChatDraftHasContent,
    setShowNewChatModal,
    isHistoryOpen,
    openInboxHistory,
    closeHistory,
    isInboxOpen,
    inboxPresence,
    toggleInbox,
    isCommandLauncherOpen,
    setIsCommandLauncherOpen,
    openCommandLauncher,
    isDelegationLauncherOpen,
    setIsDelegationLauncherOpen,
    openDelegationLauncher,
    activeWorkPanel,
    setActiveWorkPanel,
    mobileInboxOpen,
    setMobileInboxOpen,
    isBackgroundTasksOpen,
    setIsBackgroundTasksOpen,
    backgroundTasksTriggerRef,
    restoreComposerMenuFocus,
  };
}
