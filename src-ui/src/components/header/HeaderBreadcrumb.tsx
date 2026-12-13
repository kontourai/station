import { useProjectWorkspacePanesQuery } from '@kontourai/station-sdk/workspace-pane';
import type { NavigationView } from '../../types';
import { activatable } from '../../utils/activatable';
import { LayoutSwitcher } from './LayoutSwitcher';
import type { getHeaderBreadcrumb } from './utils';

function Separator() {
  return (
    <span className="app-toolbar__breadcrumb-sep" aria-hidden="true">
      ›
    </span>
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
  if (!name) return null;
  return (
    <>
      <Separator />
      <span aria-current="page" className="app-toolbar__breadcrumb-current">
        {name}
      </span>
    </>
  );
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
  const {
    projectSlug,
    layoutSlug,
    paneDescriptorId,
    section,
    sectionRoot,
    item,
    leaf,
  } = breadcrumb;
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
        {layoutSlug && (
          <>
            <Separator />
            <LayoutSwitcher projectSlug={projectSlug} layoutSlug={layoutSlug} />
          </>
        )}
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
      {leaf && (
        <>
          <Separator />
          <span aria-current="page" className="app-toolbar__breadcrumb-current">
            {leaf}
          </span>
        </>
      )}
    </>
  );
}
