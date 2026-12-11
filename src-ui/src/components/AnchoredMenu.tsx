import {
  type CSSProperties,
  type HTMLAttributes,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useMenuFocusHandlers } from '../hooks/useMenuFocus';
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

interface AnchoredMenuProps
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
  /** Composer popups retain input focus and can also render in place. */
  composer?: {
    anchorRef?: RefObject<HTMLElement | null>;
    centeredOn?: RefObject<HTMLElement | null>;
    maxWidth?: number;
  };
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
  composer,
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
  const composerPosition = useComposerPopupPosition(
    composer?.anchorRef,
    composer?.centeredOn,
    composer?.maxWidth,
  );
  const inline = Boolean(composer && !composer.anchorRef);
  const visible = open && (!composer?.anchorRef || Boolean(composerPosition));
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
    visible,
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
      const clampLeft = (left: number) =>
        Math.max(GUTTER, Math.min(left, maxLeft));
      if (x !== undefined && y !== undefined) {
        setPosition({
          left: clampLeft(x),
          top: Math.max(GUTTER, y <= maxTop ? y : y - height),
        });
      } else if (rect && placement === 'beside') {
        setPosition({
          left: clampLeft(rect.right + gap),
          top: Math.max(GUTTER, Math.min(rect.top, maxTop)),
        });
      } else if (rect) {
        const left =
          placement === 'end'
            ? rect.right - width
            : placement === 'center'
              ? rect.left + (rect.width - width) / 2
              : rect.left;
        const below = rect.bottom + gap;
        const flip =
          below > maxTop && rect.top > window.innerHeight - rect.bottom;
        setPosition({
          left: clampLeft(left),
          top: Math.max(
            GUTTER,
            flip ? rect.top - height - gap : Math.min(below, maxTop),
          ),
        });
      }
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

  if (!visible && !keepMounted) return null;
  const positionedStyle = composer
    ? composerPosition && {
        ...composerPosition,
        zIndex: 'calc(var(--layer-dock, 9200) + 1)',
      }
    : {
        ...((placement || at) && position),
        position: 'fixed' as const,
        zIndex: raisedLayer ?? `var(${layer})`,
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
        style={{
          ...style,
          ...positionedStyle,
        }}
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
          if (!composer) event.stopPropagation();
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
            // belongs to that gesture, even when it lands on our backdrop.
            pressedBackdrop.current =
              event.button > 0 ? null : (event.pointerId ?? 0);
          }}
          onPointerUp={(event) => {
            if (pressedBackdrop.current !== (event.pointerId ?? 0)) return;
            pressedBackdrop.current = null;
            event.stopPropagation();
            onClose?.();
          }}
          onClick={(event) => {
            event.stopPropagation();
            onClose?.();
          }}
          onPointerCancel={(event) => {
            if (pressedBackdrop.current !== (event.pointerId ?? 0)) return;
            pressedBackdrop.current = null;
            onClose?.();
          }}
          onContextMenu={(event) => event.preventDefault()}
        />
      )}
      {panel}
    </div>
  );
  return <ResponsiveDialogSurface anchored>{content}</ResponsiveDialogSurface>;
}

function useComposerPopupPosition(
  anchorRef: RefObject<HTMLElement | null> | undefined,
  centeredOn?: RefObject<HTMLElement | null>,
  maxWidth = Infinity,
) {
  const [popupStyle, setPopupStyle] = useState<CSSProperties>();
  // A passive effect, not a layout one: the popups render before their anchor
  // textarea, so in the commit that mounts both, a layout effect here runs
  // before the anchor's ref is attached and would never place the popup.
  useEffect(() => {
    const anchor = anchorRef?.current;
    if (!anchor) return;
    const surface = anchor.closest('.chat-input__capsule') ?? anchor;
    const viewport = window.visualViewport;
    const place = () => {
      // A hidden composer must not leave its popup pinned to the top of the
      // page.
      if (surface.checkVisibility?.() === false) {
        setPopupStyle(undefined);
        return;
      }
      const rect = surface.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const left = viewport?.offsetLeft ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const above = Math.max(0, rect.top - top - 16);
      const below = Math.max(0, top + height - rect.bottom - 16);
      const placeAbove = above >= 160 || above >= below;
      const popupWidth = Math.min(
        rect.width,
        Math.max(0, width - 16),
        maxWidth,
      );
      const center = centeredOn?.current?.getBoundingClientRect();
      const preferredLeft = center
        ? center.left + (center.width - popupWidth) / 2
        : rect.left;
      setPopupStyle({
        position: 'fixed',
        top: placeAbove ? rect.top - 8 : rect.bottom + 8,
        left: Math.max(
          left + 8,
          Math.min(preferredLeft, left + width - popupWidth - 8),
        ),
        width: popupWidth,
        right: 'auto',
        bottom: 'auto',
        marginBottom: 0,
        transform: placeAbove ? 'translateY(-100%)' : undefined,
        maxHeight: Math.min(300, placeAbove ? above : below),
      });
    };
    place();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(surface);
    if (centeredOn?.current) observer?.observe(centeredOn.current);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
    };
  }, [anchorRef, centeredOn, maxWidth]);
  return popupStyle;
}
