import {
  type CustomAppearance,
  parseCustomAppearance,
} from '@kontourai/station-contracts/custom-appearance';

/** Validate before interpolating any values into the typed appearance sheet. */
export function customAppearanceVisualCss(
  appearance: CustomAppearance,
): string {
  const parsed = parseCustomAppearance(appearance);
  if (!parsed.ok || !parsed.value.visual) return '';
  const { radius, fontSize, background, landscape, panelOpacity } =
    parsed.value.visual;
  const rules: string[] = [];
  if (radius !== undefined) {
    const size = `${radius}px !important`;
    rules.push(
      `:root {
        --radius-md: ${size};
        --radius-lg: ${size};
        --radius-xl: ${size};
        --k-radius-control: ${size};
        --k-radius-panel: ${size};
      }`,
      `[data-slot="button"], [data-surface="composer"] { border-radius: ${size}; }
      `,
    );
  }
  if (fontSize !== undefined) {
    // The person's own body size, still scaled by the device's Text size.
    const size = `calc(${fontSize}px * var(--st-font-scale, 1)) !important`;
    rules.push(`
      :root { --st-body: ${size}; --k-text-md: ${size}; }
      [data-surface="transcript"] { font-size: ${size}; }
    `);
  }
  if (landscape) {
    // This sheet is suspended synchronously during decisions and contrast checks.
    rules.push(
      '@media not (forced-colors: active) {',
      '@media not (prefers-contrast: more) {',
      `.workspace-landscape { display: block; opacity: ${landscape}; }`,
      '.main-content, .app-toolbar, [data-region] .chat-dock__content-area,',
      '[data-region] .new-chat-modal, [data-region] .start-composer--draft,',
      '[data-region] [data-surface="transcript"] { background-color: transparent !important; }',
      '@media (min-width: 769px) and (not ((max-height: 540px) and (pointer: coarse))) {',
      ':where(.app) > [data-surface="sidebar"] {',
      'background-color: color-mix(in srgb, var(--k-panel) 55%, transparent) !important;',
      '}}}}',
    );
  }
  if (background) {
    const { size, position, dim, dataUrl } = background;
    const overlay = `color-mix(in srgb, var(--k-bg) ${dim * 100}%, transparent)`;
    rules.push(
      `.main-content, [data-region] .chat-dock__content-area,`,
      `[data-region] [data-surface="transcript"] {`,
      `background-image: linear-gradient(${overlay}, ${overlay}), url("${dataUrl}") !important;`,
      `background-size: ${size === 'tile' ? 'auto' : size} !important;`,
      `background-position: ${position} !important;`,
      `background-repeat: ${size === 'tile' ? 'repeat' : 'no-repeat'} !important;}`,
    );
  }
  if (panelOpacity !== undefined) {
    rules.push(
      `[data-surface="sidebar"], [data-surface="composer"], [data-surface="chat-header"], [data-region] {`,
      `background-color: color-mix(in srgb, var(--k-panel) ${panelOpacity * 100}%, transparent) !important;}`,
    );
  }
  return rules.join('');
}
