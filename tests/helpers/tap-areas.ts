/**
 * Real hit testing of tap areas, for a browser-backed check of a page's links
 * and buttons.
 *
 * ## What it checks
 *
 * - **Who owes a measurement.** The selector names the actions that owe one.
 *   Ownership is not limited by it: any `a[href]`, button, input, select,
 *   textarea, summary, or element with an interactive role in the hit stack is
 *   another action, whether or not it was selected.
 * - **The region.** An action's region is its painted box joined with its
 *   `::after` box (the reach a touch target may add).
 * - **The points.** Every pixel centre inside a region, and a point 0.05px
 *   inside each of its edges (at every pixel centre along the edge) and each of
 *   its corners.
 * - **The rule.** Every tested point must hit the action itself or one of its
 *   own descendants. Another action, an inert element, or a parent's
 *   pseudo-element at a tested point is a defect.
 * - **Size.** The region's exact bounding box must be at least the minimum
 *   (44px) in both directions.
 * - **Overlap.** Two measured actions' regions must not share area, judged on
 *   their exact bounding rectangles with half-open bounds.
 *
 * ## What it does not check (each pinned by a control)
 *
 * - **Rounded cut-outs.** A rounded box is tested over its painted shape only,
 *   with radii resolved per axis and CSS scaling applied. Points in the corner
 *   cut-outs are not checked for ownership, so an obstruction there, even
 *   another action, is not reported.
 * - **The outer edge band.** Chromium rounds a box's edges to device pixels
 *   for hit testing, so the tested box is the exact box intersected with the
 *   rounded one (an edge that rounds inward, such as a right edge at 116.375
 *   hit-tested only to 116, is pulled in by up to 0.5px), and the probe sits
 *   0.05px inside that. A dead strip at an edge of up to 0.55px (0.5 + 0.05)
 *   is therefore not seen; a wider one is.
 * - **Overlap is by bounding rectangle.** That is stricter than the painted
 *   shapes: two rounded buttons whose corners are cut away from each other, so
 *   that no paint overlaps, are still reported as overlapping.
 *
 * ## Supported forms
 *
 * Device pixel ratio 1 only, and `border-radius` as simple px or % values (one
 * or two per corner). Anything else (another ratio, `calc()` or other radius
 * forms) throws an "unsupported" error instead of measuring wrongly.
 */
import type { Page } from '@playwright/test';

export interface TapAreaMeasure {
  name: string;
  /** The region's size in CSS pixels (painted box joined with its ::after). */
  width: number;
  height: number;
  /** Points that hit another action, and where they went. */
  otherAction: number;
  otherActionAt: string[];
  /** Points that hit something that is not an action, nor this one. */
  notTheAction: number;
  notTheActionAt: string[];
  /** The region in page coordinates, half-open: [left, right) x [top, bottom). */
  region: { left: number; right: number; top: number; bottom: number };
}

export interface TapAreaReport {
  targets: TapAreaMeasure[];
  /** Pairs of actions whose regions share any area. */
  overlaps: string[];
}

