import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import type { useProjectSettingsCapabilities } from '../../hooks/useProjectSettingsCapabilities';
import type { useInstalledAppPlacements } from './useInstalledAppPlacements';

export type Placement = ReturnType<
  typeof useInstalledAppPlacements
>['placement'] & {
  projectSettings: ReturnType<typeof useProjectSettingsCapabilities>;
};

function ReadState({
  read,
  thing,
}: {
  read: { isError: boolean; isPending: boolean; refetch: () => unknown };
  thing: string;
}) {
  if (read.isError)
    return (
      <ErrorState
        variant="compact"
        title={`Couldn't load ${thing}`}
        onRetry={() => void read.refetch()}
      />
    );
  if (read.isPending)
    return <SkeletonBlock count={1} label={`Loading ${thing}`} />;
  return null;
}

export type ProjectViews = ReturnType<
  typeof useInstalledAppPlacements
>['projectViews'];

export function InstalledAppViews({
  placement,
  projectViews,
}: {
  placement?: Placement;
  projectViews: ProjectViews;
}) {
  return (
    <>
      {placement && (
        <ViewChoices placement={placement} hasViews={!!projectViews.length} />
      )}
      {projectViews.map((view) => (
        <div key={view.slug} className="plugins__launch">
          <span>
            {view.name}
            {projectViews.length > 1 && ` · ${view.slug}`}
          </span>
          <Button onClick={view.open}>Open in {view.projectName}</Button>
        </div>
      ))}
    </>
  );
}

function ViewChoices({
  placement,
  hasViews,
}: {
  placement: Placement;
  hasViews: boolean;
}) {
  const { current, personal, list, projects, target, layouts, choose } =
    placement;
  if (!current)
    return (
      <ErrorState
        variant="compact"
        title="Connect to this Station to see your views"
      />
    );
  return (
    <>
      <ReadState read={personal} thing="your personal views" />
      {list && <ReadState read={list} thing="projects" />}
      {list && (
        <ReadState
          read={placement.projectSettings}
          thing="project view options"
        />
      )}
      {projects.length > 1 && (
        <div className="plugins__launch">
          <span>Project views</span>
          <ChoiceMenu
            label="Project views"
            value={target?.id ?? ''}
            placeholder="Choose a project"
            options={projects.map(({ id, name }) => ({ id, label: name }))}
            onChange={choose}
          />
        </div>
      )}
      {layouts && target && (
        <ReadState read={layouts} thing={`views in ${target.name}`} />
      )}
      {layouts?.isSuccess && target && !hasViews && (
        <Empty
          variant="compact"
          label={`No views for this app in ${target.name}.`}
        />
      )}
    </>
  );
}
