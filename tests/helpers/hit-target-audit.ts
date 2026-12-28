/**
 * A page-side audit of every control's touch target under `#root`, for
 * `page.evaluate`. A target is the control's box widened by an absolutely
 * positioned `::before`/`::after`, then CUT by every ancestor that hides
 * overflow — a hit area a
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
 * Paint containment clips too: an ancestor whose computed `contain` includes
 * `paint` (or `strict`/`content`, which imply it) cuts at its padding box on
 * both axes whatever its overflow, even visible, and it clips `position:
 * fixed` descendants as well, being their containing block.
 *
 * Known limits, not modelled: an overflow clip without paint containment
 * cuts the target and its scroll reach at its border box, though the
 * browser clips at the padding box (only the painted overlap uses the
 * padding box), so a clipping border is credited as target; a `clip-path`
 * ancestor clips without hiding overflow, so its cut is not applied;
 * `overflow-clip-margin` is not added to a clip edge; and a hit-area
 * pseudo-element is assumed centred on its control unless it fills a
 * positioned ancestor, as stretched row links do.
 */
import { OPEN_POPUP_SOURCE } from './open-popup';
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
   * when a third element is topmost at either centre, when one control is in
   * a sheet that covers the other (content behind a modal or the expanded chat
   * dock), when one is a floating action over a list that keeps room for it,
   * or when one is in an open list that takes every press where the two
   * overlap.
   */
  overlapPairs: Array<{
    first: string;
    second: string;
    firstAnchor: string;
    secondAnchor: string;
    checkable: boolean;
    layered: boolean;
    /** Which rule layered the pair: a third element, a covering sheet, a floating action or an open list. */
    layeredBy: 'third' | 'sheet' | 'floating' | 'list' | null;
    diagnostics?: OverlapDiagnostics;
  }>;
}

/**
 * A layer that covers what is behind it rather than competing with it: a
 * modal (`aria-modal`, a modal `<dialog>`) or the expanded chat dock. A
 * collapsed chat dock is a bar.
 */
export const COVERING_SHEET_SELECTOR =
  '[aria-modal="true"], dialog:modal, .chat-dock:not(.is-collapsed)';

/**
 * A floating action and what it floats over, by design: only the button
 * covers anything. Credited only while a press on the button lands on it, and
 * the scroll still left in the list lifts every control in it clear.
 */
export const FLOATING_ACTIONS = [
  { action: '.mobile-inbox__new-chat', list: '.mobile-inbox__list' },
  { action: '.closed-dock', list: '.content-view' },
];

