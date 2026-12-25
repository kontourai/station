import { useSyncExternalStore } from 'react';

/**
 * The chat a page shows in its middle (Chats, a Chat layout). The panels
 * beside it work for that chat, so its Project is theirs, never the one this
 * device used last.
 */
export interface PageChat {
  id: string;
  /** Null for a chat without a Project, or one that runs somewhere else. */
  projectSlug: string | null;
  /** The page names it and it has not opened: nothing may act for it yet. */
  pending?: boolean;
  /** It runs on another Station, whose folders stay there. */
  remote?: boolean;
}

/** A Project by both its names, as a pane binds it. */
export interface BoundProject {
  projectId: string;
  projectSlug: string;
}

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const changed = () => {
  for (const listener of listeners) listener();
};

let pageChat: PageChat | null = null;

/** For the page's own chat alone; null when it leaves or shows none. */
export function setPageChat(next: PageChat | null): void {
  if (JSON.stringify(next) === JSON.stringify(pageChat)) return;
  pageChat = next;
  changed();
}

export function usePageChat(): PageChat | null {
  return useSyncExternalStore(subscribe, () => pageChat);
}

/** Kept for this window, so a reload shows what was there. */
const KEY = 'station:panel-projects:v1';
let saved: {
  chosen: Readonly<Record<string, string>>;
  terminal: BoundProject | null;
} = { chosen: {}, terminal: null };
try {
  saved = JSON.parse(sessionStorage.getItem(KEY) ?? '') ?? saved;
} catch {
  /* Nothing was kept. */
}
function save(next: Partial<typeof saved>) {
  saved = { ...saved, ...next };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    /* Storage is optional presentation state. */
  }
  changed();
}

/** The Project a person chose for the tools beside a chat that has none. */
export function chooseProjectFor(chatId: string, projectSlug: string): void {
  save({ chosen: { ...saved.chosen, [chatId]: projectSlug } });
}

export function useChosenProject(chatId: string | undefined): string | null {
  return useSyncExternalStore(
    subscribe,
    () => saved.chosen[chatId ?? ''] ?? null,
  );
}

/**
 * Where the Terminal tab opened its shell. It stays there when the chat
 * beside it changes: a running command is never moved to another folder.
 */
export function setTerminalProject(next: BoundProject | null): void {
  if (next?.projectId !== saved.terminal?.projectId) save({ terminal: next });
}

/** Its last shell is closed: the tab has nothing left to stay for. */
export function releaseTerminalProject(projectSlug: string): void {
  if (saved.terminal?.projectSlug === projectSlug) setTerminalProject(null);
}

export function useTerminalProject(): BoundProject | null {
  return useSyncExternalStore(subscribe, () => saved.terminal);
}

/**
 * The terminal's own Project, where it isn't the open chat's. Only a chat that
 * is the page changes under the panels; every other page brings its Project,
 * and the terminal with it.
 */
export function useHeldTerminal(projectId: string | null): BoundProject | null {
  const terminal = useTerminalProject();
  return usePageChat() && terminal && terminal.projectId !== projectId
    ? terminal
    : null;
}
