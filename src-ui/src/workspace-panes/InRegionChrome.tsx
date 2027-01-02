import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useRegionChromeSlots } from './RegionChromeSlots';

/**
 * Draws a pane's part of its region's one bar, in the place the bar holds for
 * it (`RegionChromeSlots`). Nothing while the bar has no such place yet.
 */
export function InRegionChrome({
  slot,
  children,
}: {
  slot: 'start' | 'leading' | 'trailing';
  children: ReactNode;
}) {
  const place = useRegionChromeSlots()?.[slot];
  return place ? createPortal(children, place) : null;
}
