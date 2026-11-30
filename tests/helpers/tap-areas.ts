/**
 * Real hit testing of tap areas, for a browser-backed check of a page's links
 * and buttons.
 *
 * Each action gets a defined region: its painted box joined with its `::after`
 * box (the extra reach a touch target may add). Every CSS pixel of that region,
 * edges included, is hit tested at the pixel's centre, with half-open bounds, so
 * a one-pixel overlap between two actions cannot fall between samples. A point
 * must hit the action itself, with one exception: inside the rounded corner of
 * its painted box (computed from its border radius) a point may hit nothing, but
 * only if no other action is underneath it. A point that hits any other action,
 * or something inert inside the region, is a defect.
 *
 * `measureTapAreas` runs in the page; `tapAreaProblems` reads the result.
 */
import type { Page } from '@playwright/test';

export interface TapAreaMeasure {
  name: string;
  /** The region's size in CSS pixels. */
  width: number;
  height: number;
  /** Pixels of the region that hit a different action, with where they went. */
  stolen: number;
  stolenAt: string[];
  /** Pixels of the region that hit something inert, outside a rounded corner. */
  inert: number;
  inertAt: string[];
  /** Pixels of the painted box that hit a different action. */
  ownBoxStolen: number;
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
    const actions = [...document.querySelectorAll<HTMLElement>(actionSelector)];
    const isAction = (node: Element | null) =>
      node
        ? actions.find((action) => action === node.closest('a, button'))
        : undefined;
    const px = (value: string) => Number.parseFloat(value) || 0;

    /** Is this point in the rounded-away corner of the element's painted box? */
    const inRoundedCorner = (
      style: CSSStyleDeclaration,
      box: DOMRect,
      x: number,
      y: number,
    ) => {
      const corners = [
        {
          r: style.borderTopLeftRadius,
          cx: box.left,
          cy: box.top,
          sx: 1,
          sy: 1,
        },
        {
          r: style.borderTopRightRadius,
          cx: box.right,
          cy: box.top,
          sx: -1,
          sy: 1,
        },
        {
          r: style.borderBottomLeftRadius,
          cx: box.left,
          cy: box.bottom,
          sx: 1,
          sy: -1,
        },
        {
          r: style.borderBottomRightRadius,
          cx: box.right,
          cy: box.bottom,
          sx: -1,
          sy: -1,
        },
      ];
      return corners.some(({ r, cx, cy, sx, sy }) => {
        const radius = Math.min(px(r), box.width / 2, box.height / 2);
        if (radius <= 0) return false;
        // The corner square runs from the corner inward by the radius; the
        // painted shape is inside the circle centred one radius in.
        const dx = (x - cx) * sx;
        const dy = (y - cy) * sy;
        if (dx < 0 || dy < 0 || dx > radius || dy > radius) return false;
        return Math.hypot(radius - dx, radius - dy) > radius;
      });
    };

    const measured = actions.map((element) => {
      element.scrollIntoView({ block: 'center' });
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const after = getComputedStyle(element, '::after');
      // The ::after box, positioned against the element's padding box.
      const hasAfter =
        after.content !== 'none' && after.position === 'absolute';
      const afterBox = hasAfter
        ? {
            left: box.left + element.clientLeft + px(after.left),
            top: box.top + element.clientTop + px(after.top),
            width: px(after.width),
            height: px(after.height),
          }
        : null;
      const inAfter = (x: number, y: number) =>
        afterBox !== null &&
        x >= afterBox.left &&
        x < afterBox.left + afterBox.width &&
        y >= afterBox.top &&
        y < afterBox.top + afterBox.height;
      const region = {
        left: Math.min(box.left, afterBox ? afterBox.left : box.left),
        right: Math.max(
          box.right,
          afterBox ? afterBox.left + afterBox.width : box.right,
        ),
        top: Math.min(box.top, afterBox ? afterBox.top : box.top),
        bottom: Math.max(
          box.bottom,
          afterBox ? afterBox.top + afterBox.height : box.bottom,
        ),
      };
      let stolen = 0;
      let inert = 0;
      let ownBoxStolen = 0;
      const stolenAt: string[] = [];
      const inertAt: string[] = [];
      // Every whole CSS pixel whose centre lies in the region, hit at that
      // centre: half-open bounds, so a pixel shared by two regions is tested
      // for both and a pixel on a region's first edge is included. (A pixel
      // only partly covered by a fractional edge is hit-tested against the
      // browser's snapped box, so it is not counted for either side.)
      // Taps on an inline link's last pixel row or last pixel column land on
      // its paragraph in Chromium, with the link underneath: a measured browser
      // behaviour of inline-level boxes, allowed for exactly those two lines
      // and nothing else.
      const inline =
        style.display.startsWith('inline') &&
        element.parentElement !== null &&
        getComputedStyle(element.parentElement).display === 'block';
      for (
        let ix = Math.ceil(region.left - 0.5);
        ix < Math.ceil(region.right - 0.5);
        ix += 1
      )
        for (
          let iy = Math.ceil(region.top - 0.5);
          iy < Math.ceil(region.bottom - 0.5);
          iy += 1
        ) {
          const x = ix + 0.5;
          const y = iy + 0.5;
          const hit = document.elementFromPoint(x, y);
          const owner = hit ? hit.closest('a, button') : null;
          const inBox =
            x >= box.left && x < box.right && y >= box.top && y < box.bottom;
          if (owner === element) continue;
          const other = isAction(hit);
          if (other) {
            stolen += 1;
            if (inBox) ownBoxStolen += 1;
            if (stolenAt.length < 3)
              stolenAt.push(`${x},${y} goes to ${other.textContent?.trim()}`);
            continue;
          }
          // Hits nothing that is an action. Only a rounded corner of the
          // painted box may, and only with no other action underneath.
          const underneath = document.elementsFromPoint(x, y).some((node) => {
            const action = isAction(node);
            return action !== undefined && action !== element;
          });
          if (underneath) {
            stolen += 1;
            if (inBox) ownBoxStolen += 1;
            if (stolenAt.length < 3)
              stolenAt.push(`${x},${y} has another action underneath`);
            continue;
          }
          const roundedAway =
            inBox && !inAfter(x, y) && inRoundedCorner(style, box, x, y);
          const inlineLastRow =
            inline &&
            inBox &&
            (y >= box.bottom - 1 || x >= box.right - 1) &&
            Boolean(hit?.contains(element));
          if (roundedAway || inlineLastRow) continue;
          inert += 1;
          if (inertAt.length < 3)
            inertAt.push(
              `${x},${y} hits ${hit ? `${hit.tagName.toLowerCase()}.${hit.className}` : `nothing (viewport ${window.innerWidth}x${window.innerHeight}, client ${document.documentElement.clientWidth}, box ${box.left}..${box.right})`}`,
            );
        }
      return {
        name: (element.textContent ?? '').trim(),
        width: region.right - region.left,
        height: region.bottom - region.top,
        stolen,
        stolenAt,
        inert,
        inertAt,
        ownBoxStolen,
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
    if (target.stolen > 0)
      problems.push(
        `${target.name}: ${target.stolen} px go to another action (${target.stolenAt.join('; ')})`,
      );
    if (target.inert > 0)
      problems.push(
        `${target.name}: ${target.inert} px hit something inert (${target.inertAt.join('; ')})`,
      );
    if (target.ownBoxStolen > 0)
      problems.push(
        `${target.name}: ${target.ownBoxStolen} px of its own words go to another action`,
      );
  }
  for (const pair of report.overlaps) problems.push(`areas overlap: ${pair}`);
  return problems;
}
