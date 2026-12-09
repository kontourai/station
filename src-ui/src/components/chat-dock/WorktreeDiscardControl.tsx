import type { WorktreeDiscardInspection } from '@kontourai/station-contracts/workspace-isolation';
import { useState } from 'react';
import { userFacingErrorMessage } from '../../utils/errorText';
import { Button } from '../Button';
import { LoadingDots } from '../LoadingDots';
import { ConfirmModal } from '../modals/ConfirmModal';
import { useSessionWorktree } from './useSessionWorktree';
import './WorktreeDiscardControl.css';

function discardFailure(error: unknown): string {
  const { code, message } = (error ?? {}) as {
    code?: unknown;
    message?: unknown;
  };
  return typeof code === 'string' && typeof message === 'string' && message
    ? message
    : userFacingErrorMessage(error);
}

/**
 * What a discard loses, and whether it can go ahead.
 */
function discardLosses(
  inspection: WorktreeDiscardInspection | undefined,
  missingHead: string | undefined,
): {
  lines: string[];
  blocked: boolean;
} {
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
  if (inspection.state === 'unreadable')
    return { lines: [inspection.detail], blocked: true };
  if (inspection.containsSubmodules) return { lines: [], blocked: true };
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
  if (inspection.state === 'missing')
    return inspection.folderMissing || missingHead
      ? {
          lines: [
            'The folder is already gone. Station cannot tell whether it held uncommitted changes.',
          ],
          blocked: !missingHead,
        }
      : { lines: ['The folder or its branch is already gone.'], blocked: true };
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
  triggerLabel = 'Discard worktree',
}: {
  conversationId: string;
  path: string;
  triggerLabel?: string;
}) {
  const [deciding, setDeciding] = useState(false);
  const { inspection, discard, forget } = useSessionWorktree(
    conversationId,
    deciding,
  );
  const read = inspection.data?.inspection;
  const present = read?.state === 'present' ? read : undefined;
  const settlement = inspection.data?.settlement;
  const missingHead =
    read?.state === 'missing'
      ? (read.head ??
        (settlement?.state === 'pending' ? settlement.headCommit : undefined))
      : undefined;
  const losses = discardLosses(read, missingHead);
  const missing =
    read?.state === 'missing' && (read.folderMissing || missingHead);
  const submoduleDetail =
    read?.state === 'present' || read?.state === 'missing'
      ? read.blockedDetail
      : undefined;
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
        message={
          submoduleDetail ??
          (missing
            ? 'Discarding can remove commits that exist only on this branch. The chat cannot continue afterwards.'
            : 'Station removes this chat’s folder and branch. The chat cannot continue afterwards.')
        }
        details={
          inspection.isPending ? (
            <LoadingDots />
          ) : inspection.isError ? (
            <p className="editor-error">
              {userFacingErrorMessage(inspection.error)}
            </p>
          ) : (
            <>
              {losses.lines.length > 0 ? (
                <ul className="worktree-discard__losses">
                  {losses.lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
              {read?.state === 'left-behind' ? (
                <p className="worktree-discard__left-behind">
                  <bdi dir="ltr">{path}</bdi>
                </p>
              ) : null}
            </>
          )
        }
        confirmLabel={
          present?.uncommittedChanges && !losses.blocked
            ? 'Discard worktree and changes'
            : 'Discard worktree'
        }
        confirmDisabled={losses.blocked}
        pending={discard.isPending}
        error={discard.error ? discardFailure(discard.error) : null}
        onCancel={close}
        onConfirm={() =>
          discard.mutate(
            {
              expectedHead: present?.head ?? missingHead,
              acceptUncommittedLoss: present?.uncommittedChanges,
            },
            { onSuccess: close },
          )
        }
      />
    </>
  );
}
