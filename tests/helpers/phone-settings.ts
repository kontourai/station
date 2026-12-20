import { expect, type Page } from '@playwright/test';
import { MIN_TOUCH_TARGET_PX } from './touch-target';

export async function checkPhoneTextSize(
  page: Page,
  { notificationInbox = false } = {},
) {
  await page.setViewportSize({ width: 320, height: 844 });
  await page
    .getByRole('searchbox', { name: 'Filter settings' })
    .fill('text size');
  const group = page.getByRole('radiogroup', { name: 'Text size' });
  const large = group.getByRole('radio', { name: '125%' });
  await expect(group.getByRole('radio', { name: '100%' })).toBeChecked();
  await expect(page).toHaveURL((url) => url.pathname === '/settings');
  await group.getByText('125%', { exact: true }).click();
  await expect(large).toBeChecked();
  await checkChoices(page, 'Text size', 4);
  await page.goto('/appearance?section=text');
  await expect(large).toBeFocused();
  await page.reload();
  await expect(large).toBeChecked();
  const motionChoices = notificationInbox
    ? ['System', 'Reduced', 'Expressive']
    : ['System', 'Reduced'];
  for (const [name, count] of [
    ['Answer width', 3],
    ['Mode', 3],
    ['Density', 2],
    ['Motion', motionChoices.length],
    ['Text size', 4],
  ] as const) {
    await checkChoices(page, name, count);
  }
  const motion = page.getByRole('radiogroup', { name: 'Motion', exact: true });
  await expect(motion.locator('label')).toHaveText(motionChoices);
  const columns = await page
    .locator('.appearance .page-row')
    .evaluateAll((rows) =>
      rows.flatMap((row) => {
        const field = row.querySelector('.segmented--choice, select');
        if (!field) return [];
        const heading = row
          .closest('.page-section')!
          .querySelector('.page-section__title')!;
        const { left, right } = field.getBoundingClientRect();
        return [
          {
            heading: heading.getBoundingClientRect().left,
            label: row
              .querySelector('.page-row__label')!
              .getBoundingClientRect().left,
            left,
            right,
            edge: row.getBoundingClientRect().right,
          },
        ];
      }),
    );
  expect(columns).toHaveLength(7);
  for (const column of columns) {
    expect(column.heading).toBe(column.label);
    expect(column.left).toBe(column.label);
    expect(column.right).toBe(column.edge);
  }
  await page.getByRole('button', { name: 'Reset text size' }).click();
  await page.goto('/settings?view=appearance');
  await expect(group.getByRole('radio', { name: '100%' })).toBeChecked();
}

async function checkChoices(page: Page, name: string, count: number) {
  const group = page.getByRole('radiogroup', { name, exact: true });
  await expect(group.getByRole('radio')).toHaveCount(count);
  const layout = await group.evaluate((track) => {
    const row = track.closest('.page-row')!.getBoundingClientRect();
    const labels = Array.from(track.querySelectorAll('label'), (label) => {
      const { left, right, width, height, top } = label.getBoundingClientRect();
      const radio = label.querySelector('input')!.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(label);
      const ink = text.getBoundingClientRect();
      return {
        left,
        right,
        width,
        height,
        top,
        radioSize: Math.min(radio.width, radio.height),
        fits: ink.left >= left && ink.right <= right,
      };
    });
    return {
      left: Math.max(0, row.left),
      right: Math.min(innerWidth, row.right),
      labels,
    };
  });
  expect(layout.labels, name).toHaveLength(count);
  let edge = layout.left;
  const first = layout.labels[0];
  for (const box of layout.labels) {
    expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(
      MIN_TOUCH_TARGET_PX,
    );
    expect(box.radioSize, name).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(box.top, name).toEqual(first.top);
    expect(Math.abs(box.width - first.width), name).toBeLessThan(1);
    expect(box.left, name).toBeGreaterThanOrEqual(edge);
    expect(box.right, name).toBeLessThanOrEqual(layout.right);
    expect(box.fits, name).toBe(true);
    edge = box.right;
  }
}
