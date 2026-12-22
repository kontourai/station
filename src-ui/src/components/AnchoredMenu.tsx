import {
  type CSSProperties,
  type HTMLAttributes,
  type PointerEvent,
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useMenuFocusHandlers } from '../hooks/useMenuFocus';
import { playExitGhost } from '../lib/component-motion';
import { hostLayerOf, layerToken, OverlayLayerContext } from './overlay-layer';
import { ResponsiveDialogSurface } from './ResponsiveDialogSurface';
import './AnchoredMenu.css';

type Placement = 'start' | 'end' | 'center' | 'beside';
type MenuLayer =
  | '--layer-navigation'
  | '--layer-toolbar-menu'
  | '--layer-dialog'
  | '--layer-popover'
  | '--layer-surface-popover';

export interface AnchoredMenuProps
  extends Pick<
    HTMLAttributes<HTMLDivElement>,
    | 'id'
    | 'className'
    | 'children'
    | 'onMouseEnter'
    | 'onMouseLeave'
    | 'onPointerDown'
  > {
  open?: boolean;
  keepMounted?: boolean;
  retainAnchorFocus?: boolean;
  focusOnOpen?: boolean;
  onEscape?: () => void;
  dismissOnOutsidePress?: boolean;
  inline?: boolean;
  /** The caller supplies popup geometry and handles pointer focus. */
  externalPosition?: boolean;
  onClose?: () => void;
  label?: string;
  role?: 'menu' | 'dialog' | 'tooltip' | 'group' | 'listbox' | 'presentation';
  anchorRef?: RefObject<HTMLElement | null>;
  anchor?: HTMLElement | null;
  panelRef?: RefObject<HTMLDivElement | null>;
  returnFocusTarget?: HTMLElement | null;
  /** Omit for a surface whose position is defined by its stylesheet. */
  placement?: Placement;
  at?: { x: number; y: number };
  gap?: number;
  style?: CSSProperties;
  layer?: MenuLayer;
  /** Absorb the outside press when the action underneath must wait for a second click. */
  backdropLabel?: string;
  backdropClassName?: string;
}

const GUTTER = 8;

