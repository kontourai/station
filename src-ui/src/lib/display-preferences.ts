/**
 * Density and motion choices on the document root (#4692).
 *
 * `data-density` carries `comfortable` or `compact`; tokens.css keys the text
 * scale on it, with Comfortable also the default when the attribute is absent.
 * `data-motion="reduce"` collapses motion as the device's
 * `prefers-reduced-motion: reduce` does; `system` sets nothing, so the device
 * decides. `data-motion-transitions="on"` is the opt-in for page and
 * component transitions; it does nothing while motion is reduced.
 *
 * Mirrored, without imports, in `public/startup-theme.js`, which stamps both
 * before first paint. `bindColorThemeToSettings` (lib/color-theme-apply.ts)
 * keeps them following the settings store for the page's lifetime.
 */
import type {
  DensityPreference,
  MotionPreference,
} from '@kontourai/station-contracts/device-settings';
import { loadComponentMotionStyles } from './component-motion';

export const DENSITY_ATTRIBUTE = 'data-density';
export const MOTION_ATTRIBUTE = 'data-motion';
/**
 * Present (`on`) when the person opted into page and component transitions.
 * Styles gate on it together with the absence of reduced motion — see
 * `prefersMotionTransitions` (lib/reduced-motion.ts) and the
 * gates in `app-shell/view-transitions.css` and `styles/component-motion.css`
 * — so the attribute alone never animates.
 */
export const MOTION_TRANSITIONS_ATTRIBUTE = 'data-motion-transitions';

/** Anything but an explicit `compact` (including a newer client's value) is Comfortable. */
export function resolveDensity(value: unknown): DensityPreference {
  return value === 'compact' ? 'compact' : 'comfortable';
}

/** Anything but an explicit `reduce` follows the device. */
export function resolveMotion(value: unknown): MotionPreference {
  return value === 'reduce' ? 'reduce' : 'system';
}

export function applyDensity(root: HTMLElement, value: unknown): void {
  const density = resolveDensity(value);
  if (root.getAttribute(DENSITY_ATTRIBUTE) !== density)
    root.setAttribute(DENSITY_ATTRIBUTE, density);
}

export function applyMotion(root: HTMLElement, value: unknown): void {
  if (resolveMotion(value) === 'reduce') {
    if (root.getAttribute(MOTION_ATTRIBUTE) !== 'reduce')
      root.setAttribute(MOTION_ATTRIBUTE, 'reduce');
  } else if (root.hasAttribute(MOTION_ATTRIBUTE)) {
    root.removeAttribute(MOTION_ATTRIBUTE);
  }
}

export function applyMotionTransitions(
  root: HTMLElement,
  value: unknown,
): void {
  if (value === true) {
    // The opt-in's component styles are fetched only for someone who opts in.
    loadComponentMotionStyles();
    if (root.getAttribute(MOTION_TRANSITIONS_ATTRIBUTE) !== 'on')
      root.setAttribute(MOTION_TRANSITIONS_ATTRIBUTE, 'on');
  } else if (root.hasAttribute(MOTION_TRANSITIONS_ATTRIBUTE)) {
    root.removeAttribute(MOTION_TRANSITIONS_ATTRIBUTE);
  }
}
