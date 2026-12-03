/**
 * A page-side audit of every control's touch target under `#root`, for
 * `page.evaluate`. A target is the control's box widened by an absolutely
 * positioned `::before`/`::after` (the sheets' 44px hit-area idiom, centred on
 * the control), then CUT by every ancestor that hides overflow — a hit area a
 * clipping ancestor hides receives no touch, so an unclipped measure would
 * pass a control a finger cannot press. Reports controls a clip hides
 * entirely (laid out but unreachable), targets under 44px either way, and
 * pairs of targets that overlap (a finger aiming at one presses the other).
 * Light DOM only: a shadow tree (the diff renderer's) is its owner's.
 *
 * A scroll container that really scrolls on an axis (its scroll size exceeds
 * its client size) can bring a control outside its visible box into view.
 * Past it, the walk stops cutting the control and instead cuts the
 * scroller's visible box by the clips further out: the control is unreachable
 * when that box is clipped away, and its target is no larger than that box.
 * An `auto`/`scroll` box that does not scroll is a clip like `hidden`.
 * What counts is what the scroller can actually bring on screen: the control
 * moves only by the scroll range of that first scroller, so its reachable size
 * is its best overlap with the surviving visible box over that range, not the
 * box's own size. A fixed sheet whose visible part starts too low for the
 * control's last scroll position leaves it unreachable.
 *
 * A `position: fixed` box is laid out against its containing block, not the
 * ancestors it sits in, so the overflow of the ancestors above it does not clip
 * it. From a fixed control, or from a fixed ancestor of one (a pinned bar), the
 * walk skips each ancestor's cut, and its painted area, until one establishes
 * a containing block for fixed descendants: a `transform`, `translate`,
 * `rotate`, `scale`, `perspective`, `filter` or `backdrop-filter` other than
 * none, an active `content-visibility: auto`, `contain` with paint, layout,
 * strict or content, or a `will-change` that names transform, translate,
 * rotate, scale, perspective, filter, backdrop-filter or contain (whole
 * comma-separated tokens). That ancestor's own clip applies, and so do the
 * clips above it: past it the walk is ordinary again. A `will-change` list is
 * split on commas and its names match whatever their case. When no ancestor is a
 * containing block, the box is the viewport's: the viewport bounds its target,
 * so a fixed control wholly or partly off-screen is reported unreachable or
 * small, whatever clips lie between. The page cannot scroll it into view; a
 * control in normal flow still can, and keeps its scroll reach.
 *
 * A link or button parked wholly beside, above or below the viewport, or out
 * of flow above the page's top, is exempt only when it is the skip-link
 * pattern: focusing it (without scrolling) moves it on screen where a press at
 * its centre lands on it. The audit focuses it, measures it again, and puts
 * the focused element and the page's scroll back. A parked control that stays
 * off screen once focused is reported unreachable, on whichever side it is.
 *
 * Only a two-axis `overflow: clip` honours \`overflow-clip-margin\`: its edge
 * is the keyword's box (the padding box by default; also content-box and
 * border-box) pushed out by the length (a status row floating above a clipped
 * composer). A one-axis clip, with visible or auto on the other axis, clips at
 * the padding box and ignores the margin, as Chromium does; no other overflow
 * value has one. Painted bounds and the measured target use the same edge.
 *
 * Known limits, not modelled: a `clip-path` or `contain: paint` ancestor
 * clips without hiding overflow, so its cut is not applied (a `contain: paint`
 * ancestor still ends a fixed box's escape, as above); a bordered
 * `overflow: hidden` or `auto` ancestor is measured to its border box, not the
 * padding box it clips at; a fixed box whose ancestor has a `transform` only
 * while it animates is judged at the moment of the audit; a fixed control
 * covered by a non-interactive fixed bar; an absolutely positioned control is
 * still cut by every ancestor, though one past a non-positioned clip escapes it
 * in CSS (an over-report, never an under-report); and a hit-area
 * pseudo-element is assumed centred on its control (the idiom here), so an
 * offset one is measured as if it were centred.
 */
import { STABLE_ANCHOR_SOURCE } from './stable-anchor';

export interface OverlapDiagnostics {
  version: 1;
  firstPainted: { left: number; right: number; top: number; bottom: number };
  secondPainted: { left: number; right: number; top: number; bottom: number };
  firstCentre: { x: number; y: number };
  secondCentre: { x: number; y: number };
  overlapWidth: number;
  overlapHeight: number;
  intersectionCentre: { x: number; y: number };
  firstCentreHitPresent: boolean;
  secondCentreHitPresent: boolean;
  intersectionHitPresent: boolean;
}

