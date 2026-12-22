import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSection } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { Tag } from '../../components/Tag';
import { useNavigation } from '../../contexts/NavigationContext';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';
import { OpenFactoryRehearsalSetup } from './OpenFactoryRehearsalSetup';
import { OpenFactoryRunDetail } from './OpenFactoryRunDetail';
import {
  RehearsalLimits,
  runBadge,
  SupportMatrix,
  short,
} from './OpenFactoryRunParts';
import {
  listOpenFactoryRuns,
  OpenFactoryRunRequestError,
  openFactoryRunKeys,
  readFactoryPolicy,
  updateFactoryPolicy,
} from './openFactoryRunClient';
import './OpenFactoryRuns.css';

type Mode = { kind: 'list' } | { kind: 'new' } | { kind: 'run'; runId: string };

/**
 * Project settings → Factory runs, mounted only while the `open-factory-runs`
 * preview is on and this section is open. It reads this Project's runs when
 * opened; nothing reads in the background. Every value is shown as text.
 */
export function ProjectOpenFactoryRunsSection({
  projectId,
  authority,
  initialRunId = null,
}: {
  projectId: string;
  authority: ApiRequestScope;
  initialRunId?: string | null;
}) {
  const { navigate } = useNavigation();
  const [mode, setMode] = useState<Mode>(
    initialRunId ? { kind: 'run', runId: initialRunId } : { kind: 'list' },
  );
  const [remove, setRemove] = useState(false);
  const policy = useQuery({
    queryKey: [...openFactoryRunKeys.list(authority, projectId), 'policy'],
    queryFn: ({ signal }) => readFactoryPolicy(authority, projectId, signal),
    enabled: mode.kind === 'list',
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const clear = useMutation({
    mutationFn: (runId: string) =>
      updateFactoryPolicy(authority, projectId, null, runId),
    onSuccess: () => {
      setRemove(false);
      void policy.refetch();
    },
  });
  const runs = useQuery({
    queryKey: openFactoryRunKeys.list(authority, projectId),
    enabled: mode.kind === 'list',
    gcTime: 0,
    refetchOnMount: 'always',
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) => listOpenFactoryRuns(authority, projectId, signal),
  });
  const unsupported =
    runs.error instanceof OpenFactoryRunRequestError &&
    (runs.error.kind === 'unsupported' || runs.error.kind === 'preview-off');
  return (
    <PageSection
      id="section-open-factory-runs"
      className="project-settings__section"
      title="Factory runs"
      description="Review this Project’s blueprint and choose how to run its stages."
      actions={
        mode.kind === 'list' && !unsupported ? (
          <Button variant="primary" onClick={() => setMode({ kind: 'new' })}>
            New run
          </Button>
        ) : (
          <Button variant="ghost" onClick={() => setMode({ kind: 'list' })}>
            All runs
          </Button>
        )
      }
    >
      <div className="open-factory-run content-stack">
        <RehearsalLimits />
        {mode.kind === 'list' && !unsupported && policy.isError && (
          <ErrorState
            variant="compact"
            title="Couldn’t check the Task review requirement"
            description="Station could not check whether this Project requires a Task review."
            action={
              <Button
                disabled={policy.isFetching}
                onClick={() => void policy.refetch()}
              >
                Retry check
              </Button>
            }
          />
        )}
        {mode.kind === 'list' && policy.data?.runId && (
          <section className="open-factory-run__group">
            <h4>Task review required</h4>
            <p>
              Dispatch and resume need an approved local run for each Task. This
              applies even if Factory runs are turned off.
            </p>
            <Button
              onClick={() =>
                setMode({ kind: 'run', runId: policy.data.runId! })
              }
            >
              View required review
            </Button>
            <Button variant="ghost" onClick={() => setRemove(true)}>
              Remove requirement…
            </Button>
            <ConfirmModal
              isOpen={remove}
              title="Remove the review requirement?"
              message="You’ll be able to dispatch and resume Tasks in this Project without this review."
              confirmLabel="Remove requirement"
              variant="danger"
              pending={clear.isPending}
              error={
                clear.isError
                  ? 'The requirement may have changed. Refresh and check it again.'
                  : null
              }
              onConfirm={() => clear.mutate(policy.data.runId!)}
              onCancel={() => setRemove(false)}
            />
          </section>
        )}
        {mode.kind !== 'run' && <SupportMatrix />}
        {mode.kind === 'new' && (
          <OpenFactoryRehearsalSetup
            authority={authority}
            projectId={projectId}
            onLaunched={(runId) => setMode({ kind: 'run', runId })}
            onClose={() => setMode({ kind: 'list' })}
          />
        )}
        {mode.kind === 'run' && (
          <OpenFactoryRunDetail
            authority={authority}
            projectId={projectId}
            runId={mode.runId}
            previewOn
            onOpenTask={(taskId) =>
              navigate(`/tasks/${encodeURIComponent(taskId)}`)
            }
          />
        )}
        {mode.kind === 'list' && (runs.isPending || runs.isFetching) && (
          <SkeletonList count={2} label="Reading factory runs" />
        )}
        {mode.kind === 'list' && runs.isError && (
          <ErrorState
            variant="compact"
            title="Couldn’t read factory runs"
            description={
              runs.error instanceof OpenFactoryRunRequestError
                ? runs.error.description
                : 'Station could not read factory runs. Try again.'
            }
            action={
              <Button
                disabled={runs.isFetching}
                onClick={() => void runs.refetch()}
              >
                Retry
              </Button>
            }
          />
        )}
        {mode.kind === 'list' &&
          runs.isSuccess &&
          !runs.isFetching &&
          runs.data.length === 0 && (
            <Empty
              label="Start your first run"
              description="Start one to walk the blueprint and answer its gates."
            />
          )}
        {mode.kind === 'list' &&
          runs.isSuccess &&
          !runs.isFetching &&
          runs.data.length > 0 && (
            <ul className="open-factory-run__list" aria-label="Factory runs">
              {runs.data.map((run) => {
                const badge = runBadge(
                  run.status,
                  run.waitingOn !== null,
                  false,
                );
                return (
                  <li key={run.id} className="open-factory-run__card">
                    <div className="open-factory-run__head">
                      <span className="open-factory-run__name">
                        {run.factoryName}
                      </span>
                      <StatusChip tone={badge.tone}>{badge.label}</StatusChip>
                      {run.waitingOn && <Tag>{run.waitingOn}</Tag>}
                    </div>
                    <div className="open-factory-run__row">
                      <span className="open-factory-run__muted">
                        <code title={run.commit}>{short(run.commit)}</code>
                        {` · updated ${relativeTimeAgoFromIso(run.updatedAt)}`}
                      </span>
                      <Button
                        size="sm"
                        onClick={() => setMode({ kind: 'run', runId: run.id })}
                      >
                        Open
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
      </div>
    </PageSection>
  );
}
