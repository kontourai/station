import { useUiLabels } from '../../i18n/UiMessages';
import { SIDEBAR_ICONS } from './nav-items';
import { QuietRow } from './QuietRow';

/**
 * Customize and Settings as plain rows, from the first paint and whenever the
 * full footer (updates, account, the attention dot) is not here. Somebody
 * fixing a connection needs Settings.
 */
export function SidebarFixedPlaces({
  collapsed,
  activePath,
  navigate,
  onAfterNavigate,
  isMobile,
}: {
  collapsed: boolean;
  activePath: string;
  navigate: (path: string) => void;
  onAfterNavigate?: () => void;
  isMobile: boolean;
}) {
  const text = useUiLabels();
  const row = (label: string, path: string, icon: 'customize' | 'settings') => (
    <QuietRow
      label={label}
      icon={SIDEBAR_ICONS[icon]}
      current={activePath === path || activePath.startsWith(`${path}/`)}
      collapsed={collapsed}
      onSelect={() => {
        navigate(path);
        if (isMobile) onAfterNavigate?.();
      }}
    />
  );
  return (
    <div className="sidebar__footer sidebar__footer--quiet">
      {row(text('Customize'), '/customize', 'customize')}
      <div className="sidebar__quiet-settings">
        {row(text('Settings'), '/settings', 'settings')}
      </div>
    </div>
  );
}
