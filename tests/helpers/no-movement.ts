import type { Locator, Page } from '@playwright/test';

/**
 * Proof for "a message that appears moves nothing" (docs/patterns/frontend.md).
 * It records where everything visible stands, runs the action, waits for the
 * message, and fails when anything outside `control` moved or left, at any
 * frame in between. Scrolling is not movement: positions are taken inside
 * their scroll containers. Playwright's own `toBeInViewport` and roles prove
 * the rest; this proves only movement and that the message can be seen.
 */
export async function expectNothingMoves(
  page: Page,
  {
    control,
    action,
    message,
    settleMs = 400,
  }: {
    /** The field, row or box the action belongs to; its inside may change. */
    control: Locator;
    action: () => Promise<unknown>;
    /** What must appear. Without it a broken action would pass. */
    message: Locator;
    /** How long to keep watching after the message is there. */
    settleMs?: number;
  },
): Promise<void> {
  const box = await control.elementHandle();
  if (!box) throw new Error('The control is not on the page');
  if (await message.isVisible())
    throw new Error('The message is already there before the action');
  const watch = await page.evaluateHandle((owner) => {
    // Methods, not named arrow functions: a loader that keeps names wraps
    // those in a helper the page does not have.
    const read = {
      place(element: Element) {
        const rect = element.getBoundingClientRect();
        let x = rect.left + window.scrollX;
        let y = rect.top + window.scrollY;
        for (let up = element.parentElement; up; up = up.parentElement)
          if (up !== document.scrollingElement) {
            x += up.scrollLeft;
            y += up.scrollTop;
          }
        return { x, y };
      },
      visible(element: Element) {
        return (
          element.checkVisibility({ visibilityProperty: true }) &&
          element.getBoundingClientRect().width > 1
        );
      },
      name(element: Element) {
        return (
          element.getAttribute('aria-label') ||
          element.textContent ||
          element.tagName
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60);
      },
    };
    const watched = [...document.querySelectorAll('body *')]
      .filter(
        (element) =>
          !owner.contains(element) &&
          !element.contains(owner) &&
          read.visible(element) &&
          (/^(?:BUTTON|INPUT|TEXTAREA|SELECT|IMG|A)$/.test(element.tagName) ||
            [...element.childNodes].some(
              (node) => node.nodeType === 3 && node.textContent?.trim(),
            )),
      )
      .map((element) => ({
        element,
        name: read.name(element),
        at: read.place(element),
      }));
    const moved = new Map<string, string>();
    let running = true;
    const watcher = {
      look() {
        for (const item of watched) {
          if (!item.element.isConnected || !read.visible(item.element)) {
            moved.set(item.name, 'left the page');
            continue;
          }
          const now = read.place(item.element);
          const dx = Math.round(now.x - item.at.x);
          const dy = Math.round(now.y - item.at.y);
          if (Math.abs(dx) > 1 || Math.abs(dy) > 1)
            moved.set(item.name, `moved ${dx}px across, ${dy}px down`);
        }
        if (running) requestAnimationFrame(watcher.look);
      },
    };
    requestAnimationFrame(watcher.look);
    return {
      count: watched.length,
      stop() {
        running = false;
        watcher.look();
        return [...moved].map(([what, how]) => `"${what}" ${how}`);
      },
    };
  }, box);
  if ((await watch.evaluate((state) => state.count)) === 0)
    throw new Error('Nothing outside the control to compare');
  await action();
  await message.waitFor({ state: 'visible' });
  await page.waitForTimeout(settleMs);
  const moved = await watch.evaluate((state) => state.stop());
  const seen = await message.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return Boolean(hit && (element.contains(hit) || hit.contains(element)));
  });
  await watch.dispose();
  if (moved.length)
    throw new Error(
      `${moved.length} things outside the control moved when the message came:\n${moved.slice(0, 8).join('\n')}`,
    );
  if (!seen)
    throw new Error('The message appeared where the person cannot see it');
}
