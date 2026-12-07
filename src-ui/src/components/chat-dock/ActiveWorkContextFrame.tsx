import type { GitStatusResult } from '@kontourai/station-sdk';
import type { ReactNode } from 'react';
import type { ChatSession, FileAttachment } from '../../types';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { Empty } from '../state';

export type ActiveWorkPanel = 'files' | 'context';

export function ActiveWorkModalBoundary({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="chat-dock__modal-background"
      inert={active ? true : undefined}
      aria-hidden={active ? true : undefined}
    >
      {children}
    </div>
  );
}

interface ActiveWorkContextFrameProps {
  panel: ActiveWorkPanel;
  isMobile: boolean;
  session: ChatSession;
  gitStatus: GitStatusResult | null | undefined;
  canOpenFiles: boolean;
  returnFocusTarget?: HTMLElement | null;
  onClose: () => void;
  onOpenFile: (path: string) => void;
  onOpenProjectContext: () => void;
}

interface ChangedFileEntry {
  displayPath: string;
  editorPath: string | null;
  status: string;
}

/**
 * Git status currently exposes human porcelain lines rather than `-z` records.
 * Display every non-empty path truthfully, but only deep-link the conservative
 * subset that cannot contain quoting, rename delimiters, traversal, or control
 * characters. Ambiguous paths stay visible with navigation disabled.
 */
function changedFileEntry(change: string): ChangedFileEntry {
  const status = change.slice(0, 2).trim() || 'M';
  const displayPath = (change.length > 3 ? change.slice(3) : change).trim();
  const pathSegments = displayPath.split('/');
  const isTrusted =
    /^[ MADRCUT?!]{2} [A-Za-z0-9._@+/-]+$/.test(change) &&
    !displayPath.startsWith('/') &&
    !displayPath.includes(' -> ') &&
    !pathSegments.includes('..') &&
    pathSegments.every((segment) => segment.length > 0);
  return {
    displayPath: displayPath || change.trim(),
    editorPath: isTrusted ? displayPath : null,
    status,
  };
}

function collectAttachedContext(session: ChatSession): FileAttachment[] {
  const attached = [
    ...session.attachments,
    ...session.messages.flatMap((message) => message.attachments ?? []),
  ];
  return Array.from(
    new Map(attached.map((attachment) => [attachment.id, attachment])).values(),
  );
}

export function ActiveWorkContextFrame({
  panel,
  isMobile,
  session,
  gitStatus,
  canOpenFiles,
  returnFocusTarget,
  onClose,
  onOpenFile,
  onOpenProjectContext,
}: ActiveWorkContextFrameProps) {
  const attachments = collectAttachedContext(session);
  const panelContent = (
    <aside
      className="active-work-frame"
      aria-label={panel === 'files' ? 'Active work files' : 'Task context'}
    >
      <header className="active-work-frame__header">
        <h2>{panel === 'files' ? 'Changed files' : 'Task context'}</h2>
        <ResponsiveDialogCloseButton
          label={`Close ${panel === 'files' ? 'files' : 'task context'}`}
          onClick={onClose}
        />
      </header>

      {panel === 'files' ? (
        <FilesPanel
          gitStatus={gitStatus}
          canOpenFiles={canOpenFiles}
          onOpenFile={(path) => {
            if (isMobile) onClose();
            onOpenFile(path);
          }}
        />
      ) : (
        <TaskContextPanel
          session={session}
          gitStatus={gitStatus}
          attachments={attachments}
          onOpenProjectContext={() => {
            if (isMobile) onClose();
            onOpenProjectContext();
          }}
        />
      )}
    </aside>
  );

  if (!isMobile) return panelContent;

  // The phone sheet is the shared responsive surface: Escape, the Tab trap,
  // the backdrop and return focus are its, not this frame's. Opening a file
  // closes the sheet first; focus another surface claimed in the same frame
  // stays where it is.
  return (
    <ResponsiveDialogSurface
      layer="dialog"
      onClose={onClose}
      ariaLabel={panel === 'files' ? 'Active work files' : 'Task context'}
      returnFocusTarget={returnFocusTarget}
      initialFocusPolicy="always"
      overlayClassName="active-work-frame__overlay responsive-sheet"
      panelClassName="active-work-frame__sheet"
    >
      {panelContent}
    </ResponsiveDialogSurface>
  );
}

function FilesPanel({
  gitStatus,
  canOpenFiles,
  onOpenFile,
}: {
  gitStatus: GitStatusResult | null | undefined;
  canOpenFiles: boolean;
  onOpenFile: (path: string) => void;
}) {
  // A folder with no Git repository is a fact about the project, not a failure
  // to read: one line, and nothing to retry.
  if (gitStatus && !gitStatus.isRepo) {
    return (
      <Empty variant="compact" label="This project has no Git repository" />
    );
  }
  if (!gitStatus?.isRepo) {
    return (
      <Empty
        variant="compact"
        label="Changed-file status unavailable"
        description="Station could not read a Git working tree for this project."
      />
    );
  }

  if (gitStatus.changes.length === 0) {
    return (
      <Empty
        variant="compact"
        label="Working tree is clean"
        description="Changed files will appear here."
      />
    );
  }

  return (
    <ul className="active-work-frame__files">
      {gitStatus.changes.map((change) => {
        const entry = changedFileEntry(change);
        const canNavigate = canOpenFiles && entry.editorPath !== null;
        return (
          <li key={change}>
            <button
              type="button"
              className="active-work-frame__file"
              disabled={!canNavigate}
              aria-label={
                canNavigate
                  ? `Open ${entry.displayPath} in editor`
                  : `Changed file ${entry.displayPath}`
              }
              onClick={() => {
                if (entry.editorPath) onOpenFile(entry.editorPath);
              }}
              title={
                !canOpenFiles
                  ? 'A coding layout is unavailable for this project'
                  : entry.editorPath === null
                    ? 'Editor navigation is unavailable for this path'
                    : `Open ${entry.displayPath} in editor`
              }
            >
              <span className="active-work-frame__file-status">
                {entry.status}
              </span>
              <span>{entry.displayPath}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function TaskContextPanel({
  session,
  gitStatus,
  attachments,
  onOpenProjectContext,
}: {
  session: ChatSession;
  gitStatus: GitStatusResult | null | undefined;
  attachments: FileAttachment[];
  onOpenProjectContext: () => void;
}) {
  return (
    <div className="active-work-frame__context">
      <dl className="active-work-frame__facts">
        <div>
          <dt>Task</dt>
          <dd>{session.title || 'Untitled task'}</dd>
        </div>
        <div>
          <dt>Branch</dt>
          <dd>{gitStatus?.isRepo ? gitStatus.branch : 'Unavailable'}</dd>
        </div>
        <div>
          <dt>Changed files</dt>
          <dd>
            {gitStatus?.isRepo ? gitStatus.changes.length : 'Unavailable'}
          </dd>
        </div>
        <div>
          <dt>Checks</dt>
          <dd>Unavailable</dd>
        </div>
      </dl>

      <section className="active-work-frame__attachments">
        <h3>Attached context</h3>
        {attachments.length === 0 ? (
          <p>Nothing attached.</p>
        ) : (
          <ul>
            {attachments.map((attachment) => (
              <li key={attachment.id}>{attachment.name}</li>
            ))}
          </ul>
        )}
      </section>

      <button
        type="button"
        className="active-work-frame__project-link"
        onClick={onOpenProjectContext}
      >
        Open project context
      </button>
    </div>
  );
}
