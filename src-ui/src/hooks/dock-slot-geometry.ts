import type { DockMode } from '../types';

/** The ambient slot's complete geometry, as declared by its occupant. */
export interface DockSlotGeometry {
  /** Bottom-row height, or zero when the dock is a desktop side panel. */
  size: number;
  /** Desktop side-panel width, absent when the dock is below the route. */
  width: number | null;
}

export function deriveDockSlotGeometry({
  placement,
  isOpen,
  closedSize,
  height,
  width,
  liveDragHeight = null,
}: {
  placement: DockMode;
  isOpen: boolean;
  /** What a closed one takes: the bar's height from the styles, or nothing. */
  closedSize: number;
  height: number;
  width: number;
  liveDragHeight?: number | null;
}): DockSlotGeometry {
  if (placement !== 'bottom') return { size: 0, width };
  return {
    size: liveDragHeight ?? (isOpen ? height : closedSize),
    width: null,
  };
}
