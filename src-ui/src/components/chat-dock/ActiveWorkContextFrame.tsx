import type { GitStatusResult } from '@kontourai/station-sdk';
import { useContext, useRef } from 'react';
import { useRememberChatFileOrigin } from '../../contexts/ChatFileOrigin';
import { usePaneRelations } from '../../contexts/PaneRelationsContext';
import { useRegionModelOptional } from '../../contexts/RegionModelContext';
import { UnsavedGuardOwnerContext } from '../../contexts/UnsavedGuardOwnerContext';
import type { ChatSession, FileAttachment } from '../../types';
import type { MarkdownLinkContextValue } from '../chat/MarkdownLinkContext';
import {
  chatFileReturn,
  dockHoldsConversation,
  linkOpener,
  openConversationPath,
} from '../chat/openConversationPath';
import { sessionRunsInProjectDirectory } from '../chat/sessionDirectory';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { Empty } from '../state';
import './ActiveWorkContextFrame.css';
import { branchHeading, branchLabel } from '../../utils/branchLabel';

export type ActiveWorkPanel = 'files' | 'context';

interface ActiveWorkContextFrameProps {
  panel: ActiveWorkPanel;
  isMobile: boolean;
  session: ChatSession;
  gitStatus: GitStatusResult | null | undefined;
  /** The conversation whose files these are, as its transcript links open. */
  link: MarkdownLinkContextValue;
  returnFocusTarget?: HTMLElement | null;
  onClose: () => void;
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
/** Git's two status letters in one word; the index and folder can differ. */
function changedFileStatus(code: string): string {
  if (/U|AA|DD/.test(code)) return 'Conflict';
  if (code.includes('D')) return 'Deleted';
  if (/[?A]/.test(code)) return 'New';
  if (/[RC]/.test(code)) return 'Moved';
  return 'Changed';
}

function changedFileEntry(change: string): ChangedFileEntry {
  const status = changedFileStatus(change.slice(0, 2));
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

/**
 * Opens a changed file where the conversation's own file links open, reading
 * the directory the list came from. Null when nothing here can show it.
 */
function useChangedFileOpener(
  link: MarkdownLinkContextValue,
): ((path: string, trigger: HTMLElement) => void) | null {
  const remember = useRememberChatFileOrigin();
  const model = useRegionModelOptional();
  const relations = usePaneRelations();
  const owner = useContext(UnsavedGuardOwnerContext);
  const modelRef = useRef(model);
  modelRef.current = model;
  const outsideCheckout = !sessionRunsInProjectDirectory(
    link.sessionDirectory,
    link.projectRoots?.[0],
  );
  const thread = outsideCheckout ? (link.threadId ?? undefined) : undefined;
  if (link.remote || (outsideCheckout && !thread)) return null;
  const opener = linkOpener(link, owner);
  const { projectId, projectSlug } = link;
  const { stationId } = relations;
  if (
    !(remember && stationId && opener && projectId && projectSlug && model) &&
    !dockHoldsConversation(model, link) &&
    (outsideCheckout || !link.openPathInMain)
  )
    return null;
  return (path, trigger) =>
    openConversationPath({
      link,
      model,
      latestModel: () => modelRef.current,
      relations,
      opener,
      onOpened: chatFileReturn(
        remember,
        link,
        relations,
        trigger,
        path,
        thread,
      ),
      path,
      thread,
    });
}

export function ActiveWorkContextFrame({
  panel,
  isMobile,
  session,
  gitStatus,
  link,
  returnFocusTarget,
  onClose,
  onOpenProjectContext,
}: ActiveWorkContextFrameProps) {
  const openFile = useChangedFileOpener(link);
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
          onOpenFile={
            openFile &&
            ((path, trigger) => {
              if (isMobile) onClose();
              openFile(
                path,
                isMobile ? (returnFocusTarget ?? trigger) : trigger,
              );
            })
          }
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
  onOpenFile,
}: {
  gitStatus: GitStatusResult | null | undefined;
  onOpenFile: ((path: string, trigger: HTMLElement) => void) | null;
}) {
  // A folder with no Git repository is a fact about the project, not a failure
  // to read: one line, and nothing to retry.
  if (gitStatus?.isRepo === false && gitStatus.folderMissing)
    return (
      <Empty
        variant="compact"
        label="This chat’s folder is gone"
        description="It was removed, so there are no changes to show."
      />
    );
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
        const { editorPath } = entry;
        const canNavigate = onOpenFile !== null && editorPath !== null;
        return (
          <li key={change}>
            <button
              type="button"
              className="active-work-frame__file"
              disabled={!canNavigate}
              aria-label={
                canNavigate
                  ? `Open ${entry.displayPath}`
                  : `Changed file ${entry.displayPath}`
              }
              onClick={(event) => {
                if (canNavigate) onOpenFile(editorPath, event.currentTarget);
              }}
              title={
                !onOpenFile
                  ? 'This chat’s files cannot open here'
                  : entry.editorPath === null
                    ? 'This path cannot be opened from the list'
                    : `Open ${entry.displayPath}`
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
          <dt>{branchHeading(gitStatus?.isRepo ? gitStatus : undefined)}</dt>
          <dd>{gitStatus?.isRepo ? branchLabel(gitStatus) : 'Unavailable'}</dd>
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
