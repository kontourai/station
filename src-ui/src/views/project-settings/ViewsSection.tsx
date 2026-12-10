import type { ProjectViewPreferences } from '@kontourai/station-contracts/project';
import {
  usePluginsQuery,
  useProjectLayoutsQuery,
} from '@kontourai/station-sdk';
import {
  deleteProjectLayout,
  listProjectLayouts,
} from '@kontourai/station-sdk/client';
import { useRef, useState } from 'react';
import { AppViewPickerSurface } from '../../components/app-views/AppViewPickerSurface';
import { projectViewRows } from '../../components/app-views/app-view-model';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { glyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { useProjectListReorder } from '../../components/project-sidebar/useProjectListReorder';
import { ResponsiveSurfaceActions } from '../../components/ResponsiveDialogSurface';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { Tag } from '../../components/Tag';
import { Toggle } from '../../components/Toggle';
import { DELETE_WORDS, WriteOutcome } from '../../components/WriteOutcome';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import { useIsMobile } from '../../hooks/useIsMobile';

const loadAddViewMenu = () => import('../../components/app-views/AddViewMenu');
const GripGlyph = glyph('M6 3h.1M10 3h.1M6 8h.1M10 8h.1M6 13h.1M10 13h.1');
type View = ReturnType<typeof projectViewRows>[number];

export default function ViewsSection({
  project,
  preferences,
  onChange,
  canUpdateViews,
  onRefresh,
}: {
  project: { name: string; slug: string };
  preferences?: ProjectViewPreferences;
  onChange(value: ProjectViewPreferences): void;
  canUpdateViews: boolean;
  onRefresh(): void;
}) {
  const { slug } = project;
  const scope = useHostRequestAuthorityScope();
  const layouts = useProjectLayoutsQuery(slug);
  const apps = usePluginsQuery();
  const rows = projectViewRows(layouts.data ?? [], preferences);
  const mobile = useIsMobile();
  const [adding, setAdding] = useState(false);
  const addAnchor = useRef<HTMLButtonElement>(null);
  const close = () => setAdding(false);
  const [selected, setSelected] = useState<string>();
  const [removing, setRemoving] = useState<View>();
  const appName = (row: View) =>
    apps.data?.find((app) => app.name === row.appId)?.displayName ??
    row.appId ??
    row.label;
  const write = useConfirmedWrite<string>({
    write: async (viewSlug) => {
      if (!scope?.isCurrent()) throw new Error('Station connection changed.');
      await deleteProjectLayout(scope.apiBase, slug, viewSlug, {
        requestScope: scope,
      });
    },
    readBack: async (viewSlug) => {
      if (!scope?.isCurrent()) return 'unknown';
      const current = await listProjectLayouts(scope.apiBase, slug, {
        requestScope: scope,
      });
      return current.some(
        (layout: { slug: string }) => layout.slug === viewSlug,
      )
        ? 'absent'
        : 'applied';
    },
    onSaved: () => {
      setRemoving(undefined);
      void layouts.refetch();
      onRefresh();
    },
  });
  const { rowReorderProps, announcement } = useProjectListReorder(
    rows.map((row) => row.slug),
    (order) =>
      onChange({
        ...preferences,
        order: [
          ...order,
          ...(preferences?.order?.filter(
            (viewSlug) => !order.includes(viewSlug),
          ) ?? []),
        ],
      }),
    {
      labelFor: (viewSlug) =>
        rows.find((row) => row.slug === viewSlug)?.label ?? viewSlug,
    },
  );
  const selectedIndex = rows.findIndex((row) => row.slug === selected);
  const selectedRow = rows[selectedIndex];
  const openRemove = (row: View) => {
    setSelected(undefined);
    navigationStore.runNavigationGuards(() => {
      write.reset();
      setRemoving(row);
    });
  };
  return (
    <PageSection description="Your project's tabs, in order. Hidden views stay installed.">
      {layouts.isError ? (
        <ErrorState
          title="Couldn't load views"
          action={<Button onClick={() => void layouts.refetch()}>Retry</Button>}
        />
      ) : layouts.isPending ? (
        <SkeletonBlock count={2} label="Loading views" />
      ) : (
        <>
          <PageRow label="Overview">
            <Tag>Always shown</Tag>
          </PageRow>
          {rows.map((row, index) => {
            const reorder = rowReorderProps(index);
            return (
              <div key={row.slug} ref={reorder.registerRow}>
                <PageRow
                  className="page-row--control-inline"
                  title={
                    mobile && canUpdateViews ? (
                      <Button
                        className="project-views__row-title"
                        variant="ghost"
                        onClick={() => setSelected(row.slug)}
                      >
                        {row.label}
                      </Button>
                    ) : (
                      row.label
                    )
                  }
                  icon={
                    !mobile && canUpdateViews ? (
                      <Button
                        variant="ghost"
                        aria-label={`Move ${row.label}`}
                        {...reorder.handleProps}
                      >
                        <GripGlyph />
                      </Button>
                    ) : undefined
                  }
                  description={
                    row.appId
                      ? `From your app ${appName(row)} · this project only`
                      : undefined
                  }
                  control={
                    <ResponsiveSurfaceActions className="project-views__actions">
                      <Tag>{row.hidden ? 'Hidden' : 'Shown'}</Tag>
                      <span className="project-views__switch">
                        <Toggle
                          label={`Show ${row.label} as a tab`}
                          checked={!row.hidden}
                          disabled={!canUpdateViews}
                          onChange={(checked) => {
                            const hidden = (preferences?.hidden ?? []).filter(
                              (viewSlug) => viewSlug !== row.slug,
                            );
                            if (!checked) hidden.push(row.slug);
                            onChange({ ...preferences, hidden });
                          }}
                        />
                      </span>
                      {!mobile && row.appId && (
                        <Button variant="ghost" onClick={() => openRemove(row)}>
                          Remove
                        </Button>
                      )}
                    </ResponsiveSurfaceActions>
                  }
                />
              </div>
            );
          })}
          <PageRow label="Files">
            <Tag>Always shown</Tag>
          </PageRow>
        </>
      )}
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
      {!canUpdateViews && (
        <p className="editor-hint">
          Update Station on this computer to reorder or hide views.
        </p>
      )}
      <Button ref={addAnchor} onClick={() => setAdding(true)}>
        Add one of your apps
      </Button>
      {adding && (
        <AppViewPickerSurface
          title="Add one of your apps"
          closeLabel="Close views"
          anchorRef={addAnchor}
          onClose={close}
        >
          <LazyBoundary
            load={loadAddViewMenu}
            componentProps={{ project, mode: 'apps-only', onClose: close }}
            pending={<SkeletonBlock count={1} label="Loading apps" />}
            unavailable={(retry) => (
              <ErrorState
                title="Couldn't open views"
                action={<Button onClick={retry}>Retry</Button>}
              />
            )}
          />
        </AppViewPickerSurface>
      )}
      {selectedRow && (
        <Dialog
          title={selectedRow.label}
          closeLabel="Close view actions"
          overlayClassName="responsive-sheet"
          onClose={() => setSelected(undefined)}
        >
          <div className="content-stack">
            <ResponsiveSurfaceActions>
              <Button
                disabled={selectedIndex < 1}
                onClick={() => rowReorderProps(selectedIndex).moveBy?.(-1)}
              >
                Move up
              </Button>
              <Button
                disabled={selectedIndex >= rows.length - 1}
                onClick={() => rowReorderProps(selectedIndex).moveBy?.(1)}
              >
                Move down
              </Button>
            </ResponsiveSurfaceActions>
            {selectedRow.appId && (
              <Button onClick={() => openRemove(selectedRow)}>Remove</Button>
            )}
          </div>
        </Dialog>
      )}
      {removing && (
        <ConfirmModal
          isOpen
          title={`Remove ${removing.label} from ${project.name}?`}
          message={`${appName(removing)} stays installed and in your sidebar.`}
          confirmLabel="Remove view"
          cancelLabel="Keep"
          overlayClassName="responsive-sheet"
          variant="danger"
          pending={write.pending}
          details={
            <WriteOutcome
              state={write.state}
              words={DELETE_WORDS}
              onCheck={() => void write.check()}
              onRetry={() => void write.retry()}
            />
          }
          onConfirm={() => {
            if (write.state.kind !== 'unconfirmed')
              void write.run(removing.slug);
          }}
          onCancel={() => setRemoving(undefined)}
        />
      )}
    </PageSection>
  );
}
