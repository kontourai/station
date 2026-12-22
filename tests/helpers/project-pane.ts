import { expect, type Page } from '@playwright/test';

/** Enter through Project navigation. Layout stacks have their own pane picker. */
export async function openProjectPane(
  page: Page,
  slug: string,
  name: string,
  ui = '',
) {
  const project = `/projects/${encodeURIComponent(slug)}`;
  await page.goto(`${ui}${project}`);
  // A restored dock can have a Files tab of its own.
  await page
    .getByRole('tablist', { name: / views$/ })
    .getByRole('tab', { name: 'Files', exact: true })
    .click();
  await expect(page).toHaveURL((url) => url.pathname === `${project}/files`);
  await page.getByRole('button', { name: 'Add a pane', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Add a pane', exact: true });
  await picker
    .getByRole('button', { name: `${name} Add`, exact: true })
    .click({ timeout: 20_000 });
  await expect(picker).toBeHidden();
}
