import type { Locator, Page } from '@playwright/test';

/**
 * Where a mouse press on a control lands on something else, as "x,y: what",
 * asked at nine by nine points from edge to edge. The mouse really goes to the
 * control first: a row that changes while it is pointed at can put another
 * layer on top, which a look at rest never sees. The four corners are left
 * out: a rounded one is not part of the control.
 */
export async function strayPresses(
  page: Page,
  control: Locator,
): Promise<string[]> {
  const box = await control.boundingBox();
  if (!box) throw new Error('the control has no box to press');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  return control.evaluate((element) => {
    const last = 8;
    const { left, top, width, height } = element.getBoundingClientRect();
    const stray: string[] = [];
    for (let row = 0; row <= last; row += 1)
      for (let column = 0; column <= last; column += 1) {
        if (row % last === 0 && column % last === 0) continue;
        const x = left + 1 + ((width - 2) * column) / last;
        const y = top + 1 + ((height - 2) * row) / last;
        const hit = document.elementFromPoint(x, y);
        if (!element.contains(hit))
          stray.push(
            `${x},${y}: ${hit?.getAttribute('class') ?? hit?.tagName}`,
          );
      }
    return stray;
  });
}
