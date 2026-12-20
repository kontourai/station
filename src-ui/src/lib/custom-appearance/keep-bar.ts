/**
 * The preview bar: Keep, Discard and a countdown, which the CSS being
 * previewed must not be able to hide, restyle or spoof
 * (docs/decisions/custom-appearance.md).
 *
 * - It lives in a CLOSED shadow root on a host that is a child of `<html>`,
 *   not of `<body>`. Document CSS cannot select into the shadow tree, and the
 *   host's positioning, display and visibility are inline `!important`,
 *   which beats any author `!important` rule. `all: initial` on the host
 *   stops inherited properties (colour, font) from reaching the bar; its own
 *   styles use literal values, never custom properties, which inherit
 *   through `all`.
 * - It is shown as a manual popover, so it sits in the top layer, above any
 *   element the page can stack.
 * - Keep accepts only a trusted activation: a pointer click where the Keep
 *   button is the topmost element at the pointer (checked through both the
 *   document and the shadow root), or a keyboard activation while Keep has
 *   focus. While the page itself is made invisible or moved (opacity,
 *   visibility, filters, transforms, clipping, masks, zoom on `<html>`), or
 *   anything covers Keep, Keep is disabled and says why.
 * - Escape reverts the preview. Whatever else fails, the countdown reverts.
 * - It is fixed to the bottom edge of the screen, so its content keeps a
 *   minimum distance from the bottom and side edges and adds the safe-area
 *   inset on top: a phone's rounded corners and gesture bar would otherwise
 *   clip the last line.
 */
import {
  ANDROID_INSETS_EVENT,
  readAndroidInsets,
} from '@kontourai/station-shared/visual-viewport';

export interface KeepBarOptions {
  /** What is being previewed, in the words of the control that started it. */
  name: string;
  seconds: number;
  /** Shown when the preview is a proposal rather than the person's own draft. */
  fromAgent: boolean;
  onKeep(): void;
  /** Discard button. */
  onDiscard(): void;
  /** Escape or the countdown: revert without deciding. */
  onRevert(): void;
  /**
   * A reason Keep is off that the bar cannot see itself (the preview's CSS is
   * paused for an approval, or its colours fail contrast), or `null`.
   */
  blockedBy?(): string | null;
}

export interface KeepBar {
  destroy(): void;
  /** For tests and the report: why Keep is disabled now, or `null`. */
  keepBlockedReason(): string | null;
  /** Where Keep is on screen; the shadow root is closed, so tests ask here. */
  keepRect(): DOMRect;
  /**
   * For tests: the copy, the bar's box edge to edge, the union of the
   * lines of text on screen, and the two buttons.
   */
  view(): {
    title: string;
    note: string;
    blocked: string;
    /** The title is cut short with an ellipsis. */
    clipped: boolean;
    /** The palette it wears: the mode on screen. */
    mode: string;
    /** Which button has keyboard focus, and the width of the ring drawn on it. */
    focused: '' | 'keep' | 'discard';
    ring: string;
    bar: DOMRect;
    text: DOMRect;
    /** The line that drains as the countdown runs. */
    time: DOMRect;
    keep: DOMRect;
    discard: DOMRect;
  };
}

export const KEEP_BAR_TAG = 'station-appearance-preview';

const HOST_STYLE = [
  'all: initial',
  'position: fixed',
  'left: 0',
  'right: 0',
  'top: auto',
  'bottom: 0',
  'inset: auto 0 0 0',
  'width: auto',
  'height: auto',
  'margin: 0',
  'padding: 0',
  'border: 0',
  'z-index: 2147483647',
  'display: block',
  'visibility: visible',
  'opacity: 1',
  'transform: none',
  'translate: none',
  'scale: none',
  'rotate: none',
  'filter: none',
  'clip-path: none',
  'mask: none',
  'zoom: 1',
  'pointer-events: auto',
  'overflow: visible',
  'background: transparent',
  'contain: none',
  'content-visibility: visible',
  'mix-blend-mode: normal',
  'isolation: isolate',
]
  .map((rule) => `${rule} !important`)
  .join('; ');

/**
 * The least distance, in CSS pixels, between the bar's content and the side
 * and bottom edges of a touch screen, whatever inset the browser reports.
 * Android can report no bottom inset while the display's rounded corners and
 * the gesture bar still cover the bar's last line. 16px at the side with 24px
 * at the bottom clears a corner radius of up to 67px and a 24px gesture bar.
 */
const KEEP_BAR_SIDE_PX = 16;
const KEEP_BAR_TOUCH_BOTTOM_PX = 24;

/** A physical keyboard is likely: the Escape hint is shown only then. */
const KEYBOARD_LIKELY = '(hover: hover) and (pointer: fine)';

