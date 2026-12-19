/**
 * Page and component transitions for Expressive motion (Appearance > Layout
 * and motion > Motion, `data-motion="expressive"`). Their styles and scripts
 * are fetched only once someone chooses Expressive, so the default entry
 * stylesheet and startup scripts carry none of them, and a person who never
 * chooses it downloads none of it. Every rule and script is gated on
 * Expressive and on the device allowing motion, so loading them changes
 * nothing by itself.
 *
 * `applyMotion` (lib/display-preferences.ts) loads them as it applies
 * Expressive: on start for a person who chose it in an earlier session, and
 * the moment it is chosen otherwise. A page change in the moment before they
 * arrive navigates without a transition, as it would without Expressive.
 */
import { setRouteTransitions } from '../app-shell/route-view-transition';
import type { ExitGhostKind } from './component-motion-exit';

let requested = false;
let playGhost:
  | ((source: HTMLElement | null, kind: ExitGhostKind) => void)
  | undefined;

/**
 * Fetches Expressive's sheet and scripts (lib/expressive-motion.ts) once and
 * installs them. A failed fetch is retried on the next call.
 */
export function loadComponentMotion(): void {
  if (requested) return;
  requested = true;
  import('./expressive-motion').then(
    (expressive) => {
      playGhost = expressive.playExitGhost;
      setRouteTransitions(expressive.routeTransitions);
    },
    () => {
      requested = false;
    },
  );
}

/**
 * Plays a closing surface's exit on an inert copy (`component-motion-exit.ts`
 * has the contract). Call it from a layout-effect cleanup, while the closing
 * surface is still in the document. Until Expressive has loaded it does
 * nothing, as the copy would do without the Expressive sheet.
 */
export function playExitGhost(
  source: HTMLElement | null,
  kind: ExitGhostKind,
): void {
  playGhost?.(source, kind);
}
