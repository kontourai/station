import {
  type CustomAppearance,
  parseCustomAppearance,
} from '@kontourai/station-contracts/custom-appearance';

/**
 * Every decision surface that can sit over the landscape. The landscape stays
 * on during a decision, so these draw the theme's opaque panel and keep the
 * contrast the theme is rated for. `[data-decision-surface]` is the hook for
 * an owner that is not listed by class.
 */
const DECISION_SURFACE_SELECTOR = [
  '[data-decision-surface]',
  '.tool-call:has(.approval-review-card, .approval-decision-row)',
  '.approval-review-row',
  '.inbox-row:has(.inbox-row__approval)',
  '.exact-request',
  '.input-request-card',
  '.input-reply',
  '.agent-schedule-card',
  '.share-answer__pairing',
  '.toast-card--approval',
].join(', ');

/**
 * The typed appearance sheet, split by what a decision may sit over.
 *
 * `kept` stays in the cascade during a decision: radius, text size and the
 * landscape Station draws itself (client artwork, theme-derived colours), with
 * every decision surface held on an opaque panel. `paused` is switched off
 * while a decision surface is mounted: an uploaded picture (pixels the person
 * supplied) and panel opacity, which would make a decision's host translucent.
 */
export interface CustomAppearanceVisualSheets {
  kept: string;
  paused: string;
}

/** Validate before interpolating any values into the typed appearance sheets. */
export function customAppearanceVisualCss(
  appearance: CustomAppearance,
): CustomAppearanceVisualSheets {
  const parsed = parseCustomAppearance(appearance);
  if (!parsed.ok || !parsed.value.visual) return { kept: '', paused: '' };
  const { radius, fontSize, background, landscape, panelOpacity } =
    parsed.value.visual;
  const kept: string[] = [];
  const paused: string[] = [];
  if (radius !== undefined) {
    const size = `${radius}px !important`;
    kept.push(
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
    kept.push(`
      :root { --st-body: ${size}; --k-text-md: ${size}; }
      [data-surface="transcript"] { font-size: ${size}; }
    `);
  }
  if (landscape || background) {
    // Only inline columns share the image. Sheets and dialogs stay opaque.
    // Keep an opaque base under the dock even with reduced panel opacity.
    // A picture alone pauses with the picture; a landscape keeps its columns.
    const tint = landscape ? 30 : 65;
    (landscape ? kept : paused).push(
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
    kept.push(
      `.workspace-landscape { display: var(--st-decoration-display, block); opacity: ${landscape}; }`,
      '.main-content, .app-toolbar {',
      'background-color: var(--st-decoration-surface, transparent) !important; }',
      ':where(.app) > [data-surface="sidebar"]:not(.sidebar--expanded) {',
      'background-color: var(--st-decoration-surface,',
      'color-mix(in srgb, var(--k-panel) 55%, transparent)) !important; }',
      // A decision keeps the scene but never shows it through its own surface.
      `:is(${DECISION_SURFACE_SELECTOR}) { background-color: var(--k-panel) !important; }`,
      // The approval card keeps its caution wash, laid over the opaque panel.
      '.tool-call:has(.approval-review-card) {',
      'background-image: linear-gradient(var(--st-warning-soft), var(--st-warning-soft)) !important; }',
    );
  }
  if (background) {
    const { size, position, dim, dataUrl } = background;
    const overlay = `color-mix(in srgb, var(--k-bg) ${dim * 100}%, transparent)`;
    paused.push(
      '.main-content, .chat-dock__workspace {',
      `background-image: var(--st-decoration-image, linear-gradient(${overlay}, ${overlay}), url("${dataUrl}")) !important;`,
      `background-size: ${size === 'tile' ? 'auto' : size} !important;`,
      `background-position: ${position} !important;`,
      `background-repeat: ${size === 'tile' ? 'repeat' : 'no-repeat'} !important;}`,
      // A single bright or dark patch can sit behind a label after cropping.
      // Back the text with the same surface its theme is rated against.
      // Leave the gaps clear and avoid inspecting photos on every scroll.
      ':where(.chat-dock__workspace) .inbox-row { background-color: var(--k-panel); }',
      '.chat-dock__workspace :is(',
      '  .chat-dock-inbox__toolbar, .chat-inspector__tabs,',
      '  .session-context-card__section, .session-context-card__title,',
      '  .session-context-card__rows, .session-context-card__summary,',
      '  .session-context-card__usage, .session-context-card__footer',
      '),',
      ':is(.main-content, .chat-dock__workspace) :is(',
      '  [data-surface="composer"], [data-surface="chat-header"]',
      ') { background-color: var(--k-panel) !important; }',
      '.chat-dock__workspace [data-surface="message"]:not([data-message-role="user"]) {',
      '  background-color: var(--k-bg);',
      '  border-radius: var(--k-radius-md);',
      '  box-shadow: 0 0 0 var(--k-space-1) var(--k-bg);',
      '}',
    );
  }
  if (panelOpacity !== undefined) {
    paused.push(
      `[data-surface="sidebar"], [data-surface="composer"], [data-surface="chat-header"], [data-region] {`,
      `background-color: color-mix(in srgb, var(--k-panel) ${panelOpacity * 100}%, transparent) !important;}`,
    );
  }
  return { kept: kept.join(''), paused: paused.join('') };
}
