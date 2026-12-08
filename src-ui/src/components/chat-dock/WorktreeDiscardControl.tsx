import type { WorktreeDiscardInspection } from '@kontourai/station-contracts/workspace-isolation';
import { useState } from 'react';
import { userFacingErrorMessage } from '../../utils/errorText';
import { Button } from '../Button';
import { LoadingDots } from '../LoadingDots';
import { ConfirmModal } from '../modals/ConfirmModal';
import { useSessionWorktree } from './useSessionWorktree';
import './WorktreeDiscardControl.css';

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
  if (inspection.state === 'missing')
    return {
      lines: ['The folder or its branch is already gone.'],
      blocked: !unfinished,
    };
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
  branch,
  unfinished,
}: {
  conversationId: string;
  branch: string;
  unfinished: boolean;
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
        aria-label="Discard worktree"
        onClick={() => setDeciding(true)}
      >
        Discard
      </Button>
      <ConfirmModal
        isOpen={deciding}
        variant="danger"
        title="Discard this chat’s worktree?"
        message={`Station removes the folder and the branch ${branch}, and this chat cannot continue.`}
        details={
          inspection.isPending ? (
            <LoadingDots />
          ) : inspection.isError ? (
            <p className="editor-error">
              {userFacingErrorMessage(inspection.error)}
            </p>
          ) : (
            <ul className="worktree-discard__losses">
              {losses.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )
        }
        confirmLabel={
          present?.uncommittedChanges
            ? 'Discard worktree and changes'
            : 'Discard worktree'
        }
        confirmDisabled={losses.blocked}
        pending={discard.isPending}
        error={discard.error ? userFacingErrorMessage(discard.error) : null}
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
