import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import type { DockShellChrome } from '../../hooks/useDockShellChrome';
import { useShortcutDisplay } from '../../hooks/useKeyboardShortcut';
import { regionLabel } from '../../regions/region-model';
import { useRegionChromeSlots } from '../../workspace-panes/RegionChromeSlots';
import { ActionOverflowMenu, type OverflowAction } from '../ActionOverflowMenu';
import { AutomationChatChip } from '../AutomationChatMarker';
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
  TimeGlyph,
} from '../icons/Glyph';
import { useChildChatTrail } from './ChildChatNavigationContext';
import type { ChatWorkspaceAction } from './chatHeaderActions';
import { SideChatBackLink, type SideChatParentLink } from './SideChatBackLink';
import './ChatWorkspaceHeader.css';

interface ChatWorkspaceHeaderProps {
  chrome: DockShellChrome;
  title: string;
  meta?: string;
  showMeta?: boolean;
  parentChat?: SideChatParentLink;
  /** #5869: an automation chat; shows the "Automation chat" chip. */
  automationHeld?: boolean;
  isMobile: boolean;
  fullscreen: boolean;
  paletteOpen: boolean;
  paletteId: string;
  paletteAnchor: RefObject<HTMLDivElement | null>;
  onSwitchChat: (opener: HTMLElement) => void;
  onBack: () => void;
  details?: {
    status: { word: string; text: string; tone: string } | null;
    open: boolean;
    inline?: boolean;
    controlsId?: string;
    trigger: RefObject<HTMLButtonElement | null>;
    onOpen: (trigger: HTMLElement) => void;
  };
  changes?: { count: number; open: boolean; onOpen: () => void };
  actions: readonly ChatWorkspaceAction[];
}

const glyphs: Record<string, typeof InfoGlyph> = {
  'new-chat': NewChatGlyph,
  'open-chats': InboxGlyph,
  'open-in-chats': InboxGlyph,
  'open-in-dock': SidebarGlyph,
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
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY);
  const absorb =
    !fullscreen && !isMobile ? slots?.regionMenu?.absorb : undefined;
  useEffect(() => absorb?.(), [absorb]);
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
  const maximizeFolded = width <= 480;
  const compactStatus = width <= 400;
  const compactChanges = !isMobile && width <= 560;
  const showChats = isMobile || width > 270;
  const MaximizeGlyph = chrome.isDockMaximized ? RestoreGlyph : ExpandGlyph;
  const maximizeLabel = chrome.isDockMaximized ? 'Restore size' : 'Maximize';
  const changeLabel = changes
    ? `${changes.count} ${changes.count === 1 ? 'file' : 'files'}`
    : undefined;
  const changesFolded = width <= (isMobile ? 360 : 330);
  const folded: OverflowAction[] = isMobile
    ? []
    : [
        {
          key: 'chats',
          label: 'Chats',
          glyph: <InboxGlyph />,
          haspopup: 'dialog',
          expanded: props.paletteOpen,
          onSelect: props.onSwitchChat,
        },
      ];
  if (canMaximize && maximizeFolded)
    folded.push({
      key: 'maximize',
      label: maximizeLabel,
      glyph: <MaximizeGlyph />,
      onSelect: chrome.toggleDockMaximize,
    });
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
  if (docked && chrome.availableDockSlotPlacements.length > 1) {
    layout.unshift({
      key: 'move-region',
      label: 'Move to',
      glyph: <SidebarGlyph />,
      onSelect: () => {},
      choices: chrome.availableDockSlotPlacements.map((placement) => ({
        key: placement,
        label: `Move to ${regionLabel(placement).toLowerCase()}`,
        glyph: <SidebarGlyph data-placement={placement} />,
        checked: placement === chrome.effectiveDockSlotPlacement,
        onSelect: () => chrome.commitDockPlacement(placement),
      })),
    });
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
    showMaximize: canMaximize && !maximizeFolded,
    showChats,
    compactStatus,
    compactChanges,
    MaximizeGlyph,
    maximizeLabel,
    changeLabel,
    changesFolded,
    rows,
  };
}

