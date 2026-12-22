import {
  type CSSProperties,
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useLayoutEffect,
} from 'react';
import { useLocale } from '../i18n/LocaleContext';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../lib/startup-presentation';
import {
  ResponsiveDialogSurface,
  type ResponsiveDialogSurfaceProps,
} from './ResponsiveDialogSurface';
import './CommandPalette.css';

const PaletteOverlayContext = createContext<{
  onClose: () => void;
  sheet: boolean;
} | null>(null);

export function CommandPaletteOverlay({
  onClose,
  sheet = false,
  children,
}: {
  onClose: () => void;
  sheet?: boolean;
  children: ReactNode;
}) {
  return (
    <PaletteOverlayContext.Provider value={{ onClose, sheet }}>
      {children}
    </PaletteOverlayContext.Provider>
  );
}

export function CommandPalettePanel({
  id,
  label,
  onKeyDown,
  bounds,
  coarsePointer = false,
  sheet = false,
  searchRef,
  restoreFocusOnClose,
  children,
}: {
  id?: string;
  label: string;
  onKeyDown: ResponsiveDialogSurfaceProps['onPanelKeyDown'];
  bounds?: Pick<CSSProperties, 'top' | 'left' | 'width' | 'height'>;
  coarsePointer?: boolean;
  sheet?: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  restoreFocusOnClose?: boolean;
  children: ReactNode;
}) {
  const overlay = useContext(PaletteOverlayContext);
  const locale = useLocale();
  if (!overlay)
    throw new Error('CommandPalettePanel needs CommandPaletteOverlay');
  useLayoutEffect(() => {
    if (initialStartupIsActive())
      return afterInitialStartup(() => searchRef.current?.focus());
  }, [searchRef]);
  return (
    <ResponsiveDialogSurface
      layer="popover"
      historyMode="none"
      sheetGesture={false}
      initialFocusRef={searchRef}
      initialFocusPolicy="always"
      restoreFocusOnClose={restoreFocusOnClose}
      onClose={overlay.onClose}
      ariaLabel={label}
      overlayStyle={
        {
          '--responsive-host-raised-layer': 'var(--layer-palette)',
        } as CSSProperties
      }
      overlayClassName={
        overlay.sheet
          ? 'command-palette-overlay command-palette-overlay--sheet responsive-sheet'
          : 'command-palette-overlay'
      }
      panelAttributes={{ id, ...locale.textProps }}
      panelClassName={[
        'command-palette',
        bounds && 'chat-palette',
        bounds && coarsePointer && 'chat-palette--coarse',
        sheet && 'command-palette--sheet',
      ]
        .filter(Boolean)
        .join(' ')}
      panelStyle={bounds && { ...bounds, maxWidth: bounds.width }}
      onPanelKeyDown={onKeyDown}
    >
      {children}
    </ResponsiveDialogSurface>
  );
}
