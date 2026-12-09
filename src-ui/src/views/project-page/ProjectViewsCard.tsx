import {
  type LayoutMetadataReadView,
  projectViewLabel,
} from '@kontourai/station-contracts/layout';
import { Button } from '../../components/Button';
import { PageSection } from '../../components/PageSection';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { visibleProjectViews } from '../../lib/project-views';
import { useAddProjectView } from './ProjectFrame';

export function ProjectViewsCard({
  slug,
  layouts,
  preferences,
}: {
  slug: string;
  layouts: readonly LayoutMetadataReadView[];
  preferences?: Parameters<typeof visibleProjectViews>[1];
}) {
  const { setLayout } = useNavigationActions();
  const addView = useAddProjectView();
  return (
    <PageSection
      title="Views"
      actions={
        addView && (
          <Button variant="ghost" onClick={addView}>
            Add view
          </Button>
        )
      }
    >
      <ul className="project-overview__views">
        {visibleProjectViews(layouts, preferences).map((layout) => (
          <li key={layout.slug}>
            <a
              href={`/projects/${encodeURIComponent(slug)}/layouts/${encodeURIComponent(layout.slug)}`}
              onClick={(event) => {
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                event.preventDefault();
                setLayout(slug, layout.slug);
              }}
            >
              {projectViewLabel(layout)}
            </a>
          </li>
        ))}
      </ul>
    </PageSection>
  );
}
