import { OPEN_FACTORY_RUNS_PREVIEW_ID } from '@kontourai/station-contracts/open-factory-run';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { ErrorState, SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { OpenFactoryRunDetail } from '../project-settings/OpenFactoryRunDetail';
import { RehearsalLimits } from '../project-settings/OpenFactoryRunParts';
import {
  listOpenFactoryRuns,
  OpenFactoryRunRequestError,
  openFactoryRunKeys,
} from '../project-settings/openFactoryRunClient';
import '../project-settings/OpenFactoryRuns.css';

/**
 * createdBy is only a discovery hint. The authorized run list must
 * independently match both the Task id and its creation timestamp.
 */
export function TaskOpenFactoryRunPanel({
  task,
  projectId,
  visible,
}: {
  task: Pick<
    TaskRecord,
    'id' | 'createdBy' | 'createdAt' | 'title' | 'projectId'
  >;
  projectId: string;
  visible: boolean;
}) {
  const authority = useHostRequestAuthorityScope();
  const previewOn = useSurfaceVisibilityFlags().has(
    OPEN_FACTORY_RUNS_PREVIEW_ID,
  );
  const [asked, setAsked] = useState(false);
  const headingId = useId();
  const candidate = task.createdBy === 'open-factory';
  const show = candidate && !!authority && visible && (previewOn || asked);
  const read = useQuery({
    queryKey: authority
      ? openFactoryRunKeys.list(authority, projectId)
      : ['open-factory-runs', 'no-authority'],
    enabled: show,
    gcTime: 0,
    refetchOnMount: 'always',
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) => {
      if (!authority) throw new Error('No Station connection.');
      return listOpenFactoryRuns(authority, projectId, signal);
    },
  });
  if (!candidate || !authority || !visible) return null;
  const run =
    show && read.isSuccess && !read.isFetching
      ? read.data.find(
          (entry) =>
            entry.taskId === task.id && entry.taskCreatedAt === task.createdAt,
        )
      : undefined;
  const explicit = !previewOn;
  // With the preview on, a Task that turns out not to be a run shows nothing.
  if (!explicit && read.isSuccess && !read.isFetching && !run) return null;
  if (
    !explicit &&
    read.error instanceof OpenFactoryRunRequestError &&
    read.error.kind === 'unsupported'
  )
    return null;
  return (
    <section
      className="task-workspace__section open-factory-run"
      aria-labelledby={headingId}
    >
      <h3 id={headingId} className="task-workspace__section-title">
        Factory run
      </h3>
      {explicit && !asked && (
        <div className="open-factory-run__row">
          <span className="open-factory-run__muted">
            Factory runs are off. You can still read this Task’s run to cancel
            it or revoke its access.
          </span>
          <Button size="sm" onClick={() => setAsked(true)}>
            Show run
          </Button>
        </div>
      )}
      {show && read.isFetching && (
        <SkeletonList count={1} label="Reading the factory run" />
      )}
      {show && read.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t read the factory run"
          description={
            read.error instanceof OpenFactoryRunRequestError
              ? read.error.description
              : 'Station could not read factory runs. Try again.'
          }
          action={
            <Button
              disabled={read.isFetching}
              onClick={() => void read.refetch()}
            >
              Retry
            </Button>
          }
        />
      )}
      {explicit && asked && read.isSuccess && !read.isFetching && !run && (
        <p className="open-factory-run__muted">
          No factory run you can open uses this Task.
        </p>
      )}
      {run && (
        <>
          <RehearsalLimits />
          <OpenFactoryRunDetail
            authority={authority}
            projectId={projectId}
            runId={run.id}
            previewOn={previewOn}
          />
        </>
      )}
    </section>
  );
}
