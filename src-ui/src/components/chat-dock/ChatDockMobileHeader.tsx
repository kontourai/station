import type {
  MouseEvent as ReactMouseEvent,
  ReactNode,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from 'react';
import { useContext, useId, useRef, useState } from 'react';
import { Button } from '../Button';
import {
  ArrowDownGlyph,
  ArrowLeftGlyph,
  ExpandGlyph,
  MenuGlyph,
  NewChatGlyph,
  RestoreGlyph,
} from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import {
  useChildChatTrail,
  useCurrentChildChat,
} from './ChildChatNavigationContext';
import '../NewChatAction.css';
import './ChatDockHeader.css';
import type { ContextPercentageSource } from '../conversation-stats/ContextPercentage';
import type { DockMoreAction } from './ChatDockHeaderMoreMenu';
import { MobileDockHeaderLeadingContext } from './MobileDockHeaderLeading';
import { MobileSheetPending } from './MobileSheetPending';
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

/**
 * What the phone's Actions sheet shows: the rows of the one list every chat
 * surface shares (`buildChatActions`, already limited to the phone's rows),
 * plus the live context meter, which needs a hook of its own to read.
 */
export interface ChatDockMobileOverflowActions {
  actions: readonly DockMoreAction[];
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
  isCollapsedDragPreview?: boolean;
  showDrawerToggle: boolean;
  showConnection: boolean;
  sessionTitle: string;
  reportedStart?: ReactNode;
  routeLabel?: string;
  stationName?: string;
  sessionProjectMismatchLabel?: string | null;
  /** The chat's model, state and changed files, as one line under the title. */
  metaLine?: string;
  agentIdentity: { name: string; slug: string; icon?: string } | null;
  activeCount: number;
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
}

/** Project and conversation context stay directly operable; secondary actions use the sheet. */
export function ChatDockMobileHeader({
  inboxActive = false,
  inboxToolsHostRef,
  hasConversation = true,
  isCollapsedDragPreview = false,
  showDrawerToggle,
  showConnection,
  sessionTitle,
  reportedStart,
  routeLabel,
  stationName,
  sessionProjectMismatchLabel,
  metaLine,
  agentIdentity,
  activeCount,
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
  const activityDescriptionId = useId();
  const collapsed = dockToggle?.state === 'collapsed';
  const showExpandControl = collapsed && !isCollapsedDragPreview;
  const collapsedInbox =
    collapsed && (inboxActive || !(hasConversation || childTrail));
  const resumeChat = collapsed && !collapsedInbox;
  const Identity = resumeChat && !childTrail ? 'button' : 'div';
  // The dot on ⋯ used to be decoration only: an unexplained orange mark on
  // the chat-actions button. It means chats (this one included) are working
  // or have unread replies — the sheet's Chats row is where they are — so it
  // says so, as the button's description rather than its name.
  const activitySummary = [
    activeCount > 0
      ? `${activeCount} ${activeCount === 1 ? 'chat' : 'chats'} working`
      : null,
    unreadCount > 0 ? `${unreadCount} unread` : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <div
      className={`chat-dock__header chat-dock__mobile-header${childTrail ? ' chat-dock__mobile-header--child' : ''}`}
      data-center-chats={
        (collapsedInbox && !hasConversation && !isCollapsedDragPreview) ||
        undefined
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
            type="button"
            className="app-toolbar__icon-btn chat-dock__mobile-header-icon"
            aria-label="Toggle menu"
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
            ref={inboxTriggerRef}
            variant="ghost"
            className="app-toolbar__icon-btn chat-dock__mobile-header-icon"
            aria-label="Chats"
            title="Back to Chats"
            data-no-dock-drag=""
            onClick={onToggleInbox}
          >
            <ArrowLeftGlyph />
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
              'aria-label': `Open chat: ${sessionTitle}`,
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
                type="button"
                className="chat-dock__open-inbox-label"
                ref={inboxTriggerRef}
                onClick={() => {
                  motion.capture();
                  onToggleInbox();
                }}
              >
                Chats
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
          {!collapsedInbox &&
            !(childTrail && currentChild) &&
            !inboxActive &&
            (agentIdentity || stationName) && (
              <span className="chat-dock__mobile-eyebrow">
                {!childTrail && reportedStart}
                {stationName && `Via ${stationName}`}
                {stationName && agentIdentity && ' · '}
                {agentIdentity?.name}
                {!stationName &&
                  routeLabel &&
                  !agentIdentity?.name.includes(routeLabel) &&
                  ` · ${routeLabel}`}
                {sessionProjectMismatchLabel &&
                  ` · ${sessionProjectMismatchLabel}`}
                {metaLine && (
                  <span
                    className="chat-dock__mobile-meta"
                    data-testid="chat-dock-mobile-meta"
                  >
                    {agentIdentity || stationName ? ' · ' : ''}
                    {metaLine}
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
        {extentToggle && (
          <button
            type="button"
            className="app-toolbar__icon-btn chat-dock__mobile-header-icon chat-dock__mobile-extent"
            aria-label={
              extentToggle.maximized ? 'Restore chat size' : 'Full screen chat'
            }
            title={
              extentToggle.maximized ? 'Restore chat size' : 'Full screen chat'
            }
            data-no-dock-drag=""
            onClick={() => {
              motion.capture();
              extentToggle.onToggle();
            }}
          >
            {extentToggle.maximized ? <RestoreGlyph /> : <ExpandGlyph />}
          </button>
        )}
        {collapsedInbox && (
          <button
            type="button"
            className="app-toolbar__icon-btn new-chat-action new-chat-action--icon chat-dock__mobile-header-icon chat-dock__mobile-new"
            aria-label="New chat"
            title="New chat"
            data-no-dock-drag=""
            onClick={onNewChat}
          >
            <NewChatGlyph />
          </button>
        )}
        {!inboxActive &&
          !collapsedInbox &&
          (hasConversation || childTrail || showConnection ? (
            <button
              ref={chatActionsTriggerRef}
              type="button"
              className="app-toolbar__icon-btn chat-dock__mobile-header-icon chat-dock__mobile-overflow-trigger"
              aria-haspopup="dialog"
              aria-expanded={isOverflowOpen}
              aria-label={chatActionsSurface.label}
              aria-describedby={
                activitySummary ? activityDescriptionId : undefined
              }
              title={
                activitySummary
                  ? `Chat actions — ${activitySummary}`
                  : undefined
              }
              data-no-dock-drag=""
              onClick={() => {
                if (collapsed) dockToggle.onExpand();
                setIsOverflowOpen((open) => !open);
              }}
            >
              <span aria-hidden="true">⋯</span>
              {activitySummary && (
                <>
                  <span
                    className="chat-dock__mobile-activity-dot"
                    aria-hidden="true"
                  />
                  <span id={activityDescriptionId} className="sr-only">
                    {activitySummary}
                  </span>
                </>
              )}
            </button>
          ) : null)}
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
              label="Chat actions"
              onClose={() => setIsOverflowOpen(false)}
              returnFocusTarget={chatActionsTriggerRef.current}
            />
          }
          componentProps={{
            entry: currentChild,
            trigger: chatActionsTriggerRef.current,
            fullscreen: !!extentToggle?.maximized,
            onNewChat,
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
              showConnection,
              returnFocusTarget: chatActionsTriggerRef.current,
              onClose: () => setIsOverflowOpen(false),
            }}
          />
        )
      )}
    </div>
  );
}
