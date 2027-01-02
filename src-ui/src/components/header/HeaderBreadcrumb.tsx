import { useProjectWorkspacePanesQuery } from '@kontourai/station-sdk/workspace-pane';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useUiLabels } from '../../i18n/UiMessages';
import type { NavigationView } from '../../types';
import { activatable } from '../../utils/activatable';
import { focusProviderLink } from '../page-frame/provider-breadcrumb-focus';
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
function CurrentCrumb({ name, first }: { name: string; first?: boolean }) {
  return (
    <>
      {!first && <Separator />}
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
  first,
}: {
  projectSlug: string;
  descriptorId: string;
  first: boolean;
}) {
  const { data } = useProjectWorkspacePanesQuery(projectSlug);
  const name = data?.descriptors.find(
    (descriptor) => descriptor.id === descriptorId,
  )?.name;
  return name ? <CurrentCrumb name={name} first={first} /> : null;
}

export default function HeaderBreadcrumb({
  breadcrumb,
  projectName,
  onNavigate,
}: {
  breadcrumb: NonNullable<ReturnType<typeof getHeaderBreadcrumb>>;
  /** Absent when no Project of that address is known: its slug is no name. */
  projectName?: string;
  onNavigate: (view: NavigationView) => void;
}) {
  const { projectSlug, paneDescriptorId, projectPage, section, view } =
    breadcrumb;
  const isMobile = useIsMobile();
  const pageName = usePageName();
  const text = useUiLabels();
  if (projectSlug) {
    return (
      <>
        {projectName && (
          <span
            className="app-toolbar__breadcrumb-link"
            {...activatable(
              () => onNavigate({ type: 'project', slug: projectSlug }),
              {
                role: 'link',
              },
            )}
          >
            {projectName}
          </span>
        )}
        {/* A phone's bar has room for the project's name alone. */}
        {projectPage && !isMobile && (
          <CurrentCrumb name={text(projectPage)} first={!projectName} />
        )}
        {paneDescriptorId && (
          <PaneCrumb
            projectSlug={projectSlug}
            descriptorId={paneDescriptorId}
            first={!projectName}
          />
        )}
      </>
    );
  }
  if (!section) return null;

  const { sectionRoot, item, under, heading } = sectionCrumbs(view);
  const itemView = item?.view;
  const sectionLabel = text(section);
  const itemLabel = item && text(item.label);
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
        {sectionLabel}
      </span>
      {item && (
        <>
          <Separator />
          {itemView ? (
            <span
              className="app-toolbar__breadcrumb-link"
              ref={
                !isMobile && itemView.type === 'connections-models'
                  ? focusProviderLink
                  : undefined
              }
              {...activatable(() => onNavigate(itemView), { role: 'link' })}
            >
              {itemLabel}
            </span>
          ) : (
            <span
              aria-current="page"
              className="app-toolbar__breadcrumb-current"
            >
              {itemLabel}
            </span>
          )}
        </>
      )}
      {/* While a page loads, its heading still has the list's name. */}
      {under &&
        pageName &&
        pageName !== (item?.label ?? section) &&
        pageName !== (itemLabel ?? sectionLabel) &&
        pageName !== heading &&
        (!heading || pageName !== text(heading)) && (
          <CurrentCrumb name={pageName} />
        )}
    </>
  );
}
