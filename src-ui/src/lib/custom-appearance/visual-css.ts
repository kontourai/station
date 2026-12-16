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
  if (landscape || background) {
    // Only inline columns share the image. Sheets and dialogs stay opaque.
    // Keep an opaque base under the dock even with reduced panel opacity.
    const tint = landscape ? 30 : 65;
    rules.push(
      '.chat-dock__workspace { background-color: var(--k-bg) !important; }',
      '.chat-dock__workspace > :is(.chat-dock-inbox, .mobile-inbox,',
      '.session-context-card, .chat-inspector:not(.chat-inspector--overlay)) {',
      'background-color: var(--st-decoration-surface,',
      `color-mix(in srgb, var(--k-panel) ${tint}%, transparent)) !important; }`,
      '.chat-dock__workspace .session-context-card__footer {',
      'background-color: color-mix(in srgb, var(--k-panel) 75%, transparent); }',
      '.chat-dock__workspace .chat-inspector__details.session-context-card,',
      '.chat-dock__workspace .chat-dock__content-area,',
      '.chat-dock__workspace [data-surface="transcript"],',
      '.chat-dock__workspace .new-chat-modal, .chat-dock__workspace .start-composer--draft {',
      'background-color: var(--st-decoration-surface, transparent) !important; }',
    );
  }
  if (landscape) {
    rules.push(
      `.workspace-landscape { display: var(--st-decoration-display, block); opacity: ${landscape}; }`,
      '.main-content, .app-toolbar {',
      'background-color: var(--st-decoration-surface, transparent) !important; }',
      ':where(.app) > [data-surface="sidebar"]:not(.sidebar--expanded) {',
      'background-color: var(--st-decoration-surface,',
      'color-mix(in srgb, var(--k-panel) 55%, transparent)) !important; }',
    );
  }
  if (background) {
    const { size, position, dim, dataUrl } = background;
    const overlay = `color-mix(in srgb, var(--k-bg) ${dim * 100}%, transparent)`;
    rules.push(
      '.main-content, .chat-dock__workspace {',
      `background-image: var(--st-decoration-image, linear-gradient(${overlay}, ${overlay}), url("${dataUrl}")) !important;`,
      `background-size: ${size === 'tile' ? 'auto' : size} !important;`,
      `background-position: ${position} !important;`,
      `background-repeat: ${size === 'tile' ? 'repeat' : 'no-repeat'} !important;}`,
      // A single bright or dark patch can sit behind a label after cropping.
      // Back the text with the same surface its theme is rated against.
      // Leave the gaps clear and avoid inspecting photos on every scroll.
      `
        :where(.chat-dock__workspace) .inbox-row { background-color: var(--k-panel); }
        .chat-dock__workspace :is(
          .chat-dock-inbox__toolbar, .chat-inspector__tabs,
          .session-context-card__section, .session-context-card__title,
          .session-context-card__rows, .session-context-card__summary,
          .session-context-card__usage, .session-context-card__footer
        ),
        :is(.main-content, .chat-dock__workspace) :is(
          [data-surface="composer"], [data-surface="chat-header"]
        ) { background-color: var(--k-panel) !important; }
        .chat-dock__workspace [data-surface="message"]:not([data-message-role="user"]) {
          background-color: var(--k-bg);
          border-radius: var(--k-radius-md);
          box-shadow: 0 0 0 var(--k-space-1) var(--k-bg);
        }
      `,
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
