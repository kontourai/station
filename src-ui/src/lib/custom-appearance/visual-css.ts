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
 * How much of the list's own colour covers a scene behind the desktop chat
 * list: less than the chrome, so the picture is there to see, and more as the
 * scene gets stronger. With the list's small text one step stronger and its
 * open and pointed-at rows solid, its words keep their contrast over every
 * part of every scene (the same test measures it).
 */
const listCover = (scene: number) =>
  Math.round(45 + 15 * Math.max(0, (scene - 0.65) / 0.35));

/**
 * How much of a scene stays behind a page's content on a phone. There the
 * scene is drawn taller, so a page's rows scroll over its subject. At this
 * share a row's title, meta line and time keep their contrast over every
 * part of every scene, in both themes (the same test measures it). The veil
 * is the rest, so a fainter scene gets a lighter one. A wide window's page
 * stands on the page colour itself: its faintest lines (a chart's axis, an
 * info mark) only keep 4.5:1 there, and the scene shows below its content.
 */
const SCENE_PAGE_PICTURE = 0.2;

/**
 * Every decision surface that can sit over the landscape. The landscape stays
 * on during a decision, so these draw the theme's opaque panel and keep the
 * contrast the theme is rated for. A row whose card is the theme's raised
 * panel says so with `--decision-surface`, which must be as opaque.
 * `[data-decision-surface]` is the hook for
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
    // A scene is the window's picture at the page's strength, and a column's
    // text scrolls over any part of it. The phone's chat list joins the
    // chrome's share, which its row titles, meta lines and icons keep their
    // contrast at; the desktop's has its own (`listCover`). The details column also holds muted labels and links, which only
    // the panel itself keeps readable, so it stands on the whole panel. A
    // photo's text blocks get their own backing below.
    // A picture alone pauses with the picture; a landscape keeps its columns.
    const list = landscape ? SCENE_CHROME_PANEL : 65;
    const details = landscape ? 100 : 65;
    (landscape ? kept : paused).push(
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
    kept.push(
      '.chat-dock__workspace > .chat-dock-inbox {',
      // Every small grey: names, dates, headings, notes and excerpts.
      '--text-tertiary: var(--text-secondary); --k-text-muted: var(--text-secondary);',
      '--k-text-faint: var(--text-secondary);',
      'background-color: var(--st-decoration-surface, color-mix(in srgb,',
      `var(--station-list-cover, var(--k-bg)) ${listCover(landscape)}%, transparent)) !important; }`,
      '.chat-dock-inbox .inbox-row:is(:hover, .is-current) { background-color: var(--k-panel); }',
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
      // A bar inside the dock's bar stands on that one's ground. A share of its
      // own on top made the middle of the bar lighter than both its ends.
      '.chat-dock__header [data-surface="chat-header"] {',
      'background-color: transparent !important; }',
      // Replies are read bare over a scene, so the transcript's own strip of
      // it is dimmed (StationLandscape.css holds the share per theme). The
      // bar and the composer's frame keep the page's strength.
      '.chat-dock__workspace:has(> .workspace-landscape) [data-surface="transcript"] {',
      'background-color: var(--st-decoration-surface, color-mix(in srgb,',
      'var(--k-bg) var(--station-transcript-dim, 0%), transparent)) !important; }',
      // A collapsed bar has only the page behind it, which already shows
      // the scene.
      '.app__main > .chat-dock.is-collapsed:not([data-closed-dock]) {',
      'background-color: var(--st-decoration-surface, transparent) !important; }',
      // A decision keeps the scene but never shows it through its own surface.
      `:is(${DECISION_SURFACE_SELECTOR}) { background-color: var(--decision-surface, var(--k-panel)) !important; }`,
      // In a sheet the opaque surface already extends to the edges.
      '.request-sheet__body > .input-request-card { background-color: var(--k-panel-raised) !important; }',
      // The approval card keeps its caution wash, laid over the opaque panel.
      '.tool-call:has(.approval-review-card) {',
      'background-image: linear-gradient(var(--st-warning-soft), var(--st-warning-soft)) !important; }',
    );
    const veil = Math.max(
      0,
      Math.round((1 - SCENE_PAGE_PICTURE / landscape) * 100),
    );
    kept.push(
      `:root { --station-page-veil-share: ${veil}%; }`,
      // A phone turns the share into its veil (`--station-page-veil`, with
      // the phone's other tokens in index.css); a wide window's is whole.
      // A framed page has one veil, its frame's, so its middle is no darker.
      ':where(.main-content :is(.route-transition > *, .page-frame):not(.page-frame *)) {',
      'background-image: linear-gradient(to bottom, color-mix(in srgb,',
      'var(--k-bg) var(--station-page-veil, 100%), transparent)',
      'calc(100% - var(--k-space-6)), transparent); }',
      // A wide window's page colour reaches from edge to edge, the scroll
      // bar's room included, so it is drawn behind the scroller. It is
      // anchored to the content's end and fades out below it, never under
      // text. A browser without anchors keeps the column above alone. A
      // narrow window draws only the bar's room there, in its veil: beside
      // the content, and nothing where the bar takes none (index.css).
      ':where(.main-content .route-transition) { anchor-name: --station-outlet; }',
      ':where(.main-content .route-transition > *) { anchor-name: --station-route; }',
      ':where(.main-content .page-frame) { anchor-name: --station-frame; }',
      ':where(.main-content > .content-view) { anchor-name: --station-scroller; }',
      // Two layers, the colour and its soft end, and neither may reach below
      // the page area: a layer there lets the area itself scroll when a field
      // takes the focus, and nobody can scroll its top back into view.
      '@supports (bottom: anchor(--a bottom)) {',
      '.main-content::before, .main-content::after {',
      "content: ''; position: absolute; z-index: -1; pointer-events: none;",
      'inset: 0 0 var(--station-page-floor, 0px) var(--station-page-from, 0);',
      '--page-colour: color-mix(in srgb, var(--k-bg) var(--station-page-veil, 100%), transparent); }',
      '.main-content::before { background: var(--page-colour);',
      'bottom: max(var(--station-page-floor, 0px),',
      'min(anchor(--station-route bottom, 100%),',
      'anchor(--station-frame bottom, 100%)) + var(--station-page-inset, 0px)); }',
      '.main-content::after {',
      '--page-fade: var(--station-page-fade, clamp(24px, 15vw - 130px, 160px));',
      'top: min(100%, max(anchor(--station-route bottom, 0%),',
      'anchor(--station-frame bottom, 0%)) - var(--station-page-inset, 1px));',
      'background: linear-gradient(to bottom, var(--page-colour), transparent)',
      '0 0 / 100% var(--page-fade) no-repeat; } }',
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
      `[data-surface="sidebar"], [data-surface="composer"], [data-surface="chat-header"], .chat-dock__header, [data-region] {`,
      `background-color: color-mix(in srgb, var(--k-panel) ${panelOpacity * 100}%, transparent) !important;}`,
    );
  }
  return { kept: kept.join(''), paused: paused.join('') };
}
