import { useAvailableProjectLayoutsQuery } from '@kontourai/station-sdk';
import { Fragment, type RefObject } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useScopedProjectQuery } from '../../contexts/ProjectsContext';
import { useProjectSettingsCapabilities } from '../../hooks/useProjectSettingsCapabilities';
import { Button } from '../Button';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { AppViewPickerSurface } from './AppViewPickerSurface';
import { AppViewRow } from './AppViewRow';
import { appViewOffers, type InstalledApp } from './app-view-model';
import { useAddAppView } from './useAddAppView';
import { useAppProjectLayouts, useAppProjects } from './useAppProjectLayouts';

function ProjectOffer({
  app,
  project,
  onAdded,
}: {
  app: InstalledApp;
  project: { id: string; slug: string; name: string };
  onAdded(projectSlug: string, viewSlug: string): void;
}) {
  const scope = useHostRequestAuthorityScope();
  const layouts = useAppProjectLayouts(project);
  const detail = useScopedProjectQuery(project.slug);
  const catalog = useAvailableProjectLayoutsQuery();
  const write = useAddAppView(project.slug);
  const views = layouts.data?.filter((row) => row.plugin === app.name) ?? [];
  if (layouts.isError || detail.isError || (!views.length && catalog.isError))
    return (
      <ErrorState
        variant="compact"
        title={`Couldn't load views in ${project.name}`}
        action={
          <Button
            onClick={() => {
              void layouts.refetch();
              void detail.refetch();
              void catalog.refetch();
            }}
          >
            Retry
          </Button>
        }
      />
    );
  if (layouts.isPending || detail.isPending || detail.isPlaceholderData)
    return <SkeletonBlock count={1} label="Loading views" />;
  if (views.length)
    return views.map((view) => (
      <Fragment key={view.slug}>
        <AppViewRow
          name={`${project.name} · ${view.name}${views.length > 1 ? ` · ${view.slug}` : ''}`}
          state="Open"
          disabled={write.pending}
          onClick={() => {
            if (scope?.isCurrent()) onAdded(project.slug, view.slug);
          }}
        />
        {detail.isSuccess &&
          detail.data?.views?.hidden?.includes(view.slug) && (
            <AppViewRow
              name={`Show ${view.name} in project tabs`}
              state="Show"
              notice={write.notice}
              disabled={write.pending}
              onClick={() => {
                void write.show(view.slug).then((slug) => {
                  if (slug) onAdded(project.slug, slug);
                });
              }}
            />
          )}
      </Fragment>
    ));
  if (catalog.isPending)
    return <SkeletonBlock count={1} label="Loading views" />;
  const offer = appViewOffers([app], catalog.data ?? [], [])[0];
  const canAdd = offer.state === 'add';
  return (
    <AppViewRow
      name={project.name}
      notice={write.notice}
      state={canAdd ? 'Add' : 'Not for projects'}
      disabled={write.pending}
      onClick={
        canAdd
          ? () => {
              void write.add(offer)?.then((result) => {
                if (result) onAdded(project.slug, result);
              });
            }
          : undefined
      }
    />
  );
}

export default function AddAppToProjectMenu({
  app,
  onAdded,
  onClose,
  presentation,
  anchorRef,
}: {
  app: InstalledApp;
  presentation: 'menu' | 'sheet';
  anchorRef?: RefObject<HTMLElement | null>;
  onAdded(projectSlug: string, viewSlug: string): void;
  onClose(): void;
}) {
  const scope = useHostRequestAuthorityScope();
  const capability = useProjectSettingsCapabilities(
    scope?.apiBase,
    !!scope?.isCurrent(),
  );
  const { list: projects, projects: destinations } = useAppProjects(
    !!scope?.isCurrent(),
  );
  return (
    <AppViewPickerSurface
      anchorRef={presentation === 'menu' ? anchorRef : undefined}
      title={`Add ${app.displayName ?? app.name} to a project`}
      closeLabel="Close projects"
      onClose={onClose}
    >
      {!scope?.isCurrent() ? (
        <ErrorState title="Connect to this Station to see projects" />
      ) : capability.isError || projects.isError ? (
        <ErrorState
          title="Couldn't load projects"
          action={
            <Button
              onClick={() => {
                void capability.refetch();
                void projects.refetch();
              }}
            >
              Retry
            </Button>
          }
        />
      ) : capability.isPending ||
        projects.isPending ||
        projects.isPlaceholderData ? (
        <SkeletonBlock count={2} label="Loading projects" />
      ) : capability.data?.views !== true ? (
        <p className="editor-hint">Update Station to manage project views.</p>
      ) : !destinations.length ? (
        <Empty
          variant="compact"
          label="Create a project to add this app to it."
        />
      ) : (
        destinations.map((project) => (
          <ProjectOffer
            key={JSON.stringify([scope.authorityKey, project.id, app.name])}
            app={app}
            project={project}
            onAdded={onAdded}
          />
        ))
      )}
    </AppViewPickerSurface>
  );
}
