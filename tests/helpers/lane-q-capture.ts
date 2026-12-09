import { expect, type Locator, type TestInfo } from '@playwright/test';
import { MIN_TOUCH_TARGET_PX } from './touch-target';

export async function expectProviderTouchArea(link: Locator) {
  await link.scrollIntoViewIfNeeded();
  const result = await link.evaluate((node, floor) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const { x, y, width, height } = node.getBoundingClientRect();
    const cx = x + width / 2;
    const cy = y + height / 2;
    const edge = (floor - 1) / 2;
    return {
      labelLines: range.getClientRects().length,
      upperEdgeHits: node.contains(document.elementFromPoint(cx, cy - edge)),
      lowerEdgeHits: node.contains(document.elementFromPoint(cx, cy + edge)),
    };
  }, MIN_TOUCH_TARGET_PX);
  expect(result).toEqual({
    labelLines: 1,
    upperEdgeHits: true,
    lowerEdgeHits: true,
  });
}

export async function expectProviderSentenceSpacing(paragraph: Locator) {
  const { lineHeight, steps } = await paragraph.evaluate((node) => {
    const lineTops = new Set<number>();
    const range = document.createRange();
    const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (text.nextNode()) {
      if (!text.currentNode.textContent?.trim()) continue;
      range.selectNodeContents(text.currentNode);
      for (const rect of Array.from(range.getClientRects())) {
        lineTops.add(rect.top);
      }
    }
    const tops = Array.from(lineTops).sort((first, second) => first - second);
    const line = document.createElement('span');
    line.style.cssText = 'position:absolute;visibility:hidden;block-size:1lh';
    node.append(line);
    const lineHeight = line.getBoundingClientRect().height;
    line.remove();
    return {
      lineHeight,
      steps: tops.slice(1).map((top, index) => top - tops[index]),
    };
  });
  expect(steps.length).toBeGreaterThan(0);
  for (const step of steps) expect(step).toBeLessThanOrEqual(lineHeight + 1);
}

export async function captureProviderEvidence(
  target: Locator,
  testInfo: TestInfo,
  name: string,
) {
  const page = target.page();
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await target.screenshot({
      path: testInfo.outputPath(`lane-q-${name}-${theme}.png`),
      animations: 'disabled',
      caret: 'hide',
    });
  }
}
