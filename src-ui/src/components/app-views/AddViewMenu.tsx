import {
  useAvailableProjectLayoutsQuery,
  usePluginsQuery,
  useProjectLayoutsQuery,
} from '@kontourai/station-sdk';
import { readProjectSettingsCapabilities } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useScopedProjectQuery } from '../../contexts/ProjectsContext';
import { Button } from '../Button';
import { PageRow } from '../PageRow';
import { PageSection } from '../PageSection';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { AppViewRow } from './AppViewRow';
import {
  type AppViewOffer,
  appViewOffers,
  projectViewRows,
} from './app-view-model';
import { useAddAppView } from './useAddAppView';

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
  const write = useAddAppView(project.slug);
  const rows = projectViewRows(layouts.data ?? [], detail.data?.views);
  const offers = appViewOffers(
    apps.data ?? [],
    catalog.data ?? [],
    layouts.data ?? [],
  ).filter((offer) => offer.state !== 'added');

  async function add(offer: AppViewOffer) {
    if (beforeWrite && !(await beforeWrite())) return;
    const result = await write.add(offer);
    if (result && onOpenView) {
      onClose();
      onOpenView(result);
    }
  }
  async function show(slug: string) {
    if (beforeWrite && !(await beforeWrite())) return;
    const result = await write.show(slug);
    if (result) {
      onClose();
      onOpenView?.(slug);
    }
  }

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
              <AppViewRow
                key={row.slug}
                name={row.label}
                notice={
                  write.target?.kind === 'show' &&
                  write.target.slug === row.slug
                    ? write.notice
                    : null
                }
                state={row.hidden ? 'Show' : 'Shown'}
                onClick={row.hidden ? () => void show(row.slug) : undefined}
                disabled={write.pending || !canUpdateViews}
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
            <AppViewRow
              key={offer.appId}
              name={offer.name}
              notice={
                write.target?.kind === 'add' && write.target.app === offer.appId
                  ? write.notice
                  : null
              }
              icon={offer.icon}
              state={offer.state === 'add' ? 'Add' : 'Not for projects'}
              onClick={
                offer.state === 'add' ? () => void add(offer) : undefined
              }
              disabled={write.pending || !canUpdateViews || !layouts.isSuccess}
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