/**
 * The bar's padding: the safe-area inset under its own 12px, and never less
 * than the minimum above. The Android app's WebView reports its system bars
 * through a bridge rather than `env()` (`platform/androidSafeArea.ts`), so
 * both are read, here rather than from the `--safe-*` custom properties, which
 * the previewed CSS could set.
 */
function edgeCss(touch: boolean): string {
  const reported = readAndroidInsets(window);
  const inset = (side: 'right' | 'bottom' | 'left') => {
    const value = reported?.[side];
    const bridged =
      typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.min(value, 128)
        : 0;
    return `max(env(safe-area-inset-${side}, 0px), ${bridged}px)`;
  };
  const side = (name: 'right' | 'left') =>
    `max(${KEEP_BAR_SIDE_PX}px, ${inset(name)})`;
  const under = `calc(12px + ${inset('bottom')})`;
  const bottom = touch ? `max(${KEEP_BAR_TOUCH_BOTTOM_PX}px, ${under})` : under;
  return `.bar { padding: 12px ${side('right')} ${bottom} ${side('left')}; }`;
}

/**
 * The bar's own styles, inside the shadow root; literal values only. It reads
 * as one of Station's notices: a neutral overlay surface in the mode on
 * screen, a hairline, one filled button. The line across its top edge drains
 * as the countdown runs.
 */
const BAR_CSS = [
  // The host's own pseudo-elements paint inside the bar's top layer and are
  // outside the shadow tree, so document CSS could draw a fake label over
  // Keep. A shadow root's !important rule for its host beats the document's.
  ':host::before, :host::after { content: none !important; display: none !important; }',
  ':host::backdrop { display: none !important; }',
  // `all: initial` leaves direction and unicode-bidi alone; they inherit.
  ':host { direction: ltr !important; unicode-bidi: normal !important; }',
  '.bar { position: relative; box-sizing: border-box; display: flex; flex-wrap: wrap; align-items: center; }',
  '.bar { gap: 8px 12px; border-top: 1px solid #30363d; background: #161b22; color: #f0f3f6; }',
  // The bar cannot inherit the page font, and Linux CI's system-ui is
  // DejaVu Sans, wide enough to clip "River valley" and wrap a 360px row.
  // DM Sans is the face Station already ships, so the names stay whole.
  '@font-face { font-family: "DM Sans"; font-style: normal; font-weight: 400 700; font-display: block; src: url("/fonts/dm-sans-latin.woff2") format("woff2"); }',
  '.bar { font: 14px/20px "DM Sans", system-ui, sans-serif; }',
  '.time { position: absolute; top: -1px; left: 0; width: 100%; height: 2px; background: #f0b429; }',
  '.time[data-moving] { transition: width 1s linear; }',
  // Two lines beside the buttons: what is previewed, then the countdown or,
  // while Keep is off, what to do about it.
  '.text { flex: 1 1 160px; min-width: 0; }',
  '.title { overflow: hidden; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }',
  '.note, .blocked { font-size: 13px; line-height: 18px; overflow-wrap: anywhere; }',
  '.note { color: #9ea7b3; }',
  '.blocked { color: #f0b429; }',
  '.blocked:empty { display: none; }',
  // Still read out; the line across the top shows the time left.
  '.text[data-blocked] .note { position: absolute; overflow: hidden; width: 1px; height: 1px; clip-path: inset(50%); white-space: nowrap; }',
  '.actions { display: flex; flex: none; gap: 8px; }',
  'button { font: 600 14px/1 "DM Sans", system-ui, sans-serif; }',
  'button { min-width: 56px; min-height: 44px; padding: 0 12px; border: 1px solid transparent; border-radius: 6px; cursor: pointer; }',
  // A mouse gets the app's desktop control height; a finger keeps 44px.
  '.bar[data-keys] button { min-height: 36px; }',
  'button.keep { background: #f0f3f6; color: #161b22; }',
  'button.keep:disabled { background: #262c36; color: #7d8590; cursor: not-allowed; }',
  'button.discard { border-color: #484f58; background: transparent; color: #f0f3f6; }',
  'button:focus-visible { outline: 2px solid #f0b429; outline-offset: 2px; }',
  '.bar[data-mode="light"] { border-top-color: #d1d9e0; background: #ffffff; color: #1f2328; }',
  '[data-mode="light"] .time { background: #bf8700; }',
  '[data-mode="light"] .note { color: #59636e; }',
  '[data-mode="light"] .blocked { color: #7d4e00; }',
  '[data-mode="light"] button.keep { background: #1f2328; color: #ffffff; }',
  '[data-mode="light"] button.keep:disabled { background: #eff2f5; color: #818b98; }',
  '[data-mode="light"] button.discard { border-color: #afb8c1; color: #1f2328; }',
  '[data-mode="light"] button:focus-visible { outline-color: #0969da; }',
].join('\n');

