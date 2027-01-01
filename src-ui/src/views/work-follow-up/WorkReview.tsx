import type { LayoutConfig } from '@kontourai/station-contracts/layout';
import { getWorkReviewSelection } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { PageFrame } from '../../components/page-frame';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useScopedProjectsQuery } from '../../contexts/ProjectsContext';
import { useStationAnswers } from '../../hooks/useOnline';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { ReviewObservation } from './ReviewObservation';
import {
  type Policy,
  type ProjectRef,
  type ReviewView,
  savedReview,
} from './work-review-model';
import './WorkReview.css';

interface Props {
  projectId?: string;
  projectSlug?: string;
  policy?: Policy;
  presentation?: ReviewView['presentation'];
  saved?: LayoutConfig;
  docked?: boolean;
  onNavigate?: () => void;
}
export type ReviewScope = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;

export default function WorkReview(props: Props) {
  const { saved, projectId, projectSlug, policy, presentation } = props;
  const enabled = useSurfaceVisibilityFlags().has('work-follow-up');
  const scope = useHostRequestAuthorityScope();
  const online = useStationAnswers();
  const { navigate } = useNavigationActions();
  const initial = saved && savedReview(saved);
  const fallback = !enabled
    ? 'Work map is off. Turn it on in settings.'
    : !online
      ? 'Offline. Reconnect to check access.'
      : !scope?.isCurrent()
        ? 'Reconnect to this Station.'
        : saved && !initial
          ? 'This view is incompatible. Open the Task list to choose a Project.'
          : null;
  if (fallback || !scope)
    return (
      <ErrorState
        title="Review unavailable"
        description={fallback ?? undefined}
        action={
          <Button
            onClick={() => {
              props.onNavigate?.();
              navigate('/tasks');
            }}
          >
            All Tasks
          </Button>
        }
      />
    );
  return (
    <PageFrame
      spec={
        saved && !props.docked
          ? { title: saved.name, eyebrow: 'Private view' }
          : null
      }
      routeIdentity={saved?.id ?? 'work-review'}
    >
      <ReviewEditor
        key={JSON.stringify([
          scope.apiBase,
          scope.authorityKey,
          saved?.id,
          saved?.updatedAt,
          projectId,
          projectSlug,
          policy,
          presentation,
        ])}
        {...props}
        scope={scope}
        initial={initial}
      />
    </PageFrame>
  );
}

