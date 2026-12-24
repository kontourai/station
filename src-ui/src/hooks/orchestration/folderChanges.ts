import {
  refreshAllFolderReads,
  refreshFolderReads,
} from '@kontourai/station-sdk/folder-reads';
import type { QueryClient } from '@tanstack/react-query';
import type { OrchestrationEvent } from './types';

/**
 * Keeps "Changed files", the branch line, the file list and every other view
 * of a folder true while agents work in it, from the events Station already
 * sends. An agent's finished step or run marks its folder; the folder is read
 * again shortly after, and at most once per window however many files follow.
 */
const FIRST_MS = 300;
const WINDOW_MS = 2_000;

/** Steps that only look. Anything else, and any unknown step, may write. */
const LOOKING_KINDS: ReadonlySet<string> = new Set([
  'read',
  'search',
  'think',
  'fetch',
  'switch_mode',
]);
const LOOKING_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Grep',
  'Glob',
  'WebFetch',
  'WebSearch',
  'TodoWrite',
  'AskUserQuestion',
]);

function mayHaveChangedFiles(event: OrchestrationEvent): boolean {
  switch (event.method) {
    case 'turn.completed':
    case 'turn.aborted':
    case 'runtime.error':
    case 'session.exited':
      return true;
    case 'tool.completed':
      return event.toolKind
        ? !LOOKING_KINDS.has(event.toolKind)
        : !LOOKING_TOOLS.has(event.toolName);
    default:
      return false;
  }
}

interface Pace {
  /** Something changed after the read that is running or just ran. */
  owed: boolean;
}

interface Watch {
  /** Folders by session, from events; the session list is asked first. */
  folders: Map<string, string>;
  paces: Map<string, Pace>;
}

/** Which folder is unknown, so every one on screen is read. */
const ANY = '';
/** Sessions remembered from events; the oldest give way. */
const REMEMBERED = 500;

const watches = new WeakMap<QueryClient, Watch>();

function watchOf(client: QueryClient): Watch {
  let watch = watches.get(client);
  if (!watch) {
    watch = { folders: new Map(), paces: new Map() };
    watches.set(client, watch);
  }
  return watch;
}

function listedFolder(
  client: QueryClient,
  threadId: string,
): string | undefined {
  for (const [, sessions] of client.getQueriesData<unknown>({
    queryKey: ['orchestration-sessions'],
  })) {
    if (!Array.isArray(sessions)) continue;
    const row = sessions.find(
      (session: { threadId?: unknown }) => session?.threadId === threadId,
    ) as { cwd?: unknown } | undefined;
    if (typeof row?.cwd === 'string' && row.cwd.trim()) return row.cwd.trim();
  }
  return undefined;
}

function read(client: QueryClient, folder: string): void {
  const { paces } = watchOf(client);
  const pace = paces.get(folder);
  if (!pace) return;
  pace.owed = false;
  // Nobody looks at a hidden window; it asks when it is in front again.
  const how = globalThis.document?.hidden
    ? ({ refetchType: 'none' } as const)
    : undefined;
  const reading =
    folder === ANY
      ? refreshAllFolderReads(client, how)
      : refreshFolderReads(client, folder, how);
  // The next read waits for this one: a large repository answers slowly.
  void reading
    .catch(() => undefined)
    .then(() => later(client, folder, WINDOW_MS));
}

function later(client: QueryClient, folder: string, wait: number): void {
  const { paces } = watchOf(client);
  setTimeout(() => {
    if (paces.get(folder)?.owed) read(client, folder);
    else paces.delete(folder);
  }, wait);
}

function mark(client: QueryClient, folder: string): void {
  const { paces } = watchOf(client);
  // Reading every folder settles what single ones were still owed.
  if (folder === ANY) for (const pace of paces.values()) pace.owed = false;
  const pace = paces.get(folder);
  if (pace) {
    pace.owed = true;
    return;
  }
  paces.set(folder, { owed: true });
  later(client, folder, FIRST_MS);
}

/** Take one live event; most only cost the check. */
export function noteFolderChange(
  client: QueryClient,
  event: OrchestrationEvent,
): void {
  const { folders } = watchOf(client);
  if (event.method === 'session.configured' && event.cwd?.trim()) {
    folders.delete(event.threadId);
    folders.set(event.threadId, event.cwd.trim());
    if (folders.size > REMEMBERED)
      folders.delete(folders.keys().next().value as string);
    return;
  }
  if (!mayHaveChangedFiles(event)) return;
  mark(
    client,
    listedFolder(client, event.threadId) ?? folders.get(event.threadId) ?? ANY,
  );
}

/**
 * Folders may have changed without an event: the window is in front again
 * after work in an editor or a terminal, or the stream lost its place. What
 * is on screen asks once.
 */
export function noteUnseenChanges(client: QueryClient): void {
  mark(client, ANY);
}
