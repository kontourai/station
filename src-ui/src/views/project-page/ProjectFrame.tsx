import { projectViewLabel } from '@kontourai/station-contracts/layout';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import {
  useApplyProjectLayoutMutation,
  useAvailableProjectLayoutsQuery,
  useBoardAvailabilityQuery,
  useProjectLayoutsQuery,
} from '@kontourai/station-sdk';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { Button } from '../../components/Button';
import { PlusGlyph } from '../../components/icons/Glyph';
import { ProjectIcon } from '../../components/icons/ProjectIcon';
import { ReadFailure } from '../../components/state/ReadFailure';
import { useRetainedReadFailure } from '../../components/state/useRetainedReadFailure';
import { Tabs, tabElementId, tabPanelElementId } from '../../components/Tabs';
import { Tag } from '../../components/Tag';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import {
  projectViewPreferences,
  sessionBoardPosition,
  visibleProjectViews,
} from '../../lib/project-views';
import { settledHeight, useSettledHeightRef } from '../../lib/settled-height';
import { ProjectAddLayoutModal } from './ProjectLayoutsSection';
import { ProjectSearch } from './ProjectSearch';
import { useProjectSearch } from './project-room-navigation';
import './ProjectFrame.css';

const AddViewContext = createContext<(() => void) | undefined>(undefined);

export function useAddProjectView() {
  return useContext(AddViewContext);
}

function trackProjectBar(bar: HTMLDivElement | null) {
  const outlet = bar?.closest('.content-view');
  const frame = bar?.parentElement;
  if (!bar || !frame || !outlet) return;

  const property = '--notification-project-bar-edge';
  const root = document.documentElement;
  const update = () => {
    root.style.setProperty(property, `${bar.getBoundingClientRect().bottom}px`);
  };
  update();

  // The Station banner can resize the frame and move its bar down.
  const observer =
    typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
  observer?.observe(frame);
  observer?.observe(bar);
  outlet.addEventListener('scroll', update, { passive: true });

  return () => {
    observer?.disconnect();
    outlet.removeEventListener('scroll', update);
    root.style.removeProperty(property);
  };
}

interface ProjectFrameProps {
  project: Pick<ProjectConfig, 'id' | 'slug' | 'name' | 'icon'> &
    Partial<ProjectConfig>;
  selected?: string;
  branch?: string;
  /** The branch is still being read: its tag's last width is held. */
  branchPending?: boolean;
  member?: boolean;
  canManageMembers?: boolean;
  children: ReactNode;
}

export function ProjectFrame(props: ProjectFrameProps) {
  return props.member ? (
    <ProjectFrameContent {...props} />
  ) : (
    <OperatorProjectFrame {...props} />
  );
}

function OperatorProjectFrame(props: ProjectFrameProps) {
  const { project } = props;
  const { slug } = project;
  const preferences = projectViewPreferences(project);
  const [addingView, setAddingView] = useState(false);
  const layouts = useProjectLayoutsQuery(slug);
  const failure = useRetainedReadFailure(layouts);
  const board = useBoardAvailabilityQuery(slug);
  const catalog = useAvailableProjectLayoutsQuery({ enabled: addingView });
  const apply = useApplyProjectLayoutMutation(slug);
  const views = visibleProjectViews(layouts.data ?? [], preferences);

  return (
    <ProjectFrameContent
      {...props}
      views={views.map((view) => ({
        key: view.slug,
        label: projectViewLabel(view),
      }))}
      hasBuilderRun={board.data?.hasBuilderRun}
      onAddView={() => {
        apply.reset();
        setAddingView(true);
      }}
      readFailure={
        failure && (
          <ReadFailure
            thing="views"
            failure={failure}
            onRetry={() => void layouts.refetch()}
          />
        )
      }
      addViewModal={
        addingView && (
          <ProjectAddLayoutModal
            show
            slug={slug}
            available={catalog.data ?? []}
            appliedLayouts={layouts.data ?? []}
            adding={apply.isPending ? (apply.variables ?? null) : null}
            applyError={apply.error}
            loading={catalog.isLoading}
            catalogError={catalog.error}
            onClose={() => setAddingView(false)}
            onRetry={() => void catalog.refetch()}
            onAddLayout={(item) =>
              apply.mutate(item.id, { onSuccess: () => setAddingView(false) })
            }
          />
        )
      }
    />
  );
}

