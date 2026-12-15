import { expect, type Page } from '@playwright/test';
import { MIN_TOUCH_TARGET_PX } from './touch-target';

export async function checkPhoneTextSize(page: Page) {
  await page.setViewportSize({ width: 320, height: 844 });
  await page
    .getByRole('searchbox', { name: 'Filter settings' })
    .fill('text size');
  await page.getByRole('button', { name: 'Adjust text size' }).click();
  const group = page.getByRole('radiogroup', { name: 'Text size' });
  const choices = group.locator('label');
  const large = group.getByRole('radio', { name: '125%' });
  await expect(group.getByRole('radio', { name: '100%' })).toBeFocused();
  await group.getByText('125%', { exact: true }).click();
  await expect(large).toBeChecked();
  await page.reload();
  await expect(large).toBeChecked();
  await expect(choices).toHaveCount(4);
  const boxes = await choices.evaluateAll((labels) =>
    labels.map((label) => {
      const { left, right, width, height } = label.getBoundingClientRect();
      return {
        left,
        right,
        width,
        height,
        fits: label.scrollWidth <= label.clientWidth,
      };
    }),
  );
  let edge = 0;
  for (const box of boxes) {
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(
      MIN_TOUCH_TARGET_PX,
    );
    expect(box.left).toBeGreaterThanOrEqual(edge);
    expect(box.right).toBeLessThanOrEqual(320);
    expect(box.fits).toBe(true);
    edge = box.right;
  }
  await page.getByRole('button', { name: 'Reset text size' }).click();
  await expect(group.getByRole('radio', { name: '100%' })).toBeChecked();
}
