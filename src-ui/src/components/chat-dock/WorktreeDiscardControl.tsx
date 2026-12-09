import type { WorktreeDiscardInspection } from '@kontourai/station-contracts/workspace-isolation';
import { useState } from 'react';
import { userFacingErrorMessage } from '../../utils/errorText';
import { Button } from '../Button';
import { LoadingDots } from '../LoadingDots';
import { ConfirmModal } from '../modals/ConfirmModal';
import { useSessionWorktree } from './useSessionWorktree';
import './WorktreeDiscardControl.css';

/**
 * Why Station refused a discard, by the refusal's code. The generic words
 * for a failed request ("Try again in a moment") hide the one thing the
 * person can do about each of these.
 */
const FOLDER_AT_PATH =
  'A folder is still at this worktree’s path. Unless you use it for something else, delete it, then discard again.';
const DISCARD_REFUSAL_COPY: Readonly<Record<string, string>> = {
  'removal-failed':
    'Station could not remove the folder. Check that it is not in use, read-only or locked in Git, then discard again.',
  'folder-left-behind': FOLDER_AT_PATH,
  'worktree-replaced': FOLDER_AT_PATH,
  'worktree-path-not-a-directory':
    'Something that is not a folder is at this worktree’s path. Remove it, then discard again.',
  'settlement-pending':
    'Another discard of this worktree is still running. Wait a moment, then discard again.',
  'session-running': 'A turn is running here. Wait for it to finish.',
  'uncommitted-changes':
    'The folder has changes that were not here a moment ago. Close this and open Discard again to see them.',
  'branch-moved':
    'The branch gained a commit a moment ago. Close this and open Discard again to see it.',
  'branch-checked-out-elsewhere':
    'Its branch is checked out in another folder. Switch that folder to another branch first.',
};

function discardFailure(error: unknown): string {
  const { code, message } = (error ?? {}) as {
    code?: unknown;
    message?: unknown;
  };
  // Git fails a removal in three ways with three remedies, and only the
  // server knows which: its sentence is the one to show.
  if (code === 'removal-failed' && typeof message === 'string' && message)
    return message;
  return (
    (typeof code === 'string' ? DISCARD_REFUSAL_COPY[code] : undefined) ??
    userFacingErrorMessage(error)
  );
}

/**
 * What a discard loses, and whether it can go ahead. `unfinished` is an
 * earlier discard that did not complete: its folder may already be gone, and
 * confirming again completes it.
 */
function discardLosses(
  inspection: WorktreeDiscardInspection | undefined,
  unfinished: boolean,
): { lines: string[]; blocked: boolean } {
  if (!inspection) return { lines: [], blocked: true };
  // Station deletes no folder Git will not vouch for: the person does.
  if (inspection.state === 'left-behind')
    return {
      lines: [
        'Part of the folder is still on disk, and Git no longer lists it as this chat’s worktree.',
        'Unless you use that folder for something else, delete it, then discard again.',
      ],
      blocked: true,
    };
  if (inspection.state === 'missing')
    return unfinished
      ? {
          lines: [
            'The folder is already gone. Discarding finishes the removal.',
          ],
          blocked: false,
        }
      : { lines: ['The folder or its branch is already gone.'], blocked: true };
  if (inspection.state === 'unreadable')
    return { lines: [inspection.detail], blocked: true };
  if (inspection.turnRunning)
    return {
      lines: ['A turn is running here. Wait for it to finish.'],
      blocked: true,
    };
  if (inspection.branchCheckedOutElsewhere)
    return {
      lines: [
        'Its branch is checked out in another folder. Switch that folder to another branch first.',
      ],
      blocked: true,
    };
  const lines = [
    ...(inspection.uncommittedChanges
      ? ['Changes that are not committed']
      : []),
    ...(inspection.commitsNotOnBase === true
      ? [`Commits that are not on ${inspection.baseBranch}`]
      : inspection.commitsNotOnBase === null
        ? ['Commits on this branch, which has no base branch to compare with']
        : []),
    ...(inspection.ignoredFiles > 0
      ? [
          `${inspection.ignoredFiles} ${inspection.ignoredFiles === 1 ? 'file' : 'files'} Git ignores, such as build output and local settings`,
        ]
      : []),
  ];
  return {
    lines:
      lines.length > 0
        ? lines
        : [
            `Nothing is lost: ${inspection.baseBranch ? `every commit is on ${inspection.baseBranch}` : 'the branch has no commits of its own'}, and the folder holds nothing else.`,
          ],
    blocked: false,
  };
}

export function WorktreeDiscardControl({
  conversationId,
  path,
  unfinished,
  triggerLabel = 'Discard worktree',
}: {
  conversationId: string;
  path: string;
  unfinished: boolean;
  triggerLabel?: string;
}) {
  const [deciding, setDeciding] = useState(false);
  const { inspection, discard, forget } = useSessionWorktree(
    conversationId,
    deciding,
  );
  const read = inspection.data?.inspection;
  const losses = discardLosses(read, unfinished);
  const present = read?.state === 'present' ? read : undefined;
  const close = () => {
    setDeciding(false);
    forget();
  };
  return (
    <>
      <Button
        variant="ghost"
        className="worktree-discard__actions-trigger"
        aria-label={triggerLabel}
        onClick={() => setDeciding(true)}
      >
        Discard
      </Button>
      <ConfirmModal
        isOpen={deciding}
        variant="danger"
        title="Discard this chat’s worktree?"
        message="Station removes this chat’s folder and branch. The chat cannot continue afterwards."
        details={
          inspection.isPending ? (
            <LoadingDots />
          ) : inspection.isError ? (
            <p className="editor-error">
              {userFacingErrorMessage(inspection.error)}
            </p>
          ) : (
            <>
              <ul className="worktree-discard__losses">
                {losses.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {read?.state === 'left-behind' ? (
                <p className="worktree-discard__left-behind">
                  <bdi dir="ltr">{path}</bdi>
                </p>
              ) : null}
            </>
          )
        }
        confirmLabel={
          present?.uncommittedChanges
            ? 'Discard worktree and changes'
            : 'Discard worktree'
        }
        confirmDisabled={losses.blocked}
        pending={discard.isPending}
        error={discard.error ? discardFailure(discard.error) : null}
        onCancel={close}
        onConfirm={() =>
          discard.mutate(
            present
              ? {
                  expectedHead: present.head,
                  acceptUncommittedLoss: present.uncommittedChanges,
                }
              : {},
            { onSuccess: close },
          )
        }
      />
    </>
  );
}
