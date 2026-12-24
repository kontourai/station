import type { ReactNode } from 'react';
import { FolderGlyph } from '../components/icons/Glyph';
import { trimmedFolder } from './usePanelFolder';
import { useOpenChat } from './usePanelThread';
import './PanelPlace.css';

/** Whether a folder is beside the Project's, and not that one or inside it. */
export function isSeparateCopy(folder: string, projectFolder: string): boolean {
  const root = trimmedFolder(projectFolder);
  const here = trimmedFolder(folder);
  return !(
    here === root ||
    (here.startsWith(root) && /^[\\/]/.test(here.slice(root.length)))
  );
}

/**
 * What a person knows the folder by. Station names a copy with a number, so it
 * goes by its chat's title; a folder inside the Project by its own path. Null
 * for the Project's own folder.
 */
function otherFolder(
  folder: string,
  projectFolder: string,
  chatTitle: string | null | undefined,
): string | null {
  if (isSeparateCopy(folder, projectFolder))
    return chatTitle ? `In ${chatTitle}’s own copy` : 'In this chat’s own copy';
  const inside = trimmedFolder(folder).slice(
    trimmedFolder(projectFolder).length + 1,
  );
  return inside ? `In the folder ${inside}` : null;
}

/**
 * Which folder a tool acts on, on the line above it, whenever a separate copy
 * is involved: the tool works in one, or it works in the Project's folder
 * while the open chat works in one. Without a copy there is nothing to tell
 * apart, and no line.
 */
export function PanelPlace({
  projectSlug,
  projectFolder,
  folder,
  chatTitle,
}: {
  projectSlug: string;
  projectFolder: string;
  /** Where the tool works. */
  folder: string;
  /** The title of the chat that works there. */
  chatTitle?: string | null;
}) {
  const chat = useOpenChat();
  const chatHasCopy =
    chat?.projectSlug === projectSlug &&
    chat.folder !== null &&
    isSeparateCopy(chat.folder, projectFolder);
  const other =
    otherFolder(folder, projectFolder, chatTitle) ??
    (chatHasCopy ? 'In the Project folder' : null);
  if (!other) return null;
  return (
    // The line cuts a long title at its end; these keep all of it, and the
    // real folder, in reach.
    <p className="panel-place" title={`${other}\n${folder}`}>
      <FolderGlyph />
      <strong className="panel-place__folder">{other}</strong>
      <span className="sr-only">, in {folder}</span>
    </p>
  );
}

/** A docked tool under its place line. */
export function PlacedTool({
  children,
  ...place
}: Parameters<typeof PanelPlace>[0] & { children: ReactNode }) {
  return (
    <div className="panel-tool">
      <PanelPlace {...place} />
      <div className="panel-tool__body">{children}</div>
    </div>
  );
}
