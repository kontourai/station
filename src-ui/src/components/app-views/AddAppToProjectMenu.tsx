import {
  useAvailableProjectLayoutsQuery,
  useProjectLayoutsQuery,
} from '@kontourai/station-sdk';
import { readProjectSettingsCapabilities } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import type { RefObject } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  useScopedProjectQuery,
  useScopedProjectsQuery,
} from '../../contexts/ProjectsContext';
import { Button } from '../Button';
import { ErrorState, SkeletonBlock } from '../state';
import { INSTALL_WORDS, WriteOutcome } from '../WriteOutcome';
import { AppViewPickerSurface } from './AppViewPickerSurface';
import { AppViewRow } from './AppViewRow';
import { appViewOffers, type InstalledApp } from './app-view-model';
import { useAddAppView } from './useAddAppView';

function ProjectOffer({
  app,
  project,
  onAdded,
}: {
  app: InstalledApp;
  project: { slug: string; name: string };
  onAdded(projectSlug: string, viewSlug: string): void;
}) {
  const layouts = useProjectLayoutsQuery(project.slug);
  const detail = useScopedProjectQuery(project.slug);
  const catalog = useAvailableProjectLayoutsQuery();
  const write = useAddAppView(project.slug);
  const offer = appViewOffers([app], catalog.data ?? [], layouts.data ?? [])[0];
  const view = layouts.data?.find(
    (row: { plugin?: string }) => row.plugin === app.name,
  );
  const hidden = view && detail.data?.views?.hidden?.includes(view.slug);
  if (layouts.isError || detail.isError || catalog.isError)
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
  if (layouts.isPending || detail.isPending || catalog.isPending)
    return <SkeletonBlock count={1} label="Loading views" />;
  const canAdd = offer.state === 'add' || !!hidden;
  return (
    <>
      <AppViewRow
        name={project.name}
        state={
          hidden
            ? 'Show'
            : offer.state === 'added'
              ? 'Added'
              : canAdd
                ? 'Add'
                : 'Not for projects'
        }
        disabled={write.pending}
        onClick={
          canAdd
            ? () => {
                const attempt = hidden
                  ? write.show(view.slug)
                  : write.add(offer);
                void attempt?.then((result) => {
                  if (result.ok && result.result)
                    onAdded(project.slug, result.result);
                });
              }
            : undefined
        }
      />
      <WriteOutcome
        state={write.state}
        words={INSTALL_WORDS}
        onCheck={() => void write.check()}
        onRetry={() => void write.retry()}
      />
    </>
  );
}

// UNWIRED(#6096): Apps uses this picker when its project-view action lands.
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
  const projects = useScopedProjectsQuery();
  const scope = useHostRequestAuthorityScope();
  const capability = useQuery({
    queryKey: ['project-settings-capabilities', scope?.apiBase],
    queryFn: () => readProjectSettingsCapabilities(scope!.apiBase),
    enabled: !!scope?.isCurrent(),
  });
  return (
    <AppViewPickerSurface
      anchorRef={presentation === 'menu' ? anchorRef : undefined}
      title={`Add ${app.displayName ?? app.name} to a project`}
      closeLabel="Close projects"
      onClose={onClose}
    >
      {capability.isError || projects.isError ? (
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
      ) : capability.isPending || projects.isPending ? (
        <SkeletonBlock count={2} label="Loading projects" />
      ) : capability.data?.views !== true ? (
        <p className="editor-hint">
          Update Station on this computer to manage project views.
        </p>
      ) : (
        (projects.data ?? [])
          .filter(
            (project) =>
              !('kind' in project && project.kind === 'member-project'),
          )
          .map((project) => (
            <ProjectOffer
              key={project.slug}
              app={app}
              project={project}
              onAdded={onAdded}
            />
          ))
      )}
    </AppViewPickerSurface>
  );
}