export const HIT_TARGET_AUDIT = `(() => {
  ${STABLE_ANCHOR_SOURCE}
  ${OPEN_POPUP_SOURCE}
  const root = document.getElementById('root');
  const clips = (value) => value === 'hidden' || value === 'clip';
  const scrolls = (value) => value === 'auto' || value === 'scroll';
  // contain: paint (strict and content include it) clips its descendants to
  // the padding box whatever its overflow says.
  const paintContained = (style) => /\\b(paint|strict|content)\\b/.test(style.contain || '');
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
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const x = { lo: -Infinity, hi: Infinity, reach: null };
    const y = { lo: -Infinity, hi: Infinity, reach: null };
    const target = { l: r.left, r: r.right, t: r.top, b: r.bottom };
    for (const pseudo of ['::before', '::after']) {
      const cs = getComputedStyle(el, pseudo);
      if (cs.content === 'none' || cs.position !== 'absolute') continue;
      const width = parseFloat(cs.width), height = parseFloat(cs.height);
      // A stretched link fills its containing block. Centring that same
      // rectangle on the title would displace the hit area into nearby rows.
      const container = el.offsetParent;
      if (container &&
          getComputedStyle(el).position === 'static' &&
          cs.top === '0px' && cs.right === '0px' &&
          cs.bottom === '0px' && cs.left === '0px' &&
          cs.margin === '0px' && cs.transform === 'none' &&
          Math.abs(width - container.clientWidth) < 1 &&
          Math.abs(height - container.clientHeight) < 1) {
        const box = container.getBoundingClientRect();
        const scaleX = box.width / container.offsetWidth;
        const scaleY = box.height / container.offsetHeight;
        const left = box.left + (container.clientLeft - container.scrollLeft) * scaleX;
        const top = box.top + (container.clientTop - container.scrollTop) * scaleY;
        target.l = Math.min(target.l, left);
        target.r = Math.max(target.r, left + width * scaleX);
        target.t = Math.min(target.t, top);
        target.b = Math.max(target.b, top + height * scaleY);
      } else {
        if (width > target.r - target.l) {
          target.l = cx - width / 2;
          target.r = cx + width / 2;
        }
        if (height > target.b - target.t) {
          target.t = cy - height / 2;
          target.b = cy + height / 2;
        }
      }
    }
    const painted = { ...target };
    for (let a = el.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const ar = a.getBoundingClientRect();
      const scaleX = ar.width / a.offsetWidth, scaleY = ar.height / a.offsetHeight;
      const padding = {
        l: ar.left + a.clientLeft * scaleX, r: ar.left + (a.clientLeft + a.clientWidth) * scaleX,
        t: ar.top + a.clientTop * scaleY, b: ar.top + (a.clientTop + a.clientHeight) * scaleY,
      };
      const paint = paintContained(cs);
      // Overlap uses today's painted area; target size still credits scroll reach.
      if (paint || clips(cs.overflowX) || scrolls(cs.overflowX)) {
        painted.l = Math.max(painted.l, padding.l);
        painted.r = Math.min(painted.r, padding.r);
      }
      if (paint || clips(cs.overflowY) || scrolls(cs.overflowY)) {
        painted.t = Math.max(painted.t, padding.t);
        painted.b = Math.min(painted.b, padding.b);
      }
      // A paint-contained box clips at its padding box whatever its
      // overflow: visible becomes a hard clip, and a scroller keeps its reach
      // rule within that box. Overflow alone still cuts at the border box.
      const edgeX = paint ? [padding.l, padding.r] : [ar.left, ar.right];
      const edgeY = paint ? [padding.t, padding.b] : [ar.top, ar.bottom];
      step(x, paint && cs.overflowX === 'visible' ? 'clip' : cs.overflowX, edgeX[0], edgeX[1], a.scrollWidth > a.clientWidth + 1);
      step(y, paint && cs.overflowY === 'visible' ? 'clip' : cs.overflowY, edgeY[0], edgeY[1], a.scrollHeight > a.clientHeight + 1);
      if (a === root) break;
    }
    const l = Math.max(target.l, x.lo), rr = Math.min(target.r, x.hi);
    const t = Math.max(target.t, y.lo), b = Math.min(target.b, y.hi);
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
  const SHEET = ${JSON.stringify(COVERING_SHEET_SELECTOR)};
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
  const FLOATING = ${JSON.stringify(FLOATING_ACTIONS)};
  const floatingOver = (p, c) => {
    const floating = FLOATING.find(({ action }) => p.el.matches(action));
    if (!floating) return null;
    const list = c.el.closest(floating.list);
    if (!list || list.contains(p.el)) return null;
    if (p.hit === null || !p.el.contains(p.hit)) return null;
    // The way out, measured: neither end padding nor a long list proves that
    // this list scrolls, or far enough. This control must come clear, and so
    // must every other one the list itself scrolls: the last row's trouble
    // shows before anybody has scrolled to it.
    const left = scrolls(getComputedStyle(list).overflowY)
      ? list.scrollHeight - list.clientHeight - list.scrollTop : 0;
    const clear = (el) => el.getBoundingClientRect().bottom - left <= p.painted.t + 1;
    const scrolledByList = (el) => {
      for (let a = el.parentElement; a && a !== list; a = a.parentElement)
        if (scrolls(getComputedStyle(a).overflowY) && a.scrollHeight > a.clientHeight) return false;
      return list.contains(el);
    };
    return clear(c.el) && interactive.every((el) => !scrolledByList(el) || clear(el)) ? 'floating' : null;
  };
  // A control under an open list competes with nothing there: the list lies
  // on top and takes every press. Exactly one of the two may be in a list,
  // and the list must be hit across the whole visible overlap (every 4px, or
  // 40 steps an axis when it is larger), not just at its middle: a control
  // that shows through at an edge is still reported.
  const steps = (lo, hi) => {
    const count = Math.min(40, Math.ceil((hi - lo) / 4));
    return Array.from({ length: count + 1 }, (_, index) => lo + ((hi - lo) * index) / count);
  };
  const listOver = (a, b) => {
    const inA = openPopupAround(a.el, 'listbox'), inB = openPopupAround(b.el, 'listbox');
    if ((inA === null) === (inB === null)) return null;
    const list = inA || inB;
    const l = Math.max(a.painted.l, b.painted.l, 0) + 0.5, r = Math.min(a.painted.r, b.painted.r, innerWidth) - 0.5;
    const t = Math.max(a.painted.t, b.painted.t, 0) + 0.5, bottom = Math.min(a.painted.b, b.painted.b, innerHeight) - 0.5;
    if (r <= l || bottom <= t) return null;
    return steps(l, r).every((x) => steps(t, bottom).every((y) => list.contains(document.elementFromPoint(x, y)))) ? 'list' : null;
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
      const layeredBy = third(a) || third(b) ? 'third' : pinnedOver(a, b, meet) || pinnedOver(b, a, meet) || floatingOver(a, b) || floatingOver(b, a) || listOver(a, b);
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
