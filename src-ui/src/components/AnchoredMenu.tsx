import {
  type CSSProperties,
  type HTMLAttributes,
  type RefObject,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { useMenuFocus } from '../hooks/useMenuFocus';
import { hostLayerOf, layerToken, OverlayLayerContext } from './overlay-layer';
import { ResponsiveDialogSurface } from './ResponsiveDialogSurface';
import './AnchoredMenu.css';

type Placement = 'start' | 'end' | 'center' | 'beside';
type MenuLayer =
  | '--layer-navigation'
  | '--layer-toolbar-menu'
  | '--layer-dialog'
  | '--layer-popover';

interface AnchoredMenuProps
  extends Pick<
    HTMLAttributes<HTMLDivElement>,
    'id' | 'className' | 'children' | 'onMouseEnter' | 'onMouseLeave'
  > {
  open?: boolean;
  onClose: () => void;
  label?: string;
  role?: 'menu' | 'dialog' | 'tooltip' | 'group';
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
  onClose,
  label,
  role = 'menu',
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
  backdropClassName = '',
  ...panelProps
}: AnchoredMenuProps) {
  const opener = useMemo(
    () => anchorRef ?? { current: anchor ?? null },
    [anchorRef, anchor],
  );
  const menuRef = useMenuFocus(open, onClose, panelRef, {
    anchorRef: opener,
    returnFocusTarget,
    focusOnOpen: role !== 'tooltip',
    dismissOnOutsidePress: !backdropLabel,
  });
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
    setRaisedLayer(Number.isFinite(own) && host >= own ? host + 1 : null);
  }, [open, opener, returnFocusTarget, parent, layer]);

  const [position, setPosition] = useState<CSSProperties>();
  const x = at?.x;
  const y = at?.y;
  useLayoutEffect(() => {
    if (!open || (!placement && x === undefined)) return;
    const panel = menuRef.current;
    if (!panel) return;
    const place = () => {
      const rect = opener.current?.getBoundingClientRect();
      if (rect && (rect.bottom < 0 || rect.top > window.innerHeight)) {
        onClose();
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
    if (opener.current) observer?.observe(opener.current);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, menuRef, opener, placement, x, y, gap, onClose]);

  if (!open) return null;
  return (
    <ResponsiveDialogSurface anchored>
      <div
        className="anchored-menu__overlay"
        data-no-dock-drag=""
        style={{ zIndex: raisedLayer ?? `var(${layer})` }}
      >
        {backdropLabel && (
          <button
            type="button"
            className={`anchored-menu__backdrop header-menu__dismiss-backdrop ${backdropClassName}`.trim()}
            tabIndex={-1}
            aria-label={backdropLabel}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
              onClose();
            }}
            onPointerCancel={onClose}
            onContextMenu={(event) => event.preventDefault()}
          />
        )}
        <OverlayLayerContext.Provider value={overlay}>
          {/** biome-ignore lint/a11y/noStaticElementInteractions: A context menu owns the native context-menu gesture on its panel. */}
          {/** biome-ignore lint/a11y/useAriaPropsSupportedByRole: The caller selects a named popup role. */}
          <div
            {...panelProps}
            ref={menuRef}
            className={`anchored-menu__panel ${panelProps.className ?? ''}`.trim()}
            role={role}
            aria-label={label}
            tabIndex={role === 'tooltip' ? undefined : -1}
            data-surface="menu"
            data-escape-owner=""
            data-positioned={placement || at ? '' : undefined}
            style={{ ...style, ...((placement || at) && position) }}
            onContextMenu={at ? (event) => event.preventDefault() : undefined}
          />
        </OverlayLayerContext.Provider>
      </div>
    </ResponsiveDialogSurface>
  );
}
