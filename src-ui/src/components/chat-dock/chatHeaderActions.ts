import type { OverflowAction } from '../ActionOverflowMenu';
import {
  AgentGlyph,
  BoardGlyph,
  BrainGlyph,
  BranchGlyph,
  CheckGlyph,
  CloseGlyph,
  CodeGlyph,
  DiffGlyph,
  DocumentGlyph,
  EditGlyph,
  FolderGlyph,
  InboxGlyph,
  InfoGlyph,
  MessageGlyph,
  NewChatGlyph,
  PlayGlyph,
  RefreshGlyph,
  ReopenGlyph,
  SidebarGlyph,
  SparkleGlyph,
  TargetGlyph,
  TerminalGlyph,
  TimeGlyph,
} from '../icons/Glyph';
import type { DockMoreAction } from './ChatDockHeaderMoreMenu';
import { type SideChatMenuAction, sideChatMenuCopy } from './SideChatMenuRow';
import { SIDE_CHAT_NEEDS_REPLY } from './sideChat';

export function canPutInOrbit(chat: {
  flags: ReadonlySet<string>;
  /** The chat belongs to the Station this browser is signed in to. */
  hostConversation: boolean;
  canMutate: boolean;
  replay?: boolean;
  imported?: boolean;
  conversationId?: string;
}): boolean {
  return (
    chat.flags.has('standing-agents') &&
    chat.hostConversation &&
    chat.canMutate &&
    !chat.replay &&
    !chat.imported &&
    // An Orbit home chat is already in Orbit.
    !chat.conversationId?.startsWith('standing-agent:')
  );
}

/** Shared by the dock, its phone sheet and the Chat workspace menu. */
export function orbitChatCommands(
  onSelect?: () => void,
  /**
   * #5869: a held chat (one an automation rule started) keeps its messages,
   * so the row is listed disabled with this reason.
   */
  heldReason?: string,
): DockMoreAction[] {
  if (heldReason)
    return [
      {
        key: 'put-in-orbit',
        label: 'Put in Orbit…',
        disabled: true,
        disabledReason: heldReason,
        onSelect: () => {},
      },
    ];
  return onSelect
    ? [{ key: 'put-in-orbit', label: 'Put in Orbit…', onSelect }]
    : [];
}

export type ChatWorkspaceAction = Omit<DockMoreAction, 'group'> & {
  group?: DockMoreAction['group'] | 'dock' | 'settings' | 'show' | 'developer';
  surface?: 'desktop' | 'phone';
};

/**
 * The one list of commands behind a chat's header, for every surface that
 * offers it: the desktop ⋯ menu and the phone's Actions sheet render rows from
 * the same `buildChatActions` call. A row exists once, with one key, one label
 * and one group; a surface leaves out the rows that are not its own by their
 * `surface` tag (a phone has no inbox column to toggle, a desktop no sheet
 * entry for the chat's status), never by building its own copy.
 *
 * Groups, in the order they render: "This chat" (`chat`, then `copy`, then
 * `about`), "Dock" (`dock`, supplied by the region host and not built here) and
 * Chat settings (`settings`).
 */
