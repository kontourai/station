import { resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { authenticatedE2EFetch } from './authenticated-request';
import { codingViewItem, selectCodingPane } from './coding-stack';
import { resolveE2EApiBase } from './e2e-target';
import { test as base } from './fixture-audit';
import { installPluginWithConsent } from './install-plugin';

const plugin = 'layout-parity-review-workbench';
export const stackSlug = 'review-workspace';

// Built-in Coding links now open Chat. Use a contributed stack so a real
// layout owns the placement, with its primary Chat permission granted.
export const test = base.extend<
  Record<never, never>,
  { stackLayoutId: string }
>({
  stackLayoutId: [
    async ({ browserName: _browserName }, use) => {
      const api = resolveE2EApiBase();
      const installed = await installPluginWithConsent(
        api,
        resolve('tests/fixtures/layout-stack-parity'),
      );
      expect(installed.success, JSON.stringify(installed)).toBe(true);
      try {
        await use(`plugin:${plugin}:${stackSlug}`);
      } finally {
        const removed = await authenticatedE2EFetch(
          `${api}/api/registry/plugins/${plugin}`,
          { method: 'DELETE' },
        );
        expect(removed.ok).toBe(true);
      }
    },
    { scope: 'worker', timeout: 120_000 },
  ],
});

export async function openStackPicker(page: Page, slug: string) {
  await page.goto(`/projects/${slug}/layouts/${stackSlug}`);
  await selectCodingPane(page, 'Parity notes');
  await expect(
    page.getByText('Parity notes drill-in', { exact: true }),
  ).toBeVisible();
  await codingViewItem(page, 'Add pane').click();
  return page.getByRole('dialog', { name: 'Add a pane', exact: true });
}
