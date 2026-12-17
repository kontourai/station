import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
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
      description="Rehearse this Project’s blueprint and answer its gates yourself."
      actions={
        mode.kind === 'list' && !unsupported ? (
          <Button variant="primary" onClick={() => setMode({ kind: 'new' })}>
            New rehearsal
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
              label="Start your first rehearsal"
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
