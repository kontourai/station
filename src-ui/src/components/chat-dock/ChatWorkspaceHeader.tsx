import type { ConversationOwningAutomation } from '@kontourai/station-contracts/orchestration';
import {
  type ReactNode,
  type RefObject,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { useContextMenuGesture } from '../../hooks/useContextMenuGesture';
import type { DockShellChrome } from '../../hooks/useDockShellChrome';
import { useFoldSplit } from '../../hooks/useFoldSplit';
import { useShortcutDisplay } from '../../hooks/useKeyboardShortcut';
import { useUiLabels } from '../../i18n/UiMessages';
import { reportPanelChat } from '../../regions/panel-marks';
import { usePanelRows } from '../../regions/panel-rows';
import { useRegionChromeSlots } from '../../workspace-panes/RegionChromeSlots';
import {
  ActionOverflowMenu,
  type OverflowAction,
  type OverflowMenuHandle,
} from '../ActionOverflowMenu';
import {
  ArrowDownGlyph,
  ArrowLeftGlyph,
  CodeGlyph,
  DiffGlyph,
  ExpandGlyph,
  NewChatGlyph,
  RestoreGlyph,
  SidebarGlyph,
} from '../icons/Glyph';
import { StationRunLabel } from '../StationRunLabel';
import { AutomationOwnerTag } from './AutomationOwnerTag';
import { AutomationChatChip } from './ChatDockActiveIdentity';
import { type ChatScope, ChatScopeLine } from './ChatScopeLine';
import { ChatsBackMark } from './ChatsBackMark';
import { ChatsMark } from './ChatsMark';
import { useChildChatTrail } from './ChildChatNavigationContext';
import { closedChatsLabel } from './ClosedChatsSummary';
import {
  actionsForSurface,
  buildChatActions,
  type ChatActionsInput,
  type ChatWorkspaceAction,
} from './chatHeaderActions';
import { chatMenuGlyph, chatMenuRows } from './chatMenuRows';
import {
  type DockChromeShowing,
  dockChromeActions,
  dockSizeLabel,
} from './dockChromeActions';
import { chatsBehind, chatsMark, inboxToggleLabel } from './inbox-toggle-label';
import { MobileDockHeaderLeadingContext } from './MobileDockHeaderLeading';
import { SideChatBackLink, type SideChatParentLink } from './SideChatBackLink';
import {
  type ChatCommandIdentity,
  usePublishThisChatCommands,
} from './thisChatCommands';
import './ChatWorkspaceHeader.css';

interface ChatWorkspaceHeaderProps {
  chrome: DockShellChrome;
  title: string;
  /** Nothing is in it yet, so beside the list its name says nothing. */
  untitled?: boolean;
  meta?: string;
  scope?: ChatScope;
  stationName?: string;
  showMeta?: boolean;
  flowStatus?: ReactNode;
  parentChat?: SideChatParentLink;
  /** #5869: an automation chat; shows the "Automation chat" chip. */
  automationHeld?: boolean;
  /** The Automation that owns this chat; tagged beside its title. */
  automation?: ConversationOwningAutomation;
  isMobile: boolean;
  fullscreen: boolean;
  paletteAnchor: RefObject<HTMLDivElement | null>;
  inbox?: {
    column: boolean;
    open: boolean;
    needsYou: number;
    /** Chats that are working, the one on screen included. */
    working: number;
    /**
     * The chat on screen is one of `working`. The button speaks for the chats
     * behind it, so it leaves that one out.
     */
    workingHere?: boolean;
    /** Chats behind the one on screen that need the person. */
    othersNeedYou?: number;
    unread: number;
    trigger: RefObject<HTMLButtonElement | null>;
    onToggle: () => void;
  };
  details?: {
    open: boolean;
    inline?: boolean;
    trigger: RefObject<HTMLButtonElement | null>;
    onOpen: (trigger: HTMLElement) => void;
  };
  changes?: { count: number; open: boolean; onOpen: () => void };
  /** A computer's bar only: a phone reaches it from the menu's View group. */
  codingLayout?: { label: string; onSelect: () => void };
  /** What the pane holds, for `dockChromeActions`. A chat when absent. */
  showing?: Exclude<DockChromeShowing, 'inbox'>;
  /** The Chats list beside this pane (the Chats page) has New chat. */
  inboxBeside?: boolean;
  onNewChat?: () => void;
  chatActions?: ChatActionsInput;
  actions: readonly ChatWorkspaceAction[];
  paletteOnly?: readonly ChatWorkspaceAction[];
  commandIdentity?: ChatCommandIdentity;
  notice?: ReactNode;
  /** This chat waits for the person; its tab says so in a panel's row. */
  needsYou?: boolean;
}

function useChatHeaderModel(props: ChatWorkspaceHeaderProps) {
  const { chrome, isMobile, fullscreen, changes, details, chatActions } = props;
  // Keep menu construction with the lazy header so Home can load the dock without it.
  const actions = chatActions
    ? [
        ...actionsForSurface(
          buildChatActions(chatActions),
          isMobile ? 'phone' : 'desktop',
        ),
        ...props.actions,
      ]
    : props.actions;
  const slots = useRegionChromeSlots();
  const panelRows = usePanelRows();
  const detailsShortcut = useShortcutDisplay('dock.details');
  const header = useRef<HTMLDivElement>(null);
  useFoldSplit(props.paletteAnchor);
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY);
  const absorb =
    !fullscreen && !isMobile && slots?.leading
      ? slots.regionMenu?.absorb
      : undefined;
  useLayoutEffect(() => absorb?.(), [absorb]);
  useLayoutEffect(() => {
    if (slots && !slots.leading && !fullscreen && !isMobile) return;
    // In a panel's row this toolbar is only as wide as its own buttons, so the
    // row is what says how much room there is.
    const element =
      (slots?.panel && header.current?.closest('.panel-header')) ||
      header.current;
    if (!element) return;
    const measure = () => {
      const { paddingLeft, paddingRight } = getComputedStyle(element);
      const width =
        element.clientWidth -
        parseFloat(paddingLeft) -
        parseFloat(paddingRight);
      if (width > 0) setWidth(width);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [slots, fullscreen, isMobile]);

  const docked = !fullscreen && !isMobile;
  const panel = docked ? slots?.panel : undefined;
  // A full-screen placement (a layout's centre, the Chats page) is not a
  // dock: there is nothing to size, on a phone as on a computer. In a panel
  // the panel's own row has the size control.
  const canMaximize = !panel && !fullscreen && chrome.canMaximize;
  const compactChanges = !isMobile && width <= 560;
  const changeLabel = changes
    ? `${changes.count} ${changes.count === 1 ? 'file' : 'files'}`
    : undefined;
  // A phone's bar holds Back, the title and three controls at most, so the
  // changes count is always a row of its menu.
  const changesFolded = isMobile || width <= 330;
  const folded: OverflowAction[] = [];
  if (changes && changesFolded)
    folded.push({
      key: 'folded-changes',
      label: 'Changes',
      hint: changeLabel,
      glyph: <DiffGlyph />,
      checked: changes.open,
      onSelect: changes.onOpen,
    });
  // One table (`chatMenuRows`) groups and orders the rows for both surfaces:
  // the menu lists each group under its name, the phone's sheet folds it.
  const listed: (OverflowAction & { group?: string })[] = [
    ...(details
      ? [
          {
            key: 'details',
            label: 'Details',
            haspopup: details.inline ? undefined : ('dialog' as const),
            expanded: details.open,
            shortcut: detailsShortcut || undefined,
            onSelect: details.onOpen,
          },
        ]
      : []),
    ...folded,
    ...actions.map((action) =>
      action.group === 'show' ? { ...action, toggle: true } : action,
    ),
    ...(panel
      ? panelRows
      : (slots?.regionMenu?.actions.filter(({ key }) =>
          key.startsWith('add-'),
        ) ?? [])
    ).map((action) => ({
      ...action,
      group: 'dock',
      glyph: panel ? undefined : <NewChatGlyph />,
    })),
  ];
  // A panel's row holds what is open and its own controls; these two leave
  // this chat, so they are the menu's there.
  if (panel) {
    if (props.codingLayout)
      listed.push({
        key: 'open-in-coding',
        group: 'show',
        ...props.codingLayout,
      });
    if (props.onNewChat && !listed.some(({ key }) => key === 'new-chat'))
      listed.push({
        key: 'new-chat',
        label: 'New chat',
        onSelect: props.onNewChat,
      });
  }
  const rows = chatMenuRows(
    listed.map((row) => {
      const Glyph = chatMenuGlyph(row.key);
      return Glyph && !row.glyph ? { ...row, glyph: <Glyph /> } : row;
    }),
    isMobile,
  );
  return {
    header,
    slots,
    panel,
    docked,
    showMaximize: canMaximize,
    compactChanges,
    changeLabel,
    changesFolded,
    rows,
  };
}

export function ChatWorkspaceHeader(props: ChatWorkspaceHeaderProps) {
  const coarse = useCoarsePointer();
  const text = useUiLabels();
  const { isMobile, chrome, inbox } = props;
  // A phone host's own leading control (the Coding view's tool picker), as
  // the dock's mobile header draws it: the same place on every chat screen.
  const hostLeading = useContext(MobileDockHeaderLeadingContext);
  // A subagent on screen covers this chat. The bar names it as the parent's
  // child, with the way back, and drops the parent's own status and changes:
  // they describe the chat underneath, not the one being read. A phone swaps
  // to the dock's mobile header for the child, so this is the wider bar's.
  const trail = useChildChatTrail();
  const childTrail = isMobile ? null : trail;
  const compactInboxOpen = Boolean(inbox && !inbox.column && inbox.open);
  const changes = childTrail || compactInboxOpen ? undefined : props.changes;
  const details = childTrail || compactInboxOpen ? undefined : props.details;
  const model = useChatHeaderModel({
    ...props,
    changes,
    details,
    codingLayout: childTrail ? undefined : props.codingLayout,
  });
  usePublishThisChatCommands(
    details && !childTrail && !compactInboxOpen
      ? props.commandIdentity
      : undefined,
    model.rows,
    props.paletteOnly,
  );
  const listWorking = Math.max(
    0,
    (inbox?.working ?? 0) - (inbox?.workingHere ? 1 : 0),
  );
  const inboxLabel =
    inbox &&
    (compactInboxOpen
      ? text('Back to chat')
      : isMobile
        ? text('Back to chats')
        : inboxToggleLabel(
            inbox.open,
            inbox.needsYou,
            listWorking,
            inbox.unread,
          ));
  // A phone's Back to Chats says what the chats behind it are doing as its
  // description and one mark; the wider bar's toggle names them.
  const chatsStatusId = useId();
  // A hidden panel's row: its tabs, how many chats work, and New chat.
  const folded = model.panel !== undefined && !chrome.isDockOpen;
  const othersNeedYou = folded && (inbox?.needsYou ?? 0) > 0;
  // The tab is plain Chat until there is a chat, or a list, to name.
  const named = compactInboxOpen
    ? !folded
    : !childTrail && (props.showing ?? 'chat') === 'chat';
  const title = compactInboxOpen ? text('Chats') : props.title;
  const tabTitle = named ? title : null;
  const behind =
    isMobile && inbox
      ? chatsBehind({
          needsYou: inbox.othersNeedYou ?? 0,
          working: inbox.working,
          frontWorking: Boolean(inbox.workingHere),
          unread: inbox.unread,
        })
      : undefined;
  // “Chats” stands in the bar while the dock's list is open beside the chat.
  const besideList = !isMobile && Boolean(inbox?.column && inbox.open);
  const namesNothing = besideList && Boolean(props.untitled) && !childTrail;
  const more = useRef<OverflowMenuHandle>(null);
  const titleGesture = useContextMenuGesture({
    enabled: !isMobile && !compactInboxOpen,
    touchHold: false,
    onOpen: (_, point) => more.current?.open(point) ?? false,
  });
  // Which of New chat, the size control and the menu, and in what order.
  const bar = dockChromeActions({
    dock: props.fullscreen || chrome.isDockOpen ? 'open' : 'collapsed',
    showing: compactInboxOpen ? 'inbox' : (props.showing ?? 'chat'),
    maximized: chrome.isDockMaximized,
    canMaximize: model.showMaximize,
    phone: isMobile,
    menuHasRows: model.rows.length > 0,
    inboxBeside: props.inboxBeside || Boolean(inbox?.column && inbox.open),
  });
  const foldedMark = folded && inbox ? chatsMark(inbox) : undefined;
  const foldedLabel =
    foldedMark && inbox ? closedChatsLabel(inbox, text) : undefined;
  const menu = bar.order.includes('menu') && !folded;
  const region = model.panel ? chrome.effectiveDockSlotPlacement : null;
  const needsYou = othersNeedYou || Boolean(props.needsYou);
  // The button says how many work where the hidden panel has no bar.
  const working = folded ? (inbox?.working ?? 0) : 0;
  // For its tab, and for its panel's button. Covered by another tab it can no
  // longer speak, so it takes its words along.
  useLayoutEffect(() => {
    if (region)
      reportPanelChat({ region, title: tabTitle, menu, needsYou, working });
  }, [menu, needsYou, region, tabTitle, working]);
  useLayoutEffect(
    () => (region ? () => reportPanelChat(null) : undefined),
    [region],
  );
  // Drawn in `bar.order`, which is also their order in the document.
  const controls = {
    menu: (
      <ActionOverflowMenu
        key="menu"
        handleRef={more}
        label="More"
        actions={model.rows}
        presentation={isMobile ? 'sheet' : 'menu'}
        sheetTitle={title}
        showIndicators
        triggerRef={details?.trigger}
        triggerClassName="chat-workspace-header__more"
      />
    ),
    newChat: props.onNewChat && (!model.panel || folded) && (
      <button
        key="newChat"
        type="button"
        className="chat-workspace-header__new"
        aria-label="New chat"
        title="New chat"
        data-no-dock-drag=""
        onClick={props.onNewChat}
      >
        <NewChatGlyph />
      </button>
    ),
    size: bar.size && (
      <button
        key="size"
        type="button"
        className="chat-workspace-header__maximize"
        aria-label={dockSizeLabel(bar.size)}
        title={dockSizeLabel(bar.size)}
        onClick={chrome.toggleDockMaximize}
      >
        {bar.size === 'restore' ? <RestoreGlyph /> : <ExpandGlyph />}
      </button>
    ),
  };
  const phoneSays = behind?.label;
  const chatsToggle = inbox && (
    <button
      ref={inbox.trigger}
      type="button"
      className={`chat-workspace-header__chats chat-dock__inbox-toggle${isMobile ? ' chats-back' : ''}${inbox.column && inbox.open ? ' chat-list-heading' : ''}`}
      aria-label={inboxLabel}
      aria-describedby={phoneSays ? chatsStatusId : undefined}
      title={phoneSays ? `${inboxLabel}, ${phoneSays}` : inboxLabel}
      aria-expanded={inbox.open}
      data-reveal-chat=""
      data-working-chat-origin=""
      onClick={inbox.onToggle}
    >
      {isMobile ? (
        <ChatsBackMark
          mark={behind?.mark}
          status={phoneSays}
          statusId={chatsStatusId}
        />
      ) : (
        <>
          {compactInboxOpen ? <ArrowLeftGlyph /> : <SidebarGlyph />}
          {inbox.column && inbox.open && text('Chats')}
          {!inbox.open && (
            <ChatsMark mark={chatsMark({ ...inbox, working: listWorking })} />
          )}
        </>
      )}
    </button>
  );
  const scope =
    compactInboxOpen || childTrail || folded ? undefined : props.scope;
  const meta = (scope || isMobile || props.showMeta) && props.meta;
  const context =
    !compactInboxOpen && (props.stationName || meta) ? (
      <small>
        {props.stationName && <StationRunLabel label={props.stationName} />}
        {props.stationName && meta && ' · '}
        {meta}
      </small>
    ) : null;
  const header = (
    <div
      ref={model.header}
      className="chat-workspace-header"
      data-mobile={isMobile || undefined}
      data-touch={isMobile || coarse || undefined}
      data-panel={model.panel ? '' : undefined}
      data-surface="chat-header"
      data-testid={isMobile ? 'chat-dock-mobile-header' : undefined}
      onPointerDown={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (
          !isMobile &&
          (props.fullscreen ||
            (event.target instanceof Element &&
              event.target.closest('button, a, [data-no-dock-drag]')))
        )
          return;
        chrome.onHeaderDragPointerDown(event);
      }}
      onClickCapture={chrome.onHeaderDragClickCapture}
      data-dock-drag-surface=""
    >
      {isMobile && !compactInboxOpen && hostLeading}
      {/* The Chats page always has its list, so there its name is no button. */}
      {props.inboxBeside && !inbox && (
        <span className="chat-list-heading">Chats</span>
      )}
      {!model.panel && chatsToggle}
      {folded && inbox && (
        <span
          className="working-mark"
          {...(foldedLabel
            ? { role: 'img', 'aria-label': foldedLabel, title: foldedLabel }
            : { 'aria-hidden': true })}
        >
          <ChatsMark mark={foldedMark} />
        </span>
      )}
      {props.parentChat && !compactInboxOpen && (
        <div className="chat-workspace-header__leading">
          <SideChatBackLink parent={props.parentChat} />
        </div>
      )}
      <div
        className="chat-workspace-header__title-zone"
        data-beside-list={(besideList && !namesNothing) || undefined}
        ref={props.paletteAnchor}
      >
        {childTrail && !compactInboxOpen ? (
          <div className="chat-workspace-header__child">{childTrail}</div>
        ) : model.panel || namesNothing ? (
          <>
            {model.panel && !folded && !compactInboxOpen && props.flowStatus}
            {scope && <ChatScopeLine scope={scope} />}
          </>
        ) : (
          <div className="chat-workspace-header__title">
            <span title={title} {...titleGesture}>
              {title}
            </span>
            {!compactInboxOpen && props.flowStatus}
            {scope ? (
              <ChatScopeLine scope={scope}>{context}</ChatScopeLine>
            ) : (
              context
            )}
          </div>
        )}
        {props.automation && !childTrail && !compactInboxOpen && (
          <AutomationOwnerTag automation={props.automation} link />
        )}
        {props.automationHeld && <AutomationChatChip />}
      </div>
      <div className="chat-workspace-header__actions">
        {props.codingLayout &&
          !model.panel &&
          !isMobile &&
          !compactInboxOpen &&
          !childTrail && (
            <button
              type="button"
              className="chat-workspace-header__coding"
              aria-label={props.codingLayout.label}
              title={props.codingLayout.label}
              data-no-dock-drag=""
              onClick={props.codingLayout.onSelect}
            >
              <CodeGlyph />
            </button>
          )}
        {changes && !folded && !model.changesFolded && (
          <button
            type="button"
            className="chat-workspace-header__changes"
            aria-label={`Changes: ${model.changeLabel}`}
            title={`View ${model.changeLabel} changed in this chat`}
            aria-pressed={changes.open}
            onClick={changes.onOpen}
          >
            <DiffGlyph />
            <span>
              {model.compactChanges ? changes.count : model.changeLabel}
            </span>
          </button>
        )}
        {bar.order.map((control) =>
          folded && control === 'menu' ? null : controls[control],
        )}
        {model.docked && !model.panel && (
          <button
            type="button"
            className="chat-workspace-header__dock-toggle"
            aria-label={chrome.isDockOpen ? 'Hide chat' : 'Show chat'}
            aria-expanded={chrome.isDockOpen}
            title={chrome.isDockOpen ? 'Hide chat' : 'Show chat'}
            // The chevron points the way the dock will move: toward its edge
            // while open, back out of it while collapsed. The button carries
            // the state, since a glyph renders no attributes of its own.
            data-placement={chrome.effectiveDockSlotPlacement}
            data-collapsed={chrome.isDockOpen ? undefined : ''}
            onClick={() => chrome.setRegionOpen(!chrome.isDockOpen)}
          >
            <ArrowDownGlyph />
          </button>
        )}
      </div>
    </div>
  );
  // The row belongs to the panel; the chat fills the places it has there.
  const inRow = (place: HTMLElement | null | undefined, content: ReactNode) =>
    place && createPortal(content, place);
  const inlineHeader =
    model.docked && model.slots ? inRow(model.slots.leading, header) : header;
  return (
    <>
      {inlineHeader}
      {model.panel && !folded && inRow(model.slots?.start, chatsToggle)}
      {props.notice}
    </>
  );
}
