import { type ReactNode, useSyncExternalStore } from 'react';
import type { ContextMenuAction } from '../components/ContextMenu';
import type { DockRegionId } from './region-model';

/** What the chat says to the panel that holds it, and to that panel's button. */
export interface PanelChat {
  region: DockRegionId | null;
  /** Its own title for its tab; null leaves the tab its plain name. */
  title: string | null;
  /** It has put its own menu in the row. */
  menu: boolean;
  needsYou: boolean;
  /** How many chats work, once the panel is closed. */
  working: number;
}

const NO_CHAT: PanelChat = {
  region: null,
  title: null,
  menu: false,
  needsYou: false,
  working: 0,
};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const changed = () => {
  for (const listener of listeners) listener();
};

let chat = NO_CHAT;

/** For the chat on screen, or whoever speaks for it; null on the way out. */
export function reportPanelChat(next: Partial<PanelChat> | null): void {
  const all = { ...NO_CHAT, ...next };
  if (JSON.stringify(all) === JSON.stringify(chat)) return;
  chat = all;
  changed();
}

export function usePanelChat(): PanelChat {
  return useSyncExternalStore(subscribe, () => chat);
}

let rows: readonly ContextMenuAction[] = [];

/** The panel's own rows, for the chat's menu where that stands in the row. */
export function reportPanelRows(next: readonly ContextMenuAction[]): void {
  rows = next;
  changed();
}

export function usePanelRows(): readonly ContextMenuAction[] {
  return useSyncExternalStore(subscribe, () => rows);
}

let notice: ReactNode = null;

/** What the panels' buttons have to say just now, drawn beside them. */
export function setPanelNotice(next: ReactNode): void {
  notice = next;
  changed();
}

export function usePanelNotice(): ReactNode {
  return useSyncExternalStore(subscribe, () => notice);
}
