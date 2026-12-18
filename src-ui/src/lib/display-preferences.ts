/**
 * Density and motion choices on the document root (#4692).
 *
 * `data-density` carries `comfortable` or `compact`; tokens.css keys the text
 * scale on it, with Comfortable also the default when the attribute is absent.
 * `data-motion="reduce"` collapses motion as the device's
 * `prefers-reduced-motion: reduce` does. `data-motion="expressive"` adds page
 * and component transitions (`app-shell/view-transitions.css`,
 * `styles/component-motion.css`) and extra feedback on supporting surfaces,
 * all of it only while the device allows motion. System leaves the attribute
 * unset.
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

/** Anything but an explicit `compact` (including a newer client's value) is Comfortable. */
export function resolveDensity(value: unknown): DensityPreference {
  return value === 'compact' ? 'compact' : 'comfortable';
}

export function resolveMotion(value: unknown): MotionPreference {
  return value === 'reduce' || value === 'expressive' ? value : 'system';
}

export function applyDensity(root: HTMLElement, value: unknown): void {
  const density = resolveDensity(value);
  if (root.getAttribute(DENSITY_ATTRIBUTE) !== density)
    root.setAttribute(DENSITY_ATTRIBUTE, density);
}

export function applyMotion(root: HTMLElement, value: unknown): void {
  const motion = resolveMotion(value);
  // The transitions sheet is fetched only for someone who chooses Expressive.
  if (motion === 'expressive') loadComponentMotionStyles();
  if (motion === 'system') root.removeAttribute(MOTION_ATTRIBUTE);
  else if (root.getAttribute(MOTION_ATTRIBUTE) !== motion)
    root.setAttribute(MOTION_ATTRIBUTE, motion);
}
