import {
  type LayoutMetadataReadView,
  projectViewLabel,
} from '@kontourai/station-contracts/layout';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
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
      bodyClassName="page-section__body--rows"
      actions={
        addView && (
          <Button
            variant="ghost"
            onClick={(event) => addView(event.currentTarget)}
          >
            Add view
          </Button>
        )
      }
    >
      <ul className="project-overview__views">
        {visibleProjectViews(layouts, preferences).map((layout) => (
          <li key={layout.slug}>
            <InlineLink
              to={`/projects/${encodeURIComponent(slug)}/layouts/${encodeURIComponent(layout.slug)}`}
              navigateTo={() => setLayout(slug, layout.slug)}
            >
              {projectViewLabel(layout)}
            </InlineLink>
          </li>
        ))}
      </ul>
    </PageSection>
  );
}