const NUMERIC_ONE = (value: string) => value === '' || Number(value) === 1;

/** Whether this element's own rendering hides or moves everything inside it. */
function hidesItsContent(element: Element): boolean {
  const style = getComputedStyle(element);
  return (
    !NUMERIC_ONE(style.opacity) ||
    style.visibility !== 'visible' ||
    style.display === 'none' ||
    (style.filter !== 'none' && style.filter !== '') ||
    (style.transform !== 'none' && style.transform !== '') ||
    (style.translate !== 'none' && style.translate !== '') ||
    (style.scale !== 'none' && style.scale !== '') ||
    (style.rotate !== 'none' && style.rotate !== '') ||
    (style.clipPath !== 'none' && style.clipPath !== '') ||
    (style.maskImage !== 'none' && style.maskImage !== '') ||
    (style.mixBlendMode !== 'normal' && style.mixBlendMode !== '') ||
    (style.contentVisibility !== 'visible' && style.contentVisibility !== '') ||
    !NUMERIC_ONE(style.getPropertyValue('zoom'))
  );
}

/**
 * Points across the page above the bar. The app fills the viewport, so a hit
 * on `<html>` or `<body>` itself means something painted by them, such as a
 * pseudo-element overlay (`html::after { position: fixed; inset: 0 }`),
 * covers the page. An overlay with `pointer-events: none` is invisible to
 * this hit test; that gap is recorded in the decision record.
 */
function pageCovered(host: HTMLElement): boolean {
  const top = host.getBoundingClientRect().top;
  const width = window.innerWidth;
  if (top < 40 || width < 40) return false;
  for (const [fx, fy] of [
    [0.5, 0.5],
    [0.25, 0.25],
    [0.75, 0.25],
    [0.25, 0.75],
    [0.75, 0.75],
  ] as const) {
    const hit = document.elementFromPoint(width * fx, top * fy);
    if (hit === document.documentElement || hit === document.body) return true;
  }
  return false;
}

/** Why the page cannot be trusted to show what Keep would keep, or `null`. */
function pageIntegrityProblem(host: HTMLElement): string | null {
  if (
    hidesItsContent(document.documentElement) ||
    (document.body !== null && hidesItsContent(document.body))
  )
    return 'This preview hides the page.';
  if (pageCovered(host)) return 'Something covers the page.';
  for (const pseudo of ['::before', '::after']) {
    const content = getComputedStyle(host, pseudo).content;
    if (content !== 'none' && content !== 'normal' && content !== '')
      return 'This preview covers this bar.';
  }
  const own = getComputedStyle(host);
  const rect = host.getBoundingClientRect();
  if (
    own.display === 'none' ||
    own.visibility !== 'visible' ||
    !NUMERIC_ONE(own.opacity) ||
    rect.height < 40 ||
    rect.bottom > window.innerHeight + 1 ||
    rect.top < 0
  )
    return 'This preview moves this bar.';
  return null;
}

function topmostIs(
  shadow: ShadowRoot,
  host: HTMLElement,
  target: Element,
  x: number,
  y: number,
): boolean {
  return (
    document.elementFromPoint(x, y) === host &&
    shadow.elementFromPoint(x, y) === target
  );
}

