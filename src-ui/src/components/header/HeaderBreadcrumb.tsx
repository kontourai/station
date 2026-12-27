import { useProjectWorkspacePanesQuery } from '@kontourai/station-sdk/workspace-pane';
import { useIsMobile } from '../../hooks/useIsMobile';
import type { NavigationView } from '../../types';
import { activatable } from '../../utils/activatable';
import { usePageName } from '../page-frame/top-bar-trail';
import { sectionCrumbs } from './section-crumbs';
import type { getHeaderBreadcrumb } from './utils';

function Separator() {
  return (
    <span className="app-toolbar__breadcrumb-sep" aria-hidden="true">
      ›
    </span>
  );
}

/** The page on screen, last in the trail. */
function CurrentCrumb({ name }: { name: string }) {
  return (
    <>
      <Separator />
      <span
        aria-current="page"
        className="app-toolbar__breadcrumb-current"
        title={name}
      >
        {name}
      </span>
    </>
  );
}

function PaneCrumb({
  projectSlug,
  descriptorId,
}: {
  projectSlug: string;
  descriptorId: string;
}) {
  const { data } = useProjectWorkspacePanesQuery(projectSlug);
  const name = data?.descriptors.find(
    (descriptor) => descriptor.id === descriptorId,
  )?.name;
  return name ? <CurrentCrumb name={name} /> : null;
}

export default function HeaderBreadcrumb({
  breadcrumb,
  projectName,
  onNavigate,
}: {
  breadcrumb: NonNullable<ReturnType<typeof getHeaderBreadcrumb>>;
  projectName?: string;
  onNavigate: (view: NavigationView) => void;
}) {
  const { projectSlug, paneDescriptorId, projectPage, section, view } =
    breadcrumb;
  const isMobile = useIsMobile();
  const pageName = usePageName();
  if (projectSlug) {
    return (
      <>
        <span
          className="app-toolbar__breadcrumb-link"
          {...activatable(
            () => onNavigate({ type: 'project', slug: projectSlug }),
            {
              role: 'link',
            },
          )}
        >
          {projectName ?? projectSlug}
        </span>
        {/* A phone's bar has room for the project's name alone. */}
        {projectPage && !isMobile && <CurrentCrumb name={projectPage} />}
        {paneDescriptorId && (
          <PaneCrumb
            projectSlug={projectSlug}
            descriptorId={paneDescriptorId}
          />
        )}
      </>
    );
  }
  if (!section) return null;

  const { sectionRoot, item, under, heading } = sectionCrumbs(view);
  const itemView = item?.view;
  return (
    <>
      <span
        className="app-toolbar__breadcrumb-link"
        {...activatable(
          sectionRoot ? () => onNavigate(sectionRoot) : undefined,
          {
            role: 'link',
          },
        )}
      >
        {section}
      </span>
      {item && (
        <>
          <Separator />
          {itemView ? (
            <span
              className="app-toolbar__breadcrumb-link"
              {...activatable(() => onNavigate(itemView), { role: 'link' })}
            >
              {item.label}
            </span>
          ) : (
            <span
              aria-current="page"
              className="app-toolbar__breadcrumb-current"
            >
              {item.label}
            </span>
          )}
        </>
      )}
      {/* While a page loads, its heading still has the list's name. */}
      {under &&
        pageName &&
        pageName !== (item?.label ?? section) &&
        pageName !== heading && <CurrentCrumb name={pageName} />}
    </>
  );
}
