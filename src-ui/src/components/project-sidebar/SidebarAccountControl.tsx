import { useCallback, useEffect, useRef, useState } from 'react';
import { resolveViewFromPath } from '../../app-shell/routing';
import { useAuth } from '../../contexts/AuthContext';
import { useAccountPreview } from '../../hooks/useAccountPreview';
import { useLocale } from '../../i18n/LocaleContext';
import { getInitials } from '../../utils/layout';
import { LazyBoundary } from '../LazyBoundary';

const loadProfileMenu = () =>
  import('./SidebarAccountMenu').then(({ SidebarAccountMenu }) => ({
    default: SidebarAccountMenu,
  }));

const loadWorkspaceControls = () =>
  import('../header/OverflowMenu').then((module) => ({
    default: module.WorkspaceControls,
  }));
interface SidebarAccountControlProps {
  activePath: string;
  collapsed: boolean;
  /** The footer's navigation: closes its popover and, on a phone, the drawer. */
  onNavigate: (path: string) => void;
  /** Closes the phone drawer for a row that opens something over the app. */
  onDismissDrawer?: () => void;
}

/**
 * The account control at the end of the sidebar footer opens the signed-in
 * account's access, Profile, Help and Settings. The header's overflow keeps
 * its Profile row as the phone fallback while the drawer is closed.
 */
export function SidebarAccountControl({
  activePath,
  collapsed,
  onNavigate,
  onDismissDrawer,
}: SidebarAccountControlProps) {
  const locale = useLocale();
  const preview = useAccountPreview();
  const { user } = useAuth();
  const userInitials = getInitials(user?.name || user?.alias || 'User');
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The anchored menu closes when its route or the rail's presentation moves its trigger.
  useEffect(close, [collapsed, activePath, close]);
  const view = resolveViewFromPath(activePath);
  return (
    <>
      {preview && (
        <LazyBoundary
          load={loadWorkspaceControls}
          pending={null}
          componentProps={{ dismiss: onDismissDrawer }}
        />
      )}
      <button
        ref={triggerRef}
        type="button"
        className={`sidebar__footer-action sidebar__account${
          view.type === 'profile' || open
            ? ' sidebar__footer-action--active'
            : ''
        }`}
        aria-label={locale.message('sidebar.account', {
          initials: userInitials,
        })}
        title={locale.ui('Profile and settings')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        {userInitials}
      </button>
      {open && (
        <LazyBoundary
          load={loadProfileMenu}
          pending={null}
          componentProps={{
            anchor: triggerRef.current,
            viewType: view.type,
            userInitials,
            onClose: close,
            onNavigate,
            onDismissDrawer,
          }}
        />
      )}
    </>
  );
}
