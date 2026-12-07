/**
 * Interface font, code font and text size on the document root.
 *
 * Three per-device choices (device-settings `interfaceFont`, `codeFont`,
 * `textSize`), applied as inline custom properties on `<html>`:
 *
 * - `--st-font-scale`: the multiplier every `--st-*` size role reads
 *   (tokens.css), `textSize / 100`. Absent at 100%.
 * - `--st-font-ui` and `--k-font-ui`: the interface family. tokens.css reads
 *   the first into `--font-sans`; the kit's own token is set too, so kit
 *   components follow the choice.
 * - `--st-font-mono` and `--k-font-mono`: the code family, the same way.
 *
 * Nothing is set for the default: Station's own stacks (and the kit's faces)
 * stay as they are, so a person who never opens this setting has no inline
 * style at all.
 *
 * Mirrored, without imports, in `public/startup-theme.js`, which applies the
 * same values before first paint from the device envelope.
 * `bindColorThemeToSettings` (lib/color-theme-apply.ts) keeps them following
 * the settings store afterwards.
 *
 * A custom family name is untrusted text that ends up inside a CSS value, so
 * it is validated, not escaped: only letters, digits, spaces and `. _ + -`
 * are accepted, which leaves nothing that can close the quoted string, start
 * another declaration or open a block. Anything else is the default.
 */
import {
  TEXT_SIZE_DEFAULT,
  TEXT_SIZE_MAX,
  TEXT_SIZE_MIN,
} from '@kontourai/station-contracts/device-settings';

const FONT_SCALE_PROPERTY = '--st-font-scale';
const INTERFACE_FONT_PROPERTIES = ['--st-font-ui', '--k-font-ui'];
const CODE_FONT_PROPERTIES = ['--st-font-mono', '--k-font-mono'];

export type FontRole = 'interface' | 'code';

export interface FontPreset {
  readonly id: string;
  readonly label: string;
  /** A complete font stack ending in a generic family. */
  readonly stack: string;
}

/** Stacks of fonts that ship with the operating system. `default` is Station's own. */
export const FONT_PRESETS: Record<FontRole, readonly FontPreset[]> = {
  interface: [
    { id: 'default', label: 'Station', stack: '' },
    {
      id: 'system',
      label: 'System',
      stack:
        'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
    },
    {
      id: 'humanist',
      label: 'Humanist',
      stack: '"Segoe UI", "Trebuchet MS", Candara, Verdana, sans-serif',
    },
    {
      id: 'serif',
      label: 'Serif',
      stack: 'Georgia, "Times New Roman", Times, serif',
    },
  ],
  code: [
    { id: 'default', label: 'Station', stack: '' },
    {
      id: 'system',
      label: 'System',
      stack:
        'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
    },
    {
      id: 'courier',
      label: 'Courier',
      stack: '"Courier New", Courier, monospace',
    },
  ],
};

/** What follows a custom family when it is not installed. */
const CUSTOM_FALLBACK: Record<FontRole, string> = {
  interface: 'system-ui, sans-serif',
  code: 'ui-monospace, monospace',
};

const CUSTOM_PREFIX = 'custom:';
export const CUSTOM_FAMILY_MAX_LENGTH = 64;
const FAMILY_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._+-]*$/u;

/**
 * A family name that is safe inside a quoted CSS string: trimmed, inner runs
 * of spaces collapsed to one, 1-64 characters, only letters, digits,
 * spaces and `. _ + -`, starting with a letter or digit. Anything else
 * (quotes, backslashes, semicolons, braces, parentheses, commas, slashes,
 * control characters) is `null`.
 */
export function sanitizeFontFamily(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // Only runs of plain spaces are tidied: a tab, newline, line separator or
  // other whitespace inside a name is refused by the pattern, not normalized.
  const name = value.trim().replace(/ {2,}/g, ' ');
  if (name.length === 0 || name.length > CUSTOM_FAMILY_MAX_LENGTH) return null;
  return FAMILY_NAME.test(name) ? name : null;
}

