import { Tabs, tabElementId, tabPanelElementId } from '../components/Tabs';
import { useNavigation } from '../contexts/NavigationContext';
import type { NavigationView } from '../types';
import { CustomizeSectionFrame } from './CustomizeSectionFrame';
import { SkillsView } from './SkillsView';
import { BrowseSkills } from './skills/BrowseSkills';

const TABS_ID = 'skills-source';

export function SkillsPage({
  route,
}: {
  route: Extract<NavigationView, { type: 'guidance' }>;
}) {
  const { navigate } = useNavigation();
  const tab = route.tab === 'browse' ? 'browse' : 'skills';

  return (
    <CustomizeSectionFrame sectionId="skills">
      <div className="page-frame__body-inset">
        <Tabs
          id={TABS_ID}
          aria-label="Skills"
          activation="automatic"
          items={[
            { key: 'skills', label: 'Your skills' },
            { key: 'browse', label: 'Browse' },
          ]}
          activeKey={tab}
          onSelect={(key) =>
            navigate('/skills', { tab: key === 'browse' ? key : null })
          }
        />
      </div>
      <div
        role="tabpanel"
        id={tabPanelElementId(TABS_ID, tab)}
        aria-labelledby={tabElementId(TABS_ID, tab)}
        className="pane-host tab-panel"
      >
        <SkillsView
          filter={route.filter}
          browse={tab === 'browse' ? <BrowseSkills /> : undefined}
        />
      </div>
    </CustomizeSectionFrame>
  );
}
