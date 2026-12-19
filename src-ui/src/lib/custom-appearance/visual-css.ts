import {
  type CustomAppearance,
  parseCustomAppearance,
} from '@kontourai/station-contracts/custom-appearance';

/**
 * How much of the panel stays in the chrome a scene shows through. At this
 * share a bar's title, subtitle and icons keep their contrast over the
 * brightest and darkest parts of every scene at full strength, in both
 * themes (`dock-chrome-landscape.browser.test.tsx` measures it).
 */
const SCENE_CHROME_PANEL = 72;

/**
 * How much of a scene stays behind a page's content on a phone. There the
 * scene is drawn taller, so a page's rows scroll over its subject. At this
 * share a row's title, meta line and time keep their contrast over every
 * part of every scene, in both themes (the same test measures it). The veil
 * is the rest, so a fainter scene gets a lighter one.
 */
const SCENE_PAGE_PICTURE = 0.2;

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
    // A scene is the window's picture at the page's strength, and a column's
    // text scrolls over any part of it. The chat list joins the chrome's
    // share, which its row titles, meta lines and icons keep their contrast
    // at. The details column also holds muted labels and links, which only
    // the panel itself keeps readable, so it stands on the whole panel. A
    // photo's text blocks get their own backing below.
    const list = landscape ? SCENE_CHROME_PANEL : 65;
    const details = landscape ? 100 : 65;
    rules.push(
      // A scene is drawn once behind the whole dock, bar and composer
      // included (StationLandscape.css), so there the base is the dock's.
      '.chat-dock__workspace, .chat-dock:has(.chat-dock__workspace > .workspace-landscape) {',
      'background-color: var(--k-bg) !important; }',
      '.chat-dock__workspace:has(> .workspace-landscape) {',
      'background-color: var(--st-decoration-surface, transparent) !important; }',
      '.chat-dock__workspace > :is(.chat-dock-inbox, .mobile-inbox) {',
      'background-color: var(--st-decoration-surface,',
      `color-mix(in srgb, var(--k-panel) ${list}%, transparent)) !important; }`,
      '.chat-dock__workspace > :is(.session-context-card,',
      '.chat-inspector:not(.chat-inspector--overlay)) {',
      'background-color: var(--st-decoration-surface,',
      `color-mix(in srgb, var(--k-panel) ${details}%, transparent)) !important; }`,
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
      // The chrome a scene shows through, at one strength: the folded
      // sidebar, a dock's bar and the composer's frame. Under a photo they
      // stay opaque, and a theme's own panel opacity (below) wins.
      ':where(.app) > [data-surface="sidebar"]:not(.sidebar--expanded),',
      ':where(.chat-dock) :is(.chat-dock__header, [data-surface="chat-header"], [data-surface="composer"]) {',
      'background-color: var(--st-decoration-surface,',
      `color-mix(in srgb, var(--k-panel) ${SCENE_CHROME_PANEL}%, transparent)) !important; }`,
      // Replies are read bare over a scene, so the transcript's own strip of
      // it is dimmed (StationLandscape.css holds the share per theme). The
      // bar and the composer's frame keep the page's strength.
      '.chat-dock__workspace:has(> .workspace-landscape) [data-surface="transcript"] {',
      'background-color: var(--st-decoration-surface, color-mix(in srgb,',
      'var(--k-bg) var(--station-transcript-dim, 0%), transparent)) !important; }',
      // A collapsed bar has only the page behind it, which already shows
      // the scene.
      '.app__main > .chat-dock.is-collapsed {',
      'background-color: var(--st-decoration-surface, transparent) !important; }',
    );
    // A page's own content, not the space under it: the veil ends with the
    // content, fading out in its closing pad, and a route that paints its own
    // background keeps it.
    const veil = Math.max(
      0,
      Math.round((1 - SCENE_PAGE_PICTURE / landscape) * 100),
    );
    // Only a phone turns the share into a veil (`--station-page-veil`, with
    // the phone's other tokens in index.css); a wide window's is clear.
    rules.push(
      `:root { --station-page-veil-share: ${veil}%; }`,
      ':where(.main-content :is(.route-transition > *, .page-frame)) {',
      'background-image: linear-gradient(to bottom, color-mix(in srgb,',
      'var(--k-bg) var(--station-page-veil, 0%), transparent)',
      'calc(100% - var(--k-space-6)), transparent); }',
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
    rules.push(
      `[data-surface="sidebar"], [data-surface="composer"], [data-surface="chat-header"], .chat-dock__header, [data-region] {`,
      `background-color: color-mix(in srgb, var(--k-panel) ${panelOpacity * 100}%, transparent) !important;}`,
    );
  }
  return rules.join('');
}
