/**
 * The `@kontourai/ui` `--k-*` roles a palette (and a named color theme) may
 * set. The UI's color-theme catalog reads this list rather than keeping its
 * own.
 */
export const APPEARANCE_ROLE_PROPERTIES = [
  '--k-bg',
  '--k-panel',
  '--k-panel-raised',
  '--k-line',
  '--k-line-strong',
  '--k-text',
  '--k-text-muted',
  '--k-text-faint',
  '--k-status-contrast',
  '--k-positive',
  '--k-caution',
  '--k-negative',
  '--k-active',
] as const;

export type AppearanceRoleProperty =
  (typeof APPEARANCE_ROLE_PROPERTIES)[number];

export const APPEARANCE_MODES = ['dark', 'light'] as const;
export type AppearanceMode = (typeof APPEARANCE_MODES)[number];

export const CUSTOM_APPEARANCE_CSS_MAX_LENGTH = 50_000;

/** How long a preview stays before it reverts on its own. */
export const CUSTOM_APPEARANCE_PREVIEW_SECONDS = 20;

/** The reserved query parameter and value that suspend custom appearance in one tab. */
export const CUSTOM_APPEARANCE_SAFE_PARAM = 'appearance';
export const CUSTOM_APPEARANCE_SAFE_VALUE = 'safe';

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
export const isAppearanceHex = (value: unknown): value is string =>
  typeof value === 'string' && HEX.test(value);

/**
 * The at-rules the browser guard keeps. Every other at-rule (`@font-face`,
 * `@import`, `@namespace`, `@page`, `@property`, unknown ones) is dropped.
 */
export const CUSTOM_CSS_ALLOWED_AT_RULES = [
  'media',
  'supports',
  'container',
  'layer',
  'keyframes',
] as const;

export const isPlainObject = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);
