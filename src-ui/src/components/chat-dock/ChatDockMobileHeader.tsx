import type {
  MouseEvent as ReactMouseEvent,
  ReactNode,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from 'react';
import { useContext, useId, useRef, useState } from 'react';
import { useLocale } from '../../i18n/LocaleContext';
import { Button } from '../Button';
import {
  ArrowDownGlyph,
  ExpandGlyph,
  MenuGlyph,
  NewChatGlyph,
  RestoreGlyph,
} from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { StationRunLabel } from '../StationRunLabel';
import {
  useChildChatTrail,
  useCurrentChildChat,
} from './ChildChatNavigationContext';
import '../NewChatAction.css';
import './ChatDockHeader.css';
import type { ContextPercentageSource } from '../conversation-stats/ContextPercentage';
import type { DockMoreAction } from './ChatDockHeaderMoreMenu';
import { ChatsBackMark } from './ChatsBackMark';
import { dockChromeActions, dockSizeLabel } from './dockChromeActions';
import { chatsBehind } from './inbox-toggle-label';
import { MobileDockHeaderLeadingContext } from './MobileDockHeaderLeading';
import { MobileSheetPending } from './MobileSheetPending';
import type { SideChatParentLink } from './SideChatBackLink';
import { useMobileDockHeaderMotion } from './useMobileDockHeaderMotion';

const chatActionsSurface = { id: 'chat-actions', label: 'Chat actions' };

const loadChildActions = () =>
  import('./ChildChatActionsSheet').then((module) => ({
    default: module.ChildChatActionsSheet,
  }));

const loadChatDockMobileOverflowSheet = () =>
  import('./ChatDockMobileOverflowSheet').then((module) => ({
    default: module.ChatDockMobileOverflowSheet,
  }));

export interface ChatDockMobileOverflowActions {
  onTurnIntoTask?: () => void;
  turnIntoTaskLabel?: string;
  onOpenConversation: () => void;
  onOpenInbox?: () => void;
  onBrowseConversations?: () => void;
  onOpenChatSettings: () => void;
  /**
   * Opens this chat in the Project's Coding layout. The phone bar no longer
   * carries a button for it (its three trailing slots are the menu, New chat
   * and the size control), so this row is its phone entry. Absent: the chat
   * is already in a layout, or has no Coding layout to open.
   */
  openInCoding?: { label: string; onSelect: () => void };
  onOpenConversationHistory?: () => void;
  /**
   * Desktop More-menu parity: the dock header's clipboard rows (Copy thread
   * ID, Copy session ID once diverged, Copy project path) from
   * `useDockCopyActions`. A coarse device has no hover tooltip to carry these
   * identities, so the sheet is their only home. Absent: no rows.
   */
  copyActions?: DockMoreAction[];
  /** Changed files / Task context: panel toggles, checked while shown. */
  panelActions?: DockMoreAction[];
  onOpenProject: (() => void) | null;
  openProjectName: string | null;
  inputOriginLabel?: string;
  /**
   * Side chats preview: the chat this side chat was asked from. The sheet
   * lists the way back to it (`SideChatBackMenuRow`). Absent for every other
   * chat.
   */
  sideChatParent?: SideChatParentLink;
  onOpenProfile: () => void;
  onOpenAppSettings: () => void;
  /**
   * Chat inventory, a row of the sheet like the session context below: a
   * third trailing control in the bar wrapped it onto a second line (#4192).
   * The trigger passed is ⋯, where focus returns when the reader closes.
   */
  onOpenInventory?: (trigger: HTMLElement) => void;
  sessionInventory?: {
    sessionId: string;
    chatStoreId: string;
  };
  onCollapseDock: () => void;
  onExpandDock: () => void;
  onRestoreDock: () => void;
  isDockMaximized: boolean;
  dockControls?: boolean;
  /**
   * The panes of the region this dock renders, in tab order, the selected
   * one marked (#2046 2b, `DockShellChrome.regionPanes`). The sheet lists
   * every OTHER pane as a switch row — the coarse device's stand-in for the
   * tab strip. Absent or one pane: no rows.
   */
  regionPanes?: readonly { id: string; title: string; selected: boolean }[];
  onSelectRegionPane?: (surfaceId: string) => void;
  /**
   * #2510: the sheet's entry to the dock's Background tasks surface, routed
   * by ChatDock's `showBackgroundTasks` (the sheet on a bottom-only device,
   * the Agents pane where a side region exists). It OPENS rather than
   * toggles: the overflow sheet dismisses itself on the tap, so there is no
   * open state for it to toggle against.
   * Absent: no row (ChatDock omits it when there is no chat for the sheet to
   * read).
   */
  onOpenBackgroundTasks?: () => void;
  backgroundTasksRunningCount?: number;
  backgroundTasksLimited?: boolean;
  /**
   * The session context sheet (the desktop card's rows). A row of this sheet
   * rather than a third control in the bar: the bar's edge reserve holds two
   * 44px controls beside the chat title, and a third wrapped the header onto
   * a second line. `returnFocus` is the ⋯ trigger, so closing the context
   * sheet lands where the reader started. Absent: no row.
   */
  onOpenSessionContext?: (returnFocus: HTMLElement | null) => void;
  /** The chat's ladder line, named on the row ("This chat — Running"). */
  sessionContextStatus?: string;
  /**
   * The composer's context meter, again as a row of this sheet. On a phone
   * the meter is the last chip of a row that scrolls sideways with its
   * scrollbar hidden, and that row is hidden altogether while typing on a
   * short screen, so it is easy never to see. The row names the share used
   * and opens the same Conversation stats panel the meter does. Absent: no
   * row (ChatDock offers it exactly where it shows the meter).
   */
  conversationStats?: ContextPercentageSource & { onOpen: () => void };
}

export interface ChatDockMobileDockToggle {
  state: 'collapsed' | 'open';
  onExpand: () => void;
  onCollapse: () => void;
}

/**
 * #4391: the visible full-screen/peek switch of an open dock. Full screen is
 * where a phone chat lives; the peek (Half) is the deliberate smaller state,
 * so both directions are one tap in the bar rather than a sheet row.
 */
export interface ChatDockMobileExtentToggle {
  maximized: boolean;
  onToggle: () => void;
}

interface ChatDockMobileHeaderProps {
  inboxToolsHostRef?: (node: HTMLDivElement | null) => void;
  inboxActive?: boolean;
  /**
   * #4404 (A44): whether there is a chat to go back to. Without one the bar
   * offers New chat, not a pressed "Back to chat" or chat actions.
   */
  hasConversation?: boolean;
  /** The blank New chat composer is what the dock shows. */
  draftOpen?: boolean;
  isCollapsedDragPreview?: boolean;
  showDrawerToggle: boolean;
  showConnection: boolean;
  sessionTitle: string;
  reportedStart?: ReactNode;
  /**
   * The line under the title (`chatIdentityLine`): the Agent and the model it
   * runs, the same words the open chat's bar shows. Absent: the Agent's name.
   */
  identityLine?: string;
  stationName?: string;
  taskStation?: string;
  /** #5463: the app this chat was sent from (`apps-06` change 4). */
  sentFromApp?: string;
  /** #5869: an automation chat, named in the eyebrow with its reason. */
  automationHeldReason?: string;
  /** The display name of the Automation that owns this chat. */
  automationLabel?: string;
  sessionProjectMismatchLabel?: string | null;
  agentIdentity: { name: string; slug: string; icon?: string } | null;
  projectScope?: { name: string; onClear: () => void };
  /** Chats that are working, the one on screen included. */
  activeCount: number;
  /**
   * The chat on screen is one of `activeCount`. The Back mark speaks for the
   * chats behind it, so it leaves that one out.
   */
  activeChatWorking?: boolean;
  unreadCount: number;
  inboxTriggerRef: RefObject<HTMLButtonElement | null>;
  onToggleInbox: () => void;
  onToggleSidebar: (trigger: HTMLElement) => void;
  onDragPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
  dockToggle: ChatDockMobileDockToggle | null;
  extentToggle?: ChatDockMobileExtentToggle | null;
  onNewChat: () => void;
  overflow: ChatDockMobileOverflowActions;
  notice?: ReactNode;
}

/**
 * Project and conversation context stay directly operable; secondary actions
 * use the sheet. Which of New chat, the size control and the sheet's trigger
 * the bar draws is `dockChromeActions`' answer, in that order.
 */
export function ChatDockMobileHeader({
  notice,
  inboxActive = false,
  inboxToolsHostRef,
  hasConversation = true,
  draftOpen = false,
  isCollapsedDragPreview = false,
  showDrawerToggle,
  showConnection,
  sessionTitle,
  reportedStart,
  identityLine,
  stationName,
  taskStation,
  sentFromApp,
  automationHeldReason,
  automationLabel,
  sessionProjectMismatchLabel,
  agentIdentity,
  projectScope,
  activeCount,
  activeChatWorking = false,
  unreadCount,
  inboxTriggerRef,
  onToggleInbox,
  onToggleSidebar,
  onDragPointerDown,
  onDragClickCapture,
  dockToggle,
  extentToggle = null,
  onNewChat,
  overflow,
}: ChatDockMobileHeaderProps) {
  const locale = useLocale();
  const motion = useMobileDockHeaderMotion(
    dockToggle?.state === 'collapsed'
      ? isCollapsedDragPreview
        ? 'preview'
        : 'collapsed'
      : extentToggle?.maximized
        ? 'full'
        : 'open',
  );
  const currentChild = useCurrentChildChat();
  const trail = useChildChatTrail();
  const childTrail = !inboxActive && trail;
  const hostLeading = useContext(MobileDockHeaderLeadingContext);
  const [isOverflowOpen, setIsOverflowOpen] = useState(false);
  const chatActionsTriggerRef = useRef<HTMLButtonElement>(null);
  const chatsStatusId = useId();
  const collapsed = dockToggle?.state === 'collapsed';
  const showExpandControl = collapsed && !isCollapsedDragPreview;
  const collapsedInbox =
    collapsed && (inboxActive || !(hasConversation || childTrail));
  const resumeChat = collapsed && !collapsedInbox;
  const resumeTask = resumeChat && !childTrail && taskStation;
  const Identity = resumeChat && !childTrail ? 'button' : 'div';
  const actions = dockChromeActions({
    dock: collapsed ? 'collapsed' : 'open',
    showing: inboxActive
      ? 'inbox'
      : draftOpen
        ? 'start'
        : hasConversation || childTrail
          ? 'chat'
          : 'none',
    maximized: Boolean(extentToggle?.maximized),
    canMaximize: Boolean(extentToggle),
    phone: true,
    // Both sheets this bar opens list a row with or without a chat: Chat
    // settings (`ChatDockMobileOverflowSheet`), Chats for a subagent.
    menuHasRows: true,
  });
  // Drawn in `actions.order`, which is also their order in the document.
  const controls = {
    menu: (
      <button
        key="menu"
        ref={chatActionsTriggerRef}
        type="button"
        className="app-toolbar__icon-btn chat-dock__mobile-header-icon chat-dock__mobile-overflow-trigger"
        aria-haspopup="dialog"
        aria-expanded={isOverflowOpen}
        aria-label={chatActionsSurface.label}
        data-no-dock-drag=""
        onClick={() => setIsOverflowOpen((open) => !open)}
      >
        <span aria-hidden="true">⋯</span>
      </button>
    ),
    newChat: (
      <button
        {...locale.textProps}
        key="newChat"
        type="button"
        className="app-toolbar__icon-btn new-chat-action new-chat-action--icon chat-dock__mobile-header-icon chat-dock__mobile-new"
        aria-label={locale.ui('New chat')}
        title={locale.ui('New chat')}
        data-no-dock-drag=""
        onClick={onNewChat}
      >
        <NewChatGlyph />
      </button>
    ),
    size: actions.size && extentToggle && (
      <button
        key="size"
        type="button"
        className="app-toolbar__icon-btn chat-dock__mobile-header-icon chat-dock__mobile-extent"
        aria-label={dockSizeLabel(actions.size)}
        title={dockSizeLabel(actions.size)}
        data-no-dock-drag=""
        onClick={() => {
          motion.capture();
          extentToggle.onToggle();
        }}
      >
        {actions.size === 'restore' ? <RestoreGlyph /> : <ExpandGlyph />}
      </button>
    ),
  };
  // What the chats behind this one are doing, said on the way back to them:
  // the Back to Chats button's description, and the mark it wears.
  const behind = chatsBehind(activeCount, activeChatWorking, unreadCount);
  const header = (
    <div
      className={`chat-dock__header chat-dock__mobile-header${childTrail ? ' chat-dock__mobile-header--child' : ''}`}
      // A collapsed bar that names the Chats list centres the name, whether
      // or not a chat is open behind the list.
      data-center-chats={
        (collapsedInbox && !isCollapsedDragPreview) || undefined
      }
      onPointerDown={(event) => {
        if (collapsedInbox) motion.capture();
        onDragPointerDown(event);
      }}
      onClickCapture={onDragClickCapture}
      ref={motion.headerRef}
      data-dock-drag-surface=""
      data-testid="chat-dock-mobile-header"
    >
      <div className="chat-dock__mobile-leading">
        {!childTrail && hostLeading}
        {showDrawerToggle ? (
          <button
            {...locale.textProps}
            type="button"
            className="app-toolbar__icon-btn chat-dock__mobile-header-icon"
            aria-label={locale.ui('Toggle menu')}
            aria-controls="mobile-navigation"
            data-no-dock-drag=""
            onClick={(event) => onToggleSidebar(event.currentTarget)}
          >
            <MenuGlyph />
          </button>
        ) : !inboxActive &&
          hasConversation &&
          !childTrail &&
          (!collapsed || extentToggle) ? (
          <Button
            {...locale.textProps}
            ref={inboxTriggerRef}
            variant="ghost"
            className="app-toolbar__icon-btn chat-dock__mobile-header-icon chats-back"
            aria-label={locale.ui('Chats')}
            aria-describedby={behind.label ? chatsStatusId : undefined}
            title={
              behind.label ? `Back to chats, ${behind.label}` : 'Back to chats'
            }
            data-no-dock-drag=""
            onClick={onToggleInbox}
          >
            <ChatsBackMark
              working={behind.working}
              unread={unreadCount}
              status={behind.label}
              statusId={chatsStatusId}
            />
          </Button>
        ) : dockToggle &&
          !(showExpandControl && extentToggle) &&
          !childTrail ? (
          <button
            type="button"
            className="app-toolbar__icon-btn chat-dock__mobile-header-icon"
            aria-label={showExpandControl ? 'Expand chat' : 'Collapse chat'}
            data-no-dock-drag=""
            onClick={
              showExpandControl ? dockToggle.onExpand : dockToggle.onCollapse
            }
          >
            <ArrowDownGlyph />
          </button>
        ) : null}
      </div>

      <Identity
        className="chat-dock__mobile-identity"
        data-dock-drag-passthrough=""
        {...(Identity === 'button'
          ? {
              type: 'button' as const,
              onClick: dockToggle?.onExpand,
              'aria-label': resumeTask
                ? `Open read-only task on ${resumeTask}: ${sessionTitle}`
                : `Open chat: ${sessionTitle}`,
            }
          : {})}
        onClickCapture={
          resumeChat && childTrail ? dockToggle?.onExpand : undefined
        }
      >
        <span className="chat-dock__mobile-identity-lines">
          <span
            className="chat-dock__mobile-title chat-dock__mobile-title-text"
            title={inboxActive ? undefined : sessionTitle}
          >
            {collapsedInbox ? (
              <button
                {...locale.textProps}
                type="button"
                className="chat-dock__open-inbox-label"
                ref={inboxTriggerRef}
                onClick={() => {
                  motion.capture();
                  onToggleInbox();
                }}
              >
                {locale.ui('Chats')}
              </button>
            ) : inboxActive ? (
              'Chats'
            ) : (
              (childTrail ?? sessionTitle)
            )}
          </span>
          {!inboxActive && agentIdentity && ' '}
          {childTrail && currentChild && (
            <span className="chat-dock__mobile-child-origin">
              Subagent of {sessionTitle}
            </span>
          )}
          {resumeTask && (
            <span className="chat-dock__mobile-eyebrow">
              <StationRunLabel readOnlyTask label={resumeTask} />
            </span>
          )}
          {!resumeTask &&
            !collapsedInbox &&
            !(childTrail && currentChild) &&
            !inboxActive &&
            (agentIdentity || stationName) && (
              <span className="chat-dock__mobile-eyebrow">
                {stationName && <StationRunLabel label={stationName} />}
                {stationName && agentIdentity && ' · '}
                {!childTrail && reportedStart}
                {automationLabel && (
                  <span title={`Automation: ${automationLabel}`}>
                    {'Automation'}
                    <span className="sr-only">: {automationLabel}</span>
                    {agentIdentity && ' · '}
                  </span>
                )}
                {agentIdentity && (identityLine || agentIdentity.name)}
                {sessionProjectMismatchLabel &&
                  ` · ${sessionProjectMismatchLabel}`}
                {sentFromApp && ` · Sent from ${sentFromApp}`}
                {automationHeldReason && (
                  <span title={automationHeldReason}>
                    {' · Automation chat'}
                    <span className="sr-only">{automationHeldReason}</span>
                  </span>
                )}
              </span>
            )}
        </span>
      </Identity>
      <div className="chat-dock__mobile-actions">
        {inboxActive && !collapsed && (
          <div
            className="chat-dock__mobile-inbox-tools"
            ref={inboxToolsHostRef}
          />
        )}
        {actions.order.map((control) => controls[control])}
      </div>
      {isOverflowOpen && currentChild && !inboxActive ? (
        <LazyBoundary
          key={JSON.stringify([
            currentChild.connection.requestScope?.authorityKey,
            currentChild.threadId,
            currentChild.childId,
          ])}
          load={loadChildActions}
          pending={
            <MobileSheetPending
              label={locale.ui('Chat actions')}
              onClose={() => setIsOverflowOpen(false)}
              returnFocusTarget={chatActionsTriggerRef.current}
            />
          }
          componentProps={{
            entry: currentChild,
            trigger: chatActionsTriggerRef.current,
            fullscreen: !!extentToggle?.maximized,
            onInbox: onToggleInbox,
            onClose: () => setIsOverflowOpen(false),
          }}
        />
      ) : (
        isOverflowOpen && (
          <LazyBoundary
            load={loadChatDockMobileOverflowSheet}
            surface={chatActionsSurface}
            pending={
              <MobileSheetPending
                label={chatActionsSurface.label}
                onClose={() => setIsOverflowOpen(false)}
                returnFocusTarget={chatActionsTriggerRef.current}
              />
            }
            componentProps={{
              overflow,
              projectScope,
              showConnection,
              returnFocusTarget: chatActionsTriggerRef.current,
              onClose: () => setIsOverflowOpen(false),
            }}
          />
        )
      )}
    </div>
  );
  return (
    <>
      {header}
      {notice}
    </>
  );
}
