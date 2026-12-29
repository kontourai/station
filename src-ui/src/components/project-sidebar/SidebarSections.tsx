import {
  SIDEBAR_SECTION_IDS,
  type SidebarSectionId,
} from '@kontourai/station-contracts/device-settings';
import { type ComponentProps, type ReactNode, useId, useState } from 'react';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { AnchoredMenuActions } from '../AnchoredMenuActions';
import { DisclosureToggle } from '../DisclosureToggle';
import { ArrowDownGlyph, ArrowUpGlyph } from '../icons/Glyph';
import { AppsAge } from './AppsAge';
import './ProjectSidebarBoards.css';
import './SidebarSections.css';

const labels: Record<SidebarSectionId, string> = {
  shortcuts: 'Shortcuts',
  orbit: 'Orbit agents',
  projects: 'Projects',
  apps: 'Apps',
};

interface SidebarSectionsProps {
  collapsed: boolean;
  isMobile: boolean;
  sections: Record<SidebarSectionId, ReactNode>;
  addProject: ReactNode;
  projectsNote: ReactNode;
  projectsAge: ComponentProps<typeof AppsAge>['above'];
  emptyProjectAction: ReactNode;
}

export default function SidebarSections({
  collapsed,
  isMobile,
  sections,
  addProject,
  projectsNote,
  projectsAge,
  emptyProjectAction,
}: SidebarSectionsProps) {
  const { sidebarSections: saved } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const [announcement, announce] = useState('');
  const prefix = useId();
  const stored = Array.isArray(saved.order) ? saved.order : [];
  const order = [...new Set([...stored, ...SIDEBAR_SECTION_IDS])].filter((id) =>
    SIDEBAR_SECTION_IDS.includes(id),
  );
  const visible = order.filter(
    (id) => sections[id] && !(id === 'projects' && emptyProjectAction),
  );

  // Swap visible neighbours in the full order so an empty group keeps its place.
  function move(
    id: SidebarSectionId,
    offset: -1 | 1,
    trigger: HTMLButtonElement,
  ) {
    const position = visible.indexOf(id) + offset;
    const neighbour = visible[position];
    if (!neighbour) return;
    const next = [...order];
    next[order.indexOf(id)] = neighbour;
    next[order.indexOf(neighbour)] = id;
    setDeviceSetting('sidebarSections', { ...saved, order: next });
    announce(
      `${labels[id]} moved to position ${position + 1} of ${visible.length}`,
    );
    requestAnimationFrame(() => {
      if (!trigger.isConnected) return;
      trigger.focus();
      trigger.scrollIntoView?.({ block: 'nearest' });
    });
  }

  return (
    <>
      {visible.map((id) => {
        const heading = `${prefix}-${id}`;
        const label = labels[id];
        const expanded = collapsed || !saved[id];
        const index = visible.indexOf(id);
        return (
          <section
            key={id}
            aria-labelledby={heading}
            className="sidebar__group"
          >
            {collapsed ? (
              <>
                <h2 className="sr-only" id={heading}>
                  {label}
                </h2>
                {id === 'projects' && (
                  <div className="sidebar__section-label sidebar__section-label--projects">
                    {addProject}
                  </div>
                )}
              </>
            ) : (
              <div className="sidebar__section-label sidebar__group-header">
                <h2 id={heading}>
                  <DisclosureToggle
                    expanded={expanded}
                    onToggle={() =>
                      setDeviceSetting('sidebarSections', {
                        ...saved,
                        [id]: expanded,
                      })
                    }
                  >
                    {label}
                  </DisclosureToggle>
                </h2>
                {id === 'projects' && projectsNote}
                {id === 'projects' && addProject}
                {id === 'apps' && <AppsAge above={projectsAge} />}
                {visible.length > 1 && (
                  <AnchoredMenuActions
                    label={`${label} section actions`}
                    triggerClassName="sidebar__board-menu-trigger"
                    placeBeside={
                      isMobile
                        ? undefined
                        : () =>
                            document.getElementById(heading)?.parentElement ??
                            null
                    }
                    items={[
                      {
                        id: 'up',
                        label: 'Move section up',
                        disabled: index === 0,
                        icon: <ArrowUpGlyph />,
                        onSelect: (trigger) => move(id, -1, trigger),
                      },
                      {
                        id: 'down',
                        label: 'Move section down',
                        disabled: index === visible.length - 1,
                        icon: <ArrowDownGlyph />,
                        onSelect: (trigger) => move(id, 1, trigger),
                      },
                    ]}
                  />
                )}
              </div>
            )}
            {expanded && sections[id]}
          </section>
        );
      })}
      {emptyProjectAction && (
        <div className="sidebar__new-project-action">
          {emptyProjectAction}
          {sections.projects}
        </div>
      )}
      <span role="status" className="sidebar__reorder-status">
        {announcement}
      </span>
    </>
  );
}
