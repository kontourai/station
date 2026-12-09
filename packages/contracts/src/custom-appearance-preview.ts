import {
  APPEARANCE_MODES,
  APPEARANCE_ROLE_PROPERTIES,
  type AppearanceMode,
  CUSTOM_APPEARANCE_CSS_MAX_LENGTH,
  CUSTOM_APPEARANCE_PREVIEW_SECONDS,
  CUSTOM_CSS_ALLOWED_AT_RULES,
  isAppearanceHex,
  isPlainObject,
} from './custom-appearance-constants.js';
import {
  type CustomAppearance,
  type CustomAppearanceContrastResult,
  type CustomAppearanceViolation,
  parseCustomAppearance,
} from './custom-appearance-parse.js';

export type ContrastRatio = (a: string, b: string) => number;

/** The text partner of an accent: whichever of black and white reads better on it. */
export function appearanceAccentContrast(
  accent: string,
  ratio: ContrastRatio,
): '#000000' | '#ffffff' {
  return ratio('#000000', accent) >= ratio('#ffffff', accent)
    ? '#000000'
    : '#ffffff';
}

export const APPEARANCE_TEXT = 4.5;
const SURFACES = ['--k-bg', '--k-panel', '--k-panel-raised'] as const;
const TONES = [
  '--k-positive',
  '--k-caution',
  '--k-negative',
  '--k-active',
] as const;

/**
 * The text-on-surface rules a palette is rated against: the color-theme
 * catalog's rules (`color-theme-contrast.test.ts`, DESIGN.md "Colors",
 * `validateBrandOverride`'s brand-as-text pair and Station's action-as-text
 * rule), all at the 4.5:1 text threshold. `accent` stands for the brand and
 * action roles, `accent-contrast` for their derived text partner.
 */
export const APPEARANCE_CONTRAST_RULES: readonly {
  foreground: string;
  surface: string;
}[] = [
  ...(
    ['--k-text', '--k-text-muted', '--k-text-faint', 'accent'] as const
  ).flatMap((foreground) =>
    SURFACES.map((surface) => ({ foreground, surface })),
  ),
  ...TONES.flatMap((tone) => [
    { foreground: tone, surface: '--k-bg' },
    { foreground: tone, surface: '--k-panel' },
    { foreground: '--k-status-contrast', surface: tone },
  ]),
  { foreground: 'accent-contrast', surface: 'accent' },
];

/**
 * Rate one mode's values. Only pairs whose two values are both known are
 * rated, so the server rates what a proposal names on its own and the
 * browser rates the full computed set.
 */
export function rateAppearancePalette(
  mode: AppearanceMode,
  values: Partial<Record<string, string>>,
  ratio: ContrastRatio,
): CustomAppearanceContrastResult[] {
  const known: Partial<Record<string, string>> = { ...values };
  if (known.accent && !known['accent-contrast'])
    known['accent-contrast'] = appearanceAccentContrast(known.accent, ratio);
  const results: CustomAppearanceContrastResult[] = [];
  for (const { foreground, surface } of APPEARANCE_CONTRAST_RULES) {
    const fg = known[foreground];
    const bg = known[surface];
    if (!isAppearanceHex(fg) || !isAppearanceHex(bg)) continue;
    const value = ratio(fg, bg);
    results.push({
      mode,
      foreground,
      surface,
      ratio: Math.round(value * 100) / 100,
      minimum: APPEARANCE_TEXT,
      pass: value >= APPEARANCE_TEXT,
    });
  }
  return results;
}

/** The pairs a proposal's own values fail, as violations. */
export function appearanceContrastViolations(
  appearance: CustomAppearance,
  ratio: ContrastRatio,
): CustomAppearanceViolation[] {
  const violations: CustomAppearanceViolation[] = [];
  for (const mode of APPEARANCE_MODES) {
    const palette = appearance.palette[mode];
    if (!palette) continue;
    const values = { ...palette.roles, accent: palette.accent };
    for (const result of rateAppearancePalette(mode, values, ratio))
      if (!result.pass)
        violations.push({
          kind: 'contrast',
          message: `${mode}: ${result.foreground} on ${result.surface} is ${result.ratio}:1; text needs ${result.minimum}:1.`,
        });
  }
  return violations;
}

export interface AppearanceHook {
  id: string;
  selector: string;
  description: string;
}

/**
 * The stable selectors custom CSS may rely on. Each is rendered by the
 * component that owns it, and a test per owner renders it and queries the
 * selector. Class names are not part of this contract and change freely.
 */