export async function measureTapAreas(
  page: Page,
  selector: string,
): Promise<TapAreaReport> {
  return page.evaluate((actionSelector) => {
    const INTERACTIVE =
      'a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"]';
    if (window.devicePixelRatio !== 1)
      throw new Error(
        `tap-areas: unsupported device pixel ratio ${window.devicePixelRatio} (only 1 is measured)`,
      );
    const rounded = (value: number) => Math.round(value);
    /**
     * The part of a box Chromium hit-tests: the exact box intersected with the
     * same box rounded to device pixels. Measured: a button whose right edge is
     * 116.375 stops hitting at 116, while one whose right edge is 116.77 keeps
     * hitting out to 117. So per edge the outer sub-pixel band, the distance to
     * the rounded position when that lies inside the box (under 0.5 CSS px), is
     * the one thing not tested, and a clip of that size or less is not seen.
     */
    const tested = (box: Box): Box => ({
      left: Math.max(box.left, rounded(box.left)),
      right: Math.min(box.right, rounded(box.right)),
      top: Math.max(box.top, rounded(box.top)),
      bottom: Math.min(box.bottom, rounded(box.bottom)),
    });
    const EDGE = 0.05;
    const SIMPLE_RADIUS = /^\d*\.?\d+(px|%)$/;
    const px = (value: string, basis: number) => {
      if (!SIMPLE_RADIUS.test(value))
        throw new Error(
          `tap-areas: unsupported radius ${JSON.stringify(value)} (only px and % values are measured)`,
        );
      return value.endsWith('%')
        ? (Number.parseFloat(value) / 100) * basis
        : Number.parseFloat(value);
    };

    interface Box {
      left: number;
      right: number;
      top: number;
      bottom: number;
    }
    type Radii = Array<{ rx: number; ry: number }>;

    /** The four corner radii of a box, per axis, with CSS scaling applied. */
    const radiiOf = (style: CSSStyleDeclaration, box: Box): Radii => {
      const width = box.right - box.left;
      const height = box.bottom - box.top;
      const corner = (value: string) => {
        if (value.includes('('))
          throw new Error(
            `tap-areas: unsupported radius ${JSON.stringify(value)} (only px and % values are measured)`,
          );
        const [x, y = x] = value.split(' ');
        return { rx: px(x, width), ry: px(y, height) };
      };
      const [tl, tr, br, bl] = [
        corner(style.borderTopLeftRadius),
        corner(style.borderTopRightRadius),
        corner(style.borderBottomRightRadius),
        corner(style.borderBottomLeftRadius),
      ];
      const ratio = (length: number, sum: number) =>
        sum > 0 ? length / sum : Number.POSITIVE_INFINITY;
      const f = Math.min(
        1,
        ratio(width, tl.rx + tr.rx),
        ratio(width, bl.rx + br.rx),
        ratio(height, tl.ry + bl.ry),
        ratio(height, tr.ry + br.ry),
      );
      return [tl, tr, br, bl].map(({ rx, ry }) => ({ rx: rx * f, ry: ry * f }));
    };

    /** Is the point inside the painted (rounded) shape of the box? */
    const inShape = (x: number, y: number, box: Box, radii: Radii) => {
      const [tl, tr, br, bl] = radii;
      const corners = [
        {
          r: tl,
          cx: box.left + tl.rx,
          cy: box.top + tl.ry,
          inX: x < box.left + tl.rx,
          inY: y < box.top + tl.ry,
        },
        {
          r: tr,
          cx: box.right - tr.rx,
          cy: box.top + tr.ry,
          inX: x > box.right - tr.rx,
          inY: y < box.top + tr.ry,
        },
        {
          r: br,
          cx: box.right - br.rx,
          cy: box.bottom - br.ry,
          inX: x > box.right - br.rx,
          inY: y > box.bottom - br.ry,
        },
        {
          r: bl,
          cx: box.left + bl.rx,
          cy: box.bottom - bl.ry,
          inX: x < box.left + bl.rx,
          inY: y > box.bottom - bl.ry,
        },
      ];
      return corners.every(({ r, cx, cy, inX, inY }) => {
        if (!inX || !inY || r.rx <= 0 || r.ry <= 0) return true;
        return ((x - cx) / r.rx) ** 2 + ((y - cy) / r.ry) ** 2 <= 1;
      });
    };

    const actions = [...document.querySelectorAll<HTMLElement>(actionSelector)];

    const measured = actions.map((element) => {
      element.scrollIntoView({ block: 'center' });
      const style = getComputedStyle(element);
      const painted: Array<{ box: Box; radii: Radii }> = [
        ...element.getClientRects(),
      ].map((rect) => {
        const box = tested({
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        });
        return { box, radii: radiiOf(style, box) };
      });
      const reach: Box[] = [];
      const after = getComputedStyle(element, '::after');
      if (after.content !== 'none' && after.position === 'absolute') {
        const host = element.getBoundingClientRect();
        const left =
          host.left + element.clientLeft + Number.parseFloat(after.left);
        const top = host.top + element.clientTop + Number.parseFloat(after.top);
        reach.push(
          tested({
            left,
            right: left + Number.parseFloat(after.width),
            top,
            bottom: top + Number.parseFloat(after.height),
          }),
        );
      }

      // Every pixel centre inside a box, plus a point just inside each of its
      // edges at every pixel centre along it, and just inside each corner.
      const pointsOf = (box: Box) => {
        const xs: number[] = [];
        const ys: number[] = [];
        // A pixel is tested at its centre only if that centre is in the box.
        for (let x = Math.ceil(box.left - 0.5); x + 0.5 < box.right; x += 1)
          xs.push(x + 0.5);
        for (let y = Math.ceil(box.top - 0.5); y + 0.5 < box.bottom; y += 1)
          ys.push(y + 0.5);
        const points: Array<[number, number]> = [];
        for (const x of xs) for (const y of ys) points.push([x, y]);
        const insideX = [box.left + EDGE, box.right - EDGE];
        const insideY = [box.top + EDGE, box.bottom - EDGE];
        for (const x of insideX) for (const y of ys) points.push([x, y]);
        for (const y of insideY) for (const x of xs) points.push([x, y]);
        for (const x of insideX) for (const y of insideY) points.push([x, y]);
        return points;
      };

      let otherAction = 0;
      let notTheAction = 0;
      const otherActionAt: string[] = [];
      const notTheActionAt: string[] = [];
      const seen = new Set<string>();
      const check = (x: number, y: number) => {
        const key = `${x},${y}`;
        if (seen.has(key)) return;
        seen.add(key);
        const stack = document.elementsFromPoint(x, y);
        // The tap lands on the action, or on one of its own descendants.
        if (stack.length > 0 && element.contains(stack[0])) return;
        // Anything else is a defect. Say whether a real action is in the way,
        // selected or not, in front of the action or underneath what covers it.
        const own = stack.findIndex((node) => element.contains(node));
        const other = stack.find(
          (node) =>
            !element.contains(node) &&
            !node.contains(element) &&
            node.matches(INTERACTIVE),
        );
        if (other) {
          const where =
            own >= 0 && stack.indexOf(other) > own ? 'underneath' : 'in front';
          otherAction += 1;
          if (otherActionAt.length < 3)
            otherActionAt.push(
              `${x},${y} has another action ${where}: ${other.textContent?.trim()}`,
            );
          return;
        }
        notTheAction += 1;
        if (notTheActionAt.length < 3) {
          const top = stack[0];
          notTheActionAt.push(
            `${x},${y} hits ${top ? `${top.tagName.toLowerCase()}.${top.className}` : 'nothing'}, not the action`,
          );
        }
      };

      for (const { box, radii } of painted)
        for (const [x, y] of pointsOf(box))
          if (inShape(x, y, box, radii)) check(x, y);
      for (const box of reach) for (const [x, y] of pointsOf(box)) check(x, y);

      const exact = [...element.getClientRects()].map((r) => ({
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
      }));
      if (reach.length > 0) {
        const host = element.getBoundingClientRect();
        const left =
          host.left + element.clientLeft + Number.parseFloat(after.left);
        const top = host.top + element.clientTop + Number.parseFloat(after.top);
        exact.push({
          left,
          right: left + Number.parseFloat(after.width),
          top,
          bottom: top + Number.parseFloat(after.height),
        });
      }
      // Size and overlap are measured on the exact boxes; only the hit points
      // follow Chromium's snapped ones.
      const region = {
        left: Math.min(...exact.map((b) => b.left)),
        right: Math.max(...exact.map((b) => b.right)),
        top: Math.min(...exact.map((b) => b.top)),
        bottom: Math.max(...exact.map((b) => b.bottom)),
      };
      return {
        name: (element.textContent ?? '').trim(),
        width: region.right - region.left,
        height: region.bottom - region.top,
        otherAction,
        otherActionAt,
        notTheAction,
        notTheActionAt,
        region: {
          left: region.left + window.scrollX,
          right: region.right + window.scrollX,
          top: region.top + window.scrollY,
          bottom: region.bottom + window.scrollY,
        },
      };
    });

    // Two regions that share any area, half-open, overlap.
    const overlaps: string[] = [];
    measured.forEach((first, i) => {
      measured.slice(i + 1).forEach((second) => {
        const a = first.region;
        const b = second.region;
        if (
          a.left < b.right &&
          b.left < a.right &&
          a.top < b.bottom &&
          b.top < a.bottom
        )
          overlaps.push(`${first.name} / ${second.name}`);
      });
    });
    window.scrollTo(0, 0);
    return { targets: measured, overlaps };
  }, selector);
}

/** What is wrong with the report, in words; empty when every action is sound. */
export function tapAreaProblems(report: TapAreaReport, minimum = 44): string[] {
  const problems: string[] = [];
  for (const target of report.targets) {
    if (target.height < minimum)
      problems.push(
        `${target.name}: tappable height ${target.height} < ${minimum}`,
      );
    if (target.width < minimum)
      problems.push(
        `${target.name}: tappable width ${target.width} < ${minimum}`,
      );
    if (target.otherAction > 0)
      problems.push(
        `${target.name}: ${target.otherAction} points have another action in the way (${target.otherActionAt.join('; ')})`,
      );
    if (target.notTheAction > 0)
      problems.push(
        `${target.name}: ${target.notTheAction} points hit something that is not the action (${target.notTheActionAt.join('; ')})`,
      );
  }
  for (const pair of report.overlaps) problems.push(`areas overlap: ${pair}`);
  return problems;
}
