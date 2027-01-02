import type {
  ProjectWorkFacts,
  ProjectWorkTask,
} from '@kontourai/station-contracts/work-follow-up';
import {
  getProjectWorkFacts,
  openProjectWorkTask,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { ErrorState, SkeletonList } from '../../components/state';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { ReviewDestination } from './ReviewDestination';
import type { ReviewScope } from './WorkReview';
import { WorkReviewResult } from './WorkReviewResult';
import type { ReviewView } from './work-review-model';

interface Props {
  scope: ReviewScope;
  view: ReviewView;
  change: (patch: Partial<ReviewView>) => void;
  packageDigest: string;
  refreshSelection?: () => void;
  name?: string;
  onNavigate?: () => void;
}

type Reading = { facts: ProjectWorkFacts[] } | { error: string } | undefined;

function failure(error: unknown) {
  if (error instanceof StationHttpError) {
    if (error.status === 401 || error.status === 403)
      return 'Access denied. Check your Station account.';
    if (error.status === 409)
      return 'Project work changed. Refresh to check again.';
  }
  return 'Check Project access and the Work map preview, or update Station.';
}

export function ReviewObservation(props: Props) {
  const [generation, refresh] = useState(0);
  return (
    <Observation
      key={generation}
      {...props}
      refresh={() => {
        props.refreshSelection?.();
        refresh((g) => g + 1);
      }}
    />
  );
}

function Observation({
  scope,
  view,
  change,
  packageDigest,
  name,
  onNavigate,
  refresh,
}: Props & { refresh: () => void }) {
  const { navigate } = useNavigationActions();
  const [reading, setReading] = useState<Reading>();
  const [opening, setOpening] = useState(false);
  const action = useRef<AbortController | null>(null);
  const [projects] = useState(view.projects);
  // A private observation lives only in this mount. A failed read in either Project
  // withdraws the whole comparison, including any previous proposal.
  useEffect(() => {
    const request = new AbortController();
    function hide() {
      if (!document.hidden) return;
      request.abort();
      action.current?.abort();
      setReading({ error: 'Refresh to check access after returning.' });
    }
    document.addEventListener('visibilitychange', hide);
    if (document.hidden) hide();
    else
      Promise.all(
        projects.map(({ id, slug }) =>
          getProjectWorkFacts(
            scope,
            { projectId: id, projectSlug: slug, audience: 'private' },
            { limit: 50, signal: request.signal },
          ),
        ),
      ).then(
        (facts) => {
          if (!request.signal.aborted && scope.isCurrent())
            setReading({ facts });
        },
        (error) => {
          if (!request.signal.aborted) setReading({ error: failure(error) });
        },
      );
    return () => {
      request.abort();
      action.current?.abort();
      document.removeEventListener('visibilitychange', hide);
    };
  }, [projects, scope]);

  async function open(facts: ProjectWorkFacts, task: ProjectWorkTask) {
    const controller = new AbortController();
    action.current = controller;
    setOpening(true);
    try {
      await openProjectWorkTask(scope, facts, task, controller.signal);
      if (!controller.signal.aborted && scope.isCurrent()) {
        onNavigate?.();
        navigate(`/tasks/${encodeURIComponent(task.taskId)}`, {
          taskView: 'conversation',
        });
      }
    } catch {
      setReading({
        error: 'Task changed or unavailable. Refresh to check access.',
      });
    } finally {
      setOpening(false);
    }
  }
  if (!reading) return <SkeletonList label="Loading blocked Tasks" count={3} />;
  if ('error' in reading)
    return (
      <ErrorState
        title="Review unavailable"
        description={reading.error}
        action={<Button onClick={refresh}>Refresh</Button>}
      />
    );
  return (
    <>
      <div>
        <Button onClick={refresh}>Refresh</Button>
      </div>
      {view.projects.map(({ id, slug }) => {
        const facts = reading.facts.find((f) => f.projectId === id)!;
        return (
          <section key={id} aria-label={slug}>
            <h3>{slug}</h3>
            <WorkReviewResult
              facts={facts}
              view={view}
              packageDigest={packageDigest}
              pending={opening}
              open={(task) => void open(facts, task)}
              showAll={() => change({ rankedOnly: false })}
            />
          </section>
        );
      })}
      <ReviewDestination
        scope={scope}
        view={view}
        change={change}
        name={name}
        onNavigate={onNavigate}
      />
    </>
  );
}