function ReviewEditor({
  scope,
  initial,
  projectId,
  projectSlug,
  policy,
  presentation,
  saved,
  onNavigate,
}: Props & { scope: ReviewScope; initial?: ReviewView }) {
  const projects = useScopedProjectsQuery();
  const options = projects.data ?? [];
  const requested = options.find((p) =>
    projectId ? p.id === projectId : p.slug === projectSlug,
  );
  const [edited, setEdited] = useState<Partial<ReviewView>>({});
  const useOffer = !initial && !policy && edited.order === undefined;
  const selection = useQuery({
    queryKey: ['work-review-selection', scope.apiBase, scope.authorityKey],
    enabled: useOffer,
    queryFn: ({ signal }) => getWorkReviewSelection(scope, signal),
    gcTime: 0,
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const offer =
    useOffer && selection.isSuccess && !selection.isFetching
      ? selection.data
      : null;
  const source =
    initial || edited.order !== undefined ? null : (policy ?? offer);
  // Keep the offer out of edits so changing presentation never pins a removed rule.
  const view: ReviewView = {
    version: 1,
    projects: requested ? [{ id: requested.id, slug: requested.slug }] : [],
    order: source?.order ?? null,
    presentation: presentation ?? 'compact',
    rankedOnly: false,
    evidence: false,
    ...initial,
    ...edited,
  };
  const change = (fields: Partial<ReviewView>) =>
    setEdited((previous) => ({ ...previous, ...fields }));
  if (projects.isError)
    return (
      <ErrorState
        title="Projects unavailable"
        action={<Button onClick={() => void projects.refetch()}>Retry</Button>}
      />
    );
  if (!projects.data)
    return <SkeletonList count={2} label="Loading Projects" />;
  if (!options.length) return <Empty label="No Projects available" />;
  const [first, second] = view.projects;
  const matches = (ref: ProjectRef) =>
    options.some((p) => p.id === ref.id && p.slug === ref.slug);
  const unavailable = view.projects.some((p) => !matches(p));
  function picker(index: number) {
    const ref = view.projects[index];
    const choices = options
      .filter(
        (p) =>
          p.id !== view.projects[1 - index]?.id &&
          (!ref || matches(ref) || p.id !== ref.id),
      )
      .map((p) => ({ id: p.id, label: p.name || p.slug }));
    if (index) choices.unshift({ id: '', label: 'None' });
    return (
      <ChoiceMenu
        showLabel
        label={index ? 'Second Project' : 'Project'}
        value={ref?.id ?? ''}
        options={choices}
        placeholder={ref ? 'Unavailable' : 'Choose a Project'}
        onChange={(value) => {
          const selected = options.find((p) => p.id === value);
          const refs = [...view.projects];
          if (selected) refs[index] = { id: selected.id, slug: selected.slug };
          else refs.splice(index, 1);
          change({ projects: refs });
        }}
      />
    );
  }
  return (
    <div className="work-review">
      {useOffer && selection.isError ? (
        <ErrorState
          variant="compact"
          title="Suggested ranking unavailable"
          description="Choose a ranking or review Tasks without one."
          action={
            <Button onClick={() => void selection.refetch()}>Retry</Button>
          }
        />
      ) : offer ? (
        <div>
          <h3>{offer.question}</h3>
          <details>
            <summary>
              Suggested by {offer.author} · {offer.version}
            </summary>
            <p>
              {offer.name} · {offer.packageDigest}
            </p>
          </details>
        </div>
      ) : useOffer && selection.isPending ? (
        <SkeletonList count={1} label="Loading suggested ranking" />
      ) : null}
      <p>Read-only · No model use. Each Project is ranked separately.</p>
      <div className="work-review__controls">
        {picker(0)}
        {first && (second || options.length > 1) && picker(1)}
        {second && (
          <Button onClick={() => change({ projects: [second, first] })}>
            Swap Projects
          </Button>
        )}
      </div>
      {unavailable ||
      (!edited.projects &&
        !initial &&
        (projectId || projectSlug) &&
        !requested) ? (
        <ErrorState
          variant="compact"
          title="Project unavailable"
          description="Check access or choose a different Project."
        />
      ) : (
        first && (
          <>
            <div className="work-review__controls">
              <ChoiceMenu<NonNullable<ReviewView['order']> | ''>
                showLabel
                label="Ranking"
                value={view.order ?? ''}
                options={[
                  { id: '', label: 'No ranking' },
                  { id: 'downstream-impact', label: 'Most chats waiting' },
                  { id: 'oldest-first', label: 'Oldest wait first' },
                ]}
                onChange={(order) =>
                  change({ order: order || null, rankedOnly: false })
                }
              />
              <ChoiceMenu<ReviewView['presentation']>
                showLabel
                label="Presentation"
                value={view.presentation}
                options={[
                  { id: 'compact', label: 'Compact list' },
                  { id: 'grouped', label: 'Grouped by rank' },
                ]}
                onChange={(presentation) => change({ presentation })}
              />
              {view.order && (
                <ChoiceMenu
                  showLabel
                  label="Show"
                  value={view.rankedOnly ? 'ranked' : 'all'}
                  options={[
                    { id: 'all', label: 'All blocked Tasks' },
                    { id: 'ranked', label: 'Ranked only' },
                  ]}
                  onChange={(value) =>
                    change({ rankedOnly: value === 'ranked' })
                  }
                />
              )}
              <Button
                aria-pressed={view.evidence}
                onClick={() => change({ evidence: !view.evidence })}
              >
                Expand evidence
              </Button>
            </div>
            {view.order === 'downstream-impact' && (
              <p>
                Counts readable chats waiting on a linked change. Task
                dependencies are unknown.
              </p>
            )}
            <ReviewObservation
              key={JSON.stringify(
                view.projects
                  .map(({ id, slug }) => [id, slug])
                  .sort(([a], [b]) => a.localeCompare(b)),
              )}
              scope={scope}
              view={view}
              change={change}
              name={saved?.name}
              packageDigest={source?.packageDigest ?? ''}
              refreshSelection={
                useOffer ? () => void selection.refetch() : undefined
              }
              onNavigate={onNavigate}
            />
          </>
        )
      )}
    </div>
  );
}
