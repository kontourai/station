import type { ConversationOwningAutomation } from '@kontourai/station-contracts/orchestration';
import {
  type ReactNode,
  type RefObject,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { FlowRunBinding } from '../../contexts/active-chats-state';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import type { DockShellChrome } from '../../hooks/useDockShellChrome';
import { useFoldSplit } from '../../hooks/useFoldSplit';
import { useShortcutDisplay } from '../../hooks/useKeyboardShortcut';
import { useRegionChromeSlots } from '../../workspace-panes/RegionChromeSlots';
import { ActionOverflowMenu, type OverflowAction } from '../ActionOverflowMenu';
import { FlowGatedChip } from '../flow/FlowGatedChip';
import {
  AgentGlyph,
  ArrowDownGlyph,
  ArrowLeftGlyph,
  BoardGlyph,
  BrainGlyph,
  BranchGlyph,
  CheckGlyph,
  CloseGlyph,
  CodeGlyph,
  DiffGlyph,
  DocumentGlyph,
  EditGlyph,
  ExpandGlyph,
  InboxGlyph,
  InfoGlyph,
  NewChatGlyph,
  RefreshGlyph,
  RestoreGlyph,
  SettingsGlyph,
  SidebarGlyph,
  TargetGlyph,
  TerminalGlyph,
  TimeGlyph,
} from '../icons/Glyph';
import { StationRunLabel } from '../StationRunLabel';
import { AutomationOwnerTag } from './AutomationOwnerTag';
import { AutomationChatChip } from './ChatDockActiveIdentity';
import { useChildChatTrail } from './ChildChatNavigationContext';
import type { ChatWorkspaceAction } from './chatHeaderActions';
import { inboxToggleLabel } from './inbox-toggle-label';
import { MobileDockHeaderLeadingContext } from './MobileDockHeaderLeading';
import { SideChatBackLink, type SideChatParentLink } from './SideChatBackLink';
import './ChatWorkspaceHeader.css';

interface ChatWorkspaceHeaderProps {
  chrome: DockShellChrome;
  title: string;
  meta?: string;
  stationName?: string;
  showMeta?: boolean;
  flowRun?: FlowRunBinding | null;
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
    working: number;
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
  codingLayout?: { label: string; onSelect: () => void };
  actions: readonly ChatWorkspaceAction[];
  notice?: ReactNode;
}

const glyphs: Record<string, typeof InfoGlyph> = {
  'new-chat': NewChatGlyph,
  'open-chats': InboxGlyph,
  'open-in-chats': InboxGlyph,
  'open-in-dock': SidebarGlyph,
  'open-in-coding': CodeGlyph,
  'open-terminal': TerminalGlyph,
  'panel-files': DiffGlyph,
  'browse-turns': TimeGlyph,
  'event-replay': TimeGlyph,
  'turn-into-task': BoardGlyph,
  'panel-context': TargetGlyph,
  'chat-settings': SettingsGlyph,
  rename: EditGlyph,
  fork: BranchGlyph,
  'open-side-chat': BranchGlyph,
  'tool-details': CodeGlyph,
  reasoning: BrainGlyph,
  'private-memory': BrainGlyph,
  'close-chat': CloseGlyph,
  summary: DocumentGlyph,
  'switch-agent': AgentGlyph,
  'fresh-context': RefreshGlyph,
  'mark-done': CheckGlyph,
};

function useChatHeaderModel(props: ChatWorkspaceHeaderProps) {
  const { chrome, isMobile, fullscreen, changes, details, actions } = props;
  const slots = useRegionChromeSlots();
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
    const element = header.current;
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
  const canMaximize = (docked || isMobile) && chrome.canMaximize;
  const compactChanges = !isMobile && width <= 560;
  const MaximizeGlyph = chrome.isDockMaximized ? RestoreGlyph : ExpandGlyph;
  const maximizeLabel = chrome.isDockMaximized ? 'Restore size' : 'Maximize';
  const changeLabel = changes
    ? `${changes.count} ${changes.count === 1 ? 'file' : 'files'}`
    : undefined;
  const changesFolded = width <= (isMobile ? 360 : 330);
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
  const thisChat: OverflowAction[] = details
    ? [
        {
          key: 'details',
          label: 'Details',
          glyph: <InfoGlyph />,
          haspopup: details.inline ? undefined : 'dialog',
          expanded: details.open,
          shortcut: detailsShortcut || undefined,
          onSelect: details.onOpen,
        },
      ]
    : [];
  const show: OverflowAction[] = [];
  const layout: OverflowAction[] = [];
  const settings: OverflowAction[] = [];
  const developer: OverflowAction[] = [];
  const sections = { show, dock: layout, settings, developer };
  for (const action of actions) {
    if (
      [
        'session-context',
        'panel-files',
        'conversation-stats',
        'open-chats',
        'browse-conversations',
        'session-inventory',
        'background-tasks',
        'full-screen',
      ].includes(action.key) ||
      action.group === 'copy' ||
      action.group === 'about'
    )
      continue;
    const Glyph = glyphs[action.key] ?? InfoGlyph;
    const row = { ...action, glyph: <Glyph /> };
    const section =
      action.group && Object.hasOwn(sections, action.group)
        ? sections[action.group as keyof typeof sections]
        : thisChat;
    section.push(action.group === 'show' ? { ...row, toggle: true } : row);
  }
  layout.push(
    ...(
      slots?.regionMenu?.actions.filter((action) =>
        action.key.startsWith('add-'),
      ) ?? []
    ).map((action) => ({ ...action, glyph: <NewChatGlyph /> })),
  );
  const rows = [...folded];
  for (const [heading, group] of [
    ['This chat', thisChat],
    ['Show', show],
    ['Layout', layout],
    [undefined, settings],
    ['Developer', developer],
  ] as const) {
    if (group.length === 0) continue;
    rows.push(
      { ...group[0], heading, separatorBefore: rows.length > 0 },
      ...group.slice(1),
    );
  }
  return {
    header,
    slots,
    docked,
    showMaximize: canMaximize,
    compactChanges,
    MaximizeGlyph,
    maximizeLabel,
    changeLabel,
    changesFolded,
    rows,
  };
}

export function ChatWorkspaceHeader(props: ChatWorkspaceHeaderProps) {
  const coarse = useCoarsePointer();
  const { isMobile, chrome, inbox } = props;
  // A subagent on screen covers this chat. The bar names it as the parent's
  // child, with the way back, and drops the parent's own status and changes:
  // they describe the chat underneath, not the one being read. A phone swaps
  // to the dock's mobile header for the child, so this is the wider bar's.
  const trail = useChildChatTrail();
  const hostLeading = useContext(MobileDockHeaderLeadingContext);
  const childTrail = isMobile ? null : trail;
  const compactInboxOpen = Boolean(inbox && !inbox.column && inbox.open);
  const changes = childTrail || compactInboxOpen ? undefined : props.changes;
  const details = childTrail || compactInboxOpen ? undefined : props.details;
  const model = useChatHeaderModel({ ...props, changes, details });
  const inboxLabel =
    inbox &&
    (compactInboxOpen
      ? 'Back to chat'
      : isMobile
        ? 'Back to Chats'
        : inboxToggleLabel(
            inbox.open,
            inbox.needsYou,
            inbox.working,
            inbox.unread,
          ));
  const title = compactInboxOpen ? 'Chats' : props.title;
  const meta = (isMobile || props.showMeta) && props.meta;
  const header = (
    <div
      ref={model.header}
      className="chat-workspace-header"
      data-mobile={isMobile || undefined}
      data-touch={isMobile || coarse || undefined}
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
      {inbox && (
        <button
          ref={inbox.trigger}
          type="button"
          className="chat-workspace-header__chats chat-dock__inbox-toggle"
          aria-label={inboxLabel}
          title={inboxLabel}
          aria-expanded={inbox.open}
          data-unread={!inbox.open && inbox.unread > 0 ? '' : undefined}
          data-reveal-chat=""
          data-working-chat-origin=""
          onClick={inbox.onToggle}
        >
          {isMobile || compactInboxOpen ? <ArrowLeftGlyph /> : <SidebarGlyph />}
          {!inbox.open && inbox.working > 0 && (
            <span className="chat-dock__inbox-working" aria-hidden="true">
              {inbox.working}
            </span>
          )}
        </button>
      )}
      {props.parentChat && !compactInboxOpen && (
        <div className="chat-workspace-header__leading">
          <SideChatBackLink parent={props.parentChat} />
        </div>
      )}
      <div
        className="chat-workspace-header__title-zone"
        ref={props.paletteAnchor}
      >
        {childTrail && !compactInboxOpen ? (
          <div className="chat-workspace-header__child">{childTrail}</div>
        ) : (
          <div className="chat-workspace-header__title">
            <span title={title}>{title}</span>
            {!compactInboxOpen && props.flowRun && (
              <FlowGatedChip binding={props.flowRun} />
            )}
            {!compactInboxOpen && (props.stationName || meta) && (
              <small>
                {props.stationName && (
                  <StationRunLabel label={props.stationName} />
                )}
                {props.stationName && meta && ' · '}
                {meta}
              </small>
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
          !hostLeading &&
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
        {changes && !model.changesFolded && (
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
        {!compactInboxOpen && (
          <ActionOverflowMenu
            label="More"
            actions={model.rows}
            presentation={isMobile ? 'sheet' : 'menu'}
            sheetTitle={title}
            showIndicators
            triggerRef={details?.trigger}
            triggerClassName="chat-workspace-header__more"
          />
        )}
        {model.showMaximize && (
          <button
            type="button"
            className="chat-workspace-header__maximize"
            aria-label={model.maximizeLabel}
            title={model.maximizeLabel}
            onClick={chrome.toggleDockMaximize}
          >
            <model.MaximizeGlyph />
          </button>
        )}
        {model.docked && (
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
  const inlineHeader =
    model.docked && model.slots
      ? model.slots.leading && createPortal(header, model.slots.leading)
      : header;
  return (
    <>
      {inlineHeader}
      {props.notice}
    </>
  );
}