export const APPEARANCE_HOOKS: readonly AppearanceHook[] = [
  {
    id: 'sidebar',
    selector: '[data-surface="sidebar"]',
    description: 'The primary navigation sidebar.',
  },
  {
    id: 'region-left',
    selector: '[data-region="left"]',
    description: 'A docked pane region on the left.',
  },
  {
    id: 'region-right',
    selector: '[data-region="right"]',
    description: 'A docked pane region on the right (the chat dock).',
  },
  {
    id: 'region-bottom',
    selector: '[data-region="bottom"]',
    description: 'A docked pane region along the bottom.',
  },
  {
    id: 'chat-header',
    selector: '[data-surface="chat-header"]',
    description: 'The header of the chat dock: title, engine and actions.',
  },
  {
    id: 'transcript',
    selector: '[data-surface="transcript"]',
    description: 'The scrolling list of messages in a conversation.',
  },
  {
    id: 'user-message',
    selector: '[data-surface="message"][data-message-role="user"]',
    description: 'One message the person sent.',
  },
  {
    id: 'assistant-message',
    selector: '[data-surface="message"][data-message-role="assistant"]',
    description: 'One message from the agent.',
  },
  {
    id: 'composer',
    selector: '[data-surface="composer"]',
    description: 'The message composer: text box, attachments and Send.',
  },
  {
    id: 'dialog',
    selector: '[data-surface="dialog"]',
    description: 'A standard dialog panel.',
  },
  {
    id: 'menu',
    selector: '[data-surface="menu"]',
    description: 'An action or context menu.',
  },
  {
    id: 'button',
    selector: '[data-slot="button"]',
    description: 'A standard Station button.',
  },
];

/** What an agent is told before proposing. */
export const CUSTOM_APPEARANCE_GUIDE = {
  summary:
    'Propose small changes. You cannot see the result: the person previews it at /appearance, Keeps or Discards it, and the preview reverts by itself after ' +
    `${CUSTOM_APPEARANCE_PREVIEW_SECONDS} seconds. After they preview, get_appearance returns a render report: which hooks matched, contrast on the computed colours, and any CSS the browser removed.`,
  palette:
    'palette.dark and palette.light each take roles (a map of the roles below to #rgb or #rrggbb) and accent (one hex for brand, action and focus; its text colour is derived). Unset roles keep the current theme. Text roles must reach 4.5:1 on bg, panel and panel-raised.',
  css: `At most ${CUSTOM_APPEARANCE_CSS_MAX_LENGTH} characters, applied after Station's styles. No @import, @font-face, backslash escapes, image-set(), cross-fade(), image(), src(), attr(), or url() other than data: (and #fragment in filter, mask, clip-path and marker). Allowed at-rules: ${CUSTOM_CSS_ALLOWED_AT_RULES.map((r) => `@${r}`).join(', ')}. Use the hook selectors; class names change without notice. In a data: SVG inside url(), use single quotes or percent-encode double quotes (%22): a double quote inside a single-quoted string is refused. When you set a background, set its text colour too: contrast is rated on the palette, not on your CSS. In the render report, a stripped entry for (sheet) means the browser refused the whole CSS. Custom CSS is switched off while any approval or consent prompt is on screen.`,
  roles: APPEARANCE_ROLE_PROPERTIES,
  hooks: APPEARANCE_HOOKS,
  openPath: '/appearance',
} as const;

export const CUSTOM_APPEARANCE_THEME_PACK_MAX_BYTES = 1536 * 1024;

export interface CustomAppearanceThemePack {
  format: 'station-appearance';
  version: 1;
  appearance: CustomAppearance;
}

/** Portable packs carry appearance bytes only, never owner or proposal state. */
export function createCustomAppearanceThemePack(
  appearance: CustomAppearance,
): CustomAppearanceThemePack {
  const parsed = parseCustomAppearance(appearance);
  if (!parsed.ok)
    throw new Error(parsed.violations.map((v) => v.message).join(' '));
  const pack: CustomAppearanceThemePack = {
    format: 'station-appearance',
    version: 1,
    appearance: parsed.value,
  };
  if (
    new TextEncoder().encode(JSON.stringify(pack)).length >
    CUSTOM_APPEARANCE_THEME_PACK_MAX_BYTES
  )
    throw new Error('Theme pack is too large.');
  return pack;
}

export function parseCustomAppearanceThemePack(
  input: unknown,
):
  | { ok: true; value: CustomAppearanceThemePack }
  | { ok: false; violations: CustomAppearanceViolation[] } {
  const invalid = (message: string) => ({
    ok: false as const,
    violations: [{ kind: 'invalid-shape' as const, message }],
  });
  if (typeof input === 'string') {
    if (
      input.length > CUSTOM_APPEARANCE_THEME_PACK_MAX_BYTES ||
      new TextEncoder().encode(input).length >
        CUSTOM_APPEARANCE_THEME_PACK_MAX_BYTES
    )
      return invalid('Theme pack is too large.');
    try {
      input = JSON.parse(input);
    } catch {
      return invalid('Theme pack must be valid JSON.');
    }
  }
  if (
    !isPlainObject(input) ||
    input.format !== 'station-appearance' ||
    input.version !== 1 ||
    Object.keys(input).some(
      (key) => !['format', 'version', 'appearance'].includes(key),
    )
  )
    return invalid('Unsupported theme pack format, version or fields.');
  const parsed = parseCustomAppearance(input.appearance);
  if (!parsed.ok) return parsed;
  const pack: CustomAppearanceThemePack = {
    format: 'station-appearance',
    version: 1,
    appearance: parsed.value,
  };
  if (
    new TextEncoder().encode(JSON.stringify(pack)).length >
    CUSTOM_APPEARANCE_THEME_PACK_MAX_BYTES
  )
    return invalid('Theme pack is too large.');
  return { ok: true, value: pack };
}
