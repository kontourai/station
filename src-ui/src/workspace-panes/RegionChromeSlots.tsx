import { createContext, useContext } from 'react';
import type { OverflowAction } from '../components/ActionOverflowMenu';
import type { PanelWork } from '../regions/panel-marks';

/**
 * The region's own commands (move the shown pane, add a pane, maximize), as
 * rows a pane can fold into its own overflow menu. A pane that does so calls
 * `absorb` while it shows them, and the bar drops its separate buttons for
 * the same commands, so the bar holds one overflow rather than a menu plus
 * three icons. A pane that does not absorb them leaves the bar's buttons as
 * they are.
 */
export interface RegionMenu {
  actions: readonly OverflowAction[];
  /** Claims the rows for the pane's menu; returns the release. */
  absorb: () => () => void;
}

/**
 * The places in a region's chrome bar where the SELECTED pane's own
 * toolbar content renders (#2046 2b): `leading` sits after the tab strip in
 * the bar's title cluster (Chat's identity, context meter and project
 * context), `trailing` before the region controls in its actions cluster
 * (Chat's session counter, unread badge and More menu). A pane renders into
 * them through a portal, so the dock keeps ONE chrome bar — the region's —
 * rather than stacking a pane bar under it (#1064 and #3309 both spent a row
 * on exactly that, and the row was transcript space).
 *
 * `null` element: the bar has not mounted its slot yet (the first render), or
 * this region renders no bar (a coarse device shows Chat's own mobile header
 * instead). No provider at all: the pane is not inside a region host — the
 * full-screen Chat placement — and renders its toolbar as its own bar.
 */
export interface RegionChromeSlots {
  /** Before the region tabs or breadcrumb: the pane's sidebar toggle. */
  start?: HTMLElement | null;
  leading: HTMLElement | null;
  trailing: HTMLElement | null;
  /**
   * The bar already names the pane (the Coding layout's breadcrumb carries
   * the conversation's title, #3046): the pane omits its own identity from
   * `leading` and keeps its labelled actions icon-only, named and tipped,
   * so the title appears once and the bar stays within the button cap.
   */
  namesPane?: boolean;
  /** Absent outside a region host (the Coding workbench's bar). */
  regionMenu?: RegionMenu;
  /**
   * Present when the panel header owns the row (`PanelHeader`): the pane
   * names itself inside its own tab and leaves size, hide and the title out
   * of its toolbar. Absent, a pane renders its toolbar as it always has.
   */
  panel?: PanelHeaderSlot;
}

/** What a tab says about work behind it. One mark, never two. */
export type PanelTabMark = 'running' | 'needs-you';

/** A chat's status tone as its tab's mark; a resting chat has none. */
export function panelTabMark(tone: string | undefined): PanelTabMark | null {
  if (tone === 'attention' || tone === 'broken') return 'needs-you';
  return tone === 'active' ? 'running' : null;
}

export interface PanelHeaderSlot {
  /** The pane's own title for its tab; null gives the tab its plain name. */
  onTitle: (title: string | null) => void;
  /** Whether the pane has put its own menu in the row. */
  onMenu: (shown: boolean) => void;
  /** The pane's state for its tab and the toolbar's panel toggle. */
  onMark: (mark: PanelTabMark | null) => void;
  /** The chats behind a closed panel, for the toolbar's panel toggle. */
  onWork: (work: PanelWork | null) => void;
}

export const RegionChromeSlotsContext = createContext<RegionChromeSlots | null>(
  null,
);

export function useRegionChromeSlots(): RegionChromeSlots | null {
  return useContext(RegionChromeSlotsContext);
}
