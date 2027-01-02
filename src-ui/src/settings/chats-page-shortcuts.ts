import type { ShortcutModifier } from './shortcutPreferences';

/**
 * The keys of the Chats page. Only that page answers to them, but Settings
 * lists them wherever it is opened, so that they can be found and changed.
 */
export const CHATS_PAGE_SHORTCUTS = {
  previous: {
    id: 'chats.previous',
    key: 'ArrowUp',
    modifiers: ['alt'],
    description: 'Previous chat',
  },
  next: {
    id: 'chats.next',
    key: 'ArrowDown',
    modifiers: ['alt'],
    description: 'Next chat',
  },
  nextNeedsYou: {
    id: 'chats.nextNeedsYou',
    key: 'j',
    modifiers: ['cmd'],
    description: 'Next chat that needs you',
  },
  toggleList: {
    id: 'chats.toggleList',
    key: '\\',
    modifiers: ['cmd'],
    description: 'Show or hide Chats',
  },
} satisfies Record<
  string,
  {
    id: string;
    key: string;
    modifiers: ShortcutModifier[];
    description: string;
  }
>;

const IDS: ReadonlySet<string> = new Set(
  Object.values(CHATS_PAGE_SHORTCUTS).map(({ id }) => id),
);

export const isChatsPageShortcut = (id: string) => IDS.has(id);
