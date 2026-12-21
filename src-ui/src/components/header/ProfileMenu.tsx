import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useAccountPreview } from '../../hooks/useAccountPreview';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useLocale } from '../../i18n/LocaleContext';
import { StationToolLibraryProvider } from '../../views/agent-editor/ToolLibraryContext';
import { AnchoredMenu } from '../AnchoredMenu';
import { QuestionGlyph, SettingsGlyph, ShieldGlyph } from '../icons/Glyph';
import { MyAccessPanel } from '../profile/MyAccessPanel';
import { AccountRows } from './AccountRows';
import './HeaderMenu.css';

/**
 * The account menu (#1552 D1), opened from the sidebar footer's account
 * control (`SidebarAccountControl`) since the header's far-right slot went to
 * the region glyphs.
 *
 * The chords are untouched. `app.settings` is registered globally in `App.tsx`,
 * not by any menu, so ⌘, still toggles Settings with this menu closed — which
 * is why the row shows the chord in its tooltip rather than implying the menu
 * is the only route. Help has never had one.
 *
 */
export function ProfileMenu({
  isOpen,
  isProfileActive,
  isSettingsActive,
  settingsShortcut,
  userInitials,
  onClose,
  onNavigate,
  onOpenProfile,
  onOpenHelp,
  onOpenSettings,
  anchor,
}: {
  isOpen: boolean;
  isProfileActive: boolean;
  isSettingsActive: boolean;
  settingsShortcut: string;
  userInitials: string;
  onClose: () => void;
  onNavigate?: (path: string) => void;
  onOpenProfile: () => void;
  onOpenHelp: () => void;
  onOpenSettings: () => void;
  /** The trigger the menu opens from, in the sidebar footer. */
  anchor: HTMLElement | null;
}) {
  const locale = useLocale();
  const preview = useAccountPreview();
  const menuRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<CSSProperties>();
  /**
   * Anchored ABOVE the trigger by its bottom edge, so the access panel's late
   * rows grow the menu upward instead of past the viewport's bottom, and
   * clamped to the viewport's width. Re-placed on resize; the footer closes
   * the menu when the rail collapses or the route changes.
   */
  useLayoutEffect(() => {
    if (!isOpen || !anchor) return;
    const place = () => {
      const box = anchor.getBoundingClientRect();
      const width = menuRef.current?.offsetWidth ?? 0;
      const gap = 8;
      setPlacement({
        top: 'auto',
        right: 'auto',
        marginTop: 0,
        left: Math.max(
          gap,
          Math.min(box.left, window.innerWidth - width - gap),
        ),
        bottom: Math.max(gap, window.innerHeight - box.top + gap),
        maxHeight: Math.max(0, box.top - 2 * gap),
        overflowY: 'auto',
      });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, isOpen]);
  /**
   * Close when the breakpoint changes under an open menu. The footer is the
   * desktop rail on one side and the phone drawer on the other, and this panel
   * is portalled to `document.body`, so a resize across the breakpoint would
   * leave it floating over a trigger that moved or left the screen.
   */
  const isMobile = useIsMobile();
  const openedMobile = useRef(isMobile);
  useEffect(() => {
    if (!isOpen) {
      openedMobile.current = isMobile;
      return;
    }
    if (openedMobile.current !== isMobile) onClose();
  }, [isOpen, isMobile, onClose]);
  if (!isOpen) return null;

  const row = (
    key: string,
    label: string,
    glyph: ReactNode,
    onSelect: () => void,
    extra?: { title?: string; checked?: boolean },
  ) => (
    <button
      key={key}
      type="button"
      className="menu-row"
      role="menuitem"
      {...(extra?.title ? { title: extra.title } : {})}
      {...(extra?.checked ? { 'aria-current': 'page' as const } : {})}
      onClick={() => {
        onClose();
        onSelect();
      }}
    >
      <span className="menu-row__glyph" aria-hidden="true">
        {glyph}
      </span>
      {label}
    </button>
  );

  return (
    <AnchoredMenu
      anchor={anchor}
      panelRef={menuRef}
      className="menu-surface app-toolbar__profile-menu"
      style={placement}
      layer="--layer-toolbar-menu"
      label={locale.ui('Profile and settings')}
      backdropLabel="Close profile menu"
      onClose={onClose}
    >
      {preview ? (
        <AccountRows
          menu
          initials={userInitials}
          close={onClose}
          help={onOpenHelp}
          onNavigate={onNavigate}
        />
      ) : (
        <>
          <StationToolLibraryProvider>
            <MyAccessPanel compact />
          </StationToolLibraryProvider>
          {row(
            'access',
            locale.ui('My access'),
            <ShieldGlyph />,
            onOpenProfile,
          )}
          {row(
            'profile',
            locale.ui('Profile'),
            <span className="app-toolbar__overflow-initials">
              {userInitials}
            </span>,
            onOpenProfile,
            { checked: isProfileActive },
          )}
          {row(
            'help',
            locale.ui('Ask Station for help'),
            <QuestionGlyph />,
            onOpenHelp,
          )}
          {row(
            'settings',
            locale.ui('Open settings'),
            <SettingsGlyph />,
            onOpenSettings,
            // The chord in the tooltip, not in the label: the row is one route to
            // Settings and ⌘, is the other, and a keycap printed in a menu row
            // reads as part of the command's name.
            {
              title: `${locale.ui('Open settings')} (${settingsShortcut})`,
              checked: isSettingsActive,
            },
          )}
        </>
      )}
    </AnchoredMenu>
  );
}