function ProjectFrameContent({
  project,
  selected,
  branch,
  branchPending = false,
  member,
  canManageMembers = false,
  children,
  views = [],
  hasBuilderRun,
  onAddView,
  readFailure,
  addViewModal,
}: ProjectFrameProps & {
  views?: Array<{ key: string; label: string }>;
  hasBuilderRun?: boolean;
  onAddView?: () => void;
  readFailure?: ReactNode;
  addViewModal?: ReactNode;
}) {
  const { slug } = project;
  const phone = useIsMobile();
  const room =
    new URLSearchParams(useProjectSearch()).get('section') === 'room';
  const { navigate, setProject, setLayout } = useNavigationActions();
  const items = [
    { key: '@overview', label: 'Overview' },
    ...(member ? [{ key: 'tasks', label: 'Tasks' }] : views),
  ];
  if (hasBuilderRun)
    items.splice(sessionBoardPosition(views[0]?.key), 0, {
      key: '@session-board',
      label: 'Session board',
    });
  if (!member) items.push({ key: '@files', label: 'Files' });
  const showSettings = !member || canManageMembers;
  if (phone && showSettings)
    items.push({ key: '@settings', label: 'Settings' });

  const activeKey =
    selected && items.some(({ key }) => key === selected) ? selected : '';
  const id = `project-${slug}`;
  // The branch tag arrives with the git read and pushed the views right. While
  // that read is out its slot holds the width it last settled at on this
  // device (lib/settled-height.ts).
  const branchWidthId = `project-branch-width:${slug}`;
  const branchReserve =
    !branch && branchPending ? settledHeight(branchWidthId) : undefined;
  const recordBranchWidth = useSettledHeightRef(
    branch ? branchWidthId : undefined,
    'inline',
  );
  function select(key: string) {
    if (key === '@overview') setProject(slug);
    else if (key === '@files') setProject(slug, { page: 'files' });
    else if (key === '@settings')
      navigate(`/projects/${encodeURIComponent(slug)}/settings`);
    else if (key === '@session-board')
      navigate(`/projects/${encodeURIComponent(slug)}/session-board`);
    else setLayout(slug, key);
  }

  return (
    <AddViewContext.Provider value={onAddView}>
      <div className="project-frame">
        {!(phone && room) && (
          <div className="project-frame__bar" ref={trackProjectBar}>
            {!phone && (
              <div className="project-frame__identity">
                <ProjectIcon project={project} size={20} fallback="initials" />
                <strong>{project.name}</strong>
                {branch ? (
                  <span
                    ref={recordBranchWidth}
                    className="project-frame__branch"
                  >
                    <Tag>{branch}</Tag>
                  </span>
                ) : (
                  branchReserve !== undefined && (
                    <span
                      aria-hidden="true"
                      className="project-frame__branch"
                      style={{ inlineSize: branchReserve }}
                    />
                  )
                )}
              </div>
            )}
            <Tabs
              id={id}
              aria-label={`${project.name} views`}
              items={items}
              activeKey={activeKey}
              onSelect={select}
              activation="manual"
              className="project-frame__tabs"
            />
            {!phone && !member && (
              <Button
                className="project-frame__add"
                aria-label="Add a view"
                onClick={onAddView}
              >
                <PlusGlyph />
              </Button>
            )}
            {!phone && !member && (
              <div className="project-frame__search">
                <ProjectSearch slug={slug} />
              </div>
            )}
            {!phone && showSettings && (
              <button
                type="button"
                className={`page__tab project-frame__settings${selected === '@settings' ? ' page__tab--active' : ''}`}
                aria-current={selected === '@settings' ? 'page' : undefined}
                onClick={() => select('@settings')}
              >
                Settings
              </button>
            )}
          </div>
        )}
        {readFailure}
        <div
          className="project-frame__body"
          {...(activeKey
            ? {
                role: 'tabpanel',
                id: tabPanelElementId(id, activeKey),
                'aria-labelledby': tabElementId(id, activeKey),
              }
            : {})}
        >
          {children}
        </div>
        {addViewModal}
      </div>
    </AddViewContext.Provider>
  );
}
