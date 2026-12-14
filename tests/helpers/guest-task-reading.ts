import { expect, type Locator, type Page } from '@playwright/test';

const messages = (page: Page) =>
  page.getByRole('region', { name: 'Task messages', exact: true });
const jump = (page: Page) => page.getByRole('button', { name: 'New messages' });
const scrollTop = (page: Page) =>
  messages(page).evaluate((node) => node.scrollTop);
const selected = (page: Page) =>
  page.evaluate(() => window.getSelection()?.toString());

export async function checkGuestReading(
  operator: Page,
  guest: Page,
  viewer: Page,
  saveTheme: (theme: 'dark' | 'light', page: Page) => Promise<void>,
  capture: (name: string, page: Page) => Promise<void>,
  expectEndAction: (button: Locator) => Promise<void>,
) {
  async function post(text: string) {
    await operator
      .getByRole('textbox', { name: 'Message the Task' })
      .fill(text);
    await operator.getByRole('button', { name: 'Send to task room' }).click();
  }
  const checklist = [
    'Support',
    'Engineering',
    'Design',
    'Product',
    'Operations',
    'Finance',
  ].flatMap((team) =>
    [
      'Review the schedule',
      'Check staffing',
      'Confirm the time',
      'Update the calendar',
      'Send the reminder',
    ].map((task) => `- ${team} · ${task}`),
  );
  await post(checklist.join('\n'));
  const readers = [guest, viewer];
  for (const page of readers)
    await expect(messages(page)).toContainText('Finance · Send the reminder', {
      timeout: 15000,
    });

  const reply = guest.getByRole('textbox', { name: 'Reply to this Task' });
  const draft = 'Check the calendar';
  for (const theme of ['light', 'dark'] as const) {
    await Promise.all(
      readers.map(async (page) => {
        await saveTheme(theme, page);
        await page.reload();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await page.getByRole('tab', { name: 'Chat', exact: true }).click();
        await expect(messages(page)).toContainText(
          'Finance · Send the reminder',
        );
      }),
    );
    for (const width of [390, 1440]) {
      const size = { width, height: width === 390 ? 844 : 900 };
      const note = `Confirmed by support · ${theme} · ${width}`;
      await Promise.all(
        readers.map(async (page) => {
          await page.setViewportSize(size);
          const history = messages(page);
          await history.press('End');
          // The plain source also contains the reminder. Wait for its rendered
          // list item after End so a late Markdown reflow cannot mask a gap.
          await expect(
            history.getByText('Finance · Send the reminder', { exact: true }),
          ).toBeVisible();
          await expect
            .poll(() =>
              history.evaluate(async (node) => {
                const end = node.scrollHeight - node.clientHeight;
                if (end <= 100 || node.scrollTop !== end) return false;
                await new Promise<void>((resolve) =>
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                  ),
                );
                return (
                  node.scrollTop === end &&
                  node.scrollHeight - node.clientHeight === end
                );
              }),
            )
            .toBe(true);
          await history.press('Home');
          await expect.poll(() => scrollTop(page)).toBe(0);
          await expect(jump(page)).toHaveCount(0);
        }),
      );
      await reply.fill(draft);
      await reply.press('End');
      await reply.press('Shift+Home');
      await viewer
        .getByText('Can you check the rollout window?', { exact: true })
        // The centre of a desktop paragraph can be beyond the last word.
        .dblclick({ position: { x: 10, y: 9 } });
      const before = await selected(viewer);
      expect(before?.trim()).toBe('Can');
      await post(note);
      for (const page of readers) {
        await expect(jump(page)).toBeVisible({ timeout: 15000 });
        await expectEndAction(jump(page));
        const action = await jump(page).boundingBox();
        const tab = await page
          .getByRole('tab', { name: 'Chat', exact: true })
          .boundingBox();
        expect(
          Math.abs(action!.y + action!.height / 2 - tab!.y - tab!.height / 2),
        ).toBeLessThanOrEqual(1);
        await expect(
          messages(page).getByText(note, { exact: true }),
        ).not.toBeInViewport();
        expect(await scrollTop(page)).toBe(0);
      }
      expect(await selected(viewer)).toEqual(before);
      await expect(reply).toBeFocused();
      await expect(reply).toHaveValue(draft);
      expect(
        await reply.evaluate((field: HTMLTextAreaElement) => [
          field.selectionStart,
          field.selectionEnd,
        ]),
      ).toEqual([0, draft.length]);
      await capture(`reading-${width}-${theme}.png`, guest);
      await jump(guest).press('Enter');
      expect(await scrollTop(viewer)).toBe(0);
      await expect(jump(viewer)).toBeInViewport();
      await jump(viewer).tap();
      for (const page of readers) {
        await expect(messages(page)).toBeFocused();
        await expect(
          messages(page).getByText(note, { exact: true }),
        ).toBeInViewport();
        await expect(jump(page)).toHaveCount(0);
      }
      await capture(`reading-jump-${width}-${theme}.png`, guest);
      await guest.getByRole('tab', { name: 'Brief' }).click();
      await guest.getByRole('tab', { name: 'Chat', exact: true }).click();
      await expect(
        messages(guest).getByText(note, { exact: true }),
      ).toBeInViewport();
      const refreshed = guest.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith('/shared-work') &&
          response.request().method() === 'GET',
      );
      await guest.getByRole('button', { name: 'Refresh shared Tasks' }).click();
      expect((await refreshed).status()).toBe(200);
      await expect(
        messages(guest).getByText(note, { exact: true }),
      ).toBeInViewport();
      await expect(reply).toHaveValue(draft);
      await reply.fill('');
    }
  }
  await viewer.setViewportSize({ width: 390, height: 844 });
}
