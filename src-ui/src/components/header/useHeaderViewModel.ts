import { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useShowSurface } from '../../contexts/useShowSurface';
import { useAccountPreview } from '../../hooks/useAccountPreview';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import type { NavigationView } from '../../types';
import { getInitials } from '../../utils/layout';
import { STATION_PATH } from '../../views/station/station-sections';
import { registerBellPanel } from '../notifications/bell-panel';
import { subscribeHelpMenuRequests } from './helpMenuRequest';
import { getHeaderBreadcrumb } from './utils';

interface UseHeaderViewModelOptions {
  currentView?: NavigationView;
  onNavigate: (view: NavigationView) => void;
}

export function useHeaderViewModel({
  currentView,
  onNavigate,
}: UseHeaderViewModelOptions) {
  const { navigate } = useNavigationActions();
  // #928 C2a: the brand link means Home BY NAME, so it reveals the Home
  // surface (placed in `main`; the model navigates to `/`) rather than
  // navigating to `/` and showing whatever surface occupies `main`.
  const showSurface = useShowSurface();
  const { user: authUser } = useAuth();

  const [showHelp, setShowHelp] = useState(false);
  // The control the sidebar named as Help's opener, kept with the open state.
  const [helpOpener, setHelpOpener] = useState<HTMLElement | null>(null);
  const [showOverflow, setShowOverflow] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  // The account menu moved to the sidebar footer (`SidebarAccountControl`);
  // its "Ask Station for help" row opens this header's menu, which keeps the
  // current view's prompts and Project-scoped chat target.
  useEffect(
    () =>
      subscribeHelpMenuRequests((opener) => {
        setHelpOpener(opener);
        setShowHelp(true);
      }),
    [],
  );

  useEffect(() => registerBellPanel(() => setShowNotifications(true)), []);

  const accountPreview = useAccountPreview();
  const breadcrumb = getHeaderBreadcrumb(currentView, accountPreview);
  const userName = authUser?.name || authUser?.alias || 'User';
  const userInitials = getInitials(userName);

  return {
    breadcrumb,
    showHelp,
    helpOpener,
    showNotifications,
    showOverflow,
    userInitials,
    closeHelp: () => {
      setShowHelp(false);
      setHelpOpener(null);
    },
    closeNotifications: () => setShowNotifications(false),
    closeOverflow: () => setShowOverflow(false),
    openConnectionModal: openConnectionsModal,
    openStation: () => navigate(STATION_PATH),
    /**
     * OPEN, not toggle. Every caller is a menu ROW ("Ask Station for help" in
     * the sidebar account menu, by request, and in the `⋯` overflow), and a row that toggles
     * closes an already-open help menu instead of showing it — the press then
     * reads as doing nothing (#1552 review L3). The toolbar button that made a
     * toggle the right shape was removed in D1.
     */
    openHelp: () => {
      setHelpOpener(null);
      setShowHelp(true);
    },
    /**
     * OPEN, not toggle (#2081). `useMenuTriggerToggle` decides between opening
     * and closing from the state the bell was in when it was PRESSED, and calls
     * `closeNotifications` for the close half — so a toggle here would only be
     * consulted on the open path, where toggling an already-open popover would
     * shut it. That window is small (a hotkey or deep link landing between the
     * press and its click) and an idempotent open removes it rather than
     * documenting it.
     */
    openNotifications: () => setShowNotifications(true),
    toggleOverflow: () => setShowOverflow((current) => !current),
    goHome: () => showSurface('home'),
    openProfile: () => {
      if (currentView?.type === 'profile') {
        // A toggle's return: back to `/` and whatever occupies `main`, not
        // Home by name — that is `goHome`'s meaning, not this one's (#1523).
        navigate('/');
      } else {
        onNavigate({ type: 'profile' });
      }
    },
  };
}
