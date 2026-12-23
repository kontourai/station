import {
  describeProjectDeletion,
  type ProjectDeletionLine,
  projectDeletionHasContent,
  projectDeletionRefusal,
} from '@kontourai/station-contracts/project-lifecycle';
import {
  useDeleteProjectMutation,
  useProjectDeletionPreviewQuery,
} from '@kontourai/station-sdk';
import { useEffect, useId, useState } from 'react';
import { Checkbox } from '../../components/Checkbox';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { userFacingErrorMessage } from '../../utils/errorText';
import './ProjectLifecycleSection.css';

/** A Station without the route answers 404 (`StationHttpError.status`). */
function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { status?: unknown }).status === 404
  );
}

const LONGEST_PAUSE_MS = 15_000;

/** The counts, read again with growing pauses until every one of them is known. */
function useDeletionCounts(slug: string, enabled: boolean) {
  const preview = useProjectDeletionPreviewQuery(slug, { enabled });
  const { refetch } = preview;
  const facts = preview.data && describeProjectDeletion(preview.data);
  const incomplete =
    enabled &&
    !isNotFound(preview.error) &&
    (preview.isError ||
      Boolean(
        facts &&
          [...facts.gone, ...facts.stays, ...facts.stops].some(
            ({ count }) => count === null,
          ),
      ));
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!incomplete) {
      setTries(0);
      return;
    }
    const timer = setTimeout(
      () => void refetch().finally(() => setTries((count) => count + 1)),
      Math.min(1000 * 2 ** tries, LONGEST_PAUSE_MS),
    );
    return () => clearTimeout(timer);
  }, [incomplete, tries, refetch]);
  return preview;
}

function DeletionList({
  title,
  lines,
}: {
  title: string;
  lines: readonly ProjectDeletionLine[];
}) {
  const id = useId();
  if (lines.length === 0) return null;
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="project-deletion__title">
        {title}
      </h3>
      <ul className="project-deletion__lines">
        {lines.map(({ count, label, note }) => (
          <li key={label} className="project-deletion__line">
            <span className="project-deletion__count">{count ?? ''}</span>{' '}
            <span>
              {count === null
                ? `${label.charAt(0).toUpperCase()}${label.slice(1)}`
                : label}
              {(note || count === null) && (
                <span className="project-deletion__note">
                  {count === null ? 'Station couldn’t count these yet' : note}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ProjectDeletionSummary({
  preview,
}: {
  preview: ReturnType<typeof useProjectDeletionPreviewQuery>;
}) {
  const facts = preview.data && describeProjectDeletion(preview.data);
  const previewMissing = isNotFound(preview.error);
  const refusal = projectDeletionRefusal(preview.data?.channels);
  if (refusal)
    return (
      <p className="station-dialog__message" role="status">
        {refusal}
      </p>
    );
  return facts ? (
    <div className="project-deletion">
      <DeletionList title="Gone for good" lines={facts.gone} />
      <div className="project-deletion__side">
        <DeletionList title="Stays" lines={facts.stays} />
        <DeletionList title="Stops" lines={facts.stops} />
      </div>
    </div>
  ) : preview.isError && !previewMissing ? (
    <p className="editor-error">
      Station couldn’t count what this removes. It’s trying again.
    </p>
  ) : previewMissing ? (
    <p className="station-dialog__message">
      Removes everything saved with the Project, such as documents, memory notes
      and Library files. This Station can’t count them. Tasks, chats, the
      checkout, pushed branches and pull requests stay.
    </p>
  ) : (
    <p className="project-lifecycle__status" role="status">
      Counting what this removes…
    </p>
  );
}

export function ProjectDeletionPreviewDetails({ slug }: { slug: string }) {
  const preview = useDeletionCounts(slug, true);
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
  const preview = useDeletionCounts(slug, open);
  // The tick is for these counts. If they change, it has to be set again.
  const shown = preview.data ? JSON.stringify(preview.data) : 'uncounted';
  const [accepted, setAccepted] = useState<string | null>(null);
  const counting = !preview.data && !preview.isError;
  const refusal = projectDeletionRefusal(preview.data?.channels);
  const needsTick =
    !counting &&
    !refusal &&
    (!preview.data ||
      projectDeletionHasContent(describeProjectDeletion(preview.data)));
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
      title={refusal ? `“${name}” can’t be deleted now` : `Delete “${name}”?`}
      size="lg"
      overlayClassName="responsive-sheet"
      message={refusal ? '' : 'This can’t be undone.'}
      details={
        <>
          <ProjectDeletionSummary preview={preview} />
          {needsTick && (
            <div className="project-lifecycle__accept">
              <Checkbox
                checked={accepted === shown}
                disabled={deleteMutation.isPending}
                onChange={(checked) => setAccepted(checked ? shown : null)}
              >
                Delete all of this for good
              </Checkbox>
            </div>
          )}
        </>
      }
      confirmLabel="Delete Project"
      confirmDisabled={counting || (needsTick && accepted !== shown)}
      variant="danger"
      pending={deleteMutation.isPending}
      error={deleteError}
      cancelLabel={refusal ? 'Close' : 'Cancel'}
      onConfirm={refusal ? undefined : () => void deleteProject()}
      onCancel={() => {
        setDeleteError(null);
        setAccepted(null);
        onClose();
      }}
    />
  );
}
