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

/**
 * The Chat workspace menu, in the order it reads. "This chat" holds what
 * people do to a chat most; the named groups after it hold the rest, and the
 * last group leaves this chat for another. One table places every row, so the
 * desktop menu and the phone's sheet cannot group a row differently: the menu
 * lists each group under its name, and the sheet folds each one behind it.
 *
 * Chat's pane loads before Home paints, and this table is only drawn by the
 * workspace header, which loads with an open chat.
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
  {
    id: 'copy',
    heading: 'Copy',
    folds: true,
    keys: ['copy-thread-id', 'copy-project-path'],
  },
  {
    id: 'developer',
    heading: 'Developer',
    folds: true,
    keys: ['copy-session-id'],
  },
  { id: 'leave', keys: ['new-chat', 'close-chat'] },
] as const;

type ChatMenuGroupId = (typeof CHAT_MENU_GROUPS)[number]['id'];

const COPY_ROW_KEYS: ReadonlySet<string> = new Set([
  'copy-thread-id',
  'copy-project-path',
  'copy-session-id',
]);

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
function chatMenuGroupOf(
  row: {
    key: string;
    group?: string;
  },
  detailsPreview: boolean,
): ChatMenuGroupId {
  // The clipboard rows are placed by the table only under Chat details, whose
  // menu has the Copy group; the classic menu places them by their builder.
  if (detailsPreview || !COPY_ROW_KEYS.has(row.key))
    for (const group of CHAT_MENU_GROUPS)
      if ((group.keys as readonly string[]).includes(row.key)) return group.id;
  if (row.group === 'copy') return 'copy';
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
  detailsPreview = false,
): OverflowAction[] {
  const placed = new Map<ChatMenuGroupId, OverflowAction[]>();
  for (const { group, ...row } of rows) {
    // Without Chat details the classic menu lists no clipboard rows: they
    // live in the dock's own More menu and the phone sheet.
    if (
      CHAT_MENU_OMITS.has(row.key) ||
      group === 'about' ||
      (!detailsPreview && group === 'copy')
    )
      continue;
    const id = chatMenuGroupOf({ key: row.key, group }, detailsPreview);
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
