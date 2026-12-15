import { getPathForView } from '../../app-shell/routing';
import { useShortcutDisplay } from '../../hooks/useKeyboardShortcut';
import { requestHelpMenu } from '../header/helpMenuRequest';
import { ProfileMenu } from '../header/ProfileMenu';

/**
 * The open menu. Its own component so the chord registry is read only while
 * the menu is open, the way the menu's chunk is loaded only then.
 */
export function SidebarAccountMenu({
  anchor,
  viewType,
  userInitials,
  onClose,
  onNavigate,
  onDismissDrawer,
}: {
  anchor: HTMLElement | null;
  viewType: string;
  userInitials: string;
  onClose: () => void;
  onNavigate: (path: string) => void;
  onDismissDrawer?: () => void;
}) {
  const settingsShortcut = useShortcutDisplay('app.settings');
  const profilePath = getPathForView({ type: 'profile' }) ?? '/profile';
  const settingsPath = getPathForView({ type: 'settings' }) ?? '/settings';
  return (
    <ProfileMenu
      isOpen
      anchor={anchor}
      isProfileActive={viewType === 'profile'}
      isSettingsActive={viewType === 'settings'}
      settingsShortcut={settingsShortcut}
      userInitials={userInitials}
      onClose={onClose}
      onNavigate={onNavigate}
      onOpenProfile={() => onNavigate(profilePath)}
      onOpenHelp={() => {
        onDismissDrawer?.();
        // The phone's drawer closes on this row, so its footer button is
        // gone: focus returns to the toolbar's drawer toggle that opened it.
        requestHelpMenu(
          onDismissDrawer
            ? document.querySelector<HTMLElement>(
                '.app-toolbar__sidebar-toggle',
              )
            : anchor,
        );
      }}
      onOpenSettings={() => onNavigate(settingsPath)}
    />
  );
}
