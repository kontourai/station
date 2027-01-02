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

/** The path inside the Project a folder has, when it is not the Project's own. */
const insidePath = (folder: string, projectFolder: string) =>
  trimmedFolder(folder).slice(trimmedFolder(projectFolder).length + 1);

/**
 * Which folder a tool acts on, on the line above it, whenever a separate copy
 * is involved: the tool works in one, or it works in the Project's folder
 * while the open chat works in one. Without a copy there is nothing to tell
 * apart, and no line. An old conversation that never had a folder of its own
 * gets the line too: nothing else says why the tool shows this one. So does a
 * chat before its first message, which can get a copy of its own.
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
  const copy = isSeparateCopy(folder, projectFolder);
  const inside = copy ? '' : insidePath(folder, projectFolder);
  if (!copy && !inside && !chatHasCopy && !chat?.kept && !chat?.onlyHere)
    return null;
  return (
    // Station names a copy with a number, so its chat's title tells which. In
    // a narrow pane only the title gives way.
    <p
      className="panel-place"
      title={`${chatTitle && copy ? `${chatTitle}\n` : ''}${folder}`}
    >
      <FolderGlyph />
      <strong>
        {copy
          ? 'In this chat’s separate copy'
          : inside
            ? `In the folder ${inside}`
            : 'In the Project folder'}
      </strong>
      {copy && chatTitle && (
        <span className="panel-place__title">{chatTitle}</span>
      )}
      <span className="sr-only">, {folder}</span>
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
