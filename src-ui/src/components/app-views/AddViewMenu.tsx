import {
  useAvailableProjectLayoutsQuery,
  usePluginsQuery,
  useProjectLayoutsQuery,
} from '@kontourai/station-sdk';
import { readProjectSettingsCapabilities } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { type ComponentProps, type RefObject, useRef } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useScopedProjectQuery } from '../../contexts/ProjectsContext';
import { Button } from '../Button';
import { PageRow } from '../PageRow';
import { PageSection } from '../PageSection';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { AppViewRow } from './AppViewRow';
import { appViewOffers, projectViewRows } from './app-view-model';
import { useAddAppView } from './useAddAppView';

/** One view with a write of its own, so that no other row waits for it. */
function ViewRow({
  projectSlug,
  turn,
  beforeWrite,
  action,
  onDone,
  disabled,
  ...row
}: Pick<
  ComponentProps<typeof AppViewRow>,
  'name' | 'icon' | 'state' | 'disabled'
> & {
  projectSlug: string;
  turn: RefObject<Promise<unknown>>;
  beforeWrite?: () => Promise<boolean>;
  action?: (
    write: ReturnType<typeof useAddAppView>,
  ) => Promise<string | undefined> | undefined;
  onDone: (slug: string) => void;
}) {
  const write = useAddAppView(projectSlug, turn);
  async function press() {
    if (beforeWrite && !(await beforeWrite())) return;
    const slug = await action?.(write);
    if (slug) onDone(slug);
  }
  return (
    <AppViewRow
      {...row}
      notice={write.notice}
      disabled={disabled || write.pending}
      onClick={action && (() => void press())}
    />
  );
}

export default function AddViewMenu({
  project,
  mode,
  beforeWrite,
  onOpenView,
  onClose,
}: {
  project: { slug: string; name: string };
  mode: 'all' | 'apps-only';
  beforeWrite?: () => Promise<boolean>;
  onOpenView?(slug: string): void;
  onClose(): void;
}) {
  const scope = useHostRequestAuthorityScope();
  const capability = useQuery({
    queryKey: ['project-settings-capabilities', scope?.apiBase],
    queryFn: () => readProjectSettingsCapabilities(scope!.apiBase),
    enabled: !!scope?.isCurrent(),
  });
  const canUpdateViews = capability.data?.views === true;
  const layouts = useProjectLayoutsQuery(project.slug);
  const detail = useScopedProjectQuery(project.slug);
  const apps = usePluginsQuery();
  const catalog = useAvailableProjectLayoutsQuery();
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  const rows = projectViewRows(layouts.data ?? [], detail.data?.views);
  const offers = appViewOffers(
    apps.data ?? [],
    catalog.data ?? [],
    layouts.data ?? [],
  ).filter((offer) => offer.state !== 'added');

  function opened(slug: string, close: boolean) {
    if (close) onClose();
    onOpenView?.(slug);
  }
  const shared = { projectSlug: project.slug, turn, beforeWrite };

  return (
    <>
      {layouts.isError || detail.isError ? (
        <ErrorState
          variant="compact"
          title="Couldn't open views"
          action={
            <Button
              onClick={() => {
                void layouts.refetch();
                void detail.refetch();
              }}
            >
              Retry
            </Button>
          }
        />
      ) : layouts.isPending || detail.isPending ? (
        <SkeletonBlock count={1} label="Loading views" />
      ) : (
        mode === 'all' && (
          <PageSection>
            {rows.map((row) => (
              <ViewRow
                key={row.slug}
                {...shared}
                name={row.label}
                state={row.hidden ? 'Show' : 'Shown'}
                action={
                  row.hidden ? (write) => write.show(row.slug) : undefined
                }
                onDone={() => opened(row.slug, true)}
                disabled={!canUpdateViews}
              />
            ))}
          </PageSection>
        )
      )}
      <PageSection title={mode === 'all' ? 'Add one of your apps' : undefined}>
        {apps.isError || catalog.isError ? (
          <ErrorState
            variant="compact"
            title="Couldn't load your apps"
            action={
              <Button
                onClick={() => {
                  void apps.refetch();
                  void catalog.refetch();
                }}
              >
                Retry
              </Button>
            }
          />
        ) : apps.isPending || catalog.isPending ? (
          <SkeletonBlock count={1} label="Loading apps" />
        ) : offers.length ? (
          offers.map((offer) => (
            <ViewRow
              key={offer.appId}
              {...shared}
              name={offer.name}
              icon={offer.icon}
              state={offer.state === 'add' ? 'Add' : 'Not for projects'}
              action={
                offer.state === 'add' ? (write) => write.add(offer) : undefined
              }
              onDone={(slug) => opened(slug, onOpenView !== undefined)}
              disabled={!canUpdateViews || !layouts.isSuccess}
            />
          ))
        ) : (
          <Empty
            variant="compact"
            label="None of your apps has a project view yet."
          />
        )}
        {!canUpdateViews && (
          <p className="editor-hint">Update Station to manage project views.</p>
        )}

        <PageRow
          to="/apps/discover?opens=project-view"
          title="Find apps with a project view"
        />
      </PageSection>
    </>
  );
}
