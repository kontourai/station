import { expect, type Page } from '@playwright/test';

export async function exerciseAnswerReview(
  writer: Page,
  reviewer: Page,
  capture: (name: string, page: Page) => Promise<void>,
) {
  const comments = (page: Page) =>
    page.getByRole('region', { name: 'Answer comments' });
  const toggle = (page: Page) =>
    page.getByRole('button', { name: /^Comments( · \d+)?$/ });
  const thread = (page: Page, state: 'open' | 'resolved') =>
    comments(page).getByRole('article', { name: `Thread 1 · ${state}` });
  const note = 'Please credit Support.';
  const reply = 'I will keep the time and add the team.';
  await expect(toggle(reviewer)).toBeVisible();
  await expect(toggle(writer)).toBeVisible();
  await writer.getByRole('button', { name: 'Plain text', exact: true }).click();
  const answer = writer.getByRole('region', { name: 'Published answer' });
  await answer.locator('pre').selectText();
  const quote = await answer.textContent();
  expect(quote).toMatch(/Friday/i);
  const select = writer.getByRole('button', { name: 'Quote selection' });
  await select.press('Enter');
  await expect(comments(writer).getByRole('blockquote')).toHaveText(quote!);
  await comments(writer).getByLabel('Comment on this answer').fill(note);
  await comments(writer)
    .getByRole('button', { name: 'Post comment' })
    .press('Enter');
  await expect(thread(writer, 'open')).toContainText(note);
  await toggle(reviewer).tap();
  await expect(thread(reviewer, 'open')).toContainText(note, {
    timeout: 15000,
  });
  await expect(thread(reviewer, 'open').getByRole('blockquote')).toHaveText(
    quote!,
  );
  await thread(reviewer, 'open')
    .getByRole('button', { name: /^Reply/ })
    .tap();
  await comments(reviewer).getByLabel('Reply to this thread').fill(reply);
  await comments(reviewer).getByRole('button', { name: 'Post reply' }).tap();
  await expect(thread(writer, 'open')).toContainText(reply, { timeout: 15000 });
  await thread(writer, 'open')
    .getByRole('button', { name: 'Resolve' })
    .press('Enter');
  await comments(writer).getByLabel('Resolution reason').fill('Acknowledged');
  await comments(writer)
    .getByRole('button', { name: 'Resolve thread' })
    .press('Enter');
  await expect(thread(reviewer, 'resolved')).toContainText('Acknowledged', {
    timeout: 15000,
  });
  await thread(reviewer, 'resolved')
    .getByRole('button', { name: 'Reopen' })
    .tap();
  await comments(reviewer).getByRole('button', { name: 'Reopen thread' }).tap();
  for (const [page, theme] of [
    [reviewer, 'dark'],
    [writer, 'light'],
  ] as const) {
    await expect(thread(page, 'open')).toContainText('reopened this thread', {
      timeout: 15000,
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await thread(page, 'open').scrollIntoViewIfNeeded();
      expect(
        await comments(page).evaluate(
          (node) =>
            node.scrollWidth <= node.clientWidth &&
            document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await capture(`answer-comments-${width}-${theme}.png`, page);
    }
  }
  await reviewer.setViewportSize({ width: 390, height: 844 });
  return async () => {
    await expect(toggle(reviewer)).toHaveAccessibleName('Comments');
    await toggle(reviewer).tap();
    await expect(comments(reviewer)).toBeVisible();
    await expect(comments(reviewer).getByRole('article')).toHaveCount(0);
    await reviewer
      .getByRole('button', { name: 'Answer 1 · Original · Teammate' })
      .tap();
    await expect(toggle(reviewer)).toHaveAccessibleName('Comments · 1');
    await toggle(reviewer).tap();
    await expect(thread(reviewer, 'open')).toContainText(note);
    await expect(thread(reviewer, 'open')).toContainText(reply);
  };
}
