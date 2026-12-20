import type {
  ProjectLifecycle,
  ProjectLifecycleAction,
  ProjectLifecycleResult,
} from '@kontourai/station-contracts/project-lifecycle';
import { useProjectLifecycleMutation } from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { userFacingErrorMessage } from '../../utils/errorText';
import { ProjectDeleteConfirm } from './ProjectDeleteConfirm';
import './ProjectLifecycleSection.css';

export { deletionPreviewLines } from './ProjectDeleteConfirm';

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** What a finished Pause or Archive did, in one line. */
export function lifecycleResultSummary(result: ProjectLifecycleResult): string {
  if (!result.lifecycle) return 'Project is active again.';
  const verb = result.lifecycle.state === 'paused' ? 'Paused' : 'Archived';
  if (result.interrupted === 0) return `${verb}. Nothing was running.`;
  const stopped = `${verb}. Stopped ${plural(result.interrupted, 'running chat')}.`;
  return result.stillRunning > 0
    ? `${stopped} ${plural(result.stillRunning, 'chat')} still finishing.`
    : stopped;
}

/** A Station without the route answers 404 (`StationHttpError.status`). */
function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { status?: unknown }).status === 404
  );
}

function lifecycleErrorText(error: unknown): string {
  return isNotFound(error)
    ? 'This Station needs an update to pause or archive Projects.'
    : userFacingErrorMessage(error);
}

export function ProjectLifecycleSection({
  slug,
  name,
  lifecycle,
  pauseArchiveEnabled = true,
  onDeleted,
}: {
  slug: string;
  name: string;
  lifecycle: ProjectLifecycle | undefined;
  /**
   * The `project-pause-archive` preview controls Pause. A paused Project still offers Resume.
   */
  pauseArchiveEnabled?: boolean;
  onDeleted: () => void;
}) {
  const lifecycleMutation = useProjectLifecycleMutation(slug);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  const state = lifecycle?.state;

  async function run(action: ProjectLifecycleAction) {
    setOutcome(null);
    try {
      setOutcome(
        lifecycleResultSummary(await lifecycleMutation.mutateAsync(action)),
      );
    } catch {
      // The mutation's error renders below.
    }
  }

  return (
    <>
      <PageSection
        id="section-danger"
        className="project-settings__section"
        title={
          pauseArchiveEnabled || state === 'paused'
            ? 'Pause, archive, delete'
            : 'Archive and delete'
        }
        tone="danger"
      >
        {(pauseArchiveEnabled || state === 'paused') && (
          <PageRow
            label={state === 'paused' ? 'Resume' : 'Pause'}
            description={
              state === 'paused'
                ? 'Chats here accept messages and schedules run again.'
                : 'Stops every running chat here and holds its schedules until you resume.'
            }
            control={
              <Button
                variant={state === 'paused' ? 'primary' : 'secondary'}
                disabled={lifecycleMutation.isPending || state === 'archived'}
                onClick={() =>
                  void run(state === 'paused' ? 'resume' : 'pause')
                }
              >
                {state === 'paused' ? 'Resume' : 'Pause'}
              </Button>
            }
          />
        )}
        <PageRow
          label={state === 'archived' ? 'Unarchive' : 'Archive'}
          description={
            state === 'archived'
              ? 'Returns it to the sidebar, active.'
              : 'Pauses it and hides it from the sidebar.'
          }
          control={
            <Button
              variant="secondary"
              disabled={lifecycleMutation.isPending}
              onClick={() =>
                void run(state === 'archived' ? 'unarchive' : 'archive')
              }
            >
              {state === 'archived' ? 'Unarchive' : 'Archive'}
            </Button>
          }
        />
        {lifecycleMutation.isPending && (
          <p className="project-lifecycle__status" role="status">
            Stopping running chats…
          </p>
        )}
        {outcome && !lifecycleMutation.isPending && (
          <p className="project-lifecycle__status" role="status">
            {outcome}
          </p>
        )}
        {lifecycleMutation.error && (
          <p className="editor-error" role="alert">
            {lifecycleErrorText(lifecycleMutation.error)}
          </p>
        )}
        <PageRow
          label="Delete"
          description="Removes the Project. This cannot be undone."
          control={
            <Button variant="danger" onClick={() => setDeleteOpen(true)}>
              Delete Project
            </Button>
          }
        />
      </PageSection>

      <ProjectDeleteConfirm
        slug={slug}
        name={name}
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onDeleted={onDeleted}
      />
    </>
  );
}