export interface HitTargetAudit {
  overlapDiagnostics: {
    admittedOverlapOccurrences: number;
    diagnosticOccurrencesStored: number;
    omittedInvalid: number;
    omittedLimit: number;
  };
  /** Controls with a reachable target; `small` and `overlaps` judge these. */
  count: number;
  /** Laid-out controls that a hard-clipping ancestor hides entirely. */
  unreachable: string[];
  small: string[];
  overlaps: string[];
  /**
   * `unreachable` as data. `offCanvas` marks the one exemption, a skip link
   * that focus brings on screen, and the Gallery leaves those out.
   */
  unreachableTargets: Array<{
    name: string;
    anchor: string;
    offCanvas: boolean;
  }>;
  /** `small` as data: the control's name and its measured target. */
  smallTargets: Array<{
    name: string;
    anchor: string;
    width: number;
    height: number;
  }>;
  /**
   * `overlaps` as data: the two controls' names, in document order;
   * `checkable` when both centres are on screen to hit-test, and `layered`
   * when a third element is topmost at either centre, or when one control is
   * in a sheet that covers the other (content behind a modal or the expanded
   * chat dock).
   */
  overlapPairs: Array<{
    first: string;
    second: string;
    firstAnchor: string;
    secondAnchor: string;
    checkable: boolean;
    layered: boolean;
    /** Which rule layered the pair: a third element on top, or a covering sheet. */
    layeredBy: 'third' | 'sheet' | null;
    diagnostics?: OverlapDiagnostics;
  }>;
}