export function AnchoredMenu({
  open = true,
  keepMounted = false,
  retainAnchorFocus = true,
  onEscape,
  inline = false,
  externalPosition = false,
  onClose,
  label,
  role = 'menu',
  focusOnOpen = Boolean(onClose) && role !== 'tooltip',
  anchorRef,
  anchor,
  panelRef,
  returnFocusTarget,
  placement,
  at,
  gap = GUTTER,
  style,
  layer = '--layer-navigation',
  backdropLabel,
  dismissOnOutsidePress = !backdropLabel,
  backdropClassName = '',
  ...panelProps
}: AnchoredMenuProps) {
  const opener = useMemo(
    () => anchorRef ?? { current: anchor ?? null },
    [anchorRef, anchor],
  );
  const focusHandoff = useRef<HTMLElement | null>(null);
  const retainHandoffFocus = useCallback(
    (target: Node) => target === focusHandoff.current,
    [],
  );
  const { containerRef: menuRef, dismissOnEscape } = useMenuFocusHandlers(
    open,
    onClose,
    panelRef,
    {
      anchorRef: opener,
      retainAnchorFocus,
      retainFocus: retainHandoffFocus,
      returnFocusTarget,
      focusOnOpen,
      onEscape,
      dismissOnOutsidePress,
    },
  );
  const pressedBackdrop = useRef<number | null>(null);
  const parent = useContext(OverlayLayerContext);
  const overlay = useMemo(
    () => ({ element: () => menuRef.current, parent }),
    [menuRef, parent],
  );
  const [raisedLayer, setRaisedLayer] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const host = hostLayerOf(
      opener.current ?? returnFocusTarget ?? null,
      parent,
    );
    const own = layerToken(layer);
    const offset = backdropLabel ? 2 : 1;
    setRaisedLayer(
      Number.isFinite(own) && host >= own - offset + 1 ? host + offset : null,
    );
  }, [open, opener, returnFocusTarget, parent, layer, backdropLabel]);

  const [position, setPosition] = useState<CSSProperties>();
  const x = at?.x;
  const y = at?.y;
  useLayoutEffect(() => {
    if (!open || (!placement && x === undefined)) return;
    const panel = menuRef.current;
    if (!panel) return;
    const place = () => {
      const rect = (anchor ?? opener.current)?.getBoundingClientRect();
      if (rect && (rect.bottom < 0 || rect.top > window.innerHeight)) {
        onClose?.();
        return;
      }
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const maxLeft = window.innerWidth - width - GUTTER;
      const maxTop = window.innerHeight - height - GUTTER;
      let left: number;
      let top: number;
      if (x !== undefined && y !== undefined) {
        left = x;
        top = y <= maxTop ? y : y - height;
      } else if (!rect) {
        return;
      } else if (placement === 'beside') {
        left = rect.right + gap;
        top = Math.min(rect.top, maxTop);
      } else {
        left =
          placement === 'end'
            ? rect.right - width
            : placement === 'center'
              ? rect.left + (rect.width - width) / 2
              : rect.left;
        const below = rect.bottom + gap;
        const flip =
          below > maxTop && rect.top > window.innerHeight - rect.bottom;
        top = flip ? rect.top - height - gap : Math.min(below, maxTop);
      }
      setPosition({
        left: Math.max(GUTTER, Math.min(left, maxLeft)),
        top: Math.max(GUTTER, top),
      });
    };
    place();
    let frame: number | undefined;
    const schedule = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        place();
      });
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && panel.contains(event.target)) return;
      schedule();
    };
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(schedule);
    observer?.observe(panel);
    const target = anchor ?? opener.current;
    if (target) observer?.observe(target);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, menuRef, opener, anchor, placement, x, y, gap, onClose]);

  // The Expressive exit plays on a copy (lib/component-motion.ts), taken while
  // the closing panel is still in the document. Only a menu or dialog someone
  // opened: an inline panel is in flow (a copy would shift layout), and a
  // tooltip or a typing suggestion list comes and goes too often to move.
  const exitGhost = open && !inline && (role === 'menu' || role === 'dialog');
  useLayoutEffect(() => {
    if (!exitGhost) return;
    const panel = menuRef.current;
    return () => playExitGhost(panel, 'menu');
  }, [exitGhost, menuRef]);

  if (!open && !keepMounted) return null;
  const dismissBackdrop = (event: { stopPropagation(): void }) => {
    event.stopPropagation();
    onClose?.();
  };
  const releaseBackdrop = (event: PointerEvent<HTMLButtonElement>) => {
    if (pressedBackdrop.current !== (event.pointerId ?? 0)) return;
    pressedBackdrop.current = null;
    if (event.type === 'pointerup') dismissBackdrop(event);
    else onClose?.();
  };
  const backdropLayer =
    layer === '--layer-toolbar-menu' ? '--layer-navigation' : layer;
  const panel = (
    <OverlayLayerContext.Provider value={overlay}>
      {/** biome-ignore lint/a11y/noStaticElementInteractions: A context menu owns the native context-menu gesture on its panel. */}
      {/** biome-ignore lint/a11y/useAriaPropsSupportedByRole: The caller selects a named popup role. */}
      <div
        {...panelProps}
        ref={menuRef}
        className={`anchored-menu__panel ${panelProps.className ?? ''}`.trim()}
        role={role}
        aria-label={label}
        tabIndex={focusOnOpen ? -1 : undefined}
        data-surface={open && onClose ? 'menu' : undefined}
        data-escape-owner={open && onClose ? '' : undefined}
        data-positioned={placement || at ? '' : undefined}
        style={
          externalPosition
            ? style
            : {
                ...style,
                ...((placement || at) && position),
                position: 'fixed',
                zIndex: raisedLayer ?? `var(${layer})`,
              }
        }
        onKeyDown={dismissOnEscape}
        onClickCapture={(event) => {
          const target = event.target;
          const item =
            target instanceof Element &&
            target.closest(
              '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]',
            );
          const trigger = returnFocusTarget ?? opener.current;
          const panel = event.currentTarget;
          if (
            !(item instanceof HTMLElement) ||
            !trigger ||
            !panel.contains(item) ||
            item.matches(':disabled, [aria-disabled="true"]')
          )
            return;
          // The next surface captures focus before the menu's cleanup runs.
          focusHandoff.current = trigger;
          try {
            trigger.focus({ preventScroll: true });
          } finally {
            focusHandoff.current = null;
          }
          requestAnimationFrame(() => {
            if (
              document.activeElement === trigger &&
              panel.isConnected &&
              panel.contains(item) &&
              !panel.closest('[hidden]')
            )
              item.focus({ preventScroll: true });
          });
        }}
        onMouseDown={(event) => {
          // A portalled submenu is still inside its host menu. Keep
          // legacy document-level mouse-away listeners from closing it.
          if (!externalPosition) event.stopPropagation();
        }}
        onContextMenu={at ? (event) => event.preventDefault() : undefined}
      />
    </OverlayLayerContext.Provider>
  );
  if (inline) return panel;
  const content = (
    <div className="anchored-menu__overlay" data-no-dock-drag="" hidden={!open}>
      {backdropLabel && (
        <button
          type="button"
          className={`anchored-menu__backdrop header-menu__dismiss-backdrop ${backdropClassName}`.trim()}
          tabIndex={-1}
          aria-label={backdropLabel}
          style={{
            zIndex:
              raisedLayer === null
                ? `calc(var(${backdropLayer}) - 1)`
                : raisedLayer - 1,
          }}
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            // Context menus may open on the right-button press. Its release
            // belongs to that gesture, even when it lands on our backdrop. A
            // new right press closes a menu opened at a point at once, so the
            // `contextmenu` that follows opens the item's under it.
            pressedBackdrop.current =
              event.button > 0 ? null : (event.pointerId ?? 0);
            if (at && event.button === 2) onClose?.();
          }}
          // A context menu does not follow the page: scrolling closes it. The
          // backdrop takes the wheel, so a transcript that scrolls itself as
          // it streams closes nothing.
          onWheel={at && onClose}
          // The finger that opened this menu by holding ends in a mouse press
          // here; it must not take focus from the menu, which would close it.
          onMouseDown={(event) => event.preventDefault()}
          onPointerUp={releaseBackdrop}
          onClick={dismissBackdrop}
          onPointerCancel={releaseBackdrop}
          onContextMenu={(event) => event.preventDefault()}
        />
      )}
      {panel}
    </div>
  );
  return <ResponsiveDialogSurface anchored>{content}</ResponsiveDialogSurface>;
}