export function ChatWorkspaceHeader(props: ChatWorkspaceHeaderProps) {
  const model = useChatHeaderModel(props);
  const coarse = useCoarsePointer();
  const { isMobile, chrome } = props;
  // A subagent on screen covers this chat. The bar names it as the parent's
  // child, with the way back, and drops the parent's own status and changes:
  // they describe the chat underneath, not the one being read. A phone swaps
  // to the dock's mobile header for the child, so this is the wider bar's.
  const trail = useChildChatTrail();
  const childTrail = isMobile ? null : trail;
  const changes = childTrail ? undefined : props.changes;
  const details = childTrail ? undefined : props.details;
  const header = (
    <div
      ref={model.header}
      className="chat-workspace-header"
      data-mobile={isMobile || undefined}
      data-touch={isMobile || coarse || undefined}
      data-surface="chat-header"
      data-testid={isMobile ? 'chat-dock-mobile-header' : undefined}
      onPointerDown={isMobile ? chrome.onHeaderDragPointerDown : undefined}
      onClickCapture={isMobile ? chrome.onHeaderDragClickCapture : undefined}
      data-dock-drag-surface=""
    >
      {model.showChats && (
        <button
          type="button"
          className="chat-workspace-header__chats"
          aria-label={isMobile ? 'Back to Chats' : 'Chats'}
          aria-haspopup={isMobile ? undefined : 'dialog'}
          aria-expanded={isMobile ? undefined : props.paletteOpen}
          aria-controls={
            isMobile || !props.paletteOpen ? undefined : props.paletteId
          }
          data-reveal-chat=""
          onClick={
            isMobile
              ? props.onBack
              : (event) => props.onSwitchChat(event.currentTarget)
          }
        >
          {isMobile ? <ArrowLeftGlyph /> : <SidebarGlyph />}
        </button>
      )}
      {props.parentChat && (
        <div className="chat-workspace-header__leading">
          <SideChatBackLink parent={props.parentChat} />
        </div>
      )}
      <div
        className="chat-workspace-header__title-zone"
        ref={props.paletteAnchor}
      >
        {childTrail ? (
          <div className="chat-workspace-header__child">{childTrail}</div>
        ) : (
          <button
            type="button"
            className="chat-workspace-header__title"
            aria-label={`Switch chat: ${props.title}`}
            aria-haspopup="dialog"
            aria-expanded={props.paletteOpen}
            aria-controls={props.paletteOpen ? props.paletteId : undefined}
            data-working-chat-origin=""
            data-reveal-chat=""
            onClick={(event) => props.onSwitchChat(event.currentTarget)}
          >
            <span>{props.title}</span>
            {(isMobile || props.showMeta) && props.meta && (
              <small>{props.meta}</small>
            )}
            {!isMobile && <ArrowDownGlyph />}
          </button>
        )}
        {props.automationHeld && <AutomationChatChip />}
        {details && (
          <button
            ref={details.trigger}
            type="button"
            className="chat-workspace-header__status"
            data-compact={isMobile || model.compactStatus || undefined}
            data-tone={details.status?.tone}
            aria-label={
              details.status ? `Details: ${details.status.text}` : 'Details'
            }
            aria-expanded={details.open}
            aria-controls={details.controlsId}
            aria-haspopup={details.inline ? undefined : 'dialog'}
            title={
              details.status ? `This chat: ${details.status.text}` : 'This chat'
            }
            onClick={(event) => details.onOpen(event.currentTarget)}
          >
            <span
              className="chat-workspace-header__status-dot"
              aria-hidden="true"
            />
            {!isMobile && !model.compactStatus && (
              <span>{details.status?.word ?? 'Details'}</span>
            )}
          </button>
        )}
      </div>
      <div className="chat-workspace-header__actions">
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
        <ActionOverflowMenu
          label="More"
          actions={model.rows}
          presentation={isMobile ? 'sheet' : 'menu'}
          sheetTitle={props.title}
          showIndicators
          triggerClassName="chat-workspace-header__more"
        />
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
  if (model.docked && model.slots)
    return model.slots.leading
      ? createPortal(header, model.slots.leading)
      : null;
  return header;
}