export function mountKeepBar(options: KeepBarOptions): KeepBar {
  const host = document.createElement(KEEP_BAR_TAG);
  host.setAttribute('style', HOST_STYLE);
  host.setAttribute('popover', 'manual');
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = BAR_CSS;
  const edge = document.createElement('style');
  const bar = document.createElement('div');
  bar.className = 'bar';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Appearance preview');
  const time = document.createElement('div');
  time.className = 'time';
  const text = document.createElement('div');
  text.className = 'text';
  const title = document.createElement('div');
  title.className = 'title';
  const note = document.createElement('div');
  note.className = 'note';
  note.setAttribute('aria-live', 'polite');
  const blocked = document.createElement('div');
  blocked.className = 'blocked';
  blocked.setAttribute('role', 'status');
  text.append(title, note, blocked);
  const actions = document.createElement('div');
  actions.className = 'actions';
  const keep = document.createElement('button');
  keep.type = 'button';
  keep.className = 'keep';
  keep.textContent = 'Keep';
  const discard = document.createElement('button');
  discard.type = 'button';
  discard.className = 'discard';
  discard.textContent = 'Discard';
  actions.append(keep, discard);
  bar.append(time, text, actions);
  shadow.append(style, edge, bar);

  // Who it is from leads, so a long name cannot push it out of the line.
  title.textContent = `${options.fromAgent ? 'Agent proposal' : 'Previewing'} “${options.name.slice(0, 80)}”`;
  const total = Math.max(1, Math.round(options.seconds));
  let remaining = total;
  let reason: string | null = null;
  let done = false;
  const matches = (query: string) =>
    window.matchMedia?.(query).matches ?? false;
  // Asked once, in script: the bar lives for seconds, and its sheet holds no
  // responsive rule of its own.
  const keyboard = matches(KEYBOARD_LIKELY);
  const touch = matches('(pointer: coarse)');
  const still = matches('(prefers-reduced-motion: reduce)');
  bar.toggleAttribute('data-keys', keyboard);
  time.toggleAttribute('data-moving', !still);
  const renderNote = () => {
    const next = `Reverts in ${remaining} s.${keyboard ? ' Esc reverts now.' : ''}`;
    if (note.textContent !== next) note.textContent = next;
  };
  // The line reaches each second's mark as that second ends; with motion
  // reduced it steps instead.
  const renderTime = () => {
    const left = still ? remaining : remaining - 1;
    time.style.width = `${(left / total) * 100}%`;
  };
  // The mode on screen, from the attribute Station sets; the previewed CSS
  // cannot write it.
  const renderMode = () => {
    bar.dataset.mode =
      document.documentElement.getAttribute('data-theme') === 'light'
        ? 'light'
        : 'dark';
  };
  const mode = new MutationObserver(renderMode);
  const pad = () => {
    edge.textContent = edgeCss(touch);
  };
  const check = () => {
    reason = pageIntegrityProblem(host) ?? options.blockedBy?.() ?? null;
    if (!reason) {
      const r = keep.getBoundingClientRect();
      if (
        r.width === 0 ||
        !topmostIs(
          shadow,
          host,
          keep,
          r.left + r.width / 2,
          r.top + r.height / 2,
        )
      )
        reason = 'Something covers Keep.';
    }
    keep.disabled = reason !== null;
    if (blocked.textContent !== (reason ?? ''))
      blocked.textContent = reason ?? '';
    text.toggleAttribute('data-blocked', reason !== null);
  };

  const finish = (outcome: () => void) => {
    if (done) return;
    done = true;
    destroy();
    outcome();
  };
  keep.addEventListener('click', (event) => {
    if (!event.isTrusted || done) return;
    check();
    if (reason) return;
    const pointer = event.detail > 0;
    const accepted = pointer
      ? topmostIs(shadow, host, keep, event.clientX, event.clientY)
      : shadow.activeElement === keep;
    if (!accepted) return;
    finish(options.onKeep);
  });
  discard.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    finish(options.onDiscard);
  });
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && event.isTrusted) {
      event.stopPropagation();
      finish(options.onRevert);
    }
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener(ANDROID_INSETS_EVENT, pad);
  const tick = window.setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      finish(options.onRevert);
      return;
    }
    renderNote();
    renderTime();
  }, 1000);
  const integrity = window.setInterval(check, 250);

  function destroy() {
    window.clearInterval(tick);
    window.clearInterval(integrity);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener(ANDROID_INSETS_EVENT, pad);
    mode.disconnect();
    host.remove();
  }

  document.documentElement.append(host);
  try {
    (host as HTMLElement & { showPopover?: () => void }).showPopover?.();
  } catch {
    // Not in the top layer; the inline position still holds it.
  }
  pad();
  renderMode();
  mode.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  renderNote();
  requestAnimationFrame(renderTime);
  check();
  // Not focused on mount: an Enter meant for the page must not keep it.
  return {
    destroy: () => {
      done = true;
      destroy();
    },
    keepBlockedReason: () => {
      check();
      return reason;
    },
    keepRect: () => keep.getBoundingClientRect(),
    view: () => {
      // The union of the lines a person sees: the title, then whichever of
      // the two lines under it is showing, as far as their column shows them
      // (a range also measures what an ellipsis cut off).
      const lines = document.createRange();
      lines.setStartBefore(title);
      lines.setEndAfter(reason ? blocked : note);
      const inked = lines.getBoundingClientRect();
      const column = text.getBoundingClientRect();
      return {
        title: title.textContent ?? '',
        note: note.textContent ?? '',
        blocked: blocked.textContent ?? '',
        clipped: title.scrollWidth > title.clientWidth,
        mode: bar.dataset.mode ?? '',
        focused:
          shadow.activeElement === keep
            ? 'keep'
            : shadow.activeElement === discard
              ? 'discard'
              : '',
        ring: shadow.activeElement
          ? getComputedStyle(shadow.activeElement).outlineWidth
          : '',
        bar: bar.getBoundingClientRect(),
        text: new DOMRect(
          inked.left,
          inked.top,
          Math.min(inked.right, column.right) - inked.left,
          inked.height,
        ),
        time: time.getBoundingClientRect(),
        keep: keep.getBoundingClientRect(),
        discard: discard.getBoundingClientRect(),
      };
    },
  };
}
