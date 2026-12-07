import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { DockShellChrome } from '../../hooks/useDockShellChrome';
import { useShortcutDisplay } from '../../hooks/useKeyboardShortcut';
import { regionLabel } from '../../regions/region-model';
import { useRegionChromeSlots } from '../../workspace-panes/RegionChromeSlots';
import { ActionOverflowMenu, type OverflowAction } from '../ActionOverflowMenu';
import {
  ArrowDownGlyph,
  ArrowLeftGlyph,
  BoardGlyph,
  BrainGlyph,
  BranchGlyph,
  CloseGlyph,
  CodeGlyph,
  DiffGlyph,
  EditGlyph,
  ExpandGlyph,
  InboxGlyph,
  InfoGlyph,
  NewChatGlyph,
  RestoreGlyph,
  SettingsGlyph,
  SidebarGlyph,
  TargetGlyph,
  TimeGlyph,
} from '../icons/Glyph';
import type { DockMoreAction } from './ChatDockHeaderMoreMenu';
import './ChatWorkspaceHeader.css';

interface ChatWorkspaceHeaderProps {
  chrome: DockShellChrome;
  title: string;
  meta?: string;
  isMobile: boolean;
  fullscreen: boolean;
  switcherOpen: boolean;
  switcherTrigger: RefObject<HTMLButtonElement | null>;
  onSwitchChat: () => void;
  onBack: () => void;
  details?: {
    status: { word: string; text: string; tone: string } | null;
    open: boolean;
    trigger: RefObject<HTMLButtonElement | null>;
    onOpen: (trigger: HTMLElement) => void;
  };
  changes?: { count: number; open: boolean; onOpen: () => void };
  actions: readonly DockMoreAction[];
}

const glyphs: Record<string, typeof InfoGlyph> = {
  'new-chat': NewChatGlyph,
  'open-chats': InboxGlyph,
  'panel-files': DiffGlyph,
  'browse-turns': TimeGlyph,
  'event-replay': TimeGlyph,
  'turn-into-task': BoardGlyph,
  'panel-context': TargetGlyph,
  'chat-settings': SettingsGlyph,
  rename: EditGlyph,
  fork: BranchGlyph,
  'tool-details': CodeGlyph,
  reasoning: BrainGlyph,
  'close-chat': CloseGlyph,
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
          expanded: props.switcherOpen,
          onSelect: props.onSwitchChat,
        },
      ];
  if (canMaximize && width <= 480)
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
          haspopup: 'dialog',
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
  for (const action of actions) {
    if (
      [
        'session-context',
        'panel-files',
        'conversation-history',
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
    if (action.key === 'event-replay') {
      developer.push(row);
    } else if (
      ['panel-context', 'tool-details', 'reasoning'].includes(action.key)
    ) {
      show.push({ ...row, toggle: true });
    } else if (['chat-settings', 'close-chat'].includes(action.key)) {
      settings.push(row);
    } else if (action.group === 'dock') {
      layout.push(row);
    } else {
      thisChat.push({
        ...row,
        label:
          action.key === 'turn-into-task'
            ? action.label.replace('Task', 'task')
            : action.label,
      });
    }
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
    canMaximize,
    MaximizeGlyph,
    maximizeLabel,
    changeLabel,
    changesFolded,
    rows,
  };
}

export function ChatWorkspaceHeader(props: ChatWorkspaceHeaderProps) {
  const model = useChatHeaderModel(props);
  const { isMobile, chrome, changes, details } = props;
  const header = (
    <div
      ref={model.header}
      className="chat-workspace-header"
      data-mobile={isMobile || undefined}
      data-surface="chat-header"
      data-testid={isMobile ? 'chat-dock-mobile-header' : undefined}
      onPointerDown={isMobile ? chrome.onHeaderDragPointerDown : undefined}
      onClickCapture={isMobile ? chrome.onHeaderDragClickCapture : undefined}
      data-dock-drag-surface=""
    >
      <button
        type="button"
        className="chat-workspace-header__chats"
        aria-label={isMobile ? 'Back to Chats' : 'Chats'}
        aria-haspopup={isMobile ? undefined : 'dialog'}
        aria-expanded={isMobile ? undefined : props.switcherOpen}
        onClick={isMobile ? props.onBack : props.onSwitchChat}
      >
        {isMobile ? <ArrowLeftGlyph /> : <SidebarGlyph />}
      </button>
      <div className="chat-workspace-header__title-zone">
        {isMobile ? (
          <div className="chat-workspace-header__title">
            <span>{props.title}</span>
            {props.meta && <small>{props.meta}</small>}
          </div>
        ) : (
          <button
            ref={props.switcherTrigger}
            type="button"
            className="chat-workspace-header__title"
            aria-label={`Switch chat — ${props.title}`}
            aria-expanded={props.switcherOpen}
            aria-haspopup="dialog"
            data-working-chat-origin=""
            onClick={props.onSwitchChat}
          >
            <span>{props.title}</span>
            <ArrowDownGlyph />
          </button>
        )}
        {details && (
          <button
            ref={details.trigger}
            type="button"
            className="chat-workspace-header__status"
            data-tone={details.status?.tone}
            aria-label={
              details.status ? `Details — ${details.status.text}` : 'Details'
            }
            aria-expanded={details.open}
            aria-haspopup="dialog"
            title={
              details.status ? `This chat: ${details.status.text}` : 'This chat'
            }
            onClick={(event) => details.onOpen(event.currentTarget)}
          >
            <span
              className="chat-workspace-header__status-dot"
              aria-hidden="true"
            />
            <span className="chat-workspace-header__status-label">
              {details.status?.word ?? 'Details'}
            </span>
          </button>
        )}
      </div>
      <div className="chat-workspace-header__actions">
        {changes && !model.changesFolded && (
          <button
            type="button"
            className="chat-workspace-header__changes"
            aria-label={`Changes — ${model.changeLabel}`}
            title={`View ${model.changeLabel} changed in this chat`}
            aria-pressed={changes.open}
            onClick={changes.onOpen}
          >
            <DiffGlyph />
            <span className="chat-workspace-header__files">
              {model.changeLabel}
            </span>
            {!isMobile && (
              <span className="chat-workspace-header__count">
                {changes.count}
              </span>
            )}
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
        {model.canMaximize && (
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
            aria-label={chrome.isDockOpen ? 'Hide chat' : 'Show chat'}
            title={chrome.isDockOpen ? 'Hide chat' : 'Show chat'}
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
