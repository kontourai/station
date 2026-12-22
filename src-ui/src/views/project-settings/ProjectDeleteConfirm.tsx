import type { ProjectDeletionPreview } from '@kontourai/station-contracts/project-lifecycle';
import {
  useDeleteProjectMutation,
  useProjectDeletionPreviewQuery,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { userFacingErrorMessage } from '../../utils/errorText';
import './ProjectLifecycleSection.css';

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Delete's confirmation: what goes, what stops, what stays. */
export function deletionPreviewLines(preview: ProjectDeletionPreview): {
  removes: string[];
  stops: string[];
  keeps: string[];
} {
  return {
    removes: [
      'Project settings',
      ...(preview.removes.layouts > 0 ? ['saved views'] : []),
      plural(preview.removes.knowledgeDocuments, 'knowledge document'),
      ...(preview.removes.libraryFiles
        ? [plural(preview.removes.libraryFiles, 'Library file')]
        : []),
      plural(preview.removes.schedules, 'schedule'),
    ],
    stops:
      preview.stops.runningSessions > 0
        ? [plural(preview.stops.runningSessions, 'running chat')]
        : [],
    keeps: [
      plural(preview.keeps.tasks, 'Task'),
      plural(preview.keeps.sessions, 'chat'),
      'the repository checkout, pushed branches and pull requests',
    ],
  };
}

/** A Station without the route answers 404 (`StationHttpError.status`). */
function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { status?: unknown }).status === 404
  );
}

function ProjectDeletionSummary({
  preview,
}: {
  preview: ReturnType<typeof useProjectDeletionPreviewQuery>;
}) {
  const lines = preview.data ? deletionPreviewLines(preview.data) : undefined;
  const previewMissing = isNotFound(preview.error);
  return lines ? (
    <dl className="project-lifecycle__counts">
      <dt>Removes</dt>
      <dd>{lines.removes.join(', ')}</dd>
      {lines.stops.length > 0 && (
        <>
          <dt>Stops</dt>
          <dd>{lines.stops.join(', ')}</dd>
        </>
      )}
      <dt>Keeps</dt>
      <dd>{lines.keeps.join(', ')}</dd>
    </dl>
  ) : preview.isError && !previewMissing ? (
    <p className="editor-error">
      Counts unavailable.{' '}
      <Button variant="ghost" onClick={() => void preview.refetch()}>
        Retry
      </Button>
    </p>
  ) : previewMissing ? (
    <p className="station-dialog__message">
      Removes Project settings and saved views. Tasks, chats, the checkout,
      pushed branches and pull requests stay.
    </p>
  ) : (
    <p className="project-lifecycle__status" role="status">
      Counting what this removes…
    </p>
  );
}

export function ProjectDeletionPreviewDetails({ slug }: { slug: string }) {
  const preview = useProjectDeletionPreviewQuery(slug);
  return <ProjectDeletionSummary preview={preview} />;
}

export function ProjectDeleteConfirm({
  slug,
  name,
  open,
  returnFocusTarget,
  onClose,
  onDeleted,
}: {
  slug: string;
  name: string;
  open: boolean;
  returnFocusTarget?: HTMLElement;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const deleteMutation = useDeleteProjectMutation();
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const preview = useProjectDeletionPreviewQuery(slug, { enabled: open });
  async function deleteProject() {
    setDeleteError(null);
    try {
      await deleteMutation.mutateAsync(slug);
      onDeleted();
    } catch (failure) {
      setDeleteError(userFacingErrorMessage(failure));
    }
  }

  return (
    <ConfirmModal
      isOpen={open}
      returnFocusTarget={returnFocusTarget}
      title="Delete Project"
      overlayClassName="responsive-sheet"
      message={`Delete "${name}"? This cannot be undone.`}
      details={<ProjectDeletionSummary preview={preview} />}
      confirmLabel="Delete"
      variant="danger"
      pending={deleteMutation.isPending}
      error={deleteError}
      onConfirm={() => void deleteProject()}
      onCancel={() => {
        setDeleteError(null);
        onClose();
      }}
    />
  );
}