export interface ChatActionsInput {
  workspacePreview?: boolean;
  projectSlug?: string;
  /** Changed files and Task context: panel toggles, checked while shown. */
  changedFiles?: {
    count: number;
    checked: boolean;
    onToggle: (trigger: HTMLElement) => void;
  };
  taskContext?: { checked: boolean; onToggle: (trigger: HTMLElement) => void };
  browseTurns?: () => void;
  sideChat?: SideChatMenuAction;
  history?: () => void;
  /** Commands shared with the dock menu and mobile action sheet. */
  chatCommands?: readonly DockMoreAction[];
  turnIntoTask?: { shaping: boolean; onSelect: () => void };
  saveToProject?: () => void;
  /**
   * #5869: rows this chat would offer but its Station refuses for it (an
   * automation chat), listed disabled with the one reason.
   */
  withheld?: {
    reason: string;
    turnIntoTask: boolean;
    saveToProject: boolean;
  };
  inventory?: {
    work?: boolean;
    /** The lazily loaded host has registered; until then the row is disabled. */
    ready: boolean;
    open: boolean;
    onSelect: (trigger: HTMLElement) => void;
  };
  backgroundTasks?: {
    runningCount: number;
    limited?: boolean;
    /** Opens the Agents pane rather than the sheet: no dialog semantics. */
    opensPane?: boolean;
    open: boolean;
    onSelect: () => void;
  };
  /** The chat's clipboard rows (`useDockCopyActions`). */
  copy?: readonly DockMoreAction[];
  /** Where the chat came from, a note rather than a command. */
  origin?: string;
  /** Rows only the phone's sheet offers. */
  phone?: {
    onNewChat?: () => void;
    sessionContext?: {
      status?: string;
      onOpen: (trigger: HTMLElement | null) => void;
    };
    conversationStats?: { label: string; onSelect: () => void };
    onOpenChats?: () => void;
    onBrowseConversations?: () => void;
    openProject?: { name: string | null; onSelect: () => void };
    clearScope?: { name: string; onSelect: () => void };
    /** Full screen / Exit full screen: a phone's stand-in for the Maximize button. */
    fullScreen?: { maximized: boolean; onSelect: () => void };
    /** The region's other panes, which a phone has no tab strip to reach. */
    regionPanes?: {
      panes: readonly { id: string; title: string; selected: boolean }[];
      onSelect: (surfaceId: string) => void;
    };
  };
  onOpenInChats?: () => void;
  onOpenInDock?: () => void;
  openInCoding?: { label: string; onSelect: () => void };
  openTerminal?: { disabledReason?: string; onSelect: () => void };
  onChatSettings: () => void;
}

const CHAT_SETTINGS_ACTION_KEY = 'chat-settings';

/** The rows of a surface: everything not tagged for the other one. */
export function actionsForSurface(
  actions: readonly ChatWorkspaceAction[],
  surface: 'desktop' | 'phone',
): ChatWorkspaceAction[] {
  return actions.filter(
    (action) => action.surface === undefined || action.surface === surface,
  );
}

/**
 * The Chat workspace menu, in the order it reads. "This chat" holds what
 * people do to a chat most; the named groups after it hold the rest, and the
 * last group leaves this chat for another. One table places every row, so the
 * desktop menu and the phone's sheet cannot group a row differently: the menu
 * lists each group under its name, and the sheet folds each one behind it.
 */
const CHAT_MENU_GROUPS = [
  {
    id: 'chat',
    heading: 'This chat',
    keys: ['details', 'folded-changes', 'rename', 'browse-turns', 'mark-done'],
  },
  {
    id: 'agent',
    heading: 'Agent',
    folds: true,
    keys: [
      'switch-agent',
      'fresh-context',
      'private-memory',
      'coordinator-designate',
      'coordinator-undesignate',
    ],
  },
  {
    id: 'continue',
    heading: 'Continue elsewhere',
    folds: true,
    keys: [
      'open-side-chat',
      'fork',
      'turn-into-task',
      'continue-in-project',
      'put-in-orbit',
    ],
  },
  {
    id: 'view',
    heading: 'View',
    folds: true,
    keys: ['summary', 'panel-context', 'open-project'],
  },
  { id: 'developer', heading: 'Developer', folds: true, keys: [] },
  { id: 'leave', keys: ['new-chat', 'close-chat'] },
] as const;

type ChatMenuGroupId = (typeof CHAT_MENU_GROUPS)[number]['id'];

/**
 * Each row's own mark. The information mark is Details' alone: a row with no
 * mark of its own is drawn with an empty slot, never with a borrowed one.
 */
