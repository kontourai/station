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
 *
 * A `position: fixed` box is laid out against the viewport, so the overflow of
 * the ancestors above it does not clip it. From a fixed control, or from a
 * fixed ancestor of one (a pinned bar), the walk skips each ancestor's cut,
 * and its painted area, until one establishes a containing block for fixed
 * descendants: a `transform`, `translate`, `rotate`, `scale`, `perspective`,
 * `filter` or `backdrop-filter` other than none, `contain` with paint, layout,
 * strict or content, or `will-change` of transform, perspective or filter.
 * That ancestor's own clip applies, and past it the walk is ordinary again.
 * `overflow: clip` paints out to its `overflow-clip-margin` length, so the cut
 * widens by it (a status row floating above a clipped composer); no other
 * overflow value has one.
 *
 * Known limits, not modelled: a `clip-path` or `contain: paint` ancestor
 * clips without hiding overflow, so its cut is not applied (a `contain: paint`
 * ancestor still ends a fixed box's escape, as above); the visual-box keyword
 * of `overflow-clip-margin`, of which only the length is read; a fixed box
 * whose ancestor has a `transform` only while it animates is judged at the
 * moment of the audit; an absolutely positioned control is still cut by every
 * ancestor, though one past a non-positioned clip escapes it in CSS (an
 * over-report, never an under-report); and a hit-area pseudo-element is
 * assumed centred on its control (the idiom here), so an offset one is
 * measured as if it were centred.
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
  /** `unreachable` as data, with whether the control is wholly off-canvas. */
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
  const step = (axis, overflow, lo, hi, scrollable) => {
    const scroller = scrolls(overflow) && scrollable;
    const clip = clips(overflow) || (scrolls(overflow) && !scrollable);
    if (axis.reach) {
      if (scroller || clip) { axis.reach[0] = Math.max(axis.reach[0], lo); axis.reach[1] = Math.min(axis.reach[1], hi); }
    } else if (scroller) axis.reach = [lo, hi];
    else if (clip) { axis.lo = Math.max(axis.lo, lo); axis.hi = Math.min(axis.hi, hi); }
  };
  // The properties that make an element the containing block of its fixed
  // descendants (CSS Position 3, CSS Transforms, Filter Effects, Containment).
  const establishesFixedContainingBlock = (cs) => {
    const set = (value) => value !== '' && value !== 'none';
    return set(cs.transform) || set(cs.translate) || set(cs.rotate) || set(cs.scale) ||
      set(cs.perspective) || set(cs.filter) || set(cs.backdropFilter) ||
      /\\b(paint|layout|strict|content)\\b/.test(cs.contain) ||
      /\\b(transform|perspective|filter)\\b/.test(cs.willChange);
  };
  // The length of \`overflow-clip-margin\`; its visual-box keyword is not read.
  const clipMargin = (cs) => {
    const found = /(-?[\\d.]+)px/.exec(cs.overflowClipMargin || '');
    return found ? Math.max(0, parseFloat(found[1])) : 0;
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
    let escaped = getComputedStyle(el).position === 'fixed';
    for (let a = el.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (escaped && establishesFixedContainingBlock(cs)) escaped = false;
      if (!escaped) {
        const ar = a.getBoundingClientRect();
        const scaleX = ar.width / a.offsetWidth, scaleY = ar.height / a.offsetHeight;
        // \`overflow: clip\` paints out to \`overflow-clip-margin\` past its edge
        // (a floating status row above a clipped composer); no other overflow
        // value does.
        const mx = cs.overflowX === 'clip' ? clipMargin(cs) * scaleX : 0;
        const my = cs.overflowY === 'clip' ? clipMargin(cs) * scaleY : 0;
        // Overlap uses today's painted area; target size still credits scroll reach.
        if (clips(cs.overflowX) || scrolls(cs.overflowX)) {
          painted.l = Math.max(painted.l, ar.left + a.clientLeft * scaleX - mx);
          painted.r = Math.min(painted.r, ar.left + (a.clientLeft + a.clientWidth) * scaleX + mx);
        }
        if (clips(cs.overflowY) || scrolls(cs.overflowY)) {
          painted.t = Math.max(painted.t, ar.top + a.clientTop * scaleY - my);
          painted.b = Math.min(painted.b, ar.top + (a.clientTop + a.clientHeight) * scaleY + my);
        }
        step(x, cs.overflowX, ar.left - mx, ar.right + mx, a.scrollWidth > a.clientWidth + 1);
        step(y, cs.overflowY, ar.top - my, ar.bottom + my, a.scrollHeight > a.clientHeight + 1);
      }
      if (a === root) break;
      // Past a fixed ancestor the walk escapes again: its own overflow has
      // just clipped what it holds, and the ancestors beyond do not clip it.
      if (cs.position === 'fixed') escaped = true;
    }
    const l = Math.max(cx - w / 2, x.lo), rr = Math.min(cx + w / 2, x.hi);
    const t = Math.max(cy - h / 2, y.lo), b = Math.min(cy + h / 2, y.hi);
    const reachSpan = (axis) => (axis.reach ? axis.reach[1] - axis.reach[0] : Infinity);
    // A control a clip hides entirely is not on screen to press: it is
    // reported, not skipped, so a clip that swallows a control fails the audit.
    const hidden = r.right <= x.lo || r.left >= x.hi || r.bottom <= y.lo || r.top >= y.hi ||
      reachSpan(x) <= 0 || reachSpan(y) <= 0;
    const name = el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 30) || el.tagName;
    // What a press at the control's centre lands on, when that is on screen.
    const inView = cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight;
    const stack = inView ? document.elementsFromPoint(cx, cy) : [];
    const hit = stack.some((node) => node === el || el.contains(node)) ? stack[0] : null;
    // Wholly beside the viewport: an off-canvas control (a skip link at
    // left:-9999px until focused), not one a clip swallowed on screen.
    const offCanvas = r.right <= 0 || r.left >= innerWidth;
    // Pinned: the nearest fixed or sticky container (a toolbar, a dock).
    let pinned = null;
    for (let a = el; a && !pinned; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.position === 'fixed' || cs.position === 'sticky') pinned = a;
    }
    return {
      el, hit, name, anchor: stableAnchor(el), hidden, offCanvas, pinned, painted, cx, cy,
      w: Math.min(rr - l, reachSpan(x)), h: Math.min(b - t, reachSpan(y)), l, r: rr, t, b,
    };
  });
  const unreachable = all.filter((z) => z.hidden).map((z) => z.name);
  const unreachableTargets = all.filter((z) => z.hidden).map((z) => ({ name: z.name, anchor: z.anchor, offCanvas: z.offCanvas }));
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
