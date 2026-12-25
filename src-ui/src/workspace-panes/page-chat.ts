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

const CHOSEN_KEY = 'station:panel-project-for-chat:v1';
const TERMINAL_KEY = 'station:panel-terminal-project:v1';

/** Kept for this window, so a reload shows what was there. */
function read<T>(key: string, empty: T): T {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? empty;
  } catch {
    return empty;
  }
}
function write(key: string, value: unknown) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Storage is optional presentation state. */
  }
  changed();
}

let chosen = read<Readonly<Record<string, string>>>(CHOSEN_KEY, {});

/** The Project a person chose for the tools beside a chat that has none. */
export function chooseProjectFor(chatId: string, projectSlug: string): void {
  chosen = { ...chosen, [chatId]: projectSlug };
  write(CHOSEN_KEY, chosen);
}

export function useChosenProject(chatId: string | undefined): string | null {
  return useSyncExternalStore(subscribe, () =>
    chatId ? (chosen[chatId] ?? null) : null,
  );
}

let terminalProject = read<BoundProject | null>(TERMINAL_KEY, null);

/**
 * Where the Terminal tab opened its shell. It stays there when the chat
 * beside it changes: a running command is never moved to another folder.
 */
export function setTerminalProject(next: BoundProject | null): void {
  if (JSON.stringify(next) === JSON.stringify(terminalProject)) return;
  terminalProject = next;
  write(TERMINAL_KEY, next);
}

/** Its last shell is closed: the tab has nothing left to stay for. */
export function releaseTerminalProject(projectSlug: string): void {
  if (terminalProject?.projectSlug === projectSlug) setTerminalProject(null);
}

export function useTerminalProject(): BoundProject | null {
  return useSyncExternalStore(subscribe, () => terminalProject);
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