const CHAT_MENU_GLYPHS: Readonly<Record<string, typeof InfoGlyph>> = {
  details: InfoGlyph,
  rename: EditGlyph,
  'browse-turns': TimeGlyph,
  'mark-done': CheckGlyph,
  'switch-agent': AgentGlyph,
  'fresh-context': ReopenGlyph,
  'private-memory': BrainGlyph,
  'coordinator-designate': SparkleGlyph,
  'coordinator-undesignate': SparkleGlyph,
  'open-side-chat': MessageGlyph,
  fork: BranchGlyph,
  'turn-into-task': BoardGlyph,
  'continue-in-project': FolderGlyph,
  'put-in-orbit': RefreshGlyph,
  summary: DocumentGlyph,
  'panel-context': TargetGlyph,
  'open-project': FolderGlyph,
  'open-in-chats': InboxGlyph,
  'open-in-dock': SidebarGlyph,
  'open-in-coding': CodeGlyph,
  'open-terminal': TerminalGlyph,
  'clear-project-scope': CloseGlyph,
  'event-replay': PlayGlyph,
  'new-chat': NewChatGlyph,
  'close-chat': CloseGlyph,
  // Outside the Chat workspace menu, for a caller that draws these rows.
  'panel-files': DiffGlyph,
  'open-chats': InboxGlyph,
};

export function chatMenuGlyph(key: string): typeof InfoGlyph | undefined {
  return (
    CHAT_MENU_GLYPHS[key] ??
    (key.startsWith('switch-pane-') ? SidebarGlyph : undefined)
  );
}

/** Rows the chat's Details and its header already offer in this menu's place. */
const CHAT_MENU_OMITS: ReadonlySet<string> = new Set([
  'session-context',
  'panel-files',
  'conversation-stats',
  'open-chats',
  'browse-conversations',
  'session-inventory',
  'background-tasks',
  'full-screen',
]);

/** A row the table does not name goes by the group its builder gave it. */
function chatMenuGroupOf(row: {
  key: string;
  group?: string;
}): ChatMenuGroupId {
  for (const group of CHAT_MENU_GROUPS)
    if ((group.keys as readonly string[]).includes(row.key)) return group.id;
  if (row.group === 'show' || row.group === 'dock') return 'view';
  if (row.group === 'developer') return 'developer';
  return row.group === 'settings' ? 'leave' : 'chat';
}

/**
 * The Chat workspace menu's rows, arranged: each group's rows in the table's
 * order (a row the table does not name follows, in the order given), a named
 * group that folds as one row holding its own, and a rule between the three
 * parts. `ActionOverflowMenu` draws a folded group as a disclosure in a sheet
 * and as a heading over its rows in a menu. A `titled` surface (the sheet,
 * whose title is the chat's) leaves "This chat" off its first rows.
 */
export function chatMenuRows(
  rows: readonly (OverflowAction & { group?: string })[],
  titled = false,
): OverflowAction[] {
  const placed = new Map<ChatMenuGroupId, OverflowAction[]>();
  for (const { group, ...row } of rows) {
    if (CHAT_MENU_OMITS.has(row.key) || group === 'copy' || group === 'about')
      continue;
    const id = chatMenuGroupOf({ key: row.key, group });
    placed.set(id, [...(placed.get(id) ?? []), row]);
  }
  const menu: OverflowAction[] = [];
  let folded = false;
  for (const group of CHAT_MENU_GROUPS) {
    const keys: readonly string[] = group.keys;
    const rank = (row: OverflowAction) =>
      keys.includes(row.key) ? keys.indexOf(row.key) : keys.length;
    const members = (placed.get(group.id) ?? [])
      .map((row, index) => ({ row, index }))
      .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
      .map(({ row }) => row);
    const [first, ...rest] = members;
    if (!first) continue;
    if ('folds' in group) {
      menu.push({
        key: `group-${group.id}`,
        label: group.heading,
        folded: members,
        separatorBefore: !folded && menu.length > 0,
        onSelect: () => {},
      });
      folded = true;
      continue;
    }
    menu.push(
      {
        ...first,
        ...('heading' in group && !titled ? { heading: group.heading } : {}),
        separatorBefore: menu.length > 0,
      },
      ...rest,
    );
  }
  return menu;
}

function backgroundTasksLabel(runningCount: number, limited?: boolean): string {
  return runningCount > 0
    ? `Background tasks (${runningCount} running${limited ? ' shown' : ''})`
    : 'Background tasks';
}