export const HIT_TARGET_AUDIT = `(() => {
  ${STABLE_ANCHOR_SOURCE}
  const root = document.getElementById('root');
  const clips = (value) => value === 'hidden' || value === 'clip';
  const scrolls = (value) => value === 'auto' || value === 'scroll';
  // One axis of the walk: clips cut the control until the first scroller that
  // really scrolls; after it they cut that scroller's visible box (reach).
  // A hard cut of one axis: of its reach once a scroller below set one, else of
  // the control's own span.
  const cut = (axis, lo, hi) => {
    if (axis.reach) { axis.reach[0] = Math.max(axis.reach[0], lo); axis.reach[1] = Math.min(axis.reach[1], hi); }
    else { axis.lo = Math.max(axis.lo, lo); axis.hi = Math.min(axis.hi, hi); }
  };
  // \`shift\` yields how far (screen px, [least, most]) scrolling the first
  // scroller can move its content from where it is now: the positions the
  // control can actually reach, which the scroller's visible box alone does not
  // tell.
  const step = (axis, overflow, lo, hi, scrollable, shift) => {
    const scroller = scrolls(overflow) && scrollable;
    const clip = clips(overflow) || (scrolls(overflow) && !scrollable);
    if (axis.reach) {
      if (scroller || clip) cut(axis, lo, hi);
    } else if (scroller) { axis.reach = [lo, hi]; axis.shift = shift(); }
    else if (clip) cut(axis, lo, hi);
  };
  // The scroll offsets a box can take lie in [0, max], or [-max, 0] when its
  // content starts at the far end (rtl, column-reverse); scrolling by k moves
  // the content by -k, so the content's shift is [offset - top, offset - bottom].
  const shiftRange = (a, cs, horizontal, scale) => {
    const max = Math.max(0, horizontal ? a.scrollWidth - a.clientWidth : a.scrollHeight - a.clientHeight);
    const offset = horizontal ? a.scrollLeft : a.scrollTop;
    const reversed = offset < 0 || (offset === 0 && (horizontal ? cs.direction === 'rtl' : cs.flexDirection === 'column-reverse'));
    const [least, most] = reversed ? [-max, 0] : [0, max];
    return [(offset - most) * scale, (offset - least) * scale];
  };
  // The most of [near, far] that can be inside the window [lo, hi] at any
  // scroll position of the first scroller: the overlap is piecewise linear in
  // the shift, so its best is at an end of the range or where an edge aligns.
  const attainable = (axis, near, far) => {
    if (!axis.reach) return Infinity;
    const [lo, hi] = axis.reach, [least, most] = axis.shift;
    const clamp = (shift) => Math.min(most, Math.max(least, shift));
    const overlap = (shift) => Math.min(far + shift, hi) - Math.max(near + shift, lo);
    return Math.max(0, overlap(least), overlap(most), overlap(clamp(lo - near)), overlap(clamp(hi - far)));
  };
  const words = (value, separator) => String(value || '').split(separator).map((word) => word.trim()).filter(Boolean);
  // What Chromium treats as making an element the containing block of its
  // fixed descendants, each checked against its hit-testing (CSS Position 3,
  // Transforms, Filter Effects, Containment): the transform-like and filter-like
  // properties, an active content-visibility: auto, the containment values that
  // include layout or paint, and a will-change that names one of them (matched
  // as whole comma-separated tokens, whatever their case: content-visibility
  // alone does not, nor a custom property that ends in one of these names).
  const FIXED_WILL_CHANGE = ['transform', 'translate', 'rotate', 'scale', 'perspective', 'filter', 'backdrop-filter', 'contain'];
  const FIXED_CONTAIN = ['paint', 'layout', 'strict', 'content'];
  const establishesFixedContainingBlock = (cs) => {
    const set = (value) => value !== undefined && value !== '' && value !== 'none';
    return set(cs.transform) || set(cs.translate) || set(cs.rotate) || set(cs.scale) ||
      set(cs.perspective) || set(cs.filter) || set(cs.backdropFilter) ||
      String(cs.contentVisibility).toLowerCase() === 'auto' ||
      words(cs.contain, /\\s+/).some((word) => FIXED_CONTAIN.includes(word.toLowerCase())) ||
      words(cs.willChange, ',').some((word) => FIXED_WILL_CHANGE.includes(word.toLowerCase()));
  };
  // Where a box's overflow cuts one axis, [near, far]. \`painted\` is where it
  // hides paint (the padding box, or a clip axis's own edge); \`measured\` is
  // what the walk cuts the target by (the border box, as for hidden, or the
  // same clip edge). Only a two-axis \`overflow: clip\` honours
  // \`overflow-clip-margin\` in Chromium: its edge is the keyword's box (the
  // padding box by default) pushed out by the length. A one-axis clip, with
  // visible or auto on the other axis, keeps the padding-box edge and ignores
  // the margin. A scaled box is measured through the scale.
  const axisBox = (a, cs, ar, horizontal, scale) => {
    const near = horizontal ? ar.left : ar.top, far = horizontal ? ar.right : ar.bottom;
    const border = horizontal ? a.clientLeft : a.clientTop;
    const client = horizontal ? a.clientWidth : a.clientHeight;
    const padding = [horizontal ? cs.paddingLeft : cs.paddingTop, horizontal ? cs.paddingRight : cs.paddingBottom].map((value) => parseFloat(value) || 0);
    const overflow = horizontal ? cs.overflowX : cs.overflowY;
    let edge = [near + border * scale, near + (border + client) * scale];
    if (overflow !== 'clip') return { painted: edge, measured: [near, far] };
    if (cs.overflowX === 'clip' && cs.overflowY === 'clip') {
      const margin = cs.overflowClipMargin || '';
      const box = /\\b(content-box|padding-box|border-box)\\b/.exec(margin);
      const length = /(-?[\\d.]+)px/.exec(margin);
      const out = length ? Math.max(0, parseFloat(length[1])) * scale : 0;
      if (box && box[1] === 'content-box') edge = [edge[0] + padding[0] * scale, edge[1] - padding[1] * scale];
      else if (box && box[1] === 'border-box') edge = [near, far];
      edge = [edge[0] - out, edge[1] + out];
    }
    return { painted: edge, measured: edge };
  };
  // The skip-link test: a link or button parked off screen is a skip link only
  // if focusing it brings it on screen where a press at its centre lands on
  // it. Focus it without scrolling, measure it again, then put the audit's
  // state back (the focused element, the page's scroll) so later controls and
  // screens are measured as they were. A reveal that animates is measured at
  // its first frame, so a slow one reads as still parked and is reported.
  const revealsOnFocus = (el) => {
    if (!el.matches('button, a[href]')) return false;
    const before = document.activeElement, scrolled = [scrollX, scrollY];
    try {
      el.focus({ preventScroll: true, focusVisible: true });
      if (document.activeElement !== el) return false;
      const box = el.getBoundingClientRect();
      const px = box.left + box.width / 2, py = box.top + box.height / 2;
      if (!(box.width > 0 && box.height > 0 && px >= 0 && py >= 0 && px < innerWidth && py < innerHeight)) return false;
      // A press lands on the topmost element: it must be the control's own.
      const top = document.elementFromPoint(px, py);
      return top !== null && (top === el || el.contains(top));
    } finally {
      if (before !== el) {
        if (before && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
        else {
          // Blurring leaves the next Tab starting after el, past a skip link
          // that is the page's first stop. Point the starting place back at
          // the page's start, through the body, and leave its attributes as found.
          el.blur();
          const body = document.body, tabindex = body.getAttribute('tabindex');
          body.setAttribute('tabindex', '-1');
          body.focus({ preventScroll: true });
          body.blur();
          if (tabindex === null) body.removeAttribute('tabindex');
          else body.setAttribute('tabindex', tabindex);
        }
      }
      if (scrollX !== scrolled[0] || scrollY !== scrolled[1]) scrollTo(scrolled[0], scrolled[1]);
    }
  };
  const interactive = Array.from(root.querySelectorAll(
    'button, input, select, textarea, summary, a[href], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]',
  )).filter((el) => {
    const r = el.getBoundingClientRect();
    // checkVisibility() also excludes content the UA is not rendering: a
    // closed <details> keeps layout boxes for its content (it is
    // content-visibility: hidden) but draws none of it. Its default leaves
    // content-visibility: auto content measured, so off-screen sections that
    // render on scroll are still judged.
    const rendered = typeof el.checkVisibility === 'function'
      ? el.checkVisibility({ visibilityProperty: true })
      : getComputedStyle(el).visibility !== 'hidden';
    return r.width > 0 && r.height > 0 && rendered;
  });
  const all = interactive.map((el) => {
    const r = el.getBoundingClientRect();
    let w = r.width, h = r.height;
    for (const pseudo of ['::before', '::after']) {
      const cs = getComputedStyle(el, pseudo);
      if (cs.content !== 'none' && cs.position === 'absolute') {
        const pw = parseFloat(cs.width), ph = parseFloat(cs.height);
        if (pw > w) w = pw;
        if (ph > h) h = ph;
      }
    }
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const x = { lo: -Infinity, hi: Infinity, reach: null };
    const y = { lo: -Infinity, hi: Infinity, reach: null };
    const painted = { l: cx - w / 2, r: cx + w / 2, t: cy - h / 2, b: cy + h / 2 };
    // A fixed box's containing block is the viewport, so the overflow of the
    // ancestors it is laid out past does not clip it. That holds from the
    // fixed box up to the first ancestor that establishes a containing block
    // for fixed descendants; that ancestor does clip it. The control itself, or
    // any ancestor between it and that box, may be the fixed one.
    // A fixed box whose containing block is the viewport (no ancestor above it
    // establishes one) is bounded by the viewport: nothing past it is on screen
    // to press, and the page cannot scroll it into view. It cuts like a clip,
    // at its place in the walk, so a scroller below it is cut by the viewport
    // too. Wholly beside the viewport, it is reported unless it is a skip link
    // that focus brings on screen (revealsOnFocus).
    const pinToViewport = (box) => {
      for (let a = box.parentElement; a; a = a.parentElement) {
        if (establishesFixedContainingBlock(getComputedStyle(a))) return;
      }
      cut(x, 0, innerWidth);
      cut(y, 0, innerHeight);
    };
    let escaped = getComputedStyle(el).position === 'fixed';
    if (escaped) pinToViewport(el);
    for (let a = el.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (escaped && establishesFixedContainingBlock(cs)) escaped = false;
      if (!escaped) {
        const ar = a.getBoundingClientRect();
        const scaleX = ar.width / a.offsetWidth, scaleY = ar.height / a.offsetHeight;
        const bx = axisBox(a, cs, ar, true, scaleX), by = axisBox(a, cs, ar, false, scaleY);
        // Overlap uses today's painted area; target size still credits scroll reach.
        if (clips(cs.overflowX) || scrolls(cs.overflowX)) {
          painted.l = Math.max(painted.l, bx.painted[0]);
          painted.r = Math.min(painted.r, bx.painted[1]);
        }
        if (clips(cs.overflowY) || scrolls(cs.overflowY)) {
          painted.t = Math.max(painted.t, by.painted[0]);
          painted.b = Math.min(painted.b, by.painted[1]);
        }
        step(x, cs.overflowX, bx.measured[0], bx.measured[1], a.scrollWidth > a.clientWidth + 1, () => shiftRange(a, cs, true, scaleX));
        step(y, cs.overflowY, by.measured[0], by.measured[1], a.scrollHeight > a.clientHeight + 1, () => shiftRange(a, cs, false, scaleY));
      }
      if (a === root) break;
      // Past a fixed ancestor the walk escapes again: its own overflow has
      // just clipped what it holds, and the ancestors beyond do not clip it.
      if (cs.position === 'fixed') {
        escaped = true;
        pinToViewport(a);
      }
    }
    const l = Math.max(cx - w / 2, x.lo), rr = Math.min(cx + w / 2, x.hi);
    const t = Math.max(cy - h / 2, y.lo), b = Math.min(cy + h / 2, y.hi);
    // What the scroller can bring on screen: the target's span within the
    // surviving scrollport at the best scroll offset, not the port's own size.
    const reachX = attainable(x, l, rr), reachY = attainable(y, t, b);
    // A control a clip hides entirely is not on screen to press: it is
    // reported, not skipped, so a clip that swallows a control fails the audit.
    const clipped = r.right <= x.lo || r.left >= x.hi || r.bottom <= y.lo || r.top >= y.hi ||
      reachX <= 0 || reachY <= 0;
    const name = el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 30) || el.tagName;
    // What a press at the control's centre lands on, when that is on screen.
    const inView = cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight;
    const stack = inView ? document.elementsFromPoint(cx, cy) : [];
    const hit = stack.some((node) => node === el || el.contains(node)) ? stack[0] : null;
    // Pinned: the nearest fixed or sticky container (a toolbar, a dock).
    let pinned = null;
    for (let a = el; a && !pinned; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.position === 'fixed' || cs.position === 'sticky') pinned = a;
    }
    // Wholly beside the viewport, or out of flow above the page's top
    // (top:-9999px, absolute or fixed; nothing scrolls there): a control parked
    // off screen. It is a skip link, and exempt, only when focusing it moves it
    // on screen where a press lands on it (revealsOnFocus). One that stays off
    // screen after focus is unreachable, on whichever side. A control wholly
    // below the viewport is not parked: a flow one scrolls into view, and a
    // fixed one there is bounded by the viewport.
    const fixedBox = pinned !== null && getComputedStyle(pinned).position === 'fixed';
    const outOfFlow = fixedBox || getComputedStyle(el).position === 'absolute';
    const pastTop = outOfFlow && r.bottom + (fixedBox ? 0 : scrollY) <= 0;
    const pastLeft = outOfFlow && r.right + (fixedBox ? 0 : scrollX) <= 0;
    const outside = r.right <= 0 || r.left >= innerWidth || r.bottom <= 0 || r.top >= innerHeight;
    // A control no scroller can bring into view from beside the page is not
    // on screen to press, and is no target to size or overlap.
    const stranded = clipped || ((pastTop || pastLeft) && !x.reach && !y.reach);
    // The skip link is the one exemption, flagged offCanvas for the judge.
    const skipLink = stranded && outside && revealsOnFocus(el);
    return {
      el, hit, name, anchor: stableAnchor(el), hidden: stranded, listed: clipped || (stranded && !skipLink),
      offCanvas: skipLink, pinned, painted, cx, cy,
      w: Math.min(rr - l, reachX), h: Math.min(b - t, reachY), l, r: rr, t, b,
    };
  });
  const unreachable = all.filter((z) => z.listed).map((z) => z.name);
  const unreachableTargets = all.filter((z) => z.listed).map((z) => ({ name: z.name, anchor: z.anchor, offCanvas: z.offCanvas }));
  const zones = all.filter((z) => !z.hidden);
  const smallZones = zones.filter((z) => z.w < 43.5 || z.h < 43.5);
  const small = smallZones.map((z) => z.name + ' ' + Math.round(z.w) + 'x' + Math.round(z.h));
  const smallTargets = smallZones.map((z) => ({ name: z.name, anchor: z.anchor, width: Math.round(z.w), height: Math.round(z.h) }));
  // A pinned control (in a fixed or sticky layer) over a content control is
  // not two targets competing for one press in one case only: the layer is a
  // sheet (aria-modal, a modal <dialog>, the expanded chat dock) that covers
  // the content control's centre or the part where the two overlap, and that
  // control is outside the sheet and not itself pinned: it is behind the
  // sheet. Scroll position is not
  // credited: a bar over content that could scroll clear is still reported,
  // which errs conservative (attempts to model scroll clearance kept hiding
  // real defects). A collapsed chat dock is a bar.
  const SHEET = '[aria-modal="true"], dialog:modal, .chat-dock:not(.is-collapsed)';
  // meet is what a press lands on at the centre of the two targets'
  // intersection. Content partly behind a sheet (its centre still visible
  // above an expanded dock) loses only the covered part, where the sheet is
  // on top; it competes with nothing there.
  const pinnedOver = (p, c, meet) => {
    if (p.pinned === null || p.pinned.contains(c.el)) return null;
    const sheet = p.el.closest(SHEET);
    if (!sheet || sheet.contains(c.el) || c.pinned !== null) return null;
    const covered = (hit) => hit !== null && sheet.contains(hit);
    return covered(c.hit) || covered(meet) ? 'sheet' : null;
  };
  const overlaps = [];
  const overlapPairs = [];
  const overlapDiagnostics = { admittedOverlapOccurrences: 0, diagnosticOccurrencesStored: 0, omittedInvalid: 0, omittedLimit: 0 };
  const rounded = (number) => Math.round(number * 100) / 100 || 0;
  const paintedCopy = (box) => ({ left: rounded(box.l), right: rounded(box.r), top: rounded(box.t), bottom: rounded(box.b) });
  for (let i = 0; i < zones.length; i += 1) for (let j = i + 1; j < zones.length; j += 1) {
    const a = zones[i], b = zones[j];
    const ox = Math.min(a.painted.r, b.painted.r) - Math.max(a.painted.l, b.painted.l), oy = Math.min(a.painted.b, b.painted.b) - Math.max(a.painted.t, b.painted.t);
    if (ox > 1 && oy > 1) {
      overlaps.push(a.name + ' / ' + b.name + ' ' + Math.round(ox) + 'x' + Math.round(oy));
      // Layered: a third element is on top at either centre (a dialog over
      // the page, a fixed bar over scrolled content), so the two targets are
      // not both pressable here. One control covering the other is not
      // layered: that centre lands on the pair.
      const third = (z) => z.hit !== null && !a.el.contains(z.hit) && !b.el.contains(z.hit);
      const mx = (Math.max(a.painted.l, b.painted.l) + Math.min(a.painted.r, b.painted.r)) / 2, my = (Math.max(a.painted.t, b.painted.t) + Math.min(a.painted.b, b.painted.b)) / 2;
      const meet = mx >= 0 && my >= 0 && mx < innerWidth && my < innerHeight ? document.elementFromPoint(mx, my) : null;
      const layeredBy = third(a) || third(b) ? 'third' : pinnedOver(a, b, meet) || pinnedOver(b, a, meet);
      let diagnostics;
      if (a.hit !== null && b.hit !== null && layeredBy === null) {
        overlapDiagnostics.admittedOverlapOccurrences += 1;
        if (overlapDiagnostics.admittedOverlapOccurrences > 16) overlapDiagnostics.omittedLimit += 1;
        else if (![a.painted.l, a.painted.r, a.painted.t, a.painted.b, b.painted.l, b.painted.r, b.painted.t, b.painted.b, a.cx, a.cy, b.cx, b.cy, ox, oy, mx, my].every((number) => Number.isFinite(number) && Math.abs(number) <= 10000000)) overlapDiagnostics.omittedInvalid += 1;
        else {
          diagnostics = {
            version: 1,
            firstPainted: paintedCopy(a.painted),
            secondPainted: paintedCopy(b.painted),
            firstCentre: { x: rounded(a.cx), y: rounded(a.cy) },
            secondCentre: { x: rounded(b.cx), y: rounded(b.cy) },
            overlapWidth: rounded(ox), overlapHeight: rounded(oy),
            intersectionCentre: { x: rounded(mx), y: rounded(my) },
            firstCentreHitPresent: a.hit !== null,
            secondCentreHitPresent: b.hit !== null,
            intersectionHitPresent: meet !== null,
          };
          overlapDiagnostics.diagnosticOccurrencesStored += 1;
        }
      }
      overlapPairs.push({
        first: a.name,
        second: b.name,
        firstAnchor: a.anchor,
        secondAnchor: b.anchor,
        checkable: a.hit !== null && b.hit !== null,
        layered: layeredBy !== null,
        layeredBy,
        ...(diagnostics ? { diagnostics } : {}),
      });
    }
  }
  return { count: zones.length, unreachable, small, overlaps, unreachableTargets, smallTargets, overlapPairs, overlapDiagnostics };
})()`;