export type ResolvedFont =
  | { readonly kind: 'default' }
  | { readonly kind: 'preset'; readonly id: string; readonly stack: string }
  | {
      readonly kind: 'custom';
      readonly family: string;
      readonly stack: string;
    };

/**
 * A stored choice as it applies. Unknown ids (a newer client's preset) and
 * family names that fail {@link sanitizeFontFamily} are the default.
 */
export function resolveFont(role: FontRole, value: unknown): ResolvedFont {
  if (typeof value !== 'string') return { kind: 'default' };
  if (value.startsWith(CUSTOM_PREFIX)) {
    const family = sanitizeFontFamily(value.slice(CUSTOM_PREFIX.length));
    return family
      ? {
          kind: 'custom',
          family,
          stack: `"${family}", ${CUSTOM_FALLBACK[role]}`,
        }
      : { kind: 'default' };
  }
  const preset = FONT_PRESETS[role].find((entry) => entry.id === value);
  return preset && preset.id !== 'default'
    ? { kind: 'preset', id: preset.id, stack: preset.stack }
    : { kind: 'default' };
}

/** The stored value for a custom family, or `null` when the name is refused. */
export function customFontChoice(name: unknown): string | null {
  const family = sanitizeFontFamily(name);
  return family ? `${CUSTOM_PREFIX}${family}` : null;
}

/**
 * A size in px that follows the Text size: for a size a person set in px
 * (the chat font size) and that a stylesheet cannot name as a role. The
 * multiplier is the root's `--st-font-scale`, 1 when none is chosen.
 */
export function scaledPx(px: number): string {
  return `calc(${px}px * var(${FONT_SCALE_PROPERTY}, 1))`;
}

/**
 * A whole percent from {@link TEXT_SIZE_MIN} to {@link TEXT_SIZE_MAX}; anything
 * else is the default size. Exactly the registry's rule for `textSize`, so the
 * settings store, this module and the startup script agree on a hand-edited
 * value: none of them reads 112.4 or 400 as a size, so the page cannot paint
 * one size before React and settle on another.
 */
export function resolveTextSize(value: unknown): number {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= TEXT_SIZE_MIN &&
    value <= TEXT_SIZE_MAX
    ? value
    : TEXT_SIZE_DEFAULT;
}

/** `--st-font-scale` for a percent: `1.25` for 125, without float noise. */
export function textScaleValue(percent: number): string {
  return String(Math.round(percent) / 100);
}

export function applyTextSize(root: HTMLElement, value: unknown): void {
  const percent = resolveTextSize(value);
  if (percent === TEXT_SIZE_DEFAULT) {
    if (root.style.getPropertyValue(FONT_SCALE_PROPERTY))
      root.style.removeProperty(FONT_SCALE_PROPERTY);
    return;
  }
  const next = textScaleValue(percent);
  if (root.style.getPropertyValue(FONT_SCALE_PROPERTY) !== next)
    root.style.setProperty(FONT_SCALE_PROPERTY, next);
}

function applyFont(
  root: HTMLElement,
  properties: readonly string[],
  stack: string | null,
): void {
  for (const property of properties) {
    if (stack === null) {
      if (root.style.getPropertyValue(property))
        root.style.removeProperty(property);
    } else if (root.style.getPropertyValue(property) !== stack) {
      root.style.setProperty(property, stack);
    }
  }
}

export function applyInterfaceFont(root: HTMLElement, value: unknown): void {
  const font = resolveFont('interface', value);
  applyFont(
    root,
    INTERFACE_FONT_PROPERTIES,
    font.kind === 'default' ? null : font.stack,
  );
}

export function applyCodeFont(root: HTMLElement, value: unknown): void {
  const font = resolveFont('code', value);
  applyFont(
    root,
    CODE_FONT_PROPERTIES,
    font.kind === 'default' ? null : font.stack,
  );
}