export function buildChatActions(
  input: ChatActionsInput,
): ChatWorkspaceAction[] {
  const {
    changedFiles,
    taskContext,
    inventory,
    backgroundTasks,
    turnIntoTask,
    phone,
    workspacePreview,
  } = input;
  const rows: ChatWorkspaceAction[] = [];
  if (input.onOpenInChats) {
    rows.push({
      key: 'open-in-chats',
      group: 'dock',
      label: 'Open in Chats',
      onSelect: input.onOpenInChats,
    });
  }
  if (input.onOpenInDock) {
    rows.push({
      key: 'open-in-dock',
      group: 'dock',
      label: 'Open in dock',
      onSelect: input.onOpenInDock,
    });
  }
  if (input.openInCoding) {
    rows.push({
      key: 'open-in-coding',
      group: 'dock',
      label: input.openInCoding.label,
      onSelect: input.openInCoding.onSelect,
    });
  }
  if (input.openTerminal) {
    rows.push({
      key: 'open-terminal',
      group: 'dock',
      surface: 'desktop',
      label: 'Open terminal',
      disabled: Boolean(input.openTerminal.disabledReason),
      hint: input.openTerminal.disabledReason,
      onSelect: input.openTerminal.onSelect,
    });
  }

  if (phone?.onNewChat) {
    rows.push({
      key: 'new-chat',
      group: 'chat',
      surface: 'phone',
      label: 'New chat',
      onSelect: phone.onNewChat,
    });
  }
  if (phone?.sessionContext) {
    const { status, onOpen } = phone.sessionContext;
    rows.push({
      key: 'session-context',
      group: 'chat',
      surface: 'phone',
      label: status ? `This chat — ${status}` : 'This chat',
      haspopup: 'dialog',
      onSelect: (trigger) => onOpen(trigger),
    });
  }
  if (changedFiles) {
    rows.push({
      key: 'panel-files',
      group: 'chat',
      label: `Changed files${changedFiles.count > 0 ? ` (${changedFiles.count})` : ''}`,
      checked: changedFiles.checked,
      onSelect: changedFiles.onToggle,
    });
  }
  // A chat with no finished reply has nothing for a side chat to re-read, so
  // the row waits for one, as New chat from here does. A reason that is not
  // about waiting (an automation chat) keeps the row, disabled.
  if (
    input.sideChat &&
    input.sideChat.disabledReason !== SIDE_CHAT_NEEDS_REPLY
  ) {
    const { onSelect, disabledReason } = input.sideChat;
    rows.push({
      key: 'open-side-chat',
      group: 'chat',
      label: sideChatMenuCopy.label,
      hint: disabledReason ? undefined : sideChatMenuCopy.hint,
      disabled: Boolean(disabledReason),
      disabledReason,
      haspopup: 'dialog',
      onSelect,
    });
  }
  if (input.browseTurns) {
    rows.push({
      key: 'browse-turns',
      group: 'chat',
      label: workspacePreview ? 'Jump to a turn…' : 'Browse turns',
      haspopup: 'dialog',
      onSelect: input.browseTurns,
    });
  }
  if (input.history && !workspacePreview) {
    rows.push({
      key: 'conversation-history',
      group: 'chat',
      label: 'History',
      onSelect: input.history,
    });
  }
  if (turnIntoTask && (!workspacePreview || input.projectSlug)) {
    rows.push({
      key: 'turn-into-task',
      group: 'chat',
      label: workspacePreview
        ? turnIntoTask.shaping
          ? 'Stop shaping'
          : 'Turn into Task'
        : turnIntoTask.shaping
          ? 'Stop shaping this task'
          : 'New task from this',
      onSelect: turnIntoTask.onSelect,
    });
  } else if (
    input.withheld?.turnIntoTask &&
    (!workspacePreview || input.projectSlug)
  ) {
    rows.push({
      key: 'turn-into-task',
      group: 'chat',
      label: workspacePreview ? 'Turn into Task' : 'New task from this',
      disabled: true,
      disabledReason: input.withheld.reason,
      onSelect: () => {},
    });
  }
  if (input.saveToProject && (!workspacePreview || !input.projectSlug)) {
    rows.push({
      key: 'continue-in-project',
      group: 'chat',
      label: workspacePreview ? 'Move to a project…' : 'Save to Project…',
      onSelect: input.saveToProject,
    });
  } else if (
    input.withheld?.saveToProject &&
    (!workspacePreview || !input.projectSlug)
  ) {
    rows.push({
      key: 'continue-in-project',
      group: 'chat',
      label: workspacePreview ? 'Move to a project…' : 'Save to Project…',
      disabled: true,
      disabledReason: input.withheld.reason,
      onSelect: () => {},
    });
  }
  for (const action of input.chatCommands ?? []) {
    rows.push({ ...action, group: 'chat' });
  }
  if (inventory) {
    rows.push({
      key: 'session-inventory',
      group: 'chat',
      label: inventory.work
        ? 'Work'
        : inventory.ready
          ? 'Chat inventory'
          : 'Loading chat inventory',
      haspopup: 'dialog',
      expanded: inventory.open,
      disabled: !inventory.ready,
      onSelect: inventory.onSelect,
    });
  }
  if (phone?.conversationStats) {
    rows.push({
      key: 'conversation-stats',
      group: 'chat',
      surface: 'phone',
      label: phone.conversationStats.label,
      haspopup: 'dialog',
      onSelect: phone.conversationStats.onSelect,
    });
  }
  if (taskContext) {
    rows.push({
      key: 'panel-context',
      group: 'show',
      label: 'Task context',
      checked: taskContext.checked,
      onSelect: taskContext.onToggle,
    });
  }
  if (backgroundTasks) {
    rows.push({
      key: 'background-tasks',
      group: 'chat',
      label: backgroundTasksLabel(
        backgroundTasks.runningCount,
        backgroundTasks.limited,
      ),
      ...(backgroundTasks.opensPane
        ? {}
        : { haspopup: 'dialog' as const, expanded: backgroundTasks.open }),
      onSelect: backgroundTasks.onSelect,
    });
  }
  if (phone?.onOpenChats) {
    rows.push({
      key: 'open-chats',
      group: 'chat',
      surface: 'phone',
      label: 'Chats',
      onSelect: phone.onOpenChats,
    });
  }
  if (phone?.onBrowseConversations) {
    rows.push({
      key: 'browse-conversations',
      group: 'chat',
      surface: 'phone',
      label: 'Browse all conversations',
      onSelect: phone.onBrowseConversations,
    });
  }
  if (phone?.openProject) {
    rows.push({
      key: 'open-project',
      group: 'chat',
      surface: 'phone',
      label: 'Open project',
      ...(phone.openProject.name ? { hint: phone.openProject.name } : {}),
      onSelect: phone.openProject.onSelect,
    });
  }
  for (const action of input.copy ?? []) {
    rows.push({ ...action, group: 'copy' });
  }
  if (input.origin) {
    rows.push({
      key: 'input-origin',
      group: 'about',
      label: input.origin,
      disabled: true,
      onSelect: () => {},
    });
  }
  if (phone?.fullScreen) {
    rows.push({
      key: 'full-screen',
      group: 'dock',
      surface: 'phone',
      label: phone.fullScreen.maximized ? 'Exit full screen' : 'Full screen',
      onSelect: phone.fullScreen.onSelect,
    });
  }
  for (const pane of phone?.regionPanes?.panes ?? []) {
    if (pane.selected) continue;
    rows.push({
      key: `switch-pane-${pane.id}`,
      group: 'dock',
      surface: 'phone',
      label: `Switch to ${pane.title}`,
      onSelect: () => phone?.regionPanes?.onSelect(pane.id),
    });
  }
  if (phone?.clearScope) {
    rows.push({
      key: 'clear-project-scope',
      group: 'dock',
      surface: 'phone',
      label: 'Clear project scope',
      hint: phone.clearScope.name,
      onSelect: phone.clearScope.onSelect,
    });
  }
  if (!workspacePreview)
    rows.push({
      key: CHAT_SETTINGS_ACTION_KEY,
      group: 'settings',
      label: 'Chat settings',
      onSelect: input.onChatSettings,
    });
  return rows;
}
